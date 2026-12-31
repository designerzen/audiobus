import type { IAudioCommand } from "../../commands/audio-command-interface.ts"
import type { IAudioOutput } from "./output-interface.ts"
import type { IPercussionOutput } from "../../timing/percussion-types.ts"
import {
	NOTE_ON,
	CONTROL_CHANGE,
	PITCH_BEND,
	MIDI_STOP,
	PLAYBACK_STOP
} from "../../commands/commands.ts"
import { EVENT_CONFIGURATION_CHANGED } from "../../events/event-constants.ts"
import { getAudioDestination } from "../audio-destination.ts"
import { PercussionSynth } from "../../instruments/percussion/percussion-synth.ts"
import {
	DEFAULT_PERCUSSION_PANNING_PRESET,
	isPercussionPanningPresetId,
	type PercussionPanningPresetId
} from "../../instruments/percussion/percussion-stereo.ts"
import {
	DEFAULT_DRUM_KIT_PRESET,
	isDrumKitPresetId,
	type DrumKitPresetId
} from "../../instruments/percussion/drum-kits.ts"
import { createDrumKitGui, type DrumKitGuiHandle } from "audiobus-output-percussion/gui"
import { getKitTuningNote, type PercussionTuningSettings } from "audiobus-output-percussion/tuning"
import type { DrumCompressorSettings } from "audiobus-output-percussion/compressor"
import type {
	MasterToneSettings,
	PercussionRoomSettings,
	VoiceCustomization
} from "audiobus-output-percussion"
import { GENERAL_MIDI_PERCUSSION_NOTES } from "../../timing/percussion-note-map.ts"
import { bounded } from "../device-controls.ts"

const PARTS_BY_NOTE = new Map<number, string>()
for (const [part, note] of Object.entries(GENERAL_MIDI_PERCUSSION_NOTES)) {
	if (!PARTS_BY_NOTE.has(note)) {
		PARTS_BY_NOTE.set(note, part)
	}
}

const PADS = [
	["Kick", 36],
	["Snare", 38],
	["Closed hi-hat", 42],
	["Open hi-hat", 46],
	["Low tom", 45],
	["High tom", 50],
	["Clap", 39],
	["Crash", 49],
	["Cowbell", 56],
	["High conga", 63],
	["Low conga", 64],
	["Ride", 51]
] as const

export interface DrumKitSettings {
	volume: number
	/** Zero accepts every channel; 1–16 selects a MIDI channel. */
	channel: number
	/** Semitones relative to the kit's original tuning. */
	tuning: number
	decay: number
	snareReverb: number
	panningPreset: PercussionPanningPresetId
	kitPreset: DrumKitPresetId
	stereoEnabled?: boolean
	/** Edits to single drums, by part. Only the built-in synth has them. */
	voices?: Record<string, VoiceCustomization>
	/** The compressor the whole kit is mixed through. Only the built-in synth has it. */
	compressor?: DrumCompressorSettings
	/** Musical tuning, voicing, temperament, concert pitch and expression. */
	tuningSettings?: PercussionTuningSettings
	/** Shared stereo room ambience settings. */
	room?: PercussionRoomSettings
	/** Master bus EQ, analog drive and lo-fi character settings. */
	masterTone?: MasterToneSettings
}

export interface DrumKitOptions extends Partial<DrumKitSettings> {
	audioContext: AudioContext
	mixer?: AudioNode
	percussionOutput?: IPercussionOutput
}

/** A directly playable, sample-free kit, independent of the transport. */
export default class OutputDrumKit extends EventTarget implements IAudioOutput {
	private static nextId = 0
	readonly uuid = "Output-DrumKit-" + OutputDrumKit.nextId++
	readonly requiresConnectionControl = false
	readonly configurationAffectsNoteRouting = false
	private settings: DrumKitSettings = {
		volume: 0.55,
		channel: 0,
		tuning: 0,
		decay: 1,
		snareReverb: 0.18,
		panningPreset: DEFAULT_PERCUSSION_PANNING_PRESET,
		kitPreset: DEFAULT_DRUM_KIT_PRESET
	}
	private readonly context: AudioContext
	private readonly synth?: PercussionSynth
	private readonly percussion: IPercussionOutput
	private connected = true
	private destroyed = false
	private pitchBendSemitones = 0
	private aftertouchBoost = 0
	private guiHandle?: DrumKitGuiHandle
	get name(): string {
		return "Drum Kit"
	}
	get drumPads() {
		return PADS.map(([name, note]) => ({ name, note }))
	}
	get description(): string {
		return "Play a synthesized General MIDI drum kit from notes or touch pads"
	}
	get isConnected(): boolean {
		return this.connected
	}
	get isHidden(): boolean {
		return false
	}
	get output(): AudioNode | undefined {
		return this.synth?.output
	}
	get options(): DrumKitSettings {
		return {
			...this.settings,
			...(this.synth && {
				voices: this.synth.getAllVoiceCustomizations(),
				stereoEnabled: this.synth.getStereoEnabled(),
				compressor: this.synth.getCompressor(),
				tuningSettings: this.synth.getTuningSettings(),
				room: this.synth.getRoom(),
				masterTone: this.synth.getMasterTone()
			})
		}
	}
	hasAudioOutput(): boolean {
		return true
	}
	hasMidiOutput(): boolean {
		return false
	}

	constructor(options: DrumKitOptions) {
		super()
		if (!options?.audioContext) {
			throw new Error("Drum Kit requires an audio context")
		}
		this.context = options.audioContext
		this.synth = options.percussionOutput
			? undefined
			: new PercussionSynth(this.context, options.mixer ?? getAudioDestination(this.context))
		this.percussion = options.percussionOutput ?? this.synth!
		this.configure(options)
	}

	configure(patch: Partial<DrumKitSettings>): void {
		this.settings = {
			volume: bounded(patch.volume, this.settings.volume, 0, 1),
			channel: Math.round(bounded(patch.channel, this.settings.channel, 0, 16)),
			tuning: bounded(patch.tuning, this.settings.tuning, -24, 24),
			decay: bounded(patch.decay, this.settings.decay, 0.1, 4),
			snareReverb: bounded(patch.snareReverb, this.settings.snareReverb, 0, 1),
			panningPreset: isPercussionPanningPresetId(patch.panningPreset)
				? patch.panningPreset
				: this.settings.panningPreset,
			kitPreset: isDrumKitPresetId(patch.kitPreset)
				? patch.kitPreset
				: this.settings.kitPreset
		}
		this.synth?.setVolume(this.settings.volume)
		this.synth?.setSnareReverb(this.settings.snareReverb)
		this.synth?.setPanningPreset(this.settings.panningPreset)
		this.synth?.setKitPreset(this.settings.kitPreset)
		this.synth?.importPreset({
			voices: patch.voices,
			stereoEnabled: patch.stereoEnabled,
			compressor: patch.compressor,
			tuningSettings: patch.tuningSettings,
			room: patch.room,
			masterTone: patch.masterTone
		})
		this.dispatchEvent(new Event(EVENT_CONFIGURATION_CHANGED))
	}

	/** @param at AudioContext time to play at; earlier times play now */
	noteOn(note: number, velocity = 100, at = 0): void {
		const part = PARTS_BY_NOTE.get(note)
		if (part) {
			this.playPart(part, velocity, at)
		}
	}

	/** Apply normalised pitch bend (-1..1), shifting kit tuning by +-2 semitones. */
	pitchBend(amount: number, rangeSemitones = 2): void {
		const clamped = Number.isFinite(amount) ? Math.max(-1, Math.min(1, amount)) : 0
		this.pitchBendSemitones = clamped * rangeSemitones
	}

	/** Apply normalised aftertouch pressure (0..1) to boost subsequent hit velocities. */
	aftertouch(pressure: number): void {
		this.aftertouchBoost = Number.isFinite(pressure)
			? Math.max(0, Math.min(1, pressure))
			: 0
	}

	/** Pads name their drum directly, because some drums share a MIDI note. */
	private playPart(part: string, velocity: number, at = 0): void {
		if (
			!this.connected ||
			!Number.isFinite(velocity) ||
			velocity <= 0 ||
			this.context.state !== "running"
		) {
			return
		}
		const scaledVelocity = Math.min(
			1,
			(Math.min(127, velocity) / 127) * (1 + this.aftertouchBoost * 0.35)
		)
		this.percussion.trigger({
			part,
			velocity: scaledVelocity * (this.synth ? 1 : this.settings.volume),
			triggerAt: Math.max(this.context.currentTime, at),
			lengthScale: this.settings.decay,
			tuningNote: getKitTuningNote(this.settings.tuning + this.pitchBendSemitones)
		})
	}
	// One-shot percussion rings out after releasing the key.
	noteOff(_note: number): void {}
	getNoteKey(command: IAudioCommand): string {
		return command.channel + ":" + command.number
	}
	sendCommand(command: IAudioCommand): void {
		if (command.type === MIDI_STOP || command.type === PLAYBACK_STOP) {
			this.allNotesOff()
			return
		}
		if (this.settings.channel && command.channel !== this.settings.channel) {
			return
		}
		if (command.type === NOTE_ON) {
			this.noteOn(command.number, command.velocity, command.audioTime)
		} else if (command.type === PITCH_BEND) {
			const bend = Number.isFinite(command.value) ? (command.value - 8192) / 8192 : 0
			this.pitchBend(bend)
		} else if (
			command.type === CONTROL_CHANGE &&
			(command.number === 120 || command.number === 123)
		) {
			this.allNotesOff()
		}
	}
	allNotesOff(): void {
		this.percussion.allNotesOff()
	}
	async connect(): Promise<void> {
		if (this.destroyed) {
			return
		}
		if (this.context.state === "suspended") {
			await this.context.resume()
		}
		if (!this.destroyed) {
			this.connected = true
		}
	}
	async disconnect(): Promise<void> {
		this.connected = false
		this.allNotesOff()
	}

	async createGui(): Promise<HTMLElement> {
		if (this.guiHandle) {
			return this.guiHandle.element
		}
		this.guiHandle = createDrumKitGui({
			synth: this.synth,
			getOptions: () => this.options,
			configure: (patch) => this.configure(patch as Partial<DrumKitSettings>),
			triggerPart: async (part, _note, velocity) => {
				await this.connect()
				if (!this.destroyed) {
					this.playPart(part, velocity)
				}
			},
			onConfigChanged: (listener, signal) => {
				this.addEventListener(EVENT_CONFIGURATION_CHANGED, listener, { signal })
			},
			voicesChanged: () => this.dispatchEvent(new Event(EVENT_CONFIGURATION_CHANGED))
		})
		return this.guiHandle.element
	}
	async destroyGui(): Promise<void> {
		this.guiHandle?.dispose()
		this.guiHandle = undefined
	}
	destroy(): void {
		if (this.destroyed) {
			return
		}
		this.destroyed = true
		this.connected = false
		if (this.synth) {
			this.synth.destroy()
		} else {
			this.allNotesOff()
		}
		void this.destroyGui()
	}
}
import type { IAudioCommand } from "../../commands/audio-command-interface.ts"
import type { PercussionKitSnapshot } from "audiobus-output-percussion"
import { sanitizeDrumCompressor } from "audiobus-output-percussion/compressor"
import { getKitTuningNote } from "audiobus-output-percussion/tuning"
import type { IAudioOutput } from "./output-interface.ts"
import type { ControlDescriptor, ControlValue, UiDescriptor } from "control-surface/types"
import { subscribeControls } from "../component-ui"
import type { IPercussionOutput } from "../../timing/percussion-types.ts"
import type { AudioClockTick } from "../../timing/audio-clock-tick.ts"
import { NOTE_ON, PITCH_BEND, MIDI_STOP, PLAYBACK_STOP } from "../../commands/commands.ts"
import {
	EVENT_CONFIGURATION_CHANGED,
	EVENT_CONTROL_SCHEMA_CHANGED
} from "../../events/event-constants.ts"
import { DRUM_GROOVES } from "../../timing/drum-patterns.ts"
import { DrumBreakPlayer } from "../../timing/drum-break-player.ts"
import { PercussionSynth } from "../../instruments/percussion/percussion-synth.ts"
import { DRUM_COMPRESSOR_PARAMETERS } from "../../effects/drum-compressor.ts"
import {
	isPercussionPanningPresetId,
	PERCUSSION_PANNING_PRESETS
} from "../../instruments/percussion/percussion-stereo.ts"
import { DRUM_KIT_PRESETS, isDrumKitPresetId } from "../../instruments/percussion/drum-kits.ts"
import { createDrumAccompanimentGui, type DrumAccompanimentGui } from "./drum-accompaniment-gui.ts"
import {
	DEFAULT_DRUM_ACCOMPANIMENT_SETTINGS,
	DRUM_GENRES,
	type DrumAccompanimentSettings
} from "./drum-accompaniment-settings.ts"

const UNIT_RANGE = { min: 0, max: 1, step: 0.01 }
const PARAMETER_RANGES = {
	tuningNote: { min: 0, max: 127, step: 1 },
	decay: { min: 0.1, max: 4, step: 0.1 },
	volume: UNIT_RANGE,
	activityResponse: UNIT_RANGE,
	energy: UNIT_RANGE,
	density: UNIT_RANGE,
	tension: UNIT_RANGE,
	fillChance: UNIT_RANGE,
	chaos: UNIT_RANGE,
	swing: { ...UNIT_RANGE, max: 0.45 },
	feel: UNIT_RANGE,
	snareReverb: UNIT_RANGE,
	...DRUM_COMPRESSOR_PARAMETERS
}

type AccompanimentState = DrumAccompanimentSettings &
	Partial<
		Pick<
			PercussionKitSnapshot,
			"voices" | "room" | "masterTone" | "tuningSettings" | "stereoEnabled"
		>
	>

export interface DrumAccompanimentOptions extends Partial<AccompanimentState> {
	audioContext: AudioContext
	mixer?: AudioNode
	percussionOutput?: IPercussionOutput
}

export default class OutputDrumAccompaniment extends EventTarget implements IAudioOutput {
	private static nextId = 0
	readonly uuid = "Output-DrumAccompaniment-" + OutputDrumAccompaniment.nextId++
	readonly requiresConnectionControl = false
	readonly configurationAffectsNoteRouting = false
	private settings: DrumAccompanimentSettings = { ...DEFAULT_DRUM_ACCOMPANIMENT_SETTINGS }
	private readonly context: AudioContext
	private readonly synth?: PercussionSynth
	private readonly percussion: IPercussionOutput
	private readonly player = new DrumBreakPlayer()
	private connected = true
	private playing = false
	private pitchBendSemitones = 0
	private aftertouchFillLatched = false
	private gui?: DrumAccompanimentGui
	get name(): string {
		return "Drum Accompaniment"
	}
	get description(): string {
		return "A continuous break on the global clock, with subtle activity-driven variations"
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
	get options(): AccompanimentState {
		return {
			...this.settings,
			...(this.synth && {
				voices: this.synth.getAllVoiceCustomizations(),
				room: this.synth.getRoom(),
				masterTone: this.synth.getMasterTone(),
				tuningSettings: this.synth.getTuningSettings(),
				stereoEnabled: this.synth.getStereoEnabled(),
				...this.synth.getCompressor()
			})
		}
	}
	getUiDescriptor(): UiDescriptor {
		const controls: ControlDescriptor[] = Object.entries(this.settings)
			.filter(([id]) => !["genre", "groove", "panningPreset", "kitPreset"].includes(id))
			.map(([id, value]) => {
				const { min, max, step } =
					PARAMETER_RANGES[id as keyof typeof PARAMETER_RANGES] ?? UNIT_RANGE
				return {
					id,
					label: id.replace(/([A-Z])/g, " $1"),
					group: id.startsWith("compressor") ? "Compressor" : "Performance",
					widget:
						typeof value === "boolean" ? "toggle" : id === "volume" ? "slider" : "dial",
					min,
					max,
					step,
					defaultValue:
						DEFAULT_DRUM_ACCOMPANIMENT_SETTINGS[id as keyof DrumAccompanimentSettings]
				}
			})
		controls.unshift(
			{
				id: "genre",
				label: "Genre",
				widget: "select",
				choices: Object.entries(DRUM_GENRES).map(([value, genre]) => ({
					label: genre.title,
					value
				}))
			},
			{
				id: "groove",
				label: "Groove",
				widget: "select",
				choices: DRUM_GENRES[this.settings.genre].grooves.map((value) => ({
					label: value,
					value
				}))
			},
			{
				id: "kitPreset",
				label: "Kit",
				group: "Performance",
				widget: "select",
				choices: DRUM_KIT_PRESETS.map((preset) => ({
					label: preset.title,
					value: preset.id
				}))
			},
			{
				id: "panningPreset",
				label: "Stereo kit",
				group: "Performance",
				widget: "select",
				choices: PERCUSSION_PANNING_PRESETS.map((preset) => ({
					label: preset.title,
					value: preset.id
				}))
			}
		)
		return { title: this.name, controls }
	}
	getControlValue(id: string): ControlValue | undefined {
		return this.settings[id as keyof DrumAccompanimentSettings]
	}
	setControlValue(id: string, value: ControlValue): void {
		this.configure({ [id]: value })
	}
	subscribeControls(listener: () => void): () => void {
		return subscribeControls(this, listener)
	}
	get isPlaying(): boolean {
		return this.playing
	}
	hasAudioOutput(): boolean {
		return true
	}
	hasMidiOutput(): boolean {
		return false
	}
	constructor(options: DrumAccompanimentOptions) {
		super()
		if (!options?.audioContext) {
			throw new Error("Drum Accompaniment requires an audio context")
		}
		this.context = options.audioContext
		this.synth = options.percussionOutput
			? undefined
			: new PercussionSynth(this.context, options.mixer)
		this.percussion = options.percussionOutput ?? this.synth!
		this.configure(options)
	}
	configure(patch: Partial<AccompanimentState>): void {
		const previous = this.settings
		const next = { ...previous }
		if (patch.genre !== undefined && Object.hasOwn(DRUM_GENRES, patch.genre)) {
			next.genre = patch.genre
		}
		const grooves: readonly string[] = DRUM_GENRES[next.genre].grooves
		if (patch.groove && grooves.includes(patch.groove) && DRUM_GROOVES[patch.groove]) {
			next.groove = patch.groove
		} else if (!grooves.includes(next.groove)) {
			next.groove = grooves[0]
		}
		if (isPercussionPanningPresetId(patch.panningPreset)) {
			next.panningPreset = patch.panningPreset
		}
		if (isDrumKitPresetId(patch.kitPreset)) {
			next.kitPreset = patch.kitPreset
		}
		for (const key of Object.keys(PARAMETER_RANGES) as (keyof typeof PARAMETER_RANGES)[]) {
			const value = patch[key]
			const { min, max } = PARAMETER_RANGES[key]
			if (value !== undefined && Number.isFinite(value)) {
				next[key] = Math.max(min, Math.min(max, value))
			}
		}
		for (const key of [
			"compressorEnabled",
			"rapidPercussion",
			"muteKick",
			"muteSnare",
			"muteHat",
			"muteClap"
		] as const) {
			if (typeof patch[key] === "boolean") {
				next[key] = patch[key]
			}
		}
		this.settings = next
		this.synth?.setVolume(next.volume)
		this.synth?.setCompressor(sanitizeDrumCompressor(next))
		this.synth?.setSnareReverb(next.snareReverb)
		this.synth?.setPanningPreset(next.panningPreset)
		this.synth?.setKitPreset(next.kitPreset)
		this.synth?.importPreset({
			voices: patch.voices,
			tuningSettings: patch.tuningSettings,
			room: patch.room,
			masterTone: patch.masterTone,
			stereoEnabled: patch.stereoEnabled
		})
		this.settings.tuningNote = Math.round(this.settings.tuningNote)
		this.dispatchEvent(new Event(EVENT_CONFIGURATION_CHANGED))
		if (previous.genre !== next.genre) {
			this.dispatchEvent(new Event(EVENT_CONTROL_SCHEMA_CHANGED))
		}
	}

	onClockTick(tick: Readonly<AudioClockTick>): void {
		if (
			!this.connected ||
			this.context.state === "suspended" ||
			this.context.state === "closed"
		) {
			return
		}
		this.playing = true
		this.gui?.tick(tick.step, tick.triggerAt - this.context.currentTime)
		for (const hit of this.player.render(
			tick,
			DRUM_GROOVES[this.settings.groove],
			this.settings
		)) {
			this.percussion.trigger({
				...hit,
				tuningNote:
					(hit.tuningNote ?? this.settings.tuningNote) + this.pitchBendSemitones,
				lengthScale: (hit.lengthScale ?? 1) * this.settings.decay,
				velocity: hit.velocity * (this.synth ? 1 : this.settings.volume)
			})
		}
	}
	pitchBend(amount: number, rangeSemitones = 2): void {
		const clamped = Number.isFinite(amount) ? Math.max(-1, Math.min(1, amount)) : 0
		this.pitchBendSemitones = clamped * rangeSemitones
	}
	/** High aftertouch (> 0.82) latches a fill request, matching PhotoSYNTH's DrumkitInstrument. */
	aftertouch(pressure: number): void {
		const clamped = Number.isFinite(pressure) ? Math.max(0, Math.min(1, pressure)) : 0
		if (clamped > 0.82) {
			if (!this.aftertouchFillLatched) {
				this.aftertouchFillLatched = true
				this.requestFill()
			}
		} else if (clamped < 0.55) {
			this.aftertouchFillLatched = false
		}
	}
	noteOn(_note: number, velocity = 100): void {
		if (this.connected) {
			this.player.recordActivity(velocity)
		}
	}
	noteOff(_note: number): void {}
	getNoteKey(command: IAudioCommand): string {
		return command.channel + ":" + command.number
	}
	sendCommand(command: IAudioCommand): void {
		if (command.type === NOTE_ON) {
			this.noteOn(command.number, command.velocity)
		} else if (command.type === PITCH_BEND) {
			const bend = Number.isFinite(command.value) ? (command.value - 8192) / 8192 : 0
			this.pitchBend(bend)
		} else if (command.type === MIDI_STOP || command.type === PLAYBACK_STOP) {
			this.stopClock()
		}
	}
	requestFill(): void {
		this.player.requestFill()
	}
	stopClock(): void {
		this.playing = false
		this.gui?.stop()
		this.player.reset()
		this.percussion.allNotesOff()
	}
	allNotesOff(): void {
		this.stopClock()
	}
	async connect(): Promise<void> {
		this.connected = true
	}
	async disconnect(): Promise<void> {
		this.connected = false
		this.stopClock()
	}
	async createGui(): Promise<HTMLElement> {
		this.gui ??= createDrumAccompanimentGui(this, {
			synth: this.synth,
			defaultTuningNote: DEFAULT_DRUM_ACCOMPANIMENT_SETTINGS.tuningNote,
			getOptions: () => {
				const {
					volume,
					tuningNote,
					decay,
					snareReverb,
					kitPreset,
					panningPreset,
					...performance
				} = this.settings
				return {
					volume,
					tuning: tuningNote - getKitTuningNote(),
					decay,
					snareReverb,
					kitPreset,
					panningPreset,
					performance: { ...performance, ...this.synth?.getCompressor() }
				}
			},
			configure: ({ tuning, performance, ...patch }) => {
				// Loading a kit or undoing an edit can replace the compressor directly.
				this.configure({
					...performance,
					...patch,
					...this.synth?.getCompressor(),
					...(tuning !== undefined && { tuningNote: getKitTuningNote(tuning) })
				})
			},
			triggerPart: async (part, _note, velocity) => {
				if (this.context.state === "suspended") {
					await this.context.resume()
				}
				if (this.connected && this.context.state === "running") {
					this.percussion.trigger({
						part,
						velocity: (velocity / 127) * (this.synth ? 1 : this.settings.volume),
						triggerAt: this.context.currentTime,
						lengthScale: this.settings.decay,
						tuningNote: this.settings.tuningNote
					})
				}
			},
			onConfigChanged: (listener, signal) => {
				this.addEventListener(EVENT_CONFIGURATION_CHANGED, listener, { signal })
			},
			voicesChanged: () => {
				Object.assign(this.settings, this.synth?.getCompressor())
				this.dispatchEvent(new Event(EVENT_CONFIGURATION_CHANGED))
			}
		})
		return this.gui.element
	}
	async destroyGui(): Promise<void> {
		this.gui?.dispose()
		this.gui = undefined
	}
	destroy(): void {
		this.connected = false
		this.stopClock()
		this.synth?.destroy()
		void this.destroyGui()
	}
}
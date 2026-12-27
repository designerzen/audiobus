import type { IAudioOutput } from "./output-interface"
import type { IAudioCommand } from "../../commands/audio-command-interface"
import {
	MIDI_STOP,
	PLAYBACK_STOP,
	NOTE_ON,
	NOTE_OFF,
	CONTROL_CHANGE,
	PITCH_BEND,
	PROGRAM_CHANGE
} from "../../commands/commands"
import { CHANNEL_PRESSURE, POLYPHONIC_PRESSURE } from "../../midi/midi-command-conversion"
import {
	EVENT_CLICK,
	EVENT_CONFIGURATION_CHANGED,
	EVENT_DRAG_LEAVE,
	EVENT_DRAG_OVER,
	EVENT_DROP
} from "../../events/event-constants"
import { getAudioDestination } from "../audio-destination"
import { loadCaptureWorklet } from "../inputs/load-capture-worklet"
import { bounded, devicePanel, gadgetFile, gadgetSelect, numberControl } from "../device-controls"
import { musicalCommand } from "../event-clip"
import registerFMProcessor from "../../instruments/fm/processor.js"
import { FM_GENERAL_MIDI_PRESETS, type FMPatch } from "../../instruments/fm/presets"
import { parseDX7Presets, type DX7Voice } from "../../instruments/fm/dx7"
import { findFMBank, FM_BANKS, loadFMBank } from "../../instruments/fm/banks"
import { createFMAlgorithmDisplay } from "../../instruments/fm/algorithm-diagram"

/** A General MIDI patch or a voice read from a DX7 file. */
export type FMBankPatch = FMPatch | DX7Voice

const PROCESSOR_NAME = "harmoneasy-fm"
const PARTS = 16

export interface FMOutputSettings {
	preset: number
	volume: number
	pitchBendRange: number
	polyphony: number
	/** Modulation depth of every voice; 1 plays patches as written. */
	brightness: number
	/** Stereo spread of a patch's carriers, 0 for mono. */
	width: number
	/** Stereo chorus wet level (0 dry, 1 lush DX7II-style ensemble). */
	chorus: number
	/** Portamento glide time in seconds between consecutive notes. */
	glide: number
	/** Multipliers of every patch's attack and release times. */
	attack: number
	release: number
	/** Id of a shipped DX7 bank or base64 of a loaded .syx file; empty for General MIDI. */
	bank: string
}

const TONE_KEYS = ["brightness", "width", "chorus", "glide", "attack", "release"] as const
const TONE_BOUNDS: Record<(typeof TONE_KEYS)[number], readonly [number, number]> = {
	brightness: [0, 2],
	width: [0, 1],
	chorus: [0, 1],
	glide: [0, 1],
	attack: [0.25, 4],
	release: [0.25, 4]
}
const MAX_BANK_BYTES = 1024 * 1024
/** Voices a bank can offer, one per MIDI program. */
const MAX_BANK_VOICES = 128

const decodeBank = (bank: string): DX7Voice[] =>
	parseDX7Presets(Uint8Array.from(atob(bank), (character) => character.charCodeAt(0))).slice(
		0,
		MAX_BANK_VOICES
	)

/**
 * PhotoSYNTH's DX7-style FM engine with its 128-program General MIDI patch bank.
 * The worklet loads on first connect or note; each MIDI channel is an independent
 * part with its own bend, volume, expression, modulation wheel and brightness (CC 74).
 */
export default class OutputFM extends EventTarget implements IAudioOutput {
	readonly uuid = `Output-FM-${crypto.randomUUID()}`
	readonly name = "FM"
	readonly description =
		"DX7-style 6-operator FM synthesizer with 128 General MIDI patches, 13 DX7 banks and .syx import"
	readonly isHidden = false
	readonly requiresConnectionControl = false
	readonly configurationAffectsNoteRouting = false
	readonly output: GainNode
	private readonly context: AudioContext
	private settings: FMOutputSettings
	private node?: AudioWorkletNode
	private loading?: Promise<AudioWorkletNode>
	private volumes = new Float32Array(PARTS).fill(1)
	private expressions = new Float32Array(PARTS).fill(1)
	private bends = new Float32Array(PARTS)
	private modulations = new Float32Array(PARTS)
	private pressures = new Float32Array(PARTS)
	private brightnesses = new Float32Array(PARTS).fill(1)
	private pans = new Float32Array(PARTS)
	private attacks = new Float32Array(PARTS).fill(1)
	private releases = new Float32Array(PARTS).fill(1)
	private choruses = new Float32Array(PARTS)
	private bank: readonly FMBankPatch[] = FM_GENERAL_MIDI_PRESETS
	private sentPatches: (FMBankPatch | undefined)[] = Array(PARTS).fill(undefined)
	/** Programs chosen by MIDI on one channel; unset channels follow the preset setting. */
	private programs: (number | undefined)[] = Array(PARTS).fill(undefined)
	/** Messages sent while the worklet loads, kept in order so releases follow their notes. */
	private pending: Record<string, unknown>[] = []
	private sustained = new Set<number>()
	private released = new Set<string>()
	private connected = true
	private destroyed = false
	private generation = 0
	private gui?: HTMLElement
	private refreshGui?: () => void
	/** Set while a shipped bank downloads; notes wait for it so they play the right patch. */
	private bankLoading?: Promise<void>

	constructor(options: {
		audioContext: AudioContext
		mixer?: AudioNode
		preset?: number
		volume?: number
		pitchBendRange?: number
		polyphony?: number
		brightness?: number
		width?: number
		chorus?: number
		glide?: number
		attack?: number
		release?: number
		bank?: string
	}) {
		super()
		if (!options?.audioContext) {
			throw new Error("FM requires an audio context")
		}
		this.context = options.audioContext
		this.settings = {
			preset: Math.round(bounded(options.preset, 0, 0, 127)),
			volume: bounded(options.volume, 0.8, 0, 2),
			pitchBendRange: bounded(options.pitchBendRange, 2, 0, 24),
			polyphony: Math.round(bounded(options.polyphony, 16, 1, 64)),
			brightness: bounded(options.brightness, 1, 0, 2),
			width: bounded(options.width, 0.5, 0, 1),
			chorus: bounded(options.chorus, 0.2, 0, 1),
			glide: bounded(options.glide, 0, 0, 1),
			attack: bounded(options.attack, 1, 0.25, 4),
			release: bounded(options.release, 1, 0.25, 4),
			bank: ""
		}
		if (options.bank) {
			const { preset } = this.settings
			try {
				this.selectBank(options.bank)
				this.settings.preset = this.bankLoading
					? preset
					: Math.min(preset, this.bank.length - 1)
			} catch (error) {
				console.warn("FM could not restore its saved DX7 bank", error)
			}
		}
		this.output = this.context.createGain()
		this.output.gain.value = this.settings.volume
		this.output.connect(options.mixer ?? getAudioDestination(this.context))
	}
	get isConnected(): boolean {
		return this.connected && !this.destroyed
	}
	get options(): FMOutputSettings {
		return { ...this.settings }
	}
	get presets(): { program: number; name: string }[] {
		return this.bank.map(({ name }, program) => ({ program, name }))
	}
	hasAudioOutput(): boolean {
		return true
	}
	hasMidiOutput(): boolean {
		return false
	}
	configure(patch: Partial<FMOutputSettings>): void {
		const settings = this.settings
		if (typeof patch.bank === "string" && patch.bank !== settings.bank) {
			this.selectBank(patch.bank)
		}
		if (patch.preset !== undefined) {
			// Choosing a preset here applies to every channel
			this.programs.fill(undefined)
		}
		settings.preset = Math.round(
			bounded(
				patch.preset,
				settings.preset,
				0,
				this.bankLoading ? MAX_BANK_VOICES - 1 : this.bank.length - 1
			)
		)
		settings.volume = bounded(patch.volume, settings.volume, 0, 2)
		settings.pitchBendRange = bounded(patch.pitchBendRange, settings.pitchBendRange, 0, 24)
		const polyphony = Math.round(bounded(patch.polyphony, settings.polyphony, 1, 64))
		if (polyphony !== settings.polyphony) {
			settings.polyphony = polyphony
			this.post({ type: "polyphony", value: polyphony })
		}
		const tone = this.tone
		for (const key of TONE_KEYS) {
			const [min, max] = TONE_BOUNDS[key]
			settings[key] = bounded(patch[key], settings[key], min, max)
		}
		if (TONE_KEYS.some((key) => settings[key] !== tone[key])) {
			this.post({ type: "tone", value: this.tone })
		}
		this.output.gain.value = settings.volume
		this.refreshGui?.()
		this.dispatchEvent(new Event(EVENT_CONFIGURATION_CHANGED))
	}
	loadPreset(program: number): void {
		this.configure({ preset: program })
	}
	private get tone(): Pick<FMOutputSettings, (typeof TONE_KEYS)[number]> {
		const { brightness, width, chorus, glide, attack, release } = this.settings
		return { brightness, width, chorus, glide, attack, release }
	}
	/** Switches to General MIDI, a shipped bank or a saved file; shipped banks finish loading later. */
	private selectBank(source: string): void {
		const shipped = findFMBank(source)
		if (!shipped) {
			this.useBank(source ? decodeBank(source) : [], source)
			return
		}
		this.useBank([], source)
		const loading = loadFMBank(shipped)
			.then(
				(voices) => {
					if (this.bankLoading === loading) {
						this.bank = voices
						this.settings.preset = Math.min(this.settings.preset, voices.length - 1)
					}
				},
				(error) => {
					// The choice is kept, so the bank returns next time; General MIDI plays meanwhile
					console.warn(`FM could not load the ${shipped.name} bank`, error)
				}
			)
			.finally(() => {
				if (this.bankLoading === loading && !this.destroyed) {
					this.bankLoading = undefined
					this.refreshGui?.()
					this.dispatchEvent(new Event(EVENT_CONFIGURATION_CHANGED))
				}
			})
		this.bankLoading = loading
	}
	/** Resolves once the selected bank is ready to play. */
	async ready(): Promise<void> {
		while (this.bankLoading) {
			await this.bankLoading
		}
	}
	private useBank(bank: readonly FMBankPatch[], source: string): void {
		this.allNotesOff()
		this.bankLoading = undefined
		this.bank = bank.length ? bank : FM_GENERAL_MIDI_PRESETS
		this.settings.bank = source
		this.settings.preset = 0
		this.programs.fill(undefined)
	}
	/** Replaces the patch bank for this session; an empty bank restores General MIDI. */
	setPresets(bank: readonly FMBankPatch[]): void {
		this.useBank(bank, "")
		this.refreshGui?.()
		this.dispatchEvent(new Event(EVENT_CONFIGURATION_CHANGED))
	}
	/**
	 * Loads a DX7 .syx single voice or 32-voice bank and returns the names of its voices.
	 * The file is saved with the device's options.
	 */
	async loadDX7File(file: Blob | ArrayBuffer | ArrayBufferView): Promise<string[]> {
		if (file instanceof Blob && file.size > MAX_BANK_BYTES) {
			throw new Error("DX7 files must be smaller than 1 MB.")
		}
		const data = file instanceof Blob ? await file.arrayBuffer() : file
		const voices = parseDX7Presets(data).slice(0, MAX_BANK_VOICES)
		const bytes = ArrayBuffer.isView(data)
			? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
			: new Uint8Array(data)
		let binary = ""
		for (let offset = 0; offset < bytes.length; offset += 8192) {
			binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
		}
		this.useBank(voices, btoa(binary))
		this.refreshGui?.()
		this.dispatchEvent(new Event(EVENT_CONFIGURATION_CHANGED))
		return voices.map((voice) => voice.name)
	}
	private post(message: Record<string, unknown>): void {
		if (this.node) {
			this.node.port.postMessage(message)
		} else if (this.loading) {
			this.pending.push(message)
		}
	}
	private initialize(): Promise<AudioWorkletNode> {
		if (this.destroyed) {
			return Promise.reject(new Error("FM has been destroyed"))
		}
		if (this.node) {
			return Promise.resolve(this.node)
		}
		return (this.loading ??= (async () => {
			await loadCaptureWorklet(
				this.context,
				PROCESSOR_NAME,
				`(${registerFMProcessor.toString()})(${JSON.stringify({ name: PROCESSOR_NAME })})`
			)
			if (this.destroyed) {
				throw new Error("FM has been destroyed")
			}
			const node = new AudioWorkletNode(this.context, PROCESSOR_NAME, {
				numberOfInputs: 0,
				numberOfOutputs: 1,
				outputChannelCount: [2],
				processorOptions: { polyphony: this.settings.polyphony, tone: this.tone }
			})
			node.connect(this.output)
			this.node = node
			// Channel state set before the worklet existed
			for (let part = 0; part < PARTS; part++) {
				this.postGain(part)
				if (this.bends[part]) {
					this.post({ type: "bend", part, value: this.bends[part] })
				}
				if (this.modulations[part]) {
					this.post({ type: "mod", part, value: this.modulations[part] })
				}
				if (this.pressures[part]) {
					this.post({ type: "pressure", part, value: this.pressures[part] })
				}
				if (this.brightnesses[part] !== 1) {
					this.post({ type: "brightness", part, value: this.brightnesses[part] })
				}
				if (this.pans[part]) {
					this.post({ type: "pan", part, value: this.pans[part] })
				}
				if (this.attacks[part] !== 1) {
					this.post({ type: "attack", part, value: this.attacks[part] })
				}
				if (this.releases[part] !== 1) {
					this.post({ type: "release", part, value: this.releases[part] })
				}
				if (this.choruses[part]) {
					this.post({ type: "chorus", part, value: this.choruses[part] })
				}
			}
			for (const message of this.pending.splice(0)) {
				node.port.postMessage(message)
			}
			return node
		})().finally(() => {
			this.loading = undefined
		}))
	}
	private postGain(part: number): void {
		const value = this.volumes[part] * this.expressions[part]
		if (value !== 1) {
			this.post({ type: "gain", part, value })
		}
	}
	async connect(): Promise<void> {
		if (this.destroyed) {
			return
		}
		const generation = this.generation
		if (this.context.state === "suspended") {
			await this.context.resume()
		}
		await Promise.all([this.initialize(), this.ready()])
		if (!this.destroyed && generation === this.generation) {
			this.connected = true
		}
	}
	async disconnect(): Promise<void> {
		this.connected = false
		this.allNotesOff()
	}
	getNoteKey(command: IAudioCommand): string {
		return `${command.channel}:${command.number}`
	}
	async sendCommand(command: IAudioCommand): Promise<void> {
		if (command.type === MIDI_STOP || command.type === PLAYBACK_STOP) {
			this.allNotesOff()
			return
		}
		if (this.bankLoading) {
			// Commands resume in the order they arrived; a stop in the meantime drops them
			const generation = this.generation
			await this.ready()
			if (generation !== this.generation) {
				return
			}
		}
		if (!this.isConnected) {
			return
		}
		const part = Math.round(bounded(command.channel, 1, 1, PARTS)) - 1
		const note = command.number
		const time = this.timeOf(command)
		if (command.type === NOTE_OFF || (command.type === NOTE_ON && command.velocity <= 0)) {
			if (this.sustained.has(part)) {
				this.released.add(`${part}:${note}`)
			} else {
				this.post({ type: "off", part, note, time })
			}
			return
		}
		if (command.type === PROGRAM_CHANGE) {
			this.programs[part] = Math.round(bounded(command.value ?? command.number, 0, 0, 127))
			return
		}
		if (command.type === CONTROL_CHANGE) {
			this.control(part, command.number, command.value, time)
			return
		}
		if (command.type === CHANNEL_PRESSURE) {
			const pressure = bounded(command.value ?? command.number, 0, 0, 127) / 127
			this.pressures[part] = pressure
			this.post({ type: "pressure", part, value: pressure, time })
			return
		}
		if (command.type === POLYPHONIC_PRESSURE) {
			const pressure = bounded(command.value, 0, 0, 127) / 127
			this.post({ type: "polyPressure", part, note, value: pressure, time })
			return
		}
		if (command.type === PITCH_BEND) {
			const value =
				((bounded(command.value ?? command.pitchBend, 8192, 0, 16383) - 8192) / 8192) *
				this.settings.pitchBendRange
			this.bends[part] = value
			this.post({ type: "bend", part, value, time })
			return
		}
		if (
			command.type !== NOTE_ON ||
			!Number.isInteger(note) ||
			note < 0 ||
			note > 127 ||
			!Number.isFinite(command.velocity)
		) {
			return
		}
		this.released.delete(`${part}:${note}`)
		if (this.context.state === "suspended") {
			void this.context.resume()
		}
		// Start loading before queueing so a release sent meanwhile is queued behind its note
		const ready = this.node ? undefined : this.initialize()
		// The worklet snapshots the patch on receipt, so held notes keep theirs
		const patch =
			this.bank[Math.min(this.bank.length - 1, this.programs[part] ?? this.settings.preset)]
		if (this.sentPatches[part] !== patch) {
			this.post({ type: "patch", part, patch })
			this.sentPatches[part] = patch
		}
		this.post({
			type: "on",
			part,
			note,
			velocity: Math.min(1, bounded(command.velocity, 100, 0, 127) / 127),
			time
		})
		await ready
	}
	/** Commands may name a later AudioContext time to play at; earlier times play now. */
	private timeOf(command: IAudioCommand): number {
		return Math.max(this.context.currentTime, command.audioTime ?? 0)
	}
	private control(
		part: number,
		controller: number,
		value: number,
		time = this.context.currentTime
	): void {
		if (controller === 64) {
			if (value >= 64) {
				this.sustained.add(part)
				return
			}
			this.sustained.delete(part)
			for (const id of this.released) {
				const [held, note] = id.split(":").map(Number)
				if (held === part) {
					this.post({ type: "off", part, note, time })
					this.released.delete(id)
				}
			}
		} else if (controller === 120 || controller === 123) {
			this.sustained.delete(part)
			for (const id of this.released) {
				if (id.startsWith(`${part}:`)) {
					this.released.delete(id)
				}
			}
			this.bends[part] = 0
			this.modulations[part] = 0
			this.post({ type: "panic", part })
		} else if (controller === 1) {
			this.modulations[part] = bounded(value, 0, 0, 127) / 127
			this.post({ type: "mod", part, value: this.modulations[part], time })
		} else if (controller === 5) {
			const seconds = (bounded(value, 0, 0, 127) / 127) ** 2
			this.post({ type: "glideTime", part, value: seconds, time })
		} else if (controller === 10) {
			this.pans[part] = (bounded(value, 64, 0, 127) - 64) / 64
			this.post({ type: "pan", part, value: this.pans[part], time })
		} else if (controller === 65) {
			this.post({ type: "glideOn", part, value: value >= 64, time })
		} else if (controller === 72) {
			this.releases[part] = 2 ** ((bounded(value, 64, 0, 127) - 64) / 32)
			this.post({ type: "release", part, value: this.releases[part], time })
		} else if (controller === 73) {
			this.attacks[part] = 2 ** ((bounded(value, 64, 0, 127) - 64) / 32)
			this.post({ type: "attack", part, value: this.attacks[part], time })
		} else if (controller === 74) {
			this.brightnesses[part] = 2 ** ((bounded(value, 64, 0, 127) - 64) / 48)
			this.post({ type: "brightness", part, value: this.brightnesses[part], time })
		} else if (controller === 93) {
			this.choruses[part] = bounded(value, 0, 0, 127) / 127
			this.post({ type: "chorus", part, value: this.choruses[part], time })
		} else if (controller === 121) {
			this.bends[part] = 0
			this.modulations[part] = 0
			this.pressures[part] = 0
			this.brightnesses[part] = 1
			this.pans[part] = 0
			this.attacks[part] = 1
			this.releases[part] = 1
			this.choruses[part] = 0
			this.volumes[part] = 1
			this.expressions[part] = 1
			this.post({ type: "resetControllers", part, time })
		} else if (controller === 7 || controller === 11) {
			;(controller === 7 ? this.volumes : this.expressions)[part] =
				bounded(value, 127, 0, 127) / 127
			this.post({
				type: "gain",
				part,
				value: this.volumes[part] * this.expressions[part]
			})
		}
	}
	noteOn(number: number, velocity = 100): Promise<void> {
		return this.sendCommand(musicalCommand({ type: NOTE_ON, number, velocity, channel: 1 }))
	}
	noteOff(number: number): void {
		void this.sendCommand(musicalCommand({ type: NOTE_OFF, number, channel: 1 }))
	}
	allNotesOff(): void {
		this.generation++
		this.sustained.clear()
		this.released.clear()
		this.bends.fill(0)
		this.modulations.fill(0)
		this.pressures.fill(0)
		// Notes still waiting for the worklet must never start
		this.pending.length = 0
		this.sentPatches.fill(undefined)
		this.post({ type: "panic" })
	}
	/** Plays a short musical phrase on channel 16 to preview the current patch. */
	async audition(): Promise<void> {
		await this.connect()
		const start = this.context.currentTime + 0.025
		for (const [number, offset, duration, velocity] of [
			[60, 0, 0.35, 92],
			[64, 0.18, 0.35, 86],
			[67, 0.36, 0.45, 96],
			[72, 0.54, 0.75, 104]
		]) {
			for (const type of [NOTE_ON, NOTE_OFF]) {
				await this.sendCommand({
					...musicalCommand({ type, number, velocity, channel: 16 }),
					audioTime: start + offset + (type === NOTE_OFF ? duration : 0)
				})
			}
		}
	}
	async createGui(): Promise<HTMLElement> {
		if (this.gui) {
			return this.gui
		}
		const gui = devicePanel()
		const status = document.createElement("p")
		status.setAttribute("role", "status")
		const createInstrument = () =>
			gadgetSelect(
				"Instrument",
				this.presets.map(({ program, name }) => ({
					name: `${program + 1}. ${name}`,
					value: String(program)
				})),
				String(this.settings.preset),
				(value) => {
					if (Number(value) !== this.settings.preset) {
						this.loadPreset(Number(value))
					}
				}
			)
		const GENERAL_MIDI = "general-midi"
		const FILE = "file"
		const bankChoice = () =>
			this.bank === FM_GENERAL_MIDI_PRESETS && !this.settings.bank
				? GENERAL_MIDI
				: (findFMBank(this.settings.bank)?.id ?? FILE)
		const createBank = () =>
			gadgetSelect(
				"Sound bank",
				[
					{ name: "General MIDI", value: GENERAL_MIDI },
					...FM_BANKS.map(({ id, name }) => ({ name: `DX7: ${name}`, value: id })),
					...(bankChoice() === FILE ? [{ name: "Loaded DX7 file", value: FILE }] : [])
				],
				bankChoice(),
				(value) => {
					if (value !== bankChoice() && value !== FILE) {
						status.textContent = ""
						this.configure({ bank: value === GENERAL_MIDI ? "" : value })
					}
				}
			)
		let bankSelect = createBank()
		let shownFile = bankChoice() === FILE
		gui.append(bankSelect.host)
		let shownBank = this.bank
		let instrument = createInstrument()
		gui.append(instrument.host)

		const inputs = new Map<
			Exclude<keyof FMOutputSettings, "preset" | "bank">,
			HTMLInputElement
		>()
		const slider = (
			key: Exclude<keyof FMOutputSettings, "preset" | "bank">,
			title: string,
			min: number,
			max: number,
			step = 1
		) => {
			const input = numberControl(
				gui,
				title,
				this.settings[key],
				min,
				max,
				(value) => this.configure({ [key]: value }),
				step
			)
			input.dataset.midiControl = key
			input.setAttribute("aria-label", title)
			inputs.set(key, input)
		}
		slider("volume", "Volume", 0, 2, 0.01)

		// Patch bar: live 6-operator algorithm diagram + prev/next/audition controls.
		const patchBar = document.createElement("div")
		patchBar.className = "fm-patch-bar"
		const diagram = createFMAlgorithmDisplay()
		const actions = document.createElement("div")
		actions.className = "fm-patch-actions"
		const makeButton = (label: string, onClick: () => void | Promise<void>) => {
			const button = document.createElement("button")
			button.type = "button"
			button.textContent = label
			button.addEventListener(EVENT_CLICK, () => {
				void onClick()
			})
			return button
		}
		const stepPreset = (delta: number) => {
			const total = this.bank.length
			if (total > 1) {
				this.loadPreset((this.settings.preset + delta + total) % total)
			}
		}
		actions.append(
			makeButton("◀ Prev", () => stepPreset(-1)),
			makeButton("Next ▶", () => stepPreset(1)),
			makeButton("Audition", () => this.audition())
		)
		patchBar.append(diagram.element, actions)
		gui.append(patchBar)

		slider("brightness", "Brightness", 0, 2, 0.01)
		slider("width", "Stereo width", 0, 1, 0.01)
		slider("chorus", "Chorus", 0, 1, 0.01)
		slider("glide", "Glide (s)", 0, 1, 0.01)
		slider("attack", "Attack time (×)", 0.25, 4, 0.05)
		slider("release", "Release time (×)", 0.25, 4, 0.05)
		slider("pitchBendRange", "Pitch bend (semitones)", 0, 24)
		slider("polyphony", "Voices per channel", 1, 64)

		const importFile = (chosen: File) => {
			void this.loadDX7File(chosen).then(
				(names) => {
					status.textContent = `Loaded ${names.length} DX7 ${names.length === 1 ? "voice" : "voices"} from ${chosen.name}.`
				},
				(error) => {
					status.textContent = error instanceof Error ? error.message : String(error)
				}
			)
		}
		const file = gadgetFile("Load DX7 sounds (.syx)", ".syx", ([chosen]) => importFile(chosen))
		gui.append(file.host)
		gui.append(status)

		const hint = document.createElement("p")
		hint.className = "fm-hint"
		hint.textContent =
			"CC1 vibrato, CC74 brightness, CC93 chorus, CC5/65 glide, CC10 pan, aftertouch expression. Drop any DX7 .syx bank here."
		gui.append(hint)

		gui.addEventListener(EVENT_DRAG_OVER, (event) => {
			if (event.dataTransfer?.types.includes("Files")) {
				event.preventDefault()
				gui.classList.add("is-drop-target")
			}
		})
		gui.addEventListener(EVENT_DRAG_LEAVE, () => {
			gui.classList.remove("is-drop-target")
		})
		gui.addEventListener(EVENT_DROP, (event) => {
			gui.classList.remove("is-drop-target")
			const chosen = event.dataTransfer?.files?.[0]
			if (chosen) {
				event.preventDefault()
				importFile(chosen)
			}
		})

		this.refreshGui = () => {
			const choice = bankChoice()
			if (shownFile !== (choice === FILE)) {
				shownFile = choice === FILE
				const next = createBank()
				bankSelect.host.replaceWith(next.host)
				bankSelect = next
			} else {
				bankSelect.set(choice)
			}
			if (shownBank !== this.bank) {
				shownBank = this.bank
				const next = createInstrument()
				instrument.host.replaceWith(next.host)
				instrument = next
			} else {
				instrument.set(String(this.settings.preset))
			}
			const activePatch = this.bank[Math.min(this.bank.length - 1, this.settings.preset)]
			if (activePatch) {
				diagram.update(activePatch)
			}
			for (const [key, input] of inputs) {
				input.value = String(this.settings[key])
			}
		}
		this.refreshGui()
		this.gui = gui
		return gui
	}
	async destroyGui(): Promise<void> {
		this.gui?.remove()
		this.gui = undefined
		this.refreshGui = undefined
	}
	destroy(): void {
		if (this.destroyed) {
			return
		}
		this.destroyed = true
		this.connected = false
		this.allNotesOff()
		this.post({ type: "destroy" })
		this.node?.disconnect()
		this.node?.port.close()
		this.node = undefined
		this.output.disconnect()
		void this.destroyGui()
	}
}
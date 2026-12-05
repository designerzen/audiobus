import type { IAudioCommand } from "../../commands/audio-command-interface.ts"
import type { AudioClockTick } from "../../timing/audio-clock-tick.ts"
import type { IAudioOutput } from "./output-interface.ts"
import type { ControlDescriptor, ControlValue, UiDescriptor } from "control-surface/types"
import { MIDI_STOP, NOTE_ON, PLAYBACK_STOP } from "../../commands/commands.ts"
import { EVENT_FRAME, EVENT_LOAD } from "../../events/event-constants.ts"
import { getAudioDestination } from "../audio-destination.ts"
import { subscribeControls } from "../component-ui.ts"
import { changed } from "../device-controls.ts"
import { decodeAudioMedia } from "../media/audio-media.ts"
import {
	AMEN_SOURCE_BARS,
	AMEN_SOURCE_RATE,
	AMEN_STABS,
	renderAmenBreak,
	renderStab
} from "./amenator/amen-synth.ts"
import {
	AMEN_PATTERNS,
	AMEN_PATTERN_STEPS,
	audibleRegion,
	chopPoints,
	guessBars,
	originalSteps,
	patternSteps,
	planStep,
	randomisePattern,
	rotatePattern,
	type AmenStep,
	type Region
} from "./amenator/amen-pattern.ts"
import {
	AMEN_MACHINES,
	AMEN_QUANTISE,
	AMEN_NOTE_MODES,
	AMEN_PAULA_RATES,
	AMEN_RANGES,
	AMEN_SCRATCHES,
	AMEN_STRETCH_MODES,
	DEFAULT_AMENATOR_SETTINGS,
	amenatorSettings,
	type AmenScratch,
	type AmenatorSettings
} from "./amenator/amenator-settings.ts"
import { createAmenatorGui, type AmenatorGui } from "./amenator/amenator-gui.ts"

export const MAX_AMEN_SAMPLE_BYTES = 4 * 1024 * 1024
const MAX_SAMPLE_SECONDS = 60
/** MIDI notes used in keyboard mode. */
export const AMEN_KEYS = {
	scratch: 24,
	chop: 36,
	stab: 72,
	stabRoot: 84,
	stabTop: 96,
	/** Eight bar loops continue their chops above the stabs. */
	moreChops: 97
} as const
const PROCESSOR = "harmoneasy-amenator"
// A plain URL rather than a bundler-specific import, so Vite and Parcel both emit the worklet as its own file.
const processorURL = new URL("./amenator/amenator.worklet.js", import.meta.url).href
const registrations = new WeakMap<AudioContext, Promise<void>>()

interface LoadedBreak {
	channels: Float32Array[]
	rate: number
	builtIn: boolean
}

export default class OutputAmenator extends EventTarget implements IAudioOutput {
	readonly uuid = `Output-Amenator-${crypto.randomUUID()}`
	readonly name = "Amenator"
	readonly description = "Chops, timestretches and scratches an Amen break in time, Amiga style"
	readonly isHidden = false
	readonly requiresConnectionControl = false
	readonly configurationAffectsNoteRouting = false
	readonly output: GainNode
	/** Why the last load or start failed, for the editor. */
	error = ""
	private settings: AmenatorSettings
	private readonly context: AudioContext
	private readonly destination: AudioNode
	private source!: LoadedBreak
	private points: number[] = []
	private node?: AudioWorkletNode
	private connected = true
	private destroyed = false
	private fileRequest = 0
	/** Advances on stop, so presses still waiting for the audio to wake are dropped. */
	private playback = 0
	private lastStep?: number
	private clock?: { step: number; at: number; duration: number }
	private bpm?: number
	private activity = 0
	private fillRequested = false
	private seed = 0x1969
	private gui?: AmenatorGui

	/** Resolves once the worklet is ready and any saved sample is decoded. */
	readonly ready: Promise<void>

	constructor(options: Record<string, any> = {}) {
		super()
		if (!options.audioContext) {
			throw new Error("Amenator requires an audio context")
		}
		if (
			options.sample &&
			(typeof options.sample !== "string" ||
				options.sample.length > Math.ceil(MAX_AMEN_SAMPLE_BYTES / 3) * 4)
		) {
			throw new Error("Saved sample exceeds 4 MB")
		}
		this.context = options.audioContext
		this.settings = amenatorSettings(options)
		this.destination = options.mixer ?? getAudioDestination(this.context)
		this.output = this.context.createGain()
		this.output.gain.value = this.settings.volume
		this.output.connect(this.destination)
		this.useBuiltInBreak()
		this.ready = Promise.all([this.startWorklet(), this.restoreSample()]).then(() => {})
	}

	get options(): AmenatorSettings {
		return { ...this.settings, steps: this.settings.steps.map((step) => ({ ...step })) }
	}
	get isConnected(): boolean {
		return this.connected && !this.destroyed
	}
	get sliceCount(): number {
		return this.points.length - 1
	}
	get slicePoints(): readonly number[] {
		return this.points
	}
	get breakAudio(): Readonly<LoadedBreak> {
		return this.source
	}
	get region(): Region {
		return { start: this.points[0], end: this.points[this.points.length - 1] }
	}
	get bars(): number {
		return this.source.builtIn ? AMEN_SOURCE_BARS : this.settings.bars
	}
	get sourceBpm(): number {
		const { start, end } = this.region
		return (this.bars * 240) / (end - start)
	}
	/** The pattern as written, before chaos and fills. */
	get steps(): AmenStep[] {
		return patternSteps(this.settings.pattern, this.settings.steps)
	}
	hasAudioOutput(): boolean {
		return true
	}
	hasMidiOutput(): boolean {
		return false
	}

	configure(patch: Partial<AmenatorSettings>): void {
		const previous = this.settings
		const next = amenatorSettings(patch as Record<string, unknown>, previous)
		this.settings = next
		this.output.gain.value = next.volume
		const reslice = (["bars", "start", "end", "snap"] as const).some(
			(key) => next[key] !== previous[key]
		)
		if (reslice) {
			this.slice()
			this.dispatchEvent(new Event(EVENT_LOAD))
		}
		if (next.stab !== previous.stab) {
			this.sendStab()
		}
		this.sendSound()
		changed(this)
	}

	/** Write one step, turning the pattern being played into the custom pattern. */
	setStep(index: number, step: AmenStep): void {
		if (!Number.isInteger(index) || index < 0 || index >= AMEN_PATTERN_STEPS) {
			return
		}
		const steps = this.steps
		steps[index] = step
		this.configure({ pattern: "custom", steps })
	}

	/** Generate a new musical jungle chop pattern into custom. */
	randomisePattern(): void {
		this.reshuffle()
		this.configure({
			pattern: "custom",
			steps: randomisePattern(this.sliceCount, this.seed)
		})
	}

	/** Reset the pattern editor back to straight original chops. */
	resetPattern(): void {
		this.configure({ pattern: "custom", steps: originalSteps() })
	}

	/** Rotate the current pattern left or right by `delta` eighth-note steps. */
	rotatePattern(delta: number): void {
		this.configure({ pattern: "custom", steps: rotatePattern(this.steps, delta) })
	}

	/** New random choices for the same chaos amount. */
	reshuffle(): void {
		this.seed = (this.seed + 0x6d2b) >>> 0
	}

	requestFill(): void {
		this.fillRequested = true
	}

	private slice(): void {
		const { channels, rate, builtIn } = this.source
		const duration = channels[0].length / rate
		let start = builtIn ? 0 : Math.min(this.settings.start, duration - 0.1)
		let end = builtIn || !this.settings.end ? duration : Math.min(this.settings.end, duration)
		start = Math.max(0, start)
		if (end - start < 0.1) {
			start = 0
			end = duration
		}
		this.points = chopPoints(
			channels[0],
			rate,
			{ start, end },
			this.bars,
			!builtIn && this.settings.snap
		)
	}

	private useBuiltInBreak(): void {
		this.source = { channels: [renderAmenBreak()], rate: AMEN_SOURCE_RATE, builtIn: true }
		this.slice()
	}

	/** Drop a loaded loop and go back to the synthesised break. */
	resetSample(): void {
		this.fileRequest++
		Object.assign(this.settings, { sample: "", fileName: "", start: 0, end: 0 })
		this.error = ""
		this.useBuiltInBreak()
		this.sendBreak()
		this.dispatchEvent(new Event(EVENT_LOAD))
		changed(this)
	}

	private async decode(bytes: ArrayBuffer): Promise<LoadedBreak> {
		if (bytes.byteLength > MAX_AMEN_SAMPLE_BYTES) {
			throw new Error("Choose a loop smaller than 4 MB")
		}
		const audio = await decodeAudioMedia(this.context, bytes)
		if (audio.duration < 0.5 || audio.duration > MAX_SAMPLE_SECONDS) {
			throw new Error("Choose a loop between half a second and a minute long")
		}
		return {
			channels: Array.from(
				{ length: Math.min(2, audio.numberOfChannels) },
				(_, channel) => new Float32Array(audio.getChannelData(channel))
			),
			rate: audio.sampleRate,
			builtIn: false
		}
	}

	async loadSample(bytes: ArrayBuffer, fileName: string): Promise<void> {
		const request = ++this.fileRequest
		const data = new Uint8Array(bytes.slice(0))
		const source = await this.decode(bytes)
		if (request !== this.fileRequest || this.destroyed) {
			return
		}
		let binary = ""
		for (let at = 0; at < data.length; at += 8192) {
			binary += String.fromCharCode(...data.subarray(at, at + 8192))
		}
		const region = audibleRegion(source.channels[0], source.rate)
		this.source = source
		Object.assign(this.settings, {
			sample: btoa(binary),
			fileName,
			...region,
			bars: guessBars(region.end - region.start)
		})
		this.error = ""
		this.slice()
		this.sendBreak()
		this.dispatchEvent(new Event(EVENT_LOAD))
		changed(this)
	}

	private async restoreSample(): Promise<void> {
		const { sample } = this.settings
		if (!sample) {
			return
		}
		const request = this.fileRequest
		try {
			const bytes = Uint8Array.from(atob(sample), (character) => character.charCodeAt(0))
			const source = await this.decode(bytes.buffer)
			if (request !== this.fileRequest || this.destroyed) {
				return
			}
			this.source = source
			this.slice()
			this.sendBreak()
		} catch (error) {
			this.fail(error)
		}
		this.dispatchEvent(new Event(EVENT_LOAD))
	}

	fail(error: unknown): void {
		this.error = error instanceof Error ? error.message : String(error)
		this.dispatchEvent(new Event(EVENT_LOAD))
	}

	private async startWorklet(): Promise<void> {
		try {
			if (!this.context.audioWorklet) {
				throw new Error(
					"The Amenator requires AudioWorklet support and a secure connection"
				)
			}
			let registration = registrations.get(this.context)
			if (!registration) {
				registration = this.context.audioWorklet.addModule(processorURL)
				registrations.set(this.context, registration)
				registration.catch(() => registrations.delete(this.context))
			}
			await registration
			if (this.destroyed) {
				return
			}
			this.node = new AudioWorkletNode(this.context, PROCESSOR, {
				numberOfInputs: 0,
				numberOfOutputs: 1,
				outputChannelCount: [2]
			})
			this.node.port.onmessage = ({ data }) => {
				if (data.type === "position") {
					this.dispatchEvent(new CustomEvent(EVENT_FRAME, { detail: data }))
				}
			}
			this.node.connect(this.output)
			this.sendSound()
			this.sendBreak()
			this.sendStab()
		} catch (error) {
			this.fail(error)
		}
	}

	private sendSound(): void {
		const { machine, ledFilter, eightBit, paulaRate, width, drive, filter } = this.settings
		this.node?.port.postMessage({
			type: "sound",
			sound: {
				machine,
				led: ledFilter,
				bits: eightBit ? 8 : 0,
				rate: Number(paulaRate),
				width,
				drive,
				filter
			}
		})
	}
	private sendBreak(): void {
		this.node?.port.postMessage({
			type: "sample",
			slot: "break",
			channels: this.source.channels,
			sampleRate: this.source.rate
		})
	}
	private sendStab(): void {
		this.node?.port.postMessage({
			type: "sample",
			slot: "stab",
			channels: [renderStab(this.settings.stab)],
			sampleRate: AMEN_SOURCE_RATE
		})
	}

	private get audible(): boolean {
		return (
			this.isConnected &&
			this.context.state !== "suspended" &&
			this.context.state !== "closed"
		)
	}

	private playChop(
		step: AmenStep,
		at: number,
		duration: number,
		gain: number,
		manual = false
	): void {
		const slice = ((step.slice % this.sliceCount) + this.sliceCount) % this.sliceCount
		const start = this.points[slice]
		const length = this.points[slice + 1] - start
		const { stretch, grain, pitch, decay } = this.settings
		const tune = 2 ** (pitch / 12)
		// The time one chop should occupy at the transport tempo
		const eighth = this.bpm ? 30 / this.bpm : length
		const roll = step.roll ?? 1
		for (let hit = 0; hit < roll; hit++) {
			this.node?.port.postMessage({
				type: "play",
				manual,
				group: "break",
				slot: "break",
				at: at + (hit * duration) / roll,
				duration: duration / roll,
				start,
				length,
				rate: stretch === "repitch" ? (length / eighth) * tune : tune,
				speed: length / eighth,
				grain: stretch === "stretch" ? grain / 1000 : 0,
				decay,
				reverse: step.reverse === true,
				pan: slice % 2 ? 1 : -1,
				gain: gain * (1 - hit * 0.08)
			})
		}
	}

	onClockTick(tick: Readonly<AudioClockTick>): void {
		if (
			!this.audible ||
			!Number.isSafeInteger(tick.step) ||
			tick.step < 0 ||
			!Number.isFinite(tick.bpm) ||
			tick.bpm <= 0 ||
			!Number.isFinite(tick.triggerAt) ||
			!Number.isFinite(tick.stepDuration) ||
			tick.stepDuration <= 0 ||
			tick.step === this.lastStep
		) {
			return
		}
		this.lastStep = tick.step
		this.clock = { step: tick.step, at: tick.triggerAt, duration: tick.stepDuration }
		this.bpm = tick.bpm
		this.activity *= 0.93
		// Chops are eighth notes; the transport ticks in sixteenths
		if (tick.step % 2 || !this.settings.playBreak) {
			return
		}
		const position = tick.step / 2
		const step = planStep({
			pattern: this.settings.pattern,
			custom: this.settings.steps,
			position,
			sliceCount: this.sliceCount,
			chaos: Math.min(1, this.settings.chaos + this.activity * 0.5),
			fill: this.fillRequested,
			seed: this.seed
		})
		if (position % 8 === 7) {
			this.fillRequested = false
		}
		const at = Math.max(this.context.currentTime, tick.triggerAt)
		if (step) {
			this.playChop(step, at, tick.stepDuration * 2, 1)
		}
		this.dispatchEvent(
			new CustomEvent(EVENT_FRAME, { detail: { step: position % AMEN_PATTERN_STEPS } })
		)
	}

	/** Resolves false if playback was stopped while waiting. */
	private async wake(): Promise<boolean> {
		const playback = this.playback
		if (this.context.state === "suspended") {
			await this.context.resume()
		}
		await this.ready
		return this.isConnected && playback === this.playback
	}

	async auditionChop(slice: number, gain = 1, at?: number): Promise<void> {
		if (!(await this.wake()) || slice < 0 || slice >= this.sliceCount) {
			return
		}
		const length = this.points[slice + 1] - this.points[slice]
		const duration =
			this.settings.stretch === "stretch" && this.bpm
				? 30 / this.bpm
				: this.settings.stretch === "repitch" && this.bpm
					? 30 / this.bpm / 2 ** (this.settings.pitch / 12)
					: length / 2 ** (this.settings.pitch / 12)
		let when = Math.max(this.context.currentTime, at ?? 0)
		const clock = this.clock
		if (this.settings.quantise !== "off" && clock && when - clock.at < clock.duration * 4) {
			const interval = 16 / Number(this.settings.quantise)
			const currentStep = clock.step + (when - clock.at) / clock.duration
			const targetStep = Math.ceil((currentStep - 1e-7) / interval) * interval
			when = Math.max(when, clock.at + (targetStep - clock.step) * clock.duration)
		}
		this.playChop({ slice }, when, duration, gain, true)
	}

	async playStab(semitones = 0, gain = 1, at?: number): Promise<void> {
		if (!(await this.wake())) {
			return
		}
		const rate = 2 ** (semitones / 12)
		const length =
			this.settings.stab === "hoover" ||
			this.settings.stab === "reese" ||
			this.settings.stab === "dub"
				? 0.95
				: 0.6
		this.node?.port.postMessage({
			type: "play",
			group: "stab",
			slot: "stab",
			at: Math.max(this.context.currentTime, at ?? 0),
			duration: length / rate,
			start: 0,
			length,
			rate,
			grain: 0,
			pan: 0,
			gain: gain * 0.8
		})
	}

	/** A canned scratch over the quarter note that starts at a chop. */
	async scratch(shape: AmenScratch, slice = 0, gain = 1, at?: number): Promise<void> {
		if (!(await this.wake()) || !Object.hasOwn(AMEN_SCRATCHES, shape)) {
			return
		}
		const from = Math.max(0, Math.min(this.sliceCount - 1, slice))
		const start = this.points[from]
		const length = this.points[Math.min(this.sliceCount, from + 2)] - start
		const beat = 60 / (this.bpm ?? this.sourceBpm)
		this.node?.port.postMessage({
			type: "scratch",
			group: "scratch",
			slot: "break",
			shape,
			at: Math.max(this.context.currentTime, at ?? 0),
			duration: shape === "spinback" || shape === "brake" ? beat * 2 : beat,
			start,
			length,
			gain
		})
	}

	/** Move the record by hand: a time in seconds within the break, or nothing to let go. */
	dragScratch(position?: number): void {
		if (position !== undefined && this.context.state === "suspended") {
			void this.context.resume()
		}
		this.node?.port.postMessage({
			type: "drag",
			slot: "break",
			position: this.isConnected ? position : undefined
		})
	}

	noteOn(note: number, velocity = 100, at?: number): void {
		if (!this.isConnected || !(velocity > 0)) {
			return
		}
		if (this.settings.noteMode === "follow") {
			this.activity = Math.min(1, this.activity + 0.12)
			return
		}
		if (this.settings.noteMode !== "keys") {
			return
		}
		const gain = Math.min(127, velocity) / 127
		const shapes = Object.keys(AMEN_SCRATCHES) as AmenScratch[]
		const lower = AMEN_KEYS.stab - AMEN_KEYS.chop
		const chop =
			note >= AMEN_KEYS.moreChops
				? lower + note - AMEN_KEYS.moreChops
				: note < AMEN_KEYS.stab
					? note - AMEN_KEYS.chop
					: -1
		let played: Promise<void> | undefined
		if (note >= AMEN_KEYS.stab && note <= AMEN_KEYS.stabTop) {
			played = this.playStab(note - AMEN_KEYS.stabRoot, gain, at)
		} else if (chop >= 0 && chop < this.sliceCount) {
			played = this.auditionChop(chop, gain, at)
		} else if (note >= AMEN_KEYS.scratch && note < AMEN_KEYS.scratch + shapes.length) {
			played = this.scratch(shapes[note - AMEN_KEYS.scratch], 0, gain, at)
		}
		void played?.catch((error) => this.fail(error))
	}
	noteOff(_note: number): void {}
	getNoteKey(command: IAudioCommand): string {
		return `${command.channel}:${command.number}`
	}
	sendCommand(command: IAudioCommand): void {
		if (command.type === NOTE_ON) {
			this.noteOn(command.number, command.velocity, command.audioTime)
		} else if (command.type === MIDI_STOP || command.type === PLAYBACK_STOP) {
			this.stopClock()
		}
	}
	stopClock(): void {
		this.playback++
		this.lastStep = undefined
		this.clock = undefined
		this.bpm = undefined
		this.activity = 0
		this.fillRequested = false
		this.node?.port.postMessage({ type: "stop" })
		this.dispatchEvent(new CustomEvent(EVENT_FRAME, { detail: { step: -1, level: 0 } }))
	}
	allNotesOff(): void {
		this.stopClock()
	}

	getUiDescriptor(): UiDescriptor {
		const select = (id: string, label: string, choices: Record<string, string>) => ({
			id,
			label,
			widget: "select" as const,
			choices: Object.entries(choices).map(([value, name]) => ({ label: name, value }))
		})
		const range = (
			id: keyof typeof AMEN_RANGES,
			label: string,
			step: number
		): ControlDescriptor => ({
			id,
			label,
			widget: id === "volume" ? "slider" : "dial",
			min: AMEN_RANGES[id][0],
			max: AMEN_RANGES[id][1],
			step,
			defaultValue: DEFAULT_AMENATOR_SETTINGS[id]
		})
		const toggle = (id: string, label: string): ControlDescriptor => ({
			id,
			label,
			widget: "toggle"
		})
		return {
			title: this.name,
			controls: [
				select("pattern", "Pattern", AMEN_PATTERNS),
				select("quantise", "Chop quantise", AMEN_QUANTISE),
				select("stretch", "Stretch", AMEN_STRETCH_MODES),
				range("volume", "Volume", 0.01),
				range("pitch", "Pitch", 1),
				range("decay", "Chop tightness", 0.01),
				range("filter", "DJ filter", 0.01),
				range("drive", "Drive", 0.01),
				range("chaos", "Chaos", 0.01),
				range("grain", "Stretch cycle (ms)", 1),
				range("width", "Stereo width", 0.01),
				select("machine", "Machine", AMEN_MACHINES),
				select("paulaRate", "Replay rate", AMEN_PAULA_RATES),
				toggle("eightBit", "8-bit"),
				toggle("ledFilter", "LED filter"),
				toggle("playBreak", "Play with transport"),
				select("stab", "Stab", AMEN_STABS),
				select("noteMode", "Incoming notes", AMEN_NOTE_MODES),
				{ id: "fill", label: "Fill", widget: "button" }
			]
		}
	}
	getControlValue(id: string): ControlValue | undefined {
		const value = this.settings[id as keyof AmenatorSettings]
		return Array.isArray(value) ? undefined : value
	}
	setControlValue(id: string, value: ControlValue): void {
		if (id === "fill") {
			this.requestFill()
		} else {
			this.configure({ [id]: value })
		}
	}
	subscribeControls(listener: () => void): () => void {
		return subscribeControls(this, listener)
	}

	async connect(): Promise<void> {
		if (!this.destroyed && !this.connected) {
			this.output.connect(this.destination)
			this.connected = true
		}
	}
	async disconnect(): Promise<void> {
		this.stopClock()
		this.output.disconnect()
		this.connected = false
	}
	async createGui(): Promise<HTMLElement> {
		this.gui ??= createAmenatorGui(this)
		return this.gui.element
	}
	async destroyGui(): Promise<void> {
		this.gui?.dispose()
		this.gui = undefined
	}
	destroy(): void {
		if (this.destroyed) {
			return
		}
		void this.disconnect()
		this.destroyed = true
		this.fileRequest++
		this.node?.port.postMessage({ type: "destroy" })
		this.node?.disconnect()
		this.node?.port.close()
		this.node = undefined
		void this.destroyGui()
	}
}
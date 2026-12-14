import type { IAudioOutput } from "./output-interface"
import type { IAudioCommand } from "../../commands/audio-command-interface"
import {
	MIDI_STOP,
	PLAYBACK_STOP,
	NOTE_ON,
	NOTE_OFF,
	CONTROL_CHANGE,
	PITCH_BEND
} from "../../commands/commands"
import {
	EVENT_CONFIGURATION_CHANGED,
	EVENT_CONTROL_SCHEMA_CHANGED
} from "../../events/event-constants"
import { getAudioDestination } from "../audio-destination"
import { loadCaptureWorklet } from "../inputs/load-capture-worklet"
import {
	action,
	bounded,
	devicePanel,
	gadgetSelect,
	gadgetSwitch,
	numberControl
} from "../device-controls"
import { musicalCommand } from "../event-clip"
import registerGuitarProcessor from "../../instruments/guitar/processor.js"
import {
	GUITAR_ARTICULATIONS,
	GUITAR_CABINETS,
	GUITAR_HAND_POSITIONS,
	GUITAR_LEGATO_MODES,
	GUITAR_MODELS,
	GUITAR_PLUCKS,
	GUITAR_STRUM_DIRECTIONS,
	GUITAR_TUNINGS,
	findGuitarModel,
	findGuitarPluck,
	findGuitarTuning,
	type GuitarArticulation,
	type GuitarCabinetId,
	type GuitarLegatoMode,
	type GuitarStrumDirection
} from "../../instruments/guitar/models"

const PROCESSOR_NAME = "harmoneasy-guitar"
const CHANNELS = 16
/** Deepest finger vibrato from the modulation wheel, in cents */
const VIBRATO_DEPTH = 35
/** Chord progression cycled by the audition button, lowest string first */
const AUDITION_CHORDS = [
	[43, 47, 50, 55, 59, 67], // G major
	[40, 47, 52, 55, 59, 64], // E minor
	[48, 52, 55, 60, 64], // C major
	[50, 57, 62, 66] // D major
]

export interface GuitarOutputSettings {
	/** Instrument id from GUITAR_MODELS */
	model: string
	/** Tuning id from GUITAR_TUNINGS */
	tuning: string
	capo: number
	/** Picking style id from GUITAR_PLUCKS */
	pluck: string
	/** Where the string is plucked, as a fraction of its length from the bridge */
	pickPosition: number
	/** Nominal milliseconds from first to last string */
	strum: number
	strumDirection: GuitarStrumDirection
	/** Velocity-dependent timing and pick accents */
	strumFeel: number
	/** Maximum number of treble strings swept on the return stroke */
	upstrokeStrings: number
	articulation: GuitarArticulation
	/** Fret the hand plays around, or -1 to follow the music */
	handPosition: number
	/** How overlapping notes on the same string connect without re-picking */
	legato: GuitarLegatoMode
	palmMute: number
	/** Ignore note releases, so strings ring until played again */
	letRing: boolean
	/** 0.5 plays the instrument as built */
	brightness: number
	/** Scales how long notes ring */
	sustain: number
	/** Level of the body resonances */
	body: number
	/** How strongly unplayed strings ring in sympathy */
	sympathetic: number
	fretNoise: number
	stringAge: number
	fretRattle: number
	cabinet: GuitarCabinetId
	/** Neck to soundhole, or speaker centre to edge */
	micPosition: number
	/** Distance in centimetres */
	micDistance: number
	/** Amplifier overdrive, 0 to 1 */
	drive: number
	/** Room or spring reverb mix, 0 to 1 */
	reverb: number
	/** Stereo spread of the strings */
	width: number
	volume: number
	pitchBendRange: number
}

type GuitarOptions = Partial<GuitarOutputSettings> & {
	audioContext: AudioContext
	mixer?: AudioNode
}

const DIRECTIONS = GUITAR_STRUM_DIRECTIONS.map(({ id }) => id) as GuitarStrumDirection[]
const LEGATO_MODES = GUITAR_LEGATO_MODES.map(({ id }) => id) as GuitarLegatoMode[]
const HAND_POSITIONS: number[] = GUITAR_HAND_POSITIONS.map(({ value }) => value)

function sanitise(
	patch: Partial<GuitarOutputSettings>,
	current: GuitarOutputSettings
): GuitarOutputSettings {
	const model = findGuitarModel(patch.model ?? current.model).id
	const modelChanged = model !== current.model
	const modelData = findGuitarModel(model)
	const handPosition = Math.round(bounded(patch.handPosition, current.handPosition, -1, 12))
	return {
		model,
		tuning: findGuitarTuning(patch.tuning ?? current.tuning).id,
		capo: Math.round(bounded(patch.capo, current.capo, 0, 12)),
		pluck: findGuitarPluck(patch.pluck ?? current.pluck).id,
		pickPosition: bounded(patch.pickPosition, current.pickPosition, 0.04, 0.5),
		strum: bounded(patch.strum, current.strum, 0, 120),
		strumFeel: bounded(patch.strumFeel, current.strumFeel, 0, 1),
		upstrokeStrings: Math.round(bounded(patch.upstrokeStrings, current.upstrokeStrings, 1, 6)),
		articulation:
			GUITAR_ARTICULATIONS.find(({ id }) => id === patch.articulation)?.id ??
			current.articulation,
		strumDirection: DIRECTIONS.includes(patch.strumDirection as GuitarStrumDirection)
			? (patch.strumDirection as GuitarStrumDirection)
			: current.strumDirection,
		handPosition: HAND_POSITIONS.includes(handPosition) ? handPosition : current.handPosition,
		legato: LEGATO_MODES.includes(patch.legato as GuitarLegatoMode)
			? (patch.legato as GuitarLegatoMode)
			: current.legato,
		palmMute: bounded(patch.palmMute, current.palmMute, 0, 1),
		letRing: typeof patch.letRing === "boolean" ? patch.letRing : current.letRing,
		brightness: bounded(patch.brightness, current.brightness, 0, 1),
		sustain: bounded(patch.sustain, current.sustain, 0.25, 3),
		body: bounded(patch.body, current.body, 0, 2),
		sympathetic: bounded(patch.sympathetic, current.sympathetic, 0, 1),
		fretNoise: bounded(patch.fretNoise, current.fretNoise, 0, 1),
		stringAge: bounded(patch.stringAge, current.stringAge, 0, 1),
		fretRattle: bounded(patch.fretRattle, current.fretRattle, 0, 2),
		cabinet: GUITAR_CABINETS.find(({ id }) => id === patch.cabinet)?.id ?? current.cabinet,
		micPosition: bounded(patch.micPosition, current.micPosition, 0, 1),
		micDistance: bounded(patch.micDistance, current.micDistance, 5, 100),
		// A new instrument brings its own amplifier and ambience unless chosen explicitly
		drive: bounded(patch.drive, modelChanged ? modelData.drive : current.drive, 0, 1),
		reverb: bounded(patch.reverb, modelChanged ? modelData.reverb : current.reverb, 0, 1),
		width: bounded(patch.width, current.width, 0, 1),
		volume: bounded(patch.volume, current.volume, 0, 2),
		pitchBendRange: bounded(patch.pitchBendRange, current.pitchBendRange, 0, 24)
	}
}

const DEFAULTS: GuitarOutputSettings = {
	model: GUITAR_MODELS[0].id,
	tuning: GUITAR_TUNINGS[0].id,
	capo: 0,
	pluck: GUITAR_PLUCKS[0].id,
	pickPosition: 0.14,
	strum: 22,
	strumDirection: "alternate",
	strumFeel: 0.55,
	upstrokeStrings: 6,
	articulation: "normal",
	handPosition: -1,
	legato: "off",
	palmMute: 0,
	letRing: false,
	brightness: 0.5,
	sustain: 1,
	body: 1,
	sympathetic: 0.6,
	fretNoise: 0.4,
	stringAge: 0,
	fretRattle: 1,
	cabinet: "auto",
	micPosition: 0.5,
	micDistance: 25,
	drive: GUITAR_MODELS[0].drive,
	reverb: GUITAR_MODELS[0].reverb,
	width: 0.6,
	volume: 0.8,
	pitchBendRange: 2
}

/**
 * A physically modelled guitar: digital-waveguide strings fretted by a simulated hand,
 * strummed, coupled at the bridge, and heard through a resonant body or a pickup and amp.
 * Each MIDI channel keeps its own bend, vibrato and level, but all share the six strings,
 * so like a real guitar it plays at most one note per string.
 */
export default class OutputGuitar extends EventTarget implements IAudioOutput {
	readonly uuid = `Output-Guitar-${crypto.randomUUID()}`
	readonly name = "Guitar"
	readonly description = "Physically modelled acoustic, classical, 12-string and electric guitars"
	readonly isHidden = false
	readonly requiresConnectionControl = false
	readonly configurationAffectsNoteRouting = false
	readonly output: GainNode
	private readonly context: AudioContext
	private settings: GuitarOutputSettings
	private node?: AudioWorkletNode
	private loading?: Promise<AudioWorkletNode>
	private volumes = new Float32Array(CHANNELS).fill(1)
	private expressions = new Float32Array(CHANNELS).fill(1)
	private vibratos = new Float32Array(CHANNELS)
	/** Messages sent while the worklet loads, kept in order so releases follow their notes */
	private pending: Record<string, unknown>[] = []
	private sustained = new Set<number>()
	private released = new Set<string>()
	private connected = true
	private destroyed = false
	private generation = 0
	private gui?: HTMLElement
	/** Moves each control to the current settings after a change made elsewhere */
	private refreshers: (() => void)[] = []
	private auditionStep = 0
	private auditionTimer?: ReturnType<typeof setTimeout>
	private auditionChord?: readonly number[]

	constructor(options: GuitarOptions) {
		super()
		if (!options?.audioContext) {
			throw new Error("Guitar requires an audio context")
		}
		this.context = options.audioContext
		const initialModel = findGuitarModel(options.model)
		this.settings = sanitise(options, {
			...DEFAULTS,
			model: initialModel.id,
			drive: initialModel.drive,
			reverb: initialModel.reverb
		})
		this.output = this.context.createGain()
		this.output.gain.value = this.settings.volume
		this.output.connect(options.mixer ?? getAudioDestination(this.context))
	}
	get isConnected(): boolean {
		return this.connected && !this.destroyed
	}
	get options(): GuitarOutputSettings {
		return { ...this.settings }
	}
	/** Performance widgets show the highest string first and count frets from the capo. */
	get guitarLayout() {
		const { tuning, capo, model } = this.settings
		return {
			tuning: findGuitarTuning(tuning)
				.notes.map((note) => note + capo)
				.reverse(),
			frets: findGuitarModel(model).frets - capo
		}
	}
	hasAudioOutput(): boolean {
		return true
	}
	hasMidiOutput(): boolean {
		return false
	}
	configure(patch: Partial<GuitarOutputSettings>): void {
		const previous = this.settings
		this.settings = sanitise(patch, this.settings)
		this.output.gain.value = this.settings.volume
		this.post(this.settingsMessage())
		for (const refresh of this.refreshers) {
			refresh()
		}
		this.dispatchEvent(new Event(EVENT_CONFIGURATION_CHANGED))
		if (
			previous.tuning !== this.settings.tuning ||
			previous.capo !== this.settings.capo ||
			previous.model !== this.settings.model
		) {
			this.dispatchEvent(new Event(EVENT_CONTROL_SCHEMA_CHANGED))
		}
	}
	/** Everything the worklet needs, with ids resolved to their data */
	private settingsMessage(): Record<string, unknown> {
		const settings = this.settings
		return {
			type: "settings",
			value: {
				...settings,
				model: findGuitarModel(settings.model),
				cabinet: GUITAR_CABINETS.find(({ id }) => id === settings.cabinet)?.cabinet,
				tuning: findGuitarTuning(settings.tuning).notes,
				pluck: findGuitarPluck(settings.pluck),
				strum: settings.strum / 1000
			}
		}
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
			return Promise.reject(new Error("Guitar has been destroyed"))
		}
		if (this.node) {
			return Promise.resolve(this.node)
		}
		return (this.loading ??= (async () => {
			await loadCaptureWorklet(
				this.context,
				PROCESSOR_NAME,
				`(${registerGuitarProcessor.toString()})(${JSON.stringify({ name: PROCESSOR_NAME })})`
			)
			if (this.destroyed) {
				throw new Error("Guitar has been destroyed")
			}
			const node = new AudioWorkletNode(this.context, PROCESSOR_NAME, {
				numberOfInputs: 0,
				numberOfOutputs: 1,
				outputChannelCount: [2]
			})
			node.connect(this.output)
			this.node = node
			// Settings and channel state go ahead of any queued notes
			node.port.postMessage(this.settingsMessage())
			for (let channel = 0; channel < CHANNELS; channel++) {
				this.postGain(channel)
				if (this.vibratos[channel]) {
					node.port.postMessage({
						type: "vibrato",
						channel,
						value: this.vibratos[channel]
					})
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
	private postGain(channel: number): void {
		const value = this.volumes[channel] * this.expressions[channel]
		if (value !== 1) {
			this.post({ type: "gain", channel, value })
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
		await this.initialize()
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
		if (!this.isConnected) {
			return
		}
		const channel = Math.round(bounded(command.channel, 1, 1, CHANNELS)) - 1
		const note = command.number
		const time = this.timeOf(command)
		if (command.type === NOTE_OFF || (command.type === NOTE_ON && command.velocity <= 0)) {
			if (this.sustained.has(channel)) {
				this.released.add(`${channel}:${note}`)
			} else {
				this.post({ type: "off", channel, note, time })
			}
			return
		}
		if (command.type === CONTROL_CHANGE) {
			this.control(channel, command.number, command.value, time)
			return
		}
		if (command.type === PITCH_BEND) {
			const value =
				((bounded(command.value ?? command.pitchBend, 8192, 0, 16383) - 8192) / 8192) *
				this.settings.pitchBendRange
			this.post({ type: "bend", channel, value, time })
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
		this.released.delete(`${channel}:${note}`)
		if (this.context.state === "suspended") {
			void this.context.resume()
		}
		// Start loading before queueing so a release sent meanwhile is queued behind its note
		const ready = this.node ? undefined : this.initialize()
		this.post({
			type: "on",
			channel,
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
		channel: number,
		controller: number,
		value: number,
		time = this.context.currentTime
	): void {
		if (controller === 64) {
			if (value >= 64) {
				this.sustained.add(channel)
				return
			}
			this.sustained.delete(channel)
			for (const id of this.released) {
				const [held, note] = id.split(":").map(Number)
				if (held === channel) {
					this.post({ type: "off", channel, note, time })
					this.released.delete(id)
				}
			}
		} else if (controller === 1) {
			this.vibratos[channel] = (bounded(value, 0, 0, 127) / 127) * VIBRATO_DEPTH
			this.post({ type: "vibrato", channel, value: this.vibratos[channel], time })
		} else if (controller === 120 || controller === 123) {
			this.sustained.delete(channel)
			for (const id of this.released) {
				if (id.startsWith(`${channel}:`)) {
					this.released.delete(id)
				}
			}
			this.vibratos[channel] = 0
			this.post({ type: "panic", channel })
		} else if (controller === 7 || controller === 11) {
			;(controller === 7 ? this.volumes : this.expressions)[channel] =
				bounded(value, 127, 0, 127) / 127
			this.post({
				type: "gain",
				channel,
				value: this.volumes[channel] * this.expressions[channel],
				time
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
		this.vibratos.fill(0)
		// Notes still waiting for the worklet must never start
		this.pending = this.pending.filter((message) => message.type === "settings")
		this.post({ type: "panic" })
	}
	/** Strums chords from a progression so the instrument can be heard without a controller. */
	private async audition(): Promise<void> {
		if (this.auditionTimer !== undefined) {
			clearTimeout(this.auditionTimer)
			this.auditionTimer = undefined
			if (this.auditionChord) {
				for (const number of this.auditionChord) {
					this.noteOff(number)
				}
			}
		}
		const chord = AUDITION_CHORDS[this.auditionStep++ % AUDITION_CHORDS.length]
		this.auditionChord = chord
		const start = this.context.currentTime + 0.05
		for (const number of chord) {
			await this.sendCommand(
				musicalCommand({
					type: NOTE_ON,
					number,
					velocity: 96,
					channel: 1,
					audioTime: start
				})
			)
		}
		this.auditionTimer = setTimeout(() => {
			this.auditionTimer = undefined
			this.auditionChord = undefined
			for (const number of chord) {
				this.noteOff(number)
			}
		}, 2200)
	}
	async createGui(): Promise<HTMLElement> {
		if (this.gui) {
			return this.gui
		}
		const gui = devicePanel()
		const settings = () => this.settings
		const group = (legend: string) => {
			const fieldset = document.createElement("fieldset")
			const caption = document.createElement("legend")
			caption.textContent = legend
			fieldset.append(caption)
			gui.append(fieldset)
			return fieldset
		}
		const select = (
			parent: HTMLElement,
			text: string,
			choices: { name: string; value: string }[],
			read: () => string,
			change: (value: string) => void
		) => {
			const control = gadgetSelect(text, choices, read(), change)
			parent.append(control.host)
			this.refreshers.push(() => control.set(read()))
		}
		const slider = (
			parent: HTMLElement,
			text: string,
			key: keyof GuitarOutputSettings,
			min: number,
			max: number,
			step: number
		) => {
			const input = numberControl(
				parent,
				text,
				settings()[key] as number,
				min,
				max,
				(value) => this.configure({ [key]: value }),
				step
			)
			// Give surface and MIDI bindings a stable identity independent of the label.
			input.dataset.midiControl = key
			input.setAttribute("aria-label", text)
			this.refreshers.push(() => {
				input.value = String(settings()[key])
			})
		}

		const instrument = group("Instrument")
		select(
			instrument,
			"Guitar",
			GUITAR_MODELS.map(({ id, name }) => ({ name, value: id })),
			() => settings().model,
			(model) => this.configure({ model })
		)
		select(
			instrument,
			"Tuning",
			GUITAR_TUNINGS.map(({ id, name }) => ({ name, value: id })),
			() => settings().tuning,
			(tuning) => this.configure({ tuning })
		)
		slider(instrument, "Capo", "capo", 0, 12, 1)
		action(instrument, "Strum a chord", () => this.audition())

		const hands = group("Hands")
		select(
			hands,
			"Picking",
			GUITAR_PLUCKS.map(({ id, name }) => ({ name, value: id })),
			() => settings().pluck,
			(pluck) => this.configure({ pluck })
		)
		select(
			hands,
			"Articulation",
			GUITAR_ARTICULATIONS.map(({ id, name }) => ({ name, value: id })),
			() => settings().articulation,
			(articulation) => this.configure({ articulation: articulation as GuitarArticulation })
		)
		select(
			hands,
			"Fretting hand",
			GUITAR_HAND_POSITIONS.map(({ value, name }) => ({ name, value: String(value) })),
			() => String(settings().handPosition),
			(value) => this.configure({ handPosition: Number(value) })
		)
		select(
			hands,
			"Legato",
			GUITAR_LEGATO_MODES.map(({ id, name }) => ({ name, value: id })),
			() => settings().legato,
			(legato) => this.configure({ legato: legato as GuitarLegatoMode })
		)
		slider(hands, "Pick position", "pickPosition", 0.04, 0.5, 0.01)
		slider(hands, "Palm mute", "palmMute", 0, 1, 0.01)
		const strokes = group("Strumming")
		select(
			strokes,
			"Strum direction",
			GUITAR_STRUM_DIRECTIONS.map(({ id, name }) => ({ name, value: id })),
			() => settings().strumDirection,
			(strumDirection) =>
				this.configure({ strumDirection: strumDirection as GuitarStrumDirection })
		)
		slider(strokes, "Full sweep (ms)", "strum", 0, 120, 1)
		slider(strokes, "Timing and accents", "strumFeel", 0, 1, 0.01)
		slider(strokes, "Strings on upstroke", "upstrokeStrings", 1, 6, 1)
		const ring = gadgetSwitch("Let strings ring", settings().letRing, (letRing) =>
			this.configure({ letRing })
		)
		hands.append(ring.host)
		this.refreshers.push(() => {
			if (ring.control.checked !== settings().letRing) {
				ring.control.checked = settings().letRing
			}
		})

		const tone = group("Tone")
		slider(tone, "Brightness", "brightness", 0, 1, 0.01)
		slider(tone, "Sustain", "sustain", 0.25, 3, 0.01)
		slider(tone, "Body resonance", "body", 0, 2, 0.01)
		slider(tone, "Sympathetic strings", "sympathetic", 0, 1, 0.01)
		slider(tone, "Fret noise", "fretNoise", 0, 1, 0.01)
		slider(tone, "Fret rattle", "fretRattle", 0, 2, 0.01)
		slider(tone, "String age", "stringAge", 0, 1, 0.01)

		const studio = group("Amp and microphones")
		select(
			studio,
			"Speaker cabinet",
			GUITAR_CABINETS.map(({ id, name }) => ({ name, value: id })),
			() => settings().cabinet,
			(cabinet) => this.configure({ cabinet: cabinet as GuitarCabinetId })
		)
		slider(studio, "Amp drive", "drive", 0, 1, 0.01)
		slider(studio, "Mic position", "micPosition", 0, 1, 0.01)
		slider(studio, "Mic distance (cm)", "micDistance", 5, 100, 1)
		slider(studio, "Reverb", "reverb", 0, 1, 0.01)
		const placement = document.createElement("small")
		const describeMic = () => {
			const { cabinet, model, drive } = settings()
			placement.textContent =
				cabinet !== "auto" || findGuitarModel(model).cabinet || drive > 0
					? "Move the mic from the bright speaker centre (0) to the warmer cone edge (1)."
					: "Move the mic from the clear neck joint (0) to the fuller soundhole (1)."
		}
		describeMic()
		this.refreshers.push(describeMic)
		studio.append(placement)

		const output = group("Output")
		slider(output, "Volume", "volume", 0, 2, 0.01)
		slider(output, "Stereo width", "width", 0, 1, 0.01)
		slider(output, "Pitch bend (semitones)", "pitchBendRange", 0, 24, 1)

		this.gui = gui
		return gui
	}
	async destroyGui(): Promise<void> {
		this.gui?.remove()
		this.gui = undefined
		this.refreshers = []
	}
	destroy(): void {
		if (this.destroyed) {
			return
		}
		this.destroyed = true
		this.connected = false
		if (this.auditionTimer !== undefined) {
			clearTimeout(this.auditionTimer)
			this.auditionTimer = undefined
		}
		this.allNotesOff()
		this.post({ type: "destroy" })
		this.node?.disconnect()
		this.node?.port.close()
		this.node = undefined
		this.output.disconnect()
		void this.destroyGui()
	}
}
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
import { CHANNEL_PRESSURE, POLYPHONIC_PRESSURE } from "../../midi/midi-command-conversion"
import { EVENT_CONFIGURATION_CHANGED } from "../../events/event-constants"
import { getAudioDestination } from "../audio-destination"
import { loadCaptureWorklet } from "../inputs/load-capture-worklet"
import { action, bounded, devicePanel, gadgetSelect, numberControl } from "../device-controls"
import { musicalCommand } from "../event-clip"
import { VIOLIN_MODELS, loadViolinProgram } from "../../instruments/violin/models"
import register from "../../instruments/violin/processor.js"

const PROCESSOR_NAME = "harmoneasy-violin"
const CUSTOM_TONE = "Custom"

// The knobs of the original page with their Faust control, range, step and unit
const controls = {
	pressure: ["Bow pressure (%)", "Bow/Bow_pressure", 0, 100, 1],
	velocity: ["Bow velocity (%)", "Bow/Bow_velocity", 0, 100, 1],
	position: ["Bow position (%)", "Bow/Bow_position", 2, 25, 0.1],
	vibratoRate: ["Vibrato rate (Hz)", "Left_hand/Vibrato_rate", 0, 10, 0.1],
	vibratoDepth: ["Vibrato depth (cents)", "Left_hand/Vibrato_depth", 0, 100, 1],
	resonance: ["Resonance (%)", "Instrument/Resonance", 0, 100, 1],
	noise: ["Bow noise (%)", "Bow/Bow_noise", 0, 100, 1],
	damping: ["Damping (%)", "Instrument/Damping", 0, 100, 1],
	reverb: ["Reverb (%)", "Instrument/Reverb", 0, 30, 1],
	volume: ["Volume (%)", "Instrument/Volume", 0, 100, 1]
} as const
type Knob = keyof typeof controls
const knobs = Object.keys(controls) as Knob[]

const tone = (...values: number[]) =>
	Object.fromEntries(values.map((value, i) => [knobs[i], value])) as Partial<Record<Knob, number>>
/** The playing styles of the original page; reverb and volume keep their value. */
export const VIOLIN_TONES: Record<string, Partial<Record<Knob, number>>> = {
	Natural: tone(50, 55, 11, 5.6, 20, 85, 25, 30),
	Warm: tone(45, 52, 14, 5.2, 20, 95, 18, 42),
	Bright: tone(58, 62, 7.5, 6, 20, 80, 26, 14),
	Soft: tone(44, 38, 13.4, 4.9, 14, 92, 32, 46),
	Aggressive: tone(70, 82, 8, 6.5, 30, 82, 42, 18)
}
export const VIOLIN_STYLES = ["Bowed", "Tremolo", "Pizzicato"]

const defaults = {
	model: VIOLIN_MODELS[0].name,
	style: VIOLIN_STYLES[0],
	...(VIOLIN_TONES.Natural as Record<Knob, number>),
	reverb: 0,
	volume: 75
}
type Settings = typeof defaults
type Options = Partial<Settings> & { audioContext: AudioContext; mixer?: AudioNode }

function sanitise(patch: Partial<Settings>, current: Settings): Settings {
	const next = { ...current }
	if (patch.style && VIOLIN_STYLES.includes(patch.style)) {
		next.style = patch.style
	}
	if (patch.model && VIOLIN_MODELS.some(({ name }) => name === patch.model)) {
		next.model = patch.model
	}
	for (const key of knobs) {
		const [, , min, max] = controls[key]
		next[key] = bounded(patch[key], current[key], min, max)
	}
	return next
}

export default class OutputViolin extends EventTarget implements IAudioOutput {
	readonly uuid = `Output-Violin-${crypto.randomUUID()}`
	readonly name = "Violin"
	readonly description = "Physically modelled violin, viola, cello and double bass"
	readonly isHidden = false
	readonly requiresConnectionControl = false
	readonly configurationAffectsNoteRouting = false
	readonly output: GainNode
	private readonly context: AudioContext
	private settings: Settings
	private node?: AudioWorkletNode
	/** Name of the model that `node` plays; it differs from the settings while another one loads */
	private loaded?: string
	private loading?: Promise<void>
	private pending: Record<string, unknown>[] = []
	private connected = true
	private destroyed = false
	private gui?: HTMLElement
	private refreshers: (() => void)[] = []

	constructor(options: Options) {
		super()
		this.context = options.audioContext
		this.settings = sanitise(options, defaults)
		this.output = this.context.createGain()
		this.output.connect(options.mixer ?? getAudioDestination(this.context))
	}
	get isConnected() {
		return this.connected && !this.destroyed
	}
	private get model() {
		return VIOLIN_MODELS.find(({ name }) => name === this.settings.model) ?? VIOLIN_MODELS[0]
	}
	private get tone() {
		const match = Object.entries(VIOLIN_TONES).find(([, values]) =>
			Object.entries(values).every(([key, value]) => this.settings[key as Knob] === value)
		)
		return match?.[0] ?? CUSTOM_TONE
	}
	private get processorSettings() {
		return {
			style: this.settings.style,
			controls: Object.fromEntries(knobs.map((key) => [controls[key][1], this.settings[key]]))
		}
	}
	get options() {
		return { ...this.settings }
	}
	hasAudioOutput() {
		return true
	}
	hasMidiOutput() {
		return false
	}
	configure(patch: Partial<Settings>) {
		this.settings = sanitise(patch, this.settings)
		this.node?.port.postMessage({ type: "settings", value: this.processorSettings })
		if (this.node && this.loaded !== this.settings.model) {
			this.initialize()?.catch((error) =>
				console.error(`Could not load the ${this.settings.model}`, error)
			)
		}
		for (const refresh of this.refreshers) {
			refresh()
		}
		this.dispatchEvent(new Event(EVENT_CONFIGURATION_CHANGED))
	}
	private initialize() {
		if (this.destroyed || this.loaded === this.settings.model) {
			return
		}
		return (this.loading ??= this.load()
			.catch((error) => {
				this.pending = []
				throw error
			})
			.finally(() => {
				this.loading = undefined
			}))
	}
	private async load() {
		let model, program
		do {
			model = this.model
			;[program] = await Promise.all([
				loadViolinProgram(model.id),
				loadCaptureWorklet(
					this.context,
					PROCESSOR_NAME,
					`(${register.toString()})(${JSON.stringify({ name: PROCESSOR_NAME })})`
				)
			])
			if (this.destroyed) {
				return
			}
		} while (model !== this.model)
		// Each instrument is its own module, so it gets its own node. The one it replaces rings out.
		const node = new AudioWorkletNode(this.context, PROCESSOR_NAME, {
			numberOfInputs: 0,
			numberOfOutputs: 1,
			outputChannelCount: [2],
			processorOptions: { program, low: model.low, settings: this.processorSettings }
		})
		node.connect(this.output)
		this.node?.port.postMessage({ type: "destroy" })
		this.node = node
		this.loaded = model.name
		for (const message of this.pending.splice(0)) {
			node.port.postMessage(message)
		}
	}
	async connect() {
		if (this.destroyed) {
			return
		}
		this.connected = true
		if (this.context.state === "suspended") {
			await this.context.resume()
		}
		await this.initialize()
	}
	async disconnect() {
		this.connected = false
		this.allNotesOff()
	}
	getNoteKey(command: IAudioCommand) {
		return `${command.channel}:${command.number}`
	}
	async sendCommand(command: IAudioCommand) {
		if (command.type === MIDI_STOP || command.type === PLAYBACK_STOP) {
			return this.allNotesOff()
		}
		if (!this.isConnected) {
			return
		}
		const { type, number, velocity, audioTime } = command
		const channel = Math.round(bounded(command.channel, 1, 1, 16)) - 1
		const time = Math.max(this.context.currentTime, Number.isFinite(audioTime) ? audioTime! : 0)
		const value = bounded(command.value, 0, 0, 127) / 127
		let message
		if (type === NOTE_ON || type === NOTE_OFF) {
			if (!Number.isInteger(number) || number < 0 || number > 127) {
				return
			}
			const on = type === NOTE_ON && Number.isFinite(velocity) && velocity > 0
			if (on && this.context.state === "suspended") {
				void this.context.resume()
			}
			message = { type: on ? "on" : "off", velocity: bounded(velocity, 0, 0, 127) / 127 }
		} else if (type === CONTROL_CHANGE) {
			if (![1, 2, 7, 11, 120, 121, 123].includes(number)) {
				return
			}
			message = { type: "cc", value }
		} else if (type === PITCH_BEND) {
			message = {
				type: "bend",
				value: (bounded(command.value ?? command.pitchBend, 8192, 0, 16383) - 8192) / 4096
			}
		} else if (type === CHANNEL_PRESSURE || type === POLYPHONIC_PRESSURE) {
			message = { type: type === CHANNEL_PRESSURE ? "pressure" : "poly", value }
		} else {
			return
		}
		const event = { ...message, channel, number, time }
		if (this.node && this.loaded === this.settings.model) {
			this.node.port.postMessage(event)
		} else {
			this.pending.push(event)
			await this.initialize()
		}
	}
	noteOn(number: number, velocity = 100) {
		return this.sendCommand(musicalCommand({ type: NOTE_ON, number, velocity, channel: 1 }))
	}
	noteOff(number: number) {
		void this.sendCommand(musicalCommand({ type: NOTE_OFF, number, channel: 1 }))
	}
	allNotesOff() {
		this.pending = []
		this.node?.port.postMessage({ type: "panic" })
	}
	async createGui() {
		if (this.gui) {
			return this.gui
		}
		const gui = devicePanel()
		const model = gadgetSelect(
			"Instrument",
			VIOLIN_MODELS.map(({ name }) => ({ name, value: name })),
			this.settings.model,
			(model) => this.configure({ model })
		)
		const style = gadgetSelect(
			"Articulation",
			VIOLIN_STYLES.map((name) => ({ name, value: name })),
			this.settings.style,
			(style) => this.configure({ style })
		)
		const tone = gadgetSelect(
			"Tone",
			[...Object.keys(VIOLIN_TONES), CUSTOM_TONE].map((name) => ({ name, value: name })),
			this.tone,
			(name) => this.configure(VIOLIN_TONES[name] ?? {})
		)
		gui.append(model.host, style.host, tone.host)
		this.refreshers.push(() => {
			model.set(this.settings.model)
			style.set(this.settings.style)
			tone.set(this.tone)
		})
		for (const key of knobs) {
			const [label, , min, max, step] = controls[key]
			const input = numberControl(
				gui,
				label,
				this.settings[key],
				min,
				max,
				(value) => this.configure({ [key]: value }),
				step
			)
			input.dataset.midiControl = key
			input.setAttribute("aria-label", label)
			this.refreshers.push(() => {
				input.value = String(this.settings[key])
			})
		}
		action(gui, "Play a phrase", async () => {
			await this.connect()
			const start = this.context.currentTime + 0.025
			// Offsets in semitones from the lowest string; overlapping notes are slurred.
			for (const [offset, at, duration, velocity] of [
				[7, 0, 0.62, 70],
				[14, 0.6, 0.42, 82],
				[16, 1, 0.42, 88],
				[19, 1.4, 0.95, 104],
				[14, 2.4, 1.1, 76]
			]) {
				for (const type of [NOTE_ON, NOTE_OFF]) {
					await this.sendCommand({
						...musicalCommand({
							type,
							number: this.model.low + offset,
							velocity,
							channel: 16
						}),
						audioTime: start + at + (type === NOTE_OFF ? duration : 0)
					})
				}
			}
		})
		const hint = document.createElement("small")
		hint.textContent =
			"Plays one bowed note at a time: overlap notes to slur. CC2, CC11 and aftertouch shape the bow, CC1 adds vibrato. Notes below or above the strings move by octaves."
		gui.append(hint)
		this.gui = gui
		return gui
	}
	async destroyGui() {
		this.gui?.remove()
		this.gui = undefined
		this.refreshers = []
	}
	destroy() {
		this.destroyed = true
		this.pending = []
		this.node?.port.postMessage({ type: "destroy" })
		this.node?.disconnect()
		this.node?.port.close()
		this.node = undefined
		this.output.disconnect()
		void this.destroyGui()
	}
}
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
import register from "../../instruments/horn/processor.js"

const PROCESSOR_NAME = "harmoneasy-horn"
const controls = {
	breath: "Breath pressure",
	tongue: "Tongue attack",
	tension: "Lip tension",
	brilliance: "Brilliance",
	vibrato: "Vibrato",
	volume: "Volume"
}
interface HornModel {
	name: string
	root: number
	resonance: number
	attack: number
	slide: number
	front: number
	tilt: number
	growth: number
	smoothing: number
	snap: number
	direct: number
	level: number
	dynamics: number
	radiation: ["hp" | "peak" | "lp", number, number, number][]
}
// Root is the open fundamental in concert MIDI, resonance is the bore loss corner in Hz and
// slide sets the legato time constant in seconds. The source and bell radiation values were
// fitted to the University of Iowa anechoic recordings at pp, mf and ff for Trumpet, French
// Horn, Trombone, Bass Trombone and Tuba. The other four are scaled from their nearest relative.
// - front: bandwidth in Hz of the pressure front at full breath, tilt its pitch exponent, and growth its exponent on breath
// - smoothing: corner of the bore's wall losses, as a multiple of front
// - snap: how completely the lips shut, and direct the share of lip flow heard past the bore
// - level and dynamics: output gain, and its exponent on breath
// - radiation: bell filter sections as [type, Hz, Q, dB]
export const HORN_MODELS: HornModel[] = [
	{
		name: "Trumpet",
		root: 46,
		resonance: 2100,
		attack: 1.6,
		slide: 0.005,
		front: 7140,
		tilt: 0.53,
		growth: 2.47,
		smoothing: 1.68,
		snap: 0.97,
		direct: 3.33,
		level: 0.185,
		dynamics: 0.74,
		radiation: [
			["hp", 1230, 1.74, 0],
			["peak", 2558, 0.931, 0.757],
			["peak", 4597, 1.1, 0.97],
			["lp", 2942, 0.812, 0]
		]
	},
	{
		name: "Cornet",
		root: 46,
		resonance: 1610,
		attack: 1.7,
		slide: 0.006,
		front: 5140,
		tilt: 0.53,
		growth: 2.47,
		smoothing: 1.68,
		snap: 0.97,
		direct: 3.33,
		level: 0.156,
		dynamics: 0.56,
		radiation: [
			["hp", 1082, 1.74, 0],
			["peak", 2251, 0.931, 0.757],
			["peak", 4045, 1.1, 0.97],
			["lp", 2589, 0.812, 0]
		]
	},
	{
		name: "Flugelhorn",
		root: 46,
		resonance: 1120,
		attack: 2,
		slide: 0.008,
		front: 3000,
		tilt: 0.53,
		growth: 2.47,
		smoothing: 1.68,
		snap: 0.97,
		direct: 3.33,
		level: 0.141,
		dynamics: 0.41,
		radiation: [
			["hp", 836, 1.74, 0],
			["peak", 1739, 0.931, 0.757],
			["peak", 3126, 1.1, 0.97],
			["lp", 2001, 0.812, 0]
		]
	},
	{
		name: "Piccolo Trumpet",
		root: 58,
		resonance: 3200,
		attack: 1.2,
		slide: 0.004,
		front: 7860,
		tilt: 0.53,
		growth: 2.47,
		smoothing: 1.68,
		snap: 0.97,
		direct: 3.33,
		level: 0.203,
		dynamics: 0.66,
		radiation: [
			["hp", 1599, 1.74, 0],
			["peak", 3325, 0.931, 0.757],
			["peak", 5976, 1.1, 0.97],
			["lp", 3825, 0.812, 0]
		]
	},
	{
		name: "French Horn",
		root: 29,
		resonance: 950,
		attack: 2.1,
		slide: 0.009,
		front: 3090,
		tilt: 0.12,
		growth: 3,
		smoothing: 10.5,
		snap: 0.68,
		direct: 2.26,
		level: 0.2,
		dynamics: 0.46,
		radiation: [
			["hp", 601, 1.86, 0],
			["peak", 307, 1.01, 8.91],
			["peak", 3639, 1.95, -9.72],
			["lp", 19396, 0.433, 0]
		]
	},
	{
		name: "Trombone",
		root: 34,
		resonance: 1450,
		attack: 2.4,
		slide: 0.035,
		front: 5350,
		tilt: 0.32,
		growth: 3.74,
		smoothing: 1.88,
		snap: 0.58,
		direct: 1.8,
		level: 0.386,
		dynamics: -0.31,
		radiation: [
			["hp", 815, 0.718, 0],
			["peak", 1250, 0.526, 5.17],
			["peak", 4888, 0.435, -0.028],
			["lp", 13433, 0.727, 0]
		]
	},
	{
		name: "Bass Trombone",
		root: 34,
		resonance: 1120,
		attack: 2.8,
		slide: 0.04,
		front: 8370,
		tilt: -0.054,
		growth: 4.54,
		smoothing: 3.34,
		snap: 0.64,
		direct: 3.99,
		level: 0.214,
		dynamics: -0.66,
		radiation: [
			["hp", 778, 1.41, 0],
			["peak", 762, 1.28, -1.57],
			["peak", 875, 1.67, -3],
			["lp", 16279, 0.685, 0]
		]
	},
	{
		name: "Euphonium",
		root: 34,
		resonance: 920,
		attack: 2.6,
		slide: 0.008,
		front: 3720,
		tilt: -0.3,
		growth: 3.12,
		smoothing: 0.893,
		snap: 0.64,
		direct: 1.4,
		level: 1.3,
		dynamics: -1.7,
		radiation: [
			["hp", 1907, 0.803, 0],
			["peak", 942, 0.4, 11.1],
			["peak", 1879, 0.709, -10.3],
			["lp", 4377, 1.09, 0]
		]
	},
	{
		name: "Tuba",
		root: 22,
		resonance: 670,
		attack: 3,
		slide: 0.012,
		front: 2330,
		tilt: -0.3,
		growth: 3.12,
		smoothing: 0.893,
		snap: 0.64,
		direct: 1.4,
		level: 1.83,
		dynamics: -1.9,
		radiation: [
			["hp", 1362, 0.803, 0],
			["peak", 673, 0.4, 11.1],
			["peak", 1342, 0.709, -10.3],
			["lp", 3126, 1.09, 0]
		]
	}
]

export const HORN_STYLES = [
	"Natural",
	"Lyrical",
	"Marcato",
	"Staccato",
	"Jazz scoop",
	"Fall-off",
	"Swell",
	"Flutter tongue",
	"Growl"
]
const defaults = {
	style: "Natural",
	model: HORN_MODELS[0].name,
	breath: 0.8,
	tongue: 0.65,
	tension: 0.5,
	brilliance: 0.55,
	vibrato: 0.12,
	volume: 0.8,
	mute: "Open"
}
type Settings = typeof defaults
type Options = Partial<Settings> & { audioContext: AudioContext; mixer?: AudioNode }
const mutes = ["Open", "Straight", "Cup", "Harmon"]
const keys = Object.keys(controls) as (keyof typeof controls)[]
function sanitise(patch: Partial<Settings>, current: Settings) {
	const next = { ...current }
	if (patch.style && HORN_STYLES.includes(patch.style)) next.style = patch.style
	if (patch.model && HORN_MODELS.some((m) => m.name === patch.model)) next.model = patch.model
	for (const key of keys) next[key] = bounded(patch[key], current[key], 0, 1)
	if (patch.mute && mutes.includes(patch.mute)) next.mute = patch.mute
	return next
}

export default class OutputHorn extends EventTarget implements IAudioOutput {
	readonly uuid = `Output-Horn-${crypto.randomUUID()}`
	readonly name = "Horn"
	readonly description = "Physically modelled solo brass instruments"
	readonly isHidden = false
	readonly requiresConnectionControl = false
	readonly configurationAffectsNoteRouting = false
	readonly output: GainNode
	private readonly context: AudioContext
	private settings: Settings
	private node?: AudioWorkletNode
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
		this.output.gain.value = this.settings.volume
		this.output.connect(options.mixer ?? getAudioDestination(this.context))
	}
	get isConnected() {
		return this.connected && !this.destroyed
	}
	private get model() {
		return HORN_MODELS.find((m) => m.name === this.settings.model) ?? HORN_MODELS[0]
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
		this.output.gain.setTargetAtTime(this.settings.volume, this.context.currentTime, 0.01)
		this.node?.port.postMessage({
			type: "settings",
			value: { ...this.settings, profile: this.model }
		})
		for (const refresh of this.refreshers) refresh()
		this.dispatchEvent(new Event(EVENT_CONFIGURATION_CHANGED))
	}
	private initialize() {
		if (this.node || this.destroyed) return
		return (this.loading ??= loadCaptureWorklet(
			this.context,
			PROCESSOR_NAME,
			`(${register.toString()})(${JSON.stringify({ name: PROCESSOR_NAME })})`
		)
			.then(() => {
				if (this.destroyed) return
				const node = new AudioWorkletNode(this.context, PROCESSOR_NAME, {
					numberOfInputs: 0,
					numberOfOutputs: 1,
					outputChannelCount: [1]
				})
				node.connect(this.output)
				this.node = node
				node.port.postMessage({
					type: "settings",
					value: { ...this.settings, profile: this.model }
				})
				for (const message of this.pending.splice(0)) node.port.postMessage(message)
			})
			.catch((error) => {
				this.pending = []
				throw error
			})
			.finally(() => {
				this.loading = undefined
			}))
	}
	async connect() {
		if (this.destroyed) return
		this.connected = true
		if (this.context.state === "suspended") await this.context.resume()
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
		if (command.type === MIDI_STOP || command.type === PLAYBACK_STOP) return this.allNotesOff()
		if (!this.isConnected) return
		const { type, number, velocity, audioTime } = command
		const channel = Math.round(bounded(command.channel, 1, 1, 16)) - 1
		const time = Math.max(this.context.currentTime, Number.isFinite(audioTime) ? audioTime! : 0)
		const value = bounded(command.value, 0, 0, 127) / 127
		let message
		if (type === NOTE_ON || type === NOTE_OFF) {
			if (!Number.isInteger(number) || number < 0 || number > 127) return
			const on = type === NOTE_ON && Number.isFinite(velocity) && velocity > 0
			if (on && this.context.state === "suspended") void this.context.resume()
			message = { type: on ? "on" : "off", velocity: bounded(velocity, 0, 0, 127) / 127 }
		} else if (type === CONTROL_CHANGE) {
			if (![1, 2, 7, 11, 120, 121, 123].includes(number)) return
			message = { type: "cc", value }
		} else if (type === PITCH_BEND) {
			message = {
				type: "bend",
				value: (bounded(command.value ?? command.pitchBend, 8192, 0, 16383) - 8192) / 4096
			}
		} else if (type === CHANNEL_PRESSURE || type === POLYPHONIC_PRESSURE) {
			message = { type: type === CHANNEL_PRESSURE ? "pressure" : "poly", value }
		} else return
		const event = { ...message, channel, number, time }
		if (this.node) this.node.port.postMessage(event)
		else {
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
		if (this.gui) return this.gui
		const gui = devicePanel()
		const model = gadgetSelect(
			"Instrument",
			HORN_MODELS.map(({ name }) => ({ name, value: name })),
			this.settings.model,
			(model) => this.configure({ model })
		)
		gui.append(model.host)
		this.refreshers.push(() => model.set(this.settings.model))
		const style = gadgetSelect(
			"Playing style",
			HORN_STYLES.map((name) => ({ name, value: name })),
			this.settings.style,
			(style) => this.configure({ style })
		)
		gui.append(style.host)
		this.refreshers.push(() => style.set(this.settings.style))
		const mute = gadgetSelect(
			"Bell",
			mutes.map((name) => ({ name, value: name })),
			this.settings.mute,
			(mute) => this.configure({ mute })
		)
		gui.append(mute.host)
		this.refreshers.push(() => mute.set(this.settings.mute))
		for (const key of keys) {
			const input = numberControl(
				gui,
				controls[key],
				this.settings[key],
				0,
				1,
				(value) => this.configure({ [key]: value }),
				0.01
			)
			input.dataset.midiControl = key
			input.setAttribute("aria-label", controls[key])
			this.refreshers.push(() => {
				input.value = String(this.settings[key])
			})
		}
		action(gui, "Play a phrase", async () => {
			await this.connect()
			const transpose = this.model.root === 29 ? -12 : this.model.root - 46
			const start = this.context.currentTime + 0.025
			for (const [number, offset, duration, velocity] of [
				[58, 0, 0.32, 72],
				[65, 0.3, 0.28, 85],
				[70, 0.56, 0.6, 108],
				[65, 1.24, 0.35, 90],
				[58, 1.67, 0.75, 80]
			]) {
				for (const type of [NOTE_ON, NOTE_OFF]) {
					await this.sendCommand({
						...musicalCommand({
							type,
							number: number + transpose,
							velocity,
							channel: 16
						}),
						audioTime: start + offset + (type === NOTE_OFF ? duration : 0)
					})
				}
			}
		})
		const hint = document.createElement("small")
		hint.textContent =
			"Overlap notes to slur. Use CC2 for breath, aftertouch for accents and CC1 for vibrato."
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
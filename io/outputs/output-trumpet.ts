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
import register from "../../instruments/trumpet/processor.js"

const PROCESSOR_NAME = "harmoneasy-trumpet"
const controls = {
	breath: "Breath pressure",
	tongue: "Tongue attack",
	tension: "Lip tension",
	brilliance: "Brilliance",
	vibrato: "Vibrato",
	volume: "Volume"
}
const defaults = {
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
const mutes = ["Open", "Straight", "Cup"]
const keys = Object.keys(controls) as (keyof typeof controls)[]
function sanitise(patch: Partial<Settings>, current: Settings) {
	const next = { ...current }
	for (const key of keys) next[key] = bounded(patch[key], current[key], 0, 1)
	if (patch.mute && mutes.includes(patch.mute)) next.mute = patch.mute
	return next
}

export default class OutputTrumpet extends EventTarget implements IAudioOutput {
	readonly uuid = `Output-Trumpet-${crypto.randomUUID()}`
	readonly name = "Trumpet"
	readonly description = "Physically modelled solo B♭ trumpet"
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
		this.node?.port.postMessage({ type: "settings", value: this.settings })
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
				node.port.postMessage({ type: "settings", value: this.settings })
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
						...musicalCommand({ type, number, velocity, channel: 16 }),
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
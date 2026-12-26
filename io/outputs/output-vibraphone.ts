import type { IAudioCommand } from "../../commands/audio-command-interface"
import {
	MIDI_STOP,
	PLAYBACK_STOP,
	NOTE_ON,
	NOTE_OFF,
	CONTROL_CHANGE
} from "../../commands/commands"
import { action, bounded, devicePanel, numberControl } from "../device-controls"
import { PajupilliOutput } from "./pajupilli-output"
import { loadModalWasm } from "./pajupilli-loaders"
import register from "../../instruments/modal/processor.js"

const defaults = {
	modelId: 5,
	motorDepth: 75,
	motorSpeed: 35,
	hardness: 50,
	width: 100,
	volume: 0.75
}
type Settings = typeof defaults
type Options = Partial<Settings> & { audioContext: AudioContext; mixer?: AudioNode }
const controls = {
	motorDepth: ["Motor depth (%)", 100, 1],
	motorSpeed: ["Motor speed (%)", 100, 1],
	hardness: ["Mallet hardness (%)", 100, 1],
	width: ["Stereo width (%)", 100, 1],
	volume: ["Volume", 1, 0.01]
} as const
const keys = Object.keys(controls) as (keyof typeof controls)[]

function settings(patch: Partial<Settings>, current: Settings) {
	const next = { ...current, modelId: 5 }
	for (const key of keys) {
		next[key] = bounded(patch[key], current[key], 0, controls[key][1])
	}
	return next
}

const engine = {
	name: "harmoneasy-vibraphone",
	register,
	async load() {
		return {
			module: await loadModalWasm(),
			models: []
		}
	}
}

export default class OutputVibraphone extends PajupilliOutput<Settings> {
	readonly uuid = "Output-Vibraphone-" + crypto.randomUUID()
	readonly name = "Vibraphone"
	readonly description =
		"Physically modelled aluminium-bar vibraphone with motor-driven butterfly fans and damper pedal."
	constructor(options: Options) {
		super(options, settings(options, defaults), engine)
	}
	configure(patch: Partial<Settings>) {
		this.update(settings(patch, this.config))
	}
	getNoteKey(command: IAudioCommand) {
		return command.channel + ":" + command.number
	}
	sendCommand(command: IAudioCommand) {
		const { type, number, velocity, audioTime } = command
		if (
			type === MIDI_STOP ||
			type === PLAYBACK_STOP ||
			(type === CONTROL_CHANGE && (number === 120 || number === 123))
		) {
			this.allNotesOff()
		} else if (type === CONTROL_CHANGE && (number === 64 || number === 121)) {
			return this.sendEvent(
				{
					type: "pedal",
					number,
					velocity: 0,
					value: number === 64 ? bounded(command.value, 0, 0, 127) / 127 : 0
				},
				audioTime
			)
		} else if (type === NOTE_OFF || (type === NOTE_ON && velocity === 0)) {
			return this.noteOff(number, audioTime)
		} else if (type === NOTE_ON) {
			return this.noteOn(number, velocity, audioTime)
		}
	}
	async noteOn(number: number, velocity = 100, audioTime?: number) {
		if (Number.isFinite(velocity) && velocity > 0) {
			await this.sendEvent(
				{ type: "hit", number, velocity: Math.min(127, velocity) / 127 },
				audioTime
			)
		}
	}
	noteOff(number: number, audioTime?: number) {
		return this.sendEvent({ type: "lift", number, velocity: 0 }, audioTime)
	}
	async createGui() {
		if (this.gui) {
			return this.gui
		}
		const gui = devicePanel()
		for (const key of keys) {
			const [title, max, step] = controls[key]
			const input = numberControl(
				gui,
				title,
				this.config[key],
				0,
				max,
				(value) => this.configure({ [key]: value }),
				step
			)
			input.dataset.midiControl = key
			input.setAttribute("aria-label", title)
			this.refreshers.push(() => {
				input.value = String(this.config[key])
			})
		}
		const hint = document.createElement("small")
		hint.setAttribute("role", "status")
		hint.textContent =
			"F3–F6 · Set Motor depth to 0% for straight tone. Hold sustain pedal (CC64) to lift the damper bar."
		action(
			gui,
			"Play Vibraphone",
			async () => {
				await this.noteOn(65, 95)
				await this.noteOff(65, this.context.currentTime + 1.2)
			},
			hint
		)
		gui.append(hint)
		this.gui = gui
		return gui
	}
}
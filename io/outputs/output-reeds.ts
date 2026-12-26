import type { IAudioCommand } from "../../commands/audio-command-interface"
import {
	MIDI_STOP,
	PLAYBACK_STOP,
	NOTE_ON,
	NOTE_OFF,
	CONTROL_CHANGE,
	PITCH_BEND
} from "../../commands/commands"
import { action, bounded, devicePanel, gadgetSelect, numberControl } from "../device-controls"
import { PajupilliOutput } from "./pajupilli-output"
import { loadWoodwindsProgram } from "./pajupilli-loaders"
import register from "../../instruments/woodwinds/processor.js"

export const REED_MODELS = [
	{ name: "Clarinet", modelId: 8, range: "D3–B♭6", note: 62 },
	{ name: "Soprano Saxophone", modelId: 9, range: "A♭3–E♭6", note: 67 },
	{ name: "Alto Saxophone", modelId: 10, range: "D♭3–A5", note: 60 },
	{ name: "Tenor Saxophone", modelId: 11, range: "A♭2–E5", note: 55 },
	{ name: "Baritone Saxophone", modelId: 12, range: "D♭2–A4", note: 48 },
	{ name: "Oboe", modelId: 13, range: "B♭3–F6", note: 69 },
	{ name: "Bassoon", modelId: 14, range: "B♭1–B4", note: 48 }
]

const defaults = {
	model: "Clarinet",
	modelId: 8,
	breath: 70,
	brightness: 50,
	air: 30,
	vibrato: 20,
	width: 60,
	volume: 0.75
}
type Settings = typeof defaults
type Options = Partial<Settings> & { audioContext: AudioContext; mixer?: AudioNode }
const controls = {
	breath: ["Breath (%)", 100, 1],
	brightness: ["Brightness (%)", 100, 1],
	air: ["Airiness (%)", 100, 1],
	vibrato: ["Vibrato (%)", 100, 1],
	width: ["Stereo width (%)", 100, 1],
	volume: ["Volume", 1, 0.01]
} as const
const keys = Object.keys(controls) as (keyof typeof controls)[]

function settings(patch: Partial<Settings>, current: Settings) {
	const next = { ...current }
	if (patch.model) {
		const found = REED_MODELS.find((m) => m.name === patch.model)
		if (found) {
			next.model = found.name
			next.modelId = found.modelId
		}
	}
	for (const key of keys) {
		next[key] = bounded(patch[key], current[key], 0, controls[key][1])
	}
	return next
}

const engine = {
	name: "harmoneasy-reeds",
	register,
	async load() {
		const prog = await loadWoodwindsProgram()
		return { ...prog, models: [] }
	}
}

export default class OutputReeds extends PajupilliOutput<Settings> {
	readonly uuid = "Output-Reeds-" + crypto.randomUUID()
	readonly name = "Reeds"
	readonly description =
		"Physically modelled clarinet, soprano, alto, tenor and baritone saxophones, oboe and bassoon."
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
		} else if (type === CONTROL_CHANGE && (number === 1 || number === 2 || number === 11)) {
			return this.sendEvent(
				{ type: "cc", number, velocity: 0, value: bounded(command.value, 0, 0, 127) / 127 },
				audioTime
			)
		} else if (type === PITCH_BEND) {
			const raw = bounded(command.value ?? command.pitchBend, 8192, 0, 16383)
			return this.sendEvent(
				{ type: "bend", number: 0, velocity: 0, value: (raw - 8192) / 8192 },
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
	private get model() {
		return REED_MODELS.find((m) => m.name === this.config.model)!
	}
	async createGui() {
		if (this.gui) {
			return this.gui
		}
		const gui = devicePanel()
		const model = gadgetSelect(
			"Instrument",
			REED_MODELS.map(({ name }) => ({ name, value: name })),
			this.config.model,
			(model) => this.configure({ model })
		)
		gui.append(model.host)
		this.refreshers.push(() => model.set(this.config.model))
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
		const play = action(
			gui,
			"Play note",
			async () => {
				const note = this.model.note
				await this.noteOn(note, 92)
				await this.noteOff(note, this.context.currentTime + 0.7)
			},
			hint
		)
		this.refreshers.push(() => {
			play.textContent = "Play " + this.model.name
			hint.textContent = `${this.model.range} · Overlap notes to slur. Use CC2/CC11 for breath and CC1 for vibrato.`
		})
		for (const refresh of this.refreshers) {
			refresh()
		}
		gui.append(hint)
		this.gui = gui
		return gui
	}
}
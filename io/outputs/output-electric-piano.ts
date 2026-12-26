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
import { cachedWasmLoader } from "./pajupilli-loaders"
import register from "../../instruments/electric-piano/processor.js"

export const ELECTRIC_PIANO_MODELS = [
	{
		name: "Rhodes",
		range: "A0–C8",
		note: 60,
		hint: "Tine-and-tonebar electric piano with Suitcase stereo lamp vibrato and half-pedalling (CC64)."
	},
	{
		name: "Wurlitzer",
		range: "A1–C7",
		note: 60,
		hint: "Electrostatic steel-reed electric piano with warm bark and tremolo."
	},
	{
		name: "Clavinet",
		range: "F1–E6",
		note: 53,
		hint: "Struck-string funk keyboard. Use pitch bend for wah, tremolo depth for envelope filter, and rate for yarn mute."
	}
]

const defaults = {
	model: "Rhodes",
	tone: 50,
	tremDepth: 45,
	tremRate: 45,
	width: 100,
	volume: 0.75
}
type Settings = typeof defaults
type Options = Partial<Settings> & { audioContext: AudioContext; mixer?: AudioNode }
const controls = {
	tone: ["Tone (%)", 100, 1],
	tremDepth: ["Tremolo depth (%)", 100, 1],
	tremRate: ["Tremolo rate (%)", 100, 1],
	width: ["Stereo width (%)", 100, 1],
	volume: ["Volume", 1, 0.01]
} as const
const keys = Object.keys(controls) as (keyof typeof controls)[]

function settings(patch: Partial<Settings>, current: Settings) {
	const next = { ...current }
	if (patch.model && ELECTRIC_PIANO_MODELS.some((m) => m.name === patch.model)) {
		next.model = patch.model
	}
	for (const key of keys) {
		next[key] = bounded(patch[key], current[key], 0, controls[key][1])
	}
	return next
}

const loadWasm = cachedWasmLoader(
	new URL("../../instruments/electric-piano/electric-piano.wasm", import.meta.url),
	"Electric Piano"
)
const engine = {
	name: "harmoneasy-electric-piano",
	register,
	async load() {
		return {
			module: await loadWasm(),
			models: ELECTRIC_PIANO_MODELS.map((m) => m.name)
		}
	}
}

export default class OutputElectricPiano extends PajupilliOutput<Settings> {
	readonly uuid = "Output-ElectricPiano-" + crypto.randomUUID()
	readonly name = "Electric Piano"
	readonly description =
		"Physically modelled Rhodes tine piano, Wurlitzer reed piano and Clavinet."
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
		} else if (type === CONTROL_CHANGE && (number === 1 || number === 67)) {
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
		return ELECTRIC_PIANO_MODELS.find((m) => m.name === this.config.model)!
	}
	async createGui() {
		if (this.gui) {
			return this.gui
		}
		const gui = devicePanel()
		const model = gadgetSelect(
			"Instrument",
			ELECTRIC_PIANO_MODELS.map(({ name }) => ({ name, value: name })),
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
				await this.noteOn(note, 96)
				await this.noteOff(note, this.context.currentTime + 0.8)
			},
			hint
		)
		this.refreshers.push(() => {
			play.textContent = "Play " + this.model.name
			hint.textContent = `${this.model.range} · ${this.model.hint}`
		})
		for (const refresh of this.refreshers) {
			refresh()
		}
		gui.append(hint)
		this.gui = gui
		return gui
	}
}
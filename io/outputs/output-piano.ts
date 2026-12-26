import type { IAudioCommand } from "../../commands/audio-command-interface"
import {
	MIDI_STOP,
	PLAYBACK_STOP,
	NOTE_ON,
	NOTE_OFF,
	CONTROL_CHANGE
} from "../../commands/commands"
import { action, bounded, devicePanel, gadgetSelect, numberControl } from "../device-controls"
import { PajupilliOutput } from "./pajupilli-output"
import { cachedWasmLoader } from "./pajupilli-loaders"
import register from "../../instruments/piano/processor.js"

export const PIANO_MODELS = [
	{
		name: "Grand Piano",
		range: "A0–C8",
		note: 60,
		hint: "Concert grand with coupled strings, spruce soundboard, sustain (CC64), sostenuto (CC66) and soft pedal (CC67)."
	},
	{
		name: "Bright Piano",
		range: "A0–C8",
		note: 60,
		hint: "Harder-voiced concert grand with crisp upper partials."
	},
	{
		name: "Upright Piano",
		range: "A0–C8",
		note: 60,
		hint: "Intimate studio upright with compact soundboard and warm midrange."
	},
	{
		name: "Harpsichord",
		range: "F1–F6",
		note: 60,
		hint: "Quill-plucked double-manual harpsichord with spruce soundboard and jack-return ticks."
	}
]

const defaults = { model: "Grand Piano", brightness: 50, hardness: 50, width: 100, volume: 0.75 }
type Settings = typeof defaults
type Options = Partial<Settings> & { audioContext: AudioContext; mixer?: AudioNode }
const controls = {
	brightness: ["Brightness (%)", 100, 1],
	hardness: ["Voicing / hardness (%)", 100, 1],
	width: ["Stereo width (%)", 100, 1],
	volume: ["Volume", 1, 0.01]
} as const
const keys = Object.keys(controls) as (keyof typeof controls)[]

function settings(patch: Partial<Settings>, current: Settings) {
	const next = { ...current }
	if (patch.model && PIANO_MODELS.some((m) => m.name === patch.model)) {
		next.model = patch.model
	}
	for (const key of keys) {
		next[key] = bounded(patch[key], current[key], 0, controls[key][1])
	}
	return next
}

const loadWasm = cachedWasmLoader(
	new URL("../../instruments/piano/piano.wasm", import.meta.url),
	"Piano"
)
const engine = {
	name: "harmoneasy-piano",
	register,
	async load() {
		return {
			module: await loadWasm(),
			models: PIANO_MODELS.map((m) => m.name)
		}
	}
}

export default class OutputPiano extends PajupilliOutput<Settings> {
	readonly uuid = "Output-Piano-" + crypto.randomUUID()
	readonly name = "Grand Piano"
	readonly description =
		"Physically modelled grand piano, bright piano, upright piano and harpsichord."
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
		} else if (
			type === CONTROL_CHANGE &&
			(number === 64 || number === 66 || number === 67 || number === 121)
		) {
			if (number === 121) {
				void this.sendEvent({ type: "pedal", number: 64, velocity: 0, value: 0 }, audioTime)
				void this.sendEvent({ type: "pedal", number: 66, velocity: 0, value: 0 }, audioTime)
				return this.sendEvent(
					{ type: "pedal", number: 67, velocity: 0, value: 0 },
					audioTime
				)
			}
			return this.sendEvent(
				{
					type: "pedal",
					number,
					velocity: 0,
					value: bounded(command.value, 0, 0, 127) / 127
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
	private get model() {
		return PIANO_MODELS.find((m) => m.name === this.config.model)!
	}
	async createGui() {
		if (this.gui) {
			return this.gui
		}
		const gui = devicePanel()
		const model = gadgetSelect(
			"Instrument",
			PIANO_MODELS.map(({ name }) => ({ name, value: name })),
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
				await this.noteOff(note, this.context.currentTime + 0.9)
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
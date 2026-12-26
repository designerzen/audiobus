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
import register from "../../instruments/hand-percussion/processor.js"

export const HAND_PERCUSSION_MODELS = [
	{
		name: "Triangle",
		note: 81,
		hint: "White keys strike open, black keys clasp/mute, mod wheel rolls."
	},
	{
		name: "Small Triangle",
		note: 81,
		hint: "Bright 6-inch orchestral triangle; mod wheel triggers a corner roll."
	},
	{
		name: "Large Triangle",
		note: 81,
		hint: "Deep 9-inch orchestral triangle; black keys clasp and choke."
	},
	{
		name: "Cowbell",
		note: 56,
		hint: "Play across the keyboard for mouth, body, crown and muted strokes."
	},
	{ name: "Claves", note: 75, hint: "Struck rosewood bars with cupped-hand cavity resonance." },
	{
		name: "Wood Blocks",
		note: 76,
		hint: "High and low hollowed hardwood blocks (below C4 low, C4 and above high)."
	}
]

const defaults = { model: "Triangle", mute: 0, width: 100, volume: 0.75 }
type Settings = typeof defaults
type Options = Partial<Settings> & { audioContext: AudioContext; mixer?: AudioNode }
const controls = {
	mute: ["Hand mute (%)", 100, 1],
	width: ["Stereo width (%)", 100, 1],
	volume: ["Volume", 1, 0.01]
} as const
const keys = Object.keys(controls) as (keyof typeof controls)[]

function settings(patch: Partial<Settings>, current: Settings) {
	const next = { ...current }
	if (patch.model && HAND_PERCUSSION_MODELS.some((m) => m.name === patch.model)) {
		next.model = patch.model
	}
	for (const key of keys) {
		next[key] = bounded(patch[key], current[key], 0, controls[key][1])
	}
	return next
}

const loadWasm = cachedWasmLoader(
	new URL("../../instruments/hand-percussion/hand-percussion.wasm", import.meta.url),
	"Hand Percussion"
)
const engine = {
	name: "harmoneasy-hand-percussion",
	register,
	async load() {
		return {
			module: await loadWasm(),
			models: HAND_PERCUSSION_MODELS.map((m) => m.name)
		}
	}
}

export default class OutputHandPercussion extends PajupilliOutput<Settings> {
	readonly uuid = "Output-HandPercussion-" + crypto.randomUUID()
	readonly name = "Hand Percussion"
	readonly description = "Physically modelled triangles, cowbell, claves and wood blocks."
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
		} else if (type === CONTROL_CHANGE && (number === 1 || number === 67)) {
			return this.sendEvent(
				{ type: "cc", number, velocity: 0, value: bounded(command.value, 0, 0, 127) / 127 },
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
		return HAND_PERCUSSION_MODELS.find((m) => m.name === this.config.model)!
	}
	async createGui() {
		if (this.gui) {
			return this.gui
		}
		const gui = devicePanel()
		const model = gadgetSelect(
			"Instrument",
			HAND_PERCUSSION_MODELS.map(({ name }) => ({ name, value: name })),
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
				if (key === "mute" && input.parentElement) {
					input.parentElement.style.display = this.config.model.includes("Triangle")
						? ""
						: "none"
				}
			})
		}
		const hint = document.createElement("small")
		hint.setAttribute("role", "status")
		const play = action(
			gui,
			"Play note",
			async () => {
				const note = this.model.note
				await this.noteOn(note, 100)
				await this.noteOff(note, this.context.currentTime + 0.3)
			},
			hint
		)
		this.refreshers.push(() => {
			play.textContent = "Play " + this.model.name
			hint.textContent = this.model.hint
		})
		for (const refresh of this.refreshers) {
			refresh()
		}
		gui.append(hint)
		this.gui = gui
		return gui
	}
}
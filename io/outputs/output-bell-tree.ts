import type { IAudioCommand } from "../../commands/audio-command-interface"
import { MIDI_STOP, PLAYBACK_STOP, NOTE_ON, CONTROL_CHANGE } from "../../commands/commands"
import { PajupilliOutput } from "./pajupilli-output"
import { action, bounded, devicePanel, gadgetSelect, numberControl } from "../device-controls"
import register from "../../instruments/bell-tree/processor.js"

const processor = "harmoneasy-bell-tree"
const strokes = ["Down", "Up", "Alternate", "Single"]
const defaults = { stroke: "Down", duration: 400, tuning: 0, decay: 1, volume: 0.75 }
const controls = {
	duration: ["Sweep (ms)", 80, 2000, 10],
	tuning: ["Tuning (semitones)", -12, 0, 1],
	decay: ["Ring time (×)", 0.1, 2, 0.05],
	volume: ["Volume", 0, 1, 0.01]
} as const
type Settings = typeof defaults
type Options = Partial<Settings> & { audioContext: AudioContext; mixer?: AudioNode }
const keys = Object.keys(controls) as (keyof typeof controls)[]

function settings(patch: Partial<Settings>, current: Settings) {
	const next = { ...current }
	if (patch.stroke && strokes.includes(patch.stroke)) {
		next.stroke = patch.stroke
	}
	for (const key of keys) {
		const [, min, max] = controls[key]
		next[key] = bounded(patch[key], current[key], min, max)
	}
	return next
}

let program: Promise<WebAssembly.Module> | undefined
function loadProgram() {
	return (program ??= fetch(
		new URL("../../instruments/bell-tree/bell-tree.wasm", import.meta.url)
	)
		.then(async (response) => {
			if (!response.ok) {
				throw new Error("Bell Tree failed to load (HTTP " + response.status + ")")
			}
			return WebAssembly.compile(await response.arrayBuffer())
		})
		.catch((error) => {
			program = undefined
			throw error
		}))
}

export default class OutputBellTree extends PajupilliOutput<Settings> {
	readonly uuid = "Output-BellTree-" + crypto.randomUUID()
	readonly name = "Bell Tree"
	readonly description = "Sweep or strike sixteen physically modelled brass bells."
	constructor(options: Options) {
		super(options, settings(options, defaults), {
			name: processor,
			register,
			load: async () => ({ module: await loadProgram() })
		})
	}
	configure(patch: Partial<Settings>) {
		this.update(settings(patch, this.config))
	}
	sendCommand(command: IAudioCommand) {
		const { type, number, velocity, audioTime } = command
		if (
			type === MIDI_STOP ||
			type === PLAYBACK_STOP ||
			(type === CONTROL_CHANGE && (number === 120 || number === 123))
		) {
			this.allNotesOff()
		} else if (type === NOTE_ON && velocity > 0) {
			return this.noteOn(number, velocity, audioTime)
		}
	}
	async noteOn(number: number, velocity = 100, audioTime?: number) {
		if (Number.isFinite(velocity) && velocity > 0) {
			await this.sendEvent(
				{ type: "hit", number, velocity: Math.min(velocity, 127) / 127 },
				audioTime
			)
		}
	}
	noteOff(_number: number) {
		// A released key leaves the struck metal ringing.
	}
	async createGui() {
		if (this.gui) {
			return this.gui
		}
		const gui = devicePanel()
		const stroke = gadgetSelect(
			"Stroke",
			strokes.map((value) => ({ name: value, value })),
			this.config.stroke,
			(stroke) => this.configure({ stroke })
		)
		gui.append(stroke.host)
		this.refreshers.push(() => stroke.set(this.config.stroke))
		for (const key of keys) {
			const [title, min, max, step] = controls[key]
			const input = numberControl(
				gui,
				title,
				this.config[key],
				min,
				max,
				(value) => this.configure({ [key]: value }),
				step
			)
			input.dataset.midiControl = key
			input.setAttribute("aria-label", title)
			this.refreshers.push(() => {
				input.value = String(this.config[key])
				if (key === "duration" && input.parentElement) {
					input.parentElement.style.display =
						this.config.stroke === "Single" ? "none" : ""
				}
			})
		}
		const hint = document.createElement("small")
		hint.setAttribute("role", "status")
		const update = () => {
			const single = this.config.stroke === "Single"
			hint.textContent = single
				? "Play C4 through D♯5 for all 16 bells, from lowest to highest."
				: "Play any key to sweep the bells. A harder strike is louder and faster."
		}
		this.refreshers.push(update)
		for (const refresh of this.refreshers) {
			refresh()
		}
		action(gui, "Play bell tree", () => this.noteOn(60), hint)
		gui.append(hint)
		this.gui = gui
		return gui
	}
}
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
import { cachedWasmLoader } from "./pajupilli-loaders"
import register from "../../instruments/harp/processor.js"

const defaults = { brightness: 45, hardness: 50, width: 100, volume: 0.75 }
type Settings = typeof defaults
type Options = Partial<Settings> & { audioContext: AudioContext; mixer?: AudioNode }
const controls = {
	brightness: ["Pluck position (%)", 100, 1],
	hardness: ["Pluck hardness (%)", 100, 1],
	width: ["Stereo width (%)", 100, 1],
	volume: ["Volume", 1, 0.01]
} as const
const keys = Object.keys(controls) as (keyof typeof controls)[]

function settings(patch: Partial<Settings>, current: Settings) {
	const next = { ...current }
	for (const key of keys) {
		next[key] = bounded(patch[key], current[key], 0, controls[key][1])
	}
	return next
}

const loadWasm = cachedWasmLoader(
	new URL("../../instruments/harp/harp.wasm", import.meta.url),
	"Concert Harp"
)
const engine = {
	name: "harmoneasy-harp",
	register,
	async load() {
		return { module: await loadWasm() }
	}
}

export default class OutputHarp extends PajupilliOutput<Settings> {
	readonly uuid = "Output-Harp-" + crypto.randomUUID()
	readonly name = "Concert Harp"
	readonly description =
		"Physically modelled 47-string concert harp with spruce soundboard, sympathetic coupling and pedal planning."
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
			"C1–G7 · Raise Pluck position above 60% for près de la table. Very soft notes play octave harmonics; CC64 lets strings ring."
		action(
			gui,
			"Play Harp arpeggio",
			async () => {
				const base = this.context.currentTime + 0.02
				for (const [i, n] of [48, 55, 60, 64, 67, 72].entries()) {
					await this.noteOn(n, 88, base + i * 0.07)
					await this.noteOff(n, base + i * 0.07 + 0.6)
				}
			},
			hint
		)
		gui.append(hint)
		this.gui = gui
		return gui
	}
}
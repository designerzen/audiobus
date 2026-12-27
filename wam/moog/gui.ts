import { EVENT_CLICK } from "../../events/event-constants"
import { loadDialGadget, loadSegmentedGadget } from "../../io/device-controls"
import { WAM_AUTOMATION_EVENT, WAM_MIDI_EVENT } from "../host"
import { createChoice, createKnob, make, svg, type MoogParameter } from "./gui-controls"
import { PANEL_STYLE } from "./gui-style"
import { MOOG_CONTROL_GROUPS, MOOG_PARAMETERS } from "./parameters"

type ParameterId = keyof typeof MOOG_PARAMETERS
type Values = Record<ParameterId, number>

/** Shorter names for controls whose module already says what they belong to. */
const CAPTIONS: Partial<Record<ParameterId, string>> = {
	waveform: "Waveform",
	octave: "Octave",
	waveform2: "Waveform",
	octave2: "Octave",
	detune: "Detune",
	oscillatorMix: "Osc 2",
	sub: "Sub",
	noise: "Noise",
	filterAmount: "Envelope",
	keyTracking: "Key track",
	filterAttack: "Attack",
	filterDecay: "Decay",
	filterSustain: "Sustain",
	filterRelease: "Release",
	attack: "Attack",
	decay: "Decay",
	sustain: "Sustain",
	release: "Release",
	lfoWaveform: "Waveform",
	lfoRate: "Rate",
	lfoPitch: "Pitch",
	lfoFilter: "Cutoff",
	lfoAmp: "Volume",
	glide: "Glide"
}

const WIDTH = 240,
	HEIGHT = 64,
	EDGE = 5
const point = (x: number, y: number) => `${x.toFixed(1)} ${y.toFixed(1)}`

/** The ladder's magnitude response from 20 Hz to 20 kHz: four poles with feedback `k`. */
function responsePath(cutoff: number, k: number): string {
	const points: string[] = []
	for (let x = 0; x <= WIDTH; x += 2) {
		const ratio = (20 * 1000 ** (x / WIDTH)) / cutoff
		const a = 1 - ratio * ratio,
			b = 2 * ratio
		const decibels = -20 * Math.log10(Math.max(1e-3, Math.hypot(a * a - b * b + k, 2 * a * b)))
		points.push(point(x, Math.max(EDGE, Math.min(HEIGHT + 4, 24 - decibels))))
	}
	return `M${points.join("L")}`
}
/** Cube-root times keep short stages visible beside long ones. */
function envelopePath(attack: number, decay: number, sustain: number, release: number): string {
	const segment = (seconds: number) => 62 * Math.cbrt(seconds / 4)
	const bottom = HEIGHT - 1
	const level = bottom - sustain * (bottom - EDGE)
	const a = 4 + segment(attack),
		d = a + segment(decay),
		s = d + 44
	return `M${[
		point(4, bottom),
		point(a, EDGE),
		point(d, level),
		point(s, level),
		point(s + segment(release), bottom)
	].join("L")}`
}

const SCOPES: Partial<
	Record<keyof typeof MOOG_CONTROL_GROUPS, (values: Values) => { trace: string; ghost?: string }>
> = {
	Filter: (v) => ({
		trace: `${responsePath(v.frequency, v.gain)}V${HEIGHT + 4}H0Z`,
		// Where the filter envelope carries the cutoff at its peak.
		ghost: v.filterAmount
			? responsePath(Math.max(20, Math.min(20000, v.frequency * 2 ** v.filterAmount)), v.gain)
			: ""
	}),
	"Filter envelope": (v) => ({
		trace: envelopePath(v.filterAttack, v.filterDecay, v.filterSustain, v.filterRelease)
	}),
	"Amplifier envelope": (v) => ({
		trace: envelopePath(v.attack, v.decay, v.sustain, v.release)
	})
}

const disposers = new WeakMap<HTMLElement, () => void>()
export function destroyMoogGui(gui: HTMLElement) {
	disposers.get(gui)?.()
	disposers.delete(gui)
	gui.remove()
}
export async function createMoogGui(node: any): Promise<HTMLElement> {
	const [stored] = await Promise.all([
		node.getParameterValues(),
		loadDialGadget(),
		loadSegmentedGadget()
	])
	const values = {} as Values
	const setters = new Map<ParameterId, (value: number) => void>()
	const scopes: Array<() => void> = []
	const schedule = (type: string, data: object) =>
		node.scheduleEvents({ type, time: node.context.currentTime, data })

	const createControl = (id: ParameterId) => {
		const config: MoogParameter = MOOG_PARAMETERS[id]
		const caption = CAPTIONS[id] ?? config.label
		const change = (value: number) => {
			values[id] = value
			scopes.forEach((draw) => draw())
			schedule(WAM_AUTOMATION_EVENT, { id, value, normalized: false })
		}
		const control = config.choices
			? createChoice(config, caption, change)
			: createKnob(config, caption, id === "frequency", change)
		values[id] = stored[id]?.value ?? config.defaultValue
		control.set(values[id])
		setters.set(id, control.set)
		return control.element
	}

	const modules = make("div", "modules")
	for (const [name, ids] of Object.entries(MOOG_CONTROL_GROUPS) as Array<
		[keyof typeof MOOG_CONTROL_GROUPS, ParameterId[]]
	>) {
		const choices = ids.filter((id) => "choices" in MOOG_PARAMETERS[id])
		const knobs = ids.filter((id) => !choices.includes(id))
		const module = make("fieldset", "module", make("legend", "", name))
		module.dataset.module = name.toLowerCase().replaceAll(" ", "-")
		const scope = SCOPES[name]
		if (scope) {
			const screen = svg("svg", {
				class: "scope",
				viewBox: `0 0 ${WIDTH} ${HEIGHT}`,
				preserveAspectRatio: "none",
				"aria-hidden": "true"
			})
			const ghost = svg("path", { class: "ghost" })
			const trace = svg("path", { class: "trace" })
			screen.append(
				svg("path", { class: "grid", d: "M60 0V64M120 0V64M180 0V64M0 24H240M0 44H240" }),
				trace,
				ghost
			)
			let drawn = ""
			scopes.push(() => {
				const paths = scope(values)
				const next = `${paths.trace}${paths.ghost ?? ""}`
				if (next !== drawn) {
					drawn = next
					trace.setAttribute("d", paths.trace)
					ghost.setAttribute("d", paths.ghost ?? "")
				}
			})
			module.append(screen)
		}
		if (choices.length) {
			module.append(make("div", "choices", ...choices.map(createControl)))
		}
		if (knobs.length) {
			module.append(make("div", "knobs", ...knobs.map(createControl)))
		}
		modules.append(module)
	}
	scopes.forEach((draw) => draw())

	const panic = make("button", "panic", "All notes off") as HTMLButtonElement
	panic.type = "button"
	panic.addEventListener(EVENT_CLICK, () => {
		for (let channel = 0; channel < 16; channel++) {
			schedule(WAM_MIDI_EVENT, { bytes: [0xb0 | channel, 120, 0] })
		}
	})
	modules.querySelector('[data-module="performance"] .knobs')!.append(panic)

	const onAutomation = (event: Event) => {
		const { id, value, normalized } = (event as CustomEvent).detail.data
		const config = MOOG_PARAMETERS[id as ParameterId]
		if (config) {
			const next = normalized
				? config.minValue + value * (config.maxValue - config.minValue)
				: value
			values[id as ParameterId] = next
			setters.get(id)?.(next)
			scopes.forEach((draw) => draw())
		}
	}
	node.addEventListener(WAM_AUTOMATION_EVENT, onAutomation)

	const host = document.createElement("div")
	host.dataset.dynamicGui = ""
	const panel = make("section", "panel", modules)
	panel.setAttribute("aria-label", "Moog synthesizer")
	host.attachShadow({ mode: "open" }).append(make("style", "", PANEL_STYLE), panel)
	disposers.set(host, () => node.removeEventListener(WAM_AUTOMATION_EVENT, onAutomation))
	return host
}
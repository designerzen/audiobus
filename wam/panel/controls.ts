import {
	EVENT_CHANGE,
	EVENT_DOUBLE_CLICK,
	EVENT_INPUT,
	EVENT_VALUE_CHANGE
} from "../../events/event-constants"
import { KNOB_STYLE } from "./style"

export interface SynthParameter {
	label: string
	defaultValue: number
	minValue: number
	maxValue: number
	units?: string
	choices?: string[]
}
export interface SynthControl {
	element: HTMLElement
	set(value: number): void
}

const SVG = "http://www.w3.org/2000/svg"
export function svg(tag: string, attributes: Record<string, string>): SVGElement {
	const element = document.createElementNS(SVG, tag) as SVGElement
	for (const [name, value] of Object.entries(attributes)) {
		element.setAttribute(name, value)
	}
	return element
}
export function make(tag: string, className = "", ...children: Array<Node | string>): HTMLElement {
	const element = document.createElement(tag)
	if (className) {
		element.className = className
	}
	element.append(...children)
	return element
}

const signed = (value: number, digits: number) => {
	const text = Math.abs(value).toFixed(digits)
	return Number(text) === 0 ? text : `${value < 0 ? "−" : "+"}${text}`
}
/** A value as a player reads it: 640 Hz, 1.20 kHz, 250 ms, +7 ct, 30%. */
export function formatValue(config: SynthParameter, value: number): string {
	switch (config.units) {
		case "Hz":
			return value >= 1000
				? `${(value / 1000).toFixed(value >= 10000 ? 1 : 2)} kHz`
				: `${value >= 100 ? Math.round(value) : value.toFixed(value >= 20 ? 1 : 2)} Hz`
		case "s":
			return value >= 1
				? `${value.toFixed(2)} s`
				: `${Number((value * 1000).toFixed(value < 0.01 ? 1 : 0))} ms`
		case "cents":
			return `${signed(value, 0)} ct`
		case "oct":
			return `${config.minValue < 0 ? signed(value, 1) : value.toFixed(1)} oct`
		case "st":
			return `${value.toFixed(2)} st`
		default:
			// Amounts are fractions of one, except those whose range runs further.
			return `${Math.round((value / Math.max(1, config.maxValue)) * 100)}%`
	}
}

let knobSheet: CSSStyleSheet | undefined
/**
 * An ag-dial dressed as a synthesizer knob. Times and frequencies turn logarithmically, which the
 * dial has no scale for, so it holds a 0–100 position and its spoken value is replaced.
 */
export function createKnob(
	config: SynthParameter,
	caption: string,
	large: boolean,
	change: (value: number) => void
): SynthControl {
	const { minValue, maxValue, defaultValue, label } = config
	const logarithmic = minValue > 0
	const range = maxValue - minValue
	const toPosition = (value: number) =>
		logarithmic ? (Math.log(value / minValue) / Math.log(maxValue / minValue)) * 100 : value
	const fromPosition = (position: number) =>
		logarithmic ? minValue * (maxValue / minValue) ** (position / 100) : position
	const dial = document.createElement("ag-dial") as HTMLElement & { value: number }
	dial.className = "knob"
	const [min, max, step] = logarithmic
		? [0, 100, 0.5]
		: [minValue, maxValue, range > 50 ? 1 : range > 4 ? 0.1 : 0.01]
	for (const [name, value] of Object.entries({ label, min, max, step })) {
		dial.setAttribute(name, String(value))
	}
	const readout = make("span", "value")
	readout.setAttribute("aria-hidden", "true")
	const title = make("span", "caption", caption)
	title.setAttribute("aria-hidden", "true")
	const cell = make("div", "knob-cell", title, dial, readout)
	cell.title = "Double-click to reset"
	if (large) {
		cell.dataset.size = "large"
	}

	const shadow = dial.shadowRoot
	const describe = () => {
		const text = readout.textContent!
		const input = shadow?.querySelector('input[type="range"]')
		if (input && input.getAttribute("aria-valuetext") !== text) {
			input.setAttribute("aria-valuetext", text)
		}
		const announcement = shadow?.querySelector("[data-announcement]")
		if (announcement?.textContent && announcement.textContent !== `${label}: ${text}`) {
			announcement.textContent = `${label}: ${text}`
		}
	}
	if (shadow) {
		if (!knobSheet) {
			knobSheet = new CSSStyleSheet()
			knobSheet.replaceSync(KNOB_STYLE)
		}
		shadow.adoptedStyleSheets = [...shadow.adoptedStyleSheets, knobSheet]
		// The dial rewrites its spoken value whenever it moves or returns to the page.
		new MutationObserver(describe).observe(shadow, {
			subtree: true,
			childList: true,
			attributes: true,
			attributeFilter: ["aria-valuetext"]
		})
	}

	const show = (value: number) => {
		readout.textContent = formatValue(config, value)
		const percent = (at: number) => ((at - min) / (max - min)) * 100
		const position = percent(toPosition(value))
		// Bipolar knobs fill from their centre detent, the rest from the start of their travel.
		const origin = minValue < 0 ? percent(0) : 0
		dial.style.setProperty("--fill-start", Math.min(origin, position).toFixed(2))
		dial.style.setProperty("--fill-size", Math.abs(position - origin).toFixed(2))
		describe()
	}
	const set = (raw: number) => {
		const value = Math.max(minValue, Math.min(maxValue, raw))
		if (customElements.get("ag-dial")) {
			dial.value = toPosition(value)
		} else {
			dial.setAttribute("value", String(toPosition(value)))
		}
		show(value)
	}
	dial.addEventListener(EVENT_INPUT, (event) => {
		event.stopPropagation()
		const value = fromPosition(Number(dial.value))
		show(value)
		change(value)
	})
	dial.addEventListener(EVENT_CHANGE, (event) => event.stopPropagation())
	dial.addEventListener(EVENT_DOUBLE_CLICK, (event) => {
		event.stopPropagation()
		if (!event.composedPath().some((target) => target instanceof HTMLButtonElement)) {
			set(defaultValue)
			change(defaultValue)
		}
	})
	return { element: cell, set }
}

const WAVE_PATHS: Record<string, string> = {
	Saw: "M2 14 12 2v12L22 2v12",
	Square: "M2 14V2h10v12h10V2",
	Triangle: "M2 8l5-6 10 12 5-6",
	Sine: "M2 8c3-8 7-8 10 0s7 8 10 0"
}
/** An ag-segmented row of switch positions; waveforms are drawn as well as named. */
export function createChoice(
	config: SynthParameter,
	caption: string,
	change: (value: number) => void
): SynthControl {
	const title = make("span", "caption", caption)
	title.setAttribute("aria-hidden", "true")
	const control = make(
		"ui-segmented-control",
		"",
		make("ui-segmented-control-indicator"),
		...config.choices!.map((name, index) => {
			const item = make("ui-segmented-control-item")
			item.setAttribute("value", String(index))
			if (WAVE_PATHS[name]) {
				const icon = svg("svg", { viewBox: "0 0 24 16", "aria-hidden": "true" })
				icon.append(svg("path", { d: WAVE_PATHS[name] }))
				item.append(icon, make("span", "sr-only", name))
				item.title = name
			} else {
				item.textContent = name
			}
			return item
		})
	) as HTMLElement & { value: string }
	control.setAttribute("aria-label", config.label)
	const status = make("p", "sr-only")
	status.dataset.feedback = ""
	status.setAttribute("role", "status")
	control.addEventListener(EVENT_VALUE_CHANGE, (event) => {
		event.stopPropagation()
		const value = (event as CustomEvent<{ value: unknown }>).detail?.value
		if (typeof value === "string" && value) {
			change(Number(value))
		}
	})
	return {
		element: make("div", "choice", title, make("ag-segmented", "", control, status)),
		set(raw) {
			const value = String(Math.round(raw))
			if (!customElements.get("ui-segmented-control")) {
				control.setAttribute("default-value", value)
			} else if (control.value !== value) {
				control.value = value
			}
		}
	}
}
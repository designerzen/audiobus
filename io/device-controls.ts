import { EVENT_CHANGE, EVENT_CLICK, EVENT_CONFIGURATION_CHANGED } from "../events/event-constants"

const STYLE_ID = "device-controls-style"
const PANEL_CSS = `
.device-panel{--ag-surface:var(--col-surface-sunken,#111);--ag-surface-muted:var(--col-surface-sunken,#1a1a1a);--ag-text:var(--col-text,#fff);--ag-text-muted:var(--col-muted,#aaa);--ag-border:var(--col-line-strong,#666);--ag-control-border:var(--col-line-strong,#888);--ag-track:var(--col-surface-sunken,#333);--ag-accent:var(--col-accent,#fff);--ag-on-accent:var(--col-on-accent,#000);--ag-step-size:36px;--ag-target-size:36px;--ag-font-body:inherit;--ag-font-heading:inherit;--ag-radius-control:6px;--ag-focus-width:2px;--ag-focus-offset:2px;display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,15rem),1fr));gap:.5rem .75rem;align-items:start;container-type:inline-size}
.device-panel>*:not(label){grid-column:1/-1}
.device-panel>label{display:grid;gap:.15rem;min-width:0;font-size:.8125rem}
.device-panel>label>input,.device-panel>label>select{width:100%;min-width:0;box-sizing:border-box}
.device-panel .device-number{display:block;min-width:0}
.device-panel .device-number .slider-heading{display:flex;justify-content:space-between;align-items:baseline;margin:0 0 .125rem;gap:.5rem}
.device-panel .device-number .slider-output{font-size:.9rem;min-width:0;letter-spacing:0;font-family:var(--ag-font-mono,monospace)}
.device-panel .device-number .slider-row{gap:.5rem;align-items:center}
.device-panel .device-number ui-slider-control{height:36px}
.device-panel .device-number ui-slider-thumb{width:36px;height:36px}
.device-panel .device-number ui-slider-thumb::before{width:16px;height:16px;border-width:4px;box-shadow:none}
.device-panel .device-number .step-button{min-width:36px;min-height:36px;width:36px;height:36px;font-size:1.1rem;border:1px solid var(--ag-control-border);border-radius:var(--ag-radius-control);color:inherit;cursor:pointer}
.device-panel .device-number .slider-scale,.device-panel .device-number .tick-marks,.device-panel .device-number ui-field-description{display:none}
.device-panel .device-number .slider-rail{display:flex;align-items:center}
.device-panel .device-number ui-slider-control{width:100%}
.device-panel .device-number-model{position:absolute;inline-size:1px;block-size:1px;overflow:hidden;clip-path:inset(50%);opacity:0;pointer-events:none}
`

function installPanelStyle(): void {
	if (document.getElementById(STYLE_ID)) {
		return
	}
	const style = document.createElement("style")
	style.id = STYLE_ID
	style.textContent = PANEL_CSS
	document.head.append(style)
}

export function devicePanel(): HTMLDivElement {
	installPanelStyle()
	const panel = document.createElement("div")
	panel.className = "nodrag nopan nowheel device-panel"
	return panel
}

/**
 * A numeric setting as an accessible-gadgets slider: drag, or single-tap the − / +
 * buttons. A visually hidden number input mirrors the value so callers and tests that
 * read or set the input keep working.
 */
export function numberControl(
	panel: HTMLElement,
	title: string,
	value: number,
	min: number,
	max: number,
	change: (value: number) => void,
	step = 1
): HTMLInputElement {
	void import("accessible-gadgets/src/components/slider")
	const label = document.createElement("div"),
		slider = document.createElement("ag-slider"),
		input = document.createElement("input")
	label.className = "device-number"
	slider.setAttribute("label", title)
	slider.setAttribute("min", String(min))
	slider.setAttribute("max", String(max))
	slider.setAttribute("step", String(step))
	slider.setAttribute("value", String(value))
	input.type = "number"
	input.className = "device-number-model"
	input.tabIndex = -1
	input.setAttribute("aria-hidden", "true")
	input.value = String(value)
	input.min = String(min)
	input.max = String(max)
	input.step = String(step)
	const native = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!
	// Programmatic updates to the mirror (configuration changes) move the slider too.
	Object.defineProperty(input, "value", {
		get: () => native.get!.call(input),
		set: (next: string) => {
			native.set!.call(input, next)
			const number = Number(next)
			if (Number.isFinite(number) && Number(slider.value) !== number) {
				slider.value = number
			}
		}
	})
	const commit = (next: number) => {
		next = Math.min(max, Math.max(min, step === 1 ? Math.round(next) : next))
		native.set!.call(input, String(next))
		value = next
		change(next)
	}
	input.addEventListener(EVENT_CHANGE, () => {
		if (!input.value.trim() || !Number.isFinite(input.valueAsNumber)) {
			input.value = String(value)
			return
		}
		commit(input.valueAsNumber)
	})
	slider.addEventListener(EVENT_CHANGE, (event) => {
		event.stopPropagation()
		const next = Number(slider.value)
		if (Number.isFinite(next) && next !== value) {
			commit(next)
		}
	})
	label.append(slider, input)
	panel.append(label)
	return input
}
export function action(
	panel: HTMLElement,
	title: string,
	run: () => void | Promise<void>,
	status?: HTMLElement
): HTMLButtonElement {
	const button = document.createElement("button")
	button.type = "button"
	button.textContent = title
	button.addEventListener(EVENT_CLICK, async () => {
		button.disabled = true
		try {
			await run()
		} catch (error) {
			if (status) {
				status.textContent = error instanceof Error ? error.message : String(error)
			}
		} finally {
			button.disabled = false
		}
	})
	panel.append(button)
	return button
}

export function changed(device: EventTarget): void {
	device.dispatchEvent(new Event(EVENT_CONFIGURATION_CHANGED))
}

export function downloadJSON(value: unknown, name: string): void {
	const url = URL.createObjectURL(new Blob([JSON.stringify(value)], { type: "application/json" }))
	const link = document.createElement("a")
	link.href = url
	link.download = name
	link.click()
	setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function bounded(value: unknown, fallback: number, min: number, max: number): number {
	return typeof value === "number" && Number.isFinite(value)
		? Math.min(max, Math.max(min, value))
		: fallback
}
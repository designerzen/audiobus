import {
	EVENT_CHANGE,
	EVENT_CHECKED_CHANGE,
	EVENT_CLICK,
	EVENT_CONFIGURATION_CHANGED,
	EVENT_VALUE_CHANGE
} from "../events/event-constants"

const STYLE_ID = "device-controls-style"
const PANEL_CSS = `
.device-panel{--ag-surface:var(--col-surface-sunken,#111);--ag-surface-muted:var(--col-surface-raised,var(--col-surface-sunken,#1a1a1a));--ag-text:var(--col-fg,var(--col-text,currentColor));--ag-text-muted:var(--col-muted,#aaa);--ag-border:var(--col-line,#555);--ag-control-border:var(--col-line-strong,#888);--ag-track:var(--col-surface-sunken,#333);--ag-accent:var(--col-accent,#fff);--ag-accent-soft:var(--col-accent-soft,color-mix(in oklch,var(--ag-accent) 16%,transparent));--ag-on-accent:var(--col-on-accent,#000);--ag-font-body:var(--font-ui,inherit);--ag-font-heading:var(--font-ui,inherit);--ag-radius-control:var(--radius-sm,6px);--ag-focus-width:var(--focus-ring-width,2px);--ag-focus-offset:var(--focus-ring-offset,2px);inline-size:100%;min-inline-size:0;max-inline-size:none;box-sizing:border-box;display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,15rem),1fr));gap:.75rem 1rem;align-items:start;align-content:start;container:device-panel / inline-size;color:var(--ag-text);font-family:var(--ag-font-body)}
.device-panel>*:not(label):not(.device-number):not(ag-select):not(ag-switch):not(ag-checkbox):not(ag-input){grid-column:1/-1}
.device-panel>label{display:grid;gap:.25rem;min-width:0;font-size:var(--text-sm,.8125rem)}
.device-panel>label>input,.device-panel>label>select{width:100%;min-width:0;box-sizing:border-box}
.device-panel .device-number{display:block;min-width:0}
.device-panel .device-number-model{position:absolute;inline-size:1px;block-size:1px;overflow:hidden;clip-path:inset(50%);opacity:0;pointer-events:none}
.device-panel fieldset{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,15rem),1fr));gap:.75rem 1rem;align-items:start;min-inline-size:0;margin:0;padding:.75rem;border:1px solid var(--col-line,var(--ag-border));border-radius:var(--radius-md,10px);background:var(--col-surface-sunken,transparent)}
.device-panel fieldset>legend{padding-inline:.4rem;font-size:var(--text-xs,.75rem);font-weight:700;letter-spacing:.04em;color:var(--ag-text)}
@container device-panel (min-width: 52rem){.device-panel>fieldset{gap:1rem 1.25rem;padding:1rem}}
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

const gadgetsSupported = () => typeof HTMLElement.prototype.attachInternals === "function"

/**
 * Loaders for gadgets that static markup uses. Each resolves once the element is defined;
 * without form-associated custom elements the markup stays plain and the promise resolves at once.
 */
export const loadSliderGadget = async (): Promise<void> => {
	if (gadgetsSupported()) {
		await import("accessible-gadgets/src/components/slider")
	}
}
export const loadDialGadget = async (): Promise<void> => {
	if (gadgetsSupported()) {
		await import("accessible-gadgets/src/components/dial")
	}
}
export const loadSegmentedGadget = async (): Promise<void> => {
	if (gadgetsSupported()) {
		await import("accessible-gadgets/src/components/segmented")
	}
}
export const loadSelectGadget = async (): Promise<void> => {
	if (gadgetsSupported()) {
		await import("accessible-gadgets/src/components/select")
	}
}
export const loadCheckboxGadget = async (): Promise<void> => {
	if (gadgetsSupported()) {
		await import("accessible-gadgets/src/components/checkbox")
	}
}
export const loadInputGadget = async (): Promise<void> => {
	if (gadgetsSupported()) {
		await import("accessible-gadgets/src/components/input")
	}
}
/** A popover is not form-associated, and its panel stays hidden until defined, so it always loads. */
export const loadPopoverGadget = async (): Promise<void> => {
	await import("accessible-gadgets/src/components/popover")
}

/** One option of an accessible-gadgets select, built the way `gadgetSelect` builds its own. */
export function gadgetSelectItem(value: string, name: string): HTMLElement {
	const item = document.createElement("ui-select-item"),
		text = document.createElement("ui-select-item-text"),
		indicator = document.createElement("ui-select-item-indicator")
	text.textContent = name
	indicator.setAttribute("aria-hidden", "true")
	indicator.textContent = "✓"
	item.setAttribute("value", value)
	item.append(text, indicator)
	return item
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
	void loadSliderGadget()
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

/** An accessible-gadgets switch or checkbox with its label and live status. */
export function gadgetChoice(tag: "switch" | "checkbox", text: string, checked: boolean) {
	const host = document.createElement(`ag-${tag}`),
		field = document.createElement("ui-field"),
		label = document.createElement("label"),
		control = document.createElement(`ui-${tag}`),
		caption = document.createElement("span"),
		status = document.createElement("p")
	label.className = tag === "switch" ? "choice-label switch-label" : "choice-label"
	caption.textContent = text
	if (checked) {
		control.setAttribute("default-checked", "")
	}
	if (tag === "switch") {
		control.append(document.createElement("ui-switch-thumb"))
		label.append(caption, control)
	} else {
		const indicator = document.createElement("ui-checkbox-indicator")
		indicator.setAttribute("aria-hidden", "true")
		indicator.textContent = "✓"
		control.append(indicator)
		label.append(control, caption)
	}
	status.dataset.feedback = ""
	status.setAttribute("role", "status")
	status.setAttribute("aria-atomic", "true")
	status.className = "sr-only"
	field.append(label)
	host.append(field, status)
	return { host, control: control as HTMLElement & { checked: boolean } }
}

/** An accessible-gadgets checkbox with its labelled control. */
export function gadgetCheckbox(text: string, checked: boolean) {
	if (typeof HTMLElement.prototype.attachInternals === "function") {
		void import("accessible-gadgets/src/components/checkbox")
	}
	return gadgetChoice("checkbox", text, checked)
}
/** An accessible-gadgets switch that reports each change of its checked state. */
export function gadgetSwitch(text: string, checked: boolean, change: (checked: boolean) => void) {
	// The gadgets need form-associated custom elements; without them the markup stays plain.
	if (typeof HTMLElement.prototype.attachInternals === "function") {
		void import("accessible-gadgets/src/components/switch")
	}
	const choice = gadgetChoice("switch", text, checked)
	choice.control.addEventListener(EVENT_CHECKED_CHANGE, (event) =>
		change(Boolean((event as CustomEvent<{ value: boolean }>).detail?.value))
	)
	return choice
}
/** An accessible-gadgets select that reports each newly chosen value. */
export function gadgetSelect(
	text: string,
	choices: ReadonlyArray<{ name: string; value: string }>,
	selected: string,
	change: (value: string) => void
) {
	if (typeof HTMLElement.prototype.attachInternals === "function") {
		void import("accessible-gadgets/src/components/select")
	}
	const make = <T extends HTMLElement>(tag: string, ...children: Array<Node | string>) => {
		const node = document.createElement(tag) as T
		node.append(...children)
		return node
	}
	const host = make("ag-select"),
		control = make<HTMLElement & { value: string }>("ui-select"),
		caption = make("ui-select-label", make("label", text)),
		trigger = make<HTMLButtonElement>("button", make("ui-select-value")),
		content = make("ui-select-content"),
		status = make("p")
	caption.setAttribute("as-child", "")
	trigger.type = "button"
	trigger.className = "select-trigger"
	control.setAttribute("default-value", selected)
	for (const choice of choices) {
		content.append(gadgetSelectItem(choice.value, choice.name))
	}
	status.dataset.feedback = ""
	status.setAttribute("role", "status")
	status.setAttribute("aria-atomic", "true")
	status.className = "sr-only"
	control.append(caption, make("ui-select-trigger", trigger), content)
	host.append(control, status)
	control.addEventListener(EVENT_VALUE_CHANGE, (event) => {
		const value = (event as CustomEvent<{ value: string }>).detail?.value
		if (typeof value === "string") {
			change(value)
		}
	})
	const set = (value: string) => {
		if (customElements.get("ui-select")) {
			control.value = value
		} else {
			control.setAttribute("default-value", value)
		}
	}
	return { host, control, set }
}
/** A text or number field styled and announced by accessible-gadgets. */
export function gadgetInput(text: string) {
	if (typeof HTMLElement.prototype.attachInternals === "function") {
		void import("accessible-gadgets/src/components/input")
	}
	const make = <T extends HTMLElement>(tag: string, ...children: Node[]) => {
		const node = document.createElement(tag) as T
		node.append(...children)
		return node
	}
	const control = document.createElement("input")
	control.id = `field-${crypto.randomUUID()}`
	const caption = document.createElement("label")
	caption.textContent = text
	caption.htmlFor = control.id
	const labelSlot = make("ui-field-label", caption)
	labelSlot.setAttribute("as-child", "")
	const host = make("ag-input", make("ui-field", labelSlot, make("ui-input", control)))
	return { host, control }
}
/** An accessible-gadgets multi-line field; the native textarea stays the model for `value`. */
export function gadgetTextarea(text: string, rows = 8) {
	if (typeof HTMLElement.prototype.attachInternals === "function") {
		void import("accessible-gadgets/src/components/textarea")
	}
	const control = document.createElement("textarea")
	control.setAttribute("aria-label", text)
	control.rows = rows
	const inner = document.createElement("ui-textarea")
	inner.append(control)
	const host = document.createElement("ag-textarea")
	host.append(inner)
	return { host, control }
}

/** An accessible-gadgets file picker whose button opens the chooser and reports the chosen files. */
export function gadgetFile(text: string, accept: string, change: (files: readonly File[]) => void) {
	if (typeof HTMLElement.prototype.attachInternals === "function") {
		void import("accessible-gadgets/src/components/file")
	}
	const host = document.createElement("ag-file")
	const control = document.createElement("ui-file-input") as HTMLElement & {
		value: readonly File[]
	}
	control.setAttribute("accept", accept)
	control.setAttribute("aria-label", text)
	const trigger = document.createElement("ui-file-input-trigger")
	const label = document.createElement("button")
	label.type = "button"
	label.textContent = text
	trigger.append(label)
	control.append(trigger)
	host.append(control)
	control.addEventListener(EVENT_VALUE_CHANGE, (event) => {
		const files = (event as CustomEvent<{ value: readonly File[] }>).detail?.value
		if (files?.length) {
			change(files)
		}
	})
	return { host, control }
}
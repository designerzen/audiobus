import { loadDialGadget, loadSegmentedGadget } from "../../io/device-controls"
import { WAM_AUTOMATION_EVENT } from "../host"
import { createChoice, createKnob, make, svg, type SynthParameter } from "./controls"
import { PANEL_STYLE } from "./style"

/** Every scope draws in this box, stretched to its module's width. */
export const SCOPE_WIDTH = 240
export const SCOPE_HEIGHT = 64
export const SCOPE_EDGE = 5
export const scopePoint = (x: number, y: number) => `${x.toFixed(1)} ${y.toFixed(1)}`

/** SVG path data: the sound as set, and optionally where it goes when played. */
export interface ScopePaths {
	trace: string
	ghost?: string
}

export interface SynthPanelOptions<Id extends string, Group extends string> {
	label: string
	parameters: Record<Id, SynthParameter>
	/** The panel's modules in reading order, each with the parameters it holds. */
	groups: Record<Group, readonly Id[]>
	/** Shorter names for controls whose module already says what they belong to. */
	captions?: Partial<Record<Id, string>>
	scopes?: Partial<Record<Group, (values: Record<Id, number>) => ScopePaths>>
	/** The parameter whose knob is drawn larger. */
	large?: Id
	/** Modules that set their knobs beside their switches rather than beneath. */
	beside?: readonly Group[]
	/** Colours and finish, appended to the shared panel style. */
	style: string
}

const disposers = new WeakMap<HTMLElement, () => void>()
export function destroySynthPanel(gui: HTMLElement): void {
	disposers.get(gui)?.()
	disposers.delete(gui)
	gui.remove()
}

/** Builds a WAM instrument's panel from its parameters and keeps it in step with host automation. */
export async function createSynthPanel<Id extends string, Group extends string>(
	node: any,
	options: SynthPanelOptions<Id, Group>
): Promise<{ host: HTMLElement; root: ShadowRoot }> {
	const { parameters, captions, scopes = {}, beside = [] } = options
	const [stored] = await Promise.all([
		node.getParameterValues(),
		loadDialGadget(),
		loadSegmentedGadget()
	])
	const values = {} as Record<Id, number>
	const setters = new Map<Id, (value: number) => void>()
	const redraws: Array<() => void> = []
	const redraw = () => redraws.forEach((draw) => draw())

	const createControl = (id: Id) => {
		const config = parameters[id]
		const caption = captions?.[id] ?? config.label
		const change = (value: number) => {
			values[id] = value
			redraw()
			node.scheduleEvents({
				type: WAM_AUTOMATION_EVENT,
				time: node.context.currentTime,
				data: { id, value, normalized: false }
			})
		}
		const control = config.choices
			? createChoice(config, caption, change)
			: createKnob(config, caption, id === options.large, change)
		values[id] = stored[id]?.value ?? config.defaultValue
		control.set(values[id])
		setters.set(id, control.set)
		return control.element
	}
	const createScope = (paths: (values: Record<Id, number>) => ScopePaths) => {
		const trace = svg("path", { class: "trace" })
		const ghost = svg("path", { class: "ghost" })
		const screen = svg("svg", {
			class: "scope",
			viewBox: `0 0 ${SCOPE_WIDTH} ${SCOPE_HEIGHT}`,
			preserveAspectRatio: "none",
			"aria-hidden": "true"
		})
		screen.append(
			svg("path", { class: "grid", d: "M60 0V64M120 0V64M180 0V64M0 24H240M0 44H240" }),
			trace,
			ghost
		)
		let drawn = ""
		redraws.push(() => {
			const next = paths(values)
			const key = `${next.trace}|${next.ghost ?? ""}`
			if (key !== drawn) {
				drawn = key
				trace.setAttribute("d", next.trace)
				ghost.setAttribute("d", next.ghost ?? "")
			}
		})
		return screen
	}

	const modules = make("div", "modules")
	for (const [name, ids] of Object.entries(options.groups) as Array<[Group, readonly Id[]]>) {
		const module = make("fieldset", "module", make("legend", "", name))
		module.dataset.module = name.toLowerCase().replaceAll(" ", "-")
		module.toggleAttribute("data-beside", beside.includes(name))
		const scope = (scopes as NonNullable<typeof options.scopes>)[name]
		if (scope) {
			module.append(createScope(scope))
		}
		const choices = ids.filter((id) => parameters[id].choices)
		if (choices.length) {
			module.append(make("div", "choices", ...choices.map(createControl)))
		}
		const knobs = ids.filter((id) => !parameters[id].choices)
		if (knobs.length) {
			module.append(make("div", "knobs", ...knobs.map(createControl)))
		}
		modules.append(module)
	}
	redraw()

	const onAutomation = (event: Event) => {
		const { id, value, normalized } = (event as CustomEvent).detail.data
		const config = parameters[id as Id]
		if (config) {
			const { minValue, maxValue } = config
			const next = normalized ? minValue + value * (maxValue - minValue) : value
			values[id as Id] = next
			setters.get(id)?.(next)
			redraw()
		}
	}
	node.addEventListener(WAM_AUTOMATION_EVENT, onAutomation)

	const host = document.createElement("div")
	host.dataset.dynamicGui = ""
	const panel = make("section", "panel", modules)
	panel.setAttribute("aria-label", options.label)
	const root = host.attachShadow({ mode: "open" })
	root.append(make("style", "", `${PANEL_STYLE}${options.style}`), panel)
	disposers.set(host, () => node.removeEventListener(WAM_AUTOMATION_EVENT, onAutomation))
	return { host, root }
}
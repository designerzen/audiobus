import { EVENT_CONFIGURATION_CHANGED } from "../../events/event-constants"
import type { IAudioCommand } from "../../commands/audio-command-interface"
import type { IAudioOutput } from "./output-interface"

const MIDI_CHANNELS = Array.from({ length: 16 }, (_, index) => index + 1)
const STYLE_ID = "output-channel-picker-style"
const PICKER_CSS = `
.output-channel-picker{display:grid;gap:.75rem;margin:0;padding:0;border:0;min-width:0}
.output-channel-picker>legend{padding:0;margin-bottom:.25rem;font-weight:600}
.output-channel-picker .output-channel-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:.25rem .75rem}
.output-channel-picker .output-channel-grid[hidden]{display:none}
`

const filters = new WeakMap<object, number[]>()
const installed = new WeakSet<object>()
export function outputReceiveChannels(output: object): number[] | undefined {
	return (
		filters.get(output) ??
		(output as { options?: { receiveChannels?: number[] } }).options?.receiveChannels
	)
}
export function acceptsOutputChannel(output: object, command: IAudioCommand): boolean {
	const channels = outputReceiveChannels(output)
	// Realtime/system messages are channel-less; legacy commands default to channel one.
	if (
		(command.raw?.[0] ?? 0) >= 0xf0 ||
		(command.ump && ![2, 4].includes(command.ump[0] >>> 28))
	) {
		return true
	}
	return !channels?.length || channels.includes(command.channel >= 1 ? command.channel : 1)
}
export function installOutputChannelFilter(output: IAudioOutput, initial?: number[]): void {
	if (installed.has(output)) {
		return
	}
	installed.add(output)
	if (initial) {
		filters.set(output, [...initial])
	}
}

/** Restrict an output to the given MIDI channels; an empty list receives every channel. */
export function setOutputReceiveChannels(output: IAudioOutput, channels: number[]): void {
	const next = [...new Set(channels)]
		.filter((n) => MIDI_CHANNELS.includes(n))
		.sort((a, b) => a - b)
	output.allNotesOff()
	filters.set(output, next)
	if (output instanceof EventTarget) {
		output.dispatchEvent(new Event(EVENT_CONFIGURATION_CHANGED))
	}
}

/** Short human summary of an output's channel filter, e.g. "All" or "1, 3, 10". */
export function describeOutputReceiveChannels(output: object): string {
	const channels = outputReceiveChannels(output)
	return channels?.length ? channels.join(", ") : "All"
}

function installPickerStyle(): void {
	if (document.getElementById(STYLE_ID)) {
		return
	}
	const style = document.createElement("style")
	style.id = STYLE_ID
	style.textContent = PICKER_CSS
	document.head.append(style)
}

function choice(tag: "switch" | "checkbox", text: string, checked: boolean) {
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

/**
 * Accessible-gadgets picker for the MIDI channels an output receives. Changes apply
 * immediately; "All channels" clears the filter. At least one channel stays selected.
 */
export function createOutputChannelPicker(output: IAudioOutput): HTMLFieldSetElement {
	void import("accessible-gadgets/src/components/switch")
	void import("accessible-gadgets/src/components/checkbox")
	installPickerStyle()
	const current = outputReceiveChannels(output) ?? []
	const picker = document.createElement("fieldset"),
		legend = document.createElement("legend"),
		grid = document.createElement("div"),
		all = choice("switch", "All channels", current.length === 0)
	picker.className = "output-channel-picker"
	legend.textContent = "Receive song channels"
	grid.className = "output-channel-grid"
	grid.setAttribute("role", "group")
	grid.setAttribute("aria-label", "MIDI channels")
	grid.hidden = current.length === 0
	const boxes = MIDI_CHANNELS.map((channel) => {
		const box = choice("checkbox", String(channel), current.includes(channel))
		box.control.setAttribute("aria-label", `Channel ${channel}`)
		grid.append(box.host)
		return { channel, control: box.control }
	})
	const selected = () => boxes.filter((box) => box.control.checked).map((box) => box.channel)
	all.control.addEventListener("checkedchange", (event) => {
		const on = Boolean((event as CustomEvent<{ value: boolean }>).detail?.value)
		grid.hidden = on
		if (on) {
			setOutputReceiveChannels(output, [])
			return
		}
		// Leaving "all" needs a starting selection: keep any ticks, else start on channel 1.
		if (!selected().length) {
			boxes[0].control.checked = true
		}
		setOutputReceiveChannels(output, selected())
	})
	for (const box of boxes) {
		box.control.addEventListener("checkedchange", () => {
			queueMicrotask(() => {
				const channels = selected()
				if (!channels.length) {
					// An empty filter would mean "all"; keep the last channel instead.
					box.control.checked = true
					return
				}
				setOutputReceiveChannels(output, channels)
			})
		})
	}
	picker.append(legend, all.host, grid)
	return picker
}
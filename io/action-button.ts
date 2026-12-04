import "accessible-gadgets/src/components/button"

/** An accessible-gadgets action with native keyboard and button semantics. */
export function createActionButton(label: string): {
	host: HTMLElement
	button: HTMLButtonElement
} {
	const host = document.createElement("ag-button")
	const control = document.createElement("ui-button")
	const button = document.createElement("button")
	button.type = "button"
	button.textContent = label
	control.append(button)
	host.append(control)
	return { host, button }
}
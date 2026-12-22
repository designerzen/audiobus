/** Shared checks for whether a focused control already owns a keystroke. */

/** Controls that consume ordinary typed characters. */
export const TEXT_FIELDS =
	"textarea, [contenteditable]:not([contenteditable='false']), [role='textbox'], [role='combobox']"

/** Overlays that own their own keys, Escape in particular. */
export const OVERLAYS = "ui-dialog-content, [popover]"

export const TEXT_ENTRY = `${TEXT_FIELDS}, ${OVERLAYS}`

/** Controls activated by Space or Enter. */
export const ACTIVATABLE = "button, a[href], summary, [role='tab'], [role='menuitem']"

/** Form controls that use arrows, Space or typed characters themselves. */
export const FORM_CONTROLS = "input, select"

/** Like Element.closest, but continues past shadow roots to their hosts. */
export const closestComposed = (element: Element | null, selector: string): Element | null => {
	let node: Element | null = element
	while (node) {
		const match = node.closest(selector)
		if (match) {
			return match
		}
		const root = node.getRootNode()
		node = root instanceof ShadowRoot ? root.host : null
	}
	return null
}

/** The focused element, looking inside open shadow roots such as ag-* components. */
export const focusedElement = (): Element | null => {
	let active = document.activeElement
	while (active?.shadowRoot?.activeElement) {
		active = active.shadowRoot.activeElement
	}
	return active
}
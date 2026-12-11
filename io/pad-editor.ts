import { EVENT_CLICK, EVENT_CLOSE, EVENT_SUBMIT } from "../events/event-constants"
import { gadgetInput } from "./device-controls"
import type { PadBinding } from "./pad-bindings"

/** Cosmo-style per-pad editing, shared by both pad inputs. */
export function createPadEditor() {
	let dialog: HTMLDialogElement | undefined
	const close = () => {
		dialog?.close()
		dialog?.remove()
		dialog = undefined
	}
	return {
		close,
		open(
			index: number,
			binding: Required<PadBinding>,
			usedTriggers: string[],
			save: (value: PadBinding) => void
		) {
			close()
			const previous = document.activeElement as HTMLElement | null
			dialog = document.createElement("dialog")
			const form = document.createElement("form"),
				title = document.createElement("h2")
			title.id = `pad-editor-${crypto.randomUUID()}`
			title.textContent = `Edit pad ${index + 1}`
			dialog.setAttribute("aria-labelledby", title.id)
			form.style.cssText = "display:grid;gap:1rem;min-width:min(22rem,75vw)"
			const label = gadgetInput("Label"),
				trigger = gadgetInput("Number key (0–9, or blank for deck only)"),
				notes = gadgetInput("MIDI notes (comma separated)")
			label.control.value = binding.label
			label.control.maxLength = 12
			trigger.control.value = binding.trigger
			trigger.control.maxLength = 1
			notes.control.value = binding.notes.join(", ")
			const status = document.createElement("p")
			status.setAttribute("role", "alert")
			const confirm = document.createElement("button"),
				cancel = document.createElement("button")
			confirm.type = "submit"
			confirm.textContent = "Save"
			cancel.type = "button"
			cancel.textContent = "Cancel"
			cancel.addEventListener(EVENT_CLICK, close)
			form.append(title, label.host, trigger.host, notes.host, status, confirm, cancel)
			form.addEventListener(EVENT_SUBMIT, (event) => {
				event.preventDefault()
				const key = trigger.control.value.trim(),
					text = notes.control.value.trim()
				const values = text.split(/[\s,]+/).map(Number)
				if (!/^\d?$/.test(key) || (key && usedTriggers.includes(key))) {
					status.textContent = "Choose an unused number key, or leave it blank."
					return
				}
				if (
					!text ||
					values.length > 8 ||
					!values.every((value) => Number.isInteger(value) && value >= 0 && value <= 127)
				) {
					status.textContent = "Enter one to eight MIDI notes between 0 and 127."
					return
				}
				save({
					label: label.control.value.trim(),
					trigger: key,
					notes: [...new Set(values)]
				})
				close()
			})
			const current = dialog
			current.addEventListener(
				EVENT_CLOSE,
				() => {
					current.remove()
					if (dialog === current) {
						dialog = undefined
					}
					previous?.focus()
				},
				{ once: true }
			)
			dialog.append(form)
			document.body.append(dialog)
			dialog.showModal()
			label.control.focus()
		}
	}
}
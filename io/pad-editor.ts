import {
	closeDialog,
	createDialogGadget,
	dialogCloser,
	onDialogClose,
	openDialog
} from "control-surface/dialog"
import { EVENT_SUBMIT } from "../events/event-constants"
import { gadgetInput } from "./device-controls"
import type { PadBinding } from "./pad-bindings"

/** Cosmo-style per-pad editing, shared by both pad inputs. */
export function createPadEditor() {
	let dialog: HTMLElement | undefined
	const close = () => {
		const current = dialog
		dialog = undefined
		if (current) {
			closeDialog(current)
			current.remove()
		}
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
			const gadget = createDialogGadget({
				title: `Edit pad ${index + 1}`,
				closeOnOutsidePress: false
			})
			dialog = gadget.host
			const form = document.createElement("form")
			form.id = `pad-editor-${crypto.randomUUID()}`
			form.style.cssText = "display:grid;gap:1rem"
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
			const confirm = document.createElement("button")
			confirm.type = "submit"
			confirm.setAttribute("form", form.id)
			confirm.textContent = "Save"
			form.append(label.host, trigger.host, notes.host, status)
			gadget.addActions(confirm, dialogCloser("Cancel"))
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
			const current = gadget.host
			onDialogClose(
				current,
				() => {
					current.remove()
					if (dialog === current) {
						dialog = undefined
					}
				},
				{ once: true }
			)
			gadget.content.append(form)
			document.body.append(current)
			openDialog(current, label.control)
		}
	}
}
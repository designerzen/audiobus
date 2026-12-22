import { OPEN_DIALOG } from "control-surface/dialog"
/** Shared numbered pad bindings for the Pads and Stream Deck inputs. */
export const PAD_MODES = ["pads", "chords", "drums", "samples"] as const
export type PadMode = (typeof PAD_MODES)[number]
export interface PadBinding {
	label?: string
	trigger?: string
	notes?: number[]
}
export const PAD_DRUMS = [36, 38, 42, 46, 41, 45, 49, 51]
export const PAD_CHORDS = [
	[0, 4, 7],
	[2, 5, 9],
	[4, 7, 11],
	[5, 9, 12],
	[7, 11, 14],
	[9, 12, 16],
	[11, 14, 17],
	[12, 16, 19]
]

export function padNotes(mode: PadMode, index: number, root: number): number[] {
	if (mode === "drums") {
		return [PAD_DRUMS[index % PAD_DRUMS.length]]
	}
	if (mode === "chords") {
		return PAD_CHORDS[index % PAD_CHORDS.length].map((note) => root + note)
	}
	return [(mode === "samples" ? 60 : root) + index]
}

export function resolvePadBinding(value: PadBinding | undefined, index: number, notes: number[]) {
	const validNotes =
		Array.isArray(value?.notes) &&
		value.notes.length > 0 &&
		value.notes.length <= 8 &&
		value.notes.every((note) => Number.isInteger(note) && note >= 0 && note <= 127)
	return {
		label: typeof value?.label === "string" ? value.label.trim().slice(0, 12) : "",
		trigger:
			typeof value?.trigger === "string" && /^\d?$/.test(value.trigger)
				? value.trigger
				: index < 9
					? String(index + 1)
					: "",
		notes: validNotes
			? [...new Set(value!.notes!)]
			: notes.filter((note) => note >= 0 && note <= 127)
	}
}

/** Number keys belong to the selected bank; editing, dialogs and other shortcuts keep theirs. */
export function padTriggerIndex(
	event: KeyboardEvent,
	bindings: Array<{ trigger: string }>
): number {
	if (
		event.defaultPrevented ||
		event.isComposing ||
		event.ctrlKey ||
		event.altKey ||
		event.metaKey ||
		event.shiftKey ||
		document.documentElement.dataset.shortcuts === "off" ||
		document.querySelector(OPEN_DIALOG)
	) {
		return -1
	}
	const protectedTarget = (target: EventTarget | null) => {
		if (!(target instanceof HTMLElement)) {
			return false
		}
		if (
			target.isContentEditable ||
			target.closest(
				"input, textarea, select, ag-input, ui-dialog-content, [contenteditable]"
			)
		) {
			return true
		}
		return (
			!!target.closest("button, a[href], summary, ag-select") &&
			!target.closest("[data-keyboard-notes]")
		)
	}
	if (protectedTarget(document.activeElement) || event.composedPath().some(protectedTarget)) {
		return -1
	}
	return bindings.findIndex((binding) => binding.trigger !== "" && binding.trigger === event.key)
}
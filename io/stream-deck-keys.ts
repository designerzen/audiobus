/**
 * Stream Deck hotkeys use F13–F24, then Control and Control+Alt banks of those same
 * uncommon keys. All 32 XL positions avoid letters, numbers and ordinary function keys.
 * Smaller decks use the top-left corner of this fixed grid.
 */
export const DECK_SHORTCUT_ROWS: ReadonlyArray<readonly string[]> = [
	["F13", "F14", "F15", "F16", "F17", "F18", "F19", "F20"],
	["F21", "F22", "F23", "F24", "Control+F13", "Control+F14", "Control+F15", "Control+F16"],
	[
		"Control+F17",
		"Control+F18",
		"Control+F19",
		"Control+F20",
		"Control+F21",
		"Control+F22",
		"Control+F23",
		"Control+F24"
	],
	[
		"Control+Alt+F13",
		"Control+Alt+F14",
		"Control+Alt+F15",
		"Control+Alt+F16",
		"Control+Alt+F17",
		"Control+Alt+F18",
		"Control+Alt+F19",
		"Control+Alt+F20"
	]
]

import type { DeckControl } from "./stream-deck-layout"

export type DeckHotkey = Pick<KeyboardEvent, "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">

/** Reserved navigation keys also let a profile reassert its mode before playing. */
export const DECK_NAVIGATION: Readonly<Record<string, DeckControl>> = {
	"Shift+F13": "home",
	"Shift+F14": "mode-pads",
	"Shift+F15": "mode-drums",
	"Shift+F16": "mode-chords",
	"Shift+F17": "mode-notes",
	"Shift+F18": "panic",
	"Shift+F19": "mode-samples"
}

export function deckNavigation(event: DeckHotkey): DeckControl | undefined {
	return DECK_NAVIGATION[deckShortcut(event)]
}

export function deckNavigationHotkey(control: DeckControl): DeckHotkey {
	const shortcut = Object.entries(DECK_NAVIGATION).find(([, value]) => value === control)?.[0]
	if (!shortcut) {
		throw new Error(`No navigation shortcut for ${control}`)
	}
	return {
		code: shortcut.split("+")[1],
		shiftKey: true,
		ctrlKey: false,
		altKey: false,
		metaKey: false
	}
}

const POSITIONS = new Map<string, { column: number; row: number }>()
DECK_SHORTCUT_ROWS.forEach((shortcuts, row) =>
	shortcuts.forEach((shortcut, column) => POSITIONS.set(shortcut, { column, row }))
)

/** The shortcut as announced to assistive technology and used to identify a bank. */
export function deckShortcut(event: DeckHotkey): string {
	return [
		event.ctrlKey && "Control",
		event.altKey && "Alt",
		event.shiftKey && "Shift",
		event.metaKey && "Meta",
		event.code
	]
		.filter(Boolean)
		.join("+")
}

/** The position for an exact key and modifier combination on a deck of this size. */
export function deckPosition(
	event: DeckHotkey,
	columns: number,
	rows: number
): { column: number; row: number } | undefined {
	const position = POSITIONS.get(deckShortcut(event))
	return position && position.column < columns && position.row < rows ? position : undefined
}

/** The key and modifiers sent by a position, shared with the profile generator. */
export function deckHotkey(column: number, row: number): DeckHotkey | undefined {
	const shortcut = DECK_SHORTCUT_ROWS[row]?.[column]
	if (!shortcut) {
		return undefined
	}
	const parts = shortcut.split("+")
	return {
		code: parts.at(-1)!,
		ctrlKey: parts.includes("Control"),
		altKey: parts.includes("Alt"),
		shiftKey: false,
		metaKey: false
	}
}
/** Numbered bank pads reuse the existing key input convention; other pads keep hidden keys. */
export function deckPlayHotkey(key: { trigger?: string; column: number; row: number }): DeckHotkey {
	return key.trigger
		? {
				code: `Digit${key.trigger}`,
				shiftKey: false,
				ctrlKey: false,
				altKey: false,
				metaKey: false
			}
		: deckHotkey(key.column, key.row)!
}
import {
	EVENT_KEYBOARD_KEY_DOWN,
	EVENT_KEYBOARD_KEY_UP,
	EVENT_KEY_DOWN,
	EVENT_KEY_UP,
	EVENT_BLUR,
	EVENT_VISIBILITY_CHANGE
} from "../../events/event-constants.ts"
import * as Commands from "../../commands/commands"
import type { KeyboardConfiguration, KeyboardBinding } from "./keyboard-configuration"

export const MAPPING_KEYS_TO_MIDI_NOTES = [
	"q",
	"2",
	"w",
	"3",
	"e",
	"r",
	"5",
	"t",
	"6",
	"y",
	"7",
	"u",
	"i",
	"9",
	"o",
	"0",
	"p",
	"[",
	"]",
	"\\",
	"a",
	"z",
	"s",
	"x",
	"d",
	"c",
	"f",
	"v",
	"g",
	"b",
	"h",
	"n",
	"j",
	"m",
	"k",
	",",
	"l",
	".",
	";",
	"/",
	"'"
]

/** Physical key positions as the US QWERTY character, so notes keep their layout on AZERTY, Dvorak and non-Latin keyboards. */
const CODE_TO_QWERTY: Record<string, string> = {
	BracketLeft: "[",
	BracketRight: "]",
	Backslash: "\\",
	Comma: ",",
	Period: ".",
	Semicolon: ";",
	Slash: "/",
	Quote: "'"
}
for (const letter of "abcdefghijklmnopqrstuvwxyz") {
	CODE_TO_QWERTY[`Key${letter.toUpperCase()}`] = letter
}
for (let digit = 0; digit <= 9; digit++) {
	CODE_TO_QWERTY[`Digit${digit}`] = String(digit)
}

const TEXT_ENTRY =
	"textarea, [contenteditable]:not([contenteditable='false']), [role='textbox'], [role='combobox'], dialog, [popover]"

/** Like Element.closest, but continues past shadow roots to their hosts. */
const closestComposed = (element: Element | null, selector: string): Element | null => {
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
const focusedElement = (): Element | null => {
	let active = document.activeElement
	while (active?.shadowRoot?.activeElement) {
		active = active.shadowRoot.activeElement
	}
	return active
}

const SHORTCUTS: Record<string, KeyboardBinding> = {
	Escape: { key: "Escape", command: Commands.PLAYBACK_STOP, value: -1 },
	Delete: { key: "Delete", command: Commands.PLAYBACK_STOP, value: -1 },
	Enter: { key: "Enter", command: Commands.PLAYBACK_TOGGLE, value: -1 },
	" ": { key: " ", command: Commands.TEMPO_TAP, value: -1 },
	ArrowLeft: { key: "ArrowLeft", command: Commands.PITCH_BEND, value: 0.2 },
	ArrowRight: { key: "ArrowRight", command: Commands.PITCH_BEND, value: -0.2 },
	ArrowUp: { key: "ArrowUp", command: Commands.TEMPO_INCREASE, value: -1 },
	ArrowDown: { key: "ArrowDown", command: Commands.TEMPO_DECREASE, value: -1 }
}

export function defaultKeyboardBindings(
	mode: "combined" | "notes" | "shortcuts" = "combined"
): KeyboardBinding[] {
	return [
		...(mode === "shortcuts"
			? []
			: MAPPING_KEYS_TO_MIDI_NOTES.map((key, index) => ({
					key,
					command: Commands.NOTE_ON,
					value: index + 41
				}))),
		...(mode === "notes" ? [] : Object.values(SHORTCUTS).map((binding) => ({ ...binding })))
	]
}

/** Register musical keys, preserving the original binding until key release. */
export const addKeyboardDownEvents = (
	callback: (command: string, key: string, value: number, event?: KeyboardEvent) => void,
	midiNoteSequence: string[] = MAPPING_KEYS_TO_MIDI_NOTES,
	configuration: KeyboardConfiguration = { mode: "combined", bindings: [] }
) => {
	const controller = new AbortController()
	const held = new Map<string, KeyboardBinding>()
	const keyId = (event: KeyboardEvent) => event.code || event.key.toLowerCase()
	const release = (id: string, event?: KeyboardEvent) => {
		const binding = held.get(id)
		if (!binding) {
			return
		}
		held.delete(id)
		window.dispatchEvent(
			new CustomEvent(EVENT_KEYBOARD_KEY_UP, { detail: { key: binding.key } })
		)
		if (binding.command === Commands.NOTE_ON) {
			callback(Commands.NOTE_OFF, binding.key, binding.value, event)
		}
	}
	const releaseAll = () => {
		for (const id of held.keys()) {
			release(id)
		}
	}
	window.addEventListener(
		EVENT_KEY_DOWN,
		(event) => {
			if (
				event.defaultPrevented ||
				event.isComposing ||
				// Safari sends a trailing keydown with keyCode 229 after composition ends.
				event.keyCode === 229 ||
				event.repeat ||
				held.has(keyId(event))
			) {
				return
			}
			const target = focusedElement()
			// Performance surfaces opt non-text controls into musical keys. Text entry,
			// dialogs and popovers always retain their normal behaviour.
			const performance = !!closestComposed(target, "[data-keyboard-notes]")
			const onInteractive = !!closestComposed(
				target,
				"button, a[href], summary, [role='tab'], [role='menuitem']"
			)
			if (
				document.documentElement.dataset.shortcuts === "off" ||
				closestComposed(target, TEXT_ENTRY) ||
				(onInteractive && (!performance || event.key === " " || event.key === "Enter")) ||
				(closestComposed(target, "input, select") &&
					(!performance ||
						!target.matches(
							"select, input:is([type='range'], [type='checkbox'], [type='radio'], [type='button'], [type='color'])"
						)))
			) {
				return
			}
			if (event.ctrlKey || event.metaKey || event.altKey) {
				return
			}
			const typed = event.key.length === 1 ? event.key.toLowerCase() : event.key
			// Notes follow physical position; shortcuts follow the typed character.
			const positional = CODE_TO_QWERTY[event.code]
			let key = typed
			let binding: KeyboardBinding | undefined
			if (configuration.mode === "custom") {
				binding =
					(positional &&
						configuration.bindings.find(
							(binding) =>
								binding.command === Commands.NOTE_ON && binding.key === positional
						)) ||
					configuration.bindings.find((binding) => binding.key === typed)
				key = binding?.key ?? typed
			} else {
				const noteKey = positional ?? typed
				const index = midiNoteSequence.indexOf(noteKey)
				if (configuration.mode !== "shortcuts" && index !== -1) {
					key = noteKey
					binding = { key, command: Commands.NOTE_ON, value: index + 41 }
				} else if (configuration.mode !== "notes") {
					binding = SHORTCUTS[typed]
				}
			}
			if (performance && binding?.command !== Commands.NOTE_ON) {
				return
			}
			window.dispatchEvent(new CustomEvent(EVENT_KEYBOARD_KEY_DOWN, { detail: { key } }))
			if (!binding) {
				return
			}
			event.preventDefault()
			held.set(keyId(event), { ...binding })
			callback(binding.command, key, binding.value, event)
		},
		{ signal: controller.signal }
	)
	window.addEventListener(
		EVENT_KEY_UP,
		(event) => {
			release(keyId(event), event)
			window.dispatchEvent(
				new CustomEvent(EVENT_KEYBOARD_KEY_UP, { detail: { key: event.key } })
			)
		},
		{ signal: controller.signal, capture: true }
	)
	window.addEventListener(EVENT_BLUR, releaseAll, { signal: controller.signal })
	document.addEventListener(
		EVENT_VISIBILITY_CHANGE,
		() => {
			if (document.hidden) {
				releaseAll()
			}
		},
		{ signal: controller.signal }
	)
	return () => {
		controller.abort()
		releaseAll()
	}
}
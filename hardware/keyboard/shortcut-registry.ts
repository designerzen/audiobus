/**
 * One place to declare global keyboard shortcuts, so they can be listed, labelled
 * for the current platform, exposed through aria-keyshortcuts, and checked for
 * conflicts in tests.
 *
 * Chord syntax: modifiers joined with "+", then the key, e.g. "Mod+K", "Shift+?",
 * "Escape", "Space". "Mod" is Cmd on Apple platforms and Ctrl elsewhere. A key in
 * brackets, e.g. "[KeyW]", matches the physical position (event.code).
 */
import { OPEN_DIALOG } from "control-surface/dialog"
import { EVENT_KEY_DOWN } from "../../events/event-constants.ts"
import {
	ACTIVATABLE,
	FORM_CONTROLS,
	OVERLAYS,
	TEXT_FIELDS,
	closestComposed,
	focusedElement
} from "./focus-guard"

export type Platform = "mac" | "other"

export interface ShortcutDefinition {
	/** Stable id, e.g. "palette.open". */
	id: string
	/** Chord, or one chord per platform. */
	chord: string | Record<Platform, string>
	/** Human description for cheat sheets and the command palette. */
	description: string
	group?: string
}

export interface ShortcutRegistration extends ShortcutDefinition {
	/** Return false to let the event continue unhandled. */
	handler: (event: KeyboardEvent) => boolean | void
	/** Only fire while this returns true. */
	when?: () => boolean
	/** Only fire while focus is inside this element. */
	scope?: Element
	/** Fire even while a text field or form control has focus. Defaults to true for chords with Ctrl, Cmd or Alt. */
	allowInFields?: boolean
	/** Fire key repeats. Defaults to false. */
	allowRepeat?: boolean
}

interface Chord {
	ctrl: boolean
	meta: boolean
	alt: boolean
	shift: boolean
	key?: string
	code?: string
}

const KEY_ALIASES: Record<string, string> = {
	space: " ",
	esc: "Escape",
	escape: "Escape",
	enter: "Enter",
	tab: "Tab",
	up: "ArrowUp",
	down: "ArrowDown",
	left: "ArrowLeft",
	right: "ArrowRight",
	del: "Delete"
}

export function detectPlatform(): Platform {
	const nav = typeof navigator === "undefined" ? undefined : navigator
	const name =
		(nav as Navigator & { userAgentData?: { platform?: string } })?.userAgentData?.platform ??
		nav?.platform ??
		""
	return /mac|iphone|ipad|ipod/i.test(name) ? "mac" : "other"
}

const chordFor = (definition: ShortcutDefinition, platform: Platform) =>
	typeof definition.chord === "string" ? definition.chord : definition.chord[platform]

export function parseChord(text: string, platform: Platform = detectPlatform()): Chord {
	// Split on "+" but keep a literal "+" key, e.g. "Mod++".
	const parts = text.endsWith("++") ? [...text.slice(0, -2).split("+"), "+"] : text.split("+")
	const last = parts.pop()!
	const chord: Chord = { ctrl: false, meta: false, alt: false, shift: false }
	for (const modifier of parts.map((part) => part.toLowerCase())) {
		if (modifier === "mod") {
			chord[platform === "mac" ? "meta" : "ctrl"] = true
		} else if (modifier === "ctrl" || modifier === "control") {
			chord.ctrl = true
		} else if (modifier === "cmd" || modifier === "meta") {
			chord.meta = true
		} else if (modifier === "alt" || modifier === "option") {
			chord.alt = true
		} else if (modifier === "shift") {
			chord.shift = true
		} else {
			throw new Error(`Unknown modifier "${modifier}" in shortcut "${text}"`)
		}
	}
	const physical = /^\[(\w+)\]$/.exec(last)
	if (physical) {
		chord.code = physical[1]
	} else {
		const key = KEY_ALIASES[last.toLowerCase()] ?? last
		chord.key = key.length === 1 ? key.toLowerCase() : key
	}
	return chord
}

/** A canonical string for comparing chords. */
export function normaliseChord(text: string, platform: Platform = detectPlatform()): string {
	const chord = parseChord(text, platform)
	return [
		chord.ctrl && "ctrl",
		chord.meta && "meta",
		chord.alt && "alt",
		chord.shift && "shift",
		chord.code ? `[${chord.code}]` : chord.key
	]
		.filter(Boolean)
		.join("+")
}

const LATIN = /^[\x20-\x7e]$/

/** The QWERTY character for a physical key, used when the layout types non-Latin text. */
const codeCharacter = (code: string) => {
	const letter = /^Key([A-Z])$/.exec(code)
	if (letter) {
		return letter[1].toLowerCase()
	}
	const digit = /^Digit(\d)$/.exec(code)
	return digit?.[1]
}

export function matchesChord(event: KeyboardEvent, chord: Chord): boolean {
	if (
		event.ctrlKey !== chord.ctrl ||
		event.metaKey !== chord.meta ||
		event.altKey !== chord.alt
	) {
		return false
	}
	if (chord.code) {
		return event.shiftKey === chord.shift && event.code === chord.code
	}
	const key = chord.key!
	if (key === " ") {
		return event.shiftKey === chord.shift && (event.code === "Space" || event.key === " ")
	}
	const typed = event.key.length === 1 ? event.key.toLowerCase() : event.key
	// A punctuation key such as "?" already implies Shift on most layouts, so only
	// letters and named keys compare Shift strictly.
	const strictShift = key.length > 1 || /[a-z0-9]/.test(key)
	if (strictShift && event.shiftKey !== chord.shift) {
		return false
	}
	if (typed === key) {
		return true
	}
	// Non-Latin layouts (and Option on macOS) type other characters: fall back to the
	// key's QWERTY position so Mod+K still works on a Russian layout.
	return key.length === 1 && !LATIN.test(typed) && codeCharacter(event.code) === key
}

const MAC_SYMBOLS: Record<string, string> = { ctrl: "⌃", alt: "⌥", shift: "⇧", meta: "⌘" }
const KEY_LABELS: Record<string, string> = {
	" ": "Space",
	ArrowUp: "↑",
	ArrowDown: "↓",
	ArrowLeft: "←",
	ArrowRight: "→",
	Escape: "Esc"
}

const keyLabel = (chord: Chord) => {
	if (chord.code) {
		return codeCharacter(chord.code)?.toUpperCase() ?? chord.code
	}
	const key = chord.key!
	return KEY_LABELS[key] ?? (key.length === 1 ? key.toUpperCase() : key)
}

/** A label for people, e.g. "⌘K" on macOS and "Ctrl+K" elsewhere. */
export function formatForDisplay(text: string, platform: Platform = detectPlatform()): string {
	const chord = parseChord(text, platform)
	const order = (["ctrl", "alt", "shift", "meta"] as const).filter((name) => chord[name])
	if (platform === "mac") {
		return order.map((name) => MAC_SYMBOLS[name]).join("") + keyLabel(chord)
	}
	const names = { ctrl: "Ctrl", alt: "Alt", shift: "Shift", meta: "Win" }
	return [...order.map((name) => names[name]), keyLabel(chord)].join("+")
}

/** A value for aria-keyshortcuts, e.g. "Meta+K" or "Control+K". */
export function formatForAria(text: string, platform: Platform = detectPlatform()): string {
	const chord = parseChord(text, platform)
	const names = { ctrl: "Control", alt: "Alt", shift: "Shift", meta: "Meta" }
	const modifiers = (["ctrl", "alt", "shift", "meta"] as const)
		.filter((name) => chord[name])
		.map((name) => names[name])
	const key = chord.code
		? (codeCharacter(chord.code)?.toUpperCase() ?? chord.code)
		: chord.key === " "
			? "Space"
			: chord.key!.length === 1
				? chord.key!.toUpperCase()
				: chord.key!
	return [...modifiers, key].join("+")
}

export interface ShortcutConflict {
	platform: Platform
	chord: string
	ids: string[]
}

/** Definitions that share a chord on either platform. Use in unit tests. */
export function findShortcutConflicts(
	definitions: readonly ShortcutDefinition[],
	platforms: readonly Platform[] = ["mac", "other"]
): ShortcutConflict[] {
	const conflicts: ShortcutConflict[] = []
	for (const platform of platforms) {
		const byChord = new Map<string, string[]>()
		for (const definition of definitions) {
			const chord = normaliseChord(chordFor(definition, platform), platform)
			byChord.set(chord, [...(byChord.get(chord) ?? []), definition.id])
		}
		for (const [chord, ids] of byChord) {
			if (ids.length > 1) {
				conflicts.push({ platform, chord, ids })
			}
		}
	}
	return conflicts
}

const registrations: (ShortcutRegistration & { parsed: Chord })[] = []
let listening: AbortController | null = null

/** Whether the focused control already uses this key, so the shortcut must not fire. */
function focusOwnsKey(event: KeyboardEvent, chord: Chord, allowInFields: boolean) {
	// The event's origin covers keys sent to an element without moving focus.
	const origin = event.composedPath()[0]
	const target = origin instanceof Element ? origin : focusedElement()
	if (chord.key === "Escape") {
		return !!closestComposed(target, OVERLAYS) || !!document.querySelector(OPEN_DIALOG)
	}
	if (allowInFields) {
		return false
	}
	if (closestComposed(target, `${TEXT_FIELDS}, ${FORM_CONTROLS}, ${OVERLAYS}`)) {
		return true
	}
	return (chord.key === " " || chord.key === "Enter") && !!closestComposed(target, ACTIVATABLE)
}

function dispatch(event: KeyboardEvent) {
	if (
		event.defaultPrevented ||
		event.isComposing ||
		event.keyCode === 229 ||
		document.documentElement.dataset.shortcuts === "off"
	) {
		return
	}
	// Newest first, so a dialog or panel opened later takes precedence.
	for (let index = registrations.length - 1; index >= 0; index--) {
		const registration = registrations[index]
		const { parsed } = registration
		if (!matchesChord(event, parsed)) {
			continue
		}
		if (event.repeat && !registration.allowRepeat) {
			continue
		}
		const allowInFields =
			registration.allowInFields ?? (parsed.ctrl || parsed.meta || parsed.alt)
		if (focusOwnsKey(event, parsed, allowInFields)) {
			continue
		}
		if (registration.scope && !registration.scope.contains(focusedElement())) {
			continue
		}
		if (registration.when && !registration.when()) {
			continue
		}
		if (registration.handler(event) === false) {
			continue
		}
		event.preventDefault()
		event.stopImmediatePropagation()
		return
	}
}

/** Register a shortcut. Returns a function that removes it. */
export function registerShortcut(registration: ShortcutRegistration): () => void {
	const entry = {
		...registration,
		parsed: parseChord(chordFor(registration, detectPlatform()))
	}
	registrations.push(entry)
	if (!listening) {
		listening = new AbortController()
		window.addEventListener(EVENT_KEY_DOWN, dispatch, {
			capture: true,
			signal: listening.signal
		})
	}
	return () => {
		const index = registrations.indexOf(entry)
		if (index !== -1) {
			registrations.splice(index, 1)
		}
		if (!registrations.length) {
			listening?.abort()
			listening = null
		}
	}
}

/** Every registered shortcut, for cheat sheets and conflict checks. */
export function listShortcuts(): ShortcutDefinition[] {
	return registrations.map(({ id, chord, description, group }) => ({
		id,
		chord,
		description,
		group
	}))
}
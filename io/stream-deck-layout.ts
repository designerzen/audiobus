/**
 * Stream Deck layouts.
 *
 * Pure functions that turn a deck size and a small performance state into one
 * description per key: what it plays, what it says and what colour it is. The on-screen deck and exported profile share these layouts.
 *
 * The last row of every deck is a control strip; every other row plays.
 */

import { resolvePadBinding, type PadBinding } from "./pad-bindings"

export const DECK_MODES = ["pads", "drums", "chords", "notes", "samples"] as const
export type DeckMode = (typeof DECK_MODES)[number]

export const DECK_CONTROLS = [
	"home",
	"panic",
	"guide",
	"mode-pads",
	"mode-drums",
	"mode-chords",
	"mode-notes",
	"mode-samples",
	"mode-next",
	"octave-down",
	"octave-up",
	"root-down",
	"root-up"
] as const
export type DeckControl = (typeof DECK_CONTROLS)[number]

export interface DeckModel {
	id: string
	name: string
	columns: number
	rows: number
}

export const DECK_MODELS: readonly DeckModel[] = [
	{ id: "xl", name: "Stream Deck XL (8 × 4)", columns: 8, rows: 4 },
	{ id: "standard", name: "Stream Deck Regular / MK.2 (5 × 3)", columns: 5, rows: 3 },
	{ id: "neo", name: "Stream Deck Neo (4 × 2)", columns: 4, rows: 2 },
	{ id: "mini", name: "Stream Deck Mini (3 × 2)", columns: 3, rows: 2 }
]

export interface DeckScale {
	id: string
	name: string
	steps: readonly number[]
}

export const DECK_SCALES: readonly DeckScale[] = [
	{ id: "major", name: "Major", steps: [0, 2, 4, 5, 7, 9, 11] },
	{ id: "minor", name: "Natural minor", steps: [0, 2, 3, 5, 7, 8, 10] },
	{ id: "dorian", name: "Dorian", steps: [0, 2, 3, 5, 7, 9, 10] },
	{ id: "mixolydian", name: "Mixolydian", steps: [0, 2, 4, 5, 7, 9, 10] },
	{ id: "harmonic-minor", name: "Harmonic minor", steps: [0, 2, 3, 5, 7, 8, 11] },
	{ id: "pentatonic-minor", name: "Minor pentatonic", steps: [0, 3, 5, 7, 10] }
]

export interface DeckState {
	mode: DeckMode
	/** MIDI note of the scale root; octave keys move it by twelve. */
	root: number
	scale: string
	columns: number
	rows: number
	banks?: Partial<Record<DeckMode, PadBinding[]>>
}

export type DeckKeyKind = "play" | "control" | "empty"

export type DeckIcon = DeckMode | "home" | "stop" | "guide" | "up" | "down"

export interface DeckKey {
	icon?: DeckIcon
	padIndex?: number
	trigger?: string
	column: number
	row: number
	kind: DeckKeyKind
	/** Notes sounded while the key is held; empty for control and empty keys. */
	notes: number[]
	control?: DeckControl
	label: string
	sub: string
	/** Hue 0–360 of the key; -1 for the neutral grey of the control strip. */
	hue: number
	/** A control that reflects the current state, such as the chosen mode. */
	active: boolean
}

export const ROOT_MIN = 12
export const ROOT_MAX = 96
export const DECK_DEFAULT_ROOT = 48

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
const MODE_HUES: Record<DeckMode, number> = {
	pads: 265,
	drums: 12,
	chords: 150,
	notes: 205,
	samples: 42
}
export const MODE_NAMES: Record<DeckMode, string> = {
	pads: "PADS",
	drums: "DRUMS",
	chords: "CHORDS",
	notes: "NOTES",
	samples: "SAMPLES"
}

/** General MIDI percussion, in the order it fills the pads from the bottom-left. */
const DRUM_KIT: ReadonlyArray<readonly [number, string]> = [
	[36, "KICK"],
	[38, "SNARE"],
	[42, "HAT"],
	[46, "OPEN"],
	[41, "TOM L"],
	[45, "TOM M"],
	[48, "TOM H"],
	[49, "CRASH"],
	[37, "RIM"],
	[39, "CLAP"],
	[44, "PEDAL"],
	[51, "RIDE"],
	[43, "FLOOR"],
	[47, "TOM 2"],
	[53, "BELL"],
	[55, "SPLASH"],
	[56, "COWBELL"],
	[54, "TAMB"],
	[69, "CABASA"],
	[70, "MARACA"],
	[75, "CLAVES"],
	[76, "BLOCK"],
	[80, "TRIANG"],
	[82, "SHAKER"]
]

/** Chord rows from the bottom of the playing area upwards. */
const CHORD_ROWS: ReadonlyArray<{ extension: "" | "7" | "9" | "sus"; degrees: readonly number[] }> =
	[
		{ extension: "", degrees: [0, 2, 4] },
		{ extension: "7", degrees: [0, 2, 4, 6] },
		{ extension: "9", degrees: [0, 2, 4, 6, 8] },
		{ extension: "sus", degrees: [0, 3, 4] }
	]

const mod = (value: number, size: number) => ((value % size) + size) % size

export function noteName(note: number): string {
	return `${NOTE_NAMES[mod(note, 12)]}${Math.floor(note / 12) - 1}`
}

export function deckScale(id: string): DeckScale {
	return DECK_SCALES.find((scale) => scale.id === id) ?? DECK_SCALES[0]
}

/** The MIDI note of a (possibly negative or beyond-the-octave) degree of a scale. */
export function scaleNote(scale: DeckScale, root: number, degree: number): number {
	const size = scale.steps.length
	return root + 12 * Math.floor(degree / size) + scale.steps[mod(degree, size)]
}

/** The name of the chord stacked in thirds on a degree: "Dm", "G7", "Cmaj9", "Bdim". */
function chordName(
	scale: DeckScale,
	root: number,
	degree: number,
	extension: "" | "7" | "9" | "sus"
): string {
	const base = scaleNote(scale, root, degree),
		interval = (offset: number) => scaleNote(scale, root, degree + offset) - base,
		name = NOTE_NAMES[mod(base, 12)]
	if (extension === "sus") {
		return `${name}sus`
	}
	const third = interval(2),
		fifth = interval(4),
		seventh = interval(6),
		minor = third === 3,
		quality = minor && fifth === 6 ? "dim" : minor ? "m" : fifth === 8 ? "aug" : ""
	if (!extension) {
		return `${name}${quality}`
	}
	const suffix =
		quality === "dim"
			? seventh === 9
				? "dim7"
				: "m7b5"
			: quality === "m"
				? seventh === 11
					? "m(maj7)"
					: "m7"
				: seventh === 11
					? "maj7"
					: "7"
	return `${name}${extension === "9" && !suffix.includes("(") ? suffix.replace("7", "9") : suffix}`
}

function key(column: number, row: number, values: Partial<DeckKey>): DeckKey {
	return {
		column,
		row,
		kind: "empty",
		notes: [],
		label: "",
		sub: "",
		hue: -1,
		active: false,
		...values
	}
}

/** The controls on the last row, chosen to fit the width of the deck. */
export function controlStrip(columns: number): DeckControl[] {
	if (columns >= 8) {
		return [
			"home",
			"mode-drums",
			"mode-chords",
			"mode-notes",
			"mode-samples",
			"octave-down",
			"octave-up",
			"panic"
		]
	}
	if (columns >= 5) {
		return ["home", "octave-down", "octave-up", "root-down", "root-up"]
	}
	if (columns >= 3) {
		return ["mode-next", "octave-down", "octave-up"]
	}
	return ["mode-next", "octave-up"]
}

function controlKey(column: number, row: number, control: DeckControl, state: DeckState): DeckKey {
	const base = {
		column,
		row,
		kind: "control" as const,
		control,
		icon: control.endsWith("down") ? ("down" as const) : ("up" as const)
	}
	switch (control) {
		case "home":
			return key(column, row, { ...base, label: "HOME", icon: "home" })
		case "panic":
			return key(column, row, { ...base, label: "SILENCE", icon: "stop" })
		case "guide":
			return key(column, row, { ...base, label: "SETUP", icon: "guide" })
		case "mode-pads":
		case "mode-drums":
		case "mode-chords":
		case "mode-notes":
		case "mode-samples": {
			const mode = control.slice(5) as DeckMode
			return key(column, row, {
				...base,
				icon: mode,
				label: MODE_NAMES[mode],
				hue: MODE_HUES[mode],
				active: state.mode === mode
			})
		}
		case "mode-next":
			return key(column, row, {
				...base,
				icon: state.mode,
				label: MODE_NAMES[state.mode],
				sub: "MODE",
				hue: MODE_HUES[state.mode],
				active: true
			})
		case "octave-down":
			return key(column, row, { ...base, label: "OCT −", sub: noteName(state.root) })
		case "octave-up":
			return key(column, row, { ...base, label: "OCT +", sub: noteName(state.root) })
		case "root-down":
			return key(column, row, {
				...base,
				label: "KEY −",
				sub: NOTE_NAMES[mod(state.root, 12)]
			})
		case "root-up":
			return key(column, row, {
				...base,
				label: "KEY +",
				sub: NOTE_NAMES[mod(state.root, 12)]
			})
	}
}

function playKey(column: number, row: number, state: DeckState): DeckKey {
	const scale = deckScale(state.scale),
		size = scale.steps.length,
		playRows = Math.max(1, state.rows - 1),
		fromBottom = playRows - 1 - row,
		// A row spans at most one octave of the scale, so the row above starts on the root.
		stride = Math.min(state.columns, size),
		play = (values: Partial<DeckKey>) => {
			const index = fromBottom * state.columns + column
			const bank = ["pads", "chords", "samples"].includes(state.mode)
			const binding = bank
				? resolvePadBinding(state.banks?.[state.mode]?.[index], index, values.notes ?? [])
				: undefined
			return key(column, row, {
				kind: "play",
				icon: state.mode,
				...values,
				...(binding
					? {
							padIndex: index,
							trigger: binding.trigger,
							notes: binding.notes,
							label: binding.label || values.label,
							sub: binding.trigger ? `KEY ${binding.trigger}` : values.sub
						}
					: {})
			})
		}
	switch (state.mode) {
		case "pads": {
			const index = fromBottom * state.columns + column
			const note = state.root + index
			return play({
				notes: [note],
				label: noteName(note),
				sub: String(index + 1),
				hue: (MODE_HUES.pads + index * 14) % 360
			})
		}
		case "samples": {
			const index = fromBottom * state.columns + column
			return play({
				notes: [60 + index],
				label: `PAD ${index + 1}`,
				sub: noteName(60 + index),
				hue: (MODE_HUES.samples + index * 12) % 360
			})
		}
		case "drums": {
			const drum = DRUM_KIT[fromBottom * state.columns + column]
			return drum
				? play({
						notes: [drum[0]],
						label: drum[1],
						sub: String(drum[0]),
						hue: (MODE_HUES.drums + (drum[0] % 12) * 9) % 360
					})
				: key(column, row, {})
		}
		case "chords": {
			const chord = CHORD_ROWS[fromBottom]
			if (!chord) {
				return key(column, row, {})
			}
			const notes = chord.degrees.map((offset) =>
				scaleNote(scale, state.root, column + offset)
			)
			return play({
				notes,
				label: chordName(scale, state.root, column, chord.extension),
				sub: String(mod(column, size) + 1),
				hue: (MODE_HUES.chords + mod(column, size) * 16) % 360
			})
		}
		case "notes": {
			const degree = fromBottom * stride + column,
				note = scaleNote(scale, state.root, degree)
			return play({
				notes: [note],
				label: NOTE_NAMES[mod(note, 12)],
				sub: String(Math.floor(note / 12) - 1),
				hue: mod(degree, size) === 0 ? MODE_HUES.notes + 40 : MODE_HUES.notes
			})
		}
	}
}

/** Every key of a deck, indexed by `row * columns + column`. */
export function deckLayout(state: DeckState): DeckKey[] {
	const strip = controlStrip(state.columns),
		keys: DeckKey[] = []
	for (let row = 0; row < state.rows; row++) {
		for (let column = 0; column < state.columns; column++) {
			if (state.rows < 2 || row < state.rows - 1) {
				keys.push(playKey(column, row, state))
			} else if (strip[column]) {
				keys.push(controlKey(column, row, strip[column], state))
			} else {
				keys.push(key(column, row, {}))
			}
		}
	}
	return keys
}

/** The state after a control key is pressed. */
export function applyControl(state: DeckState, control: DeckControl): DeckState {
	const clamp = (root: number) => Math.min(ROOT_MAX, Math.max(ROOT_MIN, root))
	switch (control) {
		case "home":
		case "guide":
		case "panic":
			return state
		case "mode-pads":
		case "mode-drums":
		case "mode-chords":
		case "mode-notes":
		case "mode-samples":
			return { ...state, mode: control.slice(5) as DeckMode }
		case "mode-next":
			return {
				...state,
				mode: DECK_MODES[(DECK_MODES.indexOf(state.mode) + 1) % DECK_MODES.length]
			}
		case "octave-down":
			return { ...state, root: clamp(state.root - 12) }
		case "octave-up":
			return { ...state, root: clamp(state.root + 12) }
		case "root-down":
			return { ...state, root: clamp(state.root - 1) }
		case "root-up":
			return { ...state, root: clamp(state.root + 1) }
	}
}
/** The profile's opening screen, with one clearly labelled entry per mode. */
export function deckMenuLayout(state: DeckState): DeckKey[] {
	const keys = Array.from({ length: state.rows * state.columns }, (_, index) =>
		key(index % state.columns, Math.floor(index / state.columns), {})
	)
	DECK_MODES.forEach((mode, index) => {
		const column = index % state.columns,
			row = Math.floor(index / state.columns)
		keys[row * state.columns + column] = controlKey(column, row, `mode-${mode}`, state)
	})
	for (const [offset, control] of [
		[2, "guide"],
		[1, "panic"]
	] as const) {
		const index = keys.length - offset
		if (index >= DECK_MODES.length) {
			keys[index] = controlKey(
				index % state.columns,
				Math.floor(index / state.columns),
				control,
				state
			)
		}
	}
	return keys
}
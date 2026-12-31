import { noteNumberToFrequency } from "../conversion/note-to-frequency.ts"
import { SCALE_NAMES, SOLFEGE_SCALE } from "./scales.ts"

export const NOTES_ALPHABETICAL = [
	"Ab",
	"A",
	"Bb",
	"B",
	"C",
	"Db",
	"D",
	"Eb",
	"E",
	"F",
	"Gb",
	"G"
] as const

export const NOTES_ALPHABETICAL_FRIENDLY = [
	"G#",
	"A",
	"A#",
	"B",
	"C",
	"C#",
	"D",
	"D#",
	"E",
	"F",
	"F#",
	"G"
] as const

export const NOTES_BLACK = ["Ab", "Bb", "Db", "Eb", "Gb"] as const
export const NOTES_WHITE = ["A", "B", "C", "D", "E", "F", "G"] as const

export const NOTES_CIRCLE_OF_FIFTHS_SHARPS = ["Bb", "Eb", "Ab", "Db", "Gb"] as const
export const NOTES_CIRCLE_OF_FIFTHS_NO_SHARPS = ["F", "C", "G", "D", "A", "E", "B"] as const

export const MUSICAL_NOTES = ["𝅗𝅥", "𝅘𝅥", "♫", "𝅘𝅥𝅮", "𝅘𝅥𝅯", "𝅘𝅥𝅰", "𝅘𝅥𝅱", "𝅘𝅥𝅲"] as const

export interface MidiNoteDescriptor {
	noteIndex: number
	octave: number
	key: string
	frequency: number
	notation: string
	noteNumber: number
	noteName: string
	name: string
	title: string
	alt: string
	sound: string
	accidental: boolean
}

const SOLFEGE_SOUNDS = SCALE_NAMES.solfege
const NOTE_RANGE = NOTES_ALPHABETICAL.length
const NOTATION_SHARP = "♯"
const NOTATION_FLAT = "♭"

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

const getNoteFromBank = (index = 0, offset = 0): string => {
	const rotation = index + offset
	return NOTES_ALPHABETICAL[rotation < 0 ? NOTE_RANGE + rotation : rotation % NOTE_RANGE]
}

/**
 * Transpose a frequency in Hz by a number of 12-TET semitone steps.
 */
export const transposeFrequency = (frequency: number, steps: number): number =>
	frequency * Math.pow(2, steps / 12)

/**
 * Generate the standard OpenGM24 / MIDI.js sample bank filenames:
 * A0-7 / Ab1-7 / B0-7 / Bb1-Bb7 / C1-C8 / D1-7 / Db1-7 / E1-7 / Eb1-7 / F1-7 / G1-7 / Gb1-7
 */
export const createInstrumentBanks = (fileType = "mp3", dot = "."): string[] => {
	const bank: string[] = []
	for (let b = 0; b < NOTES_ALPHABETICAL.length; ++b) {
		const key = NOTES_ALPHABETICAL[b]
		if (key === "A") {
			bank.push(`A0${dot}${fileType}`)
		} else if (key === "B") {
			bank.push(`B0${dot}${fileType}`)
		}
		for (let i = 1; i < 8; ++i) {
			bank.push(`${key}${i}${dot}${fileType}`)
		}
		if (key === "C") {
			bank.push(`C8${dot}${fileType}`)
		}
	}
	return bank
}

const friendly = (note: string, separator = "—"): string => {
	const octave = parseInt(note.charAt(note.length - 1), 10)
	return note.replace(String(octave), `${separator}${octave}`).replace("b", "#")
}

export const NOTE_NAMES = createInstrumentBanks("", "")
export const NOTE_NAMES_POPULAR_FIRST = [...NOTE_NAMES]

const NOTE_NAME_MAP: Record<string, number> = {}
const NOTE_FRIENDLY_NAME_MAP: Record<string, string> = {}

export const MIDI_NOTE_NUMBER_MAP: MidiNoteDescriptor[] = []
export const MIDI_NOTE_NUMBERS: number[] = []
export const MIDI_NOTE_NAMES: string[] = []
export const MIDI_NOTE_FRIENDLY_NAMES: string[] = []
export const MIDI_NOTE_LETTERS: string[] = []
export const MIDI_NOTE_FREQUENCIES: number[] = []
export const GENERAL_MIDI_INSTRUMENTS: string[] = []

export const GENERAL_MIDI_BY_NAME = new Map<string | number, MidiNoteDescriptor>()
export const GENERAL_MIDI_NUMBERS_BY_NAME = new Map<string | number, number>()
export const FREQUENCY_BY_NAME = new Map<string | number, number>()
export const FREQUENCY_LIST = new Map<string, number>()

for (let noteNumber = 0; noteNumber < 128; noteNumber++) {
	const noteIndex = noteNumber % NOTE_RANGE
	const octave = ((noteNumber / NOTE_RANGE) | 0) - 1
	const key = getNoteFromBank(noteIndex, 4)
	const isFlat = key.includes("b")
	const keyRoot = isFlat ? key.replace("b", "") : key
	const note = isFlat ? `${keyRoot}${NOTATION_FLAT}` : keyRoot
	const midiNoteName = `${key}${octave}`
	const midiNoteNameGap = `${key} ${octave}`
	const midiNoteNameFriendly = `${note}${octave}`
	const sound = SOLFEGE_SOUNDS[noteNumber % SOLFEGE_SOUNDS.length]

	let alt = ""
	if (isFlat) {
		const sharpIndex = NOTES_WHITE.indexOf(keyRoot as (typeof NOTES_WHITE)[number]) - 1
		const sharp = NOTES_WHITE[sharpIndex < 0 ? NOTES_WHITE.length - 1 : sharpIndex]
		const sharpNotationPretty = `${sharp}${NOTATION_SHARP}${octave}`
		const sharpNotation = `${sharp}#${octave}`
		const sharpNotationGap = `${sharp} #${octave}`
		GENERAL_MIDI_NUMBERS_BY_NAME.set(sharpNotationPretty, noteNumber)
		GENERAL_MIDI_NUMBERS_BY_NAME.set(sharpNotation, noteNumber)
		GENERAL_MIDI_NUMBERS_BY_NAME.set(sharpNotationGap, noteNumber)
		GENERAL_MIDI_NUMBERS_BY_NAME.set(sharpNotationPretty.toLowerCase(), noteNumber)
		GENERAL_MIDI_NUMBERS_BY_NAME.set(sharpNotation.toLowerCase(), noteNumber)
		GENERAL_MIDI_NUMBERS_BY_NAME.set(sharpNotationGap.toLowerCase(), noteNumber)
		alt = sharpNotation
	}

	const friendlyName = friendly(midiNoteName, "")
	const frequency = noteNumberToFrequency(noteNumber)
	const midiObject: MidiNoteDescriptor = {
		noteIndex,
		octave,
		key,
		frequency,
		notation: note,
		noteNumber,
		noteName: midiNoteName,
		name: midiNoteName,
		title: midiNoteName,
		alt,
		sound,
		accidental: isFlat
	}

	GENERAL_MIDI_NUMBERS_BY_NAME.set(midiNoteName, noteNumber)
	GENERAL_MIDI_NUMBERS_BY_NAME.set(midiNoteName.toLowerCase(), noteNumber)
	GENERAL_MIDI_NUMBERS_BY_NAME.set(midiNoteNameGap, noteNumber)
	GENERAL_MIDI_NUMBERS_BY_NAME.set(midiNoteNameGap.toLowerCase(), noteNumber)
	GENERAL_MIDI_NUMBERS_BY_NAME.set(midiNoteNameFriendly, noteNumber)
	GENERAL_MIDI_NUMBERS_BY_NAME.set(midiNoteNameFriendly.toLowerCase(), noteNumber)
	GENERAL_MIDI_NUMBERS_BY_NAME.set(noteNumber, noteNumber)
	GENERAL_MIDI_NUMBERS_BY_NAME.set(frequency, noteNumber)

	GENERAL_MIDI_BY_NAME.set(noteNumber, midiObject)
	FREQUENCY_LIST.set(midiNoteName, frequency)

	MIDI_NOTE_LETTERS[noteNumber] = note
	NOTE_FRIENDLY_NAME_MAP[midiNoteName] = friendlyName
	NOTE_NAME_MAP[midiNoteName] = noteNumber
	MIDI_NOTE_NUMBERS[noteNumber] = noteNumber
	MIDI_NOTE_NAMES[noteNumber] = midiNoteName
	MIDI_NOTE_FRIENDLY_NAMES[noteNumber] = friendlyName
	MIDI_NOTE_FREQUENCIES[noteNumber] = frequency
	MIDI_NOTE_NUMBER_MAP[noteNumber] = midiObject

	const hasSample = NOTE_NAMES.includes(midiNoteName)
	GENERAL_MIDI_INSTRUMENTS[noteNumber] = hasSample ? midiNoteName : "UNKNOWN"
}

GENERAL_MIDI_NUMBERS_BY_NAME.forEach((note, key) => {
	const midiObject = GENERAL_MIDI_BY_NAME.get(note)
	if (!midiObject) {
		return
	}
	GENERAL_MIDI_BY_NAME.set(key, midiObject)
	FREQUENCY_BY_NAME.set(key, midiObject.frequency)
	FREQUENCY_BY_NAME.delete(midiObject.frequency)
})

export const chooseNoteNameUsingPercentage = (
	percent: number,
	octave = 3,
	facingLeft = false,
	notesLeft: readonly string[] = NOTES_BLACK,
	notesRight: readonly string[] = NOTES_WHITE
): string => {
	const bank = facingLeft ? notesLeft : notesRight
	const noteNumber = Math.round(clamp(percent, 0, 1) * (bank.length - 1))
	const noteName = bank[noteNumber]
	return `${noteName ?? ""}${clamp(octave, 1, 7)}`
}

export const getNoteSound = (percent: number): string =>
	SOLFEGE_SCALE[Math.floor(clamp(percent, 0, 1) * (SOLFEGE_SCALE.length - 1))]

export const getNoteSoundFromNumber = (noteNumber: number, offset = 0): string =>
	SOLFEGE_SCALE[(((noteNumber + offset) % SOLFEGE_SCALE.length) + SOLFEGE_SCALE.length) % SOLFEGE_SCALE.length]

export const getFriendlyNoteName = (noteName: string): string =>
	NOTE_FRIENDLY_NAME_MAP[noteName] || noteName

export const lookupMIDINoteNumberByName = (name: string | number): number | undefined =>
	GENERAL_MIDI_NUMBERS_BY_NAME.get(name) ??
	(typeof name === "string" ? NOTE_NAME_MAP[name] : undefined)

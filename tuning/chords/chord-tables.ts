import { MIDI_NOTE_NUMBER_MAP, type MidiNoteDescriptor } from "../note-tables.ts"
import { TUNING_MODE_NAMES } from "../scales.ts"

const MAJOR_SCALE_STEPS = [0, 2, 4, 5, 7, 9, 11]

// Cumulative step formulas matching PhotoSYNTH's chord tables
export const MAJOR_CHORD_STEPS = [0, 4, 3] as const
export const MINOR_CHORD_STEPS = [0, 3, 4] as const
export const SUSPENDED_CHORD_STEPS = [0, 5, 2] as const
export const DIMINISHED_CHORD_STEPS = [0, 3, 3] as const
export const AUGMENTED_CHORD_STEPS = [0, 4, 4] as const
export const DORIAN_CHORD_STEPS = [0, 2, 3, 5] as const
export const FIFTHS_CHORD_STEPS = [0, 5, 5, 5, 5, 5] as const

export const CHORD_VOICING_INTERVAL_LIBRARY = Object.freeze({
	major: [0, 4, 7],
	minor: [0, 3, 7],
	suspended: [0, 5, 7],
	suspended2: [0, 2, 7],
	diminished: [0, 3, 6],
	augmented: [0, 4, 8],
	major6: [0, 4, 7, 9],
	minor6: [0, 3, 7, 9],
	major7: [0, 4, 7, 11],
	minor7: [0, 3, 7, 10],
	dominant7: [0, 4, 7, 10],
	minorMajor7: [0, 3, 7, 11],
	diminished7: [0, 3, 6, 9],
	halfDiminished: [0, 3, 6, 10],
	suspended7: [0, 5, 7, 10],
	major9: [0, 4, 7, 11, 14],
	minor9: [0, 3, 7, 10, 14],
	dominant9: [0, 4, 7, 10, 14],
	sixth9: [0, 4, 7, 9, 14],
	minor6th9: [0, 3, 7, 9, 14],
	radiantMajor11: [0, 4, 7, 11, 14, 18],
	ecstaticMajor13: [0, 4, 7, 11, 14, 18, 21],
	weepingMinor11: [0, 3, 7, 10, 14, 17],
	desolateMinorMajor13: [0, 3, 7, 11, 14, 17, 21]
} as const)

export type ChordVoicingName = keyof typeof CHORD_VOICING_INTERVAL_LIBRARY

export const CHORD_VOICINGS = CHORD_VOICING_INTERVAL_LIBRARY

export const CHORD_STEP_FORMULAS = [
	MAJOR_CHORD_STEPS,
	MINOR_CHORD_STEPS,
	SUSPENDED_CHORD_STEPS,
	DIMINISHED_CHORD_STEPS,
	AUGMENTED_CHORD_STEPS,
	DORIAN_CHORD_STEPS,
	FIFTHS_CHORD_STEPS
] as const

export const CHORD_INTERVALS_NAMES = [
	"major",
	"minor",
	"suspended",
	"diminished",
	"augmented",
	"dorian",
	"fifths"
] as const

export const getChordVoicingForNoteNumber = (
	tonic: number,
	chordType: ChordVoicingName = "major"
): MidiNoteDescriptor[] => {
	const intervals = CHORD_VOICINGS[chordType]
	if (!intervals) {
		throw new Error(`Unknown chord voicing: ${chordType}`)
	}
	return intervals
		.map((interval) => MIDI_NOTE_NUMBER_MAP[tonic + interval])
		.filter((entry): entry is MidiNoteDescriptor => Boolean(entry))
}

export const createChordsForNoteNumber = (
	tonic: number,
	scale: readonly number[],
	mode: number | string
): MidiNoteDescriptor[] => {
	const exactChordType: ChordVoicingName | null =
		scale === SUSPENDED_CHORD_STEPS
			? "suspended"
			: scale === DIMINISHED_CHORD_STEPS
				? "diminished"
				: scale === AUGMENTED_CHORD_STEPS
					? "augmented"
					: null
	if (exactChordType) {
		return getChordVoicingForNoteNumber(tonic, exactChordType)
	}

	let modeIndex: number
	if (typeof mode === "number") {
		modeIndex = mode
	} else {
		const modeName = String(mode).toLowerCase()
		modeIndex = modeName === "major" ? 0 : TUNING_MODE_NAMES.indexOf(modeName)
	}
	if (modeIndex === undefined || Number.isNaN(modeIndex) || modeIndex < 0) {
		throw new Error(`Could not find a mode with the name ${mode}`)
	}

	const modeScale: number[] = []
	for (let i = 0; i < MAJOR_SCALE_STEPS.length; i++) {
		const scaleIndex = (i + modeIndex) % MAJOR_SCALE_STEPS.length
		let interval = MAJOR_SCALE_STEPS[scaleIndex]
		if (scaleIndex < modeIndex) {
			interval += 12
		}
		modeScale.push(interval)
	}

	const firstInterval = modeScale[0]
	const normalizedModeScale = modeScale.map((interval) => interval - firstInterval)

	const output: MidiNoteDescriptor[] = []
	let accumulator = 0
	for (let index = 0; index < scale.length; index++) {
		accumulator += scale[index]
		let selectedInterval = normalizedModeScale[0]
		for (let i = 0; i < normalizedModeScale.length; i++) {
			if (normalizedModeScale[i] <= accumulator) {
				selectedInterval = normalizedModeScale[i]
			}
		}
		const note = MIDI_NOTE_NUMBER_MAP[tonic + selectedInterval]
		if (note) {
			output[index] = note
		}
	}
	return output
}

export type ModeChordMap = Map<string | number, MidiNoteDescriptor[]>
export type ScaleChordMap = Map<string | number, ModeChordMap>

const allChords: Array<ScaleChordMap | undefined> = []

export const createAllChordsForNoteNumber = (noteNumber = 0): ScaleChordMap => {
	const noteMap: ScaleChordMap = new Map()
	CHORD_STEP_FORMULAS.forEach((scaleFormula, scaleIndex) => {
		const scaleName = CHORD_INTERVALS_NAMES[scaleIndex]
		const modeMap: ModeChordMap = new Map()
		TUNING_MODE_NAMES.forEach((modeName, modeIndex) => {
			const chords = createChordsForNoteNumber(noteNumber, scaleFormula, modeIndex)
			modeMap.set(modeName, chords)
			modeMap.set(modeIndex, chords)
		})
		noteMap.set(scaleName, modeMap)
		noteMap.set(scaleIndex, modeMap)
	})
	return noteMap
}

export const getAllChordsForNoteNumber = (noteNumber = 0): ScaleChordMap =>
	(allChords[noteNumber] ??= createAllChordsForNoteNumber(noteNumber))

export const getChordsForNoteNumberInScale = (
	noteNumber = 0,
	scaleName: string | number = TUNING_MODE_NAMES[0]
): ModeChordMap | null => getAllChordsForNoteNumber(noteNumber).get(scaleName) ?? null

export const getChordsForNoteNumberInMode = (
	noteNumber = 0,
	scaleName: string | number = TUNING_MODE_NAMES[0],
	modeName: string | number = TUNING_MODE_NAMES[0]
): MidiNoteDescriptor[] | null =>
	getChordsForNoteNumberInScale(noteNumber, scaleName)?.get(modeName) ?? null

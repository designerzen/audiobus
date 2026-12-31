// Scale type keys as constants
export const TUNING_MODE_MAJOR = "major"
export const TUNING_MODE_IONIAN = "ionian"
export const TUNING_MODE_NATURAL_MINOR = "naturalMinor"
export const TUNING_MODE_AEOLIAN = "aeolian"
export const TUNING_MODE_DORIAN = "dorian"
export const TUNING_MODE_PHRYGIAN = "phrygian"
export const TUNING_MODE_LYDIAN = "lydian"
export const TUNING_MODE_MIXOLYDIAN = "mixolydian"
export const TUNING_MODE_LOCRIAN = "locrian"
export const TUNING_MODE_HARMONIC_MINOR = "harmonicMinor"
export const TUNING_MODE_MELODIC_MINOR = "melodicMinor"

export const TUNING_MODE_NAMES = [
	TUNING_MODE_IONIAN, // Same as major
	TUNING_MODE_DORIAN, // Start from second degree of major
	TUNING_MODE_PHRYGIAN, // Start from third degree of major
	TUNING_MODE_LYDIAN, // Start from fourth degree of major
	TUNING_MODE_MIXOLYDIAN, // Start from fifth degree of major
	TUNING_MODE_AEOLIAN, // Start from sixth degree (same as natural minor)
	TUNING_MODE_LOCRIAN // Start from seventh degree
]

export const SCALE_NAMES = {
	english: ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"],
	french: ["Do", "Do#", "Ré", "Ré#", "Mi", "Fa", "Fa#", "Sol", "Sol#", "La", "La#", "Si"],
	german: ["C", "Cis", "D", "Dis", "E", "F", "Fis", "G", "Gis", "A", "Ais", "H"],
	spanish: ["Do", "Do#", "Re", "Re#", "Mi", "Fa", "Fa#", "Sol", "Sol#", "La", "La#", "Si"],
	kanji: ["ド", "ド♯", "レ", "レ♯", "ミ", "ファ", "ファ♯", "ソ", "ソ♯", "ラ", "ラ♯", "シ"],
	northIndian: [
		"Sa",
		"Re -",
		"Re -",
		"Re",
		"G\u0101 -",
		"G\u0101 -",
		"G\u0101",
		"M\u0101",
		"M\u0101 +",
		"M\u0101 +",
		"P\u0101",
		"Dh\u0101 -",
		"Dh\u0101 -",
		"Dh\u0101",
		"N\u012b -",
		"N\u012b -",
		"N\u012b"
	],
	southIndian: [
		"Sa",
		"Ri -",
		"Ri -",
		"Ri",
		"Ri +",
		"G\u0101 -",
		"G\u0101",
		"M\u0101",
		"M\u0101 +",
		"M\u0101 +",
		"Pa",
		"Dh\u0101 -",
		"Dh\u0101 -",
		"Dha",
		"Dha +",
		"Ni -",
		"Ni"
	],
	dutch: [
		"C",
		"Cis",
		"Des",
		"D",
		"Dis",
		"Es",
		"E",
		"F",
		"Fis",
		"Ges",
		"G",
		"Gis",
		"As",
		"A",
		"Ais",
		"Bes",
		"B"
	],
	japanese: [
		"Ha",
		"Ei-ha",
		"Hen-ni ",
		"Ni",
		"Ei-ni",
		"Hen-ho",
		"Ho",
		"He",
		"Ei-he",
		"Hen-to",
		"To",
		"Ei-to",
		"Hen-i",
		"I",
		"Ei-i",
		"Hen-ro",
		"Ro"
	],
	javanese: [
		"Ji",
		"Ji +",
		"Ji + ",
		"Ro",
		"Ro +",
		"Ro +",
		"Lu",
		"Pat",
		"Pat +",
		"Pat +",
		"Ma",
		"Ma +",
		"Ma +",
		"Nem",
		"Nem +",
		"Nem +",
		"Pi"
	],
	byzantine: [
		"Ni",
		"Ni #",
		"Pa b",
		"Pa",
		"Pa #",
		"Vu b",
		"Vu",
		"Ga",
		"Ga #",
		"Di b",
		"Di",
		"Di #",
		"Ke b",
		"Ke",
		"Ke #",
		"Zo b",
		"Zo"
	],
	solfege: ["Do", "Do#", "Ré", "Ré#", "Mi", "Fa", "Fa#", "Sol", "Sol#", "La", "La#", "Si"]
} as const

export const SOLFEGE_SCALE = ["Doe", "Ray", "Me", "Far", "Sew", "La", "Tea"] as const

export const C_SCALE = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"] as const

export const TUNING_MAJOR_NOMENCLATURE = ["i", "ii", "iii", "IV", "V", "vi", "viio"] as const
export const TUNING_MINOR_NOMENCLATURE = ["i", "iio", "iii", "IV", "V", "vi", "vii"] as const

export const getModeAsIntegerOffset = (mode: number | string): number =>
	typeof mode === "number"
		? mode
		: Number.isNaN(parseInt(mode, 10))
			? TUNING_MODE_NAMES.indexOf(mode.toLowerCase())
			: parseInt(mode, 10)

export const makeScaleMode = <T>(notesInScale: readonly T[], tuningModeIndex: number): T[] => {
	const notes: T[] = []
	for (let i = 0; i < notesInScale.length; i++) {
		const scaleIndex = (i + tuningModeIndex) % notesInScale.length
		notes.push(notesInScale[scaleIndex])
	}
	return notes
}

export const createScaleModeIntervalsFormula = (
	parentScaleFormula: readonly number[],
	mode: number | string
): number[] => {
	const modeFormula: number[] = []
	const modeAsIndex = getModeAsIntegerOffset(mode)
	if (modeAsIndex < 0) {
		throw new Error(`Invalid tuning mode ${modeAsIndex}`)
	}
	for (let i = 0; i < parentScaleFormula.length; i++) {
		const scaleIndex = (i + modeAsIndex) % parentScaleFormula.length
		const modeInterval =
			(parentScaleFormula[scaleIndex] - parentScaleFormula[modeAsIndex] + 12) % 12
		modeFormula.push(modeInterval)
	}
	return modeFormula
}

/**
 * This should take the noteNumber provided and find the
 * closest note that exists in the provided scale
 * @param noteNumber
 * @param scaleNotes
 * @param range
 * @returns {Number}
 */
export const findClosestNoteInScale = (
	noteNumber: number,
	scaleNotes: Set<number>,
	range: number = 12
): number => {
	// No comparison scale
	if (!scaleNotes) {
		return noteNumber
	}

	// luckily this note is part of this scale
	if (scaleNotes.has(noteNumber)) {
		return noteNumber
	}

	let closestNote = noteNumber
	let minDistance = Infinity

	// Search within a reasonable range (1 octave up and down)
	// TODO: use a smarter algo
	for (let offset = -range; offset <= range; offset++) {
		const candidateNote = noteNumber + offset

		if (scaleNotes.has(candidateNote)) {
			const distance = Math.abs(offset)

			if (distance < minDistance) {
				minDistance = distance
				closestNote = candidateNote
			}
		}
	}

	return closestNote
}

/**
 *
 * @param root root note / tonic
 * @param intervals array of numbered intervals
 * @returns
 */
export const generateNotesInScale = (root: number, intervals: number[]): Set<number> => {
	const scaleNotes = new Set<number>()

	// Generate notes for all octaves (MIDI range 0-127)
	for (let octave = 0; octave < 11; octave++) {
		for (const interval of intervals) {
			const note: number = root + octave * 12 + interval
			if (note >= 0 && note <= 127) {
				scaleNotes.add(note)
			}
		}
	}
	return scaleNotes
}
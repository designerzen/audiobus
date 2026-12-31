/**
 * Tuning & Music Theory
 * Scales, intervals, chords, and harmonic analysis
 */

export * from "pitfalls"
export {
	describeChord,
	precacheChordDescriptions,
	convertToIntervalArray,
	describeMusicalMode
} from "./chords/describe-chord.ts"
export type { ChordDescription } from "./chords/describe-chord.ts"
export * from "./chord-suggestions.ts"
export * from "./emotional-intervals.ts"
export * from "./keys.ts"
export * from "./emotion-chords.ts"
export * from "./note-tables.ts"
export * from "./chords/chord-tables.ts"
export {
	SCALE_NAMES,
	SOLFEGE_SCALE,
	C_SCALE,
	TUNING_MAJOR_NOMENCLATURE,
	TUNING_MINOR_NOMENCLATURE,
	getModeAsIntegerOffset,
	makeScaleMode,
	createScaleModeIntervalsFormula
} from "./scales.ts"
export { PITCH_BEND_SEMITONES, pitchBendToRatio } from "../conversion/pitch-bend.ts"
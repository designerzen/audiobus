export const PITCH_BEND_SEMITONES = 2

/**
 * Frequency multiplier for a pitch bend amount of -1 to 1 (0 is no bend).
 */
export const pitchBendToRatio = (amount: number, semitones = PITCH_BEND_SEMITONES): number =>
	2 ** ((Math.max(-1, Math.min(1, amount)) * semitones) / 12)

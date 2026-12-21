const wrapPitchClass = (value: number): number => ((Math.round(value) % 12) + 12) % 12

const frequencyToNoteNumber = (frequency: number): number => 69 + 12 * Math.log2(frequency / 440)

/** Smallest pitch multiplier (within ±6 semitones) that tunes `frequency` to `pitchClass`. */
export function getNearestPitchClassRatio(frequency: number, pitchClass: number): number {
	if (!Number.isFinite(frequency) || frequency <= 0 || !Number.isFinite(pitchClass)) {
		return 1
	}
	const current = wrapPitchClass(frequencyToNoteNumber(frequency))
	let semitones = wrapPitchClass(pitchClass) - current
	if (semitones > 6) {
		semitones -= 12
	}
	if (semitones < -6) {
		semitones += 12
	}
	return 2 ** (semitones / 12)
}

export function getKickTonicRatio(sineEnd: number, tonic?: number): number {
	return tonic !== undefined && Number.isFinite(tonic)
		? getNearestPitchClassRatio(sineEnd, tonic)
		: 1
}

/** Tunes the snare body to the fifth above the tonic, matching PhotoSYNTH's kit tuning. */
export function getSnareTonicRatio(triEnd: number, tonic?: number): number {
	if (tonic === undefined || !Number.isFinite(tonic)) {
		return 1
	}
	return getNearestPitchClassRatio(triEnd, wrapPitchClass(tonic + 7))
}
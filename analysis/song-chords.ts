/** Turns the chord model's frame classes into a chord chart on the song's own beats. */
import { CHORD_FRAME_SECONDS } from "./chord-features.ts"
import type { ChordStep } from "../io/music-tools.ts"
import { mapPitchSet } from "../tuning/pitch-class-set.ts"

/** Model class order: fourteen qualities for each root from C, then "unknown" and "no chord". */
const QUALITIES = [
	{ suffix: "m", intervals: [0, 3, 7] },
	{ suffix: "", intervals: [0, 4, 7] },
	{ suffix: "dim", intervals: [0, 3, 6] },
	{ suffix: "aug", intervals: [0, 4, 8] },
	{ suffix: "m6", intervals: [0, 3, 7, 9] },
	{ suffix: "6", intervals: [0, 4, 7, 9] },
	{ suffix: "m7", intervals: [0, 3, 7, 10] },
	{ suffix: "m(maj7)", intervals: [0, 3, 7, 11] },
	{ suffix: "maj7", intervals: [0, 4, 7, 11] },
	{ suffix: "7", intervals: [0, 4, 7, 10] },
	{ suffix: "dim7", intervals: [0, 3, 6, 9] },
	{ suffix: "m7♭5", intervals: [0, 3, 6, 10] },
	{ suffix: "sus2", intervals: [0, 2, 7] },
	{ suffix: "sus4", intervals: [0, 5, 7] }
] as const
const ROOT_NAMES = ["C", "D♭", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"]
const CHORD_CLASS_COUNT = QUALITIES.length * 12
const MAX_PROGRESSION_STEPS = 128
const MAX_STEP_BEATS = 256

export interface SongChord {
	/** Beats from the song's first detected beat. */
	start: number
	beats: number
	/** Model class: root × 14 + quality. */
	chord: number
}

export function isSongChord(value: unknown): value is SongChord {
	const item = value as SongChord | undefined
	return (
		!!item &&
		Number.isFinite(item.start) &&
		item.start >= 0 &&
		Number.isFinite(item.beats) &&
		item.beats > 0 &&
		Number.isInteger(item.chord) &&
		item.chord >= 0 &&
		item.chord < CHORD_CLASS_COUNT
	)
}

const rootOf = (chord: number) => Math.floor(chord / QUALITIES.length)
const qualityOf = (chord: number) => QUALITIES[chord % QUALITIES.length]

export function songChordName({ chord }: Pick<SongChord, "chord">): string {
	return ROOT_NAMES[rootOf(chord)] + qualityOf(chord).suffix
}

/** Close-position MIDI notes with the root in the given octave (4 holds middle C). */
export function songChordNotes({ chord }: Pick<SongChord, "chord">, octave: number): number[] {
	const root = (octave + 1) * 12 + rootOf(chord)
	return qualityOf(chord).intervals.map((interval) => root + interval)
}

/**
 * Each beat takes the chord heard for most of it, which also removes flicker shorter than a beat.
 * Beats past the last detected one continue at the average spacing.
 */
export function songChords(
	classes: ArrayLike<number>,
	{ beats, bpm }: { beats: readonly number[]; bpm: number }
): SongChord[] {
	const first = beats[0] ?? 0
	const spacing =
		beats.length > 1
			? (beats[beats.length - 1] - first) / (beats.length - 1)
			: 60 / (bpm > 0 ? bpm : 120)
	if (!(spacing > 0)) {
		return []
	}
	const timeOf = (beat: number) =>
		beats[beat] ??
		(beats.length ? beats[beats.length - 1] : 0) +
			(beat - Math.max(0, beats.length - 1)) * spacing
	const chart: SongChord[] = []
	for (let beat = 0; ; beat++) {
		const from = Math.max(0, Math.round(timeOf(beat) / CHORD_FRAME_SECONDS))
		const to = Math.round(timeOf(beat + 1) / CHORD_FRAME_SECONDS)
		if (from >= classes.length) {
			return chart
		}
		const votes = new Map<number, number>()
		for (let frame = from; frame < Math.min(to, classes.length); frame++) {
			votes.set(classes[frame], (votes.get(classes[frame]) ?? 0) + 1)
		}
		let chord = CHORD_CLASS_COUNT
		let most = 0
		for (const [candidate, count] of votes) {
			if (count > most) {
				chord = candidate
				most = count
			}
		}
		if (chord >= CHORD_CLASS_COUNT) {
			continue
		}
		const previous = chart.at(-1)
		if (previous?.chord === chord && previous.start + previous.beats === beat) {
			previous.beats++
		} else {
			chart.push({ start: beat, beats: 1, chord })
		}
	}
}

/**
 * The chart as session progression steps. Beats without a chord keep the one before, and the
 * progression's step limit may leave out the end of a long song. With loopBeats, only that many
 * beats are used, so the progression repeats together with a loop of the audio.
 */
export function songProgression(
	chart: readonly SongChord[],
	key?: { root: number; scale: number },
	loopBeats = 0
): ChordStep[] {
	const steps: ChordStep[] = []
	const used = loopBeats ? chart.filter(({ start }) => start < loopBeats) : chart
	used.forEach((item, index) => {
		const from = index ? item.start : 0
		let left = (used[index + 1]?.start ?? (loopBeats || item.start + item.beats)) - from
		while (left > 0 && steps.length < MAX_PROGRESSION_STEPS) {
			const beats = Math.min(left, MAX_STEP_BEATS)
			steps.push({
				name: songChordName(item),
				root: rootOf(item.chord),
				mask: mapPitchSet(
					qualityOf(item.chord).intervals.reduce<number>((mask, i) => mask | (1 << i), 0),
					1,
					rootOf(item.chord)
				),
				beats,
				...(key ? { key: key.root, scale: key.scale } : {})
			})
			left -= beats
		}
	})
	return steps
}
import {
	kickSequences,
	snareSequences,
	hatSequences,
	drumRollSequence
} from "./drum-patterns.ts"

export interface PatternCursor<T = number> {
	reset(): T
	current(): T
	previous(): T
	next(): T
	setStep(step: number): number
	getStep(): number
	getLength(): number
	setLength(length: number): number
	setSequence(sequence: readonly T[]): readonly T[]
}

export interface BeatClockLike {
	startTime?: number
	timePerBar?: number
}

interface LookaheadState {
	lookahead: number
	startTime?: number
}

const beatTriggerLookaheadState = new WeakMap<BeatClockLike, LookaheadState>()

export const pattern = <T = number>(sequence: readonly T[], offset = 0): PatternCursor<T> => {
	let seq = sequence
	let index = offset
	let length = seq.length
	return {
		reset() {
			index = 0
			return seq[index]
		},
		current() {
			return seq[index]
		},
		previous() {
			const nextIndex = index - 1
			index = nextIndex < 0 ? length - 1 : nextIndex
			return seq[index]
		},
		next() {
			const nextIndex = index + 1
			index = nextIndex >= length ? 0 : nextIndex
			return seq[index]
		},
		setStep(step: number) {
			index = step
			return index
		},
		getStep() {
			return index
		},
		getLength() {
			return length
		},
		setLength(l: number) {
			length = Math.min(l, seq.length)
			return length
		},
		setSequence(nextSequence: readonly T[]) {
			seq = nextSequence
			return seq
		}
	}
}

export const getKitSequence = (kitIndex = 0) => ({
	kick: pattern(kickSequences[kitIndex % Math.max(1, kickSequences.length - 1)]),
	hat: pattern(hatSequences[kitIndex % Math.max(1, hatSequences.length - 1)]),
	snare: pattern(snareSequences[kitIndex % Math.max(1, snareSequences.length - 1)]),
	clap: pattern(snareSequences[kitIndex % Math.max(1, snareSequences.length - 1)]),
	roll: pattern(drumRollSequence)
})

export const playNextPart = <TOptions extends Record<string, unknown>>(
	cursor: PatternCursor<number>,
	instrument: (options: TOptions & { velocity: number; triggerAt?: number }) => void,
	options: TOptions,
	triggerAt?: number
): boolean => {
	const velocity = cursor.next()
	if (velocity > 0) {
		instrument({ ...options, velocity: velocity / 255, triggerAt })
		return true
	}
	return false
}

/**
 * Compute the AudioContext time at which a beat should fire, caching one quarter-note
 * of lookahead per clock start and enforcing a 5 ms future safety guard.
 */
export const getBeatTriggerTime = (
	audioContext: Pick<BaseAudioContext, "currentTime">,
	clock: BeatClockLike | null | undefined,
	scheduledContextTimeSeconds: number,
	lookahead?: number
): number => {
	const now = audioContext.currentTime
	const cached = clock ? beatTriggerLookaheadState.get(clock) : undefined
	let resolvedLookahead = lookahead
	if (resolvedLookahead === undefined) {
		if (
			cached &&
			cached.startTime === clock?.startTime &&
			Number.isFinite(cached.lookahead)
		) {
			resolvedLookahead = cached.lookahead
		} else {
			resolvedLookahead =
				clock && clock.timePerBar && clock.timePerBar > 0 ? clock.timePerBar / 1000 : 0.1
		}
	}
	if (!Number.isFinite(scheduledContextTimeSeconds)) {
		return now + resolvedLookahead
	}
	if (cached) {
		cached.lookahead = resolvedLookahead
		cached.startTime = clock?.startTime
	} else if (clock) {
		beatTriggerLookaheadState.set(clock, {
			lookahead: resolvedLookahead,
			startTime: clock.startTime
		})
	}
	const scheduled = scheduledContextTimeSeconds + resolvedLookahead
	return scheduled > now ? scheduled : now + 0.005
}

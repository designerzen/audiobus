/** Pure chop sequencing and sample slicing for the Amenator. */
import { seededRandom } from "./amen-synth.ts"

/** Patterns are 32 eighth notes: four bars. */
export const AMEN_PATTERN_STEPS = 32

export interface AmenStep {
	/** Chop to play, or -1 for a rest. */
	slice: number
	reverse?: boolean
	/** Retriggers within the step. */
	roll?: 1 | 2 | 4
}

export const AMEN_PATTERNS = {
	original: "Original",
	jungle: "Jungle chop",
	twostep: "2-step DnB",
	roller: "Roller",
	chopper: "Amen chopper",
	halftime: "Half time",
	stutter: "Ragga stutter",
	reverse: "Reverse jungle",
	random: "Random chop",
	custom: "Custom"
} as const
export type AmenPattern = keyof typeof AMEN_PATTERNS

// "-" rest, "r" reversed, "*2" / "*4" retriggered
const WRITTEN: Record<Exclude<AmenPattern, "original" | "random" | "custom">, string> = {
	jungle: "0 1 2 3 0 1 5 6  8 9 2 3 12 5 6 7*2  16 17 10 11 4 5 22r 23  24 25 6*2 6*2 28 29 14 14*4",
	twostep: "0 1 2 3 4 0 2 3  8 9 10 11 12 8 10 14*2  0 1 2 3 4 0 2 3  16 17 26 27 28 26 30*2 30*4",
	roller: "0 1 2 3 4 3 6 5  0 1 10 3 12 11 6 7  0 1 2 3 4 3 6 5  16 17 2 19 28 13 30 31*2",
	chopper: "0 2 2*2 3 0 2 6*2 7  8 10 10*2 11 2*2 2 6*4 7  16 18 18*2 19 26 27 22*2 23  24 26*2 26*2 27 28 30*2 30*4 31r",
	halftime: "0 - 1 - 2 - 3 -  8 - 9 - 10 - 11 -  16 - 17 - 18 - 19 -  24 - 25 - 26 - 27*2 27r",
	stutter:
		"0 0 2 2*2 4 4 6 2*2  0 0*2 10 10 4 6*4 6 7  0 0 2 2*2 4 4 6 2*2  26 26*2 26*4 26*4 28 29r 28 30*4",
	reverse: "0 1 2r 3 4 5r 6 7  8 9 10 11r 12 13 14r*2 15  16 17 18r 19 4r 5 22r 23  24 25 26r*2 27 28r 29 30*2 31r"
}

export function parsePattern(text: string): AmenStep[] {
	return text
		.trim()
		.split(/\s+/)
		.map((word) => {
			const match = /^(\d+)(r)?(?:\*([24]))?$/.exec(word)
			return match
				? {
						slice: Number(match[1]),
						reverse: Boolean(match[2]),
						roll: Number(match[3] ?? 1) as 1 | 2 | 4
					}
				: { slice: -1 }
		})
}

export function originalSteps(): AmenStep[] {
	return Array.from({ length: AMEN_PATTERN_STEPS }, (_, slice) => ({ slice }))
}

export function normaliseSteps(value: unknown): AmenStep[] {
	const source = Array.isArray(value) ? value : []
	return originalSteps().map((fallback, index) => {
		const step = source[index]
		if (!step || !Number.isInteger(step.slice) || step.slice < -1 || step.slice > 63) {
			return fallback
		}
		return {
			slice: step.slice,
			reverse: step.reverse === true,
			roll: step.roll === 2 || step.roll === 4 ? step.roll : 1
		}
	})
}

export function patternSteps(pattern: AmenPattern, custom: readonly AmenStep[]): AmenStep[] {
	if (pattern === "custom") {
		return custom.map((step) => ({ ...step }))
	}
	return pattern === "original" || pattern === "random"
		? originalSteps()
		: parsePattern(WRITTEN[pattern])
}

/** Generate a musical jungle/breakbeat custom pattern that keeps kick & snare anchors. */
export function randomisePattern(sliceCount: number, seed: number): AmenStep[] {
	const count = Math.max(1, Math.min(64, sliceCount))
	const bars = Math.max(1, Math.floor(count / 8))
	const random = seededRandom(seed)
	return Array.from({ length: AMEN_PATTERN_STEPS }, (_, index) => {
		const beat = index % 8
		const bar = Math.floor(random() * bars)
		// Anchor downbeat kicks (beat 0) and main snare hits (beat 2, 6) most of the time
		const isAnchor = beat === 0 || beat === 2 || beat === 6
		let slice: number
		if (isAnchor && random() < 0.75) {
			slice = (beat + bar * 8) % count
		} else if (random() < 0.08 && !isAnchor) {
			return { slice: -1, reverse: false, roll: 1 }
		} else {
			slice = Math.floor(random() * count)
		}
		const reverse = !isAnchor && random() < 0.16
		const roll: 1 | 2 | 4 =
			beat === 7 && random() < 0.45
				? random() < 0.5
					? 4
					: 2
				: random() < 0.14
					? 2
					: 1
		return { slice, reverse, roll }
	})
}

/** Rotate a 32-step pattern left or right by `delta` steps. */
export function rotatePattern(steps: readonly AmenStep[], delta: number): AmenStep[] {
	const len = steps.length || AMEN_PATTERN_STEPS
	const shift = ((delta % len) + len) % len
	return Array.from({ length: len }, (_, i) => ({ ...steps[(i - shift + len) % len] }))
}

export interface AmenStepRequest {
	pattern: AmenPattern
	custom: readonly AmenStep[]
	/** Eighth notes since the transport started. */
	position: number
	sliceCount: number
	chaos: number
	fill: boolean
	seed: number
}

/** The same position and settings always give the same chop, so loops stay repeatable. */
export function planStep(request: AmenStepRequest): AmenStep | undefined {
	const { pattern, position, sliceCount, fill, seed } = request
	if (sliceCount <= 0 || position < 0) {
		return undefined
	}
	const index = position % AMEN_PATTERN_STEPS
	// The untouched patterns run through the whole loop, even one longer than the editor
	const written =
		pattern === "original" || pattern === "random"
			? { slice: position % sliceCount }
			: patternSteps(pattern, request.custom)[index]
	const random = seededRandom(Math.imul(position + 1, 0x9e3779b1) ^ seed)
	let step: AmenStep = { ...written }
	const chaos = pattern === "random" ? Math.max(0.65, request.chaos) : request.chaos
	if (step.slice >= 0 && random() < chaos * 0.6) {
		const choice = random()
		if (choice < 0.6) {
			// Swap for a chop from the same place in another bar, keeping the backbeat
			const beat = step.slice % 8
			step.slice = beat + 8 * Math.floor(random() * Math.max(1, Math.ceil(sliceCount / 8)))
		} else if (choice < 0.75) {
			step.slice = Math.floor(random() * sliceCount)
		} else if (choice < 0.92) {
			step.roll = random() < 0.3 * chaos ? 4 : 2
		} else {
			step.reverse = !step.reverse
		}
	}
	if (fill && index % 8 >= 6) {
		step = { slice: step.slice < 0 ? 2 : step.slice, roll: index % 8 === 7 ? 4 : 2 }
	}
	if (step.slice < 0) {
		return undefined
	}
	step.slice %= sliceCount
	return step
}

export interface Region {
	start: number
	end: number
}

/** Trim dead air from a loaded recording, leaving a cleanly cut loop at its full length. */
export function audibleRegion(data: Float32Array, rate: number): Region {
	let peak = 0
	for (const value of data) {
		peak = Math.max(peak, Math.abs(value))
	}
	const threshold = peak * 0.02
	let first = 0
	let last = data.length - 1
	while (first < last && Math.abs(data[first]) <= threshold) {
		first++
	}
	while (last > first && Math.abs(data[last]) <= threshold) {
		last--
	}
	const duration = data.length / rate
	const start = first / rate
	const end = Math.min(duration, last / rate + 0.01)
	// A quiet last beat belongs to the loop; only a long gap is dead air
	return { start: start < 0.03 ? 0 : start, end: duration - end < 0.25 ? duration : end }
}

/** The bar count whose tempo sits closest to a typical break. */
export function guessBars(seconds: number): number {
	const distance = (bars: number) => Math.abs(Math.log((bars * 240) / seconds / 137))
	return [1, 2, 4, 8].reduce((best, bars) => (distance(bars) < distance(best) ? bars : best))
}

/**
 * Chop boundaries in seconds, one more than the number of chops. With snapping, each
 * eighth note moves to the strongest nearby attack, which follows a drummer's timing.
 */
export function chopPoints(
	data: Float32Array,
	rate: number,
	region: Region,
	bars: number,
	snap: boolean
): number[] {
	const count = bars * 8
	const size = (region.end - region.start) / count
	const window = Math.max(1, Math.round(rate * 0.004))
	const reach = Math.min(0.035, size * 0.2)
	const energy = (from: number) => {
		let sum = 0
		for (let i = Math.max(0, from); i < Math.min(data.length, from + window); i++) {
			sum += data[i] * data[i]
		}
		return sum
	}
	return Array.from({ length: count + 1 }, (_, index) => {
		const grid = region.start + index * size
		if (!snap || index === 0 || index === count) {
			return grid
		}
		let best = grid
		let rise = 0
		const step = Math.max(1, window >> 1)
		const to = Math.round((grid + reach) * rate)
		for (let at = Math.round((grid - reach) * rate); at <= to; at += step) {
			const before = energy(at - window)
			const change = energy(at) - before * 2
			if (change > rise) {
				rise = change
				best = at / rate
			}
		}
		return best
	})
}

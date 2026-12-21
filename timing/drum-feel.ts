import type { DrumGroove, DrumParts } from "./percussion-types.ts"

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)
export const lcm = (a: number, b: number): number => (a / gcd(a, b)) * b

export type DrumFeelId =
	| "straight"
	| "breaks"
	| "garage"
	| "jazz"
	| "reggae"
	| "brazilian"
	| "colombian"
	| "cuban"
	| "westAfrican"
	| "asymmetric"
	| "tala"
	| "flamenco"

export interface DrumFeelProfile {
	variation: number
	colours: readonly string[]
	ghost: boolean
	swing?: number
	delays?: Readonly<Record<string, number>>
	openHats?: boolean
	accents?: Readonly<Record<string, readonly number[]>>
	laneOffsets?: Readonly<Record<string, readonly number[]>>
	pulseOffsets?: readonly number[]
	phraseLift?: number
}

export interface DrumGrid {
	stepsPerBar: number
	quarterBeats: number
	stepsPerBeat: number
}

export interface DrumStepOffset {
	pulse: number
	hat: number
	[lane: string]: number
}

export interface CompiledDrumFeel extends DrumFeelProfile {
	strong: Uint8Array
	offsets: DrumStepOffset[]
	expressiveOffsets: Record<string, number>[]
	accentsCompiled: Record<string, number>[]
	swingable: boolean
	delays: Readonly<Record<string, number>>
}

export const DRUM_FEELS: Readonly<Record<DrumFeelId, DrumFeelProfile>> = Object.freeze({
	straight: {
		variation: 0.025,
		colours: ["clap"],
		ghost: false,
		accents: { hat: [1, 0.86, 0.94, 0.82] },
		laneOffsets: { hat: [0, 0.002, 0, 0.003] },
		phraseLift: 0.02
	},
	breaks: {
		variation: 0.06,
		colours: ["rimshot", "snareElectric"],
		ghost: true,
		delays: { snare: 0.004, clap: 0.004 },
		accents: { hat: [1, 0.8, 0.94, 0.84] },
		laneOffsets: { hat: [0, 0.006, 0.002, 0.004] },
		phraseLift: 0.035
	},
	garage: {
		variation: 0.045,
		colours: ["clap"],
		ghost: true,
		swing: 0.18,
		delays: { snare: 0.003 },
		accents: { hat: [1, 0.82, 0.94, 0.86] },
		laneOffsets: { hat: [0, 0.004, 0.002, 0.006] },
		phraseLift: 0.03
	},
	jazz: {
		variation: 0.055,
		colours: ["crossStick"],
		ghost: true,
		delays: { snare: 0.006 },
		openHats: false,
		accents: { ride: [1, 0.86, 0.92] },
		laneOffsets: { ride: [0, 0.004, 0.002] },
		phraseLift: 0.025
	},
	reggae: {
		variation: 0.035,
		colours: [],
		ghost: false,
		delays: { snare: 0.008 },
		openHats: false
	},
	brazilian: {
		variation: 0.04,
		colours: [],
		ghost: false,
		delays: { cabasa: 0.002, tambourine: 0.002 },
		openHats: false
	},
	colombian: { variation: 0.035, colours: [], ghost: false, openHats: false },
	cuban: { variation: 0.035, colours: [], ghost: false, openHats: false },
	westAfrican: { variation: 0.04, colours: [], ghost: false, openHats: false },
	asymmetric: { variation: 0.025, colours: [], ghost: false, openHats: false },
	tala: { variation: 0.035, colours: [], ghost: false, openHats: false },
	flamenco: { variation: 0.04, colours: [], ghost: false, openHats: false }
})

export function getDrumGrid(
	groove?: Partial<DrumGroove>,
	options: { stepsPerBar?: number } = {}
): DrumGrid {
	const stepsPerBar = Math.max(1, Math.floor(groove?.stepsPerBar ?? options.stepsPerBar ?? 16))
	const meter = groove?.meter ?? [4, 4]
	const quarterBeats = (meter[0] * 4) / meter[1]
	return { stepsPerBar, quarterBeats, stepsPerBeat: stepsPerBar / quarterBeats }
}

/** Compile additive group boundaries and lane timing once per groove. */
export function compileDrumFeel(
	groove: Partial<DrumGroove> | undefined,
	grid: DrumGrid
): CompiledDrumFeel {
	const base = DRUM_FEELS[(groove?.feel as DrumFeelId) ?? "straight"] ?? DRUM_FEELS.straight
	const profile: DrumFeelProfile = { ...base, ...groove?.feelOptions }
	const groups =
		groove?.groups ?? Array<number>(Math.max(1, Math.round(grid.quarterBeats))).fill(1)
	const total = groups.reduce((sum, value) => sum + value, 0)
	const strong = new Uint8Array(grid.stepsPerBar)
	let cursor = 0
	for (const group of groups) {
		strong[Math.round((cursor / total) * grid.stepsPerBar) % grid.stepsPerBar] = 1
		cursor += group
	}
	const swingable = grid.stepsPerBeat % 4 === 0
	const pulses = profile.pulseOffsets
	const sample = (
		values: readonly number[] | undefined,
		step: number,
		fallback: number
	): number =>
		values?.length
			? values[
					Math.floor(((step / grid.stepsPerBeat) % 1) * values.length + 1e-6) %
						values.length
				]
			: fallback
	const expressiveOffsets = Array.from({ length: grid.stepsPerBar }, (_, step) =>
		Object.fromEntries(
			Object.entries(profile.laneOffsets ?? {}).map(([lane, values]) => [
				lane,
				Math.max(0, Math.min(0.08 / grid.stepsPerBeat, sample(values, step, 0)))
			])
		)
	)
	const accentsCompiled = Array.from({ length: grid.stepsPerBar }, (_, step) =>
		Object.fromEntries(
			Object.entries(profile.accents ?? {}).map(([lane, values]) => [
				lane,
				Math.max(0.5, Math.min(1.2, sample(values, step, 1)))
			])
		)
	)
	const offsets: DrumStepOffset[] = Array.from({ length: grid.stepsPerBar }, (_, step) => {
		const sixteenth = (step / grid.stepsPerBeat) * 4
		const offbeat =
			swingable &&
			Math.abs(sixteenth - Math.round(sixteenth)) < 1e-6 &&
			Math.round(sixteenth) % 2 === 1
		const phase = pulses?.length ? (step * pulses.length) / grid.stepsPerBar : 0
		const index = Math.floor(phase)
		const pulse = pulses?.length
			? pulses[index] +
				(pulses[(index + 1) % pulses.length] - pulses[index]) * (phase - index)
			: 0
		return { pulse, hat: offbeat ? (profile.swing ?? 0) / 4 : 0 }
	})
	return {
		...profile,
		strong,
		offsets,
		expressiveOffsets,
		accentsCompiled,
		swingable,
		delays: profile.delays ?? {}
	}
}

export function getDrumPartTime(
	parts: Pick<
		DrumParts,
		| "offsets"
		| "expressiveOffsets"
		| "laneDelays"
		| "quarterDuration"
		| "feelAmount"
		| "swingOffset"
	>,
	lane: string,
	triggerAt: number
): number {
	return (
		triggerAt +
		((parts.offsets?.[lane] ?? 0) + (parts.offsets?.pulse ?? 0)) *
			(parts.quarterDuration ?? 0) +
		(parts.laneDelays?.[lane] ?? 0) +
		(parts.swingOffset ?? 0) +
		(parts.expressiveOffsets?.[lane] ?? 0) *
			(parts.quarterDuration ?? 0) *
			(parts.feelAmount ?? 1)
	)
}
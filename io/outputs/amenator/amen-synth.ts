/**
 * Synthesised stand-ins for the Amenator: a four bar Amen-style break and a handful
 * of rave stabs. No recording is bundled; people can load their own sample instead.
 */
export const AMEN_SOURCE_RATE = 27928
export const AMEN_SOURCE_BPM = 137
export const AMEN_SOURCE_BARS = 4

type Drum = "kick" | "snare" | "ride" | "crash"

const MAIN_BAR = {
	kick: [0, 2, 10, 11],
	snare: [4, 7, 9, 12, 15]
}
const BARS: ReadonlyArray<{ kick: number[]; snare: number[]; crash?: number[] }> = [
	MAIN_BAR,
	MAIN_BAR,
	{ kick: [0, 2, 10], snare: [4, 7, 9, 14] },
	{ kick: [2, 3, 10], snare: [1, 4, 7, 9, 14], crash: [10] }
]
const GHOSTS = new Set([1, 7, 9, 15])

/** Deterministic noise, so the break is identical every time it is rendered. */
export function seededRandom(seed: number): () => number {
	let state = seed >>> 0
	return () => {
		state = (state + 0x6d2b79f5) >>> 0
		let value = Math.imul(state ^ (state >>> 15), 1 | state)
		value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
		return ((value ^ (value >>> 14)) >>> 0) / 4294967296
	}
}

function drumHit(kind: Drum, rate: number, random: () => number): Float32Array {
	const seconds = { kick: 0.35, snare: 0.3, ride: 0.4, crash: 1.2 }[kind]
	const out = new Float32Array(Math.ceil(seconds * rate))
	let phase = 0
	let low = 0
	for (let i = 0; i < out.length; i++) {
		const t = i / rate
		const noise = random() * 2 - 1
		if (kind === "kick") {
			phase += (2 * Math.PI * (54 + 90 * Math.exp(-t * 38))) / rate
			out[i] = Math.sin(phase) * Math.exp(-t * 15) + noise * 0.35 * Math.exp(-t * 400)
		} else if (kind === "snare") {
			low += (noise - low) * 0.18
			out[i] =
				(Math.sin(2 * Math.PI * 188 * t) * 0.55 + Math.sin(2 * Math.PI * 331 * t) * 0.3) *
					Math.exp(-t * 30) +
				(noise - low) * 0.75 * Math.exp(-t * 17)
		} else {
			let metal = 0
			for (const frequency of [3170, 4430, 5390, 6710, 8230]) {
				metal += Math.sin(2 * Math.PI * frequency * t) > 0 ? 0.2 : -0.2
			}
			low += (metal + noise - low) * 0.35
			out[i] = (metal + noise - low) * 0.5 * Math.exp(-t * (kind === "crash" ? 3.5 : 14))
		}
	}
	return out
}

export function renderAmenBreak(rate = AMEN_SOURCE_RATE): Float32Array {
	const random = seededRandom(0xa3e4)
	const sixteenth = 60 / AMEN_SOURCE_BPM / 4
	const length = Math.round(sixteenth * 16 * AMEN_SOURCE_BARS * rate)
	const out = new Float32Array(length)
	// Tails wrap to the start, so the loop is seamless
	const add = (kind: Drum, step: number, gain: number) => {
		const swing = step % 2 ? 0.08 : 0
		const start = Math.round((step + swing) * sixteenth * rate)
		const hit = drumHit(kind, rate, random)
		for (let i = 0; i < hit.length; i++) {
			out[(start + i) % length] += hit[i] * gain
		}
	}
	BARS.forEach((bar, index) => {
		const offset = index * 16
		for (const step of bar.kick) {
			add("kick", offset + step, 0.95)
		}
		for (const step of bar.snare) {
			add("snare", offset + step, GHOSTS.has(step) ? 0.34 : 0.85)
		}
		for (const step of bar.crash ?? []) {
			add("crash", offset + step, 0.4)
		}
		for (let step = 0; step < 16; step += 2) {
			if (!bar.crash?.includes(step)) {
				add("ride", offset + step, step % 4 ? 0.16 : 0.22)
			}
		}
	})
	// A short room and some tape-style saturation glue the hits into one break
	const delays = [0.0131, 0.0237, 0.0379].map((seconds) => Math.round(seconds * rate))
	const dry = out.slice()
	for (let i = 0; i < length; i++) {
		let wet = 0
		for (const delay of delays) {
			wet += dry[(i - delay + length) % length]
		}
		out[i] = Math.tanh((dry[i] + wet * 0.11) * 1.35) * 0.9
	}
	return out
}

export const AMEN_STABS = {
	rave: "Rave minor",
	orchestra: "Orchestra hit",
	hoover: "Hoover",
	house: "House piano"
} as const
export type AmenStab = keyof typeof AMEN_STABS

export function renderStab(stab: AmenStab, rate = AMEN_SOURCE_RATE): Float32Array {
	const random = seededRandom(0x57ab)
	const out = new Float32Array(Math.round((stab === "hoover" ? 0.9 : 0.6) * rate))
	const intervals = {
		rave: [0, 3, 7, 12],
		orchestra: [-12, 0, 7, 12, 15, 19],
		hoover: [-12, 0, 7],
		house: [0, 3, 7, 10, 14]
	}[stab]
	let low = 0
	for (let i = 0; i < out.length; i++) {
		const t = i / rate
		const bend = stab === "hoover" ? 1 - 0.25 * Math.exp(-t * 14) : 1
		let sum = 0
		for (const interval of intervals) {
			const frequency = 220 * 2 ** (interval / 12) * bend
			for (const detune of stab === "house" ? [1] : [0.992, 1, 1.009]) {
				if (stab === "house") {
					const angle = 2 * Math.PI * frequency * t
					sum += Math.sin(angle + 1.8 * Math.exp(-t * 9) * Math.sin(angle))
				} else {
					const wobble = stab === "hoover" ? Math.sin(2 * Math.PI * 5.5 * t) * 0.5 : 0
					sum += ((frequency * detune * t + wobble) % 1) * 2 - 1
				}
			}
		}
		sum /= intervals.length * (stab === "house" ? 1 : 3)
		if (stab === "orchestra") {
			low += (random() * 2 - 1 - low) * 0.25
			sum += low * Math.exp(-t * 18) * 1.4
		}
		const envelope =
			Math.min(1, t * 400) *
			Math.exp(-t * (stab === "hoover" ? 2 : 6)) *
			Math.min(1, (out.length - i) / (rate * 0.02))
		out[i] = Math.tanh(sum * 2.6) * envelope * 0.85
	}
	return out
}
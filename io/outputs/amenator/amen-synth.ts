/**
 * Synthesised stand-ins for the Amenator: a four bar Amen-style break and a set
 * of rave/jungle stabs. No recording is bundled; people can load their own sample instead.
 */
export const AMEN_SOURCE_RATE = 27928
export const AMEN_SOURCE_BPM = 137
export const AMEN_SOURCE_BARS = 4

type Drum = "kick" | "snare" | "ghost" | "ride" | "crash"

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
	const seconds = { kick: 0.36, snare: 0.32, ghost: 0.14, ride: 0.42, crash: 1.35 }[kind]
	const out = new Float32Array(Math.ceil(seconds * rate))
	let phase = 0
	let lp = 0
	let hp = 0
	let prev = 0
	for (let i = 0; i < out.length; i++) {
		const t = i / rate
		const noise = random() * 2 - 1
		if (kind === "kick") {
			// Punchy vintage acoustic kick: fast pitch drop + beater click + warm sub body
			const freq = 48 + 105 * Math.exp(-t * 42) + 32 * Math.exp(-t * 140)
			phase += (2 * Math.PI * freq) / rate
			lp += (noise - lp) * 0.28
			const body = Math.sin(phase) * Math.exp(-t * 13.5)
			const click = (noise - lp) * 0.45 * Math.exp(-t * 280) + Math.sin(phase * 2.1) * 0.18 * Math.exp(-t * 65)
			out[i] = Math.tanh((body + click) * 1.3)
		} else if (kind === "snare" || kind === "ghost") {
			// Woody cracking snare with Ludwig-style shell ring and crisp snare wires
			const isGhost = kind === "ghost"
			lp += (noise - lp) * (isGhost ? 0.25 : 0.16)
			const bright = noise - lp
			hp = 0.82 * (hp + bright - prev)
			prev = bright
			const shell =
				(Math.sin(2 * Math.PI * 196 * t) * 0.55 +
					Math.sin(2 * Math.PI * 342 * t) * 0.28 +
					Math.sin(2 * Math.PI * 515 * t) * 0.14) *
				Math.exp(-t * (isGhost ? 48 : 26))
			const crack = Math.sin(2 * Math.PI * 1120 * t) * (isGhost ? 0.08 : 0.26) * Math.exp(-t * 140)
			const wires = (bright * 0.55 + hp * 0.65) * Math.exp(-t * (isGhost ? 36 : 15))
			out[i] = shell * (isGhost ? 0.55 : 0.95) + crack + wires * (isGhost ? 0.65 : 0.92)
		} else {
			// Metallic ride/crash with inharmonic partials and high-passed shimmer
			let metal = 0
			for (const frequency of [2890, 3910, 5140, 6420, 7930, 9610]) {
				metal += Math.sin(2 * Math.PI * frequency * t) > 0 ? 0.16 : -0.16
			}
			const raw = metal * 0.65 + noise * 0.75
			lp += (raw - lp) * 0.38
			const high = raw - lp
			const bell = kind === "ride" ? Math.sin(2 * Math.PI * 2460 * t) * 0.22 * Math.exp(-t * 28) : 0
			const decay = kind === "crash" ? 3.2 : 12.5
			out[i] = (high * 0.52 + bell) * Math.exp(-t * decay)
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
		const swing = step % 2 ? 0.09 : 0
		const start = Math.round((step + swing) * sixteenth * rate)
		const hit = drumHit(kind, rate, random)
		for (let i = 0; i < hit.length; i++) {
			out[(start + i) % length] += hit[i] * gain
		}
	}
	BARS.forEach((bar, index) => {
		const offset = index * 16
		for (const step of bar.kick) {
			add("kick", offset + step, step === 0 || step === 10 ? 0.98 : 0.86)
		}
		for (const step of bar.snare) {
			const isGhost = GHOSTS.has(step)
			add(isGhost ? "ghost" : "snare", offset + step, isGhost ? 0.42 : 0.92)
		}
		for (const step of bar.crash ?? []) {
			add("crash", offset + step, 0.46)
		}
		for (let step = 0; step < 16; step += 2) {
			if (!bar.crash?.includes(step)) {
				const accent = step % 4 === 0 ? 0.24 : 0.16
				add("ride", offset + step, accent)
			}
		}
	})
	// Short room reflections + punchy vintage bus compression glue the hits into one break
	const delays = [0.0089, 0.0157, 0.0263, 0.0419].map((seconds) => Math.round(seconds * rate))
	const signs = [1, -0.8, 0.65, -0.5]
	const dry = out.slice()
	let env = 0
	const attack = 1 - Math.exp(-1 / (rate * 0.004))
	const release = 1 - Math.exp(-1 / (rate * 0.085))
	for (let i = 0; i < length; i++) {
		let wet = 0
		for (let d = 0; d < delays.length; d++) {
			wet += dry[(i - delays[d] + length) % length] * signs[d]
		}
		const mixed = dry[i] + wet * 0.09
		const level = Math.abs(mixed)
		env += (level - env) * (level > env ? attack : release)
		const comp = env > 0.32 ? (0.32 + (env - 0.32) * 0.38) / (env + 1e-6) : 1
		out[i] = Math.tanh(mixed * comp * 1.45) * 0.92
	}
	return out
}

export const AMEN_STABS = {
	rave: "Rave minor",
	orchestra: "Orchestra hit",
	hoover: "Hoover",
	house: "House piano",
	reese: "Reese bass",
	dub: "Dub chord"
} as const
export type AmenStab = keyof typeof AMEN_STABS

export function renderStab(stab: AmenStab, rate = AMEN_SOURCE_RATE): Float32Array {
	const random = seededRandom(0x57ab)
	const duration = stab === "hoover" || stab === "reese" || stab === "dub" ? 0.95 : 0.6
	const out = new Float32Array(Math.round(duration * rate))
	const intervals = {
		rave: [0, 3, 7, 12],
		orchestra: [-12, 0, 7, 12, 15, 19],
		hoover: [-12, 0, 7],
		house: [0, 3, 7, 10, 14],
		reese: [-24, -12, -12],
		dub: [0, 3, 7, 10]
	}[stab]
	const detunes =
		stab === "house"
			? [1]
			: stab === "reese"
				? [0.988, 1.0, 1.012]
				: [0.992, 1, 1.009]
	const phases = Array.from({ length: intervals.length * detunes.length }, () => random())
	let low = 0
	let lp = 0
	let bp = 0
	for (let i = 0; i < out.length; i++) {
		const t = i / rate
		const bend = stab === "hoover" ? 1 - 0.28 * Math.exp(-t * 12) : 1
		let sum = 0
		let voiceIndex = 0
		for (const interval of intervals) {
			const baseFreq = 220 * 2 ** (interval / 12) * bend
			for (const detune of detunes) {
				const lfo =
					stab === "hoover"
						? 1 + 0.018 * Math.sin(2 * Math.PI * 5.8 * t + voiceIndex)
						: stab === "reese"
							? 1 + 0.008 * Math.sin(2 * Math.PI * 1.9 * t + voiceIndex * 1.7)
							: 1
				const freq = baseFreq * detune * lfo
				phases[voiceIndex] = (phases[voiceIndex] + freq / rate) % 1
				const p = phases[voiceIndex]
				if (stab === "house") {
					const angle = 2 * Math.PI * p
					sum += Math.sin(angle + 2.1 * Math.exp(-t * 8.5) * Math.sin(angle))
				} else if (stab === "dub") {
					// Warm organ/chord pulse
					sum += (p < 0.35 ? 1 : -1) * 0.55 + Math.sin(2 * Math.PI * p) * 0.45
				} else {
					sum += p * 2 - 1
				}
				voiceIndex++
			}
		}
		sum /= phases.length
		if (stab === "orchestra") {
			low += (random() * 2 - 1 - low) * 0.25
			sum += low * Math.exp(-t * 16) * 1.5
		}
		// Resonant filter envelope for rave, hoover, reese and dub stabs
		if (stab === "rave" || stab === "hoover" || stab === "reese" || stab === "dub") {
			const cutoffHz =
				stab === "reese"
					? 240 + 1100 * (0.5 + 0.5 * Math.sin(2 * Math.PI * 2.2 * t))
					: stab === "dub"
						? 350 + 2800 * Math.exp(-t * 11)
						: 500 + 4800 * Math.exp(-t * 7.5)
			const f = Math.min(0.85, (2 * Math.PI * cutoffHz) / rate)
			const q = stab === "reese" ? 0.55 : 0.45
			const hp = sum - lp - q * bp
			bp += f * hp
			lp += f * bp
			sum = lp
		}
		const decayRate =
			stab === "hoover" ? 1.8 : stab === "reese" ? 1.4 : stab === "dub" ? 8.5 : 5.5
		const envelope =
			Math.min(1, t * 400) *
			Math.exp(-t * decayRate) *
			Math.min(1, (out.length - i) / (rate * 0.02))
		out[i] = Math.tanh(sum * (stab === "reese" ? 3.2 : 2.6)) * envelope * 0.88
	}
	// Built-in dub tape echo for the dub chord stab
	if (stab === "dub") {
		const delaySamples = Math.round(0.215 * rate)
		let echoLp = 0
		for (let i = delaySamples; i < out.length; i++) {
			echoLp += (out[i - delaySamples] - echoLp) * 0.25
			out[i] = Math.tanh(out[i] + echoLp * 0.58)
		}
	}
	return out
}

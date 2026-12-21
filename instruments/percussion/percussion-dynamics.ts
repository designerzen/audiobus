const clamp = (value: number, low = 0, high = 1): number => Math.min(high, Math.max(low, value))
const number = (value: unknown, fallback: number): number =>
	Number.isFinite(Number(value)) ? Number(value) : fallback
const blend = (value: number, amount: number): number => 1 + (value - 1) * amount
const positive = (value: unknown, fallback: number): number =>
	Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback

export interface PercussionDynamicsInput {
	velocity?: number
	dynamicsAmount?: number
	strikeVariation?: number
	strikePosition?: number
	damping?: number
}

export interface PercussionDynamicsResult {
	bodyGain: number
	ringGain: number
	attackGain: number
	wireGain: number
	brightness: number
	pitchAttack: number
	bodyDecay: number
	ringDecay: number
	wireDecay: number
	attackDecay: number
}

export interface PercussionDynamics {
	(options: PercussionDynamicsInput, time: number): PercussionDynamicsResult
	reset(): void
}

/**
 * Per-instrument strike state evaluated at hit time.
 * Tracks residual membrane energy over 180 ms and deterministic strike position
 * variation so consecutive hits and rolls feel organic with zero audio-rate cost.
 */
export function createPercussionDynamics(): PercussionDynamics {
	let lastAt = -Infinity
	let energy = 0
	let seed = 0x13579bdf
	const result: PercussionDynamicsResult = {
		bodyGain: 1,
		ringGain: 1,
		attackGain: 1,
		wireGain: 1,
		brightness: 1,
		pitchAttack: 1,
		bodyDecay: 1,
		ringDecay: 1,
		wireDecay: 1,
		attackDecay: 1
	}
	const reset = (): void => {
		lastAt = -Infinity
		energy = 0
		seed = 0x13579bdf
	}
	const strike = (options: PercussionDynamicsInput, time: number): PercussionDynamicsResult => {
		const velocity = clamp(number(options.velocity, 1))
		const amount = clamp(number(options.dynamicsAmount, 1))
		const elapsed = time - lastAt
		const residual = elapsed >= 0 ? energy * clamp(1 - elapsed / 0.18) : 0
		if (velocity > 0 && elapsed >= 0) {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
		}
		const variation = Number.isFinite(lastAt)
			? (seed / 2147483648 - 1) * clamp(number(options.strikeVariation, 0.12), 0, 0.3)
			: 0
		const position = clamp(number(options.strikePosition, 0.35) + variation)
		const offset = position - 0.35
		const rebound = residual * (1 - velocity * 0.7)
		const damping = clamp(number(options.damping, 0))
		result.bodyGain = blend(1 - offset * 0.18 - rebound * 0.06, amount)
		result.ringGain = blend(1 + offset * 0.7 + residual * 0.035, amount)
		result.attackGain = blend(1 + offset * 0.15 - rebound * 0.1, amount)
		result.wireGain = blend(1 + offset * 0.12 + residual * 0.06, amount)
		result.brightness = blend(1 + offset * 0.14, amount)
		result.pitchAttack = blend(1 + residual * 0.006 + variation * 0.003, amount)
		result.bodyDecay = blend(
			(0.82 + velocity * 0.18) * (1 - damping * 0.8) * (1 - rebound * 0.06),
			amount
		)
		result.ringDecay = blend(
			Math.min(1, (0.72 + velocity * 0.28) * (1 - damping * 0.9) * (1 + offset * 0.18)),
			amount
		)
		result.wireDecay = blend(
			(0.64 + velocity * 0.36) * (1 - damping * 0.72) * (1 - rebound * 0.12),
			amount
		)
		result.attackDecay = blend((0.85 + velocity * 0.15) * (1 - damping * 0.3), amount)
		if (velocity > 0 && elapsed >= 0) {
			energy = Math.min(1, residual + velocity * 0.65)
			lastAt = time
		}
		return result
	}
	strike.reset = reset
	return strike
}

/** Full-strength hits retain the preset's tone; softer hits excite fewer highs. */
export function getVelocityTone(
	velocity: number,
	amount = 0.4,
	velocityToneAmount?: number
): number {
	const v = clamp(Number(velocity) || 0)
	const response =
		velocityToneAmount !== undefined && Number.isFinite(velocityToneAmount)
			? velocityToneAmount
			: amount
	return 1 - (1 - v) * clamp(response)
}

export interface PitchEnvelopeOptions {
	pitchDecay?: number
	pitchStartRatio?: number
	pitchEndRatio?: number
	pitchSighRatio?: number
	pitchSighTime?: number
}

export interface ResolvedPitchEnvelope {
	startRatio: number
	endRatio: number
	endAt: number
	sighRatio: number
	sighTime: number
}

export function resolvePercussionPitchEnvelope(
	options: PitchEnvelopeOptions,
	startAt: number,
	voiceEndAt: number
): ResolvedPitchEnvelope {
	const available = Math.max(0, voiceEndAt - startAt)
	const requestedDecay = positive(options.pitchDecay, available)
	return {
		startRatio: positive(options.pitchStartRatio, 1),
		endRatio: positive(options.pitchEndRatio, 1),
		endAt: startAt + Math.min(available, requestedDecay),
		sighRatio: positive(options.pitchSighRatio, 1),
		sighTime: positive(options.pitchSighTime, 0.012)
	}
}

export interface PitchFrequencies {
	start: number
	end: number
	apex?: number
	sustain?: number
}

export interface PitchScheduleTiming extends ResolvedPitchEnvelope {
	startAt: number
	attack?: number
	decay?: number
}

export function schedulePercussionPitchEnvelope(
	parameter: AudioParam,
	frequencies: PitchFrequencies,
	timing: PitchScheduleTiming
): void {
	const { startRatio, endRatio, startAt, endAt } = timing
	const start = positive(frequencies.start, 1) * startRatio
	const end = positive(frequencies.end, 1) * endRatio
	parameter.setValueAtTime(start, startAt)

	const duration = Math.max(0, endAt - startAt)
	if (duration === 0) {
		parameter.setValueAtTime(end, startAt)
		return
	}

	if (timing.sighRatio > 1) {
		const knee = Math.min(endAt, startAt + Math.max(0.001, timing.sighTime))
		parameter.exponentialRampToValueAtTime(end * timing.sighRatio, knee)
		parameter.exponentialRampToValueAtTime(end, endAt)
		return
	}

	const hasApex = Number.isFinite(frequencies.apex) && (frequencies.apex as number) > 0
	const hasSustain = Number.isFinite(frequencies.sustain) && (frequencies.sustain as number) > 0
	if (!hasApex && !hasSustain) {
		parameter.exponentialRampToValueAtTime(end, endAt)
		return
	}

	const attack = Math.max(0, Number(timing.attack) || 0)
	const decay = Math.max(0, Number(timing.decay) || 0)
	const naturalStages = attack + decay
	const stageScale = naturalStages > 0 ? Math.min(1, (duration * 0.65) / naturalStages) : 0
	let cursor = startAt
	if (hasApex && attack > 0) {
		cursor += attack * stageScale
		parameter.exponentialRampToValueAtTime(
			positive(frequencies.apex, start) * startRatio,
			cursor
		)
	}
	if (hasSustain && decay > 0) {
		cursor += decay * stageScale
		parameter.exponentialRampToValueAtTime(
			positive(frequencies.sustain, end) * endRatio,
			cursor
		)
	}
	parameter.exponentialRampToValueAtTime(end, endAt)
}

/** Shared soft-clipping curve used by the parallel snare saturation path. */
export function createSnareSaturationCurve(size = 4096): Float32Array<ArrayBuffer> {
	const curve = new Float32Array(size)
	const normalizer = Math.tanh(2.2)
	for (let index = 0; index < size; index++) {
		const input = (index * 2) / (size - 1) - 1
		curve[index] = Math.tanh(input * 2.2) / normalizer
	}
	return curve
}
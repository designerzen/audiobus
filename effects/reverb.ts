import { fillNoise, type NoiseColor } from "../synthesis/noise.ts"

export interface CustomImpulseOptions {
	duration?: number
	gain?: number
	attack?: number
	decay?: number
	sustain?: number
	release?: number
	normalize?: boolean
	reverse?: boolean
	noise?: NoiseColor
}

const DEFAULT_CUSTOM_IMPULSE_OPTIONS: Required<CustomImpulseOptions> = {
	duration: 4,
	gain: 0.4,
	attack: 0.001,
	decay: 0.1,
	sustain: 1,
	release: 1,
	normalize: true,
	reverse: false,
	noise: "white"
}

const easeInExpo = (t: number) => (t <= 0 ? 0 : Math.pow(2, 10 * t - 10))
const easeOutSine = (t: number) => Math.sin((t * Math.PI) / 2)

/**
 * Create a reverb impulse response buffer
 */
export const createReverbImpulseResponse = (
	audioContext: BaseAudioContext,
	duration: number,
	decay: number,
	reverse = false
): AudioBuffer => {
	const rate = audioContext.sampleRate
	const length = Math.max(1, Math.round(rate * duration))
	const impulse = audioContext.createBuffer(2, length, rate)
	const left = impulse.getChannelData(0)
	const right = impulse.getChannelData(1)
	const safeDecay = !decay || Number.isNaN(decay) ? 2 : decay

	for (let i = 0; i < length; i++) {
		const n = reverse ? length - i : i
		const level = Math.pow(1 - n / length, safeDecay)
		left[i] = (Math.random() * 2 - 1) * level
		right[i] = (Math.random() * 2 - 1) * level
	}
	return impulse
}

/**
 * Custom reverb impulse response with ADSR-shaped white, pink or brown noise.
 */
export const generateCustomImpulseResponse = (
	audioContext: BaseAudioContext,
	options: CustomImpulseOptions = {}
): AudioBuffer => {
	const merged = { ...DEFAULT_CUSTOM_IMPULSE_OPTIONS, ...options }
	const maxRelease = Math.max(0, 1 - merged.attack - merged.decay)
	const releaseRatio = Math.min(maxRelease, merged.release)
	const sampleRate = audioContext.sampleRate
	const length = Math.max(1, Math.round(sampleRate * merged.duration))
	const impulse = audioContext.createBuffer(2, length, sampleRate)
	const impulseL = impulse.getChannelData(0)
	const impulseR = impulse.getChannelData(1)

	const attackSamples = merged.attack * length
	const decaySamples = merged.decay * length
	const releaseSamples = releaseRatio * length
	const sustainSamples = Math.max(0, length - attackSamples - decaySamples - releaseSamples)
	const releaseStart = attackSamples + decaySamples + sustainSamples

	const leftNoise = new Float32Array(length)
	const rightNoise = new Float32Array(length)
	fillNoise(leftNoise, merged.noise)
	fillNoise(rightNoise, merged.noise)

	for (let i = 0; i < length; i++) {
		const index = merged.reverse ? length - 1 - i : i
		let curve = merged.sustain
		if (attackSamples > 0 && index < attackSamples) {
			curve = easeInExpo(index / attackSamples)
		} else if (decaySamples > 0 && index < attackSamples + decaySamples) {
			const decayProgress = (index - attackSamples) / decaySamples
			curve = easeOutSine(1 - decayProgress) * (1 - merged.sustain) + merged.sustain
		} else if (releaseSamples > 0 && index >= releaseStart) {
			const releaseProgress = Math.min(1, (index - releaseStart) / releaseSamples)
			curve = (1 - releaseProgress) * merged.sustain
		}
		const potential = curve * merged.gain
		impulseL[i] = leftNoise[i] * potential
		impulseR[i] = rightNoise[i] * potential
	}
	return impulse
}
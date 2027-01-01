/**
 * Log constant-Q features for the BTC chord model.
 *
 * Matches librosa.cqt(y, sr=22050, hop_length=2048, n_bins=144, bins_per_octave=24, fmin=C1)
 * followed by log(|x| + 1e-6), which the model was trained on. Every bin lies below 2.1 kHz, so
 * the transform runs directly in the time domain on audio reduced to 11025 Hz.
 */
import { ANALYSIS_SAMPLE_RATE } from "./essentia-features.ts"

export const CHORD_FEATURE_BINS = 144
/** Seconds between feature frames: 2048 samples at 22050 Hz. */
export const CHORD_FRAME_SECONDS = 2048 / 22050

const DECIMATION = 4
const SAMPLE_RATE = ANALYSIS_SAMPLE_RATE / DECIMATION
const MODEL_SAMPLE_RATE = 22050
const HOP = 1024
const BINS_PER_OCTAVE = 24
const LOWEST_FREQUENCY = 440 * 2 ** (-45 / 12)
/** Half the taps of the anti-alias filter. */
const FILTER_REACH = 48
const FILTER_CUTOFF = 4500

/** Low-pass filter and keep every fourth sample. */
function decimate(samples: Float32Array): Float32Array {
	const taps = new Float64Array(FILTER_REACH * 2 + 1)
	let sum = 0
	for (let i = 0; i < taps.length; i++) {
		const offset = i - FILTER_REACH
		const phase = (2 * FILTER_CUTOFF * offset) / ANALYSIS_SAMPLE_RATE
		const sinc = offset === 0 ? 1 : Math.sin(Math.PI * phase) / (Math.PI * phase)
		taps[i] = sinc * (0.5 + 0.5 * Math.cos((Math.PI * offset) / (FILTER_REACH + 1)))
		sum += taps[i]
	}
	const result = new Float32Array(Math.ceil(samples.length / DECIMATION))
	for (let i = 0; i < result.length; i++) {
		const start = i * DECIMATION - FILTER_REACH
		const last = Math.min(taps.length, samples.length - start)
		let value = 0
		for (let tap = Math.max(0, -start); tap < last; tap++) {
			value += samples[start + tap] * taps[tap]
		}
		result[i] = value / sum
	}
	return result
}

interface Kernel {
	/** Position of the first sample relative to the frame centre. */
	offset: number
	real: Float32Array
	imaginary: Float32Array
}

let kernels: Kernel[] | undefined

function createKernels(): Kernel[] {
	const ratio = 2 ** (2 / BINS_PER_OCTAVE)
	const quality = (ratio + 1) / (ratio - 1)
	return Array.from({ length: CHORD_FEATURE_BINS }, (_, bin) => {
		const frequency = LOWEST_FREQUENCY * 2 ** (bin / BINS_PER_OCTAVE)
		const span = (quality * SAMPLE_RATE) / frequency
		const offset = Math.floor(-span / 2)
		const length = Math.floor(span / 2) - offset
		const real = new Float32Array(length)
		const imaginary = new Float32Array(length)
		let sum = 0
		for (let i = 0; i < length; i++) {
			sum += 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / length)
		}
		// librosa scales each unit-area filter by the root of its length at the model's rate
		const scale = Math.sqrt((quality * MODEL_SAMPLE_RATE) / frequency) / sum
		for (let i = 0; i < length; i++) {
			const window = (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / length)) * scale
			const phase = (2 * Math.PI * frequency * (i + offset)) / SAMPLE_RATE
			real[i] = window * Math.cos(phase)
			imaginary[i] = window * Math.sin(phase)
		}
		return { offset, real, imaginary }
	})
}

/** Row-major frames × CHORD_FEATURE_BINS from mono audio at ANALYSIS_SAMPLE_RATE. */
export function chordFeatures(mono: Float32Array): Float32Array {
	const samples = decimate(mono)
	const frames = 1 + Math.floor(samples.length / HOP)
	const features = new Float32Array(frames * CHORD_FEATURE_BINS)
	kernels ??= createKernels()
	for (let bin = 0; bin < CHORD_FEATURE_BINS; bin++) {
		const { offset, real, imaginary } = kernels[bin]
		for (let frame = 0; frame < frames; frame++) {
			const start = frame * HOP + offset
			const last = Math.min(real.length, samples.length - start)
			let x = 0
			let y = 0
			for (let i = Math.max(0, -start); i < last; i++) {
				const sample = samples[start + i]
				x += sample * real[i]
				y += sample * imaginary[i]
			}
			features[frame * CHORD_FEATURE_BINS + bin] = Math.log(Math.hypot(x, y) + 1e-6)
		}
	}
	return features
}
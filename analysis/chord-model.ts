/**
 * Forward pass of the BTC chord recognition transformer from ChordMini (MIT licensed).
 *
 * https://github.com/ptnghia-j/ChordMini, checkpoint btc_model_best.pth
 * "Enhancing Automatic Chord Recognition via Pseudo-Labeling and Knowledge Distillation",
 * N. Phan, R. Jin, G. Liu and X. Dong, 2026, arXiv:2602.19778
 *
 * chord-model.bin holds every float32 value (feature mean and deviation, then row scales, biases
 * and norms in layer order), followed by every weight as int8 scaled per output row.
 */
import { CHORD_FEATURE_BINS } from "./chord-features.ts"

export const CHORD_CLASSES = 170

const FRAMES = 108
const WIDTH = 128
const LAYERS = 8
const HEADS = 4
const HEAD_WIDTH = WIDTH / HEADS
const KERNEL = 3
const FLOAT_COUNT = 27350
const WEIGHT_COUNT = 2923776

interface Dense {
	weights: Float32Array
	bias?: Float32Array
}
interface Norm {
	gamma: Float32Array
	beta: Float32Array
}
interface AttentionBlock {
	attentionNorm: Norm
	feedForwardNorm: Norm
	query: Dense
	key: Dense
	value: Dense
	output: Dense
	convolutions: [Dense, Dense]
}

export interface ChordModel {
	/** Most likely class for each frame of row-major frames × CHORD_FEATURE_BINS features. */
	classify(features: Float32Array): Uint8Array
}

/** out[t] = weights · input[t] + bias, for inputs × outputs weights held one row per output. */
function dense(input: Float32Array, { weights, bias }: Dense, inputs: number, outputs: number) {
	const frames = input.length / inputs
	const result = new Float32Array(frames * outputs)
	for (let frame = 0; frame < frames; frame++) {
		for (let output = 0; output < outputs; output++) {
			const row = output * inputs
			const column = frame * inputs
			// Every layer's input count divides by four; separate sums let the engine overlap them
			let a = bias ? bias[output] : 0
			let b = 0
			let c = 0
			let d = 0
			for (let i = 0; i < inputs; i += 4) {
				a += weights[row + i] * input[column + i]
				b += weights[row + i + 1] * input[column + i + 1]
				c += weights[row + i + 2] * input[column + i + 2]
				d += weights[row + i + 3] * input[column + i + 3]
			}
			result[frame * outputs + output] = a + b + c + d
		}
	}
	return result
}

/** Three-frame convolution, zero-padded at both ends, followed by a ReLU. */
function convolve(input: Float32Array, layer: Dense): Float32Array {
	// Conv1d weights are output × input × kernel, so gather each frame's neighbours in that order
	const gathered = new Float32Array(FRAMES * WIDTH * KERNEL)
	for (let frame = 0; frame < FRAMES; frame++) {
		for (let k = 0; k < KERNEL; k++) {
			const source = frame + k - 1
			if (source < 0 || source >= FRAMES) {
				continue
			}
			for (let i = 0; i < WIDTH; i++) {
				gathered[(frame * WIDTH + i) * KERNEL + k] = input[source * WIDTH + i]
			}
		}
	}
	const result = dense(gathered, layer, WIDTH * KERNEL, WIDTH)
	for (let i = 0; i < result.length; i++) {
		if (result[i] < 0) {
			result[i] = 0
		}
	}
	return result
}

function normalise(input: Float32Array, { gamma, beta }: Norm): Float32Array {
	const result = new Float32Array(input.length)
	for (let start = 0; start < input.length; start += WIDTH) {
		let mean = 0
		for (let i = 0; i < WIDTH; i++) {
			mean += input[start + i] / WIDTH
		}
		let variance = 0
		for (let i = 0; i < WIDTH; i++) {
			variance += (input[start + i] - mean) ** 2 / (WIDTH - 1)
		}
		const deviation = Math.sqrt(variance) + 1e-6
		for (let i = 0; i < WIDTH; i++) {
			result[start + i] = (gamma[i] * (input[start + i] - mean)) / deviation + beta[i]
		}
	}
	return result
}

/** Self-attention over earlier frames, or over later ones when backward. */
function attend(input: Float32Array, block: AttentionBlock, backward: boolean): Float32Array {
	const queries = dense(input, block.query, WIDTH, WIDTH)
	const keys = dense(input, block.key, WIDTH, WIDTH)
	const values = dense(input, block.value, WIDTH, WIDTH)
	const context = new Float32Array(FRAMES * WIDTH)
	const scores = new Float32Array(FRAMES)
	for (let head = 0; head < WIDTH; head += HEAD_WIDTH) {
		for (let frame = 0; frame < FRAMES; frame++) {
			const first = backward ? frame : 0
			const last = backward ? FRAMES : frame + 1
			const query = frame * WIDTH + head
			let highest = -Infinity
			for (let other = first; other < last; other++) {
				const key = other * WIDTH + head
				let score = 0
				for (let i = 0; i < HEAD_WIDTH; i++) {
					score += queries[query + i] * keys[key + i]
				}
				scores[other] = score / Math.sqrt(HEAD_WIDTH)
				highest = Math.max(highest, scores[other])
			}
			let total = 0
			for (let other = first; other < last; other++) {
				scores[other] = Math.exp(scores[other] - highest)
				total += scores[other]
			}
			for (let other = first; other < last; other++) {
				const weight = scores[other] / total
				const value = other * WIDTH + head
				for (let i = 0; i < HEAD_WIDTH; i++) {
					context[query + i] += weight * values[value + i]
				}
			}
		}
	}
	return dense(context, block.output, WIDTH, WIDTH)
}

function add(target: Float32Array, other: Float32Array): Float32Array {
	for (let i = 0; i < target.length; i++) {
		target[i] += other[i]
	}
	return target
}

function runBlock(input: Float32Array, block: AttentionBlock, backward: boolean): Float32Array {
	const attended = add(attend(normalise(input, block.attentionNorm), block, backward), input)
	let forward = normalise(attended, block.feedForwardNorm)
	for (const layer of block.convolutions) {
		forward = convolve(forward, layer)
	}
	return add(forward, attended)
}

function createTimingSignal(): Float32Array {
	const signal = new Float32Array(FRAMES * WIDTH)
	const half = WIDTH / 2
	for (let frame = 0; frame < FRAMES; frame++) {
		for (let i = 0; i < half; i++) {
			const phase = frame * 10000 ** (-i / (half - 1))
			signal[frame * WIDTH + i] = Math.sin(phase)
			signal[frame * WIDTH + half + i] = Math.cos(phase)
		}
	}
	return signal
}

export function loadChordModel(data: ArrayBuffer): ChordModel {
	if (data.byteLength !== FLOAT_COUNT * 4 + WEIGHT_COUNT) {
		throw new Error("The chord model file is damaged")
	}
	const floats = new Float32Array(data, 0, FLOAT_COUNT)
	const quantised = new Int8Array(data, FLOAT_COUNT * 4)
	let floatCursor = 0
	let weightCursor = 0
	const vector = (length: number) => floats.subarray(floatCursor, (floatCursor += length))
	const matrix = (inputs: number, outputs: number): Dense => {
		const scales = vector(outputs)
		const weights = new Float32Array(inputs * outputs)
		for (let i = 0; i < weights.length; i++) {
			weights[i] = quantised[weightCursor++] * scales[Math.floor(i / inputs)]
		}
		return { weights }
	}
	const biased = (inputs: number, outputs: number): Dense => ({
		...matrix(inputs, outputs),
		bias: vector(outputs)
	})
	const norm = (): Norm => ({ gamma: vector(WIDTH), beta: vector(WIDTH) })
	const block = (): AttentionBlock => ({
		attentionNorm: norm(),
		feedForwardNorm: norm(),
		query: matrix(WIDTH, WIDTH),
		key: matrix(WIDTH, WIDTH),
		value: matrix(WIDTH, WIDTH),
		output: matrix(WIDTH, WIDTH),
		convolutions: [biased(WIDTH * KERNEL, WIDTH), biased(WIDTH * KERNEL, WIDTH)]
	})
	const [mean, deviation] = vector(2)
	const embedding = matrix(CHORD_FEATURE_BINS, WIDTH)
	const layers = Array.from({ length: LAYERS }, () => ({
		forward: block(),
		backward: block(),
		join: biased(WIDTH * 2, WIDTH)
	}))
	const finalNorm = norm()
	const projection = biased(WIDTH, CHORD_CLASSES)
	const timing = createTimingSignal()

	const logits = (window: Float32Array): Float32Array => {
		let state = add(dense(window, embedding, CHORD_FEATURE_BINS, WIDTH), timing)
		for (const layer of layers) {
			const forward = runBlock(state, layer.forward, false)
			const backward = runBlock(state, layer.backward, true)
			const both = new Float32Array(FRAMES * WIDTH * 2)
			for (let frame = 0; frame < FRAMES; frame++) {
				const start = frame * WIDTH
				both.set(forward.subarray(start, start + WIDTH), start * 2)
				both.set(backward.subarray(start, start + WIDTH), start * 2 + WIDTH)
			}
			state = dense(both, layer.join, WIDTH * 2, WIDTH)
		}
		return dense(normalise(state, finalNorm), projection, WIDTH, CHORD_CLASSES)
	}

	return {
		classify(features) {
			const frames = Math.floor(features.length / CHORD_FEATURE_BINS)
			const classes = new Uint8Array(frames)
			for (let start = 0; start < frames; start += FRAMES) {
				// Like the reference, a short last window is filled with zeros before scaling
				const window = new Float32Array(FRAMES * CHORD_FEATURE_BINS)
				window.set(
					features.subarray(
						start * CHORD_FEATURE_BINS,
						Math.min(frames, start + FRAMES) * CHORD_FEATURE_BINS
					)
				)
				for (let i = 0; i < window.length; i++) {
					window[i] = (window[i] - mean) / deviation
				}
				const scores = logits(window)
				for (let frame = 0; frame < FRAMES && start + frame < frames; frame++) {
					let best = 0
					for (let i = 1; i < CHORD_CLASSES; i++) {
						if (
							scores[frame * CHORD_CLASSES + i] > scores[frame * CHORD_CLASSES + best]
						) {
							best = i
						}
					}
					classes[start + frame] = best
				}
			}
			return classes
		}
	}
}
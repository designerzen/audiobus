import { createReverbImpulseResponse } from "./reverb"

/** Time constant for expression changes, short enough to follow a per-frame control. */
const SMOOTHING = 0.025

export interface ExpressionDepths {
	filter: number
	compression: number
	echo: number
	reverb: number
}

export interface ExpressionStage {
	input: GainNode
	output: GainNode
	/** Moves every stage to its position for amount (0..1), each scaled by its own depth. */
	update(amount: number, depths: ExpressionDepths, immediate: boolean): void
}

const MASK_FILTER = 1
const MASK_COMPRESSION = 2
const MASK_ECHO = 4
const MASK_REVERB = 8

/**
 * Low-pass, compressor, echo and reverb that all deepen together as amount rises.
 * Stages whose depth is 0 are lazily bypassed out of the graph so unused convolvers
 * and compressors do not consume CPU.
 */
export const createExpressionStage = (
	context: BaseAudioContext,
	node: <T extends AudioNode>(created: T) => T
): ExpressionStage => {
	const input = node(context.createGain())
	const output = node(context.createGain())
	const open = Math.min(20000, context.sampleRate / 2)
	const closed = Math.min(300, open)

	let filter: BiquadFilterNode | null = null
	let compressor: DynamicsCompressorNode | null = null
	let delay: DelayNode | null = null
	let feedback: GainNode | null = null
	let echo: GainNode | null = null
	let echoMix: GainNode | null = null
	let reverb: ConvolverNode | null = null
	let reverbWet: GainNode | null = null
	let reverbMix: GainNode | null = null

	let wiredMask = -1

	const ensureFilter = () => {
		if (!filter) {
			filter = node(context.createBiquadFilter())
			filter.Q.value = 0.7
			filter.frequency.value = open
		}
		return filter
	}

	const ensureCompressor = () => {
		if (!compressor) {
			compressor = node(context.createDynamicsCompressor())
			compressor.threshold.value = -6
			compressor.ratio.value = 1
		}
		return compressor
	}

	const ensureEcho = () => {
		if (!delay) {
			delay = node(context.createDelay(1))
			feedback = node(context.createGain())
			echo = node(context.createGain())
			echoMix = node(context.createGain())
			delay.delayTime.value = 0.25
			feedback.gain.value = 0
			echo.gain.value = 0
			delay.connect(feedback).connect(delay)
			delay.connect(echo).connect(echoMix)
		}
		return { delay: delay!, feedback: feedback!, echo: echo!, echoMix: echoMix! }
	}

	const ensureReverb = () => {
		if (!reverb) {
			reverb = node(context.createConvolver())
			reverbWet = node(context.createGain())
			reverbMix = node(context.createGain())
			reverb.buffer = createReverbImpulseResponse(context, 1.5, 3)
			reverbWet.gain.value = 0
			reverb.connect(reverbWet).connect(reverbMix)
		}
		return { reverb: reverb!, reverbWet: reverbWet!, reverbMix: reverbMix! }
	}

	const safeDisconnect = (target: AudioNode | null) => {
		if (!target) {
			return
		}
		try {
			target.disconnect()
		} catch {
			// Already disconnected
		}
	}

	const rewire = (mask: number) => {
		if (mask === wiredMask) {
			return
		}
		wiredMask = mask
		safeDisconnect(input)
		safeDisconnect(filter)
		safeDisconnect(compressor)
		safeDisconnect(echoMix)
		safeDisconnect(reverbMix)

		let tail: AudioNode = input
		if (mask & MASK_FILTER) {
			const stage = ensureFilter()
			tail.connect(stage)
			tail = stage
		}
		if (mask & MASK_COMPRESSION) {
			const stage = ensureCompressor()
			tail.connect(stage)
			tail = stage
		}
		if (mask & MASK_ECHO) {
			const stage = ensureEcho()
			tail.connect(stage.echoMix)
			tail.connect(stage.delay)
			tail = stage.echoMix
		}
		if (mask & MASK_REVERB) {
			const stage = ensureReverb()
			tail.connect(stage.reverbMix)
			tail.connect(stage.reverb)
			tail = stage.reverbMix
		}
		tail.connect(output)
	}

	// Start transparent with direct pass-through
	rewire(0)

	const set = (param: AudioParam, value: number, immediate: boolean) => {
		if (immediate) {
			param.value = value
		} else {
			param.setTargetAtTime(value, context.currentTime, SMOOTHING)
		}
	}
	return {
		input,
		output,
		update(amount, depths, immediate) {
			const mask =
				(depths.filter > 0 ? MASK_FILTER : 0) |
				(depths.compression > 0 ? MASK_COMPRESSION : 0) |
				(depths.echo > 0 ? MASK_ECHO : 0) |
				(depths.reverb > 0 ? MASK_REVERB : 0)
			rewire(mask)
			if (mask & MASK_FILTER) {
				set(
					ensureFilter().frequency,
					open * (closed / open) ** (amount * depths.filter),
					immediate
				)
			}
			if (mask & MASK_COMPRESSION) {
				const compressed = amount * depths.compression
				const comp = ensureCompressor()
				set(comp.threshold, -6 - compressed * 42, immediate)
				set(comp.ratio, 1 + compressed * 11, immediate)
			}
			if (mask & MASK_ECHO) {
				const echoed = amount * depths.echo
				const stage = ensureEcho()
				set(stage.echo.gain, echoed * 0.5, immediate)
				set(stage.feedback.gain, echoed * 0.45, immediate)
			}
			if (mask & MASK_REVERB) {
				const stage = ensureReverb()
				set(stage.reverbWet.gain, amount * depths.reverb * 0.6, immediate)
			}
		}
	}
}
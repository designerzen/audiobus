export interface PlayTrackOptions {
	loop?: boolean
	playbackRate?: number
	detune?: number
	triggerAt?: number
}

/**
 * Play an AudioBuffer through a destination node with optional scheduled start time and completion callback.
 */
export const playTrack = (
	context: BaseAudioContext,
	audioBuffer: AudioBuffer,
	offset = 0,
	destination: AudioNode = context.destination,
	options: PlayTrackOptions = { loop: false },
	onComplete: (source: AudioBufferSourceNode | null) => void = () => {}
): AudioBufferSourceNode => {
	const trackSource = context.createBufferSource()
	trackSource.buffer = audioBuffer
	trackSource.loop = Boolean(options.loop)
	if (options.playbackRate) {
		trackSource.playbackRate.value = options.playbackRate
	}
	if (typeof options.detune === "number" && Number.isFinite(options.detune)) {
		trackSource.detune.value = options.detune
	}

	trackSource.connect(destination)
	trackSource.onended = () => {
		try {
			trackSource.disconnect()
		} catch {
			// Ignore already-disconnected nodes
		}
		onComplete(trackSource)
	}

	if ("resume" in context && context.state === "suspended") {
		void (context as AudioContext).resume()
	}

	if (offset === 0) {
		const when =
			typeof options.triggerAt === "number" && Number.isFinite(options.triggerAt)
				? Math.max(context.currentTime, options.triggerAt)
				: 0
		trackSource.start(when)
	} else {
		trackSource.start(0, Math.max(0, context.currentTime - offset))
	}
	return trackSource
}

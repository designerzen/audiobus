interface AnalyserBufferCache {
	frequency: Map<number, Uint8Array<ArrayBuffer>>
	time: Map<number, Uint8Array<ArrayBuffer>>
	frame: VisualiserAudioFrame
}

export interface VisualiserAudioMode {
	frequency?: boolean
	time?: boolean
	fftSize?: number
}

export interface VisualiserAudioFrame {
	frequency: Uint8Array<ArrayBuffer> | null
	time: Uint8Array<ArrayBuffer> | null
	length: number
}

const analyserBuffers = new WeakMap<AnalyserNode, AnalyserBufferCache>()

const getAnalyserCache = (analyser: AnalyserNode): AnalyserBufferCache => {
	let cache = analyserBuffers.get(analyser)
	if (!cache) {
		cache = {
			frequency: new Map(),
			time: new Map(),
			frame: { frequency: null, time: null, length: 0 }
		}
		analyserBuffers.set(analyser, cache)
	}
	return cache
}

const getCachedBuffer = (
	analyser: AnalyserNode,
	domain: "frequency" | "time",
	size: number
): Uint8Array<ArrayBuffer> => {
	const cache = getAnalyserCache(analyser)
	let buffer = cache[domain].get(size)
	if (!buffer) {
		buffer = new Uint8Array(size)
		cache[domain].set(size, buffer)
	}
	return buffer
}

/**
 * Loudness of whatever the analyser hears right now, normalised to 0..1.
 * Reads at the analyser's current fftSize so callers do not disturb visualisers.
 */
export const sampleAmplitude = (analyser?: AnalyserNode | null): number => {
	if (!analyser) {
		return 0
	}
	const samples = getCachedBuffer(analyser, "time", analyser.fftSize)
	analyser.getByteTimeDomainData(samples)
	let sum = 0
	for (let index = 0; index < samples.length; ++index) {
		const value = (samples[index] - 128) / 128
		sum += value * value
	}
	return Math.min(1, Math.sqrt(sum / samples.length) * 3)
}

/**
 * Conditionally sample frequency and/or time-domain byte buffers for a visualiser mode.
 * Borrowed frame buffers are reused per analyser and fftSize to avoid per-frame allocations.
 */
export const sampleVisualiserAudio = (
	analyser: AnalyserNode,
	mode: VisualiserAudioMode,
	recording = false
): VisualiserAudioFrame => {
	const cache = getAnalyserCache(analyser)
	const readFrequency = Boolean(mode.frequency || recording)
	const fftSize = mode.fftSize
	if (readFrequency) {
		if (fftSize && analyser.fftSize !== fftSize) {
			analyser.fftSize = fftSize
		}
		const frequency = getCachedBuffer(analyser, "frequency", analyser.frequencyBinCount)
		analyser.getByteFrequencyData(frequency)
		cache.frame.frequency = frequency
		cache.frame.length = frequency.length
	} else {
		cache.frame.frequency = null
		cache.frame.length = 0
	}
	if (mode.time) {
		if (fftSize && analyser.fftSize !== fftSize) {
			analyser.fftSize = fftSize
		}
		const time = getCachedBuffer(analyser, "time", analyser.fftSize)
		analyser.getByteTimeDomainData(time)
		cache.frame.time = time
	} else {
		cache.frame.time = null
	}
	return cache.frame
}

/** Silent audio analysis shared by renderers and UI adapters; owns only its source taps. */
export class AudioAnalysis {
	readonly analyser: AnalyserNode
	private sources = new Set<AudioNode>()
	private frequency = new Uint8Array(0)
	private waveform = new Uint8Array(0)
	constructor(context: BaseAudioContext, fftSize = 1024, smoothing = 0.85) {
		this.analyser = context.createAnalyser()
		this.analyser.smoothingTimeConstant = smoothing
		this.setFidelity(fftSize)
	}
	setFidelity(fftSize: number) {
		this.analyser.fftSize = fftSize
		this.frequency = new Uint8Array(this.analyser.frequencyBinCount)
		this.waveform = new Uint8Array(this.analyser.fftSize)
	}
	observe(source: AudioNode) {
		if (!this.sources.has(source)) {
			source.connect(this.analyser)
			this.sources.add(source)
		}
	}
	read(domain: "frequency" | "time", target?: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
		const data = target ?? (domain === "time" ? this.waveform : this.frequency)
		if (domain === "time") {
			this.analyser.getByteTimeDomainData(data)
		} else {
			this.analyser.getByteFrequencyData(data)
		}
		return data
	}
	sampleAmplitude(): number {
		return sampleAmplitude(this.analyser)
	}
	sampleMode(mode: VisualiserAudioMode, recording = false): VisualiserAudioFrame {
		return sampleVisualiserAudio(this.analyser, mode, recording)
	}
	dispose() {
		for (const source of this.sources) {
			try {
				source.disconnect(this.analyser)
			} catch {
				/* Already disconnected by its owner. */
			}
		}
		this.sources.clear()
		this.analyser.disconnect()
	}
}
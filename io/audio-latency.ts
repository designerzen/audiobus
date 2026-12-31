// The audioLatency option trades delay for stability. A larger output buffer
// gives the audio thread more slack when camera, tracking and visuals compete
// for CPU, at the cost of a slightly later sound.
export const AUDIO_LATENCY_NAMES = ["interactive", "balanced", "playback"] as const
export type AudioLatencyName = (typeof AUDIO_LATENCY_NAMES)[number]

export const DEFAULT_AUDIO_LATENCY: AudioLatencyName = "playback"
// 'stable' asks for more headroom than 'playback' on slow machines
export const AUDIO_LATENCY_STABLE_SECONDS = 0.1

/**
 * Turn an audioLatency setting into an AudioContext latencyHint.
 */
export const resolveAudioLatencyHint = (value: unknown): AudioContextLatencyCategory | number => {
	if (
		typeof value === "string" &&
		(AUDIO_LATENCY_NAMES as readonly string[]).includes(value)
	) {
		return value as AudioContextLatencyCategory
	}
	if (value === "stable") {
		return AUDIO_LATENCY_STABLE_SECONDS
	}
	const seconds = typeof value === "number" || typeof value === "string" ? Number(value) : NaN
	if (value !== "" && Number.isFinite(seconds) && seconds > 0) {
		return Math.min(0.5, Math.max(0.005, seconds))
	}
	return DEFAULT_AUDIO_LATENCY
}

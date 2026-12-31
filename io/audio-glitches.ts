// Audio underruns ("glitches") reported by the browser. Chromium ships
// AudioContext.playbackStats (underrunEvents, durations in seconds); some builds
// used the earlier WICG fallbackFrames* names. Elsewhere this reports nothing.
const QUIET_PERIOD = 5000

export interface AudioGlitchStats {
	events: number
	durationMs: number
}

export interface AudioGlitchMonitorOptions {
	now?: () => number
	quietPeriod?: number
}

export interface AudioGlitchMonitor {
	readonly supported: boolean
	update(): boolean
	readonly strained: boolean
	readonly underruns: number
}

interface AudioContextWithStats extends BaseAudioContext {
	playoutStats?: {
		fallbackFramesEvents?: number
		fallbackFramesDuration?: number
	}
	playbackStats?: {
		underrunEvents?: number
		underrunDuration?: number
		fallbackFramesEvents?: number
		fallbackFramesDuration?: number
	}
}

/**
 * Read cumulative underrun events and duration (ms) from an AudioContext.
 */
export const readAudioGlitches = (
	context: AudioContextWithStats | null | undefined
): AudioGlitchStats | null => {
	const playout = context?.playoutStats
	if (playout && Number.isFinite(playout.fallbackFramesEvents)) {
		return {
			events: playout.fallbackFramesEvents!,
			durationMs: playout.fallbackFramesDuration ?? 0
		}
	}
	const playback = context?.playbackStats
	if (playback && Number.isFinite(playback.underrunEvents)) {
		return {
			events: playback.underrunEvents!,
			durationMs: (playback.underrunDuration ?? 0) * 1000
		}
	}
	if (playback && Number.isFinite(playback.fallbackFramesEvents)) {
		return {
			events: playback.fallbackFramesEvents!,
			durationMs: (playback.fallbackFramesDuration ?? 0) * 1000
		}
	}
	return null
}

/**
 * Count new underruns. The context counts as strained from an underrun
 * until a quiet period passes without another.
 */
export const createAudioGlitchMonitor = (
	context: AudioContextWithStats | null | undefined,
	{ now = () => performance.now(), quietPeriod = QUIET_PERIOD }: AudioGlitchMonitorOptions = {}
): AudioGlitchMonitor => {
	const start = readAudioGlitches(context)
	let previous = start?.events ?? 0
	let lastGlitchAt = -Infinity
	let total = 0
	return {
		supported: Boolean(start),
		update() {
			const stats = readAudioGlitches(context)
			if (!stats) {
				return false
			}
			if (stats.events > previous) {
				total += stats.events - previous
				lastGlitchAt = now()
			}
			previous = stats.events
			return this.strained
		},
		get strained() {
			return now() - lastGlitchAt < quietPeriod
		},
		get underruns() {
			return total
		}
	}
}

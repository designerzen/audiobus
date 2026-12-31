// How long after our last pulse one could still be on its way back
const ECHO_WINDOW_MS = 300
// How much the delay of a returning pulse can vary, Bluetooth being the worst
const MAX_ECHO_DELAY_MS = 50
const COMPARED_PULSES = 24
const COMPARISON_LIFETIME_MS = 30000
const REMEMBERED_PULSES = 128

interface SourceState {
	isIndependent: boolean
	received: number
	lead: number
	comparedLead: number | null
	comparedAt: number
	drift: number
}

export interface MidiClockEchoDetector {
	wasSendingAt(at: number): boolean
	forget(source: unknown): void
	reset(): void
	recordSent(at: number): void
	trust(source: unknown): void
	markEcho(source: unknown): void
	isEcho(source: unknown, at: number): boolean
}

/**
 * Distinguishes our own MIDI clock returning via MIDI thru or a virtual cable
 * from an independent external clock, even across different ports.
 */
export const createMIDIClockEchoDetector = (): MidiClockEchoDetector => {
	let sent: number[] = []
	let sentCount = 0
	const sources = new Map<unknown, SourceState>()
	const echoes = new Set<unknown>()

	const getLastSentAt = () => (sent.length ? sent[sent.length - 1] : -Infinity)
	const wasSendingAt = (at: number) => at - getLastSentAt() <= ECHO_WINDOW_MS

	const countSentBy = (at: number) => {
		let later = 0
		while (later < sent.length && sent[sent.length - 1 - later] > at) {
			later++
		}
		return sentCount - later
	}

	const getTolerance = () => {
		const period = (getLastSentAt() - sent[0]) / Math.max(1, sent.length - 1)
		return 2 + Math.ceil(MAX_ECHO_DELAY_MS / Math.max(8, period))
	}

	const forget = (source: unknown) => {
		sources.delete(source)
		echoes.delete(source)
	}

	return {
		wasSendingAt,
		forget,
		reset() {
			sent = []
			sources.clear()
			echoes.clear()
		},
		recordSent(at: number) {
			if (!wasSendingAt(at)) {
				sent = []
				for (const [source, { isIndependent }] of sources) {
					if (!isIndependent) {
						sources.delete(source)
					}
				}
			}
			sent.push(at)
			sentCount++
			if (sent.length > REMEMBERED_PULSES) {
				sent.shift()
			}
		},
		trust(source: unknown) {
			if (!echoes.has(source)) {
				sources.set(source, {
					isIndependent: true,
					received: 0,
					lead: -Infinity,
					comparedLead: null,
					comparedAt: 0,
					drift: 0
				})
			}
		},
		markEcho(source: unknown) {
			forget(source)
			echoes.add(source)
		},
		isEcho(source: unknown, at: number) {
			if (!wasSendingAt(at)) {
				forget(source)
				return false
			}
			if (echoes.has(source)) {
				return true
			}
			let state = sources.get(source)
			if (!state) {
				state = {
					isIndependent: false,
					received: 0,
					lead: -Infinity,
					comparedLead: null,
					comparedAt: 0,
					drift: 0
				}
				sources.set(source, state)
			}
			if (state.isIndependent) {
				return false
			}

			state.received++
			state.lead = Math.max(state.lead, state.received - countSentBy(at))
			if (state.received % COMPARED_PULSES) {
				return true
			}
			const { lead } = state
			state.lead = -Infinity
			const change = state.comparedLead === null ? 0 : lead - state.comparedLead
			const isStale =
				state.comparedLead === null || at - state.comparedAt > COMPARISON_LIFETIME_MS
			if (!isStale && Math.abs(change) < getTolerance()) {
				return true
			}
			state.isIndependent = !isStale && state.drift === Math.sign(change)
			state.drift = isStale ? 0 : Math.sign(change)
			state.comparedLead = lead
			state.comparedAt = at
			return !state.isIndependent
		}
	}
}

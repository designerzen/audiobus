import type { IAudioCommand } from "../commands/audio-command-interface"
import AudioCommandQueue from "./audio-command-queue"

const PUMP_INTERVAL = 5
/** Effects can answer a phrase late, so keep listening for this long after the last note. */
const QUIET_SECONDS = 60

export interface LivePlaybackHost {
	/** Musical time in seconds. It keeps moving while the transport is stopped. */
	now(): number
	/** Stopped, active and able to play. The transport's own queue takes over otherwise. */
	isLive(): boolean
	hasTimedEffects(): boolean
	advance(now: number): IAudioCommand[]
	play(commands: IAudioCommand[]): void
}

/**
 * Plays performed notes while the transport is stopped.
 *
 * Transported events wait for a clock tick and the quantise grid. A stopped transport has
 * neither, so live events play on arrival and only the echoes, strums and arpeggios they
 * cause are timed here. Nothing starts until somebody plays, so sequences stay silent.
 */
export default class LivePlayback {
	#queue = new AudioCommandQueue()
	#pump?: ReturnType<typeof setInterval>
	#lastActivity = 0

	constructor(private host: LivePlaybackHost) {}

	/** Play what is due and keep the rest until its time comes. */
	play(commands: IAudioCommand[]): void {
		const now = this.host.now()
		for (const command of commands) {
			// An event without a time was performed now.
			this.#queue.push(
				Number.isFinite(command.startAt)
					? command
					: Object.assign(command, { startAt: now })
			)
		}
		this.#lastActivity = now
		this.flush(now)
		if (this.#pump === undefined && (this.#queue.length || this.host.hasTimedEffects())) {
			this.#pump = setInterval(() => this.update(), PUMP_INTERVAL)
		}
	}

	/** Hand unfinished events to the transport, which plays them from its own queue. */
	release(): IAudioCommand[] {
		this.stopPump()
		if (!this.#queue.length) {
			return []
		}
		const commands = this.#queue.toArray()
		this.#queue.clear()
		return commands
	}

	stop(): void {
		this.stopPump()
		this.#queue.clear()
	}

	private update(): void {
		if (!this.host.isLive()) {
			this.stopPump()
			return
		}
		const now = this.host.now()
		for (const command of this.host.advance(now)) {
			this.#queue.push(command)
		}
		if (this.flush(now)) {
			this.#lastActivity = now
		}
		if (
			!this.#queue.length &&
			(!this.host.hasTimedEffects() || now - this.#lastActivity > QUIET_SECONDS)
		) {
			this.stopPump()
		}
	}

	private flush(now: number): boolean {
		const due = this.#queue.drain(now)
		if (due.length) {
			this.host.play(due)
		}
		return due.length > 0
	}

	private stopPump(): void {
		clearInterval(this.#pump)
		this.#pump = undefined
	}
}
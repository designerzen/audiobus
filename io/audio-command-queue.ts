import type { IAudioCommand } from "../commands/audio-command-interface"
import { NOTE_OFF, NOTE_ON } from "../commands/commands"

interface Entry {
	command: IAudioCommand
	order: number
}

// Unscheduled commands remain queued, but must not block commands with valid times.
function before(left: Entry, right: Entry): boolean {
	const a = left.command.startAt
	const b = right.command.startAt
	const validA = typeof a === "number" && !Number.isNaN(a)
	const validB = typeof b === "number" && !Number.isNaN(b)
	if (validA !== validB) {
		return validA
	}
	return validA && a !== b ? a < b : left.order < right.order
}

/** Stable scheduler heap. Scheduled command timestamps belong to the queue until drained. */
export default class AudioCommandQueue {
	#entries: Entry[] = []
	#order = 0

	get length(): number {
		return this.#entries.length
	}

	push(command: IAudioCommand): void {
		const entry = { command, order: this.#order++ }
		let index = this.#entries.length
		this.#entries.push(entry)
		while (index > 0) {
			const parent = (index - 1) >>> 1
			if (!before(entry, this.#entries[parent])) {
				break
			}
			this.#entries[index] = this.#entries[parent]
			index = parent
		}
		this.#entries[index] = entry
	}

	addAll(commands: IAudioCommand[]): void {
		for (const command of commands) {
			this.push(command)
		}
	}

	/** Only visits due commands and their heap paths; future-only ticks check one entry. */
	drain(now: number): IAudioCommand[] {
		const due: IAudioCommand[] = []
		while (this.#entries.length && this.#entries[0].command.startAt <= now) {
			due.push(this.#entries[0].command)
			const last = this.#entries.pop()!
			if (this.#entries.length) {
				this.#entries[0] = last
				this.#siftDown(0)
			}
		}
		if (!this.#entries.length) {
			this.#order = 0
		}
		return due
	}

	removeNotes(): void {
		this.#entries = this.#entries.filter(
			({ command }) => command.type !== NOTE_ON && command.type !== NOTE_OFF
		)
		for (let index = (this.#entries.length >>> 1) - 1; index >= 0; index--) {
			this.#siftDown(index)
		}
	}

	clear(): void {
		this.#entries.length = 0
		this.#order = 0
	}

	/** Preserve arrival order in the existing serialized array format. */
	toArray(): IAudioCommand[] {
		return [...this.#entries].sort((a, b) => a.order - b.order).map(({ command }) => command)
	}

	#siftDown(index: number): void {
		const entry = this.#entries[index]
		while (index * 2 + 1 < this.#entries.length) {
			let child = index * 2 + 1
			if (
				child + 1 < this.#entries.length &&
				before(this.#entries[child + 1], this.#entries[child])
			) {
				child++
			}
			if (!before(this.#entries[child], entry)) {
				break
			}
			this.#entries[index] = this.#entries[child]
			index = child
		}
		this.#entries[index] = entry
	}
}
import {
	EVENT_CONTROL_SURFACE_NOTES,
	EVENT_OUTPUTS_UPDATED,
	EVENT_CONFIGURATION_CHANGED
} from "../events/event-constants.ts"
export { EVENT_OUTPUTS_UPDATED } from "../events/event-constants.ts"
import { NOTE_OFF, NOTE_ON } from "../commands/commands"
import { configurationUpdate } from "./configuration-events"
import OutputAudioEvent from "./events/output-audio-event.ts"

import AudioCommand from "../commands/audio-command"
import { acceptsOutputChannel, outputReceiveChannels } from "./outputs/output-channel-filter"
import type { IAudioCommand } from "../commands/audio-command-interface"
import type { IAudioOutput } from "./outputs/output-interface.ts"

// Each output receives an ordered stream; overlapping notes are held until all
// chains release them. The existing output API identifies voices by pitch.
const owners = new WeakMap<IAudioOutput, Map<string | number, Map<OutputManager, number>>>()
const noteCommands = new WeakMap<IAudioOutput, Map<string | number, IAudioCommand>>()
function sendNote(output: IAudioOutput, command: IAudioCommand): unknown {
	if (output.sendCommand) {
		return output.sendCommand(command)
	}
	if (command.type === NOTE_ON) {
		return output.noteOn(command.number, command.velocity ?? 127)
	}
	return output.noteOff(command.number)
}
export const MAX_OUTPUT_PENDING = 4096
interface OutputQueue {
	entries: Array<{ action: () => unknown; complete: () => void }>
	head: number
	running: boolean
	faulted: boolean
	idle: Promise<void>
	finish?: () => void
}
const pending = new WeakMap<IAudioOutput, OutputQueue>()
function enqueue(output: IAudioOutput, action: () => unknown): Promise<void> {
	let queue = pending.get(output)
	if (!queue) {
		queue = { entries: [], head: 0, running: false, faulted: false, idle: Promise.resolve() }
		pending.set(output, queue)
	}
	const stream = queue
	if (stream.faulted) {
		return Promise.resolve()
	}
	if (stream.entries.length - stream.head >= MAX_OUTPUT_PENDING) {
		// A stalled device cannot retain an unbounded live performance. Stop its
		// queued stream and release it after its outstanding operation completes.
		stream.faulted = true
		for (let i = stream.head; i < stream.entries.length; i++) {
			stream.entries[i].complete()
		}
		stream.entries = [{ action: () => output.allNotesOff(), complete: () => {} }]
		stream.head = 0
		owners.delete(output)
		noteCommands.delete(output)
		console.error(
			"Output queue overflow; pending commands cancelled and notes released",
			output.name
		)
		return Promise.resolve()
	}
	const done = new Promise<void>((complete) => stream.entries.push({ action, complete }))
	if (stream.running) {
		return done
	}
	stream.running = true
	stream.idle = new Promise((resolve) => {
		stream.finish = resolve
	})
	const drain = () => {
		while (stream.head < stream.entries.length) {
			const entry = stream.entries[stream.head++]
			try {
				const result = entry.action() as PromiseLike<unknown> | undefined
				if (result && typeof result.then === "function") {
					// Compact before yielding so completed commands retain no closures.
					stream.entries = stream.entries.slice(stream.head)
					stream.head = 0
					void Promise.resolve(result)
						.catch((error) => console.error("Output command failed", error))
						.then(() => {
							entry.complete()
							drain()
						})
					return
				}
			} catch (error) {
				console.error("Output command failed", error)
			}
			entry.complete()
		}
		stream.entries = []
		stream.head = 0
		stream.running = stream.faulted = false
		stream.finish?.()
		stream.finish = undefined
	}
	drain()
	return done
}

export default class OutputManager extends EventTarget implements IAudioOutput {
	async getAvailableFactories() {
		const { getAvailableOutputFactories } = await import("./output-factory")
		return getAvailableOutputFactories()
	}

	/** Every output, including those this browser cannot run */
	async getFactories() {
		const { OUTPUT_FACTORIES } = await import("./output-factory")
		return [...OUTPUT_FACTORIES]
	}

	static ID: number = 0

	#outputs: IAudioOutput[] = []
	#disabled = new Set<IAudioOutput>()

	isEnabled(output: IAudioOutput): boolean {
		return !this.#disabled.has(output)
	}

	setEnabled(output: IAudioOutput, enabled: boolean): void {
		if (!this.#outputs.includes(output) || enabled === this.isEnabled(output)) {
			return
		}
		if (enabled) {
			this.#disabled.delete(output)
		} else {
			this.#disabled.add(output)
			this.release(output)
		}
		this.dispatchEvent(new Event(EVENT_OUTPUTS_UPDATED))
	}
	#configurationListeners = new Map<IAudioOutput, () => void>()

	get uuid(): string {
		return "OutputManager-" + OutputManager.ID
	}

	moveAfter(output: IAudioOutput, previous: IAudioOutput): void {
		if (
			output === previous ||
			!output.audioInput ||
			!this.#outputs.includes(output) ||
			!this.#outputs.includes(previous)
		) {
			return
		}
		const processors = this.#outputs.filter((entry) => entry.audioInput && entry !== output)
		processors.splice(processors.indexOf(previous) + 1, 0, output)
		this.#outputs = [...this.#outputs.filter((entry) => !entry.audioInput), ...processors]
		this.dispatchEvent(new Event(EVENT_OUTPUTS_UPDATED))
	}

	get outputs(): IAudioOutput[] {
		return this.#outputs
	}

	/** Includes the operation in flight, so diagnostics expose downstream backpressure. */
	get pendingCount(): number {
		let count = 0
		for (const output of this.#outputs) {
			const queue = pending.get(output)
			if (queue) {
				count += queue.entries.length - queue.head + Number(queue.running)
			}
		}
		return count
	}

	get name(): string {
		return "OutputManager"
	}

	get description(): string {
		return "Manages all connected audio outputs"
	}

	get isConnected(): boolean {
		return true
	}

	get isHidden(): boolean {
		return false
	}

	constructor() {
		super()
		OutputManager.ID++
	}

	// connect?(): Promise<Function> | Function {
	// 	throw new Error("Method not implemented.")
	// }
	// disconnect?(): Promise<void> | Function {
	// 	throw new Error("Method not implemented.")
	// }

	/**
	 * After creating an instance of an input device
	 * add it here to monitor it's outputs via the event dispatcher
	 * @param output
	 */
	add(output: IAudioOutput) {
		if (this.#outputs.includes(output)) {
			return
		}
		this.#outputs.push(output)
		if (output instanceof EventTarget) {
			const changed = () => {
				if (
					(output.sendCommand && output.configurationAffectsNoteRouting !== false) ||
					outputReceiveChannels(output)
				) {
					owners.delete(output)
					noteCommands.delete(output)
				}
				this.dispatchEvent(configurationUpdate(EVENT_OUTPUTS_UPDATED))
			}
			this.#configurationListeners.set(output, changed)
			output.addEventListener(EVENT_CONFIGURATION_CHANGED, changed)
		}
		this.dispatchEvent(new CustomEvent(EVENT_OUTPUTS_UPDATED))
	}

	/**
	 * Remove input device
	 * @param output
	 */
	remove(output: IAudioOutput) {
		this.#disabled.delete(output)
		this.release(output)
		const listener = this.#configurationListeners.get(output)
		if (listener && output instanceof EventTarget) {
			output.removeEventListener(EVENT_CONFIGURATION_CHANGED, listener)
		}
		this.#configurationListeners.delete(output)
		this.#outputs = this.#outputs.filter((i) => i !== output)
		this.dispatchEvent(new CustomEvent(EVENT_OUTPUTS_UPDATED))
	}

	// Commands for all connected Outputs ---------------------------

	/**
	 * Note ON
	 * @param note
	 * @param velocity
	 */
	async noteOn(noteNumber: number, velocity: number): Promise<void> {
		//console.log("noteOn", note, velocity, this.outputs)
		const command = Object.assign(new AudioCommand(), {
			number: noteNumber,
			velocity,
			type: NOTE_ON
		})
		// Wait for all outputs to handle noteOn (some may be async)
		await Promise.all(
			this.#outputs.map((output) => this.triggerAudioCommandOnDevice(command, output))
		)
		this.dispatchEvent(new OutputAudioEvent(command))
	}

	/**
	 * Note OFF
	 * @param note
	 */
	noteOff(noteNumber: number): void {
		const command = Object.assign(new AudioCommand(), { number: noteNumber, type: NOTE_OFF })
		//console.log("noteOff", note, velocity, this.outputs)
		this.#outputs.forEach((output) => {
			void this.triggerAudioCommandOnDevice(command, output)
		})
		this.dispatchEvent(new OutputAudioEvent(command))
	}

	/**
	 * All Notes OFF
	 */
	allNotesOff(): void {
		this.dispatchEvent(
			new CustomEvent(EVENT_CONTROL_SURFACE_NOTES, { detail: { reset: true } })
		)
		this.#outputs.forEach((output) => this.release(output, true))
	}

	/**
	 * Trigger an audio event from an audio command
	 * @param command
	 * @param output
	 * @returns
	 */
	async triggerAudioCommandOnDevice(
		command: IAudioCommand,
		output: IAudioOutput
	): Promise<IAudioCommand> {
		if (
			!this.#outputs.includes(output) ||
			pending.get(output)?.faulted ||
			!this.isEnabled(output) ||
			!acceptsOutputChannel(output, command)
		) {
			return command
		}
		if (command.type !== NOTE_ON && command.type !== NOTE_OFF) {
			if (output.sendCommand) {
				await enqueue(output, () => output.sendCommand!(command))
			}
			return command
		}
		if (!Number.isFinite(command.number)) {
			return command
		}
		const key = output.getNoteKey?.(command) ?? command.number
		let stored = noteCommands.get(output)
		if (!stored) {
			noteCommands.set(output, (stored = new Map()))
		}
		let notes = owners.get(output)
		if (!notes) {
			owners.set(output, (notes = new Map()))
		}
		let held = notes.get(key)
		if (command.type === NOTE_ON && command.velocity !== 0) {
			if (!held) {
				notes.set(key, (held = new Map()))
			}
			const first = held.size === 0
			held.set(this, (held.get(this) ?? 0) + 1)
			if (first) {
				stored.set(key, { ...command })
				await enqueue(output, () => sendNote(output, command))
			}
		} else if (
			command.type === NOTE_OFF ||
			(command.type === NOTE_ON && command.velocity === 0)
		) {
			const count = held?.get(this) ?? 0
			if (count > 1) {
				held!.set(this, count - 1)
			} else if (count === 1) {
				held!.delete(this)
				if (held!.size === 0) {
					notes.delete(key)
					stored.delete(key)
					await enqueue(output, () =>
						sendNote(output, {
							...command,
							type: NOTE_OFF,
							velocity: command.type === NOTE_ON ? 0 : command.velocity
						})
					)
				}
			}
		}
		return command
	}

	/**
	 * Triggers any audioCommands and sends' their
	 * command to all registered output devices
	 * @param commands
	 * @returns
	 */
	async triggerAudioCommandsOnOutputs(commands: IAudioCommand[]) {
		await Promise.all(
			this.#outputs.map((output) =>
				Promise.all(
					commands.map((command) => this.triggerAudioCommandOnDevice(command, output))
				)
			)
		)

		return commands
	}

	private release(output: IAudioOutput, forceAllNotesOff = false): void {
		const notes = owners.get(output)
		notes?.forEach((held, pitch) => {
			if (held.delete(this) && held.size === 0) {
				notes.delete(pitch)
				const original = noteCommands.get(output)?.get(pitch)
				noteCommands.get(output)?.delete(pitch)
				if (original) {
					void enqueue(output, () =>
						sendNote(output, { ...original, type: NOTE_OFF, velocity: 0 })
					)
				}
			}
		})
		if (forceAllNotesOff && (!notes || notes.size === 0)) {
			void enqueue(output, () => output.allNotesOff())
		}
	}

	static async settled(output: IAudioOutput): Promise<void> {
		await pending.get(output)?.idle
	}

	/**
	 * Kill all output devices
	 * and prevent any further actions
	 */
	destroy(): void {
		this.allNotesOff()
		this.#disabled.clear()
		for (const [output, listener] of this.#configurationListeners) {
			if (output instanceof EventTarget) {
				output.removeEventListener(EVENT_CONFIGURATION_CHANGED, listener)
			}
		}
		this.#configurationListeners.clear()
		this.#outputs = []
	}
}
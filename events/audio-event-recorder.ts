/**
 * Record any sequence of audio commands
 */

import { NOTE_OFF, NOTE_ON } from "../commands/commands"
import AudioEvent from "../models/audio-event.ts"

import type OPFSStorage from "../storage/opfs-storage.ts"
import type { IAudioCommand } from "../commands/audio-command-interface.ts"

interface SessionMetadata {
	name: string
	duration: number
	createdAt: number
	updatedAt: number
}

// Append a small duration to the end of the duration
const GAP = 0.5

export default class AudioEventRecorder extends EventTarget {
	#events: AudioEvent[] = []

	#enabled: boolean = true
	#duration: number = 0
	#name: string = "Recording"

	#storage: OPFSStorage | null = null
	#pending: AudioEvent[] = []
	#saveTimer: ReturnType<typeof setTimeout> | undefined
	#saving: Promise<void> = Promise.resolve()
	#createdAt = Date.now()
	#quantity = 0
	#archived = 0
	#generation = 0
	#memoryLimit: number
	#metadataDirty = false

	get name(): string {
		return this.#name
	}

	get duration(): number {
		return this.#duration + GAP
	}

	get enabled(): boolean {
		return this.#enabled
	}

	get quantity(): number {
		return this.#quantity
	}

	/** Recent events when a memory limit is configured; snapshot() reads the complete take. */
	get events(): AudioEvent[] {
		return this.#events
	}

	set enabled(value: boolean) {
		this.#enabled = value
		if (!value) {
			void this.flush().catch((error) => console.error("Could not flush recording", error))
		}
	}

	constructor(name: string = "Harmoneasy", options: { memoryLimit?: number } = {}) {
		super()
		this.#name = name
		this.#memoryLimit = Math.max(1, options.memoryLimit ?? Infinity)
	}

	setStorage(storage: OPFSStorage | null) {
		this.#storage = storage
		if (!storage) {
			this.#pending = []
		}
	}

	addEvents(events: AudioEvent[]): IAudioCommand[] {
		if (this.#enabled) {
			for (const event of events) {
				this.retain(event)
			}
			this.scheduleSave()
		}
		return this.#events
	}

	addEvent(event: AudioEvent): IAudioCommand {
		if (!this.#enabled) {
			return event
		}

		this.retain(event)
		this.scheduleSave()
		return event
	}

	private retain(event: AudioEvent): void {
		this.#events.push(event)
		this.#quantity++
		this.#duration = Math.max(this.#duration, event.startAt)
		if (this.#storage) {
			this.#pending.push(event)
			this.#metadataDirty = true
		}
	}

	private scheduleSave(): void {
		if (this.#pending.length) {
			this.#saveTimer ??= setTimeout(() => {
				void this.flush().catch((error) => console.error("Could not save recording", error))
			}, 100)
		}
	}

	/** Submit buffered events now and wait for durable storage, including metadata. */
	flush(): Promise<void> {
		clearTimeout(this.#saveTimer)
		this.#saveTimer = undefined
		const requestedGeneration = this.#generation
		const save = this.#saving.then(async () => {
			// Capture the pending batch here, after earlier writes/retries and clears.
			if (requestedGeneration !== this.#generation || !this.#storage) {
				return
			}
			const storage = this.#storage
			const events = this.#pending
			this.#pending = []
			const through = this.#quantity
			const metadata: SessionMetadata = {
				name: this.#name,
				duration: this.duration,
				createdAt: this.#createdAt,
				updatedAt: Date.now()
			}
			let appended = false
			try {
				if (events.length) {
					if (!(await storage.addEventBatch(events))) {
						throw new Error("Could not save recording events")
					}
					appended = true
				}
				if (events.length || this.#metadataDirty) {
					if (!(await storage.saveMetadata(metadata))) {
						throw new Error("Could not save recording metadata")
					}
				}
				await storage.flush()
				if (requestedGeneration === this.#generation) {
					if (through === this.#quantity) {
						this.#metadataDirty = false
					}
					const remove = Math.min(
						this.#events.length - this.#memoryLimit,
						through - this.#archived
					)
					if (remove > 0) {
						this.#events.splice(0, remove)
						this.#archived += remove
					}
				}
			} catch (error) {
				if (!appended && events.length && requestedGeneration === this.#generation) {
					this.#pending = [...events, ...this.#pending]
				}
				throw error
			}
		})
		this.#saving = save.catch(() => {})
		return save
	}

	/** Materialize a stable, complete take only for export or review. */
	async snapshot(): Promise<AudioEventRecorder> {
		const generation = this.#generation
		const quantity = this.#quantity
		const recent = this.#events.slice()
		const archived = this.#archived
		await this.flush()
		const commands =
			archived && this.#storage ? (await this.#storage.readAll()).slice(0, quantity) : recent
		if (generation !== this.#generation) {
			throw new Error("Recording changed; capture the take again")
		}
		if (archived && commands.length !== quantity) {
			throw new Error("Could not recover the complete recording")
		}
		const snapshot = new AudioEventRecorder(this.#name)
		for (let index = 0; index < commands.length; index++) {
			const command = commands[index]
			snapshot.retain(Object.assign(new AudioEvent(command, command.startAt), command))
			if (index > 0 && index % 1024 === 0) {
				await new Promise((resolve) => setTimeout(resolve, 0))
			}
		}
		return snapshot
	}

	/**
	 * Clear all events and storage
	 * and reset the recording
	 */
	clear(): Promise<void> {
		this.#generation++
		const generation = this.#generation
		clearTimeout(this.#saveTimer)
		this.#saveTimer = undefined
		this.#pending = []
		this.#events.length = 0
		this.#quantity = this.#archived = 0
		this.#metadataDirty = false
		this.#duration = 0
		this.#createdAt = Date.now()
		if (this.#storage) {
			const storage = this.#storage
			const clearing = this.#saving
				.then(async () => {
					if (!(await storage.clear())) {
						throw new Error("Could not clear recording storage")
					}
				})
				.catch((error) => {
					if (generation === this.#generation) {
						this.setStorage(null)
					}
					throw error
				})
			this.#saving = clearing.catch(() => {})
			return clearing
		}
		return Promise.resolve()
	}

	/**
	 * Load all saved data from OPFS storage and add to existing memory
	 * Chunks data to prevent UI blocking on large datasets
	 */
	async loadDataFromStorage(
		onProgress: (progress: number) => void = () => {},
		log: boolean = true
	): Promise<void> {
		if (!this.#storage) {
			console.warn("Storage not initialized")
			return
		}

		try {
			// Load metadata first
			const metadata = await this.#storage.readMetadata()
			if (metadata) {
				const m = metadata as SessionMetadata
				this.#createdAt = m.createdAt
				this.#name = m.name
				this.#duration = Math.max(this.#duration, m.duration - GAP)
				if (log) {
					console.info(`📊 OPFS Session: "${m.name}"`)
					console.info(`   Duration: ${m.duration.toFixed(2)}s`)
					console.info(`   Last updated: ${new Date(m.updatedAt).toLocaleString()}`)
				}
			}

			const saved =
				Number.isFinite(this.#memoryLimit) && this.#storage.readRecent
					? await this.#storage.readRecent(this.#memoryLimit)
					: undefined
			const commands = saved?.commands ?? (await this.#storage.readAll())
			if (saved) {
				this.#archived += saved.count - commands.length
				this.#quantity += saved.count - commands.length
			}

			if (commands.length === 0) {
				if (log) {
					console.info("✅ No previous commands found in storage")
				}
				return
			}

			if (log) {
				console.info(`🔄 Loading ${commands.length} commands from OPFS storage...`)
			}

			// Chunk the data to prevent blocking
			const CHUNK_SIZE = 1024 // arbitrary number
			let processedCount = 0

			for (let i = 0, l = commands.length; i < l; i += CHUNK_SIZE) {
				const chunk = commands.slice(i, i + CHUNK_SIZE)

				// Add commands to in-memory events
				chunk.forEach((command, index) => {
					const event = Object.assign(new AudioEvent(command, command.startAt), command)
					this.#events.push(event)
					this.#quantity++
					processedCount++

					// extend known duration
					if (command.startAt > this.#duration) {
						this.#duration = command.startAt
					}
					onProgress(i / l + (index / CHUNK_SIZE) * 0.1)
				})

				// Yield to main thread periodically
				if (i + CHUNK_SIZE < commands.length) {
					await new Promise((resolve) => setTimeout(resolve, 0))
				}
			}
			const remove = this.#events.length - this.#memoryLimit
			if (remove > 0) {
				this.#events.splice(0, remove)
				this.#archived += remove
			}

			console.info(`✨ Successfully loaded ${processedCount} commands`)
		} catch (error) {
			console.error("Error loading data from storage:", error)
		}
	}

	/**
	 * Sures up each AudioEvent with a finish time
	 * sp that the duration for each command is saved within
	 * the event itself
	 *
	 * @returns Array of AudioEvents
	 */
	exportData(): AudioEvent[] {
		const allEvents = this.#events.slice()
		const quantity = allEvents.length - 1
		const currentlyPlaying = new Map()

		// Reverse Loop through array
		for (let i = quantity; i >= 0; --i) {
			// find all note off events and find their assoc
			const event = allEvents[i]
			// console.info( "Event", event, {allEvents} )
			switch (event.type) {
				case NOTE_ON:
					const hasNoteOn = currentlyPlaying.has(event.number)
					if (hasNoteOn) {
						const noteOffCommand: IAudioCommand = currentlyPlaying.get(event.number)
						const duration: number = noteOffCommand.startAt - event.startAt

						// set the end at to the start at time of the note off
						event.endAt = noteOffCommand.startAt

						// and update the note offs
						// noteOffCommand.startAt = event.startAt
						// noteOffCommand.time = event.startAt
						noteOffCommand.endAt = noteOffCommand.startAt

						if (isNaN(duration)) {
							console.info("BAD DURATION NOTE ON Reorganised data", event, duration, {
								playing: currentlyPlaying
							})
						} else {
							// console.info("FOUND NOTE ON Reorganised data", event,event.duration, duration, { playing: currentlyPlaying })
						}
					} else {
						// console.info("ORPHAN NOTE ON Reorganised data", event, {playing: currentlyPlaying })
					}

					currentlyPlaying.delete(event.number)
					break

				case NOTE_OFF:
					currentlyPlaying.set(event.number, event)
					// console.info("NOTE OFF Reorganised data", event, {playing: currentlyPlaying } )
					break
			}
		}

		// console.info("Note events", allEvents)
		return allEvents
	}
}
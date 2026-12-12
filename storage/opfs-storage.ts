import { decodeAudioCommand } from "../commands/audio-command-decoder.ts"
import { encodeAudioCommand } from "../commands/audio-command-encoder.ts"
import type { IAudioCommand } from "../commands/audio-command-interface.ts"
import {
	OPFS_MESSAGE_TYPE_INIT,
	OPFS_MESSAGE_TYPE_APPEND,
	OPFS_MESSAGE_TYPE_APPEND_BATCH,
	OPFS_MESSAGE_TYPE_FLUSH,
	OPFS_MESSAGE_TYPE_METADATA,
	OPFS_MESSAGE_TYPE_SAVE_METADATA,
	OPFS_MESSAGE_TYPE_READ,
	OPFS_MESSAGE_TYPE_CLEAR,
	OPFS_MESSAGE_TYPE_DELETE,
	OPFS_MESSAGE_TYPE_INFO
} from "./opfs-constants.ts"

import OPFS_WORKER from "./opfs-storage.worker.ts?worker&url"

interface SessionMetadata {
	name: string
	duration: number
	createdAt: number
	updatedAt: number
}

interface WorkerResponse {
	success?: boolean
	message?: string
	error?: string
	count?: number
	commands?: unknown[]
	metadata?: SessionMetadata
	name?: string
	size?: number
	lastModified?: number
	queueLength?: number
	queued?: boolean
	id?: string
	type?: string
}

interface FileInfo {
	name: string
	size: number
	lastModified: number
	queueLength: number
	type?: string
}

export const hasOPFS = () => {
	if (!("storage" in navigator) || !("getDirectory" in navigator.storage)) {
		console.error("OPFS not supported in this browser")
		return false
	}

	return true
}

/**
 * OPFSStorage - Manages real-time persistence of AudioCommands to OPFS
 *
 * Uses a dedicated worker thread to prevent blocking audio processing.
 * Stores length-prefixed MessagePack commands.
 */
export default class OPFSStorage {
	private worker: Worker | null = null
	private isInitialised: boolean = false
	private pendingCallbacks: Map<string, (result: WorkerResponse) => void> = new Map()
	private messageId: number = 0

	/**
	 * Initialize OPFS storage with worker
	 */
	async prepare(filename: string = "audio-commands.jsonl"): Promise<boolean> {
		if (this.isInitialised) {
			return true
		}

		// Check if OPFS is supported
		if (!hasOPFS()) {
			return false
		}
		try {
			this.worker = new Worker(new URL(OPFS_WORKER, import.meta.url), { type: "module" })

			this.worker.onmessage = (event) => this.handleWorkerMessage(event)
			this.worker.onerror = this.worker.onmessageerror = () => this.dispose()

			// Initialize storage in worker
			const result = await this.sendMessage(OPFS_MESSAGE_TYPE_INIT, { filename })

			if (result && (result as WorkerResponse).success) {
				this.isInitialised = true
				return true
			} else {
				console.error("Failed to initialize storage:", (result as WorkerResponse).error)
				this.worker?.terminate()
				this.worker = null
				return false
			}
		} catch (error) {
			console.error("Error initializing OPFS storage:", error)
			this.worker?.terminate()
			this.worker = null
			return false
		}
	}

	/**
	 * Append a single AudioCommand to storage
	 */
	async addEvent(command: IAudioCommand): Promise<boolean> {
		if (!this.isInitialised) {
			console.warn("Storage not initialized. Call init() first.")
			return false
		}
		try {
			const encoded = encodeAudioCommand(command)
			const result = await this.sendMessage(OPFS_MESSAGE_TYPE_APPEND, { command: encoded })
			return (result as WorkerResponse).queued ?? false
		} catch (error) {
			console.error("Error appending command:", error)
			return false
		}
	}

	/**
	 * Append multiple AudioCommands to storage
	 */
	async addEventBatch(commands: IAudioCommand[]): Promise<boolean> {
		if (!this.isInitialised) {
			console.warn("Storage not initialized. Call init() first.")
			return false
		}
		try {
			const encoded = commands.map(encodeAudioCommand)
			const result = await this.sendMessage(OPFS_MESSAGE_TYPE_APPEND_BATCH, {
				commands: encoded
			})
			return result.success === true || result.queued === true
		} catch (error) {
			console.error("Error appending batch:", error)
			return false
		}
	}

	/** Resolves only after earlier appends and metadata writes have reached storage. */
	async flush(): Promise<void> {
		if (this.isInitialised) {
			const result = await this.sendMessage(OPFS_MESSAGE_TYPE_FLUSH, {})
			if (!result.success) {
				throw new Error(result.error ?? "Could not flush recording")
			}
		}
	}

	/**
	 * Read all commands from storage with metadata
	 */
	async readAll(): Promise<IAudioCommand[]> {
		return (await this.readStored()).commands
	}

	/** Restore only resident history; older records remain on disk for an explicit export. */
	readRecent(limit: number): Promise<{ commands: IAudioCommand[]; count: number }> {
		return this.readStored(Math.max(1, Math.floor(limit)))
	}

	private async readStored(
		limit?: number
	): Promise<{ commands: IAudioCommand[]; count: number }> {
		if (!this.isInitialised) {
			console.warn("Storage not initialized. Call init() first.")
			return { commands: [], count: 0 }
		}

		try {
			const result = await this.sendMessage(OPFS_MESSAGE_TYPE_READ, { limit })
			if (!(result as WorkerResponse).success) {
				return { commands: [], count: 0 }
			}
			const encodedCommands = result.commands as (Uint8Array | number[])[]
			const audioCommands: IAudioCommand[] = []
			let skipped = 0
			for (let index = 0; index < encodedCommands.length; index++) {
				const encoded = encodedCommands[index]
				try {
					audioCommands.push(
						decodeAudioCommand(
							encoded instanceof Uint8Array ? encoded : new Uint8Array(encoded)
						)
					)
				} catch {
					// A damaged record must not discard the rest of the saved session.
					skipped++
				}
				if (index > 0 && index % 1024 === 0) {
					await new Promise((resolve) => setTimeout(resolve, 0))
				}
			}
			if (skipped) {
				console.warn(`Skipped ${skipped} unreadable saved audio command(s).`)
			}

			return {
				commands: audioCommands,
				count: Math.max(0, (result.count ?? encodedCommands.length) - skipped)
			}
		} catch (error) {
			console.error("Error reading commands:", error)
			return { commands: [], count: 0 }
		}
	}

	/**
	 * Read session metadata
	 */
	async readMetadata(): Promise<SessionMetadata | null> {
		if (!this.isInitialised) {
			console.warn("Storage not initialized. Call init() first.")
			return null
		}
		try {
			const result = await this.sendMessage(OPFS_MESSAGE_TYPE_METADATA, {})
			return result.metadata ?? null
		} catch (error) {
			console.error("Error reading metadata:", error)
			return null
		}
	}

	/**
	 * Save session metadata
	 */
	async saveMetadata(metadata: SessionMetadata): Promise<boolean> {
		if (!this.isInitialised) {
			console.warn("Storage not initialized. Call init() first.")
			return false
		}
		try {
			const encoded = JSON.stringify(metadata)
			const result = await this.sendMessage(OPFS_MESSAGE_TYPE_SAVE_METADATA, {
				metadata: encoded
			})
			return (result as WorkerResponse).success ?? false
		} catch (error) {
			console.error("Error saving metadata:", error)
			return false
		}
	}

	/**
	 * Clear all commands from storage
	 */
	async clear(): Promise<boolean> {
		if (!this.isInitialised) {
			console.warn("Storage not initialized. Call init() first.")
			return false
		}
		try {
			const result = await this.sendMessage(OPFS_MESSAGE_TYPE_CLEAR, {})
			return (result as WorkerResponse).success ?? false
		} catch (error) {
			console.error("Error clearing storage:", error)
			return false
		}
	}

	/**
	 * Delete the storage file entirely
	 */
	async delete(): Promise<boolean> {
		if (!this.isInitialised) {
			console.warn("Storage not initialized.")
			return false
		}
		try {
			const result = await this.sendMessage(OPFS_MESSAGE_TYPE_DELETE, {})
			this.isInitialised = false
			return (result as WorkerResponse).success ?? false
		} catch (error) {
			console.error("Error deleting storage:", error)
			return false
		}
	}

	/**
	 * Get file info (size, lastModified, etc)
	 */
	async getInfo(): Promise<FileInfo | null> {
		if (!this.isInitialised) {
			console.warn("Storage not initialized. Call init() first.")
			return null
		}

		try {
			const result = await this.sendMessage(OPFS_MESSAGE_TYPE_INFO, {})
			return (result as WorkerResponse).success
				? {
						name: (result as WorkerResponse).name ?? "",
						size: (result as WorkerResponse).size ?? 0,
						lastModified: (result as WorkerResponse).lastModified ?? 0,
						queueLength: (result as WorkerResponse).queueLength ?? 0
					}
				: null
		} catch (error) {
			console.error("Error getting file info:", error)
			return null
		}
	}

	/**
	 * Terminate the worker
	 */
	dispose(): void {
		if (this.worker) {
			this.worker.onerror = this.worker.onmessageerror = null
			this.worker.terminate()
			this.worker = null
			this.isInitialised = false
		}
		for (const finish of this.pendingCallbacks.values()) {
			finish({ success: false, error: "Recording worker stopped" })
		}
		this.pendingCallbacks.clear()
	}

	/**
	 * Send a message to the worker and wait for response
	 */
	private sendMessage(type: string, data: unknown): Promise<WorkerResponse> {
		const worker = this.worker
		if (!worker) {
			return Promise.reject(new Error("Recording worker unavailable"))
		}
		return new Promise((resolve, reject) => {
			const id = `${type}-${this.messageId++}`

			const timeout = setTimeout(() => {
				this.pendingCallbacks.delete(id)
				reject(new Error(`Message timeout: ${type}`))
			}, 30000)

			this.pendingCallbacks.set(id, (result: WorkerResponse) => {
				clearTimeout(timeout)
				resolve(result)
			})

			try {
				worker.postMessage({ type, data, id })
			} catch (error) {
				clearTimeout(timeout)
				this.pendingCallbacks.delete(id)
				reject(error)
			}
		})
	}

	/**
	 * Handle messages from worker
	 */
	private handleWorkerMessage(event: MessageEvent<WorkerResponse>): void {
		const { id, ...result } = event.data

		if (id && this.pendingCallbacks.has(id)) {
			const callback = this.pendingCallbacks.get(id)
			this.pendingCallbacks.delete(id)
			if (callback) {
				callback(result as WorkerResponse)
			}
		}

		// Handle broadcast messages (no ID)
		if (!id && (result as WorkerResponse).type) {
			if ((result as WorkerResponse).type === "write_complete") {
				// Could emit event here for UI updates
			} else if ((result as WorkerResponse).type === "write_error") {
				console.error("Storage write error:", (result as WorkerResponse).error)
			}
		}
	}
}
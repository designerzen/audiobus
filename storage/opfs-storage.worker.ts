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

interface WorkerMessage {
	type: string
	data: {
		filename?: string
		command?: Uint8Array
		commands?: Uint8Array[]
		metadata?: string
		limit?: number
	}
	id?: string
}

let fileHandle: FileSystemFileHandle | undefined
interface SyncFile {
	getSize(): number
	read(buffer: Uint8Array, options: { at: number }): number
	write(buffer: Uint8Array, options: { at: number }): number
	truncate(size: number): void
	flush(): void
	close(): void
}
let syncFile: SyncFile | undefined
let metadataHandle: FileSystemFileHandle | undefined
let metadata: unknown = null
let failure: string | undefined
let failedType: string | undefined
let operations: Promise<void> = Promise.resolve()
const METADATA_MARKER = new TextEncoder().encode("METADATA")

async function readBytes(): Promise<Uint8Array> {
	if (syncFile) {
		const bytes = new Uint8Array(syncFile.getSize())
		let offset = 0
		while (offset < bytes.length) {
			const read = syncFile.read(bytes.subarray(offset), { at: offset })
			if (!read) {
				throw new Error("Could not read recording")
			}
			offset += read
		}
		return bytes
	}
	if (!fileHandle) {
		throw new Error("Storage not initialized")
	}
	return new Uint8Array(await (await fileHandle.getFile()).arrayBuffer())
}

function record(buffer: Uint8Array, offset: number) {
	if (offset + 4 > buffer.length) {
		return undefined
	}
	const length = new DataView(buffer.buffer, buffer.byteOffset + offset, 4).getUint32(0, true)
	const end = offset + 4 + length
	return end <= buffer.length ? { data: buffer.slice(offset + 4, end), end } : undefined
}

function legacyMetadata(buffer: Uint8Array) {
	if (!METADATA_MARKER.every((value, i) => buffer[i] === value)) {
		return undefined
	}
	const entry = record(buffer, METADATA_MARKER.length)
	if (!entry) {
		return undefined
	}
	return { value: JSON.parse(new TextDecoder().decode(entry.data)), end: entry.end }
}

/** One write per batch, retaining the existing length-prefixed MessagePack format. */
async function append(commands: Uint8Array[]) {
	if (!fileHandle) {
		throw new Error("File handle not initialized")
	}
	if (!commands.length) {
		return
	}
	const bytes = new Uint8Array(commands.reduce((size, command) => size + 4 + command.length, 0))
	const view = new DataView(bytes.buffer)
	let offset = 0
	for (const command of commands) {
		view.setUint32(offset, command.length, true)
		bytes.set(command, offset + 4)
		offset += command.length + 4
	}
	if (syncFile) {
		const end = syncFile.getSize()
		let written = 0
		try {
			while (written < bytes.length) {
				const size = syncFile.write(bytes.subarray(written), { at: end + written })
				if (!size) {
					throw new Error("Could not append recording")
				}
				written += size
			}
			syncFile.flush()
		} catch (error) {
			syncFile.truncate(end)
			syncFile.flush()
			throw error
		}
		return
	}
	const file = await fileHandle.getFile()
	const writer = await fileHandle.createWritable({ keepExistingData: true })
	try {
		await writer.seek(file.size)
		await writer.write(bytes)
		await writer.close()
	} catch (error) {
		await writer.abort().catch(() => {})
		throw error
	}
}

async function saveMetadata(value: unknown) {
	if (!metadataHandle) {
		throw new Error("Storage not initialized")
	}
	const writer = await metadataHandle.createWritable()
	try {
		await writer.write(JSON.stringify(value))
		await writer.close()
		metadata = value
	} catch (error) {
		await writer.abort().catch(() => {})
		throw error
	}
}

async function handle({ type, data }: WorkerMessage): Promise<Record<string, unknown>> {
	switch (type) {
		case OPFS_MESSAGE_TYPE_INIT: {
			syncFile?.close()
			syncFile = undefined
			const root = await navigator.storage.getDirectory()
			fileHandle = await root.getFileHandle(data.filename!, { create: true })
			const handle = fileHandle as FileSystemFileHandle & {
				createSyncAccessHandle?: () => Promise<SyncFile>
			}
			if (handle.createSyncAccessHandle) {
				syncFile = await handle.createSyncAccessHandle()
			}
			metadataHandle = await root.getFileHandle(data.filename! + ".metadata.json", {
				create: true
			})
			const text = await (await metadataHandle.getFile()).text()
			try {
				metadata = text ? JSON.parse(text) : null
			} catch {
				// Damage to the sidecar must not make the musical events unreadable.
				metadata = null
			}
			failure = undefined
			return { success: true }
		}
		case OPFS_MESSAGE_TYPE_APPEND:
		case OPFS_MESSAGE_TYPE_APPEND_BATCH:
			await append(type === OPFS_MESSAGE_TYPE_APPEND ? [data.command!] : data.commands!)
			return { success: true, queued: true }
		case OPFS_MESSAGE_TYPE_SAVE_METADATA:
			await saveMetadata(JSON.parse(data.metadata!))
			return { success: true }
		case OPFS_MESSAGE_TYPE_FLUSH:
			if (failure) {
				throw new Error(failure)
			}
			syncFile?.flush()
			return { success: true }
		case OPFS_MESSAGE_TYPE_METADATA: {
			if (metadata === null && fileHandle) {
				const buffer = await readBytes()
				metadata = legacyMetadata(buffer)?.value ?? null
			}
			return { success: true, metadata }
		}
		case OPFS_MESSAGE_TYPE_READ: {
			if (!fileHandle) {
				throw new Error("Storage not initialized")
			}
			const buffer = await readBytes()
			const legacy = legacyMetadata(buffer)
			let offset = legacy?.end ?? 0
			const commands: Uint8Array[] = []
			const limit =
				typeof data.limit === "number" && Number.isFinite(data.limit)
					? Math.max(1, Math.floor(data.limit))
					: Infinity
			let count = 0
			while (offset < buffer.length) {
				const entry = record(buffer, offset)
				if (!entry) {
					break
				}
				commands[count % limit] = entry.data
				count++
				offset = entry.end
			}
			const first = count > limit ? count % limit : 0
			const recent = first
				? [...commands.slice(first), ...commands.slice(0, first)]
				: commands
			return {
				success: true,
				commands: recent,
				count,
				metadata: metadata ?? legacy?.value ?? null
			}
		}
		case OPFS_MESSAGE_TYPE_CLEAR: {
			if (!fileHandle) {
				throw new Error("Storage not initialized")
			}
			if (syncFile) {
				syncFile.truncate(0)
				syncFile.flush()
			} else {
				const writer = await fileHandle.createWritable()
				await writer.truncate(0)
				await writer.close()
			}
			await saveMetadata(null)
			failure = undefined
			return { success: true }
		}
		case OPFS_MESSAGE_TYPE_DELETE: {
			if (!fileHandle) {
				throw new Error("Storage not initialized")
			}
			const root = await navigator.storage.getDirectory()
			syncFile?.close()
			syncFile = undefined
			await root.removeEntry(fileHandle.name)
			if (metadataHandle) {
				await root.removeEntry(metadataHandle.name)
			}
			fileHandle = metadataHandle = undefined
			metadata = null
			return { success: true }
		}
		case OPFS_MESSAGE_TYPE_INFO: {
			if (!fileHandle) {
				throw new Error("Storage not initialized")
			}
			if (syncFile) {
				return {
					success: true,
					name: fileHandle.name,
					size: syncFile.getSize(),
					lastModified: Date.now(),
					queueLength: 0
				}
			}
			const file = await fileHandle.getFile()
			return {
				success: true,
				name: file.name,
				size: file.size,
				lastModified: file.lastModified,
				queueLength: 0
			}
		}
		default:
			throw new Error(`Unknown message type: ${type}`)
	}
}

// Serialize reads, appends, metadata and clears; a flush acknowledges every earlier write.
self.onmessage = (event: MessageEvent<WorkerMessage>) => {
	operations = operations.then(async () => {
		try {
			const result = await handle(event.data)
			if (event.data.type === failedType) {
				failure = failedType = undefined
			}
			self.postMessage({ ...result, id: event.data.id })
		} catch (error) {
			const message = String(error)
			if (
				[
					OPFS_MESSAGE_TYPE_APPEND,
					OPFS_MESSAGE_TYPE_APPEND_BATCH,
					OPFS_MESSAGE_TYPE_SAVE_METADATA,
					OPFS_MESSAGE_TYPE_CLEAR,
					OPFS_MESSAGE_TYPE_FLUSH
				].includes(event.data.type)
			) {
				failure = message
				if (event.data.type !== OPFS_MESSAGE_TYPE_FLUSH) {
					failedType = event.data.type
				}
			}
			self.postMessage({ success: false, error: message, id: event.data.id })
		}
	})
}
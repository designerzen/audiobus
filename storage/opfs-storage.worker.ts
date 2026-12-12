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

/** Read only the requested range. The worker serializes operations against this snapshot. */
async function recordingReader() {
	if (!fileHandle) {
		throw new Error("Storage not initialized")
	}
	const handle = syncFile
	const file = handle ? undefined : await fileHandle.getFile()
	const size = handle ? handle.getSize() : file!.size
	const read = async (start: number, length: number) => {
		if (!handle) {
			return new Uint8Array(await file!.slice(start, start + length).arrayBuffer())
		}
		const bytes = new Uint8Array(length)
		let offset = 0
		while (offset < length) {
			const n = handle.read(bytes.subarray(offset), { at: start + offset })
			if (!n) {
				throw new Error("Could not read recording")
			}
			offset += n
		}
		return bytes
	}
	const header = METADATA_MARKER.length + 4
	if (size >= header) {
		const prefix = await read(0, header)
		if (METADATA_MARKER.every((value, i) => prefix[i] === value)) {
			const length = new DataView(prefix.buffer).getUint32(METADATA_MARKER.length, true)
			if (length <= size - header) {
				const value = JSON.parse(new TextDecoder().decode(await read(header, length)))
				return { read, size, start: header + length, value }
			}
		}
	}
	return { read, size, start: 0, value: null }
}

async function readRecording(limit: number) {
	const { read, size, start, value } = await recordingReader()
	// Scan length prefixes in windows. Only copy payloads for the requested tail.
	const offsets: number[] = []
	let count = 0
	let offset = start
	let windowStart = 0
	let view = new DataView(new ArrayBuffer(0))
	while (offset + 4 <= size) {
		if (offset + 4 > windowStart + view.byteLength) {
			windowStart = offset
			const bytes = await read(
				offset,
				limit === Infinity ? size - offset : Math.min(256 * 1024, size - offset)
			)
			view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
		}
		const end = offset + 4 + view.getUint32(offset - windowStart, true)
		if (end > size) {
			break
		}
		offsets[count % limit] = offset
		count++
		offset = end
	}
	const first = offsets[count % limit] ?? start
	const tail =
		first >= windowStart && offset <= windowStart + view.byteLength
			? new Uint8Array(view.buffer, view.byteOffset + first - windowStart, offset - first)
			: await read(first, offset - first)
	const commands: Uint8Array[] = []
	for (let i = count - offsets.length; i < count; i++) {
		const end = i + 1 === count ? offset : offsets[(i + 1) % limit]
		commands.push(tail.subarray(offsets[i % limit] + 4 - first, end - first))
	}
	return { success: true, commands, count, metadata: metadata ?? value }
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
			failure = failedType = undefined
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
			if (failure && failedType !== OPFS_MESSAGE_TYPE_FLUSH) {
				throw new Error(failure)
			}
			syncFile?.flush()
			return { success: true }
		case OPFS_MESSAGE_TYPE_METADATA: {
			if (metadata === null && fileHandle) {
				metadata = (await recordingReader()).value
			}
			return { success: true, metadata }
		}
		case OPFS_MESSAGE_TYPE_READ: {
			const limit =
				typeof data.limit === "number" && Number.isFinite(data.limit)
					? Math.max(1, Math.floor(data.limit))
					: Infinity
			return readRecording(limit)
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
			// The views share a single disposable read buffer, independent of the file.
			const commands = result.commands as Uint8Array[] | undefined
			self.postMessage(
				{ ...result, id: event.data.id },
				{
					transfer: commands?.length ? [commands[0].buffer] : []
				}
			)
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
				if (event.data.type !== OPFS_MESSAGE_TYPE_FLUSH || !failedType) {
					failedType = event.data.type
				}
			}
			self.postMessage({ success: false, error: message, id: event.data.id })
		}
	})
}
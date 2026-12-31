export type SessionMediaKind = "audio" | "video"

export interface SessionMediaChunkMetadata {
	take: number
	startTime: number | null
	streamStartTime: number
	receivedAt: number
	duration: number | null
	mimeType: string
}

export interface MediaRecorderConstructorLike {
	new (stream: MediaStream, options?: MediaRecorderOptions): MediaRecorder
	isTypeSupported?(mimeType: string): boolean
}

export interface SessionMediaCaptureOptions {
	audioStream?: MediaStream | null
	canvas?: (HTMLCanvasElement & { captureStream?(fps?: number): MediaStream }) | null
	fps?: number
	onChunk: (
		kind: SessionMediaKind,
		data: Blob,
		metadata: SessionMediaChunkMetadata
	) => Promise<void> | void
	onError?: (error: unknown) => void
	now?: () => number
	sessionStart?: number
	take?: number
	Recorder?: MediaRecorderConstructorLike
	maxPendingBytes?: number
	stopTimeout?: number
}

export interface SessionMediaCapture {
	readonly available: boolean
	start(timeslice?: number): void
	requestData(): void
	stop(): Promise<void>
}

const mimeFor = (Recorder: MediaRecorderConstructorLike, kind: SessionMediaKind): string => {
	const choices =
		kind === "audio"
			? ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"]
			: ["video/webm;codecs=vp8", "video/mp4", "video/webm;codecs=vp9"]
	return choices.find((type) => Recorder.isTypeSupported?.(type)) ?? ""
}

export const createSessionMediaCapture = ({
	audioStream,
	canvas,
	fps = 15,
	onChunk,
	onError,
	now = () => performance.now(),
	sessionStart = now(),
	take = 0,
	Recorder = globalThis.MediaRecorder as MediaRecorderConstructorLike | undefined,
	maxPendingBytes = 32 * 1024 * 1024,
	stopTimeout = 15000
}: SessionMediaCaptureOptions): SessionMediaCapture => {
	if (!Recorder) {
		throw new Error("Media recording is unavailable")
	}

	interface RecorderEntry {
		kind: SessionMediaKind
		recorder: MediaRecorder
		stopped: Promise<void>
		resolveStop: () => void
		started: boolean
	}

	const records: RecorderEntry[] = []
	const ownedTracks: MediaStreamTrack[] = []
	const received = new Map<SessionMediaKind, number>()
	let failure: unknown = undefined
	let pendingBytes = 0
	let writes: Promise<void> = Promise.resolve()
	let stopPromise: Promise<void> | undefined
	let hasStarted = false

	const fail = (error: unknown) => {
		if (!failure) {
			failure = error
			onError?.(error)
		}
		for (const { recorder } of records) {
			if (recorder.state !== "inactive") {
				try {
					recorder.stop()
				} catch {
					// ignore stop failure during error teardown
				}
			}
		}
	}

	const add = (kind: SessionMediaKind, stream: MediaStream) => {
		const mimeType = mimeFor(Recorder, kind)
		const recorder = new Recorder(stream, mimeType ? { mimeType } : {})
		let origin = 0
		let firstTimecode: number | undefined
		let resolveStop!: () => void
		const stopped = new Promise<void>((resolve) => {
			resolveStop = resolve
		})

		recorder.addEventListener("start", () => {
			origin = now() - sessionStart
		})
		recorder.addEventListener("error", (event) => {
			const errorEvent = event as Event & { error?: unknown }
			fail(errorEvent.error ?? new Error("Media encoder failed"))
		})
		recorder.addEventListener("stop", resolveStop, { once: true })
		recorder.addEventListener("dataavailable", (event) => {
			const blobEvent = event as BlobEvent
			if (!blobEvent.data?.size) {
				return
			}
			received.set(kind, (received.get(kind) ?? 0) + blobEvent.data.size)
			if (pendingBytes + blobEvent.data.size > maxPendingBytes) {
				fail(new Error("Media storage cannot keep up"))
				return
			}
			pendingBytes += blobEvent.data.size
			const finite = Number.isFinite(blobEvent.timecode)
			if (finite && firstTimecode == null) {
				firstTimecode = blobEvent.timecode
			}
			const metadata: SessionMediaChunkMetadata = {
				take,
				startTime: finite ? origin + blobEvent.timecode - firstTimecode! : null,
				streamStartTime: origin,
				receivedAt: now() - sessionStart,
				duration: null,
				mimeType: blobEvent.data.type || recorder.mimeType
			}
			writes = writes
				.then(() => onChunk(kind, blobEvent.data, metadata))
				.catch(fail)
				.finally(() => {
					pendingBytes -= blobEvent.data.size
				})
		})

		records.push({ kind, recorder, stopped, resolveStop, started: false })
	}

	try {
		if (audioStream) {
			add("audio", audioStream)
		}
		if (canvas) {
			if (!canvas.captureStream) {
				throw new Error("This display cannot be captured")
			}
			const stream = canvas.captureStream(fps)
			ownedTracks.push(...stream.getTracks())
			add("video", stream)
		}
		if (!records.length) {
			throw new Error("Select audio or video")
		}
	} catch (error) {
		for (const track of ownedTracks) {
			track.stop()
		}
		throw error
	}

	return {
		get available() {
			return records.length > 0
		},
		start(timeslice = 1000) {
			if (hasStarted || stopPromise) {
				throw new Error("Capture already started or stopped")
			}
			hasStarted = true
			try {
				for (const record of records) {
					record.recorder.start(timeslice)
					record.started = true
				}
			} catch (error) {
				fail(error)
				for (const track of ownedTracks) {
					track.stop()
				}
				throw error
			}
		},
		requestData() {
			for (const { recorder } of records) {
				if (recorder.state === "recording") {
					recorder.requestData()
				}
			}
		},
		stop() {
			if (stopPromise) {
				return stopPromise
			}
			stopPromise = (async () => {
				let timer: ReturnType<typeof setTimeout> | undefined
				try {
					for (const record of records) {
						if (!record.started) {
							record.resolveStop()
						} else if (record.recorder.state !== "inactive") {
							record.recorder.stop()
						}
					}
					await Promise.race([
						Promise.all(records.map((r) => r.stopped)),
						new Promise<never>((_, reject) => {
							timer = setTimeout(
								() =>
									reject(
										new Error(
											"Media encoder did not finish; saved chunks remain recoverable"
										)
									),
								stopTimeout
							)
						})
					])
					await writes
					if (failure) {
						throw failure
					}
					const empty = records
						.filter((record) => record.started && !received.get(record.kind))
						.map((record) => record.kind)
					if (empty.length) {
						throw new Error(
							`No ${empty.join(" or ")} data was produced. Keep the audio and visual display running while recording.`
						)
					}
				} finally {
					clearTimeout(timer)
					for (const track of ownedTracks) {
						track.stop()
					}
				}
			})()
			return stopPromise
		}
	}
}

export const canvasVideoRecorder = (
	canvas: HTMLCanvasElement & { captureStream(fps?: number): MediaStream },
	fps = 15,
	Recorder: MediaRecorderConstructorLike | undefined = globalThis.MediaRecorder as
		| MediaRecorderConstructorLike
		| undefined
) => {
	if (!Recorder) {
		throw new Error("Media recording is unavailable")
	}
	const options: MediaRecorderOptions = Recorder.isTypeSupported?.("video/webm;codecs=vp9")
		? { mimeType: "video/webm; codecs=vp9" }
		: Recorder.isTypeSupported?.("video/webm;codecs=vp8")
			? { mimeType: "video/webm; codecs=vp8" }
			: {}
	const stream = canvas.captureStream(fps)
	const recorder = new Recorder(stream, options)

	const start = () => {
		recorder.start()
	}

	const stop = (callback: (blob: Blob) => void) => {
		recorder.addEventListener(
			"dataavailable",
			(event) => {
				callback((event as BlobEvent).data)
			},
			{ once: true }
		)
		recorder.stop()
	}

	return { start, stop }
}

export const encodeVideo = (data: BlobPart, type = "webm"): Blob =>
	new Blob([data], { type: `video/${type}` })

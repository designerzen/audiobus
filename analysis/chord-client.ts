/** Main-thread access to song chord recognition. */
import { CHORD_RESULT, type ChordRequest, type ChordResponse } from "./chord-messages.ts"
import { resample } from "./essentia-client.ts"
import { mixToMono } from "./essentia-features.ts"

/** Enough for nearly every song, while keeping memory and waiting time reasonable. */
export const MAX_CHORD_SECONDS = 600

type WorkerLike = Pick<Worker, "postMessage" | "addEventListener" | "terminate">

let createWorker = (): WorkerLike =>
	new Worker(new URL("./chord.worker.ts", import.meta.url), { type: "module" })

/** Replace the worker, for tests or hosts that bundle it differently. */
export function setChordWorkerFactory(factory: () => WorkerLike): void {
	createWorker = factory
}

/**
 * Chord model class for every CHORD_FRAME_SECONDS of decoded audio; see songChords().
 * Each song has its own worker, so the model's memory is released afterwards.
 */
export async function recogniseChords(
	buffer: AudioBuffer,
	{ signal }: { signal?: AbortSignal } = {}
): Promise<Uint8Array> {
	const samples = mixToMono(await resample(buffer, MAX_CHORD_SECONDS))
	signal?.throwIfAborted()
	const worker = createWorker()
	try {
		return await new Promise<Uint8Array>((resolve, reject) => {
			signal?.addEventListener("abort", () => reject(signal.reason), { once: true })
			worker.addEventListener("message", (event) => {
				const data = (event as MessageEvent<ChordResponse>).data
				if (data.type === CHORD_RESULT) {
					resolve(data.classes)
				} else {
					reject(new Error(data.message))
				}
			})
			worker.addEventListener("error", (event) =>
				reject(new Error((event as ErrorEvent).message || "Chord recognition failed"))
			)
			const request: ChordRequest = { samples }
			worker.postMessage(request, [samples.buffer])
		})
	} finally {
		worker.terminate()
	}
}
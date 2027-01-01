/** Recognises the chords of one song. The 3 MB model loads from the app itself, so it works offline. */
import { chordFeatures } from "./chord-features.ts"
import {
	CHORD_ERROR,
	CHORD_RESULT,
	type ChordRequest,
	type ChordResponse
} from "./chord-messages.ts"
import { loadChordModel } from "./chord-model.ts"

const reply = (message: ChordResponse) => self.postMessage(message)

self.onmessage = async ({ data }: MessageEvent<ChordRequest>) => {
	try {
		const response = await fetch(new URL("./chord-model.bin", import.meta.url))
		if (!response.ok) {
			throw new Error(`The chord model could not be loaded (${response.status})`)
		}
		const model = loadChordModel(await response.arrayBuffer())
		reply({ type: CHORD_RESULT, classes: model.classify(chordFeatures(data.samples)) })
	} catch (error) {
		reply({
			type: CHORD_ERROR,
			message: error instanceof Error ? error.message : String(error)
		})
	}
}
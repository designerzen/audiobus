import {
	OutputTimeline as PortableTimeline,
	type OutputTimelineOptions
} from "audiobus-timeline/output"
import { getAudioDestination } from "../audio-destination"
import { decodeAudioMedia } from "../media/audio-media"

export * from "audiobus-timeline/output"

/** The portable player, with Audiobus's decoder and final mix where the host gives none */
export class OutputTimeline extends PortableTimeline {
	constructor(options: OutputTimelineOptions) {
		super({
			...options,
			decode: options.decode ?? decodeAudioMedia,
			mixer: options.mixer ?? getAudioDestination(options.audioContext)
		})
	}
}
export default OutputTimeline
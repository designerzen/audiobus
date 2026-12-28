import { expect, it } from "vitest"
import type { AudioArrangement } from "../formats/audio-arrangement"
import {
	parseReaperProject,
	reaperChunks,
	reaperField,
	reaperTimeAxis
} from "../formats/reaper-project"
import { createReaperFromArrangement } from "./adapter-reaper-arrangement"

/** A loop across a tempo change, and a reversed one-shot that starts before bar one */
const changing: AudioArrangement = {
	title: "Changing",
	artist: "",
	ppq: 768,
	bpm: 120,
	key: null,
	warnings: [],
	duration: 3.6,
	meter: { numerator: 4, denominator: 4 },
	tempos: [
		{ tick: 0, time: 0, bpm: 120 },
		{ tick: 3072, time: 2, bpm: 150 }
	],
	sections: [{ name: "One", start: 0, end: 2 }],
	media: [
		{
			path: "C:\\loops\\clicks.wav",
			name: "clicks.wav",
			duration: 2,
			type: "loop",
			beats: 4,
			tempo: 120,
			root: null
		},
		{
			path: "C:\\hits\\ramp.wav",
			name: "ramp.wav",
			duration: 1,
			type: "oneshot",
			beats: 0,
			tempo: 0,
			root: null
		}
	],
	tracks: [0, 1].map((media) => ({
		id: media,
		name: media ? "Hit" : "Loop",
		group: "",
		volume: 1,
		pan: 0,
		mute: false,
		solo: false,
		volumeEnvelope: null,
		panEnvelope: null,
		clips: [
			{
				media,
				start: media ? -0.5 : 1,
				duration: media ? 1 : 2.6,
				offset: 0,
				reversed: media === 1,
				pitch: 0,
				gain: 1,
				fadeIn: 0,
				fadeOut: 0,
				curveIn: 1,
				curveOut: 1
			}
		]
	}))
}

it("writes a REAPER project that keeps the clips and their files", () => {
	const project = parseReaperProject(
		createReaperFromArrangement(changing, [{ name: "moved.wav" }, undefined])
	)
	expect(reaperTimeAxis(project).seconds(5)).toBeCloseTo(2.4, 9)
	const [loop, hit] = reaperChunks(project, "TRACK").map(
		(track) => reaperChunks(track, "ITEM")[0]
	)
	expect(reaperField(loop, "POSITION")).toEqual(["1"])
	// Two beats a second for its first second, then two and a half
	expect(reaperField(loop, "SM")).toEqual(["0", "0", "+", "1", "1", "+", "2.6", "3"])
	expect(reaperField(reaperChunks(loop, "SOURCE")[0], "FILE")).toEqual(["moved.wav"])
	// It started before bar one, so the item starts there, part of the way in
	expect(reaperField(hit, "POSITION")).toEqual(["0"])
	expect(reaperField(hit, "SOFFS")).toEqual(["0.5"])
	const section = reaperChunks(hit, "SOURCE")[0]
	expect(section.args).toEqual(["SECTION"])
	expect(reaperField(reaperChunks(section, "SOURCE")[0], "FILE")).toEqual(["C:\\hits\\ramp.wav"])
})
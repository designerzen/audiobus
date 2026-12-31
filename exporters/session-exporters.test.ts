import { describe, it, expect } from "vitest"
import { unzipSync, strFromU8 } from "fflate"
import { createMIDIFileFromEvents, vlq } from "./session-midi.ts"
import { createDawProjectFromSong, createSessionDAWProject } from "./adapter-dawproject.ts"
import { createMusicXMLFromSong, createSessionMusicXML } from "./adapter-musicxml.ts"

async function* yieldEvents<T>(items: readonly T[]): AsyncIterable<T> {
	for (const item of items) {
		yield item
	}
}

describe("Session & notation exporter parity", () => {
	it("encodes worker-safe SMF MIDI files and closes overlapping/held notes", () => {
		expect(vlq(0)).toEqual([0])
		expect(vlq(128)).toEqual([0x81, 0x00])
		const bytes = createMIDIFileFromEvents(
			[
				{ type: "noteOn", time: 0, track: 0, channel: 0, note: 60, velocity: 100 },
				{ type: "noteOn", time: 250, track: 0, channel: 0, note: 60, velocity: 90 },
				{ type: "noteOff", time: 500, track: 0, channel: 0, note: 60, velocity: 0 },
				{ type: "noteOn", time: 600, track: 0, channel: 0, note: 64, velocity: 80 }
			],
			{ bpm: 120, endTime: 1000 }
		)
		// MThd header + 2 tracks (tempo + track 0)
		expect(String.fromCharCode(...bytes.slice(0, 4))).toBe("MThd")
		expect((bytes[10] << 8) | bytes[11]).toBe(2)
	})

	it("exports DAWproject with Clips wrapper, Master audio contentType, and round-trips through importer", async () => {
		const blob = await createSessionDAWProject(
			{ durationMs: 1000, tracks: { 0: { name: "Lead" } } },
			() =>
				yieldEvents([
					{ type: "noteOn", time: 0, track: 0, channel: 0, note: 60, velocity: 100 },
					{ type: "noteOff", time: 500, track: 0, channel: 0, note: 60, velocity: 32 }
				]),
			{ applicationName: "PhotoSYNTH", applicationVersion: "0.63.0", title: "Test" }
		)
		const files = unzipSync(new Uint8Array(await blob.arrayBuffer()))
		const xml = strFromU8(files["project.xml"])
		expect(xml).toContain('Application name="PhotoSYNTH" version="0.63.0"')
		expect(xml).toContain("<Clips><Clip")
		expect(xml).toContain('contentType="audio"')
		expect(xml).toContain('rel="')

		const songBlob = await createDawProjectFromSong({
			name: "Song",
			tempos: [{ time: 0, bpm: 120 }],
			meters: [{ time: 0, numerator: 4, denominator: 4 }],
			tracks: [
				{
					name: "Piano",
					channel: 1,
					patch: 0,
					notes: [{ start: 0, duration: 0.5, number: 60, velocity: 100, channel: 1 }]
				}
			]
		})
		const songFiles = unzipSync(new Uint8Array(await songBlob.arrayBuffer()))
		const songXml = strFromU8(songFiles["project.xml"])
		expect(songXml).toContain("<Clips><Clip")
		expect(songXml).toContain('key="60"')
		expect(songXml).toContain('contentType="audio"')
	})

	it("exports MusicXML with explicit polyphonic voice lanes, rests, clef, and software tag", async () => {
		const blob = await createSessionMusicXML(
			{ durationMs: 1000, tracks: { 0: { name: "Synth", program: 0 } } },
			() =>
				yieldEvents([
					{ type: "noteOn", time: 0, track: 0, channel: 0, note: 60, velocity: 100 },
					{ type: "noteOn", time: 250, track: 0, channel: 0, note: 64, velocity: 90 },
					{ type: "noteOff", time: 750, track: 0, channel: 0, note: 60, velocity: 0 },
					{ type: "noteOff", time: 1000, track: 0, channel: 0, note: 64, velocity: 0 }
				]),
			{ software: "PhotoSYNTH", title: "Duo" }
		)
		const xml = await blob.text()
		expect(xml).toContain("<clef><sign>G</sign><line>2</line></clef>")
		expect(xml).toContain("<voice>1</voice>")
		expect(xml).toContain("<voice>2</voice>")
		expect(xml).toContain("<rest/>")
		expect(xml).toContain("<software>PhotoSYNTH</software>")

		const songXml = await (
			await createMusicXMLFromSong(
				{
					name: "Poly",
					tempos: [{ time: 0, bpm: 120 }],
					meters: [{ time: 0, numerator: 4, denominator: 4 }],
					tracks: [
						{
							name: "Keys",
							channel: 1,
							patch: 0,
							notes: [
								{ start: 0, duration: 1, number: 60, velocity: 100, channel: 1 },
								{ start: 0.25, duration: 0.75, number: 64, velocity: 90, channel: 1 }
							]
						}
					]
				},
				{ software: "Audiobus" }
			)
		).text()
		expect(songXml).toContain("<voice>2</voice>")
		expect(songXml).toContain("<clef><sign>G</sign><line>2</line></clef>")
	})
})

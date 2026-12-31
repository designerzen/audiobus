import { zipSync, strToU8 } from "fflate"
import { escapeXML, type NoteRecording } from "../formats/note-sequence"
import {
	normalizeSong,
	songFromRecording,
	songTimeAxis,
	songBars,
	type SongSource
} from "../formats/song-source"
import type { SessionExportEvent, SessionExportManifest } from "./adapter-dawproject.ts"

export interface MusicXMLExportOptions {
	software?: string
	title?: string
	divisions?: number
	maxMeasures?: number
}

export interface SessionMusicXMLOptions extends MusicXMLExportOptions {
	endTime?: number
	tempoMap?: ReadonlyArray<{ time: number; bpm: number }>
}

const MAX_MEASURES = 100000

const xmlText = (value: unknown): string =>
	escapeXML(String(value).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, ""))

/** Metered performance score from the recording at the timer's tempo */
export async function createMusicXMLFromAudioEventRecording(
	recording: NoteRecording,
	timer: { readonly BPM: number },
	options?: MusicXMLExportOptions
): Promise<Blob> {
	return createMusicXMLFromSong(recording.song ?? songFromRecording(recording, timer), options)
}

const STEPS = ["C", "C", "D", "D", "E", "F", "F", "G", "G", "A", "A", "B"]

const pitchXml = (key: number): string => {
	const index = ((key % 12) + 12) % 12
	return `<pitch><step>${STEPS[index]}</step>${[1, 3, 6, 8, 10].includes(index) ? "<alter>1</alter>" : ""}<octave>${Math.floor(key / 12) - 1}</octave></pitch>`
}

const restXml = (duration: number, voice: number): string =>
	duration > 0 ? `<note><rest/><duration>${duration}</duration><voice>${voice}</voice></note>` : ""

/** Metered performance score: bar lines follow the meters, notes crossing them are tied,
 * and overlapping notes are assigned to explicit polyphonic voice lanes with rests and backups.
 */
export async function createMusicXMLFromSong(
	source: SongSource,
	options: MusicXMLExportOptions = {}
): Promise<Blob> {
	const song = normalizeSong(source)
	const axis = songTimeAxis(song)
	const divisions = options.divisions ?? 960
	const maxMeasures = options.maxMeasures ?? MAX_MEASURES
	const tick = (seconds: number) => Math.round(axis.ticks(seconds, divisions))
	const tracks = song.tracks.length
		? song.tracks
		: [{ name: song.name, channel: 1, patch: 0, notes: [] }]
	const end = Math.max(
		0,
		...tracks.flatMap((track) =>
			track.notes.map((note) =>
				Math.max(tick(note.start) + 1, tick(note.start + note.duration))
			)
		)
	)
	const bars = songBars(song, axis.tickSeconds(end, divisions)).map((bar) => ({
		...bar,
		start: Math.round(bar.start * divisions),
		end: Math.round(bar.end * divisions)
	}))
	if (bars.length > maxMeasures) {
		throw new Error("Recording is too long for MusicXML export")
	}
	const partList = tracks
		.map(
			(track, index) =>
				`<score-part id="P${index + 1}"><part-name>${xmlText(track.name)}</part-name><score-instrument id="P${index + 1}-I1"><instrument-name>${xmlText(track.name)}</instrument-name></score-instrument><midi-instrument id="P${index + 1}-I1"><midi-channel>${track.channel}</midi-channel><midi-program>${track.patch + 1}</midi-program></midi-instrument></score-part>`
		)
		.join("")
	const parts = tracks
		.map((track, part) => {
			const notes = track.notes
				.map((note) => {
					const start = tick(note.start)
					return {
						...note,
						start,
						end: Math.max(start + 1, tick(note.start + note.duration))
					}
				})
				.sort((a, b) => a.start - b.start || a.number - b.number)

			const voices: Array<typeof notes> = []
			for (const note of notes) {
				let voice = voices.find((lane) => lane[lane.length - 1].end <= note.start)
				if (!voice) {
					voice = []
					voices.push(voice)
				}
				voice.push(note)
			}
			if (!voices.length) {
				voices.push([])
			}
			const indices = voices.map(() => 0)

			const measures = bars
				.map((bar, index) => {
					const previous = bars[index - 1]
					const meter =
						!previous ||
						previous.numerator !== bar.numerator ||
						previous.denominator !== bar.denominator
					const attributes =
						index === 0 || meter
							? `<attributes>${index === 0 ? `<divisions>${divisions}</divisions>` : ""}${index === 0 && song.key ? `<key><fifths>${song.key.fifths}</fifths><mode>${song.key.mode}</mode></key>` : ""}${meter ? `<time><beats>${bar.numerator}</beats><beat-type>${bar.denominator}</beat-type></time>` : ""}${index === 0 ? "<clef><sign>G</sign><line>2</line></clef>" : ""}</attributes>`
							: ""
					// Tempo marks belong to the first part; importers read them as global.
					const tempos = part
						? ""
						: song.tempos
								.map((tempo) => ({ bpm: tempo.bpm, at: tick(tempo.time) }))
								.filter(({ at }) => at >= bar.start && at < bar.end)
								.map(
									({ bpm, at }) =>
										`<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${bpm}</per-minute></metronome></direction-type>${at > bar.start ? `<offset sound="yes">${at - bar.start}</offset>` : ""}<sound tempo="${bpm}"/></direction>`
								)
								.join("")

					const barDuration = bar.end - bar.start
					const voiceContent: string[] = []
					voices.forEach((voice, v) => {
						if (v > 0) {
							voiceContent.push(`<backup><duration>${barDuration}</duration></backup>`)
						}
						let cursor = bar.start
						while (indices[v] < voice.length) {
							const note = voice[indices[v]]
							if (note.start >= bar.end) {
								break
							}
							const from = Math.max(bar.start, note.start)
							const to = Math.min(bar.end, note.end)
							voiceContent.push(restXml(from - cursor, v + 1))
							const ties = `${note.start < bar.start ? '<tie type="stop"/>' : ""}${note.end > bar.end ? '<tie type="start"/>' : ""}`
							voiceContent.push(
								`<note dynamics="${(note.velocity / 127) * 100}">${pitchXml(note.number)}<duration>${to - from}</duration>${ties}<voice>${v + 1}</voice>${ties ? `<notations>${ties.replace(/<tie /g, "<tied ")}</notations>` : ""}</note>`
							)
							cursor = to
							if (note.end > bar.end) {
								break
							}
							indices[v]++
						}
						voiceContent.push(restXml(bar.end - cursor, v + 1))
					})
					return `<measure number="${index + 1}">${attributes}${tempos}${voiceContent.join("")}</measure>`
				})
				.join("")
			return `<part id="P${part + 1}">${measures}</part>`
		})
		.join("")

	const software = options.software
		? `<identification><encoding><software>${xmlText(options.software)}</software></encoding></identification>`
		: ""
	return new Blob(
		[
			`<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0"><work><work-title>${xmlText(options.title ?? song.name)}</work-title></work>${software}<part-list>${partList}</part-list>${parts}</score-partwise>`
		],
		{ type: "application/vnd.recordare.musicxml+xml" }
	)
}

/**
 * Streaming session-to-MusicXML exporter: processes one (track, channel) stream at a time
 * from an async iterable with explicit polyphonic voice lanes, rests, and measure-limit guard.
 */
export async function createSessionMusicXML(
	manifest: SessionExportManifest,
	eventsFor: (manifest: SessionExportManifest) => AsyncIterable<SessionExportEvent>,
	options: SessionMusicXMLOptions = {}
): Promise<Blob> {
	const divisions = options.divisions ?? 960
	const barLength = divisions * 4
	const maxMeasures = options.maxMeasures ?? MAX_MEASURES
	const tempos = [
		...new Map(
			[{ time: 0, bpm: 120 }, ...(options.tempoMap ?? manifest.tempoMap ?? [])].map((t) => [
				t.time,
				t
			])
		).values()
	].sort((a, b) => a.time - b.time)
	for (const t of tempos) {
		if (!Number.isFinite(t.time) || t.time < 0 || !Number.isFinite(t.bpm) || t.bpm <= 0) {
			throw new Error("Invalid recorded tempo")
		}
	}
	const tick = (time: number): number => {
		let beats = 0
		let previous = 0
		let bpm = tempos[0].bpm
		for (const t of tempos) {
			if (t.time > time) {
				break
			}
			beats += ((t.time - previous) * bpm) / 60000
			previous = t.time
			bpm = t.bpm
		}
		return Math.round((beats + ((time - previous) * bpm) / 60000) * divisions)
	}
	const tracks = new Map<string, { track: string | number; channel: number }>()
	const parts: string[] = []
	const definitions: string[] = []
	let endTime = options.endTime ?? manifest.durationMs ?? 0
	for await (const e of eventsFor(manifest)) {
		if (!Number.isFinite(e.time) || e.time < 0) {
			throw new Error("Invalid saved note timestamp")
		}
		endTime = Math.max(endTime, e.time)
		if (e.type === "noteOn" && e.velocity > 0) {
			tracks.set(`${e.track}:${e.channel}`, { track: e.track, channel: e.channel })
		}
	}
	if (!tracks.size) {
		throw new Error("This recording contains no saved notes")
	}
	if (!Number.isFinite(endTime) || endTime < 0) {
		throw new Error("Invalid recording duration")
	}
	const measures = Math.max(1, Math.ceil(tick(endTime) / barLength))
	if (measures > maxMeasures) {
		throw new Error("Recording is too long for MusicXML export")
	}
	const tempoTicks = tempos.map((t) => ({ ...t, tick: tick(t.time) }))
	for (const { track, channel } of tracks.values()) {
		const events: SessionExportEvent[] = []
		const held = new Map<number, SessionExportEvent>()
		const notes: Array<{ start: number; end: number; key: number; velocity: number }> = []
		const voices: Array<typeof notes> = []
		for await (const e of eventsFor(manifest)) {
			if (e.track === track && e.channel === channel) {
				events.push(e)
			}
		}
		events.sort((a, b) => a.time - b.time || (a.sequence ?? 0) - (b.sequence ?? 0))
		const finish = (e: SessionExportEvent, time: number) => {
			if (time <= e.time) {
				return
			}
			if (!Number.isInteger(e.note) || e.note < 0 || e.note > 127) {
				throw new Error("Invalid saved note pitch")
			}
			const start = tick(e.time)
			const end = Math.max(start + 1, tick(time))
			notes.push({ start, end, key: e.note, velocity: e.velocity })
		}
		for (const e of events) {
			if (e.type !== "noteOn" && e.type !== "noteOff") {
				continue
			}
			const previous = held.get(e.note)
			if (previous) {
				finish(previous, e.time)
				held.delete(e.note)
			}
			if (e.type === "noteOn" && e.velocity > 0) {
				held.set(e.note, e)
			}
		}
		for (const e of held.values()) {
			finish(e, endTime)
		}
		notes.sort((a, b) => a.start - b.start || a.key - b.key)
		for (const note of notes) {
			let voice = voices.find((lane) => lane[lane.length - 1].end <= note.start)
			if (!voice) {
				voice = []
				voices.push(voice)
			}
			voice.push(note)
		}
		if (!voices.length) {
			voices.push([])
		}
		const id = `P${parts.length + 1}`
		const name = xmlText(manifest.tracks?.[track]?.name ?? `Track ${track}`)
		const program = manifest.tracks?.[track]?.program
		definitions.push(
			`<score-part id="${id}"><part-name>${name}</part-name><score-instrument id="${id}I"><instrument-name>${name}</instrument-name></score-instrument><midi-instrument id="${id}I"><midi-channel>${channel + 1}</midi-channel>${Number.isInteger(program) && program! >= 0 && program! < 128 ? `<midi-program>${program! + 1}</midi-program>` : ""}</midi-instrument></score-part>`
		)
		const bars: string[] = []
		const indices = voices.map(() => 0)
		for (let bar = 0; bar < measures; bar++) {
			const start = bar * barLength
			const end = start + barLength
			const content: string[] = []
			if (!bar) {
				content.push(
					`<attributes><divisions>${divisions}</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>`
				)
			}
			for (const t of tempoTicks) {
				if (t.tick >= start && t.tick < end) {
					content.push(
						`<direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${t.bpm}</per-minute></metronome></direction-type><offset sound="yes">${t.tick - start}</offset><sound tempo="${t.bpm}"/></direction>`
					)
				}
			}
			voices.forEach((voice, v) => {
				if (v) {
					content.push(`<backup><duration>${barLength}</duration></backup>`)
				}
				let cursor = start
				while (indices[v] < voice.length) {
					const note = voice[indices[v]]
					if (note.start >= end) {
						break
					}
					const from = Math.max(start, note.start)
					const to = Math.min(end, note.end)
					content.push(restXml(from - cursor, v + 1))
					const ties = [
						...(note.start < start ? ["stop"] : []),
						...(note.end > end ? ["start"] : [])
					]
					content.push(
						`<note dynamics="${(note.velocity / 127) * 100}">${pitchXml(note.key)}<duration>${to - from}</duration>${ties.map((t) => `<tie type="${t}"/>`).join("")}<voice>${v + 1}</voice>${ties.length ? `<notations>${ties.map((t) => `<tied type="${t}"/>`).join("")}</notations>` : ""}</note>`
					)
					cursor = to
					if (note.end > end) {
						break
					}
					indices[v]++
				}
				content.push(restXml(end - cursor, v + 1))
			})
			bars.push(`<measure number="${bar + 1}">${content.join("")}</measure>`)
		}
		parts.push(`<part id="${id}">${bars.join("")}</part>`)
	}
	const software = xmlText(options.software ?? "Audiobus")
	return new Blob(
		[
			`<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0"><work><work-title>${xmlText(options.title ?? "Audiobus recording")}</work-title></work><identification><encoding><software>${software}</software></encoding></identification><part-list>${definitions.join("")}</part-list>${parts.join("")}</score-partwise>`
		],
		{ type: "application/vnd.recordare.musicxml+xml" }
	)
}

export async function createMXLFromAudioEventRecording(
	recording: NoteRecording,
	timer: { readonly BPM: number },
	options?: MusicXMLExportOptions
): Promise<Blob> {
	const xml = await createMusicXMLFromAudioEventRecording(recording, timer, options)
	const archive = zipSync({
		mimetype: [strToU8("application/vnd.recordare.musicxml"), { level: 0 }],
		"META-INF/container.xml": strToU8(
			'<?xml version="1.0" encoding="UTF-8"?><container><rootfiles><rootfile full-path="score.musicxml" media-type="application/vnd.recordare.musicxml+xml"/></rootfiles></container>'
		),
		"score.musicxml": strToU8(await xml.text())
	})
	return new Blob([Uint8Array.from(archive).buffer], {
		type: "application/vnd.recordare.musicxml"
	})
}

/** Compressed MusicXML from a song */
export function createMXLFromSong(
	song: SongSource,
	options?: MusicXMLExportOptions
): Promise<Blob> {
	return createMXLFromAudioEventRecording(
		{ name: song.name, events: [], duration: 0, song },
		{ BPM: song.tempos[0].bpm },
		options
	)
}
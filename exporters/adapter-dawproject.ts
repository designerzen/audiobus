import { zipSync, strToU8 } from "fflate"
import { escapeXML, type NoteRecording } from "../formats/note-sequence"
import { normalizeSong, songFromRecording, type SongSource } from "../formats/song-source"

export interface DawProjectExportOptions {
	applicationName?: string
	applicationVersion?: string
	title?: string
	wrapClips?: boolean
}

export interface SessionExportEvent {
	type: string
	time: number
	sequence?: number
	track: string | number
	channel: number
	note: number
	velocity: number
}

export interface SessionExportManifest {
	durationMs?: number
	tempoMap?: ReadonlyArray<{ time: number; bpm: number }>
	tracks?: Record<string | number, { name?: string; program?: number }>
}

export interface SessionDawProjectOptions extends DawProjectExportOptions {
	endTime?: number
	tempoMap?: ReadonlyArray<{ time: number; bpm: number }>
}

const xmlText = (value: unknown): string =>
	escapeXML(String(value).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, ""))

/** DAWproject archive from the recording at the timer's tempo */
export function createDawProjectFromAudioEventRecording(
	recording: NoteRecording,
	timer: { readonly BPM: number },
	options?: DawProjectExportOptions
): Promise<Blob> {
	return createDawProjectFromSong(recording.song ?? songFromRecording(recording, timer), options)
}

/** DAWproject archive with named tracks, tempo and meter automation; times are seconds. */
export async function createDawProjectFromSong(
	source: SongSource,
	options: DawProjectExportOptions = {}
): Promise<Blob> {
	const song = normalizeSong(source)
	const appName = xmlText(options.applicationName ?? "Harmoneasy")
	const appVersion = xmlText(options.applicationVersion ?? "1.0")
	const title = xmlText(options.title ?? song.name)
	const wrapClips = options.wrapClips ?? true
	const songEnd = Math.max(
		0,
		...song.tracks.flatMap((track) => track.notes.map((note) => note.start + note.duration))
	)
	const tracks = song.tracks
		.map(
			(track, i) =>
				`<Track id="track-${i}" name="${xmlText(track.name)}" contentType="notes" loaded="true"><Channel id="channel-${i}" role="regular" audioChannels="2" destination="master"/></Track>`
		)
		.join("")
	const lanes = song.tracks
		.map((track, i) => {
			const noteElements = track.notes
				.map((note) => {
					const release =
						"releaseVelocity" in note && typeof note.releaseVelocity === "number"
							? ` rel="${note.releaseVelocity / 127}"`
							: ""
					return `<Note time="${note.start}" duration="${note.duration}" key="${note.number}" channel="${note.channel - 1}" vel="${note.velocity / 127}"${release}/>`
				})
				.join("")
			const notesBlock = `<Notes timeUnit="seconds">${noteElements}</Notes>`
			const inner = wrapClips
				? `<Clips><Clip time="0" duration="${songEnd}" contentTimeUnit="seconds" playStart="0">${notesBlock}</Clip></Clips>`
				: notesBlock
			return `<Lanes track="track-${i}">${inner}</Lanes>`
		})
		.join("")
	const tempo = `<TempoAutomation timeUnit="seconds" unit="bpm"><Target parameter="tempo"/>${song.tempos.map((t) => `<RealPoint time="${t.time}" value="${t.bpm}" interpolation="hold"/>`).join("")}</TempoAutomation>`
	const meter = `<TimeSignatureAutomation timeUnit="seconds"><Target parameter="meter"/>${song.meters.map((m) => `<TimeSignaturePoint time="${m.time}" numerator="${m.numerator}" denominator="${m.denominator}"/>`).join("")}</TimeSignatureAutomation>`
	const xml = `<?xml version="1.0" encoding="UTF-8"?><Project version="1.0"><Application name="${appName}" version="${appVersion}"/><Transport><Tempo id="tempo" unit="bpm" value="${song.tempos[0].bpm}"/><TimeSignature id="meter" numerator="${song.meters[0].numerator}" denominator="${song.meters[0].denominator}"/></Transport><Structure>${tracks}<Track id="master-track" name="Master" contentType="audio"><Channel id="master" role="master" audioChannels="2"/></Track></Structure><Arrangement>${meter}${tempo}<Lanes timeUnit="seconds">${lanes}</Lanes></Arrangement></Project>`
	const metadata = `<?xml version="1.0" encoding="UTF-8"?><MetaData><Title>${title}</Title></MetaData>`
	const bytes = zipSync({ "project.xml": strToU8(xml), "metadata.xml": strToU8(metadata) })
	return new Blob([Uint8Array.from(bytes).buffer], { type: "application/zip" })
}

/**
 * Streaming session-to-DAWproject exporter: reads one track at a time from an async iterable
 * so long recordings stay bounded in memory, pairing noteOn/noteOff events with release velocity.
 */
export async function createSessionDAWProject(
	manifest: SessionExportManifest,
	eventsFor: (manifest: SessionExportManifest) => AsyncIterable<SessionExportEvent>,
	options: SessionDawProjectOptions = {}
): Promise<Blob> {
	const tracks = new Set<string | number>()
	const structure: string[] = []
	const lanes: string[] = []
	let endTime = options.endTime ?? manifest.durationMs ?? 0
	for await (const event of eventsFor(manifest)) {
		if (!Number.isFinite(event.time) || event.time < 0) {
			throw new Error("Invalid saved note timestamp")
		}
		endTime = Math.max(endTime, event.time)
		if (event.type === "noteOn" && event.velocity > 0) {
			tracks.add(event.track)
		}
	}
	if (!Number.isFinite(endTime) || endTime < 0) {
		throw new Error("Invalid recording duration")
	}
	for (const track of tracks) {
		const events: SessionExportEvent[] = []
		const held = new Map<string, SessionExportEvent>()
		const notes: string[] = []
		for await (const event of eventsFor(manifest)) {
			if (event.track === track) {
				events.push(event)
			}
		}
		events.sort((a, b) => a.time - b.time || (a.sequence ?? 0) - (b.sequence ?? 0))
		const finish = (event: SessionExportEvent, time: number, release = 0) => {
			if (time <= event.time) {
				return
			}
			notes.push(
				`<Note time="${event.time / 1000}" duration="${(time - event.time) / 1000}" channel="${event.channel}" key="${event.note}" vel="${event.velocity / 127}" rel="${release / 127}"/>`
			)
		}
		for (const event of events) {
			if (event.type !== "noteOn" && event.type !== "noteOff") {
				continue
			}
			const key = `${event.channel}:${event.note}`
			const previous = held.get(key)
			if (previous) {
				finish(previous, event.time, event.type === "noteOff" ? event.velocity : 0)
				held.delete(key)
			}
			if (event.type === "noteOn" && event.velocity > 0) {
				held.set(key, event)
			}
		}
		for (const event of held.values()) {
			finish(event, endTime)
		}
		const name = xmlText(manifest.tracks?.[track]?.name ?? `Track ${track}`)
		structure.push(
			`<Track id="track${track}" name="${name}" contentType="notes" loaded="true"><Channel id="channel${track}" role="regular" audioChannels="2" destination="master"/></Track>`
		)
		lanes.push(
			`<Lanes track="track${track}"><Clips><Clip time="0" duration="${endTime / 1000}" contentTimeUnit="seconds" playStart="0"><Notes timeUnit="seconds">${notes.join("")}</Notes></Clip></Clips></Lanes>`
		)
	}
	const tempoMap = [
		...new Map(
			[{ time: 0, bpm: 120 }, ...(options.tempoMap ?? manifest.tempoMap ?? [])].map((t) => [
				t.time,
				t
			])
		).values()
	].sort((a, b) => a.time - b.time)
	for (const tempo of tempoMap) {
		if (
			!Number.isFinite(tempo.time) ||
			tempo.time < 0 ||
			!Number.isFinite(tempo.bpm) ||
			tempo.bpm <= 0
		) {
			throw new Error("Invalid recorded tempo")
		}
	}
	const initialTempo = tempoMap.filter((t) => t.time === 0).at(-1)!.bpm
	const automation = tempoMap
		.map((t) => `<RealPoint time="${t.time / 1000}" value="${t.bpm}" interpolation="hold"/>`)
		.join("")
	const appName = xmlText(options.applicationName ?? "Audiobus")
	const appVersion = xmlText(options.applicationVersion ?? "1.0")
	const project = `<?xml version="1.0" encoding="UTF-8"?><Project version="1.0"><Application name="${appName}" version="${appVersion}"/><Transport><Tempo id="tempo" unit="bpm" value="${initialTempo}"/></Transport><Structure>${structure.join("")}<Track name="Master" contentType="audio"><Channel id="master" role="master" audioChannels="2"/></Track></Structure><Arrangement><Lanes timeUnit="seconds">${lanes.join("")}</Lanes><TempoAutomation timeUnit="seconds" unit="bpm"><Target parameter="tempo"/>${automation}</TempoAutomation></Arrangement></Project>`
	const metadata = `<?xml version="1.0" encoding="UTF-8"?><MetaData><Title>${xmlText(options.title ?? "Audiobus recording")}</Title></MetaData>`
	const bytes = zipSync({ "project.xml": strToU8(project), "metadata.xml": strToU8(metadata) })
	return new Blob([Uint8Array.from(bytes).buffer], { type: "application/zip" })
}
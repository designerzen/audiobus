import { Midi } from "@tonejs/midi"
import AudioCommand from "../commands/audio-command"
import { NOTE_ON, NOTE_OFF, CONTROL_CHANGE, PROGRAM_CHANGE, PITCH_BEND } from "../commands/commands"
import type { IAudioCommand } from "../commands/audio-command-interface"
import { parseLilyPond } from "../formats/lilypond"
import { songMIDI } from "../formats/song-midi"
import { midiLyrics, type LyricsTrack, type MelodyPart } from "../formats/lyrics"

const lyricsOf = new WeakMap<Midi, LyricsTrack>()

/** Read the lyrics a MIDI file sings along to (a .kar file's words) and keep them with it. */
export function readMidiFileLyrics(
	midi: Midi,
	bytes: ArrayBuffer | Uint8Array
): LyricsTrack | undefined {
	const track = midiLyrics(bytes, (ticks) => midi.header.ticksToSeconds(ticks))
	if (track) {
		lyricsOf.set(midi, track)
	}
	return track
}

/** The lyrics a loaded MIDI file carries, if it has any. */
export const midiFileLyrics = (midi: Midi): LyricsTrack | undefined => lyricsOf.get(midi)

/** Each track's notes, for finding the tune that words are sung to. */
export const midiParts = (midi: Midi): MelodyPart[] =>
	midi.tracks.map((track) => ({
		name: track.name,
		drums: track.channel === 9 || track.instrument.percussion,
		notes: track.notes.map((note) => ({
			start: note.time,
			end: note.time + note.duration,
			pitch: note.midi
		}))
	}))

export interface SongEvent {
	at: number
	track: number
	voice?: string
	command: IAudioCommand
}
export interface MidiSong {
	midi: Midi
	events: SongEvent[]
	duration: number
	channels: number[]
}

/** Keep score identity separate from the controller that requests its performance. */
export function midiSong(midi: Midi): MidiSong {
	const events: SongEvent[] = []
	const channels = new Set<number>()
	midi.tracks.forEach((track, index) => {
		const channel = track.channel + 1
		if (track.notes.length) {
			channels.add(channel)
		}
		const add = (at: number, values: Partial<IAudioCommand>, voice?: string) => {
			events.push({
				at,
				track: index,
				voice,
				command: Object.assign(new AudioCommand(), {
					channel,
					from: `song:track:${index}`,
					startAt: at,
					time: at,
					...values
				})
			})
		}
		// Instruments apply before the first note, including on every loop.
		if (track.notes.length) {
			add(0, { type: PROGRAM_CHANGE, value: track.instrument.number })
		}
		track.notes.forEach((note, n) => {
			const voice = `${index}:${n}`
			add(
				note.time,
				{ type: NOTE_ON, number: note.midi, velocity: Math.round(note.velocity * 127) },
				voice
			)
			add(
				note.time + note.duration,
				{
					type: NOTE_OFF,
					number: note.midi,
					velocity: Math.round(note.noteOffVelocity * 127)
				},
				voice
			)
		})
		for (const [number, changes] of Object.entries(track.controlChanges)) {
			for (const change of changes) {
				add(change.time, {
					type: CONTROL_CHANGE,
					number: Number(number),
					value: Math.round(change.value * 127)
				})
			}
		}
		for (const bend of track.pitchBends) {
			add(bend.time, {
				type: PITCH_BEND,
				value: Math.max(0, Math.min(16383, Math.round((bend.value + 1) * 8192)))
			})
		}
	})
	// Stable ordering: setup, releases, then attacks at a shared timestamp.
	const priority = (command: IAudioCommand) =>
		command.type === NOTE_ON ? 2 : command.type === NOTE_OFF ? 1 : 0
	events.sort((a, b) => a.at - b.at || priority(a.command) - priority(b.command))
	return {
		midi,
		events,
		duration: events.reduce((duration, e) => Math.max(duration, e.at), midi.duration),
		channels: [...channels].sort((a, b) => a - b)
	}
}

export async function loadMidi(url: string): Promise<Midi> {
	const resolved = /^(?:[a-z][a-z\d+.-]*:|\/)/i.test(url)
		? url
		: `${import.meta.env?.BASE_URL ?? "/"}${url}`
	const response = await fetch(resolved)
	if (!response.ok) {
		throw new Error(`Failed to fetch MIDI file: ${response.statusText}`)
	}
	const buffer = await response.arrayBuffer()
	const bytes = new Uint8Array(buffer)
	const isLilyPond =
		/\.i?ly(?:[?#]|$)/i.test(resolved) ||
		/^data:text\/(?:plain|x-lilypond)/i.test(resolved) ||
		(bytes.length >= 4 &&
			!(bytes[0] === 0x4d && bytes[1] === 0x54 && bytes[2] === 0x68 && bytes[3] === 0x64) &&
			/\\(?:version|score|relative|absolute|header)\b/.test(
				new TextDecoder().decode(bytes.subarray(0, 2048))
			))
	const midi = isLilyPond
		? songMIDI(
				parseLilyPond(
					new TextDecoder().decode(bytes),
					resolved.split("/").pop()?.split(/[?#]/)[0] || "score.ly"
				).song
			)
		: new Midi(buffer)
	if (!isLilyPond) {
		readMidiFileLyrics(midi, bytes)
	}
	if (!midi.tracks.some((track) => track.notes.length)) {
		throw new Error("MIDI file contains no playable notes")
	}
	return midi
}
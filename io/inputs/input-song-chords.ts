import NoteInput from "./note-input"
import {
	isSongChord,
	songChordName,
	songChordNotes,
	songChords,
	type SongChord
} from "../../analysis/song-chords"
import { ANALYSIS_SAMPLE_RATE } from "../../analysis/essentia-features"
import { bounded, changed, devicePanel, gadgetFile, numberControl } from "../device-controls"
import { AUDIO_MEDIA_ACCEPT, decodeAudioMedia } from "../media/audio-media"
import { MAX_AUDIO_LOOP_BYTES } from "../media/audio-limits"

const MAX_LOOP_BEATS = 1024

/** Plays the chords recognised in a song, on its beats and at the project tempo. */
export default class InputSongChords extends NoteInput {
	#playing = false
	#beat = 0
	#lastTime?: number
	#current?: SongChord
	#sounding: number[] = []
	#analysis?: AbortController
	#gui?: HTMLElement
	#chart?: HTMLOListElement
	#status?: HTMLElement

	get name(): string {
		return this.options.fileName ? `Song Chords: ${this.options.fileName}` : "Song Chords"
	}
	get description(): string {
		return "Plays the chords of a song you load, in time with the transport"
	}
	hasMidiInput(): boolean {
		return true
	}
	get chords(): readonly SongChord[] {
		return this.options.chords
	}

	constructor(options: Record<string, any> = {}) {
		super({
			...options,
			chords: Array.isArray(options.chords) ? options.chords.filter(isSongChord) : [],
			octave: Math.round(bounded(options.octave, 3, 0, 7)),
			velocity: Math.round(bounded(options.velocity, 90, 1, 127)),
			// 0 plays the whole song once
			loopBeats: Math.round(bounded(options.loopBeats, 0, 0, MAX_LOOP_BEATS))
		})
		this.setAsConnected()
	}

	startClock(): void {
		this.stopClock()
		// Joins a running transport where it is, in step with loops and the session progression
		this.#beat = bounded(this.options.getBeat?.(), 0, 0, Number.MAX_SAFE_INTEGER)
		this.#playing = true
	}
	stopClock(): void {
		this.#playing = false
		this.#rewind()
	}
	#rewind(): void {
		this.#beat = 0
		this.#lastTime = undefined
		this.#play(undefined)
	}
	updateTime(now: number): void {
		if (!this.isConnected || !this.#playing || !Number.isFinite(now)) {
			return
		}
		const elapsed = Math.max(0, now - (this.#lastTime ?? now))
		this.#lastTime = now
		// Counting beats, rather than seconds from the start, follows tempo changes while playing
		this.#beat += (elapsed * bounded(this.options.getBpm?.(), 120, 1, 1000)) / 60
		const { loopBeats } = this.options
		// The tolerance keeps rounding from starting a chord one tick late
		const beat = (loopBeats ? this.#beat % loopBeats : this.#beat) + 1e-6
		this.#play(this.chords.find(({ start, beats }) => beat >= start && beat < start + beats))
	}
	#play(chord: SongChord | undefined): void {
		if (chord === this.#current) {
			return
		}
		this.#current = chord
		for (const note of this.#sounding) {
			this.noteOff(note)
		}
		this.#sounding = chord ? songChordNotes(chord, this.options.octave) : []
		for (const note of this.#sounding) {
			this.noteOn(note, this.options.velocity)
		}
		this.#markCurrent()
	}

	/** Recognise the chords of an audio file here in the browser and keep them with the project. */
	async loadSong(file: File): Promise<void> {
		this.#analysis?.abort()
		const analysis = (this.#analysis = new AbortController())
		const { signal } = analysis
		try {
			if (file.size > MAX_AUDIO_LOOP_BYTES) {
				throw new Error("Choose an audio file of at most 64 MB")
			}
			this.#announce(`Reading ${file.name}…`)
			const buffer = await decodeAudioMedia(
				new OfflineAudioContext(2, 1, ANALYSIS_SAMPLE_RATE),
				await file.arrayBuffer()
			)
			signal.throwIfAborted()
			this.#announce(`Finding the beats and chords of ${file.name}…`)
			const [{ analyseAudioBuffer }, { recogniseChords }] = await Promise.all([
				import("../../analysis/essentia-client"),
				import("../../analysis/chord-client")
			])
			const [track, classes] = await Promise.all([
				analyseAudioBuffer(buffer),
				recogniseChords(buffer, { signal })
			])
			signal.throwIfAborted()
			const chords = songChords(classes, track)
			if (!chords.length) {
				throw new Error(`No chords were found in ${file.name}`)
			}
			this.#rewind()
			Object.assign(this.options, { chords, fileName: file.name, loopBeats: 0 })
			changed(this)
			this.#refresh()
		} catch (error) {
			if (!signal.aborted) {
				this.#announce(error instanceof Error ? error.message : String(error))
			}
		}
	}
	#announce(message: string): void {
		if (this.#status) {
			this.#status.textContent = message
		}
	}
	#refresh(): void {
		this.#announce(
			this.chords.length
				? `${this.chords.length} chords from ${this.options.fileName ?? "a song"}. Restart the transport to play them.`
				: "Choose a song to find its chords. It is analysed on this device and never uploaded."
		)
		this.#chart?.replaceChildren(
			...this.chords.map((chord) => {
				const item = document.createElement("li")
				item.textContent = `${songChordName(chord)} × ${chord.beats}`
				return item
			})
		)
		this.#markCurrent()
	}
	#markCurrent(): void {
		if (!this.#chart) {
			return
		}
		this.#chart.querySelector("[aria-current]")?.removeAttribute("aria-current")
		if (this.#current) {
			this.#chart.children[this.chords.indexOf(this.#current)]?.setAttribute(
				"aria-current",
				"true"
			)
		}
	}

	async createGui(): Promise<HTMLElement> {
		if (this.#gui) {
			return this.#gui
		}
		const panel = devicePanel()
		this.#status = document.createElement("p")
		this.#status.setAttribute("role", "status")
		this.#chart = document.createElement("ol")
		this.#chart.className = "song-chords-chart"
		this.#chart.setAttribute("aria-label", "Chords and their length in beats")
		const style = document.createElement("style")
		style.textContent = `.song-chords-chart{display:flex;flex-wrap:wrap;gap:.25rem .75rem;max-block-size:12rem;overflow:auto;margin:0;padding:.25rem;list-style:none}
.song-chords-chart [aria-current]{font-weight:700;text-decoration:underline}`
		const { host } = gadgetFile("Choose a song", AUDIO_MEDIA_ACCEPT, ([file]) => {
			void this.loadSong(file)
		})
		panel.append(style, host, this.#status, this.#chart)
		for (const [key, title, min, max] of [
			["octave", "Octave", 0, 7],
			["velocity", "Velocity", 1, 127],
			["loopBeats", "Repeat after (beats, 0 plays once)", 0, MAX_LOOP_BEATS]
		] as const) {
			numberControl(panel, title, this.options[key], min, max, (value) => {
				this.options[key] = value
				changed(this)
			})
		}
		this.#refresh()
		return (this.#gui = panel)
	}
	async destroyGui(): Promise<void> {
		this.#gui?.remove()
		this.#gui = undefined
		this.#status = undefined
		this.#chart = undefined
	}
	async connect(): Promise<void> {
		this.setAsConnected()
	}
	async disconnect(): Promise<void> {
		this.#rewind()
		this.setAsDisconnected()
	}
	destroy(): void {
		this.#analysis?.abort()
		this.stopClock()
		this.setAsDisconnected()
		void this.destroyGui()
	}
}
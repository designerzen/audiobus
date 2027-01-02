import AbstractInput from "./abstract-input"
import AudioCommand from "../../commands/audio-command"
import { LYRIC, NOTE_ON } from "../../commands/commands"
import {
	LYRICS_FILE_EXTENSIONS,
	commandParts,
	lyricCommands,
	melodyOf,
	readLyrics,
	type LyricsTrack
} from "../../formats/lyrics"
import {
	EVENT_CHANGE,
	EVENT_CLICK,
	EVENT_CONFIGURATION_CHANGED
} from "../../events/event-constants"
import type { IAudioCommand } from "../../commands/audio-command-interface"

/** At a shared time a lyric comes first, so a word shows as its note starts; the rest keep their order. */
const ORDER = (command: IAudioCommand) => (command.type === LYRIC ? 0 : 1)

/**
 * A saved tune, armed at the first transport tick and rewound when stopped. With lyrics (a
 * lyrics file, or a karaoke file's own words) each syllable plays as a lyric command when it is
 * sung, for a Lyrics output to show.
 */
export default class InputMIDIFile extends AbstractInput {
	#notes: IAudioCommand[]
	#commands: IAudioCommand[] = []
	#lyrics?: LyricsTrack
	#lyricsError = ""
	#cursor = 0
	#startedAt: number | undefined
	#now = 0
	#playing = false
	#gui?: { refresh(): void }
	get name() {
		return this.options.fileName || "MIDI File"
	}
	get description() {
		return "Loaded MIDI tune, with its lyrics if it has any; use transport Play to start and Stop to rewind"
	}
	/** The words sung with the tune, timed, if it has any. */
	get lyrics(): LyricsTrack | undefined {
		return this.#lyrics
	}
	hasMidiInput() {
		return true
	}

	constructor(options: Record<string, any> = {}) {
		super(options)
		this.#notes = (options.commands ?? [])
			.map((data: Partial<IAudioCommand>) => {
				if (!Number.isFinite(data.startAt) || data.startAt! < 0) {
					throw new Error("Invalid MIDI event time")
				}
				return Object.assign(new AudioCommand(), data)
			})
			.filter((command: IAudioCommand) => command.type !== LYRIC)
		this.#readLyrics()
		this.setAsConnected()
	}

	/** Lyrics are kept as their file's text; a file that cannot be read leaves the tune without. */
	#readLyrics(): void {
		const text = typeof this.options.lyrics === "string" ? this.options.lyrics : ""
		this.#lyricsError = ""
		this.#lyrics = undefined
		if (text.trim()) {
			try {
				const track = readLyrics(text, {
					name: this.options.lyricsName,
					melody: melodyOf(commandParts(this.#notes))
				})
				this.#lyrics = track.lines.length ? track : undefined
				if (!this.#lyrics) {
					this.#lyricsError = "The lyrics file has no words to sing."
				}
			} catch (error) {
				this.#lyricsError = `The lyrics could not be read: ${(error as Error).message}`
			}
		}
		const lyrics = this.#lyrics ? lyricCommands(this.#lyrics, this.name) : []
		this.#commands = [...this.#notes, ...lyrics].sort(
			(a, b) => a.startAt - b.startAt || ORDER(a) - ORDER(b)
		)
		// playing on: carry on from the same moment in the song
		const elapsed = this.#startedAt === undefined ? -Infinity : this.#now - this.#startedAt
		this.#cursor = this.#commands.findIndex((command) => command.startAt > elapsed)
		if (this.#cursor < 0) {
			this.#cursor = this.#commands.length
		}
	}

	/**
	 * Sing a lyrics file's words with the tune: LRC, SRT and WebVTT keep their own times, and plain
	 * text is sung a syllable a note of the tune's melody. No text takes the words away.
	 */
	setLyrics(text: string | undefined, name?: string): void {
		this.options.lyrics = text?.trim() ? text : undefined
		this.options.lyricsName = this.options.lyrics ? name : undefined
		this.#readLyrics()
		this.dispatchEvent(new Event(EVENT_CONFIGURATION_CHANGED))
		this.#gui?.refresh()
	}

	updateTime(now: number): void {
		this.#now = now
		if (!this.isConnected || !this.#playing) {
			return
		}
		this.#startedAt ??= now
		while (this.#cursor < this.#commands.length) {
			const source = this.#commands[this.#cursor]
			if (this.#startedAt + source.startAt > now) {
				break
			}
			const command = Object.assign(new AudioCommand(), source)
			command.startAt = this.#startedAt + source.startAt
			this.#cursor++
			this.dispatch(command)
		}
	}

	startClock(): void {
		this.#cursor = 0
		this.#startedAt = undefined
		this.#playing = true
	}
	stopClock(): void {
		this.#cursor = 0
		this.#startedAt = undefined
		this.#playing = false
	}
	async connect(): Promise<void> {
		this.setAsConnected()
	}
	async disconnect(): Promise<void> {
		this.stopClock()
		this.setAsDisconnected()
	}
	async createGui(): Promise<HTMLElement> {
		const panel = document.createElement("div")
		panel.className = "midi-file-input"
		const info = document.createElement("p")
		const words = document.createElement("p")
		words.setAttribute("role", "status")
		const choose = document.createElement("button")
		choose.type = "button"
		const remove = document.createElement("button")
		remove.type = "button"
		remove.textContent = "Remove lyrics"
		// the system file chooser: the button above opens it
		const file = document.createElement("input")
		file.type = "file"
		file.accept = LYRICS_FILE_EXTENSIONS.map((extension) => `.${extension}`).join(",")
		file.hidden = true
		choose.addEventListener(EVENT_CLICK, () => file.click())
		file.addEventListener(EVENT_CHANGE, async () => {
			const chosen = file.files?.[0]
			file.value = ""
			if (chosen) {
				this.setLyrics(await chosen.text(), chosen.name)
			}
		})
		remove.addEventListener(EVENT_CLICK, () => this.setLyrics(undefined))
		const refresh = () => {
			const notes = this.#notes.filter(
				(command) => command.type === NOTE_ON && command.velocity > 0
			).length
			info.textContent = notes
				? `${this.name}: ${notes} notes loaded. Use transport Stop, then Play to start the tune.`
				: "Drop a MIDI file onto the page to create an input with a tune loaded."
			const lyrics = this.#lyrics
			words.textContent =
				this.#lyricsError ||
				(lyrics
					? `Lyrics: ${lyrics.title ? `${lyrics.title}, ` : ""}${lyrics.lines.length} lines${this.options.lyricsName ? ` from ${this.options.lyricsName}` : ""}. A Lyrics output in this chain shows them.`
					: "No lyrics. Load an LRC, SRT, WebVTT or plain text file to sing along.")
			choose.textContent = lyrics ? "Load other lyrics…" : "Load lyrics file…"
			remove.hidden = !lyrics
		}
		this.#gui = { refresh }
		refresh()
		panel.append(info, words, choose, remove, file)
		return panel
	}
	destroy(): void {
		this.stopClock()
		this.setAsDisconnected()
	}
}
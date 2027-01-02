/**
 * Timed lyrics: a song's words with when each syllable is sung, in seconds from the start of the
 * song. They come from a karaoke MIDI file's lyric or text events (.kar), or from a lyrics file:
 * LRC (line or word timed), SRT, WebVTT, or plain text fitted to the melody one syllable a note.
 */
import AudioCommand from "../commands/audio-command"
import { LYRIC, NOTE_OFF, NOTE_ON } from "../commands/commands"
import type { IAudioCommand } from "../commands/audio-command-interface"

export interface LyricsSyllable {
	text: string
	start: number
	end: number
	/** Last syllable of its word: a space follows it in the line. */
	wordEnd: boolean
}

export interface LyricsLine {
	text: string
	start: number
	end: number
	syllables: LyricsSyllable[]
	/** Lines of one verse or chorus share a paragraph. */
	paragraph: number
}

export interface LyricsTrack {
	title?: string
	artist?: string
	lines: LyricsLine[]
}

/** What a lyric command carries: the song's words, and the syllable now sung (-1: the line is next). */
export interface LyricCue {
	track: LyricsTrack
	line: number
	syllable: number
}

/** A melody note, for fitting untimed words to the tune. */
export interface MelodyNote {
	start: number
	end: number
}

/** A part of a song, for choosing the one the words are sung to. */
export interface MelodyPart {
	name?: string
	drums?: boolean
	notes: { start: number; end: number; pitch: number }[]
}

export type LyricsFormat = "lrc" | "subtitles" | "text"

/** Notes starting closer together than this are one onset (a chord), in seconds. */
const CHORD_WINDOW = 0.035
/** The last syllable of a line lights for this long at most. */
const LAST_SYLLABLE_SECONDS = 1
/** A syllable never lights for longer than this, whatever gap follows it. */
const MAX_SYLLABLE_SECONDS = 3
/** Untimed syllables of a timed line share its time, at most this long each. */
const SPREAD_SYLLABLE_SECONDS = 0.5
const HOLD = /^[-_~]$/

export const LYRICS_FILE_EXTENSIONS = ["lrc", "srt", "vtt", "txt"] as const

// ---------- syllables ----------

const VOWELS = "aeiouyàáâãäåæèéêëìíîïòóôõöøœùúûüýÿ"
const isVowel = (char: string | undefined) => !!char && VOWELS.includes(char)
const SCRIPT_SYLLABLES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

/**
 * A word cut into sung syllables, roughly: one a vowel group, a lone consonant between vowels
 * starting the next, a silent final e, "-ed" and "-es" folded in. A hyphen always cuts (and
 * stays), and words in scripts written a syllable a character are cut per character.
 */
export function splitSyllables(word: string): string[] {
	if (/[^-]-[^-]/.test(word)) {
		const parts = word.split("-").filter(Boolean)
		return parts.flatMap((part, index) => {
			const pieces = splitSyllables(part)
			if (index < parts.length - 1) {
				pieces[pieces.length - 1] += "-"
			}
			return pieces
		})
	}
	if (SCRIPT_SYLLABLES.test(word)) {
		return [...word].reduce<string[]>((pieces, char) => {
			if (SCRIPT_SYLLABLES.test(char) || !pieces.length) {
				pieces.push(char)
			} else {
				pieces[pieces.length - 1] += char
			}
			return pieces
		}, [])
	}
	const lower = word.toLowerCase()
	const groups: { start: number; end: number }[] = []
	for (let i = 0; i < lower.length; i++) {
		// y starting a word or a syllable is a consonant ("yes", "be-yond")
		const vowel = isVowel(lower[i]) && !(lower[i] === "y" && isVowel(lower[i + 1]))
		if (!vowel) {
			continue
		}
		const last = groups.at(-1)
		if (last && last.end === i) {
			last.end = i + 1
		} else {
			groups.push({ start: i, end: i + 1 })
		}
	}
	// two vowels sung apart: "pi-a-no", "li-on", but not "na-tion", "re-gion"
	for (let g = 0; g < groups.length; g++) {
		const { start, end } = groups[g]
		if (
			end - start === 2 &&
			/^(ia|io|iu|eo)$/.test(lower.slice(start, end)) &&
			!/[tscxg]/.test(lower[start - 1] ?? "")
		) {
			groups.splice(g, 1, { start, end: start + 1 }, { start: start + 1, end })
			g++
		}
	}
	if (groups.length > 1) {
		const last = groups.at(-1)!
		const tail = lower.slice(last.start).replace(/[^\p{L}']+$/u, "")
		const before = lower[last.start - 1] ?? ""
		// "time", "one" and "mile" end silent, "lit-tle" and "ta-ble" sing it
		const syllabicLe = before === "l" && !isVowel(lower[last.start - 2])
		const silentE =
			(tail === "e" && !syllabicLe) ||
			(tail === "ed" && !/[td]$/.test(before)) ||
			(tail === "es" && !/(s|x|z|ch|sh|c|g)$/.test(lower.slice(0, last.start)))
		if (silentE) {
			groups.pop()
		}
	}
	if (groups.length < 2) {
		return [word]
	}
	const cuts: number[] = []
	for (let g = 0; g < groups.length - 1; g++) {
		const a = groups[g].end
		const b = groups[g + 1].start
		const consonants = lower.slice(a, b)
		if (consonants.length <= 1) {
			cuts.push(a)
		} else if (consonants.length === 2) {
			cuts.push(/^(th|ch|sh|ph|wh|gh|qu|[bcdfgkpt][lr])$/.test(consonants) ? a : a + 1)
		} else {
			cuts.push(/(th|ch|sh|ph|[bcdfgkpt][lr]|st)$/.test(consonants) ? b - 2 : b - 1)
		}
	}
	const pieces: string[] = []
	let from = 0
	for (const cut of cuts) {
		pieces.push(word.slice(from, cut))
		from = cut
	}
	pieces.push(word.slice(from))
	return pieces.every((piece) => /[\p{L}\p{N}]/u.test(piece)) ? pieces : [word]
}

// ---------- building lines ----------

interface OpenSyllable {
	text: string
	start: number
	end?: number
	wordEnd: boolean
}
interface OpenLine {
	syllables: OpenSyllable[]
	paragraph: number
	/** When the line stops showing, if its source says. */
	end?: number
}

/** Collects syllables into lines and paragraphs as a lyric source is read in order. */
class LineBuilder {
	readonly lines: OpenLine[] = []
	#open?: OpenLine
	#paragraph = 0
	#paragraphPending = false

	get #last(): OpenSyllable | undefined {
		return this.#open?.syllables.at(-1)
	}

	/** A syllable, continuing the last one's word unless a word end came between them. */
	syllable(text: string, start: number, end?: number): void {
		if (!this.#open) {
			if (this.#paragraphPending && this.lines.length) {
				this.#paragraph++
			}
			this.#paragraphPending = false
			this.#open = { syllables: [], paragraph: this.#paragraph }
			this.lines.push(this.#open)
		}
		this.#open.syllables.push({ text, start, end, wordEnd: false })
	}

	/** Hold the last syllable's vowel over another note. */
	hold(end: number): void {
		const last = this.#last
		if (last) {
			last.end = end
		}
	}

	wordEnd(): void {
		const last = this.#last
		if (last) {
			last.wordEnd = true
		}
	}

	/** End the line being read, or at a time, the line last read: its last syllable holds till then. */
	lineEnd(at?: number): void {
		this.wordEnd()
		const line = this.#open ?? this.lines.at(-1)
		if (line && at !== undefined) {
			line.end = at
		}
		this.#open = undefined
	}

	paragraph(): void {
		this.lineEnd()
		this.#paragraphPending = true
	}

	/** Words and their syllables as a line's text: syllables join, words take a space. */
	static text(syllables: readonly { text: string; wordEnd: boolean }[]): string {
		return syllables
			.map((syllable, index) =>
				syllable.wordEnd && index < syllables.length - 1
					? `${syllable.text} `
					: syllable.text
			)
			.join("")
			.trim()
	}

	/** The lines read, each syllable lit until the next starts (the last a little while). */
	finish(): LyricsLine[] {
		this.lineEnd()
		const lines = this.lines
			.map((line) => ({
				...line,
				syllables: line.syllables.filter((syllable) => syllable.text)
			}))
			.filter((line) => line.syllables.length)
			.sort((a, b) => a.syllables[0].start - b.syllables[0].start)
		return lines.map((line, index) => {
			const nextLine = lines[index + 1]?.syllables[0].start ?? Infinity
			const stop = Math.min(nextLine, line.end ?? Infinity)
			const syllables = line.syllables.map((syllable, s) => {
				const next = line.syllables[s + 1]?.start
				const planned =
					syllable.end ??
					next ??
					(Number.isFinite(stop) && line.end !== undefined
						? stop
						: syllable.start + LAST_SYLLABLE_SECONDS)
				const end = Math.max(
					syllable.start,
					Math.min(planned, stop, syllable.start + MAX_SYLLABLE_SECONDS)
				)
				return {
					text: syllable.text,
					start: syllable.start,
					end,
					wordEnd: syllable.wordEnd
				}
			})
			syllables[syllables.length - 1].wordEnd = true
			return {
				text: LineBuilder.text(syllables),
				start: syllables[0].start,
				end: syllables.at(-1)!.end,
				syllables,
				paragraph: line.paragraph
			}
		})
	}
}

/** Add a run of words heard at once, spreading their syllables from start to end. */
function addWords(
	builder: LineBuilder,
	text: string,
	start: number,
	end: number,
	options: { joinsPrevious?: boolean } = {}
): void {
	const words = text.split(/\s+/).filter(Boolean)
	const pieces = words.map((word) => (HOLD.test(word) ? [] : splitSyllables(word)))
	const count = pieces.reduce((sum, word) => sum + Math.max(1, word.length), 0)
	const span = Math.max(0, end - start)
	const step = count ? Math.min(span / count, SPREAD_SYLLABLE_SECONDS) : 0
	let at = start
	words.forEach((word, w) => {
		if (HOLD.test(word)) {
			at += step
			builder.hold(at)
			return
		}
		if (w > 0 || (!options.joinsPrevious && /^\s/.test(text))) {
			builder.wordEnd()
		}
		for (const piece of pieces[w]) {
			builder.syllable(piece, at)
			at += step
		}
	})
	if (/\s$/.test(text)) {
		builder.wordEnd()
	}
}

// ---------- karaoke MIDI files ----------

export interface LyricEvent {
	ticks: number
	text: string
	/** lyric: a lyric meta event (FF 05). text: a text event (FF 01), as .kar files use. */
	kind: "lyric" | "text"
}

const decodeText = (bytes: Uint8Array): string => {
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
	} catch {
		// karaoke files from the 1990s are Windows Latin-1
		return new TextDecoder("windows-1252").decode(bytes)
	}
}

/** Every track's lyric and text meta events, read straight from a Standard MIDI File. */
export function readMidiLyricEvents(data: ArrayBuffer | Uint8Array): LyricEvent[][] {
	const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
	const tracks: LyricEvent[][] = []
	const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4))
	const u32 = (at: number) =>
		((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0
	// RIFF MIDI wraps the file: start at its header
	let at = 0
	while (at + 8 <= bytes.length && tag(at) !== "MThd") {
		at++
	}
	if (at + 8 > bytes.length) {
		return tracks
	}
	at += 8 + u32(at + 4)
	while (at + 8 <= bytes.length) {
		const kind = tag(at)
		const length = u32(at + 4)
		const start = at + 8
		const end = Math.min(bytes.length, start + length)
		at = start + length
		if (kind !== "MTrk") {
			continue
		}
		const events: LyricEvent[] = []
		let p = start
		let ticks = 0
		let status = 0
		const vlq = () => {
			let value = 0
			for (let i = 0; i < 4 && p < end; i++) {
				const byte = bytes[p++]
				value = (value << 7) | (byte & 0x7f)
				if (!(byte & 0x80)) {
					break
				}
			}
			return value
		}
		while (p < end) {
			ticks += vlq()
			let byte = bytes[p]
			if (byte & 0x80) {
				p++
			} else {
				// running status: this byte is the first data byte
				byte = status
			}
			if (byte === 0xff) {
				const type = bytes[p++]
				const size = vlq()
				if (type === 0x05 || type === 0x01) {
					events.push({
						ticks,
						text: decodeText(bytes.subarray(p, p + size)),
						kind: type === 0x05 ? "lyric" : "text"
					})
				}
				p += size
				if (type === 0x2f) {
					break
				}
			} else if (byte === 0xf0 || byte === 0xf7) {
				p += vlq()
			} else if (byte >= 0x80) {
				status = byte
				const high = byte & 0xf0
				p += high === 0xc0 || high === 0xd0 ? 1 : 2
			} else {
				break
			}
		}
		tracks.push(events)
	}
	return tracks
}

/**
 * Lyrics told as events: each may start a line ("/", "\r", "\n") or a paragraph ("\", or a blank
 * line). A space before or after an event's words ends a word and, in lyric events, a trailing
 * hyphen cuts one ("Twin-"); when no event is spaced at all, each event is a word of its own. A
 * .kar file's text events join syllables without hyphens, so a hyphen there is written, and its
 * "@" headers name the song.
 */
export function lyricsFromEvents(
	events: readonly { time: number; text: string }[],
	{ kar = false }: { kar?: boolean } = {}
): LyricsTrack {
	const headers = kar
	const builder = new LineBuilder()
	const titles: string[] = []
	const sung = events.filter((event) => !(headers && event.text.startsWith("@")))
	const spaced =
		sung.filter((event) => /^[ \t/\\]|[ \t]$|[^-]-[ \t]*$/.test(event.text)).length >=
		sung.length * 0.1
	let breaks = 0
	for (const { time, text } of events) {
		if (headers && text.startsWith("@")) {
			// .kar headers: @T title (twice: the song, then who made it), @L language, @I info
			if (text[1] === "T" && text.length > 2) {
				titles.push(text.slice(2).trim())
			}
			continue
		}
		for (const part of text.replace(/\r\n/g, "\n").split(/([\\/\r\n])/)) {
			if (part === "\\") {
				builder.paragraph()
				breaks = 0
			} else if (part === "/" || part === "\r" || part === "\n") {
				// two breaks with no words between them part a verse
				if (++breaks >= 2) {
					builder.paragraph()
				} else {
					builder.lineEnd()
				}
			} else if (part) {
				if (/^\s/.test(part) || !spaced) {
					builder.wordEnd()
				}
				const core = part.trim()
				if (!core) {
					continue
				}
				breaks = 0
				// "Twin-" continues its word on the next event: the hyphen only marks the cut
				const hyphenated = !kar && /[^-]-$/.test(core)
				const tokens = (hyphenated ? core.slice(0, -1) : core).split(/\s+/)
				tokens.forEach((token, index) => {
					if (index) {
						builder.wordEnd()
					}
					if (HOLD.test(token)) {
						builder.hold(time)
					} else {
						builder.syllable(token, time)
					}
				})
				if (/\s$/.test(part) || !spaced) {
					builder.wordEnd()
				}
			}
		}
	}
	return {
		title: titles[0] || undefined,
		artist: titles[1] || undefined,
		lines: builder.finish()
	}
}

/**
 * The lyrics a MIDI file sings along to, if it has any: its lyric events, or a .kar file's text
 * events, from whichever track carries the most of them.
 */
export function midiLyrics(
	data: ArrayBuffer | Uint8Array,
	ticksToSeconds: (ticks: number) => number
): LyricsTrack | undefined {
	const tracks = readMidiLyricEvents(data)
	const pick = (kind: LyricEvent["kind"]) =>
		tracks
			.map((events) =>
				events.filter((event) => event.kind === kind && !event.text.startsWith("@"))
			)
			.reduce<LyricEvent[]>(
				(best, events) => (events.length > best.length ? events : best),
				[]
			)
	const lyrics = pick("lyric")
	const text = pick("text")
	const kar = tracks.flat().some((event) => /^@K/.test(event.text))
	const useText = kar ? text.length >= lyrics.length : lyrics.length < 4 && text.length >= 8
	const chosen = useText ? text : lyrics
	if (chosen.length < 4) {
		return undefined
	}
	const headers = tracks.flat().filter((event) => event.text.startsWith("@"))
	const events = [...(useText ? headers : []), ...chosen]
		.sort((a, b) => a.ticks - b.ticks)
		.map((event) => ({ time: ticksToSeconds(event.ticks), text: event.text }))
	const track = lyricsFromEvents(events, { kar: useText })
	return track.lines.length ? track : undefined
}

// ---------- lyrics files ----------

const clock = (value: string): number => {
	const parts = value.replace(",", ".").split(":").map(Number)
	return parts.reduce((total, part) => total * 60 + part, 0)
}

const LRC_TIME = /\[(\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?)\]/g
const INLINE_TIME = /<(\d{1,2}(?::\d{1,2}){1,2}(?:[.,]\d{1,3})?)>/

/** Words with inline times ("<00:12.50>Twin<00:12.90>kle"): each run starts at its time. */
function addTimedRuns(
	builder: LineBuilder,
	text: string,
	start: number,
	end: number,
	offset = 0
): void {
	const parts = text.split(INLINE_TIME)
	// parts alternate text, time, text, time…: the first text starts with the line
	const runs: { text: string; at: number }[] = []
	for (let i = 0; i < parts.length; i += 2) {
		const at = i === 0 ? start : Math.max(0, clock(parts[i - 1]) - offset)
		if (parts[i]) {
			runs.push({ text: parts[i], at })
		}
	}
	runs.forEach((run, index) => {
		const until = runs[index + 1]?.at ?? end
		const joins = !/^\s/.test(run.text) && index > 0
		if (!joins) {
			builder.wordEnd()
		}
		addWords(builder, run.text, run.at, until, { joinsPrevious: joins })
	})
}

/** LRC lyrics: line times, word (or syllable) times in angle brackets, and [ti:] [ar:] [offset:]. */
export function parseLrc(text: string): LyricsTrack {
	const meta: Record<string, string> = {}
	const timed: { at: number; text: string; paragraph: number }[] = []
	let paragraph = 0
	let blank = false
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim()
		const tag = /^\[([a-z#]+):(.*)\]$/i.exec(line)
		if (tag && !/^\d/.test(tag[1])) {
			meta[tag[1].toLowerCase()] = tag[2].trim()
			continue
		}
		const times = [...line.matchAll(LRC_TIME)].map((match) => clock(match[1]))
		if (!times.length) {
			if (!line && timed.length) {
				blank = true
			}
			continue
		}
		if (blank) {
			paragraph++
			blank = false
		}
		const words = line.replace(LRC_TIME, "").trim()
		for (const at of times) {
			timed.push({ at, text: words, paragraph })
		}
	}
	const offset = Number(meta.offset) / 1000 || 0
	timed.sort((a, b) => a.at - b.at)
	const builder = new LineBuilder()
	let lastParagraph = timed[0]?.paragraph ?? 0
	timed.forEach((line, index) => {
		const start = Math.max(0, line.at - offset)
		const next = timed[index + 1]
		const end = next ? Math.max(start, next.at - offset) : start + 8
		if (line.paragraph !== lastParagraph) {
			builder.paragraph()
			lastParagraph = line.paragraph
		}
		if (!line.text) {
			// a time with no words ends the line before it
			builder.lineEnd(start)
			return
		}
		addTimedRuns(builder, line.text, start, end, offset)
		// shown until the next line; lit no longer than its words, unless a time ends it
		builder.lineEnd()
	})
	return {
		title: meta.ti || undefined,
		artist: meta.ar || undefined,
		lines: builder.finish()
	}
}

const CUE_TIME =
	/((?:\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3})/

/** SRT or WebVTT subtitles: each cue is a line, its syllables spread over the cue. */
export function parseSubtitles(text: string): LyricsTrack {
	const builder = new LineBuilder()
	let previousEnd = -Infinity
	for (const block of text.replace(/\r/g, "").split(/\n\s*\n/)) {
		const lines = block.split("\n")
		const timing = lines.findIndex((line) => CUE_TIME.test(line))
		if (timing < 0) {
			continue
		}
		const [, from, to] = CUE_TIME.exec(lines[timing])!
		const start = clock(from)
		const end = Math.max(start, clock(to))
		const words = lines
			.slice(timing + 1)
			.join(" ")
			// styling, not words: <i>, <c.name>, {\an8}; inline times stay
			.replace(/<(?!\d)[^>]*>|\{\\[^}]*\}/g, "")
			.trim()
		if (!words) {
			continue
		}
		if (start - previousEnd > 4 && previousEnd > -Infinity) {
			builder.paragraph()
		}
		addTimedRuns(builder, words, start, end)
		builder.lineEnd(end)
		previousEnd = end
	}
	return { lines: builder.finish() }
}

/** Plain words, untimed: each line's words in syllables, a blank line between paragraphs. */
export interface UntimedLyrics {
	title?: string
	lines: { paragraph: number; words: { syllables: string[]; holds: number[] }[] }[]
}

/**
 * Plain text lyrics. Blank lines part verses, and headings such as "[Chorus]" are left out. A
 * lone "-", "_" or "~" holds the syllable before it over one more note.
 */
export function parsePlainLyrics(text: string): UntimedLyrics {
	const lines: UntimedLyrics["lines"] = []
	let paragraph = 0
	let blank = false
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim()
		if (!line) {
			blank = lines.length > 0
			continue
		}
		// headings such as "[Chorus]" or "# Verse 2" are not sung
		if (/^\[[^\]]*\]$/.test(line) || line.startsWith("#")) {
			blank ||= lines.length > 0
			continue
		}
		if (blank) {
			paragraph++
			blank = false
		}
		const words: UntimedLyrics["lines"][number]["words"] = []
		for (const token of line.split(/\s+/)) {
			if (HOLD.test(token)) {
				const last = words.at(-1)
				if (last) {
					last.holds[last.holds.length - 1]++
				}
				continue
			}
			if (!/[\p{L}\p{N}]/u.test(token)) {
				continue
			}
			const syllables = splitSyllables(token)
			words.push({ syllables, holds: syllables.map(() => 0) })
		}
		if (words.length) {
			lines.push({ paragraph, words })
		}
	}
	return { lines }
}

/** A note this much longer than the melody's usual step ends a phrase. */
const PHRASE_END = 1.75

/** The melody cut into phrases where a note is held longer than the usual step. */
export function melodyPhrases(melody: readonly MelodyNote[]): MelodyNote[][] {
	const steps = melody.slice(1).map((note, i) => note.start - melody[i].start)
	const usual = [...steps].sort((a, b) => a - b)[Math.floor(steps.length / 2)] ?? 0
	const phrases: MelodyNote[][] = [[]]
	melody.forEach((note, i) => {
		phrases[phrases.length - 1].push(note)
		if (i < steps.length && usual > 0 && steps[i] >= usual * PHRASE_END) {
			phrases.push([])
		}
	})
	return phrases.filter((phrase) => phrase.length)
}

type UntimedLine = UntimedLyrics["lines"][number]
const unitsOf = (line: UntimedLine) =>
	line.words.flatMap((word) =>
		word.syllables.map((text, s) => ({
			text,
			holds: word.holds[s],
			wordStart: s === 0
		}))
	)

/** Whether the lyric's lines and the melody's phrases match well enough to sing a line a phrase. */
function linesFitPhrases(lines: readonly UntimedLine[], phrases: readonly MelodyNote[][]): boolean {
	if (lines.length < 2 || phrases.length < lines.length) {
		return false
	}
	const misses = lines.map((line, i) => {
		const sung = unitsOf(line).reduce((sum, unit) => sum + 1 + unit.holds, 0)
		return Math.abs(sung - phrases[i].length)
	})
	return (
		misses.every((miss) => miss <= 4) &&
		misses.filter((miss) => miss > 2).length <= lines.length / 5
	)
}

/**
 * Untimed words sung to a melody. When each line of words matches a phrase of the tune, a line is
 * sung a phrase: a syllable a note, a spare note holding the last syllable, a spare syllable
 * sharing a note. Otherwise the words run on a syllable a note onset. Either way a syllable
 * marked held takes the notes after its own.
 */
export function fitLyricsToMelody(
	lyrics: UntimedLyrics,
	melody: readonly MelodyNote[]
): LyricsTrack {
	const builder = new LineBuilder()
	const phrases = melodyPhrases(melody)
	const byPhrase = linesFitPhrases(lyrics.lines, phrases)
	let note = 0
	let paragraph = lyrics.lines[0]?.paragraph ?? 0
	lyrics.lines.forEach((line, l) => {
		if (line.paragraph !== paragraph) {
			builder.paragraph()
			paragraph = line.paragraph
		}
		const units = unitsOf(line)
		const notes = byPhrase ? phrases[l] : melody.slice(note)
		if (!notes.length) {
			return
		}
		const demand = units.reduce((sum, unit) => sum + 1 + unit.holds, 0)
		// more syllables than the phrase has notes: syllables inside the longest words share a
		// note with the one before ("di-a" in "diamond"), then the line's last ones do
		let excess = byPhrase ? demand - notes.length : 0
		const rides = new Set<number>()
		if (excess > 0) {
			const wordLength = units.map((_, i) => {
				let start = i
				while (start > 0 && !units[start].wordStart) {
					start--
				}
				let end = i + 1
				while (end < units.length && !units[end].wordStart) {
					end++
				}
				return end - start
			})
			const inside = units
				.map((_, i) => i)
				.filter((i) => !units[i].wordStart)
				.sort((a, b) => wordLength[b] - wordLength[a] || a - b)
			for (const i of inside) {
				if (excess-- <= 0) {
					break
				}
				rides.add(i)
			}
			for (let i = units.length - 1; excess > 0 && i > 0; i--) {
				if (!rides.has(i)) {
					rides.add(i)
					excess--
				}
			}
		}
		const placed: { unit: (typeof units)[number]; from: number; to: number }[] = []
		let at = 0
		units.forEach((unit, i) => {
			const before = placed[i - 1]
			if (rides.has(i) && before) {
				placed.push({ unit, from: before.from, to: before.to })
				return
			}
			placed.push({ unit, from: at, to: at + unit.holds })
			at += 1 + unit.holds
		})
		if (byPhrase && placed.length) {
			// spare notes hold the line's last syllable
			placed[placed.length - 1].to = Math.max(placed[placed.length - 1].to, notes.length - 1)
		}
		placed.forEach(({ unit, from, to }, u) => {
			const first = notes[from]
			if (!first) {
				return
			}
			// syllables sharing a note split it between them
			const sharing = placed.filter((other) => other.from === from)
			const share = sharing.indexOf(placed[u])
			const span = (first.end - first.start) / sharing.length
			const start = first.start + share * span
			const end =
				sharing.length > 1 && to === from
					? start + span
					: notes[Math.min(to, notes.length - 1)].end
			if (unit.wordStart) {
				builder.wordEnd()
			}
			builder.syllable(unit.text, start, end)
		})
		note += byPhrase ? 0 : Math.min(demand, notes.length)
		builder.lineEnd()
	})
	return { title: lyrics.title, lines: builder.finish() }
}

/** The notes of the part that carries the tune: named for it, else the highest, most single-line part. */
export function melodyOf(parts: readonly MelodyPart[], index = -1): MelodyNote[] {
	const chosen =
		(index >= 0 ? parts[index] : undefined) ??
		parts.find(
			(part) =>
				!part.drums &&
				part.notes.length &&
				/melody|vocal|voice|lead|sing|tune|words|lyric/i.test(part.name ?? "")
		) ??
		parts
			.filter((part) => !part.drums && part.notes.length >= 4)
			.map((part) => {
				const notes = [...part.notes].sort((a, b) => a.start - b.start)
				let single = 0
				notes.forEach((n, i) => {
					if (i === 0 || n.start >= notes[i - 1].end - 0.05) {
						single++
					}
				})
				const pitch = notes.reduce((sum, n) => sum + n.pitch, 0) / notes.length
				return { part, score: (single / notes.length) * 2 + pitch / 127 }
			})
			.sort((a, b) => b.score - a.score)[0]?.part
	// a chord is one onset, as long as its top note: the tune, over any held accompaniment
	const onsets: (MelodyNote & { pitch: number })[] = []
	for (const note of [...(chosen?.notes ?? [])].sort((a, b) => a.start - b.start)) {
		const last = onsets.at(-1)
		if (last && note.start - last.start < CHORD_WINDOW) {
			if (note.pitch > last.pitch) {
				last.pitch = note.pitch
				last.end = note.end
			}
		} else {
			onsets.push({ start: note.start, end: note.end, pitch: note.pitch })
		}
	}
	return onsets.map((note, i) => ({
		start: note.start,
		end: Math.min(note.end, onsets[i + 1]?.start ?? Infinity)
	}))
}

/** A song's notes as commands, one part a channel (10 the drums), for `melodyOf`. */
export function commandParts(commands: readonly IAudioCommand[]): MelodyPart[] {
	const parts = new Map<number, MelodyPart>()
	const sounding = new Map<string, { start: number; pitch: number }[]>()
	const ordered = [...commands].sort((a, b) => a.startAt - b.startAt)
	for (const command of ordered) {
		const channel = command.channel >= 1 ? command.channel : 1
		const key = `${channel}:${command.number}`
		if (command.type === NOTE_ON && command.velocity > 0) {
			sounding.set(key, [
				...(sounding.get(key) ?? []),
				{ start: command.startAt, pitch: command.number }
			])
		} else if (command.type === NOTE_OFF || command.type === NOTE_ON) {
			const note = sounding.get(key)?.shift()
			if (note) {
				let part = parts.get(channel)
				if (!part) {
					parts.set(channel, (part = { name: "", drums: channel === 10, notes: [] }))
				}
				part.notes.push({ start: note.start, end: command.startAt, pitch: note.pitch })
			}
		}
	}
	return [...parts.entries()].sort(([a], [b]) => a - b).map(([, part]) => part)
}

/** What kind of lyrics file this is, by its name or, failing that, its words. */
export function lyricsFormat(text: string, name = ""): LyricsFormat {
	const extension = name.toLowerCase().split(".").pop()
	if (extension === "lrc") {
		return "lrc"
	}
	if (extension === "srt" || extension === "vtt") {
		return "subtitles"
	}
	if (/^﻿?WEBVTT/.test(text) || CUE_TIME.test(text)) {
		return "subtitles"
	}
	if (/^\s*\[\d{1,3}:\d{1,2}/m.test(text)) {
		return "lrc"
	}
	return "text"
}

/**
 * A lyrics file's words, timed: its own times, or for plain text the melody's notes (none given,
 * the syllables are spaced evenly from the start).
 */
export function readLyrics(
	text: string,
	options: { name?: string; melody?: readonly MelodyNote[] } = {}
): LyricsTrack {
	const format = lyricsFormat(text, options.name)
	if (format === "lrc") {
		return parseLrc(text)
	}
	if (format === "subtitles") {
		return parseSubtitles(text)
	}
	const plain = parsePlainLyrics(text)
	const melody =
		options.melody && options.melody.length
			? options.melody
			: Array.from(
					{ length: plain.lines.reduce((sum, line) => sum + line.words.length * 4, 0) },
					(_, i) => ({ start: i * 0.5, end: i * 0.5 + 0.45 })
				)
	return fitLyricsToMelody(plain, melody)
}

const stamp = (seconds: number) => {
	const minutes = Math.floor(seconds / 60)
	const rest = seconds - minutes * 60
	return `${String(minutes).padStart(2, "0")}:${rest.toFixed(3).padStart(6, "0")}`
}

/** Timed lyrics as an LRC file, each syllable timed, so they read back as they were. */
export function writeLrc(track: LyricsTrack): string {
	const out: string[] = []
	if (track.title) {
		out.push(`[ti:${track.title}]`)
	}
	if (track.artist) {
		out.push(`[ar:${track.artist}]`)
	}
	track.lines.forEach((line, index) => {
		if (index && line.paragraph !== track.lines[index - 1].paragraph) {
			out.push("")
		}
		const words = line.syllables
			.map(
				(syllable, s) =>
					`<${stamp(syllable.start)}>${syllable.text}${syllable.wordEnd && s < line.syllables.length - 1 ? " " : ""}`
			)
			.join("")
		out.push(`[${stamp(line.start)}]${words}`)
		const next = track.lines[index + 1]
		if (!next || next.start - line.end > 0.25) {
			out.push(`[${stamp(line.end)}]`)
		}
	})
	return `${out.join("\n")}\n`
}

/**
 * Lyric commands that light each syllable as it is sung, and one at the very start that shows the
 * first line coming. They carry the whole song, shared, not copied.
 */
export function lyricCommands(track: LyricsTrack, from = "lyrics"): IAudioCommand[] {
	const cue = (at: number, line: number, syllable: number, text: string) =>
		Object.assign(new AudioCommand(), {
			type: LYRIC,
			text,
			from,
			startAt: at,
			time: at,
			lyric: { track, line, syllable } satisfies LyricCue
		})
	if (!track.lines.length) {
		return []
	}
	return [
		cue(0, 0, -1, ""),
		...track.lines.flatMap((line, l) =>
			line.syllables.map((syllable, s) => cue(syllable.start, l, s, syllable.text))
		)
	]
}

/** Whether a command lights a lyric. */
export const isLyricCommand = (
	command: IAudioCommand
): command is IAudioCommand & { lyric: LyricCue } => command.type === LYRIC && !!command.lyric
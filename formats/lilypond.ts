import AudioCommand from "../commands/audio-command"
import type { IAudioCommand } from "../commands/audio-command-interface"
import { NOTE_ON, NOTE_OFF } from "../commands/commands"
import { keySignature } from "./song-midi"
import { importedSong, type SongSource, type SongTrack } from "./song-source"

export interface LilyPondMetadata {
	title?: string
	subtitle?: string
	composer?: string
	opus?: string
	instrument?: string
	style?: string
	license?: string
	mutopiaId?: string
}

export interface LilyPondParseResult {
	commands: IAudioCommand[]
	noteCount: number
	song: SongSource
	metadata: LilyPondMetadata
}

type TokenKind =
	| "lbrace"
	| "rbrace"
	| "lsim"
	| "rsim"
	| "lchord"
	| "rchord"
	| "polysep"
	| "command"
	| "string"
	| "scheme"
	| "tilde"
	| "bar"
	| "eq"
	| "word"
	| "number"
	| "dot"
	| "star"
	| "slash"
	| "punct"

interface Token {
	kind: TokenKind
	value: string
}

interface RawNote {
	midi: number
	startBeat: number
	durationBeats: number
	velocity: number
	track: number
	tiedToNext?: boolean
}

interface TempoEvent {
	beat: number
	bpm: number
}

interface MeterEvent {
	beat: number
	numerator: number
	denominator: number
}

interface EvalState {
	beat: number
	lastDuration: number
	relative: number | null
	transpose: number
	scale: number
	track: number
	velocity: number
	lastChord: number[]
}

const MAX_NOTES = 100000
const MAX_DEPTH = 64
const MAX_REPEAT = 64

// Pitch tables by LilyPond \language
const LANGUAGE_PITCHES: Record<string, Record<string, number>> = {
	nederlands: {
		c: 0,
		d: 2,
		e: 4,
		f: 5,
		g: 7,
		a: 9,
		b: 11,
		cis: 1,
		dis: 3,
		eis: 5,
		fis: 6,
		gis: 8,
		ais: 10,
		bis: 12,
		ces: -1,
		des: 1,
		ees: 3,
		es: 3,
		fes: 4,
		ges: 6,
		aes: 8,
		as: 8,
		bes: 10,
		cisis: 2,
		disis: 4,
		eisis: 6,
		fisis: 7,
		gisis: 9,
		aisis: 11,
		bisis: 13,
		ceses: -2,
		deses: 0,
		eeses: 2,
		eses: 2,
		feses: 3,
		geses: 5,
		aeses: 7,
		ases: 7,
		beses: 9
	},
	english: {
		c: 0,
		d: 2,
		e: 4,
		f: 5,
		g: 7,
		a: 9,
		b: 11,
		cs: 1,
		ds: 3,
		es: 5,
		fs: 6,
		gs: 8,
		as: 10,
		bs: 12,
		cf: -1,
		df: 1,
		ef: 3,
		ff: 4,
		gf: 6,
		af: 8,
		bf: 10,
		css: 2,
		dss: 4,
		ess: 6,
		fss: 7,
		gss: 9,
		ass: 11,
		bss: 13,
		cff: -2,
		dff: 0,
		eff: 2,
		fff: 3,
		gff: 5,
		aff: 7,
		bff: 9
	},
	deutsch: {
		c: 0,
		d: 2,
		e: 4,
		f: 5,
		g: 7,
		a: 9,
		h: 11,
		b: 10,
		cis: 1,
		dis: 3,
		eis: 5,
		fis: 6,
		gis: 8,
		ais: 10,
		his: 12,
		ces: -1,
		des: 1,
		es: 3,
		fes: 4,
		ges: 6,
		as: 8,
		hes: 10,
		cisis: 2,
		disis: 4,
		eisis: 6,
		fisis: 7,
		gisis: 9,
		aisis: 11,
		hisis: 13,
		ceses: -2,
		deses: 0,
		eses: 2,
		feses: 3,
		geses: 5,
		ases: 7,
		heses: 9
	},
	italiano: {
		do: 0,
		re: 2,
		mi: 4,
		fa: 5,
		sol: 7,
		la: 9,
		si: 11,
		dod: 1,
		red: 3,
		mid: 5,
		fad: 6,
		sold: 8,
		lad: 10,
		sid: 12,
		dob: -1,
		reb: 1,
		mib: 3,
		fab: 4,
		solb: 6,
		lab: 8,
		sib: 10
	},
	francais: {
		do: 0,
		ut: 0,
		re: 2,
		mi: 4,
		fa: 5,
		sol: 7,
		la: 9,
		si: 11,
		dod: 1,
		red: 3,
		mid: 5,
		fad: 6,
		sold: 8,
		lad: 10,
		sid: 12,
		dob: -1,
		reb: 1,
		mib: 3,
		fab: 4,
		solb: 6,
		lab: 8,
		sib: 10
	}
}
LANGUAGE_PITCHES.dutch = LANGUAGE_PITCHES.nederlands
LANGUAGE_PITCHES.italian = LANGUAGE_PITCHES.italiano
LANGUAGE_PITCHES.german = LANGUAGE_PITCHES.deutsch
LANGUAGE_PITCHES.french = LANGUAGE_PITCHES.francais

const DIATONIC_STEP: Record<string, number> = {
	c: 0,
	d: 1,
	e: 2,
	f: 3,
	g: 4,
	a: 5,
	b: 6,
	h: 6,
	do: 0,
	ut: 0,
	re: 1,
	mi: 2,
	fa: 3,
	sol: 4,
	la: 5,
	si: 6
}

const DYNAMICS_VELOCITY: Record<string, number> = {
	ppp: 24,
	pp: 38,
	p: 52,
	mp: 68,
	mf: 84,
	f: 100,
	ff: 114,
	fff: 124,
	sfz: 116,
	rfz: 112,
	fp: 96
}

const TONIC_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]

function stripComments(source: string): string {
	let out = ""
	let i = 0
	const len = source.length
	while (i < len) {
		const ch = source[i]
		if (ch === '"') {
			out += ch
			i++
			while (i < len) {
				const c = source[i]
				out += c
				i++
				if (c === "\\" && i < len) {
					out += source[i]
					i++
				} else if (c === '"') {
					break
				}
			}
			continue
		}
		if (ch === "%" && source[i + 1] === "{") {
			i += 2
			while (i < len && !(source[i] === "%" && source[i + 1] === "}")) {
				i++
			}
			i += 2
			out += " "
			continue
		}
		if (ch === "%") {
			while (i < len && source[i] !== "\n") {
				i++
			}
			continue
		}
		out += ch
		i++
	}
	return out
}

function tokenize(source: string): Token[] {
	const clean = stripComments(source)
	const tokens: Token[] = []
	let i = 0
	const len = clean.length

	while (i < len) {
		const ch = clean[i]
		if (/\s/.test(ch)) {
			i++
			continue
		}
		if (ch === '"') {
			let value = ""
			i++
			while (i < len) {
				const c = clean[i]
				i++
				if (c === "\\" && i < len) {
					value += clean[i]
					i++
				} else if (c === '"') {
					break
				} else {
					value += c
				}
			}
			tokens.push({ kind: "string", value })
			continue
		}
		if (ch === "#") {
			// Scheme expression: #value, #'sym, #( ... ), ##t, #'((...))
			const start = i
			i++
			if (clean[i] === "'" || clean[i] === "#" || clean[i] === "`") {
				i++
			}
			if (clean[i] === "(") {
				let depth = 0
				while (i < len) {
					if (clean[i] === '"') {
						i++
						while (i < len && clean[i] !== '"') {
							if (clean[i] === "\\") {
								i++
							}
							i++
						}
					} else if (clean[i] === "(") {
						depth++
					} else if (clean[i] === ")") {
						depth--
						if (depth === 0) {
							i++
							break
						}
					}
					i++
				}
			} else if (clean[i] === '"') {
				i++
				while (i < len && clean[i] !== '"') {
					if (clean[i] === "\\") {
						i++
					}
					i++
				}
				if (i < len) {
					i++
				}
			} else {
				while (i < len && !/[\s{}<>()[\]|~]/.test(clean[i])) {
					i++
				}
			}
			tokens.push({ kind: "scheme", value: clean.slice(start, i) })
			continue
		}
		if (ch === "\\" && clean[i + 1] === "\\") {
			tokens.push({ kind: "polysep", value: "\\\\" })
			i += 2
			continue
		}
		if (ch === "\\") {
			i++
			if (i < len && /[a-zA-Z]/.test(clean[i])) {
				const start = i
				while (i < len && /[a-zA-Z0-9_-]/.test(clean[i])) {
					i++
				}
				tokens.push({ kind: "command", value: clean.slice(start, i) })
			} else if (i < len) {
				// Symbolic command like \<, \>, \!, \(, \), \[, \]
				tokens.push({ kind: "command", value: clean[i] })
				i++
			}
			continue
		}
		if (ch === "<" && clean[i + 1] === "<") {
			tokens.push({ kind: "lsim", value: "<<" })
			i += 2
			continue
		}
		if (ch === ">" && clean[i + 1] === ">") {
			tokens.push({ kind: "rsim", value: ">>" })
			i += 2
			continue
		}
		if (ch === "{") {
			tokens.push({ kind: "lbrace", value: "{" })
			i++
			continue
		}
		if (ch === "}") {
			tokens.push({ kind: "rbrace", value: "}" })
			i++
			continue
		}
		if (ch === "<") {
			tokens.push({ kind: "lchord", value: "<" })
			i++
			continue
		}
		if (ch === ">") {
			tokens.push({ kind: "rchord", value: ">" })
			i++
			continue
		}
		if (ch === "~") {
			tokens.push({ kind: "tilde", value: "~" })
			i++
			continue
		}
		if (ch === "|") {
			tokens.push({ kind: "bar", value: "|" })
			i++
			continue
		}
		if (ch === "=") {
			tokens.push({ kind: "eq", value: "=" })
			i++
			continue
		}
		if (ch === ".") {
			tokens.push({ kind: "dot", value: "." })
			i++
			continue
		}
		if (ch === "*") {
			tokens.push({ kind: "star", value: "*" })
			i++
			continue
		}
		if (ch === "/") {
			tokens.push({ kind: "slash", value: "/" })
			i++
			continue
		}
		if (/[0-9]/.test(ch)) {
			const start = i
			while (i < len && /[0-9]/.test(clean[i])) {
				i++
			}
			tokens.push({ kind: "number", value: clean.slice(start, i) })
			continue
		}
		if (/[a-zA-Z]/.test(ch)) {
			const start = i
			while (i < len && /[a-zA-Z_]/.test(clean[i])) {
				i++
			}
			const word = clean.slice(start, i)
			// Attach trailing octave marks (' or ,) for pitches like c' or g,
			let octaves = ""
			while (i < len && (clean[i] === "'" || clean[i] === ",")) {
				octaves += clean[i]
				i++
			}
			// Skip cautionary accidental markers (? or !)
			if (octaves || word.length <= 5) {
				while (i < len && (clean[i] === "?" || clean[i] === "!")) {
					i++
				}
			}
			tokens.push({ kind: "word", value: word + octaves })
			continue
		}
		tokens.push({ kind: "punct", value: ch })
		i++
	}
	return tokens
}

function parsePitchToken(
	raw: string,
	pitchTable: Record<string, number>
): { semitone: number; step: number; octaves: number } | null {
	const match = /^([a-zA-Z]+)([',]*)$/.exec(raw)
	if (!match) {
		return null
	}
	const [, name, octStr] = match
	const semitone = pitchTable[name]
	if (semitone === undefined) {
		return null
	}
	let octaves = 0
	for (const ch of octStr) {
		octaves += ch === "'" ? 1 : -1
	}
	const baseName = name.startsWith("sol")
		? "sol"
		: name.startsWith("do") ||
			  name.startsWith("re") ||
			  name.startsWith("mi") ||
			  name.startsWith("fa") ||
			  name.startsWith("la") ||
			  name.startsWith("si") ||
			  name.startsWith("ut")
			? name.slice(0, 2)
			: name[0]
	const step = DIATONIC_STEP[baseName] ?? 0
	return { semitone, step, octaves }
}

function absoluteMidi(semitone: number, octaves: number): number {
	// In LilyPond, c = C3 (MIDI 48), c' = C4 (MIDI 60)
	return 48 + semitone + octaves * 12
}

function relativeMidi(semitone: number, octaves: number, prevMidi: number): number {
	const prevPc = ((prevMidi % 12) + 12) % 12
	const targetPc = ((semitone % 12) + 12) % 12
	let diff = targetPc - prevPc
	if (diff > 6) {
		diff -= 12
	} else if (diff < -6) {
		diff += 12
	}
	return prevMidi + diff + octaves * 12
}

function durationNumberToBeats(num: number): number {
	// Quarter note = 1 beat; 1 = 4 beats, 2 = 2, 4 = 1, 8 = 0.5, etc.
	if (num <= 0) {
		return 1
	}
	return 4 / num
}

function parseHeaderBlock(
	tokens: Token[],
	start: number
): { metadata: LilyPondMetadata; end: number } {
	const metadata: LilyPondMetadata = {}
	let i = start
	if (tokens[i]?.kind !== "lbrace") {
		return { metadata, end: i }
	}
	i++
	let depth = 1
	while (i < tokens.length && depth > 0) {
		const tok = tokens[i]
		if (tok.kind === "lbrace") {
			depth++
			i++
			continue
		}
		if (tok.kind === "rbrace") {
			depth--
			i++
			continue
		}
		if (depth === 1 && tok.kind === "word" && tokens[i + 1]?.kind === "eq") {
			const key = tok.value.toLowerCase()
			const valTok = tokens[i + 2]
			if (valTok?.kind === "string") {
				const value = valTok.value.trim()
				if (value) {
					if (key === "mutopiatitle") {
						metadata.title = value
					} else if (key === "title" && !metadata.title) {
						metadata.title = value
					} else if (key === "subtitle") {
						metadata.subtitle = value
					} else if (key === "composer") {
						metadata.composer = value
					} else if (key === "mutopiacomposer" && !metadata.composer) {
						metadata.composer = value
					} else if (key === "mutopiaopus" || (key === "opus" && !metadata.opus)) {
						metadata.opus = value
					} else if (key === "mutopiainstrument" || key === "instrument") {
						metadata.instrument = value
					} else if (key === "style") {
						metadata.style = value
					} else if (key === "license" || key === "licence") {
						metadata.license = value
					} else if (key === "footer" && value.startsWith("Mutopia-")) {
						metadata.mutopiaId = value
					}
				}
				i += 3
				continue
			}
		}
		i++
	}
	return { metadata, end: i }
}

function skipBalanced(tokens: Token[], index: number, open: TokenKind, close: TokenKind): number {
	if (tokens[index]?.kind !== open) {
		return index
	}
	let depth = 0
	let i = index
	while (i < tokens.length) {
		if (tokens[i].kind === open) {
			depth++
		} else if (tokens[i].kind === close) {
			depth--
			if (depth === 0) {
				return i + 1
			}
		}
		i++
	}
	return i
}

/**
 * Parse a LilyPond (.ly) score into Harmoneasy commands and a normalized SongSource.
 * Supports Mutopia Project headers, \relative/\absolute, \transpose, \repeat, \tuplet/\times,
 * \tempo, \time, \key, chords, ties, variables, and multi-staff polyphony.
 */
export function parseLilyPond(source: string, fileName = "score.ly"): LilyPondParseResult {
	const tokens = tokenize(source)
	let language = "nederlands"
	const metadata: LilyPondMetadata = {}
	const variables = new Map<string, Token[]>()
	const scoreBlocks: Token[][] = []

	// First pass: collect \language, \header, top-level variable definitions, and \score blocks
	let i = 0
	while (i < tokens.length) {
		const tok = tokens[i]
		if (tok.kind === "command") {
			if (tok.value === "language" && tokens[i + 1]?.kind === "string") {
				const lang = tokens[i + 1].value.toLowerCase()
				if (LANGUAGE_PITCHES[lang]) {
					language = lang
				}
				i += 2
				continue
			}
			if (tok.value === "version" && tokens[i + 1]?.kind === "string") {
				i += 2
				continue
			}
			if (tok.value === "include" && tokens[i + 1]?.kind === "string") {
				const inc = tokens[i + 1].value.toLowerCase()
				if (inc.includes("english")) {
					language = "english"
				} else if (inc.includes("italiano")) {
					language = "italiano"
				} else if (inc.includes("deutsch")) {
					language = "deutsch"
				} else if (inc.includes("francais")) {
					language = "francais"
				}
				i += 2
				continue
			}
			if (tok.value === "header" && tokens[i + 1]?.kind === "lbrace") {
				const parsed = parseHeaderBlock(tokens, i + 1)
				Object.assign(metadata, parsed.metadata)
				i = parsed.end
				continue
			}
			if (
				(tok.value === "paper" || tok.value === "layout" || tok.value === "midi") &&
				tokens[i + 1]?.kind === "lbrace"
			) {
				i = skipBalanced(tokens, i + 1, "lbrace", "rbrace")
				continue
			}
			if (tok.value === "score" && tokens[i + 1]?.kind === "lbrace") {
				const end = skipBalanced(tokens, i + 1, "lbrace", "rbrace")
				scoreBlocks.push(tokens.slice(i + 2, end - 1))
				i = end
				continue
			}
			i++
			continue
		}
		// Top-level variable assignment: name = <music expression>
		if (tok.kind === "word" && tokens[i + 1]?.kind === "eq") {
			const varName = tok.value
			const exprStart = i + 2
			const exprEnd = findExpressionEnd(tokens, exprStart)
			if (exprEnd > exprStart) {
				variables.set(varName, tokens.slice(exprStart, exprEnd))
				i = exprEnd
				continue
			}
		}
		i++
	}

	const pitchTable = LANGUAGE_PITCHES[language] ?? LANGUAGE_PITCHES.nederlands
	const notes: RawNote[] = []
	const tempos: TempoEvent[] = []
	const meters: MeterEvent[] = []
	let songKey: SongSource["key"] | undefined
	let nextTrack = 0
	const trackNames = new Map<number, string>()

	const readDuration = (
		list: Token[],
		pos: number,
		fallback: number
	): { beats: number; next: number; explicit: boolean } => {
		let idx = pos
		let base: number | null = null
		if (list[idx]?.kind === "number") {
			const n = Number(list[idx].value)
			if ([1, 2, 4, 8, 16, 32, 64, 128].includes(n)) {
				base = durationNumberToBeats(n)
				idx++
			}
		} else if (
			list[idx]?.kind === "command" &&
			(list[idx].value === "breve" || list[idx].value === "longa")
		) {
			base = list[idx].value === "breve" ? 8 : 16
			idx++
		}
		let beats = base ?? fallback
		let explicit = base !== null
		// Augmentation dots
		let dotFactor = 0.5
		let extra = 0
		while (list[idx]?.kind === "dot") {
			extra += beats * dotFactor
			dotFactor *= 0.5
			idx++
			explicit = true
		}
		beats += extra
		// Duration multipliers (*num or *num/den)
		while (list[idx]?.kind === "star" && list[idx + 1]?.kind === "number") {
			const num = Number(list[idx + 1].value)
			idx += 2
			let den = 1
			if (list[idx]?.kind === "slash" && list[idx + 1]?.kind === "number") {
				den = Number(list[idx + 1].value)
				idx += 2
			}
			if (den > 0 && num >= 0) {
				beats = (beats * num) / den
			}
			explicit = true
		}
		return { beats, next: idx, explicit }
	}

	const evalTokens = (list: Token[], state: EvalState, depth: number): void => {
		if (depth > MAX_DEPTH || notes.length >= MAX_NOTES) {
			return
		}
		let idx = 0
		while (idx < list.length && notes.length < MAX_NOTES) {
			const tok = list[idx]

			// Skip bar checks, punctuation, scheme values, stray strings
			if (
				tok.kind === "bar" ||
				tok.kind === "punct" ||
				tok.kind === "scheme" ||
				tok.kind === "string"
			) {
				idx++
				continue
			}

			// Sequential block { ... }
			if (tok.kind === "lbrace") {
				const end = skipBalanced(list, idx, "lbrace", "rbrace")
				evalTokens(list.slice(idx + 1, end - 1), state, depth + 1)
				idx = end
				continue
			}

			// Simultaneous block << ... >> (may contain \\ polyphony separators)
			if (tok.kind === "lsim") {
				const end = skipBalanced(list, idx, "lsim", "rsim")
				const inner = list.slice(idx + 1, end - 1)
				const branches = splitTopLevelBranches(inner)
				const startBeat = state.beat
				let maxBeat = startBeat
				for (let b = 0; b < branches.length; b++) {
					const branchTrack = b === 0 ? state.track : ++nextTrack
					const branchState: EvalState = {
						...state,
						beat: startBeat,
						track: branchTrack,
						lastChord: [...state.lastChord]
					}
					evalTokens(branches[b], branchState, depth + 1)
					if (branchState.beat > maxBeat) {
						maxBeat = branchState.beat
					}
				}
				state.beat = maxBeat
				idx = end
				continue
			}

			// Chord <c e g>4
			if (tok.kind === "lchord") {
				const end = skipBalanced(list, idx, "lchord", "rchord")
				const chordTokens = list.slice(idx + 1, end - 1)
				const pitches: number[] = []
				let relRef = state.relative
				for (const ct of chordTokens) {
					if (ct.kind === "word") {
						const p = parsePitchToken(ct.value, pitchTable)
						if (p) {
							const midi =
								relRef !== null
									? relativeMidi(p.semitone, p.octaves, relRef)
									: absoluteMidi(p.semitone, p.octaves)
							if (relRef !== null) {
								relRef = midi
							}
							pitches.push(midi)
						}
					}
				}
				if (pitches.length && state.relative !== null) {
					// LilyPond's \relative uses the FIRST note of a chord as the reference for the next pitch
					state.relative = pitches[0]
				}
				const dur = readDuration(list, end, state.lastDuration)
				if (dur.explicit) {
					state.lastDuration = dur.beats
				}
				const scaledDur = dur.beats * state.scale
				idx = dur.next
				let tied = false
				while (idx < list.length) {
					if (list[idx].kind === "tilde") {
						tied = true
						idx++
					} else if (list[idx].kind === "command" && DYNAMICS_VELOCITY[list[idx].value]) {
						state.velocity = DYNAMICS_VELOCITY[list[idx].value]
						idx++
					} else {
						break
					}
				}
				if (pitches.length) {
					state.lastChord = pitches
					for (const pitch of pitches) {
						const transposed = Math.max(0, Math.min(127, pitch + state.transpose))
						emitNote(notes, {
							midi: transposed,
							startBeat: state.beat,
							durationBeats: scaledDur,
							velocity: state.velocity,
							track: state.track,
							tiedToNext: tied
						})
					}
				}
				state.beat += scaledDur
				continue
			}

			// Commands
			if (tok.kind === "command") {
				const cmd = tok.value
				if (DYNAMICS_VELOCITY[cmd]) {
					state.velocity = DYNAMICS_VELOCITY[cmd]
					idx++
					continue
				}
				if (cmd === "layout" || cmd === "midi" || cmd === "header" || cmd === "paper") {
					idx++
					if (list[idx]?.kind === "lbrace") {
						idx = skipBalanced(list, idx, "lbrace", "rbrace")
					}
					continue
				}
				if (cmd === "with" && list[idx + 1]?.kind === "lbrace") {
					const end = skipBalanced(list, idx + 1, "lbrace", "rbrace")
					const withBlock = list.slice(idx + 2, end - 1)
					for (let w = 0; w < withBlock.length - 2; w++) {
						if (
							withBlock[w].kind === "word" &&
							withBlock[w].value === "instrumentName" &&
							withBlock[w + 1].kind === "eq" &&
							withBlock[w + 2].kind === "string"
						) {
							trackNames.set(state.track, withBlock[w + 2].value)
						}
					}
					idx = end
					continue
				}
				if (cmd === "new" || cmd === "context") {
					// \new Staff [= "name"] [\with { ... }] <expr>
					idx++
					const contextType = list[idx]?.kind === "word" ? list[idx].value : ""
					if (contextType) {
						idx++
					}
					let explicitName = ""
					if (list[idx]?.kind === "eq" && list[idx + 1]?.kind === "string") {
						explicitName = list[idx + 1].value
						idx += 2
					}
					if (
						contextType === "Lyrics" ||
						contextType === "ChordNames" ||
						contextType === "FiguredBass"
					) {
						// Skip non-note contexts
						const end = findExpressionEnd(list, idx)
						idx = Math.max(idx + 1, end)
						continue
					}
					const isNewTrack = contextType === "Staff" || contextType === "Voice"
					const childTrack = isNewTrack ? ++nextTrack : state.track
					if (explicitName) {
						trackNames.set(childTrack, explicitName)
					}
					if (list[idx]?.kind === "command" && list[idx].value === "with") {
						const end = skipBalanced(list, idx + 1, "lbrace", "rbrace")
						const withBlock = list.slice(idx + 2, end - 1)
						for (let w = 0; w < withBlock.length - 2; w++) {
							if (
								withBlock[w].kind === "word" &&
								withBlock[w].value === "instrumentName" &&
								withBlock[w + 1].kind === "eq" &&
								withBlock[w + 2].kind === "string"
							) {
								trackNames.set(childTrack, withBlock[w + 2].value)
							}
						}
						idx = end
					}
					const exprEnd = findExpressionEnd(list, idx)
					if (exprEnd > idx) {
						const childState: EvalState = {
							...state,
							track: childTrack,
							lastChord: [...state.lastChord]
						}
						evalTokens(list.slice(idx, exprEnd), childState, depth + 1)
						state.beat = Math.max(state.beat, childState.beat)
						idx = exprEnd
					}
					continue
				}
				if (cmd === "relative") {
					idx++
					let refMidi = 60 // default c' (middle C)
					if (list[idx]?.kind === "word") {
						const p = parsePitchToken(list[idx].value, pitchTable)
						if (p) {
							refMidi = absoluteMidi(p.semitone, p.octaves)
							idx++
						}
					}
					const exprEnd = findExpressionEnd(list, idx)
					const subState: EvalState = {
						...state,
						relative: refMidi,
						lastChord: [...state.lastChord]
					}
					evalTokens(list.slice(idx, exprEnd), subState, depth + 1)
					state.beat = subState.beat
					state.lastDuration = subState.lastDuration
					idx = exprEnd
					continue
				}
				if (cmd === "absolute" || cmd === "fixed") {
					idx++
					if (cmd === "fixed" && list[idx]?.kind === "word") {
						idx++
					}
					const exprEnd = findExpressionEnd(list, idx)
					const subState: EvalState = {
						...state,
						relative: null,
						lastChord: [...state.lastChord]
					}
					evalTokens(list.slice(idx, exprEnd), subState, depth + 1)
					state.beat = subState.beat
					state.lastDuration = subState.lastDuration
					idx = exprEnd
					continue
				}
				if (cmd === "transpose") {
					idx++
					const fromP =
						list[idx]?.kind === "word"
							? parsePitchToken(list[idx].value, pitchTable)
							: null
					const toP =
						list[idx + 1]?.kind === "word"
							? parsePitchToken(list[idx + 1].value, pitchTable)
							: null
					if (fromP && toP) {
						const delta =
							absoluteMidi(toP.semitone, toP.octaves) -
							absoluteMidi(fromP.semitone, fromP.octaves)
						idx += 2
						const exprEnd = findExpressionEnd(list, idx)
						const subState: EvalState = {
							...state,
							transpose: state.transpose + delta,
							lastChord: [...state.lastChord]
						}
						evalTokens(list.slice(idx, exprEnd), subState, depth + 1)
						state.beat = subState.beat
						state.lastDuration = subState.lastDuration
						idx = exprEnd
						continue
					}
					continue
				}
				if (cmd === "repeat") {
					idx++
					const repeatType = list[idx]?.kind === "word" ? list[idx].value : ""
					if (repeatType) {
						idx++
					}
					const count =
						list[idx]?.kind === "number"
							? Math.min(MAX_REPEAT, Number(list[idx].value))
							: 1
					if (list[idx]?.kind === "number") {
						idx++
					}
					const bodyEnd = findExpressionEnd(list, idx)
					const body = list.slice(idx, bodyEnd)
					idx = bodyEnd
					// Optional \alternative { { ... } { ... } }
					let alternatives: Token[][] = []
					if (list[idx]?.kind === "command" && list[idx].value === "alternative") {
						idx++
						if (list[idx]?.kind === "lbrace") {
							const altEnd = skipBalanced(list, idx, "lbrace", "rbrace")
							const altInner = list.slice(idx + 1, altEnd - 1)
							let a = 0
							while (a < altInner.length) {
								const e = findExpressionEnd(altInner, a)
								if (e > a) {
									alternatives.push(altInner.slice(a, e))
									a = e
								} else {
									a++
								}
							}
							idx = altEnd
						}
					}
					if (repeatType === "tremolo") {
						evalTokens(body, state, depth + 1)
					} else {
						for (let r = 0; r < count && notes.length < MAX_NOTES; r++) {
							evalTokens(body, state, depth + 1)
							if (alternatives.length) {
								const alt = alternatives[Math.min(r, alternatives.length - 1)]
								evalTokens(alt, state, depth + 1)
							}
						}
					}
					continue
				}
				if (cmd === "tuplet" || cmd === "times") {
					idx++
					let num = 2
					let den = 3
					if (
						list[idx]?.kind === "number" &&
						list[idx + 1]?.kind === "slash" &&
						list[idx + 2]?.kind === "number"
					) {
						num = Number(list[idx].value)
						den = Number(list[idx + 2].value)
						idx += 3
					}
					// Optional tuplet span duration
					if (list[idx]?.kind === "number") {
						idx++
					}
					const factor = cmd === "tuplet" ? den / num : num / den
					const exprEnd = findExpressionEnd(list, idx)
					const subState: EvalState = {
						...state,
						scale: state.scale * (Number.isFinite(factor) && factor > 0 ? factor : 1),
						lastChord: [...state.lastChord]
					}
					evalTokens(list.slice(idx, exprEnd), subState, depth + 1)
					state.beat = subState.beat
					state.lastDuration = subState.lastDuration
					idx = exprEnd
					continue
				}
				if (cmd === "tempo") {
					idx++
					if (list[idx]?.kind === "string") {
						idx++
					}
					if (list[idx]?.kind === "number") {
						const dur = readDuration(list, idx, 1)
						if (
							list[dur.next]?.kind === "eq" &&
							list[dur.next + 1]?.kind === "number"
						) {
							const val = Number(list[dur.next + 1].value)
							const bpm = val * dur.beats
							if (bpm >= 1 && bpm <= 1000) {
								tempos.push({ beat: state.beat, bpm })
							}
							idx = dur.next + 2
							continue
						}
					}
					continue
				}
				if (cmd === "time") {
					idx++
					if (
						list[idx]?.kind === "number" &&
						list[idx + 1]?.kind === "slash" &&
						list[idx + 2]?.kind === "number"
					) {
						const numerator = Number(list[idx].value)
						const denominator = Number(list[idx + 2].value)
						meters.push({ beat: state.beat, numerator, denominator })
						idx += 3
						continue
					}
					continue
				}
				if (cmd === "key") {
					idx++
					if (list[idx]?.kind === "word") {
						const p = parsePitchToken(list[idx].value, pitchTable)
						idx++
						let mode: "major" | "minor" = "major"
						if (list[idx]?.kind === "command") {
							if (list[idx].value === "minor") {
								mode = "minor"
							}
							idx++
						}
						if (p && !songKey) {
							const tonic = TONIC_NAMES[((p.semitone % 12) + 12) % 12]
							songKey = keySignature(tonic, mode)
						}
					}
					continue
				}
				if (cmd === "grace" || cmd === "acciaccatura" || cmd === "appoggiatura") {
					// Skip grace notes without advancing main beat clock
					idx++
					const end = findExpressionEnd(list, idx)
					idx = Math.max(idx, end)
					continue
				}
				if (cmd === "clef" || cmd === "bar" || cmd === "partial" || cmd === "change") {
					idx++
					if (cmd === "change" && list[idx]?.kind === "word") {
						idx++
						if (list[idx]?.kind === "eq") {
							idx++
						}
					}
					if (
						list[idx]?.kind === "string" ||
						list[idx]?.kind === "word" ||
						list[idx]?.kind === "number"
					) {
						idx++
						while (
							list[idx]?.kind === "dot" ||
							list[idx]?.kind === "star" ||
							list[idx]?.kind === "number"
						) {
							idx++
						}
					}
					continue
				}
				if (
					cmd === "set" ||
					cmd === "override" ||
					cmd === "unset" ||
					cmd === "revert" ||
					cmd === "once"
				) {
					idx++
					if (cmd === "once") {
						continue
					}
					while (
						idx < list.length &&
						list[idx].kind !== "eq" &&
						list[idx].kind !== "lbrace" &&
						list[idx].kind !== "command"
					) {
						if (list[idx].kind === "scheme" || list[idx].kind === "string") {
							idx++
							break
						}
						idx++
					}
					if (list[idx]?.kind === "eq") {
						idx += 2
					}
					continue
				}
				if (cmd === "markup" || cmd === "mark") {
					idx++
					if (list[idx]?.kind === "lbrace") {
						idx = skipBalanced(list, idx, "lbrace", "rbrace")
					} else if (list[idx]?.kind === "string" || list[idx]?.kind === "command") {
						idx++
					}
					continue
				}
				// Variable reference \varName
				if (variables.has(cmd)) {
					evalTokens(variables.get(cmd)!, state, depth + 1)
					idx++
					continue
				}
				idx++
				continue
			}

			// Rests (r, R, s), chord repetition (q), or pitches
			if (tok.kind === "word") {
				const w = tok.value
				if (w === "r" || w === "R" || w === "s") {
					const dur = readDuration(list, idx + 1, state.lastDuration)
					if (dur.explicit) {
						state.lastDuration = dur.beats
					}
					state.beat += dur.beats * state.scale
					idx = dur.next
					continue
				}
				if (w === "q" && state.lastChord.length) {
					const dur = readDuration(list, idx + 1, state.lastDuration)
					if (dur.explicit) {
						state.lastDuration = dur.beats
					}
					const scaledDur = dur.beats * state.scale
					idx = dur.next
					let tied = false
					if (list[idx]?.kind === "tilde") {
						tied = true
						idx++
					}
					for (const pitch of state.lastChord) {
						emitNote(notes, {
							midi: Math.max(0, Math.min(127, pitch + state.transpose)),
							startBeat: state.beat,
							durationBeats: scaledDur,
							velocity: state.velocity,
							track: state.track,
							tiedToNext: tied
						})
					}
					state.beat += scaledDur
					continue
				}
				const p = parsePitchToken(w, pitchTable)
				if (p) {
					const midi =
						state.relative !== null
							? relativeMidi(p.semitone, p.octaves, state.relative)
							: absoluteMidi(p.semitone, p.octaves)
					if (state.relative !== null) {
						state.relative = midi
					}
					const dur = readDuration(list, idx + 1, state.lastDuration)
					if (dur.explicit) {
						state.lastDuration = dur.beats
					}
					const scaledDur = dur.beats * state.scale
					idx = dur.next
					let tied = false
					while (idx < list.length) {
						if (list[idx].kind === "tilde") {
							tied = true
							idx++
						} else if (
							list[idx].kind === "command" &&
							DYNAMICS_VELOCITY[list[idx].value]
						) {
							state.velocity = DYNAMICS_VELOCITY[list[idx].value]
							idx++
						} else {
							break
						}
					}
					emitNote(notes, {
						midi: Math.max(0, Math.min(127, midi + state.transpose)),
						startBeat: state.beat,
						durationBeats: scaledDur,
						velocity: state.velocity,
						track: state.track,
						tiedToNext: tied
					})
					state.beat += scaledDur
					continue
				}
			}

			idx++
		}
	}

	const defaultState = (): EvalState => ({
		beat: 0,
		lastDuration: 1,
		relative: null,
		transpose: 0,
		scale: 1,
		track: 0,
		velocity: 88,
		lastChord: []
	})

	if (scoreBlocks.length) {
		for (const block of scoreBlocks) {
			evalTokens(block, defaultState(), 0)
		}
	} else {
		// Fallback for standalone LilyPond snippets without a \score wrapper
		evalTokens(tokens, defaultState(), 0)
	}

	if (!notes.length) {
		throw new Error("LilyPond file contains no playable notes")
	}

	// Build tempo map (beats -> seconds)
	const sortedTempos = [{ beat: 0, bpm: 120 }, ...tempos.sort((a, b) => a.beat - b.beat)].reduce<
		TempoEvent[]
	>((acc, cur) => {
		if (acc.length && acc[acc.length - 1].beat === cur.beat) {
			acc[acc.length - 1] = cur
		} else {
			acc.push(cur)
		}
		return acc
	}, [])

	const beatToSeconds = (beat: number): number => {
		let seconds = 0
		for (let t = 0; t < sortedTempos.length; t++) {
			const cur = sortedTempos[t]
			const nextBeat = t + 1 < sortedTempos.length ? sortedTempos[t + 1].beat : Infinity
			if (beat <= cur.beat) {
				break
			}
			const span = Math.min(beat, nextBeat) - cur.beat
			seconds += (span * 60) / cur.bpm
			if (beat <= nextBeat) {
				break
			}
		}
		return seconds
	}

	const title =
		metadata.title && metadata.composer
			? `${metadata.title} — ${metadata.composer}`
			: metadata.title || fileName.replace(/\.(i?ly)$/i, "")

	const grouped = new Map<number, RawNote[]>()
	for (const note of notes) {
		const list = grouped.get(note.track) ?? []
		list.push(note)
		grouped.set(note.track, list)
	}

	const tracks: SongTrack[] = []
	const commands: IAudioCommand[] = []
	let channelIdx = 0
	for (const [trackId, trackNotes] of grouped) {
		const channel = (channelIdx % 16) + 1
		channelIdx++
		const trackName = trackNames.get(trackId) || `Staff ${tracks.length + 1}`
		const seqNotes = trackNotes
			.map((n) => {
				const start = beatToSeconds(n.startBeat)
				const end = beatToSeconds(n.startBeat + n.durationBeats)
				const duration = Math.max(0.01, end - start)
				return {
					number: n.midi,
					start,
					duration,
					velocity: n.velocity,
					channel,
					patch: 0,
					source: trackName
				}
			})
			.sort((a, b) => a.start - b.start)
		tracks.push({
			name: trackName,
			channel,
			patch: 0,
			source: trackName,
			notes: seqNotes
		})
		for (const n of seqNotes) {
			commands.push(
				Object.assign(new AudioCommand(), {
					type: NOTE_ON,
					number: n.number,
					velocity: n.velocity,
					channel,
					from: trackName,
					startAt: n.start,
					endAt: n.start + n.duration,
					time: n.start
				}),
				Object.assign(new AudioCommand(), {
					type: NOTE_OFF,
					number: n.number,
					velocity: 0,
					channel,
					from: trackName,
					startAt: n.start + n.duration,
					endAt: n.start + n.duration,
					time: n.start + n.duration
				})
			)
		}
	}
	commands.sort((a, b) => a.startAt - b.startAt || (a.type === NOTE_OFF ? -1 : 1))

	const song = importedSong({
		name: title,
		tempos: sortedTempos.map((t) => ({ time: beatToSeconds(t.beat), bpm: t.bpm })),
		meters: meters.map((m) => ({
			time: beatToSeconds(m.beat),
			numerator: m.numerator,
			denominator: m.denominator
		})),
		key: songKey,
		tracks
	})

	return {
		commands,
		noteCount: notes.length,
		song,
		metadata
	}
}

function emitNote(notes: RawNote[], next: RawNote): void {
	// Merge with a preceding tied note of the same pitch on the same track
	for (let i = notes.length - 1; i >= 0; i--) {
		const prev = notes[i]
		if (prev.track !== next.track) {
			continue
		}
		if (prev.startBeat + prev.durationBeats < next.startBeat - 1e-4) {
			break
		}
		if (
			prev.tiedToNext &&
			prev.midi === next.midi &&
			Math.abs(prev.startBeat + prev.durationBeats - next.startBeat) < 1e-3
		) {
			prev.durationBeats += next.durationBeats
			prev.tiedToNext = next.tiedToNext
			return
		}
	}
	notes.push(next)
}

function splitTopLevelBranches(tokens: Token[]): Token[][] {
	const branches: Token[][] = []
	let current: Token[] = []
	let braceDepth = 0
	let simDepth = 0
	for (const tok of tokens) {
		if (tok.kind === "lbrace") {
			braceDepth++
		} else if (tok.kind === "rbrace") {
			braceDepth = Math.max(0, braceDepth - 1)
		} else if (tok.kind === "lsim") {
			simDepth++
		} else if (tok.kind === "rsim") {
			simDepth = Math.max(0, simDepth - 1)
		}
		if (tok.kind === "polysep" && braceDepth === 0 && simDepth === 0) {
			branches.push(current)
			current = []
		} else {
			current.push(tok)
		}
	}
	if (current.length) {
		branches.push(current)
	}
	return branches
}

function findExpressionEnd(tokens: Token[], start: number): number {
	const tok = tokens[start]
	if (!tok) {
		return start
	}
	if (tok.kind === "lbrace") {
		return skipBalanced(tokens, start, "lbrace", "rbrace")
	}
	if (tok.kind === "lsim") {
		return skipBalanced(tokens, start, "lsim", "rsim")
	}
	if (tok.kind === "command") {
		if (tok.value === "relative" || tok.value === "absolute" || tok.value === "fixed") {
			let idx = start + 1
			if (tok.value !== "absolute" && tokens[idx]?.kind === "word") {
				idx++
			}
			return findExpressionEnd(tokens, idx)
		}
		if (tok.value === "transpose") {
			return findExpressionEnd(tokens, start + 3)
		}
		if (tok.value === "new" || tok.value === "context") {
			let idx = start + 2
			if (tokens[idx]?.kind === "eq") {
				idx += 2
			}
			if (tokens[idx]?.kind === "command" && tokens[idx].value === "with") {
				idx = skipBalanced(tokens, idx + 1, "lbrace", "rbrace")
			}
			return findExpressionEnd(tokens, idx)
		}
		if (tok.value === "repeat") {
			let end = findExpressionEnd(tokens, start + 3)
			if (tokens[end]?.kind === "command" && tokens[end].value === "alternative") {
				end = skipBalanced(tokens, end + 1, "lbrace", "rbrace")
			}
			return end
		}
		if (tok.value === "tuplet" || tok.value === "times") {
			let idx = start + 1
			if (tokens[idx]?.kind === "number" && tokens[idx + 1]?.kind === "slash") {
				idx += 3
			}
			if (tokens[idx]?.kind === "number") {
				idx++
			}
			return findExpressionEnd(tokens, idx)
		}
		// Variable reference or single command
		return start + 1
	}
	return start + 1
}
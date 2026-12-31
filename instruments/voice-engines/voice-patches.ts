import { GENERAL_MIDI_INSTRUMENT_NAMES } from "../../midi/general-midi-instrument-constants.ts"
import {
	GENERAL_MIDI_INSTRUMENT_DATA,
	getGeneralMIDIInstrumentData
} from "../general-midi-instruments.data.ts"

export const resolveVoiceProgram = (value: number | string | null | undefined): number => {
	const program = getGeneralMIDIInstrumentData(value)?.program
	if (program === undefined) {
		throw new RangeError(`Unknown instrument: ${String(value)}`)
	}
	return program
}

export interface VoicePatchChoice {
	id: string
	title: string
	bank?: string
	filename?: string
	approximate?: boolean
	score?: number
}

export interface YoshimiBankEntry {
	name: string
	instruments: readonly string[]
}

const YOSHIMI_BANKS = [
	"SynthPiano",
	"Will_Godfrey_Collection",
	"Organ",
	"Plucked",
	"Bass",
	"Strings",
	"Strings",
	"Brass",
	"Reed_and_Wind",
	"Reed_and_Wind",
	"Synth",
	"Pads",
	"Fantasy",
	"Plucked",
	"Misc",
	"Noises"
] as const

const specificBankForProgram = (program: number): string =>
	program >= 4 && program <= 5
		? "Rhodes"
		: program >= 29 && program <= 31
			? "Guitar"
			: program >= 52 && program <= 54
				? "Choir_and_Voice"
				: (YOSHIMI_BANKS[Math.floor(program / 8)] ?? "Synth")

const extractTerms = (name: string): string[] =>
	name
		.toLowerCase()
		.replace(/\b(acoustic|electric|synth|synthesizer|ensemble|section|lead|pad|fx)\b/g, "")
		.match(/[a-z]+/g) ?? []

/** Score and rank Yoshimi `.xiz` patches for any General MIDI program 0..127. */
export const getYoshimiPatches = (
	banks: readonly YoshimiBankEntry[],
	program: number
): VoicePatchChoice[] => {
	// The loudness trims were measured with the patches these names select
	const name = GENERAL_MIDI_INSTRUMENT_DATA[program]?.name ?? `Program ${program}`
	const bank = banks.find((candidate) => candidate.name === specificBankForProgram(program))
	if (!bank) {
		return []
	}
	const terms = extractTerms(name)
	return (bank.instruments ?? [])
		.map((filename) => {
			const title = filename
				.replace(/^\d+-/, "")
				.replace(/\.xiz$/i, "")
				.replace(/_/g, " ")
			return {
				id: `${bank.name}/${filename}`,
				title,
				bank: bank.name,
				filename,
				approximate: true,
				score: terms.reduce(
					(score, term) => score + (title.toLowerCase().includes(term) ? 1 : 0),
					0
				)
			}
		})
		.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || a.id.localeCompare(b.id))
}

export const getDefaultVoicePatch = (program: number): VoicePatchChoice => ({
	id: "gm",
	title: `${GENERAL_MIDI_INSTRUMENT_NAMES[program] ?? `Program ${program}`} — GM default`
})

export const getSynthVariants = (program: number): VoicePatchChoice[] => [
	getDefaultVoicePatch(program),
	{ id: "soft", title: "Soft" },
	{ id: "bright", title: "Bright" }
]

/** Logarithmic CC7 curve for Yoshimi (0.315 dB per step) so linear gains drop accurately. */
export const yoshimiVolume = (gain: number): number =>
	gain > 0 ? Math.max(0, Math.min(127, Math.round(127 + 63.5 * Math.log10(gain)))) : 0

/** Yoshimi glides part volume for ~100–200 ms after CC7 changes. */
export const YOSHIMI_VOLUME_GLIDE = 0.2

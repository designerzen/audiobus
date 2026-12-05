import { AMEN_STABS, type AmenStab } from "./amen-synth.ts"
import { AMEN_PATTERNS, normaliseSteps, type AmenPattern, type AmenStep } from "./amen-pattern.ts"

export const AMEN_STRETCH_MODES = {
	stretch: "Timestretch (keeps pitch)",
	repitch: "Repitch (Amiga)",
	slice: "Slice (no stretch)"
} as const
export const AMEN_QUANTISE = {
	off: "Off",
	"16": "1/16 note",
	"8": "1/8 note",
	"4": "1/4 note"
} as const
export const AMEN_MACHINES = { a500: "Amiga 500", a1200: "Amiga 1200", clean: "Clean" } as const
export const AMEN_NOTE_MODES = {
	follow: "Add variations",
	keys: "Play chops, stabs and scratches",
	off: "Ignore"
} as const
/** Replay rates of PAL Paula periods, named by their ProTracker note. */
export const AMEN_PAULA_RATES = {
	"8287": "C-2 · 8.3 kHz",
	"11084": "F-2 · 11.1 kHz",
	"13964": "A-2 · 14.0 kHz",
	"16574": "C-3 · 16.6 kHz",
	"20864": "E-3 · 20.9 kHz",
	"27928": "A-3 · 27.9 kHz"
} as const
export const AMEN_SCRATCHES = {
	baby: "Baby",
	chirp: "Chirp",
	transformer: "Transformer",
	tear: "Tear",
	spinback: "Spinback",
	brake: "Brake"
} as const
export type AmenScratch = keyof typeof AMEN_SCRATCHES
export const AMEN_BARS = [1, 2, 4, 8] as const

export interface AmenatorSettings {
	volume: number
	quantise: keyof typeof AMEN_QUANTISE
	pattern: AmenPattern
	stretch: keyof typeof AMEN_STRETCH_MODES
	/** Timestretch cycle length in milliseconds. */
	grain: number
	/** Semitones. */
	pitch: number
	/** Chop gate/decay fraction (0.15 = tight, 1 = full). */
	decay: number
	/** Bipolar DJ filter: -1 low-pass, 0 neutral, +1 high-pass. */
	filter: number
	/** Pre-Paula overdrive / crunch (0..1). */
	drive: number
	chaos: number
	machine: keyof typeof AMEN_MACHINES
	paulaRate: keyof typeof AMEN_PAULA_RATES
	eightBit: boolean
	ledFilter: boolean
	width: number
	stab: AmenStab
	noteMode: keyof typeof AMEN_NOTE_MODES
	playBreak: boolean
	bars: number
	/** Loop region of a loaded sample, in seconds; end 0 means the whole file. */
	start: number
	end: number
	snap: boolean
	steps: AmenStep[]
	/** Base64 of a loaded loop; empty for the built-in synthesised break. */
	sample: string
	fileName: string
}

export const AMEN_RANGES = {
	volume: [0, 1.5],
	grain: [8, 80],
	pitch: [-12, 12],
	decay: [0.15, 1],
	filter: [-1, 1],
	drive: [0, 1],
	chaos: [0, 1],
	width: [0, 1],
	start: [0, 600],
	end: [0, 600]
} as const

export const DEFAULT_AMENATOR_SETTINGS: Readonly<AmenatorSettings> = {
	volume: 0.8,
	quantise: "off",
	pattern: "original",
	stretch: "stretch",
	grain: 30,
	pitch: 0,
	decay: 1,
	filter: 0,
	drive: 0.15,
	chaos: 0.1,
	machine: "a500",
	paulaRate: "16574",
	eightBit: true,
	ledFilter: false,
	width: 0.35,
	stab: "rave",
	noteMode: "follow",
	playBreak: true,
	bars: 4,
	start: 0,
	end: 0,
	snap: true,
	steps: normaliseSteps(undefined),
	sample: "",
	fileName: ""
}

/** Apply the valid parts of a patch or a saved configuration over existing settings. */
export function amenatorSettings(
	patch: Record<string, unknown>,
	base: Readonly<AmenatorSettings> = DEFAULT_AMENATOR_SETTINGS
): AmenatorSettings {
	const next: AmenatorSettings = { ...base, steps: normaliseSteps(patch.steps ?? base.steps) }
	const target = next as unknown as Record<string, unknown>
	for (const [key, [min, max]] of Object.entries(AMEN_RANGES)) {
		const value = patch[key]
		if (typeof value === "number" && Number.isFinite(value)) {
			target[key] = Math.max(min, Math.min(max, value))
		}
	}
	for (const [key, choices] of [
		["pattern", AMEN_PATTERNS],
		["quantise", AMEN_QUANTISE],
		["stretch", AMEN_STRETCH_MODES],
		["machine", AMEN_MACHINES],
		["paulaRate", AMEN_PAULA_RATES],
		["stab", AMEN_STABS],
		["noteMode", AMEN_NOTE_MODES]
	] as const) {
		const value = patch[key]
		if (typeof value === "string" && Object.hasOwn(choices, value)) {
			target[key] = value
		}
	}
	for (const key of ["eightBit", "ledFilter", "playBreak", "snap"] as const) {
		if (typeof patch[key] === "boolean") {
			next[key] = patch[key] as boolean
		}
	}
	if ((AMEN_BARS as readonly unknown[]).includes(patch.bars)) {
		next.bars = patch.bars as number
	}
	for (const key of ["sample", "fileName"] as const) {
		if (typeof patch[key] === "string") {
			next[key] = patch[key] as string
		}
	}
	return next
}
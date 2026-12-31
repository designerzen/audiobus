import { GENERAL_MIDI_INSTRUMENT_NAMES } from "../../midi/general-midi-instrument-constants.ts"

export const OSCILLATOR_TYPES = ["sine", "square", "triangle", "sawtooth", "custom"] as const
export type OscillatorPresetShape = (typeof OSCILLATOR_TYPES)[number]

export interface OscillatorSynthPreset {
	name: string
	shape: OscillatorPresetShape
	slideDuration: number
	fadeDuration: number
	filterGain: number
	filterCutOff: number
	filterOverdrive: number
	filterResonance: number
	filterAttack: number
	filterRelease: number
	filterSustain: number
	filterDecay: number
	detune: number
}

export const OSCILLATOR_PRESET_PAD: OscillatorSynthPreset = {
	name: "pad",
	shape: "square",
	slideDuration: 0.1,
	fadeDuration: 10,
	filterGain: 0.7,
	filterCutOff: 1000,
	filterOverdrive: 2.5,
	filterResonance: 1.2,
	filterAttack: 0.7,
	filterRelease: 2,
	filterSustain: 0.6,
	filterDecay: 0.8,
	detune: 8
}

export const OSCILLATOR_PRESET_LEAD: OscillatorSynthPreset = {
	name: "lead",
	shape: "sine",
	slideDuration: 0.1,
	fadeDuration: 2,
	filterGain: 0.7,
	filterCutOff: 2500,
	filterOverdrive: 2.5,
	filterResonance: 0.9,
	filterAttack: 0.1,
	filterRelease: 0.4,
	filterSustain: 0.7,
	filterDecay: 0.15,
	detune: 12
}

export const OSCILLATOR_PRESET_BASS: OscillatorSynthPreset = {
	name: "bass",
	shape: "sine",
	slideDuration: 0.1,
	fadeDuration: 2,
	filterGain: 0.7,
	filterCutOff: 600,
	filterOverdrive: 2.5,
	filterResonance: 1.5,
	filterAttack: 0.02,
	filterRelease: 0.2,
	filterSustain: 0.5,
	filterDecay: 0.1,
	detune: 3
}

export const OSCILLATOR_PRESET_BRASS: OscillatorSynthPreset = {
	name: "brass",
	shape: "triangle",
	slideDuration: 0.1,
	fadeDuration: 18,
	filterGain: 0.7,
	filterCutOff: 1800,
	filterOverdrive: 2.5,
	filterResonance: 1.0,
	filterAttack: 0.007,
	filterRelease: 0.6,
	filterSustain: 0.75,
	filterDecay: 0.2,
	detune: 6
}

export const OSCILLATOR_PRESET_PLUCK: OscillatorSynthPreset = {
	name: "pluck",
	shape: "square",
	slideDuration: 0.1,
	fadeDuration: 2,
	filterGain: 0.7,
	filterCutOff: 2200,
	filterOverdrive: 2.5,
	filterResonance: 1.8,
	filterAttack: 0.002,
	filterRelease: 0.1,
	filterSustain: 0,
	filterDecay: 0.08,
	detune: 0
}

export const OSCILLATOR_PRESETS: readonly OscillatorSynthPreset[] = [
	OSCILLATOR_PRESET_PAD,
	OSCILLATOR_PRESET_LEAD,
	OSCILLATOR_PRESET_BASS,
	OSCILLATOR_PRESET_BRASS,
	OSCILLATOR_PRESET_PLUCK
]

export const GENERAL_MIDI_HUMAN_VOICE_PROGRAMS = [52, 53, 54, 85, 91] as const
const HUMAN_VOICE_PROGRAMS = new Set<number>(GENERAL_MIDI_HUMAN_VOICE_PROGRAMS)

export const GENERAL_MIDI_SYNTH_PROGRAMS: readonly number[] = [
	38,
	39,
	50,
	51,
	62,
	63,
	...Array.from({ length: 24 }, (_, index) => 80 + index),
	118
].filter((program) => !HUMAN_VOICE_PROGRAMS.has(program))

export interface GeneralMidiSynthPreset {
	program: number
	name: string
	type: "oscillator" | "dual-oscillator" | "triple-oscillator" | "synthesizer"
	options: {
		shape: "sine" | "square" | "triangle" | "sawtooth"
		detune: number
		amplitude: number
		slideDuration: number
		fadeDuration: number
		filterCutOff: number
		filterOverdrive: number
		filterResonance: number
		filterAttack: number
		filterDecay: number
		filterSustain: number
		filterRelease: number
	}
}

const SHAPES = ["sine", "square", "triangle", "sawtooth"] as const

const createGeneralMidiSynthPreset = (program: number): GeneralMidiSynthPreset => {
	const variation = program % 8
	const isBass = program === 38 || program === 39
	const isStrings = program === 50 || program === 51
	const isVoice = program === 54
	const isBrass = program === 62 || program === 63
	const isLead = program >= 80 && program <= 87
	const isPad = program >= 88 && program <= 95
	const isEffect = program >= 96 && program <= 103
	const isDrum = program === 118
	const type: GeneralMidiSynthPreset["type"] =
		isLead && variation === 0
			? "oscillator"
			: isLead && (variation === 2 || variation === 5)
				? "synthesizer"
				: isPad || isEffect || isStrings
					? "triple-oscillator"
					: "dual-oscillator"
	const shape = isBass
		? "sawtooth"
		: isStrings || isPad
			? "triangle"
			: isBrass || isLead
				? SHAPES[(variation + 1) % SHAPES.length]
				: SHAPES[variation % SHAPES.length]
	const filterCutOff = isBass
		? 520 + variation * 90
		: isPad
			? 900 + variation * 180
			: isEffect
				? 700 + variation * 330
				: isBrass
					? 1600 + variation * 250
					: 1300 + variation * 260

	return {
		program,
		name: GENERAL_MIDI_INSTRUMENT_NAMES[program] ?? `Program ${program}`,
		type,
		options: {
			shape,
			detune:
				isPad || isStrings ? 5 + variation * 2 : isEffect ? 3 + variation * 4 : variation,
			amplitude: isBass ? 0.42 : isPad ? 0.22 : 0.3,
			slideDuration: isLead
				? 0.025 + variation * 0.012
				: isPad
					? 0.16 + variation * 0.035
					: 0.05,
			fadeDuration: isPad || isStrings ? 8 + variation : isEffect ? 4 + variation : 1.5,
			filterCutOff,
			filterOverdrive: isBass || isBrass ? 2.2 : 1.35 + variation * 0.12,
			filterResonance: isEffect ? 1.1 + variation * 0.18 : 0.45 + variation * 0.09,
			filterAttack: isPad ? 0.25 + variation * 0.08 : isEffect ? 0.04 + variation * 0.05 : 0.01,
			filterDecay: isPad ? 0.7 + variation * 0.12 : 0.16 + variation * 0.04,
			filterSustain: isPad || isStrings || isVoice ? 0.72 : isDrum ? 0.05 : 0.48,
			filterRelease: isPad || isStrings ? 1.4 + variation * 0.25 : isEffect ? 0.8 + variation * 0.2 : 0.22
		}
	}
}

export const GENERAL_MIDI_SYNTH_PRESETS = new Map<number, GeneralMidiSynthPreset>(
	GENERAL_MIDI_SYNTH_PROGRAMS.map((program) => [program, createGeneralMidiSynthPreset(program)])
)

export const getGeneralMIDISynthPreset = (program: number): GeneralMidiSynthPreset | null =>
	GENERAL_MIDI_SYNTH_PRESETS.get(program) ?? null

/**
 * Instruments & Synthesis
 * Virtual instruments, oscillators, and sound generation
 */

export {
	// Constants
	INSTRUMENT_TYPE_SYNTH_OSCILLATOR,
	INSTRUMENT_TYPE_TONE_SYNTH,
	INSTRUMENT_TYPE_TONE_MONO_SYNTH,
	INSTRUMENT_TYPE_TONE_FM_SYNTH,
	INSTRUMENT_TYPE_TONE_PLUCK_STRING,
	INSTRUMENT_TYPE_TONE_SAMPLER,
	INSTRUMENT_TYPE_SCSYNTH_INSTRUMENT,
	INSTRUMENT_TYPE_WAM2,
	INSTRUMENT_CATEGORY_WAM2,
	INSTRUMENT_CATEGORY_OSCILLATOR,
	INSTRUMENT_CATEGORY_SYNTHESIS,
	INSTRUMENT_CATEGORY_FM,
	INSTRUMENT_CATEGORY_PHYSICAL,
	INSTRUMENT_CATEGORY_SAMPLING,
	INSTRUMENT_CATEGORY_SUPERCOLLIDER,
	EXTERNAL_DATA_KEY_SCSYNTH,
	EXTERNAL_DATA_KEY_SAMPLE_URLS,
	INSTRUMENTS,
	registerInstrument,
	// Types
	type InstrumentMetadata
} from "./instrument-types.ts"

export {
	InstrumentFactory,
	createInstrument,
	getAvailableInstruments,
	getInstrumentMetadata
} from "./instrument-factory.ts"

export {
	getAvailableInstrumentFactories,
	getInstrumentFactoriesByCategory,
	createInstrumentById,
	getInstrumentCategories,
	type InstrumentUIFactory
} from "./instrument-factory-ui.ts"

export { createSampleBankPlayer } from "./sample-bank-player.ts"
export type {
	SampleInterruptMode,
	SampleBankEntry,
	SampleBank,
	SampleBankPlayerOptions,
	SampleBankPlayer
} from "./sample-bank-player.ts"

export { createVoiceSynthDef } from "./super-collider/synthdef.ts"
export type {
	SynthDefEnvelope,
	SynthDefOperator,
	SynthDefNoise,
	SynthDefFMPatch,
	SynthDefWaveform
} from "./super-collider/synthdef.ts"

export * from "./oscillators/presets.ts"
export * from "./general-midi-instruments.data.ts"
export * from "./voice-engines/index.ts"
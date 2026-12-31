/**
 * IO Chain - Input, Transformation, Output
 * Handles audio routing, MIDI I/O, and signal processing
 */

// Input/Output Factories
export { createInputById, getAvailableInputFactories } from "./input-factory.ts"

export { createOutputById, getAvailableOutputFactories } from "./output-factory.ts"

// Input Manager
export { default as InputManager } from "./input-manager.ts"

// Output Manager
export { default as OutputManager } from "./output-manager.ts"

// IO Chain coordination
export { default as IOChain } from "./IO-chain.ts"

// Chord performance over any output
export {
	ChordPerformer,
	CHORD_PLAY_MODE,
	STRUM_PLAY_MODE,
	ARPEGGIO_PLAY_MODE,
	HARP_PLAY_MODE,
	SINGLE_NOTE_PLAY_MODE,
	DEFAULT_STRUM_SPREAD_MS,
	STRUM_UPSTROKE_VELOCITY_SCALE
} from "./chord-performer.ts"

// Bar-aligned AI backing melody accompaniment
export {
	BACKING_SOURCE,
	BAR_STEPS,
	backingHarmony,
	createBackingSeed,
	constrainBacking,
	createBackingMelody
} from "./backing-melody.ts"
export type {
	BackingHarmony,
	BackingSeedNote,
	QuantizedBackingNote,
	BackingSeedSequence,
	ConstrainedBackingNote,
	BackingMelodyModel,
	BackingMelodyPlayer,
	BackingMelodyNoteEvent,
	BackingMelodyOptions,
	BackingMelodySettings
} from "./backing-melody.ts"

// Audio utilities: latency, glitches, one-shot buffer playback, speech announcer
export { readAudioGlitches, createAudioGlitchMonitor } from "./audio-glitches.ts"
export type {
	AudioGlitchStats,
	AudioGlitchMonitorOptions,
	AudioGlitchMonitor
} from "./audio-glitches.ts"
export {
	AUDIO_LATENCY_NAMES,
	DEFAULT_AUDIO_LATENCY,
	AUDIO_LATENCY_STABLE_SECONDS,
	resolveAudioLatencyHint
} from "./audio-latency.ts"
export type { AudioLatencyName } from "./audio-latency.ts"
export { playTrack } from "./play-track.ts"
export type { PlayTrackOptions } from "./play-track.ts"
export {
	hasSpeech,
	selectSpeechVoice,
	sanitiseSpeechText,
	say,
	stopSpeaking,
	isVoiceActive
} from "./speech-announcer.ts"

// Master recording, shared by every Recorder output
export { AudioRecording, getAudioRecording } from "./recording/audio-recording.ts"
export {
	encodeWave,
	RECORDING_STATE_CHANGED,
	type RecordingBits
} from "./recording/recording-format.ts"
export {
	createSessionMediaCapture,
	canvasVideoRecorder,
	encodeVideo
} from "./recording/session-media.ts"
export type {
	SessionMediaKind,
	SessionMediaChunkMetadata,
	MediaRecorderConstructorLike,
	SessionMediaCaptureOptions,
	SessionMediaCapture
} from "./recording/session-media.ts"
export { createSessionNotePlayer } from "./recording/session-note-player.ts"
export type {
	SessionNoteEvent,
	SessionNoteWindow,
	SessionNoteReader,
	SessionNotePlayerState,
	SessionNotePlayerOptions,
	SessionNotePlayer
} from "./recording/session-note-player.ts"

// Multi-player generative Music Factory composition engine
export * from "./music-factory/index.ts"
export * from "./performance-output.ts"

// Transformer functionality
export { tranformerFactory, TRANSFORMER_TYPE, TRANSFORMERS } from "./transformer-factory.ts"

export { default as TransformerManager } from "./transformer-manager.ts"

export { default as TransformerManagerWorker } from "./transformer-manager-worker.ts"

export {
	DEFAULT_PRESET_LIBRARY,
	PRESETS,
	PRESET_CATEGORIES,
	createPresetTransformers,
	type PresetStep,
	type TransformerPreset
} from "./transformer-presets.ts"

// Definitions and metadata
export * from "./definitions-index.ts"
export {
	INPUT_DEFINITIONS,
	getInputDefinition,
	getInputIcon,
	getInputsByCategory,
	type InputDefinition
} from "./input-definitions.ts"

export {
	OUTPUT_DEFINITIONS,
	getOutputDefinition,
	getOutputIcon,
	getOutputsByCategory,
	type OutputDefinition
} from "./output-definitions.ts"

export {
	TRANSFORMER_DEFINITIONS,
	getTransformerDefinition,
	getTransformerIcon,
	getTransformersByCategory,
	type TransformerDefinition
} from "./transformer-definitions.ts"

// Sub-module exports
export * from "./inputs/index.ts"
export * from "./outputs/index.ts"
export * from "./transformers/index.ts"
export * from "./events/index.ts"
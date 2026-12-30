/**
 * Output type identifiers
 * Single source of truth for output IDs used throughout the application
 */

export const IMPULSE_RESPONSE = "impulse-response" as const
export const CONSOLE = "console" as const
export const NOTE_MONITOR = "note-monitor" as const
export const SONG_TREE = "song-tree" as const
export const SION = "sion" as const
export const SAMPLE_PLAYER = "sample-player" as const
export const LOOP_PLAYER = "loop-player" as const
export const TIMELINE = "timeline" as const
export const LYRIA = "lyria" as const
export const CHROMATIC_SAMPLER = "chromatic-sampler" as const
export const ROMPLER = "rompler" as const
export const HARMONY_SAMPLER = "harmony-sampler" as const
export const EVENT_RECORDER = "event-recorder" as const
export const OSC = "osc" as const
export const FRETBOARD_GUIDE = "fretboard-guide" as const
export const PROTOCOL = "protocol" as const
export const PERFORMANCE = "performance" as const
export const RECORDER = "recorder" as const
export const DESCRIBE = "describe" as const
export const NOTATION = "notation" as const
export const SPECTRUM_ANALYSER = "spectrum-analyser" as const
export const SPEECH_SYNTHESIS = "speech-synthesis" as const
export const VIBRATOR = "vibrator" as const
export const WAM2 = "wam2" as const
export const MOOG = "moog" as const
export const FM = "fm" as const
export const HORN = "horn" as const
export const BELL_TREE = "bell-tree" as const
export const MALLETS = "mallets" as const
export const HAND_PERCUSSION = "hand-percussion" as const
export const KALIMBA = "kalimba" as const
export const VIBRAPHONE = "vibraphone" as const
export const WORLD_STRINGS = "world-strings" as const
export const ELECTRIC_PIANO = "electric-piano" as const
export const HARP = "harp" as const
export const PIANO = "piano" as const
export const FLUTES = "flutes" as const
export const REEDS = "reeds" as const
export const VIOLIN = "violin" as const
export const GUITAR = "guitar" as const
export const ZETA = "zeta" as const
export const MONOTRON = "monotron" as const
export const PDE = "pde" as const
export const EQUATIONS = "equations" as const
export const WAVEGUIDE = "waveguide" as const
export const MULTI_OSCILLATOR = "multi-oscillator" as const
export const TB303 = "tb303" as const
export const SYNTH_303 = "303" as const
export const TR808 = "tr808" as const
export const WAM = "wam" as const
export const YOSHIMI = "yoshimi" as const
export const WEBMIDI = "webmidi" as const
export const NATIVE_MIDI = "native-midi" as const
export const BLE_MIDI = "ble-midi" as const
export const MIDI2 = "midi2" as const
export const MIDI2_NATIVE = "midi2-native" as const
export const SUPERSONIC = "supersonic" as const
export const METRONOME = "metronome" as const
export const AUDIO_CLICK = "audio-click" as const
export const DRUM_ACCOMPANIMENT = "drum-accompaniment" as const
export const AMENATOR = "amenator" as const
export const DRUM_KIT = "drum-kit" as const
export const BUTTERCHURN = "butterchurn" as const
export const WEBCLAP_PREFIX = "webclap:" as const
export const webclapOutputId = (pluginId: string): `webclap:${string}` =>
	`${WEBCLAP_PREFIX}${pluginId}`
export const EFFECT_PREFIX = "effect:" as const
/** Impulse Response keeps its original ID so saved workspaces still restore it. */
export const effectOutputId = (effectId: string): typeof IMPULSE_RESPONSE | `effect:${string}` =>
	effectId === IMPULSE_RESPONSE ? IMPULSE_RESPONSE : `${EFFECT_PREFIX}${effectId}`

export type OutputId =
	| typeof IMPULSE_RESPONSE
	| typeof SION
	| typeof NOTE_MONITOR
	| typeof SONG_TREE
	| typeof SAMPLE_PLAYER
	| typeof LOOP_PLAYER
	| typeof TIMELINE
	| typeof LYRIA
	| typeof CHROMATIC_SAMPLER
	| typeof ROMPLER
	| typeof HARMONY_SAMPLER
	| typeof EVENT_RECORDER
	| typeof OSC
	| typeof FRETBOARD_GUIDE
	| typeof PROTOCOL
	| typeof PERFORMANCE
	| typeof RECORDER
	| `webclap:${string}`
	| `effect:${string}`
	| typeof CONSOLE
	| typeof DESCRIBE
	| typeof NOTATION
	| typeof SPECTRUM_ANALYSER
	| typeof SPEECH_SYNTHESIS
	| typeof VIBRATOR
	| typeof WAM2
	| typeof MOOG
	| typeof FM
	| typeof HORN
	| typeof BELL_TREE
	| typeof MALLETS
	| typeof HAND_PERCUSSION
	| typeof KALIMBA
	| typeof VIBRAPHONE
	| typeof WORLD_STRINGS
	| typeof ELECTRIC_PIANO
	| typeof HARP
	| typeof PIANO
	| typeof FLUTES
	| typeof REEDS
	| typeof VIOLIN
	| typeof GUITAR
	| typeof ZETA
	| typeof MONOTRON
	| typeof PDE
	| typeof EQUATIONS
	| typeof WAVEGUIDE
	| typeof MULTI_OSCILLATOR
	| typeof TB303
	| typeof SYNTH_303
	| typeof TR808
	| typeof WAM
	| typeof YOSHIMI
	| typeof WEBMIDI
	| typeof NATIVE_MIDI
	| typeof BLE_MIDI
	| typeof MIDI2
	| typeof MIDI2_NATIVE
	| typeof SUPERSONIC
	| typeof METRONOME
	| typeof AUDIO_CLICK
	| typeof DRUM_ACCOMPANIMENT
	| typeof AMENATOR
	| typeof DRUM_KIT
	| typeof BUTTERCHURN
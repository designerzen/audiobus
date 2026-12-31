/**
 * MIDI Module
 * MIDI protocol handling, channels, and commands
 */

// MIDI constants
export * from "./midi-constants.js"

// MIDI commands
export { default as MIDICommand } from "./midi-command.ts"

// MIDI channels
export { ALL_MIDI_CHANNELS, ALL_MIDI_CHANNEL_LABELS } from "./midi-channels.ts"

// MIDI requested commands
export { default as MIDIRequestedCommand } from "./midi-requested-command.ts"

// MIDI 2.0 utilities
export * from "./midi2-utils.ts"
export * from "./midi-ump.ts"

// Feedback loop protection shared by MIDI inputs and outputs
export * from "./midi-echo-guard.ts"

// Electron native MIDI, from either preload shape
export * from "./native-midi-bridge.ts"

// MIDI 2.0 Flex Data (Set Chord Name, Set Key Signature, Set Tempo)
export * from "./flex-data.ts"

// MIDI Clock sync, pulse tracker, and cross-port clock echo detection
export * from "./midi-pulse-tracker.ts"
export * from "./midi-clock-echo.ts"
export * from "./midi-clock-sync.ts"

// General MIDI channel-10 percussion I/O
export * from "./general-midi-percussion-output.ts"

// Per-device MIDI integration modes and performer routing
export * from "./midi-device-integration.ts"
export * from "./midi-routing.ts"
export * from "./person-eyebrow-expression.ts"

// WebMIDILink cross-window MIDI bridge
export * from "./weblink.ts"

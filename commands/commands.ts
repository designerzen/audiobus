export { INPUT_EVENT, OUTPUT_EVENT } from "../events/event-constants.ts"

// Things that this app can do!

export const VOLUME_INCREASE = "volumeIncrease"
export const VOLUME_DECREASE = "volumeDecrease"
export const VOLUME_MUTE = "volumeMute"
export const TEMPO_INCREASE = "tempoIncrease"
export const TEMPO_DECREASE = "tempoDecrease"
export const TEMPO_RESET = "tempoReset"
export const TEMPO_TAP = "tempoTap"
export const PLAYBACK_TOGGLE = "playbackToggle"
export const PLAYBACK_START = "playbackStart"
export const PLAYBACK_STOP = "playbackStop"
export const NOTE_ON = "noteOn"
export const NOTE_OFF = "noteOff"
export const CONTROL_CHANGE = "controlChange"
export const PROGRAM_CHANGE = "programChange"
export const PITCH_BEND = "pitchBend"
export const MIDI_CLOCK = "midiClock"
export const DVS_CLOCK = "dvsClock"
export const DVS_POSITION = "dvsPosition"
export const DVS_START = "dvsStart"
export const DVS_STOP = "dvsStop"
export const MIDI_CONTINUE = "midiContinue"
export const MIDI_START = "midiStart"
export const MIDI_STOP = "midiStop"

// MIDI 2 per-note expression: number is the note, value uses MIDI 1 ranges.
export const PER_NOTE_PITCH_BEND = "perNotePitchBend"
export const PER_NOTE_CONTROLLER = "perNoteController"
// A sung syllable from a song's lyrics: `text` is the syllable, `lyric` the song and where it is.
export const LYRIC = "lyric"
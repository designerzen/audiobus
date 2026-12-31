/**
 * Exporters
 * Export recordings to project, MIDI, notation and tracker formats
 */

export {
	createDawProjectFromAudioEventRecording,
	createDawProjectFromSong,
	createSessionDAWProject
} from "./adapter-dawproject.ts"
export type {
	DawProjectExportOptions,
	SessionExportEvent,
	SessionExportManifest,
	SessionDawProjectOptions
} from "./adapter-dawproject.ts"
export {
	createMEDFileFromAudioEventRecording,
	createAndDownloadMEDFile,
	saveMEDToLocalFileSystem
} from "./adapter-med-file.ts"
export { createMIDIFileFromAudioEventRecording } from "./adapter-midi-file.ts"
export {
	vlq,
	midiHeader,
	tempoTrack,
	encodeMIDITrack,
	createMIDIFileFromEvents
} from "./session-midi.ts"
export type {
	SessionMidiTempoEvent,
	SessionMidiEvent,
	SessionMidiOptions
} from "./session-midi.ts"
export { createMIDIMarkdownFromAudioEventRecording } from "./adapter-midi-markdown.ts"
export {
	createMusicXMLFromAudioEventRecording,
	createMusicXMLFromSong,
	createSessionMusicXML,
	createMXLFromAudioEventRecording,
	createMXLFromSong
} from "./adapter-musicxml.ts"
export type { MusicXMLExportOptions, SessionMusicXMLOptions } from "./adapter-musicxml.ts"
export {
	createVexFlowHTMLFromAudioEventRecording,
	renderVexFlowToContainer
} from "./adapter-vexflow.ts"

export { createABCFromAudioEventRecording } from "./adapter-abc.ts"
export { createMIDICSVFromAudioEventRecording } from "./adapter-midi-csv.ts"
export { saveExportToLocalFileSystem, saveScoreToLocalFileSystem } from "./download-score.ts"
export { createMMLFromAudioEventRecording } from "./adapter-mml.ts"
export { createRTTTLFromAudioEventRecording } from "./adapter-rtttl.ts"
export { createLilyPondFromAudioEventRecording } from "./adapter-lilypond.ts"
export { createNoteSequenceFromAudioEventRecording } from "./adapter-note-sequence.ts"
export * from "./adapter-interchange.ts"
export { exportProjectNotes } from "./adapter-project-notes.ts"
export { createReaperFromAudioEventRecording } from "./adapter-reaper.ts"

export * from "./registry.ts"
export { createMuseScoreFromAudioEventRecording } from "./adapter-musescore.ts"

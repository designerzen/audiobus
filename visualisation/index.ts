/**
 * Audio Visualisation Module
 * Spectrum analysis and real-time visualization of audio data
 */

// Core visualisation classes
export { SpectrumAnalyzer } from "./SpectrumAnalyzer.ts"
export { FilterDisplay } from "./FilterDisplay.ts"
export { ExampleVisualiser } from "./ExampleVisualiser.ts"

// Visualiser types
export { Visualiser } from "./visualisers/Visualiser.ts"
export type { IVisualiser } from "./visualisers/IVisualiser.ts"

// Individual visualisers
export { Harmongraph } from "./visualisers/Harmongraph.ts"
export { Bars } from "./visualisers/Bars.ts"
export { Scope } from "./visualisers/Scope.ts"
export { Plasma } from "./visualisers/Plasma.ts"

// Colour utilities
export { Colour } from "./colour/Colour.ts"
export { Rainbows } from "./colour/Rainbows.ts"
export { RenderSurface } from "./renderers/RenderSurface.ts"
export type { RenderLayer, VisualisationMode } from "./renderers/RenderSurface.ts"
export { AudioAnalysis, sampleAmplitude, sampleVisualiserAudio } from "./AudioAnalysis.ts"
export type { VisualiserAudioMode, VisualiserAudioFrame } from "./AudioAnalysis.ts"
export { drawSpectrum, drawWaveform } from "./renderers/CanvasSignalRenderer.ts"
export type { SpectrumStyle } from "./renderers/CanvasSignalRenderer.ts"
export {
	CLEFF_TREBLE,
	CLEFF_MAIN,
	CLEFF_BASS,
	STAVE,
	NOTATION,
	STAFF_LINE_COUNT,
	STAFF_NOTE_SLOTS,
	STAVE_SIZES,
	getStave,
	getNotationForNoteNumber,
	getStaffSlotForNoteNumber,
	getClefNameForNotes,
	getCleff,
	getNotationLayout,
	drawNotation,
	getNotationBounds,
	midiToNotation,
	createNotation
} from "./notation-overlay.ts"
export type {
	ClefName,
	NotationNoteLayout,
	NotationLayout,
	NotationBounds,
	NotationDisplay
} from "./notation-overlay.ts"
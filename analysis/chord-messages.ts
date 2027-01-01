export const CHORD_RESULT = "chord-result"
export const CHORD_ERROR = "chord-error"

export interface ChordRequest {
	/** Mono audio at ANALYSIS_SAMPLE_RATE. */
	samples: Float32Array
}

export type ChordResponse =
	| { type: typeof CHORD_RESULT; classes: Uint8Array }
	| { type: typeof CHORD_ERROR; message: string }
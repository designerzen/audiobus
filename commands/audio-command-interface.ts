export interface IAudioCommand {
	// Handy places to store information about this command
	id: string | number
	previous?: IAudioCommand
	next?: IAudioCommand

	type: string
	bpm?: number
	subtype: string
	number: number

	channel: number

	// Recording provenance when the same input feeds multiple chains.
	chainId?: string
	chainName?: string

	// velocity / amplitude value
	velocity: number
	startAt: number
	endAt: number

	// pitch value from MIDI is 0 -> 16383
	value: number
	pitchBend: number
	// MIDI 2 per-note controller index, and whether it is registered rather than assignable.
	controller?: number
	registered?: boolean

	time: number
	// AudioContext time in seconds of the source event (e.g. a DVS pilot zero crossing)
	audioTime?: number
	timeCode: number

	text: string

	// UNOFFICAl: Uint8Array
	raw: Uint8Array
	// Preserve native UMP precision alongside the MIDI 1-compatible command fields.
	ump?: number[]
	// A lyric command's song and the syllable it lights (formats/lyrics).
	lyric?: import("../formats/lyrics").LyricCue
	/** Zero-based UMP group. Byte MIDI occupies group zero. */
	midiGroup?: number
	umpOriginal?: {
		type: string
		number: number
		velocity: number
		value: number
		channel?: number
	}
	// UNOFFICIAL: From Device (uuid)
	from: string
	// Persistent local input identity, independent of device-supplied source labels.
	inputId?: string
}
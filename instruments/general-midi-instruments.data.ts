import instrumentData from "./general-midi-instruments.json" with { type: "json" }

export const PLAYBACK_MODE_ONE_SHOT = "one-shot"
export const PLAYBACK_MODE_CONTINUOUS = "continuous"

export const PLAY_MODE_CHORD = "chord"
export const PLAY_MODE_STRUM = "strum"
export const PLAY_MODE_ARPEGGIO = "arpeggio"
export const PLAY_MODE_HARP = "harp"
export const PLAY_MODE_SINGLE_NOTE = "single-note"

export const PLAY_MODES = Object.freeze([
	PLAY_MODE_CHORD,
	PLAY_MODE_STRUM,
	PLAY_MODE_ARPEGGIO,
	PLAY_MODE_HARP,
	PLAY_MODE_SINGLE_NOTE
] as const)

export type GeneralMIDIPlayMode = (typeof PLAY_MODES)[number]
export type GeneralMIDIPlaybackMode =
	| typeof PLAYBACK_MODE_ONE_SHOT
	| typeof PLAYBACK_MODE_CONTINUOUS

export interface GeneralMIDIInstrumentRecord {
	readonly program: number
	readonly name: string
	readonly location: string
	readonly title: string
	readonly group: string
	readonly family: string
	readonly playMode: GeneralMIDIPlayMode
	readonly repetitionRate: number
	readonly maxRepetitionRate: number
	readonly synthRepetitionRate: number
	readonly synthMaxRepetitionRate: number
	readonly playbackMode: GeneralMIDIPlaybackMode
	readonly oneShot: boolean
	readonly continuous: boolean
	readonly reverb: false | Readonly<Record<string, unknown>>
	readonly lpf: false | Readonly<Record<string, unknown>>
	readonly compressor: false | Readonly<Record<string, unknown>>
}

const REQUIRED_FIELDS = [
	"program",
	"name",
	"location",
	"title",
	"group",
	"family",
	"playMode",
	"repetitionRate",
	"maxRepetitionRate",
	"synthRepetitionRate",
	"synthMaxRepetitionRate",
	"playbackMode",
	"oneShot",
	"continuous",
	"reverb",
	"lpf",
	"compressor"
] as const

const freezeEffect = (
	effect: false | Record<string, unknown>
): false | Readonly<Record<string, unknown>> =>
	effect === false ? false : Object.freeze({ ...effect })

const validateInstrument = (
	instrument: Record<string, unknown>,
	index: number
): GeneralMIDIInstrumentRecord => {
	if (!instrument || instrument.program !== index) {
		throw new Error(`General MIDI instrument ${index} has an invalid program number`)
	}
	for (const field of REQUIRED_FIELDS) {
		if (!(field in instrument)) {
			throw new Error(`General MIDI instrument ${index} is missing ${field}`)
		}
	}
	if (!(PLAY_MODES as readonly string[]).includes(String(instrument.playMode))) {
		throw new Error(
			`General MIDI instrument ${index} has invalid playMode ${String(instrument.playMode)}`
		)
	}
	if (
		instrument.playbackMode !== PLAYBACK_MODE_ONE_SHOT &&
		instrument.playbackMode !== PLAYBACK_MODE_CONTINUOUS
	) {
		throw new Error(
			`General MIDI instrument ${index} has invalid playbackMode ${String(instrument.playbackMode)}`
		)
	}
	if (instrument.oneShot === instrument.continuous) {
		throw new Error(`General MIDI instrument ${index} must be either one-shot or continuous`)
	}
	for (const [field, maxField] of [
		["repetitionRate", "maxRepetitionRate"],
		["synthRepetitionRate", "synthMaxRepetitionRate"]
	] as const) {
		const rate = Number(instrument[field])
		const maxRate = Number(instrument[maxField])
		if (!Number.isFinite(rate) || rate < 0) {
			throw new Error(`General MIDI instrument ${index} has invalid ${field}`)
		}
		if (!Number.isFinite(maxRate) || maxRate < rate) {
			throw new Error(`General MIDI instrument ${index} has invalid ${maxField}`)
		}
	}
	return Object.freeze({
		...(instrument as unknown as GeneralMIDIInstrumentRecord),
		reverb: freezeEffect(instrument.reverb as false | Record<string, unknown>),
		lpf: freezeEffect(instrument.lpf as false | Record<string, unknown>),
		compressor: freezeEffect(instrument.compressor as false | Record<string, unknown>)
	})
}

const rawInstruments = instrumentData as unknown as Record<string, unknown>[]
if (!Array.isArray(rawInstruments) || rawInstruments.length !== 128) {
	throw new Error("The General MIDI instrument data file must contain 128 programs")
}

export const GENERAL_MIDI_INSTRUMENT_DATA: readonly GeneralMIDIInstrumentRecord[] = Object.freeze(
	rawInstruments.map(validateInstrument)
)

const normaliseLookupKey = (value: unknown): unknown =>
	typeof value === "string" ? value.trim().toLowerCase() : value

const INSTRUMENT_DATA_BY_KEY = new Map<unknown, GeneralMIDIInstrumentRecord>()
GENERAL_MIDI_INSTRUMENT_DATA.forEach((instrument) => {
	INSTRUMENT_DATA_BY_KEY.set(instrument.program, instrument)
	INSTRUMENT_DATA_BY_KEY.set(String(instrument.program), instrument)
	INSTRUMENT_DATA_BY_KEY.set(normaliseLookupKey(instrument.name), instrument)
	INSTRUMENT_DATA_BY_KEY.set(normaliseLookupKey(instrument.title), instrument)
	INSTRUMENT_DATA_BY_KEY.set(normaliseLookupKey(instrument.location), instrument)
	INSTRUMENT_DATA_BY_KEY.set(
		normaliseLookupKey(instrument.location.replace(/-mp3$/, "")),
		instrument
	)
})

export const getGeneralMIDIInstrumentData = (
	preset: number | string | null | undefined
): GeneralMIDIInstrumentRecord | null =>
	INSTRUMENT_DATA_BY_KEY.get(normaliseLookupKey(preset)) ?? null

export const getGeneralMIDIRepetitionRate = (
	preset: number | string | null | undefined,
	sampleBased = true
): number => {
	const data = getGeneralMIDIInstrumentData(preset)
	return (sampleBased ? data?.repetitionRate : data?.synthRepetitionRate) ?? 0
}

export const getGeneralMIDIMaxRepetitionRate = (
	preset: number | string | null | undefined,
	sampleBased = true
): number => {
	const data = getGeneralMIDIInstrumentData(preset)
	return (
		(sampleBased ? data?.maxRepetitionRate : data?.synthMaxRepetitionRate) ??
		getGeneralMIDIRepetitionRate(preset, sampleBased)
	)
}

export const getGeneralMIDIPlayMode = (
	preset: number | string | null | undefined
): GeneralMIDIPlayMode => getGeneralMIDIInstrumentData(preset)?.playMode ?? PLAY_MODE_CHORD

export default GENERAL_MIDI_INSTRUMENT_DATA

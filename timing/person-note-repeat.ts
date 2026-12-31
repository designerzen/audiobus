import { DEFAULT_CLOCK_DIVISIONS_PER_BAR } from "./arpeggio.ts"

export const NOTE_REPEAT_PPQ = 24
export const DEFAULT_NOTE_REPEAT_TICKS = NOTE_REPEAT_PPQ
export const STRING_NOTE_REPEAT_TICKS = NOTE_REPEAT_PPQ / 2
export const SPEECH_NOTE_REPEAT_TICKS = NOTE_REPEAT_PPQ * 2

/** Rates a mouth/expression control can step through, slowest first. Zero holds the note. */
export const MOUTH_REPEAT_RATES = Object.freeze([0, 0.5, 1, 2, 3, 4, 6, 8] as const)
const MOUTH_REPEAT_HYSTERESIS = 0.15

const LEGACY_FAST_REPEAT_FAMILIES = new Set(["Strings", "Ensemble"])
const LEGACY_CONTINUOUS_TYPES = new Set([
	"oscillator",
	"synthesizer",
	"worklet",
	"yoshimi",
	"web audio module 1",
	"web audio module 2"
])

export interface RepeatableInstrument {
	type?: string
	name?: string
	instrumentFamily?: string
	family?: string
	repetitionRate?: number | string | null
	maxRepetitionRate?: number | string | null
	isOneShot?: boolean
	playbackMode?: string
	instruments?: readonly RepeatableInstrument[]
	getNoteRepeatDuration?(noteNumber?: number): number | undefined
}

export interface RepeatablePerformer {
	activeInstrument?: RepeatableInstrument
	options?: {
		repetitionRate?: number | string | null
		mouthRepeatRate?: boolean
		noteRepeatTicks?: number | null
		autoRepeat?: boolean
	}
	mouthCurvePosition?: number
	mouthRepeatRateStep?: number
	singing?: boolean
	noteVelocity?: number
	noteNumber?: number
	activeNotes?: Map<number, Iterable<number | { noteNumber?: number }>>
	lastNoteRepeatedTick?: number
	lastNoteRepeatedAt?: number
}

const isInstrumentGroup = (instrument?: RepeatableInstrument): boolean =>
	Boolean(instrument?.instruments?.length) && instrument?.type !== "composite"

const getPlayableInstrument = (
	instrument?: RepeatableInstrument
): RepeatableInstrument | undefined => {
	if (!isInstrumentGroup(instrument)) {
		return instrument
	}
	let playable: RepeatableInstrument | undefined = instrument
	const visited = new Set<RepeatableInstrument>()
	while (playable && isInstrumentGroup(playable) && !visited.has(playable)) {
		visited.add(playable)
		playable = playable.instruments?.[0]
	}
	return playable ?? instrument
}

const isRateSet = (value: unknown): boolean =>
	value !== undefined && value !== null && value !== "" && value !== "template"

const toRate = (value: unknown): number | null => {
	const rate = Number(value)
	return Number.isFinite(rate) && rate >= 0 ? rate : null
}

const rateToTicks = (rate: number, ticksPerBeat: number): number =>
	rate > 0 ? Math.max(1, ticksPerBeat / rate) : 0

const getLegacyRepeatRate = (instrument?: RepeatableInstrument): number => {
	const instrumentType = instrument?.type ?? instrument?.name ?? ""
	const instrumentFamily = instrument?.instrumentFamily ?? instrument?.family ?? ""
	if (LEGACY_CONTINUOUS_TYPES.has(instrumentType)) {
		return 0
	}
	if (instrumentType === "speech") {
		return NOTE_REPEAT_PPQ / SPEECH_NOTE_REPEAT_TICKS
	}
	if (LEGACY_FAST_REPEAT_FAMILIES.has(instrumentFamily)) {
		return NOTE_REPEAT_PPQ / STRING_NOTE_REPEAT_TICKS
	}
	return NOTE_REPEAT_PPQ / DEFAULT_NOTE_REPEAT_TICKS
}

export const getPersonRepeatRates = (
	person?: RepeatablePerformer
): { rate: number; maxRate: number } => {
	const instrument = getPlayableInstrument(person?.activeInstrument)
	let rate: number
	let maxRate: number
	if (instrument && "repetitionRate" in instrument) {
		rate = toRate(instrument.repetitionRate) ?? 0
		maxRate = toRate(instrument.maxRepetitionRate) ?? rate
	} else {
		rate = maxRate = getLegacyRepeatRate(instrument)
	}

	const override = person?.options?.repetitionRate
	const parsedOverride = isRateSet(override) ? toRate(override) : null
	if (parsedOverride !== null) {
		rate = parsedOverride
	}
	return { rate, maxRate: Math.max(rate, maxRate) }
}

export const selectMouthRepeatRate = (
	rate: number,
	maxRate: number,
	position?: number,
	previousRate?: number
): number => {
	let first = 0
	while (first < MOUTH_REPEAT_RATES.length && !(MOUTH_REPEAT_RATES[first] > rate)) {
		first++
	}
	let end = first
	while (end < MOUTH_REPEAT_RATES.length && MOUTH_REPEAT_RATES[end] <= maxRate) {
		end++
	}
	const highestStep = end - first
	if (highestStep < 1) {
		return rate
	}
	const opening =
		typeof position === "number" && Number.isFinite(position)
			? Math.min(1, Math.max(0, position))
			: 0
	const scaled = opening * highestStep
	let previousStep = -1
	if (previousRate === rate) {
		previousStep = 0
	} else if (previousRate !== undefined) {
		const ladderIndex = (MOUTH_REPEAT_RATES as readonly number[]).indexOf(previousRate)
		if (ladderIndex >= first && ladderIndex < end) {
			previousStep = ladderIndex - first + 1
		}
	}
	if (
		previousRate !== undefined &&
		previousStep >= 0 &&
		Math.abs(scaled - previousStep) < 0.5 + MOUTH_REPEAT_HYSTERESIS
	) {
		return previousRate
	}
	const step = Math.round(scaled)
	return step === 0 ? rate : MOUTH_REPEAT_RATES[first + step - 1]
}

export const getPersonNoteRepeatRate = (person?: RepeatablePerformer): number => {
	const { rate, maxRate } = getPersonRepeatRates(person)
	if (person?.options?.mouthRepeatRate !== true || maxRate <= rate) {
		return rate
	}
	const selected = selectMouthRepeatRate(
		rate,
		maxRate,
		person.mouthCurvePosition,
		person.mouthRepeatRateStep
	)
	person.mouthRepeatRateStep = selected
	return selected
}

const getConfiguredNoteRepeatTicks = (
	person: RepeatablePerformer | undefined,
	ticksPerBeat: number
): number => {
	const ticksOverride = Number(person?.options?.noteRepeatTicks)
	if (
		!isRateSet(person?.options?.repetitionRate) &&
		person?.options?.noteRepeatTicks != null &&
		Number.isInteger(ticksOverride) &&
		ticksOverride >= 0
	) {
		return ticksOverride
	}
	return rateToTicks(getPersonNoteRepeatRate(person), ticksPerBeat)
}

const limitTicksToNote = (
	ticks: number,
	instrument: RepeatableInstrument | undefined,
	note: number | { noteNumber?: number } | undefined,
	tickDurationMs: number
): number => {
	const noteNumber = typeof note === "object" && note !== null ? note.noteNumber : note
	const duration = instrument?.getNoteRepeatDuration?.(noteNumber)
	return typeof duration === "number" && Number.isFinite(duration) && duration >= 0
		? Math.min(ticks, Math.max(1, Math.floor((duration * 1000) / tickDurationMs)))
		: ticks
}

export const getPersonNoteRepeatTicks = (
	person?: RepeatablePerformer,
	ticksPerBeat = DEFAULT_CLOCK_DIVISIONS_PER_BAR,
	tickDurationMs?: number
): number => {
	const ticks = getConfiguredNoteRepeatTicks(person, ticksPerBeat)
	if (ticks <= 0 || !(tickDurationMs && tickDurationMs > 0)) {
		return ticks
	}
	const instrument = getPlayableInstrument(person?.activeInstrument)
	if (instrument?.isOneShot === true || instrument?.playbackMode === "one-shot") {
		return ticks
	}
	const notes =
		person?.noteNumber !== undefined ? person.activeNotes?.get(person.noteNumber) : undefined
	if (notes == null) {
		return limitTicksToNote(ticks, instrument, person?.noteNumber, tickDurationMs)
	}
	let safeTicks = ticks
	for (const note of notes) {
		safeTicks = limitTicksToNote(safeTicks, instrument, note, tickDurationMs)
	}
	return safeTicks
}

const canPersonRepeat = (person?: RepeatablePerformer): boolean =>
	person?.options?.autoRepeat === true &&
	person.singing === true &&
	(person.noteVelocity ?? 0) > 0

export const isPersonNoteRepeatDue = (
	person: RepeatablePerformer | undefined,
	pulse: number,
	ticksPerBeat = DEFAULT_CLOCK_DIVISIONS_PER_BAR,
	tickDurationMs?: number
): boolean => {
	if (!canPersonRepeat(person) || !Number.isInteger(pulse) || pulse < 0) {
		return false
	}
	const repeatTicks = getPersonNoteRepeatTicks(person, ticksPerBeat, tickDurationMs)
	return (
		repeatTicks > 0 &&
		Math.floor(pulse / repeatTicks) > Math.floor((pulse - 1) / repeatTicks) &&
		person?.lastNoteRepeatedTick !== pulse
	)
}

export const getPersonNoteRepeatIntervalMs = (
	person?: RepeatablePerformer,
	ticksPerBeat = DEFAULT_CLOCK_DIVISIONS_PER_BAR,
	tickDurationMs?: number
): number =>
	tickDurationMs && tickDurationMs > 0
		? getPersonNoteRepeatTicks(person, ticksPerBeat, tickDurationMs) * tickDurationMs
		: 0

export const isPersonNoteRepeatDueAt = (
	person: RepeatablePerformer | undefined,
	now: number,
	ticksPerBeat = DEFAULT_CLOCK_DIVISIONS_PER_BAR,
	tickDurationMs?: number
): boolean => {
	if (!canPersonRepeat(person) || !Number.isFinite(now)) {
		return false
	}
	const interval = getPersonNoteRepeatIntervalMs(person, ticksPerBeat, tickDurationMs)
	if (!(interval > 0)) {
		return false
	}
	const last = person?.lastNoteRepeatedAt
	return typeof last !== "number" || !Number.isFinite(last) || now - last >= interval
}

export const markPersonNoteRepeatedAt = (
	person: RepeatablePerformer,
	now: number,
	ticksPerBeat = DEFAULT_CLOCK_DIVISIONS_PER_BAR,
	tickDurationMs?: number
): number => {
	const last = person.lastNoteRepeatedAt
	const interval = getPersonNoteRepeatIntervalMs(person, ticksPerBeat, tickDurationMs)
	person.lastNoteRepeatedAt =
		typeof last === "number" &&
		Number.isFinite(last) &&
		interval > 0 &&
		now - last < interval * 2
			? last + interval
			: now
	return person.lastNoteRepeatedAt
}

import {
	getMIDIDeviceIntegration,
	INTEGRATION_HARMONISE,
	INTEGRATION_NOTES,
	INTEGRATION_ROOT,
	setMIDIDeviceIntegration
} from "../../midi/midi-device-integration.ts"
import type { MidiIntegrationPort } from "../../midi/midi-device-integration.ts"

const STORAGE_KEY = "photosynth-digit-cmpsr-settings"

export const CMPSR_PROFILE_ID = "digit-cmpsr"
export const CMPSR_ACTIVITY_EVENT = "photosynth:cmpsr-activity"

export const CMPSR_SMART_SUSTAIN_CC = 64
export const CMPSR_BLUE_CC = 102

export interface CMPSRDirection {
	readonly id: string
	readonly label: string
	readonly dx: number
	readonly dy: number
}

const DIAG = Math.SQRT1_2
export const CMPSR_DIRECTION_MAP: Readonly<Record<number, CMPSRDirection>> = Object.freeze({
	111: Object.freeze({ id: "up", label: "Up", dx: 0, dy: 1 }),
	112: Object.freeze({ id: "up-right", label: "Up-right", dx: DIAG, dy: DIAG }),
	113: Object.freeze({ id: "right", label: "Right", dx: 1, dy: 0 }),
	114: Object.freeze({ id: "down-right", label: "Down-right", dx: DIAG, dy: -DIAG }),
	115: Object.freeze({ id: "down", label: "Down", dx: 0, dy: -1 }),
	116: Object.freeze({ id: "down-left", label: "Down-left", dx: -DIAG, dy: -DIAG }),
	117: Object.freeze({ id: "left", label: "Left", dx: -1, dy: 0 }),
	118: Object.freeze({ id: "up-left", label: "Up-left", dx: -DIAG, dy: DIAG })
})

export const CMPSR_DIRECTION_CCS = Object.freeze(Object.keys(CMPSR_DIRECTION_MAP).map(Number))

export type CMPSRModulationTargetId =
	| "pitchbend"
	| "filter"
	| "expression"
	| "pan"
	| "reverb"
	| "delay"
	| "aftertouch"
	| "off"

export type CMPSRXTargetId = "pan" | "pitchbend" | "filter" | "same" | "off"

export type CMPSRButtonActionId =
	| "none"
	| "toggle-percussion"
	| "toggle-quantise"
	| "toggle-metronome"
	| "toggle-mute"
	| "next-instrument"
	| "prev-instrument"
	| "cycle-integration-mode"
	| "next-mtv"
	| "next-viz"
	| "tempo-down"
	| "tempo-up"

export const CMPSR_MODULATION_TARGETS = Object.freeze([
	["pitchbend", "Pitch bend", "Bend active notes smoothly as you move the joystick."],
	["filter", "Filter brightness", "Sweep a low-pass filter on the player’s sound."],
	["expression", "Expression (volume)", "Swell loudness as you push the joystick."],
	["pan", "Stereo pan", "Move the sound left and right."],
	["reverb", "Reverb swell", "Add room ambience as you push the joystick."],
	["delay", "Delay swell", "Bring in rhythmic echo as you push the joystick."],
	["aftertouch", "Aftertouch / pressure", "Send continuous pressure to supporting voices."],
	["off", "Off", "Use the joystick for notes only."]
] as const)

export const CMPSR_X_TARGETS = Object.freeze([
	["pan", "Stereo pan (left / right)"],
	["pitchbend", "Pitch bend (left = down, right = up)"],
	["filter", "Filter brightness"],
	["same", "Follow main joystick target"],
	["off", "Off"]
] as const)

export const CMPSR_BUTTON_ACTIONS = Object.freeze([
	["none", "Unassigned"],
	["toggle-percussion", "Toggle Beats"],
	["toggle-quantise", "Toggle Quantise"],
	["toggle-metronome", "Toggle Metronome"],
	["toggle-mute", "Toggle Mute"],
	["next-instrument", "Next instrument"],
	["prev-instrument", "Previous instrument"],
	["cycle-integration-mode", "Cycle CMPSR play mode"],
	["next-mtv", "Next MTV visual effect"],
	["next-viz", "Next audio visualiser"],
	["tempo-down", "Tempo slower (−5 BPM)"],
	["tempo-up", "Tempo faster (+5 BPM)"]
] as const)

const MODULATION_TARGET_IDS = new Set<string>(CMPSR_MODULATION_TARGETS.map(([id]) => id))
const X_TARGET_IDS = new Set<string>(CMPSR_X_TARGETS.map(([id]) => id))
const BUTTON_ACTION_IDS = new Set<string>(CMPSR_BUTTON_ACTIONS.map(([id]) => id))

export interface CMPSRButtonBinding {
	id: string
	label: string
	cc: number | null
	action: CMPSRButtonActionId
}

export interface CMPSRSettings {
	smartSustain: boolean
	velocityFloor: number
	joystickTarget: CMPSRModulationTargetId
	joystickXTarget: CMPSRXTargetId
	joystickIntensity: number
	yellowXCC: number | null
	yellowYCC: number | null
	buttonBindings: CMPSRButtonBinding[]
}

export const DEFAULT_CMPSR_SETTINGS: Readonly<CMPSRSettings> = Object.freeze({
	smartSustain: true,
	velocityFloor: 0.35,
	joystickTarget: "pitchbend",
	joystickXTarget: "pan",
	joystickIntensity: 1,
	yellowXCC: null,
	yellowYCC: null,
	buttonBindings: [
		{ id: "pad-1", label: "Pad 1", cc: null, action: "toggle-percussion" },
		{ id: "pad-2", label: "Pad 2", cc: null, action: "next-instrument" }
	]
})

const getMIDIPortIdentity = (port: MidiIntegrationPort | null | undefined) =>
	[port?.id, port?.name, port?.manufacturer].filter(Boolean).join(" ")

export const DIGIT_CMPSR_PORT_PATTERNS = Object.freeze([
	/\bcmpsr\b/i,
	/\bdigit(?: audio| music)?\b.*\bcomposer\b/i
])

export const isDigitCMPSRPort = (port: MidiIntegrationPort | null | undefined): boolean => {
	const identity = getMIDIPortIdentity(port)
	return DIGIT_CMPSR_PORT_PATTERNS.some((pattern) => pattern.test(identity))
}

export const getMIDIPortDisplayName = (
	port: MidiIntegrationPort | null | undefined,
	fallback = "MIDI Input"
): string =>
	isDigitCMPSRPort(port) ? "DIGIT CMPSR" : port?.name || port?.manufacturer || fallback

export const isDigitCMPSRJoystickCC = (
	cc: number,
	settings: Pick<CMPSRSettings, "yellowXCC" | "yellowYCC"> = getCMPSRSettings()
): boolean => {
	if (!Number.isInteger(cc)) {
		return false
	}
	if (cc === CMPSR_BLUE_CC || (cc >= 111 && cc <= 118)) {
		return true
	}
	return (
		(settings?.yellowXCC !== null && cc === settings.yellowXCC) ||
		(settings?.yellowYCC !== null && cc === settings.yellowYCC)
	)
}

export const isDigitCMPSRReservedMusicalCC = (
	cc: number,
	settings: Pick<CMPSRSettings, "yellowXCC" | "yellowYCC"> = getCMPSRSettings()
): boolean => cc === CMPSR_SMART_SUSTAIN_CC || isDigitCMPSRJoystickCC(cc, settings)

export const describeDigitCMPSRCC = (cc: number, value: number): string => {
	if (cc === CMPSR_SMART_SUSTAIN_CC) {
		return value >= 64
			? `Smart sustain ON (CC 64 = ${value})`
			: `Smart sustain release (CC 64 = ${value})`
	}
	if (cc === CMPSR_BLUE_CC) {
		return `Joystick expression (Blue, CC 102) = ${value}`
	}
	const direction = CMPSR_DIRECTION_MAP[cc]
	if (direction) {
		return `Joystick ${direction.label} (CC ${cc}) = ${value}`
	}
	return `Button / CC ${cc} = ${value}`
}

const normaliseOptionalCC = (value: unknown): number | null => {
	if (value === "" || value === null || value === undefined) {
		return null
	}
	const numeric = Number(value)
	return Number.isInteger(numeric) && numeric >= 0 && numeric < 120 ? numeric : null
}

const normaliseButtonBindings = (bindings: unknown): CMPSRButtonBinding[] => {
	const source =
		Array.isArray(bindings) && bindings.length ? bindings : DEFAULT_CMPSR_SETTINGS.buttonBindings
	return source.map((binding: Partial<CMPSRButtonBinding>, index: number) => ({
		id: String(binding?.id || `pad-${index + 1}`),
		label: String(binding?.label || `Pad ${index + 1}`),
		cc: normaliseOptionalCC(binding?.cc),
		action: (BUTTON_ACTION_IDS.has(String(binding?.action))
			? binding?.action
			: "none") as CMPSRButtonActionId
	}))
}

const normaliseSettings = (raw: Partial<CMPSRSettings> | null | undefined): CMPSRSettings => {
	const floor = Number(raw?.velocityFloor)
	const intensity = Number(raw?.joystickIntensity)
	return {
		smartSustain: raw?.smartSustain !== false,
		velocityFloor: Number.isFinite(floor)
			? Math.max(0, Math.min(0.85, floor))
			: DEFAULT_CMPSR_SETTINGS.velocityFloor,
		joystickTarget: (MODULATION_TARGET_IDS.has(String(raw?.joystickTarget))
			? raw?.joystickTarget
			: DEFAULT_CMPSR_SETTINGS.joystickTarget) as CMPSRModulationTargetId,
		joystickXTarget: (X_TARGET_IDS.has(String(raw?.joystickXTarget))
			? raw?.joystickXTarget
			: DEFAULT_CMPSR_SETTINGS.joystickXTarget) as CMPSRXTargetId,
		joystickIntensity: Number.isFinite(intensity)
			? Math.max(0.1, Math.min(1, intensity))
			: DEFAULT_CMPSR_SETTINGS.joystickIntensity,
		yellowXCC: normaliseOptionalCC(raw?.yellowXCC),
		yellowYCC: normaliseOptionalCC(raw?.yellowYCC),
		buttonBindings: normaliseButtonBindings(raw?.buttonBindings)
	}
}

let cachedSettings: CMPSRSettings | null = null
const settingsListeners = new Set<(settings: CMPSRSettings) => void>()

const readSettings = (): CMPSRSettings => {
	if (cachedSettings) {
		return cachedSettings
	}
	try {
		const stored = globalThis.localStorage?.getItem(STORAGE_KEY)
		cachedSettings = normaliseSettings(stored ? JSON.parse(stored) : DEFAULT_CMPSR_SETTINGS)
	} catch {
		cachedSettings = normaliseSettings(DEFAULT_CMPSR_SETTINGS)
	}
	return cachedSettings
}

export const getCMPSRSettings = (): CMPSRSettings => {
	const current = readSettings()
	return {
		...current,
		buttonBindings: current.buttonBindings.map((binding) => ({ ...binding }))
	}
}

export const setCMPSRSettings = (patch: Partial<CMPSRSettings> = {}): CMPSRSettings => {
	const next = normaliseSettings({
		...readSettings(),
		...patch,
		buttonBindings: patch.buttonBindings ?? readSettings().buttonBindings
	})
	cachedSettings = next
	try {
		globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(next))
	} catch (error) {
		console.warn("[CMPSR] Could not save settings", error)
	}
	const snapshot = getCMPSRSettings()
	settingsListeners.forEach((listener) => listener(snapshot))
	return snapshot
}

export const resetCMPSRSettings = (): CMPSRSettings => {
	cachedSettings = null
	try {
		globalThis.localStorage?.removeItem(STORAGE_KEY)
	} catch {
		// ignore storage errors
	}
	const snapshot = getCMPSRSettings()
	settingsListeners.forEach((listener) => listener(snapshot))
	return snapshot
}

export const onCMPSRSettingsChanged = (listener: (settings: CMPSRSettings) => void): (() => void) => {
	settingsListeners.add(listener)
	return () => {
		settingsListeners.delete(listener)
	}
}

/**
 * Lift gentle CMPSR joystick velocities (which can be as low as 6/127)
 * onto an audible floor while keeping the full expressive range up to 1.
 */
export const shapeCMPSRVelocity = (
	velocity: number,
	floor: number = getCMPSRSettings().velocityFloor
): number => {
	const raw = Number(velocity)
	if (!Number.isFinite(raw) || raw <= 0) {
		return 0
	}
	const unit = raw > 1 ? Math.min(1, raw / 127) : Math.min(1, raw)
	const safeFloor = Number.isFinite(Number(floor))
		? Math.max(0, Math.min(0.85, Number(floor)))
		: 0
	return safeFloor + unit * (1 - safeFloor)
}

// ---------------------------------------------------------------- MIDI Learn

export interface CMPSRMIDILearnInfo {
	target: string
	label: string
}

interface CMPSRMIDILearnSession extends CMPSRMIDILearnInfo {
	onLearned: ((cc: number, value: number) => void) | null
}

let learnSession: CMPSRMIDILearnSession | null = null
const learnListeners = new Set<(session: CMPSRMIDILearnInfo | null) => void>()

const notifyLearnListeners = () => {
	const active = learnSession
		? { target: learnSession.target, label: learnSession.label }
		: null
	learnListeners.forEach((listener) => listener(active))
}

export const getCMPSRMIDILearn = (): CMPSRMIDILearnInfo | null =>
	learnSession ? { target: learnSession.target, label: learnSession.label } : null

export const onCMPSRMIDILearnChanged = (
	listener: (session: CMPSRMIDILearnInfo | null) => void
): (() => void) => {
	learnListeners.add(listener)
	return () => {
		learnListeners.delete(listener)
	}
}

export const startCMPSRMIDILearn = (
	target: string,
	label = target,
	onLearned: ((cc: number, value: number) => void) | null = null
): CMPSRMIDILearnSession => {
	learnSession = { target, label, onLearned }
	notifyLearnListeners()
	return learnSession
}

export const cancelCMPSRMIDILearn = (): boolean => {
	if (!learnSession) {
		return false
	}
	learnSession = null
	notifyLearnListeners()
	return true
}

export const consumeCMPSRMIDILearn = (cc: number, value: number): boolean => {
	if (!learnSession || !Number.isInteger(cc) || cc < 0 || cc >= 120) {
		return false
	}
	const isYellow = learnSession.target === "yellowXCC" || learnSession.target === "yellowYCC"
	if (!isYellow && value === 0) {
		return false
	}
	const current = learnSession
	learnSession = null
	const settings = getCMPSRSettings()
	if (current.target === "yellowXCC" || current.target === "yellowYCC") {
		setCMPSRSettings({ [current.target]: cc })
	} else {
		const buttonBindings = settings.buttonBindings.map((binding) =>
			binding.id === current.target ? { ...binding, cc } : binding
		)
		setCMPSRSettings({ buttonBindings })
	}
	current.onLearned?.(cc, value)
	notifyLearnListeners()
	return true
}

// ---------------------------------------------------------------- Live Activity

export const dispatchCMPSRActivity = (detail: unknown): void => {
	if (typeof globalThis.dispatchEvent !== "function" || typeof CustomEvent !== "function") {
		return
	}
	globalThis.dispatchEvent(new CustomEvent(CMPSR_ACTIVITY_EVENT, { detail }))
}

// ---------------------------------------------------------------- Joystick State

export type CMPSRJoystickMode = "idle" | "blue" | "directional" | "yellow" | "purple"

export interface CMPSRJoystickSnapshot {
	x: number
	y: number
	radius: number
	signedVertical: number
	blue: number
	mode: CMPSRJoystickMode
	direction: string
	directionLabel: string
}

export interface CMPSRJoystickUpdateResult extends CMPSRJoystickSnapshot {
	handled: boolean
}

export interface CMPSRJoystickState {
	update(
		cc: number,
		rawValue: number,
		settings?: Pick<CMPSRSettings, "yellowXCC" | "yellowYCC">
	): CMPSRJoystickUpdateResult
	getState(): CMPSRJoystickSnapshot
	reset(): CMPSRJoystickSnapshot
}

export const createCMPSRJoystickState = (): CMPSRJoystickState => {
	const directionValues = new Map<number, number>()
	let blueValue = 0
	let yellowX = 0
	let yellowY = 0
	let hasDirectional = false
	let hasYellow = false

	const compute = (): CMPSRJoystickSnapshot => {
		let sumX = 0
		let sumY = 0
		let maxDir = 0
		let dominantDirection: CMPSRDirection | null = null

		for (const [cc, unit] of directionValues) {
			if (unit <= 0) {
				continue
			}
			const dir = CMPSR_DIRECTION_MAP[cc]
			if (!dir) {
				continue
			}
			sumX += dir.dx * unit
			sumY += dir.dy * unit
			if (unit > maxDir) {
				maxDir = unit
				dominantDirection = dir
			}
		}

		let x = Math.max(-1, Math.min(1, sumX))
		let y = Math.max(-1, Math.min(1, sumY))
		let radius = Math.max(blueValue, Math.min(1, Math.hypot(x, y)))

		if (hasYellow && !hasDirectional && blueValue === 0) {
			x = yellowX
			y = yellowY
			radius = Math.min(1, Math.hypot(x, y))
		}

		const mode: CMPSRJoystickMode =
			hasDirectional && blueValue > 0
				? "purple"
				: hasDirectional
					? "directional"
					: hasYellow
						? "yellow"
						: blueValue > 0
							? "blue"
							: "idle"

		const signedVertical =
			hasDirectional || hasYellow
				? Math.abs(y) > 0.001
					? y
					: Math.abs(x) > 0.001
						? x
						: 0
				: blueValue

		return {
			x,
			y,
			radius,
			signedVertical,
			blue: blueValue,
			mode,
			direction: dominantDirection?.id ?? (blueValue > 0 ? "expression" : "centre"),
			directionLabel: dominantDirection?.label ?? (blueValue > 0 ? "All directions" : "Centre")
		}
	}

	return {
		update(cc, rawValue, settings = getCMPSRSettings()) {
			const clamped = Math.max(0, Math.min(127, Number(rawValue) || 0))
			const unit = clamped / 127
			if (cc === CMPSR_BLUE_CC) {
				blueValue = unit
				return { handled: true, ...compute() }
			}
			if (CMPSR_DIRECTION_MAP[cc]) {
				if (unit > 0) {
					directionValues.set(cc, unit)
					hasDirectional = true
				} else {
					directionValues.delete(cc)
					if (!directionValues.size) {
						hasDirectional = false
					}
				}
				return { handled: true, ...compute() }
			}
			if (settings?.yellowXCC !== null && cc === settings.yellowXCC) {
				yellowX = (clamped - 64) / 63
				hasYellow = Math.abs(yellowX) > 0.02 || Math.abs(yellowY) > 0.02
				return { handled: true, ...compute() }
			}
			if (settings?.yellowYCC !== null && cc === settings.yellowYCC) {
				yellowY = (clamped - 64) / 63
				hasYellow = Math.abs(yellowX) > 0.02 || Math.abs(yellowY) > 0.02
				return { handled: true, ...compute() }
			}
			return { handled: false, ...compute() }
		},
		getState: compute,
		reset() {
			directionValues.clear()
			blueValue = 0
			yellowX = 0
			yellowY = 0
			hasDirectional = false
			hasYellow = false
			return compute()
		}
	}
}

// ---------------------------------------------------------------- Musical Modulation

export interface CMPSRInstrumentLike {
	instruments?: CMPSRInstrumentLike[]
	activeSamples?: Map<unknown, unknown>
	pitchBend?(amount: number): void
	aftertouch?(note: number | undefined, pressure: number): void
	loadNextPreset?(): void
	loadPreviousPreset?(): void
}

export interface CMPSRPersonLike {
	activeInstrument?: CMPSRInstrumentLike | null
	stereoNode?: { pan?: AudioParam; context?: BaseAudioContext } | null
	gainNode?: { gain?: AudioParam; context?: BaseAudioContext } | null
	eyebrowEffects?: {
		update?(data: Record<string, unknown>, options: Record<string, unknown>): void
	} | null
	data?: Record<string, unknown>
	options?: Record<string, unknown>
	loadNextPreset?(): void
	loadPreviousPreset?(): void
}

/**
 * Sample instruments take playback ratios; synth engines take signed bend amounts (-1..+1).
 */
export const bendExpressionInstrument = (
	instrument: CMPSRInstrumentLike | null | undefined,
	amount: number
): void => {
	if (!instrument) {
		return
	}
	if (instrument.instruments?.length) {
		instrument.instruments.forEach((child) => bendExpressionInstrument(child, amount))
	} else {
		instrument.pitchBend?.(
			instrument.activeSamples instanceof Map ? 2 ** ((amount * 2) / 12) : amount
		)
	}
}

interface TrackedModulation {
	pitchBend: boolean
	aftertouch: boolean
	pan: boolean
	eyebrowEffects: boolean
}

const modulatedPeople = new WeakMap<CMPSRPersonLike, TrackedModulation>()

const setAudioParamSmooth = (
	param: AudioParam | undefined,
	value: number,
	context: BaseAudioContext | undefined
) => {
	if (!param) {
		return
	}
	const now = context?.currentTime ?? 0
	if (typeof param.setTargetAtTime === "function") {
		param.setTargetAtTime(value, now, 0.025)
	} else {
		param.value = value
	}
}

const applyEffectTarget = (
	person: CMPSRPersonLike,
	target: string,
	signedAmount: number,
	unitAmount: number
): boolean => {
	switch (target) {
		case "pitchbend":
			bendExpressionInstrument(person.activeInstrument, Math.max(-1, Math.min(1, signedAmount)))
			return true
		case "aftertouch":
			person.activeInstrument?.aftertouch?.(undefined, Math.max(0, Math.min(1, unitAmount)))
			return true
		case "pan":
			if (person.stereoNode?.pan) {
				setAudioParamSmooth(
					person.stereoNode.pan,
					Math.max(-1, Math.min(1, signedAmount)),
					person.stereoNode.context
				)
				return true
			}
			return false
		case "expression":
			if (person.gainNode?.gain) {
				const level = Math.max(0.15, Math.min(1, 0.35 + unitAmount * 0.65))
				setAudioParamSmooth(person.gainNode.gain, level, person.gainNode.context)
				return true
			}
			return false
		case "filter":
		case "reverb":
		case "delay": {
			if (!person.eyebrowEffects?.update) {
				return false
			}
			const flag =
				target === "filter"
					? "eyebrowLowPass"
					: target === "reverb"
						? "eyebrowReverb"
						: "eyebrowDelay"
			const rawRaise = person.data?.eyebrowsRaisedBy
			const baseRaise = typeof rawRaise === "number" && Number.isFinite(rawRaise) ? rawRaise : 0
			const amount = Math.max(baseRaise, Math.max(0, Math.min(1, unitAmount)))
			person.eyebrowEffects.update(
				{ ...(person.data ?? {}), eyebrowsRaisedBy: amount },
				{ ...(person.options ?? {}), [flag]: true }
			)
			return true
		}
		default:
			return false
	}
}

export const resetCMPSRModulationForPerson = (person: CMPSRPersonLike | null | undefined): void => {
	if (!person) {
		return
	}
	const previous = modulatedPeople.get(person)
	if (!previous) {
		return
	}
	modulatedPeople.delete(person)
	if (previous.pitchBend) {
		bendExpressionInstrument(person.activeInstrument, 0)
	}
	if (previous.aftertouch) {
		person.activeInstrument?.aftertouch?.(undefined, 0)
	}
	if (previous.pan && person.stereoNode?.pan) {
		setAudioParamSmooth(person.stereoNode.pan, 0, person.stereoNode.context)
	}
	if (previous.eyebrowEffects && person.eyebrowEffects?.update) {
		person.eyebrowEffects.update(person.data ?? {}, person.options ?? {})
	}
}

export const applyCMPSRModulationToPerson = (
	person: CMPSRPersonLike | null | undefined,
	joystickState: CMPSRJoystickSnapshot,
	settings: Pick<
		CMPSRSettings,
		"joystickTarget" | "joystickXTarget" | "joystickIntensity"
	> = getCMPSRSettings()
): void => {
	if (!person) {
		return
	}
	const target = settings.joystickTarget ?? "pitchbend"
	const xTarget = settings.joystickXTarget ?? "pan"
	const intensity = settings.joystickIntensity ?? 1

	const tracked = modulatedPeople.get(person) ?? {
		pitchBend: false,
		aftertouch: false,
		pan: false,
		eyebrowEffects: false
	}

	if (target === "off" && (xTarget === "off" || xTarget === "same")) {
		resetCMPSRModulationForPerson(person)
		return
	}

	const primarySigned = joystickState.signedVertical * intensity
	const primaryUnit = joystickState.radius * intensity
	const hasDistinctX =
		joystickState.mode !== "blue" &&
		xTarget !== "off" &&
		xTarget !== "same" &&
		xTarget !== target

	if (target !== "off") {
		const applied = applyEffectTarget(person, target, primarySigned, primaryUnit)
		if (applied) {
			if (target === "pitchbend") {
				tracked.pitchBend = true
			}
			if (target === "aftertouch") {
				tracked.aftertouch = true
			}
			if (target === "pan") {
				tracked.pan = true
			}
			if (target === "filter" || target === "reverb" || target === "delay") {
				tracked.eyebrowEffects = true
			}
		}
	} else if (tracked.pitchBend) {
		bendExpressionInstrument(person.activeInstrument, 0)
		tracked.pitchBend = false
	}

	if (hasDistinctX) {
		const xSigned = joystickState.x * intensity
		const xUnit = Math.abs(joystickState.x) * intensity
		const appliedX = applyEffectTarget(person, xTarget, xSigned, xUnit)
		if (appliedX) {
			if (xTarget === "pitchbend") {
				tracked.pitchBend = true
			}
			if (xTarget === "pan") {
				tracked.pan = true
			}
			if (xTarget === "filter") {
				tracked.eyebrowEffects = true
			}
		}
	}

	modulatedPeople.set(person, tracked)
}

// ---------------------------------------------------------------- Button CC Actions

const cycleSelectElement = (select: Element | null | undefined, delta = 1): string | false => {
	if (!select || select.tagName !== "SELECT") {
		return false
	}
	const selectEl = select as HTMLSelectElement
	const options = Array.from(selectEl.options).filter(
		(option) => !option.disabled && !(option.parentElement as HTMLOptGroupElement | null)?.disabled
	)
	if (!options.length) {
		return false
	}
	const current = Math.max(
		0,
		options.findIndex((option) => option.value === selectEl.value)
	)
	const next = options[(current + delta + options.length) % options.length]
	selectEl.value = next.value
	selectEl.dispatchEvent(new Event("input", { bubbles: true }))
	selectEl.dispatchEvent(new Event("change", { bubbles: true }))
	return next.textContent?.trim() || next.value
}

const nudgeRangeElement = (input: Element | null | undefined, delta: number): string | false => {
	if (!input) {
		return false
	}
	const inputEl = input as HTMLInputElement
	const min = inputEl.min === "" ? -Infinity : Number(inputEl.min)
	const max = inputEl.max === "" ? Infinity : Number(inputEl.max)
	const current = Number(inputEl.value) || 0
	const next = Math.max(min, Math.min(max, current + delta))
	if (next === current) {
		return false
	}
	inputEl.value = String(next)
	inputEl.dispatchEvent(new Event("input", { bubbles: true }))
	inputEl.dispatchEvent(new Event("change", { bubbles: true }))
	return String(next)
}

const CMPSR_PLAY_MODES = [INTEGRATION_NOTES, INTEGRATION_HARMONISE, INTEGRATION_ROOT] as const

export interface TriggerCMPSRButtonActionOptions {
	port?: MidiIntegrationPort | null
	people?: CMPSRPersonLike[]
	root?: Pick<Document, "getElementById"> | null
}

export const triggerCMPSRButtonAction = (
	actionId: string | null | undefined,
	{
		port = null,
		people = [],
		root = typeof document !== "undefined" ? document : null
	}: TriggerCMPSRButtonActionOptions = {}
): string | null => {
	if (!actionId || actionId === "none") {
		return null
	}
	switch (actionId) {
		case "toggle-percussion":
		case "toggle-quantise":
		case "toggle-metronome":
		case "toggle-mute": {
			const idMap: Record<string, string> = {
				"toggle-percussion": "button-percussion",
				"toggle-quantise": "button-quantise",
				"toggle-metronome": "button-metronome",
				"toggle-mute": "button-mute"
			}
			const element = root?.getElementById?.(idMap[actionId]) as HTMLInputElement | null
			if (!element || element.disabled) {
				return null
			}
			element.click()
			return `${actionId.replace("toggle-", "")} ${element.checked ? "on" : "off"}`
		}
		case "next-instrument":
		case "prev-instrument": {
			const method = actionId === "next-instrument" ? "loadNextPreset" : "loadPreviousPreset"
			let triggered = false
			for (const person of people) {
				if (typeof person?.activeInstrument?.[method] === "function") {
					person.activeInstrument[method]!()
					triggered = true
				} else if (typeof person?.[method] === "function") {
					person[method]!()
					triggered = true
				}
			}
			return triggered
				? actionId === "next-instrument"
					? "Next instrument"
					: "Previous instrument"
				: null
		}
		case "cycle-integration-mode": {
			if (!port) {
				return null
			}
			const current = getMIDIDeviceIntegration(port)
			const index = CMPSR_PLAY_MODES.indexOf(
				current.mode as (typeof CMPSR_PLAY_MODES)[number]
			)
			const nextMode = CMPSR_PLAY_MODES[(index + 1) % CMPSR_PLAY_MODES.length]
			setMIDIDeviceIntegration(port, { ...current, mode: nextMode })
			return `Mode: ${nextMode}`
		}
		case "next-mtv": {
			const next = cycleSelectElement(root?.getElementById?.("select-mtv"), 1)
			return next ? `MTV: ${next}` : null
		}
		case "next-viz": {
			const next = cycleSelectElement(root?.getElementById?.("select-viz"), 1)
			return next ? `Viz: ${next}` : null
		}
		case "tempo-down":
		case "tempo-up": {
			const value = nudgeRangeElement(
				root?.getElementById?.("tempo-input-range"),
				actionId === "tempo-up" ? 5 : -5
			)
			return value ? `Tempo ${value} BPM` : null
		}
		default:
			return null
	}
}

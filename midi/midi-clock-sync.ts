import { isSameMIDIHardware } from "./midi-echo-guard.ts"
import { createMIDIPulseTracker, MIDI_PPQN } from "./midi-pulse-tracker.ts"
import { createMIDIClockEchoDetector } from "./midi-clock-echo.ts"

let storageKey = "audiobus-midi-sync-settings"
let outputOverridesKey = "audiobus-midi-output-overrides"

export interface MidiClockSyncHostConfig {
	storageKey?: string
	outputOverridesKey?: string
	getOutputs?: () => readonly MidiSyncPort[]
	isSameHardware?: (input: MidiSyncPort, output: MidiSyncPort) => boolean
	sendRealTime?: (
		output: MidiSyncPort,
		method: "sendClock" | "sendStart" | "sendContinue" | "sendStop",
		options: { time?: number } | undefined,
		source: string
	) => boolean
}

let getDefaultOutputs: () => readonly MidiSyncPort[] = () => []
let isSameHardwareFn: (input: MidiSyncPort, output: MidiSyncPort) => boolean = isSameMIDIHardware
let customSendRealTime: MidiClockSyncHostConfig["sendRealTime"] | null = null

export const CLOCK_RECEIVE_AUTO = "auto"
export const CLOCK_RECEIVE_OFF = "off"

const BPM_APPLY_STEP = 0.01
const BPM_REPORT_STEP = 0.08
const MAX_PULSE_AGE_MS = 1000
const AUDIO_OFFSET_SAMPLES = 32
const AUDIO_OFFSET_JUMP_SECONDS = 0.1
const WATCHDOG_INTERVAL_MS = 100
const START_LEAD_MS = 2
const MAX_SEND_AHEAD_MS = 500
const SEND_AHEAD_MS = 100
const SEND_TIME_GAIN = 0.1
const SEND_TIME_JUMP_MS = 20
const TRANSPORT_ECHO_MS = 250

export interface MidiSyncPort {
	id?: string
	name?: string
	manufacturer?: string
	sendClock?(options?: { time?: number }): void
	sendStart?(options?: { time?: number }): void
	sendStop?(options?: { time?: number }): void
	sendContinue?(options?: { time?: number }): void
	send?(data: number[], timestamp?: number): void
}

export interface MidiSyncClockLike {
	BPM: number
	networkTimingActive?: boolean
	totalDivisions?: number
	divisions?: number
	totalBars?: number
	bars?: number
	divisionsElapsed?: number
	totalBarsElapsed?: number
	bar?: number
	audioTimeSeconds?: number
	bypass?(enabled: boolean): void
	externalTrigger?(
		trigger?: boolean,
		time?: number,
		audioTiming?: { contextTimeSeconds: number; scheduledContextTimeSeconds: number }
	): void
}

export interface MidiSyncSettings {
	clockReceive: string
	clockReceiveName: string | null
	transportReceive: boolean
	clockSend: boolean
	transportSend: boolean
}

export interface MidiOutputSettings {
	percussion: boolean
	clock: boolean
	appControls: boolean
}

export interface MidiClockStatus {
	externalActive: boolean
	leaderKey: string | null
	leaderName: string | null
	bpm: number | null
	lastPulseAt: number
}

export type MidiTransportCommand = "start" | "continue" | "stop"

export interface IncomingMidiClockOptions {
	now?: number
	timestamp?: number
	onBPMChanged?: ((bpm: number) => void) | null
}

export interface IncomingMidiTransportOptions {
	clock?: MidiSyncClockLike | null
	timestamp?: number
	startBackgroundPercussion?: (() => void) | null
	stopBackgroundPercussion?: (() => void) | null
	continueBackgroundPercussion?: (() => void) | null
	onTransportRewind?: (() => void) | null
	onTransportStart?: (() => void) | null
	onTransportContinue?: (() => void) | null
	onTransportStop?: (() => void) | null
}

const normalise = (value: unknown) =>
	String(value ?? "")
		.trim()
		.toLowerCase()

export const midiSyncPortKey = (port: MidiSyncPort | null | undefined): string =>
	`${normalise(port?.manufacturer)}:${normalise(port?.name)}`

const DEFAULT_SYNC_SETTINGS: Readonly<MidiSyncSettings> = Object.freeze({
	clockReceive: CLOCK_RECEIVE_AUTO,
	clockReceiveName: null,
	transportReceive: true,
	clockSend: false,
	transportSend: false
})

let savedSettings: MidiSyncSettings | null = null
const sessionSettings: Partial<MidiSyncSettings> = {}
let cachedSettings: MidiSyncSettings | null = null
let cachedOutputOverrides: Record<string, Partial<MidiOutputSettings>> | null = null
const settingsListeners = new Set<(snapshot: MidiSyncSettings) => void>()
const statusListeners = new Set<(status: MidiClockStatus) => void>()

const readSyncSettings = (): MidiSyncSettings => {
	if (cachedSettings) {
		return cachedSettings
	}
	try {
		const raw = JSON.parse(globalThis.localStorage?.getItem(storageKey) ?? "null")
		savedSettings = {
			clockReceive:
				typeof raw?.clockReceive === "string" && raw.clockReceive.trim()
					? raw.clockReceive
					: CLOCK_RECEIVE_AUTO,
			clockReceiveName:
				typeof raw?.clockReceiveName === "string" ? raw.clockReceiveName : null,
			transportReceive: raw?.transportReceive !== false,
			clockSend: Boolean(raw?.clockSend),
			transportSend: Boolean(raw?.transportSend)
		}
	} catch {
		savedSettings = { ...DEFAULT_SYNC_SETTINGS }
	}
	cachedSettings = { ...savedSettings, ...sessionSettings }
	return cachedSettings
}

export const getMIDISyncSettings = (): MidiSyncSettings => ({ ...readSyncSettings() })

export const setMIDISyncSettings = (
	patch: Partial<MidiSyncSettings> = {},
	{ save = true }: { save?: boolean } = {}
): MidiSyncSettings => {
	const current = readSyncSettings()
	const changes: Partial<MidiSyncSettings> = {}
	if (typeof patch.clockReceive === "string" && patch.clockReceive.trim()) {
		changes.clockReceive = patch.clockReceive
		changes.clockReceiveName = patch.clockReceiveName ?? null
	}
	for (const key of ["transportReceive", "clockSend", "transportSend"] as const) {
		if (patch[key] !== undefined) {
			changes[key] = Boolean(patch[key])
		}
	}
	if (save && savedSettings) {
		Object.assign(savedSettings, changes)
		for (const key of Object.keys(changes) as (keyof MidiSyncSettings)[]) {
			delete sessionSettings[key]
		}
	} else {
		Object.assign(sessionSettings, changes)
	}
	cachedSettings = { ...(savedSettings ?? DEFAULT_SYNC_SETTINGS), ...sessionSettings }
	if (cachedSettings.clockReceive !== current.clockReceive) {
		echoDetector.reset()
	}
	if (save && savedSettings) {
		try {
			globalThis.localStorage?.setItem(storageKey, JSON.stringify(savedSettings))
		} catch (error) {
			console.warn("[MIDI] Could not save sync settings", error)
		}
	}
	const snapshot = getMIDISyncSettings()
	settingsListeners.forEach((listener) => listener(snapshot))
	return snapshot
}

export const onMIDISyncSettingsChanged = (
	listener: (snapshot: MidiSyncSettings) => void
): (() => void) => {
	settingsListeners.add(listener)
	return () => {
		settingsListeners.delete(listener)
	}
}

const readOutputOverrides = (): Record<string, Partial<MidiOutputSettings>> => {
	if (cachedOutputOverrides) {
		return cachedOutputOverrides
	}
	try {
		cachedOutputOverrides =
			JSON.parse(globalThis.localStorage?.getItem(outputOverridesKey) ?? "{}") ?? {}
	} catch {
		cachedOutputOverrides = {}
	}
	return cachedOutputOverrides!
}

export const getMIDIOutputSettings = (port: MidiSyncPort | null | undefined): MidiOutputSettings => {
	const saved = readOutputOverrides()[midiSyncPortKey(port)]
	return {
		percussion: saved?.percussion !== false,
		clock: saved?.clock !== false,
		appControls: saved?.appControls !== false
	}
}

export const setMIDIOutputSettings = (
	port: MidiSyncPort | null | undefined,
	patch: Partial<MidiOutputSettings> = {}
): MidiOutputSettings => {
	const key = midiSyncPortKey(port)
	const current = getMIDIOutputSettings(port)
	const next: MidiOutputSettings = {
		percussion: patch.percussion === undefined ? current.percussion : Boolean(patch.percussion),
		clock: patch.clock === undefined ? current.clock : Boolean(patch.clock),
		appControls:
			patch.appControls === undefined ? current.appControls : Boolean(patch.appControls)
	}
	readOutputOverrides()[key] = next
	try {
		globalThis.localStorage?.setItem(
			outputOverridesKey,
			JSON.stringify(cachedOutputOverrides)
		)
	} catch (error) {
		console.warn("[MIDI] Could not save output overrides", error)
	}
	const snapshot = getMIDISyncSettings()
	settingsListeners.forEach((listener) => listener(snapshot))
	return next
}

const tracker = createMIDIPulseTracker()
const echoDetector = createMIDIClockEchoDetector()

interface IdleLeaderState {
	leaderPort: MidiSyncPort | null
	leaderKey: string | null
	leaderName: string | null
	lastPulseAt: number
	lastAppliedBpm: number | null
	lastReportedBpm: number | null
	audioOffset: number
	audioOffsetCount: number
	bpmBefore: number | null
	onBPMChanged: ((bpm: number) => void) | null
}

const createIdleState = (): IdleLeaderState => ({
	leaderPort: null,
	leaderKey: null,
	leaderName: null,
	lastPulseAt: 0,
	lastAppliedBpm: null,
	lastReportedBpm: null,
	audioOffset: 0,
	audioOffsetCount: 0,
	bpmBefore: null,
	onBPMChanged: null
})

interface OutgoingState {
	startPulse: number | null
	nextPulse: number | null
	pulseAt: number | null
	lastPulse: number | null
	transportSentAt: Partial<Record<MidiTransportCommand, number>>
}

const createIdleOutput = (): OutgoingState => ({
	startPulse: null,
	nextPulse: null,
	pulseAt: null,
	lastPulse: null,
	transportSentAt: {}
})

let outgoing = createIdleOutput()
let watchdog: ReturnType<typeof setInterval> | null = null

const runtime: IdleLeaderState & {
	lastStatusNotifyAt: number
	sendingTransport: boolean
	pendingStart: { key: string; onTransportRewind?: (() => void) | null } | null
} = {
	...createIdleState(),
	lastStatusNotifyAt: 0,
	sendingTransport: false,
	pendingStart: null
}

export const getMIDIClockStatus = (): MidiClockStatus => ({
	externalActive: Boolean(runtime.leaderPort),
	leaderKey: runtime.leaderKey,
	leaderName: runtime.leaderName,
	bpm:
		runtime.leaderPort && tracker.isSteady && tracker.bpm !== null
			? Math.round(tracker.bpm * 10) / 10
			: null,
	lastPulseAt: runtime.lastPulseAt
})

export const isFollowingMIDIClock = (): boolean => Boolean(runtime.leaderPort)
export const isMIDIClockTempoKnown = (): boolean =>
	Boolean(runtime.leaderPort) && tracker.isSettled

const notifyClockStatus = (force = false) => {
	const now = performance.now()
	if (!force && now - runtime.lastStatusNotifyAt < 250) {
		return
	}
	runtime.lastStatusNotifyAt = now
	const status = getMIDIClockStatus()
	statusListeners.forEach((listener) => listener(status))
}

export const refreshMIDIClockStatus = () => notifyClockStatus(true)

export const onMIDIClockStatusChanged = (
	listener: (status: MidiClockStatus) => void
): (() => void) => {
	statusListeners.add(listener)
	return () => {
		statusListeners.delete(listener)
	}
}

const isExternalMIDIClockSilent = (
	clock: MidiSyncClockLike | null | undefined,
	now = performance.now()
): boolean => {
	if (!runtime.leaderPort || !clock || clock.networkTimingActive) {
		return false
	}
	const bpm = tracker.bpm || clock.BPM || 120
	const beatMs = 60000 / Math.max(30, bpm)
	const timeoutMs = Math.max(500, Math.min(2000, beatMs * 1.5))
	return now - runtime.lastPulseAt > timeoutMs
}

const watchForSilence = (clock: MidiSyncClockLike) => {
	let silentPulseAt: number | null = null
	if (watchdog) {
		clearInterval(watchdog)
	}
	watchdog = setInterval(() => {
		const { lastPulseAt } = runtime
		if (!isExternalMIDIClockSilent(clock)) {
			silentPulseAt = null
		} else if (silentPulseAt === lastPulseAt) {
			checkExternalMIDIClockTimeout(clock)
		} else {
			silentPulseAt = lastPulseAt
		}
	}, WATCHDOG_INTERVAL_MS)
}

const forgetLeader = () => {
	if (watchdog) {
		clearInterval(watchdog)
		watchdog = null
	}
	Object.assign(runtime, createIdleState())
	tracker.reset()
}

export const resetMIDIClockSync = () => {
	forgetLeader()
	echoDetector.reset()
	outgoing = createIdleOutput()
	runtime.lastStatusNotifyAt = 0
	runtime.sendingTransport = false
	runtime.pendingStart = null
}

export const releaseExternalMIDIClock = (
	clock: MidiSyncClockLike | null = null,
	{ notify = true }: { notify?: boolean } = {}
): boolean => {
	const wasActive = Boolean(runtime.leaderPort)
	forgetLeader()
	if (clock?.bypass && !clock.networkTimingActive) {
		clock.bypass(false)
	}
	if (wasActive && notify) {
		notifyClockStatus(true)
	}
	return wasActive
}

const isPortAllowedForClock = (input: MidiSyncPort, settings: MidiSyncSettings): boolean => {
	if (settings.clockReceive === CLOCK_RECEIVE_OFF) {
		return false
	}
	const isAutomatic = settings.clockReceive === CLOCK_RECEIVE_AUTO
	const key = midiSyncPortKey(input)
	if (!isAutomatic && key !== settings.clockReceive) {
		return false
	}
	if (!runtime.leaderPort || runtime.leaderPort === input) {
		return true
	}
	return !isAutomatic && runtime.leaderKey !== key
}

const rewindClock = (clock: MidiSyncClockLike | null | undefined) => {
	if (!clock) {
		return
	}
	const divisions = clock.totalDivisions ?? clock.divisions
	const bars = clock.totalBars ?? clock.bars
	if (!(divisions && divisions > 0)) {
		return
	}
	clock.divisionsElapsed = divisions - 1
	clock.totalBarsElapsed = -1
	if (bars && bars > 0) {
		clock.bar = bars - 1
	}
}

const getPulseAudioTiming = (clock: MidiSyncClockLike, now: number) => {
	const audioNow = clock.audioTimeSeconds
	if (typeof audioNow !== "number" || !Number.isFinite(audioNow)) {
		return undefined
	}
	const offset = audioNow - now / 1000
	if (
		!runtime.audioOffsetCount ||
		Math.abs(offset - runtime.audioOffset) > AUDIO_OFFSET_JUMP_SECONDS
	) {
		runtime.audioOffset = offset
		runtime.audioOffsetCount = 1
	} else {
		runtime.audioOffsetCount = Math.min(AUDIO_OFFSET_SAMPLES, runtime.audioOffsetCount + 1)
		runtime.audioOffset += (offset - runtime.audioOffset) / runtime.audioOffsetCount
	}
	return {
		contextTimeSeconds: audioNow,
		scheduledContextTimeSeconds: tracker.pulseAt / 1000 + runtime.audioOffset
	}
}

const applyClockTempo = (
	clock: MidiSyncClockLike,
	onBPMChanged?: ((bpm: number) => void) | null
) => {
	const { bpm } = tracker
	if (bpm === null || !("BPM" in clock)) {
		return
	}
	const wasOverridden =
		runtime.lastAppliedBpm !== null &&
		Math.abs(clock.BPM - runtime.lastAppliedBpm) > BPM_APPLY_STEP / 2
	if (wasOverridden || Math.abs(clock.BPM - bpm) >= BPM_APPLY_STEP) {
		clock.BPM = bpm
	}
	runtime.lastAppliedBpm = clock.BPM
	if (!tracker.isSteady) {
		return
	}
	if (
		wasOverridden ||
		runtime.lastReportedBpm === null ||
		Math.abs(bpm - runtime.lastReportedBpm) >= BPM_REPORT_STEP
	) {
		runtime.lastReportedBpm = bpm
		onBPMChanged?.(Math.round(bpm * 10) / 10)
	}
}

/**
 * Handle an incoming MIDI Clock (0xF8) pulse: locks onto the first active clock
 * source, filters returning clock echoes, bypasses the internal clock and steps it.
 */
export const handleIncomingMIDIClock = (
	input: MidiSyncPort,
	clock: MidiSyncClockLike | null | undefined,
	{ now = performance.now(), timestamp = now, onBPMChanged = null }: IncomingMidiClockOptions = {}
): boolean => {
	if (!clock || clock.networkTimingActive) {
		return false
	}
	const settings = readSyncSettings()
	if (!isPortAllowedForClock(input, settings)) {
		return false
	}

	const age = now - timestamp
	const arrivedAt = age >= 0 && age <= MAX_PULSE_AGE_MS ? timestamp : now
	const newlyLocked = runtime.leaderPort !== input
	if (newlyLocked) {
		if (settings.clockReceive !== CLOCK_RECEIVE_AUTO) {
			echoDetector.trust(input)
		}
		if (echoDetector.isEcho(input, arrivedAt)) {
			return false
		}
		forgetLeader()
		runtime.leaderPort = input
		runtime.leaderKey = midiSyncPortKey(input)
		runtime.leaderName = input?.name ?? input?.id ?? "MIDI Clock"
		runtime.bpmBefore = clock.BPM
		runtime.onBPMChanged = onBPMChanged
		watchForSilence(clock)
	}

	tracker.track(arrivedAt)
	runtime.lastPulseAt = now

	clock.bypass?.(true)
	const { pendingStart } = runtime
	if (pendingStart) {
		runtime.pendingStart = null
		if (pendingStart.key === runtime.leaderKey) {
			rewindClock(clock)
			pendingStart.onTransportRewind?.()
		}
	}
	applyClockTempo(clock, onBPMChanged)
	clock.externalTrigger?.(true, undefined, getPulseAudioTiming(clock, now))
	notifyClockStatus(newlyLocked)
	return true
}

export const checkExternalMIDIClockTimeout = (
	clock: MidiSyncClockLike | null | undefined,
	now = performance.now()
): boolean => {
	if (!clock || !isExternalMIDIClockSilent(clock, now)) {
		return false
	}
	const { leaderPort, lastPulseAt, bpmBefore, onBPMChanged } = runtime
	const wasEcho = echoDetector.wasSendingAt(lastPulseAt)
	if (wasEcho) {
		echoDetector.markEcho(leaderPort)
		if (bpmBefore && bpmBefore > 0) {
			clock.BPM = bpmBefore
		}
	} else {
		echoDetector.trust(leaderPort)
	}
	const released = releaseExternalMIDIClock(clock)
	if (wasEcho && bpmBefore && bpmBefore > 0) {
		onBPMChanged?.(Math.round(bpmBefore * 10) / 10)
	}
	return released
}

export const handleMIDIPortDisconnected = (
	input: MidiSyncPort,
	clock: MidiSyncClockLike | null = null
): boolean => {
	echoDetector.forget(input)
	if (!runtime.leaderPort) {
		return false
	}
	if (runtime.leaderPort === input || midiSyncPortKey(input) === runtime.leaderKey) {
		return releaseExternalMIDIClock(clock)
	}
	return false
}

export const handleIncomingMIDITransport = (
	type: MidiTransportCommand,
	input: MidiSyncPort,
	{
		clock = null,
		timestamp = performance.now(),
		startBackgroundPercussion = null,
		stopBackgroundPercussion = null,
		continueBackgroundPercussion = null,
		onTransportRewind = null,
		onTransportStart = null,
		onTransportContinue = null,
		onTransportStop = null
	}: IncomingMidiTransportOptions = {}
): boolean => {
	const settings = readSyncSettings()
	if (!settings.transportReceive) {
		return false
	}
	const key = midiSyncPortKey(input)
	if (
		settings.clockReceive !== CLOCK_RECEIVE_AUTO &&
		settings.clockReceive !== CLOCK_RECEIVE_OFF &&
		key !== settings.clockReceive
	) {
		return false
	}
	if (runtime.leaderKey && runtime.leaderKey !== key) {
		return false
	}
	const sentAt = outgoing.transportSentAt[type]
	if (sentAt !== undefined && timestamp - sentAt <= TRANSPORT_ECHO_MS) {
		return false
	}
	if (type === "start" || type === "continue") {
		echoDetector.trust(input)
	}

	runtime.sendingTransport = true
	try {
		switch (type) {
			case "start":
				rewindClock(clock)
				onTransportRewind?.()
				runtime.pendingStart = { key, onTransportRewind }
				startBackgroundPercussion?.()
				onTransportStart?.()
				return true
			case "continue":
				runtime.pendingStart = null
				if (continueBackgroundPercussion) {
					continueBackgroundPercussion()
				} else {
					startBackgroundPercussion?.()
				}
				onTransportContinue?.()
				return true
			case "stop":
				runtime.pendingStart = null
				stopBackgroundPercussion?.()
				onTransportStop?.()
				return true
			default:
				return false
		}
	} finally {
		runtime.sendingTransport = false
	}
}

export const isHandlingExternalMIDITransport = (): boolean => runtime.sendingTransport

let chosenLeaderOutputs = new WeakMap<MidiSyncPort, boolean>()
export const clearMIDIClockLeaderCache = () => {
	chosenLeaderOutputs = new WeakMap()
}
settingsListeners.add(clearMIDIClockLeaderCache)

export const configureMIDIClockSync = (config: MidiClockSyncHostConfig = {}) => {
	if (config.storageKey && config.storageKey !== storageKey) {
		storageKey = config.storageKey
		savedSettings = null
		cachedSettings = null
	}
	if (config.outputOverridesKey && config.outputOverridesKey !== outputOverridesKey) {
		outputOverridesKey = config.outputOverridesKey
		cachedOutputOverrides = null
	}
	if (config.getOutputs) {
		getDefaultOutputs = config.getOutputs
	}
	if (config.isSameHardware) {
		isSameHardwareFn = config.isSameHardware
		clearMIDIClockLeaderCache()
	}
	if (config.sendRealTime !== undefined) {
		customSendRealTime = config.sendRealTime
	}
}

const isChosenLeader = (output: MidiSyncPort): boolean => {
	const { clockReceive } = readSyncSettings()
	if (clockReceive === CLOCK_RECEIVE_AUTO || clockReceive === CLOCK_RECEIVE_OFF) {
		return false
	}
	if (!chosenLeaderOutputs.has(output)) {
		const [manufacturer, ...name] = clockReceive.split(":")
		chosenLeaderOutputs.set(
			output,
			isSameHardwareFn({ manufacturer, name: name.join(":") }, output)
		)
	}
	return Boolean(chosenLeaderOutputs.get(output))
}

const REALTIME_BYTE: Record<"sendClock" | "sendStart" | "sendContinue" | "sendStop", number> = {
	sendClock: 0xf8,
	sendStart: 0xfa,
	sendContinue: 0xfb,
	sendStop: 0xfc
}

const sendRealTimeToOutputs = (
	method: "sendClock" | "sendStart" | "sendContinue" | "sendStop",
	outputs: readonly MidiSyncPort[],
	at: number,
	source: string
) => {
	const now = performance.now()
	const sendAt = at > now && at - now <= MAX_SEND_AHEAD_MS ? at : now
	const options = sendAt > now ? { time: sendAt } : undefined
	let sent = 0
	for (const output of outputs) {
		if (!output || !getMIDIOutputSettings(output).clock || isChosenLeader(output)) {
			continue
		}
		if (runtime.leaderPort && isSameHardwareFn(runtime.leaderPort, output)) {
			continue
		}
		if (customSendRealTime) {
			if (customSendRealTime(output, method, options, source)) {
				sent++
			}
			continue
		}
		const fn = output[method]
		if (typeof fn === "function") {
			fn.call(output, options)
			sent++
		} else if (typeof output.send === "function") {
			output.send([REALTIME_BYTE[method]], options?.time)
			sent++
		}
	}
	return { sent, sendAt }
}

export const sendMIDIClockToOutputs = (
	outputs: readonly MidiSyncPort[] = getDefaultOutputs(),
	{
		clockSendOverride = null,
		at = performance.now()
	}: { clockSendOverride?: boolean | null; at?: number } = {}
): number => {
	const enabled =
		clockSendOverride === null ? readSyncSettings().clockSend : Boolean(clockSendOverride)
	if (!enabled || runtime.leaderPort) {
		return 0
	}
	const { sent, sendAt } = sendRealTimeToOutputs("sendClock", outputs, at, "midi-clock-out")
	if (sent) {
		echoDetector.recordSent(sendAt)
	}
	return sent
}

export const sendMIDITransportToOutputs = (
	type: MidiTransportCommand,
	outputs: readonly MidiSyncPort[] = getDefaultOutputs(),
	{
		transportSendOverride = null,
		at = performance.now()
	}: { transportSendOverride?: boolean | null; at?: number } = {}
): number => {
	if (runtime.sendingTransport) {
		return 0
	}
	outgoing.startPulse = null
	const enabled =
		transportSendOverride === null
			? readSyncSettings().transportSend
			: Boolean(transportSendOverride)
	if (!enabled) {
		return 0
	}
	const method =
		type === "start"
			? "sendStart"
			: type === "stop"
				? "sendStop"
				: type === "continue"
					? "sendContinue"
					: null
	if (!method) {
		return 0
	}
	const earliest = type === "stop" ? (outgoing.transportSentAt.start ?? 0) + 1 : 0
	const { sent, sendAt } = sendRealTimeToOutputs(
		method,
		outputs,
		Math.max(at, earliest),
		`midi-transport-${type}`
	)
	if (sent) {
		outgoing.transportSentAt[type] = sendAt
	}
	return sent
}

export const queueMIDIStart = (pulse: number): number | null => {
	if (runtime.sendingTransport || !readSyncSettings().transportSend) {
		return null
	}
	outgoing.startPulse =
		Math.ceil(Math.max(pulse, outgoing.nextPulse ?? pulse) / MIDI_PPQN) * MIDI_PPQN
	return outgoing.startPulse
}

export const sendMIDIPulsesToOutputs = (
	outputs: readonly MidiSyncPort[],
	{
		pulse,
		pulseMs,
		at,
		sendClock = false
	}: { pulse: number; pulseMs: number; at?: number; sendClock?: boolean }
): void => {
	const now = performance.now()
	const measuredAt =
		typeof at === "number" && Number.isFinite(at) && Math.abs(at - now) <= MAX_SEND_AHEAD_MS
			? at
			: now
	const { lastPulse } = outgoing
	const hasMoved = lastPulse === null || pulse <= lastPulse || pulse - lastPulse > MIDI_PPQN
	if (hasMoved || outgoing.pulseAt === null || outgoing.nextPulse === null) {
		outgoing.nextPulse = pulse
		outgoing.pulseAt = measuredAt
		if (outgoing.startPulse !== null) {
			queueMIDIStart(pulse)
		}
	} else {
		const expectedAt = outgoing.pulseAt + (pulse - lastPulse) * pulseMs
		const error = measuredAt - expectedAt
		outgoing.pulseAt =
			Math.abs(error) > SEND_TIME_JUMP_MS ? measuredAt : expectedAt + error * SEND_TIME_GAIN
	}
	outgoing.lastPulse = pulse

	let dueAt = outgoing.pulseAt + (outgoing.nextPulse - pulse) * pulseMs
	while (dueAt <= now + SEND_AHEAD_MS) {
		if (outgoing.nextPulse === outgoing.startPulse) {
			sendMIDITransportToOutputs("start", outputs, { at: dueAt - START_LEAD_MS })
		}
		if (sendClock) {
			sendMIDIClockToOutputs(outputs, { clockSendOverride: true, at: dueAt })
		}
		outgoing.nextPulse++
		dueAt += pulseMs
	}
}

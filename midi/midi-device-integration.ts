let storageKey = "audiobus-midi-device-integrations"

export const INTEGRATION_MONITOR = "monitor"
export const INTEGRATION_NOTES = "notes"
export const INTEGRATION_ROOT = "root"
export const INTEGRATION_HARMONISE = "harmonise"

export type MidiDeviceIntegrationMode =
	| typeof INTEGRATION_MONITOR
	| typeof INTEGRATION_NOTES
	| typeof INTEGRATION_ROOT
	| typeof INTEGRATION_HARMONISE

export const INTEGRATION_MODES: ReadonlyArray<readonly [MidiDeviceIntegrationMode, string, string]> =
	[
		[
			INTEGRATION_NOTES,
			"Play its notes",
			"The device chooses the notes; performers' instruments give them a voice."
		],
		[
			INTEGRATION_ROOT,
			"Set the key",
			"Held notes become the root note; the performer plays around it."
		],
		[
			INTEGRATION_HARMONISE,
			"Harmonise with emotion",
			"Each note becomes a chord shaped by the performer's expression."
		],
		[INTEGRATION_MONITOR, "Monitor only", "Show its activity without playing anything."]
	]

export interface MidiIntegrationPort {
	id?: string
	name?: string
	manufacturer?: string
}

export interface MidiDeviceIntegration {
	mode: MidiDeviceIntegrationMode
	people: number[]
	channel: "all" | number
	echoes: boolean
	drums: boolean
	configured: boolean
}

export interface MidiIntegrationPerformer {
	playerNumber: number
	displayName?: string
	name?: string
}

export interface MidiIntegrationPerformerManager<T extends MidiIntegrationPerformer = MidiIntegrationPerformer> {
	people?: readonly T[]
	getSelectedPerson?(): T | null | undefined
	getActivePerson?(): T | null | undefined
}

const MODES = new Set<string>(INTEGRATION_MODES.map(([mode]) => mode))
const listeners = new Set<
	(port: MidiIntegrationPort | null, integration?: MidiDeviceIntegration) => void
>()
let integrations: Record<string, Partial<MidiDeviceIntegration>> | null = null

const normalise = (value: unknown) =>
	String(value ?? "")
		.trim()
		.toLowerCase()

const integrationKey = (port: MidiIntegrationPort | null | undefined) =>
	`${normalise(port?.manufacturer)}:${normalise(port?.name)}`

export const isSameMIDIDevice = (
	a: MidiIntegrationPort | null | undefined,
	b: MidiIntegrationPort | null | undefined
): boolean => integrationKey(a) === integrationKey(b)

const readIntegrations = (): Record<string, Partial<MidiDeviceIntegration>> => {
	if (integrations) {
		return integrations
	}
	try {
		integrations =
			JSON.parse(globalThis.localStorage?.getItem(storageKey) ?? "null") ?? {}
	} catch {
		integrations = {}
	}
	return integrations!
}

export interface MidiDeviceIntegrationConfig {
	/** localStorage key holding the saved devices, so a host can keep its existing settings. */
	storageKey?: string
}

/** Call before the first read; a changed key drops what was cached from the previous one. */
export const configureMIDIDeviceIntegration = (config: MidiDeviceIntegrationConfig = {}): void => {
	if (config.storageKey && config.storageKey !== storageKey) {
		storageKey = config.storageKey
		integrations = null
	}
}

const normaliseChannel = (channel: unknown): "all" | number => {
	if (channel === "all" || channel === undefined || channel === null || channel === "") {
		return "all"
	}
	const numeric = Number(channel)
	return Number.isInteger(numeric) && numeric >= 1 && numeric <= 16 ? numeric : "all"
}

const SILENT_PORT_PATTERN = /\b(clock|sync|mtc|mcu|hui|daw port)\b/i
let notesSetKeyByDefault = false

export const getDefaultMIDIDeviceMode = (
	port: MidiIntegrationPort | null | undefined
): MidiDeviceIntegrationMode =>
	SILENT_PORT_PATTERN.test(String(port?.name ?? ""))
		? INTEGRATION_MONITOR
		: notesSetKeyByDefault
			? INTEGRATION_ROOT
			: INTEGRATION_NOTES

export const setMIDINotesSetKeyByDefault = (enabled: boolean): void => {
	if (notesSetKeyByDefault === Boolean(enabled)) {
		return
	}
	notesSetKeyByDefault = Boolean(enabled)
	listeners.forEach((listener) => listener(null))
}

export const getMIDIDeviceIntegration = (
	port: MidiIntegrationPort | null | undefined
): MidiDeviceIntegration => {
	const saved = readIntegrations()[integrationKey(port)]
	return {
		mode:
			saved?.mode && MODES.has(saved.mode)
				? (saved.mode as MidiDeviceIntegrationMode)
				: getDefaultMIDIDeviceMode(port),
		people: Array.isArray(saved?.people)
			? saved.people.filter((value): value is number => Number.isInteger(value))
			: [],
		channel: normaliseChannel(saved?.channel),
		echoes: saved?.echoes !== false,
		drums: saved?.drums !== false,
		configured: Boolean(saved)
	}
}

export const isMIDIDeviceConfigured = (port: MidiIntegrationPort | null | undefined): boolean =>
	getMIDIDeviceIntegration(port).configured

export const setMIDIDeviceIntegration = (
	port: MidiIntegrationPort | null | undefined,
	patch: Partial<Omit<MidiDeviceIntegration, "configured">> = {}
): MidiDeviceIntegration => {
	const existing = getMIDIDeviceIntegration(port)
	const mode = patch.mode ?? INTEGRATION_MONITOR
	readIntegrations()[integrationKey(port)] = {
		mode: MODES.has(mode) ? mode : INTEGRATION_MONITOR,
		people: [...new Set((patch.people ?? []).map(Number).filter(Number.isInteger))].sort(
			(a, b) => a - b
		),
		channel: normaliseChannel(patch.channel ?? existing.channel),
		echoes: Boolean(patch.echoes ?? existing.echoes),
		drums: Boolean(patch.drums ?? existing.drums)
	}
	try {
		globalThis.localStorage?.setItem(storageKey, JSON.stringify(integrations))
	} catch (error) {
		console.warn("[MIDI] Could not save device integration", error)
	}
	const integration = getMIDIDeviceIntegration(port)
	listeners.forEach((listener) => listener(port ?? null, integration))
	return integration
}

export const onMIDIDeviceIntegrationChanged = (
	listener: (port: MidiIntegrationPort | null, integration?: MidiDeviceIntegration) => void
): (() => void) => {
	listeners.add(listener)
	return () => {
		listeners.delete(listener)
	}
}

export const getMIDIDeviceIntegrationPeople = <T extends MidiIntegrationPerformer>(
	integration: Pick<MidiDeviceIntegration, "people">,
	personManager?: MidiIntegrationPerformerManager<T> | null
): T[] => {
	if (integration.people.length) {
		return (personManager?.people ?? []).filter((person) =>
			integration.people.includes(person.playerNumber)
		)
	}
	const person = personManager?.getSelectedPerson?.() || personManager?.getActivePerson?.()
	return person ? [person] : []
}

const personName = (person: MidiIntegrationPerformer, index: number) =>
	person.displayName || person.name || `Person ${(person.playerNumber ?? index) + 1}`

export const describeMIDIDeviceIntegration = (
	integration: Pick<MidiDeviceIntegration, "mode" | "people">,
	people: readonly MidiIntegrationPerformer[] = []
): string => {
	const [, title] =
		INTEGRATION_MODES.find(([mode]) => mode === integration.mode) ??
		INTEGRATION_MODES[INTEGRATION_MODES.length - 1]
	if (integration.mode === INTEGRATION_MONITOR) {
		return title
	}
	const names = people
		.filter((person) => integration.people.includes(person.playerNumber))
		.map(personName)
	return `${title} · ${names.length ? names.join(", ") : "Active person"}`
}

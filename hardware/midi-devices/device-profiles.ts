import { parseMidiDeviceProfile, type MidiDeviceProfile } from "./device-profile-schema"
export type { MidiDeviceProfile } from "./device-profile-schema"

export function loadMidiDeviceProfiles(
	files: Record<string, unknown>,
	assets: Record<string, string>,
	report: (path: string, error: unknown) => void = (path, error) =>
		console.warn(`MIDI device profile skipped: ${path}`, error)
) {
	const profiles: Record<string, MidiDeviceProfile> = Object.create(null)
	for (const [path, json] of Object.entries(files)) {
		const match = /^\.\/([a-z0-9-]+)\/([a-z0-9-]+)\/([a-z0-9-]+)\.json$/.exec(path)
		if (!match) {
			continue
		}
		const id = match[3]
		try {
			profiles[id] = parseMidiDeviceProfile(
				id,
				json,
				(image) => assets[`./${match[1]}/${match[2]}/${image}`]
			)
		} catch (error) {
			report(path, error)
		}
	}
	return profiles
}
export const MIDI_DEVICE_PROFILES: Record<string, MidiDeviceProfile> = Object.create(null)
const listeners = new Set<() => void>()
export function onMidiDeviceProfilesChanged(listener: () => void) {
	listeners.add(listener)
	return () => {
		listeners.delete(listener)
	}
}
let baseOverride: string | undefined
let fetchProfile: typeof fetch = (...args) => globalThis.fetch(...args)
export function setMidiDeviceProfileSource(baseUrl: string, fetcher: typeof fetch) {
	profilePaths.clear()
	baseOverride = baseUrl
	fetchProfile = fetcher
	lastRefresh = 0
}
function registryUrl() {
	if (baseOverride) {
		return baseOverride
	}
	const documentUrl = globalThis.document?.baseURI ?? "http://localhost/"
	if (documentUrl.startsWith("file:")) {
		return "midi-device://registry/"
	}
	return new URL(
		`${import.meta.env?.BASE_URL ?? "/"}midi-devices/`,
		/^https?:/.test(documentUrl) ? documentUrl : "http://localhost/"
	).href
}
const profilePaths = new Map<string, string>()
const pendingProfiles = new Map<string, Promise<MidiDeviceProfile | undefined>>()
const failedProfiles = new Map<string, number>()
export async function ensureMidiDeviceProfile(
	id: string,
	indexed = false
): Promise<MidiDeviceProfile | undefined> {
	if (MIDI_DEVICE_PROFILES[id]) {
		return MIDI_DEVICE_PROFILES[id]
	}
	if (
		!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) ||
		Date.now() - (failedProfiles.get(id) ?? -Infinity) < 5000
	) {
		return
	}
	if (!indexed && !profilePaths.has(id)) {
		await refreshMidiDeviceProfiles()
		if (MIDI_DEVICE_PROFILES[id]) {
			return MIDI_DEVICE_PROFILES[id]
		}
	}
	if (pendingProfiles.has(id)) {
		return pendingProfiles.get(id)
	}
	const request = (async () => {
		try {
			const folder = new URL(`${profilePaths.get(id) ?? id}/`, registryUrl())
			const response = await fetchProfile(new URL(`${id}.json`, folder).href, {
				cache: "no-store"
			})
			if (!response.ok) {
				failedProfiles.set(id, Date.now())
				return
			}
			const profile = parseMidiDeviceProfile(
				id,
				await response.json(),
				(image) => new URL(image, folder).href
			)
			MIDI_DEVICE_PROFILES[id] = profile
			failedProfiles.delete(id)
			listeners.forEach((listener) => listener())
			return profile
		} catch (error) {
			failedProfiles.set(id, Date.now())
			console.debug(`MIDI device profile unavailable: ${id}`, error)
		}
	})().finally(() => pendingProfiles.delete(id))
	pendingProfiles.set(id, request)
	return request
}
let lastRefresh = 0
let pendingRefresh: Promise<void> | undefined
export function refreshMidiDeviceProfiles(force = false): Promise<void> {
	if (pendingRefresh) {
		return pendingRefresh
	}
	if (!force && Date.now() - lastRefresh < 5000) {
		return Promise.resolve()
	}
	lastRefresh = Date.now()
	pendingRefresh = (async () => {
		try {
			let response = await fetchProfile(new URL("index.json", registryUrl()).href, {
				cache: "no-store"
			})
			if (!response.ok) {
				response = await fetchProfile(registryUrl(), { cache: "no-store" })
			}
			if (!response.ok) {
				return
			}
			const ids: unknown = await response.json()
			if (Array.isArray(ids)) {
				await Promise.all(
					ids
						.map((entry) => {
							if (typeof entry === "string") {
								return entry
							}
							if (
								entry &&
								typeof entry.id === "string" &&
								typeof entry.path === "string" &&
								/^[a-z0-9-]+\/[a-z0-9-]+$/.test(entry.path)
							) {
								profilePaths.set(entry.id, entry.path)
								return entry.id
							}
						})
						.filter((id): id is string => typeof id === "string")
						.map((id) => ensureMidiDeviceProfile(id, true))
				)
			}
		} catch {
			/* Static hosting may not expose directory listings; load by device ID instead. */
		}
	})().finally(() => {
		pendingRefresh = undefined
	})
	return pendingRefresh
}
export async function loadMidiProfilesForPorts(ports: MidiPortIdentity[]) {
	await refreshMidiDeviceProfiles()
	const slug = (value: string) =>
		value
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-|-$/g, "")
	const candidates = new Set<string>()
	for (const port of ports) {
		if (!matchMidiDeviceProfile(port)) {
			for (const value of [
				port.id,
				port.name,
				[port.manufacturer, port.name].filter(Boolean).join(" ")
			]) {
				if (value) {
					candidates.add(slug(value))
				}
			}
		}
	}
	await Promise.all([...candidates].map((id) => ensureMidiDeviceProfile(id, true)))
}
export interface MidiPortIdentity {
	id?: string
	name?: string
	manufacturer?: string
}

export const PROFILE_AUTOMATIC = "auto"
export const PROFILE_NONE = "none"

const PROFILE_CHOICES_STORAGE_KEY = "audiobus-midi-device-profiles"

/** Extra regex patterns for devices whose OS/Bluetooth port names vary from literal portNames. */
export const DEVICE_PORT_NAME_PATTERNS: Readonly<Record<string, readonly RegExp[]>> = Object.freeze(
	{
		"digit-cmpsr": [/\bcmpsr\b/i, /\bdigit(?: audio| music)?\b.*\bcomposer\b/i],
		"arcana-strum": [/\barcana\b.*\bstrum\b/i]
	}
)

const normalise = (value: string) => value.trim().toLowerCase()
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

export function compilePortNamePattern(entry: unknown): RegExp | null {
	if (entry instanceof RegExp) {
		return entry
	}
	if (typeof entry !== "string") {
		return null
	}
	const match = /^\/(.+)\/([dgimsuvy]*)$/.exec(entry.trim())
	if (!match) {
		return null
	}
	try {
		return new RegExp(match[1], match[2] || "i")
	} catch {
		return null
	}
}

const buildWordBoundaryPattern = (alias: string): RegExp | null => {
	const cleaned = alias.trim()
	if (cleaned.length < 3) {
		return null
	}
	return new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(cleaned)}(?:$|[^a-z0-9])`, "i")
}

let savedProfileChoices: Record<string, string> | null = null
const readProfileChoices = (): Record<string, string> => {
	if (savedProfileChoices) {
		return savedProfileChoices
	}
	try {
		savedProfileChoices =
			JSON.parse(globalThis.localStorage?.getItem(PROFILE_CHOICES_STORAGE_KEY) ?? "null") ?? {}
	} catch {
		savedProfileChoices = {}
	}
	return savedProfileChoices!
}

const profileChoiceKey = (port: MidiPortIdentity, direction: "input" | "output") =>
	`${direction}:${normalise(port.manufacturer ?? "")}:${normalise(port.name ?? "")}`

export function getMidiDeviceProfileChoice(
	port: MidiPortIdentity,
	direction: "input" | "output"
): string {
	return readProfileChoices()[profileChoiceKey(port, direction)] ?? PROFILE_AUTOMATIC
}

export function setMidiDeviceProfileChoice(
	port: MidiPortIdentity,
	direction: "input" | "output",
	profileId: string
): void {
	const choices = readProfileChoices()
	const key = profileChoiceKey(port, direction)
	if (profileId === PROFILE_AUTOMATIC) {
		delete choices[key]
	} else {
		choices[key] = profileId
	}
	try {
		globalThis.localStorage?.setItem(PROFILE_CHOICES_STORAGE_KEY, JSON.stringify(choices))
	} catch {
		// Storage may be unavailable
	}
}

export function matchMidiDeviceProfile(
	port: MidiPortIdentity,
	direction?: "input" | "output"
): string | undefined {
	if (direction) {
		const choice = getMidiDeviceProfileChoice(port, direction)
		if (choice === PROFILE_NONE) {
			return undefined
		}
		if (choice !== PROFILE_AUTOMATIC && MIDI_DEVICE_PROFILES[choice]) {
			return choice
		}
	}
	const entries = Object.entries(MIDI_DEVICE_PROFILES)
	const id = normalise(port.id ?? "")
	// Windows numbers repeat devices: "2- MPK mini 3"
	const rawName = String(port.name ?? "")
		.replace(/^\d+-\s*/, "")
		.trim()
	const name = normalise(rawName)
	const identity = [
		port.id,
		rawName,
		port.manufacturer,
		[port.manufacturer, rawName].filter(Boolean).join(" ")
	].filter((value): value is string => Boolean(value))

	// 1. Exact ID match
	const byId = entries.find(([, profile]) =>
		profile.ids.some((value) => normalise(value) === id)
	)?.[0]
	if (byId) {
		return byId
	}

	// 2. Exact literal port name match (with Windows "2- " prefix stripped)
	const byName = entries.find(([, profile]) =>
		profile.portNames.some(
			(value) => !/^\/.+\/[dgimsuvy]*$/.test(value.trim()) && normalise(value) === name
		)
	)?.[0]
	if (byName) {
		return byName
	}

	// 3. Explicit regex patterns (profile portNames regexes or built-in overrides)
	if (identity.length) {
		const byPattern = entries.find(([profileId, profile]) => {
			const rawPatterns: unknown[] = [
				...(DEVICE_PORT_NAME_PATTERNS[profileId] ?? []),
				...profile.portNames.filter((entry) => /^\/.+\/[dgimsuvy]*$/.test(entry.trim()))
			]
			const patterns = rawPatterns
				.map(compilePortNamePattern)
				.filter((regex): regex is RegExp => regex !== null)
			return patterns.some((regex) => identity.some((text) => regex.test(text)))
		})?.[0]
		if (byPattern) {
			return byPattern
		}
	}

	// 4. Word-boundary fallback for OS-decorated names such as "CMPSR MIDI 1" or "MPK mini 3 IN"
	if (rawName) {
		let bestId: string | undefined
		let bestLength = 0
		for (const [profileId, profile] of entries) {
			for (const alias of profile.portNames) {
				if (/^\/.+\/[dgimsuvy]*$/.test(alias.trim())) {
					continue
				}
				const pattern = buildWordBoundaryPattern(alias)
				if (pattern && pattern.test(rawName) && alias.length > bestLength) {
					bestId = profileId
					bestLength = alias.length
				}
			}
		}
		if (bestId) {
			return bestId
		}
	}

	return undefined
}

const CONTROL_NOTE_NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"]
const controlNoteName = (number: number) =>
	`${CONTROL_NOTE_NAMES[((number % 12) + 12) % 12]}${Math.floor(number / 12) - 1} (${number})`

/** Describe the MIDI message a hardware control sends. */
export function describeMidiControlMessage(
	message: { type?: string; number?: number; channel?: number } | null | undefined
): string {
	if (!message?.type) {
		return "Assignable"
	}
	const channel = message.channel ? ` · ch ${message.channel}` : ""
	switch (message.type) {
		case "cc":
			return `CC ${message.number ?? "?"}${channel}`
		case "note":
			return `${message.number === undefined ? "Notes" : `Note ${controlNoteName(message.number)}`}${channel}`
		case "pitchBend":
			return `Pitch bend${channel}`
		case "channelPressure":
			return `Channel pressure${channel}`
		case "programChange":
			return `Program change${channel}`
		default:
			return `${message.type}${channel}`
	}
}

export interface GroupedMidiDevice<
	TInput extends MidiPortIdentity = MidiPortIdentity,
	TOutput extends MidiPortIdentity = MidiPortIdentity
> {
	signature: string
	profileId: string | null
	profile: MidiDeviceProfile | null
	input: TInput | null
	output: TOutput | null
}

/**
 * Pair inputs and outputs that belong to the same piece of hardware:
 * the same profile (or, when unmatched, the same normalised name) and manufacturer.
 */
export function groupMidiPortsByDevice<
	TInput extends MidiPortIdentity,
	TOutput extends MidiPortIdentity
>(inputs: readonly TInput[] = [], outputs: readonly TOutput[] = []): GroupedMidiDevice<TInput, TOutput>[] {
	const groups: GroupedMidiDevice<TInput, TOutput>[] = []
	const add = (direction: "input" | "output", port: TInput | TOutput) => {
		const profileId = matchMidiDeviceProfile(port, direction) ?? null
		const profile = profileId ? (MIDI_DEVICE_PROFILES[profileId] ?? null) : null
		const strippedName = profileId
			? null
			: normalise(port.name ?? "")
					.replace(/^\d+-\s*/, "")
					.replace(/\b(in|out|input|output)\b/g, "")
					.trim()
		const signature = JSON.stringify([profileId, normalise(port.manufacturer ?? ""), strippedName])
		let group = groups.find((item) => item.signature === signature && !item[direction])
		if (!group) {
			group = { signature, profileId, profile, input: null, output: null }
			groups.push(group)
		}
		if (direction === "input") {
			group.input = port as TInput
		} else {
			group.output = port as TOutput
		}
	}
	for (const port of inputs) {
		add("input", port)
	}
	for (const port of outputs) {
		add("output", port)
	}
	return groups
}

export type MidiProfileTransport = "webmidi" | "midi2-native"
const claims = new Map<string, Set<object>>()
export function claimMidiProfilePort(
	transport: MidiProfileTransport,
	id: string,
	owner: object
): () => void {
	const key = JSON.stringify([transport, id])
	const owners = claims.get(key) ?? new Set<object>()
	owners.add(owner)
	claims.set(key, owners)
	return () => {
		owners.delete(owner)
		if (!owners.size) {
			claims.delete(key)
		}
	}
}
export function isMidiProfilePortClaimed(transport: MidiProfileTransport, id: string): boolean {
	return !!claims.get(JSON.stringify([transport, id]))?.size
}
export interface RoutableMidiPort {
	id?: string | number
	name?: string
	transport?: string
	connectionType?: string
}

export interface RoutablePerformer {
	playerNumber?: number
	noteVelocity?: number
	options?: {
		midiDevice?: string | number
		midiPort?: string | number
	}
}

export interface MidiRouteSnapshot {
	outputs: readonly RoutableMidiPort[]
	options: Record<string, unknown>
}

export const ROLI_PIANO_PORT_NAME = "ROLI Piano"

/** General MIDI reserves channel 10 for percussion; automatic melodic routing skips it. */
export const MELODIC_MIDI_CHANNELS = [
	1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16
] as const

const portTransports = new WeakMap<object, string>()

export const setMIDIPortTransport = (port: object, transport: string): WeakMap<object, string> =>
	portTransports.set(port, transport)

export const getMIDIPortTransport = (port: RoutableMidiPort): string =>
	port.transport ??
	port.connectionType ??
	portTransports.get(port) ??
	"System MIDI (transport not reported)"

export const getPersonMIDIOutputs = <T extends RoutableMidiPort>(
	person: RoutablePerformer | null | undefined,
	outputs: readonly T[] = [],
	index = person?.playerNumber ?? 0
): T[] => {
	const selection = String(person?.options?.midiDevice ?? "auto")
	if (selection === "none") {
		return []
	}
	if (selection === "all") {
		return [...outputs]
	}
	if (selection !== "auto") {
		return outputs.filter(
			(port) => String(port.id) === selection || port.name === selection
		)
	}
	return outputs.length ? [outputs[Math.abs(index) % outputs.length]] : []
}

const isSameOptions = (
	previous: Record<string, unknown>,
	next: Record<string, unknown>
): boolean => {
	let unmatched = 0
	for (const key in previous) {
		if (previous[key] !== next[key]) {
			return false
		}
		unmatched++
	}
	for (const _key in next) {
		unmatched--
	}
	return unmatched === 0
}

/** Zero-allocation route comparator safe to run on every animation/camera frame. */
export const isSameMIDIRoute = (
	route: MidiRouteSnapshot,
	outputs: readonly RoutableMidiPort[],
	options: Record<string, unknown>
): boolean => {
	if (route.outputs.length !== outputs.length || !isSameOptions(route.options, options)) {
		return false
	}
	for (let i = 0; i < outputs.length; i++) {
		if (route.outputs[i] !== outputs[i]) {
			return false
		}
	}
	return true
}

export const getPersonMIDIChannel = (
	person: RoutablePerformer | null | undefined,
	outputs: readonly RoutableMidiPort[] = [],
	people: readonly unknown[] = [],
	index = person?.playerNumber ?? 0
): "all" | number => {
	const selection = person?.options?.midiPort ?? "auto"
	if (selection === "all") {
		return "all"
	}
	if (selection !== "auto" && Number(selection) >= 1 && Number(selection) <= 16) {
		return Number(selection)
	}
	return outputs.length <= 1 || outputs.length < people.length
		? MELODIC_MIDI_CHANNELS[Math.abs(Number(index) || 0) % MELODIC_MIDI_CHANNELS.length]
		: "all"
}

/** ROLI Piano expects full velocity on external triggers when driving illuminated keys. */
export const resolvePerformerMIDIVelocity = (
	output: RoutableMidiPort | null | undefined,
	velocity = 1
): number => (output?.name === ROLI_PIANO_PORT_NAME ? 1 : velocity)

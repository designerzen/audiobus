/**
 * Zero-dependency, worker-safe Standard MIDI File (SMF Type 1) writer for raw session event logs.
 * Handles overlapping same-note retriggers cleanly by inserting a note-off before the new attack
 * and closes still-held notes at `endTime`.
 */

export interface SessionMidiTempoEvent {
	time: number
	bpm: number
}

export interface SessionMidiEvent {
	type: string | number
	time?: number
	sequence?: number
	track?: string | number
	trackId?: string | number
	channel?: number
	note?: number
	noteNumber?: number
	velocity?: number
	velocityUnit?: "midi" | "normalized" | "unit"
	program?: number
	controller?: number
	value?: number
	value1?: number
}

export interface SessionMidiOptions {
	bpm?: number
	ppq?: number
	tempoMap?: readonly SessionMidiTempoEvent[]
	name?: string
	defaultTrackPrefix?: string
	endTime?: number
	trackNames?: Record<string | number, string>
}

const NUMERIC_EVENT_TYPES: Record<number, string> = {
	0: "noteOff",
	1: "noteOn",
	2: "control",
	3: "programChange",
	4: "pitchBend",
	5: "marker"
}

const normaliseVelocity = (
	velocity?: number,
	unit: "midi" | "normalized" | "unit" = "normalized"
): number => {
	const value = Number(velocity ?? 0)
	if (!Number.isFinite(value)) {
		throw new TypeError("Invalid velocity")
	}
	if (unit === "midi") {
		return Math.max(0, Math.min(127, Math.round(value)))
	}
	return Math.max(0, Math.min(127, Math.round(value * 127)))
}

const integer = (value: number, min: number, max: number, label: string): number => {
	if (!Number.isInteger(value) || value < min || value > max) {
		throw new RangeError(`Invalid ${label}: ${value}`)
	}
	return value
}

const u16 = (n: number): [number, number] => [(n >>> 8) & 255, n & 255]
const u32 = (n: number): [number, number, number, number] => [
	n >>> 24,
	(n >>> 16) & 255,
	(n >>> 8) & 255,
	n & 255
]

export const vlq = (value: number): number[] => {
	integer(value, 0, 0x0fffffff, "MIDI delta")
	const bytes = [value % 128]
	let remaining = Math.floor(value / 128)
	while (remaining > 0) {
		bytes.unshift((remaining % 128) | 128)
		remaining = Math.floor(remaining / 128)
	}
	return bytes
}

const chunk = (data: readonly number[]): Uint8Array =>
	new Uint8Array([77, 84, 114, 107, ...u32(data.length), ...data])

const timing = ({ bpm = 120, ppq = 480, tempoMap = [] }: SessionMidiOptions = {}) => {
	integer(ppq, 1, 32767, "PPQ")
	const map = [{ time: 0, bpm }, ...tempoMap].sort((a, b) => a.time - b.time)
	for (const entry of map) {
		if (
			!Number.isFinite(entry.time) ||
			entry.time < 0 ||
			!Number.isFinite(entry.bpm) ||
			entry.bpm <= 0 ||
			60000000 / entry.bpm > 0xffffff
		) {
			throw new RangeError("Invalid tempo")
		}
	}
	const ticks = (time: number): number => {
		if (!Number.isFinite(time) || time < 0) {
			throw new RangeError("Invalid event time")
		}
		let t = 0
		let beat = 0
		let current = map[0].bpm
		for (const entry of map) {
			if (entry.time > time) {
				break
			}
			beat += ((entry.time - t) * current) / 60000
			t = entry.time
			current = entry.bpm
		}
		return Math.round((beat + ((time - t) * current) / 60000) * ppq)
	}
	return { map, ticks }
}

export const midiHeader = (tracks: number, ppq = 480): Uint8Array =>
	new Uint8Array([
		77,
		84,
		104,
		100,
		0,
		0,
		0,
		6,
		0,
		1,
		...u16(integer(tracks, 1, 65535, "track count")),
		...u16(integer(ppq, 1, 32767, "PPQ"))
	])

export const tempoTrack = (options: SessionMidiOptions = {}): Uint8Array => {
	const { map, ticks } = timing(options)
	const bytes: number[] = []
	let previous = 0
	for (const entry of map) {
		const tick = ticks(entry.time)
		const tempo = Math.round(60000000 / entry.bpm)
		bytes.push(...vlq(tick - previous), 255, 81, 3, ...u32(tempo).slice(1))
		previous = tick
	}
	bytes.push(0, 255, 47, 0)
	return chunk(bytes)
}

export const encodeMIDITrack = (
	events: readonly SessionMidiEvent[],
	options: SessionMidiOptions = {}
): Uint8Array => {
	const { ticks } = timing(options)
	const name = Array.from(options.name ?? "Audiobus", (char) =>
		char.charCodeAt(0) < 128 ? char.charCodeAt(0) : 63
	)
	const bytes: number[] = [0, 255, 3, ...vlq(name.length), ...name]
	const ordered = events
		.map((event, index) => ({
			...event,
			resolvedType:
				typeof event.type === "number"
					? (NUMERIC_EVENT_TYPES[event.type] ?? String(event.type))
					: event.type,
			tick: ticks(event.time ?? 0),
			sequence: event.sequence ?? index
		}))
		.sort((a, b) => a.tick - b.tick || a.sequence - b.sequence)

	let previous = 0
	const active = new Set<string>()
	const emit = (tick: number, data: readonly number[]) => {
		bytes.push(...vlq(tick - previous), ...data)
		previous = tick
	}

	for (const event of ordered) {
		const channel = integer(event.channel ?? 0, 0, 15, "channel")
		if (event.resolvedType === "noteOn" || event.resolvedType === "noteOff") {
			const note = integer(event.note ?? event.noteNumber ?? -1, 0, 127, "note")
			const velocity = normaliseVelocity(event.velocity, event.velocityUnit)
			const key = `${channel}:${note}`
			const on = event.resolvedType === "noteOn" && velocity > 0
			if (on && active.has(key)) {
				emit(event.tick, [128 | channel, note, 0])
			}
			emit(event.tick, [(on ? 144 : 128) | channel, note, velocity])
			if (on) {
				active.add(key)
			} else {
				active.delete(key)
			}
		} else if (event.resolvedType === "programChange") {
			emit(event.tick, [192 | channel, integer(event.program ?? event.value1 ?? 0, 0, 127, "program")])
		} else if (event.resolvedType === "control") {
			emit(event.tick, [
				176 | channel,
				integer(event.controller ?? event.note ?? 0, 0, 127, "controller"),
				integer(event.value1 ?? event.value ?? 0, 0, 127, "control value")
			])
		} else if (event.resolvedType === "pitchBend") {
			const bend = integer(event.value1 ?? event.value ?? 0, -8192, 8191, "pitch bend") + 8192
			emit(event.tick, [224 | channel, bend & 127, bend >>> 7])
		}
	}

	const end = Math.max(
		previous,
		ticks(options.endTime ?? events.reduce((max, event) => Math.max(max, event.time ?? 0), 0))
	)
	for (const key of active) {
		const [channel, note] = key.split(":").map(Number)
		emit(end, [128 | channel, note, 0])
	}
	emit(end, [255, 47, 0])
	return chunk(bytes)
}

export const createMIDIFileFromEvents = (
	events: readonly SessionMidiEvent[],
	options: SessionMidiOptions = {}
): Uint8Array => {
	const groups = new Map<string | number, SessionMidiEvent[]>()
	for (const event of events) {
		const track = event.track ?? event.trackId ?? 0
		let list = groups.get(track)
		if (!list) {
			list = []
			groups.set(track, list)
		}
		list.push(event)
	}
	if (!groups.size) {
		groups.set(0, [])
	}
	const parts: Uint8Array[] = [midiHeader(groups.size + 1, options.ppq), tempoTrack(options)]
	for (const [track, notes] of groups) {
		parts.push(
			encodeMIDITrack(notes, {
				...options,
				name: options.trackNames?.[track] ?? `${options.defaultTrackPrefix ?? "Track"} ${track}`
			})
		)
	}
	const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
	let offset = 0
	for (const part of parts) {
		result.set(part, offset)
		offset += part.length
	}
	return result
}

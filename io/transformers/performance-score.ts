import { CONTROL_CHANGE } from "../../commands/commands"
import type { IAudioCommand } from "../../commands/audio-command-interface"
import {
	clamp,
	isNoteOff,
	isNoteOn,
	noteKey,
	routeKey,
	type Settings
} from "./performance-transformer"

// Adapt the musical ideas in Pajupilli's Director to MIDI events. All parts
// share a time curve, while each part keeps its own phrase and dynamics.
export interface Cue {
	swell: number
	accent: number
	manualWheel: boolean
}

export function phraseCue(beat: number, phase: number, peak: number): Cue {
	const slope = phase <= peak ? phase / peak : (1 - phase) / (1 - peak)
	const strong = Math.abs(beat - Math.round(beat)) < 0.04
	return {
		swell: 0.32 * slope - 0.14,
		accent: (strong ? 0.07 : -0.035) + (slope > 0.95 ? 0.06 : 0),
		manualWheel: false
	}
}

export function timingDelay(phase: number, seconds: number, amount: number) {
	// The curve returns to zero each phrase, without accumulating tempo drift.
	return (Math.sin(Math.PI * phase) ** 2 * Math.min(0.06, seconds * 0.09) * amount) / 100
}

interface Note {
	on: IAudioCommand
	off: IAudioCommand
}

/** Only plan self-contained scores. Open notes belong to the live path. */
export function planScore(
	input: IAudioCommand[],
	beat: number,
	options: Settings,
	cues: WeakMap<IAudioCommand, Cue>
) {
	if (!input.every((event) => Number.isFinite(event.startAt)) || !input.some(isNoteOff)) {
		return
	}
	const events = input.map((event) => ({ ...event })).sort((a, b) => a.startAt - b.startAt)
	const pending = new Map<string, IAudioCommand[]>()
	const parts = new Map<string, Note[]>()
	const wheel = new Set<string>()
	const expression = new Set<string>()
	let origin: number | undefined
	for (const event of events) {
		const route = routeKey(event)
		if (event.type === CONTROL_CHANGE) {
			if (event.number === 1) {
				wheel.add(route)
			}
			if (event.number === 11) {
				expression.add(route)
			}
		} else if (isNoteOn(event)) {
			origin ??= event.startAt
			const key = noteKey(event)
			const queue = pending.get(key) ?? []
			queue.push(event)
			pending.set(key, queue)
		} else if (isNoteOff(event)) {
			const key = noteKey(event)
			const queue = pending.get(key)
			const on = queue?.shift()
			if (!on) {
				return
			}
			if (!queue?.length) {
				pending.delete(key)
			}
			const notes = parts.get(route) ?? []
			notes.push({ on, off: event })
			parts.set(route, notes)
		}
	}
	if (pending.size || origin === undefined) {
		return
	}
	const span = Number(options.phraseBeats) * beat
	for (const [route, notes] of parts) {
		notes.sort((a, b) => a.on.startAt - b.on.startAt)
		const expressive =
			expression.has(route) || new Set(notes.map((n) => n.on.velocity)).size > 2
		const preserve = notes[0].on.channel === 10 || (options.mode === "auto" && expressive)
		for (let first = 0; first < notes.length;) {
			const start = notes[first].on.startAt
			let end = start
			let highest = notes[first].on
			let next = first
			while (next < notes.length) {
				const { on, off } = notes[next]
				if (on.startAt - start >= span || on.startAt - end >= beat) {
					break
				}
				if (on.number > highest.number) {
					highest = on
				}
				end = Math.max(end, off.startAt)
				next++
			}
			const length = Math.max(beat, end - start)
			// A final high note can still be the climax. Its release provides the taper.
			const peak = clamp((highest.startAt - start) / length, 0.25, 0.99)
			for (let i = first; i < next; i++) {
				const { on, off } = notes[i]
				const cue = phraseCue(
					(on.startAt - origin) / beat,
					(on.startAt - start) / length,
					peak
				)
				cue.manualWheel = wheel.has(route)
				if (preserve) {
					cue.swell = cue.accent = 0
				} else {
					// Leave room to breathe at the cadence, less at the crest.
					const cadence = off.startAt === end && on.startAt !== highest.startAt
					if (cadence) {
						cue.accent = Math.min(0, cue.accent)
						cue.swell -= 0.06
					}
					const gap = cadence ? 0.22 : cue.swell > 0.1 ? 0.035 : 0.1
					off.startAt -=
						(Math.min(beat, off.startAt - on.startAt) *
							gap *
							Number(options.articulation)) /
						100
				}
				cues.set(on, cue)
			}
			first = next
		}
	}
	for (const event of events) {
		const elapsed = event.startAt - origin
		if (elapsed > 0) {
			event.startAt += timingDelay((elapsed % span) / span, beat, Number(options.timing))
		}
	}
	for (const notes of parts.values()) {
		for (const { on, off } of notes) {
			on.endAt = off.startAt
		}
	}
	return events.sort((a, b) => a.startAt - b.startAt)
}
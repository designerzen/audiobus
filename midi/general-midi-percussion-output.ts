import { GENERAL_MIDI_PERCUSSION_NOTES } from "../timing/percussion-note-map.ts"
import { midiEchoGuard } from "./midi-echo-guard.ts"
import { getMIDIOutputSettings, type MidiSyncPort } from "./midi-clock-sync.ts"

export { GENERAL_MIDI_PERCUSSION_NOTES }
export const GENERAL_MIDI_PERCUSSION_CHANNEL = 10

export interface GeneralMidiPercussionHit {
	part: string
	open: boolean
}

export interface SendGeneralMidiPercussionOptions {
	open?: boolean
	velocity?: number
	triggerAt?: number
}

export interface PercussionMidiOutput extends MidiSyncPort {
	playNote?(
		note: number,
		options?: { channels?: number; attack?: number; time?: number }
	): void
	stopNote?(
		note: number,
		options?: { channels?: number; release?: number; time?: number }
	): void
}

// Several voices share a note, so the first listed is the one a note plays.
// `clack` is the metronome's voice; channel-10 note 37 means `rimshot`.
const PERCUSSION_PARTS_BY_NOTE = new Map<number, GeneralMidiPercussionHit>([
	[42, { part: "hat", open: false }],
	[46, { part: "hat", open: true }]
])

for (const [part, noteNumber] of Object.entries(GENERAL_MIDI_PERCUSSION_NOTES)) {
	if (part !== "clack" && !PERCUSSION_PARTS_BY_NOTE.has(noteNumber)) {
		PERCUSSION_PARTS_BY_NOTE.set(noteNumber, { part, open: false })
	}
}

/**
 * The drum voice a General MIDI channel-10 percussion note stands for.
 */
export const getGeneralMIDIPercussionHit = (noteNumber: number): GeneralMidiPercussionHit | null =>
	PERCUSSION_PARTS_BY_NOTE.get(noteNumber) ?? null

const clampVelocity = (value: unknown) => Math.min(1, Math.max(0, Number(value) || 0))

const resolvePart = (part: string, options: SendGeneralMidiPercussionOptions): string =>
	part === "hat" ? (options.open ? "hatOpen" : "hatClosed") : part

const LONG_PERCUSSION_VOICES = new Set([
	"triangleOpen",
	"crash",
	"crash2",
	"ride",
	"ride2",
	"rideBell",
	"splash",
	"china",
	"jingleBell",
	"starChime",
	"windChime",
	"whistleLong",
	"surdoOpen"
])

export interface GeneralMidiPercussionTransport {
	now?: () => number
	sendOutput?: (
		output: PercussionMidiOutput,
		method: "playNote" | "stopNote",
		noteNumber: number,
		options: { channels: number; attack?: number; release?: number; time: number },
		source: string
	) => boolean
}

const getMIDITime = (
	audioContext: Pick<BaseAudioContext, "currentTime"> | null | undefined,
	triggerAt?: number,
	nowFn: () => number = () => performance.now()
): number => {
	const now = nowFn()
	const delay =
		typeof triggerAt === "number" && Number.isFinite(triggerAt) && audioContext
			? Math.max(0, triggerAt - audioContext.currentTime) * 1000
			: 0
	return now + delay
}

/**
 * Send a percussion hit on General MIDI channel 10 with voice-appropriate gate duration.
 */
export const sendGeneralMIDIPercussion = (
	part: string,
	options: SendGeneralMidiPercussionOptions = {},
	audioContext?: Pick<BaseAudioContext, "currentTime"> | null,
	outputs: readonly PercussionMidiOutput[] = [],
	transport?: GeneralMidiPercussionTransport
): number => {
	const resolvedPart = resolvePart(part, options)
	const noteNumber = GENERAL_MIDI_PERCUSSION_NOTES[resolvedPart]
	if (!Number.isInteger(noteNumber)) {
		return 0
	}

	const time = getMIDITime(audioContext, options.triggerAt, transport?.now)
	const duration = LONG_PERCUSSION_VOICES.has(resolvedPart)
		? 650
		: resolvedPart === "hatOpen"
			? 220
			: 60
	const attack = clampVelocity(options.velocity ?? 1)
	const velocityByte = Math.max(1, Math.min(127, Math.round(attack * 127)))
	const statusOn = 0x90 | (GENERAL_MIDI_PERCUSSION_CHANNEL - 1)
	const statusOff = 0x80 | (GENERAL_MIDI_PERCUSSION_CHANNEL - 1)
	const source = `general-midi-percussion-${resolvedPart}`
	let sent = 0

	for (const output of outputs) {
		if (!output || !getMIDIOutputSettings(output).percussion) {
			continue
		}
		if (transport?.sendOutput) {
			const noteOnOptions = {
				channels: GENERAL_MIDI_PERCUSSION_CHANNEL,
				attack,
				time
			}
			if (transport.sendOutput(output, "playNote", noteNumber, noteOnOptions, source)) {
				transport.sendOutput(
					output,
					"stopNote",
					noteNumber,
					{
						channels: GENERAL_MIDI_PERCUSSION_CHANNEL,
						release: 0,
						time: time + duration
					},
					source
				)
				sent++
			}
			continue
		}
		const devices = [output.id, output.name].filter(Boolean)
		if (!midiEchoGuard.allowOutput(devices, [statusOn, noteNumber, velocityByte])) {
			continue
		}
		if (typeof output.playNote === "function") {
			output.playNote(noteNumber, {
				channels: GENERAL_MIDI_PERCUSSION_CHANNEL,
				attack,
				time
			})
			output.stopNote?.(noteNumber, {
				channels: GENERAL_MIDI_PERCUSSION_CHANNEL,
				release: 0,
				time: time + duration
			})
			sent++
		} else if (typeof output.send === "function") {
			output.send([statusOn, noteNumber, velocityByte], time)
			output.send([statusOff, noteNumber, 0], time + duration)
			sent++
		}
	}

	return sent
}

import { isSameMIDIRoute } from "./midi-routing.ts"
import type { MIDIRouteOutputLike } from "./midi-routing.ts"

export interface MIDIEyebrowPersonLike {
	options?: { pitchBend?: boolean }
	data?: { eyebrowExtents?: number }
}

export interface MIDIEyebrowOutputLike extends MIDIRouteOutputLike {
	sendPitchBend?(value: number, options?: Record<string, unknown>): void
	sendControlChange?(controller: number, value: number, options?: Record<string, unknown>): void
}

export interface MIDIEyebrowSettings {
	mode?: "cc" | "pitchbend"
	cc?: number
	sendPitchBend?: (
		output: MIDIEyebrowOutputLike,
		value: number,
		options: { channels?: number | number[] },
		source: string
	) => void
	sendControlChange?: (
		output: MIDIEyebrowOutputLike,
		controller: number,
		value: number,
		options: { channels?: number | number[] },
		source: string
	) => void
}

interface ExpressionState {
	mode: "cc" | "pitchbend"
	controller: number
	value: number
	outputs: MIDIEyebrowOutputLike[]
	options: { channels?: number | number[] }
	sendPitchBend: NonNullable<MIDIEyebrowSettings["sendPitchBend"]>
}

const defaultSendPitchBend: NonNullable<MIDIEyebrowSettings["sendPitchBend"]> = (
	output,
	value,
	options
) => {
	output.sendPitchBend?.(value, options)
}

const defaultSendControlChange: NonNullable<MIDIEyebrowSettings["sendControlChange"]> = (
	output,
	controller,
	value,
	options
) => {
	output.sendControlChange?.(controller, value, options)
}

const expressions = new WeakMap<MIDIEyebrowPersonLike, ExpressionState>()

export const stopMIDIEyebrowsForPerson = (person: MIDIEyebrowPersonLike): void => {
	const previous = expressions.get(person)
	if (previous?.mode === "pitchbend" && previous.value !== 0) {
		for (const output of previous.outputs) {
			previous.sendPitchBend(output, 0, previous.options, "eyebrows-reset")
		}
	}
	expressions.delete(person)
}

export const updateMIDIEyebrowsForPerson = (
	person: MIDIEyebrowPersonLike,
	outputs: readonly MIDIEyebrowOutputLike[],
	options: { channels?: number | number[] },
	settings: MIDIEyebrowSettings = {}
): void => {
	const mode = settings.mode === "pitchbend" ? "pitchbend" : "cc"
	const controller =
		Number.isInteger(settings.cc) && settings.cc! >= 0 && settings.cc! < 120
			? settings.cc!
			: 74
	const sendPitchBend = settings.sendPitchBend ?? defaultSendPitchBend
	const sendControlChange = settings.sendControlChange ?? defaultSendControlChange
	const previous = expressions.get(person)
	const sameRoute = Boolean(
		previous &&
			previous.mode === mode &&
			previous.controller === controller &&
			isSameMIDIRoute(previous, outputs, options)
	)
	if (!person.options?.pitchBend || !sameRoute) {
		stopMIDIEyebrowsForPerson(person)
	}
	if (!person.options?.pitchBend || !outputs.length) {
		return
	}

	const extent = person.data?.eyebrowExtents
	if (typeof extent !== "number" || !Number.isFinite(extent)) {
		return
	}
	const bend = Math.max(-1, Math.min(1, extent - 1))
	const value =
		mode === "cc" ? Math.round(((bend + 1) * 127) / 2) : Math.round(bend * 8191) / 8191
	if (sameRoute && previous!.value === value) {
		return
	}

	for (const output of outputs) {
		if (mode === "pitchbend") {
			sendPitchBend(output, value, options, "eyebrows")
		} else if (output.sendControlChange) {
			sendControlChange(output, controller, value, options, "eyebrows")
		}
	}

	expressions.set(person, {
		mode,
		controller,
		value,
		outputs: [...outputs],
		options: { ...options },
		sendPitchBend
	})
}

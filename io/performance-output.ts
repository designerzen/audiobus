export interface PerformanceOutputInstrument {
	noteOn(note: number, velocity?: number, voiceIndex?: number): unknown
	noteOff(note: number, velocity?: number, voiceIndex?: number): unknown
	allNotesOff(): unknown
	chordOn(notes: unknown[], velocity?: number): unknown
	chordOff(notes: unknown[], velocity?: number): unknown
	chordRetrigger?(notes: unknown[], velocity?: number): unknown
	retrigger?(note: number, velocity?: number, voiceIndex?: number): unknown
}

export interface PerformanceOutputEvent {
	type: string
	note?: number
	notes?: unknown[]
	velocity?: number
	voiceIndex?: number
	previous?: boolean
}

export const applyPerformanceEvents = (
	instrument: PerformanceOutputInstrument,
	events: readonly PerformanceOutputEvent[],
	playAudio = true
): void => {
	for (const event of events) {
		// Preserve release of a previous monophonic note even when playback is disabled.
		if (!playAudio && !event.previous) {
			continue
		}
		switch (event.type) {
			case "noteOn":
				if (Number.isInteger(event.voiceIndex)) {
					instrument.noteOn(event.note!, event.velocity, event.voiceIndex)
				} else {
					instrument.noteOn(event.note!, event.velocity)
				}
				break
			case "noteOff":
				if (Number.isInteger(event.voiceIndex)) {
					instrument.noteOff(event.note!, event.velocity, event.voiceIndex)
				} else {
					instrument.noteOff(event.note!, event.velocity)
				}
				break
			case "allNotesOff":
				instrument.allNotesOff()
				break
			case "chordOn":
				instrument.chordOn(event.notes ?? [], event.velocity)
				break
			case "chordOff":
				instrument.chordOff(event.notes ?? [], event.velocity)
				break
			case "chordRetrigger":
				(instrument.chordRetrigger ?? instrument.chordOn).call(
					instrument,
					event.notes ?? [],
					event.velocity
				)
				break
			case "retrigger":
				if (Number.isInteger(event.voiceIndex)) {
					;(instrument.retrigger ?? instrument.noteOn).call(
						instrument,
						event.note!,
						event.velocity,
						event.voiceIndex
					)
				} else {
					;(instrument.retrigger ?? instrument.noteOn).call(
						instrument,
						event.note!,
						event.velocity
					)
				}
				break
		}
	}
}

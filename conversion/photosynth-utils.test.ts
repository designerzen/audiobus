import { describe, it, expect } from "vitest"
import {
	ZERO,
	faderToGain,
	gainToFader,
	pitchBendToRatio,
	PITCH_BEND_SEMITONES
} from "./index.ts"
import { readAudioGlitches, createAudioGlitchMonitor } from "../io/audio-glitches.ts"
import { resolveAudioLatencyHint, AUDIO_LATENCY_STABLE_SECONDS } from "../io/audio-latency.ts"
import { sanitiseSpeechText, selectSpeechVoice } from "../io/speech-announcer.ts"
import {
	getNotationLayout,
	getClefNameForNotes,
	getNotationBounds
} from "../visualisation/notation-overlay.ts"
import {
	MIDI_NOTE_NUMBER_MAP,
	lookupMIDINoteNumberByName,
	getChordsForNoteNumberInMode,
	getChordVoicingForNoteNumber,
	SCALE_NAMES,
	createScaleModeIntervalsFormula
} from "../tuning/index.ts"
import { isReverbImpulseFile, getReverbSpace, SYNTHETIC_SPACE } from "../effects/reverb-spaces.ts"

describe("PhotoSYNTH core utility parity", () => {
	it("preserves exact 0 and 1 endpoints on the 60 dB audio fader curve", () => {
		expect(ZERO).toBeCloseTo(0.0000001, 10)
		expect(faderToGain(0)).toBe(0)
		expect(faderToGain(1)).toBe(1)
		expect(faderToGain(-1)).toBe(0)
		expect(faderToGain(2)).toBe(1)
		const mid = faderToGain(0.5)
		expect(mid).toBeGreaterThan(0.02)
		expect(mid).toBeLessThan(0.04)
		expect(gainToFader(mid)).toBeCloseTo(0.5, 6)
	})

	it("computes pitch bend ratios clamped to [-1, 1]", () => {
		expect(PITCH_BEND_SEMITONES).toBe(2)
		expect(pitchBendToRatio(0)).toBe(1)
		expect(pitchBendToRatio(1)).toBeCloseTo(2 ** (2 / 12), 8)
		expect(pitchBendToRatio(-1)).toBeCloseTo(2 ** (-2 / 12), 8)
		expect(pitchBendToRatio(5)).toBeCloseTo(pitchBendToRatio(1), 8)
	})

	it("resolves audio latency hints cleanly", () => {
		expect(resolveAudioLatencyHint("interactive")).toBe("interactive")
		expect(resolveAudioLatencyHint("stable")).toBe(AUDIO_LATENCY_STABLE_SECONDS)
		expect(resolveAudioLatencyHint("0.04")).toBe(0.04)
		expect(resolveAudioLatencyHint("0.0001")).toBe(0.005)
		expect(resolveAudioLatencyHint("2")).toBe(0.5)
		expect(resolveAudioLatencyHint("unknown")).toBe("playback")
	})

	it("monitors AudioContext underruns and quiet period", () => {
		let clock = 1000
		const fakeContext = {
			playbackStats: { underrunEvents: 2, underrunDuration: 0.05 }
		} as unknown as AudioContext
		expect(readAudioGlitches(fakeContext)).toEqual({ events: 2, durationMs: 50 })
		const monitor = createAudioGlitchMonitor(fakeContext, {
			now: () => clock,
			quietPeriod: 5000
		})
		expect(monitor.supported).toBe(true)
		expect(monitor.strained).toBe(false)
		;(fakeContext as any).playbackStats.underrunEvents = 4
		expect(monitor.update()).toBe(true)
		expect(monitor.underruns).toBe(2)
		clock += 5001
		expect(monitor.strained).toBe(false)
	})

	it("sanitises speech text and matches locale voices", () => {
		expect(sanitiseSpeechText("<b>Hello</b> 🎹 :D world!")).toBe("Hello world!")
		const voices = [
			{ lang: "en-US", name: "US", default: true },
			{ lang: "en-GB", name: "Daniel", default: false }
		] as SpeechSynthesisVoice[]
		expect(selectSpeechVoice(voices, "en-GB", "Daniel")?.name).toBe("Daniel")
		expect(selectSpeechVoice(voices, "en-AU")?.lang).toBe("en-US")
	})

	it("lays out treble/alto/bass clefs and bounds for stateless notation overlay", () => {
		expect(getClefNameForNotes([40, 44, 47])).toBe("bass")
		expect(getClefNameForNotes([56, 60])).toBe("alto")
		expect(getClefNameForNotes([60, 64, 67])).toBe("treble")
		const layout = getNotationLayout([60, 61, 64])
		expect(layout.clef).toBe("alto")
		expect(layout.notes.map((n) => n.sharp)).toEqual([false, true, false])
		const bounds = getNotationBounds(100, 100, [60, 64, 67], 4, 32)
		expect(bounds.width).toBeGreaterThan(0)
		expect(bounds.height).toBeGreaterThan(0)
	})

	it("provides tuning note tables, multilingual scales, and memoized chord tables", () => {
		expect(MIDI_NOTE_NUMBER_MAP[69].frequency).toBeCloseTo(440, 4)
		expect(lookupMIDINoteNumberByName("C4")).toBe(60)
		expect(lookupMIDINoteNumberByName("F♯4")).toBe(66)
		expect(SCALE_NAMES.french[0]).toBe("Do")
		expect(createScaleModeIntervalsFormula([0, 2, 4, 5, 7, 9, 11], "mixolydian")).toEqual([
			0, 2, 4, 5, 7, 9, 10
		])
		const chord = getChordsForNoteNumberInMode(60, "major", "ionian")
		expect(chord?.map((n) => n.noteNumber)).toEqual([60, 64, 67])
		expect(getChordVoicingForNoteNumber(60, "radiantMajor11").map((n) => n.noteNumber)).toEqual([
			60, 64, 67, 71, 74, 78
		])
	})

	it("filters reverb impulse files and resolves spaces", () => {
		expect(isReverbImpulseFile("Voxengo/small_drum_room.wav")).toBe(true)
		expect(isReverbImpulseFile("Voxengo/direct_cabinet_1.wav")).toBe(false)
		expect(getReverbSpace(SYNTHETIC_SPACE).id).toBe(SYNTHETIC_SPACE)
		expect(getReverbSpace("salon").file).toContain("salon")
	})
})

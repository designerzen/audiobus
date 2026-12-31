import { describe, it, expect } from "vitest"
import {
	createDrumArranger,
	createDrumStepScheduler,
	getBeatPulseFrom,
	getJoiningPulse,
	getPulseTime,
	hasLostPulseGrid,
	getBeatTriggerTime,
	selectMouthRepeatRate,
	isPersonNoteRepeatDue,
	isPersonNoteRepeatDueAt,
	markPersonNoteRepeatedAt
} from "./index.ts"
import {
	getPhotoSynthPercussionPreset,
	resolvePhotoSynthKitPresetId,
	getPercussionSoundAggression,
	PHOTOSYNTH_SOUND_PRESETS
} from "../instruments/percussion/photosynth-presets.ts"
import { getPerformanceDrumStereoPan } from "../instruments/percussion/percussion-stereo.ts"

describe("Timing, pulse-grid, and percussion parity", () => {
	it("advances DrumArranger and restarts cleanly back to step -1", () => {
		const arranger = createDrumArranger({ bpm: 120, seed: "test" })
		arranger.next({ bpm: 120, triggerAt: 1 })
		arranger.next({ bpm: 120, triggerAt: 1.125 })
		expect(arranger.getStep()).toBe(1)
		arranger.restart()
		expect(arranger.getStep()).toBe(-1)
		arranger.next({ bpm: 120, triggerAt: 2 })
		expect(arranger.getStep()).toBe(0)
	})

	it("schedules drum steps on both free-running and external pulse-grid modes", () => {
		const arranger = createDrumArranger({ bpm: 120, seed: "grid" })
		const scheduler = createDrumStepScheduler()
		const grid = { pulse: 0, pulseDuration: 0.5 / 24, pulsesPerBeat: 24 }
		expect(getBeatPulseFrom(grid, 0)).toBe(0)
		expect(getPulseTime(grid, 1, 24)).toBeCloseTo(1.5, 6)
		expect(getJoiningPulse(grid, 1, 1.25)).toBe(24)
		expect(hasLostPulseGrid(grid, 100, 6)).toBe(true)

		scheduler.reset(0)
		const times = scheduler.advance({
			arranger,
			tickAt: 1,
			bpm: 120,
			now: 0.99,
			lookahead: 0.25,
			grid
		})
		expect(times.length).toBeGreaterThanOrEqual(2)
		expect(times[0]).toBeCloseTo(1, 3)
	})

	it("computes beat trigger time with lookahead caching and past-time safety guard", () => {
		const clock = { startTime: 10, timePerBar: 100 }
		const t1 = getBeatTriggerTime({ currentTime: 1 }, clock, 1.05)
		expect(t1).toBeCloseTo(1.15, 6)
		const past = getBeatTriggerTime({ currentTime: 2 }, clock, 0.5)
		expect(past).toBeCloseTo(2.005, 6)
	})

	it("selects mouth repeat rates with hysteresis and checks quantised/free-running repeats", () => {
		expect(selectMouthRepeatRate(1, 4, 0, undefined)).toBe(1)
		expect(selectMouthRepeatRate(1, 4, 1, undefined)).toBe(4)
		// Hysteresis holds previous rate near boundary
		expect(selectMouthRepeatRate(1, 4, 0.2, 1)).toBe(1)

		const person = {
			options: { autoRepeat: true, repetitionRate: 2 },
			singing: true,
			noteVelocity: 0.8,
			lastNoteRepeatedTick: -1,
			lastNoteRepeatedAt: undefined as number | undefined
		}
		expect(isPersonNoteRepeatDue(person, 0, 24, 20)).toBe(true)
		expect(isPersonNoteRepeatDue(person, 1, 24, 20)).toBe(false)
		expect(isPersonNoteRepeatDue(person, 12, 24, 20)).toBe(true)

		expect(isPersonNoteRepeatDueAt(person, 1000, 24, 20)).toBe(true)
		markPersonNoteRepeatedAt(person, 1000, 24, 20)
		expect(isPersonNoteRepeatDueAt(person, 1100, 24, 20)).toBe(false)
		expect(isPersonNoteRepeatDueAt(person, 1250, 24, 20)).toBe(true)
	})

	it("resolves PhotoSYNTH percussion presets and computes stereo movement", () => {
		const warehouse = getPhotoSynthPercussionPreset("warehouse-909")
		expect(warehouse?.kitPresetId).toBe("909")
		expect(getPhotoSynthPercussionPreset("Roland TR-808")?.kitPresetId).toBe("808")
		expect(getPhotoSynthPercussionPreset("resonator-circuit")?.group).toBe(
			"Circuit & Materials"
		)
		expect(resolvePhotoSynthKitPresetId("nonexistent")).toBe("default")
		expect(PHOTOSYNTH_SOUND_PRESETS.length).toBeGreaterThan(50)
		expect(getPercussionSoundAggression(getPhotoSynthPercussionPreset("industrial-core"))).toBeGreaterThan(
			getPercussionSoundAggression(getPhotoSynthPercussionPreset("lunar-drift"))
		)
		expect(getPerformanceDrumStereoPan(0.5, true)).toEqual({ snare: 0.5, tom: -0.5 })
		expect(getPerformanceDrumStereoPan(0.5, false)).toEqual({ snare: 0, tom: 0 })
	})
})

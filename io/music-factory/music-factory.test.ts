import { describe, it, expect } from "vitest"
import {
	MUSIC_FACTORY_PROFILES,
	getMusicFactoryProfile,
	musicFactoryGenreForPreset,
	combineFactoryPlayers,
	composeFactoryBar,
	createMusicFactory
} from "./index.ts"

describe("Music Factory generative composition engine", () => {
	it("ships all 12 genre profiles and maps preset names to genres", () => {
		expect(MUSIC_FACTORY_PROFILES).toHaveLength(12)
		expect(getMusicFactoryProfile("jazz").swing).toBe(0.18)
		expect(getMusicFactoryProfile("cyclic").steps).toBe(14)
		expect(musicFactoryGenreForPreset({ style: "bossa-nova" })).toBe("jazz")
		expect(musicFactoryGenreForPreset({ id: "jungle-break" })).toBe("drum-and-bass")
		expect(musicFactoryGenreForPreset({ id: "unknown" })).toBe("synth-pop")
	})

	it("composes deterministic bass, harmony, and lead events from live player pitches", () => {
		const profile = getMusicFactoryProfile("synth-pop")
		const ensemble = combineFactoryPlayers([
			{ id: 0, energy: 0.7, brightness: 0.6, tension: 0.2, mouthOpen: true, mouth: 0.7, note: 64 }
		])
		const bar = composeFactoryBar({ profile, bar: 0, root: 0, ensemble })
		expect(bar.section).toBe("statement")
		expect(bar.events.some((e) => e.role === "lead" && e.pitch === 64)).toBe(true)
		expect(bar.events.some((e) => e.role === "bass")).toBe(true)
		expect(bar.events.some((e) => e.role === "harmony")).toBe(true)
	})

	it("observes performers, advances steps with section-aware drummer, and finishes cleanly", () => {
		const played: unknown[] = []
		let clockMs = 1000
		const factory = createMusicFactory({
			player: {
				express: () => {},
				play: (event) => {
					played.push(event)
					return true
				},
				releasePerson: () => {},
				stop: () => {},
				destroy: () => {}
			},
			now: () => clockMs
		})
		factory.configure({
			musicFactory: true,
			musicFactoryGenre: "house",
			musicFactorySeed: "test",
			players: 1,
			bpm: 120
		})
		factory.observe(0, { time: 1, mouthRatio: 0.5, isMouthOpen: true, roll: 0, pitch: 0.2, yaw: 0 }, clockMs)
		factory.tick({ at: 1, bpm: 120, audioNow: 1, lookahead: 0.1 })
		expect(played.length).toBeGreaterThan(0)
		expect(factory.percussion).toBe(true)
		expect(factory.drumArranger).not.toBeNull()
		const drumStep = factory.drumArranger!.next({ bpm: 120, triggerAt: 1 })
		expect(typeof drumStep.kick).toBe("number")
		factory.destroy()
	})
})

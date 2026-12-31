import { describe, it, expect, vi } from "vitest"
import { createVoiceSynthDef } from "../super-collider/synthdef.ts"
import {
	VOICE_ENGINE_PROGRAM_TRIM_DB,
	voiceEngineGain,
	voiceProgramGain,
	getYoshimiPatches,
	yoshimiVolume,
	normaliseEngineSettings,
	readEngineSettings,
	VoiceEngineHost
} from "./index.ts"
import { ChordPerformer, STRUM_PLAY_MODE } from "../../io/chord-performer.ts"
import { createSampleBankPlayer } from "../sample-bank-player.ts"
import {
	backingHarmony,
	createBackingSeed,
	constrainBacking,
	createBackingMelody
} from "../../io/backing-melody.ts"
import { ZZFX } from "../../synthesis/zzfx.ts"
import { getAllWaveTables, getRandomWaveTableName } from "../oscillators/wave-tables.ts"

describe("Voice engines, ChordPerformer strum, SampleBankPlayer & BackingMelody parity", () => {
	it("compiles valid SCgf v2 binary SynthDefs for basic waveforms and 6-op FM patches", () => {
		const sine = createVoiceSynthDef("test-sine", "sine")
		expect(String.fromCharCode(...sine.slice(0, 4))).toBe("SCgf")
		expect(sine[7]).toBe(2) // version 2

		const fm = createVoiceSynthDef("photosynth-gm-0", {
			operators: Array.from({ length: 6 }, (_, i) => ({
				ratio: i + 1,
				gain: 0.4,
				envelope: { attack: 0.01, decay: 0.2, sustain: 0.5, release: 0.3 }
			})),
			noise: {
				low: 400,
				high: 6000,
				gain: 0.1,
				envelope: { attack: 0.005, decay: 0.05, sustain: 0, release: 0.05 }
			}
		})
		expect(String.fromCharCode(...fm.slice(0, 4))).toBe("SCgf")
		expect(fm.length).toBeGreaterThan(sine.length)
	})

	it("calibrates 128 GM program gains, Yoshimi patches/volume, and engine settings", () => {
		expect(VOICE_ENGINE_PROGRAM_TRIM_DB.native).toHaveLength(128)
		expect(VOICE_ENGINE_PROGRAM_TRIM_DB.supersonic).toHaveLength(128)
		expect(VOICE_ENGINE_PROGRAM_TRIM_DB.yoshimi).toHaveLength(128)
		expect(voiceProgramGain("native", 0)).toBeGreaterThan(1)
		expect(voiceEngineGain("yoshimi", { outputGainDb: 0 })).toBeGreaterThan(3)
		expect(yoshimiVolume(1)).toBe(127)
		expect(yoshimiVolume(0)).toBe(0)
		expect(yoshimiVolume(0.2)).toBeGreaterThan(75)

		const patches = getYoshimiPatches(
			[{ name: "SynthPiano", instruments: ["0002-Bright_Grand.xiz", "0001-Soft_Pad.xiz"] }],
			0
		)
		expect(patches[0].filename).toBe("0002-Bright_Grand.xiz")

		const read = readEngineSettings({ yoshimi: { outputGainDb: 6 } })
		expect(read.yoshimi.outputGainDb).toBe(0)
		expect(normaliseEngineSettings("fm", { pitchBendRange: 12 }).pitchBendRange).toBe(12)
	})

	it("hot-swaps engines with VoiceEngineHost and rolls back cleanly on init failure", async () => {
		const fakeContext = { currentTime: NaN, state: "running" } as unknown as AudioContext
		const attached: string[] = []
		const host = new VoiceEngineHost(fakeContext, {
			engine: "native",
			createBackend: async (engine) => {
				if (engine === "yoshimi") {
					throw new Error("WASM unavailable")
				}
				return {
					attach: async () => {
						attached.push(engine)
					},
					detach: async () => {},
					destroy: async () => {}
				}
			}
		})
		const handle = {
			volume: 0.8,
			program: 0,
			rememberPatch: vi.fn(),
			restorePatch: vi.fn(),
			allSoundOff: vi.fn()
		}
		await host.add(handle)
		expect(attached).toEqual(["native"])
		await expect(host.select("yoshimi")).rejects.toThrow("WASM unavailable")
		expect(host.engine).toBe("native")
		expect(attached).toEqual(["native", "native"])
		await host.destroy()
	})

	it("strums chords with alternating downstroke/upstroke and 0.88 upstroke velocity scaling", () => {
		const struck: Array<{ note: number; velocity: number }> = []
		const scheduled: Array<() => void> = []
		const performer = new ChordPerformer(
			{
				noteOn: (note, velocity) => struck.push({ note, velocity }),
				noteOff: () => {},
				allNotesOff: () => {}
			},
			{
				performanceMode: STRUM_PLAY_MODE,
				strumSpreadMs: 20,
				timers: {
					setTimer: (cb) => {
						scheduled.push(cb)
						return scheduled.length
					},
					clearTimer: () => {}
				}
			}
		)

		const down = performer.chordOn([67, 60, 64], 1)
		expect(down).toEqual([60, 64, 67])
		expect(struck[0]).toEqual({ note: 60, velocity: 127 })
		scheduled.forEach((cb) => cb())
		expect(struck.map((s) => s.note)).toEqual([60, 64, 67])

		struck.length = 0
		scheduled.length = 0
		const up = performer.chordRetrigger([67, 60, 64], 1)
		expect(up).toEqual([67, 64, 60])
		expect(struck[0].velocity).toBe(Math.round(0.88 * 127))
	})

	it("triggers cached sample banks with interrupt and bank cycling", async () => {
		const stopped: number[] = []
		let nextSourceId = 0
		const player = createSampleBankPlayer({
			banks: [
				{ id: "a", label: "Bank A", samples: [{ src: "a.mp3", interrupt: "self" }] },
				{ id: "b", label: "Bank B", samples: [{ src: "b.mp3", stopOnRelease: true }] }
			],
			getContext: () => ({}) as BaseAudioContext,
			getDestination: () => ({}) as AudioNode,
			load: async () => ({ duration: 1 }) as AudioBuffer,
			play: () => {
				const id = ++nextSourceId
				return { stop: () => stopped.push(id) } as unknown as AudioBufferSourceNode
			}
		})

		await player.trigger(0)
		await player.trigger(0)
		expect(stopped).toEqual([1])
		expect(player.nextBank().id).toBe("b")
		expect(stopped).toEqual([1, 2])
		await player.trigger(0)
		expect(player.release(0)).toBe(true)
		expect(stopped).toEqual([1, 2, 3])
	})

	it("quantises, constrains, and runs bar-aligned AI backing melody with silence timeout", async () => {
		const harmony = backingHarmony({ key: "A", keyScale: "NATURAL_MINOR_SCALE" })
		expect(harmony.chord).toBe("Am")
		const seed = createBackingSeed([{ pitch: 33, start: 1000, end: 1250 }], 2000, 120)
		expect(seed.notes[0].pitch).toBe(57) // folded into [48..83]
		const constrained = constrainBacking(
			{ notes: [{ pitch: 61, quantizedStartStep: 0, quantizedEndStep: 4 }] },
			harmony.pitches
		)
		expect(harmony.pitches).toContain(constrained[0].pitch % 12)

		let listener: ((event: any) => void) | null = null
		const played: unknown[] = []
		let clockMs = 1000
		const backing = createBackingMelody({
			loadModel: () => ({
				initialize: async () => {},
				generate: async () => ({
					notes: [{ pitch: 60, quantizedStartStep: 0, quantizedEndStep: 4 }]
				}),
				destroy: () => {}
			}),
			player: {
				setVolume: () => {},
				play: (notes) => played.push(notes),
				stop: () => {},
				destroy: () => {}
			},
			subscribe: (cb) => {
				listener = cb
				return () => {
					listener = null
				}
			},
			acceptsInput: () => true,
			now: () => clockMs
		})
		backing.configure({ backingMelody: true, key: "C", keyScale: "MAJOR_SCALE", bpm: 120 })
		await new Promise((resolve) => setTimeout(resolve, 0))
		listener?.({ type: "noteOn", note: 60, velocity: 100, performanceTime: 900 })
		listener?.({ type: "noteOff", note: 60, velocity: 0, performanceTime: 1000 })
		backing.tick({ isBar: true, at: 1, bpm: 120 })
		await new Promise((resolve) => setTimeout(resolve, 0))
		clockMs = 3000
		backing.tick({ isBar: true, at: 3, bpm: 120 })
		expect(played).toHaveLength(1)
		backing.destroy()
	})

	it("builds ZZFX samples lazily and returns wave tables synchronously", () => {
		const samples = ZZFX.buildSamples(1, 0, 440, 0.01, 0.02, 0.05)
		expect(samples.length).toBeGreaterThan(1000)
		expect(getAllWaveTables()).toContain("sine")
		expect(typeof getRandomWaveTableName()).toBe("string")
	})
})

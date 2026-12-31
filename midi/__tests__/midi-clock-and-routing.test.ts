import { describe, it, expect, beforeEach } from "vitest"
import {
	createMIDIPulseTracker,
	createMIDIClockEchoDetector,
	handleIncomingMIDIClock,
	handleIncomingMIDITransport,
	sendMIDIClockToOutputs,
	sendMIDIPulsesToOutputs,
	queueMIDIStart,
	resetMIDIClockSync,
	isFollowingMIDIClock,
	setMIDISyncSettings,
	getGeneralMIDIPercussionHit,
	sendGeneralMIDIPercussion,
	getDefaultMIDIDeviceMode,
	INTEGRATION_MONITOR,
	INTEGRATION_NOTES,
	getPersonMIDIChannel,
	isSameMIDIRoute,
	resolvePerformerMIDIVelocity,
	ROLI_PIANO_PORT_NAME,
	MidiEchoGuard,
	isSameMIDIHardware
} from "../index.ts"
import {
	describeMidiControlMessage,
	groupMidiPortsByDevice
} from "../../hardware/midi-devices/device-profiles.ts"

describe("MIDI clock sync, echo guard, channel-10 percussion & routing parity", () => {
	beforeEach(() => {
		resetMIDIClockSync()
		setMIDISyncSettings(
			{ clockReceive: "auto", transportReceive: true, clockSend: false, transportSend: false },
			{ save: false }
		)
	})

	it("tracks MIDI clock BPM accurately and detects tempo jumps", () => {
		const tracker = createMIDIPulseTracker()
		// 120 BPM = 500ms per beat = 20.8333ms per pulse
		const period120 = 60000 / (120 * 24)
		let t = 1000
		for (let i = 0; i < 12; i++) {
			tracker.track(t)
			t += period120
		}
		expect(tracker.isSettled).toBe(true)
		expect(tracker.isSteady).toBe(true)
		expect(tracker.bpm).toBeCloseTo(120, 1)

		// Jump to 140 BPM
		const period140 = 60000 / (140 * 24)
		for (let i = 0; i < 16; i++) {
			t += period140
			tracker.track(t)
		}
		expect(tracker.bpm).toBeCloseTo(140, 1)
	})

	it("distinguishes returning clock echoes from independent clocks", () => {
		const detector = createMIDIClockEchoDetector()
		const port = { name: "Loopback" }
		// Not sending -> never an echo
		expect(detector.isEcho(port, 1000)).toBe(false)
		// Sending at 120 BPM while identical pulses bounce back 5ms later -> echo
		let t = 2000
		for (let i = 0; i < 30; i++) {
			detector.recordSent(t)
			expect(detector.isEcho(port, t + 5)).toBe(true)
			t += 20
		}
	})

	it("locks external clock, triggers transport rewind on Start, and queues beat-aligned Start", () => {
		const clock = {
			BPM: 100,
			totalDivisions: 24,
			divisionsElapsed: 5,
			totalBarsElapsed: 2,
			audioTimeSeconds: 1,
			bypassed: false,
			triggers: 0,
			bypass(v: boolean) {
				this.bypassed = v
			},
			externalTrigger() {
				this.triggers++
			}
		}
		const input = { id: "in-1", name: "Clock Box", manufacturer: "Acme" }
		const period = 60000 / (128 * 24)
		let t = performance.now()
		let rewound = 0
		expect(
			handleIncomingMIDITransport("start", input, {
				clock,
				timestamp: t,
				onTransportRewind: () => rewound++
			})
		).toBe(true)
		expect(rewound).toBe(1)

		for (let i = 0; i < 10; i++) {
			handleIncomingMIDIClock(input, clock, { now: t, timestamp: t })
			t += period
		}
		expect(isFollowingMIDIClock()).toBe(true)
		expect(clock.bypassed).toBe(true)
		expect(clock.BPM).toBeCloseTo(128, 1)

		// Queue outgoing Start aligned to next beat
		resetMIDIClockSync()
		setMIDISyncSettings({ clockSend: true, transportSend: true }, { save: false })
		const sent: string[] = []
		const output = {
			id: "out-1",
			name: "Synth",
			sendClock: () => sent.push("clock"),
			sendStart: () => sent.push("start")
		}
		expect(queueMIDIStart(10)).toBe(24)
		sendMIDIPulsesToOutputs([output], { pulse: 23, pulseMs: 20, sendClock: true })
		expect(sent).toContain("start")
		expect(sent).toContain("clock")
		expect(sendMIDIClockToOutputs([output])).toBe(1)
	})

	it("blocks held notes past 150ms echo window and pairs Windows IN/OUT hardware names", () => {
		let clock = 0
		const guard = new MidiEchoGuard()
		guard.now = () => clock
		guard.recordInputNote(["2- MPK mini 3 IN"], 60, true, true)
		clock = 500 // well past 150ms TTL, still held!
		expect(guard.allowOutput(["MPK mini 3 OUT"], [0x90, 60, 100])).toBe(false)
		expect(guard.combOutputNotes(["MPK mini 3 OUT"], [60, 64, 67])).toEqual([64, 67])
		// Release note: still guarded for 250ms, then allowed
		guard.recordInputNote(["2- MPK mini 3 IN"], 60, false, true)
		clock = 650
		expect(guard.isNoteHeldByInput(["MPK mini 3 OUT"], 60)).toBe(true)
		clock = 800
		expect(guard.isNoteHeldByInput(["MPK mini 3 OUT"], 60)).toBe(false)

		expect(
			isSameMIDIHardware(
				{ name: "2- MPK mini 3 IN", manufacturer: "Akai" },
				{ name: "MPK mini 3 OUT", manufacturer: "Akai" }
			)
		).toBe(true)
	})

	it("maps GM channel-10 percussion hits and sends guarded percussion output", () => {
		expect(getGeneralMIDIPercussionHit(36)).toEqual({ part: "kick", open: false })
		expect(getGeneralMIDIPercussionHit(37)).toEqual({ part: "rimshot", open: false })
		expect(getGeneralMIDIPercussionHit(42)).toEqual({ part: "hat", open: false })
		expect(getGeneralMIDIPercussionHit(46)).toEqual({ part: "hat", open: true })

		const played: Array<{ note: number; channel?: number }> = []
		const sent = sendGeneralMIDIPercussion(
			"snare",
			{ velocity: 0.8 },
			{ currentTime: 1 },
			[
				{
					id: "drums-out",
					name: "Drum Machine",
					playNote: (note, opts) => played.push({ note, channel: opts?.channels }),
					stopNote: () => {}
				}
			]
		)
		expect(sent).toBe(1)
		expect(played[0]).toEqual({ note: 38, channel: 10 })
	})

	it("silences DAW/clock ports by default, skips channel 10 for melodic routing, and pairs ports", () => {
		expect(getDefaultMIDIDeviceMode({ name: "Ableton Sync Port" })).toBe(INTEGRATION_MONITOR)
		expect(getDefaultMIDIDeviceMode({ name: "Keystation 49" })).toBe(INTEGRATION_NOTES)

		// Channel 10 is skipped when allocating melodic channels
		const channels = Array.from({ length: 15 }, (_, i) =>
			getPersonMIDIChannel({ playerNumber: i }, [{ id: "1" }], [{}, {}], i)
		)
		expect(channels).not.toContain(10)
		expect(resolvePerformerMIDIVelocity({ name: ROLI_PIANO_PORT_NAME }, 0.4)).toBe(1)
		expect(resolvePerformerMIDIVelocity({ name: "Synth" }, 0.4)).toBe(0.4)

		const out = { id: "1" }
		expect(isSameMIDIRoute({ outputs: [out], options: { channels: 1 } }, [out], { channels: 1 })).toBe(true)

		expect(describeMidiControlMessage({ type: "cc", number: 74, channel: 2 })).toBe("CC 74 · ch 2")
		const grouped = groupMidiPortsByDevice(
			[{ id: "i1", name: "2- Launchpad IN", manufacturer: "Novation" }],
			[{ id: "o1", name: "Launchpad OUT", manufacturer: "Novation" }]
		)
		expect(grouped).toHaveLength(1)
		expect(grouped[0].input?.id).toBe("i1")
		expect(grouped[0].output?.id).toBe("o1")
	})
})

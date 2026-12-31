import { describe, expect, it, vi } from "vitest"
import {
	applyCMPSRModulationToPerson,
	CMPSR_BLUE_CC,
	consumeCMPSRMIDILearn,
	createCMPSRJoystickState,
	describeDigitCMPSRCC,
	isDigitCMPSRJoystickCC,
	isDigitCMPSRPort,
	resetCMPSRModulationForPerson,
	resetCMPSRSettings,
	shapeCMPSRVelocity,
	startCMPSRMIDILearn
} from "./midi-devices/digit-cmpsr.ts"
import { getPicadeMaxGamepadInfo } from "./gamepad/picade-max-interface.ts"
import { PicadeHidInput } from "./gamepad/picade-hid-input.ts"
import { parsePicadePlasmaLightLayout, PicadePlasma } from "./gamepad/picade-plasma.ts"
import {
	getKeyboardChordAssignment,
	getKeyboardNoteAssignment,
	getKeyboardPercussionAssignment,
	getKeyboardPerformanceKey,
	KEYBOARD_PERCUSSION_ASSIGNMENTS,
	KEYBOARD_PERFORMANCE_KEYS,
	KEYBOARD_SAMPLE_ASSIGNMENTS
} from "./keyboard/keyboard-performance.ts"
import { notifyObserversThatWeblinkIsAvailable, observeWeblink } from "../midi/weblink.ts"
import { decodeUMPMessage, encodeUMPNoteOn, encodeUMPPitchBend, scaleUp } from "../midi/midi-ump.ts"
import { getStreamDeckBinding, getStreamDeckCommand } from "./streamdeck/commands.ts"
import { GENERAL_MIDI_INSTRUMENT_DATA, getGeneralMIDIPlayMode, getGeneralMIDIRepetitionRate } from "../instruments/general-midi-instruments.data.ts"
import { applyPerformanceEvents } from "../io/performance-output.ts"
import { createSessionMediaCapture } from "../io/recording/session-media.ts"
import { createSessionNotePlayer } from "../io/recording/session-note-player.ts"

describe("DIGIT CMPSR engine", () => {
	it("detects ports, shapes velocities, tracks 8-way/blue/yellow joystick, and runs MIDI Learn", () => {
		resetCMPSRSettings()
		expect(isDigitCMPSRPort({ name: "DIGIT CMPSR Bluetooth" })).toBe(true)
		expect(isDigitCMPSRPort({ name: "Generic Synth" })).toBe(false)
		expect(isDigitCMPSRJoystickCC(CMPSR_BLUE_CC)).toBe(true)
		expect(isDigitCMPSRJoystickCC(111)).toBe(true)
		expect(describeDigitCMPSRCC(64, 127)).toContain("Smart sustain ON")

		// Gentle velocity floor lift
		expect(shapeCMPSRVelocity(0, 0.35)).toBe(0)
		expect(shapeCMPSRVelocity(6, 0.35)).toBeGreaterThan(0.35)
		expect(shapeCMPSRVelocity(127, 0.35)).toBeCloseTo(1, 5)

		const joy = createCMPSRJoystickState()
		const up = joy.update(111, 127)
		expect(up.handled).toBe(true)
		expect(up.mode).toBe("directional")
		expect(up.y).toBeCloseTo(1, 5)

		const blueAndDir = joy.update(CMPSR_BLUE_CC, 64)
		expect(blueAndDir.mode).toBe("purple")

		const learned = vi.fn()
		startCMPSRMIDILearn("pad-1", "Pad 1", learned)
		expect(consumeCMPSRMIDILearn(21, 0)).toBe(false) // ignores release 0
		expect(consumeCMPSRMIDILearn(21, 127)).toBe(true)
		expect(learned).toHaveBeenCalledWith(21, 127)

		const pitchBend = vi.fn()
		const person = { activeInstrument: { pitchBend } }
		applyCMPSRModulationToPerson(person, up, {
			joystickTarget: "pitchbend",
			joystickXTarget: "off",
			joystickIntensity: 1
		})
		expect(pitchBend).toHaveBeenCalledWith(1)
		resetCMPSRModulationForPerson(person)
		expect(pitchBend).toHaveBeenLastCalledWith(0)
	})
})

describe("Picade Max HID & Plasma LEDs", () => {
	it("parses Picade USB IDs, decodes HID reports, and builds multiverse:data LED packets", async () => {
		const info = getPicadeMaxGamepadInfo({ id: "Picade Max (Vendor: 2e8a Product: 1098)" })
		expect(info?.vendorId).toBe(0x2e8a)
		expect(info?.productId).toBe(0x1098)

		let reportHandler: ((event: { data: DataView }) => void) | null = null
		const fakeDevice = {
			vendorId: 0x2e8a,
			productId: 0x1098,
			productName: "Picade Max Gamepad 1",
			opened: false,
			async open() {
				this.opened = true
			},
			async close() {
				this.opened = false
			},
			addEventListener(_type: "inputreport", cb: (event: { data: DataView }) => void) {
				reportHandler = cb
			},
			removeEventListener() {
				reportHandler = null
			}
		}

		const hid = new PicadeHidInput()
		const events: Array<{ action: string; pressed?: boolean; value?: number }> = []
		hid.onInput((event) => events.push(event))
		await hid.connectDevices([fakeDevice])
		expect(hid.players).toEqual([0])

		const buf = new ArrayBuffer(4)
		const view = new DataView(buf)
		view.setInt8(0, 127)
		view.setInt8(1, -127)
		view.setUint16(2, 0b0000_0001, true) // BUTTON_A pressed
		reportHandler?.({ data: view })

		expect(events.some((e) => e.action === "a" && e.pressed === true)).toBe(true)
		expect(events.some((e) => e.action === "leftstickX" && e.value === 1)).toBe(true)
		await hid.disconnect()

		const layout = parsePicadePlasmaLightLayout("1a,1b,s1,2x")
		expect(layout?.buttonCount).toBe(4)
		const plasma = new PicadePlasma(layout!)
		expect(plasma.hasSystemLight("s1")).toBe(true)
		plasma.setButtonLight(0, "a", "#ff0080", { brightness: 16 })
		const packet = plasma.getPacket(0)
		expect(new TextDecoder().decode(packet.slice(0, 15))).toBe("multiverse:data")
		// Button 0, LED 0 -> bytes [B, G, R, brightness] at offset 15
		expect([packet[15], packet[16], packet[17], packet[18]]).toEqual([0x80, 0x00, 0xff, 16])
	})
})

describe("4-row QWERTY performance layouts", () => {
	it("maps all 36 keys across note, chord, drum, shifted-drum, and sample layers", () => {
		expect(KEYBOARD_PERFORMANCE_KEYS).toHaveLength(36)
		expect(KEYBOARD_PERCUSSION_ASSIGNMENTS).toHaveLength(36)
		expect(KEYBOARD_SAMPLE_ASSIGNMENTS).toHaveLength(36)

		const key1 = getKeyboardPerformanceKey({ code: "Numpad1" })
		expect(key1?.code).toBe("Digit1")
		expect(getKeyboardNoteAssignment(key1, 12)?.noteNumber).toBe(60)
		expect(getKeyboardChordAssignment(key1)?.label).toBe("C")
		expect(getKeyboardPercussionAssignment(key1, false)?.part).toBe("sub-kick")
		expect(getKeyboardPercussionAssignment(key1, true)?.part).toBe("rimshot")
	})
})

describe("WebMIDILink bridge", () => {
	it("dispatches noteOn, noteOff (0x80 & 0x90 vel 0), allNotesOff, and patch messages", () => {
		const listeners: Array<(event: MessageEvent) => void> = []
		const fakeTarget = {
			addEventListener(_type: "message", fn: (event: MessageEvent) => void) {
				listeners.push(fn)
			},
			removeEventListener(_type: "message", fn: (event: MessageEvent) => void) {
				const idx = listeners.indexOf(fn)
				if (idx >= 0) {
					listeners.splice(idx, 1)
				}
			}
		}
		const instrument = {
			noteOn: vi.fn(),
			noteOff: vi.fn(),
			allNotesOff: vi.fn(),
			getPatch: vi.fn(() => "patch-data"),
			programChange: vi.fn()
		}
		const reply = { postMessage: vi.fn() }
		const unsubscribe = observeWeblink(instrument, fakeTarget)

		listeners[0]({ data: "midi,90,3c,64" } as MessageEvent)
		listeners[0]({ data: "midi,80,3c,00" } as MessageEvent)
		listeners[0]({ data: "midi,90,40,00" } as MessageEvent)
		listeners[0]({ data: "midi,b0,78,00" } as MessageEvent)
		listeners[0]({ data: "link,reqpatch", source: reply } as unknown as MessageEvent)
		listeners[0]({ data: "link,setpatch,bank2" } as MessageEvent)

		expect(instrument.noteOn).toHaveBeenCalledWith(60, 100)
		expect(instrument.noteOff).toHaveBeenCalledWith(60)
		expect(instrument.noteOff).toHaveBeenCalledWith(64)
		expect(instrument.allNotesOff).toHaveBeenCalledTimes(1)
		expect(reply.postMessage).toHaveBeenCalledWith("link,patch,patch-data", "*")
		expect(instrument.programChange).toHaveBeenCalledWith("bank2")

		unsubscribe()
		expect(listeners).toHaveLength(0)

		const opener = { postMessage: vi.fn() }
		expect(notifyObserversThatWeblinkIsAvailable(opener)).toBe(true)
		expect(opener.postMessage).toHaveBeenCalledWith("link,ready", "*")
	})
})

describe("Session media capture and offline note previewer", () => {
	it("captures and flushes chunks in createSessionMediaCapture", async () => {
		class FakeRecorder extends EventTarget {
			static isTypeSupported(type: string) {
				return type.startsWith("audio/webm")
			}
			state: "inactive" | "recording" = "inactive"
			mimeType: string
			constructor(_stream: MediaStream, opts?: MediaRecorderOptions) {
				super()
				this.mimeType = opts?.mimeType ?? "audio/webm"
			}
			start() {
				this.state = "recording"
				this.dispatchEvent(new Event("start"))
			}
			requestData() {
				const evt = new Event("dataavailable") as Event & { data: Blob; timecode: number }
				evt.data = new Blob(["abc"], { type: this.mimeType })
				evt.timecode = 10
				this.dispatchEvent(evt)
			}
			stop() {
				this.requestData()
				this.state = "inactive"
				this.dispatchEvent(new Event("stop"))
			}
		}

		const chunks: Array<{ kind: string; size: number; take: number }> = []
		const capture = createSessionMediaCapture({
			audioStream: {} as MediaStream,
			take: 2,
			Recorder: FakeRecorder as unknown as typeof MediaRecorder,
			onChunk: (kind, data, meta) => {
				chunks.push({ kind, size: data.size, take: meta.take })
			}
		})

		expect(capture.available).toBe(true)
		capture.start(500)
		await capture.stop()
		expect(chunks).toEqual([{ kind: "audio", size: 3, take: 2 }])
	})

	it("loads, plays, pauses, and destroys in createSessionNotePlayer", async () => {
		const started: number[] = []
		const fakeContext = {
			currentTime: 0,
			destination: {},
			resume: vi.fn(async () => {}),
			createGain: () => ({
				gain: { value: 1, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn() },
				connect: vi.fn(),
				disconnect: vi.fn()
			}),
			createOscillator: () => ({
				type: "triangle",
				frequency: { setValueAtTime: vi.fn() },
				connect: vi.fn(),
				disconnect: vi.fn(),
				start: (at: number) => started.push(at),
				stop: vi.fn(),
				onended: null
			})
		}

		const player = createSessionNotePlayer({
			getContext: () => fakeContext as unknown as AudioContext
		})

		await player.load(
			async () => ({
				noteCount: 1,
				durationMs: 2000,
				held: [],
				events: [{ type: "noteOn", time: 0, note: 60, velocity: 100 }]
			}),
			"session-1"
		)
		expect(player.state().durationMs).toBe(2000)

		await player.play()
		expect(player.state().playing).toBe(true)
		expect(started.length).toBe(1)

		player.pause()
		expect(player.state().playing).toBe(false)
		player.destroy()
		expect(player.state().id).toBeNull()
	})

	it("validates GM instrument metadata, MIDI 2.0 UMP round-trip, Stream Deck bindings, and performance output", () => {
		expect(GENERAL_MIDI_INSTRUMENT_DATA).toHaveLength(128)
		expect(getGeneralMIDIPlayMode(0)).toBe("chord")
		expect(getGeneralMIDIRepetitionRate(0)).toBe(1)

		expect(scaleUp(127, 7, 16)).toBe(0xffff)
		const noteOnWords = encodeUMPNoteOn(60, { channel: 2, rawVelocity: 100 })
		const decoded = decodeUMPMessage({ words: noteOnWords, timestamp: 12 })
		expect(decoded?.type).toBe("noteon")
		expect(decoded?.note?.number).toBe(60)
		expect(decoded?.message.channel).toBe(2)

		const bendWords = encodeUMPPitchBend(0, { channel: 1 })
		expect(decodeUMPMessage({ words: bendWords })?.value).toBeCloseTo(0, 5)

		const binding = getStreamDeckBinding("primary:Digit1")
		expect(
			getStreamDeckCommand({
				code: binding.code,
				ctrlKey: binding.ctrl,
				shiftKey: binding.shift,
				altKey: binding.alt
			})
		).toBe("primary:Digit1")

		const instrument = {
			noteOn: vi.fn(),
			noteOff: vi.fn(),
			allNotesOff: vi.fn(),
			chordOn: vi.fn(),
			chordOff: vi.fn()
		}
		applyPerformanceEvents(instrument, [
			{ type: "allNotesOff" },
			{ type: "noteOn", note: 60, velocity: 0.8 },
			{ type: "chordOn", notes: [60, 64, 67], velocity: 0.7 }
		])
		expect(instrument.allNotesOff).toHaveBeenCalledTimes(1)
		expect(instrument.noteOn).toHaveBeenCalledWith(60, 0.8)
		expect(instrument.chordOn).toHaveBeenCalledWith([60, 64, 67], 0.7)
	})
})

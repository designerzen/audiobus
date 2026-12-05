import type OutputAmenator from "../output-amenator.ts"
import {
	EVENT_BLUR,
	EVENT_CLICK,
	EVENT_CONFIGURATION_CHANGED,
	EVENT_FRAME,
	EVENT_LOAD,
	EVENT_LOST_POINTER_CAPTURE,
	EVENT_POINTER_CANCEL,
	EVENT_POINTER_DOWN,
	EVENT_POINTER_MOVE,
	EVENT_POINTER_UP,
	EVENT_VALUE_CHANGE
} from "../../../events/event-constants.ts"
import { createActionButton } from "../../action-button.ts"
import { devicePanel, gadgetSelect, gadgetSwitch, numberControl } from "../../device-controls.ts"
import { AUDIO_MEDIA_ACCEPT } from "../../media/audio-media.ts"
import { AMEN_STABS } from "./amen-synth.ts"
import { AMEN_PATTERNS, AMEN_PATTERN_STEPS, type AmenStep } from "./amen-pattern.ts"
import {
	AMEN_BARS,
	AMEN_MACHINES,
	AMEN_NOTE_MODES,
	AMEN_PAULA_RATES,
	AMEN_RANGES,
	AMEN_SCRATCHES,
	AMEN_STRETCH_MODES,
	type AmenScratch,
	type AmenatorSettings
} from "./amenator-settings.ts"
import "./amenator.css"

const PADS = 16
const TOOLS = { place: "Place chop", reverse: "Reverse", roll: "Retrigger", rest: "Rest" } as const
const STAB_NOTES = [
	["Root", 0],
	["Up 3", 3],
	["Up 7", 7],
	["Down 5", -5]
] as const
const WAVE_WIDTH = 760
const WAVE_HEIGHT = 160

export interface AmenatorGui {
	element: HTMLElement
	dispose(): void
}

const describeStep = (step: AmenStep) =>
	step.slice < 0
		? "rest"
		: `chop ${step.slice + 1}${step.reverse ? ", reversed" : ""}${(step.roll ?? 1) > 1 ? `, retriggered ${step.roll} times` : ""}`
const stepText = (step: AmenStep) =>
	step.slice < 0
		? "·"
		: `${step.reverse ? "◀" : ""}${step.slice + 1}${(step.roll ?? 1) > 1 ? `×${step.roll}` : ""}`

export function createAmenatorGui(device: OutputAmenator): AmenatorGui {
	const element = devicePanel()
	element.classList.add("amenator")
	element.setAttribute("aria-label", "Amenator controls")

	let selected = 0
	let bank = 0
	let tool: keyof typeof TOOLS = "place"
	let scratchByHand = false
	let playingStep = -1
	let playhead: number | undefined

	const make = <T extends keyof HTMLElementTagNameMap>(tag: T, className = "", text = "") => {
		const node = document.createElement(tag)
		node.className = className
		node.textContent = text
		return node
	}
	const section = (title: string) => {
		const group = make("fieldset", "amenator-section")
		group.append(make("legend", "", title))
		element.append(group)
		return group
	}
	const button = (parent: HTMLElement, text: string, run: () => unknown) => {
		const { host, button } = createActionButton(text)
		button.addEventListener(EVENT_CLICK, () => {
			void Promise.resolve(run()).catch((error) => device.fail(error))
		})
		parent.append(host)
		return button
	}
	const syncs: Array<() => void> = []
	const select = <K extends keyof AmenatorSettings>(
		parent: HTMLElement,
		key: K,
		title: string,
		choices: Record<string, string>
	) => {
		const control = gadgetSelect(
			title,
			Object.entries(choices).map(([value, name]) => ({ name, value })),
			String(device.options[key]),
			(value) => {
				if (value !== String(device.options[key])) {
					device.configure({ [key]: key === "bars" ? Number(value) : value })
				}
			}
		)
		parent.append(control.host)
		syncs.push(() => control.set(String(device.options[key])))
		return control
	}
	const toggle = (
		parent: HTMLElement,
		key: "eightBit" | "ledFilter" | "playBreak" | "snap",
		title: string
	) => {
		const choice = gadgetSwitch(title, device.options[key], (checked) => {
			if (checked !== device.options[key]) {
				device.configure({ [key]: checked })
			}
		})
		parent.append(choice.host)
		syncs.push(() => {
			choice.control.checked = device.options[key]
		})
		return choice
	}
	const slider = (
		parent: HTMLElement,
		key: "volume" | "pitch" | "chaos" | "grain" | "width",
		title: string,
		step: number
	) => {
		const [min, max] = AMEN_RANGES[key]
		const input = numberControl(
			parent,
			title,
			device.options[key],
			min,
			max,
			(value) => device.configure({ [key]: value }),
			step
		)
		syncs.push(() => {
			input.value = String(device.options[key])
		})
	}

	// Sample editor
	const titleBar = make("div", "amenator-title")
	titleBar.append(make("h3", "", "AMENATOR"))
	const tempo = make("output", "amenator-tempo")
	titleBar.append(tempo)
	const canvas = make("canvas", "amenator-wave")
	canvas.width = WAVE_WIDTH
	canvas.height = WAVE_HEIGHT
	canvas.setAttribute("role", "img")
	const status = make("p", "amenator-status")
	status.setAttribute("role", "status")
	element.append(titleBar, canvas, status)
	const handRow = make("div", "amenator-row")
	element.append(handRow)
	const hand = gadgetSwitch("Drag waveform to scratch", false, (checked) => {
		scratchByHand = checked
		canvas.classList.toggle("amenator-hand", checked)
		device.dragScratch()
	})
	handRow.append(hand.host)

	const main = section("Break")
	select(main, "pattern", "Pattern", AMEN_PATTERNS)
	select(main, "stretch", "Time stretch", AMEN_STRETCH_MODES)
	slider(main, "volume", "Volume", 0.01)
	slider(main, "pitch", "Pitch (semitones)", 1)
	slider(main, "chaos", "Chaos", 0.01)
	slider(main, "grain", "Stretch cycle (ms)", 1)
	toggle(main, "playBreak", "Play with transport")
	const actions = make("div", "amenator-row")
	main.append(actions)
	button(actions, "Fill", () => device.requestFill())
	button(actions, "Reshuffle", () => device.reshuffle())

	// Chops
	const chops = section("Chops")
	const pads = make("div", "amenator-pads")
	chops.append(pads)
	const padButtons = Array.from({ length: PADS }, (_, index) => {
		const pad = button(pads, String(index + 1), () => {
			selected = bank * PADS + index
			refresh()
			return device.auditionChop(selected)
		})
		return pad
	})
	const bankRow = make("div", "amenator-row")
	chops.append(bankRow)
	const bankButton = button(bankRow, "Next bank", () => {
		bank = (bank + 1) % Math.ceil(device.sliceCount / PADS)
		refresh()
	})

	// Pattern editor
	const sequence = section("Pattern editor")
	const toolControl = gadgetSelect(
		"Tapping a step",
		Object.entries(TOOLS).map(([value, name]) => ({ name, value })),
		tool,
		(value) => {
			tool = value as keyof typeof TOOLS
		}
	)
	sequence.append(toolControl.host)
	const grid = make("div", "amenator-steps")
	sequence.append(grid)
	const stepButtons = Array.from({ length: AMEN_PATTERN_STEPS }, (_, index) =>
		button(grid, "", () => {
			const step = device.steps[index]
			const slice = step.slice < 0 ? selected : step.slice
			device.setStep(
				index,
				tool === "place"
					? { slice: selected }
					: tool === "rest"
						? { slice: -1 }
						: tool === "reverse"
							? { ...step, slice, reverse: !step.reverse }
							: {
									...step,
									slice,
									roll: step.roll === 2 ? 4 : step.roll === 4 ? 1 : 2
								}
			)
		})
	)

	const stabs = section("Stabs")
	select(stabs, "stab", "Stab sound", AMEN_STABS)
	const stabRow = make("div", "amenator-pads")
	stabs.append(stabRow)
	for (const [title, semitones] of STAB_NOTES) {
		button(stabRow, title, () => device.playStab(semitones))
	}

	const scratches = section("Scratches")
	const scratchRow = make("div", "amenator-pads amenator-scratches")
	scratches.append(scratchRow)
	for (const [shape, title] of Object.entries(AMEN_SCRATCHES)) {
		button(scratchRow, title, () => device.scratch(shape as AmenScratch, selected))
	}

	// Sample loading
	const sample = section("Sample")
	void import("accessible-gadgets/src/components/file")
	const fileId = `field-${crypto.randomUUID()}`
	const fileHost = document.createElement("ag-file")
	fileHost.innerHTML = `<ui-field><ui-field-label as-child><label for="${fileId}">Your own break (up to 4 MB, saved with your workspace)</label></ui-field-label><ui-file-input accept="${AUDIO_MEDIA_ACCEPT}" max-size="4194304"><ui-file-input-dropzone><ui-file-input-trigger><button id="${fileId}" type="button">Load loop</button></ui-file-input-trigger></ui-file-input-dropzone></ui-file-input></ui-field>`
	const fileControl = fileHost.querySelector("ui-file-input")!
	fileControl.addEventListener(EVENT_VALUE_CHANGE, (event) => {
		const file = (event as CustomEvent<{ value?: File[] }>).detail?.value?.[0]
		if (!file) {
			return
		}
		status.textContent = `Loading ${file.name}…`
		void file
			.arrayBuffer()
			.then((bytes) => device.loadSample(bytes, file.name))
			.catch((error) => device.fail(error))
	})
	fileControl.addEventListener("reject", () =>
		device.fail("Choose an audio file smaller than 4 MB")
	)
	sample.append(fileHost)
	const sampleRow = make("div", "amenator-row")
	sample.append(sampleRow)
	const builtIn = button(sampleRow, "Use built-in break", () => device.resetSample())
	const loopSettings = make("div", "amenator-trim device-panel")
	sample.append(loopSettings)
	const buildLoopSettings = () => {
		loopSettings.replaceChildren()
		loopSettings.hidden = device.breakAudio.builtIn
		if (device.breakAudio.builtIn) {
			return
		}
		const { channels, rate } = device.breakAudio
		const duration = Math.round((channels[0].length / rate) * 1000) / 1000
		const bars = gadgetSelect(
			"Loop length",
			AMEN_BARS.map((bars) => ({
				name: `${bars} bar${bars > 1 ? "s" : ""}`,
				value: `${bars}`
			})),
			String(device.bars),
			(value) => {
				if (Number(value) !== device.bars) {
					device.configure({ bars: Number(value) })
				}
			}
		)
		loopSettings.append(bars.host)
		for (const [key, title, value] of [
			["start", "Loop start (seconds)", device.region.start],
			["end", "Loop end (seconds)", device.region.end]
		] as const) {
			numberControl(
				loopSettings,
				title,
				Math.round(value * 1000) / 1000,
				0,
				duration,
				(value) => device.configure({ [key]: value }),
				0.001
			)
		}
		const snap = gadgetSwitch("Snap chops to hits", device.options.snap, (checked) => {
			if (checked !== device.options.snap) {
				device.configure({ snap: checked })
			}
		})
		loopSettings.append(snap.host)
	}

	const hardware = make("details", "amenator-hardware")
	hardware.append(make("summary", "", "Amiga hardware and MIDI"))
	const hardwareBody = make("div", "device-panel")
	hardware.append(hardwareBody)
	element.append(hardware)
	select(hardwareBody, "machine", "Machine", AMEN_MACHINES)
	select(hardwareBody, "paulaRate", "Paula replay rate", AMEN_PAULA_RATES)
	toggle(hardwareBody, "eightBit", "8-bit samples")
	toggle(hardwareBody, "ledFilter", "LED filter")
	slider(hardwareBody, "width", "Stereo width", 0.01)
	select(hardwareBody, "noteMode", "Incoming notes", AMEN_NOTE_MODES)
	hardwareBody.append(
		make(
			"p",
			"",
			"Keyboard mode: C1–F1 scratches, C2 upwards plays chops, C5–C7 plays stabs (C6 is the root). Chops past 36 continue from C♯7."
		)
	)

	// Waveform
	let peaks: Array<[number, number]> = []
	const measure = () => {
		const { channels, rate } = device.breakAudio
		const { start, end } = device.region
		const data = channels[0]
		const per = ((end - start) * rate) / WAVE_WIDTH
		peaks = Array.from({ length: WAVE_WIDTH }, (_, x) => {
			let low = 0
			let high = 0
			const to = Math.min(data.length, Math.ceil(start * rate + (x + 1) * per))
			for (let i = Math.floor(start * rate + x * per); i < to; i++) {
				low = Math.min(low, data[i])
				high = Math.max(high, data[i])
			}
			return [low, high]
		})
	}
	const position = (time: number) => {
		const { start, end } = device.region
		return ((time - start) / (end - start)) * WAVE_WIDTH
	}
	const draw = () => {
		const paint = canvas.getContext("2d")
		if (!paint) {
			return
		}
		const style = getComputedStyle(canvas)
		const colour = (name: string, fallback: string) =>
			style.getPropertyValue(name).trim() || fallback
		const middle = WAVE_HEIGHT / 2
		paint.fillStyle = colour("--amen-blue", "#0055aa")
		paint.fillRect(0, 0, WAVE_WIDTH, WAVE_HEIGHT)
		const points = device.slicePoints
		if (selected < device.sliceCount) {
			paint.fillStyle = colour("--amen-ink", "#000022")
			const from = position(points[selected])
			paint.fillRect(from, 0, position(points[selected + 1]) - from, WAVE_HEIGHT)
		}
		paint.fillStyle = colour("--amen-white", "#ffffff")
		peaks.forEach(([low, high], x) => {
			paint.fillRect(x, middle - high * middle, 1, Math.max(1, (high - low) * middle))
		})
		paint.fillStyle = colour("--amen-orange", "#ff8800")
		paint.font = "12px monospace"
		for (let index = 0; index < device.sliceCount; index++) {
			const x = position(points[index])
			paint.fillRect(x, 0, 1, WAVE_HEIGHT)
			if (device.sliceCount <= 32) {
				paint.fillText(String(index + 1), x + 3, 12)
			}
		}
		if (playhead !== undefined) {
			paint.fillRect(position(playhead) - 2, 0, 4, WAVE_HEIGHT)
		}
	}

	const timeAt = (event: PointerEvent) => {
		const bounds = canvas.getBoundingClientRect()
		const fraction = Math.max(
			0,
			Math.min(1, (event.clientX - bounds.left) / (bounds.width || 1))
		)
		const { start, end } = device.region
		return start + fraction * (end - start)
	}
	let pointer: number | undefined
	canvas.addEventListener(EVENT_POINTER_DOWN, (event) => {
		const time = timeAt(event)
		if (scratchByHand) {
			pointer = event.pointerId
			canvas.setPointerCapture?.(event.pointerId)
			device.dragScratch(time)
		} else {
			const found = device.slicePoints.findIndex((point) => point > time) - 1
			selected = found < 0 ? device.sliceCount - 1 : found
			bank = Math.floor(selected / PADS)
			refresh()
			void device.auditionChop(selected).catch((error) => device.fail(error))
		}
	})
	canvas.addEventListener(EVENT_POINTER_MOVE, (event) => {
		if (event.pointerId === pointer) {
			device.dragScratch(timeAt(event))
		}
	})
	const release = () => {
		if (pointer !== undefined) {
			pointer = undefined
			device.dragScratch()
		}
	}
	for (const type of [
		EVENT_POINTER_UP,
		EVENT_POINTER_CANCEL,
		EVENT_LOST_POINTER_CAPTURE,
		EVENT_BLUR
	]) {
		canvas.addEventListener(type, release)
	}

	function refresh() {
		selected = Math.min(selected, device.sliceCount - 1)
		const banks = Math.ceil(device.sliceCount / PADS)
		bank = Math.min(bank, banks - 1)
		padButtons.forEach((pad, index) => {
			const slice = bank * PADS + index
			pad.textContent = String(slice + 1)
			pad.setAttribute("aria-label", `Chop ${slice + 1}`)
			pad.setAttribute("aria-pressed", String(slice === selected))
			pad.disabled = slice >= device.sliceCount
		})
		bankButton.textContent = `Bank ${bank + 1} of ${banks}`
		bankButton.disabled = banks < 2
		const steps = device.steps
		stepButtons.forEach((cell, index) => {
			cell.textContent = stepText(steps[index])
			cell.setAttribute("aria-label", `Step ${index + 1}: ${describeStep(steps[index])}`)
			cell.toggleAttribute("data-playing", index === playingStep)
		})
		draw()
	}
	const describe = () => {
		const name = device.breakAudio.builtIn
			? "Synthesised Amen-style break"
			: device.options.fileName
		status.textContent = device.error || name
		tempo.textContent = `${device.sourceBpm.toFixed(1)} BPM · ${device.bars} bars`
		canvas.setAttribute(
			"aria-label",
			`Waveform of ${name}, cut into ${device.sliceCount} chops`
		)
		builtIn.disabled = !device.options.sample
	}
	const sync = () => {
		for (const update of syncs) {
			update()
		}
		describe()
		refresh()
	}
	const loaded = () => {
		measure()
		buildLoopSettings()
		describe()
		refresh()
	}
	const frame = (event: Event) => {
		const detail = (event as CustomEvent<{ step?: number; position?: number }>).detail
		if (detail.step !== undefined) {
			stepButtons[playingStep]?.removeAttribute("data-playing")
			playingStep = detail.step
			stepButtons[playingStep]?.setAttribute("data-playing", "")
		} else {
			playhead = detail.position
			draw()
		}
	}
	device.addEventListener(EVENT_CONFIGURATION_CHANGED, sync)
	device.addEventListener(EVENT_LOAD, loaded)
	device.addEventListener(EVENT_FRAME, frame)
	loaded()
	return {
		element,
		dispose: () => {
			release()
			device.removeEventListener(EVENT_CONFIGURATION_CHANGED, sync)
			device.removeEventListener(EVENT_LOAD, loaded)
			device.removeEventListener(EVENT_FRAME, frame)
			element.remove()
		}
	}
}
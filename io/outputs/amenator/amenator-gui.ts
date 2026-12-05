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
	EVENT_POINTER_LEAVE,
	EVENT_POINTER_MOVE,
	EVENT_POINTER_UP,
	EVENT_VALUE_CHANGE
} from "../../../events/event-constants.ts"
import { createActionButton } from "../../action-button.ts"
import { devicePanel, gadgetSelect, gadgetSwitch, numberControl } from "../../device-controls.ts"
import { AUDIO_MEDIA_ACCEPT } from "../../media/audio-media.ts"
import { AMEN_STABS } from "./amen-synth.ts"
import { AMEN_PATTERNS, type AmenStep } from "./amen-pattern.ts"
import {
	AMEN_BARS,
	AMEN_MACHINES,
	AMEN_NOTE_MODES,
	AMEN_PAULA_RATES,
	AMEN_QUANTISE,
	AMEN_RANGES,
	AMEN_SCRATCHES,
	AMEN_STRETCH_MODES,
	type AmenScratch,
	type AmenatorSettings
} from "./amenator-settings.ts"
import "./amenator.css"

const EVENT_REJECT = "reject"
const PADS = 16
const VU_SEGMENTS = 12
const TOOLS = {
	place: "Place",
	reverse: "Rev ◀",
	roll: "Roll ×",
	rest: "Rest ·"
} as const
const STAB_NOTES = [
	["-7", -7],
	["-5", -5],
	["-2", -2],
	["Root", 0],
	["+3", 3],
	["+5", 5],
	["+7", 7],
	["+12", 12]
] as const
const WAVE_WIDTH = 760
const WAVE_HEIGHT = 176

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
	let hovered = -1
	let bank = 0
	let tool: keyof typeof TOOLS = "place"
	let scratchByHand = false
	let playingStep = -1
	let playhead: number | undefined
	let level = 0

	const make = <T extends keyof HTMLElementTagNameMap>(tag: T, className = "", text = "") => {
		const node = document.createElement(tag)
		node.className = className
		node.textContent = text
		return node
	}
	const section = (title: string, className = "") => {
		const group = make("fieldset", `amenator-section ${className}`.trim())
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
		key: "volume" | "pitch" | "decay" | "filter" | "drive" | "chaos" | "grain" | "width",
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

	// Amiga Workbench 1.3 style title bar
	const titleBar = make("div", "amenator-title")
	const closeGadget = make("span", "amenator-gadget amenator-gadget-close")
	closeGadget.setAttribute("aria-hidden", "true")
	const titleGroup = make("div", "amenator-title-group")
	titleGroup.append(closeGadget, make("h3", "", "AMENATOR"))
	const metaGroup = make("div", "amenator-title-meta")
	const ledButton = button(metaGroup, "LED", () =>
		device.configure({ ledFilter: !device.options.ledFilter })
	)
	ledButton.classList.add("amenator-led-btn")
	ledButton.setAttribute("aria-label", "Toggle Amiga LED filter")
	const tempo = make("output", "amenator-tempo")
	const depthGadget = make("span", "amenator-gadget amenator-gadget-depth")
	depthGadget.setAttribute("aria-hidden", "true")
	metaGroup.append(tempo, depthGadget)
	titleBar.append(titleGroup, metaGroup)

	// CRT Waveform display + live VU bar
	const screen = make("div", "amenator-screen")
	const canvas = make("canvas", "amenator-wave")
	canvas.width = WAVE_WIDTH
	canvas.height = WAVE_HEIGHT
	canvas.setAttribute("role", "img")
	const vuBar = make("div", "amenator-vu")
	vuBar.setAttribute("aria-hidden", "true")
	const vuSegments = Array.from({ length: VU_SEGMENTS }, (_, i) => {
		const seg = make(
			"span",
			`amenator-vu-seg${i >= 10 ? " amenator-vu-hot" : i >= 7 ? " amenator-vu-warm" : ""}`
		)
		vuBar.append(seg)
		return seg
	})
	const statusBar = make("div", "amenator-status-bar")
	const status = make("p", "amenator-status")
	status.setAttribute("role", "status")
	const hoverReadout = make("span", "amenator-hover-readout")
	statusBar.append(status, hoverReadout)
	screen.append(canvas, vuBar, statusBar)
	element.append(titleBar, screen)

	// Quick live performance bar
	const perfRow = make("div", "amenator-perf-bar")
	element.append(perfRow)
	button(perfRow, "Fill", () => device.requestFill())
	button(perfRow, "Reshuffle", () => device.reshuffle())
	const hand = gadgetSwitch("Scratch", false, (checked) => {
		scratchByHand = checked
		canvas.classList.toggle("amenator-hand", checked)
		device.dragScratch()
	})
	perfRow.append(hand.host)
	toggle(perfRow, "playBreak", "Play")
	select(perfRow, "quantise", "Chop quantise", AMEN_QUANTISE)
	select(perfRow, "pattern", "Pattern", AMEN_PATTERNS)

	// Break & Tone controls
	const main = section("Break & Tone", "amenator-controls-grid amenator-area-controls")
	select(main, "stretch", "Time stretch", AMEN_STRETCH_MODES)
	slider(main, "volume", "Volume", 0.01)
	slider(main, "pitch", "Pitch (semitones)", 1)
	slider(main, "chaos", "Chaos", 0.01)
	slider(main, "decay", "Chop tightness", 0.01)
	slider(main, "filter", "DJ filter (LP / HP)", 0.01)
	slider(main, "drive", "Drive", 0.01)
	slider(main, "grain", "Stretch cycle (ms)", 1)
	const toneDetails = make("details", "amenator-details amenator-area-tone")
	toneDetails.append(make("summary", "", "Sound & stretch"))
	element.insertBefore(toneDetails, main)
	toneDetails.append(main)

	// Chops
	const chops = section("Chops", "amenator-area-chops")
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

	// Tracker-style 32-step pattern editor
	const sequence = section("Pattern editor", "amenator-area-sequence")
	const seqToolbar = make("div", "amenator-seq-toolbar")
	const toolGroup = make("div", "amenator-tool-group")
	toolGroup.setAttribute("role", "group")
	toolGroup.setAttribute("aria-label", "Step edit tool")
	const toolButtons = new Map<keyof typeof TOOLS, HTMLButtonElement>()
	const syncToolButtons = () => {
		for (const [key, btn] of toolButtons) {
			btn.setAttribute("aria-pressed", String(key === tool))
		}
	}
	for (const [key, label] of Object.entries(TOOLS) as Array<[keyof typeof TOOLS, string]>) {
		const btn = button(toolGroup, label, () => {
			tool = key
			syncToolButtons()
		})
		toolButtons.set(key, btn)
	}
	syncToolButtons()
	const opsGroup = make("div", "amenator-ops-group")
	button(opsGroup, "Rnd", () => device.randomisePattern())
	button(opsGroup, "◀", () => device.rotatePattern(-1)).setAttribute(
		"aria-label",
		"Shift pattern left"
	)
	button(opsGroup, "▶", () => device.rotatePattern(1)).setAttribute(
		"aria-label",
		"Shift pattern right"
	)
	button(opsGroup, "Reset", () => device.resetPattern())
	seqToolbar.append(toolGroup, opsGroup)
	sequence.append(seqToolbar)

	sequence.append(
		make(
			"p",
			"amenator-guide",
			"Choose a chop, then Place it on a step. Colours match the waveform and pads; ◀ reverses, × repeats, · rests."
		)
	)
	const grid = make("div", "amenator-steps")
	sequence.append(grid)
	const stepButtons: HTMLButtonElement[] = []
	for (let bar = 0; bar < 4; bar++) {
		const barLabel = make("span", "amenator-bar-label", `B${bar + 1}`)
		barLabel.setAttribute("aria-hidden", "true")
		grid.append(barLabel)
		for (let beat = 0; beat < 8; beat++) {
			const index = bar * 8 + beat
			const cell = button(grid, "", () => {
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
			stepButtons.push(cell)
		}
	}

	// Stabs & Scratches
	const stabs = section("Stabs", "amenator-area-stabs")
	select(stabs, "stab", "Stab sound", AMEN_STABS)
	const stabRow = make("div", "amenator-pads")
	stabs.append(stabRow)
	for (const [title, semitones] of STAB_NOTES) {
		button(stabRow, title, () => device.playStab(semitones))
	}

	const scratches = section("Scratches", "amenator-area-scratches")
	const scratchRow = make("div", "amenator-pads amenator-scratches")
	scratches.append(scratchRow)
	for (const [shape, title] of Object.entries(AMEN_SCRATCHES)) {
		button(scratchRow, title, () => device.scratch(shape as AmenScratch, selected))
	}

	// Sample loading (collapsible)
	const sampleDetails = make("details", "amenator-details amenator-area-sample")
	sampleDetails.append(make("summary", "", "Sample & Loop Trim"))
	const sample = make("div", "device-panel amenator-details-body")
	sampleDetails.append(sample)
	element.append(sampleDetails)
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
	fileControl.addEventListener(EVENT_REJECT, () =>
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

	// Amiga Hardware & MIDI (collapsible)
	const hardware = make("details", "amenator-details amenator-area-hardware")
	hardware.append(make("summary", "", "Amiga Hardware & MIDI"))
	const hardwareBody = make("div", "device-panel amenator-details-body")
	hardware.append(hardwareBody)
	element.append(hardware)
	// Keep the play surface first; sound design and setup follow it.
	element.append(toneDetails, sampleDetails, hardware)
	select(hardwareBody, "machine", "Machine", AMEN_MACHINES)
	select(hardwareBody, "paulaRate", "Paula replay rate", AMEN_PAULA_RATES)
	toggle(hardwareBody, "eightBit", "8-bit samples")
	toggle(hardwareBody, "ledFilter", "LED filter")
	slider(hardwareBody, "width", "Stereo width", 0.01)
	select(hardwareBody, "noteMode", "Incoming notes", AMEN_NOTE_MODES)
	hardwareBody.append(
		make(
			"p",
			"amenator-midi-help",
			"Keyboard mode: C1–F1 scratches, C2 upwards plays chops, C5–C7 plays stabs (C6 is the root). Chops past 36 continue from C♯7. Hold Shift + drag waveform to scratch anytime."
		)
	)

	// Waveform rendering
	let waveWidth = WAVE_WIDTH
	let waveHeight = WAVE_HEIGHT
	let peaks: Array<[number, number]> = []
	let waveBuffer: HTMLCanvasElement | undefined
	let waveDirty = true
	let lastLitVu = -1
	let paintFrame = 0
	let palette = {
		blue: "#0055aa",
		white: "#ffffff",
		ink: "#000022",
		orange: "#ff8800"
	}
	const readPalette = () => {
		const style = getComputedStyle(canvas)
		const colour = (name: string, fallback: string) =>
			style.getPropertyValue(name).trim() || fallback
		palette = {
			blue: colour("--amen-blue", "#0055aa"),
			white: colour("--amen-white", "#ffffff"),
			ink: colour("--amen-ink", "#000022"),
			orange: colour("--amen-orange", "#ff8800")
		}
		waveDirty = true
	}
	const measure = () => {
		const { channels, rate } = device.breakAudio
		const { start, end } = device.region
		const data = channels[0]
		const per = ((end - start) * rate) / waveWidth
		peaks = Array.from({ length: waveWidth }, (_, x) => {
			let low = 0
			let high = 0
			const to = Math.min(data.length, Math.ceil(start * rate + (x + 1) * per))
			for (let i = Math.floor(start * rate + x * per); i < to; i++) {
				low = Math.min(low, data[i])
				high = Math.max(high, data[i])
			}
			return [low, high]
		})
		waveDirty = true
	}
	const position = (time: number) => {
		const { start, end } = device.region
		return ((time - start) / (end - start)) * waveWidth
	}
	const sliceAtTime = (time: number) => {
		const found = device.slicePoints.findIndex((point) => point > time) - 1
		return found < 0 ? device.sliceCount - 1 : found
	}
	const updateVu = () => {
		const lit = Math.round(level * VU_SEGMENTS)
		if (lit === lastLitVu) {
			return
		}
		lastLitVu = lit
		vuSegments.forEach((seg, index) => {
			seg.toggleAttribute("data-lit", index < lit)
		})
	}
	const renderStaticWave = (paint: CanvasRenderingContext2D) => {
		const { blue, white, ink, orange } = palette
		const middle = waveHeight / 2
		const points = device.slicePoints

		// CRT dark backdrop
		paint.fillStyle = ink
		paint.fillRect(0, 0, waveWidth, waveHeight)

		// Colour-coded regions connect the waveform to the pads and pattern.
		for (let index = 0; index < device.sliceCount; index++) {
			const from = position(points[index])
			paint.fillStyle = `hsla(${(index * 47) % 360}, 75%, 55%, 0.2)`
			paint.fillRect(from, 0, position(points[index + 1]) - from, waveHeight)
		}

		// Hovered slice tint
		if (hovered >= 0 && hovered < device.sliceCount && hovered !== selected) {
			const from = position(points[hovered])
			paint.fillStyle = "rgba(255, 255, 255, 0.1)"
			paint.fillRect(from, 0, position(points[hovered + 1]) - from, waveHeight)
		}
		// Selected slice highlight
		if (selected < device.sliceCount) {
			const from = position(points[selected])
			const width = position(points[selected + 1]) - from
			paint.fillStyle = blue
			paint.fillRect(from, 0, width, waveHeight)
			paint.fillStyle = orange
			paint.fillRect(from, 0, width, 3)
			paint.fillRect(from, waveHeight - 3, width, 3)
		}

		// Center zero-axis
		paint.fillStyle = "rgba(255, 255, 255, 0.18)"
		paint.fillRect(0, middle, waveWidth, 1)

		// Waveform bars
		paint.fillStyle = white
		peaks.forEach(([low, high], x) => {
			const top = middle - high * (middle - 8)
			const h = Math.max(1, (high - low) * (middle - 8))
			paint.fillRect(x, top, 1, h)
		})

		// Slice & bar boundaries
		paint.font = "bold 11px monospace"
		for (let index = 0; index < device.sliceCount; index++) {
			const x = Math.round(position(points[index]))
			const isBar = index % 8 === 0
			paint.fillStyle = isBar ? orange : "rgba(255, 136, 0, 0.45)"
			paint.fillRect(x, 0, isBar ? 2 : 1, waveHeight)
			if (device.sliceCount <= 32 && (isBar || index % 2 === 0 || index === selected)) {
				paint.fillStyle = index === selected ? white : orange
				paint.fillText(String(index + 1), x + 4, 14)
			}
		}
	}
	const draw = () => {
		const paint = canvas.getContext("2d")
		if (!paint) {
			return
		}
		if (!waveBuffer) {
			waveBuffer = document.createElement("canvas")
		}
		if (waveBuffer.width !== waveWidth || waveBuffer.height !== waveHeight) {
			waveBuffer.width = waveWidth
			waveBuffer.height = waveHeight
			waveDirty = true
		}
		const bufferPaint = waveBuffer.getContext("2d")
		if (bufferPaint) {
			if (waveDirty) {
				renderStaticWave(bufferPaint)
				waveDirty = false
			}
			paint.drawImage(waveBuffer, 0, 0)
		} else {
			renderStaticWave(paint)
			waveDirty = false
		}

		const points = device.slicePoints
		// Playing slice glow
		if (playhead !== undefined) {
			const playingSlice = sliceAtTime(playhead)
			if (playingSlice >= 0 && playingSlice < device.sliceCount) {
				const from = position(points[playingSlice])
				const width = position(points[playingSlice + 1]) - from
				paint.fillStyle = "rgba(255, 136, 0, 0.22)"
				paint.fillRect(from, 0, width, waveHeight)
			}
		}

		// Playhead cursor with top triangle
		if (playhead !== undefined) {
			const px = position(playhead)
			paint.fillStyle = palette.orange
			paint.fillRect(px - 1.5, 0, 3, waveHeight)
			paint.beginPath()
			paint.moveTo(px - 6, 0)
			paint.lineTo(px + 6, 0)
			paint.lineTo(px, 8)
			paint.closePath()
			paint.fill()
		}
	}
	const schedulePaint = () => {
		if (paintFrame || document.hidden) {
			return
		}
		paintFrame = requestAnimationFrame(() => {
			paintFrame = 0
			updateVu()
			draw()
		})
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
		if (scratchByHand || event.shiftKey) {
			pointer = event.pointerId
			canvas.setPointerCapture?.(event.pointerId)
			device.dragScratch(time)
		} else {
			selected = sliceAtTime(time)
			bank = Math.floor(selected / PADS)
			refresh()
			void device.auditionChop(selected).catch((error) => device.fail(error))
		}
	})
	canvas.addEventListener(EVENT_POINTER_MOVE, (event) => {
		const time = timeAt(event)
		if (event.pointerId === pointer) {
			device.dragScratch(time)
			hoverReadout.textContent = `Scratch · ${time.toFixed(2)}s`
			return
		}
		const over = sliceAtTime(time)
		if (over !== hovered) {
			hovered = over
			hoverReadout.textContent = `Chop ${over + 1} · ${time.toFixed(2)}s`
			waveDirty = true
			draw()
		}
	})
	canvas.addEventListener(EVENT_POINTER_LEAVE, () => {
		if (hovered !== -1) {
			hovered = -1
			hoverReadout.textContent = ""
			waveDirty = true
			draw()
		}
	})
	const release = () => {
		if (pointer !== undefined) {
			pointer = undefined
			device.dragScratch()
			hoverReadout.textContent = ""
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
			pad.style.setProperty("--chop-colour", `hsl(${(slice * 47) % 360} 75% 65%)`)
			pad.setAttribute("aria-pressed", String(slice === selected))
			pad.disabled = slice >= device.sliceCount
		})
		bankButton.textContent = `Bank ${bank + 1} of ${banks}`
		bankButton.disabled = banks < 2
		const steps = device.steps
		stepButtons.forEach((cell, index) => {
			const step = steps[index]
			cell.textContent = stepText(step)
			cell.style.setProperty(
				"--chop-colour",
				step.slice < 0 ? "transparent" : `hsl(${(step.slice * 47) % 360} 75% 65%)`
			)
			cell.title = `Bar ${Math.floor(index / 8) + 1}, beat ${Math.floor((index % 8) / 2) + 1}${index % 2 ? " &" : ""}: ${describeStep(step)}`
			cell.setAttribute("aria-label", `Step ${index + 1}: ${describeStep(step)}`)
			cell.toggleAttribute("data-playing", index === playingStep)
			cell.toggleAttribute("data-rest", step.slice < 0)
			cell.toggleAttribute("data-reverse", step.reverse === true)
			cell.toggleAttribute("data-roll", (step.roll ?? 1) > 1)
		})
		ledButton.setAttribute("aria-pressed", String(device.options.ledFilter))
		waveDirty = true
		draw()
	}
	const describe = () => {
		const name = device.breakAudio.builtIn
			? "Synthesised Amen-style break"
			: device.options.fileName
		status.textContent = device.error || name
		tempo.textContent = `${device.sourceBpm.toFixed(1)} BPM · ${device.bars}B`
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
		readPalette()
		describe()
		refresh()
	}
	const loaded = () => {
		readPalette()
		measure()
		buildLoopSettings()
		describe()
		refresh()
	}
	const frame = (event: Event) => {
		const detail = (event as CustomEvent<{ step?: number; position?: number; level?: number }>)
			.detail
		if (detail.step !== undefined) {
			stepButtons[playingStep]?.removeAttribute("data-playing")
			playingStep = detail.step
			stepButtons[playingStep]?.setAttribute("data-playing", "")
		}
		let needsPaint = false
		if (detail.level !== undefined) {
			level = detail.level
			needsPaint = true
		}
		if (detail.step === undefined) {
			playhead = detail.position
			needsPaint = true
		}
		if (needsPaint) {
			schedulePaint()
		}
	}
	const resizeWave = () => {
		const rect = canvas.getBoundingClientRect()
		const nextWidth = Math.max(320, Math.round(rect.width))
		const nextHeight = Math.max(120, Math.round(rect.height))
		if (nextWidth !== waveWidth || nextHeight !== waveHeight) {
			waveWidth = nextWidth
			waveHeight = nextHeight
			canvas.width = waveWidth
			canvas.height = waveHeight
			readPalette()
			measure()
			draw()
		}
	}
	const waveObserver =
		typeof ResizeObserver !== "undefined" ? new ResizeObserver(resizeWave) : undefined
	waveObserver?.observe(canvas)
	device.addEventListener(EVENT_CONFIGURATION_CHANGED, sync)
	device.addEventListener(EVENT_LOAD, loaded)
	device.addEventListener(EVENT_FRAME, frame)
	loaded()
	return {
		element,
		dispose: () => {
			if (paintFrame) {
				cancelAnimationFrame(paintFrame)
				paintFrame = 0
			}
			release()
			waveObserver?.disconnect()
			device.removeEventListener(EVENT_CONFIGURATION_CHANGED, sync)
			device.removeEventListener(EVENT_LOAD, loaded)
			device.removeEventListener(EVENT_FRAME, frame)
			element.remove()
		}
	}
}
// oxlint-disable-next-line typescript/triple-slash-reference -- Standalone CSS declaration.
/// <reference path="../star-controller/assets.d.ts" />
import { CONTROL_CHANGE } from "../../../commands/commands.ts"
import {
	EVENT_BLUR,
	EVENT_CHANGE,
	EVENT_INSTRUMENT_DISCONNECT,
	EVENT_KEY_DOWN,
	EVENT_KEY_UP,
	EVENT_LOST_POINTER_CAPTURE,
	EVENT_PAGE_HIDE,
	EVENT_POINTER_CANCEL,
	EVENT_POINTER_DOWN,
	EVENT_POINTER_LEAVE,
	EVENT_POINTER_MOVE,
	EVENT_POINTER_UP,
	EVENT_RECORDER_TOGGLE,
	EVENT_WHEEL
} from "../../../events/event-constants.ts"
import styles from "./sound-wheel.css?inline"
import { PatchController } from "../../shared/patch-controller.ts"
import {
	dispatchInstrumentEvent,
	instrumentEvents,
	instrumentNote,
	midi2Header,
	noteDetail,
	range,
	type InstrumentEventMap,
	type InstrumentInterface,
	type InstrumentNote,
	type MIDIAddress,
	type NoteDetail,
	type UMP64
} from "../../interfaces/instrument.ts"

if (typeof FontFace !== "undefined" && document.fonts) {
	const font = new FontFace(
		"Bitter-Regular",
		`url("${new URL("./Bitter-Regular.woff", import.meta.url).href}")`
	)
	document.fonts.add(font)
	font.load().catch((error) => console.warn("Sound wheel font failed to load", error))
}

const SVG = "http://www.w3.org/2000/svg"
const SIZE = 578
const HALF = SIZE / 2
const RADIUS = SIZE * 0.4
const NODE_RADIUS = 20
// Nodes can be dragged just past the rim, where releasing them removes them.
const FENCE = RADIUS + NODE_RADIUS * 2
const BIG = 1.2
const SMALL = 0.8
const ROTATOR_SIZE = 50
// The original passed 45 through a swapped degrees constant, which parks the tab top right.
const ROTATOR_HOME = Math.atan2(Math.sin((45 * 180) / Math.PI), Math.cos((45 * 180) / Math.PI))
const DOUBLE_TAP = 400
const VELOCITY = 0.8
const VOLUME_CONTROLLER = 7
const TIMBRE_CONTROLLER = 74
const NAME_SPACE = "SoundWheel."
const SUBTITLE = "H a r m o n i c s   G e n e r a t o r"
const PRESETS: Record<number, SavedNode[]> = { 1: [{ ratio: 0.9, angle: Math.PI, timbre: 0 }] }

interface SavedNode {
	ratio: number
	angle: number
	timbre: number
}
interface WheelNode {
	id: number
	/** Wheel coordinates when resting (they rotate with the wheel), screen coordinates while held. */
	x: number
	y: number
	held: boolean
	temporary: boolean
	removing: boolean
	timbre: number
	slot: number
	scale: number
	colour: string
	frequency: number
	note?: number
	voice: number
	/** Where the node last sounded, so it releases there after a readdress. */
	address: MIDIAddress
	bend: number
	lastDown: number
	element: SVGGElement
}
type Drag = { node: WheelNode } | { rotator: true }
type Colour = { r: number; g: number; b: number }

let voiceId = 3000000
let bitmap: Promise<string> | undefined

/** HSV colour wheel pixel, as drawn by the original ColourWheel bitmap. */
function colourAt(x: number, y: number): Colour {
	const rx = x - HALF,
		ry = y - HALF
	const distance = Math.hypot(rx, ry)
	if (distance > RADIUS) {
		return { r: 0, g: 0, b: 0 }
	}
	const h = ((Math.atan2(ry, rx) + Math.PI) / (Math.PI * 2)) * 6
	const s = distance / RADIUS
	const i = Math.floor(h),
		f = h - i,
		p = 1 - s,
		q = 1 - f * s,
		t = 1 - (1 - f) * s,
		mod = i % 6
	return {
		r: Math.round([1, q, p, p, t, 1][mod]! * 255),
		g: Math.round([t, 1, 1, q, p, p][mod]! * 255),
		b: Math.round([p, p, t, 1, 1, q][mod]! * 255)
	}
}

/** The original colour to frequency mapping, in Hz. */
function frequencyOf({ r, g, b }: Colour) {
	return Math.sqrt((r + (255 + g * g) + (255 * 255 + b * b * b)) * 0.5)
}

function wheelBitmap() {
	bitmap ??= new Promise<string>((resolve) => {
		const canvas = drawWheel()
		if (!canvas?.toBlob) {
			resolve("")
			return
		}
		canvas.toBlob((blob) => resolve(blob ? URL.createObjectURL(blob) : ""), "image/png")
	})
	return bitmap
}

function drawWheel() {
	const size = Math.round(RADIUS * 4)
	const canvas = document.createElement("canvas")
	canvas.width = canvas.height = size
	const context = canvas.getContext?.("2d")
	if (!context) {
		return
	}
	const image = context.createImageData(size, size)
	const scale = (RADIUS * 2) / size
	for (let y = 0, pixel = 0; y < size; ++y) {
		for (let x = 0; x < size; ++x, pixel += 4) {
			const px = HALF - RADIUS + (x + 0.5) * scale,
				py = HALF - RADIUS + (y + 0.5) * scale
			const { r, g, b } = colourAt(px, py)
			image.data[pixel] = r
			image.data[pixel + 1] = g
			image.data[pixel + 2] = b
			image.data[pixel + 3] = Math.hypot(px - HALF, py - HALF) <= RADIUS ? 255 : 0
		}
	}
	context.putImageData(image, 0, 0)
	return canvas
}

function rotatePoint(x: number, y: number, degrees: number) {
	const angle = (degrees * Math.PI) / 180
	const dx = x - HALF,
		dy = y - HALF
	return {
		x: HALF + dx * Math.cos(angle) - dy * Math.sin(angle),
		y: HALF + dx * Math.sin(angle) + dy * Math.cos(angle)
	}
}

function timecode(milliseconds: number) {
	const ms = Math.floor(milliseconds)
	let seconds = Math.floor(ms * 0.001)
	const hours = Math.floor(seconds / 3600)
	seconds -= hours * 3600
	const minutes = Math.floor(seconds / 60)
	seconds -= minutes * 60
	const pad = (value: number) => (value < 10 ? "0" : "") + value
	const tail = seconds < 10 ? String(ms) : String(ms).slice(-1)
	return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}:${tail}`
}

/**
 * Sound Wheel: drop notes on a colour wheel, their colour sets the pitch.
 * Every node owns a MIDI channel (counting up from `channel`) so pitch bend can
 * tune it to the exact frequency; `bend-range` must match the synth's range.
 */
export class SoundWheel extends PatchController implements InstrumentInterface {
	static observedAttributes = [
		...PatchController.observedAttributes,
		"group",
		"channel",
		"bend-range",
		"volume",
		"disabled",
		"muted"
	]
	declare addEventListener: (<K extends keyof InstrumentEventMap>(
		type: K,
		listener: (event: InstrumentEventMap[K]) => void,
		options?: boolean | AddEventListenerOptions
	) => void) &
		HTMLElement["addEventListener"]
	private root = this.attachShadow({ mode: "open" })
	private listeners?: AbortController
	private observer?: MutationObserver
	private nodes = new Map<number, WheelNode>()
	private drags = new Map<number, Drag>()
	private held = new Map<number, NoteDetail>()
	private activeNotes = new Set<number>()
	private keysDown = new Map<number, number>()
	private rotation = 0
	private nextNode = 0
	private lastHeld?: WheelNode
	private recording = false
	private recordStart = 0
	private recordTimer?: ReturnType<typeof setInterval>
	private feedbackTimer?: ReturnType<typeof setTimeout>

	get group() {
		return this.numberAttribute("group", 0, 0, 15)
	}
	set group(value: number) {
		this.setAttribute("group", String(range(value, 0, 15, "group", true)))
	}
	get channel() {
		return this.numberAttribute("channel", 0, 0, 15)
	}
	set channel(value: number) {
		this.setAttribute("channel", String(range(value, 0, 15, "channel", true)))
	}
	/** Pitch bend range of the receiving synth, in semitones. */
	get bendRange() {
		return this.numberAttribute("bend-range", 2, 1, 96)
	}
	set bendRange(value: number) {
		this.setAttribute("bend-range", String(range(value, 1, 96, "bend range", true)))
	}
	get volume() {
		const value = Number(this.getAttribute("volume") ?? 1)
		return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1
	}
	set volume(value: number) {
		this.setAttribute("volume", String(Math.max(0, Math.min(1, value))))
	}
	get disabled() {
		return this.hasAttribute("disabled")
	}
	set disabled(value: boolean) {
		this.toggleAttribute("disabled", value)
	}
	get muted() {
		return this.hasAttribute("muted")
	}
	set muted(value: boolean) {
		this.toggleAttribute("muted", value)
	}

	private numberAttribute(name: string, fallback: number, min: number, max: number) {
		const text = this.getAttribute(name)
		const value = text === null || !text.trim() ? fallback : Number(text)
		return Number.isInteger(value) && value >= min && value <= max ? value : fallback
	}

	private get svg() {
		return this.root.querySelector("svg")!
	}
	private layer(name: string) {
		return this.root.querySelector<SVGElement>(`[data-${name}]`)!
	}

	connectedCallback() {
		super.connectedCallback()
		if (!this.root.childElementCount) {
			this.render()
		}
		this.listeners?.abort()
		this.listeners = new AbortController()
		const options = { signal: this.listeners.signal }
		const svg = this.svg
		for (const type of [
			EVENT_POINTER_DOWN,
			EVENT_POINTER_MOVE,
			EVENT_POINTER_UP,
			EVENT_POINTER_CANCEL,
			EVENT_LOST_POINTER_CAPTURE
		] as const) {
			svg.addEventListener(type, (event) => this.handlePointer(event), options)
		}
		svg.addEventListener(
			EVENT_POINTER_LEAVE,
			(event) => {
				if (!this.drags.has(event.pointerId)) {
					this.hideTip()
				}
			},
			options
		)
		svg.addEventListener(
			EVENT_WHEEL,
			(event) => {
				if (this.disabled || !event.deltaY) {
					return
				}
				event.preventDefault()
				const delta = -Math.sign(event.deltaY)
				const volume = this.volume
				this.setVolume(volume < 0.1 ? volume + delta * 0.05 : volume + delta * 0.01)
			},
			{ ...options, passive: false }
		)
		this.root.addEventListener(
			EVENT_KEY_DOWN,
			(event) => this.keyPressed(event as KeyboardEvent),
			options
		)
		this.root.addEventListener(
			EVENT_KEY_UP,
			(event) => this.keyReleased(event as KeyboardEvent),
			options
		)
		window.addEventListener(EVENT_BLUR, () => this.releasePointers(), options)
		window.addEventListener(EVENT_PAGE_HIDE, () => this.releasePointers(), options)
		// The host's shared take marks the page while it records.
		this.observer?.disconnect()
		this.observer = new MutationObserver(() => this.syncRecording())
		this.observer.observe(document.body, { attributes: true, attributeFilter: ["class"] })
		this.syncRecording()
		this.update()
	}

	disconnectedCallback() {
		this.listeners?.abort()
		this.listeners = undefined
		this.observer?.disconnect()
		this.observer = undefined
		clearInterval(this.recordTimer)
		clearTimeout(this.feedbackTimer)
		this.recording = false
		dispatchInstrumentEvent(this, EVENT_INSTRUMENT_DISCONNECT, {})
		this.stop()
		this.clearActiveNotes()
	}

	attributeChangedCallback(name: string, previous: string | null, next: string | null) {
		if (previous === next) {
			return
		}
		if (name === "patch" || name === "program") {
			super.attributeChangedCallback(name, previous, next)
			return
		}
		if (!this.root.childElementCount) {
			return
		}
		if (name === "disabled" || name === "muted") {
			if (this.disabled || this.muted) {
				this.stop()
			}
			this.update()
		} else if (name === "volume") {
			for (const node of this.nodes.values()) {
				if (node.note !== undefined) {
					this.control(VOLUME_CONTROLLER, this.volume, node.address)
				}
			}
		} else {
			// Release on the old address and tuning before sounding on the new one.
			for (const node of this.nodes.values()) {
				this.silence(node, true)
			}
			for (const node of this.nodes.values()) {
				this.voice(node)
			}
		}
	}

	private render() {
		const hexagon = Array.from({ length: 6 }, (_, index) => {
			const angle = (index * Math.PI) / 3
			return `${ROTATOR_SIZE * Math.sin(angle)},${-ROTATOR_SIZE * Math.cos(angle)}`
		}).join(" ")
		this.root.innerHTML = `<style>${styles}</style><svg part="surface" viewBox="0 0 ${SIZE} ${SIZE}" tabindex="0" role="application" aria-label="Sound wheel">
			<text class="feedback" data-feedback x="0" y="${HALF + RADIUS + 10}"></text>
			<polygon class="rotator" data-rotator points="${hexagon}"/>
			<g class="wheel" data-wheel>
				<image data-bitmap x="${HALF - RADIUS}" y="${HALF - RADIUS}" width="${RADIUS * 2}" height="${RADIUS * 2}"/>
				<circle class="rim" cx="${HALF}" cy="${HALF}" r="${RADIUS}"/>
			</g>
			<g class="record" data-record transform="translate(${HALF + RADIUS - 36} ${HALF + RADIUS - 18})">
				<circle class="record-ring" r="14"/>
				<circle class="record-icon" data-record-icon r="10"/>
				<text class="record-label" data-record-label y="20">RECORD</text>
			</g>
			<g class="nodes" data-nodes></g>
			<g class="nodes" data-held></g>
			<g class="tip" data-tip visibility="hidden"><path/><text></text></g>
		</svg>`
		const image = this.layer("bitmap")
		void wheelBitmap().then((url) => url && image.setAttribute("href", url))
	}

	private update() {
		const svg = this.svg
		svg.setAttribute("tabindex", this.disabled ? "-1" : "0")
		svg.setAttribute("aria-disabled", String(this.disabled))
		this.layer("nodes").setAttribute("transform", `rotate(${this.rotation} ${HALF} ${HALF})`)
		const theta = ROTATOR_HOME - (this.rotation * Math.PI) / 180
		const rotator = this.layer("rotator")
		rotator.setAttribute(
			"transform",
			`translate(${HALF + RADIUS * Math.sin(theta)} ${HALF + RADIUS * Math.cos(theta)}) rotate(${this.rotation})`
		)
		rotator.toggleAttribute("data-hidden", !this.nodes.size)
		rotator.toggleAttribute(
			"data-active",
			[...this.drags.values()].some((drag) => "rotator" in drag)
		)
		svg.toggleAttribute(
			"data-dragging",
			[...this.drags.values()].some((drag) => "node" in drag)
		)
	}

	private point(event: PointerEvent) {
		const svg = this.svg
		const matrix = svg.getScreenCTM?.()
		if (matrix) {
			const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(
				matrix.inverse()
			)
			return { x: point.x, y: point.y }
		}
		const box = svg.getBoundingClientRect()
		const scale = SIZE / Math.min(box.width || SIZE, box.height || SIZE)
		return { x: (event.clientX - box.left) * scale, y: (event.clientY - box.top) * scale }
	}

	private handlePointer(event: PointerEvent) {
		const { pointerId: id, type } = event
		const drag = this.drags.get(id)
		if (type === EVENT_POINTER_DOWN) {
			if (this.disabled || this.muted || event.button !== 0 || drag) {
				return
			}
			const target = event.target as Element
			const point = this.point(event)
			let next: Drag | undefined
			if (target.closest("[data-record]")) {
				event.preventDefault()
				this.toggleRecording()
				return
			} else if (target.closest("[data-rotator]") && this.nodes.size) {
				next = { rotator: true }
			} else if (target.closest("[data-node]")) {
				const node = this.nodes.get(
					Number(target.closest<SVGElement>("[data-node]")!.dataset.node)
				)
				if (
					!node ||
					[...this.drags.values()].some((other) => "node" in other && other.node === node)
				) {
					return
				}
				if (event.timeStamp - node.lastDown < DOUBLE_TAP) {
					this.setTimbre(node, node.timbre + 1)
				}
				node.lastDown = event.timeStamp
				this.popOut(node)
				next = { node }
			} else if (target.closest("[data-wheel]")) {
				const node = this.createNode(point.x, point.y, 0, event.pointerType === "touch")
				if (!node) {
					return
				}
				node.lastDown = event.timeStamp
				next = { node }
			}
			if (!next) {
				return
			}
			event.preventDefault()
			this.svg.focus({ preventScroll: true })
			this.drags.set(id, next)
			this.svg.setPointerCapture(id)
			if ("node" in next) {
				this.lastHeld = next.node
				this.dragNode(next.node, point.x, point.y)
			} else {
				this.update()
			}
			return
		}
		if (type === EVENT_POINTER_MOVE) {
			if (drag && "node" in drag) {
				const { x, y } = this.point(event)
				this.dragNode(drag.node, x, y)
			} else if (drag) {
				const { x, y } = this.point(event)
				this.setRotation((-(Math.atan2(x - HALF, y - HALF) - ROTATOR_HOME) * 180) / Math.PI)
				const theta = ROTATOR_HOME - (this.rotation * Math.PI) / 180
				this.showTip(
					`${Math.floor(this.rotation)} Degrees`,
					HALF + RADIUS * Math.sin(theta),
					HALF + RADIUS * Math.cos(theta) - ROTATOR_SIZE
				)
			} else if (event.pointerType === "mouse") {
				this.hover(event.target as Element)
			}
			return
		}
		// pointerup, pointercancel or lostpointercapture
		if (!drag) {
			return
		}
		this.drags.delete(id)
		if (this.svg.hasPointerCapture?.(id)) {
			this.svg.releasePointerCapture(id)
		}
		if ("node" in drag) {
			this.dropNode(drag.node)
		}
		this.hideTip()
		this.update()
	}

	private hover(target: Element) {
		const element = target.closest<SVGElement>("[data-node]")
		const node = element && this.nodes.get(Number(element.dataset.node))
		if (node) {
			const { x, y } = this.absolute(node)
			this.showTip(`${Math.floor(node.frequency)}Hz`, x, y - NODE_RADIUS)
		} else if (target.closest("[data-record]")) {
			this.showTip(
				`Click to\n${this.recording ? "Stop" : "Start"} recording`,
				HALF + RADIUS - 36,
				HALF + RADIUS - 18 - 36
			)
		} else {
			this.hideTip()
		}
	}

	private absolute(node: WheelNode) {
		return node.held ? { x: node.x, y: node.y } : rotatePoint(node.x, node.y, this.rotation)
	}

	private createNode(x: number, y: number, timbre = 0, temporary = false) {
		if (!this.isConnected || this.disabled || this.muted) {
			return
		}
		const used = new Set([...this.nodes.values()].map((node) => node.slot))
		const slot = Array.from({ length: 16 }, (_, index) => index).find((n) => !used.has(n))
		if (slot === undefined) {
			return
		}
		const element = document.createElementNS(SVG, "g")
		const id = ++this.nextNode
		element.dataset.node = String(id)
		element.innerHTML = `<circle r="${NODE_RADIUS}"/>`
		const node: WheelNode = {
			id,
			x,
			y,
			held: true,
			temporary,
			removing: false,
			timbre: ((timbre % 4) + 4) % 4,
			slot,
			scale: 1,
			colour: "",
			frequency: 0,
			voice: 0,
			address: { group: 0, channel: 0 },
			bend: 0,
			lastDown: -Infinity,
			element
		}
		this.nodes.set(id, node)
		this.layer("held").append(element)
		this.voice(node)
		this.draw(node)
		this.update()
		return node
	}

	private destroyNode(node: WheelNode) {
		if (!this.nodes.delete(node.id)) {
			return
		}
		this.silence(node, true)
		node.element.remove()
		if (this.lastHeld === node) {
			this.lastHeld = undefined
		}
		for (const [pointer, drag] of this.drags) {
			if ("node" in drag && drag.node === node) {
				this.drags.delete(pointer)
				if (this.svg.hasPointerCapture?.(pointer)) {
					this.svg.releasePointerCapture(pointer)
				}
			}
		}
		this.update()
	}

	/** Lift a resting node off the wheel so it stops rotating while held. */
	private popOut(node: WheelNode) {
		if (node.held) {
			return
		}
		Object.assign(node, this.absolute(node), { held: true })
		this.layer("held").append(node.element)
	}

	private popIn(node: WheelNode) {
		if (!node.held) {
			return
		}
		Object.assign(node, rotatePoint(node.x, node.y, -this.rotation), { held: false })
		node.scale = 1
		this.layer("nodes").append(node.element)
		this.draw(node)
	}

	private dragNode(node: WheelNode, x: number, y: number) {
		const distance = Math.hypot(x - HALF, y - HALF)
		if (distance > FENCE) {
			x = HALF + ((x - HALF) * FENCE) / distance
			y = HALF + ((y - HALF) * FENCE) / distance
		}
		node.x = x
		node.y = y
		node.removing = Math.min(distance, FENCE) > RADIUS
		node.scale = node.removing ? SMALL : BIG
		this.voice(node)
		this.draw(node)
		this.showTip(
			node.removing ? "Remove" : `${Math.floor(node.frequency)}Hz`,
			x,
			y - NODE_RADIUS
		)
	}

	private dropNode(node: WheelNode) {
		if (this.lastHeld === node) {
			this.lastHeld = undefined
		}
		if (node.removing || node.temporary) {
			this.destroyNode(node)
		} else {
			this.popIn(node)
		}
	}

	private draw(node: WheelNode) {
		node.element.setAttribute(
			"transform",
			`translate(${node.x} ${node.y}) scale(${node.scale})`
		)
		node.element.style.fill = node.removing ? "rgb(255, 0, 0)" : node.colour
	}

	private address(node: WheelNode): MIDIAddress {
		return { group: this.group, channel: (this.channel + node.slot) % 16 }
	}

	/** Sound a node at its colour's frequency: nearest MIDI note plus pitch bend. */
	private voice(node: WheelNode) {
		const { x, y } = this.absolute(node)
		const colour = colourAt(x, y)
		node.colour = `rgb(${colour.r}, ${colour.g}, ${colour.b})`
		node.frequency = frequencyOf(colour)
		if (node.removing || this.disabled || this.muted || !this.isConnected) {
			this.silence(node)
			return
		}
		const pitch = 69 + 12 * Math.log2(node.frequency / 440)
		// Glide within the bend range; beyond it, retrigger on the nearest note.
		if (node.note === undefined || Math.abs(pitch - node.note) > this.bendRange) {
			this.silence(node)
			const address = (node.address = this.address(node))
			node.note = Math.max(0, Math.min(127, Math.round(pitch)))
			node.bend = NaN
			this.bend(node, pitch)
			this.control(VOLUME_CONTROLLER, this.volume, address)
			this.control(TIMBRE_CONTROLLER, node.timbre / 3, address)
			node.voice = ++voiceId
			this.sendNoteOn(node.note, VELOCITY, node.voice, address)
		} else {
			this.bend(node, pitch)
		}
	}

	private bend(node: WheelNode, pitch: number) {
		const value = Math.max(-1, Math.min(1, (pitch - node.note!) / this.bendRange))
		if (Math.abs(value - node.bend) > 1e-6 || Number.isNaN(node.bend)) {
			node.bend = value
			this.sendBend(value, node.address)
		}
	}

	private silence(node: WheelNode, reset = false) {
		if (node.note !== undefined) {
			this.sendNoteOff(node.voice)
			node.note = undefined
		}
		if (reset && node.bend !== 0) {
			node.bend = 0
			this.sendBend(0, node.address)
		}
	}

	private setTimbre(node: WheelNode, timbre: number) {
		node.timbre = ((timbre % 4) + 4) % 4
		if (node.note !== undefined) {
			this.control(TIMBRE_CONTROLLER, node.timbre / 3, node.address)
		}
	}

	private updateAll() {
		for (const node of this.nodes.values()) {
			if (!node.held) {
				this.voice(node)
				this.draw(node)
			}
		}
	}

	private setRotation(degrees: number) {
		this.rotation = ((degrees % 360) + 360) % 360
		this.update()
		this.updateAll()
	}

	/** Move every resting node towards (negative) or away from the centre. */
	private moveAll(amount: number) {
		for (const node of this.nodes.values()) {
			if (node.held) {
				continue
			}
			const dx = node.x - HALF,
				dy = node.y - HALF
			const angle = Math.atan2(dx, dy)
			const length = Math.max(0, Math.min(RADIUS, Math.hypot(dx, dy) + amount))
			node.x = HALF + length * Math.sin(angle)
			node.y = HALF + length * Math.cos(angle)
		}
		this.updateAll()
	}

	private removeAllNodes() {
		for (const node of [...this.nodes.values()]) {
			this.destroyNode(node)
		}
		this.feedbackText("Clear")
	}

	private setVolume(volume: number) {
		this.volume = Math.max(0, Math.min(1, volume))
		this.feedbackText(`Volume : ${Math.floor(this.volume * 100)}%`)
		this.dispatchEvent(new Event(EVENT_CHANGE))
	}

	// KEYBOARD ---------------------------------------------------------------

	private keyPressed(event: KeyboardEvent) {
		event.stopPropagation()
		if (this.disabled) {
			return
		}
		const code = event.keyCode
		if (!event.repeat) {
			this.keysDown.set(code, event.timeStamp)
		}
		if (code === 13) {
			event.preventDefault()
			this.removeAllNodes()
		} else if (code === 27) {
			this.clearAllMemory()
		} else if (code >= 37 && code <= 40) {
			event.preventDefault()
			if (code === 37 || code === 39) {
				this.setRotation(this.rotation + (code === 37 ? -1 : 1))
			} else {
				this.moveAll(code === 38 ? 1 : -1)
			}
		} else if (code === 32) {
			event.preventDefault()
			if (this.lastHeld && !event.repeat) {
				this.setTimbre(this.lastHeld, this.lastHeld.timbre + 1)
			}
		}
	}

	private keyReleased(event: KeyboardEvent) {
		event.stopPropagation()
		const code = event.keyCode
		const duration = event.timeStamp - (this.keysDown.get(code) ?? event.timeStamp)
		this.keysDown.delete(code)
		if (this.disabled || this.muted) {
			return
		}
		const last = [...this.nodes.values()].at(-1)
		if (code >= 48 && code <= 57) {
			this.loadPreset(code - 48)
		} else if (code === 32 && this.lastHeld) {
			return
		} else if (code === 8 || code === 46 || (code === 90 && event.ctrlKey)) {
			if (last) {
				this.destroyNode(last)
			}
		} else if ([9, 13, 16, 17, 18, 20, 27, 37, 38, 39, 40, 91, 92, 93].includes(code)) {
			return
		} else if (event.shiftKey || event.ctrlKey || event.altKey || duration > 500) {
			this.save(code)
		} else {
			this.saveOrLoad(code)
		}
	}

	// MEMORY -----------------------------------------------------------------

	private storage(): Storage | undefined {
		try {
			return window.localStorage ?? undefined
		} catch {
			return undefined
		}
	}

	private toJSON() {
		return JSON.stringify(
			[...this.nodes.values()].map((node): SavedNode => {
				const { x, y } = this.absolute(node)
				return {
					ratio: Math.hypot(x - HALF, y - HALF) / RADIUS,
					angle: Math.atan2(x - HALF, y - HALF),
					timbre: node.timbre
				}
			})
		)
	}

	private fromJSON(data: SavedNode[]) {
		for (const item of data) {
			const angle = Number(item.angle),
				distance = RADIUS * Math.min(1, Number(item.ratio))
			if (Number.isNaN(angle) || Number.isNaN(distance)) {
				continue
			}
			const node = this.createNode(
				HALF + distance * Math.sin(angle),
				HALF + distance * Math.cos(angle),
				Number(item.timbre) || 0
			)
			if (node) {
				this.popIn(node)
			}
		}
		this.update()
	}

	private read(key: string): SavedNode[] | undefined {
		try {
			const data = JSON.parse(this.storage()?.getItem(key) ?? "null")
			return Array.isArray(data) ? data : undefined
		} catch {
			return undefined
		}
	}

	private write(key: string, value: string | null) {
		try {
			if (value === null) {
				this.storage()?.removeItem(key)
			} else {
				this.storage()?.setItem(key, value)
			}
		} catch (error) {
			console.warn("Sound wheel could not store its memory bank", error)
		}
	}

	private saveOrLoad(bank: number) {
		const key = `${NAME_SPACE}data-${bank}`
		const data = this.read(key)
		if (data) {
			this.fromJSON(data)
			this.feedbackText(`Loaded from memory bank ${bank}`)
		} else {
			this.write(key, this.toJSON())
			this.feedbackText(`Saved to memory bank ${bank}`)
		}
	}

	private save(bank: number) {
		if (!this.nodes.size) {
			return
		}
		this.write(`${NAME_SPACE}data-${bank}`, this.toJSON())
		this.feedbackText(`Saved to Memory Bank ${bank}`)
	}

	private loadPreset(preset: number) {
		const data = PRESETS[preset]
		if (data) {
			this.fromJSON(data)
		}
		this.feedbackText(`Loaded preset ${preset}`)
	}

	private clearAllMemory() {
		const storage = this.storage()
		if (!storage) {
			return
		}
		try {
			for (const key of Object.keys(storage)) {
				if (key.startsWith(`${NAME_SPACE}data`)) {
					storage.removeItem(key)
				}
			}
		} catch (error) {
			console.warn("Sound wheel could not clear its memory banks", error)
		}
		this.feedbackText("Cleared All Memory Banks")
	}

	// FEEDBACK ---------------------------------------------------------------

	private feedbackText(text: string, clearAfterTime = true) {
		this.layer("feedback").textContent = text
		clearTimeout(this.feedbackTimer)
		if (clearAfterTime) {
			this.feedbackTimer = setTimeout(() => this.feedbackText(SUBTITLE, false), 2400)
		}
	}

	private showTip(text: string, x: number, y: number) {
		const tip = this.layer("tip")
		const label = tip.querySelector("text")!
		if (label.dataset.text !== text) {
			label.dataset.text = text
			label.replaceChildren(
				...text.split("\n").map((line, index) => {
					const span = document.createElementNS(SVG, "tspan")
					span.setAttribute("x", "0")
					span.setAttribute("dy", index ? "15" : "0")
					span.textContent = line
					return span
				})
			)
			const lines = text.split("\n")
			let width = 0
			try {
				for (const span of label.querySelectorAll("tspan")) {
					width = Math.max(width, span.getComputedTextLength())
				}
			} catch {
				width = 0
			}
			width ||= Math.max(...lines.map((line) => line.length)) * 8
			const w = width + 12,
				h = lines.length * 15 + 12
			label.setAttribute("y", String(-10 - h + 6 + 12))
			tip.querySelector("path")!.setAttribute(
				"d",
				`M${-w / 2} ${-10 - h}h${w}v${h}h${-(w / 2 - 5)}l-5 10l-5 -10h${-(w / 2 - 5)}z`
			)
		}
		tip.setAttribute("transform", `translate(${x} ${y})`)
		tip.setAttribute("visibility", "visible")
	}

	private hideTip() {
		this.layer("tip").setAttribute("visibility", "hidden")
	}

	// RECORD -----------------------------------------------------------------

	private toggleRecording() {
		const request = new CustomEvent(EVENT_RECORDER_TOGGLE, {
			bubbles: true,
			composed: true,
			cancelable: true
		})
		this.dispatchEvent(request)
		if (!request.defaultPrevented) {
			this.feedbackText("Add a Recorder output to record")
		}
	}

	private syncRecording() {
		const recording = document.body?.classList.contains("is-recording") ?? false
		if (recording === this.recording || !this.root.childElementCount) {
			return
		}
		this.recording = recording
		const label = this.layer("record-label")
		const icon = this.layer("record-icon")
		clearInterval(this.recordTimer)
		if (recording) {
			this.recordStart = Date.now()
			label.textContent = "*STOP*"
			this.feedbackText("Recording...")
			this.recordTimer = setInterval(() => {
				const duration = Date.now() - this.recordStart
				icon.setAttribute("transform", Math.floor(duration * 0.001) % 2 ? "" : "scale(1.2)")
				this.feedbackText(timecode(duration))
			}, 30)
		} else {
			label.textContent = "RECORD"
			icon.removeAttribute("transform")
			this.feedbackText(`${Math.floor((Date.now() - this.recordStart) * 0.1) * 0.01} seconds`)
		}
	}

	// INSTRUMENT EVENTS ----------------------------------------------------------

	private sendNoteOn(note: number, velocity: number, id: number, address: MIDIAddress) {
		const detail = noteDetail("noteOn", note, velocity, id, address)
		this.held.set(id, detail)
		dispatchInstrumentEvent(this, instrumentEvents.noteOn, detail)
	}

	private sendNoteOff(id: number) {
		const original = this.held.get(id)
		if (!original) {
			return
		}
		this.held.delete(id)
		dispatchInstrumentEvent(
			this,
			instrumentEvents.noteOff,
			noteDetail("noteOff", original.note, 0, id, original)
		)
	}

	private sendBend(value: number, address: MIDIAddress) {
		const value32 = Math.round(
			value < 0 ? (value + 1) * 0x80000000 : 0x80000000 + value * 0x7fffffff
		)
		const ump: UMP64 = Object.freeze([midi2Header(0xe, address), value32])
		dispatchInstrumentEvent(this, instrumentEvents.pitchBend, {
			...address,
			value,
			value32,
			ump
		})
	}

	private control(controller: number, value: number, address: MIDIAddress) {
		const value32 = Math.round(value * 0xffffffff)
		const ump: UMP64 = Object.freeze([
			(midi2Header(0xb, address) | (controller << 8)) >>> 0,
			value32
		])
		dispatchInstrumentEvent(this, CONTROL_CHANGE, {
			...address,
			controller,
			value,
			value32,
			ump
		})
	}

	/** Silent display API; the wheel does not draw host feedback. */
	setActiveNote(note: InstrumentNote | number, active = true) {
		const number = instrumentNote(note).noteNumber
		if (active) {
			this.activeNotes.add(number)
		} else {
			this.activeNotes.delete(number)
		}
	}

	setActiveNotes(notes: Iterable<InstrumentNote | number>) {
		this.activeNotes = new Set([...notes].map((note) => instrumentNote(note).noteNumber))
	}

	clearActiveNotes() {
		this.activeNotes.clear()
	}

	noteOn(note: InstrumentNote | number, velocity = 1, id = 0) {
		if (this.disabled || this.muted || !this.isConnected) {
			return
		}
		this.sendNoteOff(id)
		this.sendNoteOn(instrumentNote(note).noteNumber, velocity, id, {
			group: this.group,
			channel: this.channel
		})
	}

	noteOff(note: InstrumentNote | number, _velocity = 0, id = 0) {
		if (this.held.get(id)?.note.noteNumber === instrumentNote(note).noteNumber) {
			this.sendNoteOff(id)
		}
	}

	pitchBend(value: number) {
		range(value, -1, 1, "pitch bend")
		this.sendBend(value, { group: this.group, channel: this.channel })
	}

	controlChange(controller: number, value: number) {
		range(controller, 0, 119, "controller", true)
		range(value, 0, 1, "controller value")
		this.control(controller, value, { group: this.group, channel: this.channel })
	}

	private releasePointers() {
		for (const [pointer, drag] of [...this.drags]) {
			this.drags.delete(pointer)
			if (this.svg.hasPointerCapture?.(pointer)) {
				this.svg.releasePointerCapture(pointer)
			}
			if ("node" in drag) {
				this.dropNode(drag.node)
			}
		}
		if (this.root.childElementCount) {
			this.hideTip()
			this.update()
		}
	}

	stop() {
		if (!this.root.childElementCount) {
			return
		}
		this.releasePointers()
		for (const node of [...this.nodes.values()]) {
			this.destroyNode(node)
		}
		for (const id of [...this.held.keys()]) {
			this.sendNoteOff(id)
		}
	}
}

if (!customElements.get("sound-wheel")) {
	customElements.define("sound-wheel", SoundWheel)
}

declare global {
	interface HTMLElementTagNameMap {
		"sound-wheel": SoundWheel
	}
}
/**
 * Pixel Multiverse - WebSerial LED Controller
 * TypeScript port for controlling Pimoroni Plasma / Picade Max LED buttons and LED matrices via WebSerial.
 *
 * Protocol: 115200 baud, prefix "multiverse:data" + raw pixel bytes
 * Buttons: 4 bytes per LED (B, G, R, brightness) - brightness max 31
 * Matrix: 4 bytes per pixel (R, G, B, brightness) - reordered by colorOrder
 */

const PREFIX = new TextEncoder().encode("multiverse:data")

const BAUD_RATE = 115200
const COLOR_MASK = 0xff
const BRIGHTNESS_MASK = 0x1f

export const PICADE_MAX_BUTTON_FRAME_LEDS = 128
export const PICADE_MAX_BUTTON_LED_GROUP_SIZE = 4
export const PICADE_MAX_BUTTONS = 16
export const PICADE_MAX_LOGICAL_LEDS = PICADE_MAX_BUTTONS * PICADE_MAX_BUTTON_LED_GROUP_SIZE

// Display types
export const DISPLAY_GALACTIC_UNICORN = 0
export const DISPLAY_INTERSTATE75_128x32 = 1

const DISPLAY_SIZES: Record<number, readonly [number, number]> = {
	[DISPLAY_GALACTIC_UNICORN]: [53, 11],
	[DISPLAY_INTERSTATE75_128x32]: [128, 32]
}

// Color order permutations
export const COLOR_ORDER_RGB = [0, 1, 2] as const
export const COLOR_ORDER_RBG = [0, 2, 1] as const
export const COLOR_ORDER_GBR = [1, 2, 0] as const
export const COLOR_ORDER_GRB = [1, 0, 2] as const
export const COLOR_ORDER_BGR = [2, 1, 0] as const
export const COLOR_ORDER_BRG = [2, 0, 1] as const

export interface RGBlColor {
	red: number
	green: number
	blue: number
	brightness: number
}

export function RGBl(red: number, green: number, blue: number, brightness: number): RGBlColor {
	return { red, green, blue, brightness }
}

const OFF = RGBl(0, 0, 0, 0)
const nowMs = () => globalThis.performance?.now?.() ?? Date.now()

export interface SerialPortFilter {
	usbVendorId?: number
	usbProductId?: number
}

export interface SerialPortLike {
	getInfo(): { usbVendorId?: number; usbProductId?: number; path?: string }
	open(options: { baudRate: number }): Promise<void>
	close(): Promise<void>
	readable: ReadableStream<Uint8Array> | null
	writable: { getWriter(): { write(chunk: Uint8Array): Promise<void>; releaseLock(): void } } | null
}

type SerialEventName = "data" | "error" | "connect" | "disconnect" | "tx"
type SerialEventCallback = (data: unknown) => void

export class SerialDevice {
	#port: SerialPortLike | null = null
	#writer: { write(chunk: Uint8Array): Promise<void>; releaseLock(): void } | null = null
	#reader: ReadableStreamDefaultReader<Uint8Array> | null = null
	#readAbort: AbortController | null = null
	#connected = false
	#decoder = new TextDecoder()
	#listeners: Record<SerialEventName, SerialEventCallback[]> = {
		data: [],
		error: [],
		connect: [],
		disconnect: [],
		tx: []
	}
	#writeCount = 0
	#readCount = 0
	#lastError: string | null = null

	get connected(): boolean {
		return this.#connected
	}

	get stats() {
		return {
			connected: this.#connected,
			bytesWritten: this.#writeCount,
			bytesRead: this.#readCount,
			lastError: this.#lastError
		}
	}

	get portInfo() {
		if (!this.#port) {
			return null
		}
		const info = this.#port.getInfo()
		return {
			vendorId: info.usbVendorId,
			productId: info.usbProductId
		}
	}

	on(event: SerialEventName, callback: SerialEventCallback): this {
		if (this.#listeners[event]) {
			this.#listeners[event].push(callback)
		}
		return this
	}

	off(event: SerialEventName, callback: SerialEventCallback): this {
		if (this.#listeners[event]) {
			this.#listeners[event] = this.#listeners[event].filter((cb) => cb !== callback)
		}
		return this
	}

	#emit(event: SerialEventName, data: unknown) {
		if (this.#listeners[event]) {
			for (const cb of this.#listeners[event]) {
				cb(data)
			}
		}
	}

	async connect(filters?: readonly SerialPortFilter[]): Promise<void> {
		const serial = (navigator as Navigator & { serial?: { requestPort(options?: { filters?: readonly SerialPortFilter[] }): Promise<SerialPortLike> } }).serial
		if (!serial?.requestPort) {
			throw new Error("WebSerial is unavailable")
		}
		const port = await serial.requestPort({ filters })
		await this.connectPort(port)
	}

	async connectPort(port: SerialPortLike): Promise<void> {
		this.#port = port
		await this.#port.open({ baudRate: BAUD_RATE })
		this.#writer = this.#port.writable?.getWriter() ?? null
		this.#connected = true
		this.#writeCount = 0
		this.#readCount = 0
		this.#lastError = null

		const info = this.#port.getInfo()
		this.#emit("connect", {
			vendorId: info.usbVendorId,
			productId: info.usbProductId
		})

		void this.#startReading()
	}

	async disconnect(): Promise<void> {
		this.#connected = false
		if (this.#readAbort) {
			this.#readAbort.abort()
			this.#readAbort = null
		}
		if (this.#reader) {
			try {
				this.#reader.releaseLock()
			} catch {
				// ignore lock error
			}
			this.#reader = null
		}
		if (this.#writer) {
			this.#writer.releaseLock()
			this.#writer = null
		}
		if (this.#port) {
			await this.#port.close()
			this.#port = null
		}
		this.#emit("disconnect", null)
	}

	async #startReading(): Promise<void> {
		if (!this.#port?.readable) {
			return
		}
		this.#readAbort = new AbortController()

		try {
			this.#reader = this.#port.readable.getReader()
			while (this.#connected) {
				const { value, done } = await this.#reader.read()
				if (done) {
					break
				}
				if (value) {
					this.#readCount += value.length
					const text = this.#decoder.decode(value, { stream: true })
					this.#emit("data", { raw: value, text, length: value.length })
				}
			}
		} catch (error) {
			const err = error as Error
			if (err.name !== "AbortError") {
				this.#lastError = err.message
				this.#emit("error", { message: err.message, error: err })
			}
		} finally {
			if (this.#reader) {
				try {
					this.#reader.releaseLock()
				} catch {
					// ignore lock error
				}
				this.#reader = null
			}
		}
	}

	protected async _write(data: Uint8Array): Promise<void> {
		if (!this.#writer) {
			return
		}
		try {
			await this.#writer.write(data)
			this.#writeCount += data.length
			this.#emit("tx", { raw: data, length: data.length })
		} catch (error) {
			const err = error as Error
			this.#lastError = err.message
			this.#emit("error", { message: err.message, error: err })
		}
	}

	protected async _sendWithPrefix(buffer: Uint8Array): Promise<void> {
		const packet = new Uint8Array(PREFIX.length + buffer.length)
		packet.set(PREFIX, 0)
		packet.set(buffer, PREFIX.length)
		await this._write(packet)
	}

	async sendRaw(data: string | Uint8Array | ArrayLike<number>): Promise<void> {
		const bytes =
			typeof data === "string"
				? new TextEncoder().encode(data)
				: data instanceof Uint8Array
					? data
					: new Uint8Array(data)
		await this._write(bytes)
	}
}

export type PlasmaLedMode = "normal" | "blink" | "fade" | "flash" | "fade sweep"

export interface PlasmaLedModeOptions {
	colorTo?: RGBlColor
	colorFrom?: RGBlColor
	transitionTime?: number
}

export interface PlasmaButtonsOptions {
	refreshRate?: number
	packetLedCount?: number
	buttonLedGroupSize?: number
	buttonMap?: Record<string, number>
	coordMap?: Record<string, number>
}

class LEDStatus {
	mode: PlasmaLedMode = "normal"
	colorFrom: RGBlColor = OFF
	colorTo: RGBlColor = OFF
	transitionTime = 0
	holdTime = 0
	startedAt: number | null = null
}

export class PlasmaButtons extends SerialDevice {
	readonly numLeds: number
	readonly refreshRate: number
	readonly packetLedCount: number
	readonly packetByteLength: number
	readonly maxFrameRate: number
	readonly buttonMap: Record<string, number>
	readonly coordMap: Record<string, number>

	#ledBuffer: Uint8Array
	#transportBuffer: Uint8Array
	#ledStatuses: LEDStatus[]
	#frameOverrides: Map<number, RGBlColor>
	#rafId: number | null = null
	#writeInFlight = false
	#dirty = true
	#attractAbort: AbortController | null = null
	#buttonLedGroupSize: number

	constructor(
		numLeds: number,
		{
			refreshRate = 20,
			packetLedCount = numLeds,
			buttonLedGroupSize = PICADE_MAX_BUTTON_LED_GROUP_SIZE,
			buttonMap = {},
			coordMap = {}
		}: PlasmaButtonsOptions = {}
	) {
		super()
		this.numLeds = numLeds
		this.refreshRate = refreshRate
		this.packetLedCount = Math.max(numLeds, packetLedCount)
		this.packetByteLength = this.packetLedCount * 4
		this.maxFrameRate = Math.floor(BAUD_RATE / ((PREFIX.length + this.packetByteLength) * 10))
		this.buttonMap = buttonMap
		this.coordMap = coordMap
		this.#buttonLedGroupSize = buttonLedGroupSize
		this.#ledBuffer = new Uint8Array(this.packetByteLength)
		this.#transportBuffer = new Uint8Array(PREFIX.length + this.packetByteLength)
		this.#transportBuffer.set(PREFIX)
		this.#ledStatuses = Array.from({ length: numLeds }, () => new LEDStatus())
		this.#frameOverrides = new Map()
	}

	override async connect(filters?: readonly SerialPortFilter[]): Promise<void> {
		await super.connect(filters)
		this.#startRefreshLoop()
	}

	override async connectPort(port: SerialPortLike): Promise<void> {
		await super.connectPort(port)
		this.#startRefreshLoop()
	}

	override async disconnect(): Promise<void> {
		this.stopRefresh()
		this.stopAttractMode()
		this.clearFlashEffects()
		await super.disconnect()
	}

	setLedMode(
		ledNumber: number,
		mode: PlasmaLedMode,
		{ colorTo, colorFrom, transitionTime }: PlasmaLedModeOptions = {}
	): void {
		const status = this.#ledStatuses[ledNumber]
		if (!status) {
			return
		}
		status.mode = mode
		status.holdTime = 0
		status.startedAt = null

		if (mode === "normal") {
			status.colorTo = colorTo || OFF
		} else {
			if (colorTo) {
				status.colorTo = colorTo
			}
			if (colorFrom) {
				status.colorFrom = colorFrom
			}
			if (transitionTime != null) {
				status.transitionTime = transitionTime
			}
		}
		this.#dirty = true
	}

	setAllLeds(mode: PlasmaLedMode = "normal", options: PlasmaLedModeOptions = {}): void {
		for (let i = 0; i < this.numLeds; i++) {
			this.setLedMode(i, mode, options)
		}
	}

	setLedModeByCoord(
		coord: readonly [number, number],
		mode: PlasmaLedMode,
		options: PlasmaLedModeOptions = {}
	): void {
		const key = `${coord[0]},${coord[1]}`
		const ledNumber = this.coordMap[key]
		if (ledNumber != null) {
			this.setLedMode(ledNumber, mode, options)
		}
	}

	setButtonMode(
		buttonNumber: number,
		mode: PlasmaLedMode,
		options: PlasmaLedModeOptions = {}
	): void {
		const start = buttonNumber * this.#buttonLedGroupSize
		const end = start + this.#buttonLedGroupSize
		for (let i = start; i < end && i < this.numLeds; i++) {
			this.setLedMode(i, mode, options)
		}
	}

	setButtonModeByLabel(
		label: string,
		mode: PlasmaLedMode,
		options: PlasmaLedModeOptions = {}
	): void {
		const buttonNumber = this.buttonMap[label]
		if (buttonNumber != null) {
			this.setButtonMode(buttonNumber, mode, options)
		}
	}

	triggerLedFade(
		ledNumber: number,
		color: RGBlColor,
		{
			holdTime = 0,
			fadeTime = 0.35,
			colorFrom = OFF
		}: { holdTime?: number; fadeTime?: number; colorFrom?: RGBlColor } = {}
	): void {
		if (ledNumber < 0 || ledNumber >= this.numLeds) {
			return
		}
		const status = this.#ledStatuses[ledNumber]
		status.mode = "flash"
		status.colorFrom = color
		status.colorTo = colorFrom
		status.holdTime = Math.max(0, holdTime)
		status.transitionTime = Math.max(0, fadeTime)
		status.startedAt = null
		this.#dirty = true
	}

	triggerButtonFade(
		buttonNumber: number,
		color: RGBlColor,
		options: { holdTime?: number; fadeTime?: number; colorFrom?: RGBlColor } = {}
	): void {
		const start = buttonNumber * this.#buttonLedGroupSize
		const end = start + this.#buttonLedGroupSize
		for (let i = start; i < end && i < this.numLeds; i++) {
			this.triggerLedFade(i, color, options)
		}
	}

	triggerButtonFadeByLabel(
		label: string,
		color: RGBlColor,
		options: { holdTime?: number; fadeTime?: number; colorFrom?: RGBlColor } = {}
	): void {
		const buttonNumber = this.buttonMap[label]
		if (buttonNumber != null) {
			this.triggerButtonFade(buttonNumber, color, options)
		}
	}

	overrideLedFrame(ledNumber: number, color: RGBlColor): void {
		if (ledNumber < 0 || ledNumber >= this.numLeds) {
			return
		}
		this.#frameOverrides.set(ledNumber, color)
		this.#dirty = true
	}

	overrideButtonFrame(buttonNumber: number, color: RGBlColor): void {
		const start = buttonNumber * this.#buttonLedGroupSize
		const end = start + this.#buttonLedGroupSize
		for (let ledNumber = start; ledNumber < end && ledNumber < this.numLeds; ledNumber++) {
			this.overrideLedFrame(ledNumber, color)
		}
	}

	clearFlashEffects(now = nowMs()): void {
		for (let i = 0; i < this.numLeds; i++) {
			const status = this.#ledStatuses[i]
			if (status.mode !== "flash") {
				continue
			}
			status.mode = "normal"
			status.colorTo = this.#calculateFlashColor(status, now)
			status.colorFrom = OFF
			status.holdTime = 0
			status.transitionTime = 0
			status.startedAt = null
		}
		this.#dirty = true
	}

	#calculateColor(ledNumber: number, now: number): RGBlColor {
		const s = this.#ledStatuses[ledNumber]
		if (s.startedAt == null) {
			s.startedAt = now
		}
		const elapsed = Math.max(0, (now - s.startedAt) / 1000)

		if (s.mode === "normal") {
			return s.colorTo
		}

		const transitionTime = Math.max(0, s.transitionTime)

		if (s.mode === "blink") {
			if (transitionTime === 0) {
				return s.colorTo
			}
			return elapsed % transitionTime < transitionTime / 2 ? s.colorTo : s.colorFrom
		}

		if (s.mode === "fade") {
			if (transitionTime === 0 || elapsed >= transitionTime) {
				this.setLedMode(ledNumber, "normal", { colorTo: s.colorTo })
				return s.colorTo
			}
			return this.#lerpColor(s.colorFrom, s.colorTo, elapsed / transitionTime)
		}

		if (s.mode === "flash") {
			const color = this.#calculateFlashColor(s, now)
			if (elapsed >= s.holdTime + transitionTime) {
				this.setLedMode(ledNumber, "normal", { colorTo: s.colorTo })
				return s.colorTo
			}
			return color
		}

		if (s.mode === "fade sweep") {
			if (transitionTime === 0) {
				return s.colorFrom
			}
			const cyclePosition = elapsed % transitionTime
			const half = transitionTime / 2
			const ratio =
				cyclePosition < half
					? cyclePosition / half
					: (transitionTime - cyclePosition) / half
			return this.#lerpColor(s.colorFrom, s.colorTo, ratio)
		}

		return s.colorTo
	}

	#calculateFlashColor(status: LEDStatus, now: number): RGBlColor {
		if (status.startedAt == null) {
			status.startedAt = now
		}
		const elapsed = Math.max(0, (now - status.startedAt) / 1000)
		if (elapsed <= status.holdTime) {
			return status.colorFrom
		}
		if (status.transitionTime <= 0) {
			return status.colorTo
		}
		const fadeProgress = Math.min(1, (elapsed - status.holdTime) / status.transitionTime)
		return this.#lerpColor(status.colorFrom, status.colorTo, fadeProgress)
	}

	#lerpColor(from: RGBlColor, to: RGBlColor, ratio: number): RGBlColor {
		return RGBl(
			Math.trunc(from.red + (to.red - from.red) * ratio),
			Math.trunc(from.green + (to.green - from.green) * ratio),
			Math.trunc(from.blue + (to.blue - from.blue) * ratio),
			Math.trunc(from.brightness + (to.brightness - from.brightness) * ratio)
		)
	}

	#updateLedColors(now: number): boolean {
		let changed = false
		for (let i = 0; i < this.numLeds; i++) {
			const color = this.#frameOverrides.get(i) ?? this.#calculateColor(i, now)
			this.#frameOverrides.delete(i)
			const idx = i * 4
			const blue = color.blue & COLOR_MASK
			const green = color.green & COLOR_MASK
			const red = color.red & COLOR_MASK
			const brightness = color.brightness & BRIGHTNESS_MASK
			if (
				this.#ledBuffer[idx] === blue &&
				this.#ledBuffer[idx + 1] === green &&
				this.#ledBuffer[idx + 2] === red &&
				this.#ledBuffer[idx + 3] === brightness
			) {
				continue
			}
			this.#ledBuffer[idx] = blue
			this.#ledBuffer[idx + 1] = green
			this.#ledBuffer[idx + 2] = red
			this.#ledBuffer[idx + 3] = brightness
			changed = true
		}
		return changed
	}

	async writeToDisplay(now = nowMs()): Promise<boolean> {
		const changed = this.#updateLedColors(now)
		if (!changed && !this.#dirty) {
			return false
		}
		this.#dirty = false
		this.#transportBuffer.set(this.#ledBuffer, PREFIX.length)
		await this._write(this.#transportBuffer)
		return true
	}

	getPreviewBuffer(now = nowMs()): Uint8Array {
		this.#updateLedColors(now)
		return this.#ledBuffer
	}

	getPacket(now = nowMs()): Uint8Array {
		const buffer = this.getPreviewBuffer(now)
		const packet = new Uint8Array(PREFIX.length + buffer.length)
		packet.set(PREFIX, 0)
		packet.set(buffer, PREFIX.length)
		return packet
	}

	#startRefreshLoop() {
		if (typeof requestAnimationFrame !== "function") {
			return
		}
		const interval = 1000 / Math.min(this.refreshRate, this.maxFrameRate)
		let last = -Infinity

		const loop = (now: number) => {
			this.#rafId = requestAnimationFrame(loop)
			if (this.#writeInFlight || now - last < interval) {
				return
			}
			last = now
			this.#writeInFlight = true
			void this.writeToDisplay(now).finally(() => {
				this.#writeInFlight = false
			})
		}

		this.#rafId = requestAnimationFrame(loop)
	}

	stopRefresh(): void {
		if (this.#rafId != null && typeof cancelAnimationFrame === "function") {
			cancelAnimationFrame(this.#rafId)
			this.#rafId = null
		}
	}

	async startAttractMode(
		patternQueue: Array<[string, Record<string, unknown>]>
	): Promise<void> {
		this.stopAttractMode()
		const controller = new AbortController()
		this.#attractAbort = controller

		const patterns: Record<string, (p: Record<string, unknown>) => Promise<void>> = {
			linear: (p) => this.#patternLinear(p, controller.signal),
			radial: (p) => this.#patternRadial(p, controller.signal),
			circular: (p) => this.#patternCircular(p, controller.signal)
		}

		let index = 0
		while (!controller.signal.aborted && patternQueue.length) {
			const [name, params] = patternQueue[index]
			const fn = patterns[name]
			if (fn) {
				await fn(params)
			}
			index = (index + 1) % patternQueue.length
		}
	}

	stopAttractMode(): void {
		if (this.#attractAbort) {
			this.#attractAbort.abort()
			this.#attractAbort = null
		}
	}

	get attractModeActive(): boolean {
		return Boolean(this.#attractAbort && !this.#attractAbort.signal.aborted)
	}

	async #delay(ms: number, signal: AbortSignal): Promise<void> {
		return new Promise<void>((resolve, reject) => {
			if (signal.aborted) {
				reject(new DOMException("Aborted", "AbortError"))
				return
			}
			const id = setTimeout(resolve, ms)
			signal.addEventListener(
				"abort",
				() => {
					clearTimeout(id)
					reject(new DOMException("Aborted", "AbortError"))
				},
				{ once: true }
			)
		}).catch((error) => {
			if ((error as Error).name !== "AbortError") {
				throw error
			}
		})
	}

	async #patternLinear(
		{
			direction,
			colorOn = RGBl(31, 31, 31, 5),
			colorOff,
			delay = 50
		}: Record<string, unknown>,
		signal: AbortSignal
	) {
		const coords = Object.keys(this.coordMap).map((k) => k.split(",").map(Number))
		const xs = [...new Set(coords.map((c) => c[0]))].sort((a, b) => a - b)
		const ys = [...new Set(coords.map((c) => c[1]))].sort((a, b) => a - b)

		let outerRange: number[]
		let innerRange: number[]
		let outerIdx: 0 | 1
		let innerIdx: 0 | 1
		if (direction === "left_to_right" || direction === "right_to_left") {
			outerRange = direction === "right_to_left" ? [...xs].reverse() : xs
			innerRange = ys
			outerIdx = 0
			innerIdx = 1
		} else {
			outerRange = direction === "bottom_to_top" ? [...ys].reverse() : ys
			innerRange = xs
			outerIdx = 1
			innerIdx = 0
		}

		if (colorOff) {
			this.setAllLeds("normal", { colorTo: colorOff as RGBlColor })
		}

		for (const outer of outerRange) {
			if (signal.aborted) {
				return
			}
			for (const inner of innerRange) {
				const coord: [number, number] = [0, 0]
				coord[outerIdx] = outer
				coord[innerIdx] = inner
				this.setLedModeByCoord(coord, "normal", { colorTo: colorOn as RGBlColor })
			}
			await this.#delay(Number(delay), signal)
		}
		await this.#delay(200, signal)
	}

	async #patternCircular(
		{
			direction,
			colorOn = RGBl(31, 31, 31, 5),
			colorOff = OFF,
			delay = 50
		}: Record<string, unknown>,
		signal: AbortSignal
	) {
		const coords = Object.keys(this.coordMap).map((k) => k.split(",").map(Number))
		if (!coords.length) {
			return
		}
		const xs = coords.map((c) => c[0])
		const ys = coords.map((c) => c[1])
		const cx = (Math.min(...xs) + Math.max(...xs)) / 2
		const cy = (Math.min(...ys) + Math.max(...ys)) / 2

		const withDist = coords.map((c) => ({
			coord: [c[0], c[1]] as [number, number],
			dist: Math.hypot(c[0] - cx, c[1] - cy)
		}))
		const maxDist = Math.max(...withDist.map((d) => d.dist))
		const steps = Math.floor(maxDist) + 1
		const range =
			direction === "inward"
				? Array.from({ length: steps }, (_, i) => steps - 1 - i)
				: Array.from({ length: steps }, (_, i) => i)

		if (colorOff) {
			this.setAllLeds("normal", { colorTo: colorOff as RGBlColor })
		}

		for (const step of range) {
			if (signal.aborted) {
				return
			}
			for (const { coord, dist } of withDist) {
				if (Math.floor(dist) === step) {
					this.setLedModeByCoord(coord, "normal", { colorTo: colorOn as RGBlColor })
				}
			}
			await this.#delay(Number(delay), signal)
		}
	}

	async #patternRadial(
		{
			direction,
			colorOn = RGBl(31, 31, 0, 5),
			colorOff = OFF,
			delay = 50
		}: Record<string, unknown>,
		signal: AbortSignal
	) {
		const coords = Object.keys(this.coordMap).map((k) => k.split(",").map(Number))
		if (!coords.length) {
			return
		}
		const xs = coords.map((c) => c[0])
		const ys = coords.map((c) => c[1])
		const cx = (Math.min(...xs) + Math.max(...xs)) / 2
		const cy = (Math.min(...ys) + Math.max(...ys)) / 2

		const withAngle = coords.map((c) => ({
			coord: [c[0], c[1]] as [number, number],
			angle: (Math.atan2(c[1] - cy, c[0] - cx) + 2 * Math.PI) % (2 * Math.PI)
		}))

		withAngle.sort((a, b) =>
			direction === "anticlockwise" ? b.angle - a.angle : a.angle - b.angle
		)

		if (colorOff) {
			this.setAllLeds("normal", { colorTo: colorOff as RGBlColor })
		}

		for (const { coord } of withAngle) {
			if (signal.aborted) {
				return
			}
			this.setLedModeByCoord(coord, "normal", { colorTo: colorOn as RGBlColor })
			await this.#delay(Number(delay), signal)
		}
	}
}

export class LedMatrix extends SerialDevice {
	readonly width: number
	readonly height: number
	readonly colorOrder: readonly [number, number, number]
	readonly displayBuffer: Uint8Array

	constructor({
		display = DISPLAY_GALACTIC_UNICORN,
		colorOrder = COLOR_ORDER_RGB
	}: {
		display?: number
		colorOrder?: readonly [number, number, number]
	} = {}) {
		super()
		const [w, h] = DISPLAY_SIZES[display] ?? DISPLAY_SIZES[DISPLAY_GALACTIC_UNICORN]
		this.width = w
		this.height = h
		this.colorOrder = colorOrder
		this.displayBuffer = new Uint8Array(w * h * 4)
	}

	setPixel(x: number, y: number, color: RGBlColor): void {
		if (x < 0 || x >= this.width || y < 0 || y >= this.height) {
			return
		}
		const idx = (x + y * this.width) * 4
		this.displayBuffer[idx] = color.red
		this.displayBuffer[idx + 1] = color.green
		this.displayBuffer[idx + 2] = color.blue
		this.displayBuffer[idx + 3] = color.brightness
	}

	getPixel(x: number, y: number): RGBlColor {
		if (x < 0 || x >= this.width || y < 0 || y >= this.height) {
			return OFF
		}
		const idx = (x + y * this.width) * 4
		return RGBl(
			this.displayBuffer[idx],
			this.displayBuffer[idx + 1],
			this.displayBuffer[idx + 2],
			this.displayBuffer[idx + 3]
		)
	}

	fill(color: RGBlColor): void {
		for (let i = 0; i < this.displayBuffer.length; i += 4) {
			this.displayBuffer[i] = color.red
			this.displayBuffer[i + 1] = color.green
			this.displayBuffer[i + 2] = color.blue
			this.displayBuffer[i + 3] = color.brightness
		}
	}

	clear(): void {
		this.displayBuffer.fill(0)
	}

	#translateBuffer(): Uint8Array {
		const out = new Uint8Array(this.displayBuffer.length)
		const [r, g, b] = this.colorOrder
		for (let i = 0; i < this.displayBuffer.length; i += 4) {
			out[i] = this.displayBuffer[i + r]
			out[i + 1] = this.displayBuffer[i + g]
			out[i + 2] = this.displayBuffer[i + b]
			out[i + 3] = this.displayBuffer[i + 3]
		}
		return out
	}

	getPreviewBuffer(): Uint8Array {
		return this.#translateBuffer()
	}

	getPacket(): Uint8Array {
		const buffer = this.getPreviewBuffer()
		const packet = new Uint8Array(PREFIX.length + buffer.length)
		packet.set(PREFIX, 0)
		packet.set(buffer, PREFIX.length)
		return packet
	}

	async writeToDisplay(): Promise<void> {
		await this._sendWithPrefix(this.getPreviewBuffer())
	}

	drawImageData(imageData: ImageData, brightness = 127): void {
		for (let y = 0; y < this.height && y < imageData.height; y++) {
			for (let x = 0; x < this.width && x < imageData.width; x++) {
				const srcIdx = (x + y * imageData.width) * 4
				const r = imageData.data[srcIdx]
				const g = imageData.data[srcIdx + 1]
				const b = imageData.data[srcIdx + 2]
				const a = imageData.data[srcIdx + 3]

				if (a > 0) {
					const blend = a / 255
					const current = this.getPixel(x, y)
					this.setPixel(
						x,
						y,
						RGBl(
							Math.round(r * blend + current.red * (1 - blend)),
							Math.round(g * blend + current.green * (1 - blend)),
							Math.round(b * blend + current.blue * (1 - blend)),
							brightness
						)
					)
				}
			}
		}
	}

	drawCanvas(canvas: HTMLCanvasElement, brightness = 127): void {
		const offscreen = document.createElement("canvas")
		offscreen.width = this.width
		offscreen.height = this.height
		const ctx = offscreen.getContext("2d")
		if (!ctx) {
			return
		}
		ctx.drawImage(canvas, 0, 0, this.width, this.height)
		this.drawImageData(ctx.getImageData(0, 0, this.width, this.height), brightness)
	}
}

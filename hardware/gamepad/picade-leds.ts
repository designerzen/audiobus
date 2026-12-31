import {
	PICADE_MAX_BUTTON_FRAME_LEDS,
	PICADE_MAX_BUTTON_LED_GROUP_SIZE,
	PICADE_MAX_BUTTONS,
	PlasmaButtons,
	RGBl
} from "./picade-max-input.ts"
import type { RGBlColor, SerialPortFilter, SerialPortLike } from "./picade-max-input.ts"
import { PICADE_MAX_USB_IDS } from "./picade-max-interface.ts"

export const PICADE_DEFAULT_FILTERS: readonly SerialPortFilter[] = Object.freeze(
	PICADE_MAX_USB_IDS.map(({ vendorId, productId }) => ({
		usbVendorId: vendorId,
		usbProductId: productId
	}))
)

export { PICADE_MAX_BUTTONS, PICADE_MAX_BUTTON_FRAME_LEDS, PICADE_MAX_BUTTON_LED_GROUP_SIZE }

export type PicadeColorInput =
	| null
	| undefined
	| string
	| readonly [number?, number?, number?, number?]
	| Partial<RGBlColor>
	| { r?: number; g?: number; b?: number; brightness?: number }

export type ElectronSerialPortsResolver = (
	filters?: readonly SerialPortFilter[]
) => Promise<SerialPortLike[]>

let electronSerialPortsResolver: ElectronSerialPortsResolver | null = null

export const setElectronPicadeSerialPortsResolver = (
	resolver: ElectronSerialPortsResolver | null
): void => {
	electronSerialPortsResolver = resolver
}

const OFF = RGBl(0, 0, 0, 0)

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value))
}

function normalizeColor(color: PicadeColorInput, brightness = 31): RGBlColor {
	if (color == null) {
		return OFF
	}

	if (typeof color === "string") {
		const hex = color.trim().replace(/^#/, "")
		if (!/^[\da-fA-F]{6}$/.test(hex)) {
			throw new Error(`Invalid color string "${color}"`)
		}
		const value = parseInt(hex, 16)
		return RGBl(
			(value >> 16) & 0xff,
			(value >> 8) & 0xff,
			value & 0xff,
			clamp(brightness, 0, 31)
		)
	}

	if (Array.isArray(color)) {
		const [red = 0, green = 0, blue = 0, level = brightness] = color
		return RGBl(
			clamp(red, 0, 255),
			clamp(green, 0, 255),
			clamp(blue, 0, 255),
			clamp(level, 0, 31)
		)
	}

	if (typeof color === "object") {
		const obj = color as Partial<RGBlColor> & { r?: number; g?: number; b?: number }
		const red = obj.red ?? obj.r ?? 0
		const green = obj.green ?? obj.g ?? 0
		const blue = obj.blue ?? obj.b ?? 0
		const level = obj.brightness ?? brightness
		return RGBl(
			clamp(red, 0, 255),
			clamp(green, 0, 255),
			clamp(blue, 0, 255),
			clamp(level, 0, 31)
		)
	}

	throw new Error("Unsupported color value")
}

function toLedIndex(buttonIndex: number, ledIndex: number, buttonCount: number): number {
	if (!Number.isInteger(buttonIndex) || buttonIndex < 0 || buttonIndex >= buttonCount) {
		throw new RangeError(`buttonIndex must be between 0 and ${buttonCount - 1}`)
	}
	if (
		!Number.isInteger(ledIndex) ||
		ledIndex < 0 ||
		ledIndex >= PICADE_MAX_BUTTON_LED_GROUP_SIZE
	) {
		throw new RangeError(
			`ledIndex must be between 0 and ${PICADE_MAX_BUTTON_LED_GROUP_SIZE - 1}`
		)
	}
	return buttonIndex * PICADE_MAX_BUTTON_LED_GROUP_SIZE + ledIndex
}

export function isPicadeSerialPort(
	port: SerialPortLike | null | undefined,
	filters: readonly SerialPortFilter[] = PICADE_DEFAULT_FILTERS
): boolean {
	const info = port?.getInfo?.()
	if (!info) {
		return false
	}
	return filters.some(
		(filter) =>
			info.usbVendorId === filter.usbVendorId && info.usbProductId === filter.usbProductId
	)
}

export interface PicadeLedsOptions {
	refreshRate?: number
	brightness?: number
	buttonCount?: number
}

export class PicadeLeds {
	#buttons: PlasmaButtons
	#defaultBrightness: number
	#buttonCount: number

	constructor({
		refreshRate = 20,
		brightness = 31,
		buttonCount = PICADE_MAX_BUTTONS
	}: PicadeLedsOptions = {}) {
		if (!Number.isInteger(buttonCount) || buttonCount < 1) {
			throw new RangeError("buttonCount must be a positive integer")
		}
		this.#buttonCount = buttonCount
		this.#buttons = new PlasmaButtons(buttonCount * PICADE_MAX_BUTTON_LED_GROUP_SIZE, {
			refreshRate,
			packetLedCount: PICADE_MAX_BUTTON_FRAME_LEDS
		})
		this.#defaultBrightness = clamp(brightness, 0, 31)
	}

	get connected(): boolean {
		return this.#buttons.connected
	}

	get refreshRate(): number {
		return this.#buttons.refreshRate
	}

	get defaultBrightness(): number {
		return this.#defaultBrightness
	}

	get transportLedCount(): number {
		return this.#buttons.packetLedCount
	}

	on(event: "data" | "error" | "connect" | "disconnect" | "tx", callback: (data: unknown) => void): this {
		this.#buttons.on(event, callback)
		return this
	}

	off(event: "data" | "error" | "connect" | "disconnect" | "tx", callback: (data: unknown) => void): this {
		this.#buttons.off(event, callback)
		return this
	}

	async connect(filters: readonly SerialPortFilter[] = PICADE_DEFAULT_FILTERS): Promise<this> {
		await this.#buttons.connect(filters)
		return this
	}

	async connectPaired(
		filters: readonly SerialPortFilter[] = PICADE_DEFAULT_FILTERS
	): Promise<boolean> {
		if (electronSerialPortsResolver) {
			const electronPorts = await electronSerialPortsResolver(filters)
			if (electronPorts.length) {
				await this.connectPort(electronPorts[0])
				return true
			}
		}
		const serial =
			typeof navigator !== "undefined"
				? (navigator as Navigator & { serial?: { getPorts?(): Promise<SerialPortLike[]> } })
						.serial
				: undefined
		const ports = (await serial?.getPorts?.()) ?? []
		const port = ports.find((candidate) => isPicadeSerialPort(candidate, filters))
		if (!port) {
			return false
		}
		await this.connectPort(port)
		return true
	}

	async connectPort(port: SerialPortLike): Promise<this> {
		await this.#buttons.connectPort(port)
		return this
	}

	async disconnect(): Promise<this> {
		await this.#buttons.disconnect()
		return this
	}

	setLed(
		buttonIndex: number,
		ledIndex: number,
		color: PicadeColorInput,
		{ brightness = this.#defaultBrightness }: { brightness?: number } = {}
	): this {
		const ledNumber = toLedIndex(buttonIndex, ledIndex, this.#buttonCount)
		this.#buttons.setLedMode(ledNumber, "normal", {
			colorTo: normalizeColor(color, brightness)
		})
		return this
	}

	setButton(
		buttonIndex: number,
		color: PicadeColorInput,
		{ brightness = this.#defaultBrightness }: { brightness?: number } = {}
	): this {
		const normalized = normalizeColor(color, brightness)
		for (let ledIndex = 0; ledIndex < PICADE_MAX_BUTTON_LED_GROUP_SIZE; ledIndex++) {
			this.setLed(buttonIndex, ledIndex, normalized)
		}
		return this
	}

	fadeLed(
		buttonIndex: number,
		ledIndex: number,
		fromColor: PicadeColorInput,
		toColor: PicadeColorInput = null,
		{
			duration = 0.35,
			brightness = this.#defaultBrightness
		}: { duration?: number; brightness?: number } = {}
	): this {
		const ledNumber = toLedIndex(buttonIndex, ledIndex, this.#buttonCount)
		this.#buttons.setLedMode(ledNumber, "fade", {
			colorFrom: normalizeColor(fromColor, brightness),
			colorTo: normalizeColor(toColor, brightness),
			transitionTime: duration
		})
		return this
	}

	flashLed(
		buttonIndex: number,
		ledIndex: number,
		color: PicadeColorInput,
		{
			holdTime = 0,
			fadeTime = 0.35,
			brightness = this.#defaultBrightness
		}: { holdTime?: number; fadeTime?: number; brightness?: number } = {}
	): this {
		const ledNumber = toLedIndex(buttonIndex, ledIndex, this.#buttonCount)
		this.#buttons.triggerLedFade(ledNumber, normalizeColor(color, brightness), {
			holdTime,
			fadeTime
		})
		return this
	}

	pulseLed(
		buttonIndex: number,
		ledIndex: number,
		color: PicadeColorInput,
		{
			fromColor = null,
			duration = 0.7,
			brightness = this.#defaultBrightness
		}: { fromColor?: PicadeColorInput; duration?: number; brightness?: number } = {}
	): this {
		const ledNumber = toLedIndex(buttonIndex, ledIndex, this.#buttonCount)
		this.#buttons.setLedMode(ledNumber, "fade sweep", {
			colorFrom: normalizeColor(fromColor, brightness),
			colorTo: normalizeColor(color, brightness),
			transitionTime: duration
		})
		return this
	}

	overrideButtonFrame(
		buttonIndex: number,
		color: PicadeColorInput,
		{ brightness = this.#defaultBrightness }: { brightness?: number } = {}
	): this {
		this.#buttons.overrideButtonFrame(buttonIndex, normalizeColor(color, brightness))
		return this
	}

	fadeButton(
		buttonIndex: number,
		fromColor: PicadeColorInput,
		toColor: PicadeColorInput = null,
		options: { duration?: number; brightness?: number } = {}
	): this {
		for (let ledIndex = 0; ledIndex < PICADE_MAX_BUTTON_LED_GROUP_SIZE; ledIndex++) {
			this.fadeLed(buttonIndex, ledIndex, fromColor, toColor, options)
		}
		return this
	}

	clear(): this {
		this.#buttons.setAllLeds("normal", { colorTo: OFF })
		return this
	}

	getPacket(now?: number): Uint8Array {
		return this.#buttons.getPacket(now)
	}

	getPreviewBuffer(now?: number): Uint8Array {
		return this.#buttons.getPreviewBuffer(now)
	}

	async write(): Promise<this> {
		await this.#buttons.writeToDisplay()
		return this
	}
}

export function picadeColor(color: PicadeColorInput, brightness = 31): RGBlColor {
	return normalizeColor(color, brightness)
}

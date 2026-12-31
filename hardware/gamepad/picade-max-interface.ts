import GamePad, {
	BUTTON_A,
	BUTTON_B,
	BUTTON_LB,
	BUTTON_LT,
	BUTTON_RB,
	BUTTON_RT,
	BUTTON_X,
	BUTTON_Y,
	getGamePads
} from "./gamepad.ts"

export const PICADE_MAX_BUTTON_COUNT = 8
export const PICADE_MAX_USB_VENDOR_ID = 0x2e8a
export const PICADE_MAX_USB_PRODUCT_ID = 0x1098
export const PICADE_MAX_ALTERNATE_USB_VENDOR_ID = 0xcafe
export const PICADE_MAX_ALTERNATE_USB_PRODUCT_ID = 0x400d

export const PICADE_MAX_USB_IDS = Object.freeze([
	{
		vendorId: PICADE_MAX_USB_VENDOR_ID,
		productId: PICADE_MAX_USB_PRODUCT_ID
	},
	{
		vendorId: PICADE_MAX_ALTERNATE_USB_VENDOR_ID,
		productId: PICADE_MAX_ALTERNATE_USB_PRODUCT_ID
	}
] as const)

export const PICADE_MAX_USB_VENDOR_NAME = "Raspberry Pi (Trading) Ltd"
export const PICADE_MAX_MANUFACTURER = "Pimoroni Ltd"
export const PICADE_MAX_PRODUCT_NAME = "Picade Max Input"

export interface PicadeMaxGamepadInfo {
	vendorId: number
	productId: number
	usbVendorName: string
	manufacturer: string
	productName: string
}

export interface PicadeMaxButtonEvent {
	button: number
	pressed: boolean
	gamepadIndex: number
}

export interface PicadeMaxConnectionEvent {
	connected: boolean
	name: string | null
	index?: number | null
	device?: PicadeMaxGamepadInfo | null
	source: "gamepad"
}

function parseUsbIdPart(value: string | undefined): number | null {
	if (!value) {
		return null
	}
	return parseInt(String(value).replace(/^0x/i, ""), 16)
}

function parseUsbId(id = ""): { vendorId: number; productId: number } | null {
	const vendor =
		id.match(/(?:vendor|vid)(?:\s*id)?\s*:?\s*(0x)?([\da-f]+)/i) ??
		id.match(/\bvid[_\s-]*(0x)?([\da-f]+)/i)
	const product =
		id.match(/(?:product|pid)(?:\s*id)?\s*:?\s*(0x)?([\da-f]+)/i) ??
		id.match(/\bpid[_\s-]*(0x)?([\da-f]+)/i)
	if (!vendor || !product) {
		return null
	}
	const vendorId = parseUsbIdPart(`${vendor[1] ?? ""}${vendor[2]}`)
	const productId = parseUsbIdPart(`${product[1] ?? ""}${product[2]}`)
	if (vendorId == null || productId == null) {
		return null
	}
	return { vendorId, productId }
}

export function getPicadeMaxGamepadInfo(
	gamepad: { id?: string; gamepad?: { id?: string } | null } | null | undefined
): PicadeMaxGamepadInfo | null {
	const browserGamepad = gamepad?.gamepad ?? gamepad
	const usb = parseUsbId(browserGamepad?.id)
	const supported = PICADE_MAX_USB_IDS.some(
		(id) => usb?.vendorId === id.vendorId && usb.productId === id.productId
	)
	if (!supported || !usb) {
		return null
	}
	return {
		...usb,
		usbVendorName: PICADE_MAX_USB_VENDOR_NAME,
		manufacturer: PICADE_MAX_MANUFACTURER,
		productName: PICADE_MAX_PRODUCT_NAME
	}
}

// The Picade Max's first eight gamepad actions in canonical order.
export const PICADE_MAX_ACTION_TO_BUTTON: Readonly<Record<string, number>> = Object.freeze({
	[BUTTON_B]: 0,
	[BUTTON_A]: 1,
	[BUTTON_Y]: 2,
	[BUTTON_X]: 3,
	[BUTTON_LB]: 4,
	[BUTTON_RB]: 5,
	[BUTTON_LT]: 6,
	[BUTTON_RT]: 7
})

export class PicadeMaxInterface {
	#listeners = new Set<(event: PicadeMaxButtonEvent) => void>()
	#connectionListeners = new Set<(event: PicadeMaxConnectionEvent) => void>()
	#frame: number | null = null
	#reader: GamePad | null = null
	#gamepadIndex: number | null = null
	#gamepadName: string | null = null
	#connectionKey: string | null = null
	#selectedIndex: number | null = null

	get connected(): boolean {
		return this.#reader?.connected ?? false
	}

	get name(): string | null {
		return this.#gamepadName
	}

	get selectedIndex(): number | null {
		return this.#selectedIndex
	}

	selectGamepad(index: number | null): this {
		this.#selectedIndex = index
		this.#reader = null
		this.#gamepadIndex = null
		this.#connectionKey = null
		return this
	}

	onButton(callback: (event: PicadeMaxButtonEvent) => void): () => void {
		this.#listeners.add(callback)
		return () => {
			this.#listeners.delete(callback)
		}
	}

	onConnection(callback: (event: PicadeMaxConnectionEvent) => void): () => void {
		this.#connectionListeners.add(callback)
		callback({ connected: this.connected, name: this.name, source: "gamepad" })
		return () => {
			this.#connectionListeners.delete(callback)
		}
	}

	start(): this {
		if (this.#frame != null || typeof requestAnimationFrame !== "function") {
			return this
		}
		const poll = () => {
			this.#frame = requestAnimationFrame(poll)
			this.#poll()
		}
		this.#frame = requestAnimationFrame(poll)
		return this
	}

	stop(): this {
		if (this.#frame != null && typeof cancelAnimationFrame === "function") {
			cancelAnimationFrame(this.#frame)
		}
		this.#frame = null
		this.#reader = null
		this.#gamepadIndex = null
		this.#setConnection(null)
		return this
	}

	#poll() {
		const gamepads = getGamePads()
		let first: Gamepad | null = null
		let picade: Gamepad | null = null
		let namedPicade: Gamepad | null = null
		let selected: Gamepad | null = null
		for (const pad of gamepads) {
			if (!pad?.connected) {
				continue
			}
			first ??= pad
			if (pad.index === this.#selectedIndex) {
				selected = pad
			}
			if (!picade && getPicadeMaxGamepadInfo(pad)) {
				picade = pad
			}
			if (!namedPicade && /picade|pimoroni|pico/i.test(pad.id)) {
				namedPicade = pad
			}
		}
		const gamepad = selected ?? picade ?? namedPicade ?? first
		if (!gamepad) {
			this.#reader = null
			this.#gamepadIndex = null
			this.#setConnection(null)
			return
		}
		if (gamepad.index !== this.#gamepadIndex) {
			this.#connectReader(gamepad)
		}
		this.#reader?.update()
	}

	#connectReader(gamepad: Gamepad) {
		this.#reader = new GamePad(gamepad.index)
		this.#reader.connect({ gamepad } as GamepadEvent)
		this.#reader.available = true
		this.#reader.on((action, pressed) => {
			const button = PICADE_MAX_ACTION_TO_BUTTON[action]
			if (button == null) {
				return
			}
			this.#emit({ button, pressed: Boolean(pressed), gamepadIndex: gamepad.index })
		})
		this.#gamepadIndex = gamepad.index
		this.#setConnection(gamepad)
	}

	#setConnection(gamepad: Gamepad | null) {
		const key = gamepad ? `${gamepad.index}:${gamepad.id}` : null
		if (key === this.#connectionKey) {
			return
		}
		this.#connectionKey = key
		this.#gamepadName = gamepad
			? getPicadeMaxGamepadInfo(gamepad)
				? PICADE_MAX_PRODUCT_NAME
				: gamepad.id
			: null
		for (const listener of this.#connectionListeners) {
			listener({
				connected: Boolean(gamepad),
				name: this.#gamepadName,
				index: gamepad?.index ?? null,
				device: getPicadeMaxGamepadInfo(gamepad),
				source: "gamepad"
			})
		}
	}

	#emit(event: PicadeMaxButtonEvent) {
		for (const listener of this.#listeners) {
			listener(event)
		}
	}
}

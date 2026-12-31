import {
	BUTTON_A,
	BUTTON_B,
	BUTTON_LB,
	BUTTON_LEFT_SHOULDER,
	BUTTON_LT,
	BUTTON_RB,
	BUTTON_RIGHT_SHOULDER,
	BUTTON_RT,
	BUTTON_SELECT,
	BUTTON_START,
	BUTTON_X,
	BUTTON_Y,
	DIRECTION_DOWN,
	DIRECTION_LEFT,
	DIRECTION_RIGHT,
	DIRECTION_UP
} from "./gamepad.ts"
import { getPicadeMaxGamepadInfo, PICADE_MAX_USB_IDS } from "./picade-max-interface.ts"

export const PICADE_HID_FILTERS = Object.freeze(
	PICADE_MAX_USB_IDS.map(({ vendorId, productId }) => ({ vendorId, productId }))
)

// Matches the report defined by Pimoroni's Picade Max Input firmware:
// signed X/Y bytes followed by a 15-bit button mask.
export const PICADE_HID_BUTTON_ACTIONS = Object.freeze([
	BUTTON_A,
	BUTTON_B,
	BUTTON_X,
	BUTTON_Y,
	BUTTON_START,
	BUTTON_SELECT,
	BUTTON_LB,
	BUTTON_RB,
	BUTTON_LT,
	BUTTON_RT,
	BUTTON_LEFT_SHOULDER,
	BUTTON_RIGHT_SHOULDER,
	DIRECTION_UP,
	DIRECTION_DOWN,
	DIRECTION_LEFT,
	DIRECTION_RIGHT
] as const)

export interface HIDInputReportEventLike {
	data?: DataView
}

export interface HIDDeviceLike {
	vendorId: number
	productId: number
	productName?: string
	opened: boolean
	collections?: readonly unknown[]
	open(): Promise<void>
	close(): Promise<void>
	addEventListener(type: "inputreport", listener: (event: HIDInputReportEventLike) => void): void
	removeEventListener(
		type: "inputreport",
		listener: (event: HIDInputReportEventLike) => void
	): void
}

export interface HIDLike {
	getDevices?(): Promise<HIDDeviceLike[]>
	requestDevice?(options: {
		filters: readonly { vendorId: number; productId: number }[]
	}): Promise<HIDDeviceLike[]>
}

export interface PicadeHidButtonEvent {
	player: number
	action: string
	pressed: boolean
	heldFor: number
	gamepad: HIDDeviceLike
	source: "hid"
}

export interface PicadeHidAxisEvent {
	player: number
	action: "leftstickX" | "leftstickY"
	value: number
	gamepad: HIDDeviceLike
	source: "hid-axis"
}

export type PicadeHidEvent = PicadeHidButtonEvent | PicadeHidAxisEvent

const getDefaultHid = (): HIDLike | undefined =>
	(typeof navigator !== "undefined" ? (navigator as Navigator & { hid?: HIDLike }).hid : undefined)

const isPicadeHidDevice = (device: HIDDeviceLike | null | undefined): boolean =>
	PICADE_HID_FILTERS.some(
		(filter) => device?.vendorId === filter.vendorId && device.productId === filter.productId
	)

const getPlayerFromName = (name: string | undefined): number | null => {
	const match = String(name ?? "").match(/gamepad\s*([12])/i)
	return match ? Number(match[1]) - 1 : null
}

const restorePlayerOrder = (devices: readonly HIDDeviceLike[]): HIDDeviceLike[] =>
	[...devices].sort((left, right) => {
		const leftPlayer = getPlayerFromName(left.productName)
		const rightPlayer = getPlayerFromName(right.productName)
		return (leftPlayer ?? Number.MAX_SAFE_INTEGER) - (rightPlayer ?? Number.MAX_SAFE_INTEGER)
	})

export const getPairedPicadeHidDevices = async (
	hid: HIDLike | undefined = getDefaultHid()
): Promise<HIDDeviceLike[]> => {
	if (!hid?.getDevices) {
		return []
	}
	const devices = await hid.getDevices()
	return restorePlayerOrder(devices.filter(isPicadeHidDevice))
}

export const needsPicadeHidFallback = (
	gamepads: ArrayLike<{ connected?: boolean; id?: string } | null> =
		typeof navigator !== "undefined" && typeof navigator.getGamepads === "function"
			? navigator.getGamepads()
			: []
): boolean =>
	Array.from(gamepads).filter(
		(gamepad) => gamepad?.connected && getPicadeMaxGamepadInfo(gamepad)
	).length === 1

export const requestPicadeHidDevicesFromUserGesture = async (
	hid: HIDLike | undefined = getDefaultHid()
): Promise<{ status: "unavailable" | "selected" | "cancelled"; devices: HIDDeviceLike[] }> => {
	if (!hid?.requestDevice) {
		return { status: "unavailable", devices: [] }
	}
	const devices = await hid.requestDevice({ filters: PICADE_HID_FILTERS })
	return {
		status: devices.length ? "selected" : "cancelled",
		devices: restorePlayerOrder(devices.filter(isPicadeHidDevice))
	}
}

export class PicadeHidInput {
	#devices = new Map<
		number,
		{ device: HIDDeviceLike; onReport: (event: HIDInputReportEventLike) => void }
	>()
	#state = new Map<string, boolean>()
	#pressedAt = new Map<string, number>()
	#listeners = new Set<(event: PicadeHidEvent) => void>()

	onInput(listener: (event: PicadeHidEvent) => void): () => void {
		this.#listeners.add(listener)
		return () => {
			this.#listeners.delete(listener)
		}
	}

	get players(): number[] {
		return [...this.#devices.keys()].sort((left, right) => left - right)
	}

	get devices() {
		return [...this.#devices.entries()].map(([player, { device }]) => ({
			player,
			productName: device.productName,
			vendorId: device.vendorId,
			productId: device.productId,
			collections: device.collections?.length ?? 0
		}))
	}

	async connectPaired(hid: HIDLike | undefined = getDefaultHid()): Promise<number[]> {
		const devices = await getPairedPicadeHidDevices(hid)
		await this.connectDevices(devices)
		return this.players
	}

	async connectDevices(devices: readonly HIDDeviceLike[]): Promise<number[]> {
		const sorted = restorePlayerOrder(devices)
		for (const [index, device] of sorted.entries()) {
			const player = getPlayerFromName(device.productName) ?? index
			if (player > 1 || this.#devices.has(player)) {
				continue
			}
			if (!device.opened) {
				await device.open()
			}
			const onReport = (event: HIDInputReportEventLike) =>
				this.#handleReport(player, device, event)
			device.addEventListener("inputreport", onReport)
			this.#devices.set(player, { device, onReport })
		}
		return this.players
	}

	async disconnect(): Promise<void> {
		for (const { device, onReport } of this.#devices.values()) {
			device.removeEventListener("inputreport", onReport)
			if (device.opened) {
				await device.close()
			}
		}
		this.#devices.clear()
		this.#state.clear()
		this.#pressedAt.clear()
	}

	#handleReport(player: number, device: HIDDeviceLike, event: HIDInputReportEventLike) {
		const data = event.data
		if (!data || data.byteLength < 4) {
			return
		}
		const x = data.getInt8(0)
		const y = data.getInt8(1)
		const buttons = data.getUint16(2, true)
		const now = globalThis.performance?.now?.() ?? Date.now()

		for (const [button, action] of PICADE_HID_BUTTON_ACTIONS.entries()) {
			const pressed = Boolean(buttons & (1 << button))
			const key = `${player}:${action}`
			const previous = this.#state.get(key) ?? false
			if (pressed === previous) {
				continue
			}
			let heldFor = -1
			if (pressed) {
				this.#pressedAt.set(key, now)
			} else {
				heldFor = now - (this.#pressedAt.get(key) ?? now)
				this.#pressedAt.delete(key)
			}
			this.#state.set(key, pressed)
			this.#emit({ player, action, pressed, heldFor, gamepad: device, source: "hid" })
		}

		this.#emit({
			player,
			action: "leftstickX",
			value: x / 127,
			gamepad: device,
			source: "hid-axis"
		})
		this.#emit({
			player,
			action: "leftstickY",
			value: y / 127,
			gamepad: device,
			source: "hid-axis"
		})
	}

	#emit(event: PicadeHidEvent) {
		for (const listener of this.#listeners) {
			listener(event)
		}
	}
}

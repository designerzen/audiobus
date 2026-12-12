import {
	mediaPermissionsGranted,
	requiredMediaPermissions,
	type MediaPermission
} from "./media-permissions"
import { deviceDefinition } from "./device-definition"
import { BLE_MIDI, DEVICE_MOTION } from "./inputs/input-types"

export type AutoStartResult =
	/** Not a device with a Start/Stop control, or one that manages its own connection */
	| "no-control"
	| "already-connected"
	/** Started (or started once before) by an earlier pass; never restarted behind a Stop */
	| "already-attempted"
	| "started"
	/** The browser only allows this from a picker or gesture */
	| "needs-gesture"
	/** Starting would prompt for the microphone or camera */
	| "needs-permission"
	| "failed"

export interface AutoStartOutcome {
	device: any
	result: AutoStartResult
	permissions?: readonly MediaPermission[]
	error?: unknown
}

export interface AutoStartOptions {
	/**
	 * The person asked for this (their click is the gesture): retry a device an earlier
	 * pass skipped or left stopped, and let the browser prompt for permissions.
	 */
	userInitiated?: boolean
	/** Give up waiting for connect() after this long; it keeps running in the background */
	timeoutMs?: number
	/**
	 * Asked once a connect() that outlived its timeout settles: when it returns false
	 * nobody wants the device any more, so it is disconnected instead of left open.
	 */
	stillWanted?: () => boolean
}

/**
 * Bluetooth MIDI opens navigator.bluetooth.requestDevice() and device motion calls
 * requestPermission() on iOS; both need a user gesture.
 */
const GESTURE_TYPES = new Set<string>([BLE_MIDI, DEVICE_MOTION])

const attempted = new WeakSet<object>()

/** The same test the node title bars use to show Start / Stop. */
export function hasConnectionControl(device: any): boolean {
	return device?.requiresConnectionControl !== false && typeof device?.connect === "function"
}

/**
 * Whether the app should start (and remember the stopped state of) this device.
 * Hot-plugged MIDI ports manage their own connection.
 */
export function isAutoStartable(device: any): boolean {
	return hasConnectionControl(device) && device.options?.autoManagedMidi !== true
}

function needsGesture(device: object): boolean {
	try {
		return GESTURE_TYPES.has(deviceDefinition(device).type ?? "")
	} catch {
		return false
	}
}

const withTimeout = (work: Promise<unknown>, timeoutMs?: number) => {
	if (timeoutMs === undefined) {
		return work
	}
	let timer: ReturnType<typeof setTimeout> | undefined
	return Promise.race([
		work,
		new Promise((_, reject) => {
			timer = setTimeout(() => reject(new Error("Starting timed out")), timeoutMs)
		})
	]).finally(() => clearTimeout(timer))
}

// A start that outlived its timeout can still finish after the device was dropped.
function releaseIfUnwanted(device: any, work: Promise<unknown>, stillWanted?: () => boolean) {
	if (!stillWanted) {
		return
	}
	work.then(
		() =>
			// Let a caller that was handed the device on timeout add it first.
			setTimeout(() => {
				if (!stillWanted()) {
					Promise.resolve(device.disconnect?.()).catch(() => {})
				}
			}, 1000),
		() => {}
	)
}

/**
 * Start a device the way pressing its Start button would, unless the browser
 * would need to ask the person first. Never throws: a device that cannot start
 * is logged and left stopped. Each device is attempted once.
 */
export async function autoStartDevice(
	device: any,
	options: AutoStartOptions = {}
): Promise<AutoStartOutcome> {
	if (!isAutoStartable(device)) {
		return { device, result: "no-control" }
	}
	if (device.isConnected) {
		attempted.add(device)
		return { device, result: "already-connected" }
	}
	if (!options.userInitiated) {
		if (attempted.has(device)) {
			return { device, result: "already-attempted" }
		}
		if (needsGesture(device)) {
			return { device, result: "needs-gesture" }
		}
		const permissions = requiredMediaPermissions(device)
		if (permissions.length && !(await mediaPermissionsGranted(permissions))) {
			return { device, result: "needs-permission", permissions }
		}
	}
	attempted.add(device)
	try {
		const work = Promise.resolve(device.connect())
		releaseIfUnwanted(device, work, options.stillWanted)
		await withTimeout(work, options.timeoutMs)
		return { device, result: device.isConnected ? "started" : "failed" }
	} catch (error) {
		console.warn(`Could not start ${device.name ?? "device"}`, error)
		return { device, result: "failed", error }
	}
}
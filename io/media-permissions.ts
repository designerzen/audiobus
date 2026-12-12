import { deviceDefinition } from "./device-definition"
import * as INPUT_TYPES from "./inputs/input-types"

export type MediaPermission = "microphone" | "camera"
/** "unknown" covers browsers that cannot report the state (query missing or throwing). */
export type MediaPermissionState = PermissionState | "unknown"

/** Device types that open a microphone or camera when started. */
const DEVICE_PERMISSIONS: Record<string, readonly MediaPermission[]> = {
	[INPUT_TYPES.MICROPHONE_TRIGGER]: ["microphone"],
	[INPUT_TYPES.MICROPHONE_FORMANT]: ["microphone"],
	[INPUT_TYPES.MICROPHONE_MELODY]: ["microphone"],
	[INPUT_TYPES.MICROPHONE_CHORDS]: ["microphone"],
	[INPUT_TYPES.MICROPHONE_TIMBRE]: ["microphone"],
	[INPUT_TYPES.MICROPHONE_PITCH]: ["microphone"],
	[INPUT_TYPES.DVS_CONTROL_VINYL]: ["microphone"],
	[INPUT_TYPES.CAMERA_GESTURES]: ["camera"]
}

/** The permissions starting this device would ask the browser for. */
export function requiredMediaPermissions(device: object): readonly MediaPermission[] {
	try {
		return DEVICE_PERMISSIONS[deviceDefinition(device).type ?? ""] ?? []
	} catch {
		// Devices without a saved definition are not catalogue media devices.
		return []
	}
}

/** Query the browser without ever prompting the person. */
export async function mediaPermissionState(
	permission: MediaPermission
): Promise<MediaPermissionState> {
	try {
		const permissions = globalThis.navigator?.permissions
		if (!permissions?.query) {
			return "unknown"
		}
		return (await permissions.query({ name: permission as PermissionName })).state
	} catch {
		return "unknown"
	}
}

/** True only when every permission is already "granted"; anything else would prompt or fail. */
export async function mediaPermissionsGranted(
	permissions: readonly MediaPermission[]
): Promise<boolean> {
	const states = await Promise.all(permissions.map(mediaPermissionState))
	return states.every((state) => state === "granted")
}
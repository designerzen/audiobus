import { afterEach, expect, it, vi } from "vitest"
import {
	configureMIDIDeviceIntegration,
	getMIDIDeviceIntegration,
	INTEGRATION_ROOT,
	setMIDIDeviceIntegration
} from "../midi-device-integration.ts"

afterEach(() => vi.unstubAllGlobals())

it("reads and writes saved devices under the key the host configures", () => {
	const saved = new Map([
		["host-devices", JSON.stringify({ "korg:nanokey": { mode: INTEGRATION_ROOT, channel: 3 } })]
	])
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => saved.get(key) ?? null,
		setItem: (key: string, value: string) => saved.set(key, value)
	})
	const port = { manufacturer: "Korg", name: "nanoKEY" }
	expect(getMIDIDeviceIntegration(port).configured).toBe(false)

	configureMIDIDeviceIntegration({ storageKey: "host-devices" })
	expect(getMIDIDeviceIntegration(port)).toMatchObject({
		mode: INTEGRATION_ROOT,
		channel: 3,
		configured: true
	})
	setMIDIDeviceIntegration({ manufacturer: "Roland", name: "A-49" }, { mode: INTEGRATION_ROOT })
	expect(Object.keys(JSON.parse(saved.get("host-devices") ?? "{}"))).toEqual([
		"korg:nanokey",
		"roland:a-49"
	])
})

export const WAM_MIDI_EVENT = "wam-midi"
export const WAM_AUTOMATION_EVENT = "wam-automation"

export type WamHostInitializer = (context: AudioContext) => Promise<[string, ...unknown[]]>

let customInitializer: WamHostInitializer | null = null
const hosts = new WeakMap<AudioContext, Promise<string>>()

/**
 * Supply a local/bundled `@webaudiomodules/sdk` `initializeWamHost` function so
 * offline, CSP-restricted or Electron hosts do not need the jsDelivr CDN fallback.
 */
export function setWamHostInitializer(initializer: WamHostInitializer | null): void {
	customInitializer = initializer
}

export async function initializeHost(context: AudioContext): Promise<string> {
	let host = hosts.get(context)
	if (!host) {
		host = (async () => {
			if (customInitializer) {
				const [groupId] = await customInitializer(context)
				return groupId
			}
			const url =
				"https://cdn.jsdelivr.net/npm/@webaudiomodules/sdk@0.0.12/src/initializeWamHost.js"
			const { default: initialize } = await import(/* @vite-ignore */ url)
			const [groupId] = await initialize(context)
			return groupId
		})()
		hosts.set(context, host)
		host.catch(() => hosts.delete(context))
	}
	return host
}
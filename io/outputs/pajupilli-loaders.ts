import { gunzipSync } from "fflate"

async function fetchBuffer(url: URL, label: string) {
	const response = await fetch(url)
	if (!response.ok) {
		throw new Error(`${label} failed to load (HTTP ${response.status})`)
	}
	return response.arrayBuffer()
}

export function cachedWasmLoader(url: URL, label: string) {
	let promise: Promise<WebAssembly.Module> | undefined
	return () =>
		(promise ??= fetchBuffer(url, label)
			.then((buffer) => WebAssembly.compile(buffer))
			.catch((error) => {
				promise = undefined
				throw error
			}))
}

export const loadModalWasm = cachedWasmLoader(
	new URL("../../instruments/modal/modal.wasm", import.meta.url),
	"Modal instrument"
)

let woodwindsPromise: Promise<{ module: WebAssembly.Module; calibrations: Uint8Array }> | undefined
export function loadWoodwindsProgram() {
	return (woodwindsPromise ??= Promise.all([
		fetchBuffer(
			new URL("../../instruments/woodwinds/woodwinds.wasm", import.meta.url),
			"Woodwinds"
		).then((buffer) => WebAssembly.compile(buffer)),
		fetchBuffer(
			new URL("../../instruments/woodwinds/calibrations.bin", import.meta.url),
			"Woodwinds calibrations"
		)
	])
		.then(([module, calBytes]) => ({
			module,
			calibrations: gunzipSync(new Uint8Array(calBytes))
		}))
		.catch((error) => {
			woodwindsPromise = undefined
			throw error
		}))
}
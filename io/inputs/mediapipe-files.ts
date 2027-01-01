// Hand tracking runs from files shipped with the app, never from another site.

/**
 * For module workers. The classic loader's factory stays module-local there and causes
 * "ModuleFactory not set" during startup.
 */
export const WORKER_WASM_FILES = {
	wasmLoaderPath: new URL(
		"@mediapipe/tasks-vision/wasm/vision_wasm_module_internal.js",
		import.meta.url
	).href,
	wasmBinaryPath: new URL(
		"@mediapipe/tasks-vision/wasm/vision_wasm_module_internal.wasm",
		import.meta.url
	).href
}
/** For pages, where MediaPipe adds the loader as a classic script. */
export const PAGE_WASM_FILES = {
	wasmLoaderPath: new URL("@mediapipe/tasks-vision/wasm/vision_wasm_internal.js", import.meta.url)
		.href,
	wasmBinaryPath: new URL(
		"@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm",
		import.meta.url
	).href
}
export const HAND_MODEL_PATH = new URL("./hand-landmarker.task", import.meta.url).href
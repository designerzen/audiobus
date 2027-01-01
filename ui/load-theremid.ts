import { HAND_MODEL_PATH, PAGE_WASM_FILES } from "../io/inputs/mediapipe-files"

const VISION_MODULE = new URL("@mediapipe/tasks-vision", import.meta.url).href

/** Load the Theremid element with its camera tracking pointed at the app's own MediaPipe files. */
export async function loadTheremid() {
	const theremid = await import("theremid/source")
	// Theremid imports its vision module by URL and asks it for the WASM files in a folder.
	// Bundled files have hashed names, so this module answers with their exact addresses.
	const source = `export { HandLandmarker } from ${JSON.stringify(VISION_MODULE)}
export const FilesetResolver = { forVisionTasks: async () => (${JSON.stringify(PAGE_WASM_FILES)}) }`
	theremid.CAMERA_ASSETS.module = URL.createObjectURL(
		new Blob([source], { type: "text/javascript" })
	)
	theremid.CAMERA_ASSETS.model = HAND_MODEL_PATH
	return theremid
}
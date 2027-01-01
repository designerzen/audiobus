import { HandLandmarker } from "@mediapipe/tasks-vision"
import { EVENT_MESSAGE } from "../../events/event-constants"
import { HAND_MODEL_PATH, WORKER_WASM_FILES } from "./mediapipe-files"

let detector: HandLandmarker | undefined
self.addEventListener(EVENT_MESSAGE, async (event: MessageEvent) => {
	const { type, bitmap, timestamp } = event.data
	try {
		if (type === "init") {
			detector = await HandLandmarker.createFromOptions(WORKER_WASM_FILES, {
				baseOptions: { modelAssetPath: HAND_MODEL_PATH },
				runningMode: "VIDEO",
				numHands: 1
			})
			self.postMessage({ type: "ready" })
		} else if (type === "frame" && detector) {
			const result = detector.detectForVideo(bitmap, timestamp)
			self.postMessage({ type: "landmarks", landmarks: result.landmarks[0] ?? [] })
		}
	} catch (error) {
		self.postMessage({
			type: "error",
			message: error instanceof Error ? error.message : String(error)
		})
	} finally {
		bitmap?.close()
	}
})
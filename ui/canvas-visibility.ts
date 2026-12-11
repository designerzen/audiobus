import { EVENT_VISIBILITY_CHANGE } from "../events/event-constants"

/** Stop offscreen rendering while continuing to deliver musical events. */
export function observeCanvasVisibility(canvas: HTMLCanvasElement, worker: Worker): () => void {
	const root = canvas.ownerDocument ?? (typeof document === "undefined" ? undefined : document)
	if (!root) {
		return () => {}
	}
	let intersecting = true
	let previous: boolean | undefined
	const update = () => {
		const visible = intersecting && !root.hidden
		if (visible !== previous) {
			previous = visible
			worker.postMessage({ type: EVENT_VISIBILITY_CHANGE, visible })
		}
	}
	const observer =
		typeof IntersectionObserver === "undefined"
			? undefined
			: new IntersectionObserver((entries) => {
					intersecting = entries.some((entry) => entry.isIntersecting)
					update()
				})
	observer?.observe(canvas)
	root.addEventListener(EVENT_VISIBILITY_CHANGE, update)
	update()
	return () => {
		observer?.disconnect()
		root.removeEventListener(EVENT_VISIBILITY_CHANGE, update)
	}
}
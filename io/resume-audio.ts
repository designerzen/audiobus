const GESTURES = ["pointerdown", "keydown", "touchend"] as const

/**
 * Resume a context the browser left suspended (one created after awaits has no gesture
 * behind it), now if allowed and otherwise on the person's next tap or key press.
 */
export function resumeAudioOnGesture(
	context?: Pick<AudioContext, "state" | "resume"> | null
): void {
	if (!context || context.state === "running" || typeof document === "undefined") {
		return
	}
	const stop = () => GESTURES.forEach((name) => document.removeEventListener(name, resume, true))
	const resume = () => {
		void Promise.resolve(context.resume())
			.then(() => {
				if (context.state === "running") {
					stop()
				}
			})
			.catch(() => {})
	}
	GESTURES.forEach((name) => document.addEventListener(name, resume, true))
	resume()
}
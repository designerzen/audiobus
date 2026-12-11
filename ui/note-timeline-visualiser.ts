import { NOTE_ON, NOTE_OFF } from "../commands/commands.ts"
import { EVENT_RESIZE } from "../events/event-constants.ts"
import TIMELINE_WORKER from "./note-timeline-worker.ts?worker"
import { AbstractResizeable } from "./abstract-resizeable-canvas"
import { convertNoteNumberToColour } from "../conversion/note-to-colour"
import { observeCanvasVisibility } from "./canvas-visibility"

/** Canvas colours from the page's design tokens, with the worker's own as a fallback. */
const PALETTE_TOKENS = {
	background: "--col-surface-sunken",
	naturalRow: "--col-surface",
	sharpRow: "--col-surface-raised",
	grid: "--col-line",
	label: "--col-muted",
	playhead: "--col-fg",
	cut: "--col-warning"
}

/** Absolute times in milliseconds, comparable with performance.timeOrigin + performance.now(). */
export type TimelineCuts = { cutIn?: number; cutOut?: number }

export default class NoteTimelineVisualiser extends AbstractResizeable {
	private interactions = new AbortController()
	private observer: ResizeObserver
	private stopVisibility: () => void
	/** The next click on the timeline places this cut. */
	private armed?: "in" | "out"
	/** Called whenever the cut in or end point moves or is cleared. */
	onCuts?: (cuts: TimelineCuts) => void

	constructor(canvas: HTMLCanvasElement) {
		super(canvas, TIMELINE_WORKER)
		const signal = this.interactions.signal
		// Canvas cannot read custom properties, so resolve each token through a probe element.
		const syncPalette = () => {
			const probe = document.createElement("span")
			probe.hidden = true
			canvas.parentElement!.append(probe)
			const palette = Object.fromEntries(
				Object.entries(PALETTE_TOKENS).map(([role, token]) => {
					probe.style.color = `var(${token})`
					return [role, getComputedStyle(probe).color]
				})
			)
			probe.remove()
			if (Object.values(palette).every(Boolean)) {
				this.worker.postMessage({ palette })
			}
		}
		if (typeof document !== "undefined") {
			syncPalette()
			const themeObserver = new MutationObserver(syncPalette)
			themeObserver.observe(document.documentElement, {
				attributes: true,
				attributeFilter: ["style", "data-theme-mode"]
			})
			signal.addEventListener("abort", () => themeObserver.disconnect(), { once: true })
			matchMedia("(prefers-color-scheme: dark)").addEventListener("change", syncPalette, {
				signal
			})
		}
		canvas.setAttribute("aria-describedby", "note-timeline-hint")
		const pan = (x: number, y: number) => this.worker.postMessage({ type: "pan", x, y })
		const zoom = (factor: number, anchor = 0.5) =>
			this.worker.postMessage({ type: "zoom", factor, anchor })
		const buttons =
			canvas.parentElement!.querySelectorAll<HTMLButtonElement>("[data-timeline-action]")
		const arm = (edge?: "in" | "out") => {
			this.armed = edge
			canvas.dataset.placing = edge ?? ""
			buttons.forEach((button) => {
				const action = button.dataset.timelineAction
				if (action === "cut-in" || action === "cut-out") {
					button.setAttribute("aria-pressed", String(action === `cut-${edge}`))
				}
			})
		}
		const cut = (edge: "in" | "out", position?: number) => {
			arm()
			this.worker.postMessage({ type: "cut", edge, position })
		}
		this.worker.addEventListener(
			"message",
			({ data }) => {
				if (data?.type !== "cuts") {
					return
				}
				buttons.forEach((button) => {
					if (button.dataset.timelineAction === "clear-cuts") {
						button.hidden = data.cutIn === undefined && data.cutOut === undefined
					}
				})
				this.onCuts?.({ cutIn: data.cutIn, cutOut: data.cutOut })
			},
			{ signal }
		)
		buttons.forEach((button) => {
			button.addEventListener(
				"click",
				() => {
					switch (button.dataset.timelineAction) {
						case "zoom-in":
							zoom(1.25)
							break
						case "zoom-out":
							zoom(0.8)
							break
						case "follow":
							this.worker.postMessage({ type: "follow" })
							break
						case "cut-in":
						case "cut-out": {
							const edge = button.dataset.timelineAction === "cut-in" ? "in" : "out"
							arm(this.armed === edge ? undefined : edge)
							break
						}
						case "clear-cuts":
							arm()
							this.worker.postMessage({ type: "clearCuts" })
							break
					}
				},
				{ signal }
			)
		})
		canvas.addEventListener(
			"wheel",
			(event) => {
				event.preventDefault()
				const unit =
					event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight : 1
				if (event.ctrlKey || event.metaKey) {
					const rect = canvas.getBoundingClientRect()
					zoom(
						Math.exp(-event.deltaY * unit * 0.002),
						(event.clientX - rect.left) / rect.width
					)
				} else {
					pan(
						(event.deltaX + (event.shiftKey ? event.deltaY : 0)) * unit,
						event.shiftKey ? 0 : -event.deltaY * unit
					)
				}
			},
			{ signal, passive: false }
		)
		let pointer: number | undefined
		let x = 0
		let y = 0
		canvas.addEventListener(
			"pointerdown",
			(event) => {
				if (event.button !== 0 || pointer !== undefined) {
					return
				}
				if (this.armed) {
					const rect = canvas.getBoundingClientRect()
					cut(this.armed, (event.clientX - rect.left) / rect.width)
					return
				}
				pointer = event.pointerId
				x = event.clientX
				y = event.clientY
				canvas.setPointerCapture(pointer)
				canvas.focus({ preventScroll: true })
			},
			{ signal }
		)
		canvas.addEventListener(
			"pointermove",
			(event) => {
				if (pointer !== event.pointerId) {
					return
				}
				pan(x - event.clientX, event.clientY - y)
				x = event.clientX
				y = event.clientY
			},
			{ signal }
		)
		for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
			canvas.addEventListener(
				type,
				() => {
					pointer = undefined
				},
				{ signal }
			)
		}
		canvas.addEventListener(
			"keydown",
			(event) => {
				const movements: Record<string, [number, number]> = {
					ArrowLeft: [-100, 0],
					ArrowRight: [100, 0],
					ArrowUp: [0, 42],
					ArrowDown: [0, -42]
				}
				if (event.key in movements) {
					pan(...movements[event.key])
				} else if (["+", "=", "-"].includes(event.key)) {
					zoom(event.key === "-" ? 0.8 : 1.25)
				} else if (event.key === "Home") {
					this.worker.postMessage({ type: "follow" })
				} else if (event.key === "i" || event.key === "o") {
					cut(event.key === "i" ? "in" : "out")
				} else if (event.key === "Escape" && this.armed) {
					arm()
				} else {
					return
				}
				event.preventDefault()
			},
			{ signal }
		)
		this.observer = new ResizeObserver((entries) => {
			const { width, height } = entries[0].contentRect
			if (width && height) {
				this.worker.postMessage({
					type: EVENT_RESIZE,
					displayWidth: Math.round(width),
					displayHeight: Math.round(height)
				})
			}
		})
		this.observer.observe(canvas)
		this.stopVisibility = observeCanvasVisibility(canvas, this.worker)
	}

	noteOn(note: number, velocity = 1, colour = convertNoteNumberToColour(note)) {
		this.worker.postMessage({
			type: NOTE_ON,
			note,
			velocity,
			colour,
			time: performance.timeOrigin + performance.now()
		})
	}

	noteOff(note: number) {
		this.worker.postMessage({
			type: NOTE_OFF,
			note,
			time: performance.timeOrigin + performance.now()
		})
	}

	allNotesOff() {
		this.worker.postMessage({
			type: "allNotesOff",
			time: performance.timeOrigin + performance.now()
		})
	}

	clear() {
		this.worker.postMessage({ type: "clear" })
	}

	destroy() {
		this.stopVisibility()
		this.interactions.abort()
		this.observer.disconnect()
		this.worker.terminate()
	}
}
import NoteInput from "./note-input"
import {
	bounded,
	changed,
	devicePanel,
	numberControl,
	gadgetSelect,
	gadgetSwitch
} from "../device-controls"
import {
	EVENT_BLUR,
	EVENT_FOCUS_OUT,
	EVENT_KEY_DOWN,
	EVENT_KEY_UP,
	EVENT_LOST_POINTER_CAPTURE,
	EVENT_POINTER_CANCEL,
	EVENT_POINTER_DOWN,
	EVENT_POINTER_UP,
	EVENT_VISIBILITY_CHANGE
} from "../../events/event-constants"

import {
	PAD_MODES,
	padNotes,
	padTriggerIndex,
	resolvePadBinding,
	type PadBinding
} from "../pad-bindings"
import { createPadEditor } from "../pad-editor"

export default class InputPads extends NoteInput {
	private gui?: HTMLElement
	private events?: AbortController
	private keys = new AbortController()
	private editor = createPadEditor()
	private editing = false
	private buttons: HTMLButtonElement[] = []
	private activePads = new Map<string, number>()
	private pending = new Map<string, ReturnType<typeof setTimeout>>()
	private presses = new Map<string, number[]>()
	get name() {
		return "Note / Chord / Sample Pads"
	}
	get description() {
		return "Eight configurable numbered pads for notes, chords, drums or samples"
	}
	constructor(options: Record<string, any> = {}) {
		super(options)
		this.options.mode = PAD_MODES.includes(options.mode) ? options.mode : "chords"
		this.options.banks =
			options.banks && typeof options.banks === "object" ? structuredClone(options.banks) : {}
		this.options.root = Math.round(bounded(options.root, 60, 0, 108))
		this.options.velocity = Math.round(bounded(options.velocity, 100, 1, 127))
		this.options.channel = Math.round(bounded(options.channel, 1, 1, 16))
		this.setAsConnected()
		const { signal } = this.keys
		window.addEventListener(
			EVENT_KEY_DOWN,
			(event) => {
				if (!this.isConnected) {
					return
				}
				const index = padTriggerIndex(event, this.bindings)
				if (index < 0) {
					return
				}
				event.preventDefault()
				if (event.repeat || this.editing) {
					return
				}
				const id = `number:${event.code || event.key}`
				if (this.pending.has(id)) {
					this.release(id)
				}
				this.press(id, index)
			},
			{ signal, capture: true }
		)
		window.addEventListener(
			EVENT_KEY_UP,
			(event) => {
				const id = `number:${event.code || event.key}`
				if (this.presses.has(id) && !this.pending.has(id)) {
					this.pending.set(
						id,
						setTimeout(() => this.release(id), 120)
					)
				}
			},
			{ signal, capture: true }
		)
		window.addEventListener(EVENT_BLUR, () => this.allNotesOff(), { signal })
	}

	private get bindings() {
		return Array.from({ length: 8 }, (_, index) =>
			resolvePadBinding(
				this.options.banks[this.options.mode]?.[index],
				index,
				padNotes(this.options.mode, index, this.options.root)
			)
		)
	}

	setPad(index: number, value: PadBinding): void {
		if (!Number.isInteger(index) || index < 0 || index >= 8) {
			return
		}
		const binding = resolvePadBinding(value, index, this.bindings[index].notes)
		if (
			binding.trigger &&
			this.bindings.some((other, i) => i !== index && other.trigger === binding.trigger)
		) {
			throw new Error("That number key already belongs to another pad.")
		}
		this.allNotesOff()
		const bank = [...(this.options.banks[this.options.mode] ?? [])]
		bank[index] = binding
		this.options.banks = { ...this.options.banks, [this.options.mode]: bank }
		changed(this)
		this.refresh()
	}

	private refresh(): void {
		const bindings = this.bindings
		this.buttons.forEach((button, index) => {
			const binding = bindings[index]
			button.textContent = `${binding.label || `Pad ${index + 1}`}${binding.trigger ? ` · ${binding.trigger}` : ""}`
			button.setAttribute(
				"aria-label",
				`${binding.label || `Pad ${index + 1}`}${binding.trigger ? `, key ${binding.trigger}` : ""}`
			)
			if (binding.trigger) {
				button.setAttribute("aria-keyshortcuts", binding.trigger)
			} else {
				button.removeAttribute("aria-keyshortcuts")
			}
			const active = [...this.activePads.values()].includes(index)
			button.style.background = active ? "#d5e8ff" : "#243450"
			button.style.color = active ? "#101b30" : "#ffffff"
		})
	}
	press(id: string, index: number, pressure = 0): void {
		if (
			!this.isConnected ||
			this.presses.has(id) ||
			!Number.isInteger(index) ||
			index < 0 ||
			index > 7
		) {
			return
		}
		if (this.editing) {
			this.allNotesOff()
			this.editor.open(
				index,
				this.bindings[index],
				this.bindings.filter((_, i) => i !== index).map((binding) => binding.trigger),
				(binding) => this.setPad(index, binding)
			)
			return
		}
		const notes = this.bindings[index].notes
		this.presses.set(id, notes)
		this.activePads.set(id, index)
		this.refresh()
		const velocity =
			pressure > 0
				? Math.max(1, Math.round(Math.min(1, pressure) * 127))
				: this.options.velocity
		for (const note of notes) {
			this.noteOn(note, velocity, this.options.mode === "samples" ? 2 : this.options.channel)
		}
	}
	release(id: string): void {
		clearTimeout(this.pending.get(id))
		this.pending.delete(id)
		const notes = this.presses.get(id)
		if (!notes) {
			return
		}
		this.presses.delete(id)
		this.activePads.delete(id)
		this.refresh()
		for (const note of notes) {
			this.noteOff(note, this.options.mode === "samples" ? 2 : this.options.channel)
		}
	}
	allNotesOff(): void {
		super.allNotesOff()
		this.presses.clear()
		this.activePads.clear()
		for (const timer of this.pending.values()) {
			clearTimeout(timer)
		}
		this.pending.clear()
		this.refresh()
	}
	async createGui(): Promise<HTMLElement> {
		if (this.gui) {
			return this.gui
		}
		const panel = devicePanel()
		panel.dataset.keyboardNotes = ""
		this.events = new AbortController()
		const { signal } = this.events
		const mode = gadgetSelect(
			"Pad mode",
			PAD_MODES.map((value) => ({ name: value[0].toUpperCase() + value.slice(1), value })),
			this.options.mode,
			(value) => {
				if (!PAD_MODES.includes(value as any)) {
					return
				}
				this.allNotesOff()
				this.options.mode = value
				changed(this)
				this.refresh()
			}
		)
		const edit = gadgetSwitch("Edit pads", false, (checked) => {
			this.allNotesOff()
			this.editing = checked
			if (!checked) {
				this.editor.close()
			}
		})
		panel.append(mode.host, edit.host)
		numberControl(panel, "Root note", this.options.root, 0, 108, (value) => {
			this.allNotesOff()
			this.options.root = value
			this.refresh()
			changed(this)
		})
		numberControl(panel, "Velocity", this.options.velocity, 1, 127, (value) => {
			this.options.velocity = value
			changed(this)
		})
		numberControl(panel, "Channel", this.options.channel, 1, 16, (value) => {
			this.allNotesOff()
			this.options.channel = value
			changed(this)
		})
		const grid = document.createElement("div")
		grid.style.cssText = "display:grid;grid-template-columns:repeat(4,1fr);gap:8px"
		for (let i = 0; i < 8; i++) {
			const button = document.createElement("button")
			button.type = "button"
			button.dataset.pad = String(i)
			button.textContent = `Pad ${i + 1}`
			button.style.cssText =
				"min-height:64px;aspect-ratio:1;border-radius:50%;touch-action:none;border:2px solid #a6b3c5"
			this.buttons.push(button)
			button.addEventListener(
				EVENT_POINTER_DOWN,
				(event) => {
					if (event.button !== 0) {
						return
					}
					event.preventDefault()
					button.setPointerCapture?.(event.pointerId)
					this.press(
						`pointer:${event.pointerId}`,
						i,
						event.pointerType === "mouse" ? 0 : event.pressure
					)
				},
				{ signal }
			)
			for (const type of [
				EVENT_POINTER_UP,
				EVENT_POINTER_CANCEL,
				EVENT_LOST_POINTER_CAPTURE
			]) {
				button.addEventListener(
					type,
					(event) => {
						this.release(`pointer:${(event as PointerEvent).pointerId}`)
					},
					{ signal }
				)
			}
			button.addEventListener(
				EVENT_KEY_DOWN,
				(event) => {
					if (!["Enter", " "].includes(event.key)) {
						return
					}
					event.preventDefault()
					if (!event.repeat) {
						this.press(`key:${event.key}`, i)
					}
				},
				{ signal }
			)
			button.addEventListener(EVENT_FOCUS_OUT, () => this.allNotesOff(), { signal })
			grid.append(button)
		}
		window.addEventListener(EVENT_KEY_UP, (event) => this.release(`key:${event.key}`), {
			signal
		})
		window.addEventListener(EVENT_BLUR, () => this.allNotesOff(), { signal })
		document.addEventListener(
			EVENT_VISIBILITY_CHANGE,
			() => {
				if (document.hidden) {
					this.allNotesOff()
				}
			},
			{ signal }
		)
		panel.append(grid)
		this.refresh()
		return (this.gui = panel)
	}
	async destroyGui(): Promise<void> {
		this.editor.close()
		this.editing = false
		this.buttons = []
		this.allNotesOff()
		this.events?.abort()
		this.gui?.remove()
		this.gui = undefined
	}
	destroy(): void {
		this.keys.abort()
		void this.destroyGui()
		super.destroy()
	}
}
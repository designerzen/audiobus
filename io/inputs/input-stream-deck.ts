import NoteInput from "./note-input"
import { padTriggerIndex, resolvePadBinding, type PadBinding } from "../pad-bindings"
import { createPadEditor } from "../pad-editor"
import {
	bounded,
	changed,
	devicePanel,
	gadgetSelect,
	numberControl,
	gadgetSwitch
} from "../device-controls"
import {
	applyControl,
	DECK_DEFAULT_ROOT,
	DECK_MODELS,
	DECK_MODES,
	DECK_SCALES,
	deckLayout,
	deckMenuLayout,
	deckScale,
	ROOT_MAX,
	ROOT_MIN,
	type DeckKey,
	type DeckControl,
	type DeckMode,
	type DeckState
} from "../stream-deck-layout"
import { keyDescription, keySvg, svgDataUrl } from "../stream-deck-render"
import {
	deckHotkey,
	deckPlayHotkey,
	deckPosition,
	deckShortcut,
	deckNavigation,
	deckNavigationHotkey
} from "../stream-deck-keys"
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

const STYLE_ID = "stream-deck-input-style"
const DECK_CSS = `
.stream-deck-shell{box-sizing:border-box;inline-size:100%;max-inline-size:56rem;margin-inline:auto;padding:.75rem;border-radius:var(--radius-lg,16px);background:#141414;border:1px solid var(--col-line,#444)}
.stream-deck-grid{display:grid;gap:.4rem}
.stream-deck-key{box-sizing:border-box;inline-size:100%;min-inline-size:var(--control-height,44px);min-block-size:var(--control-height,44px);aspect-ratio:1;padding:0;margin:0;border:0;border-radius:var(--radius-md,10px);background:#000;cursor:pointer;touch-action:none;overflow:hidden;-webkit-user-select:none;user-select:none}
.stream-deck-key:disabled{cursor:default}
.stream-deck-key:focus-visible{outline:var(--focus-ring-width,2px) solid var(--col-accent,#fff);outline-offset:var(--focus-ring-offset,2px)}
.stream-deck-key img{display:block;inline-size:100%;block-size:100%;pointer-events:none}
`

function installDeckStyle(): void {
	if (document.getElementById(STYLE_ID)) {
		return
	}
	const style = document.createElement("style")
	style.id = STYLE_ID
	style.textContent = DECK_CSS
	document.head.append(style)
}

interface Press {
	notes: number[]
	channel: number
	column: number
	row: number
	/** When the key went down, in milliseconds. */
	at: number
}

interface DeckView {
	element: HTMLElement
	columns: number
	rows: number
	buttons: HTMLButtonElement[]
	images: HTMLImageElement[]
	shown: string[]
}

export default class InputStreamDeck extends NoteInput {
	private gui?: HTMLElement
	private editing = false
	private editor = createPadEditor()
	private editControl?: HTMLElement
	private events = new AbortController()
	private view?: DeckView
	private sync: Array<() => void> = []
	private presses = new Map<string, Press>()
	private pendingReleases = new Map<string, ReturnType<typeof setTimeout>>()
	private heldShortcuts = new Map<string, string>()

	get name() {
		return "Stream Deck"
	}
	get description() {
		return "Play numbered note, chord and sample pads, drums and notes from an Elgato Stream Deck's keyboard shortcuts, shown on screen"
	}

	constructor(options: Record<string, any> = {}) {
		super(options)
		const model = DECK_MODELS.find((candidate) => candidate.id === options.model)
		this.options.model = model?.id ?? DECK_MODELS[0].id
		this.options.mode = DECK_MODES.includes(options.mode) ? options.mode : "pads"
		this.options.screen = options.screen === "play" ? "play" : "menu"
		this.options.banks =
			options.banks && typeof options.banks === "object" ? structuredClone(options.banks) : {}
		this.options.scale = deckScale(String(options.scale)).id
		this.options.root = Math.round(bounded(options.root, DECK_DEFAULT_ROOT, ROOT_MIN, ROOT_MAX))
		this.options.velocity = Math.round(bounded(options.velocity, 100, 1, 127))
		this.options.channel = Math.round(bounded(options.channel, 1, 1, 16))
		// A Stream Deck hotkey may press and release in the same instant; this keeps the note
		// sounding long enough to hear.
		this.options.minimumNote = Math.round(bounded(options.minimumNote, 120, 0, 2000))
		this.setAsConnected()
		const { signal } = this.events
		// Claim deck shortcuts before the QWERTY input, regardless of creation order.
		window.addEventListener(EVENT_KEY_DOWN, (event) => this.onKeyDown(event), {
			signal,
			capture: true
		})
		window.addEventListener(EVENT_KEY_UP, (event) => this.onKeyUp(event), {
			signal,
			capture: true
		})
		window.addEventListener(EVENT_BLUR, () => this.allNotesOff(), { signal })
	}

	/** The performance state, without a deck size. */
	private get state(): Omit<DeckState, "columns" | "rows"> {
		return {
			mode: this.options.mode,
			root: this.options.root,
			scale: this.options.scale,
			banks: this.options.banks
		}
	}

	/** The size of the deck, from the chosen model. */
	get deckSize(): { columns: number; rows: number } {
		const model = DECK_MODELS.find((candidate) => candidate.id === this.options.model)!
		return { columns: model.columns, rows: model.rows }
	}

	layout(): DeckKey[] {
		return (this.options.screen === "menu" ? deckMenuLayout : deckLayout)({
			...this.state,
			...this.deckSize
		})
	}

	/** Press the key at a position. Control keys act at once; the others sound. */
	press(id: string, column: number, row: number, pressure = 0): void {
		if (!this.isConnected || this.presses.has(id)) {
			return
		}
		const { columns } = this.deckSize,
			key = this.layout()[row * columns + column]
		if (!key || key.kind === "empty") {
			return
		}
		if (key.kind === "control") {
			this.control(key)
			return
		}
		const velocity =
			pressure > 0
				? Math.max(1, Math.round(Math.min(1, pressure) * 127))
				: this.options.velocity
		if (this.editing && key.padIndex !== undefined) {
			this.editPad(key)
			return
		}
		const channel =
			this.options.mode === "drums"
				? 10
				: this.options.mode === "samples"
					? 2
					: this.options.channel
		this.presses.set(id, { notes: key.notes, channel, column, row, at: performance.now() })
		for (const note of key.notes) {
			this.noteOn(note, velocity, channel)
		}
		this.refresh()
	}

	release(id: string): void {
		clearTimeout(this.pendingReleases.get(id))
		this.pendingReleases.delete(id)
		const press = this.presses.get(id)
		if (!press) {
			return
		}
		this.presses.delete(id)
		for (const note of press.notes) {
			this.noteOff(note, press.channel)
		}
		this.refresh()
	}

	/** Release once the minimum note length has passed. */
	private releaseSoon(id: string): void {
		const press = this.presses.get(id)
		if (!press || this.pendingReleases.has(id)) {
			return
		}
		const wait = this.options.minimumNote - (performance.now() - press.at)
		if (wait > 0) {
			this.pendingReleases.set(
				id,
				setTimeout(() => this.release(id), wait)
			)
		} else {
			this.release(id)
		}
	}

	allNotesOff(): void {
		for (const timer of this.pendingReleases.values()) {
			clearTimeout(timer)
		}
		this.pendingReleases.clear()
		this.heldShortcuts.clear()
		super.allNotesOff()
		this.presses.clear()
		this.refresh()
	}

	private control(key: Pick<DeckKey, "control">): void {
		const control = key.control!
		if (control === "guide") {
			window.open(
				`${import.meta.env?.BASE_URL ?? "/"}stream-deck.html`,
				"_blank",
				"noopener,noreferrer"
			)
			return
		}
		if (control === "home" || control === "panic") {
			this.allNotesOff()
			if (control === "home") {
				this.options.screen = "menu"
			}
		} else {
			const next = applyControl({ ...this.state, ...this.deckSize }, control)
			// Profile pads reassert their mode; keep held notes when it has not changed.
			if (
				next.mode === this.options.mode &&
				next.root === this.options.root &&
				this.options.screen === "play"
			) {
				return
			}
			this.allNotesOff()
			this.options.mode = next.mode
			this.options.root = next.root
			this.options.screen = "play"
		}
		changed(this)
		for (const update of this.sync) {
			update()
		}
		this.refresh()
	}

	setPad(index: number, value: PadBinding): void {
		const key = this.layout().find((key) => key.padIndex === index)
		if (!key) {
			return
		}
		const binding = resolvePadBinding(value, index, key.notes)
		if (
			binding.trigger &&
			this.layout().some(
				(other) => other.padIndex !== index && other.trigger === binding.trigger
			)
		) {
			throw new Error("That number key already belongs to another pad in this bank.")
		}
		this.allNotesOff()
		const bank = [...(this.options.banks[this.options.mode] ?? [])]
		bank[index] = binding
		this.options.banks = { ...this.options.banks, [this.options.mode]: bank }
		changed(this)
		this.refresh()
	}

	private editPad(key: DeckKey): void {
		this.allNotesOff()
		const mode = this.options.mode
		this.editor.open(
			key.padIndex!,
			{ label: key.label, trigger: key.trigger ?? "", notes: key.notes },
			this.layout()
				.filter((other) => other.padIndex !== key.padIndex)
				.map((other) => other.trigger ?? ""),
			(binding) => {
				if (this.options.mode === mode) {
					this.setPad(key.padIndex!, binding)
				}
			}
		)
	}

	private onKeyDown(event: KeyboardEvent): void {
		const navigation = deckNavigation(event)
		const keys = this.layout()
		const numberIndex =
			this.options.screen === "play"
				? padTriggerIndex(
						event,
						keys.map((key) => ({ trigger: key.trigger ?? "" }))
					)
				: -1
		const numbered = numberIndex >= 0 ? keys[numberIndex] : undefined
		if (
			!this.isConnected ||
			event.isComposing ||
			(!navigation && !numbered && !deckPosition(event, 8, 4))
		) {
			return
		}
		event.preventDefault()
		if (navigation) {
			if (!event.repeat) {
				this.control({ control: navigation })
			}
			return
		}
		const { columns, rows } = this.deckSize
		const position = numbered ?? deckPosition(event, columns, rows)
		if (!position || event.repeat) {
			return
		}
		const id = `shortcut:${deckShortcut(event)}`
		if (this.pendingReleases.has(id)) {
			this.release(id)
		}
		this.heldShortcuts.set(id, event.code || event.key)
		this.press(id, position.column, position.row)
	}

	private onKeyUp(event: KeyboardEvent): void {
		// Modifiers may be released first. A base-key release ends its held banks;
		// pending minimum-length notes in other banks continue independently.
		for (const [id, code] of this.heldShortcuts) {
			if (code === (event.code || event.key)) {
				this.heldShortcuts.delete(id)
				this.releaseSoon(id)
			}
		}
	}

	/** Redraw the on-screen deck. */
	refresh(): void {
		if (!this.gui) {
			return
		}
		const title = this.gui.querySelector<HTMLElement>(".stream-deck-screen-title")
		const name =
			this.options.screen === "menu"
				? "Home"
				: `${this.options.mode[0].toUpperCase()}${this.options.mode.slice(1)}`
		if (title && title.textContent !== name) {
			title.textContent = name
		}
		if (this.editControl) {
			this.editControl.hidden =
				this.options.screen !== "play" ||
				!["pads", "chords", "samples"].includes(this.options.mode)
		}
		const lit = new Set<string>()
		for (const press of this.presses.values()) {
			lit.add(`${press.column},${press.row}`)
		}
		const { columns, rows } = this.deckSize
		if (!this.view || this.view.columns !== columns || this.view.rows !== rows) {
			this.view?.element.remove()
			this.view = this.buildView(columns, rows)
			this.gui.prepend(this.view.element)
		}
		const view = this.view
		this.layout().forEach((key, index) => {
			const svg = keySvg(key, lit.has(`${key.column},${key.row}`))
			if (view.shown[index] !== svg) {
				view.shown[index] = svg
				view.images[index].src = svgDataUrl(svg)
			}
			view.buttons[index].setAttribute("aria-label", keyDescription(key))
			const control = key.control
			const shortcut =
				control === "home" ||
				control === "panic" ||
				(control?.startsWith("mode-") && control !== "mode-next")
					? deckNavigationHotkey(control)
					: control === "guide" || key.kind === "empty"
						? undefined
						: deckPlayHotkey(key)
			if (shortcut) {
				view.buttons[index].setAttribute("aria-keyshortcuts", deckShortcut(shortcut))
			} else {
				view.buttons[index].removeAttribute("aria-keyshortcuts")
			}
			view.buttons[index].disabled = key.kind === "empty"
		})
	}

	private buildView(columns: number, rows: number): DeckView {
		installDeckStyle()
		const shell = document.createElement("div"),
			grid = document.createElement("div"),
			buttons: HTMLButtonElement[] = [],
			images: HTMLImageElement[] = [],
			{ signal } = this.events
		shell.className = "stream-deck-shell nodrag nopan nowheel"
		grid.className = "stream-deck-grid"
		grid.style.gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`
		grid.setAttribute("role", "group")
		grid.setAttribute("aria-label", "Stream Deck")
		for (let row = 0; row < rows; row++) {
			for (let column = 0; column < columns; column++) {
				const button = document.createElement("button"),
					image = document.createElement("img"),
					hotkey = deckHotkey(column, row)
				button.type = "button"
				button.className = "stream-deck-key"
				if (hotkey) {
					button.setAttribute("aria-keyshortcuts", deckShortcut(hotkey))
				}
				image.alt = ""
				image.draggable = false
				button.append(image)
				const idFor = (suffix: string) => `screen:${suffix}:${column},${row}`
				button.addEventListener(
					EVENT_POINTER_DOWN,
					(event) => {
						if (event.button !== 0) {
							return
						}
						event.preventDefault()
						button.setPointerCapture?.(event.pointerId)
						this.press(
							idFor(String(event.pointerId)),
							column,
							row,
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
						(event) => this.release(idFor(String((event as PointerEvent).pointerId))),
						{ signal }
					)
				}
				button.addEventListener(
					EVENT_KEY_DOWN,
					(event) => {
						// Enter and Space press the focused key; deck shortcuts are handled globally.
						if (!["Enter", " "].includes(event.key)) {
							return
						}
						event.preventDefault()
						if (!event.repeat) {
							this.press(idFor("key"), column, row)
						}
					},
					{ signal }
				)
				button.addEventListener(
					EVENT_KEY_UP,
					(event) => {
						if (["Enter", " "].includes(event.key)) {
							this.release(idFor("key"))
						}
					},
					{ signal }
				)
				button.addEventListener(EVENT_FOCUS_OUT, () => this.release(idFor("key")), {
					signal
				})
				buttons.push(button)
				images.push(image)
				grid.append(button)
			}
		}
		shell.append(grid)
		return { element: shell, columns, rows, buttons, images, shown: [] }
	}

	async createGui(): Promise<HTMLElement> {
		if (this.gui) {
			return this.gui
		}
		const panel = devicePanel(),
			{ signal } = this.events
		panel.dataset.keyboardNotes = ""
		this.gui = panel
		this.sync = []
		const title = document.createElement("strong")
		title.className = "stream-deck-screen-title"
		title.setAttribute("role", "status")
		panel.append(title)

		const mode = gadgetSelect(
			"Screen",
			[
				{ name: "Home", value: "home" },
				...DECK_MODES.map((value) => ({
					name: value[0].toUpperCase() + value.slice(1),
					value
				}))
			],
			this.options.screen === "menu" ? "home" : this.options.mode,
			(value) => {
				if (value === "home") {
					this.control({ control: "home" })
				} else if (DECK_MODES.includes(value as DeckMode)) {
					this.control({ control: `mode-${value}` as DeckControl })
				}
			}
		)
		const scale = gadgetSelect(
			"Scale",
			DECK_SCALES.map((value) => ({ name: value.name, value: value.id })),
			this.options.scale,
			(value) => {
				if (value !== this.options.scale) {
					this.allNotesOff()
					this.options.scale = deckScale(value).id
					changed(this)
					this.refresh()
				}
			}
		)
		const model = gadgetSelect(
			"Stream Deck",
			DECK_MODELS.map((value) => ({ name: value.name, value: value.id })),
			this.options.model,
			(value) => {
				if (value !== this.options.model && DECK_MODELS.some((item) => item.id === value)) {
					this.allNotesOff()
					this.options.model = value
					changed(this)
					this.refresh()
				}
			}
		)
		panel.append(mode.host, scale.host, model.host)
		const edit = gadgetSwitch("Edit pads", false, (checked) => {
			this.allNotesOff()
			this.editing = checked
			if (!checked) {
				this.editor.close()
			}
		})
		this.editControl = edit.host
		panel.append(edit.host)
		const root = numberControl(
			panel,
			"Root note (MIDI)",
			this.options.root,
			ROOT_MIN,
			ROOT_MAX,
			(value) => {
				this.allNotesOff()
				this.options.root = value
				changed(this)
				this.refresh()
			}
		)
		numberControl(panel, "Velocity", this.options.velocity, 1, 127, (value) => {
			this.options.velocity = value
			changed(this)
		})
		numberControl(panel, "Channel", this.options.channel, 1, 16, (value) => {
			this.allNotesOff()
			this.options.channel = value
			changed(this)
		})
		numberControl(
			panel,
			"Minimum note length (ms)",
			this.options.minimumNote,
			0,
			2000,
			(value) => {
				this.options.minimumNote = value
				changed(this)
			},
			10
		)
		// Keys on the deck change the mode and root; keep the controls in step.
		this.sync.push(() => {
			mode.set(this.options.screen === "menu" ? "home" : this.options.mode)
			root.value = String(this.options.root)
		})

		const links = document.createElement("p")
		const guide = document.createElement("a")
		guide.textContent = "Stream Deck setup & profiles"
		guide.href = `${import.meta.env?.BASE_URL ?? "/"}stream-deck.html`
		guide.target = "_blank"
		guide.rel = "noopener noreferrer"
		links.append(guide)
		panel.append(links)

		document.addEventListener(
			EVENT_VISIBILITY_CHANGE,
			() => {
				if (document.hidden) {
					this.allNotesOff()
				}
			},
			{ signal }
		)
		this.refresh()
		return panel
	}

	async destroyGui(): Promise<void> {
		this.editor.close()
		this.editing = false
		this.editControl = undefined
		this.gui?.remove()
		this.gui = undefined
		this.view = undefined
		this.sync = []
	}

	async disconnect(): Promise<void> {
		this.allNotesOff()
		await super.disconnect()
	}

	destroy(): void {
		this.events.abort()
		void this.destroyGui()
		super.destroy()
	}
}
import type { IAudioOutput } from "./output-interface"
import type { IAudioCommand } from "../../commands/audio-command-interface"
import type { AudioClockTick } from "../../timing/audio-clock-tick"
import type { HarmonicState } from "../harmony"
import { NOTE_ON, NOTE_OFF } from "../../commands/commands"
import { action, devicePanel, numberControl } from "../device-controls"
import {
	TreeModel,
	TREE_TRUNK_LEAD,
	LEAF_OPEN_DURATION,
	branchArcU,
	branchLimit,
	branchRadius,
	leafLength,
	trunkRadiusAt,
	type TreeBranch
} from "./tree-model"
import {
	EVENT_POINTER_DOWN,
	EVENT_POINTER_MOVE,
	EVENT_POINTER_UP,
	EVENT_POINTER_CANCEL,
	EVENT_KEY_DOWN,
	EVENT_WHEEL
} from "../../events/event-constants"
import { NOTE_NAMES } from "../harmony"
import {
	createTreeRenderer,
	TREE_INSTANCE_FLOATS,
	TREE_INITIAL_CAPACITY,
	KIND_CAPSULE,
	KIND_FORK,
	KIND_FILLET,
	KIND_LEAF,
	KIND_WATER,
	type TreeRenderer,
	type TreeRenderView
} from "./tree-renderer"

type Color = readonly [number, number, number]
// Pitch-class hue follows the application's note colour wheel; velocity controls geometry.
const NOTE_COLORS: Color[] = Array.from({ length: 12 }, (_, note) => {
	const hue = note / 2
	const x = 1 - Math.abs((hue % 2) - 1)
	const rgb = [
		[1, x, 0],
		[x, 1, 0],
		[0, 1, x],
		[0, x, 1],
		[x, 0, 1],
		[1, 0, x]
	][Math.floor(hue)]
	return rgb.map((value) => 0.24 + value * 0.68) as [number, number, number]
})
const BARK: Color = [0.58, 0.43, 0.28]
const GROUND: Color = [0.18, 0.3, 0.27]
const WATER: Color = [0.42, 0.82, 0.99]
const HIGHLIGHT: Color = [1, 1, 1]

// One envelope per MIDI velocity keeps overlapping flashes bounded. A soft note
// can retrigger the tree without cutting short an earlier, stronger flash.
const FLASH_DURATIONS = Float64Array.from(
	{ length: 128 },
	(_, velocity) => 0.12 + 1.5 * (velocity / 127) ** 1.3
)

class InstanceList {
	data: Float32Array
	count = 0
	private capacity: number

	constructor(initialCapacity: number) {
		this.capacity = initialCapacity
		this.data = new Float32Array(initialCapacity * TREE_INSTANCE_FLOATS)
	}

	clear(): void {
		this.count = 0
	}

	push(
		ax: number,
		ay: number,
		bx: number,
		by: number,
		p1x: number,
		p1y: number,
		p1z: number,
		p1w: number,
		color: Color,
		alpha: number,
		kind: number,
		flashMask: number,
		subMode = 0,
		extra = 0
	): void {
		if (this.count >= this.capacity) {
			this.capacity *= 2
			const grown = new Float32Array(this.capacity * TREE_INSTANCE_FLOATS)
			grown.set(this.data)
			this.data = grown
		}
		const i = this.count++ * TREE_INSTANCE_FLOATS
		const d = this.data
		d[i] = ax
		d[i + 1] = ay
		d[i + 2] = bx
		d[i + 3] = by
		d[i + 4] = p1x
		d[i + 5] = p1y
		d[i + 6] = p1z
		d[i + 7] = p1w
		d[i + 8] = color[0]
		d[i + 9] = color[1]
		d[i + 10] = color[2]
		d[i + 11] = alpha
		d[i + 12] = kind
		d[i + 13] = flashMask
		d[i + 14] = subMode
		d[i + 15] = extra
	}
}

interface TreeOptions {
	audioContext?: Pick<AudioContext, "currentTime">
	now?: () => number
}

export default class OutputSongTree implements IAudioOutput {
	readonly uuid = `Output-SongTree-${crypto.randomUUID()}`
	readonly name = "Song Tree"
	readonly description = "Grow a living tree from notes, chords, velocity and the transport beat"
	readonly isHidden = false
	readonly requiresConnectionControl = false
	readonly configurationAffectsNoteRouting = false
	readonly model = new TreeModel()
	private connected = true
	private gui?: HTMLElement
	private canvas?: HTMLCanvasElement
	private status?: HTMLElement
	private renderer?: TreeRenderer
	private observer?: ResizeObserver
	private frame = 0
	private generation = 0
	private recovering = false
	private width = 480
	private height = 420
	private staticList = new InstanceList(TREE_INITIAL_CAPACITY)
	private bgList = new InstanceList(16)
	private fgList = new InstanceList(256)
	private bakedBranches = new Set<TreeBranch>()
	private activeBranches: TreeBranch[] = []
	private seenBranchCount = 0
	private syncedStaticCount = 0
	private beatPeriod = 0.5
	private beatAnchor: number
	private cameraX = 0
	private cameraY = 0
	private lastFrame = 0
	private viewMode: "follow" | "fit" | "manual" = "follow"
	private zoom = 1
	private scale = 1
	private zoomLabel?: HTMLOutputElement
	private flashTimes = new Float64Array(128).fill(-Infinity)
	private selectedBranch?: TreeBranch
	private branchControl?: HTMLInputElement
	private branchDetails?: HTMLElement

	private focusBranch(index: number): void {
		const branches = this.model.branches
		if (!branches.length) {
			return
		}
		const selected = Math.max(0, Math.min(branches.length - 1, Math.round(index)))
		const branch = (this.selectedBranch = branches[selected])
		this.viewMode = "manual"
		this.zoom = Math.max(1, this.scale)
		this.cameraX = branch.targetX
		this.cameraY = (branch.origin.y + this.model.tipY(branch, this.now)) / 2
		if (this.branchControl) {
			this.branchControl.value = String(selected + 1)
		}
		this.draw(this.now)
	}

	private bindNavigation(canvas: HTMLCanvasElement): void {
		canvas.tabIndex = 0
		canvas.style.touchAction = "none"
		canvas.style.cursor = "grab"
		let drag: { id: number; x: number; y: number } | undefined
		canvas.addEventListener(EVENT_POINTER_DOWN, (event) => {
			if (event.button !== 0) {
				return
			}
			event.stopPropagation()
			canvas.focus()
			canvas.setPointerCapture(event.pointerId)
			drag = { id: event.pointerId, x: event.clientX, y: event.clientY }
			this.viewMode = "manual"
			this.zoom = this.scale
			canvas.style.cursor = "grabbing"
		})
		canvas.addEventListener(EVENT_POINTER_MOVE, (event) => {
			if (!drag || drag.id !== event.pointerId) {
				return
			}
			event.stopPropagation()
			this.cameraX -= (event.clientX - drag.x) / this.scale
			this.cameraY += (event.clientY - drag.y) / this.scale
			drag.x = event.clientX
			drag.y = event.clientY
			this.draw(this.now)
		})
		const release = () => {
			drag = undefined
			canvas.style.cursor = "grab"
		}
		canvas.addEventListener(EVENT_POINTER_UP, release)
		canvas.addEventListener(EVENT_POINTER_CANCEL, release)
		canvas.addEventListener(
			EVENT_WHEEL,
			(event) => {
				event.preventDefault()
				event.stopPropagation()
				this.zoomBy(event.deltaY < 0 ? 1.15 : 1 / 1.15)
			},
			{ passive: false }
		)
		canvas.addEventListener(EVENT_KEY_DOWN, (event) => {
			const direction = {
				ArrowLeft: [-1, 0],
				ArrowRight: [1, 0],
				ArrowUp: [0, 1],
				ArrowDown: [0, -1]
			}[event.key]
			if (!direction) {
				return
			}
			event.preventDefault()
			event.stopPropagation()
			this.viewMode = "manual"
			this.zoom = this.scale
			this.cameraX += (direction[0] * 40) / this.scale
			this.cameraY += (direction[1] * 40) / this.scale
			this.draw(this.now)
		})
	}

	private triggerNote(note: number, velocity: number, channel: number): void {
		const now = this.now
		this.model.noteOn(note, velocity, channel, now)
		if (
			Number.isInteger(note) &&
			note >= 0 &&
			note <= 127 &&
			Number.isFinite(velocity) &&
			velocity > 0
		) {
			this.flashTimes[Math.max(1, Math.min(127, Math.round(velocity)))] = now
		}
	}

	private flashStrength(now: number): number {
		let strength = 0
		for (let velocity = 1; velocity <= 127; velocity++) {
			const age = now - this.flashTimes[velocity]
			if (age >= 0 && age < FLASH_DURATIONS[velocity]) {
				const remaining = 1 - age / FLASH_DURATIONS[velocity]
				strength = Math.max(
					strength,
					(0.15 + (0.7 * velocity) / 127) * remaining * remaining
				)
			}
		}
		return strength
	}

	private zoomBy(factor: number): void {
		this.zoom = Math.min(8, Math.max(0.000001, this.scale * factor))
		if (this.viewMode === "fit") {
			this.viewMode = "manual"
		}
		this.draw(this.now)
	}

	constructor(private readonly options: TreeOptions = {}) {
		this.beatAnchor = this.now
	}
	private get now(): number {
		return this.options.now?.() ?? performance.now() / 1000
	}
	get isConnected(): boolean {
		return this.connected
	}
	hasAudioOutput(): boolean {
		return false
	}
	hasMidiOutput(): boolean {
		return false
	}
	getNoteKey(command: IAudioCommand): string {
		return `${command.channel}:${command.number}`
	}
	sendCommand(command: IAudioCommand): void {
		if (!this.connected) {
			return
		}
		if (command.type === NOTE_ON) {
			this.triggerNote(command.number, command.velocity, command.channel)
		} else if (command.type === NOTE_OFF) {
			this.model.noteOff(command.number, command.channel, this.now)
		}
	}
	noteOn(note: number, velocity: number): void {
		if (this.connected) {
			this.triggerNote(note, velocity, 1)
		}
	}
	noteOff(note: number): void {
		this.model.noteOff(note, 1, this.now)
	}
	allNotesOff(): void {
		this.model.allNotesOff(this.now)
	}
	setHarmony(harmony: HarmonicState): void {
		this.model.harmony = { ...harmony }
	}
	onClockTick(tick: Readonly<AudioClockTick>): void {
		if (
			!this.connected ||
			!Number.isFinite(tick.stepDuration) ||
			tick.stepDuration <= 0 ||
			!Number.isFinite(tick.triggerAt)
		) {
			return
		}
		this.beatPeriod = tick.stepDuration * 4
		// Clock events arrive ahead of the audible beat. Translate audio time to the
		// animation clock instead of landing the droplet when the callback arrives.
		const ahead = this.options.audioContext
			? tick.triggerAt - this.options.audioContext.currentTime
			: 0
		this.beatAnchor = this.now + ahead - (tick.step % 4) * tick.stepDuration
	}
	stopClock(): void {
		this.beatAnchor = this.now
	}

	/** Emit GPU instances for one branch (crotch fillet, curved fork, vertical stem, pointed leaf). */
	private emitBranch(
		list: InstanceList,
		branch: TreeBranch,
		growth: number,
		now: number,
		trunkHeight: number,
		overrideColor?: Color
	): void {
		const limit = branchLimit(branch)
		const tip = Math.min(limit, growth)
		const origin = branch.origin
		if (tip <= origin.y) {
			return
		}
		const color = overrideColor ?? NOTE_COLORS[branch.note % 12]
		const flashMask = overrideColor ? 0 : 1
		const radius = branchRadius(branch.velocity)
		const parentRadius = branch.parent
			? branchRadius(branch.parent.velocity)
			: trunkRadiusAt(origin.y, Math.max(trunkHeight, origin.y + 40))
		const arcTop = origin.y + branch.arc

		if (branch.arc > 0) {
			const uMax = branchArcU(branch, tip - origin.y)
			if (uMax > 0.001) {
				// Concave wood-crotch fillet in the parent's color bridges trunk/parent smoothly into the fork.
				if (!overrideColor) {
					const parentColor = branch.parent ? NOTE_COLORS[branch.parent.note % 12] : BARK
					const parentVerticalBelow =
						!branch.parent || origin.y >= branch.parent.origin.y + branch.parent.arc + 2
					const filletK =
						Math.min(7.5, 2.2 + parentRadius * 0.55) * Math.min(1, uMax / 0.25)
					list.push(
						origin.x,
						origin.y,
						branch.targetX,
						arcTop,
						parentRadius,
						radius,
						uMax,
						filletK,
						parentColor,
						1,
						KIND_FILLET,
						flashMask,
						1,
						parentVerticalBelow ? 1 : 0.75
					)
				}
				// Smooth single-instance cubic Bezier fork with subtle initial shoulder taper.
				const startRadius = Math.min(parentRadius * 0.92, radius * 1.25)
				list.push(
					origin.x,
					origin.y,
					branch.targetX,
					arcTop,
					startRadius,
					radius,
					uMax,
					0,
					color,
					1,
					KIND_FORK,
					flashMask
				)
			}
		}

		// Vertical stem once the curved fork completes.
		if (tip > arcTop) {
			list.push(
				branch.targetX,
				arcTop,
				branch.targetX,
				tip,
				0,
				0,
				radius,
				radius,
				color,
				1,
				KIND_CAPSULE,
				flashMask
			)
		}

		// Finished branch unfurls a pointed botanical leaf at its tip, sized by velocity.
		if (branch.end !== undefined && tip >= limit) {
			const finish = this.model.finishTime(branch)
			const progress = Math.max(0, Math.min(1, (now - finish) / LEAF_OPEN_DURATION))
			const open = 1 - (1 - progress) ** 3
			const length = leafLength(branch) * open
			if (length > 0.4) {
				const tilt = branch.side * (0.22 + ((branch.note % 5) - 2) * 0.04)
				const tipX = branch.targetX + length * tilt
				const tipY = tip + length
				list.push(
					branch.targetX,
					tip,
					tipX,
					tipY,
					0,
					0,
					length * 0.35,
					0,
					color,
					1,
					KIND_LEAF,
					flashMask
				)
			}
		}
	}

	/** Promote newly finalized branches into the persistent static GPU buffer so they are never rebuilt. */
	private syncStaticBranches(now: number, trunkHeight: number): void {
		const branches = this.model.branches
		while (this.seenBranchCount < branches.length) {
			this.activeBranches.push(branches[this.seenBranchCount++])
		}
		if (!this.activeBranches.length) {
			return
		}
		const stillActive: TreeBranch[] = []
		for (const branch of this.activeBranches) {
			if (this.bakedBranches.has(branch)) {
				continue
			}
			if (this.model.isFinalized(branch, now)) {
				this.bakedBranches.add(branch)
				this.emitBranch(this.staticList, branch, branchLimit(branch), now, trunkHeight)
			} else {
				stillActive.push(branch)
			}
		}
		this.activeBranches = stillActive
		if (this.renderer && this.syncedStaticCount !== this.staticList.count) {
			this.renderer.syncStatic(
				this.staticList.data,
				this.staticList.count,
				this.syncedStaticCount
			)
			this.syncedStaticCount = this.staticList.count
		}
	}

	private resetStaticCache(): void {
		this.staticList.clear()
		this.bakedBranches.clear()
		this.activeBranches = []
		this.seenBranchCount = 0
		this.syncedStaticCount = 0
		this.renderer?.syncStatic(this.staticList.data, 0, 0)
	}

	private draw(now: number): void {
		if (!this.renderer || !this.canvas) {
			return
		}
		this.bgList.clear()
		this.fgList.clear()
		const flash = this.flashStrength(now)
		const elapsed = now - (this.lastFrame || now)
		const dt = Math.max(0, Math.min(0.1, elapsed))
		this.lastFrame = now

		const growth = this.model.heightAt(now)
		const trunk = this.model.started === undefined ? 0 : growth + TREE_TRUNK_LEAD
		let top = trunk
		let minX = 0
		let maxX = 0
		for (const branch of this.model.held.values()) {
			minX = Math.min(minX, branch.targetX)
			maxX = Math.max(maxX, branch.targetX)
		}
		const topX = (minX + maxX) / 2
		const follow = elapsed > 0.5 ? 1 : 1 - Math.exp(-dt * 6)
		this.scale = this.zoom

		if (this.viewMode === "fit" && this.model.started !== undefined) {
			minX = -24
			maxX = 24
			for (const branch of this.model.branches) {
				minX = Math.min(minX, branch.targetX - 18)
				maxX = Math.max(maxX, branch.targetX + 18)
				if (branch.end !== undefined) {
					top = Math.max(top, branchLimit(branch) + leafLength(branch))
				}
			}
			top += 16
			this.scale = Math.min(
				1,
				(this.width - 48) / (maxX - minX),
				(this.height - 48) / (top + 32)
			)
			this.cameraX = (minX + maxX) / 2
			this.cameraY = top / 2
		} else if (this.viewMode === "follow" || this.model.started === undefined) {
			this.cameraY +=
				(Math.max(
					(this.height * 0.34) / this.scale,
					top - (this.height * 0.18) / this.scale
				) -
					this.cameraY) *
				(dt ? follow : 1)
			this.cameraX += (topX - this.cameraX) * (dt ? follow : 1)
		}

		const scale = this.scale
		if (this.branchControl) {
			this.branchControl.max = String(Math.max(1, this.model.branches.length))
		}
		if (this.branchDetails) {
			const branch = this.selectedBranch
			this.branchDetails.textContent = branch
				? `${NOTE_NAMES[branch.note % 12]}${Math.floor(branch.note / 12) - 1} · channel ${branch.key.split(":")[0]} · velocity ${branch.velocity} · ${branch.end === undefined ? "held" : "released"}`
				: `${this.model.branches.length} branches · Drag, scroll, or use arrow keys to pan and zoom; choose a branch to inspect it.`
		}
		if (this.zoomLabel) {
			const label = `${this.viewMode === "fit" ? "Whole song · " : ""}${(scale * 100).toFixed(scale < 0.01 ? 3 : 0)}%`
			if (this.zoomLabel.value !== label) {
				this.zoomLabel.value = label
			}
		}

		// Ground line spans the visible horizontal world range at Y = 0.
		const halfWorldW = (this.width * 0.55) / scale
		this.bgList.push(
			this.cameraX - halfWorldW,
			0,
			this.cameraX + halfWorldW,
			0,
			0,
			0,
			1.1 / scale,
			1.1 / scale,
			GROUND,
			1,
			KIND_CAPSULE,
			0,
			1
		)

		if (this.model.started === undefined) {
			// Water droplet falls from sky to ground, landing exactly on each metronome beat.
			const phase =
				((((now - this.beatAnchor) % this.beatPeriod) + this.beatPeriod) %
					this.beatPeriod) /
				this.beatPeriod
			const skyY = this.cameraY + (this.height * 0.46) / scale
			const dropBottomY = skyY * (1 - phase * phase)
			const dropHeight = 16
			this.fgList.push(
				0,
				dropBottomY + dropHeight,
				0,
				dropBottomY,
				0,
				0,
				5.2,
				0,
				WATER,
				1,
				KIND_WATER,
				0,
				0
			)
			if (phase < 0.36) {
				const rp = phase / 0.36
				const ease = 1 - (1 - rp) ** 2
				const rx = 4 + ease * 46
				const ry = 1.6 + ease * 10
				const rippleAlpha = (1 - rp) ** 1.6 * 0.85
				this.fgList.push(
					0,
					0,
					rx,
					ry,
					0,
					0,
					1.35 * (1 - rp * 0.4),
					0,
					WATER,
					rippleAlpha,
					KIND_WATER,
					0,
					1
				)
			}
		} else {
			// Tapered living trunk + single-instance smooth concave ground root flare.
			const rBase = trunkRadiusAt(0, trunk)
			const rTip = trunkRadiusAt(trunk, trunk)
			const flareHeight = Math.min(38, trunk * 0.85)
			const flareExtra = 15 * Math.min(1, trunk / 70)
			if (flareHeight > 1) {
				this.bgList.push(
					0,
					0,
					0,
					flareHeight,
					0,
					0,
					flareExtra,
					trunkRadiusAt(flareHeight, trunk),
					BARK,
					1,
					KIND_FILLET,
					1,
					0
				)
			}
			this.bgList.push(
				0,
				Math.min(rBase * 0.5, trunk * 0.4),
				0,
				trunk,
				0,
				0,
				rBase,
				rTip,
				BARK,
				1,
				KIND_CAPSULE,
				1
			)

			// Promote finished branches into the persistent static buffer once; draw only active ones dynamically.
			this.syncStaticBranches(now, trunk)
			for (const branch of this.activeBranches) {
				this.emitBranch(this.fgList, branch, growth, now, trunk)
			}
			if (this.selectedBranch) {
				this.emitBranch(this.fgList, this.selectedBranch, growth, now, trunk, HIGHLIGHT)
			}
		}

		const view: TreeRenderView = {
			width: this.width,
			height: this.height,
			cameraX: this.cameraX,
			cameraY: this.cameraY,
			scale,
			flash
		}
		this.renderer.draw(
			view,
			this.bgList.data,
			this.bgList.count,
			this.fgList.data,
			this.fgList.count
		)
	}

	private resize(): void {
		if (!this.canvas) {
			return
		}
		const bounds = this.canvas.getBoundingClientRect()
		this.width = Math.max(240, bounds.width || 480)
		this.height = Math.max(240, bounds.height || 420)
		const ratio = Math.min(2, globalThis.devicePixelRatio || 1)
		this.canvas.width = Math.round(this.width * ratio)
		this.canvas.height = Math.round(this.height * ratio)
	}

	private animate = (): void => {
		this.frame = 0
		if (!this.gui || !this.connected || this.recovering) {
			return
		}
		if (!document.hidden && this.canvas?.isConnected) {
			try {
				this.draw(this.now)
			} catch {
				void this.startRenderer(
					this.renderer?.backend === "WebGPU"
						? 1
						: this.renderer?.backend === "WebGL2"
							? 2
							: 3
				)
				return
			}
		}
		this.frame = requestAnimationFrame(this.animate)
	}

	private async startRenderer(skip = 0): Promise<void> {
		const generation = ++this.generation
		this.recovering = true
		this.renderer?.destroy()
		this.renderer = undefined
		try {
			const result = await createTreeRenderer(() => {
				const canvas = document.createElement("canvas")
				canvas.style.cssText =
					"display:block;width:100%;height:420px;border-radius:12px;background:#060d13"
				canvas.setAttribute("role", "application")
				canvas.setAttribute(
					"aria-label",
					"Song tree: each note is a branch that arcs from the trunk and grows upwards, ending in a leaf. Drag, scroll, or use arrow keys to pan and zoom. Use branch controls to inspect any note."
				)
				return canvas
			}, skip)
			if (generation !== this.generation || !this.gui) {
				result.renderer.destroy()
				return
			}
			this.canvas?.remove()
			this.canvas = result.canvas
			this.bindNavigation(this.canvas)
			this.renderer = result.renderer
			// Re-upload any already baked static branches to the newly initialized GPU device.
			this.syncedStaticCount = 0
			if (this.staticList.count > 0) {
				this.renderer.syncStatic(this.staticList.data, this.staticList.count, 0)
				this.syncedStaticCount = this.staticList.count
			}
			this.gui.prepend(this.canvas)
			this.observer?.disconnect()
			if (typeof ResizeObserver !== "undefined") {
				this.observer = new ResizeObserver(() => this.resize())
				this.observer.observe(this.canvas)
			}
			this.resize()
			if (this.status) {
				this.status.textContent = `Held notes grow · Released notes leaf · ${this.renderer.backend}`
			}
		} catch {
			if (generation === this.generation && this.status) {
				this.status.textContent = "Tree rendering is unavailable in this browser."
			}
		} finally {
			if (generation === this.generation) {
				this.recovering = false
				if (this.renderer && !this.frame) {
					this.frame = requestAnimationFrame(this.animate)
				}
			}
		}
	}

	async createGui(): Promise<HTMLElement> {
		if (this.gui) {
			return this.gui
		}
		const panel = (this.gui = devicePanel())
		panel.style.cssText += ";width:min(560px,75vw);min-width:260px"
		this.status = document.createElement("small")
		this.status.textContent = "Preparing song tree…"
		this.status.setAttribute("role", "status")
		panel.append(this.status)
		const controls = document.createElement("div")
		controls.style.cssText = "display:flex;flex-wrap:wrap;gap:0.4rem;align-items:center"
		action(controls, "Zoom out", () => this.zoomBy(1 / 1.4))
		action(controls, "Zoom in", () => this.zoomBy(1.4))
		action(controls, "Fit whole song", () => {
			this.viewMode = "fit"
			this.draw(this.now)
		})
		action(controls, "Follow growth", () => {
			this.viewMode = "follow"
			this.zoom = 1
			this.lastFrame = 0
			this.draw(this.now)
		})
		this.zoomLabel = document.createElement("output")
		this.zoomLabel.setAttribute("aria-label", "Tree zoom")
		this.zoomLabel.value = "100%"
		controls.append(this.zoomLabel)
		panel.append(controls)
		const branchControls = document.createElement("div")
		branchControls.style.cssText = "display:flex;flex-wrap:wrap;gap:0.4rem;align-items:center"
		this.branchControl = numberControl(
			branchControls,
			"Branch",
			1,
			1,
			Number.MAX_SAFE_INTEGER,
			(value) => this.focusBranch(value - 1)
		)
		action(branchControls, "Previous branch", () =>
			this.focusBranch(Number(this.branchControl?.value ?? 1) - 2)
		)
		action(branchControls, "Next branch", () =>
			this.focusBranch(Number(this.branchControl?.value ?? 0))
		)
		this.branchDetails = document.createElement("small")
		panel.append(branchControls, this.branchDetails)
		action(panel, "Plant a new tree", () => {
			this.model.reset()
			this.resetStaticCache()
			this.flashTimes.fill(-Infinity)
			this.cameraX = this.cameraY = 0
			this.lastFrame = 0
			this.viewMode = "follow"
			this.zoom = 1
			this.selectedBranch = undefined
		})
		await this.startRenderer()
		return panel
	}

	async destroyGui(): Promise<void> {
		++this.generation
		cancelAnimationFrame(this.frame)
		this.frame = 0
		this.observer?.disconnect()
		this.observer = undefined
		this.renderer?.destroy()
		this.renderer = undefined
		this.gui?.remove()
		this.gui = undefined
		this.canvas = undefined
		this.status = undefined
		this.zoomLabel = undefined
		this.branchControl = undefined
		this.branchDetails = undefined
		this.recovering = false
	}

	async disconnect(): Promise<void> {
		this.allNotesOff()
		this.connected = false
		cancelAnimationFrame(this.frame)
		this.frame = 0
	}

	async connect(): Promise<void> {
		this.connected = true
		if (this.renderer && !this.frame) {
			this.frame = requestAnimationFrame(this.animate)
		}
	}

	destroy(): void {
		void this.disconnect()
		void this.destroyGui()
		this.model.reset()
		this.resetStaticCache()
	}
}
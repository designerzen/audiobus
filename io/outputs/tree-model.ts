import { describeChord } from "../../tuning/chords/describe-chord"
import type { HarmonicState } from "../harmony"

export interface TreePoint {
	x: number
	y: number
}

export interface TreeBranch {
	id: number
	key: string
	note: number
	velocity: number
	start: number
	end?: number
	/** Tree height at the moment the note was released. */
	releaseY?: number
	/** Where the branch leaves its parent branch, or the trunk. */
	origin: TreePoint
	/** The lane X coordinate the branch grows up vertically once its arc is complete. */
	targetX: number
	/** Height of the curved fork from origin.y to the start of the vertical stem. */
	arc: number
	/** Lowest height the tip may stop at, so short notes complete their arc and child forks stay attached. */
	floor: number
	side: number
	lane: number
	/** Preferred direction for chord progression weaving: away from (1) or towards (-1) the trunk. */
	direction: number
	parent?: TreeBranch
	/** The branch that occupied this lane before, restored if the current chord is rearranged. */
	under?: TreeBranch
}

export const TREE_SPEED = 42
/** The trunk's leading shoot stays this far above the growing branch tips. */
export const TREE_TRUNK_LEAD = 22
export const LEAF_OPEN_DURATION = 0.28
const GROUP_WINDOW = 0.055
const BASE_LANE_WIDTH = 24
const BASE_TRUNK_GAP = 30
const FORK_STEP = 14
/** Maximum consecutive overlapping chords chained on one side before rebalancing across the trunk. */
const MAX_PROGRESSION_CHAIN = 3

const arcHeight = (distance: number): number => Math.min(56, 14 + Math.abs(distance) * 0.48)

/** Cubic Bezier horizontal progress (control points 0, 0, 1, 1): vertical tangents at both ends. */
export const forkX = (u: number): number => u * u * (3 - 2 * u)

/** Cubic Bezier vertical progress (control points 0, 0.45, 0.55, 1): smooth, sweeping botanical arch. */
export const forkY = (u: number): number => {
	const v = 1 - u
	return 3 * v * v * u * 0.45 + 3 * v * u * u * 0.55 + u * u * u
}

/** Exact analytical inverse of forkX(u) = frac for frac in [0, 1]. */
function inverseForkX(frac: number): number {
	const clamped = Math.max(0, Math.min(1, frac))
	return 0.5 - Math.sin(Math.asin(1 - 2 * clamped) / 3)
}

/** A point on the curved fork for u in [0, 1]. Leaves parent vertically and arrives vertically in its lane. */
export function branchArcPoint(branch: TreeBranch, u: number): TreePoint {
	return {
		x: branch.origin.x + (branch.targetX - branch.origin.x) * forkX(u),
		y: branch.origin.y + branch.arc * forkY(u)
	}
}

/** Solve the Bezier parameter u in [0, 1] where forkY(u) * arc equals height. */
export function branchArcU(branch: TreeBranch, height: number): number {
	if (branch.arc <= 0 || height >= branch.arc) {
		return 1
	}
	if (height <= 0) {
		return 0
	}
	let low = 0
	let high = 1
	for (let step = 0; step < 18; step++) {
		const middle = (low + high) * 0.5
		if (forkY(middle) * branch.arc < height) {
			low = middle
		} else {
			high = middle
		}
	}
	return (low + high) * 0.5
}

export function branchPathPoint(branch: TreeBranch, height: number): TreePoint {
	if (height >= branch.arc) {
		return { x: branch.targetX, y: branch.origin.y + Math.max(0, height) }
	}
	return branchArcPoint(branch, branchArcU(branch, height))
}

/** The height a branch stops at. A held branch has no limit yet. */
export function branchLimit(branch: TreeBranch): number {
	return branch.end === undefined ? Infinity : Math.max(branch.releaseY ?? 0, branch.floor)
}

export function branchRadius(velocity: number): number {
	return 0.9 + (velocity / 127) * 3.8
}

export function leafLength(branch: TreeBranch): number {
	return 13 + (branch.velocity / 127) * 16
}

export function trunkRadiusAt(y: number, trunkHeight: number): number {
	const maturity = Math.min(1, trunkHeight / 220)
	const base = 4.6 + maturity * (2.6 + Math.min(3.2, Math.log1p(trunkHeight / 300) * 1.15))
	const tip = 4.2
	const t = trunkHeight > 0 ? Math.max(0, Math.min(1, y / trunkHeight)) : 0
	return base + (tip - base) * t
}

export class TreeModel {
	readonly held = new Map<string, TreeBranch>()
	readonly branches: TreeBranch[] = []
	started?: number
	harmony?: HarmonicState
	private serial = 0
	private side = -1
	private sideBefore = -1
	private sideChainDepth = 0
	private sideChainDepthBefore = 0
	private catchupY = 0
	private catchupYBefore = 0
	private group: TreeBranch[] = []
	private groupAt = -Infinity
	private groupY = 0
	private groupOffset = 0
	private previous: TreeBranch[] = []
	/** The newest branch in each lane, indexed by lane number (1-based), for left (0) and right (1). */
	private lanes: Array<Array<TreeBranch | undefined>> = [[], []]

	/** Height of the growing tree: proportional to musical time, with catch-up only if rapid notes must lift over fresh leaves. */
	heightAt = (time: number): number => {
		if (this.started === undefined) {
			return 0
		}
		return Math.max(0, time - this.started) * TREE_SPEED + this.catchupY
	}

	tipY(branch: TreeBranch, time: number): number {
		return Math.max(branch.origin.y, Math.min(branchLimit(branch), this.heightAt(time)))
	}

	tip(branch: TreeBranch, time: number): TreePoint {
		return branchPathPoint(branch, this.tipY(branch, time) - branch.origin.y)
	}

	/** Time at which a released branch's tip reaches its final limit and begins unfurling its leaf. */
	finishTime(branch: TreeBranch): number {
		if (branch.end === undefined || this.started === undefined) {
			return Infinity
		}
		return Math.max(
			branch.end,
			this.started + (branchLimit(branch) - this.catchupY) / TREE_SPEED
		)
	}

	/** True once a branch is released, no longer in the mutable chord window, and its leaf is fully open. */
	isFinalized(branch: TreeBranch, time: number): boolean {
		if (branch.end === undefined) {
			return false
		}
		if (this.group.includes(branch) && time - this.groupAt <= GROUP_WINDOW) {
			return false
		}
		return time >= this.finishTime(branch) + LEAF_OPEN_DURATION
	}

	noteOn(note: number, velocity: number, channel: number, now: number): void {
		if (!Number.isInteger(note) || note < 0 || note > 127 || !Number.isFinite(velocity)) {
			return
		}
		this.noteOff(note, channel, now)
		if (velocity <= 0) {
			return
		}
		const key = `${channel}:${note}`
		this.started ??= now
		if (
			now - this.groupAt > GROUP_WINDOW ||
			!this.group.some((branch) => branch.end === undefined)
		) {
			const gap = Number.isFinite(this.groupAt) ? Math.max(0, now - this.groupAt) : 0.25
			// Onsets close together cluster slightly tighter; longer gaps breathe naturally while staying compact.
			this.groupOffset = (0.5 - Math.exp(-gap / 0.45)) * 5.6
			this.previous = this.group
			this.group = []
			this.groupAt = now
			this.groupY = this.heightAt(now)
			this.sideBefore = this.side
			this.sideChainDepthBefore = this.sideChainDepth
			this.catchupYBefore = this.catchupY
		}
		const branch: TreeBranch = {
			id: this.serial++,
			key,
			note,
			velocity: Math.min(127, velocity),
			start: now,
			origin: { x: 0, y: this.groupY },
			targetX: 0,
			arc: 0,
			floor: 0,
			side: this.side,
			lane: 0,
			direction: 1
		}
		this.group.push(branch)
		this.held.set(key, branch)
		this.branches.push(branch)
		this.arrange()
	}

	private lanesOf(side: number): Array<TreeBranch | undefined> {
		return this.lanes[side < 0 ? 0 : 1]
	}

	/** The height above which a lane is completely free again, leaf and margin included. */
	private top(branch?: TreeBranch): number {
		return branch ? branchLimit(branch) + leafLength(branch) + 8 : -Infinity
	}

	private occupy(branch: TreeBranch, side: number, lane: number): void {
		const lanes = this.lanesOf(side)
		branch.side = side
		branch.lane = lane
		branch.under = lanes[lane]
		lanes[lane] = branch
	}

	private laneX(side: number, lane: number): number {
		return side * (BASE_TRUNK_GAP + (lane - 1) * BASE_LANE_WIDTH + this.groupOffset)
	}

	private live(side: number, lane: number): boolean {
		const branch = this.lanesOf(side)[lane]
		return branch !== undefined && branch.end === undefined
	}

	/** The growing branch furthest from the trunk on a side: nothing beyond it can be crossed. */
	private outermost(side: number): TreeBranch | undefined {
		const lanes = this.lanesOf(side)
		for (let lane = lanes.length - 1; lane >= 1; lane--) {
			if (this.live(side, lane)) {
				return lanes[lane]
			}
		}
		return undefined
	}

	/** Compute the minimum origin.y so an arc from fromX to targetLane clears every crossed and target lane.
	 * Returns Infinity if any lane along the arc is currently live (still growing). */
	private clearanceY(
		side: number,
		fromX: number,
		fromLane: number,
		targetLane: number,
		arc: number
	): number {
		const lanes = this.lanesOf(side)
		const targetX = this.laneX(side, targetLane)
		const span = targetX - fromX
		const lowLane = Math.min(fromLane, targetLane)
		const highLane = Math.max(fromLane, targetLane)
		let required = -Infinity
		for (let lane = Math.max(1, lowLane); lane <= highLane; lane++) {
			if (lane === fromLane) {
				continue
			}
			const existing = lanes[lane]
			if (!existing) {
				continue
			}
			if (existing.end === undefined) {
				return Infinity
			}
			const existingTop = this.top(existing)
			if (lane === targetLane) {
				required = Math.max(required, existingTop - arc * 0.5)
			} else if (Math.abs(span) > 0.001) {
				const frac = (existing.targetX - fromX) / span
				if (frac > 0 && frac < 1) {
					const uCross = inverseForkX(frac)
					const uSafe = Math.max(0.05, uCross - 0.14)
					required = Math.max(required, existingTop - arc * forkY(uSafe))
				}
			}
		}
		return required
	}

	/** Fork a branch from an active parent into a target lane, strictly clear of every stem and leaf. */
	private fork(branch: TreeBranch, parent: TreeBranch, lane: number, base: number): number {
		const side = parent.side
		const targetX = this.laneX(side, lane)
		const inward = lane < parent.lane
		// Wait until the parent is nearly vertical before forking so crotch fillets sit flush on the stem.
		const parentMinY = parent.origin.y + (parent.arc ? parent.arc * (inward ? 1.0 : 0.92) : 6)
		const estimateX = branchPathPoint(parent, Math.max(base, parentMinY) - parent.origin.y).x
		const arc = arcHeight(targetX - estimateX)
		const clearY = this.clearanceY(side, estimateX, parent.lane, lane, arc)
		const y = Math.max(base, parentMinY, clearY < Infinity ? clearY : base)
		const originX = branchPathPoint(parent, y - parent.origin.y).x
		const finalArc = arcHeight(targetX - originX)
		branch.parent = parent
		branch.origin = { x: originX, y }
		branch.targetX = targetX
		branch.arc = finalArc
		branch.floor = y + finalArc
		parent.floor = Math.max(parent.floor, y + 10)
		this.occupy(branch, side, lane)
		return y
	}

	/** Choose the highest-symmetry trunk-attached root lane for a chord of size `count` on `side`. */
	private chooseTrunkRootLane(
		side: number,
		count: number,
		y: number
	): { lane: number; originY: number } | undefined {
		// 1-2 notes take lane 1; 3-4 notes center in lane 2 (1 inner + 1-2 outer); 5+ center in lane 3.
		const desired = count >= 3 ? Math.min(3, 1 + Math.floor((count - 1) / 2)) : 1
		for (let lane = desired; lane >= 1; lane--) {
			const targetX = this.laneX(side, lane)
			const arc = arcHeight(targetX)
			const clear = this.clearanceY(side, 0, 0, lane, arc)
			if (clear === Infinity) {
				continue
			}
			// Prefer a centered root only if it doesn't force a large vertical lift past old leaves.
			if (lane > 1 && clear > y + 14) {
				continue
			}
			if (clear <= y + 16) {
				return { lane, originY: Math.max(y, clear) }
			}
		}
		return undefined
	}

	/** Lay out the current note or chord. Notes of one chord arrive over GROUP_WINDOW,
	 * so the active group is laid out cleanly from scratch whenever another note joins it. */
	private arrange(): void {
		const group = this.group
		const y = this.groupY
		for (const branch of group) {
			const lanes = this.lanesOf(branch.side)
			if (lanes[branch.lane] === branch) {
				lanes[branch.lane] = branch.under
			}
			branch.under = branch.parent = undefined
		}
		const rootPitch =
			describeChord(group.map((branch) => branch.note)).root ?? this.harmony?.root
		const root =
			group.find((branch) => branch.note % 12 === rootPitch) ??
			group.reduce((a, b) => (a.note < b.note ? a : b))
		const progression = group.length > 1 && this.previous.length > 1
		const heldPrevious = this.previous.filter((branch) => branch.end === undefined)
		this.side = this.sideBefore
		this.sideChainDepth = this.sideChainDepthBefore
		root.direction = 1

		const preferredSide = -this.sideBefore
		const oppositeOpen = this.chooseTrunkRootLane(preferredSide, group.length, y) !== undefined

		if (
			progression &&
			heldPrevious.length > 0 &&
			(this.sideChainDepthBefore < MAX_PROGRESSION_CHAIN || !oppositeOpen)
		) {
			// Overlapping chord progression: fork from an active branch of the previous chord
			// (never from a finished branch) and weave back into vacated inner lanes to interlock.
			const side = heldPrevious[0].side
			const inner = heldPrevious.reduce((a, b) => (a.lane < b.lane ? a : b))
			const freeInner: number[] = []
			for (let lane = inner.lane - 1; lane >= 1 && !this.live(side, lane); lane--) {
				freeInner.push(lane)
			}
			const weaveInward = freeInner.length >= 1
			const anchor = weaveInward ? inner : this.outermost(side)!
			const targetLane = anchor.lane + (weaveInward ? -1 : 1)
			root.direction = weaveInward ? -1 : 1
			this.side = side
			this.sideChainDepth = this.sideChainDepthBefore + 1
			this.fork(root, anchor, targetLane, y)
		} else {
			// Start a balanced new bough from the trunk on alternating sides.
			// If both sides are occupied by still-growing stems, fork from the less crowded outermost live branch.
			let placed = false
			for (const candidateSide of [preferredSide, -preferredSide]) {
				const slot = this.chooseTrunkRootLane(candidateSide, group.length, y)
				if (slot) {
					this.side = candidateSide
					this.sideChainDepth = 0
					root.origin = { x: 0, y: slot.originY }
					root.targetX = this.laneX(candidateSide, slot.lane)
					root.arc = arcHeight(root.targetX)
					root.floor = root.origin.y + root.arc
					this.occupy(root, candidateSide, slot.lane)
					placed = true
					break
				}
			}
			if (!placed) {
				const a = this.outermost(preferredSide)
				const b = this.outermost(-preferredSide)
				const parent = a && b ? (a.lane <= b.lane ? a : b) : (a ?? b)
				if (parent) {
					this.side = parent.side
					this.sideChainDepth = 0
					this.fork(root, parent, parent.lane + 1, y)
				} else {
					// Both sides had tall recent leaves above y + 16; lift lane 1 cleanly above them.
					const side = preferredSide
					const targetX = this.laneX(side, 1)
					const arc = arcHeight(targetX)
					const clear = this.clearanceY(side, 0, 0, 1, arc)
					this.side = side
					this.sideChainDepth = 0
					root.origin = { x: 0, y: Math.max(y, clear < Infinity ? clear : y) }
					root.targetX = targetX
					root.arc = arc
					root.floor = root.origin.y + arc
					this.occupy(root, side, 1)
				}
			}
		}
		this.catchupY = this.catchupYBefore + Math.max(0, root.origin.y - y)

		// Arrange chord sub-branches symmetrically around their root (using both inward and outward
		// free lanes when available), with furthest siblings forking lowest so arcs nest cleanly.
		const children = group.filter((branch) => branch !== root).sort((a, b) => a.note - b.note)
		const side = root.side
		const inwardLanes: number[] = []
		const outwardLanes: number[] = []
		for (let lane = root.lane - 1; lane >= 1 && !this.live(side, lane); lane--) {
			inwardLanes.push(lane)
		}
		for (
			let lane = root.lane + 1;
			outwardLanes.length < children.length && !this.live(side, lane);
			lane++
		) {
			outwardLanes.push(lane)
		}

		// Assign lower notes to inward lanes (when centered or weaving inward) and upper notes outward.
		const chosen: number[] = []
		const innerBudget =
			root.direction < 0
				? Math.min(inwardLanes.length, children.length)
				: Math.min(inwardLanes.length, Math.floor(children.length / 2))
		for (let i = 0; i < innerBudget; i++) {
			chosen.push(inwardLanes[i])
		}
		for (let i = 0; chosen.length < children.length && i < outwardLanes.length; i++) {
			chosen.push(outwardLanes[i])
		}
		for (let i = innerBudget; chosen.length < children.length && i < inwardLanes.length; i++) {
			chosen.push(inwardLanes[i])
		}

		// Sort chosen lanes so lower pitches sit closer to the trunk and higher pitches sit further out,
		// then fork furthest-first on each side of the root so curves nest without crossing.
		chosen.sort((a, b) => a - b)
		const nextBase = [0, 0]
		const order = chosen
			.map((_, index) => index)
			.sort((a, b) => Math.abs(chosen[b] - root.lane) - Math.abs(chosen[a] - root.lane))
		for (const index of order) {
			const lane = chosen[index]
			const outward = Number(lane > root.lane)
			nextBase[outward] =
				this.fork(children[index], root, lane, nextBase[outward]) + FORK_STEP
		}

		// If dense live polyphony blocked lanes beside the root, attach remaining chord notes beyond the outermost live stem.
		for (const child of children.slice(chosen.length)) {
			const parent = this.outermost(side)
			this.fork(
				child,
				parent ?? root,
				parent ? parent.lane + 1 : this.lanesOf(side).length,
				y
			)
		}
		for (const branch of group) {
			branch.direction = root.direction
		}
	}

	noteOff(note: number, channel: number, now: number): void {
		const key = `${channel}:${note}`
		const branch = this.held.get(key)
		if (branch) {
			this.release(branch, now)
			this.held.delete(key)
		}
	}

	allNotesOff(now: number): void {
		for (const branch of this.held.values()) {
			this.release(branch, now)
		}
		this.held.clear()
	}

	private release(branch: TreeBranch, now: number): void {
		branch.end = Math.max(branch.start, now)
		branch.releaseY = this.heightAt(branch.end)
	}

	reset(): void {
		this.branches.length = 0
		this.held.clear()
		this.started = undefined
		this.serial = 0
		this.group = []
		this.groupAt = -Infinity
		this.groupY = 0
		this.groupOffset = 0
		this.previous = []
		this.side = this.sideBefore = -1
		this.sideChainDepth = this.sideChainDepthBefore = 0
		this.catchupY = this.catchupYBefore = 0
		this.lanes = [[], []]
	}
}
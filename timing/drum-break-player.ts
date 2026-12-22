import type { AudioClockTick } from "./audio-clock-tick.ts"
import type { DrumGroove, PercussionHit } from "./percussion-types.ts"
import {
	compileDrumFeel,
	getDrumGrid,
	getDrumPartTime,
	type CompiledDrumFeel,
	type DrumGrid
} from "./drum-feel.ts"

const METADATA_KEYS = new Set([
	"performance",
	"timing",
	"stepsPerBar",
	"meter",
	"groups",
	"feel",
	"feelOptions",
	"protectedLanes"
])

export interface DrumBreakSettings {
	energy: number
	density: number
	tension: number
	fillChance: number
	chaos: number
	activityResponse: number
	rapidPercussion: boolean
	tuningNote: number
	muteKick: boolean
	muteSnare: boolean
	muteHat: boolean
	muteClap: boolean
	swing?: number
	feel?: number
}

interface CompiledGrooveCache {
	groove: DrumGroove
	grid: DrumGrid
	feel: CompiledDrumFeel
	protectedLanes: Set<string>
}

/** The transport selects each pattern position; note events never advance or restart it. */
export class DrumBreakPlayer {
	private lastStep: number | undefined
	private activity = 0
	private pendingNotes = 0
	private fillRequested = false
	private cache?: CompiledGrooveCache

	recordActivity(velocity: number): void {
		if (Number.isFinite(velocity) && velocity > 0) {
			this.pendingNotes = Math.min(4, this.pendingNotes + 1)
		}
	}

	requestFill(): void {
		this.fillRequested = true
	}

	reset(): void {
		this.lastStep = undefined
		this.activity = 0
		this.pendingNotes = 0
		this.fillRequested = false
	}

	private getCompiled(groove: DrumGroove): CompiledGrooveCache {
		if (this.cache?.groove === groove) {
			return this.cache
		}
		const grid = getDrumGrid(groove)
		const feel = compileDrumFeel(groove, grid)
		const protectedLanes = new Set(groove.protectedLanes ?? [])
		this.cache = { groove, grid, feel, protectedLanes }
		return this.cache
	}

	render(
		tick: Readonly<AudioClockTick>,
		groove: DrumGroove,
		settings: Readonly<DrumBreakSettings>
	): PercussionHit[] {
		if (
			!Number.isSafeInteger(tick.step) ||
			tick.step < 0 ||
			!Number.isFinite(tick.triggerAt) ||
			!Number.isFinite(tick.stepDuration) ||
			tick.stepDuration <= 0 ||
			tick.step === this.lastStep
		) {
			return []
		}
		if (this.lastStep !== undefined && tick.step < this.lastStep) {
			this.reset()
		}
		const elapsed = Math.max(1, tick.step - (this.lastStep ?? tick.step)) * tick.stepDuration
		this.activity = Math.min(
			1,
			this.activity * Math.exp(-elapsed / 2) + this.pendingNotes * 0.075
		)
		this.pendingNotes = 0
		this.lastStep = tick.step

		const { grid, feel, protectedLanes } = this.getCompiled(groove)
		const stepInBar = tick.step % grid.stepsPerBar
		const feelAmount =
			settings.feel !== undefined && Number.isFinite(settings.feel)
				? Math.min(1, Math.max(0, settings.feel))
				: 1
		const swing =
			settings.swing !== undefined && Number.isFinite(settings.swing)
				? Math.min(0.45, Math.max(0, settings.swing))
				: 0
		const quarterDuration = tick.bpm > 0 ? 60 / tick.bpm : tick.stepDuration * grid.stepsPerBeat
		const sixteenth = (stepInBar / grid.stepsPerBeat) * 4
		const swingOffset =
			feel.swingable &&
			Math.abs(sixteenth - Math.round(sixteenth)) < 1e-6 &&
			Math.round(sixteenth) % 2 === 1
				? (swing * quarterDuration) / 4
				: 0
		const timingContext = {
			offsets: feel.offsets[stepInBar],
			expressiveOffsets: feel.expressiveOffsets[stepInBar],
			laneDelays: feel.delays,
			quarterDuration,
			feelAmount,
			swingOffset
		}

		const hits: PercussionHit[] = []
		const bar = Math.floor(tick.step / grid.stepsPerBar)
		const phrase = Math.floor(bar / 4)
		const muted = (part: string) =>
			(part === "kick" && settings.muteKick) ||
			(part === "snare" && settings.muteSnare) ||
			(part === "hat" && settings.muteHat) ||
			(part === "clap" && settings.muteClap)
		for (const [part, sequence] of Object.entries(groove)) {
			if (
				METADATA_KEYS.has(part) ||
				!Array.isArray(sequence) ||
				!sequence.length ||
				muted(part) ||
				settings.density <= 0
			) {
				continue
			}
			const position = tick.step % sequence.length
			const velocity = (sequence as readonly number[])[position]
			if (typeof velocity !== "number" || velocity <= 0) {
				continue
			}
			// Preserve protected timelines and strong accents when thinning sparse patterns.
			if (
				settings.density < 0.5 &&
				!protectedLanes.has(part) &&
				!feel.strong[stepInBar] &&
				velocity < 180 &&
				(position % 8) / 8 >= settings.density * 2
			) {
				continue
			}
			const accent = 1 + ((feel.accentsCompiled[stepInBar][part] ?? 1) - 1) * feelAmount
			const triggerAt =
				feelAmount > 0 || swingOffset > 0
					? getDrumPartTime(timingContext, part, tick.triggerAt)
					: tick.triggerAt
			const open =
				part === "hat" &&
				feel.openHats !== false &&
				!feel.strong[stepInBar] &&
				stepInBar % 4 === 3 &&
				settings.tension > 0.35
			// Style-appropriate bar-4 phrase colour replaces a non-accent snare stroke.
			let resolvedPart = part
			if (
				part === "snare" &&
				feelAmount > 0 &&
				bar % 4 === 3 &&
				feel.colours.length > 0 &&
				!protectedLanes.has("snare") &&
				!feel.strong[stepInBar] &&
				velocity < 180
			) {
				const colour = feel.colours[phrase % feel.colours.length]
				if (!groove[colour]) {
					resolvedPart = colour
				}
			}
			hits.push({
				part: resolvedPart,
				velocity: Math.min(1, (velocity / 255) * (0.5 + settings.energy * 0.5) * accent),
				triggerAt,
				...(open ? { open: true } : {}),
				tuningNote: settings.tuningNote
			})
		}

		const busy = Math.max(0, this.activity - 0.5) * 2 * settings.activityResponse
		const variationBar = ((bar * 37) % 100) / 100 < settings.fillChance * busy
		const fillWindowStart = Math.max(
			0,
			grid.stepsPerBar - Math.max(2, Math.round(grid.stepsPerBar / 4))
		)
		const presetTiming = groove.timing
		const presetSubdivisionStep =
			Boolean(presetTiming) &&
			settings.rapidPercussion &&
			(tick.step - (presetTiming?.phase ?? 0)) % (presetTiming?.every ?? 4) === 0

		if (
			settings.density > 0 &&
			(presetSubdivisionStep ||
				(stepInBar >= fillWindowStart && (this.fillRequested || variationBar)))
		) {
			const part =
				!presetSubdivisionStep && settings.tension > 0.5 && tick.step % 2 === 1
					? "snare"
					: "hat"
			if (!muted(part)) {
				const division = presetSubdivisionStep
					? presetTiming!.style === "sextuplet"
						? 6
						: presetTiming!.style === "rapid"
							? 4
							: 3
					: settings.rapidPercussion
						? 3
						: 2
				for (let position = 1; position < division; position++) {
					hits.push({
						part,
						velocity: Math.min(
							0.2,
							0.08 + settings.energy * 0.08 + settings.chaos * 0.04
						),
						triggerAt: tick.triggerAt + (tick.stepDuration * position) / division,
						lengthScale: Math.min(0.4, 1.4 / division),
						tuningNote: settings.tuningNote
					})
				}
			}
		}
		if (stepInBar === grid.stepsPerBar - 1) {
			this.fillRequested = false
		}
		return hits
	}
}
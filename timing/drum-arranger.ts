import type {
	DrumArrangerOptions,
	DrumIntent,
	DrumGroove,
	DrumParts,
	DrumStepContext,
	DrumPerformanceInput,
	DrumPerformancePreset,
	DrumSubHit,
	DrumSubdivisionStyle,
	PercussionEnvelope,
	IDrumArranger
} from "./percussion-types.ts"
import {
	kickSequences,
	snareSequences,
	hatSequences,
	drumRollSequence,
	DRUM_GROOVES,
	AUXILIARY_DRUM_LANES
} from "./drum-patterns.ts"
import { compileDrumFeel, getDrumGrid, type CompiledDrumFeel, type DrumGrid } from "./drum-feel.ts"

const CORE_LANES = ["kick", "snare", "hat", "clap"] as const
const SOUND_LANES = new Set<string>([...CORE_LANES, "cowbell", ...AUXILIARY_DRUM_LANES])

const DEFAULT_INTENT: DrumIntent = {
	energy: 0.5,
	density: 0.5,
	tension: 0.35,
	fillChance: 0.35,
	rollChance: 0.25,
	chaos: 0.15,
	muteKick: false,
	muteSnare: false,
	muteHat: false,
	muteClap: false
}

export const DRUM_PERFORMANCE_PRESETS = Object.freeze({
	steady: Object.freeze({ id: "steady", title: "Steady" }),
	crescendo: Object.freeze({ id: "crescendo", title: "Crescendo" }),
	bridge: Object.freeze({ id: "bridge", title: "Bridge" }),
	"snare-roll": Object.freeze({ id: "snare-roll", title: "Snare Roll" }),
	breakdown: Object.freeze({ id: "breakdown", title: "Breakdown" }),
	drop: Object.freeze({ id: "drop", title: "Drop" })
})

const PERFORMANCE_PRESET_IDS = new Set(["auto", ...Object.keys(DRUM_PERFORMANCE_PRESETS)])
const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value))
const clampVelocity = (value: number) => Math.round(Math.min(255, Math.max(0, value)))
const wrap = (index: number, length: number) => ((index % length) + length) % length

// Additional hits scheduled inside the current beat. Keeping these as offsets
// avoids increasing the master clock rate and gives tuplets an exact grid.
export const createDrumSubHits = ({
	inFill,
	inRoll,
	stepInPhrase,
	bpm,
	intent,
	style = "auto",
	random = Math.random,
	stepDuration,
	maxEvents = 7
}: {
	inFill: boolean
	inRoll: boolean
	stepInPhrase: number
	bpm: number
	intent: Pick<DrumIntent, "density" | "energy" | "tension">
	style?: DrumSubdivisionStyle
	random?: () => number
	stepDuration?: number
	maxEvents?: number
}): DrumSubHit[] => {
	if ((!inFill && !inRoll) || !Number.isFinite(bpm) || bpm <= 0) {
		return []
	}
	const beat = stepDuration ?? 60 / bpm
	const events: DrumSubHit[] = []
	const add = (lane: string, division: number, positions: number[], strength: number) =>
		positions.forEach((position) => {
			const accent = position === positions.length - 1 ? 1 : 0.82 + random() * 0.12
			events.push({
				lane,
				offset: (beat * position) / division,
				velocity: clampVelocity(strength * accent),
				division
			})
		})
	if (inFill) {
		const tripletFill =
			style === "triplet" ||
			style === "sextuplet" ||
			(style === "auto" && stepInPhrase % 2 === 0)
		const density = intent.density + intent.energy + intent.tension
		if (tripletFill) {
			const hatDivision = style === "triplet" ? 3 : 6
			add(
				"hat",
				hatDivision,
				Array.from({ length: hatDivision - 1 }, (_, index) => index + 1),
				105 + intent.energy * 100
			)
		} else {
			const division = style === "rapid" || density > 1.75 ? 8 : 4
			add(
				"hat",
				division,
				Array.from({ length: division - 1 }, (_, index) => index + 1),
				100 + intent.energy * 105
			)
		}
	} else if (inRoll) {
		add("hat", 3, [1, 2], 95 + intent.energy * 105)
	}
	const densityGain = Math.min(0.6, 1 / Math.sqrt(Math.max(1, events.length)))
	return events
		.slice(0, Math.max(0, maxEvents))
		.map((event) => ({
			...event,
			velocity: clampVelocity(event.velocity * densityGain),
			lengthScale:
				event.lane === "hat"
					? Math.min(0.55, 1.8 / event.division)
					: Math.min(0.65, 2.4 / event.division)
		}))
		.sort((a, b) => a.offset - b.offset)
}

export const applyDrumSubHitEnvelope = (
	options: PercussionEnvelope,
	event: DrumSubHit,
	output?: Partial<PercussionEnvelope>
): PercussionEnvelope => {
	const minimumLength = event.lane === "hat" ? 0.025 : 0.04
	const length = Math.max(minimumLength, options.length * (event.lengthScale ?? 1))
	const scaled: PercussionEnvelope = Object.assign(output ?? {}, options)
	scaled.length = length
	scaled.attack = Math.min(options.attack, length * 0.15)
	scaled.decay = Math.min(options.decay, length * 0.3)
	if (Number.isFinite(options.release)) {
		scaled.release = Math.min(options.release!, length * 0.35)
	} else if (output) {
		delete scaled.release
	}
	return scaled
}

const hashSeed = (value: unknown) => {
	const text = String(value ?? "photosynth-drums")
	let hash = 2166136261
	for (let i = 0; i < text.length; i++) {
		hash ^= text.charCodeAt(i)
		hash = Math.imul(hash, 16777619)
	}
	return hash >>> 0
}

const createRandom = (seed: unknown) => {
	let state = hashSeed(seed)
	return () => {
		state += 0x6d2b79f5
		let value = state
		value = Math.imul(value ^ (value >>> 15), value | 1)
		value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
		return ((value ^ (value >>> 14)) >>> 0) / 4294967296
	}
}

const sequenceDensity = (sequence: readonly number[]) => {
	const hits = sequence.filter((value) => value > 0).length
	return hits / sequence.length
}

const sequenceEnergy = (sequence: readonly number[]) => {
	const total = sequence.reduce((sum, value) => sum + value, 0)
	return total / (sequence.length * 255)
}

interface DrumCell {
	id: string
	index: number
	lane: string
	sequence: readonly number[]
	density: number
	energy: number
	length: number
	anchors?: Uint8Array
}

const createCells = (lane: string, sequences: readonly (readonly number[])[]): DrumCell[] =>
	sequences.map((sequence, index) => ({
		id: `${lane}-${index}`,
		index,
		lane,
		sequence,
		density: sequenceDensity(sequence),
		energy: sequenceEnergy(sequence),
		length: sequence.length
	}))

const chooseWeighted = <T>(
	items: readonly T[],
	score: (item: T) => number,
	random: () => number
): T => {
	let total = 0
	const weighted = items.map((item) => {
		const weight = Math.max(0.001, score(item))
		total += weight
		return { item, weight }
	})
	let cursor = random() * total
	for (const entry of weighted) {
		cursor -= entry.weight
		if (cursor <= 0) {
			return entry.item
		}
	}
	return weighted[weighted.length - 1].item
}

const TEMPO_PROFILES = Object.freeze({
	unknown: Object.freeze({
		name: "unknown",
		density: 0.5,
		fillChance: 0.9,
		rollChance: 0.8,
		stability: 0.9
	}),
	slow: Object.freeze({
		name: "slow",
		density: 0.7,
		fillChance: 1.2,
		rollChance: 1.1,
		stability: 0.75
	}),
	medium: Object.freeze({
		name: "medium",
		density: 0.55,
		fillChance: 1,
		rollChance: 0.9,
		stability: 0.9
	}),
	fast: Object.freeze({
		name: "fast",
		density: 0.42,
		fillChance: 0.75,
		rollChance: 0.65,
		stability: 1.05
	}),
	veryFast: Object.freeze({
		name: "very-fast",
		density: 0.32,
		fillChance: 0.55,
		rollChance: 0.45,
		stability: 1.2
	})
})

type TempoProfile = (typeof TEMPO_PROFILES)[keyof typeof TEMPO_PROFILES]

const getTempoProfile = (bpm: number): TempoProfile => {
	if (!Number.isFinite(bpm) || bpm <= 0) {
		return TEMPO_PROFILES.unknown
	}
	if (bpm < 72) {
		return TEMPO_PROFILES.slow
	}
	if (bpm < 118) {
		return TEMPO_PROFILES.medium
	}
	if (bpm < 154) {
		return TEMPO_PROFILES.fast
	}
	return TEMPO_PROFILES.veryFast
}

const createFill = (
	lane: string,
	stepInPhrase: number,
	phraseLength: number,
	_tempoProfile: TempoProfile,
	intent: DrumIntent,
	fillWindow = 8
) => {
	const remaining = phraseLength - stepInPhrase
	if (remaining > fillWindow) {
		return 0
	}
	const fillStep = fillWindow - remaining
	const ramp = (fillStep + 1) / fillWindow
	const energy = clamp(0.45 + intent.energy * 0.55)
	switch (lane) {
		case "snare":
		case "clap":
			return fillStep % 2 === 0 || ramp > 0.75
				? clampVelocity((120 + ramp * 135) * energy)
				: 0
		case "hat":
			return clampVelocity((80 + ramp * 150) * energy)
		case "kick":
			return remaining <= 3 && fillStep % 2 === 0 ? clampVelocity(150 + ramp * 90) : 0
		default:
			return 0
	}
}

const shouldKeepMutedHit = (
	lane: string,
	step: number,
	velocity: number,
	intent: DrumIntent,
	stepsPerBeat = 4
) => {
	if (velocity <= 0) {
		return false
	}
	if (lane === "kick" && intent.muteKick) {
		return step % stepsPerBeat === 0 && velocity > 220 && intent.energy > 0.65
	}
	if ((lane === "snare" || lane === "clap") && (intent.muteSnare || intent.muteClap)) {
		return false
	}
	if (lane === "hat" && intent.muteHat) {
		return step % (stepsPerBeat * 2) === 0 && intent.tension > 0.65
	}
	return true
}

interface ArrangerState {
	step: number
	bar: number
	phraseBars: number
	stepsPerBar: number
	bpm: number
	lastTriggerAt: number | null
	tempoLocked: boolean
	needsPhrase: boolean
	subHitsRemaining: number
	intent: DrumIntent
	current: Record<string, DrumCell>
	recentFills: number[]
	fillUntilStep: number
	fillAmount: number
	pendingFillAmount: number
	rollUntilStep: number
	lastFillPhrase: number
	phrase: number
	rapidPercussion: boolean
	performanceControl: boolean
	performancePreset: DrumPerformancePreset
	performanceTechnique: DrumPerformancePreset
	techniqueStartedAtStep: number
	lastActivity: number
	activityReserve: number
	lastPersonUpdateAt: number | null
	lastParts: Partial<DrumParts>
	colourBar: number
}

interface CachedBeatSequence {
	firstStep: number
	sequence: Partial<DrumParts>[] & { revision?: number }
	base: Partial<DrumParts>[]
}

export class DrumArranger implements IDrumArranger {
	private readonly random: () => number
	private readonly selectedGroove: DrumGroove | undefined
	private readonly grid: DrumGrid
	private readonly feel: CompiledDrumFeel
	private readonly protectedLanes: Set<string>
	private readonly auxiliaryLanes: readonly string[]
	private readonly activeLanes: readonly string[]
	private readonly exposedActiveLanes: readonly string[]
	private readonly beatSequenceCache: Map<number, CachedBeatSequence>
	private readonly cells: Record<string, DrumCell[]>
	private readonly state: ArrangerState

	constructor(private readonly options: DrumArrangerOptions = {}) {
		if (
			![options.phraseBars ?? 8, options.stepsPerBar ?? 16].every(
				(value) => Number.isInteger(value) && value > 0
			)
		) {
			throw new RangeError("Phrase and bar lengths must be positive integers")
		}
		this.random = createRandom(this.options.seed)
		this.selectedGroove =
			typeof this.options.groove === "string"
				? DRUM_GROOVES[this.options.groove]
				: this.options.groove
		this.grid = getDrumGrid(this.selectedGroove, this.options)
		this.feel = compileDrumFeel(this.selectedGroove, this.grid)
		this.protectedLanes = new Set(this.selectedGroove?.protectedLanes ?? [])
		this.auxiliaryLanes = this.selectedGroove
			? AUXILIARY_DRUM_LANES.filter((lane) => Array.isArray(this.selectedGroove?.[lane]))
			: []
		this.activeLanes = [...CORE_LANES, ...this.auxiliaryLanes]
		this.exposedActiveLanes = Object.freeze([...this.activeLanes, "cowbell"])
		this.beatSequenceCache = new Map()
		this.cells = {
			kick: createCells(
				"kick",
				this.selectedGroove ? [this.selectedGroove.kick] : kickSequences
			),
			snare: createCells(
				"snare",
				this.selectedGroove ? [this.selectedGroove.snare] : snareSequences
			),
			hat: createCells("hat", this.selectedGroove ? [this.selectedGroove.hat] : hatSequences),
			clap: createCells(
				"clap",
				this.selectedGroove ? [this.selectedGroove.clap] : snareSequences
			)
		}
		for (const lane of this.auxiliaryLanes) {
			this.cells[lane] = createCells(lane, [this.selectedGroove![lane] as readonly number[]])
		}
		for (const [lane, laneCells] of Object.entries(this.cells)) {
			for (const cell of laneCells) {
				const peak = Math.max(...cell.sequence)
				cell.anchors = Uint8Array.from(cell.sequence, (velocity, step) =>
					velocity > 0 &&
					(this.protectedLanes.has(lane) ||
						(lane !== "hat" && velocity >= Math.max(180, peak * 0.8)) ||
						(this.feel.strong[step % this.grid.stepsPerBar] === 1 &&
							velocity >= Math.max(100, peak * 0.8)))
						? 1
						: 0
				)
			}
		}
		this.state = {
			step: -1,
			bar: 0,
			phraseBars: this.options.phraseBars ?? 8,
			stepsPerBar: this.grid.stepsPerBar,
			bpm: this.options.bpm ?? 0,
			lastTriggerAt: null,
			tempoLocked: Number.isFinite(this.options.bpm) && (this.options.bpm as number) > 0,
			needsPhrase: true,
			subHitsRemaining: 8,
			intent: { ...DEFAULT_INTENT, ...this.options.intent },
			current: {},
			recentFills: [],
			fillUntilStep: -1,
			fillAmount: 1,
			pendingFillAmount: 0,
			rollUntilStep: -1,
			lastFillPhrase: -8,
			phrase: -1,
			rapidPercussion: this.options.rapidPercussion === true,
			performanceControl: this.options.performanceControl !== false,
			performancePreset: PERFORMANCE_PRESET_IDS.has(this.options.performancePreset ?? "auto")
				? (this.options.performancePreset ?? "auto")
				: "auto",
			performanceTechnique:
				this.options.performancePreset && this.options.performancePreset !== "auto"
					? this.options.performancePreset
					: "steady",
			techniqueStartedAtStep: 0,
			lastActivity: clamp(this.options.intent?.energy ?? DEFAULT_INTENT.energy),
			activityReserve: 0,
			lastPersonUpdateAt: null,
			lastParts: {},
			colourBar: -1
		}
	}

	private phraseLength() {
		return this.state.phraseBars * this.state.stepsPerBar
	}

	getStepDuration(bpm = this.state.bpm): number {
		return 60 / (bpm > 0 ? bpm : 120) / this.grid.stepsPerBeat
	}

	getStepProgress(audioTime: number, lastStepAt: number): number {
		return clamp((audioTime - lastStepAt) / this.getStepDuration())
	}

	/** Reset back to the first step of the pattern, for when a transport starts again. */
	restart(): void {
		Object.assign(this.state, {
			step: -1,
			bar: 0,
			phrase: -1,
			lastTriggerAt: null,
			needsPhrase: true,
			fillUntilStep: -1,
			rollUntilStep: -1,
			lastFillPhrase: -8,
			colourBar: -1,
			techniqueStartedAtStep: 0,
			lastParts: {}
		})
		this.beatSequenceCache.clear()
	}

	skipSteps(count: number): void {
		this.state.step += Math.max(0, Math.floor(count))
		this.state.needsPhrase = true
		this.state.lastParts = {}
		this.beatSequenceCache.clear()
	}

	private isStrong(step: number): boolean {
		return this.feel.strong[wrap(step, this.state.stepsPerBar)] === 1
	}

	private isAnchor(lane: string, step: number): boolean {
		const anchors = this.state.current[lane]?.anchors
		return Boolean(anchors?.[wrap(step, anchors.length)])
	}

	private currentTempoProfile() {
		return getTempoProfile(this.state.bpm)
	}

	private fillWindowFor(tempo: TempoProfile) {
		return Math.min(
			this.state.stepsPerBar,
			Math.max(1, Math.round(this.grid.stepsPerBeat * (tempo.name === "very-fast" ? 1 : 2)))
		)
	}

	private activeFillWindowFor(tempo: TempoProfile) {
		return Math.max(1, Math.ceil(this.fillWindowFor(tempo) * this.state.fillAmount))
	}

	private selectCell(lane: string, tempo: TempoProfile) {
		const intent = this.state.intent
		const targetDensity = clamp(intent.density * 0.65 + tempo.density * 0.35)
		const targetEnergy = clamp(intent.energy * 0.75 + targetDensity * 0.25)
		const previous = this.state.current[lane]
		return chooseWeighted(
			this.cells[lane],
			(cell) => {
				const densityDistance = Math.abs(cell.density - targetDensity)
				const energyDistance = Math.abs(cell.energy - targetEnergy)
				const repeatPenalty = previous && previous.id === cell.id ? 0.3 : 1
				const busyFastPenalty = tempo.name === "very-fast" && cell.density > 0.6 ? 0.35 : 1
				const sparseSlowPenalty = tempo.name === "slow" && cell.density < 0.18 ? 0.6 : 1
				return (
					(1.4 - densityDistance - energyDistance * 0.7) *
					repeatPenalty *
					busyFastPenalty *
					sparseSlowPenalty
				)
			},
			this.random
		)
	}

	private choosePhrase() {
		this.state.phrase = Math.floor(this.state.step / this.phraseLength())
		this.state.needsPhrase = false
		this.beatSequenceCache.clear()
		const tempo = this.currentTempoProfile()
		this.activeLanes.forEach(
			(lane) => (this.state.current[lane] = this.selectCell(lane, tempo))
		)
		const phraseDistance = this.state.phrase - this.state.lastFillPhrase
		const phraseAccent =
			this.state.phrase % 4 === 3 ? 1.4 : this.state.phrase % 2 === 1 ? 1 : 0.55
		const fillChance = clamp(
			this.state.intent.fillChance *
				(0.2 + phraseAccent * 0.45 + this.state.intent.tension * 0.2) *
				tempo.fillChance
		)
		const rollChance = clamp(
			this.state.intent.rollChance *
				(0.2 + this.state.intent.tension * 0.2) *
				tempo.rollChance
		)
		const canFill = phraseDistance > 1
		if (!this.state.pendingFillAmount && canFill && this.random() < fillChance) {
			this.state.fillAmount = 1
			this.state.fillUntilStep = this.state.step + this.phraseLength()
			this.state.lastFillPhrase = this.state.phrase
			this.state.recentFills.push(this.state.phrase)
			this.state.recentFills = this.state.recentFills.slice(-8)
		} else if (!this.state.pendingFillAmount && canFill && this.random() < rollChance) {
			this.state.rollUntilStep = this.state.step + this.phraseLength()
			this.state.lastFillPhrase = this.state.phrase
		}

		// Move a weak hat into a ghost stroke; never add to the phrase's hit
		// count or touch a protected timeline.
		if (
			this.feel.ghost &&
			this.state.current.hat &&
			!this.protectedLanes.has("hat") &&
			!this.protectedLanes.has("snare")
		) {
			const total = this.phraseLength()
			const hats = Array.from(
				{ length: total },
				(_, index) => this.state.current.hat.sequence[index % this.state.current.hat.length]
			)
			const snares = Array.from(
				{ length: total },
				(_, index) =>
					this.state.current.snare.sequence[index % this.state.current.snare.length]
			)
			for (let bar = 1; bar < this.state.phraseBars; bar++) {
				if (
					(bar % 4 !== 3 && bar !== this.state.phraseBars - 1) ||
					this.random() > this.state.intent.chaos + 0.15
				) {
					continue
				}
				const first = bar * this.state.stepsPerBar
				for (let local = 1; local < this.state.stepsPerBar - 1; local++) {
					const index = wrap(first + local, hats.length)
					const snareIndex = wrap(first + local, snares.length)
					if (
						hats[index] > 0 &&
						hats[index] < 170 &&
						snares[snareIndex] === 0 &&
						!this.isStrong(local) &&
						!this.isAnchor("hat", index)
					) {
						hats[index] = 0
						snares[snareIndex] = 42 + Math.floor(this.random() * 25)
						break
					}
				}
			}
			this.state.current.hat = {
				...this.state.current.hat,
				sequence: hats,
				length: hats.length
			}
			this.state.current.snare = {
				...this.state.current.snare,
				sequence: snares,
				length: snares.length
			}
		}

		const thinChance = clamp((0.5 - this.state.intent.density) * 1.5)
		if (thinChance > 0) {
			for (const lane of CORE_LANES) {
				if (this.protectedLanes.has(lane)) {
					continue
				}
				const cell = this.state.current[lane]
				const sequence = cell.sequence.map((velocity, step) =>
					velocity > 0 &&
					velocity < 180 &&
					!this.isAnchor(lane, step) &&
					this.random() < thinChance
						? 0
						: velocity
				)
				this.state.current[lane] = { ...cell, sequence, length: sequence.length }
			}
		}
	}

	private maybeEstimateTempo(triggerAt?: number) {
		if (triggerAt === undefined || !Number.isFinite(triggerAt) || triggerAt <= 0) {
			return
		}
		if (!this.state.tempoLocked && this.state.lastTriggerAt !== null) {
			const delta = triggerAt - this.state.lastTriggerAt
			if (delta > 0.015 && delta < 3) {
				const bpm = 60 / (delta * this.grid.stepsPerBeat)
				this.state.bpm = this.state.bpm > 0 ? this.state.bpm * 0.82 + bpm * 0.18 : bpm
			}
		}
		this.state.lastTriggerAt = triggerAt
	}

	private transformVelocity(
		lane: string,
		velocity: number,
		stepInPhrase: number,
		tempo: TempoProfile,
		phraseLengthValue: number
	) {
		const intent = this.state.intent
		const fillWindow = this.activeFillWindowFor(tempo)
		const inFill =
			this.state.step < this.state.fillUntilStep &&
			phraseLengthValue - stepInPhrase <= fillWindow
		const inRoll =
			this.state.step < this.state.rollUntilStep &&
			phraseLengthValue - stepInPhrase <= this.fillWindowFor(tempo)
		if (
			velocity <= 0 ||
			!shouldKeepMutedHit(lane, this.state.step, velocity, intent, this.grid.stepsPerBeat)
		) {
			return 0
		}
		let output = velocity
		if (inFill && !this.protectedLanes.has(lane) && !this.isAnchor(lane, this.state.step)) {
			output = Math.max(
				output,
				createFill(lane, stepInPhrase, phraseLengthValue, tempo, intent, fillWindow) *
					this.state.fillAmount
			)
		}
		if (
			inRoll &&
			!this.protectedLanes.has(lane) &&
			!this.isAnchor(lane, this.state.step) &&
			(lane === "hat" || lane === "snare")
		) {
			const roll = drumRollSequence[wrap(stepInPhrase, drumRollSequence.length)] ?? 0
			output = Math.max(output, roll * (lane === "hat" ? 0.9 : 0.75))
		}
		const isStrongStep = this.isStrong(this.state.step)
		if (output > 0) {
			const amount = this.state.performanceControl ? 0.4 + intent.energy * 0.6 : 1
			const human = this.isAnchor(lane, this.state.step)
				? 1
				: 1 + (this.random() * 2 - 1) * this.feel.variation * 0.25
			const accent = isStrongStep ? 1.06 : 1
			const articulation =
				1 +
				((this.feel.accentsCompiled[wrap(this.state.step, this.state.stepsPerBar)][lane] ??
					1) -
					1) *
					amount
			const phraseShape =
				1 +
				(this.feel.phraseLift ?? 0) *
					((2 * stepInPhrase) / Math.max(1, phraseLengthValue - 1) - 1) *
					amount
			output = output * human * accent * articulation * phraseShape
		}
		return clampVelocity(output)
	}

	private setPerformanceTechnique(technique: DrumPerformancePreset) {
		if (
			technique === "auto" ||
			!DRUM_PERFORMANCE_PRESETS[technique] ||
			this.state.performanceTechnique === technique
		) {
			return this.state.performanceTechnique
		}
		this.state.performanceTechnique = technique
		this.state.techniqueStartedAtStep = Math.max(0, this.state.step + 1)
		return technique
	}

	private applyPerformanceTechnique(parts: DrumParts) {
		if (!this.state.performanceControl) {
			return parts
		}
		const technique = this.state.performanceTechnique
		const stepInBar = wrap(this.state.step, this.state.stepsPerBar)
		const techniqueProgress = clamp(
			(this.state.step - this.state.techniqueStartedAtStep) /
				Math.max(1, this.state.stepsPerBar - 1)
		)
		const scalePart = (lane: string, multiplier: number) => {
			if (
				SOUND_LANES.has(lane) &&
				typeof parts[lane] === "number" &&
				(parts[lane] as number) > 0
			) {
				parts[lane] = clampVelocity((parts[lane] as number) * multiplier)
			}
		}
		const scaleAll = (multiplier: number) =>
			Object.keys(parts).forEach((lane) => scalePart(lane, multiplier))
		const accent = (lane: string, velocity: number) => {
			parts[lane] = Math.max(
				(parts[lane] as number | undefined) ?? 0,
				clampVelocity(velocity)
			)
		}
		scaleAll(0.5 + this.state.intent.energy * 0.5)
		if (this.protectedLanes.size > 0) {
			return parts
		}
		switch (technique) {
			case "crescendo":
				scaleAll(0.45 + techniqueProgress * 0.75)
				if (stepInBar >= this.state.stepsPerBar - 3) {
					accent(
						["tomFloorLow", "tomFloorHigh", "tomMidHigh"][
							stepInBar - (this.state.stepsPerBar - 3)
						],
						105 + techniqueProgress * 100
					)
				}
				break
			case "bridge":
				scalePart("hat", 0.55)
				if (stepInBar % Math.max(1, Math.floor(this.state.stepsPerBar / 4)) === 0) {
					accent("ride", 105 + this.state.intent.energy * 75)
				}
				if (stepInBar >= this.state.stepsPerBar - 3) {
					accent(
						["tomFloorLow", "tomFloorHigh", "tomMidHigh"][
							stepInBar - (this.state.stepsPerBar - 3)
						],
						130 + this.state.intent.tension * 80
					)
				}
				break
			case "snare-roll":
				scalePart("kick", 0.82)
				scalePart("hat", 0.68)
				scalePart("clap", 0.6)
				if (!this.state.intent.muteSnare) {
					accent("snare", 80 + techniqueProgress * 175)
				}
				break
			case "breakdown": {
				const halfBar = Math.max(1, Math.floor(this.state.stepsPerBar / 2))
				const quarterBar = Math.max(1, Math.floor(this.state.stepsPerBar / 4))
				for (const lane of Object.keys(parts)) {
					if (!SOUND_LANES.has(lane) || typeof parts[lane] !== "number") {
						continue
					}
					const keep =
						this.isAnchor(lane, this.state.step) ||
						(lane === "kick"
							? stepInBar % halfBar === 0
							: lane === "snare" || lane === "clap"
								? stepInBar === quarterBar || stepInBar === quarterBar * 3
								: lane === "hat"
									? stepInBar % quarterBar === 0
									: false)
					parts[lane] = keep ? clampVelocity((parts[lane] as number) * 0.72) : 0
				}
				break
			}
			case "drop":
				if (this.state.step === this.state.techniqueStartedAtStep) {
					accent("kick", 255)
					accent("snare", 230)
					accent("hat", 205)
					accent("crash", 255)
				}
				break
		}
		return parts
	}

	next(context: DrumStepContext = {}): DrumParts {
		if (Number.isFinite(context.bpm) && context.bpm! > 0) {
			this.state.bpm = context.bpm!
			this.state.tempoLocked = true
		}
		this.maybeEstimateTempo(context.triggerAt)

		this.state.step++
		const phraseLengthValue = this.phraseLength()
		const stepInPhrase = wrap(this.state.step, phraseLengthValue)
		if (
			stepInPhrase === 0 ||
			this.state.needsPhrase ||
			this.activeLanes.some((lane) => !this.state.current[lane])
		) {
			this.choosePhrase()
		}
		this.state.bar = Math.floor(this.state.step / this.state.stepsPerBar)
		const tempo = this.currentTempoProfile()

		if (
			this.state.pendingFillAmount > 0 &&
			phraseLengthValue - stepInPhrase <=
				Math.max(1, Math.ceil(this.fillWindowFor(tempo) * this.state.pendingFillAmount))
		) {
			this.state.fillAmount = this.state.pendingFillAmount
			this.state.pendingFillAmount = 0
			this.state.fillUntilStep = this.state.step + phraseLengthValue - stepInPhrase
			this.state.lastFillPhrase = this.state.phrase
		}

		const stepInBar = wrap(this.state.step, this.state.stepsPerBar)
		if (stepInBar === 0) {
			this.state.subHitsRemaining = 8
		}
		const quarterDuration = 60 / (this.state.bpm > 0 ? this.state.bpm : 120)
		const sixteenth = (stepInBar / this.grid.stepsPerBeat) * 4
		const swingOffset =
			this.feel.swingable && Number.isInteger(sixteenth) && sixteenth % 2 === 1
				? (Math.min(0.45, Math.max(0, context.swing ?? 0)) * quarterDuration) / 4
				: 0

		const parts: DrumParts = {
			kick: 0,
			snare: 0,
			hat: 0,
			clap: 0,
			events: [],
			hatOpen: false,
			offsets: this.feel.offsets[stepInBar],
			expressiveOffsets: this.feel.expressiveOffsets[stepInBar],
			feelAmount: this.state.performanceControl ? 0.4 + this.state.intent.energy * 0.6 : 1,
			laneDelays: this.feel.delays,
			quarterDuration,
			swingOffset
		}
		for (const lane of this.activeLanes) {
			const cell = this.state.current[lane]
			const velocity = cell?.sequence?.[wrap(this.state.step, cell.length)] ?? 0
			parts[lane] = this.transformVelocity(
				lane,
				velocity,
				stepInPhrase,
				tempo,
				phraseLengthValue
			)
		}

		parts.hatOpen =
			this.feel.openHats !== false &&
			parts.hat > 0 &&
			!this.isStrong(this.state.step) &&
			this.random() < 0.12 + this.state.intent.tension * 0.28

		const cowbellStep = this.state.step % 8 === 5 || this.state.step % 16 === 11
		const cowbellChance =
			0.025 + this.state.intent.energy * 0.08 + this.state.intent.tension * 0.1
		parts.cowbell =
			!this.selectedGroove && cowbellStep && this.random() < cowbellChance
				? clampVelocity(90 + this.state.intent.energy * 105 + this.random() * 35)
				: 0

		// Restrict phrase colours to the selected style's vocabulary.
		if (this.options.percussionColours !== false && this.feel.colours.length) {
			if (
				this.state.bar % 4 === 3 &&
				this.state.colourBar !== this.state.bar &&
				parts.snare > 0 &&
				!this.protectedLanes.has("snare") &&
				!this.isAnchor("snare", this.state.step)
			) {
				const colour = this.feel.colours[this.state.phrase % this.feel.colours.length]
				if (!parts[colour] && !this.selectedGroove?.[colour]) {
					parts[colour] = parts.snare
					parts.snare = 0
					this.state.colourBar = this.state.bar
				}
			}
		}

		this.applyPerformanceTechnique(parts)

		const phraseEndWindow = phraseLengthValue - stepInPhrase <= this.fillWindowFor(tempo)
		const presetTiming = this.selectedGroove?.timing
		const presetSubdivisionStep =
			presetTiming &&
			wrap(this.state.step - (presetTiming.phase ?? 0), presetTiming.every ?? 4) === 0
		const nextStep = (stepInBar + 1) % this.state.stepsPerBar
		const nextSixteenth = (nextStep / this.grid.stepsPerBeat) * 4
		const nextSwing =
			this.feel.swingable && Number.isInteger(nextSixteenth) && nextSixteenth % 2 === 1
				? (Math.min(0.45, Math.max(0, context.swing ?? 0)) * quarterDuration) / 4
				: 0
		const hatInterval =
			this.getStepDuration() +
			nextSwing -
			swingOffset +
			((this.feel.offsets[nextStep].hat ?? 0) - (parts.offsets?.hat ?? 0)) * quarterDuration +
			((this.feel.offsets[nextStep].pulse ?? 0) - (parts.offsets?.pulse ?? 0)) *
				quarterDuration +
			((this.feel.expressiveOffsets[nextStep].hat ?? 0) -
				(parts.expressiveOffsets?.hat ?? 0)) *
				quarterDuration *
				(parts.feelAmount ?? 1)
		const inFill =
			!this.protectedLanes.size &&
			this.state.step < this.state.fillUntilStep &&
			phraseLengthValue - stepInPhrase <= this.activeFillWindowFor(tempo)
		const eventStrength = inFill && !presetSubdivisionStep ? this.state.fillAmount : 1
		parts.events = this.state.rapidPercussion
			? createDrumSubHits({
					inFill: Boolean(presetSubdivisionStep || inFill),
					inRoll:
						!this.protectedLanes.size &&
						this.state.step < this.state.rollUntilStep &&
						phraseEndWindow,
					stepInPhrase,
					bpm: this.state.bpm,
					stepDuration:
						context.stepDuration ?? Math.max(this.getStepDuration() * 0.2, hatInterval),
					maxEvents: Math.min(Math.ceil(2 * eventStrength), this.state.subHitsRemaining),
					intent: this.state.intent,
					style: presetSubdivisionStep ? presetTiming.style : "auto",
					random: this.random
				})
			: []
		if (eventStrength < 1) {
			for (const event of parts.events) {
				event.velocity = clampVelocity(event.velocity * eventStrength)
			}
		}
		this.state.subHitsRemaining -= parts.events.length
		this.state.lastParts = parts

		for (const [count, cached] of this.beatSequenceCache) {
			const first = Math.floor(this.state.step / count) * count
			if (cached.firstStep !== first) {
				this.beatSequenceCache.delete(count)
				continue
			}
			const previous = this.state.step - 1 - first
			if (previous >= 0) {
				cached.sequence[previous] = cached.base[previous]
			}
			cached.sequence[this.state.step - first] = parts
			cached.sequence.revision = (cached.sequence.revision ?? 0) + 1
		}
		return parts
	}

	getBeatSequence(count = this.state.stepsPerBar) {
		const beatCount = Math.max(1, Math.floor(count))
		const cached = this.beatSequenceCache.get(beatCount)
		if (cached) {
			return cached.sequence
		}
		const firstStep = Math.floor(Math.max(0, this.state.step) / beatCount) * beatCount
		const sequence: Partial<DrumParts>[] & { revision?: number } = Array.from(
			{ length: beatCount },
			(_, index) => {
				const step = firstStep + index
				return Object.fromEntries(
					this.activeLanes.map((lane) => {
						const cell = this.state.current[lane]
						const velocity = cell?.sequence?.[wrap(step, cell.length)] ?? 0
						return [
							lane,
							shouldKeepMutedHit(
								lane,
								step,
								velocity,
								this.state.intent,
								this.grid.stepsPerBeat
							)
								? velocity
								: 0
						]
					})
				)
			}
		)
		const base = sequence.slice()
		if (this.state.step >= firstStep && this.state.step < firstStep + beatCount) {
			sequence[this.state.step - firstStep] = this.state.lastParts
		}
		this.beatSequenceCache.set(beatCount, { firstStep, sequence, base })
		return sequence
	}

	getStep() {
		return this.state.step
	}

	getStepsPerBar() {
		return this.state.stepsPerBar
	}

	getActiveLanes() {
		return this.exposedActiveLanes
	}

	getBPM() {
		return this.state.bpm
	}

	getIntent() {
		return { ...this.state.intent }
	}

	getPerformancePreset() {
		return this.state.performancePreset
	}

	getPerformanceTechnique() {
		return this.state.performanceTechnique
	}

	setRapidPercussion(enabled: boolean) {
		this.state.rapidPercussion = enabled === true
		this.beatSequenceCache.clear()
	}

	setPerformanceControl(enabled: boolean) {
		this.state.performanceControl = enabled !== false
		this.state.activityReserve = 0
		this.state.lastPersonUpdateAt = null
		this.beatSequenceCache.clear()
	}

	setPerformancePreset(preset: DrumPerformancePreset) {
		this.state.performancePreset = PERFORMANCE_PRESET_IDS.has(preset) ? preset : "auto"
		const technique = this.setPerformanceTechnique(
			this.state.performancePreset === "auto" ? "steady" : this.state.performancePreset
		)
		this.beatSequenceCache.clear()
		return technique
	}

	setTempo(bpm: number) {
		if (Number.isFinite(bpm) && bpm > 0) {
			this.state.bpm = bpm
			this.state.tempoLocked = true
		}
	}

	setMutedParts(mutes: Partial<Record<"kick" | "snare" | "hat" | "clap", boolean>> = {}) {
		if (
			this.state.intent.muteKick === !!mutes.kick &&
			this.state.intent.muteSnare === !!mutes.snare &&
			this.state.intent.muteHat === !!mutes.hat &&
			this.state.intent.muteClap === !!mutes.clap
		) {
			return
		}
		this.state.intent.muteKick = !!mutes.kick
		this.state.intent.muteSnare = !!mutes.snare
		this.state.intent.muteHat = !!mutes.hat
		this.state.intent.muteClap = !!mutes.clap
		this.beatSequenceCache.clear()
	}

	updatePerson(person: DrumPerformanceInput = {}, updateAt = performance.now() / 1000) {
		if (!this.state.performanceControl) {
			return
		}
		const velocity = Number.isFinite(person.noteVelocity)
			? person.noteVelocity
			: person.velocity
		const inputActivity = Number.isFinite(velocity) ? clamp(velocity!) : this.state.lastActivity
		const elapsed =
			this.state.lastPersonUpdateAt === null
				? 0
				: Math.max(0, updateAt - this.state.lastPersonUpdateAt)
		this.state.lastPersonUpdateAt = updateAt
		const reserveTarget = clamp((inputActivity - 0.45) / 0.55)
		const releaseSeconds = this.state.activityReserve * 3
		const activity =
			this.state.activityReserve > 0.02
				? Math.max(
						inputActivity,
						this.state.intent.energy * Math.exp(-elapsed / releaseSeconds)
					)
				: inputActivity
		const reserveSeconds = reserveTarget > this.state.activityReserve ? 2 : 4
		this.state.activityReserve +=
			(reserveTarget - this.state.activityReserve) * (1 - Math.exp(-elapsed / reserveSeconds))
		const tension = clamp(Math.abs(person.pitchBend ?? person.bend ?? 0))
		const previousActivity = this.state.intent.energy
		const targetDensity = clamp(0.25 + inputActivity * 0.65)
		const densitySeconds = targetDensity > this.state.intent.density ? 2 : 4
		this.state.intent = {
			...this.state.intent,
			energy: clamp(activity),
			density:
				this.state.intent.density +
				(targetDensity - this.state.intent.density) *
					(1 - Math.exp(-elapsed / densitySeconds)),
			tension
		}
		if (this.state.performancePreset === "auto") {
			const techniqueAge = this.state.step - this.state.techniqueStartedAtStep
			if (activity <= 0.18) {
				this.setPerformanceTechnique("breakdown")
			} else if (previousActivity <= 0.3 && activity >= 0.72) {
				this.setPerformanceTechnique("drop")
			} else if (tension >= 0.72 && activity >= 0.5) {
				this.setPerformanceTechnique("snare-roll")
			} else if (tension >= 0.36) {
				this.setPerformanceTechnique("bridge")
			} else if (
				activity > previousActivity + 0.06 ||
				(this.state.performanceTechnique === "crescendo" &&
					techniqueAge < this.state.stepsPerBar)
			) {
				this.setPerformanceTechnique("crescendo")
			} else {
				this.setPerformanceTechnique("steady")
			}
		}
		this.state.lastActivity = inputActivity
		this.beatSequenceCache.clear()
	}

	setIntent(intent: Partial<DrumIntent>) {
		this.state.intent = { ...this.state.intent, ...intent }
		this.beatSequenceCache.clear()
	}

	requestFill(amount = 1) {
		const remaining = this.phraseLength() - wrap(this.state.step, this.phraseLength())
		const playingFill =
			this.state.step < this.state.fillUntilStep &&
			remaining <= this.activeFillWindowFor(this.currentTempoProfile())
		if (Number.isFinite(amount) && amount > 0 && !playingFill) {
			this.state.pendingFillAmount = Math.max(this.state.pendingFillAmount, clamp(amount))
			this.state.fillUntilStep = -1
			this.state.rollUntilStep = -1
		}
	}
}

export const createDrumArranger = (options: DrumArrangerOptions = {}): DrumArranger =>
	new DrumArranger(options)
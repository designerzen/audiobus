import type {
	MusicFactoryProfile,
	MusicFactorySection,
	MusicFactoryTone
} from "./music-factory-profiles.ts"

export interface FactoryMember {
	id: number
	energy: number
	brightness: number
	tension: number
	contour?: number
	note?: number
	pan?: number
	mouth?: number
	mouthOpen?: boolean
	movement?: number
	moving?: boolean
	active?: boolean
}

export interface FactoryIdentity {
	readonly id: number
	readonly seed: number
	readonly shift: number
}

export interface FactoryEnsemble {
	members: FactoryMember[]
	activeMembers: FactoryMember[]
	active: boolean
	energy: number
	tension: number
	brightness: number
	contrast: number
	noteVelocity: number
	pitchBend: number
}

export interface FactoryAttack {
	person: number
	pitch: number
	velocity: number
	step: number
}

export interface FactoryArrangement {
	bar: number
	position: number
	section: MusicFactorySection
	motif: FactoryAttack[]
	attacks: FactoryAttack[]
	history: FactoryAttack[][]
	theme: FactoryAttack[][]
	chord: number[]
	voicing: number[]
	degree: number | null
	lastAttackBar: number
}

export type FactoryEventRole = "lead" | "bass" | "harmony" | "answer"

export interface FactoryScoreEvent {
	id: string
	role: FactoryEventRole
	person: number | null
	step: number
	pitch: number
	length: number
	velocity: number
	tone: MusicFactoryTone
	program: number
	held?: boolean
}

export interface FactoryPlayerState {
	sounding: boolean
	lastPitch: number
}

export interface ComposeFactoryStepOptions {
	profile: MusicFactoryProfile
	bar: number
	step: number
	root?: number
	ensemble: FactoryEnsemble
	identities?: Map<number, FactoryIdentity>
	ending?: boolean
	playerState?: Map<number, FactoryPlayerState>
	music?: FactoryArrangement
}

export interface FactoryStepSlice {
	events: FactoryScoreEvent[]
	section: MusicFactorySection | "ending"
	lead: number | null
	chord: number[]
}

export const clampFactory = (value: unknown, min = 0, max = 1): number =>
	Math.min(max, Math.max(min, typeof value === "number" && Number.isFinite(value) ? value : min))

export const factoryHash = (value: unknown): number => {
	let hash = 2166136261
	for (const letter of String(value)) {
		hash = Math.imul(hash ^ letter.charCodeAt(0), 16777619)
	}
	return hash >>> 0
}

const unit = (key: string) => factoryHash(key) / 4294967296
const mod = (value: number, length: number) => ((value % length) + length) % length
const degreePitch = (degree: number, scale: readonly number[], root: number) =>
	root + scale[mod(degree, scale.length)] + 12 * Math.floor(degree / scale.length)

const PLAYER_LANES = Object.freeze([
	{ min: 57, max: 81 },
	{ min: 60, max: 84 },
	{ min: 48, max: 72 },
	{ min: 64, max: 88 }
])

export const isFactoryMemberActive = (member?: FactoryMember | null): boolean => {
	if (!member) {
		return false
	}
	if (typeof member.active === "boolean") {
		return member.active
	}
	if (
		member.mouthOpen !== undefined ||
		member.mouth !== undefined ||
		member.movement !== undefined
	) {
		return (
			Boolean(member.mouthOpen) || (member.mouth ?? 0) > 0.08 || (member.movement ?? 0) >= 0.14
		)
	}
	return (member.energy ?? 0) > 0.05
}

const buildPitchLattice = (pitchClasses: readonly number[], min: number, max: number): number[] => {
	const set = new Set(pitchClasses.map((pc) => mod(pc, 12)))
	const pitches: number[] = []
	for (let midi = min; midi <= max; midi++) {
		if (set.has(mod(midi, 12))) {
			pitches.push(midi)
		}
	}
	return pitches
}

const nearestPitch = (pitches: readonly number[], target: number): number =>
	pitches.reduce((best, pitch) =>
		Math.abs(pitch - target) < Math.abs(best - target) ? pitch : best
	)

export const createFactoryIdentity = (
	seed: string,
	id: number,
	signature: number | string
): FactoryIdentity => {
	const key = `${seed}:${id}:${signature}`
	return Object.freeze({ id, seed: factoryHash(key), shift: Math.floor(unit(`${key}:shift`) * 3) })
}

export const combineFactoryPlayers = (players: readonly FactoryMember[]): FactoryEnsemble => {
	const members = players.slice(0, 4)
	const activeMembers = members.filter(isFactoryMemberActive)
	const average = (key: "energy" | "tension" | "brightness") =>
		members.length
			? members.reduce((sum, player) => sum + clampFactory(player[key]), 0) / members.length
			: 0
	const energy = average("energy")
	return {
		members,
		activeMembers,
		active: activeMembers.length > 0,
		energy,
		tension: average("tension"),
		brightness: average("brightness"),
		contrast: members.length
			? Math.max(...members.map((player) => player.energy)) -
				Math.min(...members.map((player) => player.energy))
			: 0,
		noteVelocity: activeMembers.length ? energy : 0,
		pitchBend: average("tension")
	}
}

export const createFactoryArrangement = (): FactoryArrangement => ({
	bar: -1,
	position: 0,
	section: "statement",
	motif: [],
	attacks: [],
	history: [],
	theme: [],
	chord: [],
	voicing: [],
	degree: null,
	lastAttackBar: -1
})

const beginBar = (music: FactoryArrangement, bar: number, profile: MusicFactoryProfile) => {
	if (music.bar === bar) {
		return
	}
	if (music.attacks.length) {
		music.history.unshift(music.attacks)
		if (music.history.length > profile.phraseBars) {
			music.history.pop()
		}
		if (music.theme.length < profile.phraseBars) {
			music.theme.push(music.attacks)
		}
	}
	music.attacks = []
	music.bar = bar
	music.position = bar % profile.phraseBars
	music.section = profile.form[Math.floor(bar / profile.phraseBars) % profile.form.length]
	const recall = music.section === "return"
	const material = recall ? music.theme : music.history
	const index = recall || music.lastAttackBar < bar - 1 ? music.position : 0
	music.motif = material.length ? material[index % material.length] : []
}

const playerPitch = (member: FactoryMember, scaleClasses: readonly number[]): number => {
	if (typeof member.note === "number" && Number.isInteger(member.note) && member.note >= 0 && member.note <= 127) {
		return member.note
	}
	const lane = PLAYER_LANES[member.id % PLAYER_LANES.length]
	const target = lane.min + clampFactory(member.contour ?? 0.5) * (lane.max - lane.min)
	return nearestPitch(buildPitchLattice(scaleClasses, lane.min, lane.max), target)
}

const chordFor = (degree: number, profile: MusicFactoryProfile, root: number): number[] => {
	const chord = Array.from({ length: profile.chordSize }, (_, i) =>
		degreePitch(degree + i * 2, profile.scale, 48 + root)
	)
	if (profile.blues) {
		chord[1] = chord[0] + 4
		chord[2] = chord[0] + 7
	}
	return chord
}

const voiceChord = (chord: readonly number[], previous: readonly number[]): number[] => {
	const notes = buildPitchLattice(chord, 46, 71)
	let best = [...chord]
	let cost = Infinity
	for (let i = 0; i <= notes.length - chord.length; i++) {
		const candidate = notes.slice(i, i + chord.length)
		const distance = candidate.reduce(
			(sum, note, j) => sum + Math.abs(note - (previous[j] ?? 51 + j * 4)),
			0
		)
		if (distance < cost) {
			best = candidate
			cost = distance
		}
	}
	return best
}

const harmonise = (
	music: FactoryArrangement,
	profile: MusicFactoryProfile,
	root: number,
	live: readonly number[],
	step: number,
	ending: boolean
) => {
	const route = music.section === "contrast" ? profile.contrast : profile.progression
	const suggested = route[music.bar % route.length]
	const half = profile.steps / 2
	const recent = step && music.attacks.length ? music.attacks : music.motif
	const accents = recent.filter((note) => (step ? note.step < half : note.step >= half))
	const input = accents.length ? accents : recent
	let best = -Infinity
	let degree = 0
	for (let d = 0; !ending && d < profile.scale.length; d++) {
		const classes = chordFor(d, profile, root).map((note) => note % 12)
		let score = d === suggested ? 2 : 0
		if (d === music.degree) {
			score += step ? 0.5 : -1
		}
		for (const pitch of live) {
			if (classes.includes(pitch % 12)) {
				score += 10
			}
			if (classes[0] === pitch % 12) {
				score += 2
			}
		}
		for (const note of input) {
			if (classes.includes(note.pitch % 12)) {
				score += (2 + note.velocity) / Math.sqrt(input.length)
			}
		}
		if (score > best) {
			degree = d
			best = score
		}
	}
	const chord = chordFor(degree, profile, root)
	if (!ending && live.length) {
		for (const pitch of live) {
			if (profile.scale.includes(mod(pitch - root, 12))) {
				continue
			}
			const offsets = chord.map((note) => mod(pitch - note + 6, 12) - 6)
			if (offsets.includes(0)) {
				continue
			}
			const index = offsets.indexOf(nearestPitch(offsets, 0))
			if (!live.some((note) => mod(note - chord[index], 12) === 0)) {
				chord[index] += offsets[index]
			}
		}
	}
	music.degree = degree
	music.chord = chord
	music.voicing = voiceChord(chord, music.voicing)
}

export const composeFactoryStep = ({
	profile,
	bar,
	step,
	root = 0,
	ensemble,
	identities,
	ending = false,
	playerState,
	music = createFactoryArrangement()
}: ComposeFactoryStepOptions): FactoryStepSlice => {
	beginBar(music, bar, profile)
	const { members, activeMembers, energy } = ensemble
	const section: MusicFactorySection | "ending" = ending ? "ending" : music.section
	const foreground = activeMembers.length ? activeMembers : members
	const lead = foreground[Math.floor(bar / profile.phraseBars) % foreground.length]?.id ?? null
	const events: FactoryScoreEvent[] = []
	const result = (): FactoryStepSlice => ({ events, section, lead, chord: music.chord })
	if (!ending && !activeMembers.length && music.lastAttackBar < 0) {
		return result()
	}

	const toneForRole = (role: FactoryEventRole): MusicFactoryTone => {
		if (role === "answer") {
			return profile.harmonyTone === "pluck" ? "keys" : "pluck"
		}
		if (role === "bass") {
			return profile.bassTone
		}
		if (role === "harmony") {
			return profile.harmonyTone
		}
		return profile.leadTone
	}

	const add = (
		role: FactoryEventRole,
		pitch: number,
		length: number,
		velocity: number,
		person: number | null = null
	) => {
		events.push({
			id: [bar, role, person, step, events.length].join(":"),
			role,
			person,
			step: step + (step % 2 ? profile.swing : 0),
			pitch,
			length,
			velocity: clampFactory(velocity, 0.08, 0.9),
			tone: toneForRole(role),
			program:
				role === "bass" ? 33 : role === "harmony" ? 4 : role === "answer" ? 10 : profile.program
		})
	}

	const live: number[] = []
	const scaleClasses = profile.scale.map((interval) => root + interval)
	if (!ending) {
		for (const member of activeMembers) {
			const pitch = playerPitch(member, scaleClasses)
			live.push(pitch)
			const state = playerState?.get(member.id)
			if (state?.sounding && state.lastPitch === pitch) {
				continue
			}
			const velocity =
				0.24 +
				Math.max(member.mouth ?? 0, member.movement ?? 0, member.energy ?? 0) * 0.62
			add("lead", pitch, profile.steps - step, velocity, member.id)
			events[events.length - 1].held = true
			music.attacks.push({ person: member.id, pitch, velocity, step })
			music.lastAttackBar = bar
		}
	}

	const half = profile.steps / 2
	const { position, motif } = music
	const opening = section === "statement" && position === 0
	const build = section === "develop"
	const breakdown = section === "contrast"
	const reprise = section === "return"
	const split =
		!ending && profile.id !== "ambient" && (opening || build || reprise || motif.length > 1)
	const change = step === 0 || !music.chord.length || (step === half && split)
	if (change) {
		harmonise(music, profile, root, live, step, ending)
	}
	const { chord, voicing } = music
	const bass = 36 + mod(chord[0], 12)
	if (ending) {
		if (step === 0) {
			add("bass", bass, profile.steps * 0.9, 0.48)
			for (const note of voicing) {
				add("harmony", note, profile.steps * 0.9, 0.2)
			}
		}
		return result()
	}

	const accent = motif.find((note) => note.step === step)
	const bassIndex = profile.bass.indexOf(step)
	const pickup =
		accent && !opening && !breakdown && step > 0 && !profile.bass.includes(step - 1)
	if (change || (!breakdown && (bassIndex >= 0 || pickup))) {
		let note = bass
		if (!change && profile.id === "jazz" && bassIndex >= 0) {
			note = degreePitch(
				(music.degree ?? 0) + [0, 2, 4, 5][bassIndex % 4],
				profile.scale,
				36 + root
			)
		} else if (!change && pickup && accent) {
			note = nearestPitch(buildPitchLattice(chord, 33, 51), 36 + mod(accent.pitch, 12))
		} else if (!change && bassIndex % 2) {
			note += mod(chord[2] - chord[0], 12)
		}
		add(
			"bass",
			note,
			breakdown
				? half * 0.9
				: pickup
					? 0.9
					: Math.min(3, (profile.steps / profile.bass.length) * 0.8),
			0.37 + energy * 0.24
		)
	}

	const sustained = profile.harmonyTone === "soft"
	const chordHit = breakdown
		? step === 0 || (split && step === half)
		: profile.harmony.includes(step) || (change && (sustained || opening))
	if (chordHit) {
		const length =
			sustained || breakdown
				? (split ? half : profile.steps) * 0.93
				: profile.harmonyTone === "pluck"
					? 0.65
					: 2.4
		const level = (opening ? 0.22 : 0.29) + energy * 0.18
		for (const note of voicing) {
			add("harmony", note, length, level / Math.sqrt(voicing.length))
		}
	}

	if (motif.length && !opening && !events.some((event) => event.person != null)) {
		const beat = Math.round(profile.steps / profile.beats)
		const offset = reprise || breakdown ? 0 : beat * (1 + (position % 2 === 0 ? 1 : 0))
		const sourceStep = mod(step - offset, profile.steps)
		const source =
			motif.find((note) => note.step === sourceStep && note.person === lead) ??
			motif.find((note) => note.step === sourceStep)
		const pulse = build && profile.lead.includes(step)
		if (source || pulse) {
			const origin = motif.find((note) => note.person === source?.person) ?? motif[0]
			const interval = source ? source.pitch - origin.pitch : 0
			const shift = identities?.get(origin.person)?.shift ?? 0
			const target = 64 + mod(chord[0] - 64, 12) + (breakdown ? -interval : interval)
			const pitch = source
				? nearestPitch(buildPitchLattice(step % beat ? scaleClasses : chord, 58, 84), target)
				: voicing[(profile.lead.indexOf(step) + position + shift) % voicing.length] + 12
			if (!live.includes(pitch)) {
				add(
					"answer",
					pitch,
					breakdown ? beat * 0.9 : 1.5 * profile.gate,
					0.21 + (source?.velocity ?? energy) * 0.24
				)
			}
		}
	}
	return result()
}

export const composeFactoryBar = (
	options: Omit<ComposeFactoryStepOptions, "step" | "music" | "playerState">
): FactoryStepSlice => {
	const { profile, bar } = options
	const music = createFactoryArrangement()
	const playerState = new Map<number, FactoryPlayerState>()
	const events: FactoryScoreEvent[] = []
	let slice: FactoryStepSlice = { events: [], section: "statement", lead: null, chord: [] }
	for (let step = 0; step < profile.steps; step++) {
		slice = composeFactoryStep({ ...options, bar, step, music, playerState })
		for (const event of slice.events) {
			events.push(event)
			if (event.person != null) {
				playerState.set(event.person, { sounding: true, lastPitch: event.pitch })
			}
		}
	}
	return { ...slice, events }
}

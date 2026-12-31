import { getMusicFactoryProfile, type MusicFactoryProfile } from "./music-factory-profiles.ts"
import {
	clampFactory as clamp,
	factoryHash,
	createFactoryIdentity,
	combineFactoryPlayers,
	createFactoryArrangement,
	composeFactoryStep,
	type FactoryArrangement,
	type FactoryEnsemble,
	type FactoryIdentity,
	type FactoryMember,
	type FactoryPlayerState
} from "./music-factory-score.ts"
import type { MusicFactoryPlayer } from "./music-factory-player.ts"
import { createDrumArranger, type DrumArranger } from "../../timing/drum-arranger.ts"
import type { DrumParts, DrumStepContext } from "../../timing/percussion-types.ts"
import { getPitchClassForKey } from "../../tuning/keys.ts"
import {
	getJoiningPulse,
	getPulseTime,
	hasLostPulseGrid,
	type PulseGrid
} from "../../timing/pulse-grid.ts"

const MOVEMENT_THRESHOLD = 0.14

export interface MusicFactorySettings {
	musicFactory?: boolean
	musicFactoryGenre?: string
	musicFactorySeed?: string
	players?: number
	bpm?: number
	key?: number | string
	performanceDrums?: boolean
	rapidPercussion?: boolean
	muted?: boolean
}

export interface MusicFactoryObservationPrediction {
	time?: number | null
	roll?: number
	pitch?: number
	yaw?: number
	mouthRatio?: number
	isMouthOpen?: boolean
	happiness?: number
	mouthSmile?: number
	eyebrowsRaisedBy?: number
}

export interface MusicFactoryObservedPerson {
	motion?: { tracked?: boolean; translationSpeed: number; rotationSpeed: number }
	currentActivity?: number
	activity?: { currentActivity?: number }
	options?: { mouthCutOff?: number; muted?: boolean }
	instrumentLoading?: boolean
	hasInstrument?: boolean
	pitchBendValue?: number
	getFaceNote?(prediction: MusicFactoryObservationPrediction): { noteNumberForMIDI?: number } | null
}

export interface MusicFactoryOptions {
	player: MusicFactoryPlayer
	now?: () => number
	onStatus?: (message: string) => void
	onMode?: (enabled: boolean) => void
	onProfile?: (profile: MusicFactoryProfile) => void
}

interface ObservedSlot extends FactoryMember {
	mouth: number
	mouthOpen: boolean
	movement: number
	moving: boolean
	active: boolean
	roll: number
	pitch: number
	yaw: number
	lastSeen: number
	time: number
	frame?: number | null
	samples: number
	signature: number
}

export interface FactoryDrummer extends DrumArranger {}

const createFactoryDrummer = (
	profile: MusicFactoryProfile,
	seed: string,
	settings: MusicFactorySettings,
	music: FactoryArrangement
): DrumArranger => {
	const drums = createDrumArranger({
		seed: `${seed}:${profile.id}`,
		groove: profile.groove,
		phraseBars: profile.phraseBars,
		bpm: settings.bpm ?? profile.bpm,
		performanceControl: settings.performanceDrums !== false,
		performancePreset: profile.performance,
		rapidPercussion: settings.rapidPercussion === true,
		intent: {
			energy: 0.4,
			density: 0.4,
			fillChance: 0.12,
			rollChance: 0.06,
			chaos: 0.04
		}
	})
	const grid = drums.getStepsPerBar()
	const baseNext = drums.next.bind(drums)
	drums.next = (context?: DrumStepContext): DrumParts => {
		const index = drums.getStep() + 1
		const step = index % grid
		const bar = Math.floor(index / grid)
		const position = bar % profile.phraseBars
		const section = profile.form[Math.floor(bar / profile.phraseBars) % profile.form.length]
		if (position === profile.phraseBars - 1 && step === 0) {
			drums.requestFill(section === "develop" ? 1 : 0.65)
		}
		const parts = baseNext(context)
		const downbeat = step === 0
		const accent = music.motif?.find(
			(note) => Math.min(grid - 1, Math.round((note.step * grid) / profile.steps)) === step
		)
		if (section === "statement" && position === 0) {
			for (const lane of drums.getActiveLanes()) {
				if (lane !== "kick") {
					parts[lane] = 0
				}
			}
			parts.events = []
		} else if (section === "contrast" && position < profile.phraseBars - 1) {
			for (const lane of drums.getActiveLanes()) {
				parts[lane] = 0
			}
			parts.events = []
			if (downbeat) {
				parts.kick = 165
			}
			if (step === Math.floor(grid / 2)) {
				parts.snare = 132
			}
			if (accent) {
				parts.crossStick = 115
			}
		} else {
			if (accent) {
				parts.kick = Math.max(parts.kick ?? 0, Math.round(110 + accent.velocity * 105))
			}
			if (section === "develop") {
				const last = music.motif?.[music.motif.length - 1]
				const reply =
					last !== undefined
						? (Math.round((last.step * grid) / profile.steps) + 1 + 2 * position) % grid
						: -1
				if (step === reply) {
					parts.kick = Math.max(parts.kick ?? 0, 145)
				}
				if (step % 2 === 1) {
					parts.hat = Math.max(parts.hat ?? 0, 90 + position * 5)
				}
				if (position % 2 && parts.snare > 0) {
					parts.clap = Math.max(parts.clap ?? 0, parts.snare)
					parts.snare = 0
				}
			}
			if (section === "return" && position === 0 && downbeat) {
				parts.crash = 215
			}
			if (position === profile.phraseBars - 1 && step >= grid - 2) {
				parts[step === grid - 2 ? "tomMidHigh" : "tomFloorLow"] =
					section === "develop" ? 190 : 140
			}
		}
		return parts
	}
	return drums
}

/**
 * Multi-player (1–4) real-time generative composition engine with section-aware
 * drummer, pulse-grid sync, and automatic form-completion ending lifecycle.
 */
export const createMusicFactory = ({
	player,
	now = () => performance.now(),
	onStatus = () => {},
	onMode = () => {},
	onProfile = () => {}
}: MusicFactoryOptions) => {
	const slots = new Map<number, ObservedSlot>()
	const identities = new Map<number, FactoryIdentity>()
	const frozenIdentities = new Set<number>()
	const playerState = new Map<number, FactoryPlayerState>()
	let settings: MusicFactorySettings = {}
	let enabled = false
	let profile = getMusicFactoryProfile()
	let arranger: DrumArranger | null = null
	let seed = ""
	let nextAt: number | null = null
	let nextPulse: number | null = null
	let lastDuration: number | null = null
	let step = 0
	let planBar = -1
	let lastSection: string | null = null
	let ensemble: FactoryEnsemble = combineFactoryPlayers([])
	let music = createFactoryArrangement()
	let ending = false
	let finished = false
	let endingBar: number | null = null
	let paused = false
	let status = ""

	const report = (message: string) => {
		if (message !== status) {
			status = message
			onStatus(message)
		}
	}

	const reset = () => {
		player.stop()
		nextAt = null
		nextPulse = null
		lastDuration = null
		planBar = -1
		lastSection = null
		ending = false
		endingBar = null
		step = 0
		playerState.clear()
		music = createFactoryArrangement()
		arranger = enabled ? createFactoryDrummer(profile, seed, settings, music) : null
	}

	const setProfile = (id?: string) => {
		profile = getMusicFactoryProfile(id)
		reset()
		finished = false
		onProfile(profile)
	}

	const activeEnsemble = (): FactoryEnsemble => {
		const time = now()
		const maxPlayers = Math.max(1, Math.min(4, settings.players ?? 1))
		const members: ObservedSlot[] = [...slots.values()]
			.filter((slot) => slot.id < maxPlayers && time - slot.lastSeen < 1800)
			.sort((a, b) => a.id - b.id)
			.map((slot) => {
				const age = time - slot.lastSeen
				const decay = clamp(1 - Math.max(0, age - 500) / 1800)
				const staleGesture = age > 350
				return {
					...slot,
					energy: slot.energy * decay,
					mouth: staleGesture ? 0 : slot.mouth,
					mouthOpen: staleGesture ? false : slot.mouthOpen,
					movement: staleGesture ? 0 : slot.movement,
					moving: staleGesture ? false : slot.moving,
					active: staleGesture ? false : slot.active
				}
			})
		const activeIds = new Set(members.filter((member) => member.active).map((member) => member.id))
		for (const [id, state] of playerState) {
			if (state.sounding && !activeIds.has(id)) {
				state.sounding = false
				player.releasePerson?.(id)
			}
		}
		ensemble = combineFactoryPlayers(members)
		return ensemble
	}

	return {
		get enabled() {
			return enabled
		},
		get profile() {
			return profile
		},
		get drumArranger() {
			return arranger
		},
		get percussion() {
			return (
				enabled &&
				!paused &&
				!finished &&
				profile.drums &&
				music.lastAttackBar >= 0 &&
				endingBar == null
			)
		},
		get ensemble() {
			return ensemble
		},
		get identities() {
			return identities
		},
		configure(next: MusicFactorySettings) {
			const wasEnabled = enabled
			const oldGenre = settings.musicFactoryGenre
			const oldSeed = seed
			const oldPerformance = settings.performanceDrums
			const oldRapid = settings.rapidPercussion
			settings = { ...next }
			enabled = settings.musicFactory === true
			seed = String(settings.musicFactorySeed ?? "audiobus")
			if (oldSeed !== seed) {
				identities.clear()
				frozenIdentities.clear()
				slots.clear()
				playerState.clear()
				ensemble = combineFactoryPlayers([])
			}
			if (wasEnabled !== enabled) {
				reset()
				finished = false
				if (enabled) {
					slots.clear()
				}
				onMode(enabled)
			}
			if (
				enabled &&
				(!wasEnabled || oldGenre !== settings.musicFactoryGenre || oldSeed !== seed)
			) {
				setProfile(settings.musicFactoryGenre)
			}
			if (oldPerformance !== settings.performanceDrums) {
				arranger?.setPerformanceControl(settings.performanceDrums !== false)
			}
			if (oldRapid !== settings.rapidPercussion) {
				arranger?.setRapidPercussion(settings.rapidPercussion === true)
			}
			if (!enabled) {
				report("Musical instrument — play notes directly")
			}
			if (settings.muted) {
				reset()
			}
		},
		observe(
			id: number,
			prediction: MusicFactoryObservationPrediction | null | undefined,
			time: number,
			person: MusicFactoryObservedPerson = {}
		) {
			if (!enabled || id < 0 || id > 3 || !prediction || !Number.isFinite(time)) {
				return
			}
			const old = slots.get(id)
			if (old?.frame === prediction.time && prediction.time != null) {
				return
			}
			const observedAt = now()
			const elapsed = old ? Math.max(0, Math.min(0.25, (observedAt - old.time) / 1000)) : 0.1
			const motion = person.motion
			const activity = clamp(person.currentActivity ?? person.activity?.currentActivity ?? 0)
			const rawMovement = motion?.tracked
				? clamp((motion.translationSpeed + motion.rotationSpeed) * 0.35)
				: old && elapsed > 0
					? clamp(
							((Math.abs((prediction.roll ?? 0) - old.roll) +
								Math.abs((prediction.pitch ?? 0) - old.pitch) +
								Math.abs((prediction.yaw ?? 0) - old.yaw) * 0.6) /
								elapsed) *
								0.25
						)
					: 0
			const moving = rawMovement >= MOVEMENT_THRESHOLD
			const movement = moving
				? clamp((rawMovement - MOVEMENT_THRESHOLD) / (1 - MOVEMENT_THRESHOLD))
				: 0

			const mouthCutOff = clamp(person.options?.mouthCutOff ?? 0.08, 0.03, 0.4)
			const rawMouth = Math.max(0, prediction.mouthRatio ?? 0)
			const mouthOpen = prediction.isMouthOpen === true || rawMouth > mouthCutOff
			const mouth = mouthOpen
				? clamp((rawMouth - mouthCutOff * 0.5) / Math.max(0.25, 1 - mouthCutOff * 0.5))
				: 0

			const ready =
				!person.options?.muted &&
				!person.instrumentLoading &&
				(!("hasInstrument" in person) || person.hasInstrument)
			const active = Boolean((mouthOpen || moving) && ready)
			const note = active ? person.getFaceNote?.(prediction)?.noteNumberForMIDI : undefined
			const brightness = clamp(prediction.happiness ?? prediction.mouthSmile ?? 0.4)
			const target = active
				? clamp(mouth * 0.65 + movement * 0.55 + activity * 0.2, 0.15, 1)
				: 0
			const tau = active ? 0.08 : 0.16
			const alpha = 1 - Math.exp(-elapsed / tau)
			const energy = old ? old.energy + (target - old.energy) * alpha : target

			const pitch = prediction.pitch ?? 0
			const roll = prediction.roll ?? 0
			const yaw = prediction.yaw ?? 0
			const contour = clamp(0.5 + pitch * 0.55 + roll * 0.25)
			const tension = clamp(
				Math.abs(
					person.pitchBendValue != null
						? person.pitchBendValue - 1
						: (prediction.eyebrowsRaisedBy ?? yaw)
				)
			)

			const slot: ObservedSlot = {
				id,
				energy,
				brightness,
				tension,
				contour,
				note,
				pan: clamp(roll, -0.6, 0.6),
				mouth,
				mouthOpen,
				movement,
				moving,
				active,
				roll,
				pitch,
				yaw,
				lastSeen: observedAt,
				time: observedAt,
				frame: prediction.time,
				samples: (old?.samples ?? 0) + 1,
				signature: (old?.signature ?? 0) + mouth + brightness + movement
			}
			slots.set(id, slot)

			if (old?.active && !active) {
				const state = playerState.get(id)
				if (state) {
					state.sounding = false
				}
				player.releasePerson?.(id)
			}

			if (!identities.has(id) || (!frozenIdentities.has(id) && slot.samples === 12)) {
				identities.set(
					id,
					createFactoryIdentity(seed, id, Math.round((slot.signature / slot.samples) * 8))
				)
				if (slot.samples === 12) {
					frozenIdentities.add(id)
				}
			}
			if (finished && old && now() - old.lastSeen > 1800) {
				finished = false
				reset()
			}
		},
		tick({
			at,
			bpm,
			audioNow,
			lookahead = 0.06,
			grid = null
		}: {
			at: number
			bpm: number
			audioNow: number
			lookahead?: number
			grid?: Readonly<PulseGrid> | null
		}) {
			if (
				!enabled ||
				paused ||
				settings.muted ||
				!Number.isFinite(at) ||
				!(bpm > 0) ||
				!Number.isFinite(audioNow)
			) {
				return
			}
			const current = activeEnsemble()
			player.express(current.members)
			if (finished) {
				return
			}
			if (music.lastAttackBar < 0 && !current.active) {
				report(
					profile.title +
						(current.members.length
							? " · open mouth or move head to start"
							: " — waiting for players")
				)
				return
			}
			if (!current.members.length) {
				ending = true
			}
			const duration = ((60 / bpm) * profile.beats) / profile.steps
			const horizon = at + Math.max(0, Math.min(0.15, lookahead))
			const stepPulses = grid ? (grid.pulsesPerBeat * profile.beats) / profile.steps : 0
			if (grid) {
				if (nextPulse == null || hasLostPulseGrid(grid, nextPulse, stepPulses)) {
					nextPulse = getJoiningPulse(grid, at, nextPulse == null ? (nextAt ?? undefined) : undefined)
				}
				nextAt = getPulseTime(grid, at, nextPulse)
			} else {
				nextPulse = null
			}
			if (nextAt == null) {
				nextAt = Math.max(audioNow + 0.005, horizon)
			}
			if (!grid && lastDuration && lastDuration !== duration) {
				nextAt = horizon + (Math.max(0, nextAt - horizon) * duration) / lastDuration
			}
			lastDuration = duration
			if (nextAt < audioNow - 0.03) {
				const missed = Math.ceil((audioNow + 0.005 - nextAt) / duration)
				step += missed
				nextAt += missed * duration
				if (grid && nextPulse !== null) {
					nextPulse += missed * stepPulses
				}
			}
			let budget = 32
			while (nextAt <= horizon + 1e-6 && budget-- > 0) {
				const bar = Math.floor(step / profile.steps)
				const local = step % profile.steps
				if (bar !== planBar) {
					if (endingBar != null && bar > endingBar) {
						reset()
						finished = true
						report(`${profile.title} — finished. Choose New piece to begin again.`)
						return
					}
					const formBars = profile.phraseBars * profile.form.length
					if (
						bar &&
						bar % formBars === 0 &&
						!current.active &&
						music.lastAttackBar < bar - profile.phraseBars
					) {
						ending = true
					}
					if (ending) {
						endingBar = bar
						for (const [id, state] of playerState) {
							if (state.sounding) {
								player.releasePerson?.(id, nextAt)
							}
							state.sounding = false
						}
					}
					planBar = bar
				}
				const slice = composeFactoryStep({
					profile,
					bar,
					step: local,
					root: getPitchClassForKey(settings.key ?? 0),
					ensemble: current,
					identities,
					ending: endingBar != null,
					playerState,
					music
				})
				lastSection = slice.section
				for (const event of slice.events) {
					const eventTime = grid
						? Math.max(audioNow, nextAt + (event.step - local) * duration)
						: nextAt + (event.step - local) * duration
					const eventDuration = event.length * duration
					const played = player.play(event, eventTime, eventDuration)
					if (event.person != null) {
						playerState.set(event.person, {
							sounding: played !== false,
							lastPitch: event.pitch
						})
					}
				}
				if (local === 0) {
					const who =
						slice.lead == null || endingBar != null
							? ""
							: ` · Player ${slice.lead + 1} leads`
					report(`${profile.title} · ${slice.section}${who}`)
				}
				step++
				nextAt += duration
				if (grid && nextPulse !== null) {
					nextPulse += stepPulses
				}
			}
		},
		finish() {
			if (enabled && music.lastAttackBar >= 0) {
				ending = true
			}
		},
		pause(value: boolean) {
			paused = value
			if (paused) {
				reset()
			}
		},
		stop: reset,
		destroy() {
			enabled = false
			paused = true
			reset()
			player.destroy()
			slots.clear()
			identities.clear()
			frozenIdentities.clear()
		},
		getState() {
			return {
				enabled,
				genre: profile.id,
				seed: factoryHash(seed),
				step,
				section: lastSection,
				players: ensemble.members.map((member) => member.id),
				activePlayers: ensemble.activeMembers.map((member) => member.id),
				finished
			}
		}
	}
}

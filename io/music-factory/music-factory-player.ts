import type { FactoryMember, FactoryScoreEvent } from "./music-factory-score.ts"

const SPECTRA: Readonly<Record<string, readonly number[]>> = {
	round: [0, 1, 0.55, 0.19, 0.08],
	soft: [0, 1, 0.19, 0.11, 0.05, 0.03],
	keys: [0, 1, 0.36, 0.08, 0.2, 0.03, 0.04, 0.01, 0.06],
	pluck: [0, 1, 0.55, 0.33, 0.08, 0.17, 0.11, 0.04, 0.025]
}

export interface FactoryPlayableInstrument {
	type?: string
	scheduleAt?(at: number): void
	noteOn?(pitch: number, velocity: number): void
	noteOff?(pitch: number, velocity?: number): void
}

export interface FactoryPersonTarget {
	hasInstrument?: boolean
	instrumentLoading?: boolean
	options?: {
		muted?: boolean
		maximumAmplitude?: number
	}
	gainNode?: GainNode
	instruments?: readonly FactoryPlayableInstrument[]
	activeInstrument?: FactoryPlayableInstrument
}

export interface FactoryRecordEvent {
	type: "noteOn" | "noteOff" | "programChange"
	note: number
	velocity: number
	source: string
	name: string
	person?: number
	program: number
	performanceTime: number
}

export interface MusicFactoryPlayerOptions {
	getPerson?: (id: number) => FactoryPersonTarget | null | undefined
	onPersonNote?: (
		person: FactoryPersonTarget,
		detail: {
			type: "noteOn" | "noteOff"
			pitch: number
			velocity: number
			at: number
			duration?: number
		}
	) => void
	isAudioEnabled?: () => boolean
}

export interface MusicFactoryPlayer {
	express(members: readonly FactoryMember[]): void
	play(event: FactoryScoreEvent, at: number, duration: number): boolean | void
	releasePerson(personId: number, at?: number): void
	stop(): void
	destroy(): void
}

interface OscVoice {
	event: FactoryScoreEvent
	source: string
	osc: OscillatorNode
	gain: GainNode
	end: number
	started: boolean
	onTimer?: ReturnType<typeof setTimeout>
	offTimer?: ReturnType<typeof setTimeout>
}

interface PersonVoice {
	event: FactoryScoreEvent
	source: string
	person: FactoryPersonTarget
	instruments: FactoryPlayableInstrument[]
	end: number
	started: boolean
	released: boolean
	level?: number
	onTimer?: ReturnType<typeof setTimeout>
	offTimer?: ReturnType<typeof setTimeout>
}

interface StripNodes {
	gain: GainNode
	filter: BiquadFilterNode
	pan: StereoPannerNode
	level?: number
	cutoff?: number
	position?: number
}

export const createMusicFactoryPlayer = (
	context: BaseAudioContext,
	destination: AudioNode,
	record: (event: FactoryRecordEvent) => void = () => {},
	options: MusicFactoryPlayerOptions = {}
): MusicFactoryPlayer => {
	const { getPerson, onPersonNote, isAudioEnabled } = options
	const output = context.createGain()
	output.gain.value = 0.48
	output.connect(destination)
	const voices = new Set<OscVoice>()
	const personVoices = new Set<PersonVoice>()
	const addresses = new Map<string, OscVoice>()
	const personAddresses = new Map<string, PersonVoice>()
	const strips = new Map<string | number, StripNodes>()
	const waves = new Map<string, PeriodicWave>()
	let generation = 0
	let destroyed = false

	const stripFor = (key: string | number): StripNodes => {
		let strip = strips.get(key)
		if (!strip) {
			const gain = context.createGain()
			const filter = context.createBiquadFilter()
			const pan = context.createStereoPanner()
			filter.type = "lowpass"
			filter.frequency.value = 4500
			if (key === "harmony") {
				pan.pan.value = -0.24
			}
			if (key === "answer") {
				pan.pan.value = 0.3
			}
			gain.connect(filter)
			filter.connect(pan)
			pan.connect(output)
			strip = { gain, filter, pan }
			strips.set(key, strip)
		}
		return strip
	}

	const steer = (
		holder: { [key: string]: unknown },
		name: string,
		param: AudioParam,
		value: number,
		timeConstant: number
	) => {
		if (holder[name] === value || !Number.isFinite(value)) {
			return
		}
		holder[name] = value
		param.setTargetAtTime(value, context.currentTime, timeConstant)
	}

	const isMember = (members: readonly FactoryMember[], id: number) =>
		members.some((member) => member.id === id)

	const timerAt = (time: number, callback: () => void) => {
		const token = generation
		return setTimeout(
			() => {
				if (generation === token && !destroyed) {
					callback()
				}
			},
			Math.max(0, (time - context.currentTime) * 1000)
		)
	}

	const publish = (
		voice: { event: FactoryScoreEvent; source: string },
		type: FactoryRecordEvent["type"],
		at: number
	) =>
		record({
			type,
			note: voice.event.pitch,
			velocity: type === "noteOn" ? voice.event.velocity : 0,
			source: voice.source,
			name:
				voice.event.person == null
					? `Music Factory ${voice.event.role}`
					: `Music Factory Player ${voice.event.person + 1}`,
			person: voice.event.person ?? undefined,
			program: voice.event.program,
			performanceTime: performance.now() + (at - context.currentTime) * 1000
		})

	const getPlayableInstruments = (person: FactoryPersonTarget): FactoryPlayableInstrument[] => {
		const list =
			Array.isArray(person.instruments) && person.instruments.length
				? person.instruments
				: person.activeInstrument
					? [person.activeInstrument]
					: []
		const allowAudio = isAudioEnabled ? isAudioEnabled() : true
		return list.filter((instrument) => {
			if (!instrument || instrument.type === "percussion") {
				return false
			}
			if (!allowAudio && instrument.type !== "midi") {
				return false
			}
			return typeof instrument.noteOn === "function"
		})
	}

	const releaseOscVoice = (voice: OscVoice, at = context.currentTime) => {
		clearTimeout(voice.offTimer)
		voice.gain.gain.cancelScheduledValues(at)
		voice.gain.gain.setTargetAtTime(0, at, 0.015)
		voice.osc.stop(at + 0.08)
		voice.end = at
		voice.offTimer = timerAt(at, () => {
			if (voice.started) {
				publish(voice, "noteOff", at)
			}
			voice.started = false
		})
	}

	const releasePersonVoice = (voice: PersonVoice, at = context.currentTime) => {
		clearTimeout(voice.onTimer)
		clearTimeout(voice.offTimer)
		if (voice.released) {
			return
		}
		voice.released = true
		personVoices.delete(voice)
		if (personAddresses.get(voice.source) === voice) {
			personAddresses.delete(voice.source)
		}
		if (voice.started) {
			voice.person.gainNode?.gain.setTargetAtTime(0, at, 0.012)
			for (const instrument of voice.instruments) {
				try {
					instrument.scheduleAt?.(at)
					instrument.noteOff?.(voice.event.pitch, 0)
				} catch {
					// Ignore instrument cleanup errors
				}
			}
			publish(voice, "noteOff", at)
			onPersonNote?.(voice.person, {
				type: "noteOff",
				pitch: voice.event.pitch,
				velocity: 0,
				at
			})
			voice.started = false
		}
	}

	const playOnPersonInstrument = (
		person: FactoryPersonTarget,
		event: FactoryScoreEvent,
		at: number,
		duration: number,
		source: string
	): boolean => {
		const instruments = getPlayableInstruments(person)
		if (!instruments.length) {
			return false
		}

		const voice: PersonVoice = {
			event,
			source,
			person,
			instruments,
			end: at + duration,
			started: false,
			released: false
		}
		personVoices.add(voice)

		const triggerOn = () => {
			if (voice.released || destroyed) {
				return
			}
			if (person.options?.muted || person.instrumentLoading) {
				releasePersonVoice(voice)
				return
			}
			const previous = personAddresses.get(source)
			if (previous) {
				releasePersonVoice(previous, at)
			}
			personAddresses.set(source, voice)
			voice.started = true
			voice.level = (person.options?.maximumAmplitude ?? 1) * event.velocity
			person.gainNode?.gain.setTargetAtTime(voice.level, at, 0.003)
			for (const instrument of voice.instruments) {
				try {
					instrument.scheduleAt?.(at)
					instrument.noteOn?.(event.pitch, event.velocity)
				} catch {
					// Ignore instrument errors
				}
			}
			publish(voice, "noteOn", at)
			onPersonNote?.(person, {
				type: "noteOn",
				pitch: event.pitch,
				velocity: event.velocity,
				at,
				duration
			})
		}

		if (at <= context.currentTime + 0.005) {
			triggerOn()
		} else {
			voice.onTimer = timerAt(at, triggerOn)
		}
		if (!event.held) {
			voice.offTimer = timerAt(voice.end, () => releasePersonVoice(voice, voice.end))
		}
		return true
	}

	const releasePerson = (personId: number, at = context.currentTime) => {
		if (destroyed || personId == null) {
			return
		}
		for (const voice of [...personVoices]) {
			if (voice.event.person === personId) {
				releasePersonVoice(voice, at)
			}
		}
		for (const voice of [...voices]) {
			if (voice.event.person === personId) {
				clearTimeout(voice.onTimer)
				if (voice.started) {
					releaseOscVoice(voice, at)
				} else {
					clearTimeout(voice.offTimer)
					voice.osc.onended = null
					try {
						voice.osc.stop()
					} catch {
						// Ignore
					}
					voice.osc.disconnect()
					voice.gain.disconnect()
					voices.delete(voice)
				}
			}
		}
	}

	const stop = () => {
		generation++
		for (const voice of [...personVoices]) {
			releasePersonVoice(voice, context.currentTime)
		}
		personVoices.clear()
		personAddresses.clear()
		for (const voice of voices) {
			clearTimeout(voice.onTimer)
			clearTimeout(voice.offTimer)
			if (voice.started) {
				publish(voice, "noteOff", context.currentTime)
			}
			voice.osc.onended = null
			try {
				voice.osc.stop()
			} catch {
				// Ignore
			}
			voice.osc.disconnect()
			voice.gain.disconnect()
		}
		voices.clear()
		addresses.clear()
	}

	return {
		express(members) {
			if (destroyed) {
				return
			}
			if (getPerson) {
				for (const voice of personAddresses.values()) {
					const member = members.find((item) => item.id === voice.event.person)
					if (!member?.active || !voice.person.gainNode) {
						continue
					}
					const drive = Math.max(member.mouth ?? 0, member.movement ?? 0, member.energy)
					const level = (voice.person.options?.maximumAmplitude ?? 1) * (0.24 + drive * 0.62)
					steer(
						voice as unknown as Record<string, unknown>,
						"level",
						voice.person.gainNode.gain,
						level,
						0.035
					)
				}
				return
			}
			for (const [key, strip] of strips) {
				if (typeof key === "number" && !isMember(members, key)) {
					steer(
						strip as unknown as Record<string, unknown>,
						"level",
						strip.gain.gain,
						0,
						0.12
					)
				}
			}
			for (const member of members) {
				const strip = stripFor(member.id)
				steer(
					strip as unknown as Record<string, unknown>,
					"level",
					strip.gain.gain,
					0.65 + member.energy * 0.35,
					0.04
				)
				steer(
					strip as unknown as Record<string, unknown>,
					"cutoff",
					strip.filter.frequency,
					900 + member.brightness * 5500,
					0.06
				)
				steer(
					strip as unknown as Record<string, unknown>,
					"position",
					strip.pan.pan,
					Math.max(-0.6, Math.min(0.6, member.pan ?? 0)),
					0.08
				)
			}
		},
		play(event, at, duration) {
			if (
				destroyed ||
				!Number.isInteger(event.pitch) ||
				event.pitch < 0 ||
				event.pitch > 127 ||
				!Number.isFinite(event.velocity) ||
				!Number.isFinite(at) ||
				!Number.isFinite(duration) ||
				duration <= 0 ||
				at < context.currentTime - 0.03
			) {
				return
			}
			const startAt = Math.max(context.currentTime, at)
			const source = `music-factory:${event.role}:${event.person ?? "ensemble"}`

			if (event.person != null && getPerson) {
				const person = getPerson(event.person)
				if (!person?.hasInstrument || person.instrumentLoading || person.options?.muted) {
					return false
				}
				return playOnPersonInstrument(person, event, startAt, duration, source)
			}
			if (isAudioEnabled && !isAudioEnabled()) {
				return
			}

			const address = `${source}:${event.pitch}`
			const old = addresses.get(address)
			if (old && old.end > startAt) {
				releaseOscVoice(old, startAt)
			}
			const osc = context.createOscillator()
			const gain = context.createGain()
			const voice: OscVoice = {
				event,
				source,
				osc,
				gain,
				end: startAt + duration,
				started: false
			}
			const tone = event.tone ?? "soft"
			if (SPECTRA[tone] && typeof context.createPeriodicWave === "function") {
				if (!waves.has(tone)) {
					const amplitudes = Float32Array.from(SPECTRA[tone])
					waves.set(
						tone,
						context.createPeriodicWave(new Float32Array(amplitudes.length), amplitudes)
					)
				}
				osc.setPeriodicWave(waves.get(tone)!)
			} else {
				osc.type =
					tone === "pulse"
						? "square"
						: tone === "bright" || tone === "reed"
							? "sawtooth"
							: tone === "keys" || tone === "pluck"
								? "triangle"
								: "sine"
			}
			osc.frequency.setValueAtTime(440 * 2 ** ((event.pitch - 69) / 12), startAt)
			const attack = tone === "soft" ? Math.min(0.22, duration * 0.3) : 0.008
			const level =
				event.velocity *
				(event.role === "bass" ? 0.2 : event.role === "harmony" ? 0.13 : 0.16)
			gain.gain.setValueAtTime(0, startAt)
			gain.gain.linearRampToValueAtTime(level, startAt + attack)
			if (tone === "keys" || tone === "pluck") {
				gain.gain.setTargetAtTime(
					level * 0.15,
					startAt + attack,
					Math.max(0.04, duration * (tone === "pluck" ? 0.2 : 0.42))
				)
			}
			gain.gain.setTargetAtTime(0, voice.end, tone === "soft" ? 0.12 : 0.025)
			osc.connect(gain)
			gain.connect(stripFor(event.person ?? event.role).gain)
			voices.add(voice)
			addresses.set(address, voice)
			voice.onTimer = timerAt(startAt, () => {
				voice.started = true
				publish(voice, "programChange", startAt)
				publish(voice, "noteOn", startAt)
			})
			voice.offTimer = timerAt(voice.end, () => {
				if (voice.started) {
					publish(voice, "noteOff", voice.end)
				}
				voice.started = false
			})
			osc.onended = () => {
				voices.delete(voice)
				if (addresses.get(address) === voice) {
					addresses.delete(address)
				}
				osc.disconnect()
				gain.disconnect()
			}
			osc.start(startAt)
			osc.stop(voice.end + 0.6)
		},
		releasePerson,
		stop,
		destroy() {
			if (destroyed) {
				return
			}
			stop()
			destroyed = true
			for (const { gain, filter, pan } of strips.values()) {
				gain.disconnect()
				filter.disconnect()
				pan.disconnect()
			}
			strips.clear()
			output.disconnect()
		}
	}
}

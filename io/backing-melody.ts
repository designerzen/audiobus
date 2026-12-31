import { getPitchClassForKey, getScaleFormula, normaliseKeyName } from "../tuning/keys.ts"

export const BACKING_SOURCE = "ai-backing-melody"
export const BAR_STEPS = 16

export interface BackingHarmony {
	chord: string
	pitches: number[]
}

export interface BackingSeedNote {
	pitch: number
	start: number
	end?: number
}

export interface QuantizedBackingNote {
	pitch: number
	quantizedStartStep: number
	quantizedEndStep: number
}

export interface BackingSeedSequence {
	notes: QuantizedBackingNote[]
	quantizationInfo: { stepsPerQuarter: number }
	totalQuantizedSteps: number
	tempos: Array<{ time: number; qpm: number }>
}

export interface ConstrainedBackingNote {
	pitch: number
	start: number
	end: number
}

export interface BackingMelodyModel {
	initialize(): Promise<void>
	generate(
		seed: BackingSeedSequence,
		chord: string
	): Promise<{ notes?: readonly QuantizedBackingNote[] }>
	destroy(): void
}

export interface BackingMelodyPlayer {
	setVolume(volume: number): void
	play(notes: readonly ConstrainedBackingNote[], at: number, bpm: number): void
	stop(): void
	destroy(): void
}

export interface BackingMelodyNoteEvent {
	type: string
	source?: string
	channel?: number
	transient?: boolean
	note?: number
	velocity?: number
	performanceTime?: number
}

export interface BackingMelodyOptions {
	loadModel: () => BackingMelodyModel | Promise<BackingMelodyModel>
	player: BackingMelodyPlayer
	subscribe: (listener: (event: BackingMelodyNoteEvent) => void) => () => void
	acceptsInput: (event: BackingMelodyNoteEvent, playerIndex: number) => boolean
	onStatus?: (message: string) => void
	now?: () => number
}

export interface BackingMelodySettings {
	backingMelody?: boolean
	backingMelodyModelURL?: string
	backingMelodyVolume?: number
	backingMelodyPlayer?: number
	key?: number | string
	keyScale?: string
	bpm?: number
	muted?: boolean
	musicFactory?: boolean
}

export const backingHarmony = ({
	key = 0,
	keyScale = "MAJOR_SCALE"
}: { key?: number | string; keyScale?: string } = {}): BackingHarmony => {
	const root = getPitchClassForKey(key)
	const intervals = getScaleFormula(keyScale)
	const pitches = intervals.map((interval) => (root + interval) % 12)
	const quality = intervals.includes(3)
		? intervals.includes(6)
			? "dim"
			: "m"
		: intervals.includes(4)
			? intervals.includes(8)
				? "aug"
				: ""
			: "5"
	return { chord: normaliseKeyName(root) + quality, pitches }
}

/**
 * Quantise a rolling 1-bar window of live notes into a monophonic 16-step Magenta seed,
 * folding pitches into [48..83] without changing their pitch class.
 */
export const createBackingSeed = (
	notes: readonly BackingSeedNote[],
	end: number,
	bpm: number
): BackingSeedSequence => {
	const stepMs = 60000 / bpm / 4
	const start = end - BAR_STEPS * stepMs
	const byStep = new Map<number, QuantizedBackingNote>()
	for (const note of notes) {
		if (note.start >= end || (note.end ?? end) <= start) {
			continue
		}
		const first = Math.max(0, Math.min(15, Math.round((note.start - start) / stepMs)))
		const last = Math.max(
			first + 1,
			Math.min(16, Math.round(((note.end ?? end) - start) / stepMs))
		)
		let pitch = note.pitch
		while (pitch < 48) {
			pitch += 12
		}
		while (pitch > 83) {
			pitch -= 12
		}
		const previous = byStep.get(first)
		if (!previous || pitch > previous.pitch) {
			byStep.set(first, { pitch, quantizedStartStep: first, quantizedEndStep: last })
		}
	}
	const melody = [...byStep.values()].sort(
		(a, b) => a.quantizedStartStep - b.quantizedStartStep
	)
	for (let i = 0; i < melody.length - 1; i++) {
		melody[i].quantizedEndStep = Math.min(
			melody[i].quantizedEndStep,
			melody[i + 1].quantizedStartStep
		)
	}
	return {
		notes: melody,
		quantizationInfo: { stepsPerQuarter: 4 },
		totalQuantizedSteps: BAR_STEPS,
		tempos: [{ time: 0, qpm: bpm }]
	}
}

/** Constrain a generated Magenta sequence to [48..76], non-overlapping steps, and scale pitches. */
export const constrainBacking = (
	sequence: { notes?: readonly QuantizedBackingNote[] } | null | undefined,
	pitches: readonly number[]
): ConstrainedBackingNote[] => {
	const notes: ConstrainedBackingNote[] = []
	let end = 0
	const candidates = Array.from({ length: 29 }, (_, i) => i + 48).filter((value) =>
		pitches.includes(value % 12)
	)
	if (!candidates.length) {
		return notes
	}
	for (const note of [...(sequence?.notes ?? [])].sort(
		(a, b) => a.quantizedStartStep - b.quantizedStartStep
	)) {
		const start = Math.max(end, Math.round(note.quantizedStartStep))
		const stop = Math.min(BAR_STEPS, Math.round(note.quantizedEndStep))
		if (
			!Number.isFinite(start) ||
			!Number.isFinite(stop) ||
			stop <= start ||
			!Number.isInteger(note.pitch)
		) {
			continue
		}
		let pitch = Math.max(48, Math.min(76, note.pitch))
		pitch = candidates.reduce((best, value) =>
			Math.abs(value - pitch) < Math.abs(best - pitch) ? value : best
		)
		notes.push({ pitch, start, end: stop })
		end = stop
	}
	return notes
}

/**
 * Bar-synchronised rolling-window AI backing melody controller with 2-bar silence auto-stop
 * and pluggable model backend (Web Worker or Electron MessagePort IPC).
 */
export const createBackingMelody = ({
	loadModel,
	player,
	subscribe,
	acceptsInput,
	onStatus = () => {},
	now = () => performance.now()
}: BackingMelodyOptions) => {
	let wanted = false
	let enabled = false
	let ready = false
	let busy = false
	let epoch = 0
	let model: BackingMelodyModel | null = null
	let options: BackingMelodySettings = {}
	let signature = ""
	let queued: ConstrainedBackingNote[] | null = null
	let notes: BackingSeedNote[] = []
	let lastInput = -Infinity
	let suspended = false
	let lifetime = 0
	const held = new Map<string, BackingSeedNote>()

	const status = (message: string) => onStatus(message)
	const reset = () => {
		epoch++
		queued = null
		notes = []
		held.clear()
		lastInput = -Infinity
		player.stop()
	}
	const fail = (error: unknown, token: number) => {
		if (token !== epoch) {
			return
		}
		reset()
		enabled = false
		ready = false
		busy = false
		model?.destroy()
		model = null
		const message = error instanceof Error ? error.message : String(error)
		status(`Backing melody unavailable: ${message}. Turn it off and on to retry.`)
	}
	const setEnabled = (value: unknown) => {
		const life = ++lifetime
		wanted = Boolean(value)
		enabled = wanted
		ready = false
		busy = false
		reset()
		model?.destroy()
		model = null
		if (!enabled) {
			status("Backing melody off")
			return
		}
		status("Loading backing melody model…")
		Promise.resolve()
			.then(loadModel)
			.then(async (instance) => {
				if (life !== lifetime) {
					instance.destroy()
					return
				}
				model = instance
				await instance.initialize()
				if (life !== lifetime) {
					return
				}
				ready = true
				status("Play a phrase to start the backing melody")
			})
			.catch((error) => {
				if (life === lifetime) {
					fail(error, epoch)
				}
			})
	}

	const unsubscribe = subscribe((event) => {
		if (
			!enabled ||
			suspended ||
			event.source === BACKING_SOURCE ||
			event.channel === 9 ||
			event.transient ||
			String(event.source).startsWith("midi-output:") ||
			!acceptsInput(event, options.backingMelodyPlayer ?? 0)
		) {
			return
		}
		if (
			typeof event.note !== "number" ||
			!Number.isInteger(event.note) ||
			event.note < 0 ||
			event.note > 127
		) {
			return
		}
		const time =
			typeof event.performanceTime === "number" && Number.isFinite(event.performanceTime)
				? event.performanceTime
				: now()
		const key = `${event.source}:${event.channel ?? 0}:${event.note}`
		if (event.type === "noteOff" || (event.type === "noteOn" && (event.velocity ?? 0) <= 0)) {
			const note = held.get(key)
			if (note) {
				note.end = time
				held.delete(key)
			}
		} else if (event.type === "noteOn" && (event.velocity ?? 0) > 0) {
			const previous = held.get(key)
			if (previous) {
				previous.end = time
			}
			const note: BackingSeedNote = { pitch: event.note, start: time }
			notes.push(note)
			held.set(key, note)
			lastInput = time
			if (notes.length > 512) {
				notes = notes.slice(-512)
			}
		}
	})

	return {
		configure(settings: BackingMelodySettings) {
			const oldLocation = options.backingMelodyModelURL
			options = { ...settings }
			player.setVolume(options.backingMelodyVolume ?? 0.25)
			const nextSignature = JSON.stringify([
				options.key,
				options.keyScale,
				options.backingMelodyPlayer,
				options.bpm
			])
			if (signature && nextSignature !== signature) {
				reset()
			}
			signature = nextSignature
			if (
				Boolean(options.backingMelody) !== wanted ||
				(wanted && oldLocation !== options.backingMelodyModelURL)
			) {
				setEnabled(options.backingMelody)
			}
			const nextSuspended = Boolean(options.muted || options.musicFactory)
			if (nextSuspended !== suspended) {
				suspended = nextSuspended
				reset()
			}
		},
		tick({ isBar, at, bpm }: { isBar: boolean; at: number; bpm: number }) {
			if (
				!enabled ||
				!ready ||
				suspended ||
				!isBar ||
				!Number.isFinite(at) ||
				!Number.isFinite(bpm) ||
				bpm <= 0
			) {
				return
			}
			const time = now()
			const barMs = 240000 / bpm
			if (time - lastInput > barMs * 2) {
				queued = null
				player.stop()
				status("Play a phrase to start the backing melody")
				return
			}
			if (queued) {
				player.play(queued, at, bpm)
				queued = null
				status("Backing melody playing")
			}
			if (busy || !model) {
				return
			}
			notes = notes.filter((note) => (note.end ?? time) > time - barMs * 2)
			const seed = createBackingSeed(notes, time, bpm)
			if (!seed.notes.length) {
				return
			}
			const harmony = backingHarmony(options)
			const token = epoch
			const instance = model
			busy = true
			status("Creating the next backing phrase…")
			instance
				.generate(seed, harmony.chord)
				.then((sequence) => {
					if (token !== epoch) {
						return
					}
					queued = constrainBacking(sequence, harmony.pitches)
					status("Backing melody ready for the next bar")
				})
				.catch((error) => fail(error, token))
				.finally(() => {
					if (model === instance) {
						busy = false
					}
				})
		},
		stop: reset,
		destroy() {
			setEnabled(false)
			unsubscribe()
			player.destroy()
		}
	}
}

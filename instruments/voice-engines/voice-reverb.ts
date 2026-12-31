import { getReverbImpulse, type GetReverbImpulseOptions } from "../../effects/reverb-spaces.ts"
import { GENERAL_MIDI_INSTRUMENT_DATA } from "../general-midi-instruments.data.ts"
import { watchVoiceControls, type VoiceControlHandleLike } from "./controls.ts"
import { voiceEngineGain } from "./program-levels.ts"
import type { VoiceEngineSettings } from "./voice-engine-settings.ts"

const defaultPresetForProgram = (program: number): ProgramReverbPreset | null => {
	const reverb = GENERAL_MIDI_INSTRUMENT_DATA[program]?.reverb
	return reverb ? (reverb as ProgramReverbPreset) : null
}

const RELEASE_FADE = 0.08
const RELEASE_DELAY = 300
const CONTROL_GLIDE = 0.01

export interface ProgramReverbPreset {
	space?: string
	mix?: number
	duration?: number
}

export interface VoiceReverbControlsWatcher {
	sync(immediate?: boolean): void
	destroy(): void
}

export interface CreateVoiceReverbOptions {
	wetDestination?: AudioNode
	handle?: VoiceControlHandleLike
	engine?: string
	applyOutputGain?: boolean
	presetForProgram?: (program: number) => ProgramReverbPreset | null | undefined
	watchControls?: (
		onUpdate: (gain: number, pan: number) => void
	) => VoiceReverbControlsWatcher | null
}

export interface VoiceReverbBus {
	sync(): void
	configure(settings: Partial<VoiceEngineSettings>, program?: number): Promise<void>
	destroy(): void
}

interface PoolEntry {
	destination: AudioNode
	buffer: AudioBuffer
	convolver: ConvolverNode
	wet: GainNode
	users: number
	timer: ReturnType<typeof setTimeout> | null
}

const ramp = (param: AudioParam, value: number, context: BaseAudioContext, time: number) => {
	param.cancelScheduledValues?.(context.currentTime)
	param.setTargetAtTime(value, context.currentTime, time)
}

const pools = new WeakMap<BaseAudioContext, Set<PoolEntry>>()

const acquireReturn = (
	context: BaseAudioContext,
	destination: AudioNode,
	buffer: AudioBuffer
) => {
	let entries = pools.get(context)
	if (!entries) {
		entries = new Set()
		pools.set(context, entries)
	}
	let entry: PoolEntry | undefined
	for (const candidate of entries) {
		if (candidate.destination === destination && candidate.buffer === buffer) {
			entry = candidate
			break
		}
	}
	if (!entry) {
		const convolver = context.createConvolver()
		const wet = context.createGain()
		convolver.buffer = buffer
		wet.gain.value = 0
		convolver.connect(wet)
		wet.connect(destination)
		entry = { destination, buffer, convolver, wet, users: 0, timer: null }
		entries.add(entry)
	}
	if (entry.timer) {
		clearTimeout(entry.timer)
		entry.timer = null
	}
	if (!entry.users++) {
		ramp(entry.wet.gain, 1, context, 0.01)
	}
	return {
		input: entry.convolver,
		release() {
			if (!entry || --entry.users > 0) {
				return
			}
			ramp(entry.wet.gain, 0, context, RELEASE_FADE / 3)
			entry.timer = setTimeout(() => {
				if (!entry) {
					return
				}
				entry.timer = null
				if (entry.users > 0) {
					return
				}
				entry.convolver.disconnect()
				entry.wet.disconnect()
				entries?.delete(entry)
			}, RELEASE_DELAY)
		}
	}
}

export const resolveVoiceReverb = (
	settings: Partial<VoiceEngineSettings>,
	program?: number,
	presetForProgram: (program: number) => ProgramReverbPreset | null | undefined = defaultPresetForProgram
): {
	mix: number
	impulse: GetReverbImpulseOptions
	room: { mix: number; impulse: GetReverbImpulseOptions }
} => {
	const preset =
		settings.reverbMode === "preset" && program !== undefined
			? presetForProgram?.(program)
			: null
	const disabled =
		settings.reverbMode === "off" ||
		(program !== undefined && settings.reverbDisabledPrograms?.includes(program))
	const mix = disabled ? 0 : (preset?.mix ?? settings.reverbMix ?? 0.15)
	const room = {
		mix: settings.roomMix ?? 0,
		impulse: {
			space: settings.roomSpace,
			tone: 0,
			preDelay: 0.02,
			fallback: true
		}
	}
	if (preset) {
		return {
			mix,
			room,
			impulse: {
				space: preset.space,
				length: preset.space ? undefined : preset.duration,
				tone: 0,
				preDelay: 0.012,
				fallback: true
			}
		}
	}
	return {
		mix,
		room,
		impulse: {
			space: settings.reverbSpace,
			length: settings.reverbLength,
			tone: settings.reverbTone,
			preDelay: settings.reverbPreDelay,
			fallback: settings.reverbMode === "preset"
		}
	}
}

const dryLevel = (mix: number) => Math.min(1, 2 * (1 - mix))

interface ReverbSendSlot {
	send: GainNode | null
	current: { input: ConvolverNode; release(): void; buffer: AudioBuffer } | null
}

/**
 * Pooled post-expression voice reverb bus: shares one ConvolverNode per
 * `(context, destination, impulseBuffer)` across all voices, layering per-instrument
 * preset reverb and a shared session room while letting tails ring out after dry mute.
 */
export const createVoiceReverb = (
	context: BaseAudioContext,
	source: AudioNode,
	destination: AudioNode,
	{
		wetDestination = destination,
		handle,
		engine,
		applyOutputGain = true,
		presetForProgram = defaultPresetForProgram,
		watchControls: customWatchControls
	}: CreateVoiceReverbOptions = {}
): VoiceReverbBus => {
	const watchControls =
		customWatchControls ??
		(handle
			? (onUpdate: (gain: number, pan: number) => void) =>
					watchVoiceControls(context, handle, onUpdate)
			: undefined)
	if (typeof context.createConvolver !== "function") {
		source.connect(destination)
		return {
			configure: async () => {},
			sync() {},
			destroy() {
				source.disconnect(destination)
			}
		}
	}

	const dry = context.createGain()
	source.connect(dry)
	dry.connect(destination)

	let expression: GainNode | null = null
	let pan: StereoPannerNode | null = null
	let tap: AudioNode | null = null
	let controls: VoiceReverbControlsWatcher | null = null
	let revision = 0
	let destroyed = false
	let level = 1
	const buses: { instrument: ReverbSendSlot; room: ReverbSendSlot } = {
		instrument: { send: null, current: null },
		room: { send: null, current: null }
	}

	const ensureTap = () => {
		if (tap) {
			return
		}
		expression = context.createGain()
		if (watchControls) {
			expression.gain.value = 0
		}
		pan =
			watchControls && typeof context.createStereoPanner === "function"
				? context.createStereoPanner()
				: null
		source.connect(expression)
		if (pan) {
			expression.connect(pan)
		}
		tap = pan ?? expression
		controls = watchControls
			? watchControls((gain, position) => {
					expression?.gain.setTargetAtTime(
						gain * level,
						context.currentTime,
						CONTROL_GLIDE
					)
					pan?.pan.setTargetAtTime(position, context.currentTime, CONTROL_GLIDE)
				})
			: null
	}

	const removeTap = () => {
		controls?.destroy()
		controls = null
		if (expression) {
			try {
				source.disconnect(expression)
			} catch {
				// Ignore
			}
			expression.disconnect()
		}
		pan?.disconnect()
		expression = null
		pan = null
		tap = null
	}

	const route = (bus: ReverbSendSlot, buffer: AudioBuffer | null, amount: number) => {
		if (bus.current?.buffer !== buffer) {
			if (buffer) {
				ensureTap()
				if (!bus.send && tap) {
					bus.send = context.createGain()
					tap.connect(bus.send)
				}
			}
			const next = buffer ? acquireReturn(context, wetDestination, buffer) : null
			if (bus.current && bus.send) {
				bus.send.disconnect(bus.current.input)
				bus.current.release()
			}
			bus.current = next ? { ...next, buffer: buffer! } : null
			if (bus.current && bus.send) {
				bus.send.connect(bus.current.input)
			} else if (bus.send && tap) {
				tap.disconnect(bus.send)
				bus.send.disconnect()
				bus.send = null
			}
		}
		bus.send?.gain.setTargetAtTime(amount, context.currentTime, 0.01)
	}

	return {
		sync() {
			controls?.sync()
		},
		async configure(settings, program) {
			const version = ++revision
			const nextLevel = applyOutputGain ? voiceEngineGain(engine, settings) : 1
			const { mix, impulse, room } = resolveVoiceReverb(settings, program, presetForProgram)
			const [buffer, roomBuffer] = await Promise.all([
				mix > 0 ? getReverbImpulse(context, impulse) : null,
				room.mix > 0 ? getReverbImpulse(context, room.impulse) : null
			])
			if (destroyed || version !== revision) {
				return
			}
			level = nextLevel
			route(buses.instrument, buffer, mix)
			route(buses.room, roomBuffer, room.mix)
			if (!buses.instrument.send && !buses.room.send) {
				removeTap()
			}
			dry.gain.setTargetAtTime(dryLevel(mix) * level, context.currentTime, 0.01)
			if (controls) {
				controls.sync(true)
			} else {
				expression?.gain.setTargetAtTime(level, context.currentTime, 0.01)
			}
		},
		destroy() {
			if (destroyed) {
				return
			}
			destroyed = true
			revision++
			try {
				source.disconnect(dry)
			} catch {
				// Ignore
			}
			dry.disconnect()
			for (const bus of Object.values(buses)) {
				bus.current?.release()
				bus.current = null
				bus.send?.disconnect()
				bus.send = null
			}
			removeTap()
		}
	}
}

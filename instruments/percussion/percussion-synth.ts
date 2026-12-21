import { PercussionRecipes, type EnvelopeScheduler } from "./percussion-recipes.ts"
import {
	HAT_VOICE_PRESETS,
	KICK_PRESETS,
	SNARE_PRESETS,
	type HatVoiceOptions,
	type KickOptions,
	type SnareOptions
} from "./percussion-presets.ts"
import {
	createPercussionDynamics,
	createSnareSaturationCurve,
	getVelocityTone,
	resolvePercussionPitchEnvelope,
	schedulePercussionPitchEnvelope,
	type PercussionDynamics
} from "./percussion-dynamics.ts"
import {
	DEFAULT_PERCUSSION_PANNING_PRESET,
	getPanGroupForPart,
	getPercussionStereoPositions,
	type PercussionPanningPresetId
} from "./percussion-stereo.ts"
import { GENERAL_MIDI_PERCUSSION_NOTES } from "../../timing/percussion-note-map.ts"
import type { IPercussionOutput, PercussionHit } from "../../timing/percussion-types.ts"
import { noteNumberToFrequency } from "../../conversion/note-to-frequency.ts"
import {
	DEFAULT_DRUM_COMPRESSOR_SETTINGS,
	type DrumCompressorSettings
} from "../../effects/drum-compressor.ts"
import { generateRoomImpulse } from "../../effects/room-impulse.ts"

const FLOOR = 0.0001
const CHOKE_RELEASE = 0.006
const positive = (value: number) => Math.max(FLOOR, value)

interface PercussionVoice {
	source: AudioScheduledSourceNode
	envelope: GainNode
	nodes: AudioNode[]
	part: string
	startAt: number
	stopAt: number
}

interface SnareReverbBus {
	input: GainNode
	send: GainNode
	nodes: AudioNode[]
}

/** Small native Web Audio kit with PhotoSYNTH voice engines and no sample dependencies. */
export class PercussionSynth implements IPercussionOutput {
	readonly output: GainNode
	private readonly input: GainNode
	private readonly compressor: DynamicsCompressorNode
	private readonly makeup: GainNode
	private readonly dry: GainNode
	private readonly wet: GainNode
	private readonly noise: AudioBuffer
	private readonly voices = new Set<PercussionVoice>()
	private readonly recipes: PercussionRecipes
	private readonly dynamics = new Map<string, PercussionDynamics>()
	private readonly panners = new Map<string, StereoPannerNode>()
	private saturationCurve?: Float32Array<ArrayBuffer>
	private snareReverb?: SnareReverbBus
	private snareReverbAmount = 0
	private stereoEnabled = true
	private panningPreset: PercussionPanningPresetId = DEFAULT_PERCUSSION_PANNING_PRESET

	constructor(
		private readonly context: AudioContext,
		destination: AudioNode = context.destination
	) {
		this.output = context.createGain()
		this.output.gain.value = 0.55
		this.output.connect(destination)
		this.input = context.createGain()
		this.compressor = context.createDynamicsCompressor()
		this.makeup = context.createGain()
		this.dry = context.createGain()
		this.wet = context.createGain()
		this.input.connect(this.dry)
		this.dry.connect(this.output)
		this.input.connect(this.compressor)
		this.compressor.connect(this.makeup)
		this.makeup.connect(this.wet)
		this.wet.connect(this.output)
		this.dry.gain.value = 0
		this.wet.gain.value = 1
		this.setCompressor(DEFAULT_DRUM_COMPRESSOR_SETTINGS)
		this.noise = context.createBuffer(1, context.sampleRate, context.sampleRate)
		const data = this.noise.getChannelData(0)
		for (let index = 0; index < data.length; index++) {
			data[index] = Math.random() * 2 - 1
		}
		this.recipes = new PercussionRecipes(
			context,
			this.noise,
			(source, nodes, part, at, length, envelope) => {
				this.voice(source, nodes, part, at, 1, length, envelope)
			}
		)
		if (typeof context.createStereoPanner === "function") {
			const positions = getPercussionStereoPositions(
				this.panningPreset,
				{ snare: 0, tom: 0 },
				this.stereoEnabled
			)
			for (const [group, position] of Object.entries(positions)) {
				const panner = context.createStereoPanner()
				panner.pan.setValueAtTime(position, context.currentTime)
				panner.connect(this.input)
				this.panners.set(group, panner)
			}
		}
	}

	setVolume(volume: number): void {
		this.output.gain.setTargetAtTime(volume, this.context.currentTime, 0.01)
	}

	setCompressor(settings: Readonly<DrumCompressorSettings>): void {
		const now = this.context.currentTime
		for (const [parameter, value] of [
			[this.compressor.threshold, settings.compressorThreshold],
			[this.compressor.ratio, settings.compressorRatio],
			[this.compressor.knee, settings.compressorKnee],
			[this.compressor.attack, settings.compressorAttack],
			[this.compressor.release, settings.compressorRelease]
		] as const) {
			parameter.setTargetAtTime(value, now, 0.01)
		}
		this.makeup.gain.setTargetAtTime(10 ** (settings.compressorMakeupGain / 20), now, 0.01)
		this.dry.gain.setTargetAtTime(settings.compressorEnabled ? 0 : 1, now, 0.01)
		this.wet.gain.setTargetAtTime(settings.compressorEnabled ? 1 : 0, now, 0.01)
	}

	setPanningPreset(presetId: PercussionPanningPresetId): void {
		this.panningPreset = presetId
		this.applyPanning()
	}

	setStereoEnabled(enabled: boolean): void {
		this.stereoEnabled = Boolean(enabled)
		this.applyPanning()
	}

	setSnareReverb(amount: number): void {
		const clamped = Number.isFinite(amount) ? Math.min(1, Math.max(0, amount)) : 0
		this.snareReverbAmount = clamped
		if (clamped > 0 && !this.snareReverb) {
			this.createSnareReverbBus()
		}
		if (this.snareReverb) {
			this.snareReverb.send.gain.setTargetAtTime(clamped, this.context.currentTime, 0.01)
		}
	}

	private applyPanning(): void {
		const positions = getPercussionStereoPositions(
			this.panningPreset,
			{ snare: 0, tom: 0 },
			this.stereoEnabled
		)
		const now = this.context.currentTime
		for (const [group, panner] of this.panners) {
			panner.pan.setValueAtTime(positions[group] ?? 0, now)
		}
	}

	private createSnareReverbBus(): void {
		if (
			typeof this.context.createConvolver !== "function" ||
			typeof this.context.createDelay !== "function" ||
			typeof this.context.createBiquadFilter !== "function"
		) {
			return
		}
		const input = this.context.createGain()
		const send = this.context.createGain()
		const preDelay = this.context.createDelay(0.1)
		const convolver = this.context.createConvolver()
		const lowCut = this.context.createBiquadFilter()
		const wetLevel = this.context.createGain()
		send.gain.value = this.snareReverbAmount
		preDelay.delayTime.value = 0.012
		convolver.buffer = generateRoomImpulse(this.context, {
			length: 0.42,
			tone: 0.2,
			preDelay: 0
		})
		lowCut.type = "highpass"
		lowCut.frequency.value = 260
		if (lowCut.Q) {
			lowCut.Q.value = 0.5
		}
		wetLevel.gain.value = 0.68
		input.connect(this.input)
		input.connect(send)
		send.connect(preDelay)
		preDelay.connect(convolver)
		convolver.connect(lowCut)
		lowCut.connect(wetLevel)
		wetLevel.connect(this.input)
		this.snareReverb = {
			input,
			send,
			nodes: [input, send, preDelay, convolver, lowCut, wetLevel]
		}
		const snarePanner = this.panners.get("snare")
		if (snarePanner) {
			snarePanner.disconnect()
			snarePanner.connect(input)
		}
	}

	private destinationFor(part: string): AudioNode {
		const group = getPanGroupForPart(part)
		if (group) {
			const panner = this.panners.get(group)
			if (panner) {
				return panner
			}
		}
		return (part === "snare" || part === "snareElectric") && this.snareReverb
			? this.snareReverb.input
			: this.input
	}

	private strikeDynamics(part: string, velocity: number, at: number) {
		let tracker = this.dynamics.get(part)
		if (!tracker) {
			tracker = createPercussionDynamics()
			this.dynamics.set(part, tracker)
		}
		return tracker({ velocity }, at)
	}

	trigger(hit: Readonly<PercussionHit>): void {
		if (!Number.isFinite(hit.velocity) || hit.velocity <= 0) {
			return
		}
		const part = hit.part === "hat" ? (hit.open ? "hatOpen" : "hatClosed") : hit.part
		const note = GENERAL_MIDI_PERCUSSION_NOTES[part]
		if (note === undefined) {
			return
		}
		const at = Math.max(this.context.currentTime, hit.triggerAt)
		const velocity = Math.min(1, hit.velocity)
		const scale = Number.isFinite(hit.lengthScale) ? Math.max(0.001, hit.lengthScale!) : 1
		const pitchScale =
			hit.tuningNote === undefined ? 1 : noteNumberToFrequency(hit.tuningNote) / 42
		if (part === "hatClosed" || part === "hatPedal") {
			this.chokePart("hatOpen", at)
		}
		const kick = KICK_PRESETS[part]
		if (kick) {
			this.triggerKick(part, kick, at, velocity, scale, pitchScale)
			return
		}
		const snare = SNARE_PRESETS[part]
		if (snare) {
			this.triggerSnare(part, snare, at, velocity, scale, pitchScale)
			return
		}
		const hat = HAT_VOICE_PRESETS[part]
		if (hat) {
			this.triggerHat(part, hat, at, velocity, scale, pitchScale)
			return
		}
		if (note === 56) {
			this.triggerCowbell(part, at, velocity, scale, pitchScale)
			return
		}
		this.recipes.trigger(part, at, velocity, scale, pitchScale)
	}

	private chokePart(part: string, at: number): void {
		for (const voice of this.voices) {
			if (voice.part === part && voice.startAt <= at && voice.stopAt > at) {
				const stopAt = Math.min(voice.stopAt, at + CHOKE_RELEASE)
				const gain = voice.envelope.gain
				if (typeof gain.cancelScheduledValues === "function") {
					gain.cancelScheduledValues(at)
				}
				gain.exponentialRampToValueAtTime(FLOOR, stopAt)
				voice.source.stop(at)
				voice.stopAt = at
			}
		}
	}

	private triggerKick(
		part: string,
		preset: KickOptions,
		at: number,
		velocity: number,
		scale: number,
		pitchScale: number
	): void {
		const dynamics = this.strikeDynamics(part, velocity, at)
		const length = Math.max(0.02, preset.length * scale)
		const endAt = at + length
		const attackEndAt = at + Math.min(length, Math.max(0.0005, preset.attack * scale))
		const decayEndAt =
			attackEndAt + Math.min(endAt - attackEndAt, Math.max(0.001, preset.decay * scale))
		const releaseStartAt = Math.max(decayEndAt, endAt - Math.max(0.001, preset.release * scale))
		const pitch = resolvePercussionPitchEnvelope(
			{
				pitchDecay: preset.pitchDecay * scale,
				pitchStartRatio: preset.pitchStartRatio,
				pitchEndRatio: preset.pitchEndRatio
			},
			at,
			endAt
		)
		pitch.startRatio *= getVelocityTone(velocity, 0.3) * dynamics.pitchAttack

		// Sub oscillator (sine): core thump and fundamental pitch dive.
		const sub = this.context.createOscillator()
		sub.type = preset.subType
		schedulePercussionPitchEnvelope(
			sub.frequency,
			{
				start: preset.sineStart * pitchScale,
				apex: preset.sineApex * pitchScale,
				sustain: preset.sineSustain * pitchScale,
				end: preset.sineEnd * pitchScale
			},
			{ ...pitch, startAt: at, attack: preset.attack * scale, decay: preset.decay * scale }
		)
		const subPeak = positive(velocity * preset.subGain)
		const subSustain = positive(subPeak * preset.sustain)
		this.voice(sub, [], part, at, subPeak, length, (gain) => {
			gain.setValueAtTime(0, at)
			gain.linearRampToValueAtTime(subPeak, attackEndAt)
			gain.exponentialRampToValueAtTime(subSustain, decayEndAt)
			gain.setValueAtTime(subSustain, releaseStartAt)
			gain.exponentialRampToValueAtTime(FLOOR, endAt)
		})

		// Body oscillator (triangle): shorter upper-harmonic punch.
		const bodyLength = Math.max(
			0.015,
			Math.min(length, length * preset.bodyLengthRatio * dynamics.bodyDecay)
		)
		const bodyEndAt = at + bodyLength
		const bodyAttackEndAt = Math.min(bodyEndAt, attackEndAt)
		const bodyDecayEndAt = Math.min(
			bodyEndAt,
			bodyAttackEndAt + Math.max(0.001, (bodyEndAt - bodyAttackEndAt) * 0.35)
		)
		const bodyPeak = positive(
			velocity * preset.bodyGain * getVelocityTone(velocity) * dynamics.attackGain
		)
		const bodySustain = positive(
			velocity * preset.sustain * preset.bodyGain * preset.bodySustain * dynamics.bodyGain
		)
		const body = this.context.createOscillator()
		body.type = preset.bodyType
		schedulePercussionPitchEnvelope(
			body.frequency,
			{
				start: preset.triStart * pitchScale,
				end: preset.triEnd * pitchScale
			},
			{ ...pitch, startAt: at, endAt: Math.min(pitch.endAt, bodyEndAt) }
		)
		this.voice(body, [], part, at, bodyPeak, bodyLength, (gain) => {
			gain.setValueAtTime(FLOOR, at)
			gain.exponentialRampToValueAtTime(bodyPeak, bodyAttackEndAt)
			gain.exponentialRampToValueAtTime(bodySustain, bodyDecayEndAt)
			gain.exponentialRampToValueAtTime(FLOOR, bodyEndAt)
		})
	}

	private triggerSnare(
		part: string,
		preset: SnareOptions,
		at: number,
		velocity: number,
		scale: number,
		pitchScale: number
	): void {
		const dynamics = this.strikeDynamics(part, velocity, at)
		const brightness = getVelocityTone(velocity) * dynamics.brightness
		const nyquist = this.context.sampleRate * 0.45
		const safeHz = (hz: number) => Math.min(nyquist, Math.max(20, hz))
		const attack = Math.min(0.001, Math.max(0.0004, preset.attack * 0.35))
		const wireLength = Math.max(0.02, preset.length * scale * dynamics.wireDecay)
		const endAt = at + wireLength
		const trim = preset.outputGain

		const saturate = (nodes: AudioNode[]): AudioNode[] => {
			if (preset.crunchMix <= 0 || typeof this.context.createWaveShaper !== "function") {
				return nodes
			}
			this.saturationCurve ??= createSnareSaturationCurve()
			const drive = this.context.createGain()
			drive.gain.setValueAtTime(Math.max(1, preset.drive), at)
			const shaper = this.context.createWaveShaper()
			shaper.curve = this.saturationCurve
			shaper.oversample = "2x"
			const tone = this.context.createBiquadFilter()
			tone.type = "lowpass"
			tone.frequency.setValueAtTime(safeHz(preset.crunchTone), at)
			const wet = this.context.createGain()
			wet.gain.setValueAtTime(preset.crunchMix, at)
			const dry = this.context.createGain()
			dry.gain.setValueAtTime(1 - preset.crunchMix, at)
			const sum = this.context.createGain()
			const last = nodes.at(-1)!
			last.connect(dry)
			dry.connect(sum)
			last.connect(drive)
			drive.connect(shaper)
			shaper.connect(tone)
			tone.connect(wet)
			wet.connect(sum)
			return [...nodes, drive, shaper, tone, wet, dry, sum]
		}

		// 1. Snare wires: bandpass -> highpass swept noise.
		const wireSource = this.context.createBufferSource()
		wireSource.buffer = this.noise
		const bandpass = this.context.createBiquadFilter()
		bandpass.type = "bandpass"
		const bpStart = safeHz(preset.bandpassStart * brightness * pitchScale)
		const bpEnd = safeHz(preset.bandpassEnd * brightness * pitchScale)
		const geometricMean = Math.sqrt(bpStart * bpEnd)
		if (bandpass.Q) {
			bandpass.Q.setValueAtTime(
				geometricMean / Math.max(1, Math.abs(preset.bandpassEnd - preset.bandpassStart)),
				at
			)
		}
		bandpass.frequency.setValueAtTime(bpStart, at)
		bandpass.frequency.exponentialRampToValueAtTime(
			safeHz(geometricMean),
			Math.min(endAt, at + preset.attack * scale)
		)
		bandpass.frequency.linearRampToValueAtTime(bpEnd, endAt)
		const highpass = this.context.createBiquadFilter()
		highpass.type = "highpass"
		highpass.frequency.setValueAtTime(
			safeHz(preset.highpassStart * brightness * pitchScale),
			at
		)
		highpass.frequency.linearRampToValueAtTime(
			safeHz(preset.highpassEnd * brightness * pitchScale),
			endAt
		)
		wireSource.connect(bandpass)
		bandpass.connect(highpass)
		const wireNodes = saturate([bandpass, highpass])
		const wirePeak = positive(velocity * preset.noiseLevel * dynamics.wireGain * trim)
		this.voice(wireSource, wireNodes, part, at, wirePeak, wireLength, (gain) => {
			gain.setValueAtTime(FLOOR, at)
			gain.linearRampToValueAtTime(wirePeak, Math.min(endAt, at + attack))
			gain.exponentialRampToValueAtTime(FLOOR, endAt)
		})

		// 2. Crack transient: short bandpass noise burst scaled by velocity tone squared.
		const crackLength = Math.max(0.015, preset.crackLength * scale * dynamics.attackDecay)
		const crackEndAt = at + crackLength
		const crackSource = this.context.createBufferSource()
		crackSource.buffer = this.noise
		const crackFilter = this.context.createBiquadFilter()
		crackFilter.type = "bandpass"
		if (crackFilter.Q) {
			crackFilter.Q.setValueAtTime(preset.crackQ, at)
		}
		crackFilter.frequency.setValueAtTime(
			safeHz(preset.crackFrequency * brightness * pitchScale),
			at
		)
		crackFilter.frequency.exponentialRampToValueAtTime(
			safeHz(preset.crackEnd * brightness * pitchScale),
			crackEndAt
		)
		crackSource.connect(crackFilter)
		const crackPeak = positive(
			velocity *
				preset.crackLevel *
				getVelocityTone(velocity) ** 2 *
				dynamics.attackGain *
				trim
		)
		this.voice(crackSource, [crackFilter], part, at, crackPeak, crackLength, (gain) => {
			gain.setValueAtTime(FLOOR, at)
			gain.linearRampToValueAtTime(crackPeak, Math.min(crackEndAt, at + attack))
			gain.exponentialRampToValueAtTime(FLOOR, crackEndAt)
		})

		// 3. Drum body oscillator (triangle) with velocity-tightened pitch response.
		const pitchResponse = 0.94 + Math.min(1.25, velocity) * 0.1
		const bodyLength = Math.max(0.02, preset.bodyLength * scale * dynamics.bodyDecay)
		const bodyEndAt = at + bodyLength
		const bodyOsc = this.context.createOscillator()
		bodyOsc.type = preset.type
		bodyOsc.frequency.setValueAtTime(
			safeHz(preset.triStart * pitchResponse * dynamics.pitchAttack * pitchScale),
			at
		)
		bodyOsc.frequency.exponentialRampToValueAtTime(
			safeHz(preset.triEnd * pitchResponse * pitchScale),
			Math.min(bodyEndAt, at + preset.bodyPitchDecay * scale)
		)
		const bodyPeak = positive(velocity * preset.bodyLevel * dynamics.bodyGain * trim)
		this.voice(bodyOsc, [], part, at, bodyPeak, bodyLength, (gain) => {
			gain.setValueAtTime(FLOOR, at)
			gain.linearRampToValueAtTime(bodyPeak, Math.min(bodyEndAt, at + attack))
			gain.exponentialRampToValueAtTime(FLOOR, bodyEndAt)
		})

		// 4. Shell overtone oscillator (sine) for acoustic snare ring.
		const shellLength = Math.max(0.02, preset.shellLength * scale * dynamics.ringDecay)
		const shellEndAt = at + shellLength
		const shellOsc = this.context.createOscillator()
		shellOsc.type = preset.shellType
		shellOsc.frequency.setValueAtTime(
			safeHz(
				preset.triStart *
					preset.shellRatio *
					pitchResponse *
					dynamics.pitchAttack *
					pitchScale
			),
			at
		)
		shellOsc.frequency.exponentialRampToValueAtTime(
			safeHz(preset.triEnd * preset.shellRatio * pitchResponse * pitchScale),
			shellEndAt
		)
		const shellPeak = positive(velocity * preset.shellLevel * dynamics.ringGain * trim)
		this.voice(shellOsc, [], part, at, shellPeak, shellLength, (gain) => {
			gain.setValueAtTime(FLOOR, at)
			gain.linearRampToValueAtTime(shellPeak, Math.min(shellEndAt, at + attack))
			gain.exponentialRampToValueAtTime(FLOOR, shellEndAt)
		})
	}

	private triggerHat(
		part: string,
		preset: HatVoiceOptions,
		at: number,
		velocity: number,
		scale: number,
		pitchScale: number
	): void {
		const brightness = getVelocityTone(velocity)
		const nyquist = this.context.sampleRate * 0.45
		const safeHz = (hz: number) => Math.min(nyquist, Math.max(20, hz * brightness))
		const duration = Math.max(0.015, preset.length * scale)
		const endAt = at + duration
		const attackAt = Math.min(endAt, at + Math.max(0.0005, preset.attack * scale))
		const decayAt = Math.min(endAt, attackAt + Math.max(0.001, preset.decay * scale))
		const releaseAt = Math.max(decayAt, endAt - Math.max(0.001, preset.release * scale))
		const peak = positive(velocity * preset.metallicGain)
		const sustain = positive(peak * preset.sustain)

		for (const ratio of preset.ratios) {
			const source = this.context.createOscillator()
			source.type = preset.type
			source.frequency.setValueAtTime(preset.fundamental * ratio * pitchScale, at)
			const bandpass = this.context.createBiquadFilter()
			bandpass.type = "bandpass"
			bandpass.frequency.value = safeHz(preset.bandpass)
			if (bandpass.Q) {
				bandpass.Q.value = preset.bandpassQ
			}
			const highpass = this.context.createBiquadFilter()
			highpass.type = "highpass"
			highpass.frequency.value = safeHz(preset.highpass)
			const lowpass = this.context.createBiquadFilter()
			lowpass.type = "lowpass"
			lowpass.frequency.setValueAtTime(safeHz(preset.lowpass), at)
			if (lowpass.Q) {
				lowpass.Q.value = 0.45
			}
			if (preset.lowpassEnd) {
				lowpass.frequency.exponentialRampToValueAtTime(safeHz(preset.lowpassEnd), endAt)
			}
			source.connect(bandpass)
			bandpass.connect(highpass)
			highpass.connect(lowpass)
			this.voice(source, [bandpass, highpass, lowpass], part, at, peak, duration, (gain) => {
				gain.setValueAtTime(FLOOR, at)
				gain.exponentialRampToValueAtTime(peak, attackAt)
				gain.linearRampToValueAtTime(sustain, decayAt)
				gain.linearRampToValueAtTime(sustain, releaseAt)
				gain.linearRampToValueAtTime(FLOOR, endAt)
			})
		}
	}

	private triggerCowbell(
		part: string,
		at: number,
		velocity: number,
		scale: number,
		pitchScale: number
	): void {
		const duration = Math.max(0.02, 0.4 * scale)
		const nyquist = this.context.sampleRate * 0.45
		for (const frequency of [800 * pitchScale, 540 * pitchScale]) {
			const source = this.context.createOscillator()
			source.type = "square"
			source.frequency.setValueAtTime(frequency, at)
			const bandpass = this.context.createBiquadFilter()
			bandpass.type = "bandpass"
			bandpass.frequency.setValueAtTime(Math.min(1000, nyquist), at)
			bandpass.frequency.exponentialRampToValueAtTime(
				Math.min(680, nyquist),
				at + Math.min(duration, 0.2 * scale)
			)
			source.connect(bandpass)
			this.voice(source, [bandpass], part, at, velocity * 0.2, duration)
		}
	}

	private voice(
		source: AudioScheduledSourceNode,
		nodes: AudioNode[],
		part: string,
		at: number,
		velocity: number,
		length: number,
		scheduleEnvelope?: EnvelopeScheduler
	): void {
		const duration = Math.max(0.015, length)
		const envelope = this.context.createGain()
		if (scheduleEnvelope) {
			scheduleEnvelope(envelope.gain)
		} else {
			envelope.gain.setValueAtTime(0, at)
			envelope.gain.linearRampToValueAtTime(velocity, at + 0.002)
			envelope.gain.exponentialRampToValueAtTime(FLOOR, at + duration)
		}
		;(nodes.at(-1) ?? source).connect(envelope)
		envelope.connect(this.destinationFor(part))
		const voice: PercussionVoice = {
			source,
			envelope,
			nodes: [...nodes, envelope],
			part,
			startAt: at,
			stopAt: at + duration + 0.01
		}
		this.voices.add(voice)
		source.onended = () => {
			this.voices.delete(voice)
			source.disconnect()
			for (const node of voice.nodes) {
				node.disconnect()
			}
		}
		source.start(at)
		source.stop(at + duration + 0.01)
	}

	allNotesOff(): void {
		this.recipes.reset()
		for (const tracker of this.dynamics.values()) {
			tracker.reset()
		}
		for (const voice of this.voices) {
			voice.source.stop()
			voice.source.disconnect()
			for (const node of voice.nodes) {
				node.disconnect()
			}
		}
		this.voices.clear()
	}

	destroy(): void {
		this.allNotesOff()
		for (const panner of this.panners.values()) {
			panner.disconnect()
		}
		this.panners.clear()
		if (this.snareReverb) {
			for (const node of this.snareReverb.nodes) {
				node.disconnect()
			}
			this.snareReverb = undefined
		}
		this.output.disconnect()
		this.input.disconnect()
		this.compressor.disconnect()
		this.makeup.disconnect()
		this.dry.disconnect()
		this.wet.disconnect()
	}
}
// Port of the PhotoSYNTH FM engine (fm-engine.js) and its AudioWorklet processor.
// Everything the worklet needs lives inside this one function, so the output can ship it as
// source text through loadCaptureWorklet without any bundler-specific worker import.
export default function registerFMProcessor(config) {
	// DX7 algorithm topology, operator numbers 1..6. Each row lists the inputs
	// to operators 1..6; a backward edge is the algorithm's delayed feedback path.
	const FM_ALGORITHMS = [
		["2", "", "4", "5", "6", "6"],
		["2", "2", "4", "5", "6", ""],
		["2", "3", "", "5", "6", "6"],
		["2", "3", "", "5", "6", "4"],
		["2", "", "4", "", "6", "6"],
		["2", "", "4", "", "6", "5"],
		["2", "", "45", "", "6", "6"],
		["2", "", "45", "4", "6", ""],
		["2", "2", "45", "", "6", ""],
		["2", "3", "3", "56", "", ""],
		["2", "3", "", "56", "", "6"],
		["2", "2", "456", "", "", ""],
		["2", "", "456", "", "", "6"],
		["2", "", "4", "56", "", "6"],
		["2", "2", "4", "56", "", ""],
		["235", "", "4", "", "6", "6"],
		["235", "2", "4", "", "6", ""],
		["234", "", "3", "5", "6", ""],
		["2", "3", "", "6", "6", "6"],
		["3", "3", "3", "56", "", ""],
		["3", "3", "3", "6", "6", ""],
		["2", "", "6", "6", "6", "6"],
		["", "3", "", "6", "6", "6"],
		["", "", "6", "6", "6", "6"],
		["", "", "", "6", "6", "6"],
		["", "3", "", "56", "", "6"],
		["", "3", "3", "56", "", ""],
		["2", "", "4", "5", "5", ""],
		["", "", "4", "", "6", "6"],
		["", "", "4", "5", "5", ""],
		["", "", "", "", "6", "6"],
		["", "", "", "", "", "6"]
	].map((inputs) => {
		const matrix = inputs.map((row) => [...row].map((value) => Number(value) - 1))
		const modulators = new Set(
			matrix.flatMap((row, target) => row.filter((source) => source > target))
		)
		return { matrix, carriers: [0, 1, 2, 3, 4, 5].filter((op) => !modulators.has(op)) }
	})

	const TAU = Math.PI * 2
	const amplitude = (level) => (level <= 0 ? 0 : 2 ** ((level - 99) / 8))
	/** Samples between updates of pitch, modulation depth and DX7 envelope slopes. */
	const CONTROL_FRAMES = 16
	/** Stolen and retriggered voices fade over this many samples instead of clicking. */
	const STEAL_FRAMES = 128
	/** Peak phase deviation in radians of an operator at full level. */
	const GM_INDEX = 12
	const DX7_INDEX = TAU * 2

	// DX7 tables and envelope arithmetic follow Google's Apache-2.0 msfa engine:
	// https://github.com/google/music-synthesizer-for-android
	// Levels are in the DX7's log domain, where one unit doubles the amplitude.
	const LOW_LEVELS = [0, 5, 9, 13, 17, 20, 23, 25, 27, 29, 31, 33, 35, 37, 39, 41, 42, 43, 45, 46]
	const VELOCITIES = [
		0, 70, 86, 97, 106, 114, 121, 126, 132, 138, 142, 148, 152, 156, 160, 163, 166, 170, 173,
		174, 178, 181, 184, 186, 189, 190, 194, 196, 198, 200, 202, 205, 206, 209, 211, 214, 216,
		218, 220, 222, 224, 225, 227, 229, 230, 232, 233, 235, 237, 238, 240, 241, 242, 243, 244,
		246, 246, 248, 249, 250, 251, 252, 253, 254
	]
	const EXPONENTIAL_SCALING = [
		0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 14, 16, 19, 23, 27, 33, 39, 47, 56, 66, 80, 94, 110, 126,
		142, 158, 174, 190, 206, 222, 238, 250
	]
	const LOW_PITCHES = [
		-128, -116, -104, -95, -85, -76, -68, -61, -56, -52, -49, -46, -43, -41, -39, -37, -35, -33
	]
	const HIGH_PITCHES = [35, 38, 40, 43, 46, 49, 53, 58, 65, 73, 82, 92, 103, 115, 127]
	const PITCH_RATES = [
		1, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13, 14, 14, 15,
		16, 16, 17, 18, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 30, 31, 33, 34, 36, 37, 38, 39,
		41, 42, 44, 46, 47, 49, 51, 53, 54, 56, 58, 60, 62, 64, 66, 68, 70, 72, 74, 76, 79, 82, 85,
		88, 91, 94, 98, 102, 106, 110, 115, 120, 125, 130, 135, 141, 147, 153, 159, 165, 171, 178,
		185, 193, 202, 211, 232, 243, 254, 255
	]
	const PITCH_SENSITIVITIES = [0, 10, 20, 33, 55, 92, 153, 255]
	const AMP_SENSITIVITIES = [0, 0.2588, 0.4274, 1]

	const outputLevel = (level) => (level < 20 ? LOW_LEVELS[level] : level + 28)
	const semitonesOfPitchLevel = (level) =>
		(level < 18 ? LOW_PITCHES[level] : level > 84 ? HIGH_PITCHES[level - 85] : level - 50) *
		0.375
	const lfoHertz = (speed) => {
		if (speed < 64) {
			return Math.max(0.0625, speed * 0.16)
		}
		const above = speed - 64
		return 11.25 + above * 0.85 + above * above * 0.0068
	}
	/** Keyboard level scaling of one DX7 operator, in output level steps. */
	const levelScaling = (op, note) => {
		const offset = note - op.breakpoint - 17
		const right = offset >= 0
		const group = Math.trunc((Math.abs(offset) + 1) / 3)
		const depth = right ? op.rightDepth : op.leftDepth
		const curve = right ? op.rightCurve : op.leftCurve
		const scale =
			curve === 0 || curve === 3
				? (group * depth * 329) >> 12
				: (EXPONENTIAL_SCALING[Math.min(group, 32)] * depth * 329) >> 15
		return curve < 2 ? -scale : scale
	}
	/** Level of one DX7 operator after key scaling and velocity, 32 steps per output level. */
	const operatorLevel = (op, note, velocity) => {
		const level = Math.min(127, outputLevel(op.output) + levelScaling(op, note))
		const touch = VELOCITIES[Math.min(63, Math.round(velocity * 127) >> 1)] - 239
		return Math.max(0, level * 32 + (((op.velocitySensitivity * touch + 7) >> 3) << 4))
	}

	// Four rates and levels. Decays fall at a constant dB rate and attacks rise quickly
	// from a raised floor, slowing as they near full level.
	class DX7Envelope {
		constructor(op, note, velocity, sampleRate, tone) {
			const level = operatorLevel(op, note, velocity)
			const rateScale =
				(op.rateScaling * Math.min(31, Math.max(0, Math.trunc(note / 3) - 7))) >> 3
			this.sampleRate = sampleRate
			this.tone = tone
			this.slopes = op.rates.map((rate) => {
				const steps = Math.min(63, ((rate * 41) >> 6) + rateScale)
				return (
					(((4 + (steps & 3)) * 2 ** (2 + (steps >> 2))) / 2 ** 24) * (44100 / sampleRate)
				)
			})
			this.levels = op.levels.map((value) =>
				op.output === 0
					? 0
					: Math.max(0, ((outputLevel(value) >> 1) * 64 + level - 4256) / 256)
			)
			this.peak = Math.max(...this.levels.map((value) => this.gain(value)))
			this.level = this.levels[3]
			this.value = this.gain(this.level)
			this.enter(0)
		}
		gain(level) {
			return level <= 0.07 ? 0 : 2 ** (level - 15)
		}
		enter(stage) {
			this.stage = stage
			this.holding = false
			this.target = this.levels[stage]
			this.rising = this.target > this.level
			this.slope =
				this.slopes[stage] /
				(stage === 3 ? this.tone.release : stage === 0 ? this.tone.attack : 1)
			let frames = 0
			if (this.rising) {
				this.level = Math.min(this.target, Math.max(this.level, 6.7))
				for (let level = this.level; level < this.target;) {
					const next = Math.min(this.target, Math.floor(level) + 1)
					frames += (next - level) / ((17 - Math.floor(level)) * this.slope)
					level = next
				}
			} else if (this.target === this.level && stage < 3 && this.level > 0.07) {
				// On a DX7, equal adjacent levels hold for a duration set by the stage rate.
				frames = Math.min(10 * this.sampleRate, 1 / this.slope)
			} else {
				frames = (this.level - this.target) / this.slope
			}
			if (stage === 3) {
				frames = Math.min(frames, 20 * this.sampleRate)
			}
			this.left = Math.ceil(frames)
			this.counter = 0
			this.step = 0
		}
		release() {
			if (this.stage < 3) {
				this.enter(3)
			}
		}
		get remaining() {
			return this.holding ? 0 : this.left + this.counter
		}
		next() {
			if (this.holding) {
				return this.value
			}
			if (this.counter === 0) {
				while (this.left === 0) {
					if (this.stage >= 2) {
						this.value = this.gain(this.level)
						this.holding = true
						return this.value
					}
					this.enter(this.stage + 1)
				}
				const frames = Math.min(CONTROL_FRAMES, this.left)
				this.left -= frames
				if (this.left === 0) {
					this.level = this.target
				} else if (this.rising) {
					this.level = Math.min(
						this.target,
						this.level + frames * this.slope * (17 - Math.floor(this.level))
					)
				} else {
					this.level = Math.max(this.target, this.level - frames * this.slope)
				}
				this.counter = frames
				this.step = (this.gain(this.level) - this.value) / frames
			}
			this.counter--
			this.value += this.step
			return this.value
		}
	}

	/** Pitch envelope in semitones, advanced once per control period. */
	class DX7PitchEnvelope {
		constructor(patch, sampleRate) {
			this.levels = patch.pitchLevels.map(semitonesOfPitchLevel)
			this.steps = patch.pitchRates.map(
				(rate) => ((PITCH_RATES[rate] / 21.3) * 12 * CONTROL_FRAMES) / sampleRate
			)
			this.value = this.levels[3]
			this.stage = 0
		}
		release() {
			this.stage = 3
		}
		next() {
			const target = this.levels[this.stage]
			const step = this.steps[this.stage]
			this.value =
				this.value < target
					? Math.min(target, this.value + step)
					: Math.max(target, this.value - step)
			if (this.value === target && this.stage < 2) {
				this.stage++
			}
			return this.value
		}
	}

	// Time-based envelopes are used only by the original GM bank. Imported DX7
	// operators continue through the rate/level envelope above.
	class GMEnvelope {
		constructor(settings, sampleRate, tone) {
			this.settings = settings
			this.tone = tone
			this.sampleRate = sampleRate
			this.value = 0
			this.stage = 0
			this.start(settings.attack * tone.attack, 1)
		}
		start(seconds, target) {
			this.target = target
			this.remaining = Math.max(1, Math.round(seconds * this.sampleRate))
			this.step = (target - this.value) / this.remaining
			this.multiplier = Math.exp(
				Math.log(Math.max(0.00001, target) / Math.max(0.00001, this.value)) / this.remaining
			)
		}
		release() {
			if (this.stage === 3) {
				return
			}
			this.stage = 3
			this.start(this.settings.release * this.tone.release, 0)
		}
		next() {
			if (this.remaining > 0) {
				this.value =
					this.stage === 0 ? this.value + this.step : this.value * this.multiplier
				if (--this.remaining === 0) {
					this.value = this.target
					if (this.stage === 0) {
						this.stage = 1
						this.start(this.settings.decay, this.settings.sustain)
					}
				}
			}
			return this.value
		}
	}

	/** Stereo position of each carrier: a centred body with the rest spread around it. */
	const carrierPans = (count) =>
		Array.from({ length: count }, (_, index) => {
			if (count === 1) {
				return 0
			}
			const place = count % 2 ? index : index + 1
			return ((place % 2 ? -1 : 1) * Math.ceil(place / 2)) / Math.floor(count / 2)
		})

	class FMVoice {
		constructor(
			patch,
			note,
			velocity,
			sampleRate,
			time,
			tone,
			part,
			glideFrom = 0,
			glideTime = 0
		) {
			this.patch = patch
			this.velocity = velocity
			this.sampleRate = sampleRate
			this.tone = tone
			this.part = part
			this.left = 0
			this.right = 0
			this.age = 0
			this.pitch = 1
			this.fade = 0
			this.pressure = 0
			this.glideOffset = glideTime > 0 ? glideFrom : 0
			this.glideDecay =
				glideTime > 0 ? Math.exp(-CONTROL_FRAMES / (glideTime * sampleRate * 0.35)) : 0
			this.released = false
			this.dx7 = !patch.operators[0].envelope
			this.algorithm = FM_ALGORITHMS[patch.algorithm]
			this.pans = carrierPans(this.algorithm.carriers.length)
			// DX7 feedback shift (9 - fb) with 2-sample averaging peaks at pi radians at fb=7.
			this.feedback = patch.feedback ? 2 ** (patch.feedback - 7) * Math.PI : 0
			this.feedbackScale = 1
			this.envTone = {
				get attack() {
					return tone.attack * part.attack
				},
				get release() {
					return tone.release * part.release
				}
			}
			const fundamental = 440 * 2 ** ((note + patch.transpose - 69) / 12)
			if (patch.noise) {
				this.noiseEnvelope = new GMEnvelope(patch.noise.envelope, sampleRate, this.envTone)
				this.noiseLow = 0
				this.noiseHigh = 0
				this.noiseLowAlpha =
					1 - Math.exp((-TAU * Math.min(sampleRate * 0.45, patch.noise.low)) / sampleRate)
				this.noiseHighAlpha =
					1 -
					Math.exp((-TAU * Math.min(sampleRate * 0.45, patch.noise.high)) / sampleRate)
				this.noiseSeed = 1234567 + note * 7919
			}
			let lfoFrequency
			if (this.dx7) {
				this.pitchEnvelope = new DX7PitchEnvelope(patch, sampleRate)
				lfoFrequency = lfoHertz(patch.lfoSpeed)
				const rest = 99 - patch.lfoDelay
				const rate = (16 + (rest & 15)) << (1 + (rest >> 4))
				this.lfoDelay = patch.lfoDelay ? 85.25 / rate : 0
				this.lfoFade = patch.lfoDelay ? 85.25 / Math.max(128, rate & 0xff80) : 0
				this.pitchDepth =
					((patch.pitchDepth / 99) * PITCH_SENSITIVITIES[patch.pitchSensitivity] * 12) /
					255
			} else {
				lfoFrequency = 0.0625 * 2 ** (patch.lfoSpeed / 10)
				this.lfoDelay = (patch.lfoDelay / 99) * 3
				this.lfoFade = 0.5
				this.pitchDepth = (((patch.pitchDepth / 99) * patch.pitchSensitivity) / 7) * 12
			}
			this.lfoFrequency = lfoFrequency
			this.lfoStep = lfoFrequency / sampleRate
			this.lfoPhase = patch.lfoSync ? 0 : (time * lfoFrequency) % 1
			this.randomLFO = Math.random() * 2 - 1
			this.ops = patch.operators.map((op) =>
				this.dx7
					? this.dx7Operator(op, note, fundamental, time)
					: this.gmOperator(op, note, fundamental, time)
			)
			this.limitBandwidth()
			this.control(true)
		}
		gmOperator(op, note, fundamental, time) {
			const distance = note - (op.breakpoint + 21)
			const curve = distance < 0 ? op.leftCurve : op.rightCurve
			const depth = distance < 0 ? op.leftDepth : op.rightDepth
			const spread = Math.abs(distance) / 36
			const scaling =
				depth *
				(curve === 1 || curve === 2 ? spread * spread : spread) *
				(curve < 2 ? -1 : 1)
			const ratio = op.formant ? Math.max(1, Math.round(op.formant / fundamental)) : op.ratio
			const frequency = (op.fixedHz ?? fundamental * ratio) * 2 ** ((op.detune * 3) / 1200)
			const level =
				op.gain *
				amplitude(Math.min(99, op.output + scaling)) *
				(1 + ((this.velocity - 1) * op.velocitySensitivity) / 7)
			return {
				frequency,
				phase: this.patch.sync ? 0 : (time * frequency) % 1,
				value: 0,
				previous: 0,
				level,
				ampSensitivity: op.ampSensitivity / 3,
				index: level * GM_INDEX,
				radians: GM_INDEX,
				envelope: new GMEnvelope(op.envelope, this.sampleRate, this.envTone)
			}
		}
		dx7Operator(op, note, fundamental, time) {
			const base = op.fixed
				? 10 ** ((op.coarse % 4) + op.fine / 100)
				: fundamental * (op.coarse || 0.5) * (1 + op.fine / 100)
			// Detune narrows from about 2 cents a step in the bass to under 1 in the treble
			const pitch = Math.max(1, Math.log2(base))
			const detune = op.fixed
				? op.detune * 0.0008
				: (0.0209 / 7) * Math.exp(-0.396 * pitch) * pitch * op.detune
			const frequency = base * 2 ** detune
			const envelope = new DX7Envelope(op, note, this.velocity, this.sampleRate, this.envTone)
			return {
				frequency,
				phase: this.patch.sync ? 0 : (time * frequency) % 1,
				value: 0,
				previous: 0,
				level: 1,
				ampSensitivity: AMP_SENSITIVITIES[op.ampSensitivity],
				index: envelope.peak * DX7_INDEX,
				radians: DX7_INDEX,
				envelope
			}
		}
		/**
		 * Carson's rule puts the last strong sideband at carrier + (index + 1) x modulator.
		 * Caps each modulator's index there, so high notes darken instead of aliasing.
		 */
		limitBandwidth() {
			const nyquist = this.sampleRate / 2
			this.feedbackScale = 1
			for (const op of this.ops) {
				op.limit = Infinity
				if (op.frequency >= nyquist) {
					op.level = 0
				}
			}
			this.algorithm.matrix.forEach((sources, target) => {
				for (const source of sources) {
					const op = this.ops[source]
					if (source > target && op.index > 0) {
						const highest = (nyquist - this.ops[target].frequency) / op.frequency - 1
						op.limit = Math.min(op.limit, Math.max(0, highest) / op.index)
					} else if (source <= target && this.feedback > 0) {
						const ratio = op.frequency / nyquist
						if (ratio > 0.15) {
							this.feedbackScale = Math.min(
								this.feedbackScale,
								Math.max(0, 1 - (ratio - 0.15) / 0.35)
							)
						}
					}
				}
			})
		}
		/** Updates everything that moves slowly enough not to need every sample. */
		control(first = false) {
			const p = this.patch
			const seconds = this.age / this.sampleRate
			const sinceDelay = seconds - this.lfoDelay
			this.lfoGain =
				sinceDelay < 0 ? 0 : this.lfoFade ? Math.min(1, sinceDelay / this.lfoFade) : 1
			const lfo = this.lfoValue()
			const vibratoWave = this.lfoFrequency >= 0.5 ? lfo : Math.sin(TAU * 5.5 * seconds)
			const pressure = Math.max(this.part.pressure, this.pressure)
			let semitones = this.part.bend + lfo * this.lfoGain * this.pitchDepth
			if (this.glideOffset) {
				if (!first) {
					this.glideOffset *= this.glideDecay
					if (Math.abs(this.glideOffset) < 0.001) {
						this.glideOffset = 0
					}
				}
				semitones += this.glideOffset
			}
			if (this.part.mod) {
				semitones += this.part.mod * 0.5 * vibratoWave
			}
			if (pressure) {
				semitones += pressure * 0.25 * vibratoWave
			}
			if (this.pitchEnvelope) {
				semitones += this.pitchEnvelope.next()
			}
			if (p.pitchSweep) {
				const { start, end, seconds: length } = p.pitchSweep
				semitones += end + (start - end) * Math.exp((-6 * seconds) / length)
			}
			this.pitch = 2 ** (semitones / 12) / this.sampleRate
			const brightness = this.tone.brightness * this.part.brightness * (1 + pressure * 0.45)
			for (const op of this.ops) {
				const depth = op.radians * Math.min(brightness, op.limit)
				op.depth = first ? depth : op.depth + (depth - op.depth) * 0.1
			}
		}
		release() {
			if (this.released) {
				return
			}
			this.released = true
			this.pitchEnvelope?.release()
			this.ops.forEach((op) => op.envelope.release())
			this.noiseEnvelope?.release()
		}
		/** Samples until every sounding part of a released voice is done. */
		get remaining() {
			let remaining = this.noiseEnvelope?.remaining ?? 0
			for (const i of this.algorithm.carriers) {
				remaining = Math.max(remaining, this.ops[i].envelope.remaining)
			}
			return remaining
		}
		lfoValue() {
			const phase = this.lfoPhase
			switch (this.patch.lfoWave) {
				case 0:
					return 1 - 4 * Math.abs(phase - 0.5)
				case 1:
					return 1 - 2 * phase
				case 2:
					return 2 * phase - 1
				case 3:
					return phase < 0.5 ? 1 : -1
				case 5:
					return this.randomLFO
				default:
					return Math.sin(TAU * phase)
			}
		}
		/** Renders one sample into `left` and `right`; returns false once the voice is over. */
		next() {
			const p = this.patch
			if (this.age && this.age % CONTROL_FRAMES === 0) {
				this.control()
			}
			const ampLFO =
				p.ampDepth || this.part.mod
					? (this.lfoValue() + 1) *
						0.5 *
						Math.min(1, this.lfoGain * (p.ampDepth / 99) + this.part.mod * 0.35)
					: 0
			this.lfoPhase += this.lfoStep
			if (this.lfoPhase >= 1) {
				this.lfoPhase %= 1
				this.randomLFO = Math.random() * 2 - 1
			}
			const { ops } = this
			const { carriers, matrix } = this.algorithm
			const fbGain = this.feedback * this.feedbackScale
			for (let i = 5; i >= 0; i--) {
				const op = ops[i]
				let modulation = 0
				const sources = matrix[i]
				for (let j = 0; j < sources.length; j++) {
					const source = sources[j]
					const input = ops[source]
					modulation +=
						source <= i
							? (input.value + input.previous) * 0.5 * fbGain
							: input.value * input.depth
				}
				op.previous = op.value
				op.value =
					Math.sin(TAU * op.phase + modulation) *
					op.envelope.next() *
					op.level *
					(1 - ampLFO * op.ampSensitivity)
				op.phase += op.frequency * this.pitch
				op.phase -= Math.floor(op.phase)
			}
			this.age++
			let middle = 0
			let side = 0
			for (let i = 0; i < carriers.length; i++) {
				const value = ops[carriers[i]].value
				middle += value
				side += value * this.pans[i]
			}
			middle /= carriers.length
			side *= (this.tone.width * 0.6) / carriers.length
			if (this.noiseEnvelope) {
				this.noiseSeed = (Math.imul(this.noiseSeed, 1664525) + 1013904223) | 0
				const white = this.noiseSeed / 2147483648
				this.noiseLow += this.noiseLowAlpha * (white - this.noiseLow)
				this.noiseHigh += this.noiseHighAlpha * (white - this.noiseLow - this.noiseHigh)
				middle += this.noiseHigh * p.noise.gain * this.velocity * this.noiseEnvelope.next()
			}
			if (p.tremolo) {
				const phase = (this.age / this.sampleRate) * p.tremolo.rate
				const wave = p.tremolo.square
					? phase % 1 < 0.5
						? 0
						: 1
					: (1 - Math.cos(TAU * phase)) * 0.5
				const gain = 1 - wave * p.tremolo.depth
				middle *= gain
				side *= gain
			}
			let left = middle + side
			let right = middle - side
			if (p.drive) {
				const drive = 1 + p.drive
				const scale = 1 / Math.tanh(drive)
				left = Math.tanh(left * drive) * scale
				right = side ? Math.tanh(right * drive) * scale : left
			}
			let gain = 0.25 * (p.gain ?? 1) * (p.levelTrim ?? 1)
			let alive = true
			if (this.released) {
				// Fade even patches with a non-zero final envelope level to silence on release.
				const { remaining } = this
				gain *= Math.min(1, remaining / 128)
				alive = remaining > 0
			}
			if (this.fade) {
				gain *= --this.fade / STEAL_FRAMES
				alive &&= this.fade > 0
			}
			this.left = left * gain
			this.right = right * gain
			return alive
		}
	}

	class FMProcessor extends AudioWorkletProcessor {
		constructor(options) {
			super()
			this.polyphony = options?.processorOptions?.polyphony ?? 16
			// Shared by every voice, so changes reach notes that are already sounding.
			this.tone = {
				brightness: 1,
				attack: 1,
				release: 1,
				width: 0,
				chorus: 0,
				glide: 0,
				...options?.processorOptions?.tone
			}
			// 1-pole DC blocker coefficient (~12 Hz high-pass) applied per part before saturation.
			this.dcCoeff = Math.exp((-TAU * 12) / sampleRate)
			// Dual-tap DX7II-style stereo chorus delay line (~42 ms ring buffer at 48 kHz).
			this.chorusSize = 2048
			this.chorusMask = this.chorusSize - 1
			this.chorusL = new Float32Array(this.chorusSize)
			this.chorusR = new Float32Array(this.chorusSize)
			this.chorusWrite = 0
			this.chorusPhase = 0
			this.chorusStep = (TAU * 0.45) / sampleRate
			this.chorusTail = 0
			// One part per MIDI channel; each owns its voices, bend and mix level.
			this.parts = new Map()
			this.activeParts = new Set()
			this.events = []
			this.eventIndex = 0
			this.running = true
			this.port.onmessage = ({ data }) => {
				if (data.type === "destroy") {
					this.running = false
					this.parts.clear()
					this.activeParts.clear()
					this.events.length = 0
					this.eventIndex = 0
					this.chorusTail = 0
					return
				}
				if (data.type === "tone") {
					Object.assign(this.tone, data.value)
					return
				}
				if (data.type === "polyphony") {
					this.polyphony = Math.max(1, data.value)
					for (const part of this.parts.values()) {
						this.steal(part, this.polyphony)
					}
					return
				}
				if (data.type === "panic" || data.type === "releasePart") {
					// A panic without a part silences every part.
					const targets =
						data.part === undefined
							? [...this.parts.values()]
							: [this.parts.get(data.part)]
					for (const part of targets) {
						if (part) {
							part.voices.clear()
							part.tails.length = 0
							part.bend = 0
							part.mod = 0
							part.pressure = 0
							part.lastNote = null
							part.dcInL = 0
							part.dcOutL = 0
							part.dcInR = 0
							part.dcOutR = 0
							this.activeParts.delete(part)
						}
					}
					if (data.part === undefined) {
						this.chorusL.fill(0)
						this.chorusR.fill(0)
						this.chorusTail = 0
					}
					if (data.type === "releasePart") {
						this.parts.delete(data.part)
					}
					this.events = this.events
						.slice(this.eventIndex)
						.filter((event) => data.part !== undefined && event.part !== data.part)
					this.eventIndex = 0
					return
				}
				let part = this.parts.get(data.part)
				if (!part) {
					part = {
						voices: new Map(),
						tails: [],
						bend: 0,
						mod: 0,
						pressure: 0,
						brightness: 1,
						attack: 1,
						release: 1,
						chorus: 0,
						panL: 1,
						panR: 1,
						glideTime: null,
						glideOn: null,
						lastNote: null,
						dcInL: 0,
						dcOutL: 0,
						dcInR: 0,
						dcOutR: 0,
						gain: 1,
						level: 1,
						patch: null
					}
					this.parts.set(data.part, part)
				}
				// Snapshot the selected patch on receipt, before scheduling. A later
				// program change must not alter held or future scheduled notes.
				if (data.type === "patch") {
					part.patch = data.patch
					return
				}
				if (data.type === "gain") {
					part.gain = data.value
					if (!this.activeParts.has(part)) {
						part.level = data.value
					}
					return
				}
				if (data.type === "on" && !data.patch) {
					data.patch = part.patch
				}
				data.time ??= currentTime
				if (this.eventIndex) {
					this.events = this.events.slice(this.eventIndex)
					this.eventIndex = 0
				}
				// Most events arrive in order. Insert only when a look-ahead note or
				// another instrument makes the incoming timestamp out of order.
				let index = this.events.length
				while (index > 0 && this.events[index - 1].time > data.time) {
					index--
				}
				if (index === this.events.length) {
					this.events.push(data)
				} else {
					this.events.splice(index, 0, data)
				}
			}
		}
		/** Fades out voices until at most `limit` remain, released notes first, then the oldest. */
		steal(part, limit) {
			while (part.voices.size > limit) {
				let victim = part.voices.keys().next().value
				for (const [note, voice] of part.voices) {
					if (voice.released) {
						victim = note
						break
					}
				}
				this.retire(part, victim)
			}
		}
		retire(part, note) {
			const voice = part.voices.get(note)
			if (voice) {
				voice.fade = STEAL_FRAMES
				part.tails.push(voice)
				part.voices.delete(note)
			}
		}
		apply(event) {
			const part = this.parts.get(event.part)
			if (!part) {
				return
			}
			switch (event.type) {
				case "on": {
					if (!event.patch) {
						break
					}
					// A retrigger replaces its own voice, so only a new note steals the oldest.
					this.retire(part, event.note)
					this.steal(part, this.polyphony - 1)
					const glideTime =
						part.glideOn === false
							? 0
							: part.glideOn === true
								? (part.glideTime ?? Math.max(0.05, this.tone.glide))
								: (part.glideTime ?? this.tone.glide)
					const glideFrom =
						glideTime > 0 && part.lastNote !== null && part.lastNote !== event.note
							? part.lastNote - event.note
							: 0
					part.lastNote = event.note
					part.voices.set(
						event.note,
						new FMVoice(
							event.patch,
							event.note,
							event.velocity,
							sampleRate,
							event.time,
							this.tone,
							part,
							glideFrom,
							glideTime
						)
					)
					this.activeParts.add(part)
					break
				}
				case "off":
					part.voices.get(event.note)?.release()
					break
				case "bend":
					part.bend = event.value
					break
				case "mod":
					part.mod = event.value
					break
				case "pressure":
					part.pressure = event.value
					break
				case "polyPressure": {
					const voice = part.voices.get(event.note)
					if (voice) {
						voice.pressure = event.value
					}
					break
				}
				case "brightness":
					part.brightness = event.value
					break
				case "pan": {
					const angle = (Math.max(-1, Math.min(1, event.value)) + 1) * Math.PI * 0.25
					part.panL = Math.cos(angle) * Math.SQRT2
					part.panR = Math.sin(angle) * Math.SQRT2
					break
				}
				case "attack":
					part.attack = event.value
					break
				case "release":
					part.release = event.value
					break
				case "chorus":
					part.chorus = event.value
					break
				case "glideTime":
					part.glideTime = event.value
					break
				case "glideOn":
					part.glideOn = event.value
					break
				case "resetControllers":
					part.bend = 0
					part.mod = 0
					part.pressure = 0
					part.brightness = 1
					part.attack = 1
					part.release = 1
					part.chorus = 0
					part.panL = 1
					part.panR = 1
					part.glideTime = null
					part.glideOn = null
					part.gain = 1
					break
			}
		}
		process(inputs, outputs) {
			const frames = outputs[0]?.[0]?.length ?? 128
			for (const channels of outputs) {
				for (const channel of channels) {
					channel.fill(0)
				}
			}
			if (
				!this.activeParts.size &&
				this.chorusTail === 0 &&
				this.eventIndex === this.events.length
			) {
				return this.running
			}
			if (
				!this.activeParts.size &&
				this.chorusTail === 0 &&
				this.events[this.eventIndex].time > currentTime + (frames - 1) / sampleRate
			) {
				return this.running
			}
			const channels = outputs[0] ?? []
			const mask = this.chorusMask
			const baseDelay = sampleRate * 0.011
			const depthDelay = sampleRate * 0.0035
			const maxDelay = this.chorusSize - 2
			for (let i = 0; i < frames; i++) {
				const time = currentTime + i / sampleRate
				while (
					this.eventIndex < this.events.length &&
					this.events[this.eventIndex].time <= time
				) {
					this.apply(this.events[this.eventIndex++])
				}
				let mixLeft = 0
				let mixRight = 0
				let chorusAmount = this.tone.chorus
				for (const part of this.activeParts) {
					let left = 0
					let right = 0
					for (const [note, voice] of part.voices) {
						if (!voice.next()) {
							part.voices.delete(note)
						}
						left += voice.left
						right += voice.right
					}
					for (let tail = part.tails.length - 1; tail >= 0; tail--) {
						const voice = part.tails[tail]
						if (!voice.next()) {
							part.tails.splice(tail, 1)
						}
						left += voice.left
						right += voice.right
					}
					if (part.level !== part.gain) {
						// Volume and expression glide over about 5 ms so steps do not click
						const step = 200 / sampleRate
						part.level =
							part.level < part.gain
								? Math.min(part.gain, part.level + step)
								: Math.max(part.gain, part.level - step)
					}
					// Remove DC offset before saturation so feedback patches stay centered.
					const dcL = left - part.dcInL + this.dcCoeff * part.dcOutL
					part.dcInL = left
					part.dcOutL = dcL
					const dcR = right - part.dcInR + this.dcCoeff * part.dcOutR
					part.dcInR = right
					part.dcOutR = dcR
					mixLeft += Math.tanh(dcL) * part.level * part.panL
					mixRight += Math.tanh(dcR) * part.level * part.panR
					if (part.chorus > 0) {
						chorusAmount = Math.min(1, chorusAmount + part.chorus)
					}
					if (!part.voices.size && !part.tails.length) {
						part.level = part.gain
						part.dcInL = 0
						part.dcOutL = 0
						part.dcInR = 0
						part.dcOutR = 0
						this.activeParts.delete(part)
					}
				}
				if (chorusAmount > 0.001 || this.chorusTail > 0) {
					const write = this.chorusWrite
					this.chorusL[write] = mixLeft
					this.chorusR[write] = mixRight
					this.chorusWrite = (write + 1) & mask
					const lfoL = Math.sin(this.chorusPhase)
					const lfoR = Math.cos(this.chorusPhase)
					this.chorusPhase += this.chorusStep
					if (this.chorusPhase >= TAU) {
						this.chorusPhase -= TAU
					}
					const delayL = Math.min(maxDelay, baseDelay + depthDelay * lfoL)
					const delayR = Math.min(maxDelay, baseDelay + depthDelay * lfoR)
					const readL = write - delayL
					const idxL = Math.floor(readL)
					const fracL = readL - idxL
					const wetL =
						this.chorusL[idxL & mask] * (1 - fracL) +
						this.chorusL[(idxL + 1) & mask] * fracL
					const readR = write - delayR
					const idxR = Math.floor(readR)
					const fracR = readR - idxR
					const wetR =
						this.chorusR[idxR & mask] * (1 - fracR) +
						this.chorusR[(idxR + 1) & mask] * fracR
					const wet = chorusAmount * 0.45
					const dry = 1 - chorusAmount * 0.15
					// Cross-blend stereo delay taps for classic DX7II-style width even on mono patches.
					mixLeft = mixLeft * dry + (wetL * 0.7 + wetR * 0.3) * wet
					mixRight = mixRight * dry + (wetR * 0.7 + wetL * 0.3) * wet
					if (this.activeParts.size) {
						this.chorusTail = Math.ceil(baseDelay + depthDelay) + 64
					} else if (this.chorusTail > 0) {
						this.chorusTail--
					}
				}
				if (channels.length === 1) {
					channels[0][i] = (mixLeft + mixRight) * 0.5
				} else {
					for (let channel = 0; channel < channels.length; channel++) {
						channels[channel][i] = channel % 2 ? mixRight : mixLeft
					}
				}
			}
			if (this.eventIndex === this.events.length) {
				this.events.length = 0
				this.eventIndex = 0
			}
			return this.running
		}
	}

	registerProcessor(config.name, FMProcessor)
}
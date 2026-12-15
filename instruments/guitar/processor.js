// A physically modelled guitar as an AudioWorklet processor.
// Each string is a digital waveguide with two polarisations, a frequency-dependent loss
// filter and an allpass for string stiffness. Strings are fretted by a simulated hand
// (supporting hammer-ons, pull-offs and slides), plucked with a pick-position-shaped
// excitation and optional fret buzz, coupled at the bridge so open strings ring in
// sympathy, heard through stereo body resonances or a physical magnetic pickup, 2-stage
// valve amp and speaker cabinet, and placed in a stereo room/spring reverb.
// Everything the worklet needs lives inside this one function, so the output can ship it
// as source text through loadCaptureWorklet without any bundler-specific worker import.
export default function registerGuitarProcessor(config) {
	const TAU = Math.PI * 2
	const CHANNELS = 16
	/** Notes this close together in time are played as one strummed chord. */
	const CHORD_WINDOW = 0.03
	/** Modulation, tuning and loss are updated every this many samples. */
	const CONTROL_RATE = 32
	const SILENCE = 2e-5
	const FREE = 3e-4
	const midiFrequency = (note) => 440 * 2 ** ((note - 69) / 12)
	const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
	/** Extra bridge loss per unit of body response: the strongest wolf note loses about 40% of its decay. */
	const BODY_LOSS = 0.7
	/** Time constant of the tension-modulation pitch glide after a pluck */
	const GLIDE_SECONDS = 0.33

	/** Returns 0..1, how strongly the body's modes admit a string at this frequency (1 at the strongest mode's peak).
	 * After pms plucked.rs (MIT/Apache-2.0): the in-plane string loses most where the body admittance peaks. */
	const bodyResponse = (modes, frequency) => {
		let response = 0
		let peak = 0
		for (let i = 0; i < modes.length; i++) {
			const mode = modes[i]
			const g = (frequency * mode.frequency) / mode.q
			const detune = mode.frequency * mode.frequency - frequency * frequency
			const power = mode.gain * mode.gain
			response += (power * g * g) / (detune * detune + g * g)
			peak = Math.max(peak, power)
		}
		return peak > 0 ? Math.min(1, response / peak) : 0
	}

	// Phase delay and gain of the one-pole loss filter y = (1 - a)x + a y[n-1] at angular frequency w.
	const lossDelay = (a, w) => Math.atan2(a * Math.sin(w), 1 - a * Math.cos(w)) / w
	const lossGain = (a, w) => (1 - a) / Math.sqrt(1 - 2 * a * Math.cos(w) + a * a)
	// Phase delay of the first-order allpass (c + z^-1) / (1 + c z^-1).
	const allpassDelay = (c, w) =>
		-(
			Math.atan2(-Math.sin(w), c + Math.cos(w)) -
			Math.atan2(-c * Math.sin(w), 1 + c * Math.cos(w))
		) / w

	class Biquad {
		constructor() {
			this.b0 = 1
			this.b1 = 0
			this.b2 = 0
			this.a1 = 0
			this.a2 = 0
			this.x1 = 0
			this.x2 = 0
			this.y1 = 0
			this.y2 = 0
		}
		set(type, frequency, q, gainDb = 0) {
			const w = (TAU * Math.min(frequency, sampleRate * 0.45)) / sampleRate
			const cos = Math.cos(w)
			const sin = Math.sin(w)
			const alpha = sin / (2 * q)
			let a0 = 1 + alpha
			if (type === "bandpass") {
				// Constant 0 dB peak gain
				this.b0 = alpha / a0
				this.b1 = 0
				this.b2 = -alpha / a0
				this.a1 = (-2 * cos) / a0
				this.a2 = (1 - alpha) / a0
			} else if (type === "highpass") {
				this.b0 = (1 + cos) / 2 / a0
				this.b1 = -(1 + cos) / a0
				this.b2 = this.b0
				this.a1 = (-2 * cos) / a0
				this.a2 = (1 - alpha) / a0
			} else if (type === "peaking") {
				const a = 10 ** (gainDb / 40)
				a0 = 1 + alpha / a
				this.b0 = (1 + alpha * a) / a0
				this.b1 = (-2 * cos) / a0
				this.b2 = (1 - alpha * a) / a0
				this.a1 = (-2 * cos) / a0
				this.a2 = (1 - alpha / a) / a0
			} else {
				this.b0 = (1 - cos) / 2 / a0
				this.b1 = (1 - cos) / a0
				this.b2 = this.b0
				this.a1 = (-2 * cos) / a0
				this.a2 = (1 - alpha) / a0
			}
			return this
		}
		process(x) {
			const y =
				this.b0 * x +
				this.b1 * this.x1 +
				this.b2 * this.x2 -
				this.a1 * this.y1 -
				this.a2 * this.y2
			this.x2 = this.x1
			this.x1 = x
			this.y2 = this.y1
			this.y1 = y
			return y
		}
		clear() {
			this.x1 = this.x2 = this.y1 = this.y2 = 0
		}
	}

	/** Lightweight 4-line Householder FDN for warm studio room or amp spring ambience. */
	class RoomReverb {
		constructor() {
			const times = [0.0233, 0.0317, 0.0419, 0.0531]
			this.buffers = times.map(
				(t) => new Float32Array(Math.max(64, Math.round(t * sampleRate)))
			)
			this.lengths = this.buffers.map((b) => b.length)
			this.indices = new Int32Array(4)
			this.lp = new Float32Array(4)
			this.energy = 0
			this.decay = 0.56
			this.damp = 0.45
		}
		configure(spring) {
			// Electric amp spring is slightly brighter and tighter than an acoustic studio room
			this.decay = spring ? 0.52 : 0.62
			this.damp = spring ? 0.32 : 0.48
		}
		process(inLeft, inRight, mix, out) {
			const b0 = this.buffers[0]
			const b1 = this.buffers[1]
			const b2 = this.buffers[2]
			const b3 = this.buffers[3]
			const idx = this.indices
			const len = this.lengths
			const lp = this.lp
			const d0 = b0[idx[0]]
			const d1 = b1[idx[1]]
			const d2 = b2[idx[2]]
			const d3 = b3[idx[3]]
			const damp = this.damp
			const keep = 1 - damp
			const f0 = (lp[0] = keep * d0 + damp * lp[0])
			const f1 = (lp[1] = keep * d1 + damp * lp[1])
			const f2 = (lp[2] = keep * d2 + damp * lp[2])
			const f3 = (lp[3] = keep * d3 + damp * lp[3])
			// Householder reflection: orthogonal 4x4 mixing without extra multipliers
			const halfSum = 0.5 * (f0 + f1 + f2 + f3)
			const g = this.decay
			const monoIn = 0.5 * (inLeft + inRight)
			b0[idx[0]] = (f0 - halfSum) * g + inLeft * 0.55
			b1[idx[1]] = (f1 - halfSum) * g + inRight * 0.55
			b2[idx[2]] = (f2 - halfSum) * g + monoIn * 0.5
			b3[idx[3]] = (f3 - halfSum) * g - monoIn * 0.45
			idx[0] = idx[0] + 1 < len[0] ? idx[0] + 1 : 0
			idx[1] = idx[1] + 1 < len[1] ? idx[1] + 1 : 0
			idx[2] = idx[2] + 1 < len[2] ? idx[2] + 1 : 0
			idx[3] = idx[3] + 1 < len[3] ? idx[3] + 1 : 0
			const wetL = (f0 + f2 - f1 * 0.35) * 0.45
			const wetR = (f1 + f3 - f0 * 0.35) * 0.45
			const mag = (wetL < 0 ? -wetL : wetL) + (wetR < 0 ? -wetR : wetR)
			if (mag > this.energy) {
				this.energy = mag
			}
			const dry = 1 - mix * 0.3
			out[0] = inLeft * dry + wetL * mix
			out[1] = inRight * dry + wetR * mix
		}
		clear() {
			for (const b of this.buffers) {
				b.fill(0)
			}
			this.lp.fill(0)
			this.energy = 0
		}
	}

	/** One plane of transverse vibration: a fractional delay line closed by loss and stiffness filters. */
	class Polarisation {
		constructor(size) {
			this.buffer = new Float32Array(size)
			this.mask = size - 1
			this.write = 0
			this.delay = 64
			this.target = 64
			this.delayRate = 0.004
			this.gain = 0
			this.loss = 0
			this.lossState = 0
			this.stiffness = 0
			this.x1 = 0
			this.y1 = 0
			this.x2 = 0
			this.y2 = 0
		}
		/** Third-order Lagrange interpolation, smooth enough for bends, slides and vibrato. */
		read(delay) {
			const whole = delay | 0
			const d = delay - whole + 1
			const buffer = this.buffer
			const mask = this.mask
			const index = this.write - whole
			const y0 = buffer[(index + 1) & mask]
			const y1 = buffer[index & mask]
			const y2 = buffer[(index - 1) & mask]
			const y3 = buffer[(index - 2) & mask]
			const d1 = d - 1
			const d2 = d - 2
			const d3 = d - 3
			return (
				(-y0 * d1 * d2 * d3) / 6 +
				(y1 * d * d2 * d3) / 2 -
				(y2 * d * d1 * d3) / 2 +
				(y3 * d * d1 * d2) / 6
			)
		}
		step(input, contact) {
			this.delay += (this.target - this.delay) * this.delayRate
			const x = this.read(this.delay)
			const a = this.loss
			this.lossState = (1 - a) * x + a * this.lossState
			const y = this.lossState * this.gain * contact
			const c = this.stiffness
			const s1 = c * y + this.x1 - c * this.y1
			this.x1 = y
			this.y1 = s1
			const s2 = c * s1 + this.x2 - c * this.y2
			this.x2 = s1
			this.y2 = s2
			const out = s2 + input
			this.buffer[this.write] = out
			this.write = (this.write + 1) & this.mask
			return out
		}
		clear() {
			this.buffer.fill(0)
			this.lossState = this.x1 = this.y1 = this.x2 = this.y2 = 0
		}
	}

	class GuitarString {
		constructor(index, size) {
			this.index = index
			this.h = new Polarisation(size)
			this.v = new Polarisation(size)
			this.excitation = new Float32Array(size)
			this.excitationLength = 0
			this.excitationIndex = 0
			this.amplitude = 0
			/** How the pluck divides between the horizontal and vertical planes */
			this.horizontal = 0.9
			this.vertical = 0.4
			this.contact = 1
			/** MIDI note of the open string, after the capo */
			this.open = 40
			/** Partner strings of a twelve-string course sound this many semitones above */
			this.offset = 0
			this.detune = 0
			this.baseStiffness = 0
			this.stiffness = 0
			this.wound = false
			this.fret = 0
			/** -1 when unfretted (open) so V8 keeps this field monomorphic int32 */
			this.note = -1
			/** The note as it was asked for, before folding into the guitar's range */
			this.source = -1
			this.channel = 0
			this.held = false
			this.releasing = false
			this.stopping = false
			this.chord = null
			this.plucked = 0
			this.glide = 0
			this.buzz = 0
			this.collision = 0
			this.partial = 1
			this.dead = false
			this.coupling = 0
			this.last = 0
			this.peak = 0
			this.energy = 0
			this.loopGain = 0
			this.pickupDelay = 2
			this.humbuckerDelay = 2
			/** Body response at the open pitch, cached for the model and frequency it was computed for */
			this.bodyResponse = 0
			this.bodyFrequency = 0
			this.bodyModel = null
			this.panLeft = 1
			this.panRight = 1
		}
		get pitch() {
			return (this.note >= 0 ? this.note : this.open) + this.offset
		}
		get frequency() {
			return midiFrequency(this.pitch) * this.partial
		}
		get exciting() {
			return this.excitationIndex < this.excitationLength
		}
	}

	const DEFAULT_CABINET = {
		lowCut: 85,
		highCut: 4400,
		presence: 2200,
		presenceGain: 0.35,
		resonance: 115,
		breakup: 3400,
		reflection: -0.09
	}

	/** Short paths from the cabinet baffle and room boundaries to a stereo pair.
	 * Only the direct sound enters the delay line, so none of the taps feed back. */
	class Microphones {
		constructor() {
			this.buffer = new Float32Array(Math.ceil(sampleRate * 0.02))
			this.write = 0
			this.left = 0
			this.right = 0
		}
		configure(position, distance, cabinet, width) {
			const far = (distance - 5) / 95
			this.pole = Math.exp((-TAU * (18000 - 9500 * far)) / sampleRate)
			this.spread = 1 - 0.55 * far
			this.room = 0.025 + 0.16 * far
			this.side = width * this.room
			this.first = Math.round(sampleRate * (0.0068 - 0.002 * far))
			this.second = Math.round(sampleRate * (0.0124 - 0.001 * far))
			this.baffle = Math.round(sampleRate * (0.00036 + position * 0.00045))
			this.reflect = (cabinet?.reflection ?? 0) * (1 - 0.45 * far)
		}
		capture(left, right) {
			const buffer = this.buffer
			const length = buffer.length
			const i = this.write
			const first = buffer[i < this.first ? i + length - this.first : i - this.first]
			const second = buffer[i < this.second ? i + length - this.second : i - this.second]
			const rear = buffer[i < this.baffle ? i + length - this.baffle : i - this.baffle]
			const mid = (left + right) * 0.5
			buffer[i] = mid
			this.write = i + 1 === length ? 0 : i + 1
			const centre = mid + rear * this.reflect + (first + second) * this.room * 0.5
			const side = (left - right) * 0.5 * this.spread + (first - second) * this.side * 0.5
			this.left += (1 - this.pole) * (centre + side - this.left)
			this.right += (1 - this.pole) * (centre - side - this.right)
		}
		clear() {
			this.buffer.fill(0)
			this.left = this.right = 0
		}
	}

	class GuitarProcessor extends AudioWorkletProcessor {
		constructor() {
			super()
			this.size = 2 ** Math.ceil(Math.log2(sampleRate / 24))
			this.strings = []
			this.courses = []
			this.events = []
			this.eventIndex = 0
			this.running = true
			this.awake = false
			this.hand = 0
			this.chords = new Array(CHANNELS).fill(null)
			this.lastDirection = new Int8Array(CHANNELS).fill(-1)
			this.bends = new Float32Array(CHANNELS)
			this.vibratos = new Float32Array(CHANNELS)
			this.gains = new Float32Array(CHANNELS).fill(1)
			this.vibratoPhase = 0
			this.coupling = 0
			this.bridge = 0
			this.bridgeLow = 0
			this.rattle = new Biquad().set("bandpass", 3850, 3.5)
			this.click = 0
			this.clickState = 0
			this.thump = 0
			this.thumpFilter = new Biquad().set("bandpass", 145, 2.4)
			this.squeak = 0
			this.squeakFrequency = 2000
			this.squeakSweep = 1
			this.squeakFilter = new Biquad()
			this.modes = []
			this.modeHistory = [0, 0]
			this.directLeft = { high: 0, low: 0 }
			this.directRight = { high: 0, low: 0 }
			this.pickupFilter = new Biquad()
			this.preAmpHp = new Biquad()
			this.interStageLp = new Biquad().set("lowpass", 6200, 0.707)
			this.cabHp = new Biquad()
			this.cabBass = new Biquad()
			this.cabCone = new Biquad()
			this.cabPresence = new Biquad()
			this.cabLp1 = new Biquad()
			this.cabLp2 = new Biquad()
			this.driveState1 = 0
			this.driveState2 = 0
			this.sag = 0
			this.mics = new Microphones()
			this.reverb = new RoomReverb()
			this.reverbOut = new Float32Array(2)
			this.dcLeft = { x: 0, y: 0 }
			this.dcRight = { x: 0, y: 0 }
			this.settings = null
			this.port.onmessage = ({ data }) => this.receive(data)
		}

		receive(data) {
			switch (data.type) {
				case "destroy":
					this.running = false
					this.events.length = 0
					this.eventIndex = 0
					return
				case "settings":
					this.configure(data.value)
					return
				case "panic":
					this.panic(data.channel)
					return
				case "gain":
					if (data.time === undefined || data.time <= currentTime) {
						this.gains[data.channel] = data.value
						return
					}
					break
				case "vibrato":
					if (data.time === undefined || data.time <= currentTime) {
						this.vibratos[data.channel] = data.value
						return
					}
					break
			}
			data.time ??= currentTime
			if (this.eventIndex) {
				this.events = this.events.slice(this.eventIndex)
				this.eventIndex = 0
			}
			if (data.type === "on") {
				this.strum(data)
			} else if (data.type === "off") {
				// Keep the release attached while further chord members change the order.
				let match
				for (const event of this.events) {
					if (
						event.type === "on" &&
						!event.release &&
						event.note === data.note &&
						event.channel === data.channel &&
						event.requested <= data.time &&
						(!match || event.requested > match.requested)
					) {
						match = event
					}
				}
				if (match) {
					match.release = data
					data.requested = data.time
					this.alignRelease(match)
				}
			}
			let index = this.events.length
			while (index > 0 && this.events[index - 1].time > data.time) {
				index--
			}
			this.events.splice(index, 0, data)
		}

		alignRelease(event) {
			const off = event.release
			if (off) {
				off.time = off.requested <= event.time ? event.time + 0.01 : off.requested
			}
		}

		/** Sweep each chord once. The duration is for the complete stroke, in seconds. */
		strum(data) {
			const settings = this.settings
			const channel = data.channel
			const group = this.chords[channel]
			data.requested = data.time
			if (
				group &&
				group.members.length < 6 &&
				Math.abs(data.time - group.time) <= CHORD_WINDOW
			) {
				group.members.push(data)
				if (group.members.length === 2) {
					this.lastDirection[channel] = group.direction
				}
			} else {
				const mode = settings?.strumDirection ?? "down"
				const direction =
					mode === "up"
						? -1
						: mode === "alternate" && group && data.time - group.time < 1.5
							? -this.lastDirection[channel]
							: 1
				this.chords[channel] = { time: data.time, direction, members: [data] }
			}
			const chord = this.chords[channel]
			data.chord = chord
			data.direction = chord.direction
			data.jitter = Math.random() - 0.5
			const spread = settings?.strum ?? 0
			if (chord.members.length < 2) {
				return
			}
			const order = [...chord.members].sort((a, b) => (a.note - b.note) * chord.direction)
			const up = chord.direction < 0
			const count = up ? Math.min(settings?.upstrokeStrings ?? 6, order.length) : order.length
			const feel = settings?.strumFeel ?? 0
			const velocity = order.reduce((sum, member) => sum + member.velocity, 0) / order.length
			// Firmer strokes cross the strings faster. A partial upstroke travels less far.
			const duration =
				((spread * (count - 1)) / (order.length - 1)) *
				(1 - feel * (0.6 * Math.max(0, velocity - 0.75) + (up ? 0.18 : 0)))
			order.forEach((member, rank) => {
				if (!member.applied) {
					member.skip = rank >= count
					const phase = Math.min(1, rank / Math.max(1, count - 1))
					const curve = phase * (1 - phase) * feel * (0.35 + member.jitter * 0.28)
					member.time = Math.max(
						member.requested,
						chord.time + duration * (phase + curve)
					)
					member.accent = spread > 0 ? 1 + feel * ((up ? -0.08 : 0.06) - phase * 0.2) : 1
					this.alignRelease(member)
				}
			})
			// Members already queued move with the chord, so keep the queue in time order
			this.events.sort((a, b) => a.time - b.time)
		}

		configure(settings) {
			const previous = this.settings
			this.settings = settings
			const model = settings.model
			const count = model.twelveString ? 12 : 6
			if (this.strings.length !== count) {
				this.strings = Array.from({ length: count }, (_, index) => {
					const string = new GuitarString(index, this.size)
					return string
				})
				this.courses = Array.from({ length: 6 }, (_, course) => ({
					main: this.strings[course],
					partner: model.twelveString ? this.strings[6 + course] : null
				}))
			}
			if (settings.handPosition >= 0) {
				this.hand = settings.handPosition
			}
			const width = settings.width
			this.courses.forEach(({ main, partner }, course) => {
				for (const string of partner ? [main, partner] : [main]) {
					string.open = settings.tuning[course] + settings.capo
					string.offset = string === partner && course < 4 ? 12 : 0
					string.detune = string === partner ? 3.5 : 0
					string.baseStiffness = model.stiffness[course] * (string.offset ? 0.6 : 1)
					string.stiffness = string.baseStiffness
					string.wound = model.wound[course] && string.offset === 0
					// Low strings sit a little to the left, as heard from in front of the player
					const pan = ((course / 5) * 2 - 1) * 0.45 * width
					string.panLeft = 1 - pan
					string.panRight = 1 + pan
					if (
						!string.held &&
						(string.note < 0 ||
							previous?.capo !== settings.capo ||
							previous?.tuning[course] !== settings.tuning[course])
					) {
						string.note = -1
						string.source = -1
						string.fret = 0
						string.partial = 1
						string.dead = false
					}
				}
			})
			const position = settings.micPosition ?? 0.5
			const distance = settings.micDistance ?? 25
			const drive = settings.drive ?? 0
			const cab = settings.cabinet ?? model.cabinet ?? (drive > 0 ? DEFAULT_CABINET : null)
			this.mics.configure(position, distance, cab, width)
			this.buildBody(model, cab ? 0.5 : position, distance)
			const pickup = model.pickup
			if (pickup) {
				this.pickupFilter.set("lowpass", pickup.frequency, pickup.q)
			}
			if (cab) {
				const cutoff = cab.highCut * (1.24 - position * 0.48)
				this.cabHp.set("highpass", cab.lowCut, 0.85)
				this.cabBass.set("peaking", cab.resonance, 1.65, 1.1 + 1.6 * (1 - distance / 100))
				this.cabPresence.set("peaking", cab.presence, 1.4, cab.presenceGain * 6)
				this.cabCone.set("peaking", cab.breakup, 2.8, 2.8 - 4.2 * position)
				this.cabLp1.set("lowpass", cutoff, 0.85)
				this.cabLp2.set("lowpass", cutoff * 1.08, 0.72)
			}
			this.preAmpHp.set("highpass", 95 + 145 * drive, 0.707)
			this.reverb.configure(Boolean(pickup))
			for (const string of this.strings) {
				this.tune(string)
			}
		}

		buildBody(model, position, distance) {
			// The air and top dominate near the soundhole. The back plate also
			// radiates a weaker, opposing mode above the main top resonance.
			const modes = model.body.modes
			if (this.bodyId !== model.id) {
				this.bodyId = model.id
				this.modeHistory.fill(0)
				const top = modes[1]
				const radiators =
					model.pickup && model.body.amount < 0.4
						? modes
						: [
								...modes,
								{
									frequency: top.frequency * 1.42,
									q: top.q * 0.78,
									gain: -top.gain * 0.32
								}
							]
				this.modes = radiators.map(({ frequency, q, gain }) => ({
					filter: new Biquad().set("bandpass", frequency, q),
					frequency,
					gain,
					left: 0,
					right: 0
				}))
			}
			const width = this.settings.width
			for (let i = 0; i < this.modes.length; i++) {
				const mode = this.modes[i]
				const bass = mode.frequency < 350
				const proximity = bass ? 1 + (25 - distance) * 0.003 : 1
				const colour = 1 + (position - 0.5) * (bass ? 0.85 : -0.65)
				const pan = (i % 2 ? -1 : 1) * width * 0.35
				const gain = mode.gain * proximity * colour * 0.8
				mode.left = gain * (1 + pan)
				mode.right = gain * (1 - pan)
			}
		}

		/** Sets each polarisation's delay and loss for the string's current pitch and damping. */
		tune(string, immediate = false) {
			const settings = this.settings
			if (!settings) {
				return
			}
			const model = settings.model
			const fretted = string.note >= 0
			const bend = fretted ? this.bends[string.channel] : 0
			const vibrato = fretted
				? this.vibratos[string.channel] * (0.5 + 0.5 * Math.sin(this.vibratoPhase))
				: 0
			const cents = bend * 100 + vibrato + string.glide + string.detune
			const frequency = string.frequency * 2 ** (cents / 1200)
			// Higher frets shorten the vibrating length relative to diameter, increasing stiffness
			const stiffness = clamp(string.baseStiffness * (1 + 0.025 * string.fret), -0.6, 0)
			string.stiffness = stiffness
			const palm = settings.palmMute
			let decay = model.sustain * settings.sustain * Math.sqrt(110 / frequency)
			// Fretting high on the neck slightly shortens sustain
			decay *= 1 / (1 + 0.015 * string.fret)
			// Notes near a body resonance leak into the bridge faster (a wolf note)
			const modes = model.body.modes
			if (modes?.length) {
				if (string.bodyModel !== model || string.bodyFrequency !== string.frequency) {
					string.bodyModel = model
					string.bodyFrequency = string.frequency
					string.bodyResponse = bodyResponse(modes, string.frequency)
				}
				decay /= 1 + BODY_LOSS * string.bodyResponse
			}
			decay *= 1 - 0.93 * palm
			const wear = (settings.stringAge ?? 0) * (string.wound ? 1 : 0.7)
			decay *= 1 - 0.42 * wear
			let loss =
				(0.045 + (1 - clamp(model.brightness + settings.brightness - 0.5, 0, 1)) * 0.55) *
				(110 / frequency) ** 0.85
			// Wound strings damp upper partials a little faster than plain steel/nylon
			if (string.wound) {
				loss *= 1.08
			}
			loss += (0.8 - loss) * wear * 0.55
			loss += (0.85 - loss) * palm * 0.8
			if (string.dead) {
				decay = 0.042
				loss = 0.82
			}
			if (string.stopping) {
				decay = 0.025
				loss = Math.max(loss, 0.6)
			} else if (string.releasing) {
				decay = Math.min(decay, model.release)
				loss = Math.max(loss, 0.55)
			}
			loss = clamp(loss, 0.005, 0.92)
			const horizontal = this.tunePlane(
				string.h,
				frequency,
				loss,
				stiffness,
				decay,
				immediate
			)
			// The vertical plane loses more energy into the bridge, so the decay has two slopes
			const vertical = this.tunePlane(
				string.v,
				frequency * 2 ** (model.polarisationDetune / 1200),
				loss,
				stiffness,
				decay * 0.55,
				immediate
			)
			string.loopGain = Math.max(horizontal, vertical)
			if (model.pickup) {
				// Physical pickup sits at a fixed distance from the bridge, so fretting higher moves the node
				const openPeriod = sampleRate / midiFrequency(string.open + string.offset)
				const period = sampleRate / frequency
				const rawDelay = model.pickup.position * openPeriod
				// At a touch harmonic the pickup may be several nodes from the bridge.
				string.pickupDelay = clamp(rawDelay % period, 2, this.size - 4)
				string.humbuckerDelay = clamp(
					(rawDelay + 0.024 * openPeriod) % period,
					2,
					this.size - 4
				)
			}
		}

		/** Returns the plane's gain per period, which bounds how strongly strings may couple. */
		tunePlane(polarisation, frequency, loss, stiffness, decay, immediate) {
			const w = (TAU * frequency) / sampleRate
			const period = sampleRate / frequency
			polarisation.loss = loss
			polarisation.stiffness = stiffness
			polarisation.target = clamp(
				period - lossDelay(loss, w) - 2 * allpassDelay(stiffness, w),
				2,
				this.size - 4
			)
			if (immediate) {
				polarisation.delay = polarisation.target
			}
			const perPeriod = 10 ** ((-3 * period) / (Math.max(0.01, decay) * sampleRate))
			polarisation.gain = Math.min(0.99995, perPeriod / lossGain(loss, w))
			return perPeriod
		}

		fold(note) {
			const lowest = this.courses[0].main.open
			const highest =
				this.courses[5].main.open + this.settings.model.frets - this.settings.capo
			// The guitar cannot reach these notes, so play them an octave inside its range
			while (note < lowest) {
				note += 12
			}
			while (note > highest) {
				note -= 12
			}
			return note
		}

		/** Try the ordered string subsets (at most 20 shapes), independently of pick direction.
		 * A barre can cross higher frets, but an open or lower note breaks it. */
		planChord(chord) {
			chord.planned = true
			const notes = [...chord.members].sort((a, b) => this.fold(a.note) - this.fold(b.note))
			const settings = this.settings
			const limit = settings.model.frets - settings.capo
			const hand = settings.handPosition < 0 ? this.hand : settings.handPosition
			const shape = []
			let bestCost = Infinity
			let bestHand = hand
			const search = (i, start, low, high, fingers, cost) => {
				if (i === notes.length) {
					const span = Math.max(0, high - low)
					const position = high ? clamp(hand, Math.max(0, high - 3), low) : hand
					cost += (settings.handPosition < 0 ? 0.8 : 6) * Math.abs(position - hand)
					cost += span * 0.2 + Math.max(0, span - 3) * 5 + Math.max(0, fingers - 4) * 8
					if (cost < bestCost) {
						bestHand = position
						bestCost = cost
						for (let j = 0; j < i; j++) {
							notes[j].courseIndex = shape[j].index
						}
					}
					return
				}
				const event = notes[i]
				const pitch = this.fold(event.note)
				for (let index = start; index <= 6 - (notes.length - i); index++) {
					const string = this.courses[index].main
					const fret = pitch - string.open
					if (fret < 0 || fret > limit) {
						continue
					}
					let extra = fret > 0 ? 1 : 0
					for (let j = i - 1; j >= 0 && shape[j].fret >= fret; j--) {
						if (shape[j].fret === fret) {
							extra = 0
							break
						}
					}
					const shared = string.source === event.note && string.channel === event.channel
					let move = fret * 0.06 + extra * 0.25
					if (fret === 0 && hand > 1) {
						move += settings.handPosition < 0 ? 0.5 : 3
					}
					if (i > 0) {
						move += (index - start) * 0.35
					}
					if (shared) {
						move -= 2
					} else if (string.held) {
						move += string.channel === event.channel ? 2 : 10
					} else if (string.energy > 0.01) {
						move += 0.5
					}
					shape[i] = { index, fret }
					search(
						i + 1,
						index + 1,
						fret ? Math.min(low, fret) : low,
						Math.max(high, fret),
						fingers + extra,
						cost + move
					)
				}
			}
			search(0, 0, Infinity, 0, 0, 0)
			if (settings.handPosition < 0) {
				this.hand = bestHand
			}
		}

		/** Use the planned shape, falling back to individual placement for live arrivals
		 * and clusters that cannot fit on distinct strings. */
		assign(event) {
			const { chord, channel } = event
			const settings = this.settings
			const note = this.fold(event.note)
			const frets = settings.model.frets - settings.capo
			const isSingleNote = !chord || chord.members.length <= 1
			if (isSingleNote && chord) {
				chord.planned = true
			}
			if (!isSingleNote && !chord.planned) {
				this.planChord(chord)
			}
			if (event.courseIndex !== undefined) {
				const course = this.courses[event.courseIndex]
				const fret = note - course.main.open
				if (fret >= 0 && fret <= frets) {
					return { course, fret, note }
				}
			}
			const legatoMode = settings.legato ?? "off"
			const hand = settings.handPosition >= 0 ? settings.handPosition : this.hand
			let best = null
			let bestCost = Infinity
			this.courses.forEach((course, index) => {
				const fret = note - course.main.open
				if (fret < 0 || fret > frets) {
					return
				}
				const string = course.main
				let cost = fret * 0.05
				if (fret === 0) {
					cost += hand <= 1 ? 0.1 : 0.8
				} else {
					// The index finger rests on the hand's fret and the little finger reaches three beyond
					const reach = fret < hand ? hand - fret : fret > hand + 3 ? fret - hand - 3 : 0
					cost += reach * 1.2
				}
				let legato = false
				if (isSingleNote && string.source === event.note && string.channel === channel) {
					cost -= 3
				} else if (string.held) {
					const sameChord = chord && string.chord === chord
					const fretJump = Math.abs(fret - string.fret)
					if (
						!sameChord &&
						isSingleNote &&
						legatoMode !== "off" &&
						!string.dead &&
						string.partial === 1 &&
						!event.dead &&
						event.partial === 1 &&
						string.channel === channel &&
						fretJump >= 1 &&
						fretJump <= 7
					) {
						// Prefer continuing a legato line on the already-ringing string
						cost = fretJump * 0.25 - 10
						legato = true
					} else {
						cost += sameChord ? 1000 : 40
					}
				} else if (string.energy > 0.01) {
					cost += 0.3
				}
				if (cost < bestCost) {
					bestCost = cost
					best = { course, fret, index, legato }
				}
			})
			if (best && best.fret > 0 && settings.handPosition < 0) {
				if (best.fret < this.hand) {
					this.hand = best.fret
				} else if (best.fret > this.hand + 3) {
					this.hand = best.fret - 3
				}
			}
			return best && { ...best, note }
		}

		apply(event) {
			event.applied = true
			const settings = this.settings
			if (!settings) {
				return
			}
			switch (event.type) {
				case "on": {
					if (event.skip) {
						break
					}
					const style = settings.articulation
					event.dead = style === "muted" || (style === "muted-up" && event.direction < 0)
					event.partial =
						style === "octave"
							? 2
							: style === "fifth"
								? 3
								: style === "double-octave"
									? 4
									: 1
					const placed = this.assign(event)
					if (!placed) {
						break
					}
					const velocity = Math.min(1, event.velocity * (event.accent ?? 1))
					const { main, partner } = placed.course
					// Tie common tones across changes in let-ring mode. A repeated chord
					// still gets a new attack, as does a deliberate change of technique.
					const previous = main.chord?.members
					const next = event.chord.members
					if (
						settings.letRing &&
						!event.dead &&
						!main.dead &&
						!main.releasing &&
						main.partial === event.partial &&
						main.source === event.note &&
						main.channel === event.channel &&
						main.energy > 0.002 &&
						previous?.length > 1 &&
						next.length > 1 &&
						(previous.length !== next.length ||
							next.some((n) => !previous.some((p) => p.note === n.note)))
					) {
						main.held = true
						main.chord = event.chord
						if (partner) {
							partner.held = true
							partner.chord = event.chord
						}
						break
					}
					if (placed.legato) {
						this.legato(main, placed.note, velocity, event)
						main.source = event.note
						if (partner) {
							this.legato(partner, placed.note, velocity * 0.75, event)
							partner.source = event.note
						}
					} else {
						this.pluck(main, placed.note, velocity, event, 0)
						main.source = event.note
						if (partner) {
							// The pick reaches the thinner octave string of a course a moment earlier or later
							const delay = Math.round(
								sampleRate * 0.0025 * (0.7 + Math.random() * 0.6)
							)
							this.pluck(partner, placed.note, velocity * 0.75, event, delay)
							partner.source = event.note
						}
					}
					this.awake = true
					break
				}
				case "off":
					for (const { main, partner } of this.courses) {
						if (
							main.held &&
							main.source === event.note &&
							main.channel === event.channel
						) {
							if (main.wound && main.energy > 0.005 && settings.fretNoise > 0) {
								this.click +=
									settings.fretNoise * 0.012 * Math.min(1, main.energy * 4)
							}
							for (const string of partner ? [main, partner] : [main]) {
								string.held = false
								if (!settings.letRing) {
									string.releasing = true
									this.tune(string)
								}
							}
						}
					}
					break
				case "bend":
					this.bends[event.channel] = event.value
					break
				case "vibrato":
					this.vibratos[event.channel] = event.value
					break
				case "gain":
					this.gains[event.channel] = event.value
					break
			}
		}

		/** Hammer-on, pull-off or slide on a string that is already ringing, without re-picking. */
		legato(string, note, velocity, event) {
			const settings = this.settings
			const mode = settings.legato
			const previousFret = string.note < 0 ? 0 : string.fret
			string.note = note
			string.fret = note - string.open
			string.channel = event.channel
			string.chord = event.chord
			string.held = true
			string.releasing = false
			string.stopping = false
			string.plucked = currentTime
			string.glide = 0
			const isSlide = mode === "slide"
			const rate = isSlide ? 0.0007 : 0.08
			string.h.delayRate = rate
			string.v.delayRate = rate
			this.tune(string, false)

			const shift = Math.abs(string.fret - previousFret)
			if (isSlide && string.wound && shift >= 1 && settings.fretNoise > 0) {
				this.squeak = Math.min(
					0.1,
					this.squeak + settings.fretNoise * 0.045 * Math.min(1, shift / 4)
				)
				this.squeakFrequency = string.fret > previousFret ? 1300 : 3400
				this.squeakSweep = string.fret > previousFret ? 1.001 : 0.999
			}
			// A hammer-on or pull-off imparts a gentle fingertip tap without pick noise
			if (!isSlide) {
				const period = sampleRate / midiFrequency(string.pitch)
				const length = clamp(Math.round(period * 0.5), 4, string.excitation.length)
				const excitation = string.excitation
				const cutoff = 500 + 1800 * velocity
				const p = Math.exp((-TAU * cutoff) / sampleRate)
				let state = 0
				let mean = 0
				for (let i = 0; i < length; i++) {
					const env = Math.sin((Math.PI * i) / length)
					state = (1 - p) * env + p * state
					excitation[i] = state
					mean += state
				}
				mean /= length
				for (let i = 0; i < length; i++) {
					excitation[i] -= mean
				}
				string.excitationLength = length
				string.excitationIndex = 0
				string.amplitude = 0.08 * velocity
				string.contact = 0.96
			}
		}

		pluck(string, note, velocity, event, delay) {
			const settings = this.settings
			const model = settings.model
			const pluck = settings.pluck
			const ringing = string.energy > 1e-3
			const previousFret = string.note < 0 ? 0 : string.fret
			string.note = note
			string.fret = note - string.open
			string.channel = event.channel
			string.chord = event.chord
			string.held = true
			string.releasing = false
			string.stopping = false
			string.plucked = currentTime
			string.h.delayRate = 0.004
			string.v.delayRate = 0.004
			if (string.partial !== event.partial || string.dead !== event.dead) {
				string.h.clear()
				string.v.clear()
			}
			string.dead = event.dead
			string.partial = event.partial
			string.collision = 0
			const palm = settings.palmMute
			const upstroke = event.direction === -1
			const hardness = clamp(
				pluck.hardness *
					(1 - 0.3 * (settings.stringAge ?? 0)) *
					(0.55 + 0.45 * velocity) *
					(1 - 0.5 * palm) *
					(upstroke ? 0.92 : 1),
				0.02,
				1
			)
			// Tension rises with a big pluck, so the note starts a few cents sharp and settles.
			// Low notes swing further than high ones (after pms plucked.rs, MIT/Apache-2.0)
			string.glide =
				Math.min(8, (5 * velocity * velocity * 65.4) / string.frequency) *
				hardness *
				(string.wound ? 0.6 : 1)
			string.contact = string.dead ? 0.08 : ringing ? 1 - 0.65 * hardness : 1
			// Hard plucks on low action kiss the adjacent frets briefly
			const buzzAmount = (model.buzz ?? 0) * Math.max(0, velocity - 0.55) * 2.2
			string.buzz =
				string.partial > 1
					? 0
					: buzzAmount *
						(string.wound ? 1 : 0.55) *
						(1 - palm) *
						(settings.fretRattle ?? 1)
			this.tune(string, true)

			const period = sampleRate / string.frequency
			const length = clamp(Math.round(period), 4, string.excitation.length)
			// Upstrokes naturally strike a hair closer to the bridge
			let basePos = settings.pickPosition * (upstroke ? 0.88 : 1)
			// The hand stays put while fretting shortens the string, so the pick sits
			// proportionally further from the bridge (after pms plucked.rs, MIT/Apache-2.0)
			if (string.fret > 0) {
				basePos = Math.max(basePos, Math.min(0.5, basePos * 2 ** (string.fret / 12)))
			}
			// A light touch admits only multiples of the selected partial. Model one
			// vibrating segment, mirroring the pick into it and fading at its nodes.
			const phase = (basePos * (1 + (Math.random() - 0.5) * 0.12) * string.partial) % 1
			const position = clamp(Math.min(phase, 1 - phase), 2 / length, 0.5)
			const split = Math.max(1, Math.round(position * length))
			const beta = split / length
			// Bridge force from a string released at the pick: a step whose
			// width nulls every harmonic with a node under the pick.
			const excitation = string.excitation
			const noise = string.dead ? 1.2 : pluck.noise / Math.sqrt(string.partial)
			const cutoff = string.dead ? 3600 : 350 + (11500 * hardness * hardness) / string.partial
			const p = Math.exp((-TAU * cutoff) / sampleRate)
			let first = 0
			let second = 0
			let mean = 0
			for (let i = 0; i < length; i++) {
				const shape = string.dead
					? 0
					: (i < split ? 1 - beta : -beta) / Math.max(beta, 1 - beta)
				first = (1 - p) * (shape + noise * (Math.random() * 2 - 1)) + p * first
				second = (1 - p) * first + p * second
				excitation[i] = second
				mean += second
			}
			mean /= length
			for (let i = 0; i < length; i++) {
				excitation[i] -= mean
			}
			string.excitationLength = length
			string.excitationIndex = -delay
			string.amplitude = 0.3 * velocity ** 1.3
			if (string.partial > 1) {
				string.amplitude *= Math.sin(Math.PI * phase) / Math.sqrt(string.partial)
			}
			const angle = (upstroke ? 0.45 : 0.25) + Math.random() * 0.3
			string.horizontal = Math.cos(angle)
			string.vertical = Math.sin(angle)

			this.click +=
				(pluck.click * velocity * (string.dead ? 0.1 : 0.05) * (0.5 + hardness)) /
				string.partial
			const thump = model.body.thump ?? 0
			if (thump > 0) {
				this.thump +=
					(thump * velocity * (string.dead ? 0.18 : 0.06) * (1 - 0.5 * palm)) /
					string.partial
			}
			const shift = Math.abs(string.fret - previousFret)
			if (string.wound && ringing && shift >= 2 && settings.fretNoise > 0) {
				// Fingertips squeal along the windings when the hand slides to a new position
				this.squeak = Math.min(
					0.08,
					this.squeak + settings.fretNoise * 0.03 * Math.min(1, shift / 5)
				)
				this.squeakFrequency = string.fret > previousFret ? 1400 : 3600
				this.squeakSweep = string.fret > previousFret ? 1.0009 : 0.9991
			}
		}

		panic(channel) {
			for (const string of this.strings) {
				if (channel === undefined || string.channel === channel) {
					string.held = false
					string.releasing = true
					string.stopping = true
					string.excitationLength = 0
					string.excitationIndex = 0
					string.buzz = 0
					this.tune(string)
				}
			}
			if (channel === undefined) {
				this.bends.fill(0)
				this.vibratos.fill(0)
			} else {
				this.bends[channel] = 0
				this.vibratos[channel] = 0
			}
			this.events = this.events
				.slice(this.eventIndex)
				.filter((event) => channel !== undefined && event.channel !== channel)
			this.eventIndex = 0
			if (channel === undefined) {
				this.chords.fill(null)
				this.lastDirection.fill(-1)
			} else {
				this.chords[channel] = null
				this.lastDirection[channel] = -1
			}
		}

		/** Runs every CONTROL_RATE samples: modulation, damping, coupling and sleep. */
		control() {
			this.vibratoPhase += (TAU * 5.4 * CONTROL_RATE) / sampleRate
			if (this.vibratoPhase > TAU) {
				this.vibratoPhase -= TAU
			}
			const glideDecay = Math.exp(-CONTROL_RATE / (GLIDE_SECONDS * sampleRate))
			const buzzDecay = Math.exp(-CONTROL_RATE / (0.055 * sampleRate))
			let awake =
				this.click > 1e-6 ||
				this.thump > 1e-6 ||
				this.squeak > 1e-6 ||
				this.reverb.energy > SILENCE
			this.reverb.energy = 0
			const exchange = this.settings.sympathetic / (2 * Math.max(1, this.strings.length - 1))
			this.coupling = exchange
			for (const string of this.strings) {
				string.energy = string.peak
				string.peak = 0
				const active = string.energy > SILENCE || string.exciting
				if (active) {
					awake = true
				}
				if (
					(string.releasing || string.stopping || string.dead) &&
					string.energy < FREE &&
					!string.exciting
				) {
					// The hand has damped the string; it hangs open and free to ring in sympathy again
					string.releasing = false
					string.stopping = false
					string.held = false
					string.dead = false
					string.partial = 1
					string.note = -1
					string.source = -1
					string.fret = 0
					string.glide = 0
					string.buzz = 0
					string.h.delayRate = 0.004
					string.v.delayRate = 0.004
					string.h.clear()
					string.v.clear()
					this.tune(string, true)
				} else if (active) {
					string.glide *= glideDecay
					string.buzz *= buzzDecay
					this.tune(string)
				}
				// The bridge can return only a fraction of the energy lost per cycle.
				// Open strings have a freer termination than fretted or damped strings.
				const response = string.releasing || string.dead ? 0 : string.fret ? 0.14 : 0.36
				string.coupling = exchange * response * Math.min(0.035, 1 - string.loopGain)
			}
			if (this.squeak > 1e-6) {
				this.squeakFrequency = clamp(
					this.squeakFrequency * this.squeakSweep ** CONTROL_RATE,
					600,
					6000
				)
				this.squeakFilter.set("bandpass", this.squeakFrequency, 6)
			}
			if (!awake && this.awake) {
				this.mics.clear()
				this.reverb.clear()
			}
			this.awake = awake
		}

		process(inputs, outputs) {
			const channels = outputs[0] ?? []
			const left = channels[0]
			const right = channels[1] ?? left
			const frames = left?.length ?? 128
			for (const channel of channels) {
				channel.fill(0)
			}
			if (!left || !this.settings) {
				return this.running
			}
			if (
				!this.awake &&
				(this.eventIndex === this.events.length ||
					this.events[this.eventIndex].time > currentTime + (frames - 1) / sampleRate)
			) {
				return this.running
			}
			const rate = sampleRate
			const start = currentTime
			const settings = this.settings
			const model = settings.model
			const body = model.body
			const pickup = model.pickup
			const humbucker = Boolean(pickup?.humbucker)
			const hasCab = Boolean(settings.cabinet ?? model.cabinet)
			const strings = this.strings
			const gains = this.gains
			const modes = this.modes
			const bodyLevel = body.amount * settings.body
			const mic = settings.micPosition ?? 0.5
			const direct = body.direct * (hasCab || settings.drive > 0 ? 1 : 1.2 - 0.4 * mic)
			const highpass = Math.exp((-TAU * body.highpass) / rate)
			const lowpass = Math.exp((-TAU * body.lowpass * (1.3 - 0.6 * mic)) / rate)
			const clickPole = Math.exp((-TAU * 1800) / rate)
			const bridgePole = Math.exp((-TAU * (pickup ? 3700 : 1950)) / rate)
			const clickDecay = Math.exp(-1 / (0.0015 * rate))
			const thumpDecay = Math.exp(-1 / (0.012 * rate))
			const squeakDecay = Math.exp(-1 / (0.05 * rate))
			const drive = settings.drive
			const useAmp = hasCab || drive > 0
			const stage1Gain = 1 + drive * drive * 28
			const stage2Gain = 1 + drive * 6.5
			const bias = 0.22 * drive
			const biasOffset = Math.tanh(bias)
			const postGain = drive > 0 ? 0.58 * (1 - 0.32 * drive) : 1
			const reverbMix = clamp(settings.reverb ?? 0, 0, 1)
			const width = settings.width
			const level = model.level
			const dcPole = 1 - (TAU * 18) / rate
			const revOut = this.reverbOut
			for (let i = 0; i < frames; i++) {
				const time = start + i / rate
				while (
					this.eventIndex < this.events.length &&
					this.events[this.eventIndex].time <= time
				) {
					this.apply(this.events[this.eventIndex++])
				}
				if (i % CONTROL_RATE === 0) {
					this.control()
				}
				if (!this.awake) {
					continue
				}
				const coupling = this.coupling
				const bridge = this.bridge * 0.35 + this.bridgeLow * 0.65
				let impacts = 0
				let sum = 0
				let mono = 0
				let dryLeft = 0
				let dryRight = 0
				for (let s = 0; s < strings.length; s++) {
					const string = strings[s]
					// Without coupling nothing can wake a silent string, so it need not be computed
					if (coupling === 0 && string.energy < SILENCE && !string.exciting) {
						string.last = 0
						continue
					}
					let excite = 0
					let contact = 1
					if (string.excitationIndex < string.excitationLength) {
						if (string.excitationIndex >= 0) {
							excite = string.excitation[string.excitationIndex] * string.amplitude
							contact = string.contact
						}
						string.excitationIndex++
					}
					const feed = string.coupling * (bridge - string.last)
					const h = string.h.step(excite * string.horizontal + feed, contact)
					const v = string.v.step(excite * string.vertical + feed, contact)
					let out = h + v
					if (string.buzz > 0.01) {
						// Each new contact excites a short metallic resonance. The
						// clearance grows as the attack dies away.
						const compression = Math.max(0, out - 0.055) * string.buzz
						impacts +=
							Math.max(0, compression - string.collision) * gains[string.channel]
						string.collision = compression
						out -= compression * 0.35
					}
					string.last = out
					sum += out
					let heard = out
					if (pickup) {
						// The pickup hears the string at its fixed physical distance from the bridge
						const tap1 =
							string.h.read(string.pickupDelay) + string.v.read(string.pickupDelay)
						if (humbucker) {
							const tap2 =
								string.h.read(string.humbuckerDelay) +
								string.v.read(string.humbuckerDelay)
							heard -= 0.5 * (tap1 + tap2)
						} else {
							heard -= tap1
						}
					}
					const magnitude = heard < 0 ? -heard : heard
					if (magnitude > string.peak) {
						string.peak = magnitude
					}
					heard *= gains[string.channel]
					mono += heard
					dryLeft += heard * string.panLeft
					dryRight += heard * string.panRight
				}
				this.bridge = sum
				this.bridgeLow = bridgePole * this.bridgeLow + (1 - bridgePole) * sum

				let noise = this.rattle.process(impacts) * 1.6
				if (this.click > 1e-6) {
					const white = Math.random() * 2 - 1
					this.clickState = (1 - clickPole) * white + clickPole * this.clickState
					noise += (white - this.clickState) * this.click
					this.click *= clickDecay
				}
				if (this.thump > 1e-6) {
					noise += this.thumpFilter.process(this.thump) * 2.5
					this.thump *= thumpDecay
				}
				if (this.squeak > 1e-6) {
					noise += this.squeakFilter.process(Math.random() * 2 - 1) * this.squeak * 4
					this.squeak *= squeakDecay
				}
				mono += noise
				dryLeft += noise
				dryRight += noise

				// Body: the bridge drives the top, which radiates its own resonances
				let resonanceLeft = 0
				let resonanceRight = 0
				if (bodyLevel > 0) {
					const history = this.modeHistory
					for (let m = 0; m < modes.length; m++) {
						const mode = modes[m]
						const filter = mode.filter
						const y =
							filter.b0 * (mono - history[1]) -
							filter.a1 * filter.y1 -
							filter.a2 * filter.y2
						filter.y2 = filter.y1
						filter.y1 = y
						resonanceLeft += y * mode.left
						resonanceRight += y * mode.right
					}
					history[1] = history[0]
					history[0] = mono
				}
				let outLeft
				let outRight
				if (useAmp) {
					// Electric chain: strings sum into mono pickup -> preamp -> power amp -> speaker cab
					let sig = mono * direct + 0.5 * (resonanceLeft + resonanceRight) * bodyLevel
					if (pickup) {
						sig = this.pickupFilter.process(sig)
					}
					if (drive > 0) {
						// Tight low-end highpass before preamp clipping keeps power chords clear
						sig = this.preAmpHp.process(sig)
						this.driveState1 = 0.995 * this.driveState1 + 0.005 * sig
						sig = Math.tanh((sig - this.driveState1) * stage1Gain + bias) - biasOffset
						sig = this.interStageLp.process(sig)
						// Dynamic power-tube sag compresses loud attacks slightly for singing sustain
						const absSig = sig < 0 ? -sig : sig
						this.sag = 0.9992 * this.sag + 0.0008 * absSig
						const sagScale = 1 / (1 + this.sag * 1.4 * drive)
						this.driveState2 = 0.996 * this.driveState2 + 0.004 * sig
						sig = Math.tanh((sig - this.driveState2) * stage2Gain * sagScale)
					}
					// Speaker cabinet: excursion highpass, presence peak, steep 24 dB/oct cone rolloff
					sig = this.cabBass.process(this.cabHp.process(sig))
					sig = this.cabCone.process(this.cabPresence.process(sig))
					sig = this.cabLp2.process(this.cabLp1.process(sig)) * postGain
					// Preserve a hint of stereo width from the direct string image when clean
					const spread = width * (1 - drive) * 0.12
					const diff = (dryLeft - dryRight) * spread
					outLeft = sig + diff
					outRight = sig - diff
				} else {
					const l = this.directLeft
					const r = this.directRight
					l.high = (1 - highpass) * dryLeft + highpass * l.high
					r.high = (1 - highpass) * dryRight + highpass * r.high
					l.low = (1 - lowpass) * (dryLeft - l.high) + lowpass * l.low
					r.low = (1 - lowpass) * (dryRight - r.high) + lowpass * r.low
					outLeft = l.low * direct + resonanceLeft * bodyLevel
					outRight = r.low * direct + resonanceRight * bodyLevel
				}

				this.mics.capture(outLeft, outRight)
				outLeft = this.mics.left
				outRight = this.mics.right
				if (reverbMix > 0) {
					this.reverb.process(outLeft, outRight, reverbMix, revOut)
					outLeft = revOut[0]
					outRight = revOut[1]
				}
				const dl = this.dcLeft
				const dr = this.dcRight
				dl.y = outLeft - dl.x + dcPole * dl.y
				dl.x = outLeft
				dr.y = outRight - dr.x + dcPole * dr.y
				dr.x = outRight
				left[i] = Math.tanh(dl.y * level)
				right[i] = Math.tanh(dr.y * level)
			}
			for (let c = 2; c < channels.length; c++) {
				channels[c].set(left)
			}
			if (this.eventIndex === this.events.length) {
				this.events.length = 0
				this.eventIndex = 0
			}
			return this.running
		}
	}

	registerProcessor(config.name, GuitarProcessor)
}
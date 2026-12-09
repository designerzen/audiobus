// A physically modelled guitar as an AudioWorklet processor.
// Each string is a digital waveguide with two polarisations, a frequency-dependent loss
// filter and an allpass for string stiffness. Strings are fretted by a simulated hand,
// plucked with a pick-position-shaped excitation, coupled at the bridge so open strings
// ring in sympathy, and heard through body resonances or a magnetic pickup and amplifier.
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
		set(type, frequency, q) {
			const w = (TAU * Math.min(frequency, sampleRate * 0.45)) / sampleRate
			const cos = Math.cos(w)
			const alpha = Math.sin(w) / (2 * q)
			const a0 = 1 + alpha
			if (type === "bandpass") {
				// Constant 0 dB peak gain
				this.b0 = alpha / a0
				this.b1 = 0
				this.b2 = -alpha / a0
			} else {
				this.b0 = (1 - cos) / 2 / a0
				this.b1 = (1 - cos) / a0
				this.b2 = this.b0
			}
			this.a1 = (-2 * cos) / a0
			this.a2 = (1 - alpha) / a0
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
	}

	/** One plane of transverse vibration: a fractional delay line closed by loss and stiffness filters. */
	class Polarisation {
		constructor(size) {
			this.buffer = new Float32Array(size)
			this.mask = size - 1
			this.write = 0
			this.delay = 64
			this.target = 64
			this.gain = 0
			this.loss = 0
			this.lossState = 0
			this.stiffness = 0
			this.x1 = 0
			this.y1 = 0
			this.x2 = 0
			this.y2 = 0
		}
		/** Third-order Lagrange interpolation, smooth enough for bends and vibrato. */
		read(delay) {
			const whole = Math.floor(delay)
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
			this.delay += (this.target - this.delay) * 0.004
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
			this.stiffness = 0
			this.wound = false
			this.fret = 0
			this.note = null
			/** The note as it was asked for, before folding into the guitar's range */
			this.source = null
			this.channel = 0
			this.held = false
			this.releasing = false
			this.stopping = false
			this.chord = null
			this.plucked = 0
			this.glide = 0
			this.last = 0
			this.peak = 0
			this.energy = 0
			this.loopGain = 0
			this.pickupDelay = 2
			this.panLeft = 1
			this.panRight = 1
		}
		get pitch() {
			return (this.note ?? this.open) + this.offset
		}
		get exciting() {
			return this.excitationIndex < this.excitationLength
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
			this.chord = null
			this.lastDirection = -1
			this.lastChordTime = -Infinity
			this.bends = new Float32Array(CHANNELS)
			this.vibratos = new Float32Array(CHANNELS)
			this.gains = new Float32Array(CHANNELS).fill(1)
			this.vibratoPhase = 0
			this.coupling = 0
			this.bridge = 0
			this.click = 0
			this.clickState = 0
			this.squeak = 0
			this.squeakFrequency = 2000
			this.squeakSweep = 1
			this.squeakFilter = new Biquad()
			this.modes = []
			this.modeHistory = [0, 0]
			this.directLeft = { high: 0, low: 0 }
			this.directRight = { high: 0, low: 0 }
			this.pickupLeft = new Biquad()
			this.pickupRight = new Biquad()
			this.cabinetLeft = new Biquad()
			this.cabinetRight = new Biquad()
			this.driveLeft = 0
			this.driveRight = 0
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
					this.gains[data.channel] = data.value
					return
				case "vibrato":
					this.vibratos[data.channel] = data.value
					return
			}
			data.time ??= currentTime
			if (this.eventIndex) {
				this.events = this.events.slice(this.eventIndex)
				this.eventIndex = 0
			}
			if (data.type === "on") {
				this.strum(data)
			} else if (data.type === "off") {
				// A release must never overtake its note when strumming delays the note
				for (const event of this.events) {
					if (
						event.type === "on" &&
						!event.applied &&
						event.note === data.note &&
						event.channel === data.channel &&
						event.time >= data.time
					) {
						data.time = event.time + 0.01
					}
				}
			}
			let index = this.events.length
			while (index > 0 && this.events[index - 1].time > data.time) {
				index--
			}
			this.events.splice(index, 0, data)
		}

		/** Spreads notes that arrive together across the strings like a pick sweeping the chord. */
		strum(data) {
			const settings = this.settings
			const group = this.chord
			if (group && Math.abs(data.time - group.time) <= CHORD_WINDOW) {
				group.members.push(data)
				if (group.members.length === 2) {
					this.lastDirection = group.direction
				}
			} else {
				const mode = settings?.strumDirection ?? "down"
				const direction =
					mode === "up"
						? -1
						: mode === "alternate" && data.time - this.lastChordTime < 1.5
							? -this.lastDirection
							: 1
				this.chord = { time: data.time, direction, members: [data] }
				this.lastChordTime = data.time
			}
			const chord = this.chord
			data.chord = chord
			data.jitter = (Math.random() - 0.5) * 0.3
			const spread = settings?.strum ?? 0
			if (spread <= 0 || chord.members.length < 2) {
				return
			}
			const order = [...chord.members].sort((a, b) => (a.note - b.note) * chord.direction)
			order.forEach((member, rank) => {
				member.rank = rank
				if (!member.applied) {
					member.time = chord.time + spread * Math.max(0, rank + member.jitter)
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
					string.stiffness = model.stiffness[course] * (string.offset ? 0.6 : 1)
					string.wound = model.wound[course] && string.offset === 0
					// Low strings sit a little to the left, as heard from in front of the player
					const pan = ((course / 5) * 2 - 1) * 0.45 * width
					string.panLeft = 1 - pan
					string.panRight = 1 + pan
					if (!string.held) {
						string.note = null
						string.fret = 0
					}
				}
			})
			if (!previous || previous.model !== model) {
				this.buildBody(model)
			}
			const pickup = model.pickup
			if (pickup) {
				this.pickupLeft.set("lowpass", pickup.frequency, pickup.q)
				this.pickupRight.set("lowpass", pickup.frequency, pickup.q)
			}
			this.cabinetLeft.set("lowpass", 4600, 0.9)
			this.cabinetRight.set("lowpass", 4600, 0.9)
			for (const string of this.strings) {
				this.tune(string)
			}
		}

		buildBody(model) {
			this.modes = model.body.modes.map((mode, index) => {
				const filter = new Biquad().set("bandpass", mode.frequency, mode.q)
				// Mirrored weights give the two channels different body colours, like a pair of microphones
				const even = index % 2 === 0
				return {
					filter,
					left: mode.gain * (even ? 1 : 0.55),
					right: mode.gain * (even ? 0.6 : 1)
				}
			})
		}

		/** Sets each polarisation's delay and loss for the string's current pitch and damping. */
		tune(string, immediate = false) {
			const settings = this.settings
			if (!settings) {
				return
			}
			const model = settings.model
			const fretted = string.note !== null
			const bend = fretted ? this.bends[string.channel] : 0
			const vibrato = fretted
				? this.vibratos[string.channel] * (0.5 + 0.5 * Math.sin(this.vibratoPhase))
				: 0
			const cents = bend * 100 + vibrato + string.glide + string.detune
			const frequency = midiFrequency(string.pitch) * 2 ** (cents / 1200)
			const palm = settings.palmMute
			let decay = model.sustain * settings.sustain * Math.sqrt(110 / frequency)
			decay *= 1 - 0.93 * palm
			let loss =
				(0.05 + (1 - clamp(model.brightness + settings.brightness - 0.5, 0, 1)) * 0.55) *
				(110 / frequency) ** 0.85
			loss += (0.85 - loss) * palm * 0.8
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
				string.stiffness,
				decay,
				immediate
			)
			// The vertical plane loses more energy into the bridge, so the decay has two slopes
			const vertical = this.tunePlane(
				string.v,
				frequency * 2 ** (model.polarisationDetune / 1200),
				loss,
				string.stiffness,
				decay * 0.55,
				immediate
			)
			string.loopGain = Math.max(horizontal, vertical)
			string.pickupDelay = Math.max(
				2,
				((model.pickup?.position ?? 0) * sampleRate) / frequency
			)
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

		/** Chooses the string and fret for a note the way a player's fretting hand would. */
		assign(note, chord) {
			const settings = this.settings
			const frets = Math.max(0, settings.model.frets - settings.capo)
			const opens = this.courses.map(({ main }) => main.open)
			const lowest = Math.min(...opens)
			const highest = Math.max(...opens) + frets
			// The guitar cannot reach these notes, so play them an octave inside its range
			while (note < lowest) {
				note += 12
			}
			while (note > highest) {
				note -= 12
			}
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
				if (string.held) {
					cost += chord && string.chord === chord ? 1000 : 40
				} else if (string.energy > 0.01) {
					cost += 0.3
				}
				if (cost < bestCost) {
					bestCost = cost
					best = { course, fret, index }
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
					const placed = this.assign(event.note, event.chord)
					if (!placed) {
						break
					}
					const rank = event.rank ?? 0
					// The pick loses a little energy to each string it sweeps through
					const velocity =
						event.velocity * (settings.strum > 0 ? Math.max(0.7, 1 - rank * 0.04) : 1)
					const { main, partner } = placed.course
					this.pluck(main, placed.note, velocity, event, 0)
					main.source = event.note
					if (partner) {
						// The pick reaches the thinner octave string of a course a moment earlier or later
						const delay = Math.round(sampleRate * 0.0025 * (0.7 + Math.random() * 0.6))
						this.pluck(partner, placed.note, velocity * 0.75, event, delay)
						partner.source = event.note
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
			}
		}

		pluck(string, note, velocity, event, delay) {
			const settings = this.settings
			const pluck = settings.pluck
			const ringing = string.energy > 1e-3
			const previousFret = string.note === null ? 0 : string.fret
			string.note = note
			string.fret = note - string.open
			string.channel = event.channel
			string.chord = event.chord
			string.held = true
			string.releasing = false
			string.stopping = false
			string.plucked = currentTime
			const palm = settings.palmMute
			const hardness = clamp(
				pluck.hardness * (0.55 + 0.45 * velocity) * (1 - 0.5 * palm),
				0.02,
				1
			)
			// Tension rises with a big pluck, so the note starts a few cents sharp and settles
			string.glide = 10 * velocity * velocity * hardness * (string.wound ? 0.6 : 1)
			string.contact = ringing ? 1 - 0.65 * hardness : 1
			this.tune(string, true)

			const period = sampleRate / midiFrequency(string.pitch)
			const length = clamp(Math.round(period), 4, string.excitation.length)
			const position = clamp(
				settings.pickPosition * (1 + (Math.random() - 0.5) * 0.12),
				2 / length,
				0.5
			)
			const split = Math.max(1, Math.round(position * length))
			const beta = split / length
			// Bridge force from a string released at the pick: a step whose
			// width nulls every harmonic with a node under the pick.
			const excitation = string.excitation
			const noise = pluck.noise
			const cutoff = 350 + 11000 * hardness * hardness
			const p = Math.exp((-TAU * cutoff) / sampleRate)
			let first = 0
			let second = 0
			let mean = 0
			for (let i = 0; i < length; i++) {
				const shape = (i < split ? 1 - beta : -beta) / Math.max(beta, 1 - beta)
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
			const angle = 0.3 + Math.random() * 0.35
			string.horizontal = Math.cos(angle)
			string.vertical = Math.sin(angle)

			this.click += pluck.click * velocity * 0.05 * (0.5 + hardness)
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
			this.chord = null
		}

		/** Runs every CONTROL_RATE samples: modulation, damping, coupling and sleep. */
		control() {
			this.vibratoPhase += (TAU * 5.4 * CONTROL_RATE) / sampleRate
			if (this.vibratoPhase > TAU) {
				this.vibratoPhase -= TAU
			}
			const glideDecay = Math.exp(-CONTROL_RATE / (0.09 * sampleRate))
			let awake = this.click > 1e-6 || this.squeak > 1e-6
			let loudest = 0
			for (const string of this.strings) {
				string.energy = string.peak
				string.peak = 0
				const active = string.energy > SILENCE || string.exciting
				if (active) {
					awake = true
				}
				if (
					(string.releasing || string.stopping) &&
					string.energy < FREE &&
					!string.exciting
				) {
					// The hand has damped the string; it hangs open and free to ring in sympathy again
					string.releasing = false
					string.stopping = false
					string.note = null
					string.fret = 0
					string.glide = 0
					string.h.clear()
					string.v.clear()
					this.tune(string, true)
				} else if (active) {
					string.glide *= glideDecay
					this.tune(string)
				}
				loudest = Math.max(loudest, string.loopGain)
			}
			// Coupling through the bridge stays below the gain that would let strings feed each other forever
			const others = Math.max(1, this.strings.length - 1)
			this.coupling =
				this.settings && loudest < 1
					? (this.settings.sympathetic * 0.5 * (1 - loudest)) / (2 * others)
					: 0
			if (this.squeak > 1e-6) {
				this.squeakFrequency = clamp(
					this.squeakFrequency * this.squeakSweep ** CONTROL_RATE,
					600,
					6000
				)
				this.squeakFilter.set("bandpass", this.squeakFrequency, 6)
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
			const strings = this.strings
			const gains = this.gains
			const modes = this.modes
			const bodyLevel = body.amount * settings.body
			const direct = body.direct
			const highpass = Math.exp((-TAU * body.highpass) / rate)
			const lowpass = Math.exp((-TAU * body.lowpass) / rate)
			const clickPole = Math.exp((-TAU * 1800) / rate)
			const clickDecay = Math.exp(-1 / (0.0015 * rate))
			const squeakDecay = Math.exp(-1 / (0.05 * rate))
			const drive = settings.drive
			const preGain = 1 + drive * drive * 60
			const bias = 0.25 * drive
			const biasOffset = Math.tanh(bias)
			const postGain = 0.45 * (1 - 0.5 * drive)
			const level = model.level
			const dcPole = 1 - (TAU * 18) / rate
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
				const bridge = this.bridge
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
					const feed = coupling * (bridge - string.last)
					const h = string.h.step(excite * string.horizontal + feed, contact)
					const v = string.v.step(excite * string.vertical + feed, contact)
					const out = h + v
					string.last = out
					sum += out
					let heard = out
					if (pickup) {
						// The pickup hears the string at its own position along it, not at the bridge
						heard -=
							string.h.read(string.pickupDelay) + string.v.read(string.pickupDelay)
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

				let noise = 0
				if (this.click > 1e-6) {
					const white = Math.random() * 2 - 1
					this.clickState = (1 - clickPole) * white + clickPole * this.clickState
					noise += (white - this.clickState) * this.click
					this.click *= clickDecay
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
				const l = this.directLeft
				const r = this.directRight
				l.high = (1 - highpass) * dryLeft + highpass * l.high
				r.high = (1 - highpass) * dryRight + highpass * r.high
				l.low = (1 - lowpass) * (dryLeft - l.high) + lowpass * l.low
				r.low = (1 - lowpass) * (dryRight - r.high) + lowpass * r.low
				let outLeft = l.low * direct + resonanceLeft * bodyLevel
				let outRight = r.low * direct + resonanceRight * bodyLevel

				if (pickup) {
					outLeft = this.pickupLeft.process(outLeft)
					outRight = this.pickupRight.process(outRight)
				}
				if (drive > 0) {
					// A valve stage clips asymmetrically, adding even harmonics, then a speaker cabinet rolls off the fizz
					this.driveLeft = 0.995 * this.driveLeft + 0.005 * outLeft
					this.driveRight = 0.995 * this.driveRight + 0.005 * outRight
					outLeft = Math.tanh((outLeft - this.driveLeft) * preGain + bias) - biasOffset
					outRight = Math.tanh((outRight - this.driveRight) * preGain + bias) - biasOffset
					outLeft = this.cabinetLeft.process(outLeft) * postGain
					outRight = this.cabinetRight.process(outRight) * postGain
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
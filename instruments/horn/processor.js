// Self-contained so AudioBus can register the same processor in live and offline contexts.
export default function registerHornProcessor(config) {
	const tau = 2 * Math.PI
	const rate = sampleRate
	const modes = 18
	const channelState = () => ({
		bend: 0,
		pressure: 0,
		mod: 0,
		breath: 1,
		volume: 1,
		expression: 1
	})
	const decay = (seconds) => 1 - Math.exp(-1 / (rate * seconds))
	const release = decay(0.026)
	const smooth = decay(0.006)
	const dc = decay(1 / (tau * 28))
	const hiss = decay(1 / (tau * 5500))
	// Smooth-rectifier knee for the lip gap, squared: a 0.02 knee leaves 0.01 of gap
	// at closure and is within 0.3% of the hard cutoff once 0.1 past it.
	const soft = 4e-4
	// Breath turbulence level at unit flow^1.5, plus extra during the tongue attack.
	const noiseBase = 0.028
	const noiseChiff = 0.16
	const muteFade = 1 / (0.02 * rate)
	// Mute radiation EQ, after pms trumpet.rs (MIT/Apache-2.0). Sections are
	// [type, Hz, Q, dB, minimum Hz] with Hz scaled by bell size, then an output gain
	// (pms gains raised, Harmon less so as it is hot at 2 kHz, to hold the old mutes loudness).
	const mutes = {
		Straight: {
			gain: 0.87,
			eq: [
				["hp", 550, 0.71, 0, 120],
				["peak", 1150, 2.5, -8],
				["peak", 2800, 1.8, 7.2],
				["peak", 4800, 3, 4.2]
			]
		},
		Cup: {
			gain: 0.7,
			eq: [
				["hp", 320, 0.71, 0, 100],
				["peak", 1000, 1.4, 4.2],
				["peak", 2100, 2.2, -6.2],
				["lp", 2600, 0.75]
			]
		},
		// The stem-out Harmon: thin, nasal and bright.
		Harmon: {
			gain: 0.55,
			eq: [
				["hp", 1050, 0.88, 0, 240],
				["peak", 1950, 3.7, 9],
				["peak", 4300, 3.1, 6.8],
				["lp", 6800, 0.71]
			]
		}
	}
	// RBJ biquad coefficients, normalised: [b0, b1, b2, a1, a2].
	function biquad(type, hz, q, db) {
		const w = (tau * hz) / rate
		const cos = Math.cos(w)
		const alpha = Math.sin(w) / (2 * q)
		const a = 10 ** (db / 40)
		const a0 = type === "peak" ? 1 + alpha / a : 1 + alpha
		const b =
			type === "hp"
				? [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2]
				: type === "lp"
					? [(1 - cos) / 2, 1 - cos, (1 - cos) / 2]
					: [1 + alpha * a, -2 * cos, 1 - alpha * a]
		return [
			b[0] / a0,
			b[1] / a0,
			b[2] / a0,
			(-2 * cos) / a0,
			(type === "peak" ? 1 - alpha / a : 1 - alpha) / a0
		]
	}
	// Run one sample through four cascaded biquads (transposed direct form II).
	function cascade(eq, state, x) {
		for (let i = 0; i < 4; i++) {
			const k = i * 5
			const z = i * 2
			const y = eq[k] * x + state[z]
			state[z] = eq[k + 1] * x - eq[k + 3] * y + state[z + 1]
			state[z + 1] = eq[k + 2] * x - eq[k + 4] * y
			x = y
		}
		return x
	}
	// A player's slow, random drift: smoothed noise with unit standard deviation.
	function drift(seconds) {
		const step = 16 / (rate * seconds)
		const scale = Math.sqrt((3 * (2 - step)) / step)
		let value = 0
		return () => {
			value += step * (Math.random() * 2 - 1 - value)
			return value * scale
		}
	}
	// Open B-flat partials, in concert MIDI pitch. Choose the shortest valve
	// extension that reaches the note and compensate for natural intonation.
	const open = [0, 46, 58, 65, 70, 74, 77, 80, 82, 84, 86, 88, 89]
	function partial(note) {
		let n = 2
		while (n < open.length - 1 && open[n] < note) n++
		return n
	}
	class Horn extends AudioWorkletProcessor {
		constructor() {
			super()
			this.channels = Array.from({ length: 16 }, channelState)
			this.queue = []
			this.held = []
			this.real = new Float64Array(modes)
			this.imag = new Float64Array(modes)
			this.cos = new Float64Array(modes)
			this.sin = new Float64Array(modes)
			this.drive = new Float64Array(modes)
			this.eq = new Float64Array(20)
			this.eqState = new Float64Array(8)
			this.bell = new Float64Array(20)
			this.bellState = new Float64Array(8)
			this.pitchDrift = drift(0.07)
			this.airDrift = drift(0.04)
			this.mute = "Open"
			this.muteKey = ""
			this.muteMix = this.muteTarget = this.muteGain = 0
			this.phase = 0
			this.pitch = 58
			this.gain = 1
			this.reset()
			this.port.onmessage = ({ data }) => {
				if (data.type === "settings") {
					this.settings = data.value
					// Brilliance also opens the bell's top end, by up to about an octave each way.
					const air = 2 ** (2 * (data.value.brilliance - 0.55))
					data.value.profile.radiation.forEach(([type, hz, q, db], i) => {
						const corner = Math.min(rate * 0.44, type === "lp" ? hz * air : hz)
						this.bell.set(biquad(type, corner, q, db), i * 5)
					})
				} else if (data.type === "destroy" || data.type === "panic") {
					this.queue.length = this.held.length = 0
					this.reset()
					this.done = data.type === "destroy"
				} else {
					let index = this.queue.length
					while (index && this.queue[index - 1].time > data.time) index--
					this.queue.splice(index, 0, data)
				}
			}
		}
		reset() {
			this.real.fill(0)
			this.imag.fill(0)
			this.eqState.fill(0)
			this.bellState.fill(0)
			this.air = this.x = this.y = this.back = this.mean = 0
			this.noise = this.front = this.age = 0
			this.active = false
		}
		event(e) {
			const previousVoice = this.held[this.held.length - 1]
			const c = this.channels[e.channel]
			const same = (n) => n.channel === e.channel && n.number === e.number
			if (e.type === "cc") {
				switch (e.number) {
					case 1:
						c.mod = e.value
						break
					case 2:
						c.breath = e.value
						break
					case 7:
						c.volume = e.value
						break
					case 11:
						c.expression = e.value
						break
					case 121:
						this.channels[e.channel] = channelState()
						break
					case 120:
					case 123:
						this.held = this.held.filter((n) => n.channel !== e.channel)
						if (e.number === 120 && this.voice?.channel === e.channel) this.reset()
						break
				}
			} else if (e.type === "poly") {
				const note = this.held.find(same)
				if (note) note.pressure = e.value
			} else if (e.type === "on" || e.type === "off") {
				this.held = this.held.filter((n) => !same(n))
				if (e.type === "on") {
					if (!this.held.length || this.settings.style === "Staccato") {
						this.pitch = e.number
						this.age = 0
						this.x = 0.055
						this.y = 0
						this.air *= 0.28
					} else if (this.settings.profile.slide < 0.03) {
						// Valved brass briefly dips airflow across a valve or partial change.
						this.air *= 0.84
					}
					this.held.push(e)
				}
			} else c[e.type] = e.value
			if (this.held.length) {
				this.voice = this.held[this.held.length - 1]
				// Articulate the next note even when the player keeps blowing through a slur.
				if (this.voice !== previousVoice) this.noteAge = 0
				this.active = true
			} else if (previousVoice) this.releaseAge = 0
			this.countdown = 0
		}
		tune(c, s) {
			const v = this.voice
			const model = s.profile
			this.phase = (this.phase + (tau * 5.35 * 16) / rate) % tau
			let pressure = 1
			let attack = 1
			let slide = model.slide
			let bend = 0
			let depth = s.vibrato + c.mod
			let brightness = s.brilliance
			this.release = release
			this.jetScale = 1
			const t = this.noteAge
			switch (s.style) {
				case "Lyrical":
					attack = 1.8
					slide *= 1.7
					depth += 0.28 * Math.min(1, this.age * 2)
					brightness *= 0.65
					this.release = decay(0.043)
					break
				case "Marcato":
					attack = 0.42
					pressure = 0.82 + 0.65 * Math.exp(-t * 16)
					brightness += 0.3 * Math.exp(-t * 8)
					break
				case "Staccato":
					attack = 0.4
					pressure = t < 0.105 ? 1 : 0
					this.release = decay(0.012)
					break
				case "Jazz scoop":
					bend = -1.8 * Math.exp(-t * 19)
					break
				case "Fall-off":
					if (!this.held.length) {
						bend = -Math.min(12, 48 * this.releaseAge)
						this.release = decay(0.085)
					}
					break
				case "Swell":
					pressure =
						0.3 + 0.8 * Math.sin((Math.min(1, this.age / 0.75) * Math.PI) / 2) ** 2
					break
				case "Flutter tongue":
					pressure = 0.72 + 0.28 * Math.cos(tau * 24 * this.age)
					attack = 0.22
					this.release = decay(0.005)
					break
				case "Growl": {
					// A second, drifting vibration modulates the air jet and lip frequency.
					const vibration = Math.sin(tau * 73 * this.age + Math.sin(tau * 4 * this.age))
					bend = 0.55 * vibration
					this.jetScale = 0.8 + 0.2 * vibration
					brightness += 0.2
					break
				}
			}
			this.brilliance = Math.min(1, brightness)
			const vibrato = depth * Math.min(1, this.age * 3) * Math.sin(this.phase)
			const target =
				v.number +
				c.bend +
				bend +
				0.24 * vibrato +
				0.45 * (s.tension - 0.5) -
				0.19 * Math.exp(-this.age * 75)
			this.pitch += (target - this.pitch) * (1 - Math.exp(-16 / (rate * slide)))
			// Low notes wander furthest, as the lips have more mass to steady.
			const wander =
				0.013 * (1 + 2 ** ((model.root + 6 - this.pitch) / 6)) * this.pitchDrift()
			const hz = Math.min(rate * 0.18, 440 * 2 ** ((this.pitch + wander - 69) / 12))
			const rootHz = 440 * 2 ** ((model.root - 69) / 12)
			// The bore pulls the lips about half a hertz sharp, less so on higher partials.
			const pull = 0.52 * Math.exp((-0.17 * hz) / rootHz)
			const angle = (tau * (hz - pull)) / rate
			this.lipCos = Math.cos(angle)
			this.lipSin = Math.sin(angle)
			const selected = partial(v.number + 46 - model.root)
			// Approximate input impedance as parallel damped modes. Each complex
			// pole has unit peak response, with increasing loss up the bore.
			for (let i = 0; i < modes; i++) {
				const f = (hz * (i + 1)) / selected
				const r = Math.exp((-Math.PI * (13 + 0.024 * f)) / rate)
				this.cos[i] = r * Math.cos((tau * f) / rate)
				this.sin[i] = r * Math.sin((tau * f) / rate)
				this.drive[i] =
					f < rate * 0.44 ? (2 * (1 - r)) / (1 + (f / model.resonance) ** 2) : 0
			}
			this.targetAir = this.held.length
				? Math.min(
						1.12,
						s.breath *
							pressure *
							c.breath *
							(0.24 + 0.91 * v.velocity + 0.38 * (v.pressure ?? c.pressure))
					)
				: 0
			this.attack = decay(
				attack * model.attack * (0.003 + 0.024 * (1 - s.tongue * v.velocity))
			)
			// Blowing harder and playing higher steepen the pressure front travelling down
			// the bore, so its bandwidth in Hz grows with level and register. Dividing by
			// pitch turns that into the closing speed of the lip pulse within each cycle.
			const p = Math.max(0.05, this.air * this.jetScale)
			const register = Math.max(0.5, hz / rootHz)
			const front = Math.min(
				rate * 0.25,
				model.front *
					p ** model.growth *
					register ** (model.tilt ?? 0) *
					2 ** (2.5 * (this.brilliance - 0.55))
			)
			this.closing = front / (hz * Math.sqrt(Math.max(0.03, 1.05 * p - 0.021)))
			this.cutoff = decay(1 / (tau * front * model.smoothing))
			this.level =
				model.level * Math.max(0.25, p) ** model.dynamics * (1 + 0.025 * this.airDrift())
			this.tuneMute(s.mute in mutes ? s.mute : "Open", model)
		}
		// Fade the old mute out before swapping filters so the change does not click.
		tuneMute(want, model) {
			const key = want + model.resonance
			if (key !== this.muteKey && this.muteMix <= 0) {
				this.muteKey = key
				this.mute = want
				this.eqState.fill(0)
				if (want !== "Open") {
					const sc = Math.sqrt(model.resonance / 2100)
					const top = rate * 0.44
					mutes[want].eq.forEach(([type, hz, q, db, low = 0], i) => {
						this.eq.set(
							biquad(type, Math.min(top, Math.max(low, hz * sc)), q, db),
							i * 5
						)
					})
					this.muteGain = mutes[want].gain
				}
			}
			this.muteTarget = key === this.muteKey && want !== "Open" ? 1 : 0
		}
		sample() {
			const s = this.settings
			const c = this.channels[this.voice.channel]
			if (this.countdown-- <= 0) {
				this.tune(c, s)
				this.countdown = 15
			}
			this.age += 1 / rate
			this.noteAge += 1 / rate
			if (!this.held.length) this.releaseAge += 1 / rate
			this.gain += smooth * (c.volume * c.expression - this.gain)
			this.air +=
				(this.targetAir - this.air) *
				(this.targetAir > this.air ? this.attack : this.release)
			const p = this.air * this.jetScale
			if (p < 0.00002 && !this.held.length) {
				this.reset()
				return 0
			}
			// Reduced lip oscillator. Breath supplies negative damping, limited
			// by tissue displacement. Returning pressure acts on the lip velocity.
			const noise = Math.random() * 2 - 1
			this.noise += hiss * (noise - this.noise)
			const { x, y } = this
			const growth = 1 + (420 * (1.05 * p - x * x - y * y) - 9) / rate
			this.x =
				growth * (x * this.lipCos - y * this.lipSin) +
				(24 * this.back + 11 * this.noise * p) / rate
			this.y = growth * (y * this.lipCos + x * this.lipSin)
			// Unilateral closure and pressure-dependent jet speed. Narrowing
			// the opening at high pressure enriches the upper harmonics.
			// Smooth rectifier (after pms trumpet.rs, MIT/Apache-2.0) so the lip
			// closure has a rounded knee instead of an aliasing corner.
			const h = this.x + 0.24 - p * (0.31 + 0.18 * this.brilliance)
			const gap = 0.5 * (h + Math.sqrt(h * h + soft))
			// The lips snap shut from their widest point, once per cycle.
			const closure = 1 - s.profile.snap * Math.tanh(this.y * this.closing)
			const jetArea = gap * closure * (0.55 + gap * gap * (0.4 + 0.85 * p))
			const lipFlow = jetArea * Math.sqrt(Math.max(0, p - 0.32 * this.back))
			// Turbulence scales with the flow that carries it (after pms trumpet.rs,
			// MIT/Apache-2.0), plus a brief tongue-release air burst during note onset.
			const limit = 0.7 * lipFlow
			const onsetChiff =
				(noise - this.noise) * 0.055 * p * s.tongue * Math.exp(-this.age * 85)
			const flow =
				lipFlow +
				onsetChiff +
				Math.max(
					-limit,
					Math.min(
						limit,
						this.noise *
							lipFlow *
							Math.sqrt(lipFlow) *
							(noiseBase + noiseChiff * s.tongue * Math.exp(-this.age * 90))
					)
				)
			this.mean += dc * (flow - this.mean)
			const source = flow - this.mean
			let pressure = 0
			for (let j = 0; j < modes; j++) {
				const a = this.real[j],
					b = this.imag[j]
				this.real[j] = this.cos[j] * a - this.sin[j] * b + this.drive[j] * source
				this.imag[j] = this.sin[j] * a + this.cos[j] * b
				pressure += this.real[j]
			}
			this.back = Math.tanh(pressure)
			// The bell reflects low frequencies and radiates the rest, so the bore's strong
			// fundamental is heard far less than the formant near the bell cutoff.
			const wave = this.back + s.profile.direct * source
			this.front += this.cutoff * (wave - this.front)
			let out = this.level * cascade(this.bell, this.bellState, this.front)
			if (this.mute !== "Open") {
				const wet = cascade(this.eq, this.eqState, out)
				out += this.muteMix * (wet * this.muteGain - out)
			}
			out = 0.9 * Math.tanh(out) * this.gain
			this.muteMix += Math.max(-muteFade, Math.min(muteFade, this.muteTarget - this.muteMix))
			return out
		}
		process(_, outputs) {
			if (this.done) return false
			const out = outputs[0][0]
			for (let i = 0; i < out.length; i++) {
				while (this.queue.length && this.queue[0].time <= currentTime + i / rate)
					this.event(this.queue.shift())
				out[i] = this.active ? this.sample() : 0
			}
			return true
		}
	}
	registerProcessor(config.name, Horn)
}
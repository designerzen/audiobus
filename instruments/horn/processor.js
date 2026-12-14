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
			this.phase = 0
			this.pitch = 58
			this.gain = 1
			this.reset()
			this.port.onmessage = ({ data }) => {
				if (data.type === "settings") this.settings = data.value
				else if (data.type === "destroy" || data.type === "panic") {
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
			this.air = this.x = this.y = this.back = this.mean = 0
			this.low = this.high = this.noise = this.previous = this.age = 0
			this.active = false
		}
		event(e) {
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
					if (!this.held.length) {
						this.pitch = e.number
						this.age = 0
						this.x = 0.055
						this.y = 0
						this.air *= 0.28
					}
					this.held.push(e)
				}
			} else c[e.type] = e.value
			if (this.held.length) {
				this.voice = this.held[this.held.length - 1]
				this.active = true
			}
			this.countdown = 0
		}
		tune(c, s) {
			const v = this.voice
			this.phase = (this.phase + (tau * 5.35 * 16) / rate) % tau
			const vibrato = (s.vibrato + c.mod) * Math.min(1, this.age * 3) * Math.sin(this.phase)
			const target =
				v.number +
				c.bend +
				0.24 * vibrato +
				0.45 * (s.tension - 0.5) -
				0.19 * Math.exp(-this.age * 75)
			this.pitch += (target - this.pitch) * (1 - Math.exp(-16 / (rate * s.profile.slide)))
			const hz = Math.min(rate * 0.18, 440 * 2 ** ((this.pitch - 69) / 12))
			const angle = (tau * hz) / rate
			this.lipCos = Math.cos(angle)
			this.lipSin = Math.sin(angle)
			const model = s.profile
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
						1,
						s.breath *
							c.breath *
							(0.24 + 0.91 * v.velocity + 0.38 * (v.pressure ?? c.pressure))
					)
				: 0
			this.attack = decay(model.attack * (0.003 + 0.024 * (1 - s.tongue * v.velocity)))
			this.cutoff = decay(
				1 /
					(tau *
						(s.mute === "Cup"
							? model.resonance * 0.69
							: model.resonance * (1 + 2.76 * s.brilliance)))
			)
			this.bell = decay(
				1 /
					(tau *
						(model.bell * (s.mute === "Straight" ? 3.46 : s.mute === "Cup" ? 1.59 : 1)))
			)
		}
		sample() {
			const s = this.settings
			const c = this.channels[this.voice.channel]
			if (this.countdown-- <= 0) {
				this.tune(c, s)
				this.countdown = 15
			}
			this.age += 1 / rate
			this.gain += smooth * (c.volume * c.expression - this.gain)
			this.air +=
				(this.targetAir - this.air) * (this.targetAir > this.air ? this.attack : release)
			const p = this.air
			if (p < 0.00002 && !this.held.length) {
				this.reset()
				return 0
			}
			// Reduced lip oscillator. Breath supplies negative damping, limited
			// by tissue displacement. Returning pressure acts on the lip velocity.
			const noise = Math.random() * 2 - 1
			const { x, y } = this
			const growth = 1 + (420 * (1.05 * p - x * x - y * y) - 9) / rate
			this.x =
				growth * (x * this.lipCos - y * this.lipSin) +
				(24 * this.back + 3 * noise * p) / rate
			this.y = growth * (y * this.lipCos + x * this.lipSin)
			// Unilateral closure and pressure-dependent jet speed. Narrowing
			// the opening at high pressure enriches the upper harmonics.
			const gap = Math.max(0, this.x + 0.24 - p * (0.31 + 0.18 * s.brilliance))
			// Contact cuts off the jet more abruptly on the closing stroke.
			const closure =
				1 -
				s.profile.edge * (0.22 + 0.58 * p) * Math.tanh(this.y * (2 + 11 * p * s.brilliance))
			const jetArea = gap * closure * (0.55 + gap * gap * (0.4 + 0.85 * p))
			const flow = jetArea * Math.sqrt(Math.max(0, p - 0.32 * this.back))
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
			// Approximate wave steepening with a level-dependent time advance.
			const wave = this.back + 0.68 * source
			const steep =
				wave +
				(wave - this.previous) *
					wave *
					(rate / 48000) *
					s.profile.edge *
					(1 + 8 * s.brilliance) *
					p
			this.previous = wave
			this.noise += hiss * (noise - this.noise)
			const jet = this.noise * p * (0.009 + 0.11 * s.tongue * Math.exp(-this.age * 130))
			this.low += this.cutoff * (steep + jet - this.low)
			this.high += this.bell * (this.low - this.high)
			return 0.78 * this.gain * Math.tanh(1.12 * (this.low - this.high))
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
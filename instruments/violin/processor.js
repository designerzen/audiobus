// Host of the Faust bowed strings of https://github.com/sletz/faust-violin (MIT, Stéphane Letz, GRAME).
// The physics and the player run in the WebAssembly module; this fires the module's events, following
// noteOn, noteOff and onMidi of the original page.
// Self-contained so AudioBus can register the same processor in live and offline contexts.
export default function registerViolinProcessor(config) {
	const rate = sampleRate
	const block = 128
	// Event types and event slots per sample of dsp/bowedstrings.lib
	const NOTE = 0
	const LIFT = 1
	const DYNAMIC = 2
	const PLUCK = 5
	const TREMOLO = 6
	const slots = 8
	const slotFields = ["type", "a", "b", "c", "d", "e", "neg", "n"]
	// Output that is 1 while nothing sounds, after the stereo pair and the values the page displays
	const idleOutput = 24
	const tremoloRate = 11
	const compass = 45
	const bendInterval = Math.round(rate * 0.02)
	const depthControl = "Left_hand/Vibrato_depth"
	const volumeControl = "Instrument/Volume"
	const channelState = () => ({
		bend: 0,
		pressure: 0,
		mod: 0,
		breath: 1,
		volume: 1,
		expression: 1
	})

	class Program {
		constructor({ module, size, controls }) {
			const { atan, cos, exp, log, pow, sin, tanh } = Math
			const env = {
				_atan: atan,
				_cos: cos,
				_exp: exp,
				_log: log,
				_pow: pow,
				_sin: sin,
				_tanh: tanh
			}
			if (WebAssembly.Module.imports(module).some((entry) => entry.name === "memory")) {
				env.memory = new WebAssembly.Memory({ initial: 1 })
			}
			this.exports = new WebAssembly.Instance(module, { env }).exports
			this.controls = controls
			// The DSP state starts at address 0. The table of output pointers and then the
			// double precision output buffers follow it.
			const memory = this.exports.memory ?? env.memory
			const count = this.exports.getNumOutputs(0)
			this.table = Math.ceil(size / 4) * 4
			const start = Math.ceil((this.table + count * 4) / 8) * 8
			const missing = start + count * block * 8 - memory.buffer.byteLength
			if (missing > 0) {
				memory.grow(Math.ceil(missing / 65536))
			}
			const pointers = new Uint32Array(memory.buffer, this.table, count)
			this.outputs = Array.from({ length: count }, (_, i) => {
				pointers[i] = start + i * block * 8
				return new Float64Array(memory.buffer, pointers[i], block)
			})
			this.exports.init(0, rate)
		}
		set(name, value) {
			const index = this.controls[name]
			if (index !== undefined) {
				this.exports.setParamValue(0, index, value)
			}
		}
		compute(frames) {
			this.exports.compute(0, frames, this.table, this.table)
		}
	}

	class Violin extends AudioWorkletProcessor {
		constructor({ processorOptions }) {
			super()
			this.program = new Program(processorOptions.program)
			this.low = processorOptions.low
			this.slotNames = Array.from({ length: slots }, (_, k) =>
				slotFields.map((field) => `Port/ev${k}_${field}`)
			)
			this.fired = new Array(slots).fill(0)
			this.channels = Array.from({ length: 16 }, channelState)
			this.queue = []
			this.events = []
			this.held = []
			this.bowing = false
			this.pitch = 0
			this.sinceBend = 0
			// Samples to keep computing after a change, for the module to leave its idle state
			this.awake = 0
			this.finishing = false
			this.settings = processorOptions.settings
			this.applyControls()
			this.port.onmessage = ({ data }) => this.receive(data)
		}
		get top() {
			return this.held[this.held.length - 1]
		}
		receive(data) {
			if (data.type === "settings") {
				const changed = data.value.style !== this.settings.style
				this.settings = data.value
				this.applyControls()
				if (changed && this.bowing) {
					if (this.settings.style === "Pizzicato") {
						this.lift()
					} else {
						this.fire(TREMOLO, this.tremolo())
					}
				}
			} else if (data.type === "panic" || data.type === "destroy") {
				this.queue = []
				this.held = []
				this.lift()
				this.finishing ||= data.type === "destroy"
			} else {
				let index = this.queue.length
				while (index && this.queue[index - 1].time > data.time) {
					index--
				}
				this.queue.splice(index, 0, data)
			}
		}
		fire(type, a = 0, b = 0, c = 0) {
			// String chosen by the player, no second note, and no score playing
			this.events.push([type, a, b, c, -1, 0, 1])
			this.awake = rate / 10
		}
		lift() {
			if (this.bowing) {
				this.fire(LIFT, 0.07)
			}
			this.bowing = false
		}
		tremolo() {
			return this.settings.style === "Tremolo" ? tremoloRate : 0
		}
		applyControls() {
			const { controls } = this.settings
			const { mod, volume } = this.channels[this.top?.channel ?? this.lastChannel ?? 0]
			for (const name in controls) {
				this.program.set(name, controls[name])
			}
			this.program.set(depthControl, Math.min(100, controls[depthControl] + mod * 60))
			// The model squares its volume knob.
			this.program.set(volumeControl, controls[volumeControl] * Math.sqrt(volume))
			this.awake = rate / 10
		}
		// Notes outside the four strings move by octaves into the compass of the instrument.
		pitchOf(voice) {
			let { number } = voice
			while (number < this.low) {
				number += 12
			}
			while (number > this.low + compass) {
				number -= 12
			}
			return number + this.channels[voice.channel].bend
		}
		dynamic(voice) {
			const c = this.channels[voice.channel]
			const pressure = voice.pressure ?? c.pressure
			return (
				Math.min(1.5, 0.35 + 1.1 * voice.velocity + 0.5 * pressure) *
				c.breath *
				c.expression
			)
		}
		// Slide the bowed string to another pitch without changing the bow stroke
		slur(pitch, glide) {
			this.fire(NOTE, pitch, 1, glide)
			this.pitch = pitch
			this.sinceBend = 0
		}
		play(voice) {
			const slurred = this.held.length > 1 && this.bowing
			const pitch = this.pitchOf(voice)
			if (this.settings.style === "Pizzicato") {
				this.bowing = false
				return this.fire(PLUCK, pitch, this.dynamic(voice))
			}
			this.fire(DYNAMIC, this.dynamic(voice), 0.02)
			this.fire(TREMOLO, this.tremolo())
			if (slurred) {
				return this.slur(pitch, 0.025 + 0.004 * Math.abs(pitch - this.pitch))
			}
			this.fire(NOTE, pitch, 0, 0.04)
			this.pitch = pitch
			this.sinceBend = 0
			this.bowing = true
		}
		event(e) {
			const same = (note) => note.channel === e.channel && note.number === e.number
			if (e.type === "on") {
				this.held = this.held.filter((note) => !same(note))
				this.held.push(e)
				if (this.lastChannel !== e.channel) {
					this.lastChannel = e.channel
					this.applyControls()
				}
				return this.play(e)
			}
			if (e.type === "off") {
				return this.release(same)
			}
			const c = this.channels[e.channel]
			if (e.type === "poly") {
				const note = this.held.find(same)
				if (note) {
					note.pressure = e.value
				}
			} else if (e.type === "cc") {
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
						// Reset All Controllers leaves channel volume alone.
						this.channels[e.channel] = { ...channelState(), volume: c.volume }
						break
					case 120:
					case 123:
						return this.release((note) => note.channel === e.channel)
				}
				this.applyControls()
			} else {
				c[e.type] = e.value
			}
			if (this.bowing && this.top?.channel === e.channel && e.type !== "bend") {
				this.fire(DYNAMIC, this.dynamic(this.top), 0.03)
			}
		}
		release(matches) {
			const previous = this.top
			this.held = this.held.filter((note) => !matches(note))
			if (!this.held.length) {
				this.lift()
			} else if (this.bowing && this.top !== previous) {
				this.fire(DYNAMIC, this.dynamic(this.top), 0.03)
				this.slur(this.pitchOf(this.top), 0.035)
			}
		}
		// Follow the pitch wheel in short slides, as the model takes a new pitch only with a finger
		followBend() {
			if (!this.bowing || !this.held.length || this.sinceBend < bendInterval) {
				return
			}
			const pitch = this.pitchOf(this.top)
			if (Math.abs(pitch - this.pitch) > 0.005) {
				this.slur(pitch, 0.02)
			}
		}
		process(_, [out]) {
			const { program } = this
			const [left, right = left] = out
			for (let i = 0; i < left.length;) {
				const now = currentTime + i / rate
				while (this.queue.length && this.queue[0].time <= now) {
					this.event(this.queue.shift())
				}
				this.followBend()
				this.events.splice(0, slots).forEach((event, k) => {
					event.forEach((value, j) => program.set(this.slotNames[k][j], value))
					program.set(this.slotNames[k][7], ++this.fired[k])
				})
				// Run to the next event, or to the end of the block. A sample takes one set of slots.
				let frames = Math.min(block, left.length - i)
				if (this.events.length) {
					frames = 1
				} else if (this.queue.length) {
					const wait = Math.ceil((this.queue[0].time - now) * rate)
					frames = Math.min(frames, Math.max(1, wait))
				}
				if (this.bowing || this.awake > 0) {
					program.compute(frames)
					const [l, r] = program.outputs
					for (let k = 0; k < frames; k++) {
						left[i + k] = l[k]
						right[i + k] = r[k]
					}
					this.awake -= frames
					if (this.awake <= 0 && !program.outputs[idleOutput][frames - 1]) {
						this.awake = 1
					}
				}
				this.sinceBend += frames
				i += frames
			}
			return !this.finishing || this.bowing || this.awake > 0
		}
	}
	registerProcessor(config.name, Violin)
}
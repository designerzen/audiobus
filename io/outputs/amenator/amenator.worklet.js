// Kept free of imports so the worklet loads as-is under any bundler
const REPORT_FRAMES = 1024

/** Record position (0-1 of the region) and fader gate over a scratch of progress 0-1. */
const SCRATCHES = {
	baby: (u) => [0.5 - 0.5 * Math.cos(u * Math.PI * 4), 1],
	chirp: (u) => [0.5 - 0.5 * Math.cos(u * Math.PI * 4), Math.sin(u * Math.PI * 4) > 0.15 ? 1 : 0],
	transformer: (u) => [u, Math.floor(u * 12) % 2 ? 0 : 1],
	tear: (u) => [
		u < 0.35 ? u * 2 : u < 0.6 ? 0.7 - (u - 0.35) * 1.4 : Math.max(0, 0.35 - (u - 0.6) * 0.875),
		1
	],
	spinback: (u) => [(1 - u) * (1 - u), 1 - u * 0.5],
	brake: (u) => [u * (2 - u) * 0.5, 1]
}

class AmenatorProcessor extends AudioWorkletProcessor {
	constructor() {
		super()
		this.slots = new Map()
		this.events = []
		this.voices = []
		this.drag = null
		this.duck = 0
		this.alive = true
		this.fadeFrames = Math.max(1, Math.round(sampleRate * 0.002))
		this.sinceReport = 0
		this.peak = 0
		this.reportedLevel = 0
		this.phase = 1
		this.held = [0, 0]
		this.rc = [0, 0]
		this.led = [
			[0, 0, 0, 0],
			[0, 0, 0, 0]
		]
		// State-variable filter (LP / BP) per channel for the bipolar DJ filter
		this.svf = [
			[0, 0],
			[0, 0]
		]
		this.mix = new Float32Array(4)
		this.sound = {
			machine: "a500",
			led: false,
			bits: 8,
			rate: 16574,
			width: 0.35,
			drive: 0,
			filter: 0
		}
		this.filterAmount = 0
		this.filterF = 0
		this.driveBoost = 1
		this.driveInvTanh = 1
		this.updateSoundCache()
		this.rcCoefficient = 1 - Math.exp((-2 * Math.PI * 4900) / sampleRate)
		const omega = (2 * Math.PI * 3275) / sampleRate
		const alpha = Math.sin(omega) / Math.SQRT2
		const a0 = 1 + alpha
		const b1 = (1 - Math.cos(omega)) / a0
		this.biquad = [b1 / 2, b1, b1 / 2, (-2 * Math.cos(omega)) / a0, (1 - alpha) / a0]
		this.port.onmessage = ({ data }) => {
			if (data.type === "sample") {
				this.slots.set(data.slot, { channels: data.channels, rate: data.sampleRate })
				this.voices = this.voices.filter((voice) => voice.slot !== data.slot)
				this.events = this.events.filter((event) => event.slot !== data.slot)
				if (this.drag?.slot === data.slot) {
					this.drag = null
				}
			} else if (data.type === "sound") {
				Object.assign(this.sound, data.sound)
				this.updateSoundCache()
			} else if (data.type === "play" || data.type === "scratch") {
				// A live chop takes precedence over the sequencer at the same boundary.
				if (data.group === "break") {
					const clash = (event) =>
						event.group === "break" && Math.abs(event.at - data.at) < 0.002
					if (!data.manual && this.events.some((event) => clash(event) && event.manual)) {
						return
					}
					if (data.manual) {
						this.events = this.events.filter((event) => !clash(event))
					}
				}
				let index = this.events.length
				while (index && this.events[index - 1].at > data.at) {
					this.events[index] = this.events[index - 1]
					index--
				}
				this.events[index] = data
			} else if (data.type === "drag") {
				this.setDrag(data)
			} else if (data.type === "stop") {
				this.events.length = 0
				this.drag = null
				for (const voice of this.voices) {
					this.release(voice)
				}
			} else if (data.type === "destroy") {
				this.alive = false
				this.events.length = 0
				this.voices.length = 0
				this.slots.clear()
			}
		}
	}
	setDrag(data) {
		const slot = this.slots.get(data.slot)
		if (!slot || !Number.isFinite(data.position)) {
			this.drag = null
			return
		}
		const target = data.position * slot.rate
		if (this.drag?.slot === data.slot) {
			this.drag.target = target
		} else {
			this.drag = { slot: data.slot, target, current: target, speed: 0 }
		}
	}
	release(voice) {
		voice.total = Math.min(voice.total, voice.age + this.fadeFrames)
	}
	start(event) {
		const slot = this.slots.get(event.slot)
		if (!slot) {
			return
		}
		const from = Math.max(0, event.start * slot.rate)
		const length = Math.min(slot.channels[0].length - from, event.length * slot.rate)
		const total = Math.round(event.duration * sampleRate)
		if (!(length > 1) || !(total > 0)) {
			return
		}
		// Paula channels are monophonic: a new chop cuts the previous one
		for (const voice of this.voices) {
			if (voice.group === event.group) {
				this.release(voice)
			}
		}
		this.voices.push({
			...event,
			group: event.type === "scratch" ? "scratch" : event.group,
			from,
			span: length,
			total,
			shapeFrames: total,
			decay: typeof event.decay === "number" ? event.decay : 1,
			age: 0,
			step: ((event.rate ?? 1) * slot.rate) / sampleRate,
			advance: ((event.speed ?? 1) * slot.rate) / sampleRate,
			grainFrames: Math.round((event.grain ?? 0) * sampleRate),
			source: slot
		})
	}
	read(slot, channel, position) {
		const data = slot.channels[channel] || slot.channels[0]
		const clamped = Math.max(0, Math.min(data.length - 1, position))
		const index = Math.floor(clamped)
		const next = Math.min(data.length - 1, index + 1)
		return data[index] + (data[next] - data[index]) * (clamped - index)
	}
	/** Source frame at an offset into the chop; overruns fold back rather than leak into the next. */
	at(voice, offset) {
		const span = voice.span - 1
		const folded = offset > span ? Math.max(0, span * 2 - offset) : Math.max(0, offset)
		return voice.from + (voice.reverse ? span - folded : folded)
	}
	/** Adds one frame of a voice into the mix; false once it has finished. */
	render(voice, mix) {
		if (voice.age >= voice.total) {
			return false
		}
		let gain =
			(voice.gain ?? 1) *
			Math.min(
				1,
				(voice.age + 1) / this.fadeFrames,
				(voice.total - voice.age) / this.fadeFrames
			)
		// Optional chop tightness / decay envelope
		if (voice.decay < 0.99 && voice.group === "break") {
			const progress = voice.age / voice.total
			if (progress > voice.decay) {
				const tail = (progress - voice.decay) / (1 - voice.decay)
				gain *= Math.max(0, (1 - tail) * (1 - tail))
			}
		}
		let first
		let second
		let blend = 1
		if (voice.type === "scratch") {
			const shape = SCRATCHES[voice.shape] ?? SCRATCHES.baby
			const [position, gate] = shape(voice.age / voice.shapeFrames)
			voice.gate = voice.gate === undefined ? gate : voice.gate + (gate - voice.gate) * 0.14
			gain *= voice.gate
			first = this.at(voice, position * (voice.span - 1))
		} else if (voice.grainFrames > 0) {
			// Cyclic timestretch as on early samplers, with smooth cosine grain crossfades
			const grain = voice.grainFrames
			const index = Math.floor(voice.age / grain)
			const phase = voice.age - index * grain
			const origin = index * grain * voice.advance
			if (origin >= voice.span) {
				return false
			}
			first = this.at(voice, origin + phase * voice.step)
			const fade = Math.min(Math.max(this.fadeFrames * 2, grain >> 2), grain >> 1)
			if (index > 0 && phase < fade) {
				blend = 0.5 - 0.5 * Math.cos((Math.PI * phase) / fade)
				second = this.at(
					voice,
					(index - 1) * grain * voice.advance + (grain + phase) * voice.step
				)
			}
		} else {
			const offset = voice.age * voice.step
			if (offset >= voice.span) {
				return false
			}
			first = this.at(voice, offset)
			gain *= Math.min(1, (voice.span - offset) / (this.fadeFrames * voice.step))
		}
		const pan = (voice.pan ?? 0) * this.sound.width
		for (let channel = 0; channel < 2; channel++) {
			let value = this.read(voice.source, channel, first)
			if (second !== undefined) {
				value = value * blend + this.read(voice.source, channel, second) * (1 - blend)
			}
			const side = channel ? 1 + Math.min(0, pan) : 1 - Math.max(0, pan)
			mix[voice.group === "break" ? channel : channel + 2] += value * gain * side
		}
		voice.position = first / voice.source.rate
		voice.age++
		return true
	}
	updateSoundCache() {
		const amount = this.sound.filter || 0
		this.filterAmount = Math.abs(amount) < 0.02 ? 0 : amount
		if (this.filterAmount !== 0) {
			const cutoff =
				amount < 0
					? 180 * Math.pow(100, 1 + amount) // 180 Hz .. 18 kHz
					: 45 * Math.pow(110, amount) // 45 Hz .. 5 kHz
			this.filterF = Math.min(
				0.82,
				2 * Math.sin((Math.PI * Math.min(cutoff, sampleRate * 0.42)) / sampleRate)
			)
		} else {
			this.filterF = 0
		}
		const drive = this.sound.drive || 0
		if (drive > 0.01) {
			this.driveBoost = 1 + drive * 3.5
			this.driveInvTanh = 1 / Math.tanh(this.driveBoost)
		} else {
			this.driveBoost = 0
			this.driveInvTanh = 1
		}
	}
	/** Bipolar DJ state-variable filter: negative = LP, positive = HP, near zero = bypass. */
	djFilter(channel, value) {
		const amount = this.filterAmount
		if (amount === 0) {
			return value
		}
		const state = this.svf[channel]
		const f = this.filterF
		const q = 0.72
		const hp = value - state[0] - q * state[1]
		state[1] += f * hp
		state[0] += f * state[1]
		return amount < 0 ? state[0] : hp
	}
	/** Overdrive, sample-and-hold at the Paula rate, 8-bit steps, then the machine's output filters. */
	paula(channel, value, latch) {
		const { machine, led, bits } = this.sound
		let sample = this.djFilter(channel, value)
		if (this.driveBoost > 0) {
			sample = Math.tanh(sample * this.driveBoost) * this.driveInvTanh
		}
		if (machine === "clean") {
			return sample
		}
		if (latch) {
			const clipped = Math.max(-1, Math.min(1, sample))
			this.held[channel] = bits === 8 ? Math.round(clipped * 127) / 127 : clipped
		}
		let out = this.held[channel]
		if (machine === "a500") {
			this.rc[channel] += (out - this.rc[channel]) * this.rcCoefficient
			out = this.rc[channel]
		}
		if (led) {
			const state = this.led[channel]
			const [b0, b1, b2, a1, a2] = this.biquad
			const result = b0 * out + b1 * state[0] + b2 * state[1] - a1 * state[2] - a2 * state[3]
			state[1] = state[0]
			state[0] = out
			state[3] = state[2]
			state[2] = result
			out = result
		}
		return out
	}
	process(_inputs, outputs) {
		if (!this.alive) {
			return false
		}
		const output = outputs[0]
		if (!output?.length) {
			return true
		}
		const mix = this.mix
		let consumed = 0
		for (let frame = 0; frame < output[0].length; frame++) {
			const now = currentTime + frame / sampleRate
			while (consumed < this.events.length && this.events[consumed].at <= now) {
				this.start(this.events[consumed++])
			}
			mix.fill(0)
			let scratching = Boolean(this.drag)
			for (let index = 0; index < this.voices.length; index++) {
				const voice = this.voices[index]
				if (!this.render(voice, mix)) {
					this.voices.splice(index--, 1)
				} else if (voice.group === "scratch") {
					scratching = true
				}
			}
			if (this.drag) {
				const slot = this.slots.get(this.drag.slot)
				const move = (this.drag.target - this.drag.current) / (sampleRate * 0.025)
				this.drag.current += move
				// A record that is not moving is silent
				const targetSpeed = Math.min(1, Math.abs((move * sampleRate) / slot.rate) * 4.5)
				this.drag.speed += (targetSpeed - this.drag.speed) * 0.15
				for (let channel = 0; channel < 2; channel++) {
					mix[channel + 2] +=
						this.read(slot, channel, this.drag.current) * this.drag.speed
				}
				this.drag.position = this.drag.current / slot.rate
			}
			// The break drops out under a scratch, as if the fader cut across to it
			this.duck += ((scratching ? 1 : 0) - this.duck) * 0.025
			this.phase += this.sound.rate / sampleRate
			const latch = this.phase >= 1
			if (latch) {
				this.phase %= 1
			}
			for (let channel = 0; channel < output.length; channel++) {
				const side = Math.min(1, channel)
				const outSample = this.paula(
					side,
					mix[side] * (1 - this.duck) + mix[side + 2],
					latch
				)
				output[channel][frame] = outSample
				const abs = Math.abs(outSample)
				if (abs > this.peak) {
					this.peak = abs
				}
			}
		}
		if (consumed) {
			this.events.copyWithin(0, consumed)
			this.events.length -= consumed
		}
		this.sinceReport += output[0].length
		if (this.sinceReport >= REPORT_FRAMES) {
			this.sinceReport = 0
			const voice = this.voices.findLast((voice) => voice.slot === "break")
			const position = this.drag?.slot === "break" ? this.drag.position : voice?.position
			const level = Math.round(Math.min(1, this.peak) * 100) / 100
			this.peak = 0
			if (position !== this.reported || level !== this.reportedLevel) {
				this.reported = position
				this.reportedLevel = level
				this.port.postMessage({ type: "position", position, level })
			}
		}
		return true
	}
}

registerProcessor("harmoneasy-amenator", AmenatorProcessor)
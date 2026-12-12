// Kept in this file so the worklet has no imports and loads as-is under any bundler
const samplerVelocityGain = (layer, velocity) => {
	if (velocity < layer.velocityLow || velocity > layer.velocityHigh) {
		return 0
	}
	const up =
		layer.fadeIn > layer.velocityLow
			? (velocity - layer.velocityLow) / (layer.fadeIn - layer.velocityLow)
			: 1
	const down =
		layer.velocityHigh > layer.fadeOut
			? (layer.velocityHigh - velocity) / (layer.velocityHigh - layer.fadeOut)
			: 1
	return Math.max(0, Math.min(1, up, down))
}

class LayeredSamplerProcessor extends AudioWorkletProcessor {
	constructor() {
		super()
		this.keys = new Map()
		this.voices = []
		this.events = []
		this.bends = new Map()
		this.alive = true
		this.port.onmessage = ({ data }) => {
			if (data.type === "layer") {
				const layers = this.keys.get(data.key) ?? []
				layers[data.index] = {
					...data.layer,
					channels:
						data.layer.channels === undefined
							? layers[data.index]?.channels
							: data.layer.channels
				}
				const layer = layers[data.index]
				if (layer.filter !== "off") {
					const cutoff = Math.min(sampleRate * 0.45, layer.cutoff)
					const w = (2 * Math.PI * cutoff) / sampleRate,
						cos = Math.cos(w),
						alpha = Math.sin(w) / (2 * layer.resonance),
						a0 = 1 + alpha
					const b =
						layer.filter === "highpass"
							? [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2]
							: layer.filter === "bandpass"
								? [alpha, 0, -alpha]
								: [(1 - cos) / 2, 1 - cos, (1 - cos) / 2]

					layer.b = b.map((value) => value / a0)
					layer.a1 = (-2 * cos) / a0
					layer.a2 = (1 - alpha) / a0
				}
				this.keys.set(data.key, layers)
			} else if (data.type === "panic" || data.type === "detach") {
				this.voices = this.voices.filter((voice) => voice.part !== data.part)
				this.events = this.events.filter((event) => event.part !== data.part)
				if (data.type === "detach") {
					this.bends.delete(data.part)
				}
			} else if (data.type === "destroy") {
				this.alive = false
				this.voices = []
				this.events = []
			} else {
				const time = Number.isFinite(data.time)
					? Math.max(currentTime, data.time)
					: currentTime
				// Most events arrive in order. Insert late arrivals after equal timestamps.
				let index = this.events.length
				while (index && this.events[index - 1].time > time) {
					this.events[index] = this.events[index - 1]
					index--
				}
				this.events[index] = { ...data, time }
			}
		}
	}
	apply(event) {
		if (event.type === "bend") {
			this.bends.set(event.part, event.value)
			for (const voice of this.voices) {
				if (voice.part === event.part) {
					voice.playbackRate = voice.rate * 2 ** (event.value / 12)
				}
			}
			return
		}
		if (event.type === "off") {
			for (const voice of this.voices) {
				if (
					voice.part === event.part &&
					voice.note === event.note &&
					!voice.layer.oneShot &&
					voice.released === undefined
				) {
					voice.released = 0
					voice.releaseLevel = voice.level
				}
			}
			return
		}
		if (event.type !== "on") {
			return
		}
		// An explicitly mapped key wins; otherwise transpose the closest loaded key.
		let distance = Infinity
		let layers
		for (const [key, candidates] of this.keys) {
			const delta = Math.abs(key - event.note)
			if (delta < distance && candidates.some((layer) => layer?.channels?.length)) {
				layers = candidates
				distance = delta
				if (!delta) {
					break
				}
			}
		}
		if (!layers) {
			return
		}
		for (const layer of layers) {
			if (!layer?.channels?.length) {
				continue
			}
			const gain = samplerVelocityGain(layer, event.velocity)
			if (gain <= 0) {
				continue
			}
			const length = layer.channels[0].length
			const rate =
				(layer.sampleRate / sampleRate) * 2 ** ((event.note - layer.root + layer.tune) / 12)
			this.voices.push({
				part: event.part,
				note: event.note,
				layer,
				position: layer.start * length,
				age: 0,
				level: 0,
				gain:
					gain *
					(1 - layer.velocitySensitivity + event.velocity * layer.velocitySensitivity) *
					layer.gain,
				rate,
				playbackRate: rate * 2 ** ((this.bends.get(event.part) ?? 0) / 12),
				z:
					layer.filter === "off"
						? null
						: [
								[0, 0],
								[0, 0]
							]
			})
		}
		// Bounded polyphony, including release tails and all four layers.
		if (this.voices.length > 128) {
			let count = 0
			for (let i = this.voices.length - 1; i >= 0; i--) {
				if (this.voices[i].part === event.part && ++count > 128) {
					this.voices.splice(i, 1)
				}
			}
		}
	}
	process(inputs, outputs) {
		for (const channels of outputs) {
			for (const channel of channels) {
				channel.fill(0)
			}
		}
		if (!this.alive) {
			return false
		}
		const frames = outputs[0]?.[0]?.length ?? 128
		let frame = 0
		let consumed = 0
		while (frame < frames) {
			while (this.events[consumed]?.time <= currentTime + frame / sampleRate) {
				this.apply(this.events[consumed++])
			}
			const time = this.events[consumed]?.time
			let stop = frames
			if (time !== undefined && time <= currentTime + (frames - 1) / sampleRate) {
				stop = frame + 1
				while (stop < frames && currentTime + stop / sampleRate < time) {
					stop++
				}
			}
			if (this.voices.length) {
				this.renderSpan(outputs, frame, stop)
			}
			frame = stop
		}
		if (consumed) {
			this.events.copyWithin(0, consumed)
			this.events.length -= consumed
		}
		return true
	}

	// Between scheduled events each voice has fixed routing, pitch and loop bounds.
	renderSpan(outputs, start, stop) {
		let alive = 0
		for (const voice of this.voices) {
			const l = voice.layer,
				left = l.channels[0],
				right = l.channels[1] ?? left
			const length = left.length,
				end = l.end * length,
				last = Math.ceil(end) - 1
			const loopEnd = l.loopEnd * length,
				loopStart = l.loopStart * length
			const releaseFrames = Math.max(1, l.release * sampleRate)
			const outL = outputs[voice.part]?.[0],
				outR = outputs[voice.part]?.[1]
			const filtered = l.filter !== "off"
			const zL = voice.z?.[0],
				zR = voice.z?.[1]
			// Aligned, sustained notes need no resampling or envelope calculation.
			const count = stop - start
			if (
				!filtered &&
				voice.playbackRate === 1 &&
				Number.isInteger(voice.position) &&
				voice.released === undefined &&
				voice.age / sampleRate >= l.attack + l.decay &&
				voice.position + count <= end &&
				(!l.loop || voice.position + count <= loopEnd) &&
				outL &&
				outR
			) {
				voice.level = l.sustain
				for (let frame = start, i = voice.position; frame < stop; frame++, i++) {
					const value = left[i] * voice.gain * voice.level
					outL[frame] += value
					outR[frame] += right === left ? value : right[i] * voice.gain * voice.level
				}
				voice.position += count
				voice.age += count
				this.voices[alive++] = voice
				continue
			}
			for (let frame = start; frame < stop; frame++) {
				if (l.loop && voice.position >= loopEnd) {
					voice.position =
						loopStart + ((voice.position - loopStart) % (loopEnd - loopStart))
				}
				if (voice.position >= end) {
					voice.done = true
					break
				}
				const age = voice.age / sampleRate
				if (voice.released !== undefined) {
					voice.level =
						voice.releaseLevel * Math.max(0, 1 - voice.released / releaseFrames)
					voice.released++
					if (voice.level <= 0) {
						voice.done = true
						break
					}
				} else {
					voice.level =
						age < l.attack
							? age / l.attack
							: age < l.attack + l.decay
								? 1 - ((1 - l.sustain) * (age - l.attack)) / l.decay
								: l.sustain
				}
				const index = Math.floor(voice.position),
					fraction = voice.position - index
				const next =
					l.loop && index + 1 >= loopEnd
						? Math.floor(loopStart)
						: Math.min(index + 1, last)
				let a = left[index] * (1 - fraction) + (left[next] ?? 0) * fraction
				let b =
					right === left
						? a
						: right[index] * (1 - fraction) + (right[next] ?? 0) * fraction
				if (filtered) {
					const x = l.b[0] * a + zL[0],
						y = l.b[0] * b + zR[0]
					zL[0] = l.b[1] * a - l.a1 * x + zL[1]
					zL[1] = l.b[2] * a - l.a2 * x
					zR[0] = l.b[1] * b - l.a1 * y + zR[1]
					zR[1] = l.b[2] * b - l.a2 * y
					a = x
					b = y
				}
				if (outL) {
					outL[frame] += a * voice.gain * voice.level
				}
				if (outR) {
					outR[frame] += b * voice.gain * voice.level
				}
				voice.position += voice.playbackRate
				voice.age++
			}
			if (!voice.done) {
				this.voices[alive++] = voice
			}
		}
		this.voices.length = alive
	}
}
registerProcessor("harmoneasy-layered-sampler", LayeredSamplerProcessor)
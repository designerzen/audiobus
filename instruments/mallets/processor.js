// Serialized by loadCaptureWorklet for live and offline playback.
export default function registerMallets(name) {
	class Mallets extends AudioWorkletProcessor {
		constructor({ processorOptions }) {
			super()
			const { module, designs, models, settings } = processorOptions
			this.dsp = new WebAssembly.Instance(module).exports
			this.dsp._initialize()
			this.models = models
			this.designs = designs
			this.design = new Uint8Array(
				this.dsp.memory.buffer,
				this.dsp.prepare(-1),
				this.dsp.designSize()
			)
			this.queue = []
			// Multiple octaves and MIDI channels can share one physical bar.
			// Each key is either up (0), pressed (1), or held by the pedal (2).
			this.keys = new Uint8Array(16 * 128)
			this.owners = new Uint16Array(128)
			this.pedals = new Uint8Array(16)
			this.configure(settings)
			this.port.onmessage = ({ data }) => {
				if (data.type === "settings") {
					this.configure(data.settings)
				} else if (data.type === "panic" || data.type === "destroy") {
					this.queue.length = 0
					this.dsp.silence()
					this.reset()
					this.destroyed = data.type === "destroy"
				} else {
					let index = this.queue.length
					while (index && this.queue[index - 1].time > data.time) {
						index--
					}
					this.queue.splice(index, 0, data)
					if (data.confirm) {
						this.port.postMessage("queued")
					}
				}
			}
		}
		reset() {
			this.active = false
			this.keys.fill(0)
			this.owners.fill(0)
			this.pedals.fill(0)
		}
		configure(settings) {
			if (settings.model !== this.model) {
				const index = this.models.indexOf(settings.model)
				if (index < 0 || this.designs.length !== this.design.length * this.models.length) {
					throw new Error("Invalid Mallets design")
				}
				const offset = index * this.design.length
				this.design.set(this.designs.subarray(offset, offset + this.design.length))
				const address = this.dsp.setup(sampleRate, index)
				this.samples = new Float32Array(this.dsp.memory.buffer, address, 256)
				this.model = settings.model
				this.reset()
			}
			this.hardness = 2 ** ((settings.hardness - 50) / 25)
			this.width = settings.width / 100
		}
		release(slot) {
			this.keys[slot] = 0
			const key = this.dsp.keyFor(slot % 128)
			if (--this.owners[key] === 0) {
				this.dsp.damp(key)
			}
		}
		play({ type, number, velocity, channel }) {
			const slot = channel * 128 + number
			if (type === "pedal") {
				this.pedals[channel] = velocity
				if (!velocity) {
					for (let i = channel * 128; i < (channel + 1) * 128; i++) {
						if (this.keys[i] === 2) {
							this.release(i)
						}
					}
				}
			} else if (type === "hit") {
				const key = this.dsp.keyFor(number)
				if (!this.keys[slot]) {
					this.owners[key]++
				}
				this.keys[slot] = 1
				this.dsp.strike(key, velocity, this.hardness)
				this.active = true
			} else if (this.keys[slot]) {
				if (this.pedals[channel]) {
					this.keys[slot] = 2
				} else {
					this.release(slot)
				}
			}
		}
		process(_inputs, outputs) {
			if (this.destroyed) {
				return false
			}
			const left = outputs[0][0]
			const right = outputs[0][1]
			let offset = 0
			while (offset < left.length) {
				const next = this.queue[0]
				const until = next
					? Math.round((next.time - currentTime) * sampleRate)
					: left.length
				if (until <= offset) {
					this.play(this.queue.shift())
					continue
				}
				const count = Math.min(128, left.length - offset, until - offset)
				if (this.active) {
					this.active = this.dsp.render(count, this.width)
					for (let i = 0; i < count; i++) {
						left[offset + i] = this.samples[i]
						right[offset + i] = this.samples[128 + i]
					}
				}
				offset += count
			}
			return true
		}
	}
	registerProcessor(name, Mallets)
}
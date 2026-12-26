// Self-contained for loadCaptureWorklet in both live and offline contexts.
export default function registerBellTree(name) {
	class BellTree extends AudioWorkletProcessor {
		constructor({ processorOptions }) {
			super()
			this.dsp = new WebAssembly.Instance(processorOptions.module).exports
			this.dsp._initialize()
			const address = this.dsp.setup(sampleRate)
			this.samples = new Float32Array(this.dsp.memory.buffer, address, 256)
			this.queue = []
			this.active = false
			this.destroyed = false
			this.reverse = false
			this.configure(processorOptions.settings)
			this.port.onmessage = ({ data }) => {
				if (data.type === "settings") {
					this.configure(data.settings)
				} else if (data.type === "panic" || data.type === "destroy") {
					this.queue.length = 0
					this.dsp.silence()
					this.active = false
					this.reverse = false
					this.destroyed = data.type === "destroy"
				} else {
					let i = this.queue.length
					while (i > 0 && this.queue[i - 1].time > data.time) {
						i--
					}
					this.queue.splice(i, 0, data)
					if (data.confirm) {
						this.port.postMessage("queued")
					}
				}
			}
		}
		configure(settings) {
			if (
				settings.tuning !== this.settings?.tuning ||
				settings.decay !== this.settings?.decay
			) {
				this.dsp.tune(settings.tuning, settings.decay)
			}
			if (settings.stroke !== this.settings?.stroke) {
				this.reverse = false
			}
			this.settings = settings
		}
		strike(event) {
			const { stroke, duration } = this.settings
			if (stroke === "Single") {
				// Each sixteen-key bank starts on the largest cup, anchored at middle C.
				this.dsp.hit(15 - ((event.number + 4) % 16), 0, event.velocity, 0)
			} else {
				const up = stroke === "Up" || (stroke === "Alternate" && this.reverse)
				this.dsp.hit(up ? 15 : 0, up ? -1 : 1, event.velocity, duration / 1000)
				this.reverse = !this.reverse
			}
			this.active = true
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
					this.strike(this.queue.shift())
					continue
				}
				const count = Math.min(128, left.length - offset, until - offset)
				if (this.active) {
					this.active = this.dsp.render(count)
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
	registerProcessor(name, BellTree)
}
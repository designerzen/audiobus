// Serialized by loadCaptureWorklet for live and offline playback.
export default function registerModal(name) {
	const wasi = {
		wasi_snapshot_preview1: {
			fd_close: () => 0,
			fd_seek: () => 0,
			fd_write: () => 0,
			fd_fdstat_get: () => 0,
			proc_exit: () => {},
			environ_sizes_get: () => 0,
			environ_get: () => 0,
			clock_time_get: () => 0
		}
	}
	class ModalInstrument extends AudioWorkletProcessor {
		constructor({ processorOptions }) {
			super()
			const { module, models, settings } = processorOptions
			this.dsp = new WebAssembly.Instance(module, wasi).exports
			this.dsp._initialize()
			this.models = models
			this.queue = []
			this.configure(settings)
			this.port.onmessage = ({ data }) => {
				if (data.type === "settings") {
					this.configure(data.settings)
				} else if (data.type === "panic" || data.type === "destroy") {
					this.queue.length = 0
					this.dsp.silence()
					this.active = false
					this.syncParams()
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
		syncParams() {
			this.dsp.setParams(this.brightness, this.hardness, this.motorDepth, this.motorSpeed)
		}
		configure(settings) {
			const modelId = settings.modelId ?? this.models.indexOf(settings.model)
			if (modelId !== this.modelId) {
				if (modelId < 0) {
					throw new Error("Invalid Modal model")
				}
				this.address = this.dsp.setup(sampleRate, modelId)
				this.samples = new Float32Array(this.dsp.memory.buffer, this.address, 256)
				this.modelId = modelId
				this.active = false
			}
			this.brightness = 0.3 + 2.2 * ((settings.brightness ?? 50) / 100)
			this.hardness = 0.5 + 1.5 * ((settings.hardness ?? 50) / 100)
			this.motorDepth = (settings.motorDepth ?? 0) / 100
			this.motorSpeed = (settings.motorSpeed ?? 30) / 100
			this.width = (settings.width ?? 100) / 100
			this.syncParams()
		}
		play({ type, number, velocity, value }) {
			if (type === "hit") {
				this.dsp.noteOn(number, Math.round(velocity * 127))
				this.active = true
			} else if (type === "lift") {
				this.dsp.noteOff(number)
			} else if (type === "pedal") {
				this.dsp.pedal(Math.round((value ?? velocity) * 127))
			} else if (type === "bend") {
				this.dsp.pitchBend(value ?? 0)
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
					if (this.samples.buffer !== this.dsp.memory.buffer) {
						this.samples = new Float32Array(this.dsp.memory.buffer, this.address, 256)
					}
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
	registerProcessor(name, ModalInstrument)
}
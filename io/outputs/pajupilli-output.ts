import type { IAudioOutput } from "./output-interface"
import { getAudioDestination } from "../audio-destination"
import { loadCaptureWorklet } from "../inputs/load-capture-worklet"
import { changed } from "../device-controls"

type Options = { audioContext: AudioContext; mixer?: AudioNode }
interface Engine {
	name: string
	register: (name: string) => void
	load: () => Promise<{ module: WebAssembly.Module; designs?: Uint8Array }>
}

/** Stereo WASM worklet lifecycle, including the offline event delivery barrier. */
export abstract class PajupilliOutput<Settings extends { volume: number }>
	extends EventTarget
	implements IAudioOutput
{
	abstract readonly uuid: string
	abstract readonly name: string
	abstract readonly description: string
	abstract noteOn(number: number, velocity: number): unknown
	abstract noteOff(number: number): void
	abstract createGui(): Promise<HTMLElement>
	readonly isHidden = false
	readonly requiresConnectionControl = false
	readonly configurationAffectsNoteRouting = false
	readonly output: GainNode
	protected readonly context: AudioContext
	protected config: Settings
	private node?: AudioWorkletNode
	private loading?: Promise<void>
	private connected = true
	private destroyed = false
	private generation = 0
	private confirmations: Array<{ resolve: () => void; reject: (error: Error) => void }> = []
	protected gui?: HTMLElement
	protected refreshers: (() => void)[] = []

	constructor(
		options: Options,
		initial: Settings,
		private readonly engine: Engine
	) {
		super()
		this.context = options.audioContext
		this.config = initial
		this.output = this.context.createGain()
		this.output.gain.value = this.config.volume
		this.output.connect(options.mixer ?? getAudioDestination(this.context))
	}
	get options() {
		return { ...this.config }
	}
	get isConnected() {
		return this.connected && !this.destroyed
	}
	hasAudioOutput() {
		return true
	}
	hasMidiOutput() {
		return false
	}
	protected update(settings: Settings) {
		this.config = settings
		this.output.gain.setTargetAtTime(this.config.volume, this.context.currentTime, 0.01)
		this.node?.port.postMessage({ type: "settings", settings: this.config })
		for (const refresh of this.refreshers) {
			refresh()
		}
		changed(this)
	}
	private initialize() {
		const { name: processor, register, load } = this.engine
		if (this.node || this.destroyed) {
			return
		}
		return (this.loading ??= Promise.all([
			load(),
			loadCaptureWorklet(
				this.context,
				processor,
				`(${register.toString()})(${JSON.stringify(processor)})`
			)
		])
			.then(([program]) => {
				if (this.destroyed) {
					return
				}
				this.node = new AudioWorkletNode(this.context, processor, {
					numberOfInputs: 0,
					numberOfOutputs: 1,
					outputChannelCount: [2],
					processorOptions: { ...program, settings: this.config }
				})
				this.node.port.onmessage = () => this.confirmations.shift()?.resolve()
				this.node.onprocessorerror = () => {
					this.releaseNode(new Error(this.name + " audio processor stopped"))
				}
				this.node.connect(this.output)
			})
			.finally(() => {
				this.loading = undefined
			}))
	}
	async connect() {
		if (!this.destroyed) {
			this.connected = true
			await this.initialize()
		}
	}
	async disconnect() {
		this.connected = false
		this.allNotesOff()
	}
	protected async sendEvent(
		event: {
			type: string
			number: number
			velocity: number
			channel?: number
			value?: number
		},
		audioTime?: number
	) {
		if (
			!this.isConnected ||
			((event.type === "hit" || event.type === "lift") &&
				(!Number.isInteger(event.number) || event.number < 0 || event.number > 127))
		) {
			return
		}
		const generation = this.generation
		const offline = "startRendering" in this.context
		if (event.type === "hit" && this.context.state === "suspended" && !offline) {
			void this.context.resume()
		}
		if (!this.node) {
			await this.initialize()
		}
		if (this.node && this.isConnected && this.generation === generation) {
			// Offline rendering can finish before the port delivers its first events.
			const queued = offline
				? new Promise<void>((resolve, reject) =>
						this.confirmations.push({ resolve, reject })
					)
				: undefined
			this.node.port.postMessage({
				...event,
				confirm: offline,
				time: Math.max(
					this.context.currentTime,
					Number.isFinite(audioTime) ? audioTime! : 0
				)
			})
			return queued
		}
	}
	allNotesOff() {
		this.generation++
		this.node?.port.postMessage({ type: "panic" })
	}
	async destroyGui() {
		this.gui?.remove()
		this.gui = undefined
		this.refreshers = []
	}
	private releaseNode(error?: Error) {
		for (const pending of this.confirmations.splice(0)) {
			if (error) {
				pending.reject(error)
			} else {
				pending.resolve()
			}
		}
		if (this.node) {
			this.node.onprocessorerror = null
			this.node.port.postMessage({ type: "destroy" })
			this.node.disconnect()
			this.node.port.close()
			this.node = undefined
		}
	}
	destroy() {
		this.destroyed = true
		this.releaseNode()
		this.output.disconnect()
		void this.destroyGui()
	}
}
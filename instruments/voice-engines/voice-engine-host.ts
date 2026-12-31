import {
	normaliseVoiceEngine,
	normaliseEngineSettings,
	readEngineSettings,
	SHARED_ENGINE_SETTINGS,
	VOICE_ENGINE_OPTIONS,
	type VoiceEngineId,
	type VoiceEngineSettings
} from "./voice-engine-settings.ts"

export interface VoiceEngineHandle {
	output?: GainNode | null
	volume: number
	program: number
	patch?: string
	rememberPatch(engine: VoiceEngineId): void
	restorePatch(engine: VoiceEngineId): void
	allSoundOff(): Promise<unknown> | void
}

export interface VoiceEngineBackend {
	configure?(settings: VoiceEngineSettings): Promise<unknown> | void
	attach(handle: VoiceEngineHandle): Promise<unknown> | void
	detach?(handle: VoiceEngineHandle): Promise<unknown> | void
	settle?(): Promise<unknown> | void
	fadeOut?(): Promise<unknown> | void
	resume?(): void
	destroy(): Promise<unknown> | void
}

export interface VoiceEngineHostOptions {
	engine?: VoiceEngineId
	createBackend: (engine: VoiceEngineId) => Promise<VoiceEngineBackend>
	settings?: string | Record<string, Record<string, unknown>>
}

/**
 * Session-owned multi-engine voice renderer host.
 * Supports hot-swapping between GM voice engines with 25 ms crossfade, per-engine
 * patch memory, shared room persistence, and automatic rollback on failure.
 */
export default class VoiceEngineHost {
	readonly context: AudioContext
	engine: VoiceEngineId
	readonly createBackend: (engine: VoiceEngineId) => Promise<VoiceEngineBackend>
	readonly handles = new Set<VoiceEngineHandle>()
	backend: VoiceEngineBackend | null = null
	ready: Promise<unknown> = Promise.resolve()
	change: Promise<unknown> = Promise.resolve()
	switching = false
	readonly pending = new Set<Promise<unknown>>()
	settings: Record<VoiceEngineId, VoiceEngineSettings>
	private starting: Promise<VoiceEngineBackend> | null = null
	private settingChange?: Promise<unknown>

	constructor(context: AudioContext, options: VoiceEngineHostOptions) {
		this.context = context
		this.engine = normaliseVoiceEngine(options.engine ?? "native")
		this.createBackend = options.createBackend
		this.settings = readEngineSettings(options.settings)
	}

	resume(): void {
		if (this.context.state === "suspended") {
			this.context.resume?.().catch?.(() => {})
		}
		this.backend?.resume?.()
	}

	setSettings(changes: Partial<VoiceEngineSettings>): Promise<VoiceEngineSettings> {
		const previous = this.settingChange ?? Promise.resolve()
		const task = this.run(async (backend) => {
			await previous
			const engine = this.engine
			const next = normaliseEngineSettings(engine, { ...this.settings[engine], ...changes })
			try {
				await backend?.configure?.(next)
			} catch (error) {
				await backend?.configure?.(this.settings[engine])
				throw error
			}
			this.settings[engine] = next
			const shared = Object.fromEntries(
				Object.entries(changes).filter(([key]) =>
					(SHARED_ENGINE_SETTINGS as readonly string[]).includes(key)
				)
			)
			if (Object.keys(shared).length) {
				for (const other of Object.keys(this.settings) as VoiceEngineId[]) {
					if (other !== engine) {
						this.settings[other] = normaliseEngineSettings(other, {
							...this.settings[other],
							...shared
						})
					}
				}
			}
			return next
		})
		this.settingChange = task.catch(() => {})
		return task
	}

	run<T>(operation: (backend: VoiceEngineBackend | null) => Promise<T> | T): Promise<T> {
		const task = this.ready.then(() => operation(this.backend))
		this.pending.add(task)
		task.then(
			() => this.pending.delete(task),
			() => this.pending.delete(task)
		)
		return task
	}

	async ensure(): Promise<VoiceEngineBackend> {
		if (!this.starting) {
			this.starting = this.createBackend(this.engine)
				.then(async (backend) => {
					try {
						await backend.configure?.(this.settings[this.engine])
					} catch (error) {
						await backend.destroy()
						throw error
					}
					this.backend = backend
					return backend
				})
				.catch((error) => {
					this.starting = null
					throw error
				})
		}
		return this.starting
	}

	async add(handle: VoiceEngineHandle): Promise<void> {
		await this.ready
		const backend = await this.ensure()
		this.handles.add(handle)
		try {
			await backend.attach(handle)
		} catch (error) {
			this.handles.delete(handle)
			await backend.detach?.(handle)
			throw error
		}
		await backend.settle?.()
	}

	async remove(handle: VoiceEngineHandle): Promise<void> {
		await this.ready.catch(() => {})
		if (this.handles.delete(handle)) {
			await this.backend?.detach?.(handle)
		}
	}

	async select(engine: VoiceEngineId): Promise<VoiceEngineId> {
		if (!VOICE_ENGINE_OPTIONS.some(([id]) => id === engine)) {
			throw new RangeError(`Unknown voice engine: ${engine}`)
		}
		const pending = [...this.pending]
		const operation = this.change.then(async () => {
			await Promise.allSettled(pending)
			if (engine === this.engine) {
				return this.engine
			}
			const previous = this.engine
			this.switching = true
			const handles = [...this.handles]
			try {
				const time = this.context.currentTime
				if (Number.isFinite(time)) {
					for (const handle of handles) {
						const gain = handle.output?.gain
						gain?.cancelScheduledValues(time)
						gain?.setValueAtTime(gain.value, time)
						gain?.linearRampToValueAtTime(0, time + 0.025)
					}
					await this.backend?.fadeOut?.()
					await new Promise((resolve) => setTimeout(resolve, 30))
				}
				for (const handle of handles) {
					handle.rememberPatch(previous)
					await handle.allSoundOff()
				}
				await this.backend?.destroy()
				this.backend = null
				this.starting = null
				this.engine = engine
				try {
					const backend = await this.ensure()
					for (const handle of handles) {
						handle.restorePatch(engine)
						await backend.attach(handle)
					}
					await backend.settle?.()
				} catch (error) {
					await this.backend?.destroy()
					this.backend = null
					this.starting = null
					this.engine = previous
					try {
						const backend = await this.ensure()
						for (const handle of handles) {
							handle.restorePatch(previous)
							await backend.attach(handle)
						}
					} catch (rollbackError) {
						throw new AggregateError(
							[error, rollbackError],
							"The selected engine and recovery both failed. Restart audio to retry."
						)
					}
					throw error
				}
				return this.engine
			} finally {
				const time = this.context.currentTime
				if (Number.isFinite(time)) {
					for (const handle of handles) {
						const gain = handle.output?.gain
						gain?.cancelScheduledValues(time)
						gain?.setValueAtTime(0, time)
						gain?.linearRampToValueAtTime(handle.volume, time + 0.025)
					}
				}
				this.switching = false
			}
		})
		this.change = operation.catch(() => {})
		this.ready = this.change
		return operation
	}

	async destroy(): Promise<void> {
		await this.change
		await this.backend?.destroy()
		this.backend = null
		this.starting = null
		this.handles.clear()
	}
}

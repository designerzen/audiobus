import {
	EVENT_CONTROL_SURFACE_NOTES,
	EVENT_CONFIGURATION_CHANGED
} from "../events/event-constants.ts"
import type { SurfaceState } from "control-surface/types"
import { validSurfaces } from "control-surface/model"
import {
	EVENT_SIGNAL_ACTIVITY,
	EVENT_TRANSFORM_FAILED,
	EVENT_PROCESSOR_ACTIVITY
} from "../events/event-constants"
import type { Transformer } from "./transformers/abstract-transformer"
/**
 * A single stream of data from the inputManager
 * through the transformerManager
 * into the outputManager
 */
import { compressToBase64, decompressFromBase64 } from "lz-string"
import AudioCommandQueue from "./audio-command-queue"
import LivePlayback from "./live-playback"

import InputManager, { EVENT_INPUTS_UPDATED } from "./input-manager"
import OutputManager, { EVENT_OUTPUTS_UPDATED } from "./output-manager"
import { EVENT_TRANSFORMERS_UPDATED } from "./transformer-manager"
import TransformerManagerWorker from "./transformer-manager-worker"

import {
	CONTROL_CHANGE,
	INPUT_EVENT,
	NOTE_OFF,
	NOTE_ON,
	OUTPUT_EVENT,
	PLAYBACK_START,
	PLAYBACK_STOP,
	PLAYBACK_TOGGLE,
	TEMPO_DECREASE,
	TEMPO_INCREASE,
	TEMPO_TAP,
	MIDI_CLOCK,
	MIDI_CONTINUE,
	MIDI_START,
	MIDI_STOP
} from "../commands/commands"
import AudioEvent from "../models/audio-event"
import { DVS_CLOCK } from "../commands/commands"

import type { Timer } from "netronome"
import type { IAudioCommand } from "../commands/audio-command-interface"
import type { IAudioInput } from "./inputs/input-interface"
import type InputAudioEvent from "./events/input-audio-event"
import type { IAudioOutput } from "./outputs/output-interface"
import type OutputAudioEvent from "./events/output-audio-event"
import type { ITransformer } from "./transformers/interface-transformer"
import type { ChainPerformanceMeasurement } from "./outputs/performance-metrics"

interface IOChainSerializedData {
	version: number
	options: object
	transformersConfig: string
	timerState: {
		BPM: number
		isRunning: boolean
		position: number
	}
	audioCommandQueue: IAudioCommand[]
}

interface IOChainOptions {
	mainSurfaceId?: string
	controlSurfaces?: SurfaceState[]
	active?: boolean
	name?: string
	layout?: string | null
	graphLayout?: "horizontal" | "vertical"
	positions?: Record<string, { x: number; y: number }>
}

const handledTransport = new WeakMap<object, WeakSet<object>>()

const DEFAULT_OPTIONS: IOChainOptions = {
	layout: null
}

export default class IOChain extends EventTarget {
	static convertAudioCommandsToAudioEvents(
		commands: IAudioCommand[],
		timestamp: number = 0
	): AudioEvent[] {
		return (commands ?? []).map((command: IAudioCommand) => new AudioEvent(command, timestamp))
	}

	#timer: Timer

	#audioCommandQueue = new AudioCommandQueue()
	#live = new LivePlayback({
		now: () => (this.timer as Timer & { now: number }).now,
		isLive: () => this.isLive,
		hasTimedEffects: () =>
			this.#enabled && this.transformers.some((transformer) => transformer.tick),
		advance: (now) =>
			this.#enabled ? this.#transformerManager.advanceTime(now, this.timer) : [],
		play: (commands) => void this.triggerAudioCommandsOnDevice(commands)
	})
	#transformerManager: TransformerManagerWorker
	#inputManager: InputManager
	#outputManager: OutputManager
	#abortController: AbortController

	#pausedQueue: number = 0

	#options: IOChainOptions = {}

	#enabled: boolean = true
	#destroyed = false
	#suspended = false
	#generation = 0
	#midiMessages = new WeakMap<object, Set<string>>()

	transportCommand?: (type: string) => void
	/** Tells the chain whether clock ticks will play its queue. Unset means they will. */
	isTransportRunning?: () => boolean
	inputCommandHandler?: (event: InputAudioEvent) => boolean
	outputCommandHandler?: (commands: IAudioCommand[]) => boolean
	#diagnosticsEnabled = false
	get diagnosticsEnabled(): boolean {
		return this.#diagnosticsEnabled
	}
	set diagnosticsEnabled(enabled: boolean) {
		this.#diagnosticsEnabled = enabled
		this.#transformerManager.trace = enabled
			? (transformer, input, output) => {
					this.dispatchEvent(
						new CustomEvent(EVENT_PROCESSOR_ACTIVITY, {
							detail: { id: transformer.uuid, name: transformer.name, input, output }
						})
					)
				}
			: undefined
	}
	private signalActivity(
		stage: "input" | "transform" | "output" | "error",
		count: number,
		detail = ""
	): void {
		if (this.diagnosticsEnabled) {
			this.dispatchEvent(
				new CustomEvent(EVENT_SIGNAL_ACTIVITY, {
					detail: { stage, count, detail, at: performance.now() }
				})
			)
		}
	}

	setName(name: string): void {
		const trimmed = name.trim().slice(0, 80)
		if (!trimmed || trimmed === this.#options.name) {
			return
		}
		this.#options.name = trimmed
		this.dispatchEvent(new Event(EVENT_CONFIGURATION_CHANGED))
	}

	get isActive(): boolean {
		return !this.#suspended && this.#options.active !== false
	}

	setActive(active: boolean): void {
		if (active === (this.#options.active !== false)) {
			return
		}
		this.#options.active = active
		if (!active) {
			this.silence()
		}
		this.dispatchEvent(new Event(EVENT_CONFIGURATION_CHANGED))
	}

	get isSuspended(): boolean {
		return this.#suspended
	}

	/**
	 * Mute this chain without changing its saved state, e.g. while a copy of it is
	 * auditioned. A suspended chain is inactive until it is resumed.
	 */
	setSuspended(suspended: boolean): void {
		if (suspended === this.#suspended) {
			return
		}
		this.#suspended = suspended
		if (suspended) {
			this.silence()
		}
	}

	private silence(): void {
		this.clearNoteCommands()
		this.#audioCommandQueue.clear()
		this.#pausedQueue = 0
	}

	get isDestroyed(): boolean {
		return this.#destroyed
	}

	exportConfiguration() {
		const { layout: _layout, ...options } = this.#options
		return { options: structuredClone(options), transformers: this.exportTransformers() }
	}

	importConfiguration(config: ReturnType<IOChain["exportConfiguration"]>): void {
		if (
			!config.options ||
			typeof config.options !== "object" ||
			Array.isArray(config.options)
		) {
			throw new Error("Invalid chain options")
		}
		if (
			config.options.graphLayout &&
			!["horizontal", "vertical"].includes(config.options.graphLayout)
		) {
			throw new Error("Invalid graph layout")
		}
		if (
			config.options.positions &&
			Object.values(config.options.positions).some(
				(position) =>
					!position || !Number.isFinite(position.x) || !Number.isFinite(position.y)
			)
		) {
			throw new Error("Invalid graph position")
		}
		if (config.options.name !== undefined && typeof config.options.name !== "string") {
			throw new Error("Invalid chain name")
		}
		if (
			config.options.controlSurfaces !== undefined &&
			!validSurfaces(config.options.controlSurfaces)
		) {
			throw new Error("Invalid control surfaces")
		}
		if (
			config.options.mainSurfaceId !== undefined &&
			!config.options.controlSurfaces?.some(
				(surface) => surface.id === config.options.mainSurfaceId
			)
		) {
			throw new Error("Invalid main control surface")
		}
		this.#transformerManager.importConfig(config.transformers)
		this.#options = structuredClone(config.options)
	}

	setGraphOptions(options: Partial<IOChainOptions>): void {
		if (options.controlSurfaces !== undefined && !validSurfaces(options.controlSurfaces)) {
			throw new Error("Invalid control surfaces")
		}
		const next = { ...this.#options, ...options }
		if (
			next.mainSurfaceId !== undefined &&
			!next.controlSurfaces?.some((surface) => surface.id === next.mainSurfaceId)
		) {
			throw new Error("Invalid main control surface")
		}
		this.#options = next
		this.dispatchEvent(new Event(EVENT_CONFIGURATION_CHANGED))
	}

	get options(): IOChainOptions {
		return this.#options
	}

	get inputManager(): InputManager {
		return this.#inputManager
	}
	get transformerManager(): TransformerManagerWorker {
		return this.#transformerManager
	}
	get outputManager(): OutputManager {
		return this.#outputManager
	}

	get inputs(): IAudioInput[] {
		return this.#inputManager.inputs
	}
	get transformers(): ITransformer[] {
		return this.#transformerManager.activeTransformers
	}
	get outputs(): IAudioOutput[] {
		return this.#outputManager.outputs
	}

	get transformerQuantity(): number {
		return this.#transformerManager.quantity
	}
	get timer(): Timer {
		return this.#timer
	}

	get isQuantised(): boolean {
		return this.#transformerManager.isQuantised
	}

	/**
	 * Create an IOChain with optional state restoration
	 * @param timer Timer instance for scheduling
	 * @param options Configuration options:
	 *   - layout?: string | null - Export string to restore chain state via importString()
	 *                               If null/undefined, state is not restored
	 */
	constructor(timer: Timer, options: IOChainOptions = DEFAULT_OPTIONS) {
		super()

		this.onTransformersChanged = this.onTransformersChanged.bind(this)
		this.onInputEvent = this.onInputEvent.bind(this)
		this.onOutputEvent = this.onOutputEvent.bind(this)
		this.onInputsUpdated = this.onInputsUpdated.bind(this)
		this.onOutputsUpdated = this.onOutputsUpdated.bind(this)

		this.#timer = timer
		this.#options = { ...DEFAULT_OPTIONS, ...options }

		this.#transformerManager = new TransformerManagerWorker()
		this.#transformerManager.addEventListener(EVENT_TRANSFORM_FAILED, (event) =>
			this.signalActivity("error", 0, (event as CustomEvent).detail)
		)
		this.#inputManager = new InputManager()
		this.#outputManager = new OutputManager()
		this.#abortController = new AbortController()

		// If layout option provided as string, restore state from export
		if (this.#options.layout && typeof this.#options.layout === "string") {
			try {
				this.importString(this.#options.layout)
			} catch (error) {
				console.error("Failed to restore layout from constructor options:", error)
			}
		}

		this.#transformerManager.addEventListener(
			EVENT_TRANSFORMERS_UPDATED,
			this.onTransformersChanged as EventListener,
			{ signal: this.#abortController.signal }
		)
		this.#inputManager.addEventListener(INPUT_EVENT, this.onInputEvent as EventListener, {
			signal: this.#abortController.signal
		})
		this.#inputManager.addEventListener(
			EVENT_INPUTS_UPDATED,
			this.onInputsUpdated as EventListener,
			{
				signal: this.#abortController.signal
			}
		)
		this.#outputManager.addEventListener(OUTPUT_EVENT, this.onOutputEvent as EventListener, {
			signal: this.#abortController.signal
		})
		this.#outputManager.addEventListener(
			EVENT_OUTPUTS_UPDATED,
			this.onOutputsUpdated as EventListener,
			{
				signal: this.#abortController.signal
			}
		)
	}

	// Transformers ---------------------------------------
	private async measurePerformance<T>(
		phase: ChainPerformanceMeasurement["phase"],
		events: number,
		operation: () => Promise<T>
	): Promise<T> {
		const monitors = this.outputs.filter(
			(output) => output.recordChainPerformance && this.outputManager.isEnabled(output)
		)
		if (!monitors.length) {
			return operation()
		}
		const started = performance.now()
		try {
			return await operation()
		} finally {
			const measurement = {
				phase,
				events,
				durationMs: performance.now() - started,
				queueDepth: this.#audioCommandQueue.length + this.#outputManager.pendingCount
			}
			for (const output of monitors) {
				if (
					!this.#destroyed &&
					this.outputs.includes(output) &&
					this.outputManager.isEnabled(output)
				) {
					output.recordChainPerformance!(measurement)
				}
			}
		}
	}

	appendTransformer(transformer: Transformer<any>) {
		this.#transformerManager.appendTransformer(transformer)
	}

	removeTransformer(transformer: Transformer<any>) {
		this.#transformerManager.removeTransformer(transformer)
	}

	setTransformers(transformers: Transformer<any>[]) {
		this.#transformerManager.setTransformers(transformers)
	}

	/**
	 * Transform all commands and add them to our commandQueue
	 * @param audioCommands
	 * @param timer
	 * @returns
	 */
	transform(audioCommands: IAudioCommand[], timer: Timer) {
		const generation = this.#generation
		return this.measurePerformance("transform", audioCommands.length, () =>
			this.#transformerManager.transform(audioCommands, timer)
		)
			.then((transformedAudioCommands: IAudioCommand[]) => {
				this.signalActivity("transform", transformedAudioCommands.length)
				if (generation === this.#generation) {
					this.addCommands(transformedAudioCommands)
				}
			})
			.catch((error) => {
				console.error("Transform failed:", error)
				// this.#audioCommandQueue.push(audioCommand)
			})
	}

	// Commands -------------------------------------------
	private recordQueueDepth(): void {
		for (const output of this.outputs) {
			if (output.recordChainPerformance && this.outputManager.isEnabled(output)) {
				output.recordChainPerformance({
					phase: "queue",
					durationMs: 0,
					events: 0,
					queueDepth: this.#audioCommandQueue.length + this.#outputManager.pendingCount
				})
			}
		}
	}

	/**
	 * Add a single command
	 * @param command
	 */
	addCommand(command: IAudioCommand) {
		if (this.#destroyed || !this.isActive) {
			return
		}
		this.#audioCommandQueue.push(command)
		this.recordQueueDepth()
	}

	/**
	 * Add multiple commands
	 * @param commands
	 */
	addCommands(commands: IAudioCommand[]) {
		if (this.#destroyed || !this.isActive) {
			return
		}
		this.#audioCommandQueue.addAll(commands)
		this.recordQueueDepth()
	}

	/**
	 * Remove all note on and note off commands
	 * (leave all other commands)
	 * cancel any scheduled commands
	 * cancel any playing sounds
	 */
	clearNoteCommands(): void {
		this.#generation++
		const cleanup = this.transformers.flatMap(
			(transformer) => transformer.stop?.(this.timer.now) ?? []
		)
		this.#transformerManager.reset()
		this.#audioCommandQueue.removeNotes()
		this.#live.stop()
		this.outputManager.allNotesOff()
		// OutputManager owns the actual transformed pitches; generators own pedal/bend state.
		this.triggerCleanupCommands(cleanup)
	}

	private triggerCleanupCommands(cleanup: IAudioCommand[]): void {
		const commands = cleanup.filter((cmd) => cmd.type !== NOTE_ON && cmd.type !== NOTE_OFF)
		if (commands.length) {
			void this.triggerAudioCommandsOnDevice(commands)
		}
	}

	/** Drain due commands chronologically, preserving arrival order at equal times. */
	executeQueueAndClearComplete(now: number): IAudioCommand[] {
		return this.#audioCommandQueue.drain(now)
	}

	/**
	 * Check queue for Commands in the past
	 * @param now
	 * @param divisionsElapsed
	 * @param options
	 * @returns IAudioCommand[]
	 */
	updateTimeForCommandQueue(
		now: number,
		divisionsElapsed: number,
		options: { grid?: boolean }
	): IAudioCommand[] {
		if (!this.isActive) {
			return []
		}
		this.addCommands(this.#live.release())
		if (this.#enabled) {
			const advanced = this.#transformerManager.advanceTime(now, this.timer)
			if (advanced.length) {
				this.signalActivity("transform", advanced.length)
				this.addCommands(advanced)
			}
		}
		let activeCommands: IAudioCommand[]

		// Always process the queue, with or without quantisation
		if (this.transformerManager.isQuantised) {
			//console.info("TICK:QUANTISED", { divisionsElapsed, quantisationFidelity: chain.transformerManager.quantiseFidelity })
			// When quantised, only trigger events on the grid
			const gridSize = this.transformerManager.quantiseFidelity
			if (this.#pausedQueue === 0 && divisionsElapsed % gridSize === 0) {
				activeCommands = this.executeQueueAndClearComplete(now)

				// if grid is set to true in options, we can only ever play one
				// note at a time on this grid point
				this.#pausedQueue = options && options["grid"] ? gridSize - 1 : 0
				// console.info( pausedQueue, "TICK:QUANTISED", {buffer: audioCommandQueue, divisionsElapsed, quantisationFidelity:transformerManager.quantiseFidelity})
			} else {
				// reset duplicator
				this.#pausedQueue = Math.max(0, this.#pausedQueue - 1)
				activeCommands = []
				// console.info( pausedQueue, "TICK:IGNORED", {buffer: audioCommandQueue, divisionsElapsed, quantisationFidelity:transformerManager.quantiseFidelity})
			}
		} else {
			// When not quantised, process queue immediately on every tick
			activeCommands = this.executeQueueAndClearComplete(now)

			// if (activeCommands.length) {
			//     console.info("TICK:IMMEDIATE", { activeCommands, divisionsElapsed })
			// }
		}

		return activeCommands
	}

	/**
	 * Take a command and add it to the scheduler
	 * and then either transform it or leave it raw
	 * @param audioCommand
	 * @param transform
	 * @returns
	 */
	async addCommandToQueue(audioCommand: IAudioCommand, transform: boolean = this.#enabled) {
		await this.schedule(audioCommand, transform, (commands) => this.addCommands(commands))
		return audioCommand
	}

	/** True while stopped: performed notes play at once instead of waiting for the clock. */
	private get isLive(): boolean {
		return !this.#destroyed && this.isActive && this.isTransportRunning?.() === false
	}

	/**
	 * Play something performed while the transport is stopped. It sounds straight away,
	 * where addCommandToQueue would hold it for a clock tick and the quantise grid.
	 */
	async playLive(audioCommand: IAudioCommand): Promise<IAudioCommand> {
		await this.schedule(audioCommand, this.#enabled, (commands) =>
			// The transport may have started while the transform ran.
			this.isLive ? this.#live.play(commands) : this.addCommands(commands)
		)
		return audioCommand
	}

	private async schedule(
		audioCommand: IAudioCommand,
		transform: boolean,
		add: (commands: IAudioCommand[]) => void
	): Promise<void> {
		if (this.#destroyed || !this.isActive) {
			return
		}
		const generation = this.#generation
		this.signalActivity("input", 1)
		if (transform) {
			await this.measurePerformance("transform", 1, () =>
				this.transformerManager.transform([audioCommand], this.timer)
			)
				.then((transformedAudioCommands: IAudioCommand[]) => {
					this.signalActivity("transform", transformedAudioCommands.length)
					if (generation === this.#generation) {
						add(transformedAudioCommands)
					}
				})
				.catch(() => {
					// console.info('Transform failed:', error)
					if (generation === this.#generation) {
						add([audioCommand])
					}
				})
		} else {
			add([audioCommand])
		}
	}

	/**
	 * Schedule a series of commands to trigger in the
	 * future using NOW as the registration time
	 * TODO: Add timestretching and time domain reconfig
	 * @param commands
	 * @param timer
	 * @param transform
	 * @param startDelay
	 * @returns IAudioCommand[]
	 */
	addCommandToFuture(
		commands: IAudioCommand[],
		timer: Timer,
		transform: boolean = false,
		startDelay: number = 3
	): IAudioCommand[] {
		commands.forEach((command) => {
			// shift it into the future
			command.startAt += timer.now + startDelay
			this.addCommandToQueue(command, transform)
		})

		return commands
	}

	/**
	 * OutputManager - trigger commands
	 * @param commands
	 * @returns
	 */
	triggerAudioCommandsOnDevice(commands: IAudioCommand[]) {
		const notes = commands.filter(
			(command) =>
				command.type === NOTE_ON ||
				command.type === NOTE_OFF ||
				(command.type === CONTROL_CHANGE && [120, 123].includes(command.number))
		)
		if (notes.length) {
			this.dispatchEvent(new CustomEvent(EVENT_CONTROL_SURFACE_NOTES, { detail: notes }))
		}
		this.signalActivity("output", commands.length)
		return this.measurePerformance("output", commands.length, () => {
			if (this.outputCommandHandler?.(commands)) {
				return Promise.resolve(commands)
			}
			return this.outputManager.triggerAudioCommandsOnOutputs(commands)
		})
	}

	// Inputs -------------------------------------------
	addInput(input: IAudioInput) {
		if (this.#destroyed) {
			throw new Error("Chain has been deleted")
		}
		this.#inputManager.add(input)
	}
	addInputs(inputs: IAudioInput[]) {
		inputs.forEach((input) => this.addInput(input))
	}
	removeInput(input: IAudioInput) {
		this.#inputManager.remove(input)
	}

	setInputEnabled(input: IAudioInput, enabled: boolean): void {
		if (!this.inputs.includes(input) || enabled === this.#inputManager.isEnabled(input)) {
			return
		}
		if (!enabled) {
			this.clearNoteCommands()
		}
		this.#inputManager.setEnabled(input, enabled)
	}

	/**
	 * Fetch a specific input by ID
	 * @param name
	 * @returns
	 */
	getInput(name: string): IAudioInput | undefined {
		return this.#inputManager.getInput(name)
	}

	// Outputs -------------------------------------------
	addOutput(output: IAudioOutput) {
		if (this.#destroyed) {
			throw new Error("Chain has been deleted")
		}
		this.#outputManager.add(output)
	}
	addOutputs(outputs: IAudioOutput[]) {
		outputs.forEach((output) => this.addOutput(output))
	}
	removeOutput(output: IAudioOutput) {
		this.#outputManager.remove(output)
	}

	/**
	 * Cancel any playing notes and let them settle
	 */
	allNotesOff(): void {
		// Clear the audio command queue of pending note commands and stop playing notes
		this.clearNoteCommands()
	}

	/**
	 * Export the entire IOChain state to a compressed, URL-safe string
	 * The string can be stored, transmitted, or used in URLs
	 * @returns Compressed base64 string containing all chain data
	 */
	exportString(): string {
		const data: IOChainSerializedData = {
			version: 1,
			options: this.#options,
			transformersConfig: this.#transformerManager.exportData(),
			timerState: {
				BPM: this.#timer.BPM,
				isRunning: this.#timer.isRunning,
				position: this.#timer.divisionsElapsed
			},
			audioCommandQueue: this.#audioCommandQueue.toArray()
		}

		const json = JSON.stringify(data)
		// Use compressToBase64 which handles Unicode characters properly
		const compressed = compressToBase64(json)

		return compressed
	}

	/**
	 * Import an IOChain state from an exported string
	 * This will restore all transformers, timer state, and queued commands
	 * @param encodedString Compressed base64 string from exportString()
	 * @param options Optional configuration to merge with imported state:
	 *   - Passed to restore methods for internal processing
	 *   - Merged with restored options from the export
	 * @throws Error if the string is invalid or cannot be decompressed
	 */
	importString(encodedString: string, options?: Record<string, any>): void {
		try {
			// Decompress using lz-string which handles base64 properly
			const json = decompressFromBase64(encodedString)

			if (!json) {
				throw new Error("Failed to decompress data")
			}

			const data: IOChainSerializedData = JSON.parse(json)

			if (data.version !== 1) {
				throw new Error(`Unsupported IOChain version: ${data.version}`)
			}

			// Restore options: imported options, exported data options, then passed options
			this.#options = { ...this.#options, ...data.options, ...options }

			// Restore transformers configuration
			this.#transformerManager.importData(data.transformersConfig)

			// Restore timer state
			if (data.timerState) {
				this.#timer.BPM = data.timerState.BPM
				if (data.timerState.isRunning) {
					this.#timer.start()
				} else {
					this.#timer.stop()
				}
				this.#timer.divisionsElapsed = data.timerState.position
			}

			// Restore audio command queue
			this.#audioCommandQueue.clear()
			this.#audioCommandQueue.addAll(data.audioCommandQueue || [])
		} catch (error) {
			console.error("Failed to import IOChain state:", error)
			throw new Error(
				`Invalid IOChain export string: ${error instanceof Error ? error.message : String(error)}`
			)
		}
	}

	/**
	 * Export transformer configurations
	 * @returns JSON string of all active transformer configurations
	 */
	exportTransformers(): string {
		return this.#transformerManager.exportConfig()
	}

	/**
	 * Import transformer configurations
	 * Recreates transformers from saved configurations
	 * @param configString JSON string from exportTransformers()
	 * @param options Optional configuration passed to transformer manager
	 */
	importTransformers(configString: string, options?: Record<string, any>): void {
		try {
			this.#transformerManager.importConfig(configString)
			// Merge provided options into chain options
			if (options) {
				this.#options = { ...this.#options, ...options }
			}
		} catch (error) {
			console.error("Failed to import transformers:", error)
			throw new Error(
				`Invalid transformer config: ${error instanceof Error ? error.message : String(error)}`
			)
		}
	}

	/**
	 * Export available input device types for this platform
	 * Only exports input types that are available on the current system
	 * @returns Array of input type IDs that can run on this platform
	 */
	async exportInputTypes(): Promise<string[]> {
		const { INPUT_FACTORIES } = await import("./input-factory.ts")
		return INPUT_FACTORIES.filter((factory: any) => factory.isAvailable()).map(
			(factory: any) => factory.id
		)
	}

	/**
	 * Import and create input devices from available types
	 * Only creates inputs that are available on the current platform
	 * Skips unavailable inputs with a console warning
	 * @param inputTypeIds Array of input type IDs to attempt to create
	 * @param options Options passed to input factories
	 */
	async importInputTypes(inputTypeIds: string[], options?: Record<string, any>): Promise<void> {
		const { INPUT_FACTORIES, createInputById } = await import("./input-factory.ts")

		for (const typeId of inputTypeIds) {
			const factory = INPUT_FACTORIES.find((f: any) => f.id === typeId)

			if (!factory) {
				console.warn(`Input type not found: ${typeId}`)
				continue
			}

			if (!factory.isAvailable()) {
				console.info(`Input not available on this platform: ${factory.name} (${typeId})`)
				continue
			}

			try {
				const input = await createInputById(typeId, options)
				this.addInput(input)
				console.info(`Added input: ${factory.name}`)
			} catch (error) {
				console.error(`Failed to create input ${typeId}:`, error)
			}
		}
	}

	/**
	 * Export available output device types for this platform
	 * Only exports output types that are available on the current system
	 * @returns Array of output type IDs that can run on this platform
	 */
	async exportOutputTypes(): Promise<string[]> {
		const { OUTPUT_FACTORIES } = await import("./output-factory.ts")
		return OUTPUT_FACTORIES.filter((factory: any) => factory.isAvailable()).map(
			(factory: any) => factory.id
		)
	}

	/**
	 * Import and create output devices from available types
	 * Only creates outputs that are available on the current platform
	 * Skips unavailable outputs with a console warning
	 * @param outputTypeIds Array of output type IDs to attempt to create
	 * @param options Options passed to output factories
	 */
	async importOutputTypes(outputTypeIds: string[], options?: Record<string, any>): Promise<void> {
		const { OUTPUT_FACTORIES, createOutputById } = await import("./output-factory.ts")

		for (const typeId of outputTypeIds) {
			const factory = OUTPUT_FACTORIES.find((f: any) => f.id === typeId)

			if (!factory) {
				console.warn(`Output type not found: ${typeId}`)
				continue
			}

			if (!factory.isAvailable()) {
				console.info(`Output not available on this platform: ${factory.name} (${typeId})`)
				continue
			}

			try {
				const output = await createOutputById(typeId, options)
				this.addOutput(output)
				console.info(`Added output: ${factory.name}`)
			} catch (error) {
				console.error(`Failed to create output ${typeId}:`, error)
			}
		}
	}

	/**
	 * Kill this and clean up
	 */
	destroy(): void {
		if (this.#destroyed) {
			return
		}
		this.clearNoteCommands()
		this.#destroyed = true
		this.#generation++
		this.#audioCommandQueue.clear()
		this.#abortController.abort()
		this.#inputManager.destroy()
		this.#outputManager.destroy()
		this.#transformerManager.destroy()
	}

	// EVENTS -----------------------------------------------

	/**
	 * User has inputted something
	 * Now we have received these commands
	 * we can decide how to react
	 * either we cache them for scheduling later
	 * or we trigger them immediately
	 * but we always add them to our queue
	 * @param inputEvent
	 */
	onInputEvent(inputEvent: InputAudioEvent) {
		inputEvent.preventDefault()
		if (inputEvent.command.raw?.length && inputEvent.origin) {
			const command = inputEvent.command
			const signature = JSON.stringify([
				command.type,
				command.from,
				command.channel,
				command.number,
				command.value
			])
			const seen = this.#midiMessages.get(inputEvent.origin) ?? new Set<string>()
			if (seen.has(signature)) {
				return
			}
			seen.add(signature)
			this.#midiMessages.set(inputEvent.origin, seen)
		}
		if (this.inputCommandHandler?.(inputEvent)) {
			return
		}
		if (!this.isActive) {
			return
		}

		// extract command and add to queue for consumption later
		const audioCommand: IAudioCommand = inputEvent.command
		// Channel controllers and system messages must not be interpreted as notes
		// by pitch transformers, quantised, or swallowed by transport handling.
		const midiControl =
			(audioCommand.raw?.length || audioCommand.ump?.length) &&
			audioCommand.type !== NOTE_ON &&
			audioCommand.type !== NOTE_OFF
		if (midiControl) {
			const commands = this.#enabled
				? this.#transformerManager.transformMidiControls([audioCommand], this.timer)
				: [audioCommand]
			void this.triggerAudioCommandsOnDevice(commands)
		}
		const origin = inputEvent.origin ?? inputEvent
		let handled = handledTransport.get(this.timer)
		if (!handled) {
			handledTransport.set(this.timer, (handled = new WeakSet()))
		}
		const handleTransport = !handled.has(origin)
		handled.add(origin)
		if (
			this.transportCommand &&
			[
				PLAYBACK_TOGGLE,
				PLAYBACK_START,
				PLAYBACK_STOP,
				MIDI_START,
				MIDI_STOP,
				MIDI_CONTINUE
			].includes(audioCommand.type)
		) {
			if (handleTransport) {
				this.transportCommand(audioCommand.type)
			}
			this.dispatchEvent(inputEvent.clone())
			return
		}
		if (handleTransport) {
			switch (audioCommand.type) {
				case PLAYBACK_TOGGLE:
					this.timer.toggle()
					break

				case PLAYBACK_START:
				case MIDI_START:
					this.timer.start()
					break

				case PLAYBACK_STOP:
				case MIDI_STOP:
					this.timer.stop()
					break

				case TEMPO_TAP:
					this.timer.tapTempo()
					break

				case TEMPO_INCREASE:
					this.timer.BPM++
					break

				case TEMPO_DECREASE:
					this.timer.BPM--
					break

				case DVS_CLOCK:
				case MIDI_CLOCK:
					// MIDI clock signal received - update timing if available in command
					if (Number.isFinite(audioCommand.bpm) && audioCommand.bpm! > 0) {
						// Synchronize to MIDI clock BPM if provided
						this.timer.BPM = Math.round(audioCommand.bpm!)
					}
					break

				case MIDI_CONTINUE:
					// Continue playback from current position (MIDI clock command)
					if (!this.timer.isRunning) {
						this.timer.start()
					}
					break
			}
		}
		if (midiControl) {
			this.dispatchEvent(inputEvent.clone())
			return
		}
		// NB. ensure that the timing is set for it to be scheduled
		const played = this.isLive
			? this.playLive(audioCommand)
			: this.addCommandToQueue(audioCommand)
		played.then(() => {
			// redispatch event (do not update UI yet)
			if (!this.isDestroyed) {
				this.dispatchEvent(inputEvent.clone())
			}
		})
	}

	/**
	 * The Input array has changed
	 * @param inputEvent
	 */
	onInputsUpdated(inputEvent: CustomEvent) {
		inputEvent.preventDefault()
		this.dispatchEvent(new CustomEvent(inputEvent.type, { detail: inputEvent.detail }))
	}

	/**
	 * Transformer has moved, been added or removed
	 * @param transformerEvent
	 */
	onTransformersChanged(transformerEvent: CustomEvent): void {
		transformerEvent.preventDefault()
		const cleanup = ((transformerEvent.detail?.removed ?? []) as ITransformer[]).flatMap(
			(transformer) => transformer.stop?.(this.timer.now) ?? []
		)
		this.triggerCleanupCommands(cleanup)
		this.clearNoteCommands()
		this.dispatchEvent(
			new CustomEvent(transformerEvent.type, { detail: transformerEvent.detail })
		)
	}

	/**
	 * An Output event has occurred in OutputManager
	 * @param outputEvent
	 */
	onOutputEvent(outputEvent: OutputAudioEvent): void {
		outputEvent.preventDefault()
		this.dispatchEvent(outputEvent.clone())
	}

	/**
	 * Outputs have been updated in the OutputManager
	 * @param outputEvent
	 */
	onOutputsUpdated(outputEvent: CustomEvent): void {
		outputEvent.preventDefault()
		this.dispatchEvent(new CustomEvent(outputEvent.type, { detail: outputEvent.detail }))
	}
}
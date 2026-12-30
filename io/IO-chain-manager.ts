import { OutputAudioRouting } from "./output-audio-routing"
import {
	EVENT_CHAIN_ADDED,
	EVENT_CHAIN_REMOVED,
	EVENT_CHAIN_ACTIVE_CHANGED,
	EVENT_CHAINS_UPDATED,
	EVENT_TRANSPORT_CHANGED,
	EVENT_INPUTS_UPDATED,
	EVENT_OUTPUTS_UPDATED,
	EVENT_TRANSFORMERS_UPDATED,
	EVENT_CONFIGURATION_CHANGED
} from "../events/event-constants.ts"
export {
	EVENT_CHAIN_ADDED,
	EVENT_CHAIN_REMOVED,
	EVENT_CHAIN_ACTIVE_CHANGED,
	EVENT_CHAINS_UPDATED
} from "../events/event-constants.ts"
import { compressToBase64, decompressFromBase64 } from "lz-string"
import {
	chordAt,
	defaultMusicTools,
	parseMusicTools,
	parseMusicalTiming,
	type MusicalTiming,
	type MusicToolsState
} from "./music-tools"
import { TransformerChordTrack } from "./transformers/transformer-chord-track"
import { TransformerImprovPartner } from "./transformers/transformer-improv-partner"
import {
	EVENT_CONNECTION_CHANGED,
	EVENT_DEVICES_AWAITING_PERMISSION,
	EVENT_WORKSPACE_RESTORED
} from "../events/event-constants"
import { autoStartDevice, isAutoStartable, type AutoStartOutcome } from "./device-autostart"
import type { MediaPermission } from "./media-permissions"
import {
	EVENT_HARMONY_CHANGED,
	EVENT_HARMONY_SETTINGS_CHANGED,
	EVENT_MUSICAL_TIMING_CHANGED,
	EVENT_TEMPO_CHANGED
} from "../events/event-constants"
import { parseHarmony, sameHarmony, type HarmonicState } from "./harmony"
import { applySessionKey, setSessionKeySource, usesSessionKey } from "./transformers/apply-key"
import { deviceId, deviceDefinition, defineDevice } from "./device-definition"
import { restoreDevice, UnavailableDevice, type SavedDevice } from "./workspace-devices"
import { subscribeControls } from "./component-ui"
import { tranformerFactory } from "./transformer-factory"
import type { Transformer } from "./transformers/abstract-transformer"
import { EVENT_DESTROYED } from "../events/event-constants"
import OutputManager from "./output-manager"
import { installEnsembleControls } from "./ensemble-controls"
import AbstractInput from "./inputs/abstract-input"
import {
	INPUT_EVENT,
	PLAYBACK_TOGGLE,
	PLAYBACK_STOP,
	MIDI_STOP,
	CONTROL_CHANGE
} from "../commands/commands"

/**
 * Manager for managing multiple IOChain instances
 * Handles creation, persistence, and lifecycle of multiple IO chains
 */
import IOChain from "./IO-chain"
import { configurationUpdate, isConfigurationUpdate } from "./configuration-events"
import IOChainFactory, { type IOChainPreset } from "./IO-chain-factory"

import type { Timer } from "netronome"
import type { IAudioInput } from "./inputs/input-interface"
import type { IAudioOutput } from "./outputs/output-interface"
import type { AudioClockTick } from "../timing/audio-clock-tick.ts"
import type { TimerPerformanceMeasurement } from "./outputs/performance-metrics"
import type { IAudioCommand } from "../commands/audio-command-interface.ts"
import type AudioEvent from "../models/audio-event.ts"

export interface IOChainManagerOptions {
	/**
	 * The timer instance for all chains
	 */
	timer: Timer

	/**
	 * The audio output mixer (GainNode) shared by all chains
	 */
	outputMixer: GainNode

	/**
	 * AudioContext for outputs that require it
	 */
	audioContext?: AudioContext

	/**
	 * Attempt to auto-connect hardware inputs
	 */
	autoConnect?: boolean
	/**
	 * Start devices with a Start / Stop control as they are restored or added, unless the
	 * browser would need to ask first (default true). Devices the person stopped stay stopped.
	 */
	autoStart?: boolean
	externalDevices?: Record<string, object>
}

/** A device left stopped because starting it would prompt for the microphone or camera */
export interface DeviceAwaitingPermission {
	id: string
	device: any
	direction: "input" | "output"
	permissions: readonly MediaPermission[]
}

type Direction = "input" | "output"

/** Heavy engines (SuperSonic, Yoshimi) all booting at once stalls the page, so a few at a time. */
const EMPTY_TIMING = Object.freeze({})
const AUTO_START_CONCURRENCY = 2
/** A start that takes this long is reported as failed; it carries on in the background. */
const AUTO_START_TIMEOUT_MS = 30_000

class Semaphore {
	#free: number
	#waiting: Array<() => void> = []
	constructor(slots: number) {
		this.#free = slots
	}
	async run<T>(work: () => Promise<T>): Promise<T> {
		if (this.#free > 0) {
			this.#free--
		} else {
			await new Promise<void>((resolve) => this.#waiting.push(resolve))
		}
		try {
			return await work()
		} finally {
			const next = this.#waiting.shift()
			if (next) {
				next()
			} else {
				this.#free++
			}
		}
	}
}

/** What a workspace export includes beyond the instruments, chains and routes. */
export interface ExportWorkspaceOptions {
	/**
	 * Include which devices are stopped (default true). Running state belongs to this
	 * machine, so shared rooms export and compare without it.
	 */
	runState?: boolean
}

export interface RestoreWorkspaceOptions {
	/**
	 * Ignore the saved stopped lists and keep this machine's own: devices that are stopped
	 * here stay stopped, and the rest start. Used when a shared room sends a workspace.
	 */
	keepRunState?: boolean
}

/** Transformer settings that stay with each chain's copy of a global transformer. */
const LOCAL_TRANSFORMER_SETTINGS = new Set(["type", "midiControlId", "available", "enabled"])

/** Shared group id of a global transformer; every chain holds its own copy of the group. */
export function globalTransformerId(transformer: object): string | undefined {
	const id = (transformer as { options?: Record<string, unknown> }).options?.globalId
	return typeof id === "string" && id ? id : undefined
}

/** A fresh transformer with the same settings, under its own MIDI control id. */
function copyTransformer(transformer: Transformer<any>): Transformer<any> {
	const options = JSON.parse(transformer.exportConfig())
	delete options.midiControlId
	return tranformerFactory(transformer.type, options) as Transformer<any>
}

/**
 * Manages multiple IOChain instances with lifecycle and persistence
 */
export class IOChainManager extends EventTarget {
	#chains: Map<string, IOChain> = new Map()
	#activeChainId: string | null = null
	#options: IOChainManagerOptions
	#abortController: AbortController
	#chainIdCounter: number = 0
	#subscriptions = new Map<string, AbortController>()
	#devices = new Map<
		string,
		{ device: any; direction: "input" | "output"; chains: Set<string> }
	>()
	/** Inputs, outputs and effects attached to every chain, including chains added later */
	#globalDevices = new Set<string>()
	#mirrorSubscriptions = new Map<Transformer<any>, () => void>()
	#mirroring = false
	/** A muted chain's stand-in while a device is tried in it before being added */
	#audition?: { source: IOChain; chain: IOChain; controller: AbortController }
	/** Devices removed from every chain while an audition still used them */
	#auditionHeld = new Map<string, any>()
	#restoring = false
	/**
	 * Devices seen running at some point. One of these that is stopped now was stopped by
	 * the person, and is saved as stopped; a device that never ran (still starting, failed,
	 * or waiting on a gesture or permission) is not, so it is tried again next time.
	 */
	#ranOnce = new WeakSet<object>()
	/** Devices a restored workspace remembered as stopped, which have not run since */
	#restoredStopped = new WeakSet<object>()
	#watched = new WeakSet<object>()
	#awaitingPermission = new Map<object, readonly MediaPermission[]>()
	#startSlots = new Semaphore(AUTO_START_CONCURRENCY)
	#autoStarting: Promise<void> = Promise.resolve()
	#configurationTimer?: ReturnType<typeof setTimeout>
	restoreWarnings: string[] = []
	#transportQueue: Promise<void> = Promise.resolve()
	#transportRunning: boolean | undefined
	transportHandler?: (type: string) => void
	controlChangeHandler?: (command: IAudioCommand) => boolean
	/** Hardware triggers for surface gadgets; consumed messages never reach instruments. */
	triggerHandler?: (command: IAudioCommand) => boolean
	clockCommandHandler?: (command: IAudioCommand) => boolean
	sessionInputHandler?: (chainId: string, command: IAudioCommand) => boolean
	sessionOutputHandler?: (chainId: string, commands: IAudioCommand[]) => boolean
	externallyControlledTransport = false
	#legacyHarmonyControl = false
	#harmonyOwners = new Set<string>()
	get externallyControlledHarmony(): boolean {
		return this.#legacyHarmonyControl || this.#harmonyOwners.size > 0
	}
	set externallyControlledHarmony(value: boolean) {
		this.#legacyHarmonyControl = value
	}
	claimHarmonySource(source: string): boolean {
		if (
			this.#legacyHarmonyControl ||
			[...this.#harmonyOwners].some((owner) => owner !== source)
		) {
			return false
		}
		this.#harmonyOwners.add(source)
		return true
	}
	releaseHarmonySource(source: string): void {
		this.#harmonyOwners.delete(source)
	}
	#handledControls = new WeakMap<object, boolean>()
	#clockOutputs = new Set<IAudioOutput>()
	#timedInputs = new Set<IAudioInput>()
	#inputTransportRunning = false
	#musicTools: MusicToolsState = defaultMusicTools()
	get musicTools(): MusicToolsState {
		return structuredClone(this.#musicTools)
	}
	setMusicTools(value: MusicToolsState): void {
		const before = this.harmony
		this.#musicTools = parseMusicTools(value)
		this.changed()
		this.dispatchEvent(new Event(EVENT_HARMONY_SETTINGS_CHANGED))
		if (!sameHarmony(before, this.harmony)) {
			this.dispatchEvent(new Event(EVENT_HARMONY_CHANGED))
		}
	}
	get harmony(): HarmonicState {
		return parseHarmony(this.#musicTools.harmony)
	}
	get musicalTiming(): MusicalTiming {
		return parseMusicalTiming(this.#musicTools.timing ?? {})
	}
	// Timing is validated on write. The scheduler only reads it, even at high PPQ.
	get playbackTiming(): Readonly<MusicalTiming> {
		return this.#musicTools.timing ?? EMPTY_TIMING
	}
	notifyTempoChanged(): void {
		this.dispatchEvent(new Event(EVENT_TEMPO_CHANGED))
	}
	setMusicalTiming(value: MusicalTiming, source = "local"): void {
		const next = parseMusicalTiming(value)
		if (JSON.stringify(next) === JSON.stringify(this.musicalTiming)) {
			return
		}
		this.#musicTools.timing = next
		this.dispatchEvent(new CustomEvent(EVENT_MUSICAL_TIMING_CHANGED, { detail: { source } }))
	}
	setHarmony(value: HarmonicState, source = "local"): void {
		const next = parseHarmony(value)
		if (sameHarmony(next, this.#musicTools.harmony)) {
			return
		}
		this.#musicTools.harmony = next
		this.applyHarmony()
		this.dispatchEvent(new CustomEvent(EVENT_HARMONY_CHANGED, { detail: { source } }))
	}
	private applyHarmony(): void {
		for (const chain of this.liveChains) {
			for (const transformer of chain.transformers) {
				if (usesSessionKey(transformer)) {
					applySessionKey(transformer, this.harmony)
				}
				transformer.setHarmony?.(this.harmony)
			}
			for (const output of chain.outputs) {
				output.setHarmony?.(this.harmony)
			}
			const follows = chain.transformers.some(
				(transformer) => transformer instanceof TransformerChordTrack
			)
			const context = {
				harmony: this.harmony,
				progression: follows ? this.#musicTools.progression : undefined,
				outputs: chain.outputs.map((output) => output.name),
				drumPads: chain.outputs.find((output) => output.drumPads?.length)?.drumPads
			}
			for (const input of chain.inputs) {
				input.setMusicalContext?.(context)
			}
		}
	}
	updateMusicalBeat(beat: number): void {
		if (!Number.isFinite(beat)) {
			return
		}
		const chord = chordAt(this.#musicTools.progression, beat)
		if (this.#musicTools.playSections && !this.externallyControlledHarmony) {
			const { harmony } = this
			this.setHarmony(
				{
					root: chord.key ?? harmony.root,
					scale: chord.scale ?? harmony.scale,
					chord: chord.mask,
					chordRoot: chord.root,
					...(chord.bass === undefined ? {} : { bass: chord.bass })
				},
				"progression"
			)
		}
		for (const chain of this.liveChains) {
			const follows = chain.transformers.some(
				(transformer) => transformer instanceof TransformerChordTrack
			)
			for (const input of chain.inputs) {
				input.setMusicalBeat?.(beat)
			}
			for (const transformer of chain.transformers) {
				transformer.setMusicalBeat?.(beat)
				if (transformer instanceof TransformerImprovPartner) {
					transformer.mask = follows ? chord.mask : 4095
				}
			}
		}
	}

	get transportRunning(): boolean {
		return this.externallyControlledTransport
			? this.#options.timer.isRunning
			: (this.#transportRunning ?? this.#options.timer.isRunning)
	}

	transport(request: "start" | "stop" | "reset" | "toggle"): Promise<void> {
		const operation = this.#transportQueue.then(async () => {
			const action =
				request === "toggle" ? (this.transportRunning ? "stop" : "start") : request
			const timer = this.#options.timer as Timer & { resetTimer(): void }
			if (action === "start") {
				if (this.transportRunning) {
					return
				}
				this.liveChains.forEach((chain) => chain.clearNoteCommands())
				await timer.start()
				this.#transportRunning = true
			} else {
				await timer.stop()
				this.#transportRunning = false
				this.stopClock()
				this.liveChains.forEach((chain) => chain.clearNoteCommands())
				await Promise.all(
					[...new Set(this.liveChains.flatMap((chain) => chain.outputs))].map((output) =>
						OutputManager.settled(output)
					)
				)
				if (action === "reset") {
					timer.resetTimer()
				}
			}
			this.dispatchEvent(new Event(EVENT_TRANSPORT_CHANGED))
		})
		this.#transportQueue = operation.catch(() => {})
		return operation
	}

	handleTransportCommand(type: string): Promise<void> {
		return this.transport(
			type === PLAYBACK_TOGGLE
				? "toggle"
				: [PLAYBACK_STOP, MIDI_STOP].includes(type)
					? "stop"
					: "start"
		)
	}

	get entries(): Array<[string, IOChain]> {
		return [...this.#chains.entries()]
	}
	get devices() {
		return [...this.#devices].map(([id, value]) => ({ id, ...value }))
	}
	get deviceOptions() {
		return {
			now: () => (this.#options.timer as Timer & { now: number }).now,
			getBpm: () => this.#options.timer.BPM,
			getBeat: () => {
				const timer = this.#options.timer as Timer & {
					totalBarsElapsed?: number
					divisionsElapsed?: number
					divisions?: number
				}
				if (
					Number.isFinite(timer.totalBarsElapsed) &&
					Number.isFinite(timer.divisionsElapsed) &&
					Number.isFinite(timer.divisions) &&
					timer.divisions! > 0
				) {
					return timer.totalBarsElapsed! + timer.divisionsElapsed! / timer.divisions!
				}
				return undefined
			},
			audioContext: this.audioContext,
			mixer: this.outputMixer
		}
	}

	private changed = (event?: Event) => {
		if (this.#restoring) {
			return
		}
		clearTimeout(this.#configurationTimer)
		if (isConfigurationUpdate(event)) {
			// Persist the edited values after the gesture settles. Sound edits do
			// not rebuild device ownership, harmony, pickers, and workspace tabs.
			this.#configurationTimer = setTimeout(() => {
				this.#configurationTimer = undefined
				this.dispatchEvent(configurationUpdate(EVENT_CHAINS_UPDATED))
			}, 160)
			return
		}
		this.syncDevices()
		this.syncGlobalTransformers()
		this.applyHarmony()
		this.applyProgression()
		this.dispatchEvent(new Event(EVENT_CHAINS_UPDATED))
	}

	private applyProgression(): void {
		for (const chain of this.liveChains) {
			for (const transformer of chain.transformers) {
				if (transformer instanceof TransformerChordTrack) {
					transformer.setProgression(this.#musicTools.progression)
				}
			}
		}
	}

	/** Registered chains plus the audition chain that plays in its source's place */
	private get liveChains(): IOChain[] {
		return this.#audition ? [...this.chains, this.#audition.chain] : this.chains
	}

	private audioRouting?: OutputAudioRouting
	getOutputChannel(output: IAudioOutput): GainNode | undefined {
		return this.audioRouting?.getChannel(output)
	}

	private syncDevices(): void {
		const next = new Map<
			string,
			{ device: any; direction: "input" | "output"; chains: Set<string> }
		>()
		const retain = (device: any, direction: "input" | "output", chainId: string) => {
			const id = deviceId(device)
			if (!next.has(id)) {
				next.set(id, { device, direction, chains: new Set() })
			}
			next.get(id)!.chains.add(chainId)
		}
		this.#chains.forEach((chain, id) => {
			chain.inputs.forEach((input) => retain(input, "input", id))
			chain.outputs.forEach((output) => retain(output, "output", id))
		})
		// Keyboard display outputs depend on their input even when that input is
		// detached from a particular chain.
		next.forEach((entry) => {
			let inputId: string | undefined
			try {
				inputId = deviceDefinition(entry.device).inputId
			} catch {
				return
			}
			if (inputId && !next.has(inputId) && this.#devices.has(inputId)) {
				next.set(inputId, { ...this.#devices.get(inputId)!, chains: new Set() })
			}
		})
		const removed = [...this.#devices].filter(
			([id, entry]) => next.get(id)?.device !== entry.device
		)
		const added = [...next]
			.filter(([id, entry]) => this.#devices.get(id)?.device !== entry.device)
			.map(([id, entry]) => ({ id, device: entry.device }))
		this.#devices = next
		for (const id of this.#globalDevices) {
			if (!next.get(id)?.chains.size) {
				this.#globalDevices.delete(id)
			}
		}
		this.observeRunState()
		this.autoStart(added)
		removed.forEach(([id, entry]) => {
			void this.disposeDevice(id, entry.device)
		})
		this.syncRouting()
	}

	private syncRouting(): void {
		this.audioRouting ??= new OutputAudioRouting(this.outputMixer)
		// Global effects run last, in one order, so a shared effect sends every chain's
		// audio to the same place instead of mixing chains' downstream routes.
		this.audioRouting.sync(
			this.liveChains,
			[...this.#globalDevices].map((id) => this.#devices.get(id)?.device).filter(Boolean)
		)
		this.syncClockOutputs()
	}

	private timingOutputs(method: "onClockTick" | "recordTimerPerformance") {
		const outputs = new Set<IAudioOutput>()
		for (const chain of this.liveChains) {
			if (!chain.isActive || chain.isDestroyed) {
				continue
			}
			for (const output of chain.outputs) {
				if (output[method] && chain.outputManager.isEnabled(output)) {
					outputs.add(output)
				}
			}
		}
		return outputs
	}

	private syncClockOutputs(): void {
		const next = this.timingOutputs("onClockTick")
		for (const output of this.#clockOutputs) {
			if (!next.has(output)) {
				output.stopClock?.()
			}
		}
		this.#clockOutputs = next
	}

	updateClock(tick: Readonly<AudioClockTick>): void {
		if (!this.transportRunning) {
			this.stopClock()
			return
		}
		this.syncClockOutputs()
		for (const output of this.#clockOutputs) {
			output.onClockTick?.(tick)
		}
	}

	recordTimerPerformance(measurement: Readonly<TimerPerformanceMeasurement>): void {
		if (!this.transportRunning) {
			return
		}
		const monitors = this.timingOutputs("recordTimerPerformance")
		for (const output of monitors) {
			output.recordTimerPerformance!(measurement)
		}
	}

	stopClock(): void {
		for (const output of this.#clockOutputs) {
			output.stopClock?.()
		}
		for (const input of this.#timedInputs) {
			input.stopClock?.()
		}
		this.#timedInputs.clear()
		this.#inputTransportRunning = false
	}

	/**
	 * Start devices as if their Start button had been pressed, in the background so a slow
	 * or unreachable device never holds up loading, a couple at a time. Failures are logged
	 * and leave the device stopped; `stopped` ids (a remembered, deliberate Stop) are left alone.
	 */
	private autoStart(
		devices: Array<{ id: string; device: any }>,
		stopped: ReadonlySet<string> = new Set()
	): void {
		if (this.#options.autoStart === false) {
			return
		}
		const targets = devices.filter(
			({ device }) => isAutoStartable(device) && !device.isConnected
		)
		targets.forEach(({ id, device }) => {
			if (stopped.has(id)) {
				this.#restoredStopped.add(device)
			}
			this.watchRunState(device)
		})
		const starting = targets.filter(({ id }) => !stopped.has(id))
		if (!starting.length) {
			return
		}
		const pass = Promise.all(
			starting.map(({ id, device }) =>
				this.#startSlots.run(async () => {
					if (this.#devices.get(id)?.device !== device) {
						return
					}
					this.settleAutoStart(
						await autoStartDevice(device, { timeoutMs: AUTO_START_TIMEOUT_MS })
					)
					// Removed or replaced while connect() was pending: do not leave it open.
					await this.releaseIfDropped(device)
				})
			)
		)
			.then(() => {
				if (this.#awaitingPermission.size) {
					this.dispatchEvent(new Event(EVENT_DEVICES_AWAITING_PERMISSION))
				}
			})
			.catch((error) => console.warn("Starting devices failed", error))
		this.#autoStarting = Promise.all([this.#autoStarting, pass]).then(() => {})
	}

	/** A device that is connected now has run: a later Stop is the person's, and is saved. */
	private watchRunState(device: any): void {
		this.noteRunning(device)
		if (!(device instanceof EventTarget) || this.#watched.has(device)) {
			return
		}
		this.#watched.add(device)
		device.addEventListener(EVENT_CONNECTION_CHANGED, () => this.noteRunning(device))
	}

	private noteRunning(device: any): void {
		if (device?.isConnected) {
			this.#ranOnce.add(device)
			this.#restoredStopped.delete(device)
			this.#awaitingPermission.delete(device)
		}
	}

	/** Devices without a connection event are noticed whenever the workspace is looked at. */
	private observeRunState(): void {
		this.#devices.forEach(({ device }) => {
			if (isAutoStartable(device)) {
				this.noteRunning(device)
			}
		})
	}

	private isHeld(device: any): boolean {
		const audition = this.#audition?.chain
		return (
			[...this.#devices.values()].some((entry) => entry.device === device) ||
			[...this.#auditionHeld.values()].includes(device) ||
			Object.values(this.#options.externalDevices ?? {}).includes(device) ||
			Boolean(audition?.inputs.includes(device) || audition?.outputs.includes(device))
		)
	}

	private async releaseIfDropped(device: any): Promise<void> {
		if (this.isHeld(device)) {
			return
		}
		try {
			await device.disconnect?.()
		} catch (error) {
			console.warn("Device cleanup failed", error)
		}
	}

	private settleAutoStart({ device, result, permissions }: AutoStartOutcome): void {
		switch (result) {
			case "needs-permission":
				this.#awaitingPermission.set(device, permissions ?? [])
				break
			case "already-connected":
			case "started":
				this.noteRunning(device)
				break
		}
	}

	/** Settles once every automatic start begun so far has finished (or failed). */
	whenDevicesStarted(): Promise<void> {
		return this.#autoStarting
	}

	/**
	 * Devices left stopped because starting them would make the browser ask for the
	 * microphone or camera. Offer an "Allow microphone" button, then call
	 * `startDevicesAwaitingPermission` from its click. Listen for
	 * EVENT_DEVICES_AWAITING_PERMISSION to learn when the list is ready.
	 */
	devicesAwaitingPermission(): DeviceAwaitingPermission[] {
		return this.devices.flatMap(({ id, device, direction }) => {
			const permissions = this.#awaitingPermission.get(device)
			return permissions && !device.isConnected
				? [{ id, device, direction, permissions }]
				: []
		})
	}

	/** Start the waiting devices (all, or those needing `permission`); call from a click. */
	async startDevicesAwaitingPermission(permission?: MediaPermission): Promise<void> {
		const waiting = this.devicesAwaitingPermission().filter(
			(entry) => !permission || entry.permissions.includes(permission)
		)
		await Promise.all(
			waiting.map(async ({ device }) => {
				this.settleAutoStart(await autoStartDevice(device, { userInitiated: true }))
			})
		)
		this.dispatchEvent(new Event(EVENT_DEVICES_AWAITING_PERMISSION))
	}

	private async disposeDevice(id: string, device: any): Promise<void> {
		if (Object.values(this.#options.externalDevices ?? {}).includes(device)) {
			return
		}
		await OutputManager.settled(device)
		if (this.#devices.get(id)?.device === device) {
			return
		}
		const audition = this.#audition?.chain
		if (audition && (audition.inputs.includes(device) || audition.outputs.includes(device))) {
			// Still playing in the audition: dispose once the audition ends.
			this.#auditionHeld.set(id, device)
			return
		}
		try {
			if (device.destroyGui) {
				await device.destroyGui()
			}
			if (device.disconnect) {
				await device.disconnect()
			}
			if (device.destroy && device.destroy !== AbstractInput.prototype.destroy) {
				await device.destroy()
			} else {
				device.output?.disconnect?.()
			}
		} catch (error) {
			console.warn("Device cleanup failed", error)
		}
	}

	createEmptyChain(): string {
		const chain = new IOChain(this.#options.timer)
		chain.setTransformers([])
		return this.addChain(chain)
	}

	/**
	 * Add a device to a chain. A global device joins every chain, and every chain
	 * created later, so it receives (or plays) all routes.
	 */
	addDevice(
		chain: IOChain,
		device: any,
		direction: Direction,
		{ global = false }: { global?: boolean } = {}
	): void {
		if (!this.chains.includes(chain) || chain.isDestroyed) {
			void this.disposeDevice(deviceId(device), device)
			throw new Error("The target chain was deleted while the device was loading")
		}
		if (global) {
			this.#globalDevices.add(deviceId(device))
		}
		for (const target of global ? [chain, ...this.chains] : [chain]) {
			this.attach(target, device, direction)
		}
	}

	replaceDevice(chain: IOChain, previous: any, device: any, direction: Direction): void {
		if (
			!this.hasDevice(chain, previous, direction) ||
			chain.isDestroyed ||
			!this.chains.includes(chain)
		) {
			void this.disposeDevice(deviceId(device), device)
			throw new Error("The device or chain was removed while its replacement was loading")
		}
		if (previous === device) {
			return
		}
		// Swapping a global device swaps it everywhere and keeps it global.
		const global = this.isGlobalDevice(previous)
		if (global) {
			this.#globalDevices.add(deviceId(device))
		}
		for (const target of global
			? this.chains.filter((item) => this.hasDevice(item, previous, direction))
			: [chain]) {
			const enabled =
				direction === "input"
					? target.inputManager.isEnabled(previous)
					: target.outputManager.isEnabled(previous)
			this.attach(target, device, direction)
			if (direction === "input") {
				target.setInputEnabled(device, enabled)
				target.clearNoteCommands()
				target.removeInput(previous)
			} else {
				target.outputManager.setEnabled(device, enabled)
				target.removeOutput(previous)
			}
		}
		this.#globalDevices.delete(deviceId(previous))
	}

	/** Remove a device from a chain; a global device leaves every chain. */
	removeDevice(chain: IOChain, device: any, direction: Direction): void {
		const global = this.isGlobalDevice(device)
		this.#globalDevices.delete(deviceId(device))
		for (const target of global ? this.chains : [chain]) {
			this.detach(target, device, direction)
		}
	}

	/** Remove a device from one chain, releasing notes it was holding there */
	private detach(chain: IOChain, device: any, direction: Direction): void {
		if (!this.hasDevice(chain, device, direction)) {
			return
		}
		if (direction === "input") {
			// The note-offs of held notes would never arrive once the input is detached.
			chain.clearNoteCommands()
			chain.removeInput(device)
		} else {
			chain.removeOutput(device)
		}
	}

	isGlobalDevice(device: object): boolean {
		return this.#globalDevices.has(deviceId(device))
	}

	/**
	 * Make a device global (attach it to every chain) or local again, keeping it
	 * only in the given chain.
	 */
	setDeviceGlobal(chain: IOChain, device: any, direction: Direction, global: boolean): void {
		if (global === this.isGlobalDevice(device)) {
			return
		}
		if (global) {
			this.addDevice(chain, device, direction, { global: true })
			// Already in every chain: nothing else changes, so announce the new state.
			this.changed()
			return
		}
		this.#globalDevices.delete(deviceId(device))
		this.attach(chain, device, direction)
		for (const target of this.chains) {
			if (target !== chain) {
				this.detach(target, device, direction)
			}
		}
		this.changed()
	}

	private hasDevice(chain: IOChain, device: any, direction: Direction): boolean {
		return direction === "input"
			? chain.inputs.includes(device)
			: chain.outputs.includes(device)
	}

	private attach(chain: IOChain, device: any, direction: Direction): void {
		if (this.hasDevice(chain, device, direction)) {
			return
		}
		if (direction === "input") {
			chain.addInput(device)
		} else {
			chain.addOutput(device)
		}
	}

	/**
	 * Add a transformer to a chain. A global transformer is copied into every chain
	 * (and every chain created later); the copies share their settings but keep
	 * their own running state.
	 */
	addTransformer(
		chain: IOChain,
		transformer: Transformer<any>,
		{ global = false }: { global?: boolean } = {}
	): void {
		if (!this.chains.includes(chain) || chain.isDestroyed) {
			transformer.destroy()
			throw new Error("This chain has been deleted")
		}
		if (global) {
			transformer.setConfig("globalId", crypto.randomUUID())
		} else if (globalTransformerId(transformer)) {
			transformer.setConfig("globalId", undefined)
		}
		chain.appendTransformer(transformer)
		if (global) {
			for (const target of this.chains) {
				if (target !== chain) {
					target.appendTransformer(copyTransformer(transformer))
				}
			}
		}
	}

	/** Choose whether a transformer's key follows the session key or its own settings. */
	setTransformerKeySource(chain: IOChain, transformer: Transformer<any>, session: boolean): void {
		setSessionKeySource(transformer, session)
		if (session) {
			applySessionKey(transformer, this.harmony)
		}
		chain.dispatchEvent(new Event(EVENT_CONFIGURATION_CHANGED))
		this.changed()
	}

	/** Swap a transformer; swapping a global transformer swaps every chain's copy. */
	replaceTransformer(chain: IOChain, previous: Transformer<any>, next: Transformer<any>): void {
		if (chain.isDestroyed || !chain.transformerManager.getTransformers().includes(previous)) {
			next.destroy()
			throw new Error("This transformer has been removed")
		}
		const group = globalTransformerId(previous)
		next.setConfig("globalId", group ? crypto.randomUUID() : undefined)
		for (const target of group ? this.chains : [chain]) {
			const members = target.transformerManager
				.getTransformers()
				.filter(
					(item) => item === previous || (group && globalTransformerId(item) === group)
				)
			if (!members.length) {
				continue
			}
			target.clearNoteCommands()
			target.setTransformers(
				target.transformerManager
					.getTransformers()
					.map((item) =>
						members.includes(item)
							? item === previous
								? next
								: copyTransformer(next)
							: item
					)
			)
		}
	}

	/** Remove a transformer; removing a global transformer removes every chain's copy. */
	removeTransformer(chain: IOChain, transformer: Transformer<any>): void {
		const group = globalTransformerId(transformer)
		if (!group) {
			chain.removeTransformer(transformer)
			return
		}
		for (const target of this.chains) {
			for (const item of [...target.transformerManager.getTransformers()]) {
				if (globalTransformerId(item) === group) {
					target.removeTransformer(item)
				}
			}
		}
	}

	isGlobalTransformer(transformer: object): boolean {
		return Boolean(globalTransformerId(transformer))
	}

	/**
	 * Make a transformer global (copied into every chain) or local again, keeping
	 * only this chain's copy.
	 */
	setTransformerGlobal(chain: IOChain, transformer: Transformer<any>, global: boolean): void {
		const group = globalTransformerId(transformer)
		if (global === Boolean(group)) {
			return
		}
		if (global) {
			transformer.setConfig("globalId", crypto.randomUUID())
			for (const target of this.chains) {
				if (target !== chain) {
					target.appendTransformer(copyTransformer(transformer))
				}
			}
		} else {
			transformer.setConfig("globalId", undefined)
			for (const target of this.chains) {
				for (const item of [...target.transformerManager.getTransformers()]) {
					if (item !== transformer && globalTransformerId(item) === group) {
						target.removeTransformer(item)
					}
				}
			}
		}
		this.changed()
	}

	/** Copy each global device and transformer into a chain that lacks them. */
	private applyGlobals(chain: IOChain): void {
		for (const id of this.#globalDevices) {
			const entry = this.#devices.get(id)
			if (entry) {
				this.attach(chain, entry.device, entry.direction)
			}
		}
		const present = new Set(chain.transformerManager.getTransformers().map(globalTransformerId))
		for (const other of this.chains) {
			for (const transformer of other.transformerManager.getTransformers()) {
				const group = globalTransformerId(transformer)
				if (group && !present.has(group)) {
					present.add(group)
					chain.appendTransformer(copyTransformer(transformer))
				}
			}
		}
	}

	/** Keep the settings of each global transformer's copies in step. */
	private syncGlobalTransformers(): void {
		const live = new Set(
			this.chains.flatMap((chain) =>
				chain.transformerManager.getTransformers().filter(globalTransformerId)
			)
		)
		for (const [transformer, unsubscribe] of this.#mirrorSubscriptions) {
			if (!live.has(transformer)) {
				unsubscribe()
				this.#mirrorSubscriptions.delete(transformer)
			}
		}
		for (const transformer of live) {
			if (!this.#mirrorSubscriptions.has(transformer)) {
				this.#mirrorSubscriptions.set(
					transformer,
					subscribeControls(transformer, () => this.mirrorTransformer(transformer))
				)
			}
		}
	}

	private mirrorTransformer(source: Transformer<any>): void {
		const group = globalTransformerId(source)
		if (this.#mirroring || !group) {
			return
		}
		const settings = Object.entries(JSON.parse(source.exportConfig())).filter(
			([key]) => !LOCAL_TRANSFORMER_SETTINGS.has(key)
		)
		this.#mirroring = true
		try {
			for (const chain of this.chains) {
				let changed = false
				for (const copy of chain.transformerManager.getTransformers()) {
					if (copy === source || globalTransformerId(copy) !== group) {
						continue
					}
					const current = JSON.parse(copy.exportConfig())
					for (const [key, value] of settings) {
						if (JSON.stringify(current[key]) !== JSON.stringify(value)) {
							copy.setConfig(key, structuredClone(value))
							changed = true
						}
					}
				}
				if (changed) {
					chain.dispatchEvent(configurationUpdate(EVENT_CONFIGURATION_CHANGED))
				}
			}
		} finally {
			this.#mirroring = false
		}
	}

	/**
	 * Try a device in a copy of a chain before adding it. The copy shares the
	 * chain's inputs and outputs, runs copies of its transformers, and plays in
	 * the chain's place: the chain itself is muted until the audition ends.
	 * `place` puts the candidate into the copy (after removing `replacing`).
	 */
	beginAudition(chainId: string, place: (chain: IOChain) => void): IOChain {
		this.endAudition()
		const source = this.getChain(chainId)
		if (!source || source.isDestroyed) {
			throw new Error("Unknown chain")
		}
		const chain = new IOChain(this.#options.timer)
		try {
			chain.importConfiguration(source.exportConfiguration())
			chain.setActive(true)
			chain.addInputs(source.inputs)
			chain.addOutputs(source.outputs)
			for (const input of source.inputs) {
				chain.setInputEnabled(input, source.inputManager.isEnabled(input))
			}
			for (const output of source.outputs) {
				chain.outputManager.setEnabled(output, source.outputManager.isEnabled(output))
			}
			place(chain)
		} catch (error) {
			chain.destroy()
			throw error
		}
		chain.inputCommandHandler = (event) =>
			// Controls bound to surfaces and the clock stay with the real chains.
			this.consumeControl(event.command, event.origin)
		chain.transportCommand = (type) => this.routeTransport(type)
		chain.isTransportRunning = () => this.transportRunning
		const controller = new AbortController()
		for (const event of [
			EVENT_INPUTS_UPDATED,
			EVENT_OUTPUTS_UPDATED,
			EVENT_TRANSFORMERS_UPDATED
		]) {
			chain.addEventListener(
				event,
				() => {
					this.syncRouting()
					this.applyHarmony()
					this.applyProgression()
				},
				{ signal: controller.signal }
			)
		}
		source.setSuspended(true)
		this.#audition = { source, chain, controller }
		this.syncRouting()
		this.applyHarmony()
		this.applyProgression()
		return chain
	}

	get auditionChain(): IOChain | null {
		return this.#audition?.chain ?? null
	}

	/**
	 * Stop an audition and unmute its chain. Shared devices stay where they are;
	 * the caller adds or discards the candidate.
	 */
	endAudition(): void {
		const audition = this.#audition
		if (!audition) {
			return
		}
		this.#audition = undefined
		audition.controller.abort()
		audition.chain.destroy()
		audition.source.setSuspended(false)
		this.syncRouting()
		this.applyHarmony()
		const held = [...this.#auditionHeld]
		this.#auditionHeld.clear()
		for (const [id, device] of held) {
			void this.disposeDevice(id, device)
		}
	}

	/** Dispose of a device that was created but never added (e.g. a cancelled audition). */
	discardDevice(device: any): void {
		if (!this.#devices.has(deviceId(device))) {
			void this.disposeDevice(deviceId(device), device)
		}
	}

	cloneChain(chainId: string): string {
		const source = this.#chains.get(chainId)
		if (!source) {
			throw new Error(`Unknown chain: ${chainId}`)
		}
		const clone = new IOChain(this.#options.timer)
		try {
			clone.importConfiguration(source.exportConfiguration())
			if (source.options.name) {
				clone.setName(`${source.options.name} copy`)
			}
			clone.addInputs(source.inputs)
			clone.addOutputs(source.outputs)
			return this.addChain(clone)
		} catch (error) {
			clone.destroy()
			throw error
		}
	}

	attachDevice(chainId: string, id: string): void {
		const chain = this.getChain(chainId)
		const entry = this.#devices.get(id)
		if (!chain || !entry) {
			throw new Error("Unknown chain or device")
		}
		if (entry.direction === "input") {
			chain.addInput(entry.device)
		} else {
			chain.addOutput(entry.device)
		}
	}

	exportWorkspace(options?: ExportWorkspaceOptions): string {
		return "workspace:" + compressToBase64(JSON.stringify(this.exportWorkspaceData(options)))
	}

	/**
	 * Ids of devices the person stopped. A device that never ran (still starting, failed, or
	 * waiting on the browser) is not one of them, so it is tried again next time.
	 */
	stoppedDeviceIds(direction?: Direction): string[] {
		if (this.#options.autoStart === false) {
			return []
		}
		this.observeRunState()
		return this.devices
			.filter(
				(entry) =>
					(!direction || entry.direction === direction) &&
					isAutoStartable(entry.device) &&
					!entry.device.isConnected &&
					(this.#ranOnce.has(entry.device) || this.#restoredStopped.has(entry.device))
			)
			.map((entry) => entry.id)
	}

	exportWorkspaceData(options: ExportWorkspaceOptions = {}) {
		const devices: SavedDevice[] = this.devices.map((entry) => ({
			id: entry.id,
			direction: entry.direction,
			definition: deviceDefinition(entry.device)
		}))
		const runState = options.runState !== false
		return {
			version: 2,
			musicTools: parseMusicTools(this.#musicTools),
			activeChainId: this.activeChainId,
			devices,
			...(runState && {
				stoppedInputs: this.stoppedDeviceIds("input"),
				stoppedOutputs: this.stoppedDeviceIds("output")
			}),
			globalDevices: [...this.#globalDevices].filter((id) => this.#devices.has(id)),
			chains: this.entries.map(([id, chain]) => ({
				id,
				...chain.exportConfiguration(),
				inputs: chain.inputs.map(deviceId),
				outputs: chain.outputs.map(deviceId),
				disabledInputs: chain.inputs
					.filter((input) => !chain.inputManager.isEnabled(input))
					.map(deviceId),
				disabledOutputs: chain.outputs
					.filter((output) => !chain.outputManager.isEnabled(output))
					.map(deviceId)
			}))
		}
	}

	async restoreWorkspace(encoded: string, options: RestoreWorkspaceOptions = {}): Promise<void> {
		let musicTools = defaultMusicTools()
		let globalDevices: string[] = []
		let stopped = new Set<string>(options.keepRunState ? this.stoppedDeviceIds() : [])
		const staged = new Map<string, IOChain>()
		const devices = new Map<string, any>()
		const warnings: string[] = []
		try {
			if (!encoded.startsWith("workspace:")) {
				// Legacy saves contain transformers but no endpoint definitions.
				for (const item of encoded.split("|")) {
					const data = JSON.parse(decompressFromBase64(item))
					if (data?.version !== 1) {
						throw new Error("Unsupported legacy workspace")
					}
					const chain = await IOChainFactory.createDefault({
						...this.#options,
						outputDevices: Object.values(this.#options.externalDevices ?? {}).filter(
							(device) => typeof (device as IAudioOutput).noteOn === "function"
						) as IAudioOutput[]
					})
					staged.set(this.generateChainId(), chain)
					chain.transformerManager.importData(data.transformersConfig)
				}
			} else {
				const data = JSON.parse(decompressFromBase64(encoded.slice("workspace:".length)))
				musicTools = parseMusicTools(data.musicTools)
				if (
					data?.version !== 2 ||
					!Array.isArray(data.chains) ||
					!Array.isArray(data.devices)
				) {
					throw new Error("Invalid workspace")
				}
				const ids = new Set<string>()
				for (const saved of data.devices) {
					if (
						typeof saved.id !== "string" ||
						!saved.id ||
						ids.has(saved.id) ||
						!["input", "output"].includes(saved.direction) ||
						![
							"input",
							"output",
							"instrument",
							"keyboard-input",
							"keyboard-output",
							"polyphonic",
							"external"
						].includes(saved.definition?.factory)
					) {
						throw new Error("Invalid device definition")
					}
					ids.add(saved.id)
				}
				if (
					data.globalDevices !== undefined &&
					(!Array.isArray(data.globalDevices) ||
						data.globalDevices.some(
							(id: unknown) => typeof id !== "string" || !ids.has(id)
						))
				) {
					throw new Error("Invalid global device reference")
				}
				globalDevices = data.globalDevices ?? []
				// Older workspaces have no stopped lists: everything starts.
				if (!options.keepRunState) {
					stopped = new Set(
						[data.stoppedInputs, data.stoppedOutputs]
							.flatMap((list) => (Array.isArray(list) ? list : []))
							.filter((id): id is string => typeof id === "string")
					)
				}
				const chainIds = new Set<string>()
				for (const config of data.chains) {
					if (
						typeof config.id !== "string" ||
						!config.id ||
						chainIds.has(config.id) ||
						!Array.isArray(config.inputs) ||
						!Array.isArray(config.outputs)
					) {
						throw new Error("Invalid chain definition")
					}
					chainIds.add(config.id)
					for (const direction of ["input", "output"] as const) {
						for (const id of config[direction + "s"]) {
							if (
								!data.devices.some(
									(d: SavedDevice) => d.id === id && d.direction === direction
								)
							) {
								throw new Error("Invalid device reference")
							}
						}
					}
					for (const [key, endpoints] of [
						["disabledInputs", config.inputs],
						["disabledOutputs", config.outputs]
					] as const) {
						if (
							config[key] !== undefined &&
							(!Array.isArray(config[key]) ||
								config[key].some((id: unknown) => !endpoints.includes(id)))
						) {
							throw new Error("Invalid disabled device reference")
						}
					}
					const chain = new IOChain(this.#options.timer)
					staged.set(config.id, chain)
					chain.importConfiguration(config)
				}
				if (data.activeChainId !== null && !chainIds.has(data.activeChainId)) {
					throw new Error("Invalid active chain")
				}
				// Restore dependent keyboard displays after their inputs.
				for (const saved of [...data.devices].sort(
					(a, b) =>
						Number(a.definition.factory === "keyboard-output") -
						Number(b.definition.factory === "keyboard-output")
				)) {
					try {
						devices.set(
							saved.id,
							await restoreDevice(
								saved,
								{
									...this.#options,
									now: this.deviceOptions.now,
									getBpm: this.deviceOptions.getBpm,
									getBeat: this.deviceOptions.getBeat
								},
								devices
							)
						)
					} catch (error) {
						const reason = `Could not restore ${saved.definition.type ?? saved.definition.factory}: ${String(error)}`
						warnings.push(reason)
						devices.set(
							saved.id,
							defineDevice(
								new UnavailableDevice(saved.definition, reason),
								saved.definition,
								saved.id
							)
						)
					}
				}
				for (const config of data.chains) {
					const chain = staged.get(config.id)!
					chain.addInputs(config.inputs.map((id: string) => devices.get(id)))
					chain.addOutputs(config.outputs.map((id: string) => devices.get(id)))
					for (const id of config.disabledInputs ?? []) {
						chain.setInputEnabled(devices.get(id), false)
					}
					for (const id of config.disabledOutputs ?? []) {
						chain.outputManager.setEnabled(devices.get(id), false)
					}
				}
			}
		} catch (error) {
			const orphaned = new Set([
				...devices.values(),
				...[...staged.values()].flatMap((chain) => [...chain.inputs, ...chain.outputs])
			])
			staged.forEach((chain) => chain.destroy())
			orphaned.forEach((device) => {
				void this.disposeDevice(deviceId(device), device)
			})
			throw error
		}
		this.endAudition()
		this.#restoring = true
		this.#globalDevices = new Set(globalDevices)
		this.#subscriptions.forEach((controller) => controller.abort())
		this.#subscriptions.clear()
		this.#chains.forEach((chain) => chain.destroy())
		this.#chains.clear()
		this.#activeChainId = null
		const previousDevices = [...this.#devices]
		// Retain dependency-only devices for syncDevices.
		this.#devices.clear()
		devices.forEach((device, id) => {
			if (!this.#devices.has(id)) {
				this.#devices.set(id, { device, direction: "input", chains: new Set() })
			}
		})
		staged.forEach((chain, id) => this.addChain(chain, id))
		if (encoded.startsWith("workspace:")) {
			this.#activeChainId = JSON.parse(decompressFromBase64(encoded.slice(10))).activeChainId
		}
		this.restoreWarnings = warnings
		this.#musicTools = musicTools
		this.#restoring = false
		this.changed()
		this.dispatchEvent(new Event(EVENT_WORKSPACE_RESTORED))
		this.autoStart(
			this.devices.filter((entry) => entry.chains.size > 0),
			stopped
		)
		previousDevices.forEach(([id, entry]) => {
			if (this.#devices.get(id)?.device !== entry.device) {
				void this.disposeDevice(id, entry.device)
			}
		})
		this.dispatchEvent(
			new CustomEvent(EVENT_CHAIN_ACTIVE_CHANGED, { detail: { chainId: this.activeChainId } })
		)
	}

	get chains(): IOChain[] {
		return Array.from(this.#chains.values())
	}

	get chainCount(): number {
		return this.#chains.size
	}

	get activeChain(): IOChain | null {
		if (!this.#activeChainId) {
			return null
		}
		return this.#chains.get(this.#activeChainId) || null
	}

	get activeChainId(): string | null {
		return this.#activeChainId
	}

	get outputMixer(): GainNode {
		return this.#options.outputMixer
	}

	get audioContext(): AudioContext | undefined {
		return this.#options.audioContext
	}

	constructor(options: IOChainManagerOptions) {
		super()
		this.#options = options
		this.#abortController = new AbortController()
		Object.entries(options.externalDevices ?? {}).forEach(([type, device]) =>
			defineDevice(device, { factory: "external", type })
		)
	}

	/**
	 * Generate a unique ID for a new chain
	 */
	private generateChainId(): string {
		let id: string
		do {
			id = `chain-${++this.#chainIdCounter}`
		} while (this.#chains.has(id))
		return id
	}

	public updateTime(now: number, divisionsElapsed: number, options = {}) {
		if (
			this.externallyControlledTransport
				? !this.transportRunning
				: this.#transportRunning === false
		) {
			return []
		}

		const inputs = new Set<IAudioInput>()
		for (const chain of this.liveChains) {
			if (!chain.isActive) {
				continue
			}
			for (const input of chain.inputs) {
				if (input.updateTime && chain.inputManager.isEnabled(input)) {
					inputs.add(input)
				}
			}
		}
		for (const input of this.#timedInputs) {
			if (!inputs.has(input)) {
				input.stopClock?.()
			}
		}
		for (const input of inputs) {
			if (!this.#inputTransportRunning || !this.#timedInputs.has(input)) {
				input.startClock?.()
			}
		}
		this.#timedInputs = inputs
		this.#inputTransportRunning = true
		for (const input of inputs) {
			input.updateTime?.(now)
		}

		const audition = this.#audition?.chain
		if (audition) {
			// Auditions are heard but never recorded or shown as chain activity.
			const commands = audition.updateTimeForCommandQueue(now, divisionsElapsed, options)
			if (commands?.length) {
				void audition.triggerAudioCommandsOnDevice(commands)
			}
		}

		const captured: AudioEvent[] = []
		// Keep the snapshot stable if a device changes the chain list during dispatch.
		for (const [chainId, chain] of this.entries) {
			const commands = chain.updateTimeForCommandQueue(now, divisionsElapsed, options)
			if (!commands?.length) {
				continue
			}
			for (const event of IOChain.convertAudioCommandsToAudioEvents(commands, now)) {
				event.chainId = chainId
				event.chainName = chain.options.name
				captured.push(event)
			}
			void chain.triggerAudioCommandsOnDevice(commands)
		}
		return captured
	}

	/**
	 * Add an existing IOChain to the manager
	 * @param chain IOChain instance to add
	 * @param id Optional custom ID (auto-generated if not provided)
	 * @returns The ID assigned to the chain
	 */
	addChain(chain: IOChain, id?: string): string {
		if (chain.isDestroyed || this.chains.includes(chain)) {
			throw new Error("Chain is deleted or already registered")
		}
		const chainId = id || this.generateChainId()

		if (this.#chains.has(chainId)) {
			throw new Error(`Chain with ID "${chainId}" already exists`)
		}

		if (!chain.options.name) {
			chain.setName(`Chain ${chainId.replace(/^chain-/, "")}`)
		}
		chain.inputCommandHandler = (event) =>
			Boolean(this.sessionInputHandler?.(chainId, event.command)) ||
			this.consumeControl(event.command, event.origin)
		chain.transportCommand = (type) => this.routeTransport(type)
		chain.isTransportRunning = () => this.transportRunning
		chain.outputCommandHandler = (commands) =>
			this.sessionOutputHandler?.(chainId, commands) ?? false
		if (!this.#restoring) {
			this.applyGlobals(chain)
		}
		this.#chains.set(chainId, chain)
		if (!this.#restoring) {
			this.syncDevices()
		}
		const controller = new AbortController()
		this.#subscriptions.set(chainId, controller)
		for (const event of [
			EVENT_INPUTS_UPDATED,
			EVENT_OUTPUTS_UPDATED,
			EVENT_TRANSFORMERS_UPDATED,
			EVENT_CONFIGURATION_CHANGED
		]) {
			chain.addEventListener(event, this.changed, { signal: controller.signal })
		}
		installEnsembleControls(chain, controller.signal)
		chain.addEventListener(
			INPUT_EVENT,
			(event: any) => {
				this.dispatchEvent(
					new CustomEvent(INPUT_EVENT, {
						detail: { chainId, chain, command: event.command }
					})
				)
			},
			{ signal: controller.signal }
		)

		// Set as active if it's the first chain
		if (!this.#activeChainId) {
			this.setActiveChain(chainId)
		}

		if (!this.#restoring) {
			this.dispatchEvent(
				new CustomEvent(EVENT_CHAIN_ADDED, {
					detail: { chainId, chain }
				})
			)
		}

		this.changed()

		return chainId
	}

	/** Whether surface triggers, the clock or CC mappings consume an input command */
	private consumeControl(command: IAudioCommand, origin: object): boolean {
		if (
			!this.clockCommandHandler &&
			!this.triggerHandler &&
			(command.type !== CONTROL_CHANGE || !this.controlChangeHandler)
		) {
			return false
		}
		if (!this.#handledControls.has(origin)) {
			const consumed =
				this.triggerHandler?.(command) ||
				this.clockCommandHandler?.(command) ||
				(command.type === CONTROL_CHANGE && this.controlChangeHandler?.(command)) ||
				false
			this.#handledControls.set(origin, consumed)
		}
		return this.#handledControls.get(origin)!
	}

	private routeTransport(type: string): void {
		if (this.transportHandler) {
			this.transportHandler(type)
		} else {
			void this.handleTransportCommand(type).catch((error) =>
				console.error("Transport failed", error)
			)
		}
	}

	/**
	 * Remove a chain from the manager
	 * @param chainId ID of the chain to remove
	 */
	removeChain(chainId: string): boolean {
		const chain = this.#chains.get(chainId)
		if (!chain) {
			return false
		}

		if (this.#audition?.source === chain) {
			this.endAudition()
		}
		this.#subscriptions.get(chainId)?.abort()
		this.#subscriptions.delete(chainId)
		chain.destroy()
		this.#chains.delete(chainId)
		if (!this.#restoring) {
			this.syncDevices()
		}

		// Update active chain if needed
		if (this.#activeChainId === chainId) {
			const remainingChains = Array.from(this.#chains.keys())
			this.#activeChainId = remainingChains.length > 0 ? remainingChains[0] : null
			{
				this.dispatchEvent(
					new CustomEvent(EVENT_CHAIN_ACTIVE_CHANGED, {
						detail: { chainId: this.#activeChainId }
					})
				)
			}
		}

		this.dispatchEvent(
			new CustomEvent(EVENT_CHAIN_REMOVED, {
				detail: { chainId }
			})
		)

		this.changed()

		return true
	}

	/**
	 * Get a chain by ID
	 */
	getChain(chainId: string): IOChain | null {
		return this.#chains.get(chainId) || null
	}

	/**
	 * Set the active chain
	 */
	setActiveChain(chainId: string): boolean {
		if (!this.#chains.has(chainId)) {
			console.warn(`Chain with ID "${chainId}" not found`)
			return false
		}

		if (this.#activeChainId === chainId) {
			return true
		}

		this.#activeChainId = chainId

		if (!this.#restoring) {
			this.dispatchEvent(
				new CustomEvent(EVENT_CHAIN_ACTIVE_CHANGED, {
					detail: { chainId }
				})
			)
		}

		return true
	}

	/**
	 * Create and add a new default chain
	 */
	async createDefaultChain(
		customInputs?: IAudioInput[],
		customOutputs?: IAudioOutput[]
	): Promise<string> {
		const chain = await IOChainFactory.createDefault({
			timer: this.#options.timer,
			outputMixer: this.#options.outputMixer,
			audioContext: this.#options.audioContext,
			autoConnect: this.#options.autoConnect,
			inputDevices: customInputs,
			outputDevices: customOutputs
		})

		return this.addChain(chain)
	}

	async createChainWithSounds(definitions: SavedDevice["definition"][]): Promise<string> {
		const devices = new Map<string, IAudioOutput>()
		try {
			for (const definition of definitions) {
				const id = crypto.randomUUID()
				devices.set(
					id,
					await restoreDevice(
						{ id, direction: "output", definition: structuredClone(definition) },
						{
							...this.#options,
							now: () => (this.#options.timer as Timer & { now: number }).now
						},
						devices
					)
				)
			}
			const id = await this.createDefaultChain(undefined, [...devices.values()])
			const chain = this.getChain(id)!
			for (const output of Array.from(chain.outputs)) {
				if (
					![...devices.values()].includes(output) &&
					deviceDefinition(output).factory === "polyphonic"
				) {
					chain.removeOutput(output)
				}
			}
			return id
		} catch (error) {
			await Promise.all([...devices].map(([id, device]) => this.disposeDevice(id, device)))
			throw error
		}
	}

	/**
	 * Create and add a chain from a preset
	 */
	async createChainFromPreset(
		preset: IOChainPreset,
		customInputs?: IAudioInput[],
		customOutputs?: IAudioOutput[]
	): Promise<string> {
		const chain = await IOChainFactory.createFromPreset(preset, {
			timer: this.#options.timer,
			outputMixer: this.#options.outputMixer,
			audioContext: this.#options.audioContext,
			autoConnect: this.#options.autoConnect,
			inputDevices: customInputs,
			outputDevices: customOutputs
		})

		return this.addChain(chain)
	}

	/**
	 * Create and add a chain from an export string
	 */
	async createChainFromExportString(exportedString: string): Promise<string> {
		const chain = await IOChainFactory.createFromExportString(exportedString, {
			timer: this.#options.timer,
			outputMixer: this.#options.outputMixer,
			audioContext: this.#options.audioContext,
			autoConnect: this.#options.autoConnect
		})

		return this.addChain(chain)
	}

	/**
	 * Create and add a minimal chain
	 */
	async createMinimalChain(): Promise<string> {
		const chain = await IOChainFactory.createMinimal({
			timer: this.#options.timer,
			outputMixer: this.#options.outputMixer,
			audioContext: this.#options.audioContext,
			autoConnect: this.#options.autoConnect
		})

		return this.addChain(chain)
	}

	/**
	 * Export configuration for all chains
	 * Returns object mapping chain IDs to export strings
	 */
	exportAllChains(): Record<string, string> {
		const exports: Record<string, string> = {}

		this.#chains.forEach((chain, chainId) => {
			try {
				exports[chainId] = chain.exportString()
			} catch (error) {
				console.error(`Failed to export chain ${chainId}:`, error)
			}
		})

		return exports
	}

	/**
	 * Export configuration for a specific chain
	 */
	exportChain(chainId: string): string | null {
		const chain = this.#chains.get(chainId)
		if (!chain) {
			return null
		}

		try {
			return chain.exportString()
		} catch (error) {
			console.error(`Failed to export chain ${chainId}:`, error)
			return null
		}
	}

	/**
	 * Restore all chains from saved configurations
	 */
	async restoreAllChains(exports: Record<string, string>): Promise<void> {
		for (const [chainId, exportString] of Object.entries(exports)) {
			try {
				await this.restoreChain(exportString, chainId)
			} catch (error) {
				console.error(`Failed to restore chain ${chainId}:`, error)
			}
		}
	}

	/**
	 * Restore a single chain from export string with custom ID
	 */
	async restoreChain(exportString: string, chainId?: string): Promise<string> {
		const chain = await IOChainFactory.createFromExportString(exportString, {
			timer: this.#options.timer,
			outputMixer: this.#options.outputMixer,
			audioContext: this.#options.audioContext,
			autoConnect: this.#options.autoConnect
		})

		return this.addChain(chain, chainId)
	}

	/**
	 * Stop all chains and clear them
	 */
	destroy(): void {
		clearTimeout(this.#configurationTimer)
		this.endAudition()
		this.#mirrorSubscriptions.forEach((unsubscribe) => unsubscribe())
		this.#mirrorSubscriptions.clear()
		this.stopClock()
		this.dispatchEvent(new Event(EVENT_DESTROYED))
		this.#subscriptions.forEach((controller) => controller.abort())
		this.#subscriptions.clear()
		this.#chains.forEach((chain) => chain.destroy())
		this.#chains.clear()
		this.syncDevices()
		this.#activeChainId = null
		this.#abortController.abort()
	}

	/**
	 * Distribute a command to all chains
	 */
	broadcastToAllChains(command: any): void {
		this.#chains.forEach((chain) => {
			try {
				chain.addCommand(structuredClone(command))
			} catch (error) {
				console.error("Failed to broadcast command to chain:", error)
			}
		})
	}

	/**
	 * Get status information about all chains
	 */
	getStatus(): Array<{
		id: string
		isActive: boolean
		inputCount: number
		outputCount: number
		transformerCount: number
		commandQueueLength: number
	}> {
		return Array.from(this.#chains.entries()).map(([chainId, chain]) => ({
			id: chainId,
			isActive: chainId === this.#activeChainId,
			inputCount: chain.inputs.length,
			outputCount: chain.outputs.length,
			transformerCount: chain.transformerQuantity,
			commandQueueLength: 0 // Would need to expose queue length from IOChain
		}))
	}
}

export default IOChainManager
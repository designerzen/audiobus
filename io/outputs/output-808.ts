import type { IAudioOutput } from "./output-interface.ts"
import type { IAudioCommand } from "../../commands/audio-command-interface.ts"
import { CONTROL_CHANGE, MIDI_STOP, NOTE_ON, PLAYBACK_STOP } from "../../commands/commands.ts"
import { EVENT_CONFIGURATION_CHANGED } from "../../events/event-constants.ts"
import { getAudioDestination } from "../audio-destination.ts"
import {
	EVENT_TR808_CONFIG,
	TR808Engine,
	TR808_VOICES,
	type TR808Element,
	type TR808Settings,
	type TR808VoiceId
} from "audiobus-output-808"

export interface Output808Options extends Partial<TR808Settings> {
	audioContext: AudioContext
	mixer?: AudioNode
}

/**
 * HarmonEASY Output for the physically-informed Roland TR-808 Rhythm Composer DSP.
 * Backed by the standalone `audiobus-output-808` package and embeds `<tr-808>` as its GUI.
 */
export default class Output808 extends EventTarget implements IAudioOutput {
	readonly uuid = `Output-TR808-${crypto.randomUUID()}`
	readonly name = "TR-808"
	readonly description =
		"Physically-informed Roland TR-808 analog drum synthesizer (AudioWorklet DSP)"
	readonly isHidden = false
	readonly requiresConnectionControl = false
	readonly configurationAffectsNoteRouting = false

	readonly engine: TR808Engine
	private connected = true
	private destroyed = false
	private gui?: TR808Element

	get output(): GainNode {
		return this.engine.output
	}

	get isConnected(): boolean {
		return this.connected
	}

	get options(): TR808Settings {
		return this.engine.options
	}

	get drumPads() {
		return TR808_VOICES.map((v) => ({ name: v.name, note: v.midiNote }))
	}

	hasAudioOutput(): boolean {
		return true
	}

	hasMidiOutput(): boolean {
		return false
	}

	constructor(options: Output808Options) {
		super()
		if (!options?.audioContext) {
			throw new Error("TR-808 requires an audio context")
		}
		this.engine = new TR808Engine(
			options.audioContext,
			options.mixer ?? getAudioDestination(options.audioContext)
		)
		this.engine.addEventListener(EVENT_TR808_CONFIG, () => {
			this.dispatchEvent(new Event(EVENT_CONFIGURATION_CHANGED))
		})
		this.configure(options)
	}

	configure(patch: Partial<TR808Settings>): void {
		this.engine.configure(patch)
	}

	async connect(): Promise<void> {
		if (this.destroyed) {
			return
		}
		if (this.engine.context.state === "suspended") {
			await this.engine.context.resume()
		}
		await this.engine.initialize()
		if (!this.destroyed) {
			this.connected = true
		}
	}

	async disconnect(): Promise<void> {
		this.connected = false
		this.allNotesOff()
	}

	getNoteKey(command: IAudioCommand): string {
		return `${command.channel}:${command.number}`
	}

	trigger(voice: TR808VoiceId, velocity = 0.85, at = 0): Promise<void> {
		if (!this.connected || this.destroyed) {
			return Promise.resolve()
		}
		return this.engine.trigger(voice, velocity, at)
	}

	noteOn(number: number, velocity = 100, at = 0): Promise<void> {
		if (!this.connected || this.destroyed) {
			return Promise.resolve()
		}
		return this.engine.noteOn(number, velocity, at)
	}

	// Percussion voices are one-shot; note-off does not truncate ringing analog drums.
	noteOff(_number: number): void {}

	sendCommand(command: IAudioCommand): void | Promise<void> {
		if (command.type === MIDI_STOP || command.type === PLAYBACK_STOP) {
			this.allNotesOff()
			return
		}
		if (!this.connected || this.destroyed) {
			return
		}
		const channel = this.engine.options.channel
		if (channel && command.channel !== channel) {
			return
		}
		if (command.type === NOTE_ON) {
			return this.noteOn(command.number, command.velocity, command.audioTime)
		}
		if (
			command.type === CONTROL_CHANGE &&
			(command.number === 120 || command.number === 123)
		) {
			this.allNotesOff()
		}
	}

	allNotesOff(): void {
		this.engine.allNotesOff()
	}

	async createGui(): Promise<HTMLElement> {
		if (this.gui) {
			return this.gui
		}
		const { TR808Element } = await import("audiobus-output-808/element")
		const element = new TR808Element()
		element.attachEngine(this.engine)
		this.gui = element
		return element
	}

	async destroyGui(): Promise<void> {
		this.gui?.remove()
		this.gui = undefined
	}

	destroy(): void {
		if (this.destroyed) {
			return
		}
		this.destroyed = true
		this.connected = false
		this.engine.destroy()
		void this.destroyGui()
	}
}

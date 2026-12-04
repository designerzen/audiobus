import type { IAudioOutput } from "./output-interface.ts"
import { SessionToolPanel, type MountSessionTool } from "../session-tool-panel"

/** A silent visual output showing how to play the session key and chord. */
export default class OutputFretboardGuide extends EventTarget implements IAudioOutput {
	static ID = 0
	readonly uuid = "Output-Fretboard-Guide-" + OutputFretboardGuide.ID++
	private readonly panel = new SessionToolPanel()
	readonly options: { settings?: Record<string, unknown> }

	constructor(options: { settings?: Record<string, unknown> } = {}) {
		super()
		this.options = { settings: { ...options.settings } }
	}

	get name(): string {
		return "Fretboard & Fingering"
	}
	get description(): string {
		return "Shows fretboards, chord tablature and piano and guitar fingering for the session key"
	}
	get isConnected(): boolean {
		return true
	}
	get isHidden(): boolean {
		return false
	}
	hasMidiOutput(): boolean {
		return false
	}
	hasAudioOutput(): boolean {
		return false
	}
	hasAutomationOutput(): boolean {
		return false
	}
	hasMpeOutput(): boolean {
		return false
	}
	hasOscOutput(): boolean {
		return false
	}
	hasSysexOutput(): boolean {
		return false
	}
	noteOn(): void {}
	noteOff(): void {}
	allNotesOff(): void {}
	bindTools(mount: MountSessionTool): void {
		this.panel.bind(mount)
	}
	releaseTools(): void {
		this.panel.release()
	}
	async createGui(): Promise<HTMLElement> {
		return this.panel.view()
	}
	async destroyGui(): Promise<void> {
		this.panel.detach()
	}
	destroy(): void {
		this.releaseTools()
		this.panel.detach()
	}
}
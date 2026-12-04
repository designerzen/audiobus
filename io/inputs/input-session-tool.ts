import AbstractInput from "./abstract-input"
import { SessionToolPanel, type MountSessionTool } from "../session-tool-panel"

export const SESSION_TOOL_INPUTS = {
	"session-progression": {
		name: "Session Progression",
		description: "Sets the session key and chord from a timeline or from the notes you play"
	},
	"daw-harmony": {
		name: "DAW Harmony Link",
		description: "Exchanges the session key, chord and tempo with the Harmoneasy DAW plugin"
	},
	"flex-data-harmony": {
		name: "Flex Data Harmony",
		description: "Exchanges the session key, chord and tempo as MIDI 2.0 Flex Data"
	}
} as const
export type SessionToolInputId = keyof typeof SESSION_TOOL_INPUTS

/** A source of session state rather than notes. The host supplies its tools. */
export default class InputSessionTool extends AbstractInput {
	/** Its panel owns the connections, so the generic connect button would only mislead. */
	readonly requiresConnectionControl = false
	private readonly panel = new SessionToolPanel()

	get tool(): SessionToolInputId {
		return this.options.tool
	}
	get name(): string {
		return SESSION_TOOL_INPUTS[this.tool]?.name ?? "Session tool"
	}
	get description(): string {
		return SESSION_TOOL_INPUTS[this.tool]?.description ?? ""
	}
	hasAutomationInput(): boolean {
		return true
	}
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
	async connect(): Promise<void> {
		this.setAsConnected()
	}
	async disconnect(): Promise<void> {
		this.setAsDisconnected()
	}
	destroy(): void {
		this.releaseTools()
		this.panel.detach()
		this.setAsDisconnected()
	}
}
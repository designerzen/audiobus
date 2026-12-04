import { devicePanel } from "./device-controls"

export type MountSessionTool = (
	host: HTMLElement,
	status: HTMLElement
) => { destroy(): void } | void

/**
 * A device panel whose tools outlive its on-screen view, so a connection made in it stays open
 * while the panel is closed. The tools last until the device leaves the session.
 */
export class SessionToolPanel {
	#element?: HTMLElement
	#mounted?: { destroy(): void } | void

	get element(): HTMLElement {
		if (!this.#element) {
			this.#element = devicePanel()
			this.#element.classList.add("session-tool")
		}
		return this.#element
	}
	/** The panel as shown. Until the device joins a chain there are no tools to offer. */
	view(): HTMLElement {
		if (!this.#mounted) {
			const hint = document.createElement("p")
			hint.textContent = "Add this device to a chain to use its tools."
			this.element.replaceChildren(hint)
		}
		return this.element
	}
	bind(mount: MountSessionTool): void {
		this.release()
		const host = document.createElement("div")
		host.className = "music-tools-section"
		const status = document.createElement("p")
		status.setAttribute("role", "status")
		this.element.append(host, status)
		this.#mounted = mount(host, status)
	}
	release(): void {
		this.#mounted?.destroy()
		this.#mounted = undefined
		this.#element?.replaceChildren()
	}
	detach(): void {
		this.#element?.remove()
	}
}
// WebMIDILink bridge (https://www.g200kg.com/en/docs/webmidilink/spec.html)

export interface WebMIDILinkInstrument {
	noteOn(note: number, velocity?: number): void
	noteOff(note: number): void
	allNotesOff(): void
	getPatch?(): string
	programChange?(patch: string): void
}

export interface WebMIDILinkTarget {
	addEventListener(type: "message", listener: (event: MessageEvent) => void, capture?: boolean): void
	removeEventListener(
		type: "message",
		listener: (event: MessageEvent) => void,
		capture?: boolean
	): void
}

export const observeWeblink = (
	instrument: WebMIDILinkInstrument,
	target: WebMIDILinkTarget | undefined = typeof window !== "undefined" ? window : undefined
): (() => void) => {
	if (!target) {
		return () => {}
	}

	const onWebMIDILinkReceived = (event: MessageEvent) => {
		const data = event.data
		if (typeof data !== "string") {
			return
		}

		const msg = data.split(",")

		switch (msg[0]) {
			// Level 1 messages
			case "link":
				switch (msg[1]) {
					case "reqpatch": {
						const patch = instrument.getPatch?.() ?? ""
						;(event.source as Window | null)?.postMessage?.(`link,patch,${patch}`, "*")
						break
					}
					case "setpatch":
						instrument.programChange?.(msg[2] ?? "")
						break
				}
				break

			// Level 0 messages
			case "midi": {
				const status = parseInt(msg[1], 16) & 0xf0
				const data1 = parseInt(msg[2], 16)
				switch (status) {
					case 0x80:
						instrument.noteOff(data1)
						break

					case 0x90: {
						const velocity = parseInt(msg[3], 16)
						if (velocity > 0) {
							instrument.noteOn(data1, velocity)
						} else {
							instrument.noteOff(data1)
						}
						break
					}

					case 0xb0:
						if (data1 === 0x78) {
							instrument.allNotesOff()
						}
						break
				}
				break
			}
		}
	}

	target.addEventListener("message", onWebMIDILinkReceived, false)
	return () => {
		target.removeEventListener("message", onWebMIDILinkReceived, false)
	}
}

export const notifyObserversThatWeblinkIsAvailable = (
	targetWindow: { postMessage(message: unknown, targetOrigin: string): void } | null | undefined =
		typeof window !== "undefined" ? (window.opener ?? window.parent) : null
): boolean => {
	if (!targetWindow?.postMessage) {
		return false
	}
	targetWindow.postMessage("link,ready", "*")
	return true
}

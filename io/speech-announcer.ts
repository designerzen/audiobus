const VOICE_LOOKUP_TIMEOUT_MS = 10000

export const hasSpeech = (): boolean =>
	typeof window !== "undefined" && "speechSynthesis" in window

const getVoices = (): Promise<SpeechSynthesisVoice[]> =>
	new Promise((resolve, reject) => {
		if (!hasSpeech()) {
			reject(new Error("Speech tech not available"))
			return
		}
		const existing = window.speechSynthesis.getVoices()
		if (existing.length > 0) {
			resolve(existing)
			return
		}
		let settled = false
		const finish = (voices: SpeechSynthesisVoice[]) => {
			if (settled) {
				return
			}
			settled = true
			window.speechSynthesis.removeEventListener?.("voiceschanged", onVoicesChanged)
			clearTimeout(timeoutId)
			if (voices.length > 0) {
				resolve(voices)
			} else {
				reject(new Error("No voices found"))
			}
		}
		const onVoicesChanged = () => {
			const voices = window.speechSynthesis.getVoices()
			if (voices.length > 0) {
				finish(voices)
			}
		}
		window.speechSynthesis.addEventListener?.("voiceschanged", onVoicesChanged)
		const timeoutId = setTimeout(
			() => finish(window.speechSynthesis.getVoices()),
			VOICE_LOOKUP_TIMEOUT_MS
		)
	})

export const selectSpeechVoice = (
	voices: readonly SpeechSynthesisVoice[],
	lang: string,
	name?: string
): SpeechSynthesisVoice | undefined => {
	const locale = lang.toLowerCase()
	const language = locale.split("-")[0]
	return (
		voices.find(
			(voice) => voice.lang.toLowerCase() === locale && (!name || voice.name.includes(name))
		) ??
		voices.find((voice) => voice.lang.toLowerCase() === locale) ??
		voices.find((voice) => voice.lang.toLowerCase().split("-")[0] === language) ??
		voices.find((voice) => voice.default) ??
		voices[0]
	)
}

/**
 * Strip HTML markup, ASCII emoticons and emoji pictographs so screen/voice
 * announcements do not read raw tags or emoji descriptions aloud.
 */
export const sanitiseSpeechText = (text: unknown): string =>
	String(text)
		.replace(/<[^>]+>/g, " ")
		.replace(/(?:^|\s)[=:][DPdp()/\\]+(?=\s|$)/g, " ")
		.replace(
			/\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]|\p{Emoji_Modifier}|\uFE0F|\u200D|\u20E3/gu,
			""
		)
		.replace(/\s{2,}/g, " ")
		.trim()

let isSpeaking = false
let speechGeneration = 0

/**
 * Speak text aloud using Web Speech Synthesis.
 * Resolves on completion or cancellation/interruption; rejects on synthesis error.
 */
export const say = async (
	text: string,
	interrupt = true,
	volume = 1,
	rate = 1,
	pitch = 1,
	lang: string = globalThis.document?.documentElement?.lang || "en-GB",
	name?: string
): Promise<SpeechSynthesisEvent | void> => {
	const generation = speechGeneration
	if (!hasSpeech()) {
		throw new Error("Speech tech not available")
	}
	const voices = await getVoices()
	if (generation !== speechGeneration) {
		return
	}
	return new Promise((resolve, reject) => {
		if (!hasSpeech()) {
			reject(new Error("Speech tech not available"))
			return
		}
		const person = selectSpeechVoice(voices, lang, name)
		const speech = new SpeechSynthesisUtterance()
		speech.lang = lang
		if (person) {
			speech.voice = person
		}
		speech.onend = (event) => {
			speech.onend = null
			isSpeaking = false
			resolve(event)
		}
		speech.onerror = (event) => {
			isSpeaking = false
			switch (event.error) {
				case "interrupted":
				case "canceled":
					resolve(event)
					break
				default:
					reject(new Error("An error occurred while speaking"))
			}
		}
		speech.volume = volume
		speech.rate = rate
		speech.pitch = pitch
		speech.text = sanitiseSpeechText(text)

		if (isSpeaking && window.speechSynthesis.speaking && interrupt) {
			window.speechSynthesis.cancel()
		}
		window.speechSynthesis.speak(speech)
		isSpeaking = true
	})
}

/**
 * Force speech synthesis to stop speaking and cancel any in-flight voice lookups.
 */
export const stopSpeaking = (): void => {
	speechGeneration++
	isSpeaking = false
	if (hasSpeech()) {
		window.speechSynthesis.cancel()
	}
}

/**
 * True when speech synthesis has utterances queued or active.
 */
export const isVoiceActive = (): boolean =>
	hasSpeech() && (window.speechSynthesis.pending || window.speechSynthesis.speaking)

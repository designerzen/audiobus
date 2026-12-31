import {
	DEFAULT_REVERB_SPACE,
	MAX_REVERB_LENGTH,
	getReverbSpace
} from "../../effects/reverb-spaces.ts"

export const VOICE_ENGINE_OPTIONS = Object.freeze([
	["native", "Native (Composite)"],
	["fm", "FM (DX7)"],
	["yoshimi", "Yoshimi (WAM)"],
	["wam2", "TinySynth (WAM2)"],
	["supersonic", "SuperSonic (SuperCollider)"]
] as const)

export type VoiceEngineId = (typeof VOICE_ENGINE_OPTIONS)[number][0]

export const VOICE_ENGINE_PARTS = 16
export const VOICE_ENGINE_AUDIO_LOCKED = "voice-engine-audio-locked"
export const SHARED_ENGINE_SETTINGS = ["roomSpace", "roomMix"] as const

export interface VoiceEngineSettings {
	levelCalibrationVersion: number
	outputGainDb: number
	reverbMode: "preset" | "off" | "custom"
	reverbMix: number
	reverbSpace: string
	reverbLength: number
	reverbTone: number
	reverbPreDelay: number
	roomSpace: string
	roomMix: number
	reverbDisabledPrograms: number[]
	pitchBendRange?: number
	quality?: 0 | 1
}

export const normaliseVoiceEngine = (value: unknown): VoiceEngineId =>
	VOICE_ENGINE_OPTIONS.some(([id]) => id === value) ? (value as VoiceEngineId) : "native"

export const getVoicesPerPerson = (players = 1, maximum = VOICE_ENGINE_PARTS): number =>
	Math.max(1, Math.min(maximum, Math.floor((VOICE_ENGINE_PARTS - 1) / Math.max(1, players))))

const clampNumber = (value: unknown, fallback: number, min: number, max: number): number =>
	Number.isFinite(Number(value)) ? Math.max(min, Math.min(max, Number(value))) : fallback

const nonEmptyText = (value: unknown): string | undefined =>
	typeof value === "string" && value ? value : undefined

export const normaliseEngineSettings = (
	engine: VoiceEngineId,
	value: Record<string, unknown> = {}
): VoiceEngineSettings => {
	const reverbSpace =
		nonEmptyText(value.reverbSpace) ?? nonEmptyText(value.reverbImpulse) ?? DEFAULT_REVERB_SPACE
	const reverb: VoiceEngineSettings = {
		levelCalibrationVersion: 1,
		outputGainDb: clampNumber(value.outputGainDb, 0, -18, 18),
		reverbMode:
			value.reverbMode === "preset" ||
			value.reverbMode === "off" ||
			value.reverbMode === "custom"
				? value.reverbMode
				: "preset",
		reverbMix: clampNumber(value.reverbMix, engine === "yoshimi" ? 0.05 : 0.15, 0, 1),
		reverbSpace,
		reverbLength: clampNumber(
			value.reverbLength ?? value.reverbDuration,
			engine === "yoshimi" ? 0.8 : getReverbSpace(reverbSpace).length,
			0.2,
			MAX_REVERB_LENGTH
		),
		reverbTone: clampNumber(value.reverbTone, 0, -1, 1),
		reverbPreDelay: clampNumber(value.reverbPreDelay, 0.012, 0, 0.1),
		roomSpace: nonEmptyText(value.roomSpace) ?? "hall",
		roomMix: clampNumber(value.roomMix, 0, 0, 1),
		reverbDisabledPrograms: [
			...new Set(
				(Array.isArray(value.reverbDisabledPrograms)
					? value.reverbDisabledPrograms
					: []
				).filter(
					(program): program is number =>
						Number.isInteger(program) && program >= 0 && program < 128
				)
			)
		]
	}
	if (engine === "fm" || engine === "supersonic") {
		return { ...reverb, pitchBendRange: clampNumber(value.pitchBendRange, 2, 0, 24) }
	}
	if (engine === "wam2") {
		return { ...reverb, quality: Number(value.quality) === 0 ? 0 : 1 }
	}
	return reverb
}

export const readEngineSettings = (
	value?: string | Record<string, Record<string, unknown>>
): Record<VoiceEngineId, VoiceEngineSettings> => {
	try {
		const settings =
			typeof value === "string"
				? (JSON.parse(value) as Record<string, Record<string, unknown>>)
				: value
		return Object.fromEntries(
			VOICE_ENGINE_OPTIONS.map(([engine]) => {
				let saved = settings?.[engine]
				if (
					engine === "yoshimi" &&
					saved &&
					!saved.levelCalibrationVersion &&
					saved.outputGainDb !== undefined
				) {
					saved = {
						...saved,
						outputGainDb: clampNumber(saved.outputGainDb, 6, -18, 18) - 6
					}
				}
				return [engine, normaliseEngineSettings(engine, saved)]
			})
		) as Record<VoiceEngineId, VoiceEngineSettings>
	} catch {
		return readEngineSettings({})
	}
}

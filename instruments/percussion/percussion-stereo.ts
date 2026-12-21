const clamp = (value: number, low = -1, high = 1): number => Math.min(high, Math.max(low, value))

export type PercussionPanningPresetId =
	| "vintage-jazz"
	| "drummer"
	| "audience"
	| "seventies-wide"
	| "modern"
	| "mono"

export interface PercussionPanningPreset {
	readonly id: PercussionPanningPresetId
	readonly title: string
	readonly performanceAmount: number
	readonly positions: Readonly<Record<string, number>>
}

const createPreset = (
	id: PercussionPanningPresetId,
	title: string,
	positions: Record<string, number>,
	performanceAmount = 0.25
): PercussionPanningPreset =>
	Object.freeze({
		id,
		title,
		performanceAmount,
		positions: Object.freeze(positions)
	})

export const DEFAULT_PERCUSSION_PANNING_PRESET: PercussionPanningPresetId = "modern"

export const PERCUSSION_PANNING_PRESETS: readonly PercussionPanningPreset[] = Object.freeze([
	createPreset(
		"modern",
		"Modern Balanced",
		{
			snare: 0,
			tomHigh: -0.34,
			tomMid: 0,
			tomLow: 0.34,
			hat: -0.42,
			crash: 0.28,
			ride: 0.44,
			splash: -0.22,
			china: 0.54
		},
		0.22
	),
	createPreset(
		"vintage-jazz",
		"Old Jazz Record",
		{
			snare: -0.32,
			tomHigh: -0.52,
			tomMid: 0.08,
			tomLow: 0.62,
			hat: -0.82,
			crash: 0.48,
			ride: 0.82,
			splash: -0.46,
			china: 0.9
		},
		0.32
	),
	createPreset(
		"drummer",
		"Drummer's Perspective",
		{
			snare: -0.12,
			tomHigh: -0.58,
			tomMid: 0,
			tomLow: 0.58,
			hat: -0.72,
			crash: 0.46,
			ride: 0.68,
			splash: -0.34,
			china: 0.82
		},
		0.28
	),
	createPreset(
		"audience",
		"Audience Perspective",
		{
			snare: 0.12,
			tomHigh: 0.58,
			tomMid: 0,
			tomLow: -0.58,
			hat: 0.72,
			crash: -0.46,
			ride: -0.68,
			splash: 0.34,
			china: -0.82
		},
		0.28
	),
	createPreset(
		"seventies-wide",
		"70s Hard Pan",
		{
			snare: -0.48,
			tomHigh: -0.9,
			tomMid: 0,
			tomLow: 0.9,
			hat: -0.92,
			crash: 0.72,
			ride: 0.92,
			splash: -0.68,
			china: 1
		},
		0.18
	),
	createPreset(
		"mono",
		"Mono / Centre",
		{
			snare: 0,
			tomHigh: 0,
			tomMid: 0,
			tomLow: 0,
			hat: 0,
			crash: 0,
			ride: 0,
			splash: 0,
			china: 0
		},
		0
	)
])

const PANNING_PRESETS_BY_ID = new Map<string, PercussionPanningPreset>(
	PERCUSSION_PANNING_PRESETS.map((preset) => [preset.id, preset])
)

export function isPercussionPanningPresetId(value: unknown): value is PercussionPanningPresetId {
	return typeof value === "string" && PANNING_PRESETS_BY_ID.has(value)
}

export function getPercussionPanningPreset(
	id: string = DEFAULT_PERCUSSION_PANNING_PRESET
): PercussionPanningPreset {
	return (
		PANNING_PRESETS_BY_ID.get(id) ??
		PANNING_PRESETS_BY_ID.get(DEFAULT_PERCUSSION_PANNING_PRESET)!
	)
}

export function getPercussionStereoPositions(
	presetId: string = DEFAULT_PERCUSSION_PANNING_PRESET,
	performancePan: { snare: number; tom: number } = { snare: 0, tom: 0 },
	enabled = true
): Record<string, number> {
	const preset = getPercussionPanningPreset(presetId)
	const positions: Record<string, number> = {}
	for (const [part, position] of Object.entries(preset.positions)) {
		if (!enabled) {
			positions[part] = 0
			continue
		}
		const movement =
			part === "snare"
				? performancePan.snare
				: part.startsWith("tom")
					? performancePan.tom
					: 0
		positions[part] = clamp(position + movement * preset.performanceAmount, -1, 1)
	}
	return positions
}

const PAN_GROUP_BY_PART: Readonly<Record<string, string>> = Object.freeze({
	snare: "snare",
	snareElectric: "snare",
	rimshot: "snare",
	crossStick: "snare",
	hat: "hat",
	hatClosed: "hat",
	hatOpen: "hat",
	hatPedal: "hat",
	tomHigh: "tomHigh",
	tomMidHigh: "tomHigh",
	tomMid: "tomMid",
	tomLow: "tomLow",
	tomFloorHigh: "tomLow",
	tomFloorLow: "tomLow",
	crash: "crash",
	crash2: "crash",
	ride: "ride",
	ride2: "ride",
	rideBell: "ride",
	splash: "splash",
	china: "china"
})

export function getPanGroupForPart(part: string): string | undefined {
	return PAN_GROUP_BY_PART[part]
}
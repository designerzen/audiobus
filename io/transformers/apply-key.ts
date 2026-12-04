import { AEOLIAN_INTERVALS, IONIAN_INTERVALS } from "../../tuning/intervals"
import { mapPitchSet, mod12, pitchClasses } from "../../tuning/pitch-class-set"
import type { HarmonicState } from "../harmony"
import {
	TUNING_MODE_AEOLIAN,
	TUNING_MODE_DORIAN,
	TUNING_MODE_IONIAN,
	TUNING_MODE_LOCRIAN,
	TUNING_MODE_LYDIAN,
	TUNING_MODE_MIXOLYDIAN,
	TUNING_MODE_PHRYGIAN
} from "../../tuning/scales"
import { ID_CHORDIFIER } from "./transformer-chordifier"

/** A key as audio analysis reports it: tonic pitch class (0 = C) and major or minor. */
export interface DetectedKey {
	key: number
	scale: "major" | "minor"
}

/** The part of a transformer this module touches; ITransformer does not expose configuration. */
interface Configurable {
	type?: string
	options?: Record<string, unknown>
	setConfig?(key: string, value: unknown): void
}

/** MIDI note 21 is A0 and the Chordifier counts its root from there, so its 0 is A rather than C. */
const CHORDIFIER_ROOT_OFFSET = 9
const isNumber = (value: unknown): value is number => typeof value === "number"

/**
 * The configuration changes that put a transformer in a key, or undefined when it has no key setting
 * we can map without guessing. Shapes are matched on the configuration, not the transformer class,
 * so new transformers that reuse a convention are covered without registering them here:
 *  - Harmoniser: `root` (0 = C) and `mode` as an interval array
 *  - Magenta Melody: `root` (0 = C) and `scale` as a name
 *  - Tonal progression family (Key Traveller, Cadence Weaver, …): `key` (0 = C) and `mode` "major"/"minor"
 *  - Chordifier: `root` counted from A, and `mode` as a mode name
 * Settings that mean "no key" are left alone: a chromatic scale, and a progression transformer that
 * follows the shared harmony instead of its local key.
 */
function keyChanges(
	transformer: Configurable,
	{ key, scale }: DetectedKey
): Array<[string, unknown]> | undefined {
	const { options } = transformer
	if (!options || typeof transformer.setConfig !== "function") {
		return undefined
	}
	const root = mod12(Math.round(key))
	const minor = scale === "minor"
	if (transformer.type === ID_CHORDIFIER) {
		return [
			["root", mod12(root - CHORDIFIER_ROOT_OFFSET)],
			["mode", minor ? TUNING_MODE_AEOLIAN : TUNING_MODE_IONIAN]
		]
	}
	if (isNumber(options.root) && Array.isArray(options.mode)) {
		return options.mode.length >= 12
			? undefined
			: [
					["root", root],
					["mode", [...(minor ? AEOLIAN_INTERVALS : IONIAN_INTERVALS)]]
				]
	}
	if (isNumber(options.root) && typeof options.scale === "string") {
		return options.scale === "chromatic"
			? [["root", root]]
			: [
					["root", root],
					["scale", scale]
				]
	}
	if (isNumber(options.key) && (options.mode === "major" || options.mode === "minor")) {
		return options.source === "shared"
			? undefined
			: [
					["key", root],
					["mode", scale]
				]
	}
	return undefined
}

/** How many of these transformers have a key that applyKeyToTransformers would set. */
export function countKeyTransformers(transformers: readonly object[]): number {
	return transformers.filter((transformer) =>
		keyChanges(transformer as Configurable, { key: 0, scale: "major" })
	).length
}

/**
 * Set the key of every transformer that has one (see keyChanges), through setConfig so each
 * validates and reacts as it does for a control edit. Returns the types of the transformers changed.
 * The caller should announce the edit to the chain so the workspace is saved.
 */
export function applyKeyToTransformers(
	transformers: readonly object[],
	detected: DetectedKey
): string[] {
	const applied: string[] = []
	for (const transformer of transformers as Configurable[]) {
		const changes = keyChanges(transformer, detected)
		if (!changes) {
			continue
		}
		for (const [name, value] of changes) {
			transformer.setConfig!(name, value)
		}
		applied.push(transformer.type ?? "Transformer")
	}
	return applied
}
/** Diatonic modes as pitch-class masks relative to the tonic. */
const MODE_MASKS: Record<number, string> = {
	2741: TUNING_MODE_IONIAN,
	1709: TUNING_MODE_DORIAN,
	1451: TUNING_MODE_PHRYGIAN,
	2773: TUNING_MODE_LYDIAN,
	1717: TUNING_MODE_MIXOLYDIAN,
	1453: TUNING_MODE_AEOLIAN,
	1387: TUNING_MODE_LOCRIAN
}

/** Whether a transformer has key settings that can follow the session key. */
export function supportsSessionKey(transformer: object): boolean {
	const { type, options } = transformer as Configurable
	if (!options) {
		return false
	}
	return (
		type === ID_CHORDIFIER ||
		(isNumber(options.root) &&
			(Array.isArray(options.mode) || typeof options.scale === "string")) ||
		(isNumber(options.key) && (options.mode === "major" || options.mode === "minor"))
	)
}

export function usesSessionKey(transformer: object): boolean {
	return (transformer as Configurable).options?.keySource === "session"
}

/** Record where a transformer's key comes from. Follow with applySessionKey for "session". */
export function setSessionKeySource(transformer: object, session: boolean): void {
	const target = transformer as Configurable
	target.setConfig?.("keySource", session ? "session" : "own")
	// Progression transformers also read the shared tonic themselves.
	if (!session && target.options?.source === "shared") {
		target.setConfig?.("source", "local")
	}
}

function sessionChanges(
	transformer: Configurable,
	{ root, scale }: HarmonicState
): Array<[string, unknown]> {
	const { type, options = {} } = transformer
	const relative = mapPitchSet(scale, 1, -root)
	const intervals = pitchClasses(relative)
	const minor = Boolean(relative & (1 << 3)) && !(relative & (1 << 4))
	const quality = minor ? "minor" : "major"
	if (type === ID_CHORDIFIER) {
		return [
			["root", mod12(root - CHORDIFIER_ROOT_OFFSET)],
			["mode", MODE_MASKS[relative] ?? (minor ? TUNING_MODE_AEOLIAN : TUNING_MODE_IONIAN)]
		]
	}
	if (Array.isArray(options.mode)) {
		return intervals.length
			? [
					["root", root],
					["mode", intervals]
				]
			: []
	}
	if (typeof options.scale === "string") {
		return [
			["root", root],
			["scale", quality]
		]
	}
	return [
		["source", "shared"],
		["key", root],
		["mode", quality]
	]
}

/** Put a transformer in the session key, touching only the settings that differ. */
export function applySessionKey(transformer: object, harmony: HarmonicState): void {
	const target = transformer as Configurable
	if (!supportsSessionKey(target)) {
		return
	}
	for (const [name, value] of sessionChanges(target, harmony)) {
		if (JSON.stringify(target.options![name]) !== JSON.stringify(value)) {
			target.setConfig!(name, value)
		}
	}
}
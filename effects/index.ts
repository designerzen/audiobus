/**
 * Effects & Audio Processing
 * Reverb, delay, filters, and other signal processors
 */

export { BT_PEQ, BT_BPF, cookBiquadVoxengo, createVoxengoBiquadFilter } from "./biquad-voxengo.ts"
export type {
	BiquadCoefficients,
	VoxengoBiquadType,
	VoxengoBiquadOptions
} from "./biquad-voxengo.ts"

export type {
	IEffect,
	EffectDefinition,
	EffectParameter,
	EffectChoice,
	EffectValue
} from "./effect-interface.ts"
export { default as AbstractEffect } from "./abstract-effect.ts"
export * from "./effect-definitions.ts"
export { EFFECT_REGISTRY } from "./effect-registry.ts"
export type { EffectEntry } from "./effect-registry.ts"
export { createReverbImpulseResponse, generateCustomImpulseResponse } from "./reverb.ts"
export type { CustomImpulseOptions } from "./reverb.ts"
export { generateRoomImpulse, MAX_ROOM_LENGTH } from "./room-impulse.ts"
export type { RoomImpulseOptions } from "./room-impulse.ts"
export {
	SYNTHETIC_SPACE,
	DEFAULT_REVERB_SPACE,
	MAX_REVERB_LENGTH,
	REVERB_SPACES,
	setReverbAcousticsBaseUrl,
	isReverbImpulseFile,
	getReverbSpace,
	shapeImpulse,
	getReverbImpulse
} from "./reverb-spaces.ts"
export type {
	ReverbSpace,
	ShapeImpulseOptions,
	GetReverbImpulseOptions
} from "./reverb-spaces.ts"
export { createExpressionStage } from "./expression-stage.ts"
export type { ExpressionDepths, ExpressionStage } from "./expression-stage.ts"
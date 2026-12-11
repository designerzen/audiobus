import type { IAudioCommand } from "../../commands/audio-command-interface.ts"
import type { Timer } from "netronome"

import type { ComponentUi } from "control-surface/types"
export interface ITransformer extends ComponentUi {
	uuid: string
	fields: FieldConfig[]
	name: string
	description: string

	transform(commands: IAudioCommand[], timer: Timer): IAudioCommand[]
	tick?(now: number, timer: Timer): IAudioCommand[]
	/** Immediate controller cleanup when transport stops or a generator is removed. */
	stop?(now: number): IAudioCommand[]
	setMusicalBeat?(beat: number): void
	setHarmony?(state: import("../harmony").HarmonicState): void
	readonly handlesMidiControls?: boolean
	/** False only for stages that never modify their input commands or array. */
	readonly mutatesCommands?: boolean
	reset(): void
	destroy(): void
	exportConfig(): string
}

export interface FieldConfig {
	name: string
	label?: string
	group?: string
	help?: string
	/** Control-surface glyph name; inferred from the name and label when omitted. */
	icon?: string
	/** 0..1 performance importance when a surface is filled automatically. */
	priority?: number
	placeholder?: string
	type: string
	min?: number
	max?: number
	step?: number
	enabled?: boolean
	values?: Array<string | number | { name: string; value: string | number | number[] }>
	default?: string | number | boolean | number[]
}
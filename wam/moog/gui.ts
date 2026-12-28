import { EVENT_CLICK } from "../../events/event-constants"
import { WAM_MIDI_EVENT } from "../host"
import { make } from "../panel/controls"
import {
	createSynthPanel,
	destroySynthPanel,
	SCOPE_EDGE,
	SCOPE_HEIGHT,
	SCOPE_WIDTH,
	scopePoint,
	type ScopePaths
} from "../panel/synth-panel"
import { MOOG_STYLE } from "./gui-style"
import { MOOG_CONTROL_GROUPS, MOOG_PARAMETERS } from "./parameters"

type ParameterId = keyof typeof MOOG_PARAMETERS
type Values = Record<ParameterId, number>

/** Shorter names for controls whose module already says what they belong to. */
const CAPTIONS: Partial<Record<ParameterId, string>> = {
	waveform: "Waveform",
	octave: "Octave",
	waveform2: "Waveform",
	octave2: "Octave",
	detune: "Detune",
	oscillatorMix: "Osc 2",
	sub: "Sub",
	noise: "Noise",
	filterAmount: "Envelope",
	keyTracking: "Key track",
	filterAttack: "Attack",
	filterDecay: "Decay",
	filterSustain: "Sustain",
	filterRelease: "Release",
	attack: "Attack",
	decay: "Decay",
	sustain: "Sustain",
	release: "Release",
	lfoWaveform: "Waveform",
	lfoRate: "Rate",
	lfoPitch: "Pitch",
	lfoFilter: "Cutoff",
	lfoAmp: "Volume",
	glide: "Glide"
}

/** The ladder's magnitude response from 20 Hz to 20 kHz: four poles with feedback `k`. */
function responsePath(cutoff: number, k: number): string {
	const points: string[] = []
	for (let x = 0; x <= SCOPE_WIDTH; x += 2) {
		const ratio = (20 * 1000 ** (x / SCOPE_WIDTH)) / cutoff
		const a = 1 - ratio * ratio,
			b = 2 * ratio
		const decibels = -20 * Math.log10(Math.max(1e-3, Math.hypot(a * a - b * b + k, 2 * a * b)))
		points.push(scopePoint(x, Math.max(SCOPE_EDGE, Math.min(SCOPE_HEIGHT + 4, 24 - decibels))))
	}
	return `M${points.join("L")}`
}
/** Cube-root times keep short stages visible beside long ones. */
function envelopePath(attack: number, decay: number, sustain: number, release: number): string {
	const segment = (seconds: number) => 62 * Math.cbrt(seconds / 4)
	const bottom = SCOPE_HEIGHT - 1
	const level = bottom - sustain * (bottom - SCOPE_EDGE)
	const a = 4 + segment(attack),
		d = a + segment(decay),
		s = d + 44
	return `M${[
		scopePoint(4, bottom),
		scopePoint(a, SCOPE_EDGE),
		scopePoint(d, level),
		scopePoint(s, level),
		scopePoint(s + segment(release), bottom)
	].join("L")}`
}

const SCOPES: Partial<Record<keyof typeof MOOG_CONTROL_GROUPS, (values: Values) => ScopePaths>> = {
	Filter: (v) => ({
		trace: `${responsePath(v.frequency, v.gain)}V${SCOPE_HEIGHT + 4}H-4Z`,
		// Where the filter envelope carries the cutoff at its peak.
		ghost: v.filterAmount
			? responsePath(Math.max(20, Math.min(20000, v.frequency * 2 ** v.filterAmount)), v.gain)
			: ""
	}),
	"Filter envelope": (v) => ({
		trace: envelopePath(v.filterAttack, v.filterDecay, v.filterSustain, v.filterRelease)
	}),
	"Amplifier envelope": (v) => ({
		trace: envelopePath(v.attack, v.decay, v.sustain, v.release)
	})
}

export const destroyMoogGui = destroySynthPanel
export async function createMoogGui(node: any): Promise<HTMLElement> {
	const { host, root } = await createSynthPanel(node, {
		label: "Moog synthesizer",
		parameters: MOOG_PARAMETERS,
		groups: MOOG_CONTROL_GROUPS,
		captions: CAPTIONS,
		scopes: SCOPES,
		large: "frequency",
		beside: ["Oscillator 2"],
		style: MOOG_STYLE
	})
	const panic = make("button", "panic", "All notes off") as HTMLButtonElement
	panic.type = "button"
	panic.addEventListener(EVENT_CLICK, () => {
		for (let channel = 0; channel < 16; channel++) {
			node.scheduleEvents({
				type: WAM_MIDI_EVENT,
				time: node.context.currentTime,
				data: { bytes: [0xb0 | channel, 120, 0] }
			})
		}
	})
	root.querySelector('[data-module="performance"] .knobs')!.append(panic)
	return host
}
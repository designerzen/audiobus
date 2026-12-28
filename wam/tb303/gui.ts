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
import { TB303_STYLE } from "./gui-style"
import { TB303_CONTROL_GROUPS, TB303_PARAMETERS } from "./parameters"

type ParameterId = keyof typeof TB303_PARAMETERS
type Values = Record<ParameterId, number>

const CAPTIONS: Partial<Record<ParameterId, string>> = {
	cutoff: "Cutoff",
	threshold: "Amount",
	shape: "Shape",
	delaySend: "Send",
	delayFeedback: "Feedback",
	delayTime: "Time"
}

const BOTTOM = SCOPE_HEIGHT - 1

// The scopes repeat the processor's own formulas, which run in the isolated worklet scope.
/** The cutoff once the envelope has moved it: 1 as a note starts, 0 when it has died away. */
function envelopeCutoff({ cutoff, envMod }: Values, envelope: number): number {
	const position = Math.log(cutoff / 313.815) / Math.log(2394.412 / 313.815)
	const low = 3.774 * envMod + 0.737
	const high = 4.1945 * envMod + 0.8643
	const offset = 0.0483 * position + 0.2944
	return cutoff * 2 ** ((low + position * (high - low)) * (envelope - offset))
}
/** The raw oscillator: two cycles in tune, more or fewer as it is tuned. */
function oscillatorPath(waveform: number, cents: number): string {
	const cycle = SCOPE_WIDTH / (2 * 2 ** (cents / 1200))
	const [high, low] = [SCOPE_EDGE + 4, SCOPE_HEIGHT - SCOPE_EDGE - 4]
	let path = `M0 ${low}`
	for (let x = 0; x < SCOPE_WIDTH; x += cycle) {
		// The pulse narrows as notes rise; this is its width at a low C.
		path += waveform
			? `V${high}H${(x + cycle * 0.645).toFixed(1)}V${low}H${(x + cycle).toFixed(1)}`
			: `L${scopePoint(x + cycle, high)}V${low}`
	}
	return path
}
/** RC coupling around the ladder, as pole and zero in radians per second. */
const INPUT_COUPLING = [97.5, 0, 38.5, 109.9, 4.45, 34, 578.1, 0, 20, 0]
const FEEDBACK_COUPLING = [97.5, 0, 38.5, 0, 578.1, 0, 20, 0, 4.45, 46.5, 7.41, 4.4]
function coupling(sections: number[], omega: number): { gain: number; phase: number } {
	let gain = 1,
		phase = 0
	for (let i = 0; i < sections.length; i += 2) {
		const pole = sections[i],
			zero = sections[i + 1]
		gain *= Math.hypot(zero, omega) / Math.hypot(pole, omega)
		phase += Math.atan2(omega, zero) - Math.atan2(omega, pole)
	}
	return { gain, phase }
}
/** The diode ladder's small-signal response from 20 Hz to 20 kHz. */
function responsePath(cutoff: number, resonance: number): string {
	const k = (18.7 * Math.expm1(-3 * resonance)) / Math.expm1(-3)
	const points: string[] = []
	for (let x = 0; x <= SCOPE_WIDTH; x += 2) {
		const hz = 20 * 1000 ** (x / SCOPE_WIDTH)
		const w = hz / cutoff
		const input = coupling(INPUT_COUPLING, 2 * Math.PI * hz)
		const feedback = coupling(FEEDBACK_COUPLING, 2 * Math.PI * hz)
		const real =
			w ** 4 - 10 * Math.SQRT2 * w ** 2 + 1 + k * feedback.gain * Math.cos(feedback.phase)
		const imaginary =
			2 ** 3.25 * w - 2 ** 2.75 * w ** 3 + k * feedback.gain * Math.sin(feedback.phase)
		const decibels =
			20 * Math.log10((1.06 * input.gain) / Math.max(1e-3, Math.hypot(real, imaginary)))
		points.push(scopePoint(x, Math.max(SCOPE_EDGE, Math.min(SCOPE_HEIGHT + 4, 20 - decibels))))
	}
	return `M${points.join("L")}`
}
/** A pulse that falls to a tenth over `decay` seconds, on a square-root time axis up to 2.5 s. */
function decayPath(height: number, decay: number): string {
	const points: string[] = []
	for (let x = 0; x <= SCOPE_WIDTH; x += 4) {
		const level = height * 10 ** ((-2.5 * (x / SCOPE_WIDTH) ** 2) / decay)
		points.push(scopePoint(x, BOTTOM - level * (BOTTOM - SCOPE_EDGE)))
	}
	return `M${points.join("L")}`
}
/** Two cycles of a sine through the foldback, so the folds can be seen. */
function foldPath(amount: number, shape: number): string {
	const threshold = 1 - 0.9 * amount
	const points: string[] = []
	for (let x = 0; x <= SCOPE_WIDTH; x++) {
		let sample = Math.sin((4 * Math.PI * x) / SCOPE_WIDTH)
		if (Math.abs(sample) > threshold) {
			const mixed = (1 - shape) * Math.sign(sample) * threshold + shape * sample
			sample =
				Math.abs(Math.abs((mixed - threshold) % (4 * threshold)) - 2 * threshold) -
				threshold
		}
		points.push(
			scopePoint(x, SCOPE_HEIGHT / 2 - (sample / threshold) * (SCOPE_HEIGHT / 2 - SCOPE_EDGE))
		)
	}
	return `M${points.join("L")}`
}
/** The note and its echoes over four seconds. */
function echoPath(send: number, feedback: number, time: number): string {
	let path = ""
	const bar = (seconds: number, level: number) => {
		path += `M${scopePoint(4 + (seconds / 4) * (SCOPE_WIDTH - 8), BOTTOM)}V${(BOTTOM - level * (BOTTOM - SCOPE_EDGE)).toFixed(1)}`
	}
	bar(0, 1)
	for (let at = time, level = send; at <= 4 && level > 0.02; at += time, level *= feedback) {
		bar(at, level)
	}
	return path
}

const SCOPES: Partial<Record<keyof typeof TB303_CONTROL_GROUPS, (values: Values) => ScopePaths>> = {
	Oscillator: (v) => ({ trace: oscillatorPath(Math.round(v.waveform), v.tuning) }),
	// Solid at rest, dashed as a note opens it.
	Filter: (v) => ({
		trace: `${responsePath(envelopeCutoff(v, 0), v.resonance)}V${SCOPE_HEIGHT + 4}H-4Z`,
		ghost: responsePath(envelopeCutoff(v, 1), v.resonance)
	}),
	// Solid for a plain note, dashed for what an accent adds; accents always decay in 0.2 s.
	Envelope: (v) => ({
		trace: `${decayPath(v.envMod, v.decay)}V${SCOPE_HEIGHT + 4}H-4Z`,
		ghost: v.accent ? decayPath(v.accent, 0.2) : ""
	}),
	Distortion: (v) => ({ trace: foldPath(v.threshold, v.shape) }),
	Delay: (v) => ({ trace: echoPath(v.delaySend, v.delayFeedback, v.delayTime) })
}

function hint(term: string, text: string): HTMLElement {
	return make("p", "hint", make("strong", "", term), ` ${text}`)
}

export const destroyTB303Gui = destroySynthPanel
export async function createTB303Gui(node: any): Promise<HTMLElement> {
	const { host, root } = await createSynthPanel(node, {
		label: "TB-303 bass synthesizer",
		parameters: TB303_PARAMETERS,
		groups: TB303_CONTROL_GROUPS,
		captions: CAPTIONS,
		scopes: SCOPES,
		large: "cutoff",
		beside: ["Oscillator"],
		style: TB303_STYLE
	})
	root.querySelector('[data-module="output"] .knobs')!.append(
		make(
			"div",
			"playing",
			hint("Slide:", "overlap two notes."),
			hint("Accent:", "play at velocity 100 or more.")
		)
	)
	return host
}
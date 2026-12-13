import PhotoSynthOutput, {
	commonParameters,
	numeric,
	pitchControl,
	type CommonSettings,
	type OutputOptions,
	type Parameters,
	type VoiceGraph
} from "../../instruments/photosynth/output-base.ts"
import {
	EQUATION_WAVES,
	renderEquationChain,
	type EquationStage
} from "../../instruments/equations/equation-waves.ts"
import { zetaSpectrum } from "../../instruments/zeta/zeta-wave.ts"
import { EVENT_CONFIGURATION_CHANGED } from "../../events/event-constants.ts"
import { gadgetSelect } from "../device-controls.ts"

export interface EquationSettings extends CommonSettings {
	equation: number
	a: number
	b: number
	/** Equations the source is fed through in order; −1 skips a stage */
	stage1: number
	a1: number
	b1: number
	stage2: number
	a2: number
	b2: number
	stage3: number
	a3: number
	b3: number
}
const STAGES = [1, 2, 3] as const
export type EquationOptions = OutputOptions<EquationSettings>
const parameters: Parameters<EquationSettings> = {
	...commonParameters,
	equation: numeric(0, 0, EQUATION_WAVES.length - 1, 1),
	a: numeric(0.5, 0, 1, 0.001),
	b: numeric(0.5, 0, 1, 0.001),
	stage1: numeric(-1, -1, EQUATION_WAVES.length - 1, 1),
	a1: numeric(0.5, 0, 1, 0.001),
	b1: numeric(0.5, 0, 1, 0.001),
	stage2: numeric(-1, -1, EQUATION_WAVES.length - 1, 1),
	a2: numeric(0.5, 0, 1, 0.001),
	b2: numeric(0.5, 0, 1, 0.001),
	stage3: numeric(-1, -1, EQUATION_WAVES.length - 1, 1),
	a3: numeric(0.5, 0, 1, 0.001),
	b3: numeric(0.5, 0, 1, 0.001)
}

/** The source equation followed by every stage that is switched on */
function chainOf(settings: EquationSettings): EquationStage[] {
	const { equation, a, b } = settings
	const chain: EquationStage[] = [{ equation, a, b }]
	for (const index of STAGES) {
		const stage = settings[`stage${index}`]
		if (stage >= 0) {
			chain.push({ equation: stage, a: settings[`a${index}`], b: settings[`b${index}`] })
		}
	}
	return chain
}
const CYCLE_SIZE = 4096

/** Plays one cycle of a chosen equation as a band-limited periodic wave */
export default class OutputEquations extends PhotoSynthOutput<EquationSettings> {
	readonly name = "Equations"
	readonly description =
		"Waveforms from Fourier series, special functions, curves, chaos and number theory"
	private wave?: PeriodicWave
	private waveKey?: string
	private controlsEvents?: AbortController
	private analyser?: AnalyserNode
	private frame = 0

	constructor(options: EquationOptions) {
		super(options, parameters)
	}
	protected buildVoice(input: GainNode): VoiceGraph {
		const chain = chainOf(this.settings)
		const key = JSON.stringify(chain)
		if (!this.wave || key !== this.waveKey) {
			const { real, imag } = zetaSpectrum(renderEquationChain(chain, CYCLE_SIZE))
			this.wave = this.context.createPeriodicWave(real, imag)
			this.waveKey = key
		}
		const oscillator = this.context.createOscillator()
		oscillator.setPeriodicWave(this.wave)
		oscillator.connect(input)
		return {
			nodes: [],
			sources: [oscillator],
			pitch: pitchControl(this.context, oscillator.frequency)
		}
	}
	async createGui(): Promise<HTMLElement> {
		const panel = await super.createGui()
		if (panel.dataset.equationChain !== undefined) {
			return panel
		}
		panel.dataset.equationChain = ""
		this.controlsEvents = new AbortController()
		const signal = this.controlsEvents.signal
		const choices = EQUATION_WAVES.map(({ title }, value) => ({
			name: title,
			value: String(value)
		}))
		const sliderFor = (name: string) =>
			panel.querySelector<HTMLInputElement>(`input[name=${name}]`)!.closest(".device-number")!
		const selects: Array<{
			key: "equation" | `stage${1 | 2 | 3}`
			set: (value: string) => void
		}> = []
		const source = gadgetSelect("equation", choices, String(this.settings.equation), (value) =>
			this.configure({ equation: Number(value) })
		)
		sliderFor("equation").replaceWith(source.host)
		selects.push({ key: "equation", set: source.set })
		for (const index of STAGES) {
			const key = `stage${index}` as const
			const group = document.createElement("fieldset")
			const legend = document.createElement("legend")
			legend.textContent = `then through ${index}`
			const select = gadgetSelect(
				"equation",
				[{ name: "none", value: "-1" }, ...choices],
				String(this.settings[key]),
				(value) => this.configure({ [key]: Number(value) })
			)
			const slider = sliderFor(key)
			slider.replaceWith(group)
			group.append(legend, select.host, sliderFor(`a${index}`), sliderFor(`b${index}`))
			selects.push({ key, set: select.set })
		}
		const update = () => {
			for (const { key, set } of selects) {
				set(String(this.settings[key]))
			}
		}
		this.addEventListener(EVENT_CONFIGURATION_CHANGED, update, { signal })
		update()
		panel.append(this.createPlot(signal))
		const help = document.createElement("p")
		help.textContent =
			"Each equation draws one cycle per note; a and b shape it. Each stage then reads its own equation at the level of the signal so far, so a sine fed in sweeps through that shape and back. Changes apply to new notes."
		panel.append(help)
		return panel
	}
	/** Draws the selected cycle, with a live scope of the output over it while notes sound */
	private createPlot(signal: AbortSignal): HTMLElement {
		const wrapper = document.createElement("div")
		wrapper.style.cssText = "position:relative;inline-size:100%;block-size:8rem;overflow:hidden"
		const canvas = document.createElement("canvas")
		canvas.setAttribute("role", "img")
		canvas.style.cssText =
			"position:absolute;inset:0;display:block;inline-size:100%;block-size:100%;color:var(--col-accent, currentColor)"
		wrapper.append(canvas)
		const context = canvas.getContext("2d")!
		this.analyser = this.context.createAnalyser()
		this.analyser.fftSize = 2048
		this.output.connect(this.analyser)
		const scope = new Float32Array(this.analyser.fftSize)
		let cycle: Float64Array = new Float64Array(0)
		let cycleKey = ""
		const draw = () => {
			this.frame = requestAnimationFrame(draw)
			const chain = chainOf(this.settings)
			const key = JSON.stringify(chain)
			if (key !== cycleKey) {
				cycle = renderEquationChain(chain, 512)
				cycleKey = key
				canvas.setAttribute(
					"aria-label",
					chain.map(({ equation }) => EQUATION_WAVES[equation].title).join(" into ") +
						" waveform"
				)
			}
			const ratio = devicePixelRatio || 1
			const width = Math.round(wrapper.clientWidth * ratio)
			const height = Math.round(wrapper.clientHeight * ratio)
			if (!width || !height) {
				return
			}
			if (canvas.width !== width || canvas.height !== height) {
				canvas.width = width
				canvas.height = height
			}
			context.clearRect(0, 0, width, height)
			context.strokeStyle = getComputedStyle(canvas).color
			context.lineWidth = 2 * ratio
			this.trace(context, cycle, width, height)
			this.analyser!.getFloatTimeDomainData(scope)
			if (scope.some((value) => Math.abs(value) > 1e-4)) {
				context.globalAlpha = 0.45
				context.lineWidth = ratio
				this.trace(context, scope, width, height)
				context.globalAlpha = 1
			}
		}
		draw()
		signal.addEventListener("abort", () => {
			cancelAnimationFrame(this.frame)
			this.output.disconnect(this.analyser!)
			this.analyser = undefined
		})
		return wrapper
	}
	/** Strokes values scaled to fill the canvas height */
	private trace(
		context: CanvasRenderingContext2D,
		values: ArrayLike<number>,
		width: number,
		height: number
	): void {
		let low = Infinity
		let high = -Infinity
		for (let index = 0; index < values.length; index++) {
			low = Math.min(low, values[index])
			high = Math.max(high, values[index])
		}
		const range = high - low || 1
		const margin = context.lineWidth
		context.beginPath()
		for (let index = 0; index < values.length; index++) {
			const x = (index / (values.length - 1)) * width
			const y = margin + (1 - (values[index] - low) / range) * (height - margin * 2)
			if (index) {
				context.lineTo(x, y)
			} else {
				context.moveTo(x, y)
			}
		}
		context.stroke()
	}
	async destroyGui(): Promise<void> {
		this.controlsEvents?.abort()
		await super.destroyGui()
	}
}
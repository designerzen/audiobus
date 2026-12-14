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
import {
	EVENT_ABORT,
	EVENT_CLICK,
	EVENT_CONFIGURATION_CHANGED,
	EVENT_INPUT
} from "../../events/event-constants.ts"
import { gadgetSelect } from "../device-controls.ts"

const EQUATIONS_STYLE_ID = "equations-gui-style"
const EQUATIONS_CSS = `
.equations-panel{gap:.75rem}
.equations-plot{grid-column:1/-1;display:grid;border:1px solid var(--col-line,var(--ag-border));border-radius:var(--radius-md,10px);background:var(--col-surface-sunken,rgba(0,0,0,.2));overflow:hidden}
.equations-plot-stage{position:relative;inline-size:100%;block-size:8rem}
.equations-plot canvas{position:absolute;inset:0;display:block;inline-size:100%;block-size:100%;color:var(--col-accent,currentColor)}
.equations-plot-caption{padding:.35rem .65rem;font-size:var(--text-xs,.75rem);color:var(--col-muted,var(--ag-text-muted));border-top:1px solid var(--col-line,var(--ag-border));white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.equations-chain{grid-column:1/-1;display:grid;gap:.5rem;min-inline-size:0}
.equations-stages{display:grid;gap:.5rem;min-inline-size:0}
.equations-panel fieldset.equations-stage{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.5rem .75rem;align-items:start;margin:0;padding:.65rem .75rem;border:1px solid var(--col-line,var(--ag-border));border-radius:var(--radius-md,10px);background:var(--col-surface-sunken,transparent)}
.equations-stage-header{grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;gap:.5rem}
.equations-stage-title{font-size:var(--text-xs,.75rem);font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--col-muted,var(--ag-text-muted))}
.equations-stage ag-select{grid-column:1/-1}
.equations-stage-remove{appearance:none;border:1px solid var(--col-line,var(--ag-border));border-radius:var(--radius-sm,6px);background:transparent;color:var(--col-muted,var(--ag-text-muted));font:inherit;font-size:var(--text-xs,.75rem);padding:.15rem .5rem;cursor:pointer;line-height:1.3}
.equations-stage-remove:hover{border-color:var(--col-line-strong,var(--ag-control-border));color:var(--ag-text)}
.equations-stage-remove:focus-visible{outline:var(--ag-focus-width,2px) solid var(--ag-accent);outline-offset:var(--ag-focus-offset,2px)}
.equations-add{appearance:none;inline-size:100%;border:1px dashed var(--col-line-strong,var(--ag-control-border));border-radius:var(--radius-md,10px);background:transparent;color:var(--ag-text);font:inherit;font-size:var(--text-sm,.8125rem);font-weight:600;padding:.5rem .75rem;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:.35rem}
.equations-add:hover{border-color:var(--ag-accent);background:var(--ag-accent-soft)}
.equations-add:focus-visible{outline:var(--ag-focus-width,2px) solid var(--ag-accent);outline-offset:var(--ag-focus-offset,2px)}
.equations-add[hidden]{display:none}
.equations-voice-details{grid-column:1/-1;border:1px solid var(--col-line,var(--ag-border));border-radius:var(--radius-md,10px);padding:.5rem .75rem}
.equations-voice-details>summary{cursor:pointer;font-size:var(--text-xs,.75rem);font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--col-muted,var(--ag-text-muted));user-select:none}
.equations-voice-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,12rem),1fr));gap:.65rem .75rem;margin-top:.65rem}
.equations-help{margin:0;font-size:var(--text-xs,.75rem);line-height:1.45;color:var(--col-muted,var(--ag-text-muted))}
@container device-panel (max-width: 18rem){.equations-panel fieldset.equations-stage{grid-template-columns:minmax(0,1fr)}}
`

function installEquationsStyle(): void {
	if (document.getElementById(EQUATIONS_STYLE_ID)) {
		return
	}
	const style = document.createElement("style")
	style.id = EQUATIONS_STYLE_ID
	style.textContent = EQUATIONS_CSS
	document.head.append(style)
}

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
		installEquationsStyle()
		panel.dataset.equationChain = ""
		panel.classList.add("equations-panel")
		this.controlsEvents = new AbortController()
		const signal = this.controlsEvents.signal
		const choices = EQUATION_WAVES.map(({ title }, value) => ({
			name: title,
			value: String(value)
		}))
		const sliderFor = (name: string) =>
			panel.querySelector<HTMLInputElement>(`input[name=${name}]`)!.closest(".device-number")!
		const labelSlider = (wrapper: Element, label: string) => {
			wrapper.querySelector("ag-slider")?.setAttribute("label", label)
			return wrapper
		}

		const { AdsrShaper, ADSR_STAGES } = await import(
			"../../ui/controls/adsr-shaper/adsr-shaper.ts"
		)
		// Replace the 4 individual ADSR sliders with the shared AdsrShaper web component.
		for (const stage of ADSR_STAGES) {
			sliderFor(stage).remove()
		}
		sliderFor("equation").remove()
		for (const index of STAGES) {
			sliderFor(`stage${index}`).remove()
		}

		const shaper = new AdsrShaper()
		for (const stage of ADSR_STAGES) {
			if (stage !== "sustain") {
				const param = commonParameters[stage]
				if ("max" in param) {
					shaper.setAttribute(`${stage}-max`, String(param.max))
				}
			}
		}
		shaper.addEventListener(EVENT_INPUT, () => this.configure(shaper.value), { signal })

		const plot = this.createPlot(signal)

		const chainSection = document.createElement("section")
		chainSection.className = "equations-chain"
		chainSection.setAttribute("aria-label", "Equation chain")

		const sourceGroup = document.createElement("fieldset")
		sourceGroup.className = "equations-stage"
		sourceGroup.dataset.stage = "source"
		const sourceHeader = document.createElement("div")
		sourceHeader.className = "equations-stage-header"
		const sourceTitle = document.createElement("span")
		sourceTitle.className = "equations-stage-title"
		sourceTitle.textContent = "Source equation"
		sourceHeader.append(sourceTitle)
		const sourceSelect = gadgetSelect(
			"Equation",
			choices,
			String(this.settings.equation),
			(value) => this.configure({ equation: Number(value) })
		)
		sourceGroup.append(
			sourceHeader,
			sourceSelect.host,
			labelSlider(sliderFor("a"), "a"),
			labelSlider(sliderFor("b"), "b")
		)

		const stagesContainer = document.createElement("div")
		stagesContainer.className = "equations-stages"

		const removeStage = (removedIndex: (typeof STAGES)[number]) => {
			const remaining: EquationStage[] = []
			for (const index of STAGES) {
				if (index === removedIndex) {
					continue
				}
				const equation = this.settings[`stage${index}`]
				if (equation >= 0) {
					remaining.push({
						equation,
						a: this.settings[`a${index}`],
						b: this.settings[`b${index}`]
					})
				}
			}
			const patch: Partial<EquationSettings> = {}
			for (const [slot, index] of STAGES.entries()) {
				const stage = remaining[slot]
				patch[`stage${index}`] = stage ? stage.equation : -1
				patch[`a${index}`] = stage ? stage.a : 0.5
				patch[`b${index}`] = stage ? stage.b : 0.5
			}
			this.configure(patch)
		}

		const stageViews = STAGES.map((index) => {
			const key = `stage${index}` as const
			const group = document.createElement("fieldset")
			group.className = "equations-stage"
			group.dataset.stage = String(index)
			const header = document.createElement("div")
			header.className = "equations-stage-header"
			const title = document.createElement("span")
			title.className = "equations-stage-title"
			const remove = document.createElement("button")
			remove.type = "button"
			remove.className = "equations-stage-remove"
			remove.textContent = "Remove"
			remove.addEventListener(EVENT_CLICK, () => removeStage(index), { signal })
			header.append(title, remove)
			const select = gadgetSelect(
				"Equation",
				choices,
				String(Math.max(0, this.settings[key])),
				(value) => this.configure({ [key]: Number(value) })
			)
			group.append(
				header,
				select.host,
				labelSlider(sliderFor(`a${index}`), "a"),
				labelSlider(sliderFor(`b${index}`), "b")
			)
			return { index, key, group, title, remove, set: select.set }
		})

		const addButton = document.createElement("button")
		addButton.type = "button"
		addButton.className = "equations-add"
		addButton.addEventListener(
			EVENT_CLICK,
			() => {
				const nextSlot = STAGES.find((index) => this.settings[`stage${index}`] < 0)
				if (nextSlot === undefined) {
					return
				}
				const chain = chainOf(this.settings)
				const lastEquation = chain[chain.length - 1].equation
				const nextEquation = (lastEquation + 1) % EQUATION_WAVES.length
				this.configure({
					[`stage${nextSlot}`]: nextEquation,
					[`a${nextSlot}`]: 0.5,
					[`b${nextSlot}`]: 0.5
				} as Partial<EquationSettings>)
			},
			{ signal }
		)

		chainSection.append(sourceGroup, stagesContainer, addButton)

		const volumeSlider = labelSlider(sliderFor("volume"), "Volume")
		const voiceDetails = document.createElement("details")
		voiceDetails.className = "equations-voice-details"
		const voiceSummary = document.createElement("summary")
		voiceSummary.textContent = "Voice & MIDI"
		const voiceGrid = document.createElement("div")
		voiceGrid.className = "equations-voice-grid"
		voiceGrid.append(
			labelSlider(sliderFor("channel"), "MIDI channel"),
			labelSlider(sliderFor("maxPolyphony"), "Polyphony"),
			labelSlider(sliderFor("pitchBendRange"), "Pitch bend (semitones)")
		)
		voiceDetails.append(voiceSummary, voiceGrid)

		const help = document.createElement("p")
		help.className = "equations-help"
		help.textContent =
			"Each equation draws one cycle per note; a and b shape it. Added equations read their waveform at the level of the signal so far. Changes apply to new notes."

		panel.replaceChildren(plot.element, chainSection, shaper, volumeSlider, voiceDetails, help)

		const update = () => {
			shaper.value = this.settings
			sourceSelect.set(String(this.settings.equation))
			let activeCount = 0
			for (const view of stageViews) {
				const value = this.settings[view.key]
				if (value >= 0) {
					activeCount++
					view.title.textContent = `Then through ${activeCount}`
					view.remove.setAttribute("aria-label", `Remove equation stage ${activeCount}`)
					view.set(String(value))
					if (view.group.parentElement !== stagesContainer) {
						stagesContainer.append(view.group)
					}
				} else {
					view.group.remove()
				}
			}
			addButton.hidden = activeCount >= STAGES.length
			addButton.textContent =
				activeCount === 0
					? "+ Add equation"
					: `+ Add equation (${activeCount}/${STAGES.length})`
			plot.updateCaption()
		}
		this.addEventListener(EVENT_CONFIGURATION_CHANGED, update, { signal })
		update()
		return panel
	}
	/** Draws the selected cycle, with a live scope of the output over it while notes sound */
	private createPlot(signal: AbortSignal): { element: HTMLElement; updateCaption: () => void } {
		const wrapper = document.createElement("div")
		wrapper.className = "equations-plot"
		const stage = document.createElement("div")
		stage.className = "equations-plot-stage"
		const canvas = document.createElement("canvas")
		canvas.setAttribute("role", "img")
		stage.append(canvas)
		const caption = document.createElement("div")
		caption.className = "equations-plot-caption"
		wrapper.append(stage, caption)
		const context = canvas.getContext("2d")!
		this.analyser = this.context.createAnalyser()
		this.analyser.fftSize = 2048
		this.output.connect(this.analyser)
		const scope = new Float32Array(this.analyser.fftSize)
		let cycle: Float64Array = new Float64Array(0)
		let cycleKey = ""
		const updateCaption = () => {
			const chain = chainOf(this.settings)
			const summary = chain.map(({ equation }) => EQUATION_WAVES[equation].title).join(" → ")
			caption.textContent = summary
			canvas.setAttribute("aria-label", `${summary} waveform`)
		}
		const draw = () => {
			this.frame = requestAnimationFrame(draw)
			const chain = chainOf(this.settings)
			const key = JSON.stringify(chain)
			if (key !== cycleKey) {
				cycle = renderEquationChain(chain, 512)
				cycleKey = key
				updateCaption()
			}
			const ratio = devicePixelRatio || 1
			const width = Math.round(stage.clientWidth * ratio)
			const height = Math.round(stage.clientHeight * ratio)
			if (!width || !height) {
				return
			}
			if (canvas.width !== width || canvas.height !== height) {
				canvas.width = width
				canvas.height = height
			}
			context.clearRect(0, 0, width, height)
			context.strokeStyle = getComputedStyle(canvas).color
			context.globalAlpha = 0.15
			context.lineWidth = ratio
			context.beginPath()
			context.moveTo(0, height / 2)
			context.lineTo(width, height / 2)
			context.stroke()
			context.globalAlpha = 1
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
		signal.addEventListener(EVENT_ABORT, () => {
			cancelAnimationFrame(this.frame)
			this.output.disconnect(this.analyser!)
			this.analyser = undefined
		})
		return { element: wrapper, updateCaption }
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
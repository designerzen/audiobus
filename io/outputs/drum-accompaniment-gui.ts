import {
	createButton,
	createDrumKitGui,
	createSelect,
	createSlider,
	createSwitch,
	createToggle,
	make,
	type DrumKitGuiHost,
	type DrumStudio
} from "audiobus-output-percussion/gui"
import { getDrumGrid } from "../../timing/drum-feel.ts"
import { getDrumPad, getVoiceHue } from "audiobus-output-percussion"
import { DRUM_GROOVES } from "../../timing/drum-patterns.ts"
import { DRUM_COMPRESSOR_PARAMETERS } from "../../effects/drum-compressor.ts"
import {
	DRUM_GENRES,
	DEFAULT_DRUM_ACCOMPANIMENT_SETTINGS,
	type DrumGenre,
	type DrumAccompanimentSettings
} from "./drum-accompaniment-settings.ts"
import type OutputDrumAccompaniment from "./output-drum-accompaniment.ts"

export interface DrumAccompanimentGui {
	element: HTMLElement
	tick(step: number, delay: number): void
	stop(): void
	dispose(): void
}

const dynamics = [
	["energy", "Energy"],
	["density", "Density"],
	["feel", "Groove feel"],
	["swing", "Swing"],
	["tension", "Tension"],
	["fillChance", "Fill frequency"],
	["chaos", "Variation"],
	["activityResponse", "Activity variations"]
] as const

const mutes = [
	["muteKick", "Kick"],
	["muteSnare", "Snare"],
	["muteHat", "Hats"],
	["muteClap", "Clap"]
] as const

/** The step indicator follows scheduled transport ticks. It never advances the player. */
export function createDrumAccompanimentGui(
	device: OutputDrumAccompaniment,
	host: DrumKitGuiHost
): DrumAccompanimentGui {
	const steps = make("div", "ds-steps")
	const legend = make("div", "ds-legend")
	steps.setAttribute("aria-hidden", "true")
	let paintBar = (_bar: number) => {}
	const counter = make("span", "ds-facts")
	const timers = new Set<ReturnType<typeof setTimeout>>()
	let active: Element | undefined
	let stepCount = 0
	let currentBar = 0
	const stop = () => {
		for (const timer of timers) {
			clearTimeout(timer)
		}
		timers.clear()
		active?.removeAttribute("data-current")
		active = undefined
		currentBar = 0
		paintBar(currentBar)
		counter.textContent = stepCount + " steps per bar"
	}
	const display = (step: number) => {
		currentBar = Math.floor(step / stepCount)
		paintBar(currentBar)
		active?.removeAttribute("data-current")
		active = steps.children[step % stepCount]
		active?.setAttribute("data-current", "")
		counter.textContent =
			"Bar " + (currentBar + 1) + " · Step " + ((step % stepCount) + 1) + " / " + stepCount
	}

	const createPerformancePanel = (studio: DrumStudio) => {
		const initial = device.options
		const updates: Array<(settings: DrumAccompanimentSettings) => void> = []
		const apply = (patch: Partial<DrumAccompanimentSettings>) => {
			device.configure(patch)
			studio.commit()
		}
		const genre = createSelect(
			"Genre",
			Object.entries(DRUM_GENRES).map(([value, entry]) => ({
				name: entry.title,
				value
			})),
			initial.genre,
			(value) => apply({ genre: value as DrumGenre }),
			"genre"
		)
		const choices = make("div", "ds-select-grid", genre.element)
		let groove: ReturnType<typeof createSelect> | undefined
		let lastGenre: DrumGenre | undefined
		let lastGroove = ""
		let lastMutes = ""
		updates.push((settings) => {
			genre.set(settings.genre)
			if (lastGenre !== settings.genre) {
				lastGenre = settings.genre
				groove?.element.remove()
				groove = createSelect(
					"Groove",
					DRUM_GENRES[settings.genre].grooves.map((value) => ({
						name: value.replaceAll("-", " ").replace(/^./, (c) => c.toUpperCase()),
						value
					})),
					settings.groove,
					(value) => apply({ groove: value }),
					"groove"
				)
				choices.append(groove.element)
			}
			groove?.set(settings.groove)
			const muted = mutes.map(([key]) => settings[key]).join()
			if (settings.groove !== lastGroove || muted !== lastMutes) {
				lastMutes = muted
				const changed = settings.groove !== lastGroove
				lastGroove = settings.groove
				const pattern = DRUM_GROOVES[lastGroove]
				const grid = getDrumGrid(pattern)
				stepCount = grid.stepsPerBar
				if (changed) {
					stop()
					steps.replaceChildren(
						...Array.from({ length: stepCount }, (_, index) => {
							const marker = make("div", "ds-step")
							marker.toggleAttribute("data-beat", index % grid.stepsPerBeat === 0)
							return marker
						})
					)
				}
				const lanes = Object.entries(pattern).flatMap(([part, sequence]) => {
					const pad = getDrumPad(part === "hat" ? "hatClosed" : part)
					if (!pad || !Array.isArray(sequence) || !sequence.length) {
						return []
					}
					const mute = mutes.find(([key]) => key.slice(4).toLowerCase() === part)
					const name = part === "hat" ? "Hats" : pad.name
					const silent = mute && settings[mute[0]]
					const marker = () => {
						const cell = make("span")
						cell.dataset.hue = ""
						cell.style.setProperty("--ds-hue", String(getVoiceHue(pad.part)))
						return cell
					}
					const label = marker()
					label.textContent = name + (silent ? " (muted)" : "")
					return [{ label, sequence, silent, marker }]
				})
				legend.replaceChildren(...lanes.map((lane) => lane.label))
				const cells = Array.from(steps.children, (step) => {
					const column = lanes.map((lane) => lane.marker())
					step.replaceChildren(...column)
					return column
				})
				let lastBar = -1
				paintBar = (bar) => {
					if (bar === lastBar) {
						return
					}
					lastBar = bar
					cells.forEach((column, i) =>
						column.forEach((cell, row) => {
							const { sequence, silent } = lanes[row]
							const velocity = sequence[(bar * stepCount + i) % sequence.length]
							const strength =
								!silent && velocity > 0 ? 35 + (65 * velocity) / 255 : 0
							cell.style.setProperty("--strength", strength + "%")
						})
					)
				}
				paintBar(currentBar)
			}
		})
		const fill = createButton(
			"Request fill",
			() => device.requestFill(),
			studio.signal,
			"ds-fill"
		)
		const rapid = createSwitch(
			"Rapid fills & tuplets",
			initial.rapidPercussion,
			(rapidPercussion) => apply({ rapidPercussion })
		)
		updates.push((settings) => rapid.set(settings.rapidPercussion))
		const lanes = make("div", "ds-cluster")
		for (const [key, label] of mutes) {
			const toggle = createToggle(
				label,
				initial[key],
				(value) => apply({ [key]: value }),
				"Mute " + label.toLowerCase()
			)
			lanes.append(toggle.element)
			updates.push((settings) => toggle.set(settings[key]))
		}
		const params = make("div", "ds-params")
		for (const [key, label] of dynamics) {
			const slider = createSlider({
				name: key,
				label,
				unit: "%",
				value: initial[key] * 100,
				min: 0,
				max: key === "swing" ? 45 : 100,
				step: 1,
				onInput: (value) => device.configure({ [key]: value / 100 }),
				onCommit: studio.commit,
				onReset: () => apply({ [key]: DEFAULT_DRUM_ACCOMPANIMENT_SETTINGS[key] })
			})
			params.append(slider.element)
			updates.push((settings) => slider.set(settings[key] * 100))
		}
		const element = make(
			"div",
			"ds-groove",
			choices,
			make("div", "ds-transport", legend, steps, make("div", "ds-row", counter, fill)),
			make("p", "ds-hint", "Follows the global transport. Incoming notes shape variations."),
			make("section", "ds-group", make("h4", "", "Mute pattern parts"), lanes),
			make("section", "ds-group", make("h4", "", "Feel & variation"), params, rapid.element)
		)
		// External percussion devices have no built-in synth or master compressor panel.
		if (!host.synth) {
			const controls = make("div", "ds-params")
			const enabled = createSwitch(
				"Enable compressor",
				initial.compressorEnabled,
				(compressorEnabled) => apply({ compressorEnabled })
			)
			enabled.element.querySelector("ui-switch")!.setAttribute("name", "compressorEnabled")
			updates.push((settings) => enabled.set(settings.compressorEnabled))
			for (const [name, spec] of Object.entries(DRUM_COMPRESSOR_PARAMETERS)) {
				const key = name as keyof typeof DRUM_COMPRESSOR_PARAMETERS
				const slider = createSlider({
					name,
					label: spec.name,
					unit: spec.unit,
					value: initial[key] * spec.scale,
					min: spec.min * spec.scale,
					max: spec.max * spec.scale,
					step: spec.step * spec.scale,
					onInput: (value) => device.configure({ [key]: value / spec.scale }),
					onCommit: studio.commit,
					onReset: () => apply({ [key]: spec.initial })
				})
				controls.append(slider.element)
				updates.push((settings) => {
					slider.set(settings[key] * spec.scale)
					slider.element.toggleAttribute("disabled", !settings.compressorEnabled)
				})
			}
			element.append(make("section", "ds-group", enabled.element, controls))
		}
		return {
			element,
			sync() {
				const settings = device.options
				for (const update of updates) {
					update(settings)
				}
			}
		}
	}
	const kit = createDrumKitGui({ ...host, createPerformancePanel })
	kit.element.classList.add("drum-accompaniment-gui")
	kit.element.setAttribute("aria-label", "Drum accompaniment controls")
	return {
		element: kit.element,
		tick(step, delay) {
			if (!Number.isSafeInteger(step) || step < 0 || !Number.isFinite(delay)) {
				return
			}
			if (delay <= 0) {
				display(step)
				return
			}
			const timer = setTimeout(() => {
				timers.delete(timer)
				display(step)
			}, delay * 1000)
			timers.add(timer)
		},
		stop,
		dispose() {
			stop()
			kit.dispose()
		}
	}
}
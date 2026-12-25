import type { Timer } from "netronome"
import type { IAudioCommand } from "../../commands/audio-command-interface"
import { CONTROL_CHANGE } from "../../commands/commands"
import { ID_EXPRESSIVE_PERFORMANCE } from "../transformer-types"
import {
	PerformanceTransformer,
	beatSeconds,
	clamp,
	copyCommand,
	routeKey,
	type Settings,
	type Voice
} from "./performance-transformer"
import { phraseCue, planScore, timingDelay, type Cue } from "./performance-score"

export { ID_EXPRESSIVE_PERFORMANCE }

const percent = (name: string, label: string, help: string) => ({
	name,
	label: label + " (%)",
	help,
	min: 0,
	max: 100
})

export class TransformerExpressivePerformance extends PerformanceTransformer {
	type = ID_EXPRESSIVE_PERFORMANCE
	category = "Variation"
	private cues = new WeakMap<IAudioCommand, Cue>()
	private delays = new Map<Voice, number>()
	private manualWheel = new Set<string>()
	private modulation = new Map<string, IAudioCommand>()

	get name() {
		return "Expressive Performance"
	}
	get description() {
		return "Shape MIDI phrases with swells, accents, flexible timing, articulation and optional vibrato."
	}
	get instructions() {
		return "Place after MIDI File Player for swells towards each part’s highest note and space at phrase endings. Live notes follow a repeating beat arc. Vibrato needs an instrument that responds to CC1."
	}
	constructor(config: Settings = {}) {
		super(
			{
				mode: "auto",
				phraseBeats: 8,
				dynamics: 70,
				accents: 55,
				timing: 35,
				articulation: 50,
				vibrato: 0
			},
			[
				{
					name: "mode",
					label: "Score dynamics",
					values: ["auto", "always"],
					help: "Auto keeps written dynamics and lengths on parts with varied velocities or CC11. Channel 10 keeps its drum accents."
				},
				{ name: "phraseBeats", label: "Phrase length (beats)", min: 1, max: 32 },
				percent("dynamics", "Swell", "Rise towards the phrase peak and soften the ending."),
				percent("accents", "Accents", "Emphasise beats and phrase peaks."),
				percent("timing", "Rubato", "Slow and recover together within each phrase."),
				percent(
					"articulation",
					"Articulation",
					"Shorten score notes to separate phrases. Live playing uses the available timing delay."
				),
				percent(
					"vibrato",
					"Vibrato",
					"Introduce modulation on held notes. Moving the mod wheel takes control until reset."
				)
			],
			config
		)
	}

	override transform(commands: IAudioCommand[], timer?: Timer) {
		if (this.options.enabled && commands.length >= 4) {
			const score = planScore(commands, beatSeconds(timer), this.options, this.cues)
			if (score) {
				this.queueSequence(score)
				return this.tick(timer?.now ?? score[score.length - 1].startAt, timer)
			}
		}
		return super.transform(commands, timer)
	}

	protected noteOn(voice: Voice): IAudioCommand[] {
		const input = voice.input
		const route = routeKey(input)
		const beat = beatSeconds(this.timer)
		const origin = Math.max(0, this.timer?.startTime ?? 0)
		const position = Math.max(0, this.now - origin) / beat
		const length = Number(this.options.phraseBeats)
		const phase = (position % length) / length
		const planned = this.cues.get(input)
		const cue = planned ?? phraseCue(position, phase, 2 / 3)
		const delay = planned ? 0 : timingDelay(phase, beat, Number(this.options.timing))
		const gain =
			input.channel === 10
				? 1
				: 1 +
					(cue.swell * Number(this.options.dynamics) +
						cue.accent * Number(this.options.accents)) /
						100
		const attack = () => {
			const note = this.start(voice, input.number, this.now, input.velocity * gain)
			if (input.channel !== 10 && !cue.manualWheel && Number(this.options.vibrato) > 0) {
				this.schedule(
					this.now + clamp(beat * 0.6, 0.18, 0.45),
					() => {
						if (
							this.manualWheel.has(route) ||
							this.modulation.has(route) ||
							!this.options.vibrato
						) {
							return []
						}
						const value = Math.round(
							0.64 * Number(this.options.vibrato) * (1 + cue.swell)
						)
						const wheel = copyCommand(note, {
							type: CONTROL_CHANGE,
							subtype: CONTROL_CHANGE,
							number: 1,
							value,
							velocity: 0,
							startAt: this.now,
							endAt: 0
						})
						this.modulation.set(route, wheel)
						return [wheel]
					},
					voice,
					route
				)
			}
			return [note]
		}
		if (!delay) {
			return attack()
		}
		this.delays.set(voice, delay)
		this.schedule(this.now + delay, attack, voice, route)
		return []
	}

	protected noteOff(voice: Voice, command: IAudioCommand) {
		const route = routeKey(voice.input)
		const delay = this.delays.get(voice) ?? 0
		const release = () => {
			this.delays.delete(voice)
			const result = this.release(voice).map(() =>
				copyCommand(command, { startAt: this.now })
			)
			if (
				this.modulation.has(route) &&
				![...this.voices].some((v) => v.targets.length && routeKey(v.input) === route)
			) {
				result.push(...this.endVibrato(route))
			}
			return result
		}
		if (!delay) {
			return release()
		}
		const duration = Math.max(0, this.now - voice.input.startAt)
		const shorten =
			voice.input.channel === 10
				? 0
				: (Math.min(delay, duration * 0.15) * Number(this.options.articulation)) / 100
		this.schedule(this.now + delay - shorten, release, voice, route)
		return []
	}

	protected other(command: IAudioCommand) {
		if (command.type === CONTROL_CHANGE && (command.number === 1 || command.number === 121)) {
			const route = routeKey(command)
			this.modulation.delete(route)
			this.manualWheel.add(route)
		}
		return [command]
	}
	private endVibrato(route: string) {
		const wheel = this.modulation.get(route)
		this.modulation.delete(route)
		return wheel ? [copyCommand(wheel, { value: 0, startAt: this.now })] : []
	}
	protected stopControllers() {
		return [...this.modulation.keys()].flatMap((route) => this.endVibrato(route))
	}
	protected clearRoute(route: string) {
		for (const voice of this.delays.keys()) {
			if (routeKey(voice.input) === route) {
				this.delays.delete(voice)
			}
		}
		this.manualWheel.delete(route)
		return this.endVibrato(route)
	}
	protected clearState() {
		this.delays.clear()
		this.manualWheel.clear()
		this.modulation.clear()
	}
	stop(now: number) {
		this.now = now
		const result = this.releaseAll(now)
		this.reset()
		return result
	}
}
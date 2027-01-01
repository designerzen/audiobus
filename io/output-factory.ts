import { OUTPUT_DEFINITIONS, type OutputDefinition } from "./output-definitions.ts"
import { getAudioDestination } from "./audio-destination"
import type { DeviceClassification, DeviceAttribution } from "./device-classification.ts"
import { defineDevice } from "./device-definition"
import { requiring, type DeviceRequirementId } from "./device-requirements"
import { EFFECT_REGISTRY } from "../effects/effect-registry"
import wam2Registry, { WAM2_INSTRUMENTS, wam2OutputId } from "../wam/registry"
/**
 * Factory for creating audio output instances
 * Handles instantiation of available output types
 */
import * as OUTPUT_TYPES from "./outputs/output-types.ts"
import type { IAudioOutput } from "./outputs/output-interface.ts"

export interface OutputFactory extends DeviceClassification {
	id: string
	name: string
	description: string
	title?: string
	category?: string
	attribution?: DeviceAttribution
	isAvailable: () => boolean
	/** Browser or host features it needs; pickers name the missing ones */
	requires?: readonly DeviceRequirementId[]
	create: (options?: Record<string, any>) => IAudioOutput | Promise<IAudioOutput>
}

/**
 * Lazy load output module by type
 * @param type Output type identifier
 * @returns Module wrapper with default export
 */
const loadSupportingLibrary = async (type: string) => {
	// Create and return instance based on type
	switch (type) {
		case OUTPUT_TYPES.PROTOCOL:
			return await import("./outputs/output-protocol")
		case OUTPUT_TYPES.CHROMATIC_SAMPLER:
			return await import("./outputs/output-chromatic-sampler")
		case OUTPUT_TYPES.ROMPLER:
			return await import("./outputs/rompler/output-rompler")
		case OUTPUT_TYPES.SYNTH_303:
			return await import("./outputs/output-303")
		case OUTPUT_TYPES.TR808:
			return await import("./outputs/output-808.ts")
		case OUTPUT_TYPES.DRUM_KIT:
			return await import("./outputs/output-drum-kit.ts")
		case OUTPUT_TYPES.SION:
			return await import("./outputs/output-sion.ts")
		case OUTPUT_TYPES.NOTE_MONITOR:
			return await import("./outputs/output-note-monitor")
		case OUTPUT_TYPES.SONG_TREE:
			return await import("./outputs/output-song-tree")
		case OUTPUT_TYPES.SAMPLE_PLAYER:
			return await import("./outputs/output-sample-player")
		case OUTPUT_TYPES.LOOP_PLAYER:
			return await import("./outputs/output-loop-player")
		case OUTPUT_TYPES.TIMELINE:
			return await import("./outputs/output-timeline")
		case OUTPUT_TYPES.LYRIA:
			return await import("./outputs/output-lyria")
		case OUTPUT_TYPES.HARMONY_SAMPLER:
			return await import("./outputs/output-harmony-sampler")
		case OUTPUT_TYPES.FRETBOARD_GUIDE:
			return await import("./outputs/output-fretboard-guide")
		case OUTPUT_TYPES.EVENT_RECORDER:
			return await import("./outputs/output-event-recorder")
		case OUTPUT_TYPES.OSC:
			return await import("./outputs/output-osc")
		case OUTPUT_TYPES.PERFORMANCE:
			return await import("./outputs/output-performance.ts")
		case OUTPUT_TYPES.RECORDER:
			return await import("./outputs/output-recorder.ts")
		case OUTPUT_TYPES.DRUM_ACCOMPANIMENT:
			return await import("./outputs/output-drum-accompaniment.ts")
		case OUTPUT_TYPES.AMENATOR:
			return await import("./outputs/output-amenator.ts")
		case OUTPUT_TYPES.CONSOLE:
			return await import("./outputs/output-console.ts")
		case OUTPUT_TYPES.DESCRIBE:
			return await import("./outputs/output-describe.ts")
		case OUTPUT_TYPES.NOTATION:
			return await import("./outputs/output-notation.ts")
		case OUTPUT_TYPES.SPECTRUM_ANALYSER:
			return await import("./outputs/output-spectrum-analyser.ts")
		case OUTPUT_TYPES.SPEECH_SYNTHESIS:
			return await import("./outputs/output-speech-synthesis.ts")
		case OUTPUT_TYPES.VIBRATOR:
			return await import("./outputs/output-vibrator.ts")
		case OUTPUT_TYPES.WAM2:
			return await import("./outputs/output-wam2.ts")
		case OUTPUT_TYPES.MOOG:
			return await import("./outputs/output-moog.ts")
		case OUTPUT_TYPES.FM:
			return await import("./outputs/output-fm.ts")
		case OUTPUT_TYPES.HORN:
			return await import("./outputs/output-horn.ts")
		case OUTPUT_TYPES.BELL_TREE:
			return await import("./outputs/output-bell-tree.ts")
		case OUTPUT_TYPES.MALLETS:
			return await import("./outputs/output-mallets.ts")
		case OUTPUT_TYPES.HAND_PERCUSSION:
			return await import("./outputs/output-hand-percussion.ts")
		case OUTPUT_TYPES.KALIMBA:
			return await import("./outputs/output-kalimba.ts")
		case OUTPUT_TYPES.VIBRAPHONE:
			return await import("./outputs/output-vibraphone.ts")
		case OUTPUT_TYPES.WORLD_STRINGS:
			return await import("./outputs/output-world-strings.ts")
		case OUTPUT_TYPES.ELECTRIC_PIANO:
			return await import("./outputs/output-electric-piano.ts")
		case OUTPUT_TYPES.HARP:
			return await import("./outputs/output-harp.ts")
		case OUTPUT_TYPES.PIANO:
			return await import("./outputs/output-piano.ts")
		case OUTPUT_TYPES.FLUTES:
			return await import("./outputs/output-flutes.ts")
		case OUTPUT_TYPES.REEDS:
			return await import("./outputs/output-reeds.ts")
		case OUTPUT_TYPES.VIOLIN:
			return await import("./outputs/output-violin.ts")
		case OUTPUT_TYPES.GUITAR:
			return await import("./outputs/output-guitar.ts")
		case OUTPUT_TYPES.ZETA:
			return await import("./outputs/output-zeta.ts")
		case OUTPUT_TYPES.MONOTRON:
			return await import("./outputs/output-monotron.ts")
		case OUTPUT_TYPES.PDE:
			return await import("./outputs/output-pde.ts")
		case OUTPUT_TYPES.EQUATIONS:
			return await import("./outputs/output-equations.ts")
		case OUTPUT_TYPES.WAVEGUIDE:
			return await import("./outputs/output-waveguide.ts")
		case OUTPUT_TYPES.MULTI_OSCILLATOR:
			return await import("./outputs/output-multi-oscillator.ts")
		case OUTPUT_TYPES.TB303:
			return await import("./outputs/output-tb303.ts")
		case OUTPUT_TYPES.WAM:
			return await import("./outputs/output-wam.ts")
		case OUTPUT_TYPES.YOSHIMI:
			return await import("./outputs/output-yoshimi.ts")
		case OUTPUT_TYPES.WEBMIDI:
			return await import("./outputs/output-webmidi-device.ts")
		case OUTPUT_TYPES.NATIVE_MIDI:
			return await import("./outputs/output-native-midi-device.ts")
		case OUTPUT_TYPES.BLE_MIDI:
			return await import("./outputs/output-ble-midi-device.ts")
		case OUTPUT_TYPES.MIDI2:
			return await import("./outputs/output-midi2-device.ts")
		case OUTPUT_TYPES.MIDI2_NATIVE:
			return await import("./outputs/output-midi2-native-device.ts")
		case OUTPUT_TYPES.SUPERSONIC:
			return await import("./outputs/output-supersonic.ts")
		case OUTPUT_TYPES.METRONOME:
			return await import("./outputs/output-metronome.ts")
		case OUTPUT_TYPES.AUDIO_CLICK:
			return await import("./outputs/output-audio-click.ts")
		case OUTPUT_TYPES.BUTTERCHURN:
			return await import("./outputs/output-butterchurn.ts")
		default:
			throw new Error(`Unknown output type: ${type}`)
	}
}

/**
 * Load and instantiate an output for a given type
 * Tracks loaded libraries for future optimization with lazy loading
 * @param type Output type identifier
 * @returns Constructor class for the requested output type
 * @throws Error if the output type is unknown
 */
const loadedLibraries = new Map<string, new (...args: any[]) => any>()
const loadSupportingLibraries = async (type: string): Promise<any> => {
	// Check if already loaded
	if (loadedLibraries.has(type)) {
		return loadedLibraries.get(type)
	}

	// Mark library as loaded
	const libWrapper = await loadSupportingLibrary(type)
	const lib = libWrapper.default
	loadedLibraries.set(type, lib)
	return lib
}

/**
 * Create an output instance for a given type
 * @param type Output type identifier
 * @param options Optional configuration for the output (must include audioContext where required)
 * @returns A new instance of the requested output type
 */
const createOutput = async (type: string, options?: Record<string, any>): Promise<IAudioOutput> => {
	const Class = await loadSupportingLibraries(type)

	// Handle special cases that need parameters
	if (type === OUTPUT_TYPES.SPECTRUM_ANALYSER) {
		if (!options?.mixer) {
			throw new Error("SPECTRUM_ANALYSER output requires mixer (GainNode) in options")
		}
		if (!options?.audioContext) {
			throw new Error("SPECTRUM_ANALYSER output requires audioContext in options")
		}
		return new Class(options.mixer, options.audioContext)
	} else if (type === OUTPUT_TYPES.BUTTERCHURN) {
		if (!options?.mixer) {
			throw new Error("BUTTERCHURN output requires mixer (GainNode) in options")
		}
		if (!options?.audioContext) {
			throw new Error("BUTTERCHURN output requires audioContext in options")
		}
		return new Class(options.mixer, options.audioContext)
	} else if (type === OUTPUT_TYPES.WAM2 || type === OUTPUT_TYPES.WAM) {
		if (!options?.audioContext) {
			throw new Error("WAM2 output requires audioContext in options")
		}
		const output = new Class(
			options.audioContext,
			options.pluginUrl,
			options.name,
			options.mixer
		)
		// Load in the background so a slow plugin never blocks adding or restoring devices.
		// A failure leaves the node disconnected, where Connect retries and reports it.
		output.connect().catch((error: unknown) => {
			console.warn(`Failed to connect ${output.name}:`, error)
		})
		return output
	} else if (type === OUTPUT_TYPES.MOOG || type === OUTPUT_TYPES.TB303) {
		if (!options?.audioContext) {
			throw new Error(`${type} output requires audioContext in options`)
		}
		const output = new Class(options.audioContext, options.mixer)
		// Load in the background, as WAM2 does: these have no Start button, so without this
		// they stay silent until something shows their panel.
		output.connect().catch((error: unknown) => {
			console.warn(`Failed to connect ${output.name}:`, error)
		})
		return output
	} else if (type === OUTPUT_TYPES.YOSHIMI) {
		if (!options?.audioContext) {
			throw new Error("YOSHIMI output requires audioContext in options")
		}
		const output = new Class(options.audioContext, options.name, options.mixer, options)
		try {
			await output.connect()
			return output
		} catch (error) {
			await output.destroy()
			throw error
		}
	} else if (type === OUTPUT_TYPES.SUPERSONIC) {
		const output = new Class(
			options?.audioContext ? getAudioDestination(options.audioContext) : undefined
		)
		output.connect()
		return output
	} else if (type === OUTPUT_TYPES.SPEECH_SYNTHESIS) {
		return new Class(options, options?.audioContext)
	} else if (type === OUTPUT_TYPES.METRONOME || type === OUTPUT_TYPES.AUDIO_CLICK) {
		if (!options?.audioContext) {
			throw new Error(`${type} output requires audioContext in options`)
		}
		return new Class(options.audioContext)
	}

	return new Class(type === OUTPUT_TYPES.WEBMIDI ? { autoConnect: true, ...options } : options)
}

/**
 * Available output factories
 * Add new outputs here as they become available
 * Uses lazy loading for better performance
 */
export const OUTPUT_FACTORIES: OutputFactory[] = [
	...EFFECT_REGISTRY.map((effect) => ({
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.effectOutputId(effect.id)],
		...requiring("webAudio"),
		create: (options?: Record<string, any>) => {
			if (!options?.audioContext) {
				throw new Error(`${effect.name} requires audioContext in options`)
			}
			return effect.create(options.audioContext, options)
		}
	})),
	{
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.CHROMATIC_SAMPLER],
		...requiring("audioWorklet"),
		create: (options) => createOutput(OUTPUT_TYPES.CHROMATIC_SAMPLER, options)
	},
	{
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.ROMPLER],
		...requiring("audioWorklet"),
		create: (options) => createOutput(OUTPUT_TYPES.ROMPLER, options)
	},
	{
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.SYNTH_303],
		...requiring("audioWorklet"),
		create: (options) => createOutput(OUTPUT_TYPES.SYNTH_303, options)
	},
	{
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.TR808],
		...requiring("audioWorklet"),
		create: (options) => createOutput(OUTPUT_TYPES.TR808, options)
	},
	{
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.DRUM_KIT],
		...requiring("webAudio"),
		create: (options) => createOutput(OUTPUT_TYPES.DRUM_KIT, options)
	},
	{
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.SION],
		...requiring("audioWorklet"),
		create: (options) => createOutput(OUTPUT_TYPES.SION, options)
	},
	...[
		OUTPUT_TYPES.NOTE_MONITOR,
		OUTPUT_TYPES.SONG_TREE,
		OUTPUT_TYPES.EVENT_RECORDER,
		OUTPUT_TYPES.FRETBOARD_GUIDE
	].map((id) => ({
		...OUTPUT_DEFINITIONS[id],
		...requiring(),
		create: (options?: Record<string, any>) => createOutput(id, options)
	})),
	{
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.SAMPLE_PLAYER],
		...requiring("webAudio"),
		create: (options) => createOutput(OUTPUT_TYPES.SAMPLE_PLAYER, options)
	},
	{
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.LYRIA],
		...requiring("webAudio"),
		create: (options) => createOutput(OUTPUT_TYPES.LYRIA, options)
	},
	{
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.LOOP_PLAYER],
		...requiring("webAudio"),
		create: (options) => createOutput(OUTPUT_TYPES.LOOP_PLAYER, options)
	},
	{
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.TIMELINE],
		...requiring("webAudio"),
		create: (options) => createOutput(OUTPUT_TYPES.TIMELINE, options)
	},
	{
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.HARMONY_SAMPLER],
		...requiring("webAudio"),
		create: (options) => createOutput(OUTPUT_TYPES.HARMONY_SAMPLER, options)
	},
	{
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.OSC],
		...requiring("webSocket"),
		create: (options) => createOutput(OUTPUT_TYPES.OSC, options)
	},
	{
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.PROTOCOL],
		...requiring("page"),
		create: (options) => createOutput(OUTPUT_TYPES.PROTOCOL, options)
	},
	{
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.PERFORMANCE],
		...requiring("animationFrames"),
		create: (options) => createOutput(OUTPUT_TYPES.PERFORMANCE, options)
	},
	{
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.RECORDER],
		...requiring("webAudio"),
		create: (options) => createOutput(OUTPUT_TYPES.RECORDER, options)
	},
	{
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.TB303],
		...requiring("audioWorklet"),
		create: (options) => createOutput(OUTPUT_TYPES.TB303, options)
	},
	{
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.DRUM_ACCOMPANIMENT],
		...requiring("webAudio"),
		create: (options) => createOutput(OUTPUT_TYPES.DRUM_ACCOMPANIMENT, options)
	},
	{
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.AMENATOR],
		...requiring("audioWorklet"),
		create: (options) => createOutput(OUTPUT_TYPES.AMENATOR, options)
	},
	{
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.MOOG],
		...requiring("audioWorklet"),
		create: (options) => createOutput(OUTPUT_TYPES.MOOG, options)
	},
	{
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.FM],
		...requiring("audioWorklet"),
		create: (options) => createOutput(OUTPUT_TYPES.FM, options)
	},
	{
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.MALLETS],
		...requiring("audioWorklet", "webAssembly"),
		create: (options) => createOutput(OUTPUT_TYPES.MALLETS, options)
	},
	{
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.BELL_TREE],
		...requiring("audioWorklet", "webAssembly"),
		create: (options) => createOutput(OUTPUT_TYPES.BELL_TREE, options)
	},
	...[
		OUTPUT_TYPES.HAND_PERCUSSION,
		OUTPUT_TYPES.KALIMBA,
		OUTPUT_TYPES.VIBRAPHONE,
		OUTPUT_TYPES.WORLD_STRINGS,
		OUTPUT_TYPES.ELECTRIC_PIANO,
		OUTPUT_TYPES.HARP,
		OUTPUT_TYPES.PIANO,
		OUTPUT_TYPES.FLUTES,
		OUTPUT_TYPES.REEDS
	].map((id) => ({
		...OUTPUT_DEFINITIONS[id],
		...requiring("audioWorklet", "webAssembly"),
		create: (options?: Record<string, any>) => createOutput(id, options)
	})),
	{
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.HORN],
		...requiring("audioWorklet"),
		create: (options) => createOutput(OUTPUT_TYPES.HORN, options)
	},
	{
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.VIOLIN],
		...requiring("audioWorklet"),
		create: (options) => createOutput(OUTPUT_TYPES.VIOLIN, options)
	},
	{
		...OUTPUT_DEFINITIONS[OUTPUT_TYPES.GUITAR],
		...requiring("audioWorklet"),
		create: (options) => createOutput(OUTPUT_TYPES.GUITAR, options)
	},
	...[
		OUTPUT_TYPES.ZETA,
		OUTPUT_TYPES.MONOTRON,
		OUTPUT_TYPES.PDE,
		OUTPUT_TYPES.EQUATIONS,
		OUTPUT_TYPES.WAVEGUIDE,
		OUTPUT_TYPES.MULTI_OSCILLATOR
	].map((id) => ({
		...OUTPUT_DEFINITIONS[id],
		...requiring("webAudio"),
		create: (options?: Record<string, any>) => createOutput(id, options)
	})),
	...Object.values(OUTPUT_DEFINITIONS)
		.filter((definition) => definition.id.startsWith(OUTPUT_TYPES.WEBCLAP_PREFIX))
		.map((definition) => ({
			...definition,
			...requiring("audioWorklet", "webAssembly"),
			create: async (options?: Record<string, any>) => {
				if (!options?.audioContext) {
					throw new Error("WebCLAP requires audioContext in options")
				}
				const { default: Instrument } = await import("../instruments/clap/clap-instrument")
				const output = new Instrument(
					options.audioContext,
					options.defaultPatchId ??
						definition.id.slice(OUTPUT_TYPES.WEBCLAP_PREFIX.length),
					{ ...options, routeAudio: true }
				)
				try {
					await output.connect()
					return output
				} catch (error) {
					await output.disconnect()
					output.output.disconnect()
					throw error
				}
			}
		})),
	...WAM2_INSTRUMENTS.map((plugin) => ({
		...OUTPUT_DEFINITIONS[wam2OutputId(plugin)],
		...requiring("audioWorklet"),
		create: (options?: Record<string, any>) =>
			createOutput(OUTPUT_TYPES.WAM2, {
				...options,
				pluginUrl: options?.pluginUrl ?? wam2Registry.getPluginUrl(plugin),
				name: plugin.name
			})
	})),
	{
		id: OUTPUT_TYPES.DESCRIBE,
		type: OUTPUT_DEFINITIONS[OUTPUT_TYPES.DESCRIBE].type,
		subtype: OUTPUT_DEFINITIONS[OUTPUT_TYPES.DESCRIBE].subtype,
		name: "Describe",
		description: "Describes notes, chords, extensions and inversions in musical language",
		...requiring(),
		create: (options) => createOutput(OUTPUT_TYPES.DESCRIBE, options)
	},
	{
		id: OUTPUT_TYPES.CONSOLE,
		type: OUTPUT_DEFINITIONS[OUTPUT_TYPES.CONSOLE].type,
		subtype: OUTPUT_DEFINITIONS[OUTPUT_TYPES.CONSOLE].subtype,
		name: "Console",
		description: "Logs MIDI events to browser console (dev mode only)",
		...requiring("development"),
		create: (options) => createOutput(OUTPUT_TYPES.CONSOLE, options)
	},
	{
		id: OUTPUT_TYPES.NOTATION,
		type: OUTPUT_DEFINITIONS[OUTPUT_TYPES.NOTATION].type,
		subtype: OUTPUT_DEFINITIONS[OUTPUT_TYPES.NOTATION].subtype,
		name: "Notation",
		description: "Displays notes on a musical staff",
		...requiring(),
		create: (options) => createOutput(OUTPUT_TYPES.NOTATION, options)
	},
	{
		id: OUTPUT_TYPES.SPECTRUM_ANALYSER,
		type: OUTPUT_DEFINITIONS[OUTPUT_TYPES.SPECTRUM_ANALYSER].type,
		subtype: OUTPUT_DEFINITIONS[OUTPUT_TYPES.SPECTRUM_ANALYSER].subtype,
		name: "Spectrum Analyser",
		description: "Visualizes audio spectrum using FFT analysis with realtime waveform display",
		...requiring(),
		create: (options) => createOutput(OUTPUT_TYPES.SPECTRUM_ANALYSER, options)
	},
	{
		id: OUTPUT_TYPES.SPEECH_SYNTHESIS,
		type: OUTPUT_DEFINITIONS[OUTPUT_TYPES.SPEECH_SYNTHESIS].type,
		subtype: OUTPUT_DEFINITIONS[OUTPUT_TYPES.SPEECH_SYNTHESIS].subtype,
		name: "Speech Synthesis",
		description: "Reads note names with Kokoro, with system voices as a fallback",
		...requiring("speech"),
		create: (options) => createOutput(OUTPUT_TYPES.SPEECH_SYNTHESIS, options)
	},
	{
		id: OUTPUT_TYPES.VIBRATOR,
		type: OUTPUT_DEFINITIONS[OUTPUT_TYPES.VIBRATOR].type,
		subtype: OUTPUT_DEFINITIONS[OUTPUT_TYPES.VIBRATOR].subtype,
		name: "Vibrator",
		description: "Triggers device vibration when a note within a range is played",
		...requiring("vibration"),
		create: (options) => createOutput(OUTPUT_TYPES.VIBRATOR, options)
	},
	{
		id: OUTPUT_TYPES.WEBMIDI,
		type: OUTPUT_DEFINITIONS[OUTPUT_TYPES.WEBMIDI].type,
		subtype: OUTPUT_DEFINITIONS[OUTPUT_TYPES.WEBMIDI].subtype,
		name: "WebMIDI Device",
		description: "Sends MIDI messages to a connected WebMIDI device",
		...requiring("webMidi"),
		create: (options) => createOutput(OUTPUT_TYPES.WEBMIDI, options)
	},
	{
		id: OUTPUT_TYPES.NATIVE_MIDI,
		type: OUTPUT_DEFINITIONS[OUTPUT_TYPES.NATIVE_MIDI].type,
		subtype: OUTPUT_DEFINITIONS[OUTPUT_TYPES.NATIVE_MIDI].subtype,
		name: "Native MIDI Device",
		description:
			"Sends MIDI messages to a connected native OS MIDI device (Windows/macOS/Linux)",
		...requiring("nativeMidiAddon"),
		create: (options) => createOutput(OUTPUT_TYPES.NATIVE_MIDI, options)
	},
	{
		id: OUTPUT_TYPES.BLE_MIDI,
		type: OUTPUT_DEFINITIONS[OUTPUT_TYPES.BLE_MIDI].type,
		subtype: OUTPUT_DEFINITIONS[OUTPUT_TYPES.BLE_MIDI].subtype,
		name: "BLE MIDI",
		description: "BLE MIDI",
		...requiring("bluetooth"),
		create: (options) => createOutput(OUTPUT_TYPES.BLE_MIDI, options)
	},
	{
		id: OUTPUT_TYPES.MIDI2,
		type: OUTPUT_DEFINITIONS[OUTPUT_TYPES.MIDI2].type,
		subtype: OUTPUT_DEFINITIONS[OUTPUT_TYPES.MIDI2].subtype,
		name: "MIDI 2.0",
		description: "MIDI 2.0 device output",
		...requiring("webMidi"),
		create: (options) => createOutput(OUTPUT_TYPES.MIDI2, options)
	},
	{
		id: OUTPUT_TYPES.MIDI2_NATIVE,
		type: OUTPUT_DEFINITIONS[OUTPUT_TYPES.MIDI2_NATIVE].type,
		subtype: OUTPUT_DEFINITIONS[OUTPUT_TYPES.MIDI2_NATIVE].subtype,
		name: "MIDI 2.0 Native",
		description:
			"MIDI 2.0 output with per-note controllers via native OS MIDI (16-bit resolution, Windows/macOS/Linux)",
		...requiring("desktopMidi"),
		create: (options) => createOutput(OUTPUT_TYPES.MIDI2_NATIVE, options)
	},
	{
		id: OUTPUT_TYPES.SUPERSONIC,
		type: OUTPUT_DEFINITIONS[OUTPUT_TYPES.SUPERSONIC].type,
		subtype: OUTPUT_DEFINITIONS[OUTPUT_TYPES.SUPERSONIC].subtype,
		name: "Supersonic",
		description: "SuperCollider-based sound synthesis engine",
		...requiring("audioWorklet"),
		create: (options) => createOutput(OUTPUT_TYPES.SUPERSONIC, options)
	},
	{
		id: OUTPUT_TYPES.WAM2,
		type: OUTPUT_DEFINITIONS[OUTPUT_TYPES.WAM2].type,
		subtype: OUTPUT_DEFINITIONS[OUTPUT_TYPES.WAM2].subtype,
		name: "WAM2",
		description: "Manages the WAM2 Audio Engine",
		...requiring("audioWorklet"),
		create: (options) => createOutput(OUTPUT_TYPES.WAM2, options)
	},
	{
		id: OUTPUT_TYPES.WAM,
		type: OUTPUT_DEFINITIONS[OUTPUT_TYPES.WAM].type,
		subtype: OUTPUT_DEFINITIONS[OUTPUT_TYPES.WAM].subtype,
		name: "WAM",
		description: OUTPUT_DEFINITIONS[OUTPUT_TYPES.WAM].description,
		...requiring("audioWorklet"),
		create: (options) => createOutput(OUTPUT_TYPES.WAM, options)
	},
	{
		id: OUTPUT_TYPES.YOSHIMI,
		type: OUTPUT_DEFINITIONS[OUTPUT_TYPES.YOSHIMI].type,
		subtype: OUTPUT_DEFINITIONS[OUTPUT_TYPES.YOSHIMI].subtype,
		name: "Yoshimi",
		description: "Free and open source high quality software synthesizer with 700+ presets",
		...requiring("audioWorklet"),
		create: (options) => createOutput(OUTPUT_TYPES.YOSHIMI, options)
	},
	{
		id: OUTPUT_TYPES.METRONOME,
		type: OUTPUT_DEFINITIONS[OUTPUT_TYPES.METRONOME].type,
		subtype: OUTPUT_DEFINITIONS[OUTPUT_TYPES.METRONOME].subtype,
		name: "Metronome",
		description: "Produces audible clicks in response to MIDI clock signals",
		...requiring("webAudio"),
		create: (options) => createOutput(OUTPUT_TYPES.METRONOME, options)
	},
	{
		id: OUTPUT_TYPES.AUDIO_CLICK,
		type: OUTPUT_DEFINITIONS[OUTPUT_TYPES.AUDIO_CLICK].type,
		subtype: OUTPUT_DEFINITIONS[OUTPUT_TYPES.AUDIO_CLICK].subtype,
		name: "Audio Click",
		description: "Plays audio click sounds from a selected asset library on every bar",
		...requiring("webAudio"),
		create: (options) => createOutput(OUTPUT_TYPES.AUDIO_CLICK, options)
	},
	{
		id: OUTPUT_TYPES.BUTTERCHURN,
		type: OUTPUT_DEFINITIONS[OUTPUT_TYPES.BUTTERCHURN].type,
		subtype: OUTPUT_DEFINITIONS[OUTPUT_TYPES.BUTTERCHURN].subtype,
		name: "Butterchurn",
		description: "WebGL music visualizer with animated psychedelic patterns synced to audio",
		...requiring("webgl2", "webAudio"),
		create: (options) => createOutput(OUTPUT_TYPES.BUTTERCHURN, options)
	}
]

/** An output supplied by another package, added with registerOutput(). */
export interface OutputRegistration {
	definition: OutputDefinition
	isAvailable?: () => boolean
	requires?: readonly DeviceRequirementId[]
	create: (options: {
		audioContext?: AudioContext
		destination?: AudioNode
		mixer?: GainNode
		[option: string]: any
	}) => IAudioOutput | Promise<IAudioOutput>
}

const registeredOutputs = new Set<string>()

/**
 * Add an output from another package, so audiobus does not depend on it.
 * Registering an id again replaces the earlier registration.
 */
export function registerOutput({
	definition,
	isAvailable,
	requires = [],
	create
}: OutputRegistration) {
	OUTPUT_DEFINITIONS[definition.id] = { ...definition }
	const factory: OutputFactory = {
		id: definition.id,
		type: definition.type,
		subtype: definition.subtype,
		name: definition.name,
		description: definition.description,
		category: definition.category,
		attribution: definition.attribution,
		requires,
		isAvailable: isAvailable ?? requiring(...requires).isAvailable,
		create: (options = {}) =>
			create({
				...options,
				destination:
					options.destination ??
					(options.audioContext ? getAudioDestination(options.audioContext) : undefined)
			})
	}
	const index = OUTPUT_FACTORIES.findIndex((f) => f.id === definition.id)
	if (index === -1) {
		OUTPUT_FACTORIES.push(factory)
	} else {
		OUTPUT_FACTORIES[index] = factory
	}
	registeredOutputs.add(definition.id)
}

export function isRegisteredOutput(id: string): boolean {
	return registeredOutputs.has(id)
}

/**
 * Get all available output factories
 */
export function getAvailableOutputFactories(): OutputFactory[] {
	return OUTPUT_FACTORIES.filter((factory) => factory.isAvailable())
}

/**
 * Create an output instance by factory ID
 */
export async function createOutputById(
	id: string,
	options?: Record<string, any>
): Promise<IAudioOutput> {
	const factory = OUTPUT_FACTORIES.find((f) => f.id === id)
	if (!factory) {
		throw new Error(`Output factory not found: ${id}`)
	}
	const isAvailable = factory.isAvailable()
	if (!isAvailable) {
		throw new Error(`Output is not available: ${factory.name}`)
	}
	return defineDevice(await factory.create(options), { factory: "output", type: id, options })
}
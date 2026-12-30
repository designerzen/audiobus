import { PAJUPILLI_LICENSE_URL } from "audiobus-output-pajupilli/license-url"
import type { DeviceClassification, DeviceAttribution } from "./device-classification.ts"
/**
 * Output Definitions
 *
 * Central registry of output device metadata including:
 * - Display names and descriptions
 * - Icon paths for visual representation
 * - Categories and classifications
 *
 * This provides a single source of truth for output UI presentation
 */

import * as OUTPUT_TYPES from "./outputs/output-types.ts"
import { CLAP_PATCHES } from "../instruments/clap/clap-catalog"
import { WAM2_INSTRUMENTS, wam2OutputId } from "../wam/registry"
import { OUTPUT_PREVIEWS } from "./output-previews"
import { hasDeviceDefinition, deviceDefinition, setDeviceOption } from "./device-definition"
import { EFFECT_REGISTRY } from "../effects/effect-registry"
import { IMPULSE_RESPONSE } from "../effects/effect-definitions"
import type { EffectDefinition } from "../effects/effect-interface"

export interface OutputDefinition extends DeviceClassification {
	id: string
	name: string
	description: string
	icon: string
	preview?: string
	category: string
	title?: string
	attribution?: DeviceAttribution
	/**
	 * Where a visualiser opens: "tab" for heavy ones (continuous WebGL or full-frame render loops)
	 * that would slow a graph node; otherwise "graph". Each device can override it.
	 */
	defaultDisplay?: "tab" | "graph"
}

const effectDefinition = (effect: EffectDefinition): OutputDefinition => ({
	id: OUTPUT_TYPES.effectOutputId(effect.id),
	name: effect.name,
	description: effect.description,
	type: "audio",
	subtype: "effect",
	category: "Effects",
	icon: "/icons/device-spectrum.svg"
})

export const OUTPUT_DEFINITIONS: Record<string, OutputDefinition> = {
	[OUTPUT_TYPES.PROTOCOL]: {
		id: OUTPUT_TYPES.PROTOCOL,
		name: "audioBus Protocol",
		description: "Send MIDI and application commands to a paired music application",
		type: "midi",
		subtype: "device",
		category: "Device",
		icon: "/icons/device-midi.svg"
	},
	[OUTPUT_TYPES.IMPULSE_RESPONSE]: effectDefinition(IMPULSE_RESPONSE),
	...Object.fromEntries(
		EFFECT_REGISTRY.map((effect) => [
			OUTPUT_TYPES.effectOutputId(effect.id),
			effectDefinition(effect)
		])
	),
	[OUTPUT_TYPES.CHROMATIC_SAMPLER]: {
		id: OUTPUT_TYPES.CHROMATIC_SAMPLER,
		name: "ChromaticSampler",
		description:
			"Four sample layers per key with trim, looping, ADSR, filters and velocity crossfades",
		type: "engine",
		subtype: "instrument",
		category: "Audio",
		icon: "/icons/output-recorder.svg"
	},
	[OUTPUT_TYPES.ROMPLER]: {
		id: OUTPUT_TYPES.ROMPLER,
		name: "Rompler",
		description: "General MIDI soundfont instruments that stream in as you play",
		type: "engine",
		subtype: "instrument",
		category: "Audio",
		icon: "/icons/device-instrument.svg"
	},
	[OUTPUT_TYPES.SONG_TREE]: {
		id: OUTPUT_TYPES.SONG_TREE,
		name: "Song Tree",
		description: "Grow a living tree from notes, chords, velocity and the transport beat",
		type: "visual",
		subtype: "visualiser",
		defaultDisplay: "tab",
		category: "Visual",
		icon: "/icons/output-song-tree.svg"
	},
	[OUTPUT_TYPES.HARMONY_SAMPLER]: {
		id: OUTPUT_TYPES.HARMONY_SAMPLER,
		name: "Harmony Sampler",
		description:
			"Samples and loops that follow shared harmony, eight granular emitters and a sample timeline",
		type: "engine",
		subtype: "instrument",
		category: "Audio",
		icon: "/icons/output-recorder.svg"
	},
	[OUTPUT_TYPES.SYNTH_303]: {
		id: OUTPUT_TYPES.SYNTH_303,
		name: "303",
		description:
			"Original AudioBus wavetable bass synthesis with slide, accent, foldback distortion and delay",
		type: "engine",
		subtype: "instrument",
		category: "Synthesis",
		icon: "/icons/output-tb303.svg",
		attribution: {
			author: "Emil Loer; AudioBus port by designerzen",
			sourceUrl:
				"https://github.com/designerzen/audiobus/blob/ts2wp2es6pug/source/code/typescript/audiobus/instruments/TB303/TB303.ts",
			license: "GPL-3.0-or-later",
			licenseUrls: ["https://www.gnu.org/licenses/gpl-3.0.html"]
		}
	},
	[OUTPUT_TYPES.DRUM_KIT]: {
		id: OUTPUT_TYPES.DRUM_KIT,
		name: "Drum Kit",
		description:
			"Play synthesized drums, hi-hats, toms, cowbells and congas from MIDI notes or touch pads; no samples required",
		type: "engine",
		subtype: "instrument",
		category: "Synthesis",
		icon: "/icons/device-drums.svg"
	},
	[OUTPUT_TYPES.TR808]: {
		id: OUTPUT_TYPES.TR808,
		name: "TR-808",
		description:
			"Physically-informed Roland TR-808 analog drum synthesizer with bridged-T resonators, 6-oscillator Schmitt metallic bank, swing-type VCAs and 16-step sequencer",
		type: "engine",
		subtype: "instrument",
		category: "Synthesis",
		icon: "/icons/device-drums.svg"
	},
	[OUTPUT_TYPES.SION]: {
		id: OUTPUT_TYPES.SION,
		name: "SiON",
		description: "Polyphonic SiON synthesizer with FM, chip and acoustic instrument presets",
		type: "engine",
		subtype: "instrument",
		category: "Synthesis",
		icon: "/icons/device-piano.svg"
	},
	[OUTPUT_TYPES.NOTE_MONITOR]: {
		id: OUTPUT_TYPES.NOTE_MONITOR,
		name: "Piano Roll / Note Monitor",
		description: "View transformed pitches, channels, velocities and note durations",
		type: "visual",
		subtype: "visualiser",
		category: "Visual",
		icon: "/icons/device-piano.svg"
	},
	[OUTPUT_TYPES.SAMPLE_PLAYER]: {
		id: OUTPUT_TYPES.SAMPLE_PLAYER,
		name: "Sample Player",
		description:
			"Load your own audio sample and play it across the keyboard; samples persist with the workspace",
		type: "engine",
		subtype: "instrument",
		category: "Audio",
		icon: "/icons/output-recorder.svg"
	},
	[OUTPUT_TYPES.LYRIA]: {
		id: OUTPUT_TYPES.LYRIA,
		name: "Lyria Backing Track",
		description:
			"Generate music with Google Lyria using your Gemini API key, or load a backing track to play with the transport",
		type: "engine",
		subtype: "instrument",
		category: "Audio",
		icon: "/icons/output-recorder.svg"
	},
	[OUTPUT_TYPES.LOOP_PLAYER]: {
		id: OUTPUT_TYPES.LOOP_PLAYER,
		name: "Loop Player",
		description:
			"Load audio loops that follow the transport tempo with granular, slice or varispeed playback",
		type: "engine",
		subtype: "instrument",
		category: "Audio",
		icon: "/icons/output-recorder.svg"
	},
	[OUTPUT_TYPES.TIMELINE]: {
		id: OUTPUT_TYPES.TIMELINE,
		name: "Timeline",
		description:
			"Play ACID and REAPER projects and DJ mixes as audio clips on a timeline, in time with the transport",
		type: "engine",
		subtype: "instrument",
		category: "Audio",
		icon: "/icons/output-recorder.svg"
	},
	[OUTPUT_TYPES.EVENT_RECORDER]: {
		id: OUTPUT_TYPES.EVENT_RECORDER,
		name: "Event Recorder / Looper",
		description: "Record this chain’s musical commands and download a replayable event loop",
		type: "midi",
		subtype: "device",
		category: "Recording",
		icon: "/icons/output-recorder.svg"
	},
	[OUTPUT_TYPES.OSC]: {
		id: OUTPUT_TYPES.OSC,
		name: "OSC Bridge",
		description: "Send notes and controllers to a binary OSC WebSocket bridge",
		type: "midi",
		subtype: "device",
		category: "Network",
		icon: "/icons/output-webmidi.svg"
	},
	[OUTPUT_TYPES.PERFORMANCE]: {
		id: OUTPUT_TYPES.PERFORMANCE,
		type: "visual",
		subtype: "visualiser",
		name: "Performance",
		description:
			"Monitor IOChain event load, processing delays, FPS, main-thread pressure and Netronome timing with lag markers.",
		icon: "/icons/output-performance.svg",
		category: "Monitoring"
	},
	[OUTPUT_TYPES.RECORDER]: {
		id: OUTPUT_TYPES.RECORDER,
		type: "audio",
		subtype: "utility",
		name: "Recorder",
		description:
			"Record the app’s master audio, review the last take and export WAV. All Recorder outputs share the recording session.",
		icon: "/icons/output-recorder.svg",
		category: "Audio"
	},
	[OUTPUT_TYPES.TB303]: {
		id: OUTPUT_TYPES.TB303,
		type: "engine",
		subtype: "instrument",
		name: "TB-303",
		description: "Monophonic acid bass with a nonlinear diode ladder, pitch slide and accents",
		icon: "/icons/output-tb303.svg",
		category: "Synthesis"
	},
	[OUTPUT_TYPES.DRUM_ACCOMPANIMENT]: {
		id: OUTPUT_TYPES.DRUM_ACCOMPANIMENT,
		type: "engine",
		subtype: "instrument",
		name: "Drum Accompaniment",
		description:
			"Plays a steady break on the global clock with note activity variations, tuning and compression",
		icon: "/icons/device-drums.svg",
		category: "Synthesis"
	},
	[OUTPUT_TYPES.AMENATOR]: {
		id: OUTPUT_TYPES.AMENATOR,
		type: "engine",
		subtype: "instrument",
		name: "Amenator",
		description:
			"Adds the Amen break in time with your track, with Amiga-style chops, timestretch, stabs and scratches",
		icon: "/icons/output-amenator.svg",
		category: "Synthesis"
	},
	[OUTPUT_TYPES.MOOG]: {
		id: OUTPUT_TYPES.MOOG,
		type: "engine",
		subtype: "instrument",
		name: "Moog",
		description: "Photosynth MoogFF ladder synthesizer with MIDI and WAM2 controls",
		icon: "/icons/output-wam2.svg",
		category: "Synthesis"
	},
	[OUTPUT_TYPES.ZETA]: {
		id: OUTPUT_TYPES.ZETA,
		name: "Zeta",
		description:
			"Play zeta-zero logarithmic integrals, cumulative sums and the cycle approximation",
		type: "engine",
		subtype: "instrument",
		category: "Synthesis",
		icon: "/icons/device-instrument.svg"
	},
	[OUTPUT_TYPES.FM]: {
		id: OUTPUT_TYPES.FM,
		type: "engine",
		subtype: "instrument",
		name: "FM",
		description:
			"DX7-style 6-operator FM synthesizer with 128 General MIDI patches, 13 DX7 banks and .syx import",
		icon: "/icons/device-instrument.svg",
		category: "Synthesis"
	},
	[OUTPUT_TYPES.MALLETS]: {
		id: OUTPUT_TYPES.MALLETS,
		type: "engine",
		subtype: "instrument",
		name: "Mallets",
		description:
			"Physically modelled marimba, xylophone, glockenspiel, celesta, music box and tubular bells",
		icon: "/icons/output-mallets.svg",
		category: "Synthesis",
		attribution: {
			author: "Jyrki Alakuijala (Pajupilli)",
			sourceUrl:
				"https://github.com/jyrkialakuijala/pajupilli/blob/ea2f583d0d626fbbc1d06d41df80923f7604b8e5/src/bars.cc",
			license: "Apache-2.0",
			licenseUrls: [PAJUPILLI_LICENSE_URL]
		}
	},
	[OUTPUT_TYPES.BELL_TREE]: {
		id: OUTPUT_TYPES.BELL_TREE,
		type: "engine",
		subtype: "instrument",
		name: "Bell Tree",
		description: "Sweep or strike sixteen physically modelled brass bells",
		icon: "/icons/output-bell-tree.svg",
		category: "Synthesis",
		attribution: {
			author: "Jyrki Alakuijala (Pajupilli)",
			sourceUrl:
				"https://github.com/jyrkialakuijala/pajupilli/blob/ea2f583d0d626fbbc1d06d41df80923f7604b8e5/src/belltree.cc",
			license: "Apache-2.0",
			licenseUrls: [PAJUPILLI_LICENSE_URL]
		}
	},
	[OUTPUT_TYPES.HAND_PERCUSSION]: {
		id: OUTPUT_TYPES.HAND_PERCUSSION,
		type: "engine",
		subtype: "instrument",
		name: "Hand Percussion",
		description: "Physically modelled triangles, cowbell, claves and wood blocks",
		icon: "/icons/output-hand-percussion.svg",
		category: "Synthesis",
		attribution: {
			author: "Jyrki Alakuijala (Pajupilli)",
			sourceUrl:
				"https://github.com/jyrkialakuijala/pajupilli/blob/be6dd19e1d16a1e3fd7cdb31730413336456cc4e/src/metalperc.cc",
			license: "Apache-2.0",
			licenseUrls: [PAJUPILLI_LICENSE_URL]
		}
	},
	[OUTPUT_TYPES.KALIMBA]: {
		id: OUTPUT_TYPES.KALIMBA,
		type: "engine",
		subtype: "instrument",
		name: "Kalimba & Steel Pan",
		description: "Physically modelled kalimba, mbira, steel drums, agogô and tinkle bells",
		icon: "/icons/output-kalimba.svg",
		category: "Synthesis",
		attribution: {
			author: "Jyrki Alakuijala (Pajupilli)",
			sourceUrl:
				"https://github.com/jyrkialakuijala/pajupilli/blob/be6dd19e1d16a1e3fd7cdb31730413336456cc4e/src/modalinst.cc",
			license: "Apache-2.0",
			licenseUrls: [PAJUPILLI_LICENSE_URL]
		}
	},
	[OUTPUT_TYPES.VIBRAPHONE]: {
		id: OUTPUT_TYPES.VIBRAPHONE,
		type: "engine",
		subtype: "instrument",
		name: "Vibraphone",
		description:
			"Physically modelled aluminium-bar vibraphone with motor-driven butterfly fans and damper pedal",
		icon: "/icons/output-vibraphone.svg",
		category: "Synthesis",
		attribution: {
			author: "Jyrki Alakuijala (Pajupilli)",
			sourceUrl:
				"https://github.com/jyrkialakuijala/pajupilli/blob/be6dd19e1d16a1e3fd7cdb31730413336456cc4e/src/modalinst.cc",
			license: "Apache-2.0",
			licenseUrls: [PAJUPILLI_LICENSE_URL]
		}
	},
	[OUTPUT_TYPES.WORLD_STRINGS]: {
		id: OUTPUT_TYPES.WORLD_STRINGS,
		type: "engine",
		subtype: "instrument",
		name: "World Strings",
		description:
			"Physically modelled sitar, banjo, shamisen and koto with sympathetic resonance",
		icon: "/icons/output-world-strings.svg",
		category: "Synthesis",
		attribution: {
			author: "Jyrki Alakuijala (Pajupilli)",
			sourceUrl:
				"https://github.com/jyrkialakuijala/pajupilli/blob/be6dd19e1d16a1e3fd7cdb31730413336456cc4e/src/modalinst.cc",
			license: "Apache-2.0",
			licenseUrls: [PAJUPILLI_LICENSE_URL]
		}
	},
	[OUTPUT_TYPES.ELECTRIC_PIANO]: {
		id: OUTPUT_TYPES.ELECTRIC_PIANO,
		type: "engine",
		subtype: "instrument",
		name: "Electric Piano",
		description: "Physically modelled Rhodes tine piano, Wurlitzer reed piano and Clavinet",
		icon: "/icons/output-electric-piano.svg",
		category: "Synthesis",
		attribution: {
			author: "Jyrki Alakuijala (Pajupilli)",
			sourceUrl:
				"https://github.com/jyrkialakuijala/pajupilli/blob/be6dd19e1d16a1e3fd7cdb31730413336456cc4e/src/tinepiano.cc",
			license: "Apache-2.0",
			licenseUrls: [PAJUPILLI_LICENSE_URL]
		}
	},
	[OUTPUT_TYPES.HARP]: {
		id: OUTPUT_TYPES.HARP,
		type: "engine",
		subtype: "instrument",
		name: "Concert Harp",
		description:
			"Physically modelled 47-string concert harp with spruce soundboard and sympathetic resonance",
		icon: "/icons/output-harp.svg",
		category: "Synthesis",
		attribution: {
			author: "Jyrki Alakuijala (Pajupilli)",
			sourceUrl:
				"https://github.com/jyrkialakuijala/pajupilli/blob/be6dd19e1d16a1e3fd7cdb31730413336456cc4e/src/harp.cc",
			license: "Apache-2.0",
			licenseUrls: [PAJUPILLI_LICENSE_URL]
		}
	},
	[OUTPUT_TYPES.PIANO]: {
		id: OUTPUT_TYPES.PIANO,
		type: "engine",
		subtype: "instrument",
		name: "Grand Piano",
		description: "Physically modelled grand piano, bright piano, upright piano and harpsichord",
		icon: "/icons/output-piano.svg",
		category: "Synthesis",
		attribution: {
			author: "Jyrki Alakuijala (Pajupilli)",
			sourceUrl:
				"https://github.com/jyrkialakuijala/pajupilli/blob/be6dd19e1d16a1e3fd7cdb31730413336456cc4e/src/piano.cc",
			license: "Apache-2.0",
			licenseUrls: [PAJUPILLI_LICENSE_URL]
		}
	},
	[OUTPUT_TYPES.FLUTES]: {
		id: OUTPUT_TYPES.FLUTES,
		type: "engine",
		subtype: "instrument",
		name: "Flutes",
		description:
			"Physically modelled concert flute, piccolo, alto and bass flutes, recorders, ocarina and pan flute",
		icon: "/icons/output-flutes.svg",
		category: "Synthesis",
		attribution: {
			author: "Jyrki Alakuijala (Pajupilli)",
			sourceUrl:
				"https://github.com/jyrkialakuijala/pajupilli/blob/be6dd19e1d16a1e3fd7cdb31730413336456cc4e/src/flute.cc",
			license: "Apache-2.0",
			licenseUrls: [PAJUPILLI_LICENSE_URL]
		}
	},
	[OUTPUT_TYPES.REEDS]: {
		id: OUTPUT_TYPES.REEDS,
		type: "engine",
		subtype: "instrument",
		name: "Reeds",
		description:
			"Physically modelled clarinet, soprano, alto, tenor and baritone saxophones, oboe and bassoon",
		icon: "/icons/output-reeds.svg",
		category: "Synthesis",
		attribution: {
			author: "Jyrki Alakuijala (Pajupilli)",
			sourceUrl:
				"https://github.com/jyrkialakuijala/pajupilli/blob/be6dd19e1d16a1e3fd7cdb31730413336456cc4e/src/reed.cc",
			license: "Apache-2.0",
			licenseUrls: [PAJUPILLI_LICENSE_URL]
		}
	},
	[OUTPUT_TYPES.HORN]: {
		id: OUTPUT_TYPES.HORN,
		type: "engine",
		subtype: "instrument",
		name: "Horn",
		description: "Modelled brass including trumpet, trombone, French horn, cornet and tuba",
		icon: "/icons/device-instrument.svg",
		category: "Synthesis"
	},
	[OUTPUT_TYPES.VIOLIN]: {
		id: OUTPUT_TYPES.VIOLIN,
		type: "engine",
		subtype: "instrument",
		name: "Violin",
		description: "Physically modelled violin, viola, cello and double bass, bowed or plucked",
		icon: "/icons/device-instrument.svg",
		category: "Synthesis",
		attribution: {
			author: "Stéphane Letz (GRAME), after Cremona by georgi",
			sourceUrl: "https://github.com/sletz/faust-violin",
			license: "MIT",
			licenseUrls: ["https://github.com/sletz/faust-violin/blob/main/LICENSE"]
		}
	},
	[OUTPUT_TYPES.GUITAR]: {
		id: OUTPUT_TYPES.GUITAR,
		type: "engine",
		subtype: "instrument",
		name: "Guitar",
		description:
			"Physically modelled acoustic, classical, 12-string and electric guitars with strumming",
		icon: "/icons/device-instrument.svg",
		category: "Synthesis"
	},
	[OUTPUT_TYPES.MONOTRON]: {
		id: OUTPUT_TYPES.MONOTRON,
		type: "engine",
		subtype: "instrument",
		name: "Monotron",
		description: "Resonant low-pass synthesizer with a cutoff LFO",
		icon: "/icons/device-instrument.svg",
		category: "Synthesis"
	},
	[OUTPUT_TYPES.PDE]: {
		id: OUTPUT_TYPES.PDE,
		type: "engine",
		subtype: "instrument",
		name: "PDE",
		description: "Heat, wave, Maxwell, Euler, Schrödinger, beam and reaction-diffusion modes",
		icon: "/icons/device-instrument.svg",
		category: "Synthesis"
	},
	[OUTPUT_TYPES.EQUATIONS]: {
		id: OUTPUT_TYPES.EQUATIONS,
		type: "engine",
		subtype: "instrument",
		name: "Equations",
		description:
			"Waveforms from Fourier series, special functions, curves, chaos and number theory",
		icon: "/icons/device-instrument.svg",
		category: "Synthesis"
	},
	[OUTPUT_TYPES.WAVEGUIDE]: {
		id: OUTPUT_TYPES.WAVEGUIDE,
		type: "engine",
		subtype: "instrument",
		name: "Waveguide",
		description: "Noise-excited plucked strings with damped delay feedback",
		icon: "/icons/device-instrument.svg",
		category: "Synthesis"
	},
	[OUTPUT_TYPES.MULTI_OSCILLATOR]: {
		id: OUTPUT_TYPES.MULTI_OSCILLATOR,
		type: "engine",
		subtype: "instrument",
		name: "Multi Oscillator",
		description: "One to three detuned oscillators with envelopes, filtered noise and delay",
		icon: "/icons/device-instrument.svg",
		category: "Synthesis"
	},
	...Object.fromEntries(
		CLAP_PATCHES.filter((patch) => patch.features?.includes("instrument")).map((patch) => [
			OUTPUT_TYPES.webclapOutputId(patch.id),
			{
				id: OUTPUT_TYPES.webclapOutputId(patch.id),
				type: patch.type ?? (patch.features?.includes("instrument") ? "engine" : "audio"),
				subtype:
					patch.subtype ??
					(patch.features?.includes("instrument") ? "instrument" : "effect"),
				name: `WebCLAP: ${patch.name}`,
				title: patch.title,
				description: patch.description ?? `WebCLAP plugin by ${patch.author}`,
				attribution: patch.attribution,
				icon: "/icons/output-webclap.svg",
				category: patch.category ?? "WebCLAP"
			} satisfies OutputDefinition
		])
	),
	...Object.fromEntries(
		WAM2_INSTRUMENTS.map((plugin) => [
			wam2OutputId(plugin),
			{
				id: wam2OutputId(plugin),
				type: "engine",
				subtype: "instrument",
				name: `${plugin.name} (WAM2)`,
				description: plugin.description,
				icon: "/icons/output-wam2.svg",
				category: "Audio"
			}
		])
	),
	[OUTPUT_TYPES.DESCRIBE]: {
		id: OUTPUT_TYPES.DESCRIBE,
		type: "visual",
		subtype: "description",
		name: "Describe",
		description: "Describes notes, chords, extensions and inversions in musical language",
		icon: "/icons/output-describe.svg",
		category: "Visual"
	},
	[OUTPUT_TYPES.FRETBOARD_GUIDE]: {
		id: OUTPUT_TYPES.FRETBOARD_GUIDE,
		type: "visual",
		subtype: "visualiser",
		name: "Fretboard & Fingering",
		description:
			"Shows fretboards, chord tablature and piano and guitar fingering for the session key",
		icon: "/icons/transformer-harmoniser.svg",
		category: "Visual"
	},
	[OUTPUT_TYPES.CONSOLE]: {
		id: OUTPUT_TYPES.CONSOLE,
		type: "debug",
		subtype: "console",
		name: "Console",
		description: "Logs MIDI events to browser console (dev mode only)",
		icon: "/icons/output-console.svg",
		category: "Debug"
	},

	[OUTPUT_TYPES.NOTATION]: {
		id: OUTPUT_TYPES.NOTATION,
		type: "visual",
		subtype: "notation",
		name: "Notation",
		description: "Displays notes on a musical staff",
		icon: "/icons/output-notation.svg",
		category: "Visual"
	},

	[OUTPUT_TYPES.SPECTRUM_ANALYSER]: {
		id: OUTPUT_TYPES.SPECTRUM_ANALYSER,
		type: "visual",
		subtype: "visualiser",
		name: "Spectrum Analyser",
		description: "Visualizes audio spectrum using FFT analysis with realtime waveform display",
		icon: "/icons/output-spectrum-analyser.svg",
		category: "Visualizer"
	},

	[OUTPUT_TYPES.SPEECH_SYNTHESIS]: {
		id: OUTPUT_TYPES.SPEECH_SYNTHESIS,
		type: "audio",
		subtype: "speech",
		name: "Speech Synthesis",
		description: "Uses the Web Speech Synthesis API to sing note names",
		icon: "/icons/output-speech-synthesis.svg",
		category: "Audio"
	},

	[OUTPUT_TYPES.VIBRATOR]: {
		id: OUTPUT_TYPES.VIBRATOR,
		type: "haptic",
		subtype: "vibration",
		name: "Vibrator",
		description: "Triggers device vibration when a note within a range is played",
		icon: "/icons/output-vibrator.svg",
		category: "Haptic"
	},

	[OUTPUT_TYPES.WAM2]: {
		id: OUTPUT_TYPES.WAM2,
		type: "engine",
		subtype: "instrument",
		name: "WAM2",
		description: "Manages the WAM2 Audio Engine",
		icon: "/icons/output-wam2.svg",
		category: "Audio"
	},
	[OUTPUT_TYPES.WAM]: {
		id: OUTPUT_TYPES.WAM,
		type: "engine",
		subtype: "instrument",
		name: "WAM",
		description: "Legacy Web Audio Modules: Yoshimi and webDX7",
		icon: "/icons/output-wam2.svg",
		category: "Audio"
	},

	[OUTPUT_TYPES.WEBMIDI]: {
		id: OUTPUT_TYPES.WEBMIDI,
		type: "midi",
		subtype: "device",
		name: "WebMIDI Device",
		description: "Sends MIDI messages to a connected WebMIDI device",
		icon: "/icons/output-webmidi.svg",
		category: "MIDI"
	},

	[OUTPUT_TYPES.NATIVE_MIDI]: {
		id: OUTPUT_TYPES.NATIVE_MIDI,
		type: "midi",
		subtype: "device",
		name: "Native MIDI Device",
		description:
			"Sends MIDI messages to a connected native OS MIDI device (Windows/macOS/Linux)",
		icon: "/icons/output-native-midi.svg",
		category: "MIDI"
	},

	[OUTPUT_TYPES.BLE_MIDI]: {
		id: OUTPUT_TYPES.BLE_MIDI,
		type: "midi",
		subtype: "device",
		name: "BLE MIDI",
		description: "BLE MIDI",
		icon: "/icons/output-ble-midi.svg",
		category: "MIDI"
	},

	[OUTPUT_TYPES.MIDI2]: {
		id: OUTPUT_TYPES.MIDI2,
		type: "midi",
		subtype: "device",
		name: "MIDI 2.0",
		description: "MIDI 2.0 device output",
		icon: "/icons/output-midi2.svg",
		category: "MIDI"
	},

	[OUTPUT_TYPES.MIDI2_NATIVE]: {
		id: OUTPUT_TYPES.MIDI2_NATIVE,
		type: "midi",
		subtype: "device",
		name: "MIDI 2.0 Native",
		description:
			"MIDI 2.0 output with per-note controllers via native OS MIDI (16-bit resolution, Windows/macOS/Linux)",
		icon: "/icons/output-midi2-native.svg",
		category: "MIDI"
	},

	[OUTPUT_TYPES.SUPERSONIC]: {
		id: OUTPUT_TYPES.SUPERSONIC,
		type: "engine",
		subtype: "instrument",
		name: "Supersonic",
		description: "SuperCollider-based sound synthesis engine",
		icon: "/icons/output-supersonic.svg",
		category: "Synthesis"
	},

	[OUTPUT_TYPES.METRONOME]: {
		id: OUTPUT_TYPES.METRONOME,
		type: "audio",
		subtype: "metronome",
		name: "Metronome",
		description: "Produces audible clicks in response to MIDI clock signals",
		icon: "/icons/output-metronome.svg",
		category: "Utility"
	},

	[OUTPUT_TYPES.AUDIO_CLICK]: {
		id: OUTPUT_TYPES.AUDIO_CLICK,
		type: "audio",
		subtype: "metronome",
		name: "Audio Click",
		description: "Plays audio click sounds from a selected asset library on every bar",
		icon: "/icons/output-audio-click.svg",
		category: "Utility"
	},
	[OUTPUT_TYPES.BUTTERCHURN]: {
		id: OUTPUT_TYPES.BUTTERCHURN,
		type: "visual",
		subtype: "visualiser",
		defaultDisplay: "tab",
		name: "Butterchurn",
		description: "WebGL music visualiser with animated patterns synced to audio",
		icon: "/icons/output-butterchurn.svg",
		category: "Visualizer"
	},
	[OUTPUT_TYPES.YOSHIMI]: {
		id: OUTPUT_TYPES.YOSHIMI,
		type: "engine",
		subtype: "instrument",
		name: "Yoshimi",
		description: "Software synthesizer with instrument presets",
		icon: "/icons/output-yoshimi.svg",
		category: "Synthesis"
	}
} satisfies Record<OUTPUT_TYPES.OutputId, OutputDefinition>

for (const definition of Object.values(OUTPUT_DEFINITIONS)) {
	definition.preview = OUTPUT_PREVIEWS[`output:${definition.id}`]
}

/**
 * Get output definition by ID
 */
export function getOutputDefinition(id: string): OutputDefinition | undefined {
	return OUTPUT_DEFINITIONS[id]
}

/**
 * Get icon path for an output
 */
export function getOutputIcon(id: string): string {
	return OUTPUT_DEFINITIONS[id]?.icon || "/icons/output-default.svg"
}

/**
 * Get all outputs grouped by category
 */
export function getOutputsByCategory(): Record<string, OutputDefinition[]> {
	const grouped: Record<string, OutputDefinition[]> = {}

	Object.values(OUTPUT_DEFINITIONS).forEach((def) => {
		if (!grouped[def.category]) {
			grouped[def.category] = []
		}
		grouped[def.category].push(def)
	})

	return grouped
}

function outputDefinitionOf(device: object): OutputDefinition | undefined {
	if (!hasDeviceDefinition(device)) {
		return undefined
	}
	const { factory, type } = deviceDefinition(device)
	return factory === "output" && type ? OUTPUT_DEFINITIONS[type] : undefined
}

/** True for an output whose definition is a visualiser; each can be shown in a tab or in its node. */
export function isVisualiser(device: object): boolean {
	return outputDefinitionOf(device)?.subtype === "visualiser"
}

/** Where a visualiser is shown: its own workspace tab or inside its graph node. */
export type VisualiserDisplay = "tab" | "graph"
const DISPLAY_OPTION = "displayIn"

/** The device's own choice if it made one, otherwise its definition's default (graph if none). */
export function visualiserDisplay(device: object): VisualiserDisplay {
	if (!hasDeviceDefinition(device)) {
		return "graph"
	}
	const chosen = deviceDefinition(device).options?.[DISPLAY_OPTION]
	return chosen === "tab" || chosen === "graph"
		? chosen
		: (outputDefinitionOf(device)?.defaultDisplay ?? "graph")
}

/** Saved with the device, so the choice survives reloads and presets. */
export function setVisualiserDisplay(device: object, display: VisualiserDisplay): void {
	setDeviceOption(device, DISPLAY_OPTION, display)
}

/** A visualiser that is shown in its own tab rather than in its graph node. */
export function opensInTab(device: object): boolean {
	return isVisualiser(device) && visualiserDisplay(device) === "tab"
}
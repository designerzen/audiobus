import { SESSION_TOOL_INPUTS } from "./inputs/input-session-tool"
import type { DeviceClassification, DeviceAttribution } from "./device-classification.ts"
import { AI_MODELS, type AIInputId } from "./inputs/ai-model-catalogue"
/**
 * Input Definitions
 *
 * Central registry of input device metadata including:
 * - Display names and descriptions
 * - Icon paths for visual representation
 * - Categories and classifications
 *
 * This provides a single source of truth for input UI presentation
 */

import { UI_INPUT_COMPONENTS } from "../ui/input-components.ts"
import * as INPUT_TYPES from "./inputs/input-types.ts"
import {
	MIDI_DEVICE_PROFILES,
	onMidiDeviceProfilesChanged
} from "../hardware/midi-devices/device-profiles"

export interface InputDefinition extends DeviceClassification {
	attribution?: DeviceAttribution
	id: string
	name: string
	description: string
	icon: string
	category: string
}

export const INPUT_DEFINITIONS: Record<string, InputDefinition> = {
	[INPUT_TYPES.PROTOCOL]: {
		id: INPUT_TYPES.PROTOCOL,
		name: "audioBus Protocol",
		description:
			"Receive MIDI and application commands from an explicitly paired music application",
		type: "midi",
		subtype: "device",
		category: "Device",
		icon: "/icons/device-midi.svg"
	},
	[INPUT_TYPES.CHANNEL_TRIGGER]: {
		id: INPUT_TYPES.CHANNEL_TRIGGER,
		name: "Song Channel Trigger",
		description: "A song-part pad with an assigned keyboard key or gamepad",
		type: "controller",
		subtype: "pads",
		category: "Device",
		icon: "/icons/transformer-midi-file-player.svg"
	},
	[INPUT_TYPES.COSMO_DOTS]: {
		id: INPUT_TYPES.COSMO_DOTS,
		name: "Cosmo Dots",
		description: "Eight configurable keyboard and onscreen triggers for Cosmo Dots",
		type: "controller",
		subtype: "pads",
		category: "Device",
		icon: "/icons/input-cosmo-dots.svg"
	},
	[INPUT_TYPES.COMPOSER]: {
		id: INPUT_TYPES.COMPOSER,
		name: "Composer",
		description:
			"An autonomous composer that develops themes from emotion and energy on the shared transport",
		type: "generator",
		subtype: "sequencer",
		category: "Sequencing",
		icon: "/icons/preset-melodic-sequencer.svg"
	},
	[INPUT_TYPES.SCALE_EXPLORER]: {
		id: INPUT_TYPES.SCALE_EXPLORER,
		name: "Scale Explorer",
		description: "Edit and audition any twelve-tone pitch set, modes and all 223 set classes",
		type: "generator",
		subtype: "sequencer",
		category: "Sequencing",
		icon: "/icons/transformer-quantise.svg"
	},
	...(Object.fromEntries(
		Object.values(AI_MODELS).map((model) => [
			model.id,
			{
				id: model.id,
				name: model.name,
				description: model.description,
				attribution: model.attribution,
				type: "generator",
				subtype: "ai",
				category: "AI",
				icon: "/icons/input-prompt-ai.svg"
			}
		])
	) as Record<AIInputId, InputDefinition>),
	[INPUT_TYPES.STEP_SEQUENCER]: {
		id: INPUT_TYPES.STEP_SEQUENCER,
		name: "Step Sequencer",
		description: "Edit a repeating sixteen-step melody or drum pattern on the shared transport",
		type: "generator",
		subtype: "sequencer",
		category: "Sequencing",
		icon: "/icons/preset-melodic-sequencer.svg"
	},
	[INPUT_TYPES.SESSION_PROGRESSION]: {
		id: INPUT_TYPES.SESSION_PROGRESSION,
		...SESSION_TOOL_INPUTS["session-progression"],
		type: "generator",
		subtype: "sequencer",
		category: "Harmony",
		icon: "/icons/transformer-progression-stepper.svg"
	},
	[INPUT_TYPES.DAW_HARMONY]: {
		id: INPUT_TYPES.DAW_HARMONY,
		...SESSION_TOOL_INPUTS["daw-harmony"],
		type: "sync",
		subtype: "clock",
		category: "Harmony",
		icon: "/icons/transformer-harmonic-bridge.svg"
	},
	[INPUT_TYPES.FLEX_DATA_HARMONY]: {
		id: INPUT_TYPES.FLEX_DATA_HARMONY,
		...SESSION_TOOL_INPUTS["flex-data-harmony"],
		type: "sync",
		subtype: "clock",
		category: "Harmony",
		icon: "/icons/input-midi2-native.svg"
	},
	[INPUT_TYPES.PADS]: {
		id: INPUT_TYPES.PADS,
		name: "Note / Chord / Sample Pads",
		description: "Eight configurable numbered pads for notes, chords, drums and samples",
		type: "controller",
		subtype: "pads",
		category: "UI",
		icon: "/icons/device-drums.svg"
	},
	[INPUT_TYPES.STREAM_DECK]: {
		id: INPUT_TYPES.STREAM_DECK,
		name: "Stream Deck",
		description:
			"Play numbered note, chord and sample pads, drums and notes from Stream Deck, mirrored on screen",
		type: "controller",
		subtype: "pads",
		category: "Device",
		icon: "/icons/input-stream-deck.svg"
	},
	[INPUT_TYPES.MICROPHONE_TRIGGER]: {
		id: INPUT_TYPES.MICROPHONE_TRIGGER,
		name: "Microphone Triggers",
		description: "Turn claps and taps into notes using an adjustable amplitude threshold",
		type: "audio",
		subtype: "trigger",
		category: "Audio",
		icon: "/icons/device-microphone.svg"
	},
	[INPUT_TYPES.CAMERA_GESTURES]: {
		id: INPUT_TYPES.CAMERA_GESTURES,
		name: "Camera Gestures",
		description:
			"Pinch to play and move your hand to select pitch; requires camera permission and model download",
		type: "controller",
		subtype: "gesture",
		category: "Gesture",
		icon: "/icons/input-leap-motion.svg"
	},
	[INPUT_TYPES.EVENT_LOOP]: {
		id: INPUT_TYPES.EVENT_LOOP,
		name: "Event Loop",
		description:
			"Load a captured event loop and replay its notes and controllers through this chain",
		type: "generator",
		subtype: "sequencer",
		category: "Sequencing",
		icon: "/icons/transformer-midi-file-player.svg"
	},
	[INPUT_TYPES.OSC]: {
		id: INPUT_TYPES.OSC,
		name: "OSC Bridge",
		description: "Receive notes and controllers from a binary OSC WebSocket bridge",
		type: "midi",
		subtype: "device",
		category: "Network",
		icon: "/icons/input-webmidi.svg"
	},
	...Object.fromEntries(
		Object.entries(UI_INPUT_COMPONENTS).map(([id, component]) => [
			id,
			{
				id,
				name: component.name,
				description: component.description,
				...("attribution" in component && component.attribution
					? { attribution: component.attribution }
					: {}),
				type: "controller",
				subtype: component.subtype,
				category: "UI",
				icon: "/icons/input-onscreen-keyboard.svg"
			}
		])
	),
	[INPUT_TYPES.MIDI_FILE]: {
		id: INPUT_TYPES.MIDI_FILE,
		name: "MIDI File",
		description: "Drop a MIDI file to load a tune for transport playback",
		type: "midi",
		subtype: "device",
		category: "MIDI",
		icon: "/icons/transformer-midi-file-player.svg"
	},
	...Object.fromEntries(
		Object.entries(MIDI_DEVICE_PROFILES).map(([id, profile]) => [
			id,
			{
				id,
				name: profile.name,
				description: profile.description,
				type: "midi",
				subtype: "device",
				category: "MIDI",
				icon: profile.icon ?? "/icons/input-webmidi.svg"
			}
		])
	),
	[INPUT_TYPES.KEYBOARD]: {
		id: INPUT_TYPES.KEYBOARD,
		type: "controller",
		subtype: "keyboard",
		name: "Keyboard",
		description: "QWERTY keyboard input for playing notes",
		icon: "/icons/input-keyboard.svg",
		category: "Device"
	},

	[INPUT_TYPES.GAMEPAD]: {
		id: INPUT_TYPES.GAMEPAD,
		type: "controller",
		subtype: "gamepad",
		name: "Gamepad",
		description: "Game controller / joystick input",
		icon: "/icons/input-gamepad.svg",
		category: "Device"
	},

	[INPUT_TYPES.GAMEPAD_MUSIC]: {
		id: INPUT_TYPES.GAMEPAD_MUSIC,
		type: "controller",
		subtype: "gamepad",
		name: "Gamepad Music Controller",
		description:
			"Advanced gamepad input with multiple music modes: Chord, Melodic, Drum, Arpeggiator",
		icon: "/icons/input-gamepad-music.svg",
		category: "Device"
	},

	[INPUT_TYPES.WEBMIDI]: {
		id: INPUT_TYPES.WEBMIDI,
		type: "midi",
		subtype: "device",
		name: "WebMIDI Device",
		description: "MIDI input from external devices via WebMIDI API",
		icon: "/icons/input-webmidi.svg",
		category: "MIDI"
	},

	[INPUT_TYPES.NATIVE_MIDI]: {
		id: INPUT_TYPES.NATIVE_MIDI,
		type: "midi",
		subtype: "device",
		name: "Native MIDI Device",
		description: "MIDI input from external devices via native OS APIs (Windows/macOS/Linux)",
		icon: "/icons/input-native-midi.svg",
		category: "MIDI"
	},

	[INPUT_TYPES.MIDI2_NATIVE]: {
		id: INPUT_TYPES.MIDI2_NATIVE,
		type: "midi",
		subtype: "device",
		name: "MIDI 2.0 Native",
		description:
			"MIDI 2.0 input with per-note controllers via native OS MIDI (16-bit resolution, Windows/macOS/Linux)",
		icon: "/icons/input-midi2-native.svg",
		category: "MIDI"
	},

	[INPUT_TYPES.BLE_MIDI]: {
		id: INPUT_TYPES.BLE_MIDI,
		type: "midi",
		subtype: "device",
		name: "BLE MIDI",
		description: "Bluetooth MIDI input",
		icon: "/icons/input-ble-midi.svg",
		category: "MIDI"
	},

	[INPUT_TYPES.MICROPHONE_FORMANT]: {
		id: INPUT_TYPES.MICROPHONE_FORMANT,
		type: "audio",
		subtype: "formant",
		name: "Microphone Formant",
		description: "Microphone input for formant analysis",
		icon: "/icons/input-microphone-formant.svg",
		category: "Audio"
	},

	[INPUT_TYPES.LEAP_MOTION]: {
		id: INPUT_TYPES.LEAP_MOTION,
		type: "controller",
		subtype: "gesture",
		name: "Leap Motion",
		description:
			"Play in the air with a Leap Motion, the camera or a pointer: theremin glides, scales, chords, arpeggios and strums over 2D and 3D surfaces",
		icon: "/icons/input-leap-motion.svg",
		category: "UI"
	},

	[INPUT_TYPES.ONSCREEN_KEYBOARD]: {
		id: INPUT_TYPES.ONSCREEN_KEYBOARD,
		type: "controller",
		subtype: "keyboard",
		name: "Onscreen Keyboard",
		description: "Mouse-based virtual keyboard input",
		icon: "/icons/input-onscreen-keyboard.svg",
		category: "UI"
	},

	[INPUT_TYPES.PROMPT_AI]: {
		id: INPUT_TYPES.PROMPT_AI,
		type: "generator",
		subtype: "ai",
		name: "PromptAI Generator",
		description:
			"Generate melodies, bass lines, drums and chords with built-in browser AI; no API key required",
		icon: "/icons/input-prompt-ai.svg",
		category: "AI"
	},

	[INPUT_TYPES.PROMPT_AI_SPEECH]: {
		id: INPUT_TYPES.PROMPT_AI_SPEECH,
		type: "generator",
		subtype: "ai",
		name: "PromptAI Speech",
		description:
			"Speak a musical idea, then generate it with built-in browser AI; speech recognition may use an online service",
		icon: "/icons/input-prompt-ai.svg",
		category: "AI"
	},

	[INPUT_TYPES.MIDI_TRANSPORT_CLOCK]: {
		id: INPUT_TYPES.MIDI_TRANSPORT_CLOCK,
		type: "sync",
		subtype: "clock",
		name: "MIDI Transport Clock",
		description:
			"MIDI transport clock input for timing synchronization (24 clocks per quarter note)",
		icon: "/icons/input-midi-transport-clock.svg",
		category: "Sync"
	},

	[INPUT_TYPES.MUSIC_MOUSE]: {
		id: INPUT_TYPES.MUSIC_MOUSE,
		type: "controller",
		subtype: "pointer",
		name: "Music Mouse",
		description:
			"Cursor-controlled musical instrument inspired by Laurie Spiegel's classic Music Mouse",
		icon: "/icons/input-music-mouse.svg",
		category: "UI"
	},

	[INPUT_TYPES.MICROPHONE_MELODY]: {
		id: INPUT_TYPES.MICROPHONE_MELODY,
		type: "audio",
		subtype: "pitch",
		name: "Microphone Melody (Essentia)",
		description:
			"Hum or play one note with low-latency pitch tracking using Essentia.js (AGPL-3.0)",
		attribution: {
			author: "Music Technology Group, Universitat Pompeu Fabra",
			sourceUrl: "https://github.com/MTG/essentia.js",
			license: "AGPL-3.0",
			licenseUrls: ["https://www.gnu.org/licenses/agpl-3.0.html"]
		},
		icon: "/icons/input-microphone-pitch.svg",
		category: "Audio"
	},
	[INPUT_TYPES.SONG_CHORDS]: {
		id: INPUT_TYPES.SONG_CHORDS,
		type: "audio",
		subtype: "pitch",
		name: "Song Chords",
		description: "Find the chords of a song and play them in time, using the ChordMini model",
		attribution: {
			author: "Nghia Phan, Rong Jin, Gang Liu and Xiao Dong",
			sourceUrl: "https://github.com/ptnghia-j/ChordMiniApp",
			license: "MIT",
			licenseUrls: ["https://github.com/ptnghia-j/ChordMini/blob/main/LICENSE"]
		},
		icon: "/icons/transformer-midi-file-player.svg",
		category: "Audio"
	},
	[INPUT_TYPES.MICROPHONE_CHORDS]: {
		id: INPUT_TYPES.MICROPHONE_CHORDS,
		type: "audio",
		subtype: "pitch",
		name: "Microphone Chords (Essentia)",
		description:
			"Follow microphone chords and estimate the current key using Essentia.js (AGPL-3.0)",
		attribution: {
			author: "Music Technology Group, Universitat Pompeu Fabra",
			sourceUrl: "https://github.com/MTG/essentia.js",
			license: "AGPL-3.0",
			licenseUrls: ["https://www.gnu.org/licenses/agpl-3.0.html"]
		},
		icon: "/icons/input-microphone-pitch.svg",
		category: "Audio"
	},
	[INPUT_TYPES.MICROPHONE_TIMBRE]: {
		id: INPUT_TYPES.MICROPHONE_TIMBRE,
		type: "audio",
		subtype: "modulation",
		name: "Microphone Timbre (Essentia)",
		description:
			"Map microphone tone and dynamics to MIDI controllers using Essentia.js (AGPL-3.0)",
		attribution: {
			author: "Music Technology Group, Universitat Pompeu Fabra",
			sourceUrl: "https://github.com/MTG/essentia.js",
			license: "AGPL-3.0",
			licenseUrls: ["https://www.gnu.org/licenses/agpl-3.0.html"]
		},
		icon: "/icons/input-microphone-pitch.svg",
		category: "Audio"
	},
	[INPUT_TYPES.MICROPHONE_PITCH]: {
		id: INPUT_TYPES.MICROPHONE_PITCH,
		type: "audio",
		subtype: "pitch",
		name: "Microphone Pitch (ML)",
		description:
			"Polyphonic pitch detection from microphone using Spotify's Basic Pitch neural network",
		icon: "/icons/input-microphone-pitch.svg",
		category: "Audio"
	},
	[INPUT_TYPES.DVS_CONTROL_VINYL]: {
		id: INPUT_TYPES.DVS_CONTROL_VINYL,
		type: "sync",
		subtype: "vinyl",
		name: "DVS Control Vinyl",
		description: "Control vinyl clock input for relative playback speed",
		icon: "/icons/input-default.svg",
		category: "Sync"
	},
	[INPUT_TYPES.DEVICE_MOTION]: {
		id: INPUT_TYPES.DEVICE_MOTION,
		type: "controller",
		subtype: "gesture",
		name: "Device Motion",
		description:
			"Tilt, strike and turn a phone or tablet to play notes and move control surfaces",
		icon: "/icons/device-motion.svg",
		category: "UI"
	}
} satisfies Record<INPUT_TYPES.InputId, InputDefinition>
onMidiDeviceProfilesChanged(() => {
	for (const [id, profile] of Object.entries(MIDI_DEVICE_PROFILES)) {
		INPUT_DEFINITIONS[id] = {
			id,
			name: profile.name,
			description: profile.description,
			type: "midi",
			subtype: "device",
			category: "MIDI",
			icon: profile.icon ?? "/icons/input-webmidi.svg"
		}
	}
})

/**
 * Get input definition by ID
 */
export function getInputDefinition(id: string): InputDefinition | undefined {
	return INPUT_DEFINITIONS[id]
}

/**
 * Get icon path for an input
 */
export function getInputIcon(id: string): string {
	return INPUT_DEFINITIONS[id]?.icon || "/icons/input-default.svg"
}

/**
 * Get all inputs grouped by category
 */
export function getInputsByCategory(): Record<string, InputDefinition[]> {
	const grouped: Record<string, InputDefinition[]> = {}

	Object.values(INPUT_DEFINITIONS).forEach((def) => {
		if (!grouped[def.category]) {
			grouped[def.category] = []
		}
		grouped[def.category].push(def)
	})

	return grouped
}
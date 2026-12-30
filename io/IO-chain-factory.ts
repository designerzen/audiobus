import { defineDevice, deviceId } from "./device-definition"
/**
 * Factory for creating IOChain instances
 * Handles creation with optional predefined configurations
 */
import IOChain from "./IO-chain"
import * as INPUT_TYPES from "./inputs/input-types"
import * as OUTPUT_TYPES from "./outputs/output-types"

import type { Timer } from "netronome"
import type { IAudioInput } from "./inputs/input-interface"
import type { IAudioOutput } from "./outputs/output-interface"

export interface IOChainFactoryOptions {
	/**
	 * The timer instance for scheduling
	 */
	timer: Timer

	/**
	 * The audio output mixer (GainNode)
	 */
	outputMixer: GainNode

	/**
	 * Additional custom input devices to include
	 */
	inputDevices?: IAudioInput[]

	/**
	 * Additional custom output devices to include
	 */
	outputDevices?: IAudioOutput[]

	/**
	 * Attempt to auto-connect hardware inputs (microphone, WebMIDI, etc.)
	 */
	autoConnect?: boolean

	/**
	 * AudioContext for outputs that require it
	 */
	audioContext?: AudioContext
}

export interface IOChainPreset {
	id: string
	name: string
	description: string
	inputs: string[]
	outputs: string[]
}

/**
 * Factory for creating IOChain instances with various configurations
 */
export class IOChainFactory {
	private static readonly DEFAULT_PRESETS: IOChainPreset[] = [
		{
			id: "minimal",
			name: "Minimal",
			description: "Only keyboard input and onscreen keyboard output",
			inputs: [INPUT_TYPES.KEYBOARD, INPUT_TYPES.ONSCREEN_KEYBOARD],
			outputs: [OUTPUT_TYPES.NOTATION]
		},
		{
			id: "standard",
			name: "Standard",
			description: "Keyboard and gamepad inputs with synthesizer and notation outputs",
			inputs: [INPUT_TYPES.KEYBOARD, INPUT_TYPES.GAMEPAD, INPUT_TYPES.ONSCREEN_KEYBOARD],
			outputs: [OUTPUT_TYPES.NOTATION, OUTPUT_TYPES.SPECTRUM_ANALYSER]
		},
		{
			id: "full",
			name: "Full",
			description: "All available inputs and outputs enabled",
			inputs: [
				INPUT_TYPES.KEYBOARD,
				INPUT_TYPES.GAMEPAD,
				INPUT_TYPES.WEBMIDI,
				INPUT_TYPES.BLE_MIDI,
				INPUT_TYPES.ONSCREEN_KEYBOARD
			],
			outputs: [
				OUTPUT_TYPES.NOTATION,
				OUTPUT_TYPES.SPECTRUM_ANALYSER,
				OUTPUT_TYPES.SPEECH_SYNTHESIS,
				OUTPUT_TYPES.WEBMIDI,
				OUTPUT_TYPES.BLE_MIDI
			]
		}
	]

	/**
	 * Get all available presets
	 */
	static getPresets(): IOChainPreset[] {
		return [...IOChainFactory.DEFAULT_PRESETS]
	}

	/**
	 * Get a preset by ID
	 */
	static getPreset(id: string): IOChainPreset | null {
		return IOChainFactory.DEFAULT_PRESETS.find((p) => p.id === id) || null
	}

	/**
	 * Create a default IOChain with standard configuration
	 * Includes keyboard, gamepad, onscreen keyboard inputs
	 * and a synthesizer with an onscreen keyboard display
	 */
	static async createDefault(options: IOChainFactoryOptions): Promise<IOChain> {
		const chain = new IOChain(options.timer)

		const createOptions = {
			now: () => options.timer.now,
			audioContext: options.audioContext
		}

		// Dynamically import factories
		const { createInputById } = await import("./input-factory")
		const { default: InputOnScreenKeyboard } = await import("./inputs/input-onscreen-keyboard")
		const { default: OutputOnScreenKeyboard } =
			await import("./outputs/output-onscreen-keyboard")
		const { default: PolySynth } = await import("../instruments/polyphonic")

		// Inputs
		const inputKeyboard = await createInputById(INPUT_TYPES.KEYBOARD, createOptions)
		const inputGamePad = await createInputById(INPUT_TYPES.GAMEPAD, createOptions)
		const inputSVGKeyboard = defineDevice(new InputOnScreenKeyboard(createOptions), {
			factory: "keyboard-input"
		})

		const inputs: IAudioInput[] = [inputKeyboard, inputGamePad, inputSVGKeyboard]

		// Add optional inputs
		if (options.inputDevices) {
			inputs.push(...options.inputDevices)
		}

		// Add special inputs if available
		try {
			if (navigator.mediaDevices && options.autoConnect) {
				const inputMicrophone = await createInputById(
					INPUT_TYPES.MICROPHONE_FORMANT,
					createOptions
				)
				inputs.push(inputMicrophone)
			}
		} catch (e) {
			console.debug("Microphone input not available", e)
		}

		try {
			if (navigator.bluetooth) {
				const inputBLE = await createInputById(INPUT_TYPES.BLE_MIDI, createOptions)
				inputs.push(inputBLE)
			}
		} catch (e) {
			console.debug("BLE MIDI input not available", e)
		}

		try {
			if ((navigator as any).requestMIDIAccess) {
				const inputWebMIDI = await createInputById(INPUT_TYPES.WEBMIDI, createOptions)
				inputs.push(inputWebMIDI)
			}
		} catch (e) {
			console.debug("WebMIDI input not available", e)
		}

		try {
			// Add MIDI 2.0 native input (Windows, macOS, Linux)
			const inputMIDI2Native = await createInputById(INPUT_TYPES.MIDI2_NATIVE, createOptions)
			inputs.push(inputMIDI2Native)
			console.debug("MIDI 2.0 native input added")
		} catch (e) {
			console.debug("MIDI 2.0 native input not available", e)
		}

		// Outputs
		const outputs: IAudioOutput[] = []
		if (!options.outputDevices) {
			outputs.push(
				defineDevice(new OutputOnScreenKeyboard(inputSVGKeyboard.keyboard), {
					factory: "keyboard-output",
					inputId: deviceId(inputSVGKeyboard)
				})
			)
		}

		// Add optional outputs
		if (options.outputDevices) {
			outputs.push(...options.outputDevices)
		}

		// Add synthesizer if audioContext available
		if (options.audioContext && !options.outputDevices) {
			const musicalOutput = defineDevice(new PolySynth(options.audioContext), {
				factory: "polyphonic"
			})
			musicalOutput.output.connect(options.outputMixer)
			outputs.push(musicalOutput)
		}

		chain.addInputs(inputs)
		chain.addOutputs(outputs)

		return chain
	}

	/**
	 * Create an IOChain from a preset configuration
	 */
	static async createFromPreset(
		preset: IOChainPreset,
		options: IOChainFactoryOptions
	): Promise<IOChain> {
		const chain = new IOChain(options.timer)

		const createOptions = {
			now: () => options.timer.now,
			audioContext: options.audioContext
		}

		// Dynamically import factories
		const { createInputById } = await import("./input-factory")
		const { createOutputById, isRegisteredOutput } = await import("./output-factory")

		// Create inputs from preset
		const inputs: IAudioInput[] = []
		for (const inputId of preset.inputs) {
			try {
				const input = await createInputById(inputId, createOptions)
				inputs.push(input)
			} catch (e) {
				console.warn(`Failed to create input ${inputId}:`, e)
			}
		}

		// Add custom inputs
		if (options.inputDevices) {
			inputs.push(...options.inputDevices)
		}

		// Create outputs from preset
		const outputs: IAudioOutput[] = []
		for (const outputId of preset.outputs) {
			try {
				let output: IAudioOutput

				if (
					outputId === OUTPUT_TYPES.SPECTRUM_ANALYSER ||
					outputId === OUTPUT_TYPES.BUTTERCHURN
				) {
					output = await createOutputById(outputId, {
						mixer: options.outputMixer,
						audioContext: options.audioContext
					})
				} else if (
					[
						OUTPUT_TYPES.WAM,
						OUTPUT_TYPES.WAM2,
						OUTPUT_TYPES.MOOG,
						OUTPUT_TYPES.FM,
						OUTPUT_TYPES.HORN,
						OUTPUT_TYPES.BELL_TREE,
						OUTPUT_TYPES.MALLETS,
						OUTPUT_TYPES.HAND_PERCUSSION,
						OUTPUT_TYPES.KALIMBA,
						OUTPUT_TYPES.VIBRAPHONE,
						OUTPUT_TYPES.WORLD_STRINGS,
						OUTPUT_TYPES.ELECTRIC_PIANO,
						OUTPUT_TYPES.HARP,
						OUTPUT_TYPES.PIANO,
						OUTPUT_TYPES.FLUTES,
						OUTPUT_TYPES.REEDS,
						OUTPUT_TYPES.VIOLIN,
						OUTPUT_TYPES.GUITAR,
						OUTPUT_TYPES.ZETA,
						OUTPUT_TYPES.MONOTRON,
						OUTPUT_TYPES.PDE,
						OUTPUT_TYPES.EQUATIONS,
						OUTPUT_TYPES.WAVEGUIDE,
						OUTPUT_TYPES.MULTI_OSCILLATOR,
						OUTPUT_TYPES.TB303,
						OUTPUT_TYPES.YOSHIMI,
						OUTPUT_TYPES.DRUM_ACCOMPANIMENT,
						OUTPUT_TYPES.AMENATOR,
						OUTPUT_TYPES.DRUM_KIT,
						OUTPUT_TYPES.SYNTH_303,
						OUTPUT_TYPES.TR808
					].includes(outputId as any) ||
					outputId.startsWith("wam2:") ||
					isRegisteredOutput(outputId)
				) {
					output = await createOutputById(outputId, {
						audioContext: options.audioContext,
						mixer: options.outputMixer
					})
				} else {
					output = await createOutputById(outputId)
				}

				outputs.push(output)
			} catch (e) {
				console.warn(`Failed to create output ${outputId}:`, e)
			}
		}

		// Add custom outputs
		if (options.outputDevices) {
			outputs.push(...options.outputDevices)
		}

		chain.addInputs(inputs)
		chain.addOutputs(outputs)

		return chain
	}

	/**
	 * Create an IOChain from exported configuration string
	 * Restores all inputs and outputs from saved state
	 */
	static async createFromExportString(
		exportedString: string,
		options: IOChainFactoryOptions
	): Promise<IOChain> {
		const chain = new IOChain(options.timer)

		try {
			chain.importString(exportedString, {
				now: () => options.timer.now,
				audioContext: options.audioContext
			})
		} catch (error) {
			console.error("Failed to restore chain from exported string:", error)
			throw new Error(
				`Invalid chain export string: ${error instanceof Error ? error.message : String(error)}`
			)
		}

		return chain
	}

	/**
	 * Create a minimal IOChain with only keyboard input and notation output
	 */
	static async createMinimal(options: IOChainFactoryOptions): Promise<IOChain> {
		return IOChainFactory.createFromPreset(
			IOChainFactory.DEFAULT_PRESETS.find((p) => p.id === "minimal")!,
			options
		)
	}
}

export default IOChainFactory
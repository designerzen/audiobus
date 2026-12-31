export type SampleInterruptMode = boolean | "self" | "all"

export interface SampleBankEntry {
	src?: string
	label?: string
	interrupt?: SampleInterruptMode
	stopOnRelease?: boolean
	loop?: boolean
	playbackRate?: number
	[key: string]: unknown
}

export interface SampleBank {
	id: string
	label: string
	samples: readonly (SampleBankEntry | null)[]
	[key: string]: unknown
}

export interface SampleBankPlayerOptions {
	banks: readonly {
		id?: string
		label?: string
		samples: readonly (SampleBankEntry | null | undefined)[]
		[key: string]: unknown
	}[]
	initialBank?: string | number
	getContext?: () => BaseAudioContext | null | undefined
	getDestination?: () => AudioNode | null | undefined
	beforePlay?: () => void | Promise<void>
	load: (
		context: BaseAudioContext,
		src: string,
		options?: Record<string, unknown>
	) => Promise<AudioBuffer>
	play: (
		context: BaseAudioContext,
		buffer: AudioBuffer,
		offset: number,
		destination: AudioNode,
		options: { loop: boolean; playbackRate: number },
		onEnded: () => void
	) => AudioBufferSourceNode
}

export interface SampleBankPlayer {
	readonly bank: SampleBank
	readonly banks: SampleBank[]
	readonly activeCount: number
	getSample(index: number): SampleBankEntry | null
	loadBank(bankReference?: string | number): Promise<SampleBank>
	setBank(bankReference: string | number, options?: { stopActive?: boolean }): SampleBank
	previousBank(options?: { stopActive?: boolean }): SampleBank
	nextBank(options?: { stopActive?: boolean }): SampleBank
	trigger(
		index: number,
		overrides?: { playbackRate?: number }
	): Promise<AudioBufferSourceNode | null>
	release(index: number): boolean
	stop(index: number): boolean
	stopAll(): boolean
}

const INTERRUPT_ALL = "all"
const INTERRUPT_SELF = "self"

const normaliseBank = (
	bank: SampleBankPlayerOptions["banks"][number],
	index: number
): SampleBank => {
	if (!bank || !Array.isArray(bank.samples)) {
		throw new TypeError("A sample bank requires a samples array")
	}
	return Object.freeze({
		...bank,
		id: String(bank.id ?? `bank-${index}`),
		label: bank.label ?? String(bank.id ?? `Bank ${index + 1}`),
		samples: Object.freeze(
			bank.samples.map((sample) => (sample ? Object.freeze({ ...sample }) : null))
		)
	})
}

const stopSource = (source: AudioBufferSourceNode | null | undefined): boolean => {
	if (!source) {
		return false
	}
	try {
		source.stop()
		return true
	} catch (error: any) {
		if (error?.name !== "InvalidStateError") {
			throw error
		}
		return false
	}
}

/**
 * Create a cached, preset-based AudioBuffer pad/sample bank player with per-pad
 * `interrupt: "self" | "all"`, `stopOnRelease`, and bank cycling.
 */
export const createSampleBankPlayer = ({
	banks = [],
	initialBank,
	getContext,
	getDestination,
	beforePlay,
	load,
	play
}: SampleBankPlayerOptions): SampleBankPlayer => {
	if (typeof load !== "function" || typeof play !== "function") {
		throw new TypeError("Sample bank player requires load and play methods")
	}
	const presets = banks.map(normaliseBank)
	if (!presets.length) {
		throw new TypeError("At least one sample bank is required")
	}

	const bankLookup = new Map(presets.map((bank, index) => [bank.id, index]))
	const initialIndex =
		initialBank == null
			? 0
			: typeof initialBank === "number"
				? initialBank
				: bankLookup.get(String(initialBank))

	let bankIndex =
		typeof initialIndex === "number" && Number.isInteger(initialIndex) && initialIndex >= 0
			? initialIndex % presets.length
			: 0

	const buffers = new Map<string, AudioBuffer>()
	const loading = new Map<string, Promise<AudioBuffer>>()
	const activeSources = new Map<number, Set<AudioBufferSourceNode>>()
	const releasedWhileLoading = new Set<string>()

	const getBank = () => presets[bankIndex]
	const getSample = (index: number) => getBank().samples[index] ?? null
	const getSampleKey = (bank: SampleBank, index: number) => `${bank.id}:${index}`

	const forgetSource = (index: number, source: AudioBufferSourceNode) => {
		const sources = activeSources.get(index)
		if (!sources) {
			return
		}
		sources.delete(source)
		if (!sources.size) {
			activeSources.delete(index)
		}
	}

	const stop = (index: number): boolean => {
		const sources = activeSources.get(index)
		if (!sources) {
			return false
		}
		let stopped = false
		for (const source of Array.from(sources)) {
			stopped = stopSource(source) || stopped
		}
		activeSources.delete(index)
		return stopped
	}

	const stopAll = (): boolean => {
		let stopped = false
		for (const index of Array.from(activeSources.keys())) {
			stopped = stop(index) || stopped
		}
		return stopped
	}

	const loadSample = async (
		index: number,
		bank: SampleBank = getBank()
	): Promise<AudioBuffer | null> => {
		const sample = bank.samples[index]
		if (!sample?.src) {
			return null
		}
		const key = getSampleKey(bank, index)
		if (buffers.has(key)) {
			return buffers.get(key)!
		}
		if (loading.has(key)) {
			return loading.get(key)!
		}
		const context = getContext?.()
		if (!context) {
			throw new Error("Audio context is not available")
		}
		const promise = load(context, sample.src, {})
			.then((buffer) => {
				buffers.set(key, buffer)
				return buffer
			})
			.finally(() => loading.delete(key))
		loading.set(key, promise)
		return promise
	}

	const loadBank = async (bankReference: string | number = getBank().id): Promise<SampleBank> => {
		const nextIndex =
			typeof bankReference === "number"
				? bankReference
				: bankLookup.get(String(bankReference))
		const bank = nextIndex !== undefined ? presets[nextIndex] : undefined
		if (!bank) {
			throw new RangeError(`Unknown sample bank: ${bankReference}`)
		}
		await Promise.all(
			bank.samples.map((sample, index) => (sample?.src ? loadSample(index, bank) : null))
		)
		return bank
	}

	const setBank = (
		bankReference: string | number,
		{ stopActive = true }: { stopActive?: boolean } = {}
	): SampleBank => {
		const nextIndex =
			typeof bankReference === "number"
				? ((bankReference % presets.length) + presets.length) % presets.length
				: bankLookup.get(String(bankReference))
		if (typeof nextIndex !== "number" || !Number.isInteger(nextIndex)) {
			throw new RangeError(`Unknown sample bank: ${bankReference}`)
		}
		if (stopActive) {
			stopAll()
		}
		releasedWhileLoading.clear()
		bankIndex = nextIndex
		return getBank()
	}

	const previousBank = (options?: { stopActive?: boolean }) => setBank(bankIndex - 1, options)
	const nextBank = (options?: { stopActive?: boolean }) => setBank(bankIndex + 1, options)

	const trigger = async (
		index: number,
		overrides: { playbackRate?: number } = {}
	): Promise<AudioBufferSourceNode | null> => {
		const bank = getBank()
		const sample = bank.samples[index]
		if (!sample?.src) {
			return null
		}
		const releaseKey = getSampleKey(bank, index)
		releasedWhileLoading.delete(releaseKey)

		if (sample.interrupt === true || sample.interrupt === INTERRUPT_ALL) {
			stopAll()
		} else if (sample.interrupt === INTERRUPT_SELF) {
			stop(index)
		}

		await beforePlay?.()
		const audioBuffer = await loadSample(index, bank)
		if (!audioBuffer || bank !== getBank()) {
			return null
		}
		if (sample.stopOnRelease && releasedWhileLoading.delete(releaseKey)) {
			return null
		}

		const context = getContext?.()
		const destination = getDestination?.()
		if (!context || !destination) {
			throw new Error("Audio output is not available")
		}

		const options = {
			loop: sample.loop ?? false,
			playbackRate: overrides.playbackRate ?? sample.playbackRate ?? 1
		}
		const source = play(context, audioBuffer, 0, destination, options, () => {
			forgetSource(index, source)
		})
		if (!activeSources.has(index)) {
			activeSources.set(index, new Set())
		}
		activeSources.get(index)!.add(source)
		return source
	}

	const release = (index: number): boolean => {
		const bank = getBank()
		const sample = bank.samples[index]
		if (!sample?.stopOnRelease) {
			return false
		}
		releasedWhileLoading.add(getSampleKey(bank, index))
		return stop(index)
	}

	return Object.freeze({
		get bank() {
			return getBank()
		},
		get banks() {
			return presets.slice()
		},
		get activeCount() {
			let count = 0
			activeSources.forEach((sources) => {
				count += sources.size
			})
			return count
		},
		getSample,
		loadBank,
		setBank,
		previousBank,
		nextBank,
		trigger,
		release,
		stop,
		stopAll
	})
}

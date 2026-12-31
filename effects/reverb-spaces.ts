import { generateRoomImpulse, MAX_ROOM_LENGTH } from "./room-impulse.ts"
export { generateRoomImpulse }

// Curated reverb spaces plus impulse preparation shared by every voice engine.
// Impulses are cached per context so voices using one space share one buffer,
// which lets them share one convolver too.

const DEFAULT_ACOUSTICS_BASE = "./assets/audio/acoustics/"

export const SYNTHETIC_SPACE = "synthetic"
export const DEFAULT_REVERB_SPACE = "salon"
export const MAX_REVERB_LENGTH = MAX_ROOM_LENGTH

export interface ReverbSpace {
	readonly id: string
	readonly label: string
	readonly file?: string
	readonly url?: string
	readonly length: number
}

export interface ShapeImpulseOptions {
	length?: number
	tone?: number
	preDelay?: number
}

export interface GetReverbImpulseOptions extends ShapeImpulseOptions {
	space?: string
	baseUrl?: string
	fallback?: boolean
}

let acousticsBaseUrl = DEFAULT_ACOUSTICS_BASE

export const setReverbAcousticsBaseUrl = (url: string): void => {
	acousticsBaseUrl = url.endsWith("/") ? url : `${url}/`
}

const RAW_REVERB_SPACES: ReadonlyArray<{ id: string; label: string; file?: string; length: number }> = [
	{ id: SYNTHETIC_SPACE, label: "Synthetic room", length: 1.8 },
	{ id: "small-room", label: "Small room", file: "Voxengo/small_drum_room.wav", length: 0.8 },
	{ id: "drum-room", label: "Drum room", file: "Voxengo/nice_drum_room.wav", length: 1.1 },
	{ id: "studio", label: "Studio", file: "Voxengo/ruby_room.wav", length: 1.3 },
	{
		id: "salon",
		label: "Salon",
		file: "Voxengo/french_18th_century_salon.wav",
		length: 2
	},
	{ id: "hall", label: "Opera hall", file: "Voxengo/scala_milan_opera_hall.wav", length: 2 },
	{
		id: "large-hall",
		label: "Large hall",
		file: "Voxengo/large_wide_echo_hall.wav",
		length: 4
	},
	{
		id: "church",
		label: "Church",
		file: "Voxengo/st_nicolaes_church.wav",
		length: MAX_REVERB_LENGTH
	},
	{
		id: "plate-bright",
		label: "Bright plate",
		file: "EMT140-Plate/emt_140_bright_2.wav",
		length: 2.9
	},
	{ id: "plate", label: "Plate", file: "EMT140-Plate/emt_140_medium_2.wav", length: 2.9 },
	{
		id: "plate-dark",
		label: "Dark plate",
		file: "EMT140-Plate/emt_140_dark_2.wav",
		length: 2.9
	},
	{
		id: "cave",
		label: "Cave",
		file: "Voxengo/small_prehistoric_cave.wav",
		length: 1.1
	},
	{
		id: "garage",
		label: "Parking garage",
		file: "Voxengo/parking_garage.wav",
		length: 3.7
	},
	{ id: "star", label: "On a star", file: "Voxengo/on_a_star.wav", length: 3.5 }
]

export const REVERB_SPACES: readonly ReverbSpace[] = Object.freeze(
	RAW_REVERB_SPACES.map((space) =>
		Object.freeze(space.file ? { ...space, url: `${DEFAULT_ACOUSTICS_BASE}${space.file}` } : space)
	)
)

// Cabinet simulations and sub-200ms clips are not rooms
export const isReverbImpulseFile = (url: string): boolean => !/direct_cabinet|deep_space/i.test(url)

/**
 * Resolve a space id or impulse file URL.
 */
export const getReverbSpace = (value?: string, baseUrl?: string): ReverbSpace => {
	const prefix = baseUrl
		? baseUrl.endsWith("/")
			? baseUrl
			: `${baseUrl}/`
		: acousticsBaseUrl
	const space = REVERB_SPACES.find((item) => item.id === value || item.url === value)
	if (space) {
		if (space.file && prefix !== DEFAULT_ACOUSTICS_BASE) {
			return { ...space, url: `${prefix}${space.file}` }
		}
		return space
	}
	if (typeof value === "string" && /\.(wav|mp3|ogg|flac)$/i.test(value)) {
		return {
			id: value,
			label: value.substring(value.lastIndexOf("/") + 1),
			url: value,
			length: 4
		}
	}
	return REVERB_SPACES[0]
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

const onePole = (frequency: number, sampleRate: number) =>
	Math.exp((-2 * Math.PI * Math.min(frequency, sampleRate * 0.45)) / sampleRate)

/**
 * Prepare a decoded impulse file: stereo, pre-delayed, trimmed with a cosine fade
 * so long rooms can be shortened without clicks, then one-pole tone shaped.
 */
export const shapeImpulse = (
	context: BaseAudioContext,
	source: AudioBuffer,
	{ length = MAX_REVERB_LENGTH, tone = 0, preDelay = 0 }: ShapeImpulseOptions = {}
): AudioBuffer => {
	const rate = context.sampleRate
	const offset = Math.round(clamp(preDelay, 0, 0.2) * rate)
	const available = source.length
	const trimmed = Math.max(
		1,
		Math.min(available, Math.round(clamp(length, 0.1, MAX_REVERB_LENGTH) * rate))
	)
	const fadeLength =
		trimmed < available
			? Math.min(trimmed, Math.round(Math.max(0.05 * rate, trimmed * 0.3)))
			: Math.min(trimmed, Math.round(0.01 * rate))
	const buffer = context.createBuffer(2, offset + trimmed, rate)
	const darkPole = tone < 0 ? onePole(16000 * 2 ** (tone * 3.5), rate) : 0
	const brightPole = tone > 0 ? onePole(2500, rate) : 0
	for (let channel = 0; channel < 2; channel++) {
		const input = source.getChannelData(Math.min(channel, source.numberOfChannels - 1))
		const data = buffer.getChannelData(channel)
		let low = 0
		for (let i = 0; i < trimmed; i++) {
			let sample = input[i]
			if (darkPole) {
				sample = low = (1 - darkPole) * sample + darkPole * low
			} else if (brightPole) {
				low = (1 - brightPole) * sample + brightPole * low
				sample += (sample - low) * tone * 1.5
			}
			const fadeIndex = i - (trimmed - fadeLength)
			data[offset + i] =
				fadeIndex > 0
					? sample * (0.5 + 0.5 * Math.cos((Math.PI * fadeIndex) / fadeLength))
					: sample
		}
	}
	return buffer
}

const decoded = new WeakMap<BaseAudioContext, Map<string, Promise<AudioBuffer>>>()
const prepared = new WeakMap<BaseAudioContext, Map<string, Promise<AudioBuffer>>>()

const cacheFor = (
	store: WeakMap<BaseAudioContext, Map<string, Promise<AudioBuffer>>>,
	context: BaseAudioContext
) => {
	let cache = store.get(context)
	if (!cache) {
		cache = new Map()
		store.set(context, cache)
	}
	return cache
}

const remember = (
	cache: Map<string, Promise<AudioBuffer>>,
	key: string,
	pending: Promise<AudioBuffer>,
	limit: number
) => {
	cache.set(key, pending)
	if (cache.size > limit) {
		const oldest = cache.keys().next().value
		if (oldest !== undefined) {
			cache.delete(oldest)
		}
	}
	pending.catch(() => {
		if (cache.get(key) === pending) {
			cache.delete(key)
		}
	})
	return pending
}

const decodeImpulse = (context: BaseAudioContext, url: string): Promise<AudioBuffer> => {
	const cache = cacheFor(decoded, context)
	const existing = cache.get(url)
	if (existing) {
		return existing
	}
	return remember(
		cache,
		url,
		(async () => {
			const response = await fetch(url)
			if (!response.ok) {
				throw new Error(`Could not load reverb: ${response.status}`)
			}
			return context.decodeAudioData(await response.arrayBuffer())
		})(),
		8
	)
}

/**
 * Shared impulse for a space; identical options return the same AudioBuffer promise.
 * Falls back to a synthetic room when `fallback: true` and an impulse URL fails to load.
 */
export const getReverbImpulse = (
	context: BaseAudioContext,
	{
		space = SYNTHETIC_SPACE,
		length,
		tone = 0,
		preDelay = 0.012,
		baseUrl,
		fallback = false
	}: GetReverbImpulseOptions = {}
): Promise<AudioBuffer> => {
	const resolved = getReverbSpace(space, baseUrl)
	const targetLength = clamp(
		Number(length ?? resolved.length) || resolved.length,
		0.1,
		MAX_REVERB_LENGTH
	)
	const cache = cacheFor(prepared, context)
	const key = `${resolved.url ?? resolved.id}|${targetLength}|${tone}|${preDelay}`
	const existing = cache.get(key)
	if (existing) {
		return existing
	}
	return remember(
		cache,
		key,
		(async () => {
			if (!resolved.url) {
				return generateRoomImpulse(context, {
					length: targetLength,
					tone,
					preDelay
				})
			}
			try {
				return shapeImpulse(context, await decodeImpulse(context, resolved.url), {
					length: targetLength,
					tone,
					preDelay
				})
			} catch (error) {
				if (!fallback) {
					throw error
				}
				console.warn("Reverb impulse unavailable, using a synthetic room", resolved.url, error)
				return generateRoomImpulse(context, {
					length: Math.min(targetLength, 2.5),
					tone,
					preDelay
				})
			}
		})(),
		8
	)
}

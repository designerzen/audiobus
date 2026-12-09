/**
 * Guitar instruments, tunings and picking styles for the physically modelled guitar.
 * Every value here is plain data: the output posts the chosen entries to the
 * AudioWorklet, which cannot import modules.
 */

/** A resonance of the guitar body: the air cavity, top plate and back plate modes. */
export interface GuitarBodyMode {
	/** Centre frequency in Hz */
	frequency: number
	q: number
	/** Peak level relative to the string at the bridge */
	gain: number
}

export interface GuitarPickup {
	/** Distance from the bridge as a fraction of the string length */
	position: number
	/** Resonant peak of the coil's inductance against the cable capacitance, in Hz */
	frequency: number
	q: number
}

export interface GuitarModel {
	id: string
	name: string
	description: string
	/** Highest playable fret */
	frets: number
	/** Twelve-string guitars pair an octave string with each of the four lowest courses */
	twelveString?: boolean
	/** Seconds for an open A2 to decay by 60 dB; other notes scale from it */
	sustain: number
	/** 0 = dull, 1 = bright: how slowly the upper harmonics decay */
	brightness: number
	/** First-order allpass coefficient per string, low to high; negative stretches partials sharp */
	stiffness: readonly number[]
	/** Wound strings squeak when the fretting hand slides along them */
	wound: readonly boolean[]
	/** Detune of the vertical polarisation in cents, heard as a slow beat in the decay */
	polarisationDetune: number
	/** Seconds for a damped string to fall silent once the fretting hand lifts */
	release: number
	body: {
		modes: readonly GuitarBodyMode[]
		/** Level of the bridge signal heard without the body */
		direct: number
		/** Level of the body resonances */
		amount: number
		/** The top plate radiates little below this frequency in Hz */
		highpass: number
		/** Air and top plate absorb above this frequency in Hz */
		lowpass: number
	}
	pickup?: GuitarPickup
	/** Amplifier overdrive chosen with the instrument, 0 to 1 */
	drive: number
	/** Output trim so instruments play at a similar loudness */
	level: number
}

export interface GuitarTuning {
	id: string
	name: string
	/** MIDI note of each open string, lowest string first */
	notes: readonly [number, number, number, number, number, number]
}

export interface GuitarPluck {
	id: string
	name: string
	/** 0 = soft flesh, 1 = hard plectrum: sets how bright the pluck starts */
	hardness: number
	/** Breath of noise in the excitation from the pick or nail scraping the string */
	noise: number
	/** Level of the click as the pick leaves the string */
	click: number
}

const STEEL_STIFFNESS = [-0.3, -0.26, -0.2, -0.12, -0.08, -0.05] as const
const NYLON_STIFFNESS = [-0.14, -0.11, -0.08, -0.04, -0.03, -0.02] as const
const ELECTRIC_STIFFNESS = [-0.26, -0.22, -0.16, -0.1, -0.07, -0.05] as const
/** Acoustic sets wind the G string; electric sets usually leave it plain. */
const ACOUSTIC_WOUND = [true, true, true, true, false, false] as const
const NYLON_WOUND = [true, true, true, false, false, false] as const

/** Dreadnought-sized steel-string body: the Helmholtz air mode near 100 Hz, then top and back modes. */
const DREADNOUGHT: readonly GuitarBodyMode[] = [
	{ frequency: 98, q: 14, gain: 1 },
	{ frequency: 196, q: 20, gain: 0.85 },
	{ frequency: 228, q: 16, gain: 0.45 },
	{ frequency: 382, q: 22, gain: 0.4 },
	{ frequency: 468, q: 24, gain: 0.3 },
	{ frequency: 594, q: 26, gain: 0.28 },
	{ frequency: 760, q: 28, gain: 0.2 },
	{ frequency: 1020, q: 24, gain: 0.18 },
	{ frequency: 1420, q: 20, gain: 0.14 },
	{ frequency: 2050, q: 16, gain: 0.12 },
	{ frequency: 2900, q: 12, gain: 0.09 },
	{ frequency: 4100, q: 8, gain: 0.06 }
]

export const GUITAR_MODELS: readonly GuitarModel[] = [
	{
		id: "dreadnought",
		name: "Steel-string dreadnought",
		description: "Big, bright acoustic with a deep air resonance",
		frets: 20,
		sustain: 7,
		brightness: 0.72,
		stiffness: STEEL_STIFFNESS,
		wound: ACOUSTIC_WOUND,
		polarisationDetune: 0.9,
		release: 0.1,
		body: { modes: DREADNOUGHT, direct: 0.55, amount: 0.9, highpass: 70, lowpass: 9000 },
		drive: 0,
		level: 1
	},
	{
		id: "classical",
		name: "Classical nylon",
		description: "Warm, round nylon strings on a fan-braced body",
		frets: 19,
		sustain: 4.5,
		brightness: 0.4,
		stiffness: NYLON_STIFFNESS,
		wound: NYLON_WOUND,
		polarisationDetune: 0.6,
		release: 0.14,
		body: {
			modes: [
				{ frequency: 104, q: 12, gain: 1 },
				{ frequency: 208, q: 16, gain: 0.9 },
				{ frequency: 256, q: 14, gain: 0.5 },
				{ frequency: 392, q: 18, gain: 0.35 },
				{ frequency: 518, q: 20, gain: 0.3 },
				{ frequency: 640, q: 22, gain: 0.22 },
				{ frequency: 880, q: 22, gain: 0.16 },
				{ frequency: 1180, q: 20, gain: 0.12 },
				{ frequency: 1680, q: 16, gain: 0.09 },
				{ frequency: 2400, q: 12, gain: 0.06 }
			],
			direct: 0.5,
			amount: 1,
			highpass: 65,
			lowpass: 6500
		},
		drive: 0,
		level: 1.15
	},
	{
		id: "parlour",
		name: "Parlour",
		description: "Small-bodied, mid-forward acoustic for fingerstyle blues",
		frets: 19,
		sustain: 5.5,
		brightness: 0.62,
		stiffness: STEEL_STIFFNESS,
		wound: ACOUSTIC_WOUND,
		polarisationDetune: 1.1,
		release: 0.1,
		body: {
			modes: [
				{ frequency: 124, q: 12, gain: 0.9 },
				{ frequency: 236, q: 18, gain: 0.8 },
				{ frequency: 310, q: 16, gain: 0.45 },
				{ frequency: 450, q: 22, gain: 0.4 },
				{ frequency: 620, q: 24, gain: 0.3 },
				{ frequency: 840, q: 26, gain: 0.24 },
				{ frequency: 1150, q: 22, gain: 0.18 },
				{ frequency: 1620, q: 18, gain: 0.14 },
				{ frequency: 2400, q: 14, gain: 0.1 },
				{ frequency: 3400, q: 10, gain: 0.07 }
			],
			direct: 0.6,
			amount: 0.85,
			highpass: 95,
			lowpass: 8500
		},
		drive: 0,
		level: 1.05
	},
	{
		id: "twelve-string",
		name: "12-string acoustic",
		description: "Octave and unison string pairs for a shimmering chorus",
		frets: 20,
		twelveString: true,
		sustain: 6.5,
		brightness: 0.74,
		stiffness: STEEL_STIFFNESS,
		wound: ACOUSTIC_WOUND,
		polarisationDetune: 1,
		release: 0.1,
		body: { modes: DREADNOUGHT, direct: 0.55, amount: 0.9, highpass: 70, lowpass: 9500 },
		drive: 0,
		level: 0.8
	},
	{
		id: "archtop",
		name: "Jazz archtop",
		description: "Hollow carved top with a warm neck humbucker",
		frets: 20,
		sustain: 5,
		brightness: 0.45,
		stiffness: ELECTRIC_STIFFNESS,
		wound: ACOUSTIC_WOUND,
		polarisationDetune: 0.7,
		release: 0.12,
		body: {
			modes: [
				{ frequency: 112, q: 10, gain: 0.7 },
				{ frequency: 220, q: 14, gain: 0.6 },
				{ frequency: 340, q: 16, gain: 0.35 },
				{ frequency: 520, q: 18, gain: 0.25 },
				{ frequency: 780, q: 18, gain: 0.15 },
				{ frequency: 1300, q: 14, gain: 0.08 }
			],
			direct: 0.85,
			amount: 0.45,
			highpass: 60,
			lowpass: 5200
		},
		pickup: { position: 0.26, frequency: 2300, q: 1.2 },
		drive: 0,
		level: 0.6
	},
	{
		id: "electric-clean",
		name: "Electric clean",
		description: "Solid body with a glassy neck single coil",
		frets: 22,
		sustain: 10,
		brightness: 0.68,
		stiffness: ELECTRIC_STIFFNESS,
		wound: [true, true, true, false, false, false],
		polarisationDetune: 0.5,
		release: 0.08,
		body: {
			modes: [
				{ frequency: 180, q: 6, gain: 0.2 },
				{ frequency: 420, q: 8, gain: 0.12 }
			],
			direct: 1,
			amount: 0.3,
			highpass: 60,
			lowpass: 12000
		},
		pickup: { position: 0.25, frequency: 4300, q: 2.2 },
		drive: 0,
		level: 0.55
	},
	{
		id: "electric-crunch",
		name: "Electric crunch",
		description: "Bridge humbucker into a driven valve amplifier",
		frets: 22,
		sustain: 10,
		brightness: 0.66,
		stiffness: ELECTRIC_STIFFNESS,
		wound: [true, true, true, false, false, false],
		polarisationDetune: 0.5,
		release: 0.07,
		body: {
			modes: [
				{ frequency: 180, q: 6, gain: 0.2 },
				{ frequency: 420, q: 8, gain: 0.12 }
			],
			direct: 1,
			amount: 0.25,
			highpass: 70,
			lowpass: 12000
		},
		pickup: { position: 0.075, frequency: 2600, q: 1.6 },
		drive: 0.55,
		level: 0.75
	},
	{
		id: "electric-lead",
		name: "Electric lead",
		description: "Saturated neck humbucker for singing, sustained lines",
		frets: 24,
		sustain: 12,
		brightness: 0.6,
		stiffness: ELECTRIC_STIFFNESS,
		wound: [true, true, true, false, false, false],
		polarisationDetune: 0.4,
		release: 0.07,
		body: {
			modes: [
				{ frequency: 180, q: 6, gain: 0.2 },
				{ frequency: 420, q: 8, gain: 0.12 }
			],
			direct: 1,
			amount: 0.2,
			highpass: 80,
			lowpass: 12000
		},
		pickup: { position: 0.22, frequency: 2400, q: 1.5 },
		drive: 0.88,
		level: 0.75
	}
]

export const GUITAR_TUNINGS: readonly GuitarTuning[] = [
	{ id: "standard", name: "Standard (EADGBE)", notes: [40, 45, 50, 55, 59, 64] },
	{ id: "drop-d", name: "Drop D (DADGBE)", notes: [38, 45, 50, 55, 59, 64] },
	{ id: "half-step-down", name: "Half step down (E♭)", notes: [39, 44, 49, 54, 58, 63] },
	{ id: "dadgad", name: "DADGAD", notes: [38, 45, 50, 55, 57, 62] },
	{ id: "open-g", name: "Open G (DGDGBD)", notes: [38, 43, 50, 55, 59, 62] },
	{ id: "open-d", name: "Open D (DADF♯AD)", notes: [38, 45, 50, 54, 57, 62] },
	{ id: "open-e", name: "Open E (EBEG♯BE)", notes: [40, 47, 52, 56, 59, 64] },
	{ id: "drop-c", name: "Drop C (CGCFAD)", notes: [36, 43, 48, 53, 57, 62] },
	{ id: "baritone", name: "Baritone (BEADF♯B)", notes: [35, 40, 45, 50, 54, 59] }
]

export const GUITAR_PLUCKS: readonly GuitarPluck[] = [
	{ id: "pick", name: "Plectrum", hardness: 0.85, noise: 0.3, click: 1 },
	{ id: "fingers", name: "Fingers", hardness: 0.45, noise: 0.15, click: 0.3 },
	{ id: "thumb", name: "Thumb", hardness: 0.2, noise: 0.08, click: 0.1 }
]

export const GUITAR_STRUM_DIRECTIONS = [
	{ id: "down", name: "Down" },
	{ id: "up", name: "Up" },
	{ id: "alternate", name: "Alternate" }
] as const
export type GuitarStrumDirection = (typeof GUITAR_STRUM_DIRECTIONS)[number]["id"]

/** -1 lets the fretting hand follow the music; other values pin it to a fret. */
export const GUITAR_HAND_POSITIONS = [
	{ value: -1, name: "Follow the music" },
	{ value: 0, name: "Open position" },
	{ value: 2, name: "2nd fret" },
	{ value: 3, name: "3rd fret" },
	{ value: 5, name: "5th fret" },
	{ value: 7, name: "7th fret" },
	{ value: 9, name: "9th fret" },
	{ value: 12, name: "12th fret" }
] as const

export const findGuitarModel = (id: unknown): GuitarModel =>
	GUITAR_MODELS.find((model) => model.id === id) ?? GUITAR_MODELS[0]
export const findGuitarTuning = (id: unknown): GuitarTuning =>
	GUITAR_TUNINGS.find((tuning) => tuning.id === id) ?? GUITAR_TUNINGS[0]
export const findGuitarPluck = (id: unknown): GuitarPluck =>
	GUITAR_PLUCKS.find((pluck) => pluck.id === id) ?? GUITAR_PLUCKS[0]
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
	/** Distance from the bridge as a fraction of the open string length */
	position: number
	/** Resonant peak of the coil's inductance against the cable capacitance, in Hz */
	frequency: number
	q: number
	/** Humbuckers sense a wider window of the string, softening the highest overtones */
	humbucker?: boolean
}

export interface GuitarCabinet {
	/** Speaker low-end rolloff frequency in Hz */
	lowCut: number
	/** Speaker cone high-end rolloff frequency in Hz */
	highCut: number
	/** Mid/presence peak frequency in Hz */
	presence: number
	/** Presence peak gain (0 = flat, 0.5 = bright chime) */
	presenceGain: number
	/** Enclosure resonance (Hz), cone breakup (Hz) and signed rear reflection */
	resonance: number
	breakup: number
	reflection: number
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
	/** Subtle fret-buzz rattle on hard plucks, 0 to 1 */
	buzz: number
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
		/** Low-frequency woody thump when the pick strikes, 0 to 1 */
		thump: number
	}
	pickup?: GuitarPickup
	/** Guitar amplifier speaker cabinet; electric guitars play through this even when clean */
	cabinet?: GuitarCabinet
	/** Amplifier overdrive chosen with the instrument, 0 to 1 */
	drive: number
	/** Default room or spring reverb mix, 0 to 1 */
	reverb: number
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

/** Dreadnought-sized steel-string body: Helmholtz air mode near 98 Hz, main top (196 Hz), then broader plate modes. */
const DREADNOUGHT: readonly GuitarBodyMode[] = [
	{ frequency: 98, q: 11, gain: 1 },
	{ frequency: 196, q: 14, gain: 0.85 },
	{ frequency: 232, q: 11, gain: 0.48 },
	{ frequency: 382, q: 13, gain: 0.4 },
	{ frequency: 472, q: 14, gain: 0.32 },
	{ frequency: 605, q: 14, gain: 0.28 },
	{ frequency: 780, q: 13, gain: 0.22 },
	{ frequency: 1050, q: 11, gain: 0.19 },
	{ frequency: 1460, q: 9, gain: 0.15 },
	{ frequency: 2100, q: 8, gain: 0.13 },
	{ frequency: 2950, q: 7, gain: 0.1 },
	{ frequency: 4200, q: 5, gain: 0.07 }
]

const SOLID_BODY_MODES: readonly GuitarBodyMode[] = [
	{ frequency: 180, q: 5, gain: 0.18 },
	{ frequency: 420, q: 6, gain: 0.12 }
]

const COMBO_CAB: GuitarCabinet = {
	lowCut: 78,
	highCut: 5000,
	presence: 2400,
	presenceGain: 0.35,
	resonance: 112,
	breakup: 3650,
	reflection: -0.13
}
const STACK_CAB: GuitarCabinet = {
	lowCut: 88,
	highCut: 4300,
	presence: 2100,
	presenceGain: 0.45,
	resonance: 128,
	breakup: 3150,
	reflection: 0.16
}
const JAZZ_CAB: GuitarCabinet = {
	lowCut: 68,
	highCut: 3900,
	presence: 1600,
	presenceGain: 0.15,
	resonance: 95,
	breakup: 2800,
	reflection: -0.08
}

export const GUITAR_CABINETS = [
	{ id: "auto", name: "Instrument default", cabinet: undefined },
	{ id: "combo", name: "Open-back combo", cabinet: COMBO_CAB },
	{ id: "stack", name: "Closed 4×12", cabinet: STACK_CAB },
	{ id: "jazz", name: "Jazz combo", cabinet: JAZZ_CAB }
] as const
export type GuitarCabinetId = (typeof GUITAR_CABINETS)[number]["id"]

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
		buzz: 0.25,
		body: {
			modes: DREADNOUGHT,
			direct: 0.55,
			amount: 0.9,
			highpass: 68,
			lowpass: 9500,
			thump: 0.55
		},
		drive: 0,
		reverb: 0.22,
		level: 1
	},
	{
		id: "classical",
		name: "Classical nylon",
		description: "Warm, round nylon strings on a fan-braced body",
		frets: 19,
		sustain: 4.5,
		brightness: 0.42,
		stiffness: NYLON_STIFFNESS,
		wound: NYLON_WOUND,
		polarisationDetune: 0.6,
		release: 0.14,
		buzz: 0.12,
		body: {
			modes: [
				{ frequency: 104, q: 10, gain: 1 },
				{ frequency: 208, q: 12, gain: 0.9 },
				{ frequency: 256, q: 10, gain: 0.52 },
				{ frequency: 392, q: 12, gain: 0.36 },
				{ frequency: 518, q: 12, gain: 0.3 },
				{ frequency: 640, q: 12, gain: 0.24 },
				{ frequency: 880, q: 10, gain: 0.18 },
				{ frequency: 1180, q: 9, gain: 0.14 },
				{ frequency: 1680, q: 8, gain: 0.1 },
				{ frequency: 2450, q: 6, gain: 0.07 }
			],
			direct: 0.5,
			amount: 1,
			highpass: 65,
			lowpass: 6800,
			thump: 0.65
		},
		drive: 0,
		reverb: 0.28,
		level: 1.15
	},
	{
		id: "flamenco",
		name: "Flamenco nylon",
		description: "Bright, percussive cypress-bodied nylon with lively fret bite",
		frets: 19,
		sustain: 3.4,
		brightness: 0.64,
		stiffness: NYLON_STIFFNESS,
		wound: NYLON_WOUND,
		polarisationDetune: 0.85,
		release: 0.11,
		buzz: 0.55,
		body: {
			modes: [
				{ frequency: 114, q: 9, gain: 0.85 },
				{ frequency: 224, q: 12, gain: 0.82 },
				{ frequency: 288, q: 11, gain: 0.5 },
				{ frequency: 430, q: 13, gain: 0.42 },
				{ frequency: 610, q: 12, gain: 0.34 },
				{ frequency: 920, q: 11, gain: 0.28 },
				{ frequency: 1380, q: 9, gain: 0.22 },
				{ frequency: 2050, q: 8, gain: 0.18 },
				{ frequency: 3100, q: 6, gain: 0.12 }
			],
			direct: 0.62,
			amount: 0.9,
			highpass: 85,
			lowpass: 8200,
			thump: 0.75
		},
		drive: 0,
		reverb: 0.2,
		level: 1.1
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
		buzz: 0.3,
		body: {
			modes: [
				{ frequency: 124, q: 10, gain: 0.9 },
				{ frequency: 236, q: 13, gain: 0.82 },
				{ frequency: 310, q: 11, gain: 0.48 },
				{ frequency: 450, q: 13, gain: 0.42 },
				{ frequency: 620, q: 13, gain: 0.32 },
				{ frequency: 840, q: 12, gain: 0.26 },
				{ frequency: 1150, q: 10, gain: 0.2 },
				{ frequency: 1620, q: 9, gain: 0.15 },
				{ frequency: 2400, q: 7, gain: 0.11 },
				{ frequency: 3400, q: 6, gain: 0.08 }
			],
			direct: 0.6,
			amount: 0.85,
			highpass: 92,
			lowpass: 8800,
			thump: 0.5
		},
		drive: 0,
		reverb: 0.2,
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
		buzz: 0.2,
		body: {
			modes: DREADNOUGHT,
			direct: 0.55,
			amount: 0.9,
			highpass: 70,
			lowpass: 9800,
			thump: 0.5
		},
		drive: 0,
		reverb: 0.26,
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
		buzz: 0.1,
		body: {
			modes: [
				{ frequency: 112, q: 8, gain: 0.7 },
				{ frequency: 220, q: 11, gain: 0.6 },
				{ frequency: 340, q: 12, gain: 0.35 },
				{ frequency: 520, q: 11, gain: 0.25 },
				{ frequency: 780, q: 10, gain: 0.15 },
				{ frequency: 1300, q: 8, gain: 0.08 }
			],
			direct: 0.85,
			amount: 0.45,
			highpass: 60,
			lowpass: 5400,
			thump: 0.3
		},
		pickup: { position: 0.26, frequency: 2300, q: 1.15, humbucker: true },
		cabinet: JAZZ_CAB,
		drive: 0,
		reverb: 0.22,
		level: 0.65
	},
	{
		id: "electric-clean",
		name: "Electric clean",
		description: "Solid body with a glassy neck single coil and open-back combo",
		frets: 22,
		sustain: 10,
		brightness: 0.68,
		stiffness: ELECTRIC_STIFFNESS,
		wound: [true, true, true, false, false, false],
		polarisationDetune: 0.5,
		release: 0.08,
		buzz: 0.15,
		body: {
			modes: SOLID_BODY_MODES,
			direct: 1,
			amount: 0.28,
			highpass: 60,
			lowpass: 12000,
			thump: 0.12
		},
		pickup: { position: 0.25, frequency: 4300, q: 2.2 },
		cabinet: COMBO_CAB,
		drive: 0,
		reverb: 0.24,
		level: 0.6
	},
	{
		id: "electric-twang",
		name: "Electric twang",
		description: "Snappy bridge single coil for country, funk and surf",
		frets: 22,
		sustain: 9.5,
		brightness: 0.76,
		stiffness: ELECTRIC_STIFFNESS,
		wound: [true, true, true, false, false, false],
		polarisationDetune: 0.55,
		release: 0.075,
		buzz: 0.22,
		body: {
			modes: SOLID_BODY_MODES,
			direct: 1,
			amount: 0.24,
			highpass: 72,
			lowpass: 12000,
			thump: 0.1
		},
		pickup: { position: 0.085, frequency: 4600, q: 2.5 },
		cabinet: COMBO_CAB,
		drive: 0.14,
		reverb: 0.28,
		level: 0.62
	},
	{
		id: "electric-crunch",
		name: "Electric crunch",
		description: "Bridge humbucker into a driven valve amplifier and 4×12 cabinet",
		frets: 22,
		sustain: 10,
		brightness: 0.66,
		stiffness: ELECTRIC_STIFFNESS,
		wound: [true, true, true, false, false, false],
		polarisationDetune: 0.5,
		release: 0.07,
		buzz: 0.18,
		body: {
			modes: SOLID_BODY_MODES,
			direct: 1,
			amount: 0.22,
			highpass: 70,
			lowpass: 12000,
			thump: 0.08
		},
		pickup: { position: 0.075, frequency: 2600, q: 1.5, humbucker: true },
		cabinet: STACK_CAB,
		drive: 0.55,
		reverb: 0.16,
		level: 0.52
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
		buzz: 0.12,
		body: {
			modes: SOLID_BODY_MODES,
			direct: 1,
			amount: 0.18,
			highpass: 80,
			lowpass: 12000,
			thump: 0.06
		},
		pickup: { position: 0.22, frequency: 2400, q: 1.4, humbucker: true },
		cabinet: STACK_CAB,
		drive: 0.88,
		reverb: 0.28,
		level: 0.52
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

export const GUITAR_ARTICULATIONS = [
	{ id: "normal", name: "Normal" },
	{ id: "muted", name: "Dead notes" },
	{ id: "muted-up", name: "Muted upstrokes" },
	{ id: "octave", name: "Harmonic · 12th fret" },
	{ id: "fifth", name: "Harmonic · 7th fret" },
	{ id: "double-octave", name: "Harmonic · 5th fret" }
] as const
export type GuitarArticulation = (typeof GUITAR_ARTICULATIONS)[number]["id"]

/** How overlapping notes on the same string connect without re-picking. */
export const GUITAR_LEGATO_MODES = [
	{ id: "off", name: "Re-pick every note" },
	{ id: "hammer", name: "Hammer-on / pull-off" },
	{ id: "slide", name: "Slide" }
] as const
export type GuitarLegatoMode = (typeof GUITAR_LEGATO_MODES)[number]["id"]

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
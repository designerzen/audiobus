// Device metadata must not import transformer implementations.
export const ID_MIDI_TRANSFORMER = "MIDITransformer"
export const ID_ENSEMBLE = "Ensemble"
export const ID_GROOVE = "Groove"
export const ID_EXPRESSIVE_PERFORMANCE = "Expressive-Performance"
export const ID_PROGRESSION_STEPPER = "Progression-Stepper"
export const ID_HARMONIC_BRIDGE = "Harmonic-Bridge"
export const ID_CADENCE_WEAVER = "Cadence-Weaver"
export const ID_KEY_TRAVELLER = "Key-Traveller"
export const ID_TENSION_ARC = "Tension-Arc"
export const ID_MELODIC_MEDIATOR = "Melodic-Mediator"
export const ID_AI_IMPROV = "AI-Improv"
export const ID_AI_MELODY = "AI-Melody"
export const ID_AI_DRUMS = "AI-Drums"
export const ID_AI_MELODY_VARIATION = "AI-Melody-Variation"
export const ID_AI_TRIO_VARIATION = "AI-Trio-Variation"
export const ID_CHORD_BLOOM = "Chord-Bloom"
export const ID_MELODY_SHADOW = "Melody-Shadow"
export const ID_CONTOUR_DYNAMICS = "Contour-Dynamics"
export const ID_RHYTHM_WEAVE = "Rhythm-Weave"
export const ID_REGISTER_ORBIT = "Register-Orbit"
export const ID_RANDOM_SAMPLER = "Random-Sampler"
export const ID_TOPOGRAPHIC_DRUMS = "Topographic-Drums"
export const ID_BERNOULLI_GATE = "Bernoulli-Gate"
export const ID_CHORD_TRACK = "Shared-Chord-Track"
export const ID_IMPROV_PARTNER = "Improvisation-Partner"
export const ID_SCALE_EXPLORER = "Scale-Explorer"
export const ID_BROWSER_AI = "Browser-AI-Harmony"
export const ID_VELOCITY_SHAPER = "Velocity-Shaper"
export const ID_STRUMMER = "Strummer"
export const ID_HARP = "Harp"
export const ID_SLOP = "Slop"
export const ID_CHORD_PATTERN = "Chord-Pattern"
export const ID_PROBABILITY_GATE = "Probability-Gate"
export const ID_NOTE_MAPPER = "Note-Mapper"
export const ID_LATCH = "Latch"
export const ID_EUCLIDEAN_GATE = "Euclidean-Gate"
export const ID_VOICE_LEADER = "Voice-Leader"
export const ID_CC_ANIMATOR = "CC-Animator"
export const ID_ORNAMENTER = "Ornamenter"
export const ID_PHRASE_RECOMBINER = "Phrase-Recombiner"
export const ID_LEGATO = "Legato"
export const ID_CC_MAPPER = "CC-Mapper"
export const ID_PITCH_MIRROR = "Pitch-Mirror"
export const ID_INTERVAL_STACK = "Interval-Stack"
export const ID_NOTE_BOUNCER = "Note-Bouncer"
export const ID_RELEASE_TRIGGER = "Release-Trigger"
export const ID_POLYPHONY_LIMITER = "Polyphony-Limiter"
export const ID_NOTE_ROUTER = "Note-Router"
export const ID_CHANNEL_ALLOCATOR = "Channel-Allocator"
export const ID_CC_STEPPER = "CC-Stepper"
export const ID_MPE_ENCODER = "MPE-Encoder"
export const ID_MPE_DECODER = "MPE-Decoder"
export const ID_MIDI_PROTOCOL = "MIDI-Protocol"
export const ID_MAGENTA = "Magenta-Melody"
export const ID_ARPEGGIATOR = "Arpeggiator"
export const ID_CHANNELER = "Channeler"
export const ID_CHORDIFIER = "Chordifier"
export const ID_CONSTRICTOR = "Constrictor"
export const ID_EMOJI = "Moodifier"
export const ID_FILTER = "Filter"
export const ID_HARMONISER = "Harmoniser"
export const ID_MICROTONALITY = "Micro-Tonality"
export const ID_MIDI_FILE_PLAYER = "MIDI-File-Player"
export const ID_NOTE_SHORTENER = "Note-Shortener"
export const ID_NOTE_REPEATER = "Note-Repeater"
export const ID_NOTE_REVERB = "Note-Reverb"
export const ID_NOTE_DELAY = "Note-Delay"
export const ID_QUANTISE = "Quantiser"
export const ID_RANDOMISER = "Randomiser"
export const ID_TIMING_HUMANISER = "TimingHumaniser"
export const ID_VIBRATOR = "Vibrator"
export const ID_TRANSPOSER = "Transposer"

export const TRANSFORMER_TYPE = {
	ID_MIDI_TRANSFORMER,
	ID_ENSEMBLE,
	ID_GROOVE,
	ID_EXPRESSIVE_PERFORMANCE,
	ID_PROGRESSION_STEPPER,
	ID_HARMONIC_BRIDGE,
	ID_CADENCE_WEAVER,
	ID_KEY_TRAVELLER,
	ID_TENSION_ARC,
	ID_MELODIC_MEDIATOR,
	ID_AI_IMPROV,
	ID_AI_MELODY,
	ID_AI_DRUMS,
	ID_AI_MELODY_VARIATION,
	ID_AI_TRIO_VARIATION,
	ID_CHORD_BLOOM,
	ID_MELODY_SHADOW,
	ID_CONTOUR_DYNAMICS,
	ID_RHYTHM_WEAVE,
	ID_REGISTER_ORBIT,
	ID_RANDOM_SAMPLER,
	ID_TOPOGRAPHIC_DRUMS,
	ID_BERNOULLI_GATE,
	ID_CHORD_TRACK,
	ID_IMPROV_PARTNER,
	ID_SCALE_EXPLORER,
	ID_BROWSER_AI,
	ID_VELOCITY_SHAPER,
	ID_STRUMMER,
	ID_HARP,
	ID_SLOP,
	ID_CHORD_PATTERN,
	ID_PROBABILITY_GATE,
	ID_NOTE_MAPPER,
	ID_LATCH,
	ID_EUCLIDEAN_GATE,
	ID_VOICE_LEADER,
	ID_CC_ANIMATOR,
	ID_ORNAMENTER,
	ID_PHRASE_RECOMBINER,
	ID_LEGATO,
	ID_CC_MAPPER,
	ID_PITCH_MIRROR,
	ID_INTERVAL_STACK,
	ID_NOTE_BOUNCER,
	ID_RELEASE_TRIGGER,
	ID_POLYPHONY_LIMITER,
	ID_NOTE_ROUTER,
	ID_CHANNEL_ALLOCATOR,
	ID_CC_STEPPER,
	ID_MPE_ENCODER,
	ID_MPE_DECODER,
	ID_MIDI_PROTOCOL,
	ID_MAGENTA,
	ID_ARPEGGIATOR,
	ID_CHANNELER,
	ID_CHORDIFIER,
	ID_CONSTRICTOR,
	ID_EMOJI,
	ID_FILTER,
	ID_HARMONISER,
	ID_MICROTONALITY,
	ID_MIDI_FILE_PLAYER,
	ID_NOTE_SHORTENER,
	ID_NOTE_REPEATER,
	ID_NOTE_REVERB,
	ID_NOTE_DELAY,
	ID_QUANTISE,
	ID_RANDOMISER,
	ID_TIMING_HUMANISER,
	ID_VIBRATOR,
	ID_TRANSPOSER
}

export const TRANSFORMERS = Object.values(TRANSFORMER_TYPE)
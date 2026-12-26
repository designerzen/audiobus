import {
	DEFAULT_DRUM_COMPRESSOR_SETTINGS,
	type DrumCompressorSettings
} from "../../effects/drum-compressor.ts"
import {
	DEFAULT_PERCUSSION_PANNING_PRESET,
	type PercussionPanningPresetId
} from "../../instruments/percussion/percussion-stereo.ts"
import {
	DEFAULT_DRUM_KIT_PRESET,
	type DrumKitPresetId
} from "../../instruments/percussion/drum-kits.ts"

export const DRUM_GENRES = {
	percussion: {
		title: "World, acoustic & percussion",
		grooves: [
			"percussion-colours",
			"electronic-percussion",
			"sleigh-ride",
			"rachenitsa-7-8",
			"karsilama-9-8",
			"maqsum",
			"samai-thaqil",
			"tintal-16",
			"bulerias-12",
			"persian-classical-inspired",
			"qawwali-inspired",
			"gamelan-inspired",
			"japanese-koto-inspired",
			"chinese-guzheng-inspired",
			"korean-folk-inspired",
			"irish-jig-inspired",
			"klezmer-inspired",
			"classical-piano",
			"baroque-counterpoint",
			"romantic-piano",
			"ragtime",
			"bluegrass"
		]
	},
	funk: {
		title: "Funk & soul",
		grooves: [
			"funky-drummer",
			"think",
			"hot-pants",
			"impeach-president",
			"synthetic-substitution",
			"soul-pride",
			"cold-sweat",
			"ashleys-roachclip",
			"motown",
			"back-to-life",
			"bo-diddley",
			"purdie-shuffle",
			"mardi-gras",
			"simple-song",
			"handclapping-song",
			"funky-mule"
		]
	},
	breaks: {
		title: "Breakbeats & hip-hop",
		grooves: ["amen", "apache-break", "levee-break", "drum-and-bass", "hip-hop"]
	},
	electronic: {
		title: "Electronic & dance",
		grooves: [
			"electro",
			"disco",
			"disco-house",
			"synth-pop",
			"synthwave",
			"uk-garage",
			"dubstep",
			"breakstep",
			"trap",
			"footwork",
			"garage-triplets",
			"trap-sextuplets",
			"jungle-32-fill",
			"dubstep-triplet-roll"
		]
	},
	latin: {
		title: "Latin & Caribbean",
		grooves: [
			"samba",
			"bossa-nova",
			"salsa-mambo",
			"son-montuno",
			"son-clave-3-2",
			"son-clave-2-3",
			"cha-cha",
			"rumba-guaguanco",
			"cumbia",
			"latin-electro",
			"727-latin-box",
			"tango",
			"argentine-tango",
			"merengue",
			"calypso",
			"soca"
		]
	},
	reggae: {
		title: "Reggae & African",
		grooves: [
			"reggae",
			"afrobeat",
			"ewe-bell-12",
			"highlife",
			"soukous",
			"mbalax",
			"ethio-jazz",
			"amapiano",
			"gnawa-inspired",
			"rai-inspired"
		]
	},
	jazz: { title: "Jazz & blues", grooves: ["jazz-swing", "blues-shuffle"] },
	rock: { title: "Rock", grooves: ["rock", "punk-rock"] },
	transitions: {
		title: "Builds & transitions",
		grooves: [
			"performance-crescendo",
			"performance-bridge",
			"performance-snare-roll",
			"performance-breakdown",
			"performance-drop"
		]
	}
} as const

export type DrumGenre = keyof typeof DRUM_GENRES

export interface DrumAccompanimentSettings extends DrumCompressorSettings {
	genre: DrumGenre
	groove: string
	tuningNote: number
	decay: number
	volume: number
	activityResponse: number
	energy: number
	density: number
	tension: number
	fillChance: number
	chaos: number
	swing: number
	feel: number
	snareReverb: number
	panningPreset: PercussionPanningPresetId
	kitPreset: DrumKitPresetId
	rapidPercussion: boolean
	muteKick: boolean
	muteSnare: boolean
	muteHat: boolean
	muteClap: boolean
}

export const DEFAULT_DRUM_ACCOMPANIMENT_SETTINGS: Readonly<DrumAccompanimentSettings> = {
	...DEFAULT_DRUM_COMPRESSOR_SETTINGS,
	genre: "funk",
	groove: "funky-drummer",
	tuningNote: 36,
	decay: 1,
	volume: 0.55,
	activityResponse: 0.35,
	energy: 0.6,
	density: 0.5,
	tension: 0.2,
	fillChance: 0.3,
	chaos: 0.1,
	swing: 0,
	feel: 1,
	snareReverb: 0.18,
	panningPreset: DEFAULT_PERCUSSION_PANNING_PRESET,
	kitPreset: DEFAULT_DRUM_KIT_PRESET,
	rapidPercussion: false,
	muteKick: false,
	muteSnare: false,
	muteHat: false,
	muteClap: false
}
import { parseDX7Presets, type DX7Voice } from "./dx7"

/**
 * DX7 .syx banks shipped with the FM output. Sources and licences: ./banks/LICENSE.txt
 */
export interface FMBank {
	id: string
	name: string
	url: URL
}

export const FM_BANKS: readonly FMBank[] = [
	{
		id: "electric-pianos",
		name: "Pianos & electric pianos",
		url: new URL("./banks/electric-pianos.syx", import.meta.url)
	},
	{
		id: "organs-clavs",
		name: "Organs & clavinets",
		url: new URL("./banks/organs-clavs.syx", import.meta.url)
	},
	{
		id: "bells-mallets",
		name: "Bells & mallets",
		url: new URL("./banks/bells-mallets.syx", import.meta.url)
	},
	{
		id: "basses",
		name: "Basses",
		url: new URL("./banks/basses.syx", import.meta.url)
	},
	{
		id: "guitars-plucked",
		name: "Guitars & plucked",
		url: new URL("./banks/guitars-plucked.syx", import.meta.url)
	},
	{
		id: "strings-voices-pads",
		name: "Strings, voices & pads",
		url: new URL("./banks/strings-voices-pads.syx", import.meta.url)
	},
	{
		id: "brass-winds",
		name: "Brass & winds",
		url: new URL("./banks/brass-winds.syx", import.meta.url)
	},
	{
		id: "synths",
		name: "Synths & leads",
		url: new URL("./banks/synths.syx", import.meta.url)
	},
	{
		id: "drums",
		name: "Drums & percussion",
		url: new URL("./banks/drums.syx", import.meta.url)
	},
	{
		id: "effects",
		name: "Sound effects",
		url: new URL("./banks/effects.syx", import.meta.url)
	},
	{
		id: "splits",
		name: "Keyboard splits",
		url: new URL("./banks/splits.syx", import.meta.url)
	},
	{
		id: "opendx7",
		name: "OpenDX7 (Keith Adler)",
		url: new URL("./banks/opendx7.syx", import.meta.url)
	},
	{
		id: "dehli-musikk",
		name: "Dehli Musikk (Benjamin Dehli)",
		url: new URL("./banks/dehli-musikk.syx", import.meta.url)
	}
]

export const findFMBank = (id: string): FMBank | undefined =>
	FM_BANKS.find((bank) => bank.id === id)

const loaded = new Map<string, Promise<DX7Voice[]>>()

/** Fetches and decodes a shipped bank once; a failed download can be tried again. */
export const loadFMBank = (bank: FMBank): Promise<DX7Voice[]> => {
	let voices = loaded.get(bank.id)
	if (!voices) {
		voices = fetch(bank.url).then(async (response) => {
			if (!response.ok) {
				throw new Error(`${bank.name} could not be loaded (${response.status}).`)
			}
			return parseDX7Presets(await response.arrayBuffer())
		})
		voices.catch(() => loaded.delete(bank.id))
		loaded.set(bank.id, voices)
	}
	return voices
}
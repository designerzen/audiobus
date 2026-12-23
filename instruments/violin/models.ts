// The .wasm and .json files are the builds of dsp/<id>_web.dsp published on the gh-pages branch of
// https://github.com/sletz/faust-violin at 7114497 (built from main 059379d, version 0.5.0).
// To update them, copy web/dsp/ from that branch: every module must keep the same event port.

export interface ViolinModel {
	id: string
	name: string
	/** Lowest note of the instrument, its lowest open string, in concert MIDI */
	low: number
}

/** One compiled instrument, as the AudioWorklet processor receives it. */
export interface ViolinProgram {
	module: WebAssembly.Module
	/** Bytes of DSP state at the start of the module's memory */
	size: number
	/** Byte offset of each control in that state, by its path without the DSP name */
	controls: Record<string, number>
}

interface FaustItem {
	address?: string
	index?: number
	items?: FaustItem[]
}

export const VIOLIN_MODELS: ViolinModel[] = [
	{ id: "violin", name: "Violin", low: 55 },
	{ id: "viola", name: "Viola", low: 48 },
	{ id: "cello", name: "Cello", low: 36 },
	{ id: "bass", name: "Double Bass", low: 28 }
]

// Bundlers only emit assets whose URL is written out in full.
const files: Record<string, [wasm: URL, json: URL]> = {
	violin: [new URL("./violin.wasm", import.meta.url), new URL("./violin.json", import.meta.url)],
	viola: [new URL("./viola.wasm", import.meta.url), new URL("./viola.json", import.meta.url)],
	cello: [new URL("./cello.wasm", import.meta.url), new URL("./cello.json", import.meta.url)],
	bass: [new URL("./bass.wasm", import.meta.url), new URL("./bass.json", import.meta.url)]
}

const programs = new Map<string, Promise<ViolinProgram>>()

async function download(url: URL): Promise<Response> {
	const response = await fetch(url)
	if (!response.ok) {
		throw new Error(`Violin model: HTTP ${response.status}`)
	}
	return response
}

async function compile(id: string): Promise<ViolinProgram> {
	const [wasm, json] = files[id]
	const [module, description] = await Promise.all([
		download(wasm)
			.then((response) => response.arrayBuffer())
			.then((bytes) => WebAssembly.compile(bytes)),
		download(json).then((response) => response.json())
	])
	const controls: Record<string, number> = {}
	const collect = (items: FaustItem[]) => {
		for (const item of items) {
			if (item.items) {
				collect(item.items)
			} else if (item.address && Number.isInteger(item.index)) {
				controls[item.address.split("/").slice(2).join("/")] = item.index!
			}
		}
	}
	collect(description.ui)
	return { module, size: Number(description.size), controls }
}

/** Download and compile an instrument once; a failed download can be tried again. */
export function loadViolinProgram(id: string): Promise<ViolinProgram> {
	let program = programs.get(id)
	if (!program) {
		program = compile(id).catch((error) => {
			programs.delete(id)
			throw error
		})
		programs.set(id, program)
	}
	return program
}
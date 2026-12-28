export const MUTOPIA_ORIGIN = "https://www.mutopiaproject.org"
export const MUTOPIA_RAW_BASE =
	"https://raw.githubusercontent.com/MutopiaProject/MutopiaProject/master/ftp/"

export interface MutopiaPiece {
	id: number
	slug: string
	title: string
	composer: string
	path: string
	lyFile: string
	midFile: string
	style: string
	instrument: string
	opus?: string
	license: string
}

export interface MutopiaCatalogue {
	source: string
	repository: string
	updatedAt: string
	pieces: MutopiaPiece[]
}

export interface MutopiaSearch {
	results: MutopiaPiece[]
	total: number
	pageTotal: number
}

/** Human-readable Mutopia piece page on mutopiaproject.org. */
export const mutopiaPieceUrl = (id: number): string =>
	`${MUTOPIA_ORIGIN}/cgibin/piece-info.cgi?id=${id}`

/** Direct MIDI file URL on mutopiaproject.org (best for Electron/native or direct download). */
export const mutopiaMidiUrl = (piece: Pick<MutopiaPiece, "path" | "midFile">): string =>
	`${MUTOPIA_ORIGIN}/ftp/${piece.path}/${piece.midFile}`

/**
 * CORS-enabled raw LilyPond source URL on GitHub for single-file .ly pieces.
 * Returns undefined for multi-file -lys.zip packages.
 */
export const mutopiaLilyPondUrl = (
	piece: Pick<MutopiaPiece, "path" | "lyFile">
): string | undefined =>
	/\.i?ly$/i.test(piece.lyFile) ? `${MUTOPIA_RAW_BASE}${piece.path}/${piece.lyFile}` : undefined

/**
 * Best browser-playable URL for a Mutopia piece: prefers the CORS-enabled GitHub Raw .ly
 * source (parsed directly by Harmoneasy's LilyPond importer), falling back to the .mid URL.
 */
export const mutopiaPlayableUrl = (
	piece: Pick<MutopiaPiece, "path" | "lyFile" | "midFile">
): string => mutopiaLilyPondUrl(piece) ?? mutopiaMidiUrl(piece)

/** Display label for a Mutopia piece. */
export const mutopiaDisplayName = (piece: Pick<MutopiaPiece, "title" | "composer">): string =>
	piece.composer ? `${piece.title} — ${piece.composer}` : piece.title

const catalogueCache = new Map<string, Promise<MutopiaCatalogue>>()

/** Load the bundled Mutopia Project catalogue snapshot. */
export function loadMutopiaCatalogue(
	base = import.meta.env?.BASE_URL ?? "/",
	fetcher: typeof fetch = fetch
): Promise<MutopiaCatalogue> {
	const url = `${base.replace(/\/?$/, "/")}midi/mutopia-catalogue.json`
	if (fetcher !== fetch) {
		return fetcher(url).then((response) => {
			if (!response.ok) {
				throw new Error("Mutopia catalogue unavailable")
			}
			return response.json() as Promise<MutopiaCatalogue>
		})
	}
	let pending = catalogueCache.get(url)
	if (!pending) {
		pending = fetch(url)
			.then((response) => {
				if (!response.ok) {
					throw new Error("Mutopia catalogue unavailable")
				}
				return response.json() as Promise<MutopiaCatalogue>
			})
			.catch((error) => {
				catalogueCache.delete(url)
				throw error
			})
		catalogueCache.set(url, pending)
	}
	return pending
}

/**
 * Search the Mutopia Project catalogue by title, composer, opus, style, or instrument.
 * All whitespace-separated query words must match (case-insensitive).
 */
export function searchMutopiaPieces(
	pieces: readonly MutopiaPiece[],
	query: string,
	page = 0,
	pageSize = 20
): MutopiaSearch {
	const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
	const matches = words.length
		? pieces.filter((piece) => {
				const haystack =
					`${piece.title} ${piece.composer} ${piece.opus ?? ""} ${piece.style} ${piece.instrument}`.toLowerCase()
				return words.every((word) => haystack.includes(word))
			})
		: [...pieces]
	const total = matches.length
	const pageTotal = Math.max(1, Math.ceil(total / pageSize))
	const start = Math.max(0, page) * pageSize
	return {
		results: matches.slice(start, start + pageSize),
		total,
		pageTotal
	}
}

/** Find a Mutopia piece by its URL slug or numeric Mutopia ID. */
export function findMutopiaPiece(
	pieces: readonly MutopiaPiece[],
	slugOrId: string
): MutopiaPiece | undefined {
	const key = slugOrId.trim().toLowerCase()
	if (!key) {
		return undefined
	}
	const numeric = /^\d+$/.test(key) ? Number(key) : NaN
	return pieces.find(
		(piece) =>
			piece.slug.toLowerCase() === key || (!Number.isNaN(numeric) && piece.id === numeric)
	)
}
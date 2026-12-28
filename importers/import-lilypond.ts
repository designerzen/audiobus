import { parseLilyPond } from "../formats/lilypond"
import { MAX_MEDIA_BYTES } from "./dropped-media"

export async function importLilyPondFile(file: File) {
	if (file.size > MAX_MEDIA_BYTES) {
		throw new Error("LilyPond file exceeds the 64 MB limit")
	}
	return parseLilyPond(await file.text(), file.name)
}
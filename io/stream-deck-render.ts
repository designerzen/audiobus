/** Shared, icon-led artwork for the screen and the exported Stream Deck keys. */
import type { DeckKey, DeckIcon } from "./stream-deck-layout"

export const KEY_IMAGE_SIZE = 144
const MAX_LABEL = 12

function hslToHex(hue: number, saturation: number, lightness: number): string {
	const s = saturation / 100,
		l = lightness / 100,
		a = s * Math.min(l, 1 - l)
	const channel = (n: number) => {
		const k = (n + hue / 30) % 12
		return Math.round((l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255)
			.toString(16)
			.padStart(2, "0")
	}
	return `#${channel(0)}${channel(8)}${channel(4)}`
}

function luminance(hex: string): number {
	const [r, g, b] = [1, 3, 5].map((index) => {
		const value = parseInt(hex.slice(index, index + 2), 16) / 255
		return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
	})
	return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG contrast, including the 7:1 enhanced threshold for normal text. */
export function contrastRatio(first: string, second: string): number {
	const a = luminance(first),
		b = luminance(second)
	return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

export function readableOn(hex: string): "#000000" | "#ffffff" {
	return contrastRatio(hex, "#000000") > contrastRatio(hex, "#ffffff") ? "#000000" : "#ffffff"
}

export interface KeyColours {
	face: string
	edge: string
	text: string
}
export function keyColours(key: DeckKey, lit: boolean): KeyColours {
	if (key.kind === "empty") {
		return { face: "#101010", edge: "#101010", text: "#ffffff" }
	}
	const text = lit ? "#000000" : "#ffffff"
	let lightness = lit ? 78 : key.active ? 26 : 20
	const colour = () =>
		key.hue < 0 ? hslToHex(0, 0, lightness) : hslToHex(key.hue, lit ? 70 : 55, lightness)
	let face = colour()
	while (contrastRatio(face, text) < 7) {
		lightness += lit ? 1 : -1
		face = colour()
	}
	return {
		face,
		text,
		edge: lit ? "#000000" : key.hue < 0 ? "#a6b3c5" : hslToHex(key.hue, 75, 78)
	}
}

const ICONS: Record<DeckIcon, string> = {
	samples:
		'<rect x="2" y="3" width="20" height="18" rx="2"/><path d="M5 12h2l2-6 3 12 3-10 2 4h2"/>',
	pads: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
	drums: '<ellipse cx="12" cy="8" rx="9" ry="4"/><path d="M3 8v9c0 5 18 5 18 0V8M6 10v9m6-7v9m6-11v9M5 1l6 5m8-5-6 5"/>',
	chords: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M7 4v16m5-16v16m5-16v16M5 5v7m5-7v7m5-7v7"/>',
	notes: '<path d="M9 17V5l12-3v12M9 8l12-3"/><ellipse cx="5.5" cy="18" rx="3.5" ry="3"/><ellipse cx="17.5" cy="15" rx="3.5" ry="3"/>',
	home: '<path d="M2 11 12 2l10 9M5 9v13h14V9M10 22v-8h4v8"/>',
	stop: '<rect x="4" y="4" width="16" height="16" rx="2"/>',
	guide: '<path d="M12 5C7 1 2 4 2 4v16s5-3 10 1c5-4 10-1 10-1V4s-5-3-10 1v16M5 8l4 1m6 0 4-1M5 12l4 1m6 0 4-1"/>',
	up: '<path d="m4 12 8-8 8 8M12 4v17"/>',
	down: '<path d="m4 12 8 8 8-8M12 3v17"/>'
}

export function deckIconSvg(icon: DeckIcon, colour = "currentColor"): string {
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${colour}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[icon]}</svg>`
}

const escapeXml = (value: string) =>
	value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`)
export function keySvg(key: DeckKey, lit = false, size = KEY_IMAGE_SIZE): string {
	const { face, edge, text } = keyColours(key, lit)
	const label = key.label.slice(0, MAX_LABEL),
		fontSize = label.length > 6 ? 22 : label.length > 4 ? 27 : 34
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 144 144">
<rect width="144" height="144" rx="16" fill="${face}"/>
<rect x="3" y="3" width="138" height="138" rx="13" fill="none" stroke="${edge}" stroke-width="${lit || key.active ? 5 : 2}"/>
${key.icon ? `<g transform="translate(48 15) scale(2)" fill="none" stroke="${text}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[key.icon]}</g>` : ""}
${key.active ? `<circle cx="15" cy="15" r="5" fill="${text}"/>` : ""}
${label ? `<text x="72" y="${key.sub ? 96 : 108}" font-family="IBM Plex Sans Condensed, Arial, Helvetica, sans-serif" font-size="${fontSize}" font-weight="600" text-anchor="middle" fill="${text}">${escapeXml(label)}</text>` : ""}
${key.sub ? `<text x="72" y="124" font-family="IBM Plex Sans Condensed, Arial, Helvetica, sans-serif" font-size="22" text-anchor="middle" fill="${text}">${escapeXml(key.sub.slice(0, MAX_LABEL))}</text>` : ""}
</svg>`
}

export function svgDataUrl(svg: string): string {
	return `data:image/svg+xml;charset=utf8,${encodeURIComponent(svg)}`
}
export function keyDescription(key: DeckKey): string {
	return key.kind === "empty" ? "Unused key" : [key.label, key.sub].filter(Boolean).join(" ")
}
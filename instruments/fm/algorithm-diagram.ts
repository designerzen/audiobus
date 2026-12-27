import type { DX7Voice } from "./dx7"
import type { FMPatch } from "./presets"

export type FMDiagramPatch = FMPatch | DX7Voice

const SVG_NS = "http://www.w3.org/2000/svg"
const STYLE_ID = "fm-algorithm-diagram-style"

const LFO_WAVES = ["Tri", "Saw↓", "Saw↑", "Square", "Sine", "S&H"] as const

// DX7 algorithm topology matching processor.js (operators 1..6; backward edge = feedback).
const FM_ALGORITHM_INPUTS = [
	["2", "", "4", "5", "6", "6"],
	["2", "2", "4", "5", "6", ""],
	["2", "3", "", "5", "6", "6"],
	["2", "3", "", "5", "6", "4"],
	["2", "", "4", "", "6", "6"],
	["2", "", "4", "", "6", "5"],
	["2", "", "45", "", "6", "6"],
	["2", "", "45", "4", "6", ""],
	["2", "2", "45", "", "6", ""],
	["2", "3", "3", "56", "", ""],
	["2", "3", "", "56", "", "6"],
	["2", "2", "456", "", "", ""],
	["2", "", "456", "", "", "6"],
	["2", "", "4", "56", "", "6"],
	["2", "2", "4", "56", "", ""],
	["235", "", "4", "", "6", "6"],
	["235", "2", "4", "", "6", ""],
	["234", "", "3", "5", "6", ""],
	["2", "3", "", "6", "6", "6"],
	["3", "3", "3", "56", "", ""],
	["3", "3", "3", "6", "6", ""],
	["2", "", "6", "6", "6", "6"],
	["", "3", "", "6", "6", "6"],
	["", "", "6", "6", "6", "6"],
	["", "", "", "6", "6", "6"],
	["", "3", "", "56", "", "6"],
	["", "3", "3", "56", "", ""],
	["2", "", "4", "5", "5", ""],
	["", "", "4", "", "6", "6"],
	["", "", "4", "5", "5", ""],
	["", "", "", "", "6", "6"],
	["", "", "", "", "", "6"]
].map((inputs) => {
	const matrix = inputs.map((row) => [...row].map((value) => Number(value) - 1))
	const modulators = new Set(
		matrix.flatMap((row, target) => row.filter((source) => source > target))
	)
	const carriers = [0, 1, 2, 3, 4, 5].filter((op) => !modulators.has(op))
	return { matrix, carriers }
})

const DIAGRAM_CSS = `
.fm-patch-bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.65rem 1rem;padding:.55rem .75rem;border:1px solid var(--col-line,var(--ag-border));border-radius:var(--radius-md,8px);background:var(--col-surface-sunken,var(--ag-surface))}
.fm-patch-overview{display:flex;align-items:center;gap:.75rem;min-inline-size:0;flex:1 1 16rem}
.fm-algo-svg{flex:0 0 auto;inline-size:9.5rem;block-size:3.5rem;overflow:visible}
.fm-algo-edge{stroke:var(--ag-text-muted);stroke-width:1.25;fill:none;opacity:.75}
.fm-algo-fb{stroke:var(--ag-accent);stroke-width:1.25;stroke-dasharray:2.5 1.5;fill:none;opacity:.9}
.fm-algo-op rect{fill:var(--ag-surface-muted);stroke:var(--ag-control-border);stroke-width:1.2}
.fm-algo-op.is-carrier rect{fill:var(--ag-accent-soft);stroke:var(--ag-accent);stroke-width:1.5}
.fm-algo-op.is-silent{opacity:.35}
.fm-algo-op text{fill:var(--ag-text);font-size:8.5px;font-weight:700;text-anchor:middle;dominant-baseline:central;font-family:var(--ag-font-body)}
.fm-patch-meta{display:grid;gap:.15rem;min-inline-size:0;font-size:var(--text-xs,.75rem);color:var(--ag-text-muted)}
.fm-patch-meta strong{color:var(--ag-text);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fm-patch-actions{display:flex;flex-wrap:wrap;gap:.4rem;align-items:center}
.fm-patch-actions button{padding:.35rem .65rem;font-size:var(--text-xs,.78rem);border:1px solid var(--ag-control-border);border-radius:var(--ag-radius-control,6px);background:var(--ag-surface-muted);color:var(--ag-text);cursor:pointer}
.fm-patch-actions button:hover{border-color:var(--ag-accent)}
.fm-patch-actions button:focus-visible{outline:var(--ag-focus-width,2px) solid var(--ag-accent);outline-offset:var(--ag-focus-offset,2px)}
.device-panel.is-drop-target{outline:2px dashed var(--ag-accent);outline-offset:4px}
.fm-hint{font-size:var(--text-xs,.75rem);color:var(--ag-text-muted);margin:0}
`

function installDiagramStyle(): void {
	if (typeof document === "undefined" || document.getElementById(STYLE_ID)) {
		return
	}
	const style = document.createElement("style")
	style.id = STYLE_ID
	style.textContent = DIAGRAM_CSS
	document.head.append(style)
}

function svgEl<K extends keyof SVGElementTagNameMap>(
	tag: K,
	attrs: Record<string, string | number> = {}
): SVGElementTagNameMap[K] {
	const node = document.createElementNS(SVG_NS, tag)
	for (const [key, value] of Object.entries(attrs)) {
		node.setAttribute(key, String(value))
	}
	return node
}

function isOperatorSilent(patch: FMDiagramPatch, index: number): boolean {
	const op = patch.operators[index]
	if (!op) {
		return true
	}
	if ("gain" in op && typeof op.gain === "number") {
		return op.gain <= 0 || op.output <= 0
	}
	return op.output <= 0
}

/** Computes topological (row, col) positions for operators 0..5 in a DX7 algorithm. */
function layoutOperators(algorithm: number): {
	positions: { x: number; y: number }[]
	width: number
	height: number
} {
	const { matrix } = FM_ALGORITHM_INPUTS[algorithm] ?? FM_ALGORITHM_INPUTS[0]
	const depth = [0, 0, 0, 0, 0, 0]
	for (let pass = 0; pass < 6; pass++) {
		for (let target = 0; target < 6; target++) {
			for (const source of matrix[target]) {
				if (source > target) {
					depth[source] = Math.max(depth[source], depth[target] + 1)
				}
			}
		}
	}
	const maxDepth = Math.max(...depth)
	const rows: number[][] = Array.from({ length: maxDepth + 1 }, () => [])
	for (let op = 0; op < 6; op++) {
		rows[depth[op]].push(op)
	}
	const width = 152
	const height = 56
	const padX = 16
	const padY = 10
	const positions = Array.from({ length: 6 }, () => ({ x: 0, y: 0 }))
	for (let d = 0; d <= maxDepth; d++) {
		const row = rows[d]
		const y = maxDepth === 0 ? height / 2 : height - padY - (d / maxDepth) * (height - padY * 2)
		const step = row.length === 1 ? 0 : (width - padX * 2) / (row.length - 1)
		row.forEach((op, idx) => {
			positions[op] = {
				x: row.length === 1 ? width / 2 : padX + idx * step,
				y
			}
		})
	}
	return { positions, width, height }
}

/** Renders a live 6-operator FM algorithm SVG diagram and patch summary readout. */
export function createFMAlgorithmDisplay(): {
	element: HTMLElement
	update: (patch: FMDiagramPatch) => void
} {
	installDiagramStyle()
	const element = document.createElement("div")
	element.className = "fm-patch-overview"

	const svg = svgEl("svg", {
		class: "fm-algo-svg",
		viewBox: "0 0 152 56",
		role: "img",
		"aria-label": "FM algorithm routing"
	})
	const meta = document.createElement("div")
	meta.className = "fm-patch-meta"
	const headline = document.createElement("strong")
	const detail = document.createElement("span")
	meta.append(headline, detail)
	element.append(svg, meta)

	const update = (patch: FMDiagramPatch) => {
		const algoIndex = Math.max(0, Math.min(31, patch.algorithm ?? 0))
		const { matrix, carriers } = FM_ALGORITHM_INPUTS[algoIndex]
		const carrierSet = new Set(carriers)
		const { positions } = layoutOperators(algoIndex)
		const boxW = 16
		const boxH = 12

		svg.replaceChildren()
		svg.setAttribute(
			"aria-label",
			`Algorithm ${algoIndex + 1}, ${carriers.length} ${carriers.length === 1 ? "carrier" : "carriers"}, feedback ${patch.feedback}`
		)

		// Modulation edges (source -> target) and feedback loop (source <= target).
		for (let target = 0; target < 6; target++) {
			for (const source of matrix[target]) {
				const from = positions[source]
				const to = positions[target]
				if (source > target) {
					const line = svgEl("line", {
						class: "fm-algo-edge",
						x1: from.x,
						y1: from.y + boxH / 2,
						x2: to.x,
						y2: to.y - boxH / 2
					})
					svg.append(line)
				} else if (patch.feedback > 0) {
					const d =
						source === target
							? `M ${from.x + boxW / 2} ${from.y - 2} C ${from.x + boxW / 2 + 12} ${from.y - 12}, ${from.x + boxW / 2 + 12} ${from.y + 12}, ${from.x + boxW / 2} ${from.y + 2}`
							: `M ${from.x + boxW / 2} ${from.y} C ${Math.max(from.x, to.x) + 18} ${from.y}, ${Math.max(from.x, to.x) + 18} ${to.y}, ${to.x + boxW / 2} ${to.y}`
					svg.append(svgEl("path", { class: "fm-algo-fb", d }))
				}
			}
		}

		// Operator nodes 1..6.
		for (let op = 0; op < 6; op++) {
			const { x, y } = positions[op]
			const g = svgEl("g", {
				class: `fm-algo-op${carrierSet.has(op) ? " is-carrier" : ""}${isOperatorSilent(patch, op) ? " is-silent" : ""}`
			})
			g.append(
				svgEl("rect", {
					x: x - boxW / 2,
					y: y - boxH / 2,
					width: boxW,
					height: boxH,
					rx: 3
				})
			)
			const label = svgEl("text", { x, y: y + 0.5 })
			label.textContent = String(op + 1)
			g.append(label)
			svg.append(g)
		}

		const lfoWave = LFO_WAVES[patch.lfoWave] ?? "Sine"
		headline.textContent = `Algorithm ${algoIndex + 1} · Feedback ${patch.feedback}`
		detail.textContent = `${carriers.length} ${carriers.length === 1 ? "carrier" : "carriers"} · LFO ${lfoWave}${patch.transpose ? ` · ${patch.transpose > 0 ? "+" : ""}${patch.transpose} st` : ""}`
	}

	return { element, update }
}
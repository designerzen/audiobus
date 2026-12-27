/** The front panel: ivory legends on black, between two walnut cheeks. */
export const PANEL_STYLE = `
	:host {
		--moog-panel: #1a1918;
		--moog-well: #0f0e0e;
		--moog-ink: #f4eee1;
		--moog-ink-dim: #b9b0a0;
		--moog-line: #4a453e;
		--moog-amber: #f5a83c;
		--moog-target: var(--control-height, 44px);
		--ag-text: var(--moog-ink);
		--ag-text-muted: var(--moog-ink-dim);
		--ag-surface: var(--moog-well);
		--ag-surface-muted: var(--moog-well);
		--ag-control-border: #857c6d;
		--ag-border: var(--moog-line);
		--ag-track: #3a3631;
		--ag-accent: var(--moog-amber);
		--ag-accent-soft: #3b2f1e;
		--ag-on-accent: #17110a;
		--ag-focus: #ffd591;
		--ag-focus-width: var(--focus-ring-width, 2px);
		--ag-focus-offset: 2px;
		--ag-radius-control: 6px;
		--ag-radius-small: 4px;
		--ag-target-size: var(--moog-target);
		--ag-step-size: var(--moog-target);
		display: block;
		inline-size: 100%;
		min-inline-size: 0;
		container-type: inline-size;
		color: var(--moog-ink);
		font: 0.8125rem/1.3 var(--font-ui, system-ui, sans-serif);
	}
	*, *::before, *::after { box-sizing: border-box; }
	.panel {
		--cheek: clamp(8px, 2cqi, 22px);
		padding: 10px calc(var(--cheek) + 10px);
		border-radius: 8px;
		background:
			linear-gradient(90deg, #0009, transparent 3px) var(--cheek) 0 / 6px 100% no-repeat,
			linear-gradient(270deg, #0009, transparent 3px) calc(100% - var(--cheek)) 0 / 6px 100% no-repeat,
			linear-gradient(var(--moog-panel), var(--moog-panel)) center / calc(100% - 2 * var(--cheek)) 100% no-repeat,
			repeating-linear-gradient(91deg, #0000 0 5px, #2a120733 5px 6px, #0000 6px 11px, #ffd9a014 11px 12px),
			linear-gradient(100deg, #7a4526, #5b3019 45%, #83502d 75%, #5f331b);
		box-shadow: inset 0 1px 0 #ffffff26, inset 0 -2px 0 #0006;
	}
	.modules { display: grid; gap: 10px; }
	.module {
		display: flex;
		flex-direction: column;
		gap: 12px;
		min-inline-size: 0;
		margin: 0;
		padding: 10px 10px 6px;
		border: 1px solid var(--moog-line);
		border-radius: 6px;
	}
	/* Floating takes the legend out of the border, so it can title the module. */
	legend {
		float: inline-start;
		inline-size: 100%;
		padding: 0;
		color: var(--moog-ink);
		font-size: 0.75rem;
		font-weight: 700;
		letter-spacing: 0.12em;
		text-transform: uppercase;
	}
	.choices, .knobs { display: flex; flex-wrap: wrap; }
	.choices { gap: 12px 20px; }
	.knobs { flex: 1; align-content: center; align-items: end; justify-content: space-evenly; gap: 8px 0; }
	.choice { flex: 1 1 auto; display: grid; gap: 6px; min-inline-size: 0; max-inline-size: 22rem; }
	.caption { color: var(--moog-ink-dim); font-size: 0.75rem; line-height: 1.2; }

	.knob-cell {
		--knob: 76px;
		--cell: 78px;
		position: relative;
		display: grid;
		justify-items: center;
		gap: 4px;
		flex: 1 1 var(--cell);
		max-inline-size: calc(var(--cell) * 1.4);
	}
	.knob-cell[data-size="large"] { --knob: 100px; --cell: 100px; }
	/* Wide enough for both buttons, which may reach past a narrow cell while they show. */
	.knob-cell ag-dial { inline-size: max(100%, calc(2 * var(--moog-target))); max-inline-size: none; margin-inline: -10px; }
	.knob-cell .caption { color: var(--moog-ink); text-align: center; }
	/* Reads between the dial's − and + buttons, which appear while the knob is in use. */
	.value {
		position: absolute;
		inset: auto 0 0;
		block-size: var(--moog-target);
		display: grid;
		place-items: center;
		color: var(--moog-amber);
		font-size: 0.75rem;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		pointer-events: none;
	}

	.module[data-module="oscillator-2"] { flex-flow: row wrap; }
	.module[data-module="oscillator-2"] > .choices { flex: 1 1 auto; flex-direction: column; }
	.module[data-module="oscillator-2"] > .knobs { flex: 1 1 var(--moog-target); min-inline-size: 78px; }

	.scope {
		display: block;
		inline-size: 100%;
		block-size: 64px;
		border: 1px solid var(--moog-line);
		border-radius: 4px;
		background: var(--moog-well);
	}
	.scope path { fill: none; stroke-width: 2; stroke-linejoin: round; vector-effect: non-scaling-stroke; }
	.scope .grid { stroke: #2f2b26; stroke-width: 1; }
	.scope .trace { stroke: var(--moog-amber); fill: #f5a83c24; }
	.scope .ghost { stroke: #c98a35; stroke-width: 1.5; stroke-dasharray: 3 4; }

	ag-segmented ui-segmented-control { display: flex; flex-wrap: nowrap; gap: 2px; padding: 2px; }
	ag-segmented ui-segmented-control-item {
		flex: 1 1 auto;
		padding: 4px 8px;
		min-inline-size: var(--moog-target);
		font-size: 0.8125rem;
		font-variant-numeric: tabular-nums;
	}
	ag-segmented ui-segmented-control-item[data-checked] { color: var(--ag-on-accent); }
	ag-segmented svg { inline-size: 26px; block-size: 17px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linejoin: round; }
	.sr-only { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; margin: 0; }

	.panic {
		align-self: end;
		min-block-size: var(--moog-target);
		padding: 8px 14px;
		color: var(--moog-ink);
		background: #7d2419;
		border: 1px solid #c8695a;
		border-radius: 6px;
		font: inherit;
		font-weight: 600;
		cursor: pointer;
	}
	.panic:hover { background: #952c1f; }
	.panic:active { background: #65190f; }
	.panic:focus-visible { outline: var(--ag-focus-width) solid var(--ag-focus); outline-offset: 2px; }

	/* Four knobs would leave one stranded on a second row, so pair them. */
	@container (max-width: 26rem) {
		.knobs:has(> .knob-cell:nth-child(4)) > .knob-cell { flex-basis: 45%; max-inline-size: 50%; }
	}
	@container (min-width: 43rem) {
		.modules { grid-template-columns: repeat(12, minmax(0, 1fr)); }
		.module { grid-column: span 6; }
		.module[data-module="mixer"] { grid-column: span 5; }
		.module[data-module="filter"] { grid-column: span 7; }
	}
	@container (min-width: 68rem) {
		.module, .module[data-module="mixer"], .module[data-module="filter"] { grid-column: span 4; }
		.module[data-module="modulation"], .module[data-module="performance"] { grid-column: span 6; }
	}
	@supports (color: color-contrast(white vs black, white)) {
		ag-segmented ui-segmented-control-item { color: color-contrast(var(--moog-well) vs var(--moog-ink), white, black to AA); }
		ag-segmented ui-segmented-control-item[data-checked] { color: color-contrast(var(--moog-amber) vs var(--ag-on-accent), white, black to AA); }
		.panic { color: color-contrast(#7d2419 vs var(--moog-ink), white, black to AA); }
	}
	@media (forced-colors: active) {
		.scope .trace { stroke: Highlight; fill: none; }
		.scope .ghost, .scope .grid { stroke: GrayText; }
		.value, .caption, legend { color: CanvasText; }
	}
`

/** Adopted by each ag-dial: a black skirted knob with a brushed cap, its value arc and a tick scale. */
export const KNOB_STYLE = `
		:host(.knob) .dial-root { grid-template-columns: 1fr 1fr; gap: 0; justify-items: center; }
	:host(.knob) .dial-header {
		position: absolute;
		inline-size: 1px;
		block-size: 1px;
		overflow: hidden;
		clip-path: inset(50%);
	}
	:host(.knob) :is(.dial-scale, .dial-exact) { display: none; }
	:host(.knob) .dial-stage { grid-column: 1 / -1; grid-row: 1; inline-size: var(--knob); block-size: var(--knob); }
	:host(.knob) .dial-svg { position: relative; z-index: 1; }
	:host(.knob) .dial-input { z-index: 2; cursor: ns-resize; }
	:host(.knob) .dial-track-outline { stroke: none; }
	:host(.knob) .dial-track { stroke-width: 4; stroke-linecap: butt; }
	:host(.knob) .dial-arc {
		stroke-width: 4;
		stroke-linecap: butt;
		stroke-dasharray: var(--fill-size, 0) 200;
		stroke-dashoffset: calc(var(--fill-start, 0) * -1px);
	}
	:host(.knob) .dial-pointer { stroke-width: 5; transform: translateY(-11px); }
	:host(.knob) .step-button {
		position: relative;
		z-index: 3;
		grid-row: 2;
		margin-block-start: -12px;
		padding: 0 4px;
		border-color: transparent;
		background: none;
		opacity: 0;
		pointer-events: none;
		transition: opacity 120ms ease;
	}
	:host(.knob) [data-step="minus"] { grid-column: 1; justify-self: start; justify-content: flex-start; }
	:host(.knob) [data-step="plus"] { grid-column: 2; justify-self: end; justify-content: flex-end; }
	:host(.knob:is(:hover, :focus-within)) .step-button { opacity: 1; pointer-events: auto; }
	:host(.knob) .step-button:hover:not(:disabled):not([aria-disabled="true"]) { background: none; border-color: transparent; color: var(--ag-accent); }
	:host(.knob) .step-button[aria-disabled="true"] { border-color: transparent; background: none; }
	@media not (forced-colors: active) {
		:host(.knob) .dial-knob { fill: none; stroke: none; }
		:host(.knob) .dial-pointer { stroke: #fff; }
		:host(.knob) .dial-stage::before, :host(.knob) .dial-stage::after {
			content: "";
			position: absolute;
			border-radius: 50%;
			pointer-events: none;
		}
		:host(.knob) .dial-stage::before {
			inset: 17%;
			background:
				radial-gradient(circle at 50% 20%, #ffffff30, transparent 55%),
				repeating-conic-gradient(#2c2a28 0 6deg, #161514 6deg 12deg);
			box-shadow: 0 4px 7px #000b, inset 0 0 0 1px #000, inset 0 1px 1px 1px #ffffff2e;
		}
		:host(.knob) .dial-stage::after {
			inset: 31%;
			background: conic-gradient(from 20deg, #e6e3dc, #8e8a83, #dcd8d0, #97938c, #e6e3dc, #8a867f, #d6d2ca, #99958e, #e6e3dc);
			box-shadow: 0 0 0 1px #000a, inset 0 1px 1px #fffc;
		}
	}
`
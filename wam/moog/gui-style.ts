/** Ivory legends on black, between two walnut cheeks. */
export const MOOG_STYLE = `
	:host {
		--synth-panel: #1a1918;
		--synth-screen: #0f0e0e;
		--synth-ink: #f4eee1;
		--synth-ink-dim: #b9b0a0;
		--synth-line: #4a453e;
		--synth-accent: #f5a83c;
		--synth-trace: #f5a83c;
		--knob-skirt:
			radial-gradient(circle at 50% 20%, #ffffff30, transparent 55%),
			repeating-conic-gradient(#2c2a28 0 6deg, #161514 6deg 12deg);
		--knob-cap: conic-gradient(from 20deg, #e6e3dc, #8e8a83, #dcd8d0, #97938c, #e6e3dc, #8a867f, #d6d2ca, #99958e, #e6e3dc);
		--ag-control-border: #857c6d;
		--ag-track: #3a3631;
		--ag-accent-soft: #3b2f1e;
		--ag-on-accent: #17110a;
		--ag-focus: #ffd591;
	}
	.panel {
		--cheek: clamp(8px, 2cqi, 22px);
		padding: 10px calc(var(--cheek) + 10px);
		border-radius: 8px;
		background:
			linear-gradient(90deg, #0009, transparent 3px) var(--cheek) 0 / 6px 100% no-repeat,
			linear-gradient(270deg, #0009, transparent 3px) calc(100% - var(--cheek)) 0 / 6px 100% no-repeat,
			linear-gradient(var(--synth-panel), var(--synth-panel)) center / calc(100% - 2 * var(--cheek)) 100% no-repeat,
			repeating-linear-gradient(91deg, #0000 0 5px, #2a120733 5px 6px, #0000 6px 11px, #ffd9a014 11px 12px),
			linear-gradient(100deg, #7a4526, #5b3019 45%, #83502d 75%, #5f331b);
		box-shadow: inset 0 1px 0 #ffffff26, inset 0 -2px 0 #0006;
	}
	.panic {
		align-self: end;
		min-block-size: var(--synth-target);
		padding: 8px 14px;
		color: var(--synth-ink);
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
	@container (min-width: 43rem) {
		.module[data-module="mixer"] { grid-column: span 5; }
		.module[data-module="filter"] { grid-column: span 7; }
	}
	@container (min-width: 68rem) {
		.module, .module[data-module="mixer"], .module[data-module="filter"] { grid-column: span 4; }
		.module[data-module="modulation"], .module[data-module="performance"] { grid-column: span 6; }
	}
	@supports (color: color-contrast(white vs black, white)) {
		.panic { color: color-contrast(#7d2419 vs var(--synth-ink), white, black to AA); }
	}
`
/** Dark legends on the silver case, with red-lit screens. */
export const TB303_STYLE = `
	:host {
		--synth-screen: #1b0d0a;
		--synth-well: #eceee9;
		--synth-ink: #1c211e;
		--synth-ink-dim: #3f4742;
		--synth-line: #868e89;
		--synth-accent: #a3260f;
		--synth-value: #8f1f0b;
		--synth-trace: #ff6a45;
		--knob-skirt:
			radial-gradient(circle at 50% 15%, #ffffff3d, transparent 60%),
			linear-gradient(#3d4340, #191c1a);
		--knob-cap: linear-gradient(160deg, #4b524e, #262a28);
		--knob-cap-inset: 25%;
		--knob-shadow: #0007;
		--ag-control-border: #59615c;
		--ag-track: #9aa19c;
		--ag-accent-soft: #dcd2cc;
		--ag-on-accent: #fff;
		--ag-focus: #7a1604;
	}
	.panel {
		padding: 12px;
		border: 1px solid #8b928e;
		border-block-end: 6px solid #6f7672;
		border-radius: 9px;
		background: linear-gradient(135deg, #dfe2dc, #c8cdc8 55%, #d9dcd6);
		box-shadow: inset 0 1px 1px #fffb;
	}
	.module { background: #ffffff2e; }
	/* These screens show lines rather than filled areas. */
	.module:is([data-module="oscillator"], [data-module="distortion"], [data-module="delay"]) .trace { fill: none; }
	.module[data-module="delay"] .trace { stroke-width: 3; }
	.hint { margin: 0; color: var(--synth-ink-dim); font-size: 0.8125rem; line-height: 1.5; }
	.hint + .hint { margin-block-start: 6px; }
	.hint strong { color: var(--synth-ink); }
	.playing { flex: 1 1 9rem; align-self: center; }
	.module[data-module="output"] .knobs { gap: 8px 14px; }
	@container (min-width: 54rem) {
		.module { grid-column: span 4; }
	}
	@supports (color: color-contrast(white vs black, white)) {
		.hint { color: color-contrast(#c8cdc8 vs var(--synth-ink-dim), white, black to AA); }
	}
	@media (forced-colors: active) {
		.hint, .hint strong { color: CanvasText; }
	}
`
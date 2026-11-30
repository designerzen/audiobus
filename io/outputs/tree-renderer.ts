/**
 * High-performance SDF instanced tree renderer with WebGPU -> WebGL2 -> Canvas 2D fallback.
 *
 * Geometry is submitted in world space (Y growing upwards, ground at Y = 0). Camera pan/zoom and
 * global note-trigger flash live in a 32-byte uniform buffer so panning, zooming, and flashing
 * require zero CPU geometry rebuilds. Finished branches live in a persistent static GPU buffer.
 *
 * Instance layout (16 floats = 64 bytes per instance):
 *   [0..3]   p0    = (ax, ay, bx, by)
 *   [4..7]   p1    = (p1x, p1y, p1z, p1w)
 *   [8..11]  color = (r, g, b, a)
 *   [12..15] meta  = (kind, flashMask, subMode, extra)
 *
 * Primitive kinds:
 *   0 = Tapered round-capped capsule (p0: a->b, p1.zw: r0, r1, meta.z: minPxFlag)
 *   1 = Smooth cubic Bezier fork (p0: a->b, p1.xyz: r0, r1, uMax)
 *   2 = Trunk flare (meta.z < 0.5; p0: base->top, p1.zw: flareExtra, trunkRadius)
 *       OR concave branch crotch fillet (meta.z >= 0.5; p0: a->b, p1: rParent, rBranch, uMax, k)
 *   3 = Botanical pointed leaf with subtle midrib vein (p0: stem->tip, p1.z: halfWidth)
 *   4 = Water droplet (meta.z < 0.5; p0: top->bottom, p1.z: halfWidth)
 *       OR concentric beat ripple (meta.z >= 0.5; p0: cx, cy, rx, ry, p1.z: thickness)
 */

export interface TreeRenderView {
	width: number
	height: number
	cameraX: number
	cameraY: number
	scale: number
	flash: number
}

export interface TreeRenderer {
	readonly backend: string
	/** Replace or append immutable world-space instances in the static GPU buffer. */
	syncStatic(data: Float32Array, totalCount: number, dirtyOffset: number): void
	/** Render background dynamic instances, static finished geometry, and foreground dynamic instances. */
	draw(
		view: TreeRenderView,
		background: Float32Array,
		backgroundCount: number,
		foreground: Float32Array,
		foregroundCount: number
	): void
	destroy(): void
}

export const TREE_INSTANCE_FLOATS = 16
export const TREE_INSTANCE_STRIDE = TREE_INSTANCE_FLOATS * 4
export const TREE_INITIAL_CAPACITY = 4096

export const KIND_CAPSULE = 0
export const KIND_FORK = 1
export const KIND_FILLET = 2
export const KIND_LEAF = 3
export const KIND_WATER = 4

const BACKGROUND = [0.024, 0.052, 0.074, 1] as const

const WGSL_SHADER = `
struct View {
	size: vec2f,
	camera: vec2f,
	params: vec4f, // x=scale, y=flash
}
@group(0) @binding(0) var<uniform> view: View;

struct Out {
	@builtin(position) position: vec4f,
	@location(0) pixel: vec2f,
	@location(1) @interpolate(flat) sa_sb: vec4f,
	@location(2) @interpolate(flat) rad: vec4f,
	@location(3) @interpolate(flat) col: vec4f,
	@location(4) @interpolate(flat) info: vec2f,
}

fn to_screen(w: vec2f) -> vec2f {
	let s = view.params.x;
	return vec2f(
		view.size.x * 0.5 + (w.x - view.camera.x) * s,
		view.size.y * 0.5 - (w.y - view.camera.y) * s
	);
}

fn fork_pt(a: vec2f, b: vec2f, u: f32) -> vec2f {
	let v = 1.0 - u;
	let fx = u * u * (3.0 - 2.0 * u);
	let fy = (3.0 * v * v * 0.45 + 3.0 * v * u * 0.55 + u * u) * u;
	return vec2f(a.x + (b.x - a.x) * fx, a.y + (b.y - a.y) * fy);
}

fn sd_segment(p: vec2f, a: vec2f, b: vec2f) -> f32 {
	let pa = p - a;
	let ba = b - a;
	let h = clamp(dot(pa, ba) / max(dot(ba, ba), 0.0001), 0.0, 1.0);
	return length(pa - ba * h);
}

fn sd_uneven_capsule(p: vec2f, a: vec2f, b: vec2f, r0: f32, r1: f32) -> f32 {
	let ba = b - a;
	let len = length(ba);
	if (len < 0.0001) {
		return length(p - a) - max(r0, r1);
	}
	let dir = ba / len;
	let pa = p - a;
	let lx = dot(pa, dir);
	let ly = abs(dot(pa, vec2f(-dir.y, dir.x)));
	let bval = (r0 - r1) / len;
	if (abs(bval) >= 0.999) {
		return min(length(pa) - r0, length(p - b) - r1);
	}
	let aval = sqrt(1.0 - bval * bval);
	let k = lx * aval - ly * bval;
	if (k < 0.0) {
		return length(vec2f(lx, ly)) - r0;
	}
	if (k > aval * len) {
		return length(vec2f(lx - len, ly)) - r1;
	}
	return lx * bval + ly * aval - r0;
}

@vertex fn vertex(
	@builtin(vertex_index) idx: u32,
	@location(0) p0: vec4f,
	@location(1) p1: vec4f,
	@location(2) color: vec4f,
	@location(3) flags: vec4f
) -> Out {
	let corners = array<vec2f, 6>(
		vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
		vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0)
	);
	let corner = corners[idx];
	let scale = view.params.x;
	let flash = view.params.y * flags.y;
	let kind = flags.x;
	let sub = flags.z;

	var pixel = vec2f(0.0);
	var sa_sb = vec4f(0.0);
	var rad = vec4f(0.0);
	var cull = false;
	var bbLo = vec2f(0.0);
	var bbHi = vec2f(0.0);

	if (kind < 0.5) {
		// Capsule (tapered or uniform)
		let sa = to_screen(p0.xy);
		let sb = to_screen(p0.zw);
		let minR = select(0.55, 0.9, sub > 0.5);
		let r0 = max(p1.z * scale, minR);
		let r1 = max(p1.w * scale, minR);
		let rMax = max(r0, r1);
		bbLo = min(sa, sb) - vec2f(rMax + 2.0);
		bbHi = max(sa, sb) + vec2f(rMax + 2.0);
		let len = max(distance(sa, sb), 0.001);
		let dir = (sb - sa) / len;
		let perp = vec2f(-dir.y, dir.x);
		let halfL = len * 0.5 + rMax + 2.0;
		let halfW = rMax + 2.0;
		pixel = (sa + sb) * 0.5 + dir * (corner.x * halfL) + perp * (corner.y * halfW);
		sa_sb = vec4f(sa, sb);
		rad = vec4f(r0, r1, 0.0, 0.0);
	} else if (kind < 1.5) {
		// Cubic Bezier fork
		let sa = to_screen(p0.xy);
		let sb = to_screen(p0.zw);
		let r0 = max(p1.x * scale, 0.55);
		let r1 = max(p1.y * scale, 0.55);
		let pad = max(r0, r1) + 2.5;
		bbLo = min(sa, sb) - vec2f(pad);
		bbHi = max(sa, sb) + vec2f(pad);
		pixel = mix(bbLo, bbHi, corner * 0.5 + 0.5);
		sa_sb = vec4f(sa, sb);
		rad = vec4f(r0, r1, p1.z, 0.0);
	} else if (kind < 2.5) {
		if (sub < 0.5) {
			// Trunk root flare
			let sa = to_screen(p0.xy);
			let sb = to_screen(p0.zw);
			let rExtra = p1.z * scale;
			let rTrunk = max(p1.w * scale, 0.65);
			let padX = rTrunk + rExtra + 2.5;
			bbLo = vec2f(sa.x - padX, min(sa.y, sb.y) - 2.0);
			bbHi = vec2f(sa.x + padX, max(sa.y, sb.y) + 2.0);
			pixel = mix(bbLo, bbHi, corner * 0.5 + 0.5);
			sa_sb = vec4f(sa, sb);
			rad = vec4f(rExtra, rTrunk, 0.0, 0.0);
		} else {
			// Concave branch crotch fillet
			let sa = to_screen(p0.xy);
			let sb = to_screen(p0.zw);
			let rParent = max(p1.x * scale, 0.55);
			let rBranch = max(p1.y * scale, 0.55);
			let uEnd = min(p1.z, 0.48);
			let k = p1.w * scale;
			if (k < 0.75) {
				cull = true;
			}
			let pMid = fork_pt(sa, sb, uEnd);
			let pad = max(rParent, rBranch) + k * 1.6 + 3.0;
			bbLo = min(sa, pMid) - vec2f(pad);
			bbHi = max(sa, pMid) + vec2f(pad);
			pixel = mix(bbLo, bbHi, corner * 0.5 + 0.5);
			sa_sb = vec4f(sa, sb);
			rad = vec4f(rParent, rBranch, uEnd, k);
		}
	} else if (kind < 3.5) {
		// Botanical pointed leaf
		let sa = to_screen(p0.xy);
		let sb = to_screen(p0.zw);
		let hw = p1.z * scale;
		let len = distance(sa, sb);
		if (len < 0.8) {
			cull = true;
		}
		let safeLen = max(len, 0.001);
		let dir = (sb - sa) / safeLen;
		let perp = vec2f(-dir.y, dir.x);
		bbLo = min(sa, sb) - vec2f(hw + 2.5);
		bbHi = max(sa, sb) + vec2f(hw + 2.5);
		pixel = (sa + sb) * 0.5 + dir * (corner.x * (safeLen * 0.5 + 2.5)) + perp * (corner.y * (hw + 2.5));
		sa_sb = vec4f(sa, sb);
		rad = vec4f(hw, safeLen, 0.0, 0.0);
	} else {
		if (sub < 0.5) {
			// Teardrop water droplet
			let sa = to_screen(p0.xy);
			let sb = to_screen(p0.zw);
			let hw = p1.z * scale;
			let len = max(distance(sa, sb), 0.001);
			let dir = (sb - sa) / len;
			let perp = vec2f(-dir.y, dir.x);
			bbLo = min(sa, sb) - vec2f(hw + 2.5);
			bbHi = max(sa, sb) + vec2f(hw + 2.5);
			pixel = (sa + sb) * 0.5 + dir * (corner.x * (len * 0.5 + 2.5)) + perp * (corner.y * (hw + 2.5));
			sa_sb = vec4f(sa, sb);
			rad = vec4f(hw, len, 0.0, 0.0);
		} else {
			// Concentric water ripple
			let sc = to_screen(p0.xy);
			let rx = max(p0.z * scale, 1.0);
			let ry = max(p0.w * scale, 1.0);
			let thick = max(p1.z * scale, 0.9);
			bbLo = sc - vec2f(rx + thick + 2.0, ry + thick + 2.0);
			bbHi = sc + vec2f(rx + thick + 2.0, ry + thick + 2.0);
			pixel = mix(bbLo, bbHi, corner * 0.5 + 0.5);
			sa_sb = vec4f(sc, rx, ry);
			rad = vec4f(thick, 0.0, 0.0, 0.0);
		}
	}

	if (bbHi.x < -2.0 || bbLo.x > view.size.x + 2.0 || bbHi.y < -2.0 || bbLo.y > view.size.y + 2.0) {
		cull = true;
	}

	var out: Out;
	out.position = select(
		vec4f(pixel / view.size * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0),
		vec4f(2.0, 2.0, 2.0, 1.0),
		cull
	);
	out.pixel = pixel;
	out.sa_sb = sa_sb;
	out.rad = rad;
	out.col = vec4f(color.rgb + (vec3f(1.0) - color.rgb) * flash, color.a);
	out.info = vec2f(kind, select(sub, flags.w, kind > 1.5 && kind < 2.5 && sub > 0.5));
	return out;
}

@fragment fn fragment(in: Out) -> @location(0) vec4f {
	let p = in.pixel;
	let sa = in.sa_sb.xy;
	let sb = in.sa_sb.zw;
	let kind = in.info.x;
	let sub = in.info.y;

	var d = 1e6;
	var shade = in.col.rgb;
	var alphaMul = 1.0;

	if (kind < 0.5) {
		d = sd_uneven_capsule(p, sa, sb, in.rad.x, in.rad.y);
	} else if (kind < 1.5) {
		let r0 = in.rad.x;
		let r1 = in.rad.y;
		let uMax = in.rad.z;
		let steps = clamp(i32(ceil(distance(sa, sb) * 0.25)), 4, 12);
		let invSteps = 1.0 / f32(steps);
		var prev = sa;
		for (var i = 1; i <= 12; i++) {
			if (i > steps) {
				break;
			}
			let u = uMax * (f32(i) * invSteps);
			let next = fork_pt(sa, sb, u);
			let uMid = uMax * ((f32(i) - 0.5) * invSteps);
			let taper = max(0.0, 1.0 - uMid * 2.4);
			let r = mix(r1, r0, taper * taper);
			d = min(d, sd_segment(p, prev, next) - r);
			prev = next;
		}
	} else if (kind < 2.5) {
		if (sub < 0.5) {
			let flareH = max(sa.y - sb.y, 0.001);
			let t = clamp((sa.y - p.y) / flareH, 0.0, 1.0);
			let inv = 1.0 - t;
			let w = in.rad.y + in.rad.x * inv * inv * inv;
			let slope = -3.0 * in.rad.x * inv * inv / flareH;
			let dx = (abs(p.x - sa.x) - w) / sqrt(1.0 + slope * slope);
			let dyBottom = p.y - sa.y;
			let dyTop = sb.y - p.y;
			d = max(dx, max(dyBottom, dyTop));
		} else {
			let rParent = in.rad.x;
			let rBranch = in.rad.y;
			let uEnd = in.rad.z;
			let k = in.rad.w;
			// sub encodes 1.0 when parent is vertical below sa (trunk or vertical stem), 0.75 when near curve shoulder.
			let spanDown = select(0.0, rParent + k * 0.9, sub > 0.9);
			let spanUp = min(abs(sb.y - sa.y) * 0.5, rParent + k * 1.5);
			let dParent = sd_segment(p, sa + vec2f(0.0, spanDown), sa - vec2f(0.0, spanUp)) - rParent;
			var dFork = 1e6;
			var prev = sa;
			for (var i = 1; i <= 6; i++) {
				let u = uEnd * (f32(i) / 6.0);
				let next = fork_pt(sa, sb, u);
				dFork = min(dFork, sd_segment(p, prev, next) - rBranch);
				prev = next;
			}
			let h = max(k - abs(dParent - dFork), 0.0) / max(k, 0.0001);
			d = min(dParent, dFork) - h * h * k * 0.25;
		}
	} else if (kind < 3.5) {
		let hw = max(in.rad.x, 0.001);
		let len = max(in.rad.y, 0.001);
		let dir = (sb - sa) / len;
		let perp = vec2f(-dir.y, dir.x);
		let pa = p - sa;
		let t = dot(pa, dir) / len;
		let v = dot(pa, perp) / hw;
		let tc = clamp(t, 0.0, 1.0);
		let width = sin(3.14159265 * pow(tc, 0.85));
		let dSide = (abs(v) - width) * hw;
		let dEnd = max(-t * len, (t - 1.0) * len);
		d = max(dSide, dEnd);
		let vein = exp(-abs(v) * 9.0) * smoothstep(0.06, 0.18, tc) * (1.0 - tc * 0.82) * 0.26;
		let depth = 0.88 + 0.14 * (1.0 - min(1.0, abs(v) / max(width, 0.01)));
		shade = min(vec3f(1.0), shade * depth + vec3f(vein));
	} else {
		if (sub < 0.5) {
			let hw = max(in.rad.x, 0.001);
			let len = max(in.rad.y, 0.001);
			let dir = (sb - sa) / len;
			let perp = vec2f(-dir.y, dir.x);
			let pa = p - sa;
			let t = dot(pa, dir) / len;
			let v = dot(pa, perp) / hw;
			let tc = clamp(t, 0.0, 1.0);
			let width = sin(3.14159265 * pow(tc, 1.32));
			let dSide = (abs(v) - width) * hw;
			let dEnd = max(-t * len, (t - 1.0) * len);
			d = max(dSide, dEnd);
			let glint = exp(-dot(vec2f(t - 0.62, v + 0.28) * 3.8, vec2f(t - 0.62, v + 0.28) * 3.8)) * 0.55;
			shade = min(vec3f(1.0), shade + vec3f(glint));
		} else {
			let rx = max(sb.x, 1.0);
			let ry = max(sb.y, 1.0);
			let thick = in.rad.x;
			let q = (p - sa) / vec2f(rx, ry);
			let r = length(q);
			let grad = max(length(q / vec2f(rx, ry)), 0.0001);
			let dOuter = (abs(r - 1.0) / grad) - thick;
			let dInner = (abs(r - 0.58) / grad) - thick * 0.72;
			d = min(dOuter, dInner);
			alphaMul = select(0.55, 1.0, dOuter <= dInner);
		}
	}

	let aa = max(0.65, fwidth(d) * 0.75);
	let alpha = (1.0 - smoothstep(-aa, aa, d)) * in.col.a * alphaMul;
	return vec4f(shade, alpha);
}
`

const GLSL_VERTEX = `#version 300 es
precision highp float;
layout(location=0) in vec4 p0;
layout(location=1) in vec4 p1;
layout(location=2) in vec4 color;
layout(location=3) in vec4 flags;

uniform vec2 uSize;
uniform vec2 uCamera;
uniform vec2 uParams; // x=scale, y=flash

out vec2 vPixel;
flat out vec4 vSaSb;
flat out vec4 vRad;
flat out vec4 vCol;
flat out vec2 vInfo;

vec2 toScreen(vec2 w) {
	return vec2(
		uSize.x * 0.5 + (w.x - uCamera.x) * uParams.x,
		uSize.y * 0.5 - (w.y - uCamera.y) * uParams.x
	);
}

vec2 forkPt(vec2 a, vec2 b, float u) {
	float v = 1.0 - u;
	float fx = u * u * (3.0 - 2.0 * u);
	float fy = (3.0 * v * v * 0.45 + 3.0 * v * u * 0.55 + u * u) * u;
	return vec2(a.x + (b.x - a.x) * fx, a.y + (b.y - a.y) * fy);
}

void main() {
	vec2 corners[6] = vec2[6](
		vec2(-1.0, -1.0), vec2(1.0, -1.0), vec2(-1.0, 1.0),
		vec2(-1.0, 1.0), vec2(1.0, -1.0), vec2(1.0, 1.0)
	);
	vec2 corner = corners[gl_VertexID];
	float scale = uParams.x;
	float flash = uParams.y * flags.y;
	float kind = flags.x;
	float sub = flags.z;

	vec2 pixel = vec2(0.0);
	vec4 saSb = vec4(0.0);
	vec4 rad = vec4(0.0);
	bool cull = false;
	vec2 bbLo = vec2(0.0);
	vec2 bbHi = vec2(0.0);

	if (kind < 0.5) {
		vec2 sa = toScreen(p0.xy);
		vec2 sb = toScreen(p0.zw);
		float minR = sub > 0.5 ? 0.9 : 0.55;
		float r0 = max(p1.z * scale, minR);
		float r1 = max(p1.w * scale, minR);
		float rMax = max(r0, r1);
		bbLo = min(sa, sb) - vec2(rMax + 2.0);
		bbHi = max(sa, sb) + vec2(rMax + 2.0);
		float len = max(distance(sa, sb), 0.001);
		vec2 dir = (sb - sa) / len;
		vec2 perp = vec2(-dir.y, dir.x);
		pixel = (sa + sb) * 0.5 + dir * (corner.x * (len * 0.5 + rMax + 2.0)) + perp * (corner.y * (rMax + 2.0));
		saSb = vec4(sa, sb);
		rad = vec4(r0, r1, 0.0, 0.0);
	} else if (kind < 1.5) {
		vec2 sa = toScreen(p0.xy);
		vec2 sb = toScreen(p0.zw);
		float r0 = max(p1.x * scale, 0.55);
		float r1 = max(p1.y * scale, 0.55);
		float pad = max(r0, r1) + 2.5;
		bbLo = min(sa, sb) - vec2(pad);
		bbHi = max(sa, sb) + vec2(pad);
		pixel = mix(bbLo, bbHi, corner * 0.5 + 0.5);
		saSb = vec4(sa, sb);
		rad = vec4(r0, r1, p1.z, 0.0);
	} else if (kind < 2.5) {
		if (sub < 0.5) {
			vec2 sa = toScreen(p0.xy);
			vec2 sb = toScreen(p0.zw);
			float rExtra = p1.z * scale;
			float rTrunk = max(p1.w * scale, 0.65);
			float padX = rTrunk + rExtra + 2.5;
			bbLo = vec2(sa.x - padX, min(sa.y, sb.y) - 2.0);
			bbHi = vec2(sa.x + padX, max(sa.y, sb.y) + 2.0);
			pixel = mix(bbLo, bbHi, corner * 0.5 + 0.5);
			saSb = vec4(sa, sb);
			rad = vec4(rExtra, rTrunk, 0.0, 0.0);
		} else {
			vec2 sa = toScreen(p0.xy);
			vec2 sb = toScreen(p0.zw);
			float rParent = max(p1.x * scale, 0.55);
			float rBranch = max(p1.y * scale, 0.55);
			float uEnd = min(p1.z, 0.48);
			float k = p1.w * scale;
			if (k < 0.75) {
				cull = true;
			}
			vec2 pMid = forkPt(sa, sb, uEnd);
			float pad = max(rParent, rBranch) + k * 1.6 + 3.0;
			bbLo = min(sa, pMid) - vec2(pad);
			bbHi = max(sa, pMid) + vec2(pad);
			pixel = mix(bbLo, bbHi, corner * 0.5 + 0.5);
			saSb = vec4(sa, sb);
			rad = vec4(rParent, rBranch, uEnd, k);
		}
	} else if (kind < 3.5) {
		vec2 sa = toScreen(p0.xy);
		vec2 sb = toScreen(p0.zw);
		float hw = p1.z * scale;
		float len = distance(sa, sb);
		if (len < 0.8) {
			cull = true;
		}
		float safeLen = max(len, 0.001);
		vec2 dir = (sb - sa) / safeLen;
		vec2 perp = vec2(-dir.y, dir.x);
		bbLo = min(sa, sb) - vec2(hw + 2.5);
		bbHi = max(sa, sb) + vec2(hw + 2.5);
		pixel = (sa + sb) * 0.5 + dir * (corner.x * (safeLen * 0.5 + 2.5)) + perp * (corner.y * (hw + 2.5));
		saSb = vec4(sa, sb);
		rad = vec4(hw, safeLen, 0.0, 0.0);
	} else {
		if (sub < 0.5) {
			vec2 sa = toScreen(p0.xy);
			vec2 sb = toScreen(p0.zw);
			float hw = p1.z * scale;
			float len = max(distance(sa, sb), 0.001);
			vec2 dir = (sb - sa) / len;
			vec2 perp = vec2(-dir.y, dir.x);
			bbLo = min(sa, sb) - vec2(hw + 2.5);
			bbHi = max(sa, sb) + vec2(hw + 2.5);
			pixel = (sa + sb) * 0.5 + dir * (corner.x * (len * 0.5 + 2.5)) + perp * (corner.y * (hw + 2.5));
			saSb = vec4(sa, sb);
			rad = vec4(hw, len, 0.0, 0.0);
		} else {
			vec2 sc = toScreen(p0.xy);
			float rx = max(p0.z * scale, 1.0);
			float ry = max(p0.w * scale, 1.0);
			float thick = max(p1.z * scale, 0.9);
			bbLo = sc - vec2(rx + thick + 2.0, ry + thick + 2.0);
			bbHi = sc + vec2(rx + thick + 2.0, ry + thick + 2.0);
			pixel = mix(bbLo, bbHi, corner * 0.5 + 0.5);
			saSb = vec4(sc, rx, ry);
			rad = vec4(thick, 0.0, 0.0, 0.0);
		}
	}

	if (bbHi.x < -2.0 || bbLo.x > uSize.x + 2.0 || bbHi.y < -2.0 || bbLo.y > uSize.y + 2.0) {
		cull = true;
	}

	gl_Position = cull
		? vec4(2.0, 2.0, 2.0, 1.0)
		: vec4(pixel / uSize * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0);
	vPixel = pixel;
	vSaSb = saSb;
	vRad = rad;
	vCol = vec4(color.rgb + (vec3(1.0) - color.rgb) * flash, color.a);
	vInfo = vec2(kind, (kind > 1.5 && kind < 2.5 && sub > 0.5) ? flags.w : sub);
}
`

const GLSL_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vPixel;
flat in vec4 vSaSb;
flat in vec4 vRad;
flat in vec4 vCol;
flat in vec2 vInfo;
out vec4 result;

vec2 forkPt(vec2 a, vec2 b, float u) {
	float v = 1.0 - u;
	float fx = u * u * (3.0 - 2.0 * u);
	float fy = (3.0 * v * v * 0.45 + 3.0 * v * u * 0.55 + u * u) * u;
	return vec2(a.x + (b.x - a.x) * fx, a.y + (b.y - a.y) * fy);
}

float sdSegment(vec2 p, vec2 a, vec2 b) {
	vec2 pa = p - a;
	vec2 ba = b - a;
	float h = clamp(dot(pa, ba) / max(dot(ba, ba), 0.0001), 0.0, 1.0);
	return length(pa - ba * h);
}

float sdUnevenCapsule(vec2 p, vec2 a, vec2 b, float r0, float r1) {
	vec2 ba = b - a;
	float len = length(ba);
	if (len < 0.0001) {
		return length(p - a) - max(r0, r1);
	}
	vec2 dir = ba / len;
	vec2 pa = p - a;
	float lx = dot(pa, dir);
	float ly = abs(dot(pa, vec2(-dir.y, dir.x)));
	float bval = (r0 - r1) / len;
	if (abs(bval) >= 0.999) {
		return min(length(pa) - r0, length(p - b) - r1);
	}
	float aval = sqrt(1.0 - bval * bval);
	float k = lx * aval - ly * bval;
	if (k < 0.0) {
		return length(vec2(lx, ly)) - r0;
	}
	if (k > aval * len) {
		return length(vec2(lx - len, ly)) - r1;
	}
	return lx * bval + ly * aval - r0;
}

void main() {
	vec2 p = vPixel;
	vec2 sa = vSaSb.xy;
	vec2 sb = vSaSb.zw;
	float kind = vInfo.x;
	float sub = vInfo.y;

	float d = 1e6;
	vec3 shade = vCol.rgb;
	float alphaMul = 1.0;

	if (kind < 0.5) {
		d = sdUnevenCapsule(p, sa, sb, vRad.x, vRad.y);
	} else if (kind < 1.5) {
		float r0 = vRad.x;
		float r1 = vRad.y;
		float uMax = vRad.z;
		int steps = clamp(int(ceil(distance(sa, sb) * 0.25)), 4, 12);
		float invSteps = 1.0 / float(steps);
		vec2 prev = sa;
		for (int i = 1; i <= 12; i++) {
			if (i > steps) {
				break;
			}
			float fi = float(i);
			float u = uMax * (fi * invSteps);
			vec2 next = forkPt(sa, sb, u);
			float uMid = uMax * ((fi - 0.5) * invSteps);
			float taper = max(0.0, 1.0 - uMid * 2.4);
			float r = mix(r1, r0, taper * taper);
			d = min(d, sdSegment(p, prev, next) - r);
			prev = next;
		}
	} else if (kind < 2.5) {
		if (sub < 0.5) {
			float flareH = max(sa.y - sb.y, 0.001);
			float t = clamp((sa.y - p.y) / flareH, 0.0, 1.0);
			float inv = 1.0 - t;
			float w = vRad.y + vRad.x * inv * inv * inv;
			float slope = -3.0 * vRad.x * inv * inv / flareH;
			float dx = (abs(p.x - sa.x) - w) / sqrt(1.0 + slope * slope);
			float dyBottom = p.y - sa.y;
			float dyTop = sb.y - p.y;
			d = max(dx, max(dyBottom, dyTop));
		} else {
			float rParent = vRad.x;
			float rBranch = vRad.y;
			float uEnd = vRad.z;
			float k = vRad.w;
			float spanDown = sub > 0.9 ? (rParent + k * 0.9) : 0.0;
			float spanUp = min(abs(sb.y - sa.y) * 0.5, rParent + k * 1.5);
			float dParent = sdSegment(p, sa + vec2(0.0, spanDown), sa - vec2(0.0, spanUp)) - rParent;
			float dFork = 1e6;
			vec2 prev = sa;
			for (int i = 1; i <= 6; i++) {
				float u = uEnd * (float(i) / 6.0);
				vec2 next = forkPt(sa, sb, u);
				dFork = min(dFork, sdSegment(p, prev, next) - rBranch);
				prev = next;
			}
			float h = max(k - abs(dParent - dFork), 0.0) / max(k, 0.0001);
			d = min(dParent, dFork) - h * h * k * 0.25;
		}
	} else if (kind < 3.5) {
		float hw = max(vRad.x, 0.001);
		float len = max(vRad.y, 0.001);
		vec2 dir = (sb - sa) / len;
		vec2 perp = vec2(-dir.y, dir.x);
		vec2 pa = p - sa;
		float t = dot(pa, dir) / len;
		float v = dot(pa, perp) / hw;
		float tc = clamp(t, 0.0, 1.0);
		float width = sin(3.14159265 * pow(tc, 0.85));
		float dSide = (abs(v) - width) * hw;
		float dEnd = max(-t * len, (t - 1.0) * len);
		d = max(dSide, dEnd);
		float vein = exp(-abs(v) * 9.0) * smoothstep(0.06, 0.18, tc) * (1.0 - tc * 0.82) * 0.26;
		float depth = 0.88 + 0.14 * (1.0 - min(1.0, abs(v) / max(width, 0.01)));
		shade = min(vec3(1.0), shade * depth + vec3(vein));
	} else {
		if (sub < 0.5) {
			float hw = max(vRad.x, 0.001);
			float len = max(vRad.y, 0.001);
			vec2 dir = (sb - sa) / len;
			vec2 perp = vec2(-dir.y, dir.x);
			vec2 pa = p - sa;
			float t = dot(pa, dir) / len;
			float v = dot(pa, perp) / hw;
			float tc = clamp(t, 0.0, 1.0);
			float width = sin(3.14159265 * pow(tc, 1.32));
			float dSide = (abs(v) - width) * hw;
			float dEnd = max(-t * len, (t - 1.0) * len);
			d = max(dSide, dEnd);
			vec2 gp = vec2(t - 0.62, v + 0.28) * 3.8;
			float glint = exp(-dot(gp, gp)) * 0.55;
			shade = min(vec3(1.0), shade + vec3(glint));
		} else {
			float rx = max(sb.x, 1.0);
			float ry = max(sb.y, 1.0);
			float thick = vRad.x;
			vec2 q = (p - sa) / vec2(rx, ry);
			float r = length(q);
			float grad = max(length(q / vec2(rx, ry)), 0.0001);
			float dOuter = (abs(r - 1.0) / grad) - thick;
			float dInner = (abs(r - 0.58) / grad) - thick * 0.72;
			d = min(dOuter, dInner);
			alphaMul = dOuter <= dInner ? 1.0 : 0.55;
		}
	}

	float aa = max(0.65, fwidth(d) * 0.75);
	float alpha = (1.0 - smoothstep(-aa, aa, d)) * vCol.a * alphaMul;
	result = vec4(shade, alpha);
}
`

// WebGPU interfaces are not in TypeScript's DOM library yet. Keep the untyped
// browser API boundary isolated here; the model and shared instance format stay typed.
async function webgpu(canvas: HTMLCanvasElement): Promise<TreeRenderer | undefined> {
	const gpu = (navigator as Navigator & { gpu?: any }).gpu
	if (!gpu) {
		return
	}
	const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" })
	if (!adapter) {
		return
	}
	const device = await adapter.requestDevice()
	let context: any
	try {
		context = canvas.getContext("webgpu" as any)
		if (!context) {
			device.destroy()
			return
		}
		const format = gpu.getPreferredCanvasFormat()
		context.configure({ device, format, alphaMode: "opaque" })
		const module = device.createShaderModule({ code: WGSL_SHADER })
		const pipeline = await device.createRenderPipelineAsync({
			layout: "auto",
			vertex: {
				module,
				entryPoint: "vertex",
				buffers: [
					{
						arrayStride: TREE_INSTANCE_STRIDE,
						stepMode: "instance",
						attributes: [
							{ shaderLocation: 0, offset: 0, format: "float32x4" },
							{ shaderLocation: 1, offset: 16, format: "float32x4" },
							{ shaderLocation: 2, offset: 32, format: "float32x4" },
							{ shaderLocation: 3, offset: 48, format: "float32x4" }
						]
					}
				]
			},
			fragment: {
				module,
				entryPoint: "fragment",
				targets: [
					{
						format,
						blend: {
							color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" },
							alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" }
						}
					}
				]
			},
			primitive: { topology: "triangle-list" }
		})
		// GPUBufferUsage: COPY_DST | VERTEX = 0x28, COPY_DST | UNIFORM = 0x48
		const makeVertexBuffer = (capacity: number) =>
			device.createBuffer({ size: Math.max(1, capacity) * TREE_INSTANCE_STRIDE, usage: 0x28 })
		let staticCap = TREE_INITIAL_CAPACITY
		let staticBuffer = makeVertexBuffer(staticCap)
		let staticCount = 0
		let bgCap = 64
		let bgBuffer = makeVertexBuffer(bgCap)
		let fgCap = 512
		let fgBuffer = makeVertexBuffer(fgCap)
		const uniformBuffer = device.createBuffer({ size: 32, usage: 0x48 })
		const uniformData = new Float32Array(8)
		const bindGroup = device.createBindGroup({
			layout: pipeline.getBindGroupLayout(0),
			entries: [{ binding: 0, resource: { buffer: uniformBuffer } }]
		})
		let lost = false
		void device.lost.then(() => {
			lost = true
		})
		return {
			backend: "WebGPU",
			syncStatic(data, totalCount, dirtyOffset) {
				if (lost) {
					return
				}
				staticCount = totalCount
				if (totalCount === 0) {
					return
				}
				if (totalCount > staticCap) {
					while (staticCap < totalCount) {
						staticCap *= 2
					}
					staticBuffer.destroy()
					staticBuffer = makeVertexBuffer(staticCap)
					device.queue.writeBuffer(
						staticBuffer,
						0,
						data.buffer,
						data.byteOffset,
						totalCount * TREE_INSTANCE_STRIDE
					)
				} else if (dirtyOffset < totalCount) {
					const byteOffset = dirtyOffset * TREE_INSTANCE_STRIDE
					device.queue.writeBuffer(
						staticBuffer,
						byteOffset,
						data.buffer,
						data.byteOffset + byteOffset,
						(totalCount - dirtyOffset) * TREE_INSTANCE_STRIDE
					)
				}
			},
			draw(view, background, backgroundCount, foreground, foregroundCount) {
				if (lost) {
					throw new Error("Tree WebGPU device lost")
				}
				if (backgroundCount > bgCap) {
					while (bgCap < backgroundCount) {
						bgCap *= 2
					}
					bgBuffer.destroy()
					bgBuffer = makeVertexBuffer(bgCap)
				}
				if (foregroundCount > fgCap) {
					while (fgCap < foregroundCount) {
						fgCap *= 2
					}
					fgBuffer.destroy()
					fgBuffer = makeVertexBuffer(fgCap)
				}
				if (backgroundCount > 0) {
					device.queue.writeBuffer(
						bgBuffer,
						0,
						background.buffer,
						background.byteOffset,
						backgroundCount * TREE_INSTANCE_STRIDE
					)
				}
				if (foregroundCount > 0) {
					device.queue.writeBuffer(
						fgBuffer,
						0,
						foreground.buffer,
						foreground.byteOffset,
						foregroundCount * TREE_INSTANCE_STRIDE
					)
				}
				uniformData[0] = view.width
				uniformData[1] = view.height
				uniformData[2] = view.cameraX
				uniformData[3] = view.cameraY
				uniformData[4] = view.scale
				uniformData[5] = view.flash
				device.queue.writeBuffer(uniformBuffer, 0, uniformData)
				const encoder = device.createCommandEncoder()
				const pass = encoder.beginRenderPass({
					colorAttachments: [
						{
							view: context.getCurrentTexture().createView(),
							clearValue: BACKGROUND,
							loadOp: "clear",
							storeOp: "store"
						}
					]
				})
				pass.setPipeline(pipeline)
				pass.setBindGroup(0, bindGroup)
				if (backgroundCount > 0) {
					pass.setVertexBuffer(0, bgBuffer)
					pass.draw(6, backgroundCount)
				}
				if (staticCount > 0) {
					pass.setVertexBuffer(0, staticBuffer)
					pass.draw(6, staticCount)
				}
				if (foregroundCount > 0) {
					pass.setVertexBuffer(0, fgBuffer)
					pass.draw(6, foregroundCount)
				}
				pass.end()
				device.queue.submit([encoder.finish()])
			},
			destroy() {
				staticBuffer.destroy()
				bgBuffer.destroy()
				fgBuffer.destroy()
				uniformBuffer.destroy()
				context.unconfigure()
				device.destroy()
			}
		}
	} catch (error) {
		context?.unconfigure()
		device.destroy()
		throw error
	}
}

function webgl(canvas: HTMLCanvasElement): TreeRenderer | undefined {
	const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false })
	if (!gl) {
		return
	}
	const shaders: WebGLShader[] = []
	const program = gl.createProgram()!
	const makeVaoBuffer = (capacity: number, usage: number) => {
		const vao = gl.createVertexArray()!
		const buffer = gl.createBuffer()!
		gl.bindVertexArray(vao)
		gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
		gl.bufferData(gl.ARRAY_BUFFER, Math.max(1, capacity) * TREE_INSTANCE_STRIDE, usage)
		for (let loc = 0; loc < 4; loc++) {
			gl.enableVertexAttribArray(loc)
			gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, TREE_INSTANCE_STRIDE, loc * 16)
			gl.vertexAttribDivisor(loc, 1)
		}
		return { vao, buffer, capacity }
	}
	const staticSlot = makeVaoBuffer(TREE_INITIAL_CAPACITY, gl.STATIC_DRAW)
	let staticCount = 0
	const bgSlot = makeVaoBuffer(64, gl.DYNAMIC_DRAW)
	const fgSlot = makeVaoBuffer(512, gl.DYNAMIC_DRAW)
	const destroy = () => {
		for (const slot of [staticSlot, bgSlot, fgSlot]) {
			gl.deleteBuffer(slot.buffer)
			gl.deleteVertexArray(slot.vao)
		}
		shaders.forEach((shader) => gl.deleteShader(shader))
		gl.deleteProgram(program)
	}
	try {
		for (const [type, source] of [
			[gl.VERTEX_SHADER, GLSL_VERTEX],
			[gl.FRAGMENT_SHADER, GLSL_FRAGMENT]
		] as const) {
			const shader = gl.createShader(type)!
			shaders.push(shader)
			gl.shaderSource(shader, source)
			gl.compileShader(shader)
			if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
				throw new Error(gl.getShaderInfoLog(shader) ?? "Tree shader failed")
			}
			gl.attachShader(program, shader)
		}
		gl.linkProgram(program)
		if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
			throw new Error(gl.getProgramInfoLog(program) ?? "Tree pipeline failed")
		}
		const uSize = gl.getUniformLocation(program, "uSize")
		const uCamera = gl.getUniformLocation(program, "uCamera")
		const uParams = gl.getUniformLocation(program, "uParams")
		return {
			backend: "WebGL2",
			destroy,
			syncStatic(data, totalCount, dirtyOffset) {
				staticCount = totalCount
				if (totalCount === 0 || gl.isContextLost()) {
					return
				}
				gl.bindBuffer(gl.ARRAY_BUFFER, staticSlot.buffer)
				if (totalCount > staticSlot.capacity) {
					while (staticSlot.capacity < totalCount) {
						staticSlot.capacity *= 2
					}
					gl.bufferData(
						gl.ARRAY_BUFFER,
						staticSlot.capacity * TREE_INSTANCE_STRIDE,
						gl.STATIC_DRAW
					)
					gl.bufferSubData(
						gl.ARRAY_BUFFER,
						0,
						data.subarray(0, totalCount * TREE_INSTANCE_FLOATS)
					)
				} else if (dirtyOffset < totalCount) {
					gl.bufferSubData(
						gl.ARRAY_BUFFER,
						dirtyOffset * TREE_INSTANCE_STRIDE,
						data.subarray(
							dirtyOffset * TREE_INSTANCE_FLOATS,
							totalCount * TREE_INSTANCE_FLOATS
						)
					)
				}
			},
			draw(view, background, backgroundCount, foreground, foregroundCount) {
				if (gl.isContextLost()) {
					throw new Error("Tree WebGL context lost")
				}
				gl.viewport(0, 0, canvas.width, canvas.height)
				gl.clearColor(...BACKGROUND)
				gl.clear(gl.COLOR_BUFFER_BIT)
				gl.useProgram(program)
				gl.uniform2f(uSize, view.width, view.height)
				gl.uniform2f(uCamera, view.cameraX, view.cameraY)
				gl.uniform2f(uParams, view.scale, view.flash)
				gl.enable(gl.BLEND)
				gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)

				const drawDynamic = (
					slot: { vao: WebGLVertexArrayObject; buffer: WebGLBuffer; capacity: number },
					data: Float32Array,
					count: number
				) => {
					if (count <= 0) {
						return
					}
					gl.bindVertexArray(slot.vao)
					gl.bindBuffer(gl.ARRAY_BUFFER, slot.buffer)
					if (count > slot.capacity) {
						while (slot.capacity < count) {
							slot.capacity *= 2
						}
						gl.bufferData(
							gl.ARRAY_BUFFER,
							slot.capacity * TREE_INSTANCE_STRIDE,
							gl.DYNAMIC_DRAW
						)
					}
					gl.bufferSubData(
						gl.ARRAY_BUFFER,
						0,
						data.subarray(0, count * TREE_INSTANCE_FLOATS)
					)
					gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count)
				}

				drawDynamic(bgSlot, background, backgroundCount)
				if (staticCount > 0) {
					gl.bindVertexArray(staticSlot.vao)
					gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, staticCount)
				}
				drawDynamic(fgSlot, foreground, foregroundCount)
			}
		}
	} catch (error) {
		destroy()
		throw error
	}
}

function drawCanvasBatch(
	context: CanvasRenderingContext2D,
	data: Float32Array,
	count: number,
	view: TreeRenderView
): void {
	const { width, height, cameraX, cameraY, scale, flash } = view
	const sx = (wx: number) => width * 0.5 + (wx - cameraX) * scale
	const sy = (wy: number) => height * 0.5 - (wy - cameraY) * scale
	context.lineCap = "round"
	context.lineJoin = "round"

	for (let idx = 0; idx < count * TREE_INSTANCE_FLOATS; idx += TREE_INSTANCE_FLOATS) {
		const ax = data[idx]
		const ay = data[idx + 1]
		const bx = data[idx + 2]
		const by = data[idx + 3]
		const p1x = data[idx + 4]
		const p1y = data[idx + 5]
		const p1z = data[idx + 6]
		const p1w = data[idx + 7]
		const f = flash * data[idx + 13]
		const r = Math.round((data[idx + 8] + (1 - data[idx + 8]) * f) * 255)
		const g = Math.round((data[idx + 9] + (1 - data[idx + 9]) * f) * 255)
		const b = Math.round((data[idx + 10] + (1 - data[idx + 10]) * f) * 255)
		const a = data[idx + 11]
		const kind = data[idx + 12]
		const sub = data[idx + 14]
		const style = a < 0.999 ? `rgba(${r},${g},${b},${a})` : `rgb(${r},${g},${b})`
		context.strokeStyle = style
		context.fillStyle = style

		if (kind < 0.5) {
			const x0 = sx(ax)
			const y0 = sy(ay)
			const x1 = sx(bx)
			const y1 = sy(by)
			const minR = sub > 0.5 ? 0.9 : 0.55
			const r0 = Math.max(p1z * scale, minR)
			const r1 = Math.max(p1w * scale, minR)
			if (Math.abs(r0 - r1) < 0.25) {
				context.beginPath()
				context.lineWidth = r0 * 2
				context.moveTo(x0, y0)
				context.lineTo(x1, y1)
				context.stroke()
			} else {
				const dx = x1 - x0
				const dy = y1 - y0
				const len = Math.max(0.001, Math.hypot(dx, dy))
				const nx = -dy / len
				const ny = dx / len
				context.beginPath()
				context.moveTo(x0 + nx * r0, y0 + ny * r0)
				context.lineTo(x1 + nx * r1, y1 + ny * r1)
				context.arc(x1, y1, r1, Math.atan2(ny, nx), Math.atan2(-ny, -nx), true)
				context.lineTo(x0 - nx * r0, y0 - ny * r0)
				context.arc(x0, y0, r0, Math.atan2(-ny, -nx), Math.atan2(ny, nx), true)
				context.closePath()
				context.fill()
			}
		} else if (kind < 1.5) {
			const x0 = sx(ax)
			const y0 = sy(ay)
			const x1 = sx(bx)
			const y1 = sy(by)
			const r1 = Math.max(p1y * scale, 0.55)
			const uMax = p1z
			context.beginPath()
			context.lineWidth = r1 * 2
			context.moveTo(x0, y0)
			if (uMax >= 0.999) {
				context.bezierCurveTo(x0, y0 + (y1 - y0) * 0.45, x1, y0 + (y1 - y0) * 0.55, x1, y1)
			} else {
				const steps = 12
				for (let step = 1; step <= steps; step++) {
					const u = (uMax * step) / steps
					const v = 1 - u
					const fx = u * u * (3 - 2 * u)
					const fy = (3 * v * v * 0.45 + 3 * v * u * 0.55 + u * u) * u
					context.lineTo(x0 + (x1 - x0) * fx, y0 + (y1 - y0) * fy)
				}
			}
			context.stroke()
		} else if (kind < 2.5) {
			if (sub < 0.5) {
				const x0 = sx(ax)
				const y0 = sy(ay)
				const y1 = sy(by)
				const rExtra = p1z * scale
				const rTrunk = Math.max(p1w * scale, 0.65)
				context.beginPath()
				context.moveTo(x0 - rTrunk - rExtra, y0)
				context.quadraticCurveTo(x0 - rTrunk, y0 - (y0 - y1) * 0.3, x0 - rTrunk, y1)
				context.lineTo(x0 + rTrunk, y1)
				context.quadraticCurveTo(
					x0 + rTrunk,
					y0 - (y0 - y1) * 0.3,
					x0 + rTrunk + rExtra,
					y0
				)
				context.closePath()
				context.fill()
			} else {
				const x0 = sx(ax)
				const y0 = sy(ay)
				const x1 = sx(bx)
				const y1 = sy(by)
				const rParent = Math.max(p1x * scale, 0.55)
				const rBranch = Math.max(p1y * scale, 0.55)
				const uEnd = Math.min(p1z, 0.4)
				const v = 1 - uEnd
				const fx = uEnd * uEnd * (3 - 2 * uEnd)
				const fy = (3 * v * v * 0.45 + 3 * v * uEnd * 0.55 + uEnd * uEnd) * uEnd
				context.beginPath()
				context.lineWidth = rParent + rBranch
				context.moveTo(x0, y0)
				context.lineTo(x0 + (x1 - x0) * fx, y0 + (y1 - y0) * fy)
				context.stroke()
			}
		} else if (kind < 3.5) {
			const x0 = sx(ax)
			const y0 = sy(ay)
			const x1 = sx(bx)
			const y1 = sy(by)
			const dx = x1 - x0
			const dy = y1 - y0
			const len = Math.max(0.001, Math.hypot(dx, dy))
			const hw = p1z * scale
			const nx = (-dy / len) * hw * 1.15
			const ny = (dx / len) * hw * 1.15
			context.beginPath()
			context.moveTo(x0, y0)
			context.bezierCurveTo(
				x0 + dx * 0.28 + nx,
				y0 + dy * 0.28 + ny,
				x0 + dx * 0.72 + nx * 0.55,
				y0 + dy * 0.72 + ny * 0.55,
				x1,
				y1
			)
			context.bezierCurveTo(
				x0 + dx * 0.72 - nx * 0.55,
				y0 + dy * 0.72 - ny * 0.55,
				x0 + dx * 0.28 - nx,
				y0 + dy * 0.28 - ny,
				x0,
				y0
			)
			context.fill()
		} else {
			if (sub < 0.5) {
				const x0 = sx(ax)
				const y0 = sy(ay)
				const x1 = sx(bx)
				const y1 = sy(by)
				const dx = x1 - x0
				const dy = y1 - y0
				const len = Math.max(0.001, Math.hypot(dx, dy))
				const hw = p1z * scale
				const nx = (-dy / len) * hw * 1.25
				const ny = (dx / len) * hw * 1.25
				context.beginPath()
				context.moveTo(x0, y0)
				context.bezierCurveTo(
					x0 + dx * 0.45 + nx * 0.5,
					y0 + dy * 0.45 + ny * 0.5,
					x0 + dx * 0.95 + nx,
					y0 + dy * 0.95 + ny,
					x1,
					y1
				)
				context.bezierCurveTo(
					x0 + dx * 0.95 - nx,
					y0 + dy * 0.95 - ny,
					x0 + dx * 0.45 - nx * 0.5,
					y0 + dy * 0.45 - ny * 0.5,
					x0,
					y0
				)
				context.fill()
			} else {
				const cx = sx(ax)
				const cy = sy(ay)
				const rx = Math.max(bx * scale, 1)
				const ry = Math.max(by * scale, 1)
				const thick = Math.max(p1z * scale, 0.9)
				context.lineWidth = thick * 1.6
				context.beginPath()
				context.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2)
				context.stroke()
				context.globalAlpha = 0.55
				context.beginPath()
				context.ellipse(cx, cy, rx * 0.58, ry * 0.58, 0, 0, Math.PI * 2)
				context.stroke()
				context.globalAlpha = 1
			}
		}
	}
}

function canvas2d(canvas: HTMLCanvasElement): TreeRenderer | undefined {
	const context = canvas.getContext("2d", { alpha: false })
	if (!context) {
		return
	}
	let staticRef: Float32Array | undefined
	let staticCount = 0
	return {
		backend: "Canvas",
		destroy() {
			staticRef = undefined
			staticCount = 0
		},
		syncStatic(data, totalCount) {
			staticRef = data
			staticCount = totalCount
		},
		draw(view, background, backgroundCount, foreground, foregroundCount) {
			context.setTransform(canvas.width / view.width, 0, 0, canvas.height / view.height, 0, 0)
			context.fillStyle = "rgb(6,13,19)"
			context.fillRect(0, 0, view.width, view.height)
			drawCanvasBatch(context, background, backgroundCount, view)
			if (staticRef && staticCount > 0) {
				drawCanvasBatch(context, staticRef, staticCount, view)
			}
			drawCanvasBatch(context, foreground, foregroundCount, view)
		}
	}
}

/** Each attempt needs a fresh canvas: browsers lock a canvas to its first context type. */
export async function createTreeRenderer(
	makeCanvas: () => HTMLCanvasElement,
	skip = 0
): Promise<{ canvas: HTMLCanvasElement; renderer: TreeRenderer }> {
	const factories = [webgpu, webgl, canvas2d]
	for (let index = skip; index < factories.length; index++) {
		const canvas = makeCanvas()
		try {
			const renderer = await factories[index](canvas)
			if (renderer) {
				return { canvas, renderer }
			}
		} catch {
			/* Adapter rejection and context failure both advance to the next backend. */
		}
	}
	throw new Error("This browser does not support tree rendering")
}
// Rebuild with Zig 0.14.1: node build.mjs
import { execFileSync } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gzipSync } from "node:zlib"

const revision = "ea2f583d0d626fbbc1d06d41df80923f7604b8e5"
const source = "https://raw.githubusercontent.com/jyrkialakuijala/pajupilli/" + revision
const dir = await mkdtemp(join(tmpdir(), "pajupilli-bars-"))

// Adapt the pinned Bars engine to a single fixed-size instrument per worklet.
// Use upstream defaults, equal temperament and no process-wide cache or stdio.
function adapt(file, code) {
	if (file === "bars.h") {
		return code
			.replace("std::vector<Case> case_;", "Case case_[4] = {}; int cases = 0;")
			.replace("std::shared_ptr<const BarDesign> dPtr_;", "")
	}
	if (file !== "bars.cc") {
		return code
	}
	return code
		.replace(
			'#include "knob.h"',
			`
constexpr double knob(const char*, double v) { return v; }
constexpr double knobFrom(const char*, double v, double, bool, const char*) { return v; }`
		)
		.replace(
			'#include "maqam.h"',
			"inline double tunedHz(int n) { return 440 * std::exp2((n - 69) / 12.0); }"
		)
		.replace(/namespace \{\s*std::string barEnvFingerprint[\s\S]*?\/\/ --- The engine\./, "")
		.replace(
			/Bars::Bars\(double fs, const BarDesign& design\)[\s\S]*?fs_\(fs\)/,
			"Bars::Bars(double fs, const BarDesign& design) : d_(design), fs_(fs)"
		)
		.replace(
			/std::vector<double> K\(n \* n.*;/,
			"double K[n*n] = {}, M[n*n] = {}, V[n*n] = {};"
		)
		.replace("case_.push_back(k);", "case_[cases++] = k;")
		.replaceAll(/std::fprintf\(stderr,.*?;$/gm, "")
}

try {
	for (const file of ["bars.cc", "bars.h", "barshape_data.h", "rng.h", "streams.h", "vmath.h"]) {
		const response = await fetch(source + "/src/" + file)
		if (!response.ok) {
			throw new Error(file + ": HTTP " + response.status)
		}
		await writeFile(join(dir, file), adapt(file, await response.text()))
	}
	execFileSync(
		process.env.ZIG || "zig",
		[
			"c++",
			"-target",
			"wasm32-wasi",
			"-std=c++17",
			"-O3",
			"-fno-exceptions",
			"-fno-rtti",
			"-fno-threadsafe-statics",
			"-mexec-model=reactor",
			"-Wl,--strip-all",
			"-Wl,-z,stack-size=2097152",
			...[
				"prepare",
				"designSize",
				"setup",
				"keyFor",
				"strike",
				"damp",
				"render",
				"silence"
			].map((name) => "-Wl,--export=" + name),
			"-I.",
			"bars.cc",
			join(import.meta.dirname, "mallets.cc"),
			"-o",
			"mallets.wasm"
		],
		{ cwd: dir, stdio: "inherit" }
	)
	const bytes = await readFile(join(dir, "mallets.wasm"))
	const module = await WebAssembly.compile(bytes)
	const imports = WebAssembly.Module.imports(module)
	if (imports.length) {
		throw new Error("Unexpected imports: " + JSON.stringify(imports))
	}
	// Solve the tube modes here, never in the browser's audio callback. The
	// designs are fixed-size records in the same module's wasm32 memory layout.
	const dsp = new WebAssembly.Instance(module).exports
	dsp._initialize()
	const designs = []
	for (let model = 0; model < 6; model++) {
		const address = dsp.prepare(model)
		designs.push(new Uint8Array(dsp.memory.buffer, address, dsp.designSize()).slice())
	}
	await writeFile(
		join(import.meta.dirname, "designs.bin"),
		gzipSync(Buffer.concat(designs), { level: 9 })
	)
	await writeFile(join(import.meta.dirname, "mallets.wasm"), bytes)
} finally {
	await rm(dir, { recursive: true, force: true })
}
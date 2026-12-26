// Rebuild the bundled module with Zig 0.14.1: node build.mjs
import { execFileSync } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const revision = "ea2f583d0d626fbbc1d06d41df80923f7604b8e5"
const source = "https://raw.githubusercontent.com/jyrkialakuijala/pajupilli/" + revision
const dir = await mkdtemp(join(tmpdir(), "pajupilli-"))
const target = join(import.meta.dirname, "bell-tree.wasm")
try {
	for (const file of ["modal.cc", "modal.h", "rng.h", "streams.h", "vmath.h"]) {
		const response = await fetch(source + "/src/" + file)
		if (!response.ok) {
			throw new Error(file + ": HTTP " + response.status)
		}
		let code = await response.text()
		if (file === "modal.cc") {
			// WebAssembly has no environment variables or CLI. Skip the AVX padding
			// so each cup only advances its two or three sounding modes.
			code = code
				.replace('#include "knob.h"', "constexpr bool bodyOut() { return false; }")
				.replace(/static const float kBowNoise = .*?;/, "constexpr float kBowNoise = 0.1f;")
				.replace("std::min(int(kModes), (d.n + 15) & ~15)", "d.n")
		}
		await writeFile(join(dir, file), code)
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
			...["setup", "tune", "hit", "render", "silence"].map((name) => "-Wl,--export=" + name),
			"-I.",
			"modal.cc",
			join(import.meta.dirname, "bell-tree.cc"),
			"-o",
			"bell-tree.wasm"
		],
		{ cwd: dir, stdio: "inherit" }
	)
	const bytes = await readFile(join(dir, "bell-tree.wasm"))
	if (WebAssembly.Module.imports(await WebAssembly.compile(bytes)).length) {
		throw new Error("Expected a standalone WebAssembly module")
	}
	await writeFile(target, bytes)
} finally {
	await rm(dir, { recursive: true, force: true })
}
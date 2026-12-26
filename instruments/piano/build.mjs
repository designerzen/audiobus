// Rebuild with Zig 0.14.1: node build.mjs
import { join } from "node:path"
import {
	compilePajupilli,
	KERNELTIME_SHIM,
	KNOB_SHIM,
	LITE_BASE_SHIMS,
	MAQAM_SHIM,
	stripStderr
} from "../pajupilli-build.mjs"

const { bytes } = await compilePajupilli({
	prefix: "pajupilli-piano-",
	files: [
		"piano.cc",
		"piano.h",
		"pianoboard_data.h",
		"pianoinst.cc",
		"pianoinst.h",
		"pianotrim_data.h",
		"pianomidtrim_data.h",
		"pianostrike.cc",
		"pianostrike.h",
		"pianostriketable.h",
		"pianostriketrim_data.h",
		"brightgrand.cc",
		"brightgrand.h",
		"brightboard_data.h",
		"brighttrim_data.h",
		"upright.cc",
		"upright.h",
		"uprightboard_data.h",
		"uprighttrim_data.h",
		"uprightmidtrim_data.h",
		"harpsichord.cc",
		"harpsichord.h",
		"harpsichordboard_data.h",
		"detune.h",
		"roll.h",
		"rng.h",
		"streams.h",
		"vmath.h"
	],
	sources: [
		"piano.cc",
		"pianoinst.cc",
		"pianostrike.cc",
		"brightgrand.cc",
		"upright.cc",
		"harpsichord.cc"
	],
	localSources: [join(import.meta.dirname, "piano-browser.cc")],
	exports: ["setup", "noteOn", "noteOff", "pedal", "setParams", "render", "silence"],
	extraFlags: ["-msimd128", "-ffast-math", "-fno-finite-math-only"],
	output: join(import.meta.dirname, "piano.wasm"),
	shims: {
		...LITE_BASE_SHIMS,
		"knob.h": KNOB_SHIM,
		"maqam.h": MAQAM_SHIM,
		"kerneltime.h": KERNELTIME_SHIM
	},
	adapt(file, code) {
		code = stripStderr(code)
			.replaceAll("alignas(64)", "")
			.replaceAll("thread_local ", "")
			.replace(/#include <mutex>/g, "")
			.replace(/#include <thread>/g, "")
			.replace(/static std::mutex \w+;/g, "")
			.replace(/std::mutex \w+;/g, "")
			.replace(/std::lock_guard<std::mutex> \w+\(\w+\);/g, "")
		if (file === "piano.cc") {
			code = code
				.replace('knob("PJ_PIANO_ALLSTRINGS", 1)', 'knob("PJ_PIANO_ALLSTRINGS", 0)')
				.replaceAll("+ 15) & ~15", "+ 3) & ~3")
		}
		if (file === "pianoinst.cc") {
			code = code
				.replace(
					/struct StrikeLogOwner\s*\{[\s\S]*?\}\s*\/\/\s*namespace\s*\n\s*void startPianoStrikeLog\(\)\s*\{[\s\S]*?\n\}/,
					"}  // namespace\nvoid startPianoStrikeLog() {}"
				)
				.replace(
					/static void logStrike\(const StrikeLine&[\s\S]*?\n\}/,
					"static void logStrike(const StrikeLine&) {}"
				)
				.replace(
					/if\s*\(std::strncmp\(inst\.name,\s*"dulcimer"[\s\S]*?return dulcimerDesign\(\);/,
					""
				)
		}
		return code
	}
})
console.log("piano.wasm:", bytes.length, "bytes")
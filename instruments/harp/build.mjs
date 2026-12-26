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
	prefix: "pajupilli-harp-",
	files: [
		"harp.cc",
		"harp.h",
		"harpboard_data.h",
		"harpinst.cc",
		"harpinst.h",
		"harplean.h",
		"struckhands.h",
		"rng.h",
		"streams.h",
		"vmath.h"
	],
	sources: ["harp.cc", "harpinst.cc"],
	localSources: [join(import.meta.dirname, "harp-browser.cc")],
	exports: ["setup", "noteOn", "noteOff", "pedal", "setParams", "render", "silence"],
	extraFlags: ["-msimd128", "-ffast-math", "-fno-finite-math-only"],
	output: join(import.meta.dirname, "harp.wasm"),
	shims: {
		...LITE_BASE_SHIMS,
		"knob.h": KNOB_SHIM,
		"maqam.h": MAQAM_SHIM,
		"kerneltime.h": KERNELTIME_SHIM
	},
	adapt(file, code) {
		code = stripStderr(code).replaceAll("alignas(64)", "")
		if (file === "harp.h") {
			code = code.replace("kMaxModes = 128", "kMaxModes = 64")
		}
		if (file === "harp.cc") {
			code = code.replace("(std::max(n, 1) + 15) / 16 * 16", "(std::max(n, 1) + 3) / 4 * 4")
		}
		return code
	}
})
console.log("harp.wasm:", bytes.length, "bytes")
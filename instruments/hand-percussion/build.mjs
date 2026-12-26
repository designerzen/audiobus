// Rebuild with Zig 0.14.1: node build.mjs
import { join } from "node:path"
import { compilePajupilli, KNOB_SHIM, LITE_BASE_SHIMS, stripStderr } from "../pajupilli-build.mjs"

const { bytes } = await compilePajupilli({
	prefix: "pajupilli-handperc-",
	files: [
		"modal.cc",
		"modal.h",
		"metalperc.cc",
		"metalperc.h",
		"woodperc.cc",
		"woodperc.h",
		"rng.h",
		"streams.h",
		"vmath.h"
	],
	sources: ["modal.cc", "metalperc.cc", "woodperc.cc"],
	localSources: [join(import.meta.dirname, "hand-percussion.cc")],
	exports: ["setup", "noteOn", "noteOff", "setParams", "render", "silence"],
	output: join(import.meta.dirname, "hand-percussion.wasm"),
	shims: {
		...LITE_BASE_SHIMS,
		"knob.h": KNOB_SHIM
	},
	adapt(file, code) {
		code = stripStderr(code)
		if (file === "modal.cc") {
			code = code
				.replace(/static const float kBowNoise = .*?;/, "constexpr float kBowNoise = 0.1f;")
				.replace("std::min(int(kModes), (d.n + 15) & ~15)", "d.n")
		}
		if (file === "metalperc.cc") {
			code = code.replace(/std::getenv\("PJ_TRI_SIZE"\)/g, "((const char*)nullptr)")
		}
		return code
	}
})
console.log("hand-percussion.wasm:", bytes.length, "bytes")
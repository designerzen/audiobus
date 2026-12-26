// Rebuild with Zig 0.14.1: node build.mjs
import { join } from "node:path"
import {
	compilePajupilli,
	KNOB_SHIM,
	LITE_BASE_SHIMS,
	MAQAM_SHIM,
	stripStderr
} from "../pajupilli-build.mjs"

const { bytes } = await compilePajupilli({
	prefix: "pajupilli-modal-",
	files: [
		"modal.cc",
		"modal.h",
		"modalinst.cc",
		"modalinst.h",
		"vibwheel.cc",
		"vibwheel.h",
		"vibbar_data.h",
		"rattle.h",
		"roll.h",
		"freeplan.h",
		"banjoplan.h",
		"kotoplan.h",
		"bellmoves.h",
		"heldhands.h",
		"pluckhands.h",
		"struckhands.h",
		"lapsway.h",
		"rng.h",
		"streams.h",
		"vmath.h"
	],
	sources: ["modal.cc", "modalinst.cc", "vibwheel.cc"],
	localSources: [join(import.meta.dirname, "modal-browser.cc")],
	exports: ["setup", "noteOn", "noteOff", "pedal", "pitchBend", "setParams", "render", "silence"],
	output: join(import.meta.dirname, "modal.wasm"),
	shims: {
		...LITE_BASE_SHIMS,
		"knob.h": KNOB_SHIM,
		"maqam.h": MAQAM_SHIM,
		"sfx.h": `#pragma once
namespace pajupilli {
struct Sfx {
  enum Type { kFretNoise };
  Sfx(Type, double) {}
  void seed(unsigned) {}
  void reset() {}
  void noteOn(int, double, double = 0) {}
  void noteOff(int) {}
  void bravo(double) {}
  bool applauding() const { return false; }
  void setCheer(double) {}
  float sample(float* sd) { if (sd) *sd = 0; return 0; }
};
}
`,
		"cymbal.h": `#pragma once
namespace pajupilli {
struct CymbalSpec {};
inline CymbalSpec cymbalSpec(int) { return {}; }
struct Cymbal {
  Cymbal(const CymbalSpec&, double, int) {}
  void strike(double, double, double) {}
  float sample(float* sd = nullptr) { if (sd) *sd = 0; return 0; }
};
}
`,
		"plate.h": `#pragma once
#include <string>
namespace pajupilli {
inline std::string binaryIdentity() { return "browser"; }
}
`,
		"compass.h": `#pragma once
namespace pajupilli {
struct Compass { enum How { kFolded, kSilent }; };
inline void compassNote(Compass::How, int, int, int) {}
inline bool compassFor(const char*, int*, int*) { return false; }
}
`,
		"sing_hindustani.h": `#pragma once
namespace pajupilli {
struct HindustaniPiece { bool on = false; int sa = -1; int raga = 0; };
inline const HindustaniPiece& hindustaniPiece() { static HindustaniPiece p; return p; }
inline unsigned ragaMask(int) { return 0u; }
}
`,
		"guitar.h": `#pragma once
namespace pajupilli {
struct Guitar {
  static constexpr int kStrings = 6;
  double stopped(int) const { return 0; }
  double bent(int) const { return 0; }
  double modeAmp(int, int) const { return 0; }
  double frequency(int) const { return 440; }
};
}
`
	},
	adapt(file, code) {
		code = stripStderr(code)
		if (file === "modal.cc") {
			code = code
				.replace(/static const float kBowNoise = .*?;/, "constexpr float kBowNoise = 0.1f;")
				.replace("std::min(int(kModes), (d.n + 15) & ~15)", "d.n")
		}
		if (file === "modalinst.h") {
			code = '#include "vibwheel.h"\n' + code
		}
		if (file === "modalinst.cc") {
			// Skip POSIX filesystem cache + reverse cymbal pre-render (unused in browser).
			code = code
				.replace(/#include <sys\/stat\.h>/g, "")
				.replace(/#include <unistd\.h>/g, "")
				.replace(/#include <mutex>/g, "")
				.replace(/static std::mutex \w+;/g, "")
				.replace(/std::lock_guard<std::mutex> \w+\(\w+\);/g, "")
				.replace(/std::getenv\([^)]*\)/g, "((const char*)nullptr)")
				.replace(/extern char\*\* environ;/g, "")
				.replace(
					/const Design kModalDesign = \{[^;]*\};/,
					"const Design kModalDesign = {};"
				)
				.replace(
					/std::string revCymbalCache\([\s\S]*?return dir \+ name;\s*\}/,
					'std::string revCymbalCache(double, uint64_t*) { return ""; }'
				)
				.replace(
					/case kRevCymbal:\s*\{[\s\S]*?(?=\n\s*default:)/,
					"case kRevCymbal: break;\n"
				)
		}
		return code
	}
})
console.log("modal.wasm:", bytes.length, "bytes")
// Rebuild with Zig 0.14.1: node build.mjs
import { join } from "node:path"
import {
	compilePajupilli,
	KNOB_SHIM,
	LITE_BASE_SHIMS,
	MAQAM_SHIM,
	stripStderr
} from "../pajupilli-build.mjs"

const wasi = {
	wasi_snapshot_preview1: {
		fd_close: () => 0,
		fd_seek: () => 0,
		fd_write: () => 0,
		fd_fdstat_get: () => 0,
		proc_exit: () => {},
		environ_sizes_get: () => 0,
		environ_get: () => 0,
		clock_time_get: () => 0
	}
}

function makePlateHeader(cachedOffs) {
	const arr = cachedOffs
		? `static const double kOffs[${cachedOffs.length}] = {${cachedOffs.map((v) => v.toPrecision(15)).join(",")}};`
		: "static const double kOffs[1] = {0};"
	return `#pragma once
#include <cstdint>
#include <string>
#include <vector>
namespace pajupilli {
inline std::vector<double>& capturedTineOffs() {
  static std::vector<double> v;
  return v;
}
struct BlobOut {
  std::string s;
  template <typename T> void put(const T&) {}
  void put(const std::vector<double>& v) { capturedTineOffs() = v; }
  void putStr(const std::string&) {}
};
struct BlobIn {
  explicit BlobIn(const std::string&) {}
  bool ok = ${cachedOffs ? "true" : "false"};
  void get(std::vector<double>& v) {
    ${arr}
    v.assign(kOffs, kOffs + ${cachedOffs ? cachedOffs.length : 0});
  }
};
inline bool loadBuildCache(const char*, const std::string&, std::string*) { return ${cachedOffs ? "true" : "false"}; }
inline void storeBuildCache(const char*, const std::string&, const std::string&) {}
}
`
}

function commonConfig(cachedOffs) {
	return {
		prefix: "pajupilli-epiano-",
		files: [
			"tinepiano.cc",
			"tinepiano.h",
			"reedpiano.cc",
			"reedpiano.h",
			"clavi.cc",
			"clavi.h",
			"clavtone_data.h",
			"rng.h",
			"streams.h",
			"vmath.h"
		],
		sources: ["tinepiano.cc", "reedpiano.cc", "clavi.cc"],
		localSources: [join(import.meta.dirname, "electric-piano.cc")],
		exports: [
			"setup",
			"noteOn",
			"noteOff",
			"pedal",
			"pitchBend",
			"setMod",
			"setMute",
			"setParams",
			"render",
			"silence",
			...(cachedOffs ? [] : ["dumpTineOffs", "dumpTineOffsCount"])
		],
		output: join(import.meta.dirname, "electric-piano.wasm"),
		shims: {
			...LITE_BASE_SHIMS,
			"knob.h": KNOB_SHIM,
			"maqam.h": MAQAM_SHIM,
			"plate.h": makePlateHeader(cachedOffs),
			"director.h": `#pragma once
namespace pajupilli {
inline bool jazzPiece() { return false; }
inline bool rotaryRoom() { return false; }
inline bool ampedPiece() { return false; }
}
`,
			"guitaramp.h": `#pragma once
namespace pajupilli {
struct GuitarAmp {
  struct Preset { const char* name = ""; double blend = 0; bool diAlign = false; double hpOut = 0; };
  struct Pickup { double L, R, C, pot; };
  static Preset cleanCombo() { return {}; }
  GuitarAmp(double, const Preset&) {}
  void connect(const Pickup&, double) {}
  void seedVoice(unsigned) {}
  void reset() {}
  float process(float x) { return x; }
};
}
`,
			"rotary.h": `#pragma once
#include "streams.h"
namespace pajupilli {
struct Rotary { static constexpr int kRays = 1; };
struct LesliePair {
  void setup(double, Stream, Stream) {}
  void seed(unsigned) {}
  void reset() {}
  void setFast(bool) {}
  bool roomMics() const { return false; }
  bool process(float x, double& l, double& r, double& sum) { l = r = sum = x; return false; }
  void queueEarly(float, float) {}
  void takeEarly(int, float*, float*, float) {}
};
}
`
		},
		adapt(file, code) {
			code = stripStderr(code)
			if (file === "tinepiano.cc") {
				code = code
					.replace(/#include <mutex>/g, "")
					.replace(/static std::mutex \w+;/g, "")
					.replace(/std::lock_guard<std::mutex> \w+\(\w+\);/g, "")
				if (!cachedOffs) {
					code += `
extern "C" const double* dumpTineOffs() { return pajupilli::capturedTineOffs().data(); }
extern "C" int dumpTineOffsCount() { return int(pajupilli::capturedTineOffs().size()); }
`
				}
			}
			return code
		}
	}
}

// Pass 1: regulate Rhodes strike line once at build time and capture the 88 offsets.
let offs = []
await compilePajupilli({
	...commonConfig(null),
	postProcess(module) {
		const dsp = new WebAssembly.Instance(module, wasi).exports
		dsp._initialize()
		dsp.setup(48000, 0)
		const count = dsp.dumpTineOffsCount()
		const ptr = dsp.dumpTineOffs()
		offs = Array.from(new Float64Array(dsp.memory.buffer, ptr, count))
		if (offs.length !== 88) {
			throw new Error("Expected 88 Rhodes strike offsets, got " + offs.length)
		}
	}
})

// Pass 2: embed the precomputed strike-line regulation so browser init is instant.
const { bytes } = await compilePajupilli(commonConfig(offs))
console.log("electric-piano.wasm:", bytes.length, "bytes (embedded", offs.length, "Rhodes offsets)")
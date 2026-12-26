// Rebuild with Zig 0.14.1: node build.mjs
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { Worker } from "node:worker_threads"
import { gzipSync } from "node:zlib"
import { compilePajupilli, KNOB_SHIM, MAQAM_SHIM, stripStderr } from "../pajupilli-build.mjs"

const commonFiles = [
	"bore.cc",
	"bore.h",
	"tube.cc",
	"tube.h",
	"flute.cc",
	"flute.h",
	"recorders.cc",
	"recorders.h",
	"player.cc",
	"player.h",
	"reed.cc",
	"reed.h",
	"reedplayer.cc",
	"reedplayer.h",
	"performer.cc",
	"performer.h",
	"designs.cc",
	"instruments.cc",
	"instrument.h",
	"vibwheel.cc",
	"vibwheel.h",
	"popmode.cc",
	"popmode.h",
	"windshape.h",
	"windplayer.h",
	"lapsway.h",
	"bodycourse.h",
	"director.h",
	"velline.h",
	"iqa.h",
	"saxwall.h",
	"saxwall.cc",
	"heldaim.h",
	"longnote.h",
	"drone.h",
	"airnoise.h",
	"learningbare.h",
	"lipcontact.h",
	"calibrate.h",
	"gmkeys_data.h",
	"gmlevels_data.h",
	"levels_data.h",
	"velgain_data.h",
	"velgain_contact.h",
	"rng.h",
	"streams.h",
	"vmath.h"
]

const commonSources = [
	"bore.cc",
	"tube.cc",
	"flute.cc",
	"recorders.cc",
	"player.cc",
	"reed.cc",
	"reedplayer.cc",
	"performer.cc",
	"designs.cc",
	"instruments.cc",
	"vibwheel.cc",
	"popmode.cc",
	"saxwall.cc"
]

const commonShims = {
	"knob.h": KNOB_SHIM,
	"maqam.h": MAQAM_SHIM,
	"songclock.h": `#pragma once
namespace pajupilli {
struct SongClock {
  bool playing = false, valid = false, pause = false;
  double now = 0, start = 0, bpm = 120, beat = 0, beatLen = 0.5, beatsPerBar = 4.0;
  int tonic = -1;
  bool minor = false;
  static SongClock& get() { static SongClock c; return c; }
};
}
`,
	"heard.h": `#pragma once
#include <cstdio>
#include <string>
namespace pajupilli {
struct Heard {
  static double keyHz(int) { return 0; }
  static bool active() { return false; }
};
template <typename... Args>
inline void say(FILE*, const char*, Args&&...) {}
inline void sayAt(double, const std::string&) {}
}
`,
	"organ.h": `#pragma once
#include <string>
namespace pajupilli {
enum OrganTemperament { kTet12, kWerckmeister3, kMeantone, kKirnberger3, kNeidhardt, kLehman };
inline bool organLike() { return false; }
inline bool organTuningByName(const std::string&, OrganTemperament&) { return false; }
inline double temperamentCentsOf(OrganTemperament, int) { return 0.0; }
}
`,
	"percextras.h": `#pragma once
namespace pajupilli {
struct Instrument;
inline bool percExtras(const Instrument&) { return false; }
inline bool percExtrasName(const char*) { return false; }
}
`,
	"slurs.h": `#pragma once
namespace pajupilli {
struct SlurGesture {
  float fingers = 1, lead = 0, air = 0, airT = 0.03f;
  float lip = 0, lipT = 0.03f, dip = 0, dipT = 0.08f;
  float tongue = 0, floor = 0;
  float aperture = 0, firm = 0, focus = 0, vowel = 0, vowelAt = 0, setT = 0.06f;
  bool fails = false;
};
struct AttackGesture {
  float release = 1, rise = 1, push = 0, pushT = 0.03f;
  float lip = 0, lipT = 0.03f, aperture = 0, firm = 0, vowel = 0, vowelAt = 0, setT = 0.06f;
};
inline bool slurGesture(const char*, int, int, double, SlurGesture*, double = 1, bool = false) { return false; }
inline bool attackGesture(const char*, int, double, AttackGesture*) { return false; }
inline void practisedAttacks(bool) {}
inline bool toneGesture(const char*, int, int, double, double, AttackGesture*) { return false; }
inline void addTone(AttackGesture*, const AttackGesture&) {}
struct TrillSense {
  int before = -1;
  bool at(int from, int to, double sounded) {
    const bool t = to == before && from != to && from >= 0 && sounded < 0.25 && (to > from ? to - from : from - to) <= 5;
    before = from;
    return t;
  }
  void reset() { before = -1; }
};
}
`,
	"plate.h": `#pragma once
#include <string>
namespace pajupilli {
inline std::string binaryIdentity() { return "browser"; }
inline bool loadBuildCache(const char*, const std::string&, std::string*) { return false; }
inline void storeBuildCache(const char*, const std::string&, const std::string&) {}
}
`,
	"voice.h": `#pragma once
#include <cmath>
#include <memory>
#include <vector>
#include "tube.h"
#include "performer.h"
#include "flute.h"
#include "player.h"
#include "reed.h"
#include "reedplayer.h"
namespace pajupilli {
class Voice {
 public:
  explicit Voice(const Instrument& inst) : model_(makeModel(inst)), player_(makePlayer(*model_)), inFs_(inst.fs) {}
  static std::unique_ptr<Tube> makeModel(const Instrument& inst) {
    if (inst.reed()) return std::make_unique<Reed>(inst);
    return std::make_unique<Flute>(inst);
  }
  static std::unique_ptr<Performer> makePlayer(Tube& t) {
    if (t.instrument().reed()) return std::make_unique<ReedPlayer>(static_cast<Reed&>(t));
    return std::make_unique<Player>(static_cast<Flute&>(t));
  }
  Tube& model() { return *model_; }
  Performer& player() { return *player_; }
  void seed(unsigned s) { model_->seed(s); player_->seed(s); }
  void render(float* out, int n) {
    if (inFs_ == 48000.0) {
      player_->render(out, n);
      return;
    }
    const double step = inFs_ / 48000.0;
    const int need = int(std::ceil(phase_ + step * n)) + 2;
    buf_.resize(size_t(need));
    player_->render(buf_.data(), need);
    for (int i = 0; i < n; ++i) {
      const double pos = phase_ + i * step;
      const int k = std::min(need - 2, std::max(0, int(pos)));
      const float f = float(pos - k);
      out[i] = buf_[size_t(k)] * (1.f - f) + buf_[size_t(k + 1)] * f;
    }
    phase_ = std::fmod(phase_ + n * step, 1.0);
  }
 private:
  std::unique_ptr<Tube> model_;
  std::unique_ptr<Performer> player_;
  double inFs_ = 48000.0, phase_ = 0.0;
  std::vector<float> buf_;
};
}
`
}

function adaptCode(file, code) {
	code = stripStderr(code)
		.replaceAll("alignas(64)", "")
		.replaceAll("thread_local ", "")
		.replace(/#include <mutex>/g, "")
		.replace(/#include <thread>/g, "")
		.replace(/static std::mutex \w+;/g, "")
		.replace(/std::mutex \w+;/g, "")
		.replace(/std::lock_guard<std::mutex> \w+\(\w+\);/g, "")
	if (file === "calibrate.cc") {
		code =
			`namespace std {
struct thread {
  template <typename F> explicit thread(F&& f) { f(); }
  void join() {}
  static unsigned hardware_concurrency() { return 1; }
};
}\n` +
			code
				.replace(/#include <sys\/stat\.h>/g, "")
				.replace(/#include <unistd\.h>/g, "")
				.replace(/#include <dirent\.h>/g, "")
				.replace(/extern char\*\* environ;/g, "")
				.replace(
					/static std::string cachePath\([\s\S]*?return dir \+ name;\s*\}/,
					'static std::string cachePath(const Instrument&, double, int, int) { return ""; }'
				)
				.replaceAll('knob("PJ_CALHOLD", 1)', 'knob("PJ_CALHOLD", 0)')
				.replaceAll('knob("PJ_CALWANDER", 6)', 'knob("PJ_CALWANDER", 0)')
				.replaceAll('knob("PJ_CAL_SOFTREACH", 1)', 'knob("PJ_CAL_SOFTREACH", 0)')
				.replace(/std::to_string\(getpid\(\)\)/g, '"0"')
	}
	return code
}

// Pass 1: calibrate all 15 woodwinds (skip if calibrations.bin already exists unless --recalibrate).
const calPath = join(import.meta.dirname, "calibrations.bin")
const recalibrate = process.argv.includes("--recalibrate")
if (recalibrate) {
	const calibrations = new Array(15)
	await compilePajupilli({
		prefix: "pajupilli-winds-cal-",
		files: [...commonFiles, "calibrate.cc", "analysis.h"],
		sources: [...commonSources, "calibrate.cc"],
		localSources: [join(import.meta.dirname, "woodwinds.cc")],
		exports: ["prepare", "calSize", "calBuffer", "setup"],
		extraFlags: ["-DPJ_WITH_CALIBRATE", "-msimd128", "-ffast-math", "-fno-finite-math-only"],
		output: join(import.meta.dirname, "woodwinds.wasm"),
		shims: commonShims,
		adapt: adaptCode,
		async postProcess(_module, bytes) {
			const workerCode = `
const { parentPort, workerData } = require("node:worker_threads")
const wasi = { wasi_snapshot_preview1: new Proxy({}, { get: () => () => 0 }) }
const mod = new WebAssembly.Module(workerData.bytes)
const dsp = new WebAssembly.Instance(mod, wasi).exports
dsp._initialize()
const t0 = performance.now()
const ptr = dsp.prepare(workerData.index)
const size = dsp.calSize()
const rec = new Uint8Array(dsp.memory.buffer, ptr, size).slice()
parentPort.postMessage({ index: workerData.index, rec, ms: performance.now() - t0 })
`
			const queue = Array.from({ length: 15 }, (_, i) => i)
			const concurrency = Math.min(8, queue.length)
			async function runNext() {
				while (queue.length) {
					const index = queue.shift()
					await new Promise((resolve, reject) => {
						const w = new Worker(workerCode, {
							eval: true,
							workerData: { bytes, index }
						})
						w.on("message", ({ index: i, rec, ms }) => {
							calibrations[i] = rec
							console.log(
								`  calibrated model ${i} (${rec.length} B) in ${ms.toFixed(0)} ms`
							)
							resolve()
						})
						w.on("error", reject)
					})
				}
			}
			await Promise.all(Array.from({ length: concurrency }, () => runNext()))
		}
	})
	await writeFile(calPath, gzipSync(Buffer.concat(calibrations), { level: 9 }))
}

// Pass 2: lean browser WASM without calibrate.cc.
const { bytes } = await compilePajupilli({
	prefix: "pajupilli-winds-",
	files: commonFiles,
	sources: commonSources,
	localSources: [join(import.meta.dirname, "woodwinds.cc")],
	exports: [
		"calBuffer",
		"calSize",
		"setup",
		"noteOn",
		"noteOff",
		"pedal",
		"pitchBend",
		"setMod",
		"setBreath",
		"setParams",
		"render",
		"silence"
	],
	extraFlags: ["-msimd128", "-ffast-math", "-fno-finite-math-only"],
	output: join(import.meta.dirname, "woodwinds.wasm"),
	shims: commonShims,
	adapt: adaptCode
})
console.log("woodwinds.wasm:", bytes.length, "bytes")
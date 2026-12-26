// Shared Zig 0.14.1 WebAssembly builder for Pajupilli physical models.
import { execFileSync } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

export const PAJUPILLI_REVISION = "be6dd19e1d16a1e3fd7cdb31730413336456cc4e"
const SOURCE_BASE =
	"https://raw.githubusercontent.com/jyrkialakuijala/pajupilli/" + PAJUPILLI_REVISION

export const KNOB_SHIM = `#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <string>
namespace pajupilli {
inline bool parseDoubleC(const char*, const char**, double*) { return false; }
inline double knob(const char*, double def) { return def; }
inline int knobInt(const char*, int def, int lo, int hi) {
  return std::clamp(def, lo, hi);
}
inline double knobFrom(const char*, double def, double, bool, const char*) { return def; }
inline double knobRange(const char*, double def, double lo, double hi, const char*) {
  return std::clamp(def, lo, hi);
}
inline bool offWord(const char*) { return false; }
inline std::string knobWord(const char*) { return ""; }
inline bool bodyOut() { return false; }
inline double vibOut() { return 1.0; }
}
`

export const MAQAM_SHIM = `#pragma once
#include <cmath>
#include <string>
namespace pajupilli {
inline double tunedHz(int midi, double a4 = 440.0) { return a4 * std::exp2((midi - 69) / 12.0); }
inline double tunedHz(const char*, int midi, double a4 = 440.0) { return tunedHz(midi, a4); }
inline double tunedCents(int) { return 0.0; }
inline double tunedCents(const char*, int) { return 0.0; }
inline double keyCents(int) { return 0.0; }
inline double tubeCents(int) { return 0.0; }
inline double blownHz(double midi) { return 440.0 * std::exp2((midi - 69.0) / 12.0); }
inline double tunedRatio(int) { return 1.0; }
inline double tunedA4(const char*) { return 440.0; }
inline bool isMaqam() { return false; }
inline bool tunedToMaqam() { return false; }
inline double tuningA4() { return 440.0; }
inline double concertPitch() { return 440.0; }
struct MaqamInput {};
struct MaqamReading {};
struct KeyTuning { bool on = false; double cents[128] = {}; };
inline KeyTuning& keyTuning() { static KeyTuning kt; return kt; }
}
`

export const KERNELTIME_SHIM = `#pragma once
#define PJ_KERNEL_TIME(name) ((void)0)
namespace pajupilli {
struct KernelTimer {
  explicit KernelTimer(const char*) {}
  void add(double) {}
};
struct KernelScope {
  explicit KernelScope(const char*) {}
};
}
`

// Lightweight Tube + Performer + Instrument base for non-wind physical models
// (percussion, modal, strings, electric pianos, harp, piano) without pulling in Bore.
export const LITE_BASE_SHIMS = {
	"instrument.h": `#pragma once
#include <cmath>
#include <cstring>
namespace pajupilli {
enum class Kind { kFlute, kDuct, kEndBlown, kReed, kLip, kCircuit, kString, kModal };
struct NoteInfo { const char* holes = nullptr; int reg = 1; };
struct Design { const NoteInfo* notes = nullptr; const NoteInfo* alt = nullptr; int nPipes = 0; };
struct Instrument {
  const char* name = "";
  int transpose = 0;
  int lo = 0, hi = 127;
  double lengthScale = 1, boreScale = 1, wallScale = 1;
  double fs = 48000;
  double boreLen = 0;
  bool piccolo = false, bFoot = false;
  double gainDb = 0, gain = 1.0;
  Kind kind = Kind::kModal;
  const Design* design = nullptr;
  const char* family = "";
  bool reed() const { return kind == Kind::kReed; }
  bool lip() const { return kind == Kind::kLip; }
  bool circuit() const { return kind == Kind::kCircuit; }
  bool plucked() const { return kind == Kind::kString; }
  bool modal() const { return kind == Kind::kModal; }
};
inline double noteFrequency(int midi, double a4 = 440.0) { return a4 * std::exp2((midi - 69) / 12.0); }
inline bool isPercussion(const Instrument&) { return false; }
inline double levelTrim(const Instrument&) { return 1.0; }
inline bool noteLeadsApplied() { return false; }
inline double noteLead(const Instrument&) { return 0.0; }
}
`,
	"tube.h": `#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>
#include "instrument.h"
#include "knob.h"
#include "rng.h"
namespace pajupilli {
class Tube {
 public:
  explicit Tube(const Instrument& inst) : inst_(inst), fs_(inst.fs), kOut_(1.0) {}
  virtual ~Tube() = default;
  const Instrument& instrument() const { return inst_; }
  double fs() const { return fs_; }
  double outScale() const { return kOut_; }
  virtual void seed(unsigned s) {
    rng_.reseed(familySeed((uint64_t(22222) << 32) | s, Stream::kTubeNoise, s));
  }
  virtual void process(float* out, int n) {
    for (int i = 0; i < n; ++i) out[i] = sample();
  }
  virtual double testResponse() const { return 0; }
  virtual void testClick(double) {}
  virtual const float* takeSide(int) { return nullptr; }
  virtual int parts() const { return 0; }
  virtual const float* partPlaces() const { return nullptr; }
  virtual const float* partLobes() const { return nullptr; }
  virtual const float* takePart(int, int) { return nullptr; }
  virtual bool ownEarly() const { return false; }
  virtual bool ownLate() const { return false; }
  virtual void takeEarly(int, float*, float*, float) {}
  virtual void resetAir() { dcX_ = dcY_ = 0; }
  void settle() { resetAir(); }
  virtual void playedIn(const char*) {}
  virtual void setBowed(bool) {}
  void beamOn(int, double, double, double, double, double, double, double) {}
  int beamBands() const { return 0; }
  void keepSide() {}
  void setBellPose(double, double, const double*) {}
 protected:
  virtual void controlStep() {}
  virtual float sample() = 0;
  template <typename SampleFn, typename StepFn, typename SettleFn>
  void processLoop(float* out, int n, SampleFn&& samp, StepFn&&, SettleFn&&) {
    for (int i = 0; i < n; ++i) out[i] = samp();
  }
  float finish(float y) {
    const float a = float(1.0 - 2.0 * 3.14159265358979323846 * 5.0 / fs_);
    dcY_ = y - dcX_ + a * dcY_;
    dcX_ = y;
    return float(kOut_) * dcY_;
  }
  Instrument inst_;
  double fs_ = 48000;
  double kOut_ = 1.0;
  Rng rng_{streamSeed(Stream::kTubeNoise)};
  float dcX_ = 0, dcY_ = 0;
  double testDp_ = 0;
  const float* room_ = nullptr;
  int roomN_ = 0, roomPos_ = 0;
  long long resets_ = 0;
};
}
`,
	"performer.h": `#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include "tube.h"
namespace pajupilli {
struct SoundingSet;
enum CueField {
  kCueOwnLen = 0, kCuePhraseEnd = 1, kCueSlide = 2, kCueAccent = 3,
  kCueVib = 4, kCueStaccato = 5, kCueLegato = 6, kCueMute = 7, kCueLevel = 8, kCueFields = 12
};
struct Cue { float v[kCueFields] = {}; };
class Performer {
 public:
  explicit Performer(Tube& t) : tube_(t), inst_(t.instrument()), fs_(t.fs()) {}
  virtual ~Performer() = default;
  virtual void noteOn(int midi, int velocity) = 0;
  virtual void noteOff(int midi) = 0;
  virtual void render(float* out, int n) = 0;
  virtual void seed(unsigned) {}
  virtual void setDynamics(double d) { dyn_ = std::clamp(d, 0.0, 1.0); }
  virtual void setBrightness(double b) { brightness_ = std::clamp(b, 0.1, 4.0); }
  virtual void setAir(double a) { air_ = std::clamp(a, 0.0, 1.0); }
  virtual void setVibrato(double v) { vib_ = std::clamp(v, 0.0, 1.0); }
  virtual void setVibratoRate(double r) { vibRate_ = std::clamp(r, 0.5, 15.0); }
  virtual void setHardness(double h) { hardness_ = std::clamp(h, 0.2, 3.0); }
  virtual void setRelease(double r) { release_ = std::clamp(r, 0.005, 1.0); }
  virtual void setBreath(double b) { breathCtl_ = b; }
  virtual void setFlutter(double f) { flutter_ = std::clamp(f, 0.0, 1.0); }
  virtual void setModWheel(double w) { modWheel_ = std::clamp(w, 0.0, 1.0); }
  virtual void setMute(double m) { mute_ = std::clamp(m, 0.0, 1.0); }
  virtual void setHold(bool h) { hold_ = h; }
  virtual void sustainPedal(int cc) { setHold(cc >= 64); }
  virtual void setLipRoll(double r) { if (std::isfinite(r)) roll_ = std::clamp(r, -1.0, 1.0); }
  virtual void setPitchBend(double b) { setLipRoll(b); }
  virtual double bendCents() const { return 200.0; }
  virtual void setPizzicato(double) {}
  virtual void setFormantSpread(double) {}
  virtual bool setKnob(int, double) { return false; }
  virtual void soundController(int, int) {}
  virtual bool voicesKeys() const { return false; }
  virtual void voiceKey(int, double) {}
  virtual void rawVelocity(int) {}
  virtual void setBand(const SoundingSet*, int) {}
  virtual double tuning(int) const { return 0; }
  virtual void setCue(const Cue&) {}
  virtual void clearCue() { cued_ = false; }
  virtual bool busy() const { return blowing_; }
  virtual int sounding() const { return note_; }
 protected:
  double vibOut() const { return 1.0; }
  double vibOrWheel() const { return std::max(vib_, modWheel_); }
  void articulate(int midi, int velocity, bool) {
    note_ = midi;
    vel_ = velocity;
    sinceOn_ = 0;
  }
  void tick(double dt) {
    clock_ += dt;
    now_ += dt;
    sinceOn_ += dt;
  }
  Tube& tube_;
  const Instrument& inst_;
  double fs_ = 48000;
  int note_ = -1, vel_ = 80;
  bool blowing_ = false, hold_ = false, cued_ = false;
  Cue cue_;
  double dyn_ = 0.7, brightness_ = 1.0, air_ = 0.5, vib_ = 0.0, vibRate_ = 5.5;
  double hardness_ = 1.0, release_ = 0.05, breathCtl_ = 0.0, flutter_ = 0.0;
  double modWheel_ = 0.0, mute_ = 0.0, roll_ = 0.0, vibDepth_ = 0.0;
  double clock_ = 0, now_ = 0, sinceOn_ = 0;
};
}
`,
	"songclock.h": `#pragma once
namespace pajupilli {
struct SongClock {
  bool playing = false;
  bool valid = false;
  bool pause = false;
  double now = 0, start = 0, bpm = 120, beat = 0, beatLen = 0.5;
  int tonic = -1;
  bool minor = false;
  static SongClock& get() { static SongClock c; return c; }
};
}
`,
	"heard.h": `#pragma once
#include <cstdio>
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
	"band.h": `#pragma once
#include <cstdint>
namespace pajupilli {
enum BandKind { kBandPluck = 0, kBandWind = 1, kBandBow = 2 };
inline double bandPartial(BandKind, double, int) { return 0; }
struct BandNote { int key = 0; double hz = 440, at = 0, weight = 0; int part = 0; double f = 440, level = 0; int pitch = 60; };
struct BandListener {
  double f0 = 440, at = 0;
  const double* pl = nullptr;
  const double* pw = nullptr;
  const double* pk = nullptr;
  int np = 0, self = -1, pitch = 60;
  bool hearOwn = false;
};
struct SoundingSet {
  const BandNote* find(int, int) const { return nullptr; }
  double now() const { return 0; }
};
inline double bandPull(const SoundingSet&, const BandListener&, double* w = nullptr) { if (w) *w = 0; return 0; }
inline bool bandPlaying() { return false; }
inline const char* bandStyle() { return ""; }
}
`,
	"director.h": `#pragma once
namespace pajupilli {
struct DirectorCue {};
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
`
}

async function loadPajupilliFile(file) {
	if (process.env.PAJUPILLI_SRC) {
		return readFile(join(process.env.PAJUPILLI_SRC, file), "utf8")
	}
	const response = await fetch(SOURCE_BASE + "/src/" + file)
	if (!response.ok) {
		throw new Error(`${file}: HTTP ${response.status}`)
	}
	return response.text()
}

export function stripStderr(code) {
	return code
		.replaceAll(/^\s*(?:std::)?fprintf\(stderr,[^\n]*\);/gm, "  (void)0;")
		.replaceAll(/std::getenv\([^)]*\)/g, "((const char*)nullptr)")
}

export async function compilePajupilli({
	prefix = "pajupilli-",
	files = [],
	sources = [],
	localSources = [],
	exports = [],
	output,
	shims = {},
	adapt = (_file, code) => code,
	stackSize = 2097152,
	extraFlags = [],
	postProcess
}) {
	const dir = await mkdtemp(join(tmpdir(), prefix))
	try {
		for (const file of files) {
			const raw = await loadPajupilliFile(file)
			await writeFile(join(dir, file), adapt(file, raw))
		}
		for (const [name, content] of Object.entries(shims)) {
			await writeFile(join(dir, name), content)
		}
		const wasmPath = join(dir, "out.wasm")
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
				"-fno-finite-math-only",
				"-mexec-model=reactor",
				"-Wl,--strip-all",
				`-Wl,-z,stack-size=${stackSize}`,
				...exports.map((name) => "-Wl,--export=" + name),
				...extraFlags,
				"-I.",
				...sources,
				...localSources,
				"-o",
				wasmPath
			],
			{ cwd: dir, stdio: "inherit" }
		)
		const bytes = await readFile(wasmPath)
		const module = await WebAssembly.compile(bytes)
		for (const imp of WebAssembly.Module.imports(module)) {
			if (imp.module !== "wasi_snapshot_preview1") {
				throw new Error(`Unexpected WASM import: ${imp.module}.${imp.name}`)
			}
		}
		if (postProcess) {
			await postProcess(module, bytes, dir)
		}
		await writeFile(output, bytes)
		return { bytes, module }
	} finally {
		await rm(dir, { recursive: true, force: true }).catch(() => {})
	}
}
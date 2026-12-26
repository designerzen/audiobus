// Browser player adapted from Pajupilli's bore.cc, tube.cc, flute.cc, recorders.cc,
// player.cc, reed.cc, reedplayer.cc and designs.cc (Jyrki Alakuijala, Apache-2.0).
// Covers Flutes (Concert Flute, Piccolo, Alto Flute, Bass Flute, Soprano Recorder,
// Alto Recorder, Ocarina, Pan Flute) and Reeds (Clarinet, Soprano/Alto/Tenor/Baritone
// Saxophone, Oboe, Bassoon).
#include "instrument.h"
#include "flute.h"
#include "player.h"
#include "reed.h"
#include "reedplayer.h"
#include "calibrate.h"
#include <algorithm>
#include <cmath>
#include <cstring>
#include <memory>
#include <vector>

namespace pajupilli {
// Unused non-woodwind instrument registries referenced by instruments.cc.
extern const Instrument kBrass[1] = {};
extern const int kNumBrass = 0;
extern const Instrument kLeads[1] = {};
extern const int kNumLeads = 0;
extern const Instrument kPlucked[1] = {};
extern const int kNumPlucked = 0;
extern const Instrument kModals[1] = {};
extern const int kNumModals = 0;
extern const Instrument kOrchestraHit = {"orchestra-hit", 0, 60, 60, 1, 1, 1, 48000, 0, false, false, 0, 1, Kind::kString, nullptr, "orchestra"};
extern const Instrument kStringEnsemble1 = {"strings", 0, 60, 60, 1, 1, 1, 48000, 0, false, false, 0, 1, Kind::kString, nullptr, "orchestra"};
extern const Instrument kStringEnsemble2 = {"slow-strings", 0, 60, 60, 1, 1, 1, 48000, 0, false, false, 0, 1, Kind::kString, nullptr, "orchestra"};
extern const Instrument kStringTremolo = {"tremolo-strings", 0, 60, 60, 1, 1, 1, 48000, 0, false, false, 0, 1, Kind::kString, nullptr, "orchestra"};
extern const Instrument kStringPizzicato = {"pizzicato-strings", 0, 60, 60, 1, 1, 1, 48000, 0, false, false, 0, 1, Kind::kString, nullptr, "orchestra"};
extern const Instrument kChoirInstruments[1] = {};
extern const int kNumChoirInstruments = 0;
extern const Instrument kBrassSection = {"brass-section", 0, 60, 60, 1, 1, 1, 48000, 0, false, false, 0, 1, Kind::kString, nullptr, "brass-section"};
double tubaFs(double def) { return def; }
double drumTrimDb(const char*) { return 0.0; }
uint64_t drumTrimEpoch() { return 0; }
bool isPercussion(const Instrument&) { return false; }
bool& folkPiece() { static bool v = false; return v; }
bool& jazzPiece() { static bool v = false; return v; }
bool& ampedPiece() { static bool v = false; return v; }
Iqa& iqaPiece() { static Iqa v; return v; }
bool& flamencoPiece() { static bool v = false; return v; }
bool& tangoPiece() { static bool v = false; return v; }
int& pieceEra() { static int v = 0; return v; }
#ifndef PJ_WITH_CALIBRATE
double chanterJustCents(const Instrument&, int) { return 0.0; }
#endif
}  // namespace pajupilli

using namespace pajupilli;
namespace {
constexpr int kModels = 15;
constexpr const char* kNames[kModels] = {
    // Flutes (0..7)
    "flute",
    "piccolo",
    "alto",
    "bass",
    "soprano-recorder",
    "alto-recorder",
    "ocarina",
    "panflute",
    // Reeds (8..14)
    "clarinet",
    "soprano-sax",
    "alto-sax",
    "tenor-sax",
    "baritone-sax",
    "oboe",
    "bassoon"
};
constexpr float kGains[kModels] = {
    // Flutes
    2.20f, 2.40f, 1.80f, 1.80f, 4.50f, 3.20f, 4.80f, 2.60f,
    // Reeds
    2.40f, 1.80f, 1.50f, 1.40f, 1.60f, 2.00f, 1.40f
};

Calibration cal;
std::unique_ptr<Tube> model;
std::unique_ptr<Performer> player;
const Instrument* curInst = nullptr;
int currentModel = -1;
double outRate = 48000;
double inRate = 48000;
double resPhase = 0;
float hist[4] = {};
float output[2][128];
float gain = 1.0f;
double stereoL = 0, stereoR = 0;

float level(float x) {
  x *= gain;
  return x / std::sqrt(1.f + x * x);
}

int foldNote(int midi) {
  if (!curInst) return midi;
  int lo = curInst->lo + curInst->transpose;
  int hi = curInst->hi + curInst->transpose;
  while (midi < lo) midi += 12;
  while (midi > hi) midi -= 12;
  return std::clamp(midi, lo, hi);
}

void build(double rate, int index, bool applyCal) {
  index = std::clamp(index, 0, kModels - 1);
  currentModel = index;
  outRate = rate;
  player.reset();
  model.reset();

  curInst = findInstrument(kNames[index]);
  if (!curInst) curInst = &concertFlute();
  inRate = curInst->fs;
  resPhase = 0;
  std::memset(hist, 0, sizeof hist);
  stereoL = stereoR = 0;
  gain = float(kGains[index] * curInst->gain * levelTrim(*curInst));

  if (curInst->reed()) {
    auto m = std::make_unique<Reed>(*curInst);
    auto p = std::make_unique<ReedPlayer>(*m);
    if (applyCal) p->setCalibration(cal);
    player = std::move(p);
    model = std::move(m);
  } else {
    auto m = std::make_unique<Flute>(*curInst);
    auto p = std::make_unique<Player>(*m);
    if (applyCal) p->setCalibration(cal);
    player = std::move(p);
    model = std::move(m);
  }
}
}  // namespace

extern "C" Calibration* calBuffer() { return &cal; }
extern "C" int calSize() { return sizeof(cal); }

#ifdef PJ_WITH_CALIBRATE
extern "C" Calibration* prepare(int index) {
  if (index >= 0 && index < kModels) {
    const Instrument* inst = findInstrument(kNames[index]);
    if (inst) cal = calibrate(*inst, 440.0, nullptr);
  }
  return &cal;
}
#endif

extern "C" float* setup(double rate, int index) {
  build(rate, index, true);
  return output[0];
}

extern "C" void noteOn(int midi, int velocity) {
  if (!player) return;
  player->noteOn(foldNote(std::clamp(midi, 0, 127)), std::clamp(velocity, 1, 127));
}

extern "C" void noteOff(int midi) {
  if (!player) return;
  player->noteOff(foldNote(std::clamp(midi, 0, 127)));
}

extern "C" void pedal(int cc) {
  if (!player) return;
  player->sustainPedal(std::clamp(cc, 0, 127));
}

extern "C" void pitchBend(double norm) {
  if (!player) return;
  player->setLipRoll(std::clamp(norm, -1.0, 1.0));
}

extern "C" void setMod(double value) {
  if (!player) return;
  player->setModWheel(std::clamp(value, 0.0, 1.0));
}

extern "C" void setBreath(double value) {
  if (!player) return;
  player->setBreath(std::clamp(value, 0.0, 1.0) - 0.5);
}

extern "C" void setParams(double dynamics, double brightness, double air, double vibrato) {
  if (!player) return;
  player->setDynamics(std::clamp(dynamics, 0.0, 1.0));
  player->setBrightness(0.3 + 2.2 * std::clamp(brightness, 0.0, 1.0));
  player->setAir(std::clamp(air, 0.0, 1.0));
  player->setVibrato(0.15 * std::clamp(vibrato, 0.0, 1.0));
}

extern "C" void silence() {
  if (currentModel >= 0) build(outRate, currentModel, true);
}

extern "C" bool render(int count, float width) {
  if (!player || !model) return false;
  count = std::clamp(count, 0, 128);
  const double step = inRate / outRate;
  const int need = (inRate == outRate)
      ? count
      : int(std::floor(resPhase + step * count)) + 2;
  float raw[512];
  const int nIn = std::clamp(need, 0, 512);
  if (nIn > 0) player->render(raw, nIn);

  // Subtle all-pass stereo decorrelation for natural room width while preserving mono sum.
  const double a1 = 0.35, a2 = -0.35;
  if (inRate == outRate) {
    for (int i = 0; i < count; ++i) {
      const float x = raw[i];
      const double yL = -a1 * x + stereoL;
      stereoL = x + a1 * yL;
      const double yR = -a2 * x + stereoR;
      stereoR = x + a2 * yR;
      const float s = float(0.25 * (yL - yR)) * width;
      output[0][i] = level(x + s);
      output[1][i] = level(x - s);
    }
  } else {
    int consumed = 0;
    for (int i = 0; i < count; ++i) {
      while (resPhase >= 1.0 && consumed < nIn) {
        hist[0] = hist[1];
        hist[1] = hist[2];
        hist[2] = hist[3];
        hist[3] = raw[consumed++];
        resPhase -= 1.0;
      }
      const float t = float(resPhase);
      // 4-point Catmull-Rom cubic interpolation
      const float y0 = hist[0], y1 = hist[1], y2 = hist[2], y3 = hist[3];
      const float c0 = y1;
      const float c1 = 0.5f * (y2 - y0);
      const float c2 = y0 - 2.5f * y1 + 2.0f * y2 - 0.5f * y3;
      const float c3 = 0.5f * (y3 - y0) + 1.5f * (y1 - y2);
      const float x = ((c3 * t + c2) * t + c1) * t + c0;
      const double yL = -a1 * x + stereoL;
      stereoL = x + a1 * yL;
      const double yR = -a2 * x + stereoR;
      stereoR = x + a2 * yR;
      const float s = float(0.25 * (yL - yR)) * width;
      output[0][i] = level(x + s);
      output[1][i] = level(x - s);
      resPhase += step;
    }
    while (consumed < nIn) {
      hist[0] = hist[1];
      hist[1] = hist[2];
      hist[2] = hist[3];
      hist[3] = raw[consumed++];
      resPhase -= 1.0;
    }
  }
  return player->busy();
}

// Browser player adapted from Pajupilli's piano.cc, pianoinst.cc, brightgrand.cc,
// upright.cc and harpsichord.cc (Jyrki Alakuijala, Apache-2.0).
// Covers Grand Piano, Bright Piano, Upright Piano and Harpsichord.
#include "pianoinst.h"
#include "harpsichord.h"
#include <algorithm>
#include <cmath>
#include <memory>

using namespace pajupilli;
namespace pajupilli {
PianoDesign dulcimerDesign() { return {}; }
}  // namespace pajupilli
namespace {
constexpr int kModels = 4;
struct Spec {
  const char* name;
  int lo, hi;
  float gain;
};
constexpr Spec kSpecs[kModels] = {
    {"grand-piano",   21, 108, 0.65f},
    {"bright-piano",  21, 108, 0.42f},
    {"upright-piano", 21, 108, 0.72f},
    {"harpsichord",   29,  89, 3.20f},
};

std::unique_ptr<PianoModel> model;
std::unique_ptr<Performer> player;
PianoPlayer* pianist = nullptr;
int currentModel = -1;
double currentRate = 48000;
float output[2][128];
float gain = 0.72f;

float level(float x) {
  x *= gain;
  return x / std::sqrt(1.f + x * x);
}

void build(double rate, int index) {
  index = std::clamp(index, 0, kModels - 1);
  currentModel = index;
  currentRate = rate;
  player.reset();
  model.reset();
  pianist = nullptr;

  const Spec& sp = kSpecs[index];
  Instrument inst;
  inst.name = sp.name;
  inst.family = index == 3 ? "harpsichord" : "piano";
  inst.lo = sp.lo;
  inst.hi = sp.hi;
  inst.fs = rate;
  inst.kind = Kind::kString;
  gain = sp.gain;

  model = std::make_unique<PianoModel>(inst);
  if (index == 3) {
    player = std::make_unique<HarpsichordPlayer>(*model);
  } else {
    auto p = std::make_unique<PianoPlayer>(*model);
    pianist = p.get();
    player = std::move(p);
  }
}
}  // namespace

extern "C" float* setup(double rate, int index) {
  build(rate, index);
  return output[0];
}

extern "C" void noteOn(int midi, int velocity) {
  if (!player) return;
  player->noteOn(std::clamp(midi, 0, 127), std::clamp(velocity, 1, 127));
}

extern "C" void noteOff(int midi) {
  if (!player) return;
  player->noteOff(std::clamp(midi, 0, 127));
}

extern "C" void pedal(int ccNum, int ccVal) {
  if (!player) return;
  ccVal = std::clamp(ccVal, 0, 127);
  if (ccNum == 64) {
    player->sustainPedal(ccVal);
  } else if (ccNum == 66 && pianist) {
    pianist->sostenuto(ccVal);
  } else if (ccNum == 67) {
    if (pianist) pianist->softPedal(ccVal);
    else player->setMute(ccVal / 127.0);
  }
}

extern "C" void setParams(double brightness, double hardness) {
  if (!player) return;
  player->setBrightness(0.3 + 2.2 * std::clamp(brightness, 0.0, 1.0));
  player->setHardness(0.5 + 1.5 * std::clamp(hardness, 0.0, 1.0));
}

extern "C" void silence() {
  if (currentModel >= 0) build(currentRate, currentModel);
}

extern "C" bool render(int count, float width) {
  if (!player || !model) return false;
  count = std::clamp(count, 0, 128);
  float mono[128] = {};
  player->render(mono, count);
  const float* side = model->takeSide(count);
  for (int i = 0; i < count; ++i) {
    const float m = mono[i];
    const float s = side ? side[i] * width : 0.f;
    output[0][i] = level(m + s);
    output[1][i] = level(m - s);
  }
  return player->busy() || !model->piano().asleep();
}

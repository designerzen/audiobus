// Browser player adapted from Pajupilli's tinepiano.cc, reedpiano.cc and clavi.cc
// (Jyrki Alakuijala, Apache-2.0): Rhodes (Tine), Wurlitzer (Reed), Clavinet.
#include "tinepiano.h"
#include "reedpiano.h"
#include "clavi.h"
#include <algorithm>
#include <cmath>
#include <memory>

using namespace pajupilli;
namespace {
constexpr int kModels = 3;
// 0: Rhodes (Suitcase preamp), 1: Wurlitzer, 2: Clavinet
std::unique_ptr<Tube> model;
std::unique_ptr<Performer> player;
TinePianoModel* tine = nullptr;
ReedPianoModel* reed = nullptr;
ClaviModel* clav = nullptr;
int currentModel = -1;
double currentRate = 48000;
float output[2][128];
float gain = 1.0f;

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
  tine = nullptr;
  reed = nullptr;
  clav = nullptr;

  Instrument inst;
  inst.fs = rate;
  inst.kind = Kind::kString;
  if (index == 0) {
    inst.name = "electric-piano-1";
    inst.family = "tinepiano";
    inst.lo = 21;
    inst.hi = 108;
    gain = 0.55f;
    tinePianoOut() = 0;  // Suitcase preamp direct: warm stereo vibrato
    auto m = std::make_unique<TinePianoModel>(inst);
    tine = m.get();
    player = std::make_unique<TinePianoPlayer>(*m);
    model = std::move(m);
  } else if (index == 1) {
    inst.name = "electric-piano-reed";
    inst.family = "reedpiano";
    inst.lo = 33;
    inst.hi = 96;
    gain = 1.50f;
    auto m = std::make_unique<ReedPianoModel>(inst);
    reed = m.get();
    player = std::make_unique<ReedPianoPlayer>(*m);
    model = std::move(m);
  } else {
    inst.name = "clavi";
    inst.family = "clavi";
    inst.lo = 29;
    inst.hi = 88;
    gain = 0.52f;
    auto m = std::make_unique<ClaviModel>(inst);
    clav = m.get();
    player = std::make_unique<ClaviPlayer>(*m);
    model = std::move(m);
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

extern "C" void setMute(double value) {
  if (!player) return;
  player->setMute(std::clamp(value, 0.0, 1.0));
}

extern "C" void setParams(double brightness, double tremDepth, double tremRate) {
  if (!player) return;
  player->setBrightness(0.3 + 2.2 * std::clamp(brightness, 0.0, 1.0));
  if (tine) {
    // TinePianoPlayer uses K3 (depth) and K4 (rate)
    player->setKnob(3, std::clamp(tremDepth, 0.0, 1.0));
    player->setKnob(4, std::clamp(tremRate, 0.0, 1.0));
  } else if (reed) {
    player->setKnob(3, std::clamp(tremDepth, 0.0, 1.0));
    player->setKnob(4, std::clamp(tremRate, 0.0, 1.0));
  } else if (clav) {
    // Clavinet: tremDepth maps to envelope filter sensitivity, tremRate maps to yarn mute
    clav->setEnvelope(std::clamp(tremDepth, 0.0, 1.0));
    player->setMute(std::clamp(tremRate, 0.0, 1.0));
  }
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
  return player->busy() || (tine && !tine->asleep()) || (reed && !reed->asleep());
}

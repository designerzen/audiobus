// Browser player adapted from Pajupilli's harp.cc and harpinst.cc
// (Jyrki Alakuijala, Apache-2.0): 47-string concert harp with spruce soundboard.
#include "harpinst.h"
#include <algorithm>
#include <cmath>
#include <memory>

using namespace pajupilli;
namespace {
std::unique_ptr<HarpModel> model;
std::unique_ptr<HarpPlayer> player;
double currentRate = 48000;
float output[2][128];
constexpr float kGain = 0.72f;

float level(float x) {
  x *= kGain;
  return x / std::sqrt(1.f + x * x);
}

void build(double rate) {
  currentRate = rate;
  player.reset();
  model.reset();
  Instrument inst;
  inst.name = "harp";
  inst.family = "harp";
  inst.lo = 24;
  inst.hi = 103;
  inst.fs = rate;
  inst.kind = Kind::kString;
  model = std::make_unique<HarpModel>(inst);
  player = std::make_unique<HarpPlayer>(*model);
}
}  // namespace

extern "C" float* setup(double rate) {
  build(rate);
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

extern "C" void setParams(double brightness, double hardness) {
  if (!player) return;
  // Brightness >= 1.6 plucks pres de la table (near the soundboard).
  player->setBrightness(0.3 + 2.2 * std::clamp(brightness, 0.0, 1.0));
  player->setHardness(0.5 + 1.5 * std::clamp(hardness, 0.0, 1.0));
}

extern "C" void silence() {
  build(currentRate);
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
  return player->busy() || !model->harp().asleep();
}

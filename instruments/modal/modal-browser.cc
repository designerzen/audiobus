// Browser player adapted from Pajupilli's modalinst.cc (Jyrki Alakuijala, Apache-2.0).
// Covers Kalimba, Mbira, Steel Drums, Agogo, Tinkle Bell, Vibraphone, Sitar, Banjo, Shamisen, Koto.
#include "modalinst.h"
#include <algorithm>
#include <cmath>
#include <memory>

using namespace pajupilli;
namespace pajupilli {
int kotoFold(int key) {
  while (key < kKotoOpenLo) key += 12;
  while (key > kKotoOpenHi + 2) key -= 12;
  return key;
}
}  // namespace pajupilli
namespace {
constexpr int kModels = 10;
struct Spec {
  const char* name;
  const char* family;
  int lo, hi;
  float gain;
};
constexpr Spec kSpecs[kModels] = {
    {"kalimba",     "kalimba",    48, 88, 0.75f},
    {"mbira",       "kalimba",    36, 96, 0.65f},
    {"steel-drums", "pan",        52, 90, 0.42f},
    {"agogo",       "agogo",      48, 96, 0.45f},
    {"tinkle-bell", "bell",       48, 108, 0.85f},
    {"vibraphone",  "vibraphone", 53, 89, 1.00f},
    {"sitar",       "sitar",      48, 84, 0.35f},
    {"banjo",       "banjo",      50, 84, 0.30f},
    {"shamisen",    "shamisen",   48, 84, 0.38f},
    {"koto",        "koto",       48, 84, 2.20f},
};

std::unique_ptr<ModalModel> model;
std::unique_ptr<ModalPlayer> player;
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

  const Spec& sp = kSpecs[index];
  Instrument inst;
  inst.name = sp.name;
  inst.lo = sp.lo;
  inst.hi = sp.hi;
  inst.fs = rate;
  inst.kind = Kind::kModal;
  inst.family = sp.family;
  gain = sp.gain;

  model = std::make_unique<ModalModel>(inst);
  player = std::make_unique<ModalPlayer>(*model);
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
  player->setPitchBend(std::clamp(norm, -1.0, 1.0));
}

extern "C" void setParams(double brightness, double hardness, double motorDepth, double motorSpeed) {
  if (!player) return;
  player->setBrightness(brightness);
  player->setHardness(hardness);
  player->setKnob(3, std::clamp(motorDepth, 0.0, 1.0));
  player->setKnob(4, std::clamp(motorSpeed, 0.0, 1.0));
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
  return player->busy() || !model->asleep();
}

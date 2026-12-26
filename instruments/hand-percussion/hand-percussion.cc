// Browser player adapted from Pajupilli's metalperc.cc and woodperc.cc
// (Jyrki Alakuijala, Apache-2.0): Triangle (small/medium/large), Cowbell, Claves, Wood Blocks.
#include "metalperc.h"
#include "woodperc.h"
#include <algorithm>
#include <cmath>
#include <memory>

using namespace pajupilli;
namespace {
constexpr int kModels = 6;
constexpr const char* kNames[kModels] = {
    "triangle", "small-triangle", "large-triangle", "cowbell", "claves", "wood-blocks"
};

std::unique_ptr<Tube> model;
std::unique_ptr<Performer> player;
MetalPercModel* metal = nullptr;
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
  metal = nullptr;

  Instrument inst;
  inst.name = kNames[index];
  inst.fs = rate;
  inst.kind = Kind::kString;
  inst.family = index < 4 ? "metalperc" : "woodperc";

  // Gains calibrated for comfortable attack headroom at velocity 100 across all 6 models.
  constexpr float kGains[kModels] = {0.42f, 0.45f, 0.40f, 0.48f, 0.65f, 0.55f};
  gain = kGains[index];

  if (index < 4) {
    auto m = std::make_unique<MetalPercModel>(inst);
    metal = m.get();
    player = std::make_unique<MetalPercPlayer>(*m);
    model = std::move(m);
  } else {
    auto m = std::make_unique<WoodPercModel>(inst);
    player = std::make_unique<WoodPercPlayer>(*m);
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
  // Map ergonomic keyboard ranges:
  // Triangle: C (even) / high keys open, C# / 80 muted clasp, D / 82 corner roll
  // Cowbell: 56 open mouth; 60..75 4 places x 4 mutes; any other key scales place & mute cleanly
  // Wood blocks: alternating low/high by pitch (below C4 low, C4+ high; 77 low, 76 high)
  int mapped = midi;
  if (currentModel <= 2) {
    if (midi == 80 || midi == 81 || midi == 82) {
      mapped = midi;
    } else {
      const int pc = midi % 12;
      mapped = (pc == 1 || pc == 3 || pc == 6 || pc == 8 || pc == 10) ? 80 : 81;
    }
  } else if (currentModel == 3) {
    if (midi == 56 || (midi >= 40 && midi < 56) || (midi >= 60 && midi < 76)) {
      mapped = midi;
    } else {
      mapped = 60 + ((midi % 16) + 16) % 16;
    }
  } else if (currentModel == 5) {
    mapped = (midi == 77 || (midi != 76 && midi < 60)) ? 77 : 76;
  }
  player->noteOn(mapped, std::clamp(velocity, 1, 127));
}

extern "C" void noteOff(int midi) {
  if (!player) return;
  if (currentModel <= 2) {
    int mapped = (midi == 80 || midi == 81 || midi == 82) ? midi : 81;
    player->noteOff(mapped);
  } else {
    player->noteOff(midi);
  }
}

extern "C" void setParams(double mute, double roll) {
  if (!player) return;
  player->setMute(mute);
  player->setModWheel(roll);
  if (metal && metal->kind() == MetalPercModel::kTriangle) {
    metal->setHandDegree(mute);
  }
}

extern "C" void silence() {
  if (model) model->resetAir();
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
  return player->busy();
}

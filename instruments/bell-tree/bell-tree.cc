// Adapted from Jyrki Alakuijala's Pajupilli src/belltree.cc (Apache-2.0).
// Browser version: variable sample rate, reversible overlapping strokes,
// individual bells and fixed stereo blocks instead of Tube and the CLI player.
#include "modal.h"
#include <algorithm>
#include <cmath>
#include <new>

using namespace pajupilli;
namespace {
constexpr int bells = 16, frames = 128;
alignas(ModalSet) unsigned char storage[sizeof(ModalSet)];
ModalSet* model;
float output[2][frames];
struct Stroke {
  int bell, step, remaining;
  double wait, interval, speed;
};
Stroke strokes[8];
int cursor;
Rng rng(streamSeed(Stream::kBellTreeStroke));

// Leave headroom for repeated blows on cups that are still ringing.
float level(float x) {
  x *= 0.00115f;
  return x / std::sqrt(1.f + x * x);
}
}

extern "C" float* setup(double rate) {
  model = new (storage) ModalSet(rate);
  return output[0];
}

extern "C" void tune(double semitones, double decay) {
  const double ratio[] = {1, 1.62, 2.43}, level[] = {1, 0.6, 0.35};
  const double high = std::min(11000.0, model->fs() * 0.4) * std::exp2(semitones / 12);
  Rng build(streamSeed(Stream::kBellTreeBuild));
  for (int b = 0; b < bells; ++b) {
    ModalSet::Def d;
    d.one = true;
    d.zShare = 0;
    const double position = double(b) / (bells - 1);
    d.modalMass = 0.004 * std::pow(2.75, position - 1);
    const double fundamental = high * std::pow(2.75, -position);
    for (int k = 0; k < 3; ++k) {
      const double f = fundamental * ratio[k] * (0.995 + 0.01 * build.unit());
      const double pan = (build.unit() < 0.5 ? 1 : -1) * (b % 2 ? 1 : -1);
      if (f > std::min(19500.0, model->fs() * 0.44)) continue;
      d.freq[k] = f;
      d.t60[k] = (1.4 + 1.1 * position) * decay / (1 + 0.3 * k);
      d.exc[k] = 1;
      d.rad[k] = level[k] / ratio[k];
      d.side[k] = 0.45 * d.rad[k] * pan;
      ++d.n;
    }
    model->setVib(b, d);
  }
}

extern "C" void hit(int bell, int step, double velocity, double seconds) {
  strokes[cursor] = {bell, step, step ? bells : 1, 0,
    seconds * (1.25 - 0.625 * velocity) * model->fs() / (bells - 1),
    2 * std::pow(velocity, 1.6)};
  cursor = (cursor + 1) % 8;
}

extern "C" void silence() {
  for (auto& stroke : strokes) stroke.remaining = 0;
  model->reset();
}

extern "C" bool render(int count) {
  for (int i = 0; i < count; ++i) {
    for (auto& s : strokes) {
      if (!s.remaining || s.wait-- > 0) continue;
      model->strike(s.bell, 0.003, s.speed * (0.8 + 0.4 * rng.unit()), 1e10, 1.5);
      s.bell += s.step;
      s.wait += s.interval;
      --s.remaining;
    }
    const float mid = model->sample(), side = model->side();
    output[0][i] = level(mid + side);
    output[1][i] = level(mid - side);
  }
  for (const auto& s : strokes) if (s.remaining) return true;
  return !model->asleep();
}

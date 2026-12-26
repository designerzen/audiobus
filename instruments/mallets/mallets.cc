// Browser player adapted from Pajupilli's barsinst.cc (Jyrki Alakuijala, Apache-2.0).
// One physical keyboard with two microphones. The host manages MIDI ownership.
#include "bars.h"
#include <new>

using namespace pajupilli;
namespace {
constexpr const char* names[] = {
    "marimba", "xylophone", "glockenspiel", "celesta", "music-box", "tubular-bells"
};
BarDesign design;
alignas(Bars) unsigned char storage[sizeof(Bars)];
Bars* bars;
float output[2][128];
float gain;
float level(float sample) {
    const float x = sample * gain;
    return x / std::sqrt(1.f + x * x);
}
}

// Computing tube shapes is expensive. Prepare once outside the audio callback.
extern "C" BarDesign* prepare(int index) {
    if (index >= 0 && index < 6) barDesignFor(names[index], &design);
    return &design;
}

extern "C" int designSize() { return sizeof(design); }

extern "C" float* setup(double rate, int index) {
    if (bars) bars->~Bars();
    // Restore the only pointer in the design. Levels are matched by the
    // measured attack RMS across each model's range at MIDI velocity 100.
    constexpr float gains[] = {0.29f, 0.16f, 0.24f, 0.60f, 1.45f, 0.065f};
    design.name = names[index];
    gain = gains[index];
    bars = new (storage) Bars(rate, design);
    return output[0];
}

extern "C" int keyFor(int midi) {
    int key = midi - bars->lowMidi();
    while (key < 0) key += 12;
    while (key >= bars->keys()) key -= 12;
    return key;
}

extern "C" void strike(int key, double v, double hardness) {
    if (key < 0 || key >= bars->keys()) return;
    const auto& d = design;
    const bool second = v >= 100.0 / 127 && d.key[key].mallet2 > 0;
    const double speed = d.speedLo + (d.speedHi - d.speedLo) * std::pow(v, d.speedPow);
    // Wound marimba mallets reach their harder core on stronger strokes.
    const double wound = d.velHard * std::clamp((72 - d.lowMidi - key) / 12.0, 0.0, 1.0);
    const double core = std::pow(1 + wound * 0.35 * v * v * v, 3.5);
    const double stiffness = second ? 1 :
        d.velStiffLo * std::pow(d.velStiffHi / d.velStiffLo, std::pow(v, d.velStiffPow));
    bars->damper(key, false);
    bars->strike(key, speed * std::pow(core, -0.3) * (second ? 0.85 : 1),
                 second, hardness * core * stiffness);
}

extern "C" void damp(int key) { bars->damper(key, true); }
extern "C" void silence() { bars->reset(); }

extern "C" bool render(int count, float width) {
    for (int i = 0; i < count; ++i) {
        const float mid = bars->sample(), side = bars->side();
        output[0][i] = level(mid + side * width);
        output[1][i] = level(mid - side * width);
    }
    return !bars->asleep();
}

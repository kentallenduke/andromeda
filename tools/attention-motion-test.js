import {ATTENTION_FILL_DURATION, ATTENTION_GLOW_HOLD, ATTENTION_REPEAT_PAUSE, attentionGlowMargin,
    attentionGlowOpacity, attentionGlowProfile, attentionHopOffset, attentionJumpOffset,
    HOP_SEQUENCE, JUMP_SEQUENCE} from '../lib/attentionMotion.js';

function equal(actual, expected) {
    if (!Number.isFinite(actual) || Math.abs(actual - expected) > 0.00001)
        throw new Error(`Expected ${expected}, got ${actual}`);
}

equal(HOP_SEQUENCE, 3060);
equal(JUMP_SEQUENCE, 2320);
equal(ATTENTION_FILL_DURATION, 500);
equal(ATTENTION_REPEAT_PAUSE, 4000);
equal(ATTENTION_GLOW_HOLD, 0.7);
for (const start of [0, 1040, 2080]) {
    for (const lift of [24, 32]) {
        equal(attentionHopOffset(start, lift), 0);
        equal(attentionHopOffset(start + 190, lift), lift * 0.92995943);
        equal(attentionHopOffset(start + 380, lift), lift);
        equal(attentionHopOffset(start + 570, lift), lift * 0.87626301);
        equal(attentionHopOffset(start + 760, lift), 0);
        equal(attentionHopOffset(start + 815, lift), 4 * 0.92995943);
        equal(attentionHopOffset(start + 870, lift), 4);
        equal(attentionHopOffset(start + 925, lift), 4 * 0.87626301);
        equal(attentionHopOffset(start + 980, lift), 0);
        equal(attentionHopOffset(start + 1000, lift), 0);
    }
}
for (const start of [0, 840, 1680]) {
    equal(attentionJumpOffset(start, 64), 0);
    equal(attentionJumpOffset(start + 160, 64), 64 * 0.92995943);
    equal(attentionJumpOffset(start + 320, 64), 64);
    equal(attentionJumpOffset(start + 480, 64), 64 * 0.87626301);
    equal(attentionJumpOffset(start + 640, 64), 0);
    equal(attentionJumpOffset(start + 800, 64), 0);
}
equal(attentionHopOffset(3120, 32), 0);
equal(attentionJumpOffset(2520, 64), 0);

const cycle = HOP_SEQUENCE + ATTENTION_REPEAT_PAUSE;
const pulse = cycle / 3;
for (const start of [0, pulse, 2 * pulse]) {
    equal(attentionGlowOpacity(start), 0.40);
    equal(attentionGlowOpacity(start + pulse / 4), 0.675);
    equal(attentionGlowOpacity(start + pulse / 2), 0.95);
    equal(attentionGlowOpacity(start + 3 * pulse / 4), 0.675);
}
equal(attentionGlowOpacity(cycle), attentionGlowOpacity(0));
equal(attentionGlowOpacity(cycle - 1), attentionGlowOpacity(0));
equal(attentionGlowOpacity(cycle + 1), attentionGlowOpacity(1));

for (const {compact, plateRadius, margin, samples} of [
    {compact: false, plateRadius: 20, margin: 29,
        samples: [[0, 0.76987646], [2, 0.61914353], [7, 0.28046635], [28, 0.00122559]]},
    {compact: true, plateRadius: 14, margin: 16,
        samples: [[0, 0.74182565], [1, 0.62379546], [4, 0.29258959], [15, 0.00432658]]},
]) {
    const edge = plateRadius - 1;
    const {radius, stops} = attentionGlowProfile(plateRadius, compact);
    const alphaAt = r => stops.find(([offset]) => Math.abs(offset * radius - r) < 0.00001)?.[1];
    equal(attentionGlowMargin(compact), margin);
    equal(radius, edge + margin);
    equal(alphaAt(0), 0);
    equal(alphaAt(0.6 * edge), 0);
    for (const [distance, alpha] of samples)
        equal(alphaAt(edge + distance), alpha);
    equal(alphaAt(radius), 0);
    for (let i = 2; i < stops.length; i++) {
        const [previous, previousAlpha] = stops[i - 1];
        const [offset, alpha] = stops[i];
        const rising = offset <= edge / radius;
        if (offset <= previous || (offset - previous) * radius > 0.50001 ||
            (rising ? alpha <= previousAlpha : alpha >= previousAlpha))
            throw new Error('Expected closely spaced glow stops that rise to the plate edge and then fade');
    }
}
print('Taskbar attention: hop and jump curves, sequence lengths, glow pulse and radial profile PASS');

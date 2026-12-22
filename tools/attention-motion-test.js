import {ATTENTION_REPEAT_PAUSE, attentionHopOffset, attentionJumpOffset, HOP_SEQUENCE, JUMP_SEQUENCE} from '../lib/attentionMotion.js';

function equal(actual, expected) {
    if (!Number.isFinite(actual) || Math.abs(actual - expected) > 0.00001)
        throw new Error(`Expected ${expected}, got ${actual}`);
}

equal(HOP_SEQUENCE, 2460);
equal(JUMP_SEQUENCE, 2320);
equal(ATTENTION_REPEAT_PAUSE, 4000);
for (const start of [0, 840, 1680]) {
    for (const lift of [12, 16]) {
        equal(attentionHopOffset(start, lift), 0);
        equal(attentionHopOffset(start + 150, lift), lift * 0.92995943);
        equal(attentionHopOffset(start + 300, lift), lift);
        equal(attentionHopOffset(start + 450, lift), lift * 0.87626301);
        equal(attentionHopOffset(start + 600, lift), 0);
        equal(attentionHopOffset(start + 690, lift), 2);
        equal(attentionHopOffset(start + 780, lift), 0);
        equal(attentionHopOffset(start + 800, lift), 0);
    }
    equal(attentionJumpOffset(start, 64), 0);
    equal(attentionJumpOffset(start + 160, 64), 64 * 0.92995943);
    equal(attentionJumpOffset(start + 320, 64), 64);
    equal(attentionJumpOffset(start + 480, 64), 64 * 0.87626301);
    equal(attentionJumpOffset(start + 640, 64), 0);
    equal(attentionJumpOffset(start + 800, 64), 0);
}
equal(attentionHopOffset(2520, 16), 0);
equal(attentionJumpOffset(2520, 64), 0);
print('Taskbar attention: hop and jump curves, sequence lengths and repeat pause PASS');

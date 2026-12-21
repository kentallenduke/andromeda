import {TRANSLATE_LANGUAGES} from '../lib/translateQuery.js';
import {voiceDownloadMessage, voiceDownloadSize, voicePack, voiceProgressMessage, VOICE_ERRORS}
    from '../lib/translationVoice.js';

function equal(actual, expected, label) {
    if (actual !== expected)
        throw new Error(`${label}: expected ${expected}, got ${actual}`);
}

const noVoice = new Set(['bn', 'iw', 'no', 'fa', 'th']);
for (const [code] of TRANSLATE_LANGUAGES) {
    const pack = code.startsWith('zh-') ? 'kokoro' : noVoice.has(code) ? null : 'supertonic';
    equal(voicePack(code), pack, code);
}
equal(voicePack('mars'), null, 'unknown language');
for (const [pack, size] of [['supertonic', 129], ['kokoro', 147]]) {
    equal(voiceDownloadSize(pack, false, false), size + 17, 'engine and pack');
    equal(voiceDownloadSize(pack, true, false), size, 'pack only');
    equal(voiceDownloadSize(pack, false, true), 17, 'engine only');
    equal(voiceDownloadSize(pack, true, true), 0, 'both present');
}
equal(voiceDownloadMessage({code: 'zh-TW', name: 'Traditional Chinese'}, 147),
    'Listening needs a voice for Chinese, about 147 MB. It stays on this computer.', 'shared Chinese pack');
equal(voiceDownloadMessage({code: 'es', name: 'Spanish'}, 146),
    'Listening needs a voice for Spanish, about 146 MB. It stays on this computer.', 'Spanish consent');
equal(voiceProgressMessage(0.45), 'Downloading the voice… 45%', 'progress');
equal(voiceProgressMessage(1.1), 'Downloading the voice… 100%', 'progress clamps');
equal(VOICE_ERRORS['no-network'], VOICE_ERRORS['download-failed'], 'download errors');
equal(VOICE_ERRORS['voice-failed'], "Couldn't play the translation.", 'playback error');

print('PASS: translation voice packs, download estimates and messages');

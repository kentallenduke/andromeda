// No compositor or D-Bus required.
import {promptHeightCap, sanitizePromptText} from '../lib/magicPointerPrompt.js';

function assertEqual(actual, expected, message) {
    if (actual !== expected)
        throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

assertEqual(sanitizePromptText(''), '', 'empty prompt');
assertEqual(sanitizePromptText('  a  short question  '), '  a  short question  ', 'ordinary spaces stay as typed');
assertEqual(sanitizePromptText('one\r\ntwo\nthree\rfour\tfive'), 'one two three four five', 'paste separators');
assertEqual(sanitizePromptText('😀\t\r\n猫\u2028a\u2029b'), '😀 猫 a b', 'separator runs and Unicode text');
assertEqual(sanitizePromptText('v'.repeat(60)), 'v'.repeat(60), 'long words stay intact');

assertEqual(promptHeightCap(16), 80, 'five measured lines inside the scroll clip');
assertEqual(promptHeightCap(16.25), 82, 'fractional line height rounds up once');
assertEqual(promptHeightCap(20), 100, 'larger text grows the same five-line viewport');
assertEqual(promptHeightCap(32), 160, 'scale-two measurements need no further scaling');

print('Magic Pointer prompt tests passed');

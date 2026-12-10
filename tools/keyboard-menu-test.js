import {badgeFontSize, inputModeSubtitle} from '../lib/keyboardMenuModel.js';

function equal(actual, expected, title) {
    if (actual !== expected)
        throw new Error(`${title}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

for (const [count, size] of [[0, 11], [1, 11], [2, 11], [3, 9], [4, 8], [8, 8]])
    equal(badgeFontSize(count), size, `badge with ${count} grapheme clusters`);

const hiragana = {radio: true, checked: true, label: 'Hiragana'};
const katakana = {radio: true, checked: false, label: 'Katakana'};
const toggle = {radio: false, checked: true, label: 'Conversion'};
const mode = {key: 'InputMode', children: [toggle, katakana, hiragana]};
const other = {key: 'Preferences', children: [{...hiragana, label: 'Unrelated'}]};

equal(inputModeSubtitle(), '', 'missing properties');
equal(inputModeSubtitle([other]), '', 'checked radio outside InputMode');
equal(inputModeSubtitle([other, mode]), 'Hiragana', 'checked radio inside InputMode');
equal(inputModeSubtitle([{key: 'Engine', children: [mode]}]), 'Hiragana', 'nested InputMode');
equal(inputModeSubtitle([{...mode, children: [toggle, katakana]}]), '', 'no checked radio');
equal(inputModeSubtitle([{...mode, children: [katakana, {...hiragana, label: ''}]}]), '', 'empty radio label');
equal(inputModeSubtitle([{...mode, children: [{...hiragana, checked: false}, {...katakana, checked: true}]}]),
    'Katakana', 'updated checked radio');

print('keyboard-menu: ok');

// gjs -m tools/media-keys-test.js — media keys with no player, without Shell.
import {mediaKeyIcon, nothingPlaying} from '../lib/mediaKeys.js';

let checks = 0;
function equal(actual, expected, message) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${message}: ${JSON.stringify(actual)}`);
    checks++;
}

const actions = new Map([[171, 901], [172, 902], [173, 903], [208, 902]]);
const actionFor = (keycode, control) => (control ? keycode === 171 && 911 : actions.get(keycode)) || 0;
equal(mediaKeyIcon(901, actionFor), 'media-skip-forward-symbolic', 'next');
equal(mediaKeyIcon(911, actionFor), 'media-skip-forward-symbolic', 'Ctrl+next');
equal(mediaKeyIcon(902, actionFor), 'media-playback-start-symbolic', 'play');
equal(mediaKeyIcon(903, actionFor), 'media-skip-backward-symbolic', 'previous');
equal(mediaKeyIcon(950, actionFor), null, 'another shortcut');
equal(mediaKeyIcon(0, actionFor), null, 'no action never matches an ungrabbed key');

const bare = ['action-unavailable-symbolic', 'action-unavailable'];
equal(nothingPlaying(bare, null, undefined, 'media-skip-forward-symbolic'),
    {iconName: 'media-skip-forward-symbolic', label: 'Nothing playing'}, 'known key');
equal(nothingPlaying(bare, undefined, null, null),
    {iconName: 'audio-x-generic-symbolic', label: 'Nothing playing'}, 'unknown key');
equal(nothingPlaying(bare, 'Blocked', null, null), null, 'a labeled request is left alone');
equal(nothingPlaying(bare, null, 0.5, null), null, 'a level request is left alone');
equal(nothingPlaying(['airplane-mode-symbolic'], null, null, null), null, 'other icons are left alone');
equal(nothingPlaying([], null, null, null), null, 'icons without names are left alone');
print(`media-keys: ${checks} checks passed`);

import {barSizeFor, effectiveBarSetting} from '../lib/barSize.js';
import {COMPACT, NORMAL, taskbarTable} from '../lib/taskbarGeometry.js';

let checks = 0;
function equal(actual, expected, description) {
    if (actual !== expected)
        throw new Error(`${description}: expected ${expected}, got ${actual}`);
    checks++;
}

for (const [display, height, automatic] of [
    ['1280×800 at 1', 800, 'compact'],
    ['1920×1080 at 1.5', 720, 'compact'],
    ['2560×1600 at 2', 800, 'compact'],
    ['2560×1600 at 1.667', 960, 'normal'],
    ['1920×1080 at 1', 1080, 'normal'],
    ['one pixel above the cutoff', 801, 'normal'],
]) {
    for (const [setting, expected] of [['auto', automatic], ['unknown', automatic], ['normal', 'normal'], ['compact', 'compact']])
        equal(barSizeFor(setting, {height}), expected, `${display} with ${setting}`);
}

equal(effectiveBarSetting({get_string() { throw new Error('GDM read the bar-size key'); }}, 'gdm'), 'auto', 'GDM uses automatic');
const settings = {get_string(key) {
    equal(key, 'bar-size', 'setting key');
    return 'compact';
}};
for (const mode of ['user', 'unlock-dialog'])
    equal(effectiveBarSetting(settings, mode), 'compact', `${mode} follows the setting`);
equal(taskbarTable(settings, {height: 960}), COMPACT, 'the taskbar uses the forced compact table');
const gdmSettings = {get_string() { throw new Error('GDM taskbar read the bar-size key'); }};
equal(taskbarTable(gdmSettings, {height: 800}, 'gdm'), COMPACT, 'GDM taskbar uses automatic on small monitors');
equal(taskbarTable(gdmSettings, {height: 960}, 'gdm'), NORMAL, 'GDM taskbar uses automatic on large monitors');

print(`Bar size: PASS (${checks} checks)`);

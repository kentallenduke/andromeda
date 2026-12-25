// Run with: gjs -m tools/screen-saver-prefs-test.js
import {BATTERY_CHOICES, DELAY_CHOICES, LOCK_DELAY_CHOICES, PLUGGED_IN_CHOICES, SCENE_GROUPS,
    batterySubtitle, choiceIndex, customTimeLabel, downloadStatus, folderLabel, isPhotoScene, parseWeatherNow, screenOffSummary,
    secondsUntilNextMinute} from '../lib/prefsScreenSaverModel.js';
import {needsPictures} from '../lib/screenSaver/sceneFiles.js';

const equal = (actual, expected, message) => {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${message}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
};

equal(DELAY_CHOICES, [[1, '1 minute'], [5, '5 minutes'], [10, '10 minutes'], [15, '15 minutes'],
    [30, '30 minutes'], [60, '1 hour'], [120, '2 hours'], [240, '4 hours'], [480, '8 hours'], [0, 'Forever']], 'Idle choices');
equal(customTimeLabel(45, false, true), '45 minutes', 'Legacy desktop delay');
equal(screenOffSummary(0, 60, 5),
    'The screen saver never starts by itself on the desktop. You can still preview it or set a separate time for the lock screen.',
    'Forever explains the desktop rule');
equal(LOCK_DELAY_CHOICES, [[5, 'After 5 seconds'], [15, 'After 15 seconds'], [30, 'After 30 seconds'],
    [60, 'After 1 minute'], [0, 'Same as above']], 'Lock screen choices');
equal(PLUGGED_IN_CHOICES, [[30, 'After 30 minutes'], [60, 'After 1 hour'], [120, 'After 2 hours'],
    [240, 'After 4 hours'], [0, 'Never']], 'Plugged-in choices');
equal(BATTERY_CHOICES, [[0, 'No screen saver'], [5, 'After 5 minutes'], [15, 'After 15 minutes']], 'Battery choices');
equal(choiceIndex(PLUGGED_IN_CHOICES, 0), 4, 'Zero can select a choice');
equal(choiceIndex(PLUGGED_IN_CHOICES, 90), -1, 'A stored value outside the menu has no choice');
equal(choiceIndex(DELAY_CHOICES, '15'), -1, 'Choice values are integers');
equal(customTimeLabel(90), 'After 90 minutes', 'An existing custom time can be displayed');
equal(customTimeLabel(1, true), 'After 1 second', 'Custom lock screen times are seconds');

equal(screenOffSummary(15, 60, 0),
    'Plugged in, the screen saver starts after 15 minutes and the screen turns off 1 hour later. On battery, it doesn’t start, which saves power.',
    'Default summary');
equal(screenOffSummary(60, 0, 5),
    'Plugged in, the screen saver starts after 1 hour and keeps running until you come back. On battery, the screen saver starts after 1 hour or when GNOME would blank the screen, whichever comes first. The screen turns off 5 minutes later unless the computer suspends sooner.',
    'Never on AC with a battery time');
equal(screenOffSummary(45, 120, 15),
    'Plugged in, the screen saver starts after 45 minutes and the screen turns off 2 hours later. On battery, the screen saver starts after 45 minutes or when GNOME would blank the screen, whichever comes first. The screen turns off 15 minutes later unless the computer suspends sooner.',
    'Summary follows both running times');
equal(screenOffSummary(17, 1, 1),
    'Plugged in, the screen saver starts after 17 minutes and the screen turns off 1 minute later. On battery, the screen saver starts after 17 minutes or when GNOME would blank the screen, whichever comes first. The screen turns off 1 minute later unless the computer suspends sooner.',
    'Summary describes values outside the choices');
equal(batterySubtitle(0), 'The screen turns off as usual', 'Battery subtitle with saver bypassed');
equal(batterySubtitle(5), 'How long the screen saver runs first', 'Battery subtitle when the saver runs');

equal(SCENE_GROUPS, [
    ['Nature', [['dunes', 'Dunes'], ['tea', 'Tea Hills'], ['mountains', 'Mountains'],
        ['seashore', 'Seashore'], ['sky', 'Sky']]],
    ['Space', [['galaxy', 'Andromeda'], ['earth', 'Earth'], ['jupiter', 'Jupiter']]],
    ['Andromeda', [['prism', 'Prism & Ember'], ['overlap', 'Overlap']]],
    ['Your photos', [['photos', 'Photos'], ['drift', 'Drift'], ['clothesline', 'Clothesline']]],
], 'Tiles follow the mockup with the schema IDs');
equal(SCENE_GROUPS.flatMap(([, scenes]) => scenes.map(([id]) => id)).filter(isPhotoScene), ['photos', 'drift', 'clothesline'],
    'Only the photo scenes show the folder');
equal(SCENE_GROUPS.flatMap(([, scenes]) => scenes.map(([id]) => id)).filter(id => !needsPictures(id)),
    ['prism', 'overlap', 'photos', 'drift', 'clothesline'], 'Scenes that need no picture download');
equal(folderLabel('/home/test/Pictures/Vacation 2026', '/home/test'), '~/Pictures/Vacation 2026', 'Readable home-relative path');
equal(folderLabel('/home/test/Albums/family/2026/Vacation', '/home/test', true), '…/2026/Vacation (folder not found)',
    'A missing deep folder is shortened and identified');
equal(folderLabel('/home/tester/Photos', '/home/test'), '/home/tester/Photos', 'Only the full home directory prefix is shortened');

equal(downloadStatus('error'), {text: 'Couldn’t download the pictures. Try again', retry: true}, 'Error with retry');
for (const percent of [0, 45, 100])
    equal(downloadStatus(`downloading ${percent}`), {text: `Downloading pictures… ${percent}%`, retry: false}, 'Download progress');
for (const value of ['', 'ready', 'downloading', 'downloading 45%', 'downloading -1', 'downloading 101', 'downloading 45\n', 'error 0'])
    equal(downloadStatus(value), null, `No status for ${JSON.stringify(value)}`);

const icon = 'weather-clear-symbolic';
equal(parseWeatherNow(`${icon}|72°`), {icon, text: '72°'}, 'Current weather');
equal(parseWeatherNow(`${icon}|<b>72°</b>`), {icon, text: '<b>72°</b>'}, 'Weather text stays literal');
for (const value of ['', `${icon}`, '|72°', `${icon}|`, `${icon}|  `, `${icon}|72°|Clear`, `${icon}|72°\nClear`, '/tmp/icon.svg|72°'])
    equal(parseWeatherNow(value), null, `No weather for ${JSON.stringify(value)}`);
const longWeather = '☀️'.repeat(19) + ' °🌡';
equal(parseWeatherNow(`${icon}|${longWeather}`), {icon, text: `${'☀️'.repeat(19)} °`}, 'Weather stops at 40 characters');
const weatherAtLimit = `${'x'.repeat(39)}🌡`;
equal(parseWeatherNow(`${icon}|${weatherAtLimit}!`), {icon, text: weatherAtLimit}, 'Weather keeps a whole supplementary character');

equal(secondsUntilNextMinute(0), 60, 'A full minute when already at the boundary');
equal(secondsUntilNextMinute(23), 37, 'Seconds left in the minute');
equal(secondsUntilNextMinute(59.75), 0.25, 'Schedule the minute change with fractional precision');

print('PASS: Screen Saver preferences choices, captions, tile order, folder labels, download state, weather and clock timing');

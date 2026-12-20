// No display, Shell or session bus: gjs -m tools/app-icon-menu-test.js
import {appIconMenuPosition, FILES_USER_DIRECTORIES, filesMenuPlaces, filesMenuTrash} from '../lib/appIconMenu.js';

let checks = 0;
function assert(condition, message) {
    if (!condition)
        throw new Error(message);
    checks++;
}

const home = '/home/test user';
const specialDirs = Object.fromEntries(FILES_USER_DIRECTORIES.map(({id}) => [id, `${home}/${id}`]));
assert(FILES_USER_DIRECTORIES.map(row => row.id).join() === 'downloads,documents', 'only Downloads and Documents need async directory probes');
const exists = Object.fromEntries(FILES_USER_DIRECTORIES.map(({id}) => [id, true]));
const labels = rows => rows.map(row => row.label).join('|');
assert(labels(filesMenuPlaces(home, specialDirs, exists)) ===
    'Favorites|Computer|Downloads|Documents', 'Files places follow the requested Favorites, Computer, Downloads, Documents order');
assert(labels(filesMenuPlaces(home)) === 'Favorites|Computer', 'unset user directories are hidden');
const favorites = filesMenuPlaces(home, specialDirs, exists)[0];
assert(favorites.label === 'Favorites' && favorites.uri === 'starred:///' && favorites.icon === 'starred-symbolic',
    'Favorites keeps the starred location and star icon with its requested label');
assert(!filesMenuPlaces(home, {...specialDirs, music: `${home}/music`, pictures: `${home}/pictures`, videos: `${home}/videos`},
    {...exists, music: true, pictures: true, videos: true}).some(row => ['recent', 'music', 'pictures', 'videos'].includes(row.id)),
    'removed locations never reappear even when those user directories exist');
for (const {id} of FILES_USER_DIRECTORIES) {
    for (const [dirs, answers, reason] of [
        [{...specialDirs, [id]: null}, exists, 'unset'],
        [{...specialDirs, [id]: home}, exists, 'equal to Home'],
        [specialDirs, {...exists, [id]: false}, 'missing'],
        [specialDirs, {...exists, [id]: undefined}, 'not queried yet'],
    ])
        assert(!filesMenuPlaces(home, dirs, answers).some(row => row.id === id), `${id} is hidden when ${reason}`);
}
assert(filesMenuPlaces(home, specialDirs, exists).find(row => row.id === 'computer').uri === 'computer:///' &&
    filesMenuPlaces(home, specialDirs, exists)[2].uri === 'file:///home/test%20user/downloads', 'Computer opens its drive view and paths are URI encoded');
assert(!filesMenuTrash(0).emptyButton && filesMenuTrash(0).icon === 'user-trash-symbolic',
    'empty Trash has no trailing action');
assert(filesMenuTrash(3).emptyButton && filesMenuTrash(3).icon === 'user-trash-full-symbolic',
    'full Trash offers its trailing action');
const workArea = {x: 0, y: 36, width: 1536, height: 924};
for (const [source, size, side, expected] of [
    [{x: 700, y: 100, width: 48, height: 48}, {width: 216, height: 300}, 'top', [616, 148, 'top', false]],
    [{x: 700, y: 100, width: 48, height: 48}, {width: 216, height: 812}, 'top', [616, 148, 'top', false]],
    [{x: 700, y: 800, width: 48, height: 48}, {width: 216, height: 300}, 'top', [616, 500, 'bottom', false]],
    [{x: 700, y: 350, width: 48, height: 48}, {width: 216, height: 780}, 'top', [616, 172, 'top', true]],
    [{x: 700, y: 350, width: 48, height: 48}, {width: 216, height: 1100}, 'top', [616, 44, 'top', true]],
    [{x: 700, y: 350, width: 48, height: 48}, {width: 216, height: 780}, 'bottom', [616, 44, 'bottom', true]],
    [{x: 700, y: 100, width: 48, height: 48}, {width: 216, height: 300}, 'bottom', [616, 148, 'top', false]],
    [{x: 1400, y: 350, width: 48, height: 48}, {width: 216, height: 300}, 'left', [1184, 224, 'right', false]],
    [{x: 700, y: 350, width: 48, height: 48}, {width: 1000, height: 300}, 'left', [528, 224, 'left', true]],
    [{x: 700, y: 350, width: 48, height: 48}, {width: 1000, height: 300}, 'right', [8, 224, 'right', true]],
]) {
    const p = appIconMenuPosition(source, size, workArea, side, 8);
    assert(JSON.stringify([p.x, p.y, p.side, p.shifted]) === JSON.stringify(expected),
        `${side} placement: ${JSON.stringify(expected)}`);
}

print(`App icon: ${checks} checks PASS`);

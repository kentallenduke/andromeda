// Pure wallpaper history checks: gjs -m tools/desktop-wallpapers-test.js
import {pushRecentWallpaper, readRecentWallpapers, wallpaperEntries, wallpaperVariant} from '../lib/desktopWallpapers.js';

let checks = 0;
function assert(value, message) {
    if (!value)
        throw new Error(message);
    checks++;
}
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const wallpaper = name => ({light: `file:///${name}.jpg`, dark: `file:///${name}-dark.jpg`});
const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(wallpaper);
assert(wallpaperVariant(a) === a.light && wallpaperVariant(a, true) === a.dark,
    'variant follows the desktop color scheme');
assert(wallpaperVariant({light: a.light, dark: ''}, true) === a.light,
    'an empty dark URI falls back to light');

let recent = [];
for (const previous of [a, b, c, b])
    recent = pushRecentWallpaper(recent, previous);
assert(equal(recent, [b, c, a]), 'reusing a wallpaper moves it to the front without duplicates');
const snapshot = JSON.stringify(recent);
const pushed = pushRecentWallpaper(recent, d);
assert(equal(pushed, [d, b, c, a]) && JSON.stringify(recent) === snapshot, 'push leaves its input untouched');
assert(equal(pushRecentWallpaper([b, a, b, c], a), [a, b, c]), 'push removes older duplicates throughout the list');
const sameLight = {...a, dark: d.dark}, sameDark = {...d, dark: a.dark};
assert(equal(pushRecentWallpaper([sameLight, b], a), [a, b]), 'light history deduplicates by light URI');
assert(equal(pushRecentWallpaper([sameDark, b], a, true), [a, b]), 'dark history deduplicates by dark URI');
assert(equal(pushRecentWallpaper([sameLight], a, true), [a, sameLight]), 'different active variants stay distinct');
assert(equal(pushRecentWallpaper([{light: a.light, dark: ''}], {light: a.light, dark: a.light}, true),
    [{light: a.light, dark: a.light}]), 'deduplication includes the dark fallback');
recent = [];
for (let i = 0; i < 15; i++)
    recent = pushRecentWallpaper(recent, wallpaper(`${i}`));
assert(recent.length === 10 && recent[0].light === 'file:///14.jpg' && recent.at(-1).light === 'file:///5.jpg',
    'history keeps only the ten most recently used wallpapers');
recent = pushRecentWallpaper(recent, wallpaper('8'));
assert(recent.length === 10 && recent[0].light === 'file:///8.jpg' && recent.at(-1).light === 'file:///5.jpg',
    'moving a recent entry to the front does not evict another entry');

assert(equal(wallpaperEntries(a, [c, b, a], [b, d, c]), [a, c, b, d]),
    'row shows current, recent in MRU order, then distinct stock entries');
assert(equal(wallpaperEntries(a, [], [b, a, c]), [a, b, c]), 'empty first-run history preserves the stock order');
assert(equal(wallpaperEntries(a, [sameLight, b], [c]), [a, b, c]), 'current wins over a recent light duplicate');
assert(equal(wallpaperEntries(a, [sameDark, b], [c], true), [a, b, c]), 'current wins over a recent dark duplicate');
assert(equal(wallpaperEntries(a, [sameLight], [], true), [a, sameLight]), 'ordering uses the selected variant');

const encode = entries => entries.map(entry => JSON.stringify(entry));
const existing = new Set([a.light, a.dark, b.light, b.dark, c.light]);
const exists = value => existing.has(value);
assert(equal(readRecentWallpapers(encode([a, b]), exists), [a, b]), 'JSON string entries round-trip in MRU order');
assert(equal(readRecentWallpapers([], exists), []), 'first-run state is empty');
assert(equal(readRecentWallpapers(['invalid', 'null', '[]', '42', '"wallpaper"', '{}',
    ...encode([{light: a.light}, {light: 5, dark: b.dark}, {light: a.light, dark: null},
        {light: 'not a URI', dark: ''}, {light: a.light, dark: 'not a URI'}, {light: '', dark: ''},
        {light: 'file:///with a space.jpg', dark: ''}]), ...encode([a])], exists), [a]),
    'malformed JSON, shapes and URIs are dropped without losing later valid entries');
assert(equal(readRecentWallpapers(encode([d, {light: c.light, dark: c.dark}, a]), exists), [a]),
    'missing light or dark files invalidate the whole saved pair');
assert(equal(readRecentWallpapers(encode([{light: c.light, dark: ''}]), exists), [{light: c.light, dark: ''}]),
    'a valid light wallpaper can have an empty dark fallback');
const remote = {light: 'https://example.com/wallpaper.jpg', dark: 'resource:///wallpaper-dark.jpg'};
assert(equal(readRecentWallpapers(encode([remote]), () => { throw new Error('must not query remote URIs'); }), [remote]),
    'non-file URIs are retained without checking the network');
assert(equal(readRecentWallpapers(encode([a]), () => { throw new Error('unavailable'); }), []),
    'unavailable files cannot break history loading');
assert(equal(readRecentWallpapers(encode([{...a, extra: 'discard'}, a]), exists), [a]),
    'loading strips extra fields and deduplicates the active variant');
assert(readRecentWallpapers(encode(Array.from({length: 15}, (_, i) => wallpaper(`${i}`))), () => true).length === 10,
    'loading caps oversized saved history at ten');
assert(equal(readRecentWallpapers(encode([a, sameDark]), () => true, true), [a]),
    'loading deduplicates by dark URI when dark mode is active');
print(`desktop-wallpapers: ${checks} checks passed`);

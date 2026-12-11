// gjs -m tools/retired-wallpapers-test.js
import {isRetiredWallpaperUri, moveRetiredWallpapers} from '../lib/retiredWallpapers.js';
import {isStockWallpaperUri, STOCK_WALLPAPER_URI} from '../lib/wallpaperSlides.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const retired = ['andromeda-prism-ember.xml', 'prism-light.jxl', 'prism-dark.jxl', 'ember-light.jxl', 'ember-dark.jxl']
    .map(name => `file:///usr/share/backgrounds/andromeda/${name}`);
const personal = 'file:///home/user/Pictures/sunset.jpg';
const outlineExists = uri => uri === STOCK_WALLPAPER_URI;

function settings(userValues, locked = []) {
    const writes = [];
    return {
        userValues, writes,
        get_user_value: key => Object.hasOwn(userValues, key) ? {deep_unpack: () => userValues[key]} : null,
        get_string: key => userValues[key] ?? retired[0],
        is_writable: key => !locked.includes(key),
        set_string(key, value) {
            assert(this.is_writable(key), `Attempted to write locked key ${key}`);
            writes.push(key);
            userValues[key] = value;
        },
    };
}

for (const uri of retired) {
    assert(isRetiredWallpaperUri(uri) && !isStockWallpaperUri(uri), `The old wallpaper URI is retired: ${uri}`);
    const background = settings({'picture-uri': uri, 'picture-uri-dark': uri});
    const screensaver = settings({'picture-uri': uri});
    moveRetiredWallpapers(background, screensaver, () => false);
    assert(!background.writes.length && !screensaver.writes.length, 'Missing Outline leaves all retired values alone');

    moveRetiredWallpapers(background, screensaver, outlineExists);
    assert(background.get_string('picture-uri') === STOCK_WALLPAPER_URI &&
        background.get_string('picture-uri-dark') === STOCK_WALLPAPER_URI &&
        screensaver.get_string('picture-uri') === STOCK_WALLPAPER_URI, `All three keys migrate ${uri} to Outline`);

    moveRetiredWallpapers(background, screensaver, outlineExists);
    assert(background.writes.length === 2 && screensaver.writes.length === 1, 'A second enable leaves Outline alone');
}
const background = settings({'picture-uri': personal, 'picture-uri-dark': STOCK_WALLPAPER_URI});
const screensaver = settings({});
moveRetiredWallpapers(background, screensaver, () => {
    throw new Error('The Outline file was checked with no retired values');
});
assert(!background.writes.length && background.get_string('picture-uri') === personal &&
    background.get_string('picture-uri-dark') === STOCK_WALLPAPER_URI, 'Personal and Outline wallpapers stay');
assert(!screensaver.writes.length && screensaver.get_user_value('picture-uri') === null,
    'An unset key stays unset even if its default is retired');

const locked = settings({'picture-uri': retired[0], 'picture-uri-dark': retired[1]}, ['picture-uri']);
const unlocked = settings({'picture-uri': retired[2]});
moveRetiredWallpapers(locked, unlocked, outlineExists);
assert(locked.get_string('picture-uri') === retired[0] && locked.writes.join() === 'picture-uri-dark' &&
    locked.get_string('picture-uri-dark') === STOCK_WALLPAPER_URI && unlocked.get_string('picture-uri') === STOCK_WALLPAPER_URI,
'A locked desktop key stays while the writable desktop and screensaver keys migrate independently');

print('PASS: all five retired wallpaper URIs migrate independently and personal, Outline, unset and locked values stay');
print('PASS: missing Outline leaves retired values alone until it exists, and no retired values skip the file check');

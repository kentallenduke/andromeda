// gjs -m tools/wallpaper-slides-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GnomeBG from 'gi://GnomeBG?version=4.0';
import {loadSlideshow, slideAt, nextChange, isDarkImage, isTimeOfDay,
    STOCK_WALLPAPER_URI, isStockWallpaperUri, watchStockSlideshow, unwatchStockSlideshow} from '../lib/wallpaperSlides.js';
import {trackStockSlideshow} from '../lib/stockSlideshow.js';
import {Signals} from './power-saver-test-utils.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const script = Gio.File.new_for_uri(import.meta.url);
const root = script.get_parent().get_parent();
const prismEmberName = 'andromeda-prism-ember.xml';
const outlineName = 'andromeda-outline.xml';
const prismEmberUri = `file:///usr/share/backgrounds/andromeda/${prismEmberName}`;
const local = (month, day, hour, minute = 0, year = 2026) =>
    GLib.DateTime.new_local(year, month, day, hour, minute, 0).to_unix();

function checkSlide(gnome, show, now, label) {
    GLib.setenv('ANDROMEDA_SLIDES_TEST_TIME', String(now * 1000000), true);
    const [progress, duration, fixedSlide, file1, file2] = gnome.get_current_slide(1920, 1080);
    const slide = slideAt(show, now);
    assert(slide.image === (fixedSlide ? file1 : file2) && slide.from === (fixedSlide ? null : file1),
        `matches GnomeBG's images at ${label}`);
    assert(Math.abs(slide.progress - progress) < 1e-9 &&
        Math.abs(slide.endsAt - (now + duration * (1 - progress))) < 1e-6,
    `matches GnomeBG's progress and boundary at ${label}`);
    return slide;
}

async function check(file) {
    const light = '/a-light.png', dark = '/ember-dark.png', night = '/prism-night.png';
    const fixed = (duration, image) => `<static><duration>${duration}</duration><file>${image}</file></static>`;
    const fade = (duration, from, to) => `<transition type="overlay"><duration>${duration}</duration>
        <from>${from}</from><to>${to}</to></transition>`;
    const write = xml => file.replace_contents(xml, null, false, Gio.FileCreateFlags.NONE, null);
    const start = local(3, 7, 18);
    write(`<?xml version="1.0"?><background>
        <starttime><year>2026</year><month>3</month><day>7</day>
        <hour>18</hour><minute>0</minute><second>0</second></starttime>
        ${fixed(18000, light)}${fade(3600, light, dark)}${fixed(3600, dark)}
        ${fade(3600, dark, night)}${fixed(14400, night)}${fade(3600, night, light)}
        ${fixed(39600, light)}
        </background>`);
    const [show, shared] = await Promise.all([loadSlideshow(file), loadSlideshow(file)]);
    assert(show.slides === shared.slides, 'concurrent reads of the same XML share one parsed timeline');
    const gnome = new GnomeBG.BGSlideShow({file});
    assert(gnome.load(), 'GnomeBG loads the fixture');
    assert(show.start === start && show.start === gnome.get_start_time() &&
        show.totalDuration === gnome.get_total_duration() && show.totalDuration === 86400,
    'the local start time and total match GnomeBG');
    assert(local(3, 8, 18) - start === 23 * 3600, 'the fixture crosses spring DST in New York');

    // Include exact boundaries, fractional times, the preceding cycle, and both
    // sides of the DST jump. GnomeBG has no time argument; the test clock is
    // installed only in this subprocess.
    const offsets = [-86400.5, -3600, -0.5, 0, 1, 17999.5, 18000, 18000.125,
        20000, 21600, 25200, 28799.5, 28800, 30000, 43200, 46799.5, 46800,
        82800, 86399.5, 86400, 104400];
    for (const offset of offsets)
        checkSlide(gnome, show, start + offset, `offset ${offset}`);
    assert(slideAt(show, start + 18000).dark && isTimeOfDay(show), 'fade begins in the dark phase');
    assert(nextChange(show, local(3, 7, 23, 30), 'dark') === local(3, 8, 7) &&
        nextChange(show, local(3, 7, 23, 30), 'image') === local(3, 8, 1),
    'the search crosses midnight and skips equal states');
    assert(nextChange(show, start - 1, 'image') === start + 18000, 'same-image boundary across cycles is skipped');

    for (const name of ['prism-dark.jxl', 'adwaita-d.svg', 'f45-01-night.jxl', '/images/prism-dark'])
        assert(isDarkImage(name), `${name} is dark`);
    for (const name of ['dark.jpg', 'prism-dark-mode.jpg', '/dark-dir/light.png', 'prism-night.extra.jpg'])
        assert(!isDarkImage(name), `${name} is light`);

    write(`<background><!-- ${fixed(20, dark)} -->${fixed(10,
        '<size width="800" height="600">/a&amp;b.png</size><size width="1600" height="1200">/other.png</size>'
    )}</background>`);
    const single = await loadSlideshow(file);
    assert(slideAt(single, 0).image === '/a&b.png' && !isTimeOfDay(single) &&
        nextChange(single, 0, 'image') === null && nextChange(single, 0, 'dark') === null,
    'the first size is used and a one-image slideshow never changes');

    for (const xml of ['<background/>', `<background>${fixed(0, light)}</background>`,
        `<background>${fixed(10, light)}`]) {
        write(xml);
        assert(await loadSlideshow(file) === null, 'rejects an empty, nonpositive or malformed slideshow');
    }
}

async function checkStock(file, outline) {
    const show = await loadSlideshow(file);
    const gnome = new GnomeBG.BGSlideShow({file});
    assert(gnome.load() && isTimeOfDay(show), 'both parsers load the generated stock wallpaper');
    assert(show.start === gnome.get_start_time() && show.totalDuration === gnome.get_total_duration(),
        'the generated anchor and total match GnomeBG');
    const outlineShow = await loadSlideshow(outline);
    const outlineGnome = new GnomeBG.BGSlideShow({file: outline});
    assert(outlineGnome.load() && isTimeOfDay(outlineShow), 'both parsers load the generated Outline wallpaper');
    assert(outlineShow.start === show.start && outlineShow.totalDuration === show.totalDuration &&
        outlineShow.slides.length === show.slides.length, 'both calendars cover the same period and slide count');
    const outlineImage = image => image && image.replace(/-(light|dark)\.jxl$/, '-beta-outline-$1.jxl');
    for (const [index, {duration, image, from}] of show.slides.entries()) {
        const slide = outlineShow.slides[index];
        assert(slide.duration === duration && slide.image === outlineImage(image) && slide.from === outlineImage(from),
            `Outline has the same timing and matching artwork at slide ${index}`);
    }
    const sample = (now, label) => {
        const slide = checkSlide(gnome, show, now, label);
        const beta = checkSlide(outlineGnome, outlineShow, now, `${label} with Outline`);
        assert(beta.image === outlineImage(slide.image) && beta.from === outlineImage(slide.from) &&
            beta.endsAt === slide.endsAt && beta.progress === slide.progress && beta.dark === slide.dark,
        `both wallpapers are on the same slide at ${label}`);
        return slide;
    };
    const phases = [[6, 'ember-light'], [11, 'prism-light'], [17, 'ember-dark'], [21, 'prism-dark']];
    const path = name => `/usr/share/backgrounds/andromeda/${name}.jxl`;
    assert(show.start === local(2, 28, 6) && show.start + show.totalDuration === local(4, 1, 6, 0, 2027),
        'a March install covers the previous phase and ends 13 months later');
    for (const [month, day, year = 2026] of [[2, 28], [3, 7], [3, 8], [3, 9], [7, 15],
        [10, 31], [11, 1], [11, 2], [1, 1, 2027], [3, 8, 2027], [3, 14, 2027], [3, 31, 2027]]) {
        for (const [index, [hour, image]] of phases.entries()) {
            const previous = path(phases.at(index - 1)[1]);
            const label = `${year}-${month}-${day} at ${hour}:00`;
            const at = local(month, day, hour, 0, year);
            const before = sample(at - 1, `one second before ${label}`);
            const start = sample(at, label);
            const after = sample(at + 60, `one minute after ${label}`);
            assert(before.image === previous && before.from === null && before.endsAt === at,
                `the previous image holds until ${label}`);
            assert(start.image === path(image) && start.dark === (hour >= 17) &&
                start.from === previous && start.progress === 0 && start.endsAt === at + 60,
            `the stock fade begins at ${label}`);
            assert(after.image === start.image && after.from === null, `the fade ends one minute after ${label}`);
        }
    }
    // Replay GNOME Shell 51's redraw timer (background.js _queueUpdateAnimation): after each
    // sample it waits 1/63.75 of the sampled slide's duration, at least a second. From
    // anywhere in the previous image it must sample each one-minute fade within a second.
    const redrawAt = (from, fadeStart) => {
        let now = from;
        for (;;) {
            GLib.setenv('ANDROMEDA_SLIDES_TEST_TIME', String(Math.round(now * 1000000)), true);
            const [, duration] = gnome.get_current_slide(1920, 1080);
            if (now >= fadeStart)
                return now;
            now += Math.max(1, duration / (255 / 4));
        }
    };
    let seed = 7;
    const offsets = [0.5, 1, 30, 59.5, 60.5, 300, 599.5, 600.5, 659.5, 660.5, 900, 1800, 3600, 7200, 10800, 14000,
        ...Array.from({length: 12}, () => 1 + (seed = (seed * 48271) % 2147483647) % 14300)];
    for (const [month, day] of [[3, 8], [7, 15], [11, 1]]) {
        for (const [hour] of phases) {
            const at = local(month, day, hour);
            const late = Math.max(...offsets.map(offset => redrawAt(at - offset, at) - at));
            assert(late <= 1 + 1e-6, `GNOME's redraws reach the ${month}/${day} ${hour}:00 fade within a second (${late} s)`);
        }
    }
    for (const [month, day, nextMonth, nextDay] of [[3, 7, 3, 8], [10, 31, 11, 1]]) {
        assert(nextChange(show, local(month, day, 23), 'dark') === local(nextMonth, nextDay, 6),
            `the next dark-state change across DST on ${month}/${day} is 06:00 local`);
    }

    assert(show.epoch === show.start, 'the calendar is stamped with the instant GNOME anchors it to');
}

// GNOME keeps the slideshow it parsed. Andromeda pairs the calendar with that
// animation once and never writes GNOME's cache or reads a later file for it.
async function checkTracking(prismEmberFile, earlier, later, outlineFile) {
    // Give the temporary calendars their installed URIs while reading the real files.
    const atUri = (source, uri) => ({
        get_uri: () => uri,
        query_info_async: source.query_info_async.bind(source),
        load_contents_async: source.load_contents_async.bind(source),
    });
    const file = atUri(prismEmberFile, prismEmberUri);
    const outline = atUri(outlineFile, STOCK_WALLPAPER_URI);
    const publish = edition => edition.copy(prismEmberFile, Gio.FileCopyFlags.OVERWRITE, null, null);
    const load = (source = prismEmberFile, trackedFile = file) => {
        const animation = new GnomeBG.BGSlideShow({file: source});
        assert(animation.load(), 'GnomeBG loads the calendar at the stock URI');
        return {
            file: trackedFile,
            get_start_time: animation.get_start_time.bind(animation),
            get_total_duration: animation.get_total_duration.bind(animation),
            get_num_slides: animation.get_num_slides.bind(animation),
            get_current_slide: animation.get_current_slide.bind(animation),
        };
    };
    const schema = 'org.gnome.desktop.background';
    const gnome = load();
    const cache = new Signals({_animations: {[schema]: gnome}}, ['file-changed']);
    const background = {_cache: cache, _animation: null, isLoaded: false};
    const manager = new Signals({backgroundActor: {content: {background}}}, ['loaded', 'changed']);
    const layout = new Signals({_bgManagers: [manager], primaryIndex: 0}, ['monitors-changed']);
    let stop = trackStockSlideshow(layout);
    const observer = {};
    let changes = 0;
    watchStockSlideshow(observer, () => changes++);
    try {
        const early = await loadSlideshow(file);
        Object.assign(background, {_animation: gnome, isLoaded: true});
        manager.emit('loaded');
        assert(early.start === gnome.get_start_time(), 'the file has the same start before GNOME loads the wallpaper');
        assert(changes === 1, 'loading a stock wallpaper notifies consumers');
        assert(await loadSlideshow(file) !== early, 'loading the wallpaper pairs a new schedule');
        changes = 0;
        // The native object was loaded in New York before these consumers
        // resolved the installed calendar in Phoenix.
        GLib.setenv('TZ', 'America/Phoenix', true);
        const [colors, theme] = await Promise.all([loadSlideshow(file), loadSlideshow(file)]);
        assert(colors === theme && theme.start === gnome.get_start_time() && theme.start === theme.epoch,
            'stock consumers share a single schedule anchored to the loaded GNOME animation');
        const now = local(7, 15, 15);
        assert(checkSlide(gnome, theme, now, '15:00 Phoenix after switching from New York').dark,
            'the theme follows the active dark wallpaper after a time-zone change');
        const unpairedOutline = await loadSlideshow(outline);
        assert(unpairedOutline.start === local(2, 28, 6) &&
            slideAt(unpairedOutline, now).image.endsWith('/prism-beta-outline-light.jxl'),
        'loading Outline while Prism & Ember is on screen reads Outline and uses its local anchor');
        assert(nextChange(theme, now, 'dark') === local(7, 16, 3),
            'the next switch follows the loaded animation across the time-zone change');

        publish(later);
        cache.emit('file-changed', file);
        assert(cache._animations[schema] === gnome && !cache.signals.length && changes === 0 &&
            await loadSlideshow(file) === theme,
        'a published calendar leaves GNOME’s cache alone and consumers on the animation still on screen');
        stop();
        stop = trackStockSlideshow(layout);
        assert(await loadSlideshow(file) === theme,
            'tracking that restarts after a publication keeps the schedule paired with the loaded animation');
        changes = 0;

        // A new sign-in before the next boot: GNOME reads the New York calendar in Phoenix.
        const animation = load();
        Object.assign(background, {_animation: null, isLoaded: false});
        layout.emit('monitors-changed');
        assert(changes === 0 && await loadSlideshow(file) === theme,
            'a background that is still loading keeps the schedule on screen');
        Object.assign(background, {_animation: animation, isLoaded: true});
        cache._animations[schema] = animation;
        manager.emit('changed');
        const reloaded = await loadSlideshow(file);
        assert(changes === 1 && reloaded !== theme && reloaded.start === animation.get_start_time() &&
            reloaded.start !== reloaded.epoch && !checkSlide(animation, reloaded, now, '15:00 Phoenix after the reload').dark,
        'consumers use the new anchor when GNOME loads a different animation');

        // GNOME holds one edition and the first pairing finds the next day's on
        // disk. Their slide counts and totals can match; their start dates don't.
        GLib.setenv('TZ', 'America/New_York', true);
        publish(earlier);
        const held = load();
        publish(later);
        background._animation = cache._animations[schema] = held;
        manager.emit('changed');
        const paired = await loadSlideshow(file);
        assert(changes === 2 && paired.start === paired.epoch && paired.start === held.get_start_time() + 86400,
            'another edition keeps its own anchor instead of the loaded start date');
        for (const [month, day, hour, minute] of [[2, 12, 12, 0], [3, 7, 5, 30], [3, 7, 23, 0], [3, 8, 5, 30],
            [3, 8, 6, 0], [3, 8, 17, 30], [7, 15, 12, 0], [11, 1, 5, 30], [11, 1, 6, 0], [11, 2, 21, 0]]) {
            const label = `${month}/${day} ${hour}:${minute} with another edition on disk`;
            const slide = checkSlide(held, paired, local(month, day, hour, minute), label);
            assert(slide.dark === (hour < 6 || hour >= 17), `the theme matches the wallpaper on screen at ${label}`);
        }
        const outlineAnimation = load(outlineFile, outline);
        const beforeSwitch = await loadSlideshow(outline);
        background._animation = cache._animations[schema] = outlineAnimation;
        manager.emit('changed');
        const outlinePaired = await loadSlideshow(outline);
        assert(changes === 3 && outlinePaired !== beforeSwitch && await loadSlideshow(outline) === outlinePaired,
            'switching to Outline pairs its own animation and notifies consumers');
    } finally {
        stop();
        unwatchStockSlideshow(observer);
        GLib.setenv('TZ', 'America/New_York', true);
    }
}

if (ARGV.length) {
    assert(STOCK_WALLPAPER_URI === `file:///usr/share/backgrounds/andromeda/${outlineName}` &&
        isStockWallpaperUri(STOCK_WALLPAPER_URI) && isStockWallpaperUri(prismEmberUri) &&
        !isStockWallpaperUri('file:///usr/share/backgrounds/andromeda/other.xml'),
    'the stock URI helper accepts both wallpapers and Outline is the default');
    await check(Gio.File.new_for_path(ARGV[0]));
    const [stock, earlier, later, outline] = ARGV.slice(1).map(path => Gio.File.new_for_path(path));
    await checkStock(stock, outline);
    await checkTracking(stock, earlier, later, outline);
    print('wallpaper slides tests passed');
} else {
    const dir = root.get_child(`.wallpaper-slides-test-${GLib.uuid_string_random()}`);
    dir.make_directory(null);
    const fixture = dir.get_child('show.xml');
    const source = dir.get_child('clock.c');
    const library = dir.get_child('clock.so');
    const stock = dir.get_child(prismEmberName);
    const outline = dir.get_child(outlineName);
    const editions = ['2026-02-10', '2026-02-11'].map(date => dir.get_child(`edition-${date}.xml`));
    try {
        source.replace_contents(`
#include <dlfcn.h>
#include <stdint.h>
#include <stdlib.h>

int64_t g_get_real_time(void) {
    const char *value = getenv("ANDROMEDA_SLIDES_TEST_TIME");
    if (value)
        return strtoll(value, NULL, 10);
    int64_t (*real_time)(void) = dlsym(RTLD_NEXT, "g_get_real_time");
    return real_time();
}
`, null, false, Gio.FileCreateFlags.NONE, null);
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        launcher.setenv('TMPDIR', dir.get_path(), true);
        launcher.spawnv(['cc', '-shared', '-fPIC', '-o', library.get_path(), source.get_path(), '-ldl']).wait_check(null);
        for (const [output, date, template = prismEmberName] of [[stock, '2026-03-01'],
            [editions[0], '2026-02-10'], [editions[1], '2026-02-11'], [outline, '2026-03-01', outlineName]]) {
            launcher.spawnv(['python3', '-I', root.resolve_relative_path('packaging/wallpaper-calendar.py').get_path(),
                root.resolve_relative_path(`data/backgrounds/andromeda/${template}`).get_path(),
                output.get_path(), '--zone', 'America/New_York', '--date', date]).wait_check(null);
        }
        launcher.setenv('TZ', 'America/New_York', true);
        launcher.setenv('LD_PRELOAD', library.get_path(), true);
        launcher.spawnv(['gjs', '-m', script.get_path(), fixture.get_path(), stock.get_path(),
            ...editions.map(file => file.get_path()), outline.get_path()]).wait_check(null);
    } finally {
        for (const file of [fixture, source, library, stock, outline, ...editions]) {
            if (file.query_exists(null))
                file.delete(null);
        }
        dir.delete(null);
    }
}

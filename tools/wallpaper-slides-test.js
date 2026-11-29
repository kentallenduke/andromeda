// gjs -m tools/wallpaper-slides-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GnomeBG from 'gi://GnomeBG?version=4.0';
import {loadSlideshow, slideAt, nextChange, isDarkImage, isTimeOfDay} from '../lib/wallpaperSlides.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const script = Gio.File.new_for_uri(import.meta.url);
const root = script.get_parent().get_parent();
const local = (month, day, hour, minute = 0) =>
    GLib.DateTime.new_local(2026, month, day, hour, minute, 0).to_unix();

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
    const show = await loadSlideshow(file);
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
    for (const offset of offsets) {
        const now = start + offset;
        GLib.setenv('ANDROMEDA_SLIDES_TEST_TIME', String(now * 1000000), true);
        const [progress, duration, fixedSlide, file1, file2] = gnome.get_current_slide(1920, 1080);
        const slide = slideAt(show, now);
        assert(slide.image === (fixedSlide ? file1 : file2) && slide.from === (fixedSlide ? null : file1),
            `matches GnomeBG's images at offset ${offset}`);
        assert(Math.abs(slide.progress - progress) < 1e-9 &&
            Math.abs(slide.endsAt - (now + duration * (1 - progress))) < 1e-6,
        `matches GnomeBG's progress and boundary at offset ${offset}`);
    }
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
    print('wallpaper slides tests passed');
}

if (ARGV.length) {
    await check(Gio.File.new_for_path(ARGV[0]));
} else {
    const dir = root.get_child(`.wallpaper-slides-test-${GLib.uuid_string_random()}`);
    dir.make_directory(null);
    const fixture = dir.get_child('show.xml');
    const source = dir.get_child('clock.c');
    const library = dir.get_child('clock.so');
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
        launcher.setenv('TZ', 'America/New_York', true);
        launcher.setenv('LD_PRELOAD', library.get_path(), true);
        launcher.spawnv(['gjs', '-m', script.get_path(), fixture.get_path()]).wait_check(null);
    } finally {
        for (const file of [fixture, source, library]) {
            if (file.query_exists(null))
                file.delete(null);
        }
        dir.delete(null);
    }
}

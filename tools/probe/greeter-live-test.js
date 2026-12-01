// Isolate the cache even when run directly. Image loading may need D-Bus.
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';
import {exportGreeterBlur, LiveGreeterExport} from '../../lib/greeterExport.js';
import {NEUTRAL_GREETER_PALETTE, readGreeterTheme} from '../../lib/greeterTheme.js';

if (!ARGV.length) {
    const directory = GLib.dir_make_tmp('andromeda-live-test-XXXXXX');
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE});
    launcher.setenv('XDG_CACHE_HOME', `${directory}/cache`, true);
    const process = launcher.spawnv(['gjs', '-m', Gio.File.new_for_uri(import.meta.url).get_path(), directory]);
    const [, stdout, stderr] = process.communicate_utf8(null, null);
    if (stdout)
        print(stdout.trimEnd());
    if (stderr)
        printerr(stderr.trimEnd());
    // In particular, an unwritable palette must produce no console warning.
    System.exit(process.get_successful() && !stderr ? 0 : 1);
}
const root = ARGV[0];
if (GLib.get_user_cache_dir() !== `${root}/cache`)
    throw new Error('greeter export tests require an isolated cache');
GLib.setenv('PROBE_OUT', root, true);
GLib.setenv('PROBE_SESSION', 'user', true);
GLib.setenv('ANDROMEDA_PROBE_GREETER_LIVE_DIR', `${root}/live`, true);
GLib.setenv('ANDROMEDA_PROBE_GREETER_USERS_DIR', `${root}/missing-users`, true);
GLib.mkdir_with_parents(`${root}/live`, 0o755);
const palette = {version: 1, ...NEUTRAL_GREETER_PALETTE,
    lightBackFill: '#c4c6a2', lightOnBackFill: '#1b1e05',
    lightPrimary: '#5b6223', lightOnPrimary: '#ffffff'};
const source = Gio.File.new_for_path(`${root}/source.png`);
const bytes = GLib.base64_decode('iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAEElEQVR4nGOwCdCAIwZkDgBJ2gWhSEwHyAAAAABJRU5ErkJggg==');
GLib.file_set_contents(source.get_path(), bytes);
source.set_attribute_uint32('unix::mode', 0o600, Gio.FileQueryInfoFlags.NONE, null);
const warnings = [];
const writer = new LiveGreeterExport(message => warnings.push(message));
const check = (name, condition) => {
    if (!condition)
        throw new Error([name, ...warnings].join('\n'));
    print(`PASS ${name}`);
};
const text = name => new TextDecoder().decode(GLib.file_get_contents(`${root}/live/${name}`)[1]);
async function blurPatches() {
    const live = Gio.File.new_for_path(`${root}/live/palette.json`);
    const cache = Gio.File.new_for_path(`${GLib.get_user_cache_dir()}/andromeda/greeter-palette.json`);
    cache.get_parent().make_directory_with_parents(null);
    const contents = file => new TextDecoder().decode(file.load_contents(null)[1]);
    const fixtures = [{...palette, blur: true, extra: {nested: ['keep', 42]}},
        {...palette, blur: true, wallpaperUri: source.get_uri(), theme: {seed: 123}, extra: 'cached'}];
    const files = [live, cache];
    const reset = () => files.forEach((file, i) => GLib.file_set_contents(file.get_path(), JSON.stringify(fixtures[i])));
    reset();
    for (const blur of [false, true]) {
        await exportGreeterBlur(blur);
        check(`blur ${blur} patches both files and keeps every other field`, files.every((file, i) =>
            contents(file) === `${JSON.stringify({...fixtures[i], blur}, null, 2)}\n`));
        check(`blur ${blur} patches are readable by GDM`, files.every(file =>
            (file.query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null)
                .get_attribute_uint32('unix::mode') & 0o777) === 0o644));
    }
    for (const file of files) {
        reset();
        file.delete(null);
        await exportGreeterBlur(false);
        check(`missing ${file.get_basename()} is a no-op and the other palette is patched`,
            !file.query_exists(null) && JSON.parse(contents(files.find(other => other !== file))).blur === false);
    }
    files.forEach(file => { if (file.query_exists(null)) file.delete(null); });
    await exportGreeterBlur(false);
    check('no exported palettes creates no files', files.every(file => !file.query_exists(null)));
    for (const file of files) {
        for (const malformed of ['{broken', 'null', '[]', '42', '"string"']) {
            reset();
            GLib.file_set_contents(file.get_path(), malformed);
            await exportGreeterBlur(false);
            check(`invalid object ${malformed} in ${file.get_basename()} is untouched`, contents(file) === malformed &&
                JSON.parse(contents(files.find(other => other !== file))).blur === false);
        }
    }
    for (const file of files) {
        reset();
        const directory = file.get_parent();
        const original = contents(file);
        directory.set_attribute_uint32('unix::mode', 0o555, Gio.FileQueryInfoFlags.NONE, null);
        try {
            await exportGreeterBlur(false);
            check(`read-only ${file.get_basename()} directory is silent and the other palette is patched`,
                warnings.length === 0 && contents(file) === original &&
                JSON.parse(contents(files.find(other => other !== file))).blur === false);
            const children = directory.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            try {
                let child;
                while ((child = children.next_file(null)))
                    check('atomic patch leaves no temporary files', !child.get_name().startsWith('.'));
            } finally {
                children.close(null);
            }
        } finally {
            directory.set_attribute_uint32('unix::mode', 0o755, Gio.FileQueryInfoFlags.NONE, null);
        }
    }
    await Promise.all([exportGreeterBlur(true), exportGreeterBlur(false), exportGreeterBlur(true)]);
    check('rapid blur patches serialize to the latest value', files.every(file => JSON.parse(contents(file)).blur === true));
    // Hold a full export without needing an image loader. The patch must wait
    // for that export to commit, including when it belongs to another instance.
    const queued = new LiveGreeterExport();
    let begin, release;
    const started = new Promise(resolve => { begin = resolve; });
    const held = new Promise(resolve => { release = resolve; });
    queued._write = async () => {
        begin();
        await held;
        GLib.file_set_contents(live.get_path(), JSON.stringify(fixtures[0]));
    };
    const full = queued.queue(palette, source, {width: 120, height: 100});
    await started;
    let settled = false;
    const patch = exportGreeterBlur(false).then(() => { settled = true; });
    await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
    const premature = settled;
    release();
    await Promise.all([full, patch]);
    queued.disable();
    check('blur patches wait for in-flight full exports across instances', !premature &&
        files.every(file => JSON.parse(contents(file)).blur === false));
}

async function run() {
    await blurPatches();
    await writer.queue(palette, source, {width: 120, height: 100});
    check('live export writes wallpaper, cover, palette and sha256 state',
        writer.imageWrites === 1 && readGreeterTheme(`${root}/live`).exported && /^[0-9a-f]{64}$/.test(text('state')));
    check('wallpaper preserves original bytes', GLib.base64_encode(GLib.file_get_contents(`${root}/live/wallpaper`)[1]) ===
        GLib.base64_encode(bytes));
    check('public palette omits private URI and paths', text('palette.json') === `${JSON.stringify(palette, null, 2)}\n`);
    const cover = GdkPixbuf.Pixbuf.new_from_file(`${root}/live/cover.jpg`);
    check('JPEG covers physical monitor, preserving aspect', cover.width >= 120 && cover.height >= 100 &&
        Math.abs(cover.width / cover.height - 2) < 0.02);
    for (const name of ['wallpaper', 'cover.jpg', 'palette.json', 'state']) {
        const info = Gio.File.new_for_path(`${root}/live/${name}`).query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null);
        check(`${name} is readable by GDM`, (info.get_attribute_uint32('unix::mode') & 0o777) === 0o644);
    }
    const state = text('state');
    await writer.queue({...palette, primary: '#123456'}, source, {width: 120, height: 100});
    check('same inputs skip image work but update palette', writer.imageWrites === 1 && text('state') === state &&
        JSON.parse(text('palette.json')).primary === '#123456');
    const slideshow = Gio.File.new_for_path(`${root}/slides.xml`);
    GLib.file_set_contents(slideshow.get_path(), `<background>
        <starttime>
            <year>2026</year><month>1</month><day>1</day>
            <hour>0</hour><minute>0</minute><second>0</second>
        </starttime>
        <static>
            <duration>1800.0</duration>
            <file>${GLib.markup_escape_text(source.get_path(), -1)}</file>
        </static>
    </background>`);
    await writer.queue(palette, slideshow, {width: 120, height: 100});
    check('slideshow copies its first image', writer.imageWrites === 2 &&
        GLib.base64_encode(GLib.file_get_contents(`${root}/live/wallpaper`)[1]) === GLib.base64_encode(bytes));
    const before = writer.imageWrites;
    const requests = [160, 180, 200].map(width => writer.queue(palette, source, {width, height: 100}));
    await Promise.all(requests);
    check('pending exports coalesce to latest', writer.imageWrites === before + 1);
    let active = 0, peak = 0;
    const write = writer._write.bind(writer);
    writer._write = async request => {
        peak = Math.max(peak, ++active);
        try {
            if (request.monitor.width === 210)
                writer.queue({...palette, primary: '#abcdef'}, source, {width: 220, height: 100});
            await write(request);
        } finally {
            active--;
        }
    };
    await writer.queue(palette, source, {width: 210, height: 100});
    check('in-flight export never overlaps and keeps latest palette', peak === 1 &&
        JSON.parse(text('palette.json')).primary === '#abcdef');
    await Promise.all([writer.queue({...palette, blur: true}, source, {width: 230, height: 100}),
        exportGreeterBlur(false)]);
    check('blur patch shares the full live export queue', JSON.parse(text('palette.json')).blur === false);
    const dir = Gio.File.new_for_path(`${root}/live`);
    try {
        dir.set_attribute_uint32('unix::mode', 0o555, Gio.FileQueryInfoFlags.NONE, null);
        const written = writer.imageWrites;
        const savedState = text('state');
        await writer.queue(palette, source, {width: 240, height: 100});
        check('unwritable directory is silent', warnings.length === 0 && writer.imageWrites === written &&
            text('state') === savedState);
        dir.set_attribute_uint32('unix::mode', 0o755, Gio.FileQueryInfoFlags.NONE, null);
        const missing = Gio.File.new_for_path(`${root}/missing.png`);
        await writer.queue(palette, missing, {width: 240, height: 100});
        await writer.queue(palette, missing, {width: 250, height: 100});
        check('failed exports warn only once', warnings.length === 1);
    } finally {
        dir.set_attribute_uint32('unix::mode', 0o755, Gio.FileQueryInfoFlags.NONE, null);
    }
    const cancelled = writer.queue(palette, source, {width: 260, height: 100});
    writer.disable();
    await cancelled;
    check('disable cancels idle work', !writer._idle && !writer._work);
}
const loop = new GLib.MainLoop(null, false);
let failure;
run().catch(error => { failure = error; }).finally(() => loop.quit());
loop.run();
if (failure)
    throw failure;

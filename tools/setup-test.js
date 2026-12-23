// Shell-free checks for the setup runner; invoked by lifecycle-test.js.
import './motion-test-utils.js';
import Cairo from 'cairo';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import System from 'system';

import {carryAssistantIntoGlint, glintAssistant} from '../lib/assistants.js';
import {findChromiumBrowser} from '../lib/chromiumBrowser.js';
import {CHROMIUM_NETWORK_ERROR} from '../lib/chromiumInstall.js';
import {bootAnimationStatus, CHROMIUM_FLATPAK_ID, findFlatpakChromium, FIREWALL_FEATURES, FLATPAK_BROWSERS,
    hardRequirementsMet, isAtomic, parsePretend, RAMBLER_PYTHONS, runChecks} from '../lib/compatibility.js';
import {io, readTextWithEtag, writeText} from '../lib/appColors.js';
import {fixedFile, info} from '../lib/ownedFiles.js';
import {isUserSession, normalizeSessionMode} from '../lib/sessionMode.js';
import {syncBundledSoundTheme, selectSoundTheme} from '../setup/soundTheme.js';
import {clearSoundThemeCache, DISABLED, themeSoundPath} from '../lib/soundTheme.js';
import {GSCONNECT_BUS_NAME, GSCONNECT_UUIDS, hasEnabledGSConnect, KDE_CONNECT_BUS_NAME, phoneConflict} from '../lib/phoneConflict.js';
import {notificationSoundsAllowed} from '../lib/alertSounds.js';
import {AnimationScale} from '../lib/animationScale.js';
import {shouldDisableCursorShake} from '../lib/cursorShake.js';
import {moveRetiredWallpapers} from '../lib/retiredWallpapers.js';
import {AdminHelperError, makeAdminArgv} from '../lib/adminHelper.js';
import {DURATIONS, ILLUSTRATIONS, SIZE} from '../setup/illustrations.js';
import {QR_SIZE, qrModule} from '../setup/kdeConnectQr.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const assert = (condition, message) => {
    if (!condition)
        throw new Error(`Setup: ${message}`);
};
function source(path) {
    return new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
}

function checkFlatpakChromium() {
    const temp = GLib.dir_make_tmp('andromeda-flatpak-test-XXXXXX');
    const userDir = `${temp}/user`;
    const systemDir = `${temp}/system`;
    const launchers = [];
    const chrome = 'com.google.Chrome';
    const chromium = 'org.chromium.Chromium';
    const brave = 'com.brave.Browser';
    const find = appId => findFlatpakChromium({userDir, systemDir, appId});
    const launcher = (dir, id, mode) => {
        const path = `${dir}/exports/bin/${id}`;
        launchers.push(path);
        GLib.file_set_contents(path, '# Test launcher\n');
        assert(GLib.chmod(path, mode) === 0, 'must set the test launcher mode');
        return path;
    };
    try {
        for (const dir of [userDir, systemDir])
            GLib.mkdir_with_parents(`${dir}/exports/bin`, 0o700);
        assert(find() === null, 'empty Flatpak export directories have no browser');
        launcher(userDir, chrome, 0o600);
        const systemChrome = launcher(systemDir, chrome, 0o700);
        launcher(userDir, brave, 0o700);
        assert(find()?.flatpak === brave, 'user Flatpak exports win over system exports and skip non-executable launchers');
        const userChromium = launcher(userDir, chromium, 0o700);
        const browser = find();
        assert(browser?.executable === userChromium && browser.flatpak === chromium && browser.name === 'Chromium',
            'Flatpak IDs are tried in order regardless of launcher creation order');
        assert(find(chrome)?.executable === systemChrome, 'a specific Flatpak ID can fall back to the system launcher');
        const systemChromium = launcher(systemDir, chromium, 0o700);
        assert(find(chromium)?.executable === userChromium, 'the same Flatpak ID uses its user launcher first');
        GLib.unlink(userChromium);
        assert(find(chromium)?.executable === systemChromium, 'the same Flatpak ID also works from a system installation');

        const native = {executable: '/usr/bin/chromium', name: 'Chromium'};
        let pretend = '';
        let command = 'google-chrome-stable %U';
        const defaultApp = {get_id: () => `${chrome}.desktop`, get_commandline: () => command,
            get_executable: () => 'google-chrome-stable', get_name: () => 'Native Chrome'};
        const findBrowser = new Function('Gio', 'findFlatpakChromium', 'findInstalledChromium', 'FLATPAK_BROWSERS', 'nativeExecutable', 'parsePretend',
            source('lib/chromiumBrowser.js').replace(/^import .*;\n/gm, '').replace(/^export /gm, '') +
            '\nreturn findChromiumBrowser;')({AppInfo: {get_default_for_uri_scheme: () => defaultApp}},
            ({appId}) => find(appId), () => native, FLATPAK_BROWSERS, executable => `/usr/bin/${executable}`,
            () => parsePretend(pretend));
        const nativeDefault = findBrowser();
        assert(nativeDefault.executable === '/usr/bin/google-chrome-stable' && nativeDefault.name === 'Native Chrome' &&
            !nativeDefault.flatpak, 'a native https handler wins even when its ID has a Flatpak export');
        for (command of [`flatpak run ${chrome} %U`, `"/usr/bin/flatpak" run ${chrome} %U`,
            `env TEST=1 /usr/bin/flatpak run ${chrome} %U`]) {
            const flatpakDefault = findBrowser();
            assert(flatpakDefault.executable === systemChrome && flatpakDefault.flatpak === chrome,
                'the default Flatpak https handler takes precedence over native discovery');
        }
        command = `/usr/bin/flatpak run ${chrome} %U`;
        GLib.unlink(systemChrome);
        assert(findBrowser() === native, 'a Flatpak default handler without an executable export falls back to installed browsers');
        pretend = 'no-chromium';
        command = `flatpak run ${brave} %U`;
        assert(findBrowser() === null, 'no-chromium hides both the default HTTPS handler and installed browser fallback');
    } finally {
        for (const path of launchers)
            GLib.unlink(path);
        for (const dir of [userDir, systemDir]) {
            GLib.rmdir(`${dir}/exports/bin`);
            GLib.rmdir(`${dir}/exports`);
            GLib.rmdir(dir);
        }
        GLib.rmdir(temp);
    }
    print('Setup: Flatpak Chromium export precedence, ID order, executable-only discovery and default browser PASS');
}

function checkDictationCompatibility(checkGdm) {
    const temp = GLib.dir_make_tmp('andromeda-dictation-test-XXXXXX');
    const archPath = `${temp}/arch`;
    const pythonPath = `${temp}/python3`;
    const versions = ['python3.11', 'python3.12', 'python3.13', 'python3.14', 'python3.15'];
    const target = Gio.File.new_for_path(`${temp}/python-current`);
    const options = {shellVersion: '51', checkGdm, archPath, findPython: () => GLib.find_program_in_path(pythonPath)};
    try {
        for (const version of versions) {
            const path = `${temp}/${version}`;
            GLib.file_set_contents(path, '');
            assert(GLib.chmod(path, 0o700) === 0, 'test Python must be executable');
        }
        Gio.File.new_for_path(pythonPath).make_symbolic_link('python-current', null);
        target.make_symbolic_link('python3.15', null);
        GLib.file_set_contents(archPath, 'x86_64\n');
        const supported = runChecks(options);
        const hidden = runChecks({...options, pretend: parsePretend('no-dictation')});
        assert(supported.dictationAvailable && !hidden.dictationAvailable &&
            !supported.rows.some(({title}) => title === 'Dictation'),
        'Dictation follows Python symlinks on x86_64, honors no-dictation and adds no Check row');
        GLib.file_set_contents(archPath, 'aarch64\n');
        assert(!runChecks(options).dictationAvailable, 'Dictation requires x86_64');
        GLib.file_set_contents(archPath, 'x86_64\n');
        target.delete(null);
        assert(!runChecks(options).dictationAvailable, 'a broken Python symlink cannot enable Dictation');
        assert(RAMBLER_PYTHONS.join() === versions.slice(1).join(), 'Dictation lists every supported wheel version');
        for (const [index, version] of versions.entries()) {
            target.make_symbolic_link(`${temp}/${version}`, null);
            assert(runChecks(options).dictationAvailable === (index > 0), `Dictation compatibility for ${version}`);
            target.delete(null);
        }
        return [supported.dictationAvailable, hidden.dictationAvailable];
    } finally {
        for (const name of ['arch', 'python3', 'python-current', ...versions])
            GLib.unlink(`${temp}/${name}`);
        GLib.rmdir(temp);
    }
}

function hasTone(pixbuf, [red, green, blue], [left, top, right, bottom] = [0, 0, SIZE - 1, SIZE - 1]) {
    const pixels = pixbuf.get_pixels();
    const stride = pixbuf.get_rowstride();
    const channels = pixbuf.get_n_channels();
    for (let y = top; y <= bottom; y++) {
        for (let x = left; x <= right; x++) {
            const offset = y * stride + x * channels;
            if (pixels[offset] === red && pixels[offset + 1] === green && pixels[offset + 2] === blue)
                return true;
        }
    }
    return false;
}

function checkIllustrations() {
    assert(DURATIONS.dictation === 6000 && ILLUSTRATIONS.dictation, 'Dictation has a six-second illustration cycle');
    assert(QR_SIZE === 29, 'KDE Connect QR is version 3');
    for (const [left, top] of [[0, 0], [QR_SIZE - 7, 0], [0, QR_SIZE - 7]]) {
        for (let y = 0; y < 7; y++) {
            for (let x = 0; x < 7; x++) {
                const edge = Math.max(Math.abs(x - 3), Math.abs(y - 3));
                assert(qrModule(left + x, top + y) === (edge !== 2), 'QR finder pattern');
            }
        }
    }
    for (let i = 8; i < QR_SIZE - 8; i++)
        assert(qrModule(i, 6) === (i % 2 === 0) && qrModule(6, i) === (i % 2 === 0), 'QR timing patterns');
    let format = 0;
    let copy = 0;
    for (let i = 0; i < 15; i++) {
        const [x, y] = i < 8 ? [8, i + Number(i >= 6)] : [i === 8 ? 7 : 14 - i, 8];
        format |= Number(qrModule(x, y)) << i;
        const [copyX, copyY] = i < 8 ? [QR_SIZE - 1 - i, 8] : [8, QR_SIZE - 15 + i];
        copy |= Number(qrModule(copyX, copyY)) << i;
    }
    const eccM = [0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0];
    assert(format === copy && eccM.includes(format), 'both QR format words have ECC M and a valid mask');

    const render = (draw, t, state, path = null) => {
        const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, SIZE, SIZE);
        const cr = new Cairo.Context(surface);
        try {
            draw(cr, SIZE, SIZE, t, state);
            // GJS checks the Cairo context status and throws on error when getting the target.
            cr.getTarget();
            if (path)
                surface.writeToPNG(path);
        } finally {
            cr.$dispose();
        }
        return surface;
    };
    const renderPixels = (draw, t, state) => Gdk.pixbuf_get_from_surface(render(draw, t, state), 0, 0, SIZE, SIZE);

    const temp = GLib.dir_make_tmp('setup-illustrations-XXXXXX');
    const path = GLib.build_filenamev([temp, 'frame.png']);
    try {
        for (const [name, draw] of Object.entries(ILLUSTRATIONS)) {
            const seconds = DURATIONS[name] / 1000;
            for (const dark of [false, true]) {
                render(draw, null, {dark}, path);
                for (let frame = 0; frame <= seconds * 30; frame++)
                    render(draw, frame / 30, {dark});

                render(draw, seconds, {dark}, path);
                const [, end] = GLib.file_get_contents(path);
                render(draw, 2 * seconds, {dark}, path);
                const [, next] = GLib.file_get_contents(path);
                assert(end.length === next.length && end.every((byte, i) => byte === next[i]),
                    `${name} must loop seamlessly in ${dark ? 'dark' : 'light'} mode`);
                if (name === 'dictation') {
                    render(draw, 0, {dark}, path);
                    const [, first] = GLib.file_get_contents(path);
                    assert(end.length === first.length && end.every((byte, i) => byte === first[i]),
                        `${name} wraps to its first frame`);
                }
            }
        }
        for (const [dark, hi, mid] of [
            [false, [185, 70, 70], [229, 139, 139]],
            [true, [255, 194, 194], [202, 104, 104]],
        ]) {
            render(ILLUSTRATIONS.glint, 0, {dark, point: [150, 120]}, path);
            // Use a red accent with known RGB values for the hi and mid tones.
            const state = {dark, accent: [1, 0, 0]};
            const mode = dark ? 'dark' : 'light';
            for (const [point, region] of [
                [[273, 120], [225, 100, 262, 145]],
                [[150, 4], [182, 24, 205, 35]],
                [[150, 289], [180, 254, 208, 282]],
            ]) {
                const frame = renderPixels(ILLUSTRATIONS.glint, 0, {...state, point});
                assert(hasTone(frame, hi, region),
                    `Glint's try-it sparkle must stay inside the tile at ${point} in ${mode} mode`);
            }

            const firstFrame = renderPixels(ILLUSTRATIONS.welcome, 0, state);
            assert(!hasTone(firstFrame, mid) && !hasTone(firstFrame, hi),
                `Welcome's galaxy must be hidden at t = 0 in ${mode} mode`);
        }
    } finally {
        GLib.unlink(path);
        GLib.rmdir(temp);
    }
    print('Setup: illustration stills, animation cycles, Welcome entrance, Glint try-it and QR patterns PASS');
}

function checkLabelLineHeights(prefix, css, js) {
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
    const labelRule = kind => rules.find(([, selectors]) =>
        selectors.split(',').some(selector => selector.trim() === `.${prefix}-dialog .${prefix}-${kind}`))?.[2];
    const dialogRule = css.split(`.modal-dialog.${prefix}-dialog.${prefix}-dialog {`)[1].split('}')[0];
    const labelSource = js.slice(js.indexOf('function label('), js.indexOf('const SetupRowLayout'));
    const theme = {scale_factor: 1, get_resolution: () => 96 * theme.scale_factor * textScale};
    let textScale = 1;
    let resourceScale = 1;
    let styledHeight = 0;
    let pending;
    const flush = () => pending?.();
    const layoutSource = source('lib/textLayout.js').split('export function setLabelLayoutAttributes')[1]
        .split('export function setLabelLineHeight')[0];
    const setLabelLayoutAttributes = new Function('GLib', 'Pango', `return function ${layoutSource}`)({
        idle_add(_priority, callback) {
            pending = () => {
                pending = null;
                callback();
            };
            return 1;
        },
        source_remove() { pending = null; },
    }, Pango);
    const label = new Function('St', 'Pango', 'Atk', 'global', 'setLabelLayoutAttributes',
        `${labelSource}\nreturn label;`)({
        Label: class {
            clutter_text = {
                get_resource_scale: () => resourceScale,
                connect_after(signal, callback) {
                    assert(signal === 'resource-scale-changed', `unexpected text signal ${signal}`);
                    this.rescale = callback;
                },
            };

            add_accessible_state() {}
            get_stage() { return {}; }
            connect(_signal, callback) { this.destroy = callback; }
            connect_after(signal, callback) {
                assert(signal === 'style-changed', `unexpected label signal ${signal}`);
                this.restyle = callback;
            }

            get_theme_node() {
                return {get_length: property => property === '-andromeda-line-height' ? styledHeight : 0};
            }
        },
        ThemeContext: {get_for_stage: () => theme},
    }, Pango, {StateType: {HORIZONTAL: 0}}, {stage: {}}, setLabelLayoutAttributes);

    const labels = [['body', 15, 22.5], ['small', 13, 18.85]];
    if (prefix === 'andromeda-test')
        labels.push(['title', 30, 36], ['note', 13, 18.85], ['choice-sub', 13, 18.2], ['command', 12, 16.8]);
    else
        labels.push(['title', 30, 38], ['note', 12.5, 18.125]);
    for (const [kind, fontPx, heightPx] of labels) {
        const rule = labelRule(kind) ?? '';
        const fontPt = Number(`${rule}\n${dialogRule}`.match(/font-size: ([\d.]+)pt;/)?.[1]);
        const lineHeightEm = Number(rule.match(/-andromeda-line-height: ([\d.]+)em;/)?.[1]);
        assert(fontPt * 96 / 72 === fontPx, `${prefix}-${kind} must keep its original font size at text scale 1`);
        const actor = label('Two lines\nof text', `${prefix}-${kind}`);
        const text = actor.clutter_text;
        for (const scale of [1, 2]) {
            theme.scale_factor = scale;
            for (textScale of [1, 1.25, 1.5, 1]) {
                // St resolves em against its absolute font size and rebuilds CSS attributes on restyle.
                const fontSize = Math.floor(fontPt * theme.get_resolution() / 72 * Pango.SCALE) / Pango.SCALE;
                styledHeight = fontSize * lineHeightEm;
                text.attributes = new Pango.AttrList();
                text.attributes.insert(Pango.attr_foreground_new(1, 2, 3));
                resourceScale = 1;
                actor.restyle();
                flush();
                for (const scale of [1, 2, 1]) {
                    if (resourceScale !== scale) {
                        resourceScale = scale;
                        const before = text.attributes;
                        text.rescale();
                        if (kind === 'title' && prefix === 'andromeda-setup')
                            assert(pending && text.attributes === before, 'setup title defers attributes on a scale change');
                        flush();
                    }
                    const attrs = text.attributes.get_iterator();
                    const height = attrs.get(Pango.AttrType.ABSOLUTE_LINE_HEIGHT)?.as_int().value;
                    const expected = textScale === 1 && !(kind === 'title' && prefix === 'andromeda-setup') ? undefined
                        : Math.round(heightPx * theme.scale_factor * textScale * resourceScale * Pango.SCALE);
                    assert(height === expected,
                        `${prefix}-${kind} at text ${textScale}, UI ${theme.scale_factor}, resource ${resourceScale}: ` +
                        `expected line height ${expected}, got ${height}`);
                    assert(attrs.get(Pango.AttrType.FOREGROUND), `${prefix}-${kind} must keep St's CSS attributes`);
                }
            }
        }
        if (kind === 'title' && prefix === 'andromeda-setup') {
            text.rescale();
            assert(pending, 'setup title queues a line-height update');
            actor.destroy();
            assert(!pending, 'destroying the setup title removes the pending layout update');
        }
    }
}

function checkBootAnimationCompatibility() {
    const compatibility = source('lib/compatibility.js');
    const code = compatibility.slice(compatibility.indexOf('function bootAnimationStatus('),
        compatibility.indexOf('export function runChecks('));
    const {IS_DIR, IS_REGULAR, IS_EXECUTABLE} = GLib.FileTest;
    const programs = new Set(['update-alternatives']);
    const files = new Map([
        ['/usr/share/plymouth/themes/spinner', IS_DIR],
        ['/usr/sbin/update-initramfs', IS_REGULAR | IS_EXECUTABLE],
    ]);
    const hasBootAnimation = new Function('GLib', `${code}\nreturn bootAnimationStatus;`)({
        FileTest: GLib.FileTest, find_program_in_path: name => programs.has(name) ? `/fixture/${name}` : null,
        file_test: (path, test) => Boolean(files.get(path) & test),
    });
    const ubuntu = {ID: 'ubuntu'};
    const arm = '/usr/lib/aarch64-linux-gnu/plymouth/two-step.so';
    const x86 = '/usr/lib/x86_64-linux-gnu/plymouth/two-step.so';
    for (const plugin of [x86, arm]) {
        files.set(plugin, IS_REGULAR);
        const {available, reason} = hasBootAnimation(ubuntu, false);
        assert(available && reason === 'Plymouth is installed', `Ubuntu supports the plugin at ${plugin}`);
        files.delete(plugin);
    }
    const assertMissing = requirement => {
        const {available, reason} = hasBootAnimation(ubuntu, false);
        assert(!available && reason === 'Needs plymouth', `Ubuntu needs ${requirement}`);
    };
    assertMissing('two-step');
    files.set(x86, IS_REGULAR);
    programs.delete('update-alternatives');
    assertMissing('update-alternatives');
    files.set('/usr/bin/update-alternatives', IS_REGULAR | IS_EXECUTABLE);
    assert(hasBootAnimation(ubuntu, false).available, 'Ubuntu finds both commands in the system fallback directories');
    files.set('/usr/sbin/update-initramfs', IS_REGULAR);
    assertMissing('an executable update-initramfs');
    programs.add('update-initramfs');
    files.delete('/usr/share/plymouth/themes/spinner');
    assertMissing('spinner');
    assert(hasBootAnimation({ID: 'arch', ID_LIKE: 'ubuntu'}, false).reason === 'Only available on Fedora, Ubuntu and CachyOS',
        'other systems report where the animation is available');
    files.set('/usr/share/plymouth/themes/spinner', IS_DIR);
    assert(!hasBootAnimation({ID: 'cachyos'}, false).available, "CachyOS doesn't use Ubuntu's commands or plugin directory");
    files.set('/usr/lib/plymouth/two-step.so', IS_REGULAR);
    programs.add('plymouth-set-default-theme');
    assert(hasBootAnimation({ID: 'cachyos'}, false).available, 'CachyOS uses the same theme tool as Fedora');
    assert(hasBootAnimation(ubuntu, true).reason === 'Not available on atomic systems', 'atomic systems stay unavailable');
    print('Setup: Ubuntu boot animation requirements and unsupported system messages PASS');
}

export async function setupTests() {
    const inactiveFirewall = {active: false, allowed: new Set()};
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    checkFlatpakChromium();
    checkIllustrations();
    const colorsSource = source('features/dynamicColor.js');
    const recolor = new Function(colorsSource.slice(colorsSource.indexOf('function parseRules('),
        colorsSource.indexOf('// GNOME\'s stylesheets don\'t change')) + '\nreturn recolorRules;')();
    const stylesheet = source('stylesheet.css');
    const themed = recolor(stylesheet, value => value
        .replaceAll('-st-accent-fg-color', '#221133').replaceAll('-st-accent-color', '#eeccff'));
    assert(!themed.includes('andromeda-setup') && themed.includes('#eeccff'),
        'wallpaper recoloring must leave every setup control on the same native GNOME accent');
    assert(JSON.stringify(parsePretend('requirements, ubuntu,ignored, atomic, no-gdm, no-dictation, no-chromium')) ===
        JSON.stringify({requirements: true, distro: 'atomic', noGdm: true, noDictation: true, noChromium: true}),
    'pretend flags must share one parser');
    assert(parsePretend('no-gdm').noGdm && !parsePretend().noGdm, 'no-gdm must be opt-in');
    const checkGdm = () => true;
    checkBootAnimationCompatibility();
    const [dictationAvailable, dictationHidden] = checkDictationCompatibility(checkGdm);
    for (const shellVersion of ['50.7', 'unknown', '', '51beta.1']) {
        const unsupported = runChecks({shellVersion, checkGdm});
        assert(unsupported.blocked.gnome && !hardRequirementsMet(unsupported) &&
            unsupported.rows[0].state === 'error' && unsupported.rows[0].subtitle === 'Needs GNOME 51 or later',
        `setup must block GNOME ${shellVersion || '(empty)'}`);
    }
    for (const shellVersion of ['51.0', '51.2', '52.1']) {
        const supported = runChecks({shellVersion, checkGdm});
        assert(!supported.blocked.gnome && supported.rows[0].state === 'ok', `setup must allow GNOME ${shellVersion}`);
    }
    // Guard the GNOME 51 API paths exercised by the feature fixtures against restoring the old fallback branches.
    const retiredFallbacks = [
        ['lib/st.js', /St\.ButtonMask\.ONE/],
        ['lib/reducedMotionHold.js', /typeof St\.Settings\.prototype\.get_reduced_motion/],
        ['lib/shaderEffect.js', /vfunc_get_static_shader_source/],
        ['lib/windowEffects.js', /signal_lookup\('transition-removed'/],
        ['features/taskbar.js', /signal_lookup\('transition-removed'|args\[1\]\.get_key_symbol/],
        ['features/cursorShake.js', /\.list_devices\(/],
        ['features/magicPointer.js', /get_last_input_device\?\./],
        ['features/magicPointerSetup.js', /_lastDevice/],
        ['features/appDrawer.js', /Main\.layoutManager\.keyboardBox/],
        ['features/desksOverview.js', /_controlsReactive|set_input_interceptor\?\.|args\[1\]\.get_key_symbol/],
        ['features/deskLabel.js', /_keyController\?\.set_enabled|addToStatusArea/],
        ['features/pressedPill.js', /_onMenuSourceEnter/],
        ['lib/menuOwner.js', /_adaptPopupParams/],
        ['lib/shadeReveal.js', /PopupMenuBase\.prototype\.open/],
        ['lib/softShadow.js', /this\._attached/],
        ['features/qsDetails.js', /menu\.emit\('open-state-changed', open\)/],
        ['features/notifications.js', /maybeCollapseMessageGroupForEvent/],
        ['lib/bouncer.js', /await import\('\.\/bouncerFingerprint\.js'\)|'_updateEntry'|if \(!prompt\._nextButton\)/],
        ['features/loginScreen.js', /_sessionMenuButton|_loginOptionsButton|_dialogReactive|call_start_session_when_ready_sync/],
        ['features/lockScreen.js', /_loginOptionsButton|'_progress' in this\._stack|if \(AuthPrompt\.prototype\._updateCancelButton/],
        ['features/desktopMenu.js', /typeof slideshow\.load_finish|new Promise\(resolve => slideshow\.load_async/],
    ];
    for (const [path, fallback] of retiredFallbacks)
        assert(!fallback.test(source(path)), `${path} uses GNOME 51 APIs directly`);
    const ubuntu = runChecks({shellVersion: '51.0', pretend: parsePretend('ubuntu'), checkGdm});
    const ubuntuBoot = bootAnimationStatus({ID: 'ubuntu'}, isAtomic());
    assert(!ubuntu.blocked.gnome && ubuntu.magicAvailable === Boolean(findChromiumBrowser()) &&
        ubuntu.bootAvailable === ubuntuBoot.available && ubuntu.bootReason === ubuntuBoot.reason,
    'Ubuntu needs Chromium for Glint and setup uses the Ubuntu Plymouth requirements');
    const atomic = runChecks({shellVersion: '51.0', pretend: parsePretend('atomic'), checkGdm});
    assert(!atomic.loginAvailable && !atomic.bootAvailable && !atomic.packagesAvailable,
        'atomic systems must block system modifications');
    const defaults = {'magic-pointer-enabled': true, 'quick-share-enabled': true, 'phone-enabled': true,
        'phone-files-enabled': true, 'drawer-web-suggestions': false, 'rambler-enabled': false,
        'drawer-web-suggestions-asked': false};
    const settings = {settings_schema: {has_key: key => key in defaults},
        get_default_value: key => ({deep_unpack: () => defaults[key]})};
    const dialogSource = source('setup/setupDialog.js');
    const fakeSource = source('tools/andromeda-test/setupDialog.js');
    const cardLayout = dialogSource.slice(dialogSource.indexOf('const SetupCardLayout'), dialogSource.indexOf('const WAVE_SPEED'));
    const CardLayout = new Function('GObject', 'Clutter', `${cardLayout}return SetupCardLayout;`)(
        {registerClass: (_metadata, klass) => klass}, {BinLayout: class {}});
    const layout = new CardLayout();
    const container = {get_theme_node: () => ({get_length: () => 480}), get_first_child: () => ({
        get_preferred_height: width => [64, width > 650 ? 360 : 560],
    })};
    assert(layout.vfunc_get_preferred_height(container, 720)[1] === 480 &&
        layout.vfunc_get_preferred_height(container, 600)[1] === 560, 'card starts at its minimum and grows with wrapped content');
    layout.heightLimit = 420;
    assert(layout.vfunc_get_preferred_height(container, 600).join() === '64,420',
        'work area limits the preferred height and leaves the body free to scroll');
    for (const [prefix, css, js] of [
        ['andromeda-setup', stylesheet, dialogSource],
        ['andromeda-test', source('tools/andromeda-test/stylesheet.css'), fakeSource],
    ]) {
        checkLabelLineHeights(prefix, css, js);
        const selector = `.${prefix}-dialog .${prefix}-row`;
        for (const [rule, floor] of [[selector, 40], [`${selector}.${prefix}-row-compact`, 24]]) {
            const style = css.split(`${rule} {`)[1]?.split('}')[0] ?? '';
            assert(style.includes(`-andromeda-row-min-height: ${floor}px;`) && !/^\s*min-height:/m.test(style),
                `${rule} must supply a ${floor}px floor and preserve the measured minimum height`);
        }
        const layoutSource = js.slice(js.indexOf('const SetupRowLayout ='), js.indexOf(prefix === 'andromeda-test' ? 'const WAVE_SPEED' : 'const SetupCardLayout'));
        const Layout = new Function('GObject', 'Clutter', `${layoutSource}\nreturn SetupRowLayout;`)(
            {registerClass: (_metadata, klass) => klass}, {BinLayout: class {
                vfunc_get_preferred_height(container, width) {
                    return container.child.get_preferred_height(width);
                }
            }});
        const layout = new Layout();
        for (const scale of [1, 2]) {
            for (const textScale of [1, 1.25, 1.5]) {
                const row = {
                    get_theme_node: () => ({get_length: property =>
                        property === '-andromeda-row-min-height' ? 40 * scale : 0}),
                    child: {get_preferred_height: width => {
                        const height = (width === 320 * scale ? 48 : 32) * scale * textScale;
                        return [height, height];
                    }},
                };
                const singleLine = Math.max(40, 32 * textScale) * scale;
                assert(layout.vfunc_get_preferred_height(row, 480 * scale).every(height => height === singleLine),
                    `${prefix} one-line subtitles keep at least the 40px content minimum before padding`);
                assert(layout.vfunc_get_preferred_height(row, 320 * scale).every(height => height === 48 * scale * textScale),
                    `${prefix} height requests fit the wrapped subtitle at the supplied width`);
            }
        }
    }
    const choicesSource = dialogSource.slice(dialogSource.indexOf('const CHOICE_KEYS ='), dialogSource.indexOf('function column('))
        .replaceAll('export function', 'function');
    const {defaultChoices, parseChoices, normalizeChoices, resumeSetupPage, currentChoices,
        choiceSettings, OPT_PAGES, LOOKS, SURFACES, VISIBILITIES} = new Function('hardRequirementsMet', `${choicesSource}
        return {defaultChoices, parseChoices, normalizeChoices, resumeSetupPage, currentChoices,
            choiceSettings, OPT_PAGES, LOOKS, SURFACES, VISIBILITIES};`)(hardRequirementsMet);
    for (const {icon} of Object.values(OPT_PAGES)) {
        if (icon.startsWith('andromeda-')) {
            const path = `icons/${icon}.svg`;
            assert(root.resolve_relative_path(path).query_file_type(Gio.FileQueryInfoFlags.NONE, null) === Gio.FileType.REGULAR,
                `setup option uses a bundled icon at ${path}`);
        }
    }
    const choices = defaultChoices();
    assert(JSON.stringify(choices) === JSON.stringify({glint: true, quickShare: true, quickShareVisibility: 'hidden',
        phone: true, webSuggestions: false, dictation: false, look: 'auto', wifiDirect: true, installChromium: true,
        phoneFiles: true, toteScripts: true}), 'first-run defaults apply to all choice pages');
    assert(Object.keys(OPT_PAGES).join() === 'glint,quickShare,phone,webSuggestions,dictation',
        'Dictation follows Web suggestions');
    assert(choiceSettings(choices)['rambler-enabled'] === false &&
        choiceSettings({...choices, dictation: true})['rambler-enabled'] === true,
    'Dictation writes its setting');
    assert(JSON.stringify(normalizeChoices('broken JSON')) === JSON.stringify(choices), 'invalid JSON uses defaults');
    const legacy = normalizeChoices('{"custom":true,"themed-icons":false,"loginScreen":false,"bootAnimation":false,' +
        '"magic-pointer-enabled":false,"quick-share-enabled":false,"drawer-web-suggestions":true,' +
        '"phone-files-enabled":false,"toteScripts":false}');
    assert(!legacy.glint && !legacy.quickShare && !legacy.wifiDirect && !legacy.installChromium &&
        legacy.phone && legacy.phoneFiles && legacy.webSuggestions && legacy.toteScripts &&
        !('custom' in legacy) && !('themed-icons' in legacy) && !('loginScreen' in legacy) && !('bootAnimation' in legacy),
    'old saves keep feature decisions, ignore obsolete options and derive the extra work');
    const legacySaved = parseChoices('{"quickShare":true,"quickShareVisibility":"everyone","phone":false,' +
        '"look":"dark","wifiDirect":false,"installChromium":false,"assistant":"claude"}');
    const saved = normalizeChoices(legacySaved);
    assert(saved.quickShareVisibility === 'everyone' && saved.look === 'dark' && !saved.phoneFiles &&
        !saved.wifiDirect && saved.installChromium, 'saved choices round trip and Chromium follows Glint');
    assert(!Object.hasOwn(saved, 'assistant') && !Object.hasOwn(choiceSettings(legacySaved), 'assistant'),
        'Saved Assistant choices are ignored on load and apply');
    assert(saved.dictation === false, 'a saved setup from before Dictation defaults to No thanks');
    const resumeChecks = {blocked: {}, dictationAvailable};
    assert(resumeSetupPage(legacySaved, resumeChecks) === 'dictation' &&
        resumeSetupPage({...legacySaved, dictation: 'false'}, resumeChecks) === 'dictation',
    'a Ready save without a boolean Dictation choice resumes on Dictation when supported');
    assert(resumeSetupPage(legacySaved, {...resumeChecks, dictationAvailable: dictationHidden}) === 'ready' &&
        [true, false].every(dictation => resumeSetupPage({...legacySaved, dictation}, resumeChecks) === 'ready'),
    'Ready resumes directly when Dictation is unavailable or already answered');
    assert(resumeSetupPage(legacySaved, {...resumeChecks, blocked: {packages: true}}) === 'check',
        'hard requirements take priority when resuming a Ready save');
    assert(normalizeChoices({look: ['dark'], quickShareVisibility: 'nobody', glint: 'yes'}).look === 'auto' &&
        normalizeChoices({quickShareVisibility: 'nobody'}).quickShareVisibility === 'hidden', 'invalid enums fall back');
    const current = currentChoices({get_boolean: key => ['drawer-web-suggestions', 'rambler-enabled'].includes(key),
        get_string: () => 'none'}, 'prefer-dark', '{}', 'everyone');
    assert(!current.glint && !current.quickShare && !current.phone && current.webSuggestions &&
        current.dictation && current.look === 'dark' && current.quickShareVisibility === 'everyone', 'rerun reads current settings and visibility');
    const fakeChoices = fakeSource.slice(fakeSource.indexOf('const LOOK ='), fakeSource.indexOf('function column('))
        .replaceAll('export function', 'function');
    const fakeMethods = fakeSource.slice(fakeSource.indexOf('    _rowVisible(key)'), fakeSource.indexOf('    _rows(rows')) +
        fakeSource.slice(fakeSource.indexOf('    _finishedPage()'), fakeSource.lastIndexOf('});'));
    const FakeDialog = new Function('GLib', 'label', 'column', `${fakeChoices}
        return class { _choices = defaultChoices(); ${fakeMethods} };`)(
        {find_program_in_path: () => false}, text => text, () => ({add_child: line => fakeLines.push(line)}));
    const fakeDialog = new FakeDialog();
    const fakeLines = [];
    Object.assign(fakeDialog, {_body: {add_child() {}}, _actions() {},
        _checks: {packagesAvailable: true, magicAvailable: true}});
    fakeDialog._finishedPage();
    const filesOff = 'Set phone-files-enabled to false';
    assert(fakeLines.includes('Set phone-enabled to false') &&
        !fakeLines.includes(filesOff) && !fakeLines.includes('Install sshfs'),
        'Test finished reports the explicit Phone Link opt-out and keeps the default files choice');
    fakeDialog._choices['phone-enabled'] = true;
    fakeLines.length = 0;
    fakeDialog._finishedPage();
    assert(!fakeLines.some(line => line.startsWith('Set phone-enabled')) && fakeLines.includes('Install sshfs'),
        'Test finished reports sshfs when phone files are enabled');
    fakeDialog._choices['phone-files-enabled'] = false;
    fakeDialog._choices['phone-enabled'] = false;
    fakeLines.length = 0;
    fakeDialog._finishedPage();
    assert(!fakeDialog._rowVisible('phone-files-enabled') &&
        fakeLines.includes(filesOff) && !fakeLines.includes('Install sshfs'),
        'Test finished reports the saved files opt-out after Phone Link hides the row');

    let browser = null;
    let programs = new Set();
    let nautilusPython = false;
    const methods = dialogSource.slice(dialogSource.indexOf('    _choiceAvailable(page)'), dialogSource.indexOf('    _showPage(')) +
        dialogSource.slice(dialogSource.indexOf('    _effectiveChoices()'), dialogSource.indexOf('    _readyPage()'));
    const PackageDialog = new Function('GLib', 'findInstalledChromium', 'hasNautilusPython', 'normalizeChoices', 'OPT_PAGES',
        'glintAssistant',
        `return class {${methods}}`)({find_program_in_path: command => programs.has(command)}, () => browser,
        () => nautilusPython, normalizeChoices, OPT_PAGES, glintAssistant);
    const packageDialog = new PackageDialog();
    let assistant = 'gemini';
    const assistantSettings = {get_boolean: () => true,
        get_string: key => key === 'magic-pointer-assistant' ? assistant : ''};
    Object.assign(packageDialog, {_choices: {...choices, dictation: true}, _settings: assistantSettings,
        _checks: {packagesAvailable: true, chromiumAvailable: true, flatpakChromiumAvailable: false, magicAvailable: true,
            firewall: inactiveFirewall,
            phone: {available: true}, loginAvailable: false, bootAvailable: false, dictationAvailable}});
    const expectPending = ids => assert(packageDialog._pendingPackages().join(',') === ids, `pending packages: ${ids}`);
    expectPending('tesseract,nautilus-python,sshfs,chromium');
    packageDialog._choices.installChromium = false;
    expectPending('tesseract,nautilus-python,sshfs,chromium');
    assert(packageDialog._wifiDirectStep() && packageDialog._needsPassword(), 'Quick Share implies Wi-Fi Direct when supported');
    packageDialog._wifiDirectReason = 'Unsupported Wi-Fi device';
    assert(!packageDialog._wifiDirectStep() && !packageDialog._effectiveChoices().wifiDirect, 'Wi-Fi Direct skips silently');
    packageDialog._wifiDirectReason = null;
    packageDialog._checks.packagesAvailable = false;
    expectPending('');
    packageDialog._checks.packagesAvailable = true;
    nautilusPython = true;
    packageDialog._choices.glint = false;
    expectPending('tesseract,sshfs');
    packageDialog._choices.phone = false;
    expectPending('tesseract');
    packageDialog._choices.glint = true;
    packageDialog._choices.phone = true;
    packageDialog._checks.magicAvailable = false;
    expectPending('tesseract,sshfs,chromium');
    assistant = 'local';
    expectPending('tesseract,sshfs');
    assistant = 'gemini';
    expectPending('tesseract,sshfs,chromium');
    packageDialog._checks.chromiumAvailable = false;
    packageDialog._checks.phone.available = false;
    packageDialog._checks.dictationAvailable = dictationHidden;
    expectPending('tesseract');
    assistant = 'local';
    assert(packageDialog._choiceAvailable('glint') && !packageDialog._effectiveChoices().installChromium,
        'A selected local model makes Glint available without installing Chromium');
    assistant = 'gemini';
    const inaccessible = packageDialog._effectiveChoices();
    assert(!inaccessible.glint && !inaccessible.phone && !inaccessible.phoneFiles && !inaccessible.quickShare &&
        !inaccessible.dictation,
        'locked choices are saved off');
    packageDialog._checks = {...packageDialog._checks, magicAvailable: true, chromiumAvailable: true,
        loginAvailable: true, bootAvailable: true, phone: {available: true}};
    browser = {name: 'Chromium'};
    programs = new Set(['tesseract', 'sshfs', 'nautilus']);
    expectPending('');
    assert(packageDialog._effectiveChoices().toteScripts && !packageDialog._effectiveChoices().installChromium &&
        packageDialog._loginScreen() && packageDialog._bootAnimation(),
    'Files integration is core, first run requests both admin steps, and an installed browser satisfies Glint');
    packageDialog._adminStatus = {installed: true, gdmConfigured: true, plymouth: {active: true}, wifiDirect: {granted: true}};
    assert(!packageDialog._loginScreen() && !packageDialog._bootAnimation() && !packageDialog._wifiDirectStep() &&
        !packageDialog._needsPassword(), 'rerun skips admin steps already completed');
    browser = null;
    packageDialog._adminStatus = null;
    Object.assign(packageDialog._checks, {magicAvailable: false, chromiumAvailable: false, flatpakChromiumAvailable: true,
        loginAvailable: false, bootAvailable: false, phone: {available: false}, packagesAvailable: false});
    assert(packageDialog._choiceAvailable('glint') && packageDialog._effectiveChoices().installChromium &&
        packageDialog._flatpakChromiumPending() && !packageDialog._pendingPackages().length && !packageDialog._needsPassword(),
    'Flatpak makes Glint available and schedules Chromium without a password');
    packageDialog._choices.glint = false;
    assert(!packageDialog._effectiveChoices().installChromium && !packageDialog._flatpakChromiumPending(),
        'turning off Glint skips the Flatpak step');
    packageDialog._choices.glint = true;

    const compatibility = new Function('Gio', 'GLib', source('lib/compatibility.js').replace(/^import .*;\n/gm, '')
        .replace(/^export /gm, '') +
        '\nreturn {findInstalledChromium, firewallStatus, runChecks, readSetupPower, gdmRunning, andromedaSoundPath, andromedaSoundThemeInstalled};');
    for (const [config, profile, path, system, active, keys, defaults] of [
        ['ENABLED=yes', '[Andromeda Phone Link]', true, '', true, 'phone'],
        ['enabled="YeS"\n', ' [Andromeda Swoop Share]\r\n', false, '/usr/sbin/ufw', true, 'share'],
        ["ENABLED=no\n# ENABLED=no\nEnabled = 'yes' # active", '[other]\n[Andromeda Phone Link]\n[Andromeda Swoop Share]',
            false, '/usr/bin/ufw', true, 'phone,share'],
        ['ENABLED=yes\nENABLED=no', '[Andromeda Phone Link]', true, '', false, 'phone'],
        ['ENABLED=yes\r\nENABLED=no\r\n', '[Andromeda Phone Link]\r\n', true, '', false, 'phone'],
        ['ENABLED=yes\nENABLED="yes\'', '[Andromeda Swoop Share] extra', true, '', false, ''],
        ['ENABLED=yes', null, false, '', false, ''],
        [null, '# [Andromeda Phone Link]', true, '', false, ''],
        ['ENABLED=yes', null, true, '', true, ''],
        ['ENABLED=yes', '[Andromeda Phone Link]', true, '', true, '', 'IPV6=yes'],
        ['ENABLED=yes', '[Andromeda Phone Link]\n# andromeda-allowed=ipv4', true, '', true, '', 'IPV6=yes'],
        ['ENABLED=yes', '[Andromeda Phone Link]\n# andromeda-allowed=ipv4,ipv6\n[Andromeda Swoop Share]\n# andromeda-allowed=ipv4',
            true, '', true, 'phone', 'IPV6=yes'],
        ['ENABLED=yes', '[Andromeda Phone Link]\n# andromeda-allowed=', true, '', true, '', 'IPV6=no'],
    ]) {
        const files = new Map([['/etc/ufw/ufw.conf', config], ['/etc/default/ufw', defaults],
            ['/etc/ufw/applications.d/andromeda', profile]]);
        const {firewallStatus} = compatibility(Gio, {
            FileTest: GLib.FileTest,
            file_get_contents(file) {
                const value = files.get(file);
                if (typeof value !== 'string')
                    throw new Error('File unavailable');
                return [true, new TextEncoder().encode(value)];
            },
            find_program_in_path: () => path ? '/bin/ufw' : null,
            file_test: (file, test) => {
                if (file === '/proc/sys/net/ipv6')
                    return test === GLib.FileTest.IS_DIR;
                return file === system || (test === GLib.FileTest.IS_REGULAR && typeof files.get(file) === 'string');
            },
        });
        const status = firewallStatus();
        assert(status.active === active && [...status.allowed].join() === keys, `ufw detection for ${config}, ${profile}`);
    }
    const firewallFiles = GLib.dir_make_tmp('andromeda-firewall-test-XXXXXX');
    const fifo = `${firewallFiles}/andromeda`;
    try {
        Gio.Subprocess.new(['mkfifo', fifo], Gio.SubprocessFlags.NONE).wait_check(null);
        const profile = '/etc/ufw/applications.d/andromeda';
        let readProfile = false;
        const {firewallStatus} = compatibility(Gio, {
            FileTest: GLib.FileTest,
            file_test: (file, test) => file === profile ? GLib.file_test(fifo, test) : file === '/etc/ufw/ufw.conf',
            find_program_in_path: () => '/usr/bin/ufw',
            file_get_contents(file) {
                if (file === profile)
                    readProfile = true;
                return [true, new TextEncoder().encode(file === profile ? '[Andromeda Phone Link]' : 'ENABLED=yes')];
            },
        });
        const status = firewallStatus();
        assert(status.active && status.allowed.size === 0 && !readProfile, 'A FIFO at the ufw profile path is never read');
    } finally {
        GLib.unlink(fifo);
        GLib.rmdir(firewallFiles);
    }
    let flatpakLauncher = '';
    let chromiumLauncher = GLib.find_program_in_path('gjs');
    const systemMarkers = new Set();
    const fakeGLib = new Proxy(GLib, {get(target, key) {
        return {find_program_in_path: command => !programs.has(command) ? null : command === 'chromium' ? chromiumLauncher : `/bin/${command}`,
            file_test: path => path.endsWith('.typelib') || path === flatpakLauncher || systemMarkers.has(path),
            get_user_data_dir: () => '/user', get_system_data_dirs: () => ['/system', '/other']}[key] ?? target[key];
    }});
    const previewChecks = new Function('GLib', 'Config', source('tools/andromeda-test/compatibility.js')
        .replace(/^import .*;\n/gm, '').replace('export function runChecks', 'return function runChecks'))(
        fakeGLib, {PACKAGE_VERSION: '51.0'});
    const preview = previewChecks(parsePretend('atomic'));
    assert(!preview.loginAvailable && !preview.bootAvailable && !preview.packagesAvailable &&
        preview.rows[1].subtitle.includes('Login screen, boot animation and package changes are off. Sounds still install per user.'),
    'the atomic preview describes the disabled system changes and available per-user sounds');
    programs = new Set(['apt-get']);
    const {runChecks: fixtureChecks, findInstalledChromium: fixtureBrowser} = compatibility(Gio, fakeGLib);
    assert(fixtureChecks({shellVersion: '51', checkGdm}).packagesAvailable,
        'a supported manager on a mutable system enables packages');
    systemMarkers.add('/usr/share/andromeda/packaged-rpm');
    assert(!fixtureChecks({shellVersion: '51', checkGdm}).layered, 'An ordinary Fedora RPM does not count as layered');
    systemMarkers.add('/run/ostree-booted');
    const layered = fixtureChecks({shellVersion: '51', checkGdm});
    assert(layered.layered && layered.loginAvailable && !layered.loginReason && !layered.bootAvailable &&
        !layered.packagesAvailable && layered.rows[1].subtitle === 'Works. Fedora 45 gets the most testing' && layered.rows[1].state === 'ok',
    'The layered RPM enables login setup and keeps boot and system packages off');
    systemMarkers.clear();
    programs.clear();
    assert(fixtureChecks({shellVersion: '51', checkGdm}).packagesReason === 'No supported package manager',
        'no manager explains package unavailability');
    const chromiumChecks = flags => fixtureChecks({shellVersion: '51', checkGdm, pretend: parsePretend(flags)});
    for (const [flags, commands, expected] of [
        ['atomic', ['flatpak', 'apt-get'], true], ['ubuntu', ['flatpak', 'apt-get'], true],
        ['other', ['flatpak'], true], ['other', ['flatpak', 'apt-get'], false],
        ['atomic', [], false], ['atomic', ['flatpak', 'chromium'], false],
    ]) {
        programs = new Set(commands);
        const checks = chromiumChecks(flags);
        assert(checks.flatpakChromiumAvailable === expected && (!expected ||
            (!checks.chromiumAvailable && checks.rows.some(row => row.title === 'Glint' && row.state === 'ok') &&
                checks.magicReason === 'Setup can install Chromium for it')),
        `Flatpak Chromium availability follows ${flags} with ${commands.join(', ')}`);
    }
    programs = new Set(['flatpak']);
    flatpakLauncher = '/var/lib/flatpak/exports/bin/com.google.Chrome';
    assert(fixtureBrowser()?.flatpak === 'com.google.Chrome' && !chromiumChecks('atomic').flatpakChromiumAvailable &&
        fixtureBrowser(parsePretend('no-chromium')) === null && chromiumChecks('atomic,no-chromium').flatpakChromiumAvailable,
    'an installed Flatpak browser prevents the offer unless no-chromium hides discovery');
    flatpakLauncher = '';
    print('Setup: Flatpak Chromium availability, no-chromium and password-free choice PASS');
    const temp = GLib.dir_make_tmp('andromeda-snap-chromium-test-XXXXXX');
    const snapLauncher = `${temp}/chromium`;
    try {
        GLib.file_set_contents(snapLauncher, '#!/bin/sh\nexec /usr/bin/snap run chromium "$@"\n');
        assert(GLib.chmod(snapLauncher, 0o700) === 0, 'must set the Snap test launcher mode');
        chromiumLauncher = snapLauncher;
        programs = new Set(['apt-get', 'chromium']);
        assert(fixtureBrowser() === null, 'a Snap launcher on PATH does not count as installed Chromium');
        for (const hasFlatpak of [false, true]) {
            if (hasFlatpak)
                programs.add('flatpak');
            const reason = hasFlatpak ? 'Setup can install Chromium for it'
                : 'Install Google Chrome or get Chromium from Flathub';
            const checks = chromiumChecks('ubuntu');
            const row = checks.rows.find(({title}) => title === 'Glint');
            assert(!checks.magicAvailable && !checks.chromiumAvailable && checks.flatpakChromiumAvailable === hasFlatpak &&
                checks.magicReason === reason && row.subtitle === reason && row.state === (hasFlatpak ? 'ok' : 'warn'),
            'Snap-only Ubuntu offers the Flatpak install, or points to Google Chrome and Flathub without Flatpak');
        }
    } finally {
        GLib.unlink(snapLauncher);
        GLib.rmdir(temp);
    }
    print('Setup: Ubuntu Snap Chromium is skipped and Glint offers Flatpak Chromium or suggests a browser PASS');
    programs = new Set(['python3', 'pkexec', 'dconf']);
    for (const [options, passes] of [
        [{checkGdm}, true],
        [{checkGdm: () => false}, false],
        [{checkGdm, pretend: parsePretend('no-gdm')}, false],
        [{checkGdm: () => { throw new Error('Greeter must skip the GDM check'); }, sessionMode: 'gdm'}, true],
        [{checkGdm: () => false, pretend: parsePretend('no-gdm'), sessionMode: 'gdm'}, true],
    ]) {
        const result = fixtureChecks({shellVersion: '51', sessionMode: 'user', ...options});
        const row = result.rows.find(({title}) => title === 'Login manager');
        assert(!result.blocked.gnome && !result.blocked.packages && result.blocked.displayManager === !passes &&
            hardRequirementsMet(result) === passes, 'GDM must independently gate the hard requirements');
        assert(row?.state === (passes ? 'ok' : 'error') && row.subtitle === (passes ? 'GDM' : "GDM isn't the login manager"),
            'the login manager row must reflect whether GDM passes');
    }
    for (const [version, passes] of [['49.0', true], ['3.4.0', false], ['3.5.90', false], ['3.5.91', true], [null, false]]) {
        let query;
        const gio = {DBus: {system: {call_sync(...args) {
            query = args;
            if (version === null)
                throw new Error('No owner');
            return new GLib.Variant('(v)', [new GLib.Variant('s', version)]);
        }}}, DBusCallFlags: Gio.DBusCallFlags};
        assert(compatibility(gio, GLib).gdmRunning() === passes, `GDM Version ${version} must ${passes ? 'pass' : 'fail'}`);
        const [name, path, iface, method, params, type, flags, timeout] = query;
        assert(name === 'org.gnome.DisplayManager' && path === '/org/gnome/DisplayManager/Manager' &&
            iface === 'org.freedesktop.DBus.Properties' && method === 'Get' &&
            params.deep_unpack().join(',') === 'org.gnome.DisplayManager.Manager,Version' && type.dup_string() === '(v)' &&
            flags === Gio.DBusCallFlags.NO_AUTO_START && timeout === 2000, 'the GDM query must check the running manager');
    }

    class CheckActor {
        children = [];
        layout_manager = {};
        constructor(params) { Object.assign(this, params); }
        add_accessible_state(state) { if (state === 1) this.checked = true; }
        remove_accessible_state(state) { if (state === 1) this.checked = false; }
        add_style_class_name() {}
        set_style(style) { this.style = style; }
        get_stage() { return null; }
        remove_style_class_name() {}
        add_child(child) { this.children.push(child); }
        get_children() { return this.children; }
        get_last_child() { return this.children.at(-1); }
        get_child() { return this.child; }
        set_child(child) { this.child = child; }
        connect(_signal, callback) { this.activate = callback; }
        grab_key_focus() { this.hasKeyFocus = true; }
        destroy() { this.destroyed = true; }
    }
    const labelsIn = actor => [actor.text, ...((actor.children ?? []).flatMap(labelsIn)),
        ...(actor.child ? labelsIn(actor.child) : [])].filter(Boolean);
    const pick = (start, end) => dialogSource.slice(dialogSource.indexOf(start), dialogSource.indexOf(end));
    const setupClutter = {ActorAlign: {START: 0, CENTER: 1, END: 2}, EventType: {KEY_PRESS: 1},
        KEY_Escape: 0xff1b, EVENT_STOP: true, EVENT_PROPAGATE: false};
    let routeChecks;
    const Pages = new Function('OPT_PAGES', 'LOOKS', 'SURFACES', 'VISIBILITIES',
        'hardRequirementsMet', 'column', 'label', 'St', 'defaultChoices', 'normalizeChoices',
        'Atk', 'Clutter', 'SetupRowLayout', 'Gio', 'ModalDialog', 'runChecks', 'Config', 'Main', 'SetupIllustration',
        'GLib', 'findInstalledChromium', 'hasNautilusPython', 'FIREWALL_FEATURES',
        'hasEnabledGSConnect', 'KDE_CONNECT_BUS_NAME', 'phoneConflict', 'glintAssistant', `
        ${pick('export const RELEASE_TAG', 'const CHOICE_KEYS =').replace('export ', '')}
        return class {
        ${pick('    _onKey(event)', '    close(timestamp)')}
        ${pick('    _choiceAvailable(page)', '    _showPage(')}
        ${pick('    _dots(step)', '    _button(')}
        ${pick('    _button(', '    _openAccessibility(')}
        ${pick('    _runChecks()', '    async _checkPhone(')}
        ${pick('    _replacesGSConnect()', '    _refreshChecks()')}
        ${pick('    _checkAgain()', '    _powerNote()')}
        ${pick('    _powerNote()', '    _radioGroup(')}
        ${pick('    _radioGroup(', '    _optPage(page)')}
        ${pick('    _optPage(page)', '    _lookPage()')}
        ${pick('    _effectiveChoices()', '    _readyPage()')}
        ${pick('    _readyPage()', '    _syncReady(')}
        ${pick('    _lookPage()', '    _previewLook(value)')}
        ${pick('    _previewLook(value)', '    _effectiveChoices(')}
        ${pick('    _donePage()', '    _failedPage()')}
    }`)(OPT_PAGES, LOOKS, SURFACES, VISIBILITIES, hardRequirementsMet, params => new CheckActor(params),
        (text, styleClass) => ({text, styleClass}), {Bin: CheckActor, Button: CheckActor, BoxLayout: CheckActor, Icon: CheckActor,
            Label: CheckActor, Widget: CheckActor}, defaultChoices, normalizeChoices,
        {StateType: {HORIZONTAL: 0, CHECKED: 1}, Role: {CHECK_BOX: 0, RADIO_BUTTON: 2}},
        setupClutter,
        class {}, {File: Gio.File, FileIcon: Gio.FileIcon,
            NetworkMonitor: {get_default: () => ({get_connectivity: () => 1})}, NetworkConnectivity: {FULL: 4}},
        {State: {CLOSING: 3}}, () => routeChecks, {PACKAGE_VERSION: '51'}, {sessionMode: {currentMode: 'user'}}, class {},
        fakeGLib, fixtureBrowser, () => nautilusPython, FIREWALL_FEATURES, hasEnabledGSConnect, KDE_CONNECT_BUS_NAME, phoneConflict,
        glintAssistant);
    const featurePages = Object.assign(new Pages(), {_body: new CheckActor(), dialogLayout: {}, _gate: {path: root.get_path()},
        _choices: defaultChoices(), _settings: assistantSettings, _animationsEnabled: () => false, _chromiumInstallable: () => false,
        _actions() {}, _radioGroup() {}});
    featurePages._welcomePage();
    const [welcomeText] = featurePages._body.children[0].children;
    const [icon, beta] = welcomeText.children[0].children;
    assert(icon.style_class === 'andromeda-setup-feature-icon' && icon.child.icon_name === 'computer-symbolic' &&
        beta.style_class === 'andromeda-setup-beta' && beta.text === 'Beta',
    'Welcome shows a Nightly pill beside its feature icon');
    featurePages._body = new CheckActor();
    featurePages._optPage('glint');
    const [glintText] = featurePages._body.children[0].children;
    const [glintIcon] = glintText.children;
    const glintFile = root.resolve_relative_path('icons/magic-pointer-symbolic.svg');
    assert(glintIcon.style_class === 'andromeda-setup-feature-icon' && glintIcon.child.gicon instanceof Gio.FileIcon &&
        glintIcon.child.gicon.get_file().equal(glintFile) && glintFile.query_exists(null) &&
        !labelsIn(featurePages._body).includes('Beta'), 'Glint keeps its bare icon and has no Beta pill');
    const flatpakPage = Object.assign(new Pages(), {_body: new CheckActor(), _checks: packageDialog._checks,
        _choices: defaultChoices(), _settings: assistantSettings, _dotPages: ['welcome', 'glint', 'look'], _gate: featurePages._gate,
        dialogLayout: {}, _animationsEnabled: () => false, _actions() {}, _syncReady() {}});
    flatpakPage._optPage('glint');
    const glintLabels = labelsIn(flatpakPage._body);
    assert(glintLabels.some(line => line.endsWith('Setup installs Chromium if you need it.')) &&
        !glintLabels.includes('Install Chromium for Glint'), 'Glint explains the automatic Chromium install');
    for (const glint of [true, false]) {
        flatpakPage._choices.glint = glint;
        flatpakPage._body = new CheckActor();
        flatpakPage._readyPage();
        const summary = labelsIn(flatpakPage._body);
        assert(summary.includes('Glint') && !summary.includes('Chromium browser for Glint') &&
            !summary.some(line => line.includes('password')),
        'Ready lists Glint and never asks for a password for Chromium alone');
    }
    featurePages._body = new CheckActor();
    featurePages._optPage('quickShare');
    const [shareText] = featurePages._body.children[0].children;
    const [shareIcon] = shareText.children;
    assert(shareIcon.child.icon_name === 'send-to-symbolic' && !shareIcon.child.gicon,
        'Swoop Share uses the themed send-to icon');
    featurePages._body = new CheckActor();
    featurePages._optPage('dictation');
    const [dictationText] = featurePages._body.children[0].children;
    const [mic, experimental] = dictationText.children[0].children;
    assert(mic.child.gicon instanceof Gio.FileIcon &&
        mic.child.gicon.get_file().equal(root.resolve_relative_path('icons/andromeda-microphone-symbolic.svg')) &&
        experimental.style_class === 'andromeda-setup-beta' && experimental.text === 'Beta',
    'Dictation shows the Beta pill beside the bundled microphone icon');

    const pages = new Pages();
    const openPages = () => {
        routeChecks = pages._checks;
        pages._runChecks();
    };
    Object.assign(pages, {_settings: assistantSettings,
        _checks: {blocked: {}, rows: [], magicAvailable: true, phone: {available: true}, dictationAvailable,
            firewall: inactiveFirewall},
        _replacesGSConnect: () => false, _phoneSubtitle: () => null, _showPage(page) { this._page = page; },
        _actions(back, primary, secondary, enabled) { this.actions = {back, primary, secondary, enabled}; }});
    openPages();
    assert(pages._dotPages.join() === 'welcome,glint,quickShare,phone,webSuggestions,dictation,look' &&
        pages._flow().at(-1) === 'ready', 'Dictation follows Web suggestions and precedes Look');
    pages._page = resumeSetupPage(legacySaved, pages._checks);
    pages._goNext();
    assert(pages._page === 'look', 'a setup resumed on Dictation advances to Look');
    pages._goNext();
    assert(pages._page === 'ready', 'Look advances to Ready after a Dictation resume');
    pages._checks.dictationAvailable = dictationHidden;
    openPages();
    assert(pages._dotPages.join() === 'welcome,glint,quickShare,phone,webSuggestions,look', 'no-dictation hides its dot');
    pages._page = 'welcome';
    await pages._start();
    assert(pages._page === 'glint', 'an all-green check is skipped');
    pages._checks.magicAvailable = pages._checks.phone.available = false;
    pages._batteryLevel = 45;
    pages._page = 'welcome';
    openPages();
    await pages._start();
    assert(pages._page === 'check' && pages._dotPages.join() === 'welcome,webSuggestions,look' &&
        pages._flow().join() === 'welcome,check,webSuggestions,look,ready', 'caution shows Check and locked pages have no dots');
    pages._goNext();
    assert(pages._page === 'webSuggestions', 'next skips unavailable choices');
    pages._goBack();
    assert(pages._page === 'check', 'back skips unavailable choices');
    for (const [flags, note] of [
        ['', null],
        ['no-gdm', "Setup can't continue unless GDM is the login manager."],
        ['requirements', "Setup can't continue unless GNOME 51 or later is running and the missing packages are installed."],
        ['requirements,no-gdm', "Setup can't continue unless GNOME 51 or later is running, the missing packages are installed and GDM is the login manager."],
    ]) {
        pages._checks = fixtureChecks({shellVersion: '51', checkGdm, pretend: parsePretend(flags)});
        pages._body = new CheckActor();
        pages._resuming = true;
        pages._checkPage();
        const badNote = pages._body.children.find(({styleClass}) => styleClass?.includes('andromeda-setup-note-bad'));
        assert((badNote?.text ?? null) === note && pages.actions.primary[0] === (note ? 'Next' : 'Continue anyway') &&
            pages.actions.enabled === !note && pages.actions.secondary[0] === 'Check again' &&
            labelsIn(pages._body).includes('Running on battery, 45%'),
        'Check explains blockers, shows a power caution and disables forward only for hard failures');
        if (!note) {
            pages.actions.primary[1]();
            assert(pages._page === 'ready', 'a blocked ready resume returns directly to Ready when unblocked');
        }
    }
    Object.assign(pages, {_choices: {...choices, quickShareVisibility: 'everyone'}, _syncReady() {},
        _pendingPackages: () => ['tesseract', 'chromium'], _needsPassword: () => true, _wifiDirectStep: () => true,
        _body: new CheckActor(),
        _checks: {magicAvailable: true, phone: {available: true}, packagesAvailable: true, firewall: inactiveFirewall,
            loginAvailable: false, loginReason: 'Not available on atomic systems',
            bootAvailable: false, bootReason: 'Needs plymouth'}});
    openPages();
    pages._readyPage();
    const ready = labelsIn(pages._body);
    for (const text of ['Andromeda desktop', 'Lock screen', 'Sounds and cursors', 'On · Everyone', 'Phone Link',
        'Web suggestions', 'Off', 'Auto · Frosted glass', 'Not available on this computer: Login screen (Not available on atomic systems), Boot animation (Needs plymouth).',
        "You'll enter your password once to set up Andromeda and grant Swoop Share Wi-Fi Direct access. Setup does not restart your computer.",
        'Connect to the internet to install tesseract, chromium.', 'Running on battery, 45%. Plug in your computer. Setup takes about a minute.'])
        assert(ready.includes(text), `Ready includes ${text}`);
    const choiceRows = pages._body.children[1].children[1].children;
    choiceRows.find(row => row.accessible_name === 'Swoop Share. On · Everyone').activate();
    assert(pages._page === 'quickShare', 'a Ready choice links to its page');
    pages._wifiDirectStep = () => false;
    pages._refreshChecks = () => {};
    for (const available of [false, true]) {
        routeChecks = {...pages._checks, phone: {available, reason: 'Connect daemon is missing'}};
        const before = pages._dotPages;
        pages._checkAgain();
        assert(pages._page === 'check' && pages._dotPages !== before &&
            pages._dots(1).accessible_name === `Step 2 of ${available ? 6 : 4}` &&
            pages._flow().includes('quickShare') === available && pages._flow().includes('phone') === available,
        'Check again rebuilds the route and progress dots when the Connect daemon changes');
        pages._body = new CheckActor();
        pages._readyPage();
        const refreshed = labelsIn(pages._body);
        assert(refreshed.includes('Swoop Share') === available && refreshed.includes('Phone Link') === available,
            'Ready rows follow the refreshed choice route');
        assert(!refreshed.some(label => label.includes('grant Swoop Share Wi-Fi Direct access')),
            'Ready announces the grant only when setup will request it');
    }
    const firewallCheck = Object.assign(new Pages(), {_replacesGSConnect: () => false, _phoneSubtitle: () => null,
        _checks: {blocked: {}, rows: [{title: 'Phone Link', state: 'ok', subtitle: 'Ready to connect a phone'}]}});
    for (const [active, allowed, text] of [[false, [], 'Ready to connect a phone'],
        [true, ['phone'], 'Ready to connect a phone'], [true, ['share'], 'Your firewall may block phones. Setup can allow them']]) {
        firewallCheck._checks.firewall = {active, allowed: new Set(allowed)};
        const [row] = firewallCheck._checkRows();
        assert(row.subtitle === text && row.state === (text.startsWith('Your firewall') ? 'warn' : 'ok'),
            'Check warns about ufw when Phone Link is available and blocked');
    }
    firewallCheck._phoneSubtitle = () => 'GSConnect is running. Turn it off to use Phone Link';
    assert(firewallCheck._checkRows()[0].subtitle === firewallCheck._phoneSubtitle(), 'KDE Connect conflicts take precedence');

    const replacesGSConnectNote = 'Setup turns off GSConnect. Phone Link replaces it';
    const gsConnectWarning = 'GSConnect is running. Turn it off to use Phone Link';
    const kdeConnectWarning = 'KDE Connect is running. Turn it off to use Phone Link';
    for (const {enabled = [], gsConnect = false, kdeConnect = false, guard = true, developerMode = false,
        state = 'warn', note} of [
        {enabled: [GSCONNECT_UUIDS[1]], note: replacesGSConnectNote, state: 'ok'},
        {enabled: [GSCONNECT_UUIDS[0]], gsConnect: true, note: replacesGSConnectNote, state: 'ok'},
        {gsConnect: true, note: gsConnectWarning},
        {kdeConnect: true, note: kdeConnectWarning},
        {enabled: [GSCONNECT_UUIDS[1]], kdeConnect: true, note: gsConnectWarning},
        {enabled: [GSCONNECT_UUIDS[1]], guard: false, note: gsConnectWarning},
        {enabled: [GSCONNECT_UUIDS[1]], developerMode: true, note: gsConnectWarning},
    ]) {
        const view = Object.assign(new Pages(), featurePages, {_body: new CheckActor(),
            _phoneOwners: {[GSCONNECT_BUS_NAME]: gsConnect, [KDE_CONNECT_BUS_NAME]: kdeConnect},
            _shellSettings: {get_strv: () => enabled}, _settings: {get_boolean: key => ({
                'extension-guard-enabled': guard, 'extension-guard-developer-mode': developerMode,
            })[key]},
            _checks: {...firewallCheck._checks, firewall: {active: false, allowed: new Set()}}});
        const [row] = view._checkRows();
        assert(view._phoneSubtitle() === note && row.state === state && row.subtitle === note,
            `Check reports the phone conflict with state ${state} and subtitle ${note}`);
        if (note === replacesGSConnectNote) {
            view._checks.firewall = {active: true, allowed: new Set()};
            const [blocked] = view._checkRows();
            assert(blocked.state === 'warn' && blocked.subtitle === 'Your firewall may block phones. Setup can allow them',
                'A firewall that blocks phones still warns while setup replaces GSConnect');
        }
        view._optPage('phone');
        assert(labelsIn(view._body).includes(note), 'The Phone Link choice shows the same note');
    }

    const firewallReady = (phone, quickShare, {active = true, allowed = [], atomic = false} = {}) => {
        const view = Object.assign(new Pages(), {_body: new CheckActor(), _dotPages: ['welcome', 'phone', 'quickShare', 'look'],
            _choices: normalizeChoices({phone, quickShare, firewall: true, firewallAllowed: true}), _firewallAllowed: '',
            _settings: assistantSettings, _pendingPackages: () => [], _wifiDirectStep: () => false,
            _checks: {atomic, firewall: {active, allowed: new Set(allowed)}, phone: {available: true}},
            _syncReady(row) { this.focus = row; }});
        view._readyPage();
        return view;
    };
    for (const [phone, share, options, keys, names] of [
        [true, true, {}, 'phone,share', 'Phone Link and Swoop Share'],
        [true, false, {}, 'phone', 'Phone Link'],
        [false, true, {}, 'share', 'Swoop Share'],
        [true, true, {allowed: ['share']}, 'phone', 'Phone Link'],
        [true, true, {allowed: ['phone']}, 'share', 'Swoop Share'],
        [true, true, {allowed: ['phone', 'share']}, '', ''],
        [true, true, {active: false}, '', ''],
        [true, true, {atomic: true}, '', ''],
        [false, false, {}, '', ''],
    ]) {
        const view = firewallReady(phone, share, options);
        const rows = view._body.children[1].children[1].children;
        const row = rows.at(-1);
        const note = `Your firewall may block other devices. Allowing opens it for ${names} on every network, including public Wi-Fi.`;
        assert(!view._needsPassword() && !view._firewallStep().length, 'Firewall always starts blocked');
        if (!keys) {
            assert(!labelsIn(view._body).includes('Firewall'), 'Ready omits the row when no selected feature needs ufw');
            continue;
        }
        assert(row.accessible_name === 'Firewall. May block other devices · Tap to allow' && !row.checked &&
            labelsIn(view._body).includes(note), 'Ready ends YOUR CHOICES with Firewall and explains the scope while blocked');
        row.activate();
        const allowedLabels = labelsIn(view._body);
        assert(rows.at(-1) === row && view.focus === row && row.checked && row.accessible_name === `Firewall. Allow ${names}` &&
            view._firewallStep().join() === keys && view._needsPassword() &&
            allowedLabels.indexOf(note) < allowedLabels.indexOf("You'll enter your password once to open the firewall. Setup does not restart your computer."),
        'Pressing Firewall updates the same focused row, requests just those rules and adds the password note');
        assert(!Object.hasOwn(view._effectiveChoices(), 'firewallAllowed') &&
            !firewallReady(phone, share, options)._firewallStep().length, 'Restarting setup never restores firewall consent');
        row.activate();
        assert(!row.checked && !view._needsPassword() && view.focus === row, 'Pressing Firewall again blocks it and keeps focus');
    }
    const expanded = firewallReady(true, false);
    expanded._body.children[1].children[1].children.at(-1).activate();
    assert(expanded._firewallStep().join() === 'phone', 'Phone Link alone is allowed');
    expanded._choices.quickShare = true;
    expanded._body = new CheckActor();
    expanded._readyPage();
    assert(!expanded._firewallStep().length && !expanded._body.children[1].children[1].children.at(-1).checked,
        'Turning on Swoop Share after allowing Phone Link asks again');
    print('Setup: ufw detection, Check and opt-in Ready row PASS');

    const writes = [];
    let savedLook = JSON.stringify({look: 'dark', phone: false});
    Object.assign(pages, {_originalScheme: 'prefer-dark',
        _settings: {get_string: () => savedLook, set_string(key, value) {
            if (key === 'setup-choices')
                savedLook = value;
            else
                writes.push([key, value]);
        }}, _desktopSettings: {set_string: (...args) => writes.push(args)}});
    for (const look of ['light', 'dark', 'auto']) {
        pages._previewLook(look);
        const reopened = normalizeChoices(savedLook);
        assert(reopened.look === look && !reopened.phone, 'reopening setup shows the live Look and preserves saved choices');
    }
    assert(writes.flat().join() === 'dark-theme-schedule,none,color-scheme,prefer-light,dark-theme-schedule,none,color-scheme,prefer-dark,' +
        'dark-theme-schedule,sunset,color-scheme,prefer-dark' && pages._choices.look === 'auto', 'Look previews all three choices immediately');
    let frosted = true;
    const lookPage = Object.assign(new Pages(), {_body: new CheckActor(), _choices: defaultChoices(), _actions() {},
        _surfacePreviews: new Map(), _card: {has_style_class_name: () => true}, _gate: {path: root.get_path()},
        _settings: {get_boolean: key => key === 'frosted-glass-enabled' && frosted,
            set_boolean(key, value) {
                assert(key === 'frosted-glass-enabled', 'the surface tiles write only their own key');
                frosted = value;
            }}});
    lookPage._lookPage();
    const [surfaceTitle, surfaceTiles] = lookPage._body.children.at(-1).children;
    const [solidTile, glassTile] = surfaceTiles.children;
    assert(surfaceTitle.text === 'Menus and panels' && solidTile.accessible_name === 'Solid' &&
        glassTile.accessible_name === 'Frosted glass' && surfaceTiles.layout_manager.homogeneous &&
        glassTile.checked && !solidTile.checked, 'Look shows the current surface from the setting');
    for (const [tile, id] of [[solidTile, 'solid'], [glassTile, 'glass']]) {
        const [, uri] = tile.child.children[0].style.match(/^background-image: url\("(file:.*)"\);$/);
        assert(uri.endsWith(`/data/previews/setup-dark-${id}.jpg`) && Gio.File.new_for_uri(uri).query_exists(null),
            'surface pictures follow the dark card by absolute path');
    }
    solidTile.activate();
    assert(!frosted && solidTile.checked && !glassTile.checked, 'picking Solid turns Frosted glass off at once');
    glassTile.activate();
    assert(frosted && glassTile.checked, 'picking Frosted glass turns it on at once');
    const Accessibility = new Function('St', 'Clutter', 'Atk', 'PopupMenu', 'column', 'label', 'easeActor', `return class {
        ${pick('    _openAccessibility(button)', '    _runChecks()')}
    }`)({Widget: CheckActor}, {ActorAlign: {END: 1}, OffscreenRedirect: {AUTOMATIC_FOR_OPACITY: 1}},
        {StateType: {HORIZONTAL: 0}, Role: {CHECK_BOX: 1, PANEL: 2}},
        {Switch: class extends CheckActor { constructor(state) { super({state}); } }},
        params => new CheckActor(params), text => ({text}), () => { throw new Error('Reduce motion should not slide'); });
    const a11y = new Accessibility();
    let textScale = 1.5;
    let animations = false;
    let bold = false;
    const welcomeButton = new CheckActor();
    Object.assign(a11y, {_stack: new CheckActor(), _animationsEnabled: () => animations,
        _button: (text, activate) => ({text, activate}), _focus(actor) { this.focus = actor; },
        _row(group, _count, _index, title) {
            const row = new CheckActor({title, child: new CheckActor()});
            group.add_child(row);
            return row;
        },
        _scroll: group => group, _setChecked(row, checked) { row.checked = checked; },
        _settings: {get_boolean: () => bold, set_boolean: (_key, value) => { bold = value; }},
        _desktopSettings: {get_double: () => textScale, set_double: (_key, value) => { textScale = value; },
            reset: () => { textScale = 1; }, get_boolean: () => animations,
            set_boolean: (_key, value) => { animations = value; }}});
    a11y._openAccessibility(welcomeButton);
    const [largeText, boldText, reduceMotion] = a11y._sheet.children[1].children;
    assert(largeText.checked && !boldText.checked && reduceMotion.checked, 'switches reflect existing access preferences');
    largeText.activate();
    assert(textScale === 1 && !largeText.checked, 'turning off a custom text scale resets the desktop key');
    largeText.activate();
    boldText.activate();
    reduceMotion.activate();
    a11y.focus.activate();
    assert(!a11y._sheet && a11y.focus === welcomeButton && textScale === 1.25 && bold && animations,
        'settings apply immediately and closing the sheet restores Welcome focus');
    for (const [present, onBattery, expected] of [[true, true, 72], [true, false, null], [false, true, null]]) {
        const GioDouble = {DBusCallFlags: Gio.DBusCallFlags, DBus: {system: {
            call(_name, path, _iface, method, _params, _type, _flags, _timeout, _cancellable, callback) {
                assert(method !== 'GetAll' || path.endsWith('/devices/DisplayDevice'), 'power checks use the UPower display device');
                const value = method === 'Get' ? new GLib.Variant('(v)', [new GLib.Variant('b', onBattery)])
                    : new GLib.Variant('(a{sv})', [{IsPresent: new GLib.Variant('b', present), Percentage: new GLib.Variant('d', 71.76)}]);
                callback({call_finish: () => value}, null);
            },
        }}};
        assert(await compatibility(GioDouble, GLib).readSetupPower(new Gio.Cancellable()) === expected,
            'only a present discharging battery adds a rounded power warning');
    }
    print('Setup: Rev 8 defaults, flow and skips, Check, Ready, Look and rerun choices PASS');
    for (const selected of ['/user', '/system', null]) {
        const glib = new Proxy(fakeGLib, {get(target, key) {
            return key === 'file_test' ? path => selected && path.startsWith(selected) : target[key];
        }});
        assert(compatibility(Gio, glib).andromedaSoundPath() === (selected ? `${selected}/sounds/andromeda-os/stereo/desktop-logout.oga` : null),
            'Andromeda OS lookup searches user data before system data and handles missing themes');
    }
    const original = {'charging-sound-theme-original': 'freedesktop'};
    for (const [theme, userValue, base, selected] of [
        ['oxygen', null, '', true], ['freedesktop', {}, '', true], ['', {}, '', true],
        ['andromeda', {}, 'freedesktop', true], ['tonal', {}, 'freedesktop', true],
        ['ocean', {}, '', true], ['andromeda', {}, 'ocean', true],
        ['andromeda', {}, 'oxygen', false], ['oxygen', {}, '', false], ['andromeda-os', {}, '', false],
    ]) {
        original['charging-sound-theme-original'] = base;
        let written = null;
        selectSoundTheme({get_string: key => original[key]}, {get_string: () => theme, get_user_value: () => userValue,
            set_string(_key, value) { written = value; return true; }});
        assert((written === 'andromeda-os') === selected, `Andromeda OS selection with theme ${theme}, original ${base}`);
    }
    const soundData = GLib.dir_make_tmp('andromeda-sound-theme-test-XXXXXX');
    const userDataDir = GLib.get_user_data_dir;
    const systemDataDirs = GLib.get_system_data_dirs;
    try {
        let data = `${soundData}/user`;
        const systemData = [`${soundData}/system`];
        GLib.get_user_data_dir = () => data;
        GLib.get_system_data_dirs = () => systemData;
        const systemTheme = `${systemData[0]}/sounds/andromeda-os`;
        const offPathIndex = '/usr/local/share/sounds/andromeda-os/index.theme';
        const glib = new Proxy(GLib, {get(target, key) {
            return {get_user_data_dir: () => data, get_system_data_dirs: () => systemData,
                file_test: (path, flags) => path === offPathIndex || GLib.file_test(path, flags)}[key] ?? target[key];
        }});
        const installed = compatibility(Gio, glib).andromedaSoundThemeInstalled;
        let selected;
        const soundSource = source('setup/soundTheme.js');
        let sync = (path, options) => syncBundledSoundTheme(path, {data, systemData, ...options});
        const setupSound = new AsyncFunction('Gio', 'GLib', 'syncBundledSoundTheme', 'andromedaSoundThemeInstalled',
            'selectSoundTheme', soundSource.slice(soundSource.indexOf('export async function setupSoundTheme'))
                .replace('export async function', 'return async function'));
        const soundSetup = await setupSound(
            {Settings: class {
                get_string() { return 'freedesktop'; }
                get_user_value() { return null; }
                set_string(_key, value) { selected = value; return true; }
            }}, glib, path => sync(path), installed, selectSoundTheme);
        const runSoundSetup = async cancellable => {
            selected = null;
            await soundSetup(root.get_path(), {}, cancellable);
            return selected;
        };
        const file = path => Gio.File.new_for_path(path);
        const theme = file(`${data}/sounds/andromeda-os`);
        const outside = file(`${soundData}/outside`);
        outside.make_directory(null);
        const keep = outside.get_child('keep');
        const write = (file, value) => file.replace_contents(value, null, false, Gio.FileCreateFlags.NONE, null);
        write(keep, 'outside data');
        const list = directory => {
            const files = directory.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
            try {
                const names = [];
                let entry;
                while ((entry = files.next_file(null)))
                    names.push(entry.get_name());
                return names.sort();
            } finally {
                files.close(null);
            }
        };
        const bundle = root.get_child('sounds/andromeda-os');
        const cachedLogout = () => themeSoundPath('desktop-logout', 'andromeda-os', {fallback: false});
        const stereo = list(bundle.get_child('stereo')).filter(name => /^[\w-]+\.(oga|disabled)$/.test(name));
        const names = ['.andromeda-managed', 'index.theme', 'index.theme.license', 'stereo'];
        const sounds = stereo.map(name => `stereo/${name}`);
        const assertMirror = () => {
            assert(list(theme).join() === names.join() && list(theme.get_child('stereo')).join() === stereo.join(),
                'the user copy contains exactly the bundled names and the ownership marker');
            for (const name of ['index.theme', 'index.theme.license', ...sounds])
                assert(theme.get_child(name).load_bytes(null)[0].equal(bundle.get_child(name).load_bytes(null)[0]),
                    `copy preserves ${name} byte for byte`);
        };
        const snapshot = () => ['', ...names, ...sounds].map(name => {
            const child = name ? theme.get_child(name) : theme;
            const info = child.query_info('unix::inode,time::modified,time::modified-usec', 0, null);
            return [info.get_attribute_as_string('unix::inode'), info.get_attribute_as_string('time::modified'),
                info.get_attribute_as_string('time::modified-usec'), name && name !== 'stereo' ? child.load_bytes(null)[0] : null];
        });
        const assertUnchanged = (before, message) => assert(snapshot().every(([inode, modified, usec, bytes], i) => {
            const [oldInode, oldModified, oldUsec, oldBytes] = before[i];
            return inode === oldInode && modified === oldModified && usec === oldUsec && (!bytes || bytes.equal(oldBytes));
        }), message);
        const rejects = async (action, pattern) => {
            try {
                await action();
            } catch (error) {
                return pattern.test(error.message);
            }
            return false;
        };

        await sync(root.get_path(), {create: false});
        assert(!theme.get_parent().query_exists(null), 'startup sync creates neither a user theme nor its parent');
        GLib.mkdir_with_parents(systemTheme, 0o755);
        const index = file(`${systemTheme}/index.theme`);
        const marker = file(`${systemTheme}/.andromeda-managed`);
        write(index, '[Sound Theme]\nDirectories=stereo\n');
        const systemLogout = file(`${systemTheme}/stereo/desktop-logout.oga`);
        systemLogout.get_parent().make_directory(null);
        write(systemLogout, 'package sound');
        assert(await runSoundSetup() === 'andromeda-os' && !theme.query_exists(null),
            'a package copy on the session search path skips the user copy and can be selected');
        const realSync = sync;
        let finishSync;
        sync = () => new Promise(resolve => { finishSync = resolve; });
        const cancelSoundSetup = new Gio.Cancellable();
        const pendingSoundSetup = runSoundSetup(cancelSoundSetup);
        cancelSoundSetup.cancel();
        finishSync();
        assert(await pendingSoundSetup === null, 'cancelling while the sound copy is syncing keeps the current theme');
        sync = realSync;
        file(data).make_directory(null);
        const logout = theme.get_child('stereo/desktop-logout.oga');
        for (const marked of [true, false]) {
            theme.get_parent().make_directory(null);
            theme.make_directory(null);
            write(theme.get_child('index.theme'), '[Sound Theme]\nDirectories=stereo\n');
            logout.get_parent().make_directory(null);
            write(logout, 'old user sound');
            if (marked)
                write(theme.get_child('.andromeda-managed'), 'old marker');
            clearSoundThemeCache();
            assert(cachedLogout() === logout.get_path(), 'the old user sound is cached ahead of the packaged copy');
            await sync(root.get_path(), {create: false});
            assert(!theme.query_exists(null) && !list(theme.get_parent()).length, 'the packaged theme replaces any user copy');
            assert(cachedLogout() === systemLogout.get_path(), 'removing the user copy invalidates its cached sound path');
            theme.get_parent().delete(null);
        }
        theme.get_parent().make_directory(null);
        theme.make_symbolic_link(outside.get_path(), null);
        await sync(root.get_path());
        assert(!theme.query_exists(null) && !list(theme.get_parent()).length && keep.query_exists(null),
            'the packaged copy removes the user link and preserves its target');

        for (const [linked, destination] of [
            [`${soundData}/linked-data`, data],
            [`${soundData}/other-user/sounds`, outside.get_path()],
        ]) {
            GLib.mkdir_with_parents(file(linked).get_parent().get_path(), 0o755);
            file(linked).make_symbolic_link(destination, null);
            const linkedData = linked.endsWith('/sounds') ? file(linked).get_parent().get_path() : linked;
            const before = list(file(destination)).join();
            assert(await rejects(() => syncBundledSoundTheme(root.get_path(), {data: linkedData, systemData}), /symlink/) &&
                list(file(destination)).join() === before && keep.query_exists(null), 'sync refuses a linked parent');
        }

        write(marker, 'helper copy');
        assert(await runSoundSetup() === 'andromeda-os', 'a helper copy on the search path still installs and selects the user theme');
        index.delete(null);
        assert(!installed() && await runSoundSetup() === 'andromeda-os',
            'removing the helper copy leaves the per-user selection usable');
        assertMirror();

        const event = logout;
        const changeByte = () => {
            const [, contents] = event.load_contents(null);
            contents[0] ^= 1;
            write(event, contents);
        };
        const userStereo = theme.get_child('stereo');
        const linkedStereo = theme.get_child('old-stereo');
        for (const damage of [
            changeByte,
            () => write(userStereo.get_child('old-event.disabled'), ''),
            () => event.delete(null),
            () => write(theme.get_child('extra'), 'old file'),
            () => {
                userStereo.move(linkedStereo, Gio.FileCopyFlags.NO_FALLBACK_FOR_MOVE, null, null);
                userStereo.make_symbolic_link(outside.get_path(), null);
            },
        ]) {
            damage();
            await sync(root.get_path(), {create: false});
            assertMirror();
            assert(keep.query_exists(null) && list(theme.get_parent()).join() === 'andromeda-os',
                'refreshing a stale copy preserves link targets and leaves no backup');
        }
        write(theme.get_child('.andromeda-managed'), 'existing marker');
        const current = snapshot();
        await sync(root.get_path(), {create: false});
        assertUnchanged(current, 'a current copy retains all file inodes, mtimes and bytes');
        clearSoundThemeCache();
        write(userStereo.get_child('desktop-logout.disabled'), '');
        assert(cachedLogout() === DISABLED, 'a stale mute marker is cached');
        await sync(root.get_path(), {create: false});
        assert(cachedLogout() === event.get_path(), 'replacing a stale theme invalidates its cached mute marker');

        changeByte();
        const stale = snapshot();
        const copy = Gio.File.prototype.copy;
        try {
            Gio.File.prototype.copy = function (destination, ...args) {
                if (this.equal(bundle.get_child('index.theme.license'))) {
                    assert(destination.get_parent().get_child('index.theme').query_exists(null),
                        'the injected failure follows the first successful stage copy');
                    throw new Error('Injected sound copy failure');
                }
                return copy.call(this, destination, ...args);
            };
            assert(await rejects(() => sync(root.get_path()), /Injected sound copy failure/), 'sound copy errors surface');
        } finally {
            Gio.File.prototype.copy = copy;
        }
        assertUnchanged(stale, 'a failed copy leaves the old theme byte for byte');
        assert(list(theme.get_parent()).join() === 'andromeda-os', 'a failed copy leaves no staging directory');
        const move = Gio.File.prototype.move;
        try {
            Gio.File.prototype.move = function (destination, ...args) {
                if (destination.equal(theme) && !this.get_basename().startsWith('.andromeda-os-old-'))
                    throw new Error('Injected sound move failure');
                return move.call(this, destination, ...args);
            };
            assert(await rejects(() => sync(root.get_path()), /Injected sound move failure/), 'sound move errors surface');
        } finally {
            Gio.File.prototype.move = move;
        }
        assertUnchanged(stale, 'a failed final move restores the old theme');
        assert(list(theme.get_parent()).join() === 'andromeda-os', 'a failed final move leaves no stage or backup');

        data = `${soundData}/linked-theme`;
        GLib.mkdir_with_parents(`${data}/sounds`, 0o755);
        const linked = file(`${data}/sounds/andromeda-os`);
        linked.make_symbolic_link(outside.get_path(), null);
        await sync(root.get_path(), {create: false});
        assert(linked.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) === Gio.FileType.DIRECTORY &&
            keep.query_exists(null), 'refresh replaces a target link without touching its destination');

        data = `${soundData}/off-path`;
        assert(await runSoundSetup() === 'andromeda-os' &&
            GLib.file_test(`${data}/sounds/andromeda-os/.andromeda-managed`, GLib.FileTest.IS_REGULAR),
        'a system copy outside XDG_DATA_DIRS still requires a user copy');
        file(`${data}/sounds/andromeda-os/index.theme`).delete(null);
        sync = () => {};
        assert(await rejects(runSoundSetup, /kept the current sound theme/) && selected === null,
            'setup cannot select a theme with only an invalid user copy and an off-path system copy');
        write(index, 'helper theme');
        assert(await rejects(runSoundSetup, /kept the current sound theme/) && selected === null,
            'an invalid user copy beside only a helper system copy keeps the current theme');
    } finally {
        GLib.get_user_data_dir = userDataDir;
        GLib.get_system_data_dirs = systemDataDirs;
        clearSoundThemeCache();
        Gio.Subprocess.new(['rm', '-rf', '--', soundData], Gio.SubprocessFlags.NONE).wait_check(null);
    }
    assert(phoneConflict({'org.kde.kdeconnect': true}, []).name === 'KDE Connect' &&
        phoneConflict({}, ['gsconnect@andyholmes.github.io']).name === 'GSConnect', 'setup shares phone conflict detection');
    const responses = [];
    const probes = [];
    const versionTimeout = 'The Swoop Share Wi-Fi Direct status check timed out';
    const ModalDialog = {State: {CLOSING: 3}};
    const PhoneDialog = new Function('Gio', 'GLib', 'phoneConflict', 'hasEnabledGSConnect', 'KDE_CONNECT_BUS_NAME',
        'ModalDialog', 'wifiDirectStatus', 'readSetupPower',
        `return class {${pick('    async _checkPhone(', '    _checkAgain()')}}`)(
        {DBus: {session: {call(_name, _path, _iface, method, params, _type, _flags, _timeout, _cancel, callback) {
            assert(method === 'ListNames' && params === null, 'phone check uses one async ListNames snapshot');
            responses.push(callback);
        }}}, DBusCallFlags: Gio.DBusCallFlags, Cancellable: Gio.Cancellable}, GLib, phoneConflict, hasEnabledGSConnect,
        KDE_CONNECT_BUS_NAME, ModalDialog,
        (_path, cancellable) => new Promise((resolve, reject) => probes.push({cancellable, resolve, reject})), async () => 70);
    const phoneDialog = new PhoneDialog();
    Object.assign(phoneDialog, {_phoneOwners: {}, _page: 'check', _gate: {path: '/unused', dryRun: false}, _settings: assistantSettings,
        _choiceAvailable: () => true, _shellSettings: {get_strv: () => []}, _showPage(page) { this.rendered = page; }});
    phoneDialog._refreshChecks();
    assert(responses.length === 1 && !phoneDialog.rendered && phoneDialog._adminPending, 'opening never blocks on service snapshots');
    phoneDialog._refreshChecks();
    assert(probes[0].cancellable.is_cancelled(), 'Check again cancels the previous probe');
    const phoneReply = name => ({call_finish: () => new GLib.Variant('(as)', [[name]])});
    responses[1](phoneReply('org.kde.kdeconnect'), null);
    probes[1].reject(new Error(versionTimeout));
    await phoneDialog._checksPending;
    assert(phoneDialog.rendered === 'check' && phoneDialog._batteryLevel === 70 &&
        phoneDialog._phoneSubtitle() === 'KDE Connect is running. Turn it off to use Phone Link' &&
        phoneDialog._wifiDirectReason === versionTimeout, 'latest snapshots update Check and retain an unsupported Wi-Fi reason');
    phoneDialog.rendered = null;
    responses[0](phoneReply('other'), null);
    probes[0].resolve({reason: 'Stale warning'});
    await Promise.resolve();
    assert(!phoneDialog.rendered && phoneDialog._wifiDirectReason === versionTimeout && phoneDialog._phoneSubtitle(),
        'superseded snapshots cannot change state or focus');
    phoneDialog.state = ModalDialog.State.CLOSING;
    phoneDialog._refreshChecks();
    responses[2](phoneReply('other'), null);
    probes[2].resolve({reason: null});
    await phoneDialog._checksPending;
    assert(!phoneDialog.rendered, 'snapshots never rebuild a closing dialog');
    print('Setup: asynchronous phone conflict, power and Wi-Fi Direct snapshots PASS');

    class Timeline {
        constructor() { this.running = false; }
        connectObject(signal, callback) {
            if (signal === 'new-frame')
                this.frame = callback;
        }
        disconnectObject() {}
        set_actor() {}
        start() { this.running = true; }
        stop() { this.running = false; }
    }
    class DrawingArea {
        _init() {}
        connect() {}
    }
    const SetupIllustration = new Function('St', 'Clutter', 'GObject', 'DURATIONS',
        pick('const SetupIllustration =', 'export const SetupDialog =') + 'return SetupIllustration;')(
        {DrawingArea}, {...setupClutter, Timeline}, {registerClass: (_options, cls) => cls}, DURATIONS);
    const illustration = new SetupIllustration();
    illustration._init('welcome', true);
    for (const clock of [0, 2.5]) {
        illustration._clock = clock;
        illustration.mapped = true;
        illustration._syncAnimation();
        assert(illustration._timeline.running && illustration._time === illustration._clock,
            'the first paint of a new illustration timeline uses the clock before any tick');
        illustration.mapped = false;
        illustration._syncAnimation();
        assert(illustration._time === null, 'a stopped illustration timeline uses the still frame');
    }
    print('Setup: illustration timeline starts at the clock before its first tick PASS');

    const gateJS = source('setup/setupGate.js');
    const gateSource = gateJS.slice(gateJS.indexOf('const STEP_FAILURES'), gateJS.indexOf('const SetupButton')) +
        gateJS.slice(gateJS.indexOf('export class SetupGate')).replace('export class SetupGate', 'return class SetupGate');
    const gateClass = (overrides = {}) => {
        const dependencies = {Gio, GLib, Clutter: {Timeline}, normalizeChoices, choiceSettings, isUserSession,
            adminArgv: makeAdminArgv(() => null), motionTime: ms => ms, adjustAnimationTime: ms => ms, GSCONNECT_BUS_NAME,
            whenStored: () => null, CHROMIUM_NETWORK_ERROR,
            logError: () => {}, ...overrides};
        return new Function(...Object.keys(dependencies), gateSource)(...Object.values(dependencies));
    };
    const SetupGate = gateClass();
    const fake = (lines, status = 0) =>
        ['/bin/sh', '-c', `printf '%s\n' ${lines.map(line => `'${line}'`).join(' ')}; exit ${status}`];
    const makeDialog = (rerun = false) => ({
        _page: 'ready', _rerun: rerun, _meter: {progress: 0}, _stepLabel: {}, _stepCount: {},
        _checks: {bootAvailable: true, firewall: inactiveFirewall},
        _showPage(page) { this._page = page; }, _syncReady() {},
        _effectiveChoices: () => choices, _loginScreen: () => true,
        _bootAnimation: () => true, _pendingPackages: () => ['tesseract', 'chromium'], _wifiDirectStep: () => false,
        _flatpakChromiumPending: () => false, _firewallStep: () => [], _replacesGSConnect: () => false,
    });
    const run = async (gate, dialog, start = () => gate.restart(dialog)) => {
        let pending;
        const original = gate._run;
        gate._run = operation => {
            gate.captured = operation;
            pending = original.call(gate, operation);
            return pending;
        };
        try {
            start();
            await pending;
        } finally {
            gate._run = original;
        }
    };
    const makeGate = (Gate = SetupGate) => {
        const events = [];
        const extension = {path: '/unused',
            startSetupRuntime() { events.push('turn-on'); },
            setSetupQuickShareVisibility: () => true,
            stopSetupRuntime() { events.push('stop'); },
            refreshSetupGlint() { events.push('refresh-glint'); }};
        const gate = new Gate(extension, {...settings, is_writable: () => true, get_boolean: () => false}, {});
        gate._enabled = true;
        gate.saveState = stage => events.push(stage);
        gate._writeChoices = (_choices, rerun) => events.push(rerun ? 'save-rerun' : 'finished');
        gate._selectCursorTheme = () => false;
        gate._refreshFiles = () => 'Files note';
        gate._reboot = () => events.push('reboot');
        gate._delay = (_operation, ms) => ms === 20000 ? new Promise(() => {}) : Promise.resolve();
        gate.events = events;
        return gate;
    };

    for (const {rerun, initiallyOn, selected = true, daemon = 'running', paired, dryRun, startFailed, show,
        conflict, replacesGSConnect, clears} of [
        {show: true},
        {paired: true, show: true},
        {daemon: 'late', show: true},
        {daemon: 'missing'},
        {daemon: 'starting'},
        {daemon: 'not loaded'},
        {daemon: 'conflict', conflict: GSCONNECT_BUS_NAME, replacesGSConnect: true, clears: true, show: true},
        {daemon: 'conflict', conflict: GSCONNECT_BUS_NAME, replacesGSConnect: true},
        {daemon: 'conflict', conflict: GSCONNECT_BUS_NAME},
        {daemon: 'conflict', conflict: KDE_CONNECT_BUS_NAME},
        {selected: false},
        {rerun: true, initiallyOn: true, show: true},
        {rerun: true, initiallyOn: true, daemon: 'late', paired: true},
        {rerun: true, initiallyOn: true, selected: false},
        {rerun: true, show: true},
        {dryRun: true},
        {startFailed: true},
    ]) {
        const gate = makeGate();
        const dialog = makeDialog(Boolean(rerun));
        let on = Boolean(initiallyOn);
        let lookups = 0;
        let subscribed;
        let listener;
        let deadline;
        const watching = new Promise(resolve => { subscribed = resolve; });
        const list = paired ? [{paired: true, reachable: false}] : [];
        const devices = {available: daemon === 'running', list: daemon === 'late' ? [] : list};
        const phone = {devices, status: {state: daemon === 'late' ? 'running' : daemon, conflict: conflict && {busName: conflict}},
            connectObject(signal, callback, owner) {
                assert(signal === 'changed', 'startup watches Phone Link changes');
                listener = {callback, owner};
                subscribed();
            },
            disconnectObject(owner) {
                assert(listener.owner === owner, 'Only the current operation disconnects its Phone Link signal');
                listener = null;
            }};
        Object.defineProperty(gate, 'dryRun', {value: Boolean(dryRun)});
        gate.settings.get_boolean = key => key === 'phone-enabled' && on;
        gate._writeChoices = value => { on = value.phone; };
        dialog._replacesGSConnect = () => Boolean(replacesGSConnect) && !on;
        gate._extension.featureReady = async name => {
            assert(name === 'phone', 'setup waits for the Phone Link feature');
            lookups++;
            if (daemon === 'not loaded')
                throw new Error('Phone Link failed to load');
            return phone;
        };
        if (startFailed)
            gate._turnOn = async ({result}) => { result.startFailed = true; };
        const delay = gate._delay;
        gate._delay = (operation, ms) => [5000, 15000].includes(ms)
            ? new Promise(resolve => { deadline = resolve; }) : delay(operation, ms);
        dialog._loginScreen = dialog._bootAnimation = () => false;
        dialog._pendingPackages = () => [];
        dialog._effectiveChoices = () => ({...choices, phone: selected, quickShare: false});
        dialog._showPage = (page, _direction, model) => {
            dialog._page = page;
            dialog.phoneModel = model;
        };
        const work = run(gate, dialog);
        if (['late', 'starting'].includes(daemon) || replacesGSConnect) {
            await watching;
            assert(dialog._page === 'applying', 'setup keeps Applying open while waiting for Phone Link');
            if (daemon === 'late' || clears) {
                phone.status = {state: 'running'};
                devices.available = true;
                devices.list = list;
                listener.callback();
            } else {
                deadline();
            }
        }
        await work;
        assert(dialog._page === (show ? 'connectPhone' : 'done') &&
            dialog.phoneModel === (show ? devices : null) && !listener && !gate._operation,
        'a responding Phone Link opens pairing on first run or a rerun without a paired phone');
        assert(lookups === Number(selected && !dryRun && !startFailed),
            'skipped pages never check daemon readiness');
    }

    {
        class Actor extends CheckActor {
            visible = true;
            add_child(child) { super.add_child(child); child.parent = this; }
            get_first_child() { return this.children[0]; }
            get_last_child() { return this.children.at(-1); }
            set_style_class_name(style) { this.style_class = style; }
            destroy_all_children() { this.children.splice(0).forEach(child => child.destroy()); }
            destroy() {
                this.destroy_all_children();
                this.child?.destroy();
                if (this.parent)
                    this.parent.children = this.parent.children.filter(child => child !== this);
                super.destroy();
            }
        }
        class Spinner extends Actor {
            play() { this.playing = true; }
            stop() { this.playing = false; }
            destroy() { this.stop(); super.destroy(); }
        }
        let serial = 0;
        const timers = new Map();
        const clock = {
            PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false, get_host_name: () => 'test-host',
            timeout_add(_priority, ms, run) { timers.set(++serial, {ms, run}); return serial; },
            source_remove(id) { assert(timers.delete(id), 'remove an active pairing timer'); },
        };
        const fire = ms => {
            const [id, timer] = [...timers].find(([, timer]) => timer.ms === ms);
            timers.delete(id);
            assert(timer.run() === clock.SOURCE_REMOVE, 'pairing timers are one-shot');
        };
        const disconnect = {disconnectObject() {}};
        const Main = {sessionMode: {currentMode: 'user'}, layoutManager: disconnect};
        const sounds = [];
        const muted = new Set();
        const settings = {...disconnect, get_boolean: key => !muted.has(key)};
        const shell = {display: {...disconnect, get_sound_player: () => ({play_from_theme: (...args) => sounds.push(args)})}};
        const soundSource = source('lib/quickShareSounds.js').split('export function ')[1];
        const playQuickShareSound = new Function('Gio', 'Main', 'global', 'notificationSoundsAllowed',
            'themeSound', 'themeSoundPath', 'DISABLED', 'isUserSession', `return function ${soundSource}`)(
            {Settings: class { get_boolean(key) { return settings.get_boolean(key); } }},
            Main, shell, notificationSoundsAllowed, event => event, () => null, Symbol('disabled'), isUserSession);
        class ModalDialogStub {
            close(timestamp) {
                assert(!this._phonePairing, 'the pairing page is cleared before the modal starts fading');
                this.state = ModalDialog.State.CLOSING;
                this.closeTimestamp = timestamp;
            }
        }
        let firewall = inactiveFirewall;
        const deps = {GLib: clock, global: shell, Main, playQuickShareSound, OPT_PAGES, ModalDialogStub,
            firewallStatus: () => firewall,
            Animation: {Spinner}, SetupRowLayout: class {}, Atk: {StateType: {HORIZONTAL: 0}},
            Clutter: {ActorAlign: {CENTER: 0}}, St: {Bin: Actor, Button: Actor, BoxLayout: Actor, Icon: Actor, Widget: Actor},
            label: (text, style_class) => new Actor({text, style_class}), column: props => new Actor(props)};
        const PairDialog = new Function(...Object.keys(deps), `return class extends ModalDialogStub {
            ${pick('    close(timestamp)', '    _choiceAvailable(page)')}
            ${pick('    _showPage(page, direction', '    _animationsEnabled()')}
            ${pick('    _heading(parent, title)', '    _featurePage(')}
            ${pick('    _button(', '    _openAccessibility(')}
            ${pick('    _row(group,', '    _setChecked(')}
            ${pick('    _connectPhonePage(devices)', '    _failedPage()')}
            _scroll(child) { return child; }
            _focus(actor) { this.focus = actor; }
            _animationsEnabled() { return false; }
            popModal() { this.popped = true; }
            destroy() { this._cleanup(); this.contentLayout.destroy(); }
        }`)(...Object.values(deps));
        const reachable = {id: 'a', name: 'Phone', reachable: true, paired: false};
        const open = (list, computerName = 'Computer') => {
            const handlers = new Map();
            const calls = [];
            const devices = {list, computerName, handlers, calls,
                connectObject(...args) {
                    args.pop();
                    for (let i = 0; i < args.length; i += 2)
                        handlers.set(args[i], args[i + 1]);
                },
                disconnectObject() { handlers.clear(); },
                emit(signal = 'changed') { handlers.get(signal)?.(); },
                pair(id, onFailure) { calls.push({method: 'pair', id, onFailure}); return true; },
                acceptPair(id, key, onFailure) { calls.push({method: 'acceptPair', id, key, onFailure}); return true; },
                cancelPair(id, onFailure, key) {
                    calls.push({method: 'cancelPair', id, onFailure, key});
                    this.list = this.list.map(device => device.id === id && device.pairing?.state === 'outgoing'
                        ? {...device, pairing: null} : device);
                    return true;
                }};
            const gate = makeGate(gateClass({Main}));
            gate.settings.disconnectObject = () => {};
            const dialog = gate._dialog = Object.assign(new PairDialog(), {_gate: gate, _settings: settings,
                contentLayout: new Actor(), dialogLayout: {}, _dotPages: [], _surfacePreviews: new Map(),
                _checks: {bootAvailable: true},
                _shellStyle: disconnect, _desktopSettings: disconnect, _theme: disconnect,
                _result: {items: [], installed: new Set()}});
            dialog._showPage('connectPhone', 0, devices);
            return {dialog, gate, devices, page: dialog._phonePairing};
        };
        const press = button => { if (button.reactive) button.activate(); };
        const failureSound = [['quick-share-failed', 'Swoop Share', null]];
        firewall = {active: true, allowed: new Set(['share'])};
        const blockedPhone = open([]);
        assert(blockedPhone.page.hint.visible && blockedPhone.page.hint.text ===
            'Your firewall may block phone connections. You can allow them in Andromeda Settings, under Devices.' &&
            !timers.size, 'Pairing immediately shows the ufw hint when Phone Link was left blocked');
        blockedPhone.dialog.destroy();
        firewall = {active: true, allowed: new Set(['phone'])};
        let {dialog, page, devices} = open([reachable, {id: 'b', name: 'Paired', paired: true},
            {id: 'c', name: 'Away', reachable: false, paired: false}]);
        assert(dialog.dialogLayout.accessible_name === 'Connect your phone' && page.next.reactive && page.rows.size === 1 &&
            page.body.text === 'Open KDE Connect on your phone and tap Computer. Your phone and computer need to be on the same Wi-Fi.',
        'the page names this computer and lists only reachable unpaired devices');
        dialog.destroy();
        ({dialog, page, devices} = open([reachable]));
        const view = page.rows.get('a');
        assert(!page.next.reactive && !page.next.can_focus && dialog.focus.label === 'Skip' && dialog.focus.reactive,
            'Next is initially insensitive and Skip is always available');
        press(page.next);
        assert(dialog._page === 'connectPhone', 'an insensitive Next cannot leave the page');
        press(view.row);
        const spinner = view.spinner;
        assert(view.status.text === 'Tap Pair on your phone' && spinner.playing &&
            devices.calls[0]?.method === 'pair' && devices.calls[0].id === 'a',
            'tapping the row requests pairing and starts its spinner');
        devices.list = [{...reachable, paired: true}];
        devices.emit();
        assert(page.next.reactive && page.next.can_focus && view.status.text === 'Connected' && view.check.visible &&
            view.check.style_class.includes('andromeda-setup-status-ok') && spinner.destroyed && !sounds.length,
        'pairing success stops the spinner, shows the green check and enables Next without a sound');
        press(page.next);
        assert(dialog._page === 'done' && !devices.handlers.size && !timers.size, 'Next opens Done and releases page work');
        dialog.destroy();

        const incoming = {...reachable, pairing: {state: 'incoming', key: 'Verification key: 1a2b3c4d'}};
        const outgoing = {...reachable, pairing: {...incoming.pairing, state: 'outgoing'}};
        const newIncoming = {...incoming, pairing: {...incoming.pairing, key: 'Verification key: a1b2c3d4'}};
        ({dialog, page, devices} = open([{...incoming, pairing: {state: 'incoming', key: ''}}]));
        const waiting = page.rows.get('a');
        const [waitingReject, waitingAccept] = waiting.actions.children;
        assert(waiting.actions.visible && waiting.status.text === 'Wants to pair' &&
            !waitingReject.reactive && !waitingReject.can_focus && !waitingAccept.reactive && !waitingAccept.can_focus,
        'setup pairing actions stay insensitive when PairState arrives before VerificationKey');
        [waitingReject, waitingAccept].forEach(press);
        assert(!devices.calls.length, 'setup cannot reject or accept an incoming request without a key');
        devices.list = [incoming];
        devices.emit();
        assert(waitingReject.reactive && waitingReject.can_focus && waitingAccept.reactive && waitingAccept.can_focus,
            'setup enables both pairing actions when the key arrives');
        dialog.destroy();

        for (const response of ['accept', 'refused', 'reject', 'withdrawn']) {
            ({dialog, page, devices} = open([reachable]));
            const view = page.rows.get('a');
            devices.list = [response === 'withdrawn'
                ? {...incoming, pairing: {...incoming.pairing, key: 'raw-key'}} : incoming];
            devices.emit('pairing-changed');
            const [reject, accept] = view.actions.children;
            const key = response === 'withdrawn' ? 'raw-key' : '1a2b 3c4d';
            assert(view.status.visible && view.status.text === `Wants to pair · Key ${key}` && view.actions.visible &&
                reject.label === 'Reject' && reject.accessible_name === 'Reject' && reject.can_focus &&
                accept.label === 'Accept' && accept.accessible_name === 'Accept' && accept.can_focus &&
                !view.row.reactive && !view.row.can_focus, 'incoming requests show the key and focusable actions');
            press(view.row);
            assert(!devices.calls.length, 'the incoming row cannot start a new outgoing request');
            if (response === 'accept' || response === 'refused') {
                press(accept);
                const [call] = devices.calls;
                const spinner = view.spinner;
                assert(devices.calls.length === 1 && call.method === 'acceptPair' && call.id === 'a' &&
                    call.key === incoming.pairing.key && view.status.text === 'Tap Pair on your phone' &&
                    !view.actions.visible && spinner.playing && [...timers.values()].some(timer => timer.ms === 30000),
                'Accept passes the full key and starts the same timed attempt as outgoing pairing');
                devices.emit();
                assert(spinner.playing && !sounds.length, 'an accepted request stays pending while still incoming');
                const paired = response === 'accept';
                devices.list = [{...reachable, paired}];
                devices.emit('pairing-changed');
                devices.emit();
                assert(view.status.text === (paired ? 'Connected' : "Couldn't pair") && page.next.reactive === paired &&
                    view.check.visible === paired && view.retry.visible === !paired && spinner.destroyed &&
                    ![...timers.values()].some(timer => timer.ms === 30000) &&
                    JSON.stringify(sounds.splice(0)) === JSON.stringify(paired ? [] : failureSound),
                'accepted incoming pairing resolves on success or refusal, sounding only once on refusal');
            } else {
                if (response === 'reject') {
                    press(reject);
                    assert(devices.calls.length === 1 && devices.calls[0].method === 'cancelPair' &&
                        devices.calls[0].id === 'a' && devices.calls[0].key === incoming.pairing.key &&
                        !view.actions.visible && !view.status.visible,
                    'setup Reject passes the rendered key and hides that request before the daemon updates its state');
                }
                devices.list = [reachable];
                devices.emit('pairing-changed');
                assert(!view.status.visible && !view.actions.visible && !view.retry.visible && view.row.reactive &&
                    !view.spinner && !sounds.length && devices.calls.length === Number(response === 'reject'),
                'rejecting or withdrawing an incoming request restores the idle row silently');
            }
            dialog.destroy();
        }

        for (const [original, replacement, notify, key] of [
            [incoming, newIncoming, true, 'a1b2 c3d4'],
            [outgoing, incoming, true, '1a2b 3c4d'],
            [incoming, newIncoming, false, 'a1b2 c3d4'],
        ]) {
            ({dialog, page, devices} = open([original === outgoing ? reachable : original]));
            const view = page.rows.get('a');
            press(original === outgoing ? view.row : view.actions.children[1]);
            devices.list = [original];
            devices.emit('pairing-changed');
            const spinner = view.spinner;
            const oldTimer = [...timers.values()].find(timer => timer.ms === 30000).run;
            devices.list = [replacement];
            if (notify) {
                devices.emit('pairing-changed');
                oldTimer();
            } else {
                fire(30000);
            }
            assert(spinner.destroyed && !view.attempt && ![...timers.values()].some(timer => timer.ms === 30000) &&
                view.actions.visible && view.status.text === `Wants to pair · Key ${key}` && !view.retry.visible &&
                devices.calls.length === 1 && JSON.stringify(sounds.splice(0)) === JSON.stringify(failureSound),
            'a replacement ends the old attempt and its timer leaves the new incoming request alone');
            dialog.destroy();
        }

        ({dialog, page, devices} = open([incoming]));
        const accepting = page.rows.get('a');
        press(accepting.actions.children[1]);
        const acceptFailure = devices.calls[0].onFailure;
        acceptFailure();
        assert(accepting.status.text === "Couldn't pair" && !accepting.spinner &&
            ![...timers.values()].some(timer => timer.ms === 30000) &&
            JSON.stringify(sounds.splice(0)) === JSON.stringify(failureSound),
        'AcceptPair error immediately ends the attempt with one failure sound');
        acceptFailure();
        devices.emit();
        assert(accepting.actions.visible && !accepting.retry.visible && accepting.verification.visible &&
            accepting.verification.text === 'Wants to pair · Key 1a2b 3c4d' && !sounds.length,
        'the same incoming request can still be accepted or rejected after an AcceptPair error');
        dialog.destroy();

        ({dialog, page, devices} = open([incoming]));
        const rejecting = page.rows.get('a');
        press(rejecting.actions.children[0]);
        assert(!rejecting.actions.visible, 'Reject dismisses the incoming request while the call is pending');
        devices.calls[0].onFailure();
        assert(rejecting.actions.visible && rejecting.status.text === 'Wants to pair · Key 1a2b 3c4d' &&
            !rejecting.retry.visible && !sounds.length, 'RejectPair error silently restores the same incoming request');
        press(rejecting.actions.children[0]);
        devices.list = [newIncoming];
        devices.emit('pairing-changed');
        press(rejecting.actions.children[0]);
        devices.calls[1].onFailure();
        assert(!rejecting.actions.visible && !sounds.length, 'a late RejectPair error leaves a newer rejection alone');
        dialog.destroy();

        for (const failure of ['timeout', 'early timeout', 'refused', 'error']) {
            for (const mute of [null, 'notification-sounds-enabled', 'event-sounds']) {
                muted.clear();
                if (mute)
                    muted.add(mute);
                ({dialog, page, devices} = open([reachable]));
                const view = page.rows.get('a');
                press(view.row);
                const spinner = view.spinner;
                const [{onFailure}] = devices.calls;
                if (failure === 'timeout' || failure === 'early timeout') {
                    if (failure === 'timeout') {
                        devices.list = [{...outgoing, pairing: {...outgoing.pairing, key: ''}}];
                        devices.emit('pairing-changed');
                        devices.list = [outgoing];
                        devices.emit();
                    }
                    const cancelPair = devices.cancelPair.bind(devices);
                    devices.cancelPair = id => {
                        assert(view.status.text === 'Tap Pair on your phone' && spinner.playing && !sounds.length,
                            'the deadline cancels the phone prompt before showing failure or playing a sound');
                        return cancelPair(id);
                    };
                    fire(30000);
                    devices.cancelPair = cancelPair;
                    assert(devices.calls[1]?.method === 'cancelPair' && devices.calls[1].id === 'a',
                        'the deadline cancels the attempted device');
                } else if (failure === 'refused') {
                    devices.list = [outgoing];
                    devices.emit('pairing-changed');
                    devices.list = [reachable];
                    devices.emit('pairing-changed');
                } else {
                    onFailure();
                }
                onFailure();
                devices.emit();
                assert(view.status.text === "Couldn't pair" && view.retry.visible && view.retry.text === 'Try again' &&
                    spinner.destroyed && !page.next.reactive &&
                    JSON.stringify(sounds.splice(0)) === JSON.stringify(mute ? [] : failureSound),
                `${failure} shows Try again and plays the failure sound once if enabled`);
                const requestCount = devices.calls.length;
                press(view.row);
                onFailure();
                assert(devices.calls.length === requestCount + 1 && view.status.text === 'Tap Pair on your phone' && !sounds.length,
                    'Try again begins a new attempt and ignores callbacks from the earlier one');
                const pending = view.spinner;
                const retryFailure = devices.calls.at(-1).onFailure;
                press(dialog._footer.children.find(child => child.label === 'Skip'));
                retryFailure();
                assert(dialog._page === 'done' && pending.destroyed && !devices.handlers.size && !timers.size &&
                    devices.calls.at(-1).method === 'cancelPair' && !sounds.length,
                'Skip reaches Done during pairing and cancels the request, sources, signals, spinner and late sound');
                dialog.destroy();
            }
        }
        muted.clear();

        for (const [initial, pending, current, cancels] of [
            [reachable, reachable, reachable, 1],
            [reachable, {...outgoing, pairing: {...outgoing.pairing, key: ''}}, outgoing, 1],
            [reachable, outgoing, outgoing, 1],
            [reachable, outgoing, incoming, 0],
            [reachable, outgoing, {...newIncoming, pairing: {...newIncoming.pairing, state: 'outgoing'}}, 0],
            [incoming, incoming, incoming, 0],
            [outgoing, outgoing, outgoing, 0],
        ]) {
            ({dialog, page, devices} = open([initial]));
            const view = page.rows.get('a');
            press(initial === incoming ? view.actions.children[1] : view.row);
            devices.list = [pending];
            devices.emit('pairing-changed');
            // Skip can run before a queued model update reaches the page.
            devices.list = [current];
            press(dialog._footer.children.find(child => child.label === 'Skip'));
            assert(dialog._page === 'done' && devices.calls.filter(call => call.method === 'cancelPair').length === cancels &&
                !devices.handlers.size && !timers.size && !sounds.length,
            'Skip silently cancels an outgoing request started here before publication or while its identity still matches');
            dialog.destroy();
        }

        for (const alreadyFailed of [true, false]) {
            ({dialog, page, devices} = open([reachable]));
            const view = page.rows.get('a');
            press(view.row);
            const spinner = view.spinner;
            const [{onFailure}] = devices.calls;
            if (alreadyFailed)
                onFailure();
            fire(20000);
            assert(!page.hint.visible, 'a reachable device hides the discovery hint even after failure');
            devices.list = alreadyFailed ? [{...reachable, reachable: false}] : [];
            devices.emit();
            onFailure();
            assert(!page.rows.size && view.row.destroyed && spinner.destroyed && !page.list.visible && page.hint.visible &&
                !timers.size && JSON.stringify(sounds.splice(0)) === JSON.stringify(failureSound),
            'an unreachable or missing device loses its row and retry, with one sound for its failed attempt');
            dialog.destroy();
        }

        ({dialog, page, devices} = open([], ''));
        assert(page.body.text.includes('tap test-host.') && !page.hint.visible, 'the hostname is the fallback and the hint waits');
        fire(20000);
        assert(page.hint.visible && page.hint.text === "Make sure KDE Connect is open on your phone and it's on the same Wi-Fi." &&
            !sounds.length, 'the 20-second discovery hint is silent');
        devices.list = [reachable];
        devices.emit();
        assert(!page.hint.visible && page.rows.has('a'), 'discovery signals replace the hint with the nearby row');
        dialog.destroy();
        assert(!devices.handlers.size && !timers.size, 'destroying the dialog disconnects its device model');

        for (const auth of ['new', 'waiting']) {
            ({dialog} = open([reachable]));
            const cancels = [];
            dialog._gate = {cancel: () => cancels.push(dialog.state)};
            dialog._auth = auth;
            dialog.close();
            assert(cancels.length === (auth === 'waiting' ? 1 : 0) && !cancels.includes(ModalDialog.State.CLOSING),
                'closing cancels a setup that waits for the password before the fade starts, and no other');
            dialog.destroy();
        }

        ({dialog, page, devices} = open([reachable]));
        const closing = page.rows.get('a');
        press(closing.row);
        devices.list = [outgoing];
        devices.emit('pairing-changed');
        const lateSync = devices.handlers.get('pairing-changed');
        const lateTimeout = [...timers.values()].find(timer => timer.ms === 30000).run;
        dialog.close(42);
        assert(dialog.state === ModalDialog.State.CLOSING && dialog.closeTimestamp === 42 &&
            !devices.handlers.size && !timers.size && !closing.spinner.playing && devices.calls[1]?.method === 'cancelPair',
        'close releases signals and both timers and stops the spinner before destroy');
        devices.list = [reachable];
        devices.emit('pairing-changed');
        lateSync();
        lateTimeout();
        devices.calls[0].onFailure();
        press(dialog._footer.children.find(child => child.label === 'Skip'));
        assert(dialog._page === 'connectPhone' && closing.status.text === 'Tap Pair on your phone' &&
            !closing.retry.visible && devices.calls.length === 2 && !sounds.length,
        'late refusal, timeout and navigation have no effects during close');
        dialog.destroy();

        for (const disable of [false, true]) {
            const active = open([reachable]);
            const pending = active.page.rows.get('a');
            press(pending.row);
            const runningSpinner = pending.spinner;
            if (disable)
                active.gate.destroy();
            else
                active.dialog.destroy();
            active.devices.calls[0].onFailure();
            assert(Boolean(active.dialog.popped) === disable && runningSpinner.destroyed && !active.devices.handlers.size &&
                !timers.size && !sounds.length, 'destroy and disable tear down active pairing and ignore late failure callbacks');
        }
    }
    print('Setup: Connect your phone routing, pairing, sounds, hint, navigation and teardown PASS');

    const gate = makeGate();
    const helper = gate._helper;
    const calls = [];
    let visibilityWrites = 0;
    gate._extension.setSetupQuickShareVisibility = () => {
        visibilityWrites++;
        return true;
    };
    let output = fake(['STEP login', 'FAIL login Simulated failure',
        'STEP packages', 'FAIL packages chromium: No internet connection', 'STEP plymouth', 'OK plymouth']);
    gate._helper = (operation, argv) => {
        calls.push(argv);
        return helper.call(gate, operation, output);
    };
    const dialog = Object.assign(new Pages(), makeDialog(), {
        _body: new CheckActor(), _gate: gate, dialogLayout: {}, _actions() {},
    });
    await run(gate, dialog);
    const result = dialog._result;
    assert(dialog._page === 'done' && gate.events.join(',') === 'ready,finished,turn-on' &&
        result.installed.has('plymouth') && !result.installed.has('login') && result.filesNote === 'Files note' &&
        dialog._stepCount.text === '6 of 6' && dialog._meter.progress === 1 &&
        gate.captured.steps[1].text === 'Installing Tesseract, Chromium' &&
        gate.captured.cancellable.is_cancelled() && !gate.captured.timeline && !gate._operation,
    'helper failures advance through local setup and in-place startup, then release the runner');
    const [login, packages] = result.items;
    assert(login.steps.join() === 'login' && login.detail === 'Simulated failure' &&
        packages.title === "Chromium wasn't installed" && packages.detail === 'No internet connection' &&
        packages.packages.join() === 'chromium', 'Done reports each problem and keeps only failed package ids');
    dialog._donePage();
    assert(dialog._body.children.some(({text}) => text ===
        'Restart your computer to finish, so the boot animation and open apps use Andromeda. Save your work in open apps first.'),
    'a failed login step leaves the login screen out of the restart message');
    const rows = dialog._body.children.find(child => child.style_class === 'andromeda-setup-rows');
    const retry = dialog._body.children.filter(child => child.label === 'Try again');
    assert(rows.children.length === 2 && retry.length === 1 &&
        dialog._body.children.indexOf(retry[0]) === dialog._body.children.indexOf(rows) + 1,
    'Done shows one Try again button below two failed helper rows');
    output = fake(['STEP login', 'WARN login sound theme: Could not install sound', 'STEP packages', 'OK packages']);
    await run(gate, dialog, retry[0].activate);
    assert(calls.length === 2 && calls[1].filter(arg => arg.startsWith('--')).join() === '--login,--packages=chromium' &&
        gate.captured.steps.map(step => step.name).join() === 'login,packages' &&
        gate.events.join(',') === 'ready,finished,turn-on,refresh-glint',
    'Try again retries both failed steps in one helper call and refreshes Glint after installing Chromium');
    assert(result.items.length === 1 && result.items[0].title === "The login screen sound theme wasn't installed" &&
        result.installed.has('login') && visibilityWrites === 1,
    'a login sound warning retains the retry, and helper retries leave Quick Share visibility alone');

    const blockedGate = makeGate();
    blockedGate._helper = operation => helper.call(blockedGate, operation, fake([
        'STEP login', 'WARN login The login screen cannot use Andromeda because the profile is not world-readable.',
        'STEP packages', 'OK packages', 'STEP plymouth', 'FAIL plymouth The theme could not be set',
    ]));
    const blockedDialog = Object.assign(new Pages(), makeDialog(), {
        _body: new CheckActor(), dialogLayout: {}, _actions() {},
    });
    await run(blockedGate, blockedDialog);
    blockedDialog._donePage();
    assert(!blockedDialog._result.installed.size && blockedDialog._body.children.some(({text}) => text ===
        'Restart your computer to finish, so open apps use Andromeda. Save your work in open apps first.'),
    'a blocked login profile and failed Plymouth step leave only open apps in the restart message');

    for (const status of [126, 127]) {
        const gate = makeGate();
        const dialog = makeDialog();
        gate._helper = operation => helper.call(gate, operation, ['/bin/sh', '-c', `exit ${status}`]);
        await run(gate, dialog);
        const [item] = dialog._result.items;
        assert(dialog._page === 'done' && dialog._result.items.length === 1 &&
            item.steps.join() === 'login,packages,plymouth' && gate.events.includes('turn-on'),
        'a denied password groups every missed admin step into one retry and still turns on');
        gate._helper = operation => helper.call(gate, operation, fake([
            'STEP login', 'OK login', 'STEP packages', 'OK packages', 'STEP plymouth', 'OK plymouth',
        ]));
        await run(gate, dialog, () => gate.restart(dialog, [item]));
        assert(!dialog._result.items.length && gate.captured.steps.length === 3 && gate.events.filter(event =>
            event === 'turn-on').length === 1, 'the password retry runs only the missed admin steps');
    }

    for (const error of [new Error('Runtime import failed'),
        Object.assign(new Error('Feature failed'), {features: ['taskbar', 'phone']}), null]) {
        const gate = makeGate();
        const dialog = makeDialog();
        dialog._loginScreen = dialog._bootAnimation = () => false;
        dialog._pendingPackages = () => [];
        const delay = gate._delay;
        gate._delay = (operation, ms) => {
            if (ms === 0)
                gate.events.push('idle');
            return ms === 20000 && error === null ? Promise.resolve() : delay(operation, ms);
        };
        gate._extension.startSetupRuntime = async () => {
            gate.events.push('turn-on');
            if (error)
                throw error;
            await new Promise(() => {});
        };
        await run(gate, dialog);
        const partial = Boolean(error?.features);
        assert(dialog._page === 'done' && gate.events.join(',') ===
            `ready,idle,finished,idle,turn-on${partial ? '' : ',stop'}` &&
            gate.captured.step.name === (partial ? 'visibility' : 'andromeda') &&
            (partial ? !dialog._result.startFailed && dialog._result.items[0].title === "Some parts didn't start: taskbar, phone" &&
                !dialog._result.items[0].steps : dialog._result.startFailed),
        'startup failures keep Done open, feature failures are reported, and startup times out after 20 seconds');
    }

    for (const failure of [false, true]) {
        const gate = makeGate();
        const dialog = makeDialog(true);
        dialog._loginScreen = dialog._bootAnimation = () => false;
        gate._helper = operation => helper.call(gate, operation,
            fake(['STEP packages', failure ? 'FAIL packages Package manager failed' : 'OK packages']));
        await run(gate, dialog);
        gate.reboot(dialog);
        assert(dialog._page === 'done' && gate.events.join(',') === 'save-rerun,refresh-glint' &&
            gate.captured.steps.map(step => step.name).join() === 'packages,visibility' &&
            dialog._result.items.length === Number(failure), 'rerun saves on Done and refreshes Glint without rebooting');
        if (failure) {
            gate._helper = operation => helper.call(gate, operation, fake(['STEP packages', 'OK packages']));
            await run(gate, dialog, () => gate.restart(dialog, dialog._result.items));
            gate.reboot(dialog);
            assert(!dialog._result.items.length && gate.events.join(',') === 'save-rerun,refresh-glint,refresh-glint',
                'retrying a rerun refreshes Glint and keeps reboot unavailable');
        }
    }

    const visibilityTitle = 'Setting Swoop Share visibility';
    for (const [rerun, outcome] of [[false, 'success'], [true, 'success'], [false, 'timeout'], [true, 'timeout'],
        [false, 'false'], [true, 'false'], [false, 'error'], [true, 'error'], [true, 'missing'], [true, 'cancel']]) {
        const warnings = [];
        const errors = [];
        const timers = new Map();
        let now = 0;
        const timeoutAdd = (_priority, ms, callback) => {
            assert(ms === 20000, 'visibility has a 20-second deadline');
            const id = timers.size + 1;
            timers.set(id, callback);
            return id;
        };
        const fakeGLib = new Proxy(GLib, {get(target, key) {
            return {get_monotonic_time: () => now, timeout_add: timeoutAdd,
                source_remove: id => timers.delete(id)}[key] ?? target[key];
        }});
        const Gate = gateClass({GLib: fakeGLib, console: {warn: line => warnings.push(line)},
            logError: error => errors.push(error)});
        const gate = makeGate(Gate);
        const value = rerun ? 'hidden' : 'everyone';
        const dialog = Object.assign(new Pages(), makeDialog(rerun), {
            _body: new CheckActor(), _gate: gate, dialogLayout: {}, _actions() {},
            _loginScreen: () => false, _bootAnimation: () => false, _pendingPackages: () => [],
            _effectiveChoices: () => ({...choices, quickShareVisibility: value}),
        });
        const delay = gate._delay;
        gate._delay = (operation, ms) => operation.step.name === 'visibility' && ms === 20000
            ? Gate.prototype._delay.call(gate, operation, ms) : delay(operation, ms);
        let saved;
        const write = gate._writeChoices;
        gate._writeChoices = (choices, rerun) => {
            write(choices, rerun);
            saved = JSON.stringify({...choices, quickShareVisibilityPending: value});
        };
        gate.settings.get_string = () => saved;
        const failure = new Error('Quick Share unavailable');
        let complete;
        let visibilityCancellable;
        let started;
        const writing = new Promise(resolve => { started = resolve; });
        gate._extension.setSetupQuickShareVisibility = (visibility, token) => {
            visibilityCancellable = token;
            gate.events.push(`visibility=${visibility}`);
            return new Promise((resolve, reject) => {
                complete = () => outcome === 'error' ? reject(failure) : resolve(outcome === 'success');
                started();
            });
        };
        const running = run(gate, dialog);
        await writing;
        const {steps, timeline, cancellable} = gate.captured;
        const visibility = steps.at(-1);
        assert(steps.map(step => step.name).join() === (rerun ? 'visibility' : 'themes,andromeda,visibility') &&
            visibility.text === visibilityTitle && visibility.weight === 1000 && visibility.pace === 7000,
        'visibility is the final setup step on first install and on rerun');
        assert(dialog._page === 'applying' && dialog._stepLabel.text === visibilityTitle &&
            dialog._stepCount.text === (rerun ? '1 of 1' : '3 of 3') && timeline.running &&
            visibilityCancellable !== cancellable && !visibilityCancellable.is_cancelled() && timers.size === 1 &&
            gate.events.join() ===
            `${rerun ? 'save-rerun' : 'ready,finished,turn-on'},visibility=${value}`,
        'Applying shows the active visibility step and its count while the service is pending');
        now += 7000 * 1000;
        timeline.frame();
        const fraction = (dialog._meter.progress - visibility.start) / visibility.span;
        assert(Math.abs(fraction - 0.9 * (1 - Math.exp(-1))) < 1e-9,
            'the visibility meter uses a 7-second time constant');
        if (outcome === 'timeout') {
            const [[id, callback]] = timers;
            timers.delete(id);
            callback();
        } else if (outcome === 'cancel') {
            gate.cancel();
        } else {
            if (outcome === 'missing' || outcome === 'success')
                saved = '{}';
            complete();
        }
        await running;
        assert(!timers.size && !gate.captured.waits.size && !timeline.running &&
            visibilityCancellable.is_cancelled() === ['timeout', 'cancel'].includes(outcome),
        'the deadline and operation teardown release the wait and cancel the outstanding write');
        if (outcome === 'cancel') {
            assert(dialog._page === 'applying' && !warnings.length && !errors.length,
                'canceling the operation leaves no visibility warning or page change');
            continue;
        }
        assert(dialog._page === 'done' && !dialog._result.startFailed && dialog._meter.progress === 1,
            'visibility finishes the meter and advances to Done');
        const pending = !['missing', 'success'].includes(outcome);
        assert(JSON.parse(saved).quickShareVisibilityPending === (pending ? value : undefined),
            'the pending visibility survives failure and timeout');
        const title = outcome === 'missing' ? "Swoop Share visibility wasn't set"
            : pending && rerun ? "Swoop Share visibility isn't set yet" : undefined;
        const detail = pending && rerun ? 'Andromeda will set it the next time you sign in.' : undefined;
        const [item] = dialog._result.items;
        dialog._donePage();
        const labels = labelsIn(dialog._body);
        assert(dialog._result.items.length === Number(Boolean(title)) && item?.title === title &&
            item?.detail === detail && (!title || labels.includes(title)) && (!detail || labels.includes(detail)) &&
            !dialog._body.children.some(child => child.label === 'Try again'),
        'Done reports a deferred rerun or a missing choice without offering Try again');
        const warning = outcome === 'timeout' ? 'Andromeda setup: Swoop Share visibility timed out after 20 s'
            : "Andromeda setup: Swoop Share visibility wasn't set";
        assert(warnings.length === Number(outcome !== 'success') && (!warnings.length || warnings[0] === warning) &&
            errors.length === Number(outcome === 'error') && (!errors.length || errors[0] === failure),
        'visibility logs one warning on failure and preserves thrown errors');
    }
    const optedOut = makeGate();
    const optedOutDialog = makeDialog(true);
    optedOutDialog._loginScreen = optedOutDialog._bootAnimation = () => false;
    optedOutDialog._pendingPackages = () => [];
    optedOutDialog._effectiveChoices = () => ({...choices, quickShare: false});
    optedOut._extension.setSetupQuickShareVisibility = () => optedOut.events.push('unexpected visibility write');
    await run(optedOut, optedOutDialog);
    assert(optedOutDialog._page === 'done' && !optedOut.captured.steps.length && optedOut.events.join() === 'save-rerun',
        'opting out skips the visibility step and does not start Quick Share');
    print('Setup: Quick Share visibility progress, timeout, cancellation, opt-out and reports PASS');

    const broken = makeGate(gateClass({adminArgv: makeAdminArgv(() => { throw new Error('Damaged helper'); })}));
    const brokenDialog = makeDialog();
    await run(broken, brokenDialog);
    assert(brokenDialog._page === 'done' && brokenDialog._result.items.length === 3 &&
        brokenDialog._result.items.every(item => item.detail === new AdminHelperError().message) &&
        broken.events.includes('turn-on'), 'a damaged helper reports every skipped admin step and setup continues');

    const incomplete = makeGate();
    incomplete._helper = operation => helper.call(incomplete, operation, fake(['STEP login', 'OK login']));
    const incompleteDialog = makeDialog();
    await run(incomplete, incompleteDialog);
    assert(incompleteDialog._result.items.flatMap(item => item.steps).join() === 'packages,plymouth' &&
        incomplete.events.includes('turn-on'), 'an incomplete protocol reports the missing steps and allows startup');
    const pendingGate = makeGate();
    const pendingDialog = makeDialog();
    pendingGate._run = () => Promise.resolve();
    pendingGate.restart(pendingDialog);
    const pending = pendingGate._helper(pendingGate._operation, ['/bin/cat']);
    pendingGate.cancel();
    let cancelled = false;
    try {
        await pending;
    } catch (error) {
        cancelled = error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED);
    }
    assert(cancelled && !pendingGate._operation, 'disable must cancel a pending pipe read and process wait');

    for (const locked of [['phone-enabled', 'drawer-web-suggestions'], ['setup-choices'], ['setup-stage']]) {
        const gate = makeGate();
        const checked = [];
        gate.settings.is_writable = key => {
            checked.push(key);
            return !locked.includes(key);
        };
        const dialog = makeDialog();
        await run(gate, dialog);
        assert(dialog._page === 'failed' && dialog._failure.what === 'Andromeda' &&
            locked.every(key => dialog._failure.message.includes(key)) &&
            checked.join(',') === [...Object.keys(defaults), 'setup-choices', 'setup-stage'].join(',') &&
            !gate.events.length && !gate._operation, 'locked settings fail before any setup work');
    }

    const dryGLib = new Proxy(GLib, {get(target, key) {
        return key === 'getenv' ? name => ({
            ANDROMEDA_SETUP_DRY_RUN: '1', ANDROMEDA_SETUP_DRY_RUN_FAIL: 'login',
        })[name] : target[key];
    }});
    const dryLines = [];
    const dryGate = makeGate(gateClass({GLib: dryGLib,
        console: {log: line => dryLines.push(line), warn: line => dryLines.push(line)}}));
    dryGate._extension.setSetupQuickShareVisibility = () => dryGate.events.push('unexpected visibility write');
    const dryDialog = makeDialog();
    dryDialog._wifiDirectStep = () => true;
    await run(dryGate, dryDialog);
    assert(dryDialog._page === 'done' && dryDialog._result.items[0].steps.join() === 'login' &&
        dryDialog._result.installed.has('plymouth') && dryGate.events.includes('turn-on') &&
        !dryGate.captured.steps.some(step => step.name === 'visibility') && !dryGate.events.includes('unexpected visibility write') &&
        dryLines[0].includes('--wifi-direct'), 'dry run simulates a helper failure and turns on in place');
    dryDialog.close = () => { dryDialog.closed = true; };
    dryGate.reboot(dryDialog);
    assert(dryDialog.closed && dryLines.at(-1) === 'Andromeda setup: dry run, would reboot' &&
        !dryGate.events.includes('reboot'), 'Restart now logs and closes during a dry run without calling either bus');

    const markerRoot = GLib.dir_make_tmp('andromeda-flatpak-setup-test-XXXXXX');
    const marker = `${markerRoot}/andromeda/installed-flatpaks`;
    const markers = new Function('Gio', 'GLib', 'readTextWithEtag', 'writeText', 'fixedFile', 'info',
        `${source('lib/setupPackages.js').replace(/^import .*;\n/gm, '').replace(/^export /gm, '')}
        return {readInstalledFlatpaks, recordInstalledFlatpaks};`)(Gio, {get_user_state_dir: () => markerRoot},
        readTextWithEtag, writeText, fixedFile, info);
    const flatpakCommands = [
        ['flatpak', 'remote-add', '--user', '--if-not-exists', 'flathub', 'https://dl.flathub.org/repo/flathub.flatpakrepo'],
        ['flatpak', 'install', '--user', '-y', '--noninteractive', 'flathub', 'org.chromium.Chromium'],
    ];
    try {
        for (const [scenario, initialStderr = '', detail] of [
            ['fresh'], ['installed'], ['installed after remote-add'], ['dry run'],
            ['host resolution', 'Error: Could not resolve host: dl.flathub.org\nCommand failed\n', 'No internet connection'],
            ['unknown service', 'Error: Name or service not known\nCommand failed\n', 'No internet connection'],
            ['DNS error', 'Error resolving “dl.flathub.org”\nCommand failed\n', 'No internet connection'],
            ['other error', 'Error: install failed\n  Remote refused the app\n', 'Remote refused the app'],
        ]) {
            const spawns = [];
            const checks = [];
            const warnings = [];
            const messages = [];
            let stderr = initialStderr;
            const flatpakGio = {Cancellable: Gio.Cancellable, SubprocessFlags: Gio.SubprocessFlags,
                Subprocess: {new(argv) {
                    spawns.push(argv);
                    const error = argv[1] === 'install' ? stderr : '';
                    return {
                        communicate_utf8_async(_input, cancellable, callback) {
                            assert(!cancellable.is_cancelled(), 'Chromium subprocess uses the live setup cancellable');
                            callback(this, null);
                        },
                        communicate_utf8_finish: () => [true, null, error],
                        get_successful: () => !error,
                    };
                }}};
            const flatpakGate = makeGate(gateClass({Gio: flatpakGio, io, CHROMIUM_FLATPAK_ID,
                recordInstalledFlatpaks: markers.recordInstalledFlatpaks,
                findFlatpakChromium({appId}) {
                    assert(appId === CHROMIUM_FLATPAK_ID, 'the install guard checks for Chromium itself');
                    checks.push(spawns.length);
                    return scenario === 'installed' || (scenario === 'installed after remote-add' && spawns.length === 1);
                },
                console: {log: line => messages.push(line), warn: line => warnings.push(line), error: logError},
            }));
            Object.defineProperty(flatpakGate, 'dryRun', {value: scenario === 'dry run'});
            const flatpakDialog = Object.assign(new Pages(), makeDialog(), {_body: new CheckActor(), _gate: flatpakGate,
                dialogLayout: {}, _actions() {}, _effectiveChoices: () => ({...choices, quickShare: false, phone: false}),
                _flatpakChromiumPending: () => true, _pendingPackages: () => [], _wifiDirectStep: () => false,
                _loginScreen: () => false, _bootAnimation: () => false,
                _syncReady() { throw new Error('Flatpak alone must never wait for authentication'); },
            });
            await run(flatpakGate, flatpakDialog);
            const {requested, steps} = flatpakGate.captured;
            assert(flatpakDialog._page === 'done' && !requested.length &&
                steps[0].text === 'Installing Chromium for Glint…' && steps[0].pace === 60000 &&
                steps.map(step => step.name).join() === 'flatpak-chromium,themes,andromeda',
            'Chromium is a user-session progress step with a 60-second time constant');
            const expected = ['dry run', 'installed'].includes(scenario) ? []
                : scenario === 'installed after remote-add' ? flatpakCommands.slice(0, 1) : flatpakCommands;
            assert(JSON.stringify(spawns) === JSON.stringify(expected),
                `${scenario}: run exactly the Flatpak commands needed`);
            const expectedChecks = scenario === 'dry run' ? '' : scenario === 'installed' ? '0' : '0,1';
            assert(checks.join() === expectedChecks, `${scenario}: check for Chromium before remote-add and before install`);
            assert((await markers.readInstalledFlatpaks()).join() === (scenario === 'fresh' ? CHROMIUM_FLATPAK_ID : '') &&
                GLib.file_test(marker, GLib.FileTest.EXISTS) === (scenario === 'fresh'),
            `${scenario}: only a fresh successful install writes the marker`);
            assert(flatpakGate.events.includes('refresh-glint') === ['fresh', 'installed', 'installed after remote-add'].includes(scenario),
                `${scenario}: refresh Glint when Chromium is ready`);
            if (scenario === 'dry run') {
                assert(flatpakCommands.every(argv => messages.includes(`Andromeda setup: would run ${argv.join(' ')}`)),
                    'dry run logs both commands without spawning them');
            }
            if (stderr) {
                const [item] = flatpakDialog._result.items;
                assert(item.title === "Chromium wasn't installed" && warnings.length === 1 && item.detail === detail,
                `${scenario}: Done reports the network problem or last stderr line`);
                const other = {title: "The login screen wasn't set up", detail: 'Fixture', steps: ['login'], packages: []};
                flatpakDialog._result.items.push(other);
                flatpakDialog._donePage();
                const retry = flatpakDialog._body.children.find(child => child.style_class === 'andromeda-setup-rows')
                    .children[0].child.children.find(child => child.label === 'Try again');
                stderr = '';
                const eventsBefore = flatpakGate.events.length;
                await run(flatpakGate, flatpakDialog, retry.activate);
                assert(flatpakGate.captured.steps.map(step => step.name).join() === 'flatpak-chromium' &&
                    flatpakGate.events.slice(eventsBefore).join() === 'refresh-glint' &&
                    JSON.stringify(spawns.slice(2)) === JSON.stringify(flatpakCommands) &&
                    (await markers.readInstalledFlatpaks()).join() === CHROMIUM_FLATPAK_ID &&
                    flatpakDialog._result.items.length === 1 && flatpakDialog._result.items[0] === other,
                'Try again reruns only Chromium, records and refreshes it, and preserves other failures');
            }
            GLib.unlink(marker);
        }
    } finally {
        GLib.unlink(marker);
        GLib.rmdir(`${markerRoot}/andromeda`);
        GLib.rmdir(markerRoot);
    }
    print('Setup: Flatpak Chromium commands, dry run, ownership marker, failure details and scoped retry PASS');

    const setupCalls = [];
    const combined = makeGate(gateClass({
        adminArgv: (_path, action, ...flags) => {
            setupCalls.push([action, ...flags]);
            return fake(['STEP wifi-direct', 'OK wifi-direct', 'STEP login', 'OK login',
                'STEP packages', 'OK packages', 'STEP plymouth', 'OK plymouth']);
        },
    }));
    const wifiStatus = {installed: true, dropIn: false, optionalSetupGrant: true, granted: false,
        dropInRestore: true, manualInstall: false, packageReason: null, reason: null};
    const all = Object.assign(new Pages(), makeDialog(), {
        _body: new CheckActor(), _gate: combined, _dotPages: ['welcome'], _settings: assistantSettings, _choices: {...choices},
        _checks: {magicAvailable: true, phone: {available: true}, loginAvailable: true, firewall: inactiveFirewall,
            bootAvailable: true, packagesAvailable: true},
        _adminStatus: {wifiDirect: wifiStatus}, _wifiDirectStep: Pages.prototype._wifiDirectStep,
        _wifiDirectReason: 'Reinstall Andromeda to repair fast transfers',
    });
    const wifiCheck = PhoneDialog.prototype._checkWifiDirect.call(all, new Gio.Cancellable());
    probes.at(-1).resolve(wifiStatus);
    await wifiCheck;
    assert(all._wifiDirectStep(), 'Setup schedules Wi-Fi Direct for a packaged helper with a missing drop-in');
    all._readyPage();
    assert(labelsIn(all._body).includes(
        "You'll enter your password once to set up Andromeda and grant Swoop Share Wi-Fi Direct access. Setup does not restart your computer."),
    'Ready announces the Wi-Fi Direct grant when restoring a packaged drop-in');
    const readyWithoutWifi = Object.assign(new Pages(), all, {_wifiDirectStep: () => false});
    for (const bootAvailable of [true, false]) {
        readyWithoutWifi._body = new CheckActor();
        readyWithoutWifi._checks = {...all._checks, bootAvailable, bootReason: 'Only available on Fedora, Ubuntu and CachyOS'};
        readyWithoutWifi._readyPage();
        const note = bootAvailable
            ? "You'll enter your password once, to set up the login screen, boot animation and the apps Andromeda needs. Setup does not restart your computer."
            : "You'll enter your password once to set up the login screen and the apps Andromeda needs. Setup does not restart your computer.";
        assert(labelsIn(readyWithoutWifi._body).includes(note), 'Ready uses the password note for boot animation availability');
    }
    await run(combined, all);
    assert(setupCalls.length === 1 && setupCalls[0].join(' ') ===
        'setup --wifi-direct --login --packages=tesseract,chromium --plymouth hide-volume=false' &&
        combined.captured.steps[0].text === 'Setting up Swoop Share' &&
        combined.captured.reported.has('wifi-direct') && !all._result.items.length,
    'One setup helper call restores Wi-Fi Direct with --wifi-direct and runs the other admin steps');
    const firewallCalls = [];
    const firewallGate = makeGate(gateClass({adminArgv: (_path, action, ...args) => {
        firewallCalls.push([action, ...args].join(' '));
        return firewallCalls.length === 1
            ? fake(['STEP login', 'OK login', 'STEP firewall', 'FAIL firewall denied',
                'STEP packages', 'OK packages', 'STEP plymouth', 'OK plymouth'])
            : fake(['STEP firewall', 'OK firewall']);
    }}));
    const firewallDialog = Object.assign(makeDialog(true), {_firewallStep: () => ['phone', 'share']});
    await run(firewallGate, firewallDialog);
    const [firewallFailure] = firewallDialog._result.items;
    assert(firewallGate.captured.steps[1].text === 'Opening the firewall' && firewallGate.captured.steps[1].weight === 500 &&
        firewallFailure.title === "The firewall wasn't opened" && firewallFailure.detail === 'denied',
    'The firewall helper protocol provides a retryable failure and weighted progress');
    await run(firewallGate, firewallDialog, () => firewallGate.restart(firewallDialog, [firewallFailure]));
    assert(firewallCalls.join('|') ===
        'setup --login --firewall=phone,share --packages=tesseract,chromium --plymouth hide-volume=false|' +
        'setup --firewall=phone,share hide-volume=false' && !firewallDialog._result.items.length,
    'Setup keeps the firewall flags in order and reuses them on a scoped retry');
    print('Setup: independent helper reports, scoped retries, startup, timeout, rerun and locked settings PASS');

    let filesApp = null;
    const filesSpawns = [];
    const FilesGate = gateClass({
        Shell: {AppSystem: {get_default: () => ({lookup_app: id => {
            assert(id === 'org.gnome.Nautilus.desktop', 'Files lookup uses its desktop app ID');
            return filesApp;
        }})}},
        GLib: {find_program_in_path: () => '/bin/nautilus'},
        Gio: {Subprocess: {new: argv => filesSpawns.push(argv)}, SubprocessFlags: Gio.SubprocessFlags},
    });
    const filesGate = new FilesGate({}, {}, {});
    assert(filesGate._refreshFiles({}) === null && !filesSpawns.length, 'an unknown Files app cannot be stopped');
    filesApp = {get_windows: () => [{}]};
    assert(filesGate._refreshFiles({}) === "Close and reopen Files to see Andromeda's additions." &&
        !filesSpawns.length, 'an open Files window gets the Done note without a quit request');
    filesApp.get_windows = () => [];
    filesGate._refreshFiles({dryRun: true});
    assert(!filesSpawns.length && filesGate._refreshFiles({}) === null && filesSpawns[0].join() === 'nautilus,-q',
        'only a real run with no Files windows requests a quit');

    const sources = new Map();
    let nextSource = 1;
    const addSource = (_priority, callback) => {
        const id = nextSource++;
        sources.set(id, callback);
        return id;
    };
    const dispatch = id => {
        const callback = sources.get(id);
        sources.delete(id);
        callback();
    };
    const main = {sessionMode: {currentMode: 'user'}, panel: {addToStatusArea() {}},
        layoutManager: {disconnectObject() {}}};
    class Button {
        show() { this.visible = true; }
        hide() { this.visible = false; }
        destroy() { this.destroyed = true; }
    }
    let opened = 0;
    class Dialog {
        constructor(_state, gate) { this.gate = gate; }
        connectObject(_signal, callback) { this.onDestroy = callback; }
        open() { opened++; return true; }
        popModal() { this.popped = true; }
        destroy() { this.gate.cancel(); this.destroyed = true; this.onDestroy(); }
    }
    const sessionGateClass = main => new Function('Gio', 'GLib', 'Main', 'SetupButton', 'SetupDialog', 'MessageTray', 'isUserSession',
        `let notifiedThisRun = false;\n${gateSource}`)(Gio,
        new Proxy(GLib, {get(target, key) {
            return {idle_add: addSource, timeout_add: (priority, _ms, callback) => addSource(priority, callback),
                source_remove: id => sources.delete(id)}[key] ?? target[key];
        }}), main, Button, Dialog, {NotificationDestroyedReason: {SOURCE_CLOSED: 0}}, isUserSession);
    const SessionGate = sessionGateClass(main);
    const sessionGate = new SessionGate({}, {get_string: () => 'ready', connectObject() {}, disconnectObject() {}}, {});
    let notifications = 0;
    sessionGate._notify = () => {
        notifications++;
        sessionGate._source = {addNotification() {}, destroy() { sessionGate._source = null; }};
        return {connectObject() {}, addAction() {}};
    };
    sessionGate.enable();
    dispatch(sessionGate._notificationIdle);
    assert(sessionGate._panel.visible && notifications === 1, 'user mode must show the pill and notify once');
    sessionGate._queueDialog();
    main.sessionMode.currentMode = 'unlock-dialog';
    dispatch(sessionGate._openTimeout);
    assert(!opened && !sessionGate._dialog, 'a queued open must recheck the mode even before the updated listener runs');
    main.sessionMode.currentMode = 'user';
    sessionGate._queueDialog();
    main.sessionMode.currentMode = 'unlock-dialog';
    sessionGate.syncSessionMode();
    sessionGate._queueDialog();
    assert(!sessionGate._panel.visible && !sessionGate._openTimeout && !sources.size && !opened,
        'locking must remove pending opens and make new dialog requests no-ops');
    for (const [started, dryRun] of [[false, false], [true, true], [true, false]]) {
        main.sessionMode.currentMode = 'user';
        sessionGate.syncSessionMode();
        sessionGate._queueDialog();
        dispatch(sessionGate._openTimeout);
        const dialog = sessionGate._dialog;
        let killed = false;
        const operation = {dialog, started, dryRun, cancellable: new Gio.Cancellable(), waits: new Map(),
            process: {force_exit() { killed = true; }}, timeline: new Timeline()};
        operation.timeline.start();
        sessionGate._operation = operation;
        const waiting = sessionGate._delay(operation, 60000);
        main.sessionMode.currentMode = 'unlock-dialog';
        sessionGate.syncSessionMode();
        const preserved = started && !dryRun;
        assert(!sessionGate._panel.visible && (preserved
            ? sessionGate._operation === operation && sessionGate._dialog === dialog &&
                !operation.cancellable.is_cancelled() && operation.timeline.running && !killed
            : !sessionGate._operation && !sessionGate._dialog && dialog.destroyed && dialog.popped &&
                operation.cancellable.is_cancelled() && !operation.timeline && !operation.waits.size && killed),
        'lock must cancel authentication and fake steps, but preserve real Applying work');
        main.sessionMode.currentMode = 'user';
        sessionGate.syncSessionMode();
        assert(sessionGate._panel.visible && notifications === 1, 'unlock must restore the pill without notifying again');
        if (preserved)
            sessionGate.destroy();
        await waiting;
    }
    assert(!sources.size && !sessionGate._dialog && !sessionGate._panel && !sessionGate._operation,
        'disable must release even preserved real work and every queued source');
    assert(!/^import .*from '(?!gi:\/\/(?:Gio|GLib)')/m.test(source('lib/compatibility.js')),
        'compatibility must import only Gio and GLib');
    const directory = GLib.dir_make_tmp('andromeda-setup-test-XXXXXX');
    try {
        GLib.file_set_contents(`${directory}/test.gschema.xml`, `<schemalist>
            <schema id="org.gnome.Andromeda.SetupTest" path="/org/gnome/andromeda-setup-test/">
                <key name="setup-stage" type="s"><default>'new'</default></key>
                <key name="setup-choices" type="s"><default>''</default></key>
                <key name="assistant" type="s"><default>''</default></key>
                <key name="themed-icons" type="b"><default>false</default></key>
                <key name="cursor-theme-original" type="s"><default>''</default></key>
                <key name="desktop-icons-enabled" type="b"><default>false</default></key>
                <key name="files-computer-enabled" type="b"><default>true</default></key>
                <key name="status-icons-hide-volume" type="b"><default>false</default></key>
                ${Object.entries(defaults).map(([key, value]) => typeof value === 'string'
                    ? `<key name="${key}" type="s"><default>'${value}'</default></key>`
                    : `<key name="${key}" type="b"><default>${value}</default></key>`).join('')}
            </schema></schemalist>`);
        Gio.Subprocess.new(['glib-compile-schemas', '--strict', directory], Gio.SubprocessFlags.NONE).wait_check(null);
        const schema = Gio.SettingsSchemaSource.new_from_directory(directory, null, false)
            .lookup('org.gnome.Andromeda.SetupTest', false);
        const backend = Gio.memory_settings_backend_new();
        const stored = new Gio.Settings({settings_schema: schema, backend});
        const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface', backend});
        const cursor = () => desktop.get_string('cursor-theme');
        const cursorEvents = [];
        let blockedKey = 'setup-stage';
        let helperArgv;
        function MemorySettings(params) {
            const settings = new Gio.Settings({...params, backend});
            settings.is_writable = key => key !== blockedKey;
            return settings;
        }
        MemorySettings.sync = () => { throw new Error('Gio.Settings.sync() blocks Shell until dconf answers'); };
        const memoryGio = new Proxy(Gio, {get(target, key) {
            if (key === 'Settings')
                return MemorySettings;
            if (key === 'Subprocess') {
                return {new: (_argv, flags) => {
                    cursorEvents.push(`launch ${cursor()}`);
                    return Gio.Subprocess.new(helperArgv, flags);
                }};
            }
            return target[key];
        }});
        const filesCalls = [];
        let cursorInstalled = false;
        const filesGLib = new Proxy(GLib, {get(target, key) {
            return key === 'file_test' ? file => file === '/usr/share/icons/Andromeda/cursor.theme' && cursorInstalled
                : target[key];
        }});
        desktop.set_string('cursor-theme', 'SetupTestCursor');
        const failInstall = () => { filesCalls.push('stash'); throw new Error('Simulated Files integration failure'); };
        const syncDesktop = (_path, enabled) => { filesCalls.push(enabled ? 'home-on' : 'home-off'); return true; };
        const syncFilesComputer = (path, enabled) => {
            assert(path === '/extension' && enabled, 'Setup installs the Computer provider from the extension path');
            filesCalls.push('computer');
            return true;
        };
        let watchCursor = () => null;
        const soundCalls = [];
        const soundCancellable = new Gio.Cancellable();
        const failSound = (path, settings, cancellable) => {
            soundCalls.push({path, cancellable});
            assert(settings === stored, 'sound setup receives the extension settings');
            throw new Error('Simulated sound theme installation failure');
        };
        const MemoryGate = gateClass({Gio: memoryGio, GLib: filesGLib, setupSoundTheme: failSound,
            whenStored: (...args) => watchCursor(...args),
            syncDesktop, syncFilesComputer, installStash: failInstall});
        const writer = new MemoryGate({path: '/extension'}, stored, {});
        const choices = normalizeChoices({phone: false, webSuggestions: true, toteScripts: false, quickShareVisibility: 'everyone'});
        const items = [];
        let failed = false;
        try {
            await writer._writeChoices(choices, false, items);
        } catch (_error) {
            failed = true;
        }
        assert(failed && !soundCalls.length && !stored.get_boolean('drawer-web-suggestions') &&
            !stored.get_boolean('drawer-web-suggestions-asked') &&
            stored.get_string('setup-choices') === '' && stored.get_string('setup-stage') === 'new',
        'a failed state write reverts all option writes');
        blockedKey = null;
        await writer._writeChoices(choices, false, items, soundCancellable);
        const saved = JSON.parse(stored.get_string('setup-choices'));
        assert(!stored.get_boolean('themed-icons') && stored.get_boolean('drawer-web-suggestions') &&
            stored.get_boolean('drawer-web-suggestions-asked') &&
            !stored.get_boolean('phone-enabled') && !stored.get_boolean('phone-files-enabled') &&
            stored.get_string('setup-stage') === 'finished' && soundCalls.length === 1 &&
            soundCalls[0].path === '/extension' && soundCalls[0].cancellable === soundCancellable &&
            saved.look === 'auto' && saved.quickShareVisibilityPending === 'everyone',
        'Setup saves pending Quick Share visibility with the finished stage and survives a sound theme install failure');
        assert(desktop.get_string('cursor-theme') === 'SetupTestCursor' && !stored.get_user_value('cursor-theme-original'),
            'setup preserves the current cursor when Andromeda is absent');
        cursorInstalled = true;
        assert(writer._selectCursorTheme() === true && !writer._selectCursorTheme(), 'cursor selection reports actual changes');
        assert(desktop.get_string('cursor-theme') === 'Andromeda' &&
            stored.get_string('cursor-theme-original') === 'SetupTestCursor',
        'setup saves the original cursor once even when run again');
        stored.set_boolean('desktop-icons-enabled', true);
        stored.reset('drawer-web-suggestions-asked');
        desktop.set_string('cursor-theme', 'AnotherCursor');
        blockedKey = 'setup-stage';
        await writer._writeChoices({...choices, toteScripts: true, webSuggestions: false, quickShareVisibility: 'hidden'}, true, items);
        assert(filesCalls.join() === 'home-off,computer,home-on,computer,stash' &&
            items.length === 2 && stored.get_string('setup-stage') === 'finished' &&
            soundCalls.length === 1 && desktop.get_string('cursor-theme') === 'AnotherCursor',
            'rerun saves choices and refreshes Files integrations without reinstalling themes');
        assert(!stored.get_boolean('drawer-web-suggestions') && stored.get_boolean('drawer-web-suggestions-asked'),
            'rerun records the Web suggestions opt-out and suppresses the drawer prompt');
        assert(JSON.parse(stored.get_string('setup-choices')).quickShareVisibilityPending === 'hidden',
            'saving a rerun replaces the pending visibility with the new choice');
        stored.set_string('assistant', 'claude');
        await writer._writeChoices({...choices, quickShare: false}, true, items);
        assert(!Object.hasOwn(JSON.parse(stored.get_string('setup-choices')), 'quickShareVisibilityPending') &&
            stored.get_string('assistant') === 'claude',
            'turning off Quick Share on rerun clears pending visibility and preserves the migration value');
        stored.reset('assistant');
        writer._enabled = true;
        writer._turnOn = async () => {};
        writer._delay = () => Promise.resolve();
        writer._refreshFiles = () => null;
        const cursorDialog = (step = 'login', rerun = false) => {
            blockedKey = null;
            cursorEvents.length = 0;
            desktop.set_string('cursor-theme', 'SetupTestCursor');
            stored.reset('cursor-theme-original');
            stored.reset('setup-stage');
            helperArgv = fake([`STEP ${step}`, `OK ${step}`]);
            return Object.assign(makeDialog(rerun), {
                _loginScreen: () => step === 'login', _bootAnimation: () => step === 'plymouth',
                _pendingPackages: () => [], _effectiveChoices: () => ({...choices, quickShare: false}),
            });
        };
        const cursorTitle = "The cursor theme wasn't selected";
        const originalCursor = () => stored.get_user_value('cursor-theme-original')?.deep_unpack();
        const first = cursorDialog();
        await run(writer, first);
        assert(first._page === 'done' && cursorEvents.join() === 'launch Andromeda' &&
            cursor() === 'Andromeda' && originalCursor() === 'SetupTestCursor' &&
            !first._result.items.some(item => item.title === cursorTitle),
        'first-run login launches after selecting the cursor and keeps it on Done without a warning');

        for (const [step, rerun, retry] of [['plymouth', false, false], ['login', true, false], ['login', false, true]]) {
            const dialog = cursorDialog(step, rerun);
            const start = retry ? () => writer.restart(dialog, [{steps: ['login'], packages: []}]) : undefined;
            await run(writer, dialog, start);
            assert(dialog._page === 'done' && cursorEvents.join() === 'launch SetupTestCursor' &&
                cursor() === (rerun || retry ? 'SetupTestCursor' : 'Andromeda'),
            'setup without login selects the cursor only with choices, while reruns and Try again leave it alone');
        }

        for (const argv of [[`${directory}/missing-helper`], fake([], 126), fake([], 127)]) {
            const dialog = cursorDialog();
            helperArgv = argv;
            await run(writer, dialog);
            assert(dialog._page === 'done' && stored.get_string('setup-stage') === 'finished' &&
                cursorEvents.join() === 'launch Andromeda' &&
                cursor() === 'Andromeda' && originalCursor() === 'SetupTestCursor',
            'a helper launch failure or dismissed authentication still turns on and keeps the cursor');
        }

        // The login helper reads what dconf has stored, so it starts after that.
        const {_delay} = writer;
        for (const end of ['stored', 'late', 'back', 'locked']) {
            const dialog = cursorDialog();
            let finishSave;
            let updates = 0;
            dialog._syncReady = () => updates++;
            watchCursor = (settings, done) => {
                assert(settings === stored && cursor() === 'Andromeda', 'the wait starts after the cursor is written');
                finishSave = done;
                return () => cursorEvents.push('stop');
            };
            writer._delay = (operation, ms) => ms === 5000 ? MemoryGate.prototype._delay.call(writer, operation, end === 'late' ? 20 : ms)
                : _delay(operation, ms);
            if (end === 'locked')
                blockedKey = 'cursor-theme';
            const applying = run(writer, dialog);
            if (end === 'locked') {
                await applying;
                assert(cursorEvents.join() === 'launch SetupTestCursor', 'an unchanged cursor has nothing to wait for');
            } else {
                for (let i = 0; i < 5; i++)
                    await Promise.resolve();
                assert(!cursorEvents.length && dialog._auth === 'waiting' && updates === 1,
                    `${end}: the helper waits for dconf to store the cursor, and Back can cancel`);
                const {waits} = writer.captured;
                assert(waits.size === 1, `${end}: the wait has a time limit`);
                if (end === 'stored')
                    finishSave();
                else if (end === 'back')
                    writer.cancel();
                assert(waits.size === (end === 'late' ? 1 : 0), `${end}: nothing is left of the time limit`);
                await applying;
                assert(cursorEvents.join() === (end === 'back' ? 'stop' : 'stop,launch Andromeda') &&
                    cursor() === (end === 'back' ? 'SetupTestCursor' : 'Andromeda') &&
                    stored.get_string('setup-stage') === (end === 'back' ? 'ready' : 'finished'),
                `${end}: the helper starts after the wait, or never after Back`);
            }
        }
        watchCursor = () => null;
        writer._delay = _delay;

        for (const changedByUser of [false, true]) {
            const dialog = cursorDialog();
            helperArgv = ['/bin/cat'];
            const applying = run(writer, dialog);
            assert(cursorEvents.join() === 'launch Andromeda', 'helper is pending after early selection');
            if (changedByUser)
                desktop.set_string('cursor-theme', 'AnotherCursor');
            writer.cancel();
            await applying;
            assert(cursor() === (changedByUser ? 'AnotherCursor' : 'SetupTestCursor') &&
                originalCursor() === (changedByUser ? 'SetupTestCursor' : undefined) &&
                stored.get_string('setup-stage') === 'ready',
            'cancel restores the cursor and clears its saved value only when the cursor is still Andromeda');
        }

        {
            const dialog = cursorDialog();
            desktop.reset('cursor-theme');
            helperArgv = ['/bin/cat'];
            const applying = run(writer, dialog);
            writer.cancel();
            await applying;
            assert(desktop.get_user_value('cursor-theme') === null && originalCursor() === undefined,
                'cancel puts an unset cursor back to following the default');
        }

        const locked = cursorDialog();
        blockedKey = 'cursor-theme';
        await run(writer, locked);
        const warnings = locked._result.items.filter(item => item.title === cursorTitle);
        assert(locked._page === 'done' && cursorEvents.join() === 'launch SetupTestCursor' &&
            warnings.length === 1 && warnings[0].detail === 'Could not select the Andromeda cursor theme',
        'cursor selection failure allows setup to continue and reports the same failure once');

        const dry = cursorDialog();
        Object.defineProperty(writer, 'dryRun', {value: true});
        await run(writer, dry);
        assert(dry._page === 'done' && cursorEvents.every(event => !event.startsWith('launch')) &&
            cursor() === 'Andromeda' && originalCursor() === 'SetupTestCursor',
        'the dry run still saves the cursor while simulating the helper');
    } finally {
        for (const name of ['test.gschema.xml', 'gschemas.compiled'])
            Gio.File.new_for_path(`${directory}/${name}`).delete(null);
        Gio.File.new_for_path(directory).delete(null);
    }

    const makeDoneDialog = (gate, {rerun = false, startFailed = false, installed = ['login', 'plymouth']} = {}) => {
        const dialog = Object.assign(new Pages(), {_gate: gate, _rerun: rerun, dialogLayout: {}, mapped: true,
            _result: {items: [], startFailed, installed: new Set(installed)},
            setInitialKeyFocus(actor) { this.initialFocus = actor; },
            _cancelAuthentication() { this._gate?.cancel(); },
            close() { this.closed = true; },
            open() { throw new Error('The Done card must not reopen'); },
            connectObject(signal, callback, owner) {
                assert(signal === 'closed' && owner === gate && !this.onClosed, 'the gate connects closed once');
                this.onClosed = callback;
            },
            finishClose() {
                this.onClosed?.();
                delete this.onClosed;
                this.destroyed = true;
                this._cancelAuthentication();
            },
            _showPage(page) {
                this._restarting = false;
                this._page = page;
                this._body = new CheckActor();
                this._footer = new CheckActor();
                this._donePage();
            }});
        dialog._showPage('done');
        return dialog;
    };
    const footerActions = dialog => dialog._footer.children.filter(button => button.label);
    const checkFirstInstallActions = dialog => {
        const actions = footerActions(dialog);
        const [later, restart] = actions;
        assert(actions.length === 2 && later.label === 'Later' && !later.style_class.includes('andromeda-setup-primary') &&
            later.reactive && later.can_focus && restart.label === 'Restart now' &&
            restart.style_class.includes('andromeda-setup-primary') && restart.reactive && restart.can_focus &&
            dialog.initialFocus === restart && restart.hasKeyFocus,
        'first-install Done offers Later alongside the focused primary Restart now');
        return {later, restart};
    };
    const escape = {type: () => setupClutter.EventType.KEY_PRESS, get_key_symbol: () => setupClutter.KEY_Escape};
    for (const [state, body] of [
        [{}, 'Restart your computer to finish, so the login screen, boot animation and open apps all use Andromeda. Save your work in open apps first.'],
        [{installed: ['login']}, 'Restart your computer to finish, so the login screen and open apps use Andromeda. Save your work in open apps first.'],
        [{installed: ['plymouth']}, 'Restart your computer to finish, so the boot animation and open apps use Andromeda. Save your work in open apps first.'],
        [{installed: []}, 'Restart your computer to finish, so open apps use Andromeda. Save your work in open apps first.'],
        [{startFailed: true}, 'Restart to finish setting up. Save your work in open apps first.'],
        [{rerun: true}, 'Your changes are saved.'],
    ]) {
        const dialog = makeDoneDialog(null, state);
        if (state.rerun) {
            const actions = footerActions(dialog);
            const [done] = actions;
            assert(actions.length === 1 && done.label === 'Done' &&
                done.style_class.includes('andromeda-setup-primary') && dialog.initialFocus === done && done.hasKeyFocus,
            'rerun has a single focused primary action, Done');
        } else {
            const {later} = checkFirstInstallActions(dialog);
            later.activate();
            assert(dialog.closed, 'Later dismisses the first-install Done page');
        }
        assert(dialog._body.children.some(({text, styleClass}) => styleClass === 'andromeda-setup-body' && text === body),
            'Done shows the body for the setup result');
        const escapeDialog = makeDoneDialog(null, state);
        assert(escapeDialog._onKey(escape) === setupClutter.EVENT_STOP && escapeDialog.closed,
            'Escape dismisses the Done page');
    }

    const denied = 'org.freedesktop.DBus.Error.AccessDenied';
    for (const {logindError, teardown, others = false} of [
        {},
        {others: true},
        {logindError: denied},
        {logindError: denied, teardown: 'fade'},
        {logindError: denied, teardown: 'request'},
        {others: true, teardown: 'question'},
    ]) {
        const calls = [];
        const bus = (name, error) => ({
            call(service, path, iface, method, params, replyType, flags, timeout, cancellable, callback) {
                calls.push({name, service, path, iface, method, params, replyType, flags, timeout, cancellable, callback});
                callback?.(this, error);
            },
            call_finish(error) {
                if (error)
                    throw Gio.DBusError.new_for_dbus_error(error, 'Simulated reboot error');
            },
        });
        const asked = [];
        const RebootGate = gateClass({othersSignedIn: async (...args) => { asked.push(args); return others; },
            Gio: {DBus: {system: bus('system', logindError), session: bus('session')},
                DBusCallFlags: Gio.DBusCallFlags, Cancellable: Gio.Cancellable}});
        const gate = new RebootGate({}, {}, {});
        gate._enabled = true;
        let reboot;
        const request = gate._reboot.bind(gate);
        gate._reboot = operation => reboot = request(operation);
        const dialog = makeDoneDialog(gate);
        const {later, restart} = checkFirstInstallActions(dialog);
        restart.activate();
        assert(!restart.reactive && !restart.can_focus && !later.reactive && !later.can_focus &&
            dialog._onKey(escape) === setupClutter.EVENT_STOP && !dialog.closed && gate._operation,
        'Restart now, Later and Escape are all inert while the restart request is out');
        assert(asked.length === 1 && asked[0][1] === gate._operation.cancellable && !calls.length,
            'Restart now first asks whether other people are signed in');
        if (teardown === 'question') {
            gate._enabled = false;
            gate.cancel();
            await reboot;
            assert(!calls.length && !dialog.closed, 'teardown during the question restarts nothing');
            continue;
        }
        if (others) {
            await reboot;
            assert(dialog.closed && !calls.length, 'other people signed in skips logind and closes the card');
            dialog.finishClose();
            assert(calls.length === 1 && calls[0].service === 'org.gnome.SessionManager' && calls[0].method === 'Reboot',
                "GNOME's restart dialog asks instead");
            continue;
        }
        await Promise.resolve();
        const [logind] = calls;
        assert(calls.length === 1 && logind.name === 'system' && logind.service === 'org.freedesktop.login1' &&
            logind.path === '/org/freedesktop/login1' && logind.iface === 'org.freedesktop.login1.Manager' &&
            logind.method === 'Reboot' && logind.params.deep_unpack()[0] === false && logind.replyType === null &&
            logind.flags === Gio.DBusCallFlags.NONE && logind.cancellable === gate._operation.cancellable,
        'Restart now sends non-interactive Reboot to logind while the card stays open');
        if (teardown === 'request') {
            // What destroy() does to a pending operation.
            gate._enabled = false;
            gate.cancel();
            await reboot;
            assert(calls.length === 1 && logind.cancellable.is_cancelled() && !dialog.closed,
                'teardown during the logind request skips the fallback and leaves the card alone');
            continue;
        }
        await reboot;
        assert(dialog.closed && calls.length === 1, 'the card starts to close after the logind reply');
        if (teardown === 'fade')
            gate.cancel();
        dialog.finishClose();
        assert(dialog.closed && dialog.destroyed && !gate._operation, 'closing Done destroys it and ends the operation');
        if (!logindError || teardown === 'fade') {
            assert(calls.length === 1, 'logind success or teardown during the close fade skips the fallback');
            continue;
        }
        const [, session] = calls;
        assert(calls.length === 2 && session.name === 'session' && session.service === 'org.gnome.SessionManager' &&
            session.path === '/org/gnome/SessionManager' && session.iface === session.service &&
            session.method === 'Reboot' && session.params === null && session.replyType === null &&
            session.flags === Gio.DBusCallFlags.NONE && session.timeout === -1 &&
            session.cancellable === null && session.callback === null,
        'closed sends SessionManager.Reboot once without waiting for a reply');
    }
    print('Setup: atomic settings writes, Done actions, and reboot fallback PASS (memory settings and fake buses)');
    const extensionSource = source('extension.js');
    const staticImports = [...extensionSource.matchAll(/^import .* from '([^']+)';/gm)].map(match => match[1]);
    const stableImports = ['gi://GLib', 'gi://Gio', 'gi://St',
        'resource:///org/gnome/shell/extensions/extension.js', 'resource:///org/gnome/shell/ui/main.js',
        'resource:///org/gnome/shell/misc/extensionUtils.js', 'resource:///org/gnome/shell/misc/config.js',
        './lib/compatibility.js', './lib/animationScale.js', './lib/stockSessionFixes.js', './lib/uiGroupStop.js', './lib/cursorShake.js', './lib/reducedMotionHold.js',
        './lib/soundThemeWrapper.js', './lib/sessionMode.js', './lib/retiredWallpapers.js', './lib/motionJournal.js'];
    assert(staticImports.length === stableImports.length && staticImports.every(path => stableImports.includes(path)),
        'extension static imports must stay inside the stable gate boundary');
    const evaluate = new AsyncFunction('Extension', 'Main', 'Gio', 'GLib', 'St', 'Config', 'ExtensionState',
        'hardRequirementsMet', 'parsePretend', 'runChecks', 'importModule', 'moduleUrl', 'logError', 'AnimationScale', 'StockSessionFixes', 'UiGroupStop',
        'releaseGreeterSoundTheme', 'soundThemeWrapper', 'shouldDisableCursorShake',
        'enableReducedMotionHold', 'disableReducedMotionHold', 'holdReducedMotion', 'releaseReducedMotion', 'repairMotionJournal',
        'isUserSession', 'normalizeSessionMode', 'moveRetiredWallpapers',
        extensionSource.replace(/^import .*;\n/gm, '').replaceAll('import.meta.url', 'moduleUrl')
            .replaceAll('import(', 'importModule(').replace('export default class Andromeda', 'class Andromeda') +
            '\nreturn Andromeda;');
    const loadExtension = async ({stage = 'new', mode = 'user', legacy = false, blocked = false, noGdm = false, magic = true,
        missing = [], importFailure = null, startingUp = false, deferTray = false, deferSound = false, inPlace = false,
        deferRuntime = false} = {}) => {
        const imports = [];
        const checkModes = [];
        const soundCalls = [];
        const covers = [];
        const notifications = [];
        const errors = [];
        const trayImports = [];
        let finishSoundImport;
        let releaseRuntime;
        const runtimeReady = deferRuntime ? new Promise(resolve => { releaseRuntime = resolve; }) : null;
        const values = {'setup-stage': stage, 'setup-rerun-requested': false};
        const settings = {get_user_value: key => key === 'setup-stage' ? (stage === 'new' ? null : {})
            : key === 'magic-pointer-setup-done' && legacy ? {} : null,
        get_string: key => values[key], get_boolean: key => values[key] ?? true, get_double: () => 1,
        connect() { return 1; }, disconnect() {}, connectObject() {}, disconnectObject() {},
        set_string(key, value) { values[key] = value; return true; },
        set_boolean(key, value) { values[key] = value; return true; }};
        const listeners = new Map();
        const startupListeners = new Map();
        let nextHandler = 1;
        const signals = handlers => ({
            connect(_signal, callback) {
                const id = nextHandler++;
                handlers.set(id, {callback});
                return id;
            },
            disconnect(id) { handlers.delete(id); },
            connectObject(signal, callback, owner) {
                handlers.get(this.connect(signal, callback)).owner = owner;
            },
            disconnectObject(owner) {
                for (const [id, handler] of handlers) {
                    if (handler.owner === owner)
                        this.disconnect(id);
                }
            },
        });
        // A handler removed during an emission is skipped even if it was connected at the start.
        const emit = handlers => [...handlers.keys()].map(id => handlers.get(id)?.callback());
        const main = {sessionMode: {currentMode: mode,
            ...signals(listeners)},
            layoutManager: {_startingUp: startingUp,
                uiGroup: {add_style_class_name() {}, remove_style_class_name() {}},
                ...signals(startupListeners)},
            panel: {addToStatusArea() {}},
            messageTray: {add() {}}, extensionManager: {lookup: () => ({state: 1})}};
        const messageTray = {Urgency: {HIGH: 2}, Source: class {
            constructor(params) { Object.assign(this, params); }
            connectObject(_signal, callback) { this.onDestroy = callback; }
            addNotification(notification) { notifications.push(notification); }
            destroy() { this.destroyed = true; this.onDestroy(); }
        }, Notification: class {
            constructor(params) { Object.assign(this, params); }
        }};
        const gio = {File: Gio.File, Cancellable: Gio.Cancellable, Settings: function () { return settings; },
            SettingsSchemaSource: {new_from_directory: () => ({lookup() {}}), get_default() {}}};
        const glib = new Proxy(GLib, {get(target, key) {
            return {idle_add: addSource, source_remove: id => sources.delete(id)}[key] ?? target[key];
        }});
        class Extension {
            getSettings() { return settings; }
        }
        class SetupGate {
            enable() { this.started = true; this.syncSessionMode(); }
            openRerun() { this.reruns = (this.reruns ?? 0) + 1; }
            syncSessionMode() { this.visible = main.sessionMode.currentMode === 'user'; }
            destroy() { this.destroyed = true; }
        }
        class RuntimeFeature {
            enable() {}
            disable() {}
            destroy() {}
        }
        const feature = new RuntimeFeature();
        const runtime = {
            DesktopStartup: RuntimeFeature, SessionCleanup: RuntimeFeature, UnifiedMenus: RuntimeFeature,
            PowerSaverWatch: RuntimeFeature, PowerSaverAnimations: RuntimeFeature, LowBatterySaver: RuntimeFeature,
            hasBattery: () => true, WindowMenuAnchor: RuntimeFeature,
            PanelEdges: RuntimeFeature, TopBarTooltips: RuntimeFeature,
            glintAssistant, carryAssistantIntoGlint,
            wallpaperBlur: feature, sessionExit: feature, batteryModel: feature,
            clearWallpaperCache() {}, syncFilesComputer: () => true, removeGoogleDrive: async () => {}, removeMira: async () => {},
            trackHiddenPlayerWindows() {}, untrackHiddenPlayerWindows() {}, trackStockSlideshow: () => () => {},
            setAppColorIconSessionCheck() {}, queueStockAppColorIcons: async () => false,
        };
        const Gate = inPlace ? sessionGateClass(main) : SetupGate;
        const Andromeda = await evaluate(Extension, main, gio, glib,
            {Settings: {get: () => ({slow_down_factor: 1})},
                TextureCache: {get_default: () => ({connectObject() {}, disconnectObject() {}})}}, {PACKAGE_VERSION: '51.0'},
            {DEACTIVATING: 2}, hardRequirementsMet, parsePretend,
            ({sessionMode}) => {
                assert(sessionMode === main.sessionMode.currentMode, 'the extension must check the current session mode');
                checkModes.push(sessionMode);
                return {blocked: {gnome: blocked, packages: missing.length > 0, displayManager: noGdm && sessionMode !== 'gdm'},
                    missing, magicAvailable: magic};
            }, path => {
                imports.push(path);
                if (path === importFailure)
                    return Promise.reject(new Error('Simulated import failure'));
                if (path === 'resource:///org/gnome/shell/ui/messageTray.js') {
                    return deferTray ? new Promise(resolve => trayImports.push(() => resolve(messageTray)))
                        : Promise.resolve(messageTray);
                }
                const module = {SetupGate: Gate, ...runtime,
                    async syncBundledSoundTheme(_path, options) {
                        soundCalls.push(options.create === false ? 'sync-existing' : 'sync-create');
                    },
                    createGreeterCover: () => { covers.push(imports.length); return null; }};
                if (path === './setup/soundTheme.js' && deferSound)
                    return new Promise(resolve => { finishSoundImport = () => resolve(module); });
                return path === './lib/desktopStartup.js' && runtimeReady
                    ? runtimeReady.then(() => module) : Promise.resolve(module);
            }, root.get_child('extension.js').get_uri(), error => {
                errors.push(error);
                if (!importFailure)
                    throw error;
            }, AnimationScale, RuntimeFeature, RuntimeFeature, () => soundCalls.push('releaseGreeterSoundTheme'),
            {enable: () => soundCalls.push('wrapper.enable'), sync: () => soundCalls.push('wrapper.sync'),
                disable: () => soundCalls.push('wrapper.disable')}, shouldDisableCursorShake, () => {}, () => {},
            () => {}, () => {}, () => {}, isUserSession, normalizeSessionMode, moveRetiredWallpapers);
        const extension = new Andromeda();
        if (inPlace)
            extension._syncFeatures = () => {};
        else
            extension._enableFeatures = () => { extension.startedSynchronously = true; };
        return {extension, imports, checkModes, soundCalls, values, covers, listeners, startupListeners, notifications, errors,
            main, releaseRuntime, setMagicAvailable(available) { magic = available; }, setMode(mode) {
            main.sessionMode.currentMode = mode;
            return Promise.all(emit(listeners));
        }, async flushNotifications() {
            for (const id of [...sources.keys()])
                dispatch(id);
            await Promise.resolve();
        }, async releaseTray() {
            for (const release of trayImports.splice(0))
                release();
            await Promise.resolve();
        }, async releaseSound() {
            finishSoundImport();
            await Promise.resolve();
        }, finishStartup() {
            main.layoutManager._startingUp = false;
            emit(startupListeners);
        }};
    };
    let fixture = await loadExtension({stage: 'finished', blocked: true});
    fixture.extension.enable();
    assert(fixture.checkModes.join(',') === 'user', 'a blocked first enable must reuse the startup result');
    assert(!fixture.imports.length && !fixture.extension.startedSynchronously,
        'hard requirements must block runtime imports even after setup');
    await fixture.flushNotifications();
    assert(fixture.notifications[0]?.body.includes('GNOME 51 or later'), 'user mode must deliver the failure reason');
    fixture.extension.disable();
    const gdmReason = "Andromeda needs GDM as the login manager, because GNOME's lock screen only works with GDM.";
    for (const [failure, body] of [
        [{blocked: true}, 'Andromeda needs GNOME 51 or later.'],
        [{missing: ['dconf']}, 'Andromeda needs these packages: dconf.'],
        [{noGdm: true}, gdmReason],
        [{blocked: true, missing: ['dconf'], noGdm: true}, `Andromeda needs GNOME 51 or later. Andromeda needs these packages: dconf. ${gdmReason}`],
        [{importFailure: './lib/desktopStartup.js'}, "Andromeda couldn't start. See the system log for details."],
    ]) {
        fixture = await loadExtension({stage: 'finished', mode: 'unlock-dialog', ...failure});
        await fixture.extension.enable();
        assert(!fixture.notifications.length && !sources.size && !fixture.extension.startedSynchronously &&
            fixture.listeners.size === 1, 'a failure while locked must stay inactive and listen for unlock');
        assert(failure.importFailure ? fixture.errors.length === 1 : !fixture.imports.length,
            'requirements must prevent runtime imports and runtime import failures must be caught');
        // A rebase while locked must replace the listener without consuming the notification.
        fixture.extension.disable();
        assert(!fixture.listeners.size, 'disable before unlock must disconnect the failure listener');
        await fixture.extension.enable();
        await fixture.setMode('gdm');
        await fixture.flushNotifications();
        assert(!fixture.notifications.length, 'a pending failure must only notify in user mode');
        await fixture.setMode('user');
        await fixture.flushNotifications();
        const notice = fixture.notifications[0];
        assert(fixture.notifications.length === 1 && notice.title === 'Andromeda is turned off' &&
            notice.body === body && notice.urgency === 2 && notice.source.title === 'Andromeda' &&
            notice.source.iconName === 'computer-symbolic', 'unlock must deliver the original failure reason once');
        await fixture.setMode('unlock-dialog');
        await fixture.setMode('user');
        await fixture.flushNotifications();
        fixture.extension.disable();
        assert(notice.source.destroyed && !fixture.listeners.size && !sources.size,
            'disable must remove the failure source, listener and queued idle');
        await fixture.setMode('unlock-dialog');
        await fixture.extension.enable();
        await fixture.setMode('user');
        await fixture.flushNotifications();
        assert(fixture.notifications.length === 1, 'lock cycles and rebases must not repeat a delivered failure');
        fixture.extension.disable();
    }
    fixture = await loadExtension({importFailure: './setup/setupGate.js'});
    const failingImport = fixture.extension.enable();
    await fixture.setMode('unlock-dialog');
    await failingImport;
    assert(fixture.errors.length === 1 && fixture.listeners.size === 1 && !fixture.notifications.length,
        'a runtime failure after locking must tear down setup and retain an unlock listener');
    await fixture.setMode('user');
    await fixture.flushNotifications();
    assert(fixture.notifications[0]?.body === "Andromeda couldn't start. See the system log for details.",
        'an asynchronous runtime failure must notify on unlock');
    fixture.extension.disable();
    fixture = await loadExtension({blocked: true, startingUp: true, mode: 'unlock-dialog', deferTray: true});
    fixture.extension.enable();
    await fixture.setMode('user');
    assert(!sources.size && fixture.startupListeners.size === 1, 'failures must wait for shell startup');
    await fixture.setMode('unlock-dialog');
    fixture.finishStartup();
    await fixture.flushNotifications();
    assert(!fixture.notifications.length && !sources.size, 'startup completion while locked must wait for unlock');
    await fixture.setMode('user');
    await fixture.flushNotifications();
    // Lock while the MessageTray import is pending, then unlock to retry delivery.
    await fixture.setMode('unlock-dialog');
    await fixture.releaseTray();
    assert(!fixture.notifications.length, 'delivery must recheck the mode after the notification import');
    await fixture.setMode('user');
    await fixture.flushNotifications();
    await fixture.releaseTray();
    assert(fixture.notifications.length === 1, 'a skipped delivery must still notify on the next unlock');
    fixture.extension.disable();
    fixture = await loadExtension({blocked: true, deferTray: true});
    fixture.extension.enable();
    await fixture.flushNotifications();
    fixture.extension.disable();
    await fixture.releaseTray();
    await fixture.setMode('user');
    assert(!fixture.notifications.length && !fixture.listeners.size && !fixture.startupListeners.size && !sources.size,
        'disable must suppress pending notification imports and later mode updates');
    print('Setup gate: deferred failure notifications, lock/startup races, rebases and teardown PASS');
    fixture = await loadExtension({startingUp: true});
    await fixture.extension.enable();
    assert(!sources.size && fixture.startupListeners.size === 1, 'sound sync waits for Shell startup with setup pending');
    fixture.extension._showTurnedOff('Sound sync startup test');
    assert(fixture.startupListeners.size === 2, 'the sound sync and failure notification each have a startup handler');
    fixture.finishStartup();
    await fixture.flushNotifications();
    fixture.finishStartup();
    await fixture.flushNotifications();
    assert(fixture.soundCalls.join() === 'sync-existing', 'startup sync runs once and only refreshes existing user copies');
    assert(!fixture.startupListeners.size && fixture.notifications.length === 1 &&
        fixture.notifications[0].body === 'Sound sync startup test', 'the sound sync leaves the startup notification working');
    fixture.extension.disable();
    await fixture.extension.enable();
    assert(sources.has(fixture.extension._soundThemeIdle), 'enable after startup queues sound sync immediately');
    fixture.extension.disable();
    assert(!sources.size, 'disable removes the pending sound idle');
    fixture = await loadExtension({startingUp: true});
    await fixture.extension.enable();
    fixture.extension.disable();
    fixture.finishStartup();
    assert(!fixture.startupListeners.size && !sources.size, 'disable disconnects the pending sound startup handler');
    const syncCalls = () => fixture.soundCalls.filter(call => call.startsWith('sync-'));
    for (const deferSound of [false, true]) {
        for (const disableWhileLocked of [false, true]) {
            fixture = await loadExtension({deferSound});
            await fixture.extension.enable();
            if (deferSound)
                await fixture.flushNotifications();
            await fixture.setMode('unlock-dialog');
            if (deferSound)
                await fixture.releaseSound();
            else
                await fixture.flushNotifications();
            assert(!syncCalls().length && fixture.listeners.size === 2,
                'a lock at the idle or during import makes sound sync wait for user mode alongside setup');
            await fixture.setMode('gdm');
            assert(!syncCalls().length && fixture.listeners.size === 2,
                'updates in non-user modes leave sound sync pending');
            if (disableWhileLocked)
                fixture.extension.disable();
            await fixture.setMode('user');
            await fixture.flushNotifications();
            assert(syncCalls().join() === (disableWhileLocked ? '' : 'sync-existing') &&
                fixture.listeners.size === (disableWhileLocked ? 0 : 1),
            'unlock runs the pending sound sync once and removes its listener, unless disabled');
            await fixture.setMode('unlock-dialog');
            await fixture.setMode('user');
            assert(syncCalls().length === (disableWhileLocked ? 0 : 1), 'further unlocks never repeat sound sync');
            if (!disableWhileLocked)
                fixture.extension.disable();
        }
    }
    fixture = await loadExtension({deferSound: true});
    await fixture.extension.enable();
    await fixture.flushNotifications();
    fixture.extension.disable();
    await fixture.releaseSound();
    assert(!syncCalls().length && !fixture.listeners.size, 'disable suppresses a pending sound import');
    print('Sound sync: independent startup handlers, lock retries and teardown PASS');
    fixture = await loadExtension();
    assert(!fixture.imports.length, 'fresh installs must not preload runtime');
    await fixture.extension.enable();
    assert(fixture.imports.join(',') === './setup/setupGate.js' && fixture.extension._setupGate.started,
        'fresh user installs must import only the setup gate');
    const setup = fixture.extension._setupGate;
    assert(fixture.listeners.size === 1, 'the setup gate must listen for session-mode changes');
    await fixture.setMode('unlock-dialog');
    assert(!setup.visible, 'locking must update the existing setup gate');
    await fixture.setMode('user');
    assert(setup.visible && fixture.extension._setupGate === setup && fixture.imports.length === 1,
        'unlocking must reuse the existing setup gate');
    fixture.extension.disable();
    assert(setup.destroyed && !fixture.extension._setupGate && !fixture.listeners.size,
        'disable must destroy a gated setup and disconnect session-mode changes');
    await fixture.setMode('user');
    assert(!fixture.extension._setupGate, 'session-mode changes after disable must not resurrect setup');
    for (const pendingStart of [false, true]) {
        fixture = await loadExtension({inPlace: true, deferRuntime: pendingStart, magic: false});
        const {extension} = fixture;
        await extension.enable();
        dispatch(extension._soundThemeIdle);
        const gate = extension._setupGate;
        gate._queueDialog();
        dispatch(gate._openTimeout);
        const dialog = gate._dialog;
        const cancellable = new Gio.Cancellable();
        dialog._page = 'applying';
        gate._operation = {dialog, started: true, dryRun: false, cancellable, waits: new Map()};
        fixture.values['setup-stage'] = 'finished';
        fixture.values['setup-choices'] = JSON.stringify({quickShareVisibility: 'everyone', quickShareVisibilityPending: 'everyone'});
        let writes = 0;
        let acknowledge;
        const reply = new Promise(resolve => { acknowledge = resolve; });
        extension.featureReady = async name => {
            assert(name === 'quick-share', 'resumed visibility waits for the Quick Share feature');
            return {_service: {setVisibility(visibility, token) {
                assert(visibility === 'everyone' && !token.is_cancelled() && fixture.main.sessionMode.currentMode === 'user',
                    'resume writes the saved choice after unlock with a fresh cancellable');
                writes++;
                return reply;
            }}};
        };
        gate._syncStage();
        const startup = pendingStart ? extension.startSetupRuntime(gate, cancellable) : null;
        await fixture.setMode('unlock-dialog');
        assert(dialog.destroyed && cancellable.is_cancelled() && !gate._operation && !extension._runtimeEnabled && !writes,
            'lock closes Applying and cancels the original operation after setup is finished');
        const unlock = fixture.setMode('user');
        fixture.releaseRuntime?.();
        await Promise.all([startup, unlock]);
        assert(sources.has(extension._retiredCleanupIdle), 'user runtime queues the retired data cleanup');
        dispatch(extension._retiredCleanupIdle);
        assert(extension._runtimeEnabled && !extension._setupGate && !gate._panel && !gate._dialog && !sources.size,
            'unlock starts the runtime with no setup pill or dialog');
        assert(fixture.soundCalls.filter(call => call === 'wrapper.enable').length === 1,
            'the canceled startup cannot enable the runtime a second time');
        await fixture.setMode('user');
        assert(writes === 1 && JSON.parse(fixture.values['setup-choices']).quickShareVisibilityPending === 'everyone',
            'resume sends visibility once and keeps it pending until the daemon acknowledges');
        acknowledge(true);
        await fixture.setMode('unlock-dialog');
        await fixture.setMode('user');
        const saved = JSON.parse(fixture.values['setup-choices']);
        assert(writes === 1 && !Object.hasOwn(saved, 'quickShareVisibilityPending') && saved.quickShareVisibility === 'everyone',
            'acknowledgment clears the pending flag and a later unlock does not repeat the write');
        assert(!extension._wantsFeature('magic-pointer', ['user']), 'Glint waits for a compatible engine');
        let glintSynced = false;
        extension._syncFeatures = () => { glintSynced = extension._wantsFeature('magic-pointer', ['user']); };
        fixture.setMagicAvailable(true);
        extension.refreshSetupGlint();
        assert(glintSynced, 'installing Chromium refreshes compatibility before syncing Glint');
        extension.disable();
    }
    print('Setup gate: pending Quick Share visibility survives a lock before startup and clears after acknowledgment PASS');
    for (const rerun of [false, true]) {
        fixture = await loadExtension({stage: rerun ? 'finished' : 'new', inPlace: true});
        const {extension, values} = fixture;
        await extension.enable();
        dispatch(extension._soundThemeIdle);
        const writes = [];
        extension.featureReady = async name => {
            if (name === undefined)
                return;
            assert(name === 'quick-share', 'setup visibility waits for Quick Share');
            return {_service: {setVisibility(visibility, cancellable) {
                return new Promise(resolve => writes.push({visibility, cancellable, acknowledge: resolve}));
            }}};
        };
        let previousRetry;
        let previousWrite;
        if (rerun) {
            values['setup-choices'] = JSON.stringify({quickShareVisibility: 'hidden', quickShareVisibilityPending: 'hidden'});
            previousRetry = extension._resumeSetupQuickShareVisibility();
            await Promise.resolve();
            previousWrite = writes.shift();
            assert(previousWrite.visibility === 'hidden' && extension._setupVisibilityCancellable === previousWrite.cancellable,
                'a retry of the earlier choice is in flight when the rerun opens');
            values['setup-rerun-requested'] = true;
            extension._syncSetupRerun();
            await extension._setupRerunPending;
        }
        const gate = rerun ? extension._setupRerunGate : extension._setupGate;
        if (!rerun)
            gate._queueDialog();
        dispatch(gate._openTimeout);
        const dialog = gate._dialog;
        const saved = JSON.stringify({quickShareVisibility: 'everyone', quickShareVisibilityPending: 'everyone'});
        values['setup-stage'] = 'finished';
        values['setup-choices'] = saved;
        gate._syncStage();
        if (!rerun)
            await extension.startSetupRuntime(gate, new Gio.Cancellable());
        const token = new Gio.Cancellable();
        const late = extension.setSetupQuickShareVisibility('everyone', token);
        await Promise.resolve();
        assert(writes.length === 1 && writes[0].cancellable === token, 'the original visibility write is pending');
        token.cancel();
        writes[0].acknowledge(true);
        assert(!await late && values['setup-choices'] === saved, 'a canceled write cannot clear the pending choice');
        dialog._page = 'done';
        dialog.destroy();
        await Promise.resolve();
        assert(!extension._setupGate && !extension._setupRerunGate && gate._enabled === false && writes.length === 2 &&
            writes[1].visibility === 'everyone' && !writes[1].cancellable.is_cancelled() && writes[1].cancellable !== token,
        'closing Done clears the gate and immediately retries visibility with a fresh cancellable');
        if (previousWrite) {
            assert(previousWrite.cancellable.is_cancelled(), 'closing Done cancels the in-flight retry of the earlier choice');
            previousWrite.acknowledge(true);
            await previousRetry;
            assert(values['setup-choices'] === saved && extension._setupVisibilityCancellable === writes[1].cancellable,
                'the earlier retry cannot clear the latest pending choice or its cancellable');
        }
        values['setup-choices'] = JSON.stringify({...JSON.parse(saved), look: 'dark'});
        writes[1].acknowledge(true);
        await fixture.setMode('user');
        const acknowledged = JSON.parse(values['setup-choices']);
        assert(!Object.hasOwn(acknowledged, 'quickShareVisibilityPending') && acknowledged.look === 'dark' && writes.length === 2,
            'the successful retry clears pending visibility and preserves other setup edits');
        extension.disable();
    }
    print('Setup gate: Done immediately retries the latest Quick Share visibility on first install and rerun PASS');
    {
        fixture = await loadExtension({stage: 'finished', inPlace: true});
        const {extension, values} = fixture;
        await extension.enable();
        dispatch(extension._soundThemeIdle);
        let acknowledge;
        const reply = new Promise(resolve => { acknowledge = resolve; });
        extension.featureReady = async () => ({_service: {setVisibility: () => reply}});
        values['setup-choices'] = JSON.stringify({quickShareVisibility: 'hidden', quickShareVisibilityPending: 'hidden'});
        const retry = extension._resumeSetupQuickShareVisibility();
        const cancellable = extension._setupVisibilityCancellable;
        assert(cancellable, 'the existing visibility retry is in flight before setup reruns');
        values['setup-rerun-requested'] = true;
        extension._syncSetupRerun();
        await extension._setupRerunPending;
        dispatch(extension._setupRerunGate._openTimeout);
        await fixture.setMode('unlock-dialog');
        assert(!extension._setupRerunGate && extension._setupVisibilityCancellable === cancellable && !cancellable.is_cancelled(),
            'locking finishes the rerun and preserves the in-flight visibility retry');
        acknowledge(true);
        await retry;
        extension.disable();
    }
    print('Setup gate: locking preserves an in-flight Quick Share visibility retry PASS');
    for (const [failure, page] of [[null, 'done'], [null, 'applying'], ['./lib/desktopStartup.js', 'done']]) {
        fixture = await loadExtension({importFailure: failure, inPlace: !failure});
        const extension = fixture.extension;
        await extension.enable();
        dispatch(extension._soundThemeIdle);
        const gate = extension._setupGate;
        if (!failure) {
            gate._queueDialog();
            dispatch(gate._openTimeout);
        }
        const dialog = gate._dialog;
        fixture.values['setup-stage'] = 'finished';
        gate._syncStage?.();
        let waiting = false;
        let ready;
        extension.featureReady = () => {
            waiting = true;
            return new Promise(resolve => { ready = resolve; });
        };
        let failed = false;
        const cancellable = new Gio.Cancellable();
        const startup = extension.startSetupRuntime(gate, cancellable).catch(() => { failed = true; });
        assert(fixture.listeners.size === 1 && extension._setupGate === gate,
            'turn-on keeps the setup mode watcher during runtime imports');
        if (!failure) {
            while (!waiting && !failed)
                await Promise.resolve();
            assert(waiting && extension._runtimeEnabled && gate._dialog === dialog,
                'features start with the setup dialog still open');
            ready();
        }
        await startup;
        assert(failed === Boolean(failure) && !gate.destroyed && !fixture.errors.length,
            'core load failure rejects to setup without running the normal runtime failure teardown');
        if (failure) {
            extension._resumeSetupQuickShareVisibility = () => { throw new Error('Runtime was not enabled'); };
            extension.finishSetup(gate);
            assert(gate.destroyed && !extension._setupGate, 'closing Done after a failed start retires the setup gate');
        } else {
            dialog._page = page;
            if (page === 'applying')
                gate._operation = {dialog, started: true, dryRun: false, cancellable, waits: new Map()};
            const runtime = extension._desktopStartup;
            const panelEdges = extension._panelEdges;
            await fixture.setMode('unlock-dialog');
            assert(dialog.popped && dialog.destroyed && !extension._setupGate && !gate._operation && !gate._enabled &&
                extension._runtimeEnabled && extension._desktopStartup === runtime && panelEdges && extension._panelEdges === panelEdges &&
                (page !== 'applying' || cancellable.is_cancelled()),
            'locking after turn-on closes the dialog, cancels Applying and keeps the runtime');
            const beforeUnlock = opened;
            await fixture.setMode('user');
            if (extension._retiredCleanupIdle)
                dispatch(extension._retiredCleanupIdle);
            assert(!extension._setupGate && opened === beforeUnlock && !sources.size &&
                extension._runtimeEnabled && extension._desktopStartup === runtime && extension._panelEdges === panelEdges,
            'unlocking after turn-on leaves setup closed and the runtime running');
        }
        extension.disable();
    }
    fixture = await loadExtension({mode: 'unlock-dialog'});
    await fixture.extension.enable();
    assert(!fixture.imports.length && !fixture.extension._setupGate && !fixture.extension.startedSynchronously,
        'an unfinished lock screen must stay stock');
    await fixture.setMode('user');
    assert(fixture.extension._setupGate?.visible && fixture.imports.join(',') === './setup/setupGate.js',
        'enable while locked must install the listener and show setup on unlock');
    fixture.extension.disable();
    fixture = await loadExtension();
    const lockingImport = fixture.extension.enable();
    await fixture.setMode('unlock-dialog');
    await lockingImport;
    assert(!fixture.extension._setupGate, 'locking during a pending import must not create a visible gate');
    await fixture.setMode('user');
    assert(fixture.extension._setupGate?.visible, 'unlock after a skipped import must create the gate');
    fixture.extension.disable();
    fixture = await loadExtension();
    const enabling = fixture.extension.enable();
    fixture.extension.disable();
    await enabling;
    assert(!fixture.extension._setupGate, 'disable during a pending gate import must suppress its callback');
    for (const legacy of [false, true]) {
        fixture = await loadExtension({stage: legacy ? 'new' : 'finished', legacy, magic: false});
        assert(fixture.imports.includes('./lib/desktopStartup.js'), 'finished and migrated users must preload DesktopStartup');
        assert(fixture.extension.enable() === undefined && fixture.extension.startedSynchronously,
            'finished user enable must patch DesktopStartup without yielding');
        assert(fixture.checkModes.join(',') === 'user', 'cold user enable must run compatibility checks once');
        assert(fixture.values['setup-stage'] === 'finished', 'existing feature state must migrate to finished');
        fixture.extension._runtimeEnabled = true;
        assert(!fixture.extension._wantsFeature('magic-pointer', ['user']) &&
            fixture.extension._wantsFeature('taskbar', ['user']), 'only Glint must obey its compatibility row');
        fixture.extension._runtimeEnabled = false;
        fixture.extension.disable();
        fixture.setMagicAvailable(true);
        fixture.extension.enable();
        assert(fixture.checkModes.join(',') === 'user,user' && fixture.extension._compatibility.magicAvailable,
            're-enable must use a fresh compatibility result');
        fixture.extension.disable();
    }
    fixture = await loadExtension({stage: 'finished'});
    const rerunExtension = fixture.extension;
    rerunExtension.enable();
    fixture.values['setup-rerun-requested'] = true;
    await fixture.setMode('unlock-dialog');
    rerunExtension._syncSetupRerun();
    assert(!rerunExtension._setupRerunPending && fixture.values['setup-rerun-requested'],
        'a request is held while the session is locked');
    await fixture.setMode('user');
    rerunExtension._syncSetupRerun();
    await rerunExtension._setupRerunPending;
    const rerunGate = rerunExtension._setupRerunGate;
    assert(rerunGate?.reruns === 1 && !fixture.values['setup-rerun-requested'] && !rerunExtension._setupGate &&
        fixture.values['setup-stage'] === 'finished', 'user mode consumes the request without re-entering the first-run gate');
    fixture.values['setup-rerun-requested'] = true;
    rerunExtension._syncSetupRerun();
    const pendingRerun = rerunExtension._setupRerunPending;
    rerunExtension.disable();
    await pendingRerun;
    assert(rerunGate.destroyed && !rerunExtension._setupRerunGate && fixture.values['setup-rerun-requested'],
        'disable tears down the rerun gate and suppresses pending callbacks');
    fixture = await loadExtension({mode: 'gdm', noGdm: true});
    assert(fixture.imports.join(',') === './lib/greeterCover.js', 'GDM must preload only its cover module');
    const greeterEnabling = fixture.extension.enable();
    assert(fixture.covers.length === 1 && fixture.covers[0] === 1,
        'GDM must raise its cover in enable before yielding or importing runtime');
    await greeterEnabling;
    assert(fixture.checkModes.join(',') === 'gdm', 'cold GDM enable must run compatibility checks once');
    assert(fixture.imports[0] === './lib/greeterCover.js' && fixture.extension.startedSynchronously &&
        !fixture.imports.includes('./setup/setupGate.js'), 'GDM must ignore setup state and retain the cover-first path');
    fixture.extension.disable();
    fixture = await loadExtension({stage: 'finished', mode: 'gdm', noGdm: true});
    await fixture.setMode('user');
    await fixture.extension.enable();
    assert(fixture.checkModes.join(',') === 'gdm,user' && fixture.extension._turnedOffReason === gdmReason,
        'a mode change before the first enable must check the new mode and apply its requirements');
    fixture.extension.disable();
    await fixture.setMode('gdm');
    await fixture.extension.enable();
    assert(fixture.checkModes.join(',') === 'gdm,user,gdm' && fixture.extension.startedSynchronously,
        'returning to the original mode must use a fresh result');
    fixture.extension.disable();
    print('Setup gate: import boundary, migration, lock/GDM modes, synchronous user startup and teardown PASS');
    print('Setup: compatibility, choices, helper protocol, failure and asynchronous cancellation PASS');
    print('Setup: locked-key preflight and lock/unlock cancellation with real Applying work preserved PASS');
}

if (Gio.File.new_for_path(System.programPath).equal(Gio.File.new_for_uri(import.meta.url)))
    await setupTests();

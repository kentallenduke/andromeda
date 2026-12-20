import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {MessageType} from 'resource:///org/gnome/shell/gdm/userVerifier.js';
import {AuthPromptStatus, ResetType} from 'resource:///org/gnome/shell/gdm/authPrompt.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {startDecodeHeartbeat} from '../wallpaperDecodeGap.js';
import {
    GreeterProbeUser,
    allocatedBounds,
    bouncerSheetPalette,
    captureGreeterBackdrop,
    checkBouncerSheetBackdrop,
    checkBouncerSheetContrast,
    checkBouncerSheetInk,
    checkBouncerSheetMessages,
    curtainBlackAlpha,
    driver,
    featureReady,
    greeterBackdropSamples,
    greeterNear,
    greeterRect,
    log,
    loginA11yPanel,
    motionTime,
    outputPeriodMs,
    paintFrame,
    paintsActor,
    poll,
    probeScale,
    sameSheetRgb,
    sampleGreeterBackdrop,
    sheetForeground,
    shellErrorsSince,
    shellLogOffset,
    shot,
    stubGreeterUserLookup,
    tapBouncerKey,
    wait,
} from '../common.js';

async function checkLoginSheetBannerFade(tag, login, enterPassword, check) {
    const {_bannerLabel: banner, _bannerView: view} = login.dialog;
    const frames = [];
    const paint = global.stage.connect('after-paint', () => {
        frames.push({tint: login._veil.opacity, opacity: view.opacity, style: banner.style});
    });
    try {
        enterPassword();
        check(`${tag}: banner waits for a painted frame`, banner.style === login._bannerStyle && view.opacity === 0);
        check(`${tag}: banner and tint reach full opacity`, await poll(() => login._veil.opacity === 255 &&
            view.opacity === 255 && banner.mapped, 3000));
    } finally {
        global.stage.disconnect(paint);
    }
    const sheetStyle = `color: ${login.dialog._authPrompt._chromeosInk.text};`;
    check(`${tag}: painted banner follows the sheet fade`,
        frames.some(frame => frame.opacity === 0 && frame.style === login._bannerStyle) &&
        frames.every(frame => frame.style === sheetStyle ? frame.opacity === frame.tint : frame.opacity === 0),
    {frames});
}

async function checkLoginSheetReturn(tag, login, input, check) {
    const {dialog} = login;
    const prompt = dialog._authPrompt;
    login.goBack();
    check(`${tag}: ${input} starts during the password-to-users transition`,
        login.page === 'users' && login._userTransition?.reverse && paintsActor(prompt));
    const settled = () => !prompt.visible && !login._userTransition && !login._veil.visible &&
        Math.abs(curtainBlackAlpha(login._scrim) - 0.32) < 0.004 &&
        !prompt.get_transition('opacity') && !login._sheetTint.get_transition('value') &&
        !login._sheetDim.get_transition('value');
    if (input === 'Escape') {
        // Deliver the capture action synchronously while its warm-up is pending.
        login._keys.get_key = () => [true, Clutter.KEY_Escape];
        try {
            login._keys.emit('key-press');
        } finally {
            delete login._keys.get_key;
        }
        check(`${tag}: Escape settles the users page before returning`, login.page === 'curtain' && settled());
    } else {
        if (St.Settings.get().enable_animations && St.Settings.get().slow_down_factor > 0) {
            check(`${tag}: swipe interrupts an in-flight fade`, await poll(() => login._userTransition?.reverse &&
                login._veil.opacity > 0 && login._veil.opacity < 255 && paintsActor(prompt), 500));
        }
        const swipe = login._swipe;
        try {
            swipe.emit('begin', Main.layoutManager.primaryIndex);
            check(`${tag}: swipe settles the users page before dragging`, login.page === 'users' && settled());
            swipe.emit('update', 0.75);
            check(`${tag}: swipe drags without the outgoing prompt or tint`, !paintsActor(prompt) && !login._veil.visible);
            swipe.emit('end', 150, 0);
        } finally {
            swipe._reset();
        }
    }
    check(`${tag}: ${input} finishes the curtain return`, await poll(() => login.page === 'curtain' &&
        !login._returning && !prompt.visible && !dialog._userSelectionBox.visible && login._progress.value === 0, 3000));
}

async function loginBouncerSheet(ext, check) {
    const dialog = Main.screenShield._dialog;
    const login = ext.stateObj._features.get('login-screen')._dialogs.get(dialog);
    const {width, height} = Main.layoutManager.primaryMonitor;
    if (width >= 1600 && height >= 900) {
        log('loginBouncerSheet: SKIP requires a small logical monitor');
        return;
    }
    const {syncCurtainVeil} = await import(`file://${ext.path}/lib/lockCurtain.js`);
    const prompt = dialog._authPrompt;
    const banner = dialog._bannerLabel;
    const bannerState = {text: banner.text, visible: banner.visible};
    const theme = login.theme;
    const devicePalette = login._devicePalette;
    const dialogStyle = dialog.style;
    const savedDisableUserList = dialog._disableUserList;
    const savedPower = login._powerSaving;
    const savedNeedsUsername = prompt._userVerifier.needsUsername;
    const savedBegin = prompt.begin;
    const savedGreeter = dialog._greeter;
    const savedLoaded = dialog._userListLoaded;
    const list = dialog._userList;
    const savedAddUser = list.addUser;
    const savedUsers = [...list._items.values()].map(item => item.user);
    const users = ['Alex', 'Sam'].map(name => new GreeterProbeUser(name));
    let usingFixture = false;
    const enterPassword = () => {
        // Drive the stock prompt hook with a password question, without starting PAM.
        prompt.updateEntry(true);
        prompt.setQuestion('Password');
        dialog._showPrompt();
    };
    try {
        prompt._userVerifier.needsUsername = () => true;
        dialog._disableUserList = false;
        banner.set({text: 'Probe sign-in banner', visible: true});
        for (const light of [true, false]) {
            const palette = bouncerSheetPalette(theme.palette, light);
            dialog.style = `color: ${palette.onSurface};`;
            login._powerSaver._callback(false);
            login.theme = {...theme, palette, blur: true};
            login._devicePalette = palette;
            login.showCurtain(false);
            syncCurtainVeil(login._veil, palette, login._card._geometry);
            login._syncPromptInk();
            const tag = `login ${width}x${height} ${light ? 'light' : 'dark'} sheet`;
            checkBouncerSheetBackdrop(tag, login, light, 0, 0, check);
            if (light)
                await checkLoginSheetBannerFade(`${tag} from the curtain`, login, enterPassword, check);
            else
                enterPassword();
            check(`${tag}: password settles`, await poll(() =>
                login._progress.value === 1 && login.backButton.mapped && prompt.mapped, 3000));
            login.backButton.grab_key_focus();
            await paintFrame();
            checkBouncerSheetBackdrop(tag, login, light, 1, 1, check);
            checkBouncerSheetInk(tag, login, palette, check);
            await checkBouncerSheetMessages(tag, login, light, palette.onSurfaceVariant, palette.error, check);
            check(`${tag}: GDM banner uses the page foreground`,
                banner.mapped && sameSheetRgb(sheetForeground(banner), light ? palette.onCard : palette.onSurface));
            if (light)
                checkBouncerSheetContrast(`${tag} banner`, login, sheetForeground(banner), 4.5, check);
            login._powerSaver._callback(true);
            login.sync();
            await paintFrame();
            checkBouncerSheetBackdrop(`${tag} in power saver`, login, light, 1, 0, check);
            if (light) {
                login.showCurtain(false);
                usingFixture = true;
                list.addUser = function (user) {
                    if (user instanceof GreeterProbeUser)
                        savedAddUser.call(this, user);
                };
                dialog._userListLoaded = true;
                dialog._greeter = {call_select_session() { return Promise.resolve(); }};
                prompt.begin = function ({hold} = {}) {
                    this.verificationStatus = AuthPromptStatus.VERIFYING;
                    this.updateEntry(true);
                    this.setQuestion('Password');
                    this.emit('prompted');
                    hold?.release();
                };
                for (const user of savedUsers)
                    list.removeUser(user);
                for (const user of users)
                    list.addUser(user);
                const pickUser = () => list.getItemFromUserName('sam').emit('activate');
                for (const input of ['Escape', 'swipe']) {
                    login.raiseCurtain();
                    check(`${tag}: users page settles before the pick`, await poll(() => login.page === 'users' &&
                        login._progress.value === 1 && dialog._userSelectionBox.mapped && !prompt.visible, 3000));
                    await checkLoginSheetBannerFade(`${tag} from the users page (${input})`, login, pickUser, check);
                    check(`${tag}: the forward transition completes`, await poll(() => !login._userTransition, 3000));
                    await checkLoginSheetReturn(tag, login, input, check);
                }
            }
            login.showCurtain(false);
            login.sync();
            check(`${tag}: leaving the bouncer resets banner style and opacity`,
                banner.style === login._bannerStyle && dialog._bannerView.opacity === 0);
        }
    } finally {
        login.showCurtain(false);
        if (usingFixture) {
            for (const user of users)
                list.removeUser(user);
            list.addUser = savedAddUser;
            for (const user of savedUsers)
                list.addUser(user);
            dialog._userListLoaded = savedLoaded;
            dialog._greeter = savedGreeter;
            prompt.begin = savedBegin;
        }
        banner.set(bannerState);
        dialog.style = dialogStyle;
        dialog._disableUserList = savedDisableUserList;
        login.theme = theme;
        login._devicePalette = devicePalette;
        login._powerSaver._callback(savedPower);
        login.showCurtain(false);
        syncCurtainVeil(login._veil, theme.palette, login._card._geometry);
        login._syncPromptInk();
        prompt._userVerifier.needsUsername = savedNeedsUsername;
    }
}

async function proxyInitProbe(ext, check) {
    const offset = shellLogOffset();
    const {BatteryModel} = await import(`file://${ext.path}/lib/batteryModel.js`);
    const {PowerSaverWatch} = await import(`file://${ext.path}/lib/powerSaver.js`);
    const model = new BatteryModel();
    const pending = [];
    let staleCallbacks = 0;
    let disposals = 0;
    const record = watch => {
        const source = watch.proxy;
        const dispose = source.run_dispose.bind(source);
        source.run_dispose = () => {
            disposals++;
            dispose();
        };
        pending.push(watch);
    };
    for (let i = 0; i < 3; i++) {
        const release = model.ref(() => staleCallbacks++);
        model._proxies.forEach(record);
        release();
        const saver = new PowerSaverWatch(() => staleCallbacks++);
        record(saver._watch);
        saver.destroy();
    }
    check('proxies: release during async init cancels and defers disposal', pending.length === 12 &&
        pending.every(proxy => proxy._destroyed && !proxy._initialized && proxy._cancellable.is_cancelled()));
    check('proxies: canceled init callbacks finish without notifying released users',
        await poll(() => pending.every(proxy => proxy._initialized), 3000) && staleCallbacks === 0 && disposals === 12,
        {staleCallbacks, disposals});
    // Reproduce the greeter's real feature cycle too, including the OSD proxy.
    ext.stateObj.disable();
    ext.stateObj.enable();
    await featureReady(ext);
    ext.stateObj.disable();
    ext.stateObj.enable();
    await featureReady(ext);
    await wait(250);
    const errors = shellErrorsSince(offset, /JS ERROR|Gjs-CRITICAL.*already disposed/);
    check('proxies: rapid disable/enable has no JS ERROR or already disposed Gjs-CRITICAL', errors.length === 0, errors);
}

async function measureGreeterStartup(ext, run) {
    const [{LoginScreen}, {GreeterCover}] = await Promise.all([
        import(`file://${ext.path}/features/loginScreen.js`),
        import(`file://${ext.path}/lib/greeterCover.js`),
    ]);
    const syncMs = {wallpaperUpload: [], wallpaperSample: [], coverEnable: []};
    const patches = [
        [LoginScreen.prototype, '_uploadWallpaper', syncMs.wallpaperUpload],
        [LoginScreen.prototype, '_wallpaperSupportsDarkText', syncMs.wallpaperSample],
        [GreeterCover.prototype, 'enable', syncMs.coverEnable],
    ];
    const originals = patches.map(([prototype, name]) => prototype[name]);
    try {
        patches.forEach(([prototype, name, samples], i) => {
            prototype[name] = function (...args) {
                const started = GLib.get_monotonic_time();
                try {
                    return originals[i].apply(this, args);
                } finally {
                    samples.push((GLib.get_monotonic_time() - started) / 1000);
                }
            };
        });
        return {valid: await run(), syncMs};
    } finally {
        patches.forEach(([prototype, name], i) => (prototype[name] = originals[i]));
    }
}

// Runs with the same fake system background as the replay, but enables the full
// extension so each case exercises its real preload and a fresh login dialog skin.
async function greeterWallpaperChecks(ext, check, directory) {
    if (![GLib.getenv('ANDROMEDA_PROBE_GREETER_DIR'), GLib.getenv('ANDROMEDA_PROBE_GREETER_LIVE_DIR')].includes(directory))
        throw new Error('greeter wallpaper fixtures must stay in the isolated probe directories');
    const state = ext.stateObj;
    const layout = Main.layoutManager;
    const dir = Gio.File.new_for_path(directory);
    const existed = dir.query_exists(null);
    if (!existed)
        dir.make_directory_with_parents(null);
    const wallpaper = dir.get_child('wallpaper');
    const palette = dir.get_child('palette.json');
    const saved = new Map();
    const spawn = Gio.SubprocessLauncher.prototype.spawnv;
    const pixbuf = GdkPixbuf.Pixbuf;
    const methods = ['get_file_info', 'get_file_info_async', 'new_from_stream_async', 'new_from_stream_at_scale_async'];
    const decoders = methods.map(name => pixbuf[name]);
    const shellDecodes = [];
    let coverSpawns = 0, blurSpawns = 0, failSpawn = false;
    const login = () => state._features?.get('login-screen')?._dialogs.get(Main.screenShield._dialog);
    const loginBlur = () => login()._card.get_effect('chromeos-blur') ?? login()._scrim.get_effect('chromeos-blur');
    const run = async (measure = false) => {
        let cover, firstFade;
        let stop = measure ? startDecodeHeartbeat() : null;
        const paintId = measure ? global.stage.connect('after-paint', () => {
            if (!stop || !cover?._fading)
                return;
            firstFade = {settled: login()?._wallpaperSettled, content: !!login()?._background.content,
                gapMs: stop()};
            stop = null;
        }) : 0;
        const started = GLib.get_monotonic_time();
        try {
            state.enable();
            cover = state._greeterCover;
            await featureReady(ext);
            const removed = !!cover && await poll(() => !cover.actor, 4000);
            return {removed, elapsedMs: (GLib.get_monotonic_time() - started) / 1000, firstFade};
        } finally {
            if (paintId) {
                global.stage.disconnect(paintId);
                const gapMs = firstFade?.gapMs ?? stop();
                log(`gdm: cover startup heartbeat maximum main-loop gap ${gapMs.toFixed(1)} ms`);
            }
        }
    };
    try {
        for (const file of [wallpaper, palette]) {
            if (!file.query_exists(null)) {
                saved.set(file, null);
                continue;
            }
            const backup = dir.get_child(`.probe-${GLib.uuid_string_random()}`);
            file.move(backup, Gio.FileCopyFlags.NOFOLLOW_SYMLINKS, null, null);
            saved.set(file, backup);
        }
        // Keep the actual theme, if any, and allow this isolated fixture to load.
        if (saved.get(palette)) {
            const data = JSON.parse(new TextDecoder().decode(saved.get(palette).load_contents(null)[1]));
            GLib.file_set_contents(palette.get_path(), JSON.stringify({...data, artworkRejected: false}));
        }
        Gio.SubprocessLauncher.prototype.spawnv = function (argv) {
            if (argv[2]?.endsWith('/imageDecode.js') && argv[3] === wallpaper.get_uri()) {
                if (argv[5] === 'cover') {
                    coverSpawns++;
                    if (failSpawn)
                        throw new Error('Probe forced greeter helper spawn failure');
                } else if (argv[4] === '1024' && argv[5] === 'greeter-shrink') {
                    blurSpawns++;
                }
            }
            return spawn.call(this, argv);
        };
        methods.forEach((name, i) => {
            pixbuf[name] = function (...args) {
                if (/(greeterTheme|loginScreen|wallpaperBlur|imagePixbuf)\.js:/.test(new Error().stack))
                    shellDecodes.push(name);
                return decoders[i].apply(this, args);
            };
        });

        // The login wallpaper is decoded for and painted on the primary monitor only (the dialog's
        // monitor); a second output widens the stage and stays black.
        const monitor = layout.primaryMonitor;
        const height = Math.max(16, Math.round(64 * monitor.height / monitor.width * 1.6));
        const bands = pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 64, height);
        bands.fill(0x00ff00ff);
        const edge = Math.floor(height / 8);
        bands.new_subpixbuf(0, 0, 64, edge).fill(0xff0000ff);
        bands.new_subpixbuf(0, height - edge, 64, edge).fill(0x0000ffff);
        bands.savev(wallpaper.get_path(), 'png', [], []);
        const {valid, syncMs} = await measureGreeterStartup(ext, () => run(true));
        const background = login()._background;
        const texture = background.content?.get_texture();
        const scale = global.display.get_monitor_scale(layout.primaryIndex);
        const expected = Math.round(monitor.width * scale);
        check('gdm: login wallpaper is one physical-width texture without CSS artwork', texture?.get_width() === expected &&
            !(background.style ?? '').includes('background-image:') && coverSpawns === 1,
        {expected, texture: texture?.get_width(), coverSpawns});
        check('gdm: first cover fading frame has a settled wallpaper texture',
            valid.removed && valid.firstFade?.settled && valid.firstFade?.content, valid);
        const timings = Object.values(syncMs);
        const totalMs = timings.flat().reduce((sum, ms) => sum + ms, 0);
        check('gdm: wallpaper upload, wallpaper sample and cover enable take under 50 ms each and 80 ms total (they run under the opaque cover)',
            timings.every(samples => samples.length > 0 && samples.every(ms => ms < 50)) && totalMs < 80,
            {scale, syncMs, totalMs}, true);
        const controls = [...login().dialog.get_children().filter(actor => actor !== background), Main.panel];
        const opacities = controls.map(actor => actor.opacity);
        let painted;
        try {
            controls.forEach(actor => (actor.opacity = 0));
            painted = await captureGreeterBackdrop('gdm-wallpaper-crop');
        } finally {
            controls.forEach((actor, i) => (actor.opacity = opacities[i]));
        }
        const pixels = painted.get_pixels();
        const samples = [0.06, 0.5, 0.94].map(y => {
            const offset = Math.floor(y * painted.height) * painted.rowstride +
                Math.floor(painted.width * 0.25) * painted.n_channels;
            return [...pixels.slice(offset, offset + 3)];
        });
        const [, clipY, , clipHeight] = background.has_clip ? background.get_clip() : [];
        check('gdm: mismatched wallpaper aspect is centered and clipped without stretching',
            texture?.get_height() > Math.round(monitor.height * scale) && clipY > 0 &&
            clipHeight === background.get_parent().height && Math.abs(background.height - clipHeight - 2 * clipY) <= 1 &&
            samples.every(([r, g, b]) => g >= 240 && r <= 15 && b <= 15),
        {samples, clipY, clipHeight, height: background.height});

        state.disable();
        failSpawn = true;
        const failureOffset = shellLogOffset();
        const failed = await run();
        const warnings = shellErrorsSince(failureOffset, /andromeda login wallpaper:/);
        check('gdm: helper spawn failure logs once, leaves an empty background and removes the cover within four seconds',
            failed.removed && failed.elapsedMs <= 4000 && warnings.length === 1 &&
            warnings[0].includes('Probe forced greeter helper spawn failure') &&
            login()._wallpaperSettled && !login()._background.content, {...failed, warnings});
        login().showCurtain(false);
        login().dialog.grab_key_focus();
        await tapBouncerKey(Clutter.KEY_Return);
        check('gdm: login remains usable after wallpaper helper failure',
            await poll(() => login().page === 'bouncer' && login().dialog._authPrompt.mapped, 1500));
        const validBlur = loginBlur();
        check('gdm: login blur prepares from the original wallpaper through the greeter shrink helper',
            await poll(() => blurSpawns > 0 && validBlur?._samples.some(({entry}) => !!entry.texture), 1500),
            {blurSpawns});

        state.disable();
        failSpawn = false;
        const oversized = pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 8193, 4);
        oversized.fill(0x00ff00ff);
        oversized.savev(wallpaper.get_path(), 'png', [], []);
        const oversizeOffset = shellLogOffset();
        const previousBlurSpawns = blurSpawns;
        const rejected = await run();
        const rejections = shellErrorsSince(oversizeOffset, /andromeda login wallpaper:/);
        check('gdm: oversized wallpaper is rejected by the helper without a Shell decode',
            rejected.removed && login()._wallpaperSettled && !login()._background.content && coverSpawns === 3 &&
            rejections.length === 1 && rejections[0].includes('The greeter wallpaper dimensions are too large') &&
            shellDecodes.length === 0, {coverSpawns, rejections, shellDecodes});
        const rejectedBlur = loginBlur();
        const ready = await poll(() => blurSpawns > previousBlurSpawns &&
            rejectedBlur?._samples.some(({entry}) => !!entry.texture), 1500);
        const blurWarnings = shellErrorsSince(oversizeOffset, /andromeda wallpaper blur decode:/);
        check('gdm: oversized wallpaper blur falls back to solid shading after helper rejection',
            ready && blurWarnings.some(line => line.includes('The greeter wallpaper dimensions are too large')),
            {blurSpawns, blurWarnings});

        state.disable();
        const exif = Gio.File.new_for_path(`${ext.path}/tools/fixtures/exif-orientation-6.jpg`);
        exif.copy(wallpaper, Gio.FileCopyFlags.OVERWRITE, null, null);
        const rotated = await run();
        const rotatedBackground = login()._background;
        const rotatedTexture = rotatedBackground.content?.get_texture();
        const rotatedClip = rotatedBackground.has_clip ? rotatedBackground.get_clip() : [];
        const [left, top, clipWidth, rotatedClipHeight] = rotatedClip;
        check('gdm: EXIF-rotated wallpaper covers the login dialog without bars',
            rotated.removed && !!rotatedTexture && coverSpawns === 4 && shellDecodes.length === 0 &&
            clipWidth === rotatedBackground.get_parent().width && rotatedClipHeight === rotatedBackground.get_parent().height &&
            left >= 0 && top >= 0 && left + clipWidth <= rotatedBackground.width &&
            top + rotatedClipHeight <= rotatedBackground.height,
        {texture: [rotatedTexture?.get_width(), rotatedTexture?.get_height()], coverSpawns, shellDecodes,
            clip: rotatedClip, background: [rotatedBackground.width, rotatedBackground.height]});
    } finally {
        state.disable();
        Gio.SubprocessLauncher.prototype.spawnv = spawn;
        methods.forEach((name, i) => (pixbuf[name] = decoders[i]));
        for (const [file, backup] of saved) {
            if (file.query_exists(null))
                file.delete(null);
            backup?.move(file, Gio.FileCopyFlags.NOFOLLOW_SYMLINKS, null, null);
        }
        if (!existed)
            dir.delete(null);
    }
}

async function greeterCoverProbe(ext, check) {
    const records = [...driver._greeterCovers];
    check('gdm: startup cover is the top stage child',
        records.length > 0 && records.every(record => record.top && record.aboveSystem), records);
    check('gdm: startup cover stays above stock UI on every frame',
        records.every(record => record.frames.length > 0 && record.frames.every(frame => frame.top &&
            (frame.opacity === 255 || frame.fading && frame.ready))), records);
    check('gdm: no runtime or feature work before the cover wait completes',
        records.every(record => record.frames.every(frame => frame.waitDone || !frame.runtime && !frame.features)), records);
    const initial = ext.stateObj._greeterCover;
    check('gdm: startup cover removed by four seconds', !initial?.actor && records.every(record => record.destroyed), records);
    const {greeterDirectory, readGreeterTheme} = await import(`file://${ext.path}/lib/greeterTheme.js`);
    const {curtainDim} = await import(`file://${ext.path}/lib/lockCurtain.js`);
    const {palette, wallpaper} = readGreeterTheme();
    const dim = curtainDim(palette.light);
    const directory = greeterDirectory();
    const coverFile = Gio.File.new_for_path(`${directory}/cover.jpg`);
    const hasCover = coverFile.query_exists(null);
    const dialog = Main.screenShield._dialog;
    const login = ext.stateObj._features.get('login-screen')._dialogs.get(dialog);
    const raised = login._progress.value > 0;
    if (raised) {
        login.showCurtain(false);
        await paintFrame();
    }

    // Replay the cover against the finished real dialog. A fake system
    // background avoids running or patching stock startup a second time.
    const layout = Main.layoutManager;
    const starting = layout._startingUp;
    const system = layout._systemBackground;
    const background = new St.Widget();
    background.add_accessible_state(Atk.StateType.HORIZONTAL);
    global.stage.insert_child_below(background, layout.uiGroup);
    const {createGreeterCover} = await import(`file://${ext.path}/lib/greeterCover.js`);
    let cover;
    try {
        layout._startingUp = true;
        layout._systemBackground = background;
        cover = createGreeterCover(ext.stateObj);
        const ready = cover._dialogReady.bind(cover);
        let allowFade = false;
        cover._dialogReady = () => allowFade && ready();
        await cover.ready;
        if (hasCover) {
            check('gdm: JPEG fixture is used by startup and replay covers',
                records.every(record => record.image) && driver._greeterCoverActors.get(cover.actor)?.image);
            const samples = await sampleGreeterBackdrop('gdm-cover-painted');
            if (GLib.getenv('PROBE_GREETER_THEME')) {
                log('gdm: JPEG cover paints nonblack pixels with the theme curtain dim SKIP non-uniform theme fixture');
            } else {
                const source = GdkPixbuf.Pixbuf.new_from_file(coverFile.get_path());
                const expected = [...source.get_pixels().slice(0, 3)].map(value => Math.round(value * (1 - dim)));
                check('gdm: JPEG cover paints nonblack pixels with the theme curtain dim',
                    expected.some(value => value > 16) && samples.every(rgb =>
                        rgb.every((value, channel) => Math.abs(value - expected[channel]) <= 3)), {samples, expected});
            }
            await paintFrame();
        }
        const shared = login._sharedBackdrop?.content;
        if (shared)
            check('gdm: startup cover reuses the curtain wallpaper texture and dim',
                await poll(() => cover._wallpaper?.content === login._background.content &&
                    cover._scrim.opacity === login._scrim.child.opacity));
        // Hide the controls and leave the backdrop layers painting normally.
        const backdrop = [login._blackBackdrop, login._background, login._incomingBackground,
            login._scrim, login._veil, login._incomingVeil];
        const controls = [...dialog.get_children().filter(actor => !backdrop.includes(actor)), Main.panel];
        const opacities = controls.map(actor => actor.opacity);
        check('gdm: cover and login curtain use the same dim with no white veil', !login._veil.visible &&
            Math.abs(curtainBlackAlpha(login._scrim) - dim) < 0.003);
        const noArtwork = !hasCover && !wallpaper;
        const secondary = layout.monitors.filter(monitor => monitor.index !== layout.primaryIndex);
        const sampleSecondary = phase => Promise.all(secondary.map(monitor =>
            sampleGreeterBackdrop(`gdm-cover-${phase}-secondary-${monitor.index}`, monitor)));
        let before, after, secondaryBefore, secondaryAfter;
        try {
            controls.forEach(actor => (actor.opacity = 0));
            before = await captureGreeterBackdrop('gdm-cover-before-removal');
            if (noArtwork)
                secondaryBefore = await sampleSecondary('before');
            allowFade = true;
            check('gdm: replay cover completes its fade into the curtain',
                await poll(() => !cover.actor, 2000) && cover._fading);
            after = await captureGreeterBackdrop('gdm-cover-after-removal');
            if (noArtwork)
                secondaryAfter = await sampleSecondary('after');
        } finally {
            controls.forEach((actor, i) => (actor.opacity = opacities[i]));
        }
        const scale = global.display.get_monitor_scale(layout.primaryIndex);
        const size = [layout.primaryMonitor.width * scale, layout.primaryMonitor.height * scale];
        const sameSize = before.width === after.width && before.height === after.height;
        check('gdm: cover removal screenshots capture the primary monitor', sameSize &&
            before.width === Math.round(size[0]) && before.height === Math.round(size[1]),
        {expected: size, before: [before.width, before.height], after: [after.width, after.height]});
        if (shared) {
            const a = before.get_pixels(), b = after.get_pixels();
            let difference = 0;
            for (let y = 0; sameSize && y < before.height; y++) {
                for (let x = 0; x < before.width; x++) {
                    for (let channel = 0; channel < 3; channel++)
                        difference += Math.abs(a[y * before.rowstride + x * before.n_channels + channel] -
                            b[y * after.rowstride + x * after.n_channels + channel]);
                }
            }
            const mean = difference / (before.width * before.height * 3);
            check('gdm: cover and dialog backdrop at equal dim differ by <= 2', sameSize && mean <= 2, {mean});
        } else if (noArtwork) {
            const samples = [before, after].map(greeterBackdropSamples);
            check('gdm: no-wallpaper backdrop paints black before and after the cover fade',
                !login._background.content && samples.flat(2).every(channel => channel === 0), {samples});
            if (secondary.length)
                check('gdm: secondary outputs stay black across the no-wallpaper handoff',
                    [secondaryBefore, secondaryAfter].flat(3).every(channel => channel === 0),
                    {before: secondaryBefore, after: secondaryAfter});
        }
        if (raised) {
            login.raiseCurtain(false);
            await paintFrame();
        }
        cover = createGreeterCover(ext.stateObj);
        cover._dialogReady = () => false;
        const timeoutStarted = GLib.get_monotonic_time();
        // The probe loads after the startup cover's first frames, so the fade-in is checked on this cover.
        const veilStart = cover._veil?.opacity;
        await cover.ready;
        const fadeMs = (GLib.get_monotonic_time() - timeoutStarted) / 1000;
        check('gdm: cover fades in from black before it reports ready',
            veilStart === 255 && cover._veil === null && (!St.Settings.get().enable_animations || fadeMs >= 250),
            {veilStart, veil: cover._veil?.opacity ?? null, fadeMs});
        check('gdm: unavailable login feature retains the four-second cover failsafe',
            await poll(() => !cover.actor, 4500) &&
            GLib.get_monotonic_time() - timeoutStarted >= 3500000);
        // Exercise enable()'s real first-sync promise, even if the probe loaded
        // after startup. Extra sync requests must stop before any feature work.
        ext.stateObj.disable();
        const syncFeatures = ext.stateObj._syncFeatures;
        let syncs = 0;
        ext.stateObj._syncFeatures = function (...args) {
            if (!this._firstSync)
                syncs++;
            return syncFeatures.apply(this, args);
        };
        try {
            ext.stateObj.enable();
            const firstSync = ext.stateObj._firstSync;
            ext.stateObj._syncFeatures();
            ext.stateObj._syncFeatures();
            check('gdm: first feature sync is pending during cover wait', !!firstSync &&
                ext.stateObj._loadingFeatures.has('greeter-cover') && ext.stateObj._loadingFeatures.size === 1 &&
                ext.stateObj._features.size === 0 && ext.stateObj._loadedFeatureModules.size === 0 &&
                !ext.stateObj._runtimeEnabled && syncs === 0);
            await ext.stateObj._greeterCover.ready;
            await firstSync;
            await featureReady(ext);
            check('gdm: cover ready releases exactly one feature sync', syncs === 1 &&
                !ext.stateObj._firstSync && !ext.stateObj._loadingFeatures.has('greeter-cover') &&
                ext.stateObj._features.size > 0 && ext.stateObj._loadedFeatureModules.size > 0, {syncs});
        } finally {
            delete ext.stateObj._syncFeatures;
        }
        ext.stateObj.disable();
        ext.stateObj.enable();
        const pendingCover = ext.stateObj._greeterCover;
        const pending = ext.stateObj.featureReady().then(() => false, () => true);
        ext.stateObj.disable();
        check('gdm: disable cancels cover wait and featureReady safely', await pending && !pendingCover.actor &&
            !pendingCover._paintId && !pendingCover._idleId && !pendingCover._waitId && !pendingCover._timeoutId &&
            !pendingCover._pollId);
        // Let the canceled generation resume; it must not finish enabling.
        await wait(200);
        check('gdm: canceled import generation enables nothing', !ext.stateObj._features &&
            !ext.stateObj._sessionCleanup && !ext.stateObj._desktopStartup);
        await greeterWallpaperChecks(ext, check, directory);
    } finally {
        cover?.destroy();
        layout._startingUp = starting;
        layout._systemBackground = system;
        background.destroy();
        if (!ext.stateObj._features)
            ext.stateObj.enable();
        await featureReady(ext);
    }
    check('gdm: enabling after system background is gone creates no cover', !ext.stateObj._greeterCover);
    await proxyInitProbe(ext, check);
}

async function greeterLoginBlurProbe(ext, check) {
    const state = ext.stateObj;
    const {greeterDirectory, NEUTRAL_GREETER_PALETTE} = await import(`file://${ext.path}/lib/greeterTheme.js`);
    const directory = greeterDirectory();
    if (![GLib.getenv('ANDROMEDA_PROBE_GREETER_DIR'), GLib.getenv('ANDROMEDA_PROBE_GREETER_LIVE_DIR')].includes(directory))
        throw new Error('greeter login blur fixture must stay in the isolated probe directories');
    const dir = Gio.File.new_for_path(directory);
    const existed = dir.query_exists(null);
    if (!existed)
        dir.make_directory_with_parents(null);
    const file = dir.get_child('palette.json');
    const original = file.query_exists(null) ? new TextDecoder().decode(file.load_contents(null)[1]) : null;
    const data = original ? JSON.parse(original) : {version: 1, ...NEUTRAL_GREETER_PALETTE};
    const settings = state._settings;
    const savedBlur = settings.get_value('popup-blur-enabled');
    try {
        for (const blur of [false, true]) {
            state.disable();
            GLib.file_set_contents(file.get_path(), JSON.stringify({...data, blur}));
            // The greeter's dconf must not override the exported value in either direction.
            settings.set_boolean('popup-blur-enabled', !blur);
            state.enable();
            await featureReady(ext);
            check(`gdm: login follows exported blur ${blur} despite opposite dconf`,
                state._features.get('login-screen')._dialogs.get(Main.screenShield._dialog).theme.blur === blur);
        }
    } finally {
        state.disable();
        settings.set_value('popup-blur-enabled', savedBlur);
        if (original !== null)
            GLib.file_set_contents(file.get_path(), original);
        else
            file.delete(null);
        if (!existed)
            dir.delete(null);
        state.enable();
        await featureReady(ext);
    }
}

function greeterSwipe(login, dx, dy) {
    const monitor = Main.layoutManager.primaryMonitor;
    const phases = Clutter.TouchpadGesturePhase;
    let time = Math.floor(GLib.get_monotonic_time() / 1000);
    for (const phase of [phases.BEGIN, ...Array(12).fill(phases.UPDATE), phases.END]) {
        time += 20;
        for (const tracker of [login._swipe, login._gridSwipe]) {
            const gesture = tracker._touchpadGesture;
            const natural = gesture._touchpadSettings.get_boolean('natural-scroll');
            const direction = natural ? -1 : 1;
            const event = {
                type: () => Clutter.EventType.TOUCHPAD_SWIPE,
                get_touchpad_gesture_finger_count: () => 3,
                get_gesture_phase: () => phase,
                get_gesture_motion_delta_unaccelerated: () => phase === phases.UPDATE
                    ? [dx * direction, dy * direction] : [0, 0],
                get_time: () => time,
                get_coords: () => [monitor.x + monitor.width / 2, monitor.y + monitor.height / 2],
            };
            if (gesture._handleEvent(login.dialog, event) === Clutter.EVENT_STOP)
                break;
        }
    }
}

async function loginGridRev34(ext, check) {
    const logOffset = shellLogOffset();
    const dialog = Main.screenShield._dialog;
    const feature = ext.stateObj._features.get('login-screen');
    const login = feature._dialogs.get(dialog);
    const {_userList: list, _authPrompt: prompt} = dialog;
    const saved = {begin: prompt._userVerifier.begin, disable: dialog._disableUserList, loaded: dialog._userListLoaded,
        greeter: dialog._greeter, needsUsername: prompt._userVerifier.needsUsername,
        users: [...list._items.values()].map(item => item.user)};
    const longNames = new Map([
        [0, 'Samantha Worthington-Black'],
        [1, 'Wolfeschlegelsteinhausenberg'],
        [3, 'عبد الرحمن بن يوسف الحسيني'],
        [11, '王曉明陳美玲林志豪張雅婷黃秀'],
    ]);
    const users = Array.from({length: 14}, (_, i) =>
        new GreeterProbeUser(longNames.get(i) ?? `Person ${i + 1}`, i + 1, null, `person${i + 1}`));
    const restoreScale = await probeScale(check);
    const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    check('login Rev 35: requested text scale is active',
        desktop.get_double('text-scaling-factor') === Number(GLib.getenv('PROBE_TEXT_SCALE') || 1));
    const settle = async () => {
        await poll(() => !login._pageSlide && !login._userTransition && !login._usernameFade &&
            !login._syncId && !login._pageIdle && !login._pagePaint && !login._progress.get_transition('value'), 1500);
        await paintFrame();
    };
    let pendingPassword = null;
    let pendingInfo = null;
    let pendingButton = null;
    let autoLoginUser = null;
    const buttonLabel = 'Continue to web login';
    // Hold the first PAM answer until the probe has observed the motion start.
    prompt._userVerifier.begin = (_userName, hold) => {
        const serviceName = 'gdm-password';
        pendingInfo = () => prompt._onShowMessage({message: 'Use your fingerprint or password', type: MessageType.INFO});
        pendingPassword = (secret = true) => prompt._onAskQuestion({serviceName,
            question: secret ? 'Password:' : 'One-time code', secret, answerHandler() {}});
        pendingButton = () => prompt._onShowButton({serviceName, label: buttonLabel, callback() {}});
        hold?.release();
        return Promise.resolve();
    };
    prompt._userVerifier.needsUsername = () => true;
    dialog._greeter = {call_select_session() { return Promise.resolve(); }, call_begin_auto_login(userName) {
        autoLoginUser = userName;
        return Promise.resolve();
    }};
    dialog._userListLoaded = true;
    dialog._disableUserList = false;
    list.addUser = function (user) {
        if (user instanceof GreeterProbeUser)
            Object.getPrototypeOf(this).addUser.call(this, user);
    };
    const avatarOf = item => item._userWidget._avatar;
    const nameOf = item => item.label_actor;
    const slotSize = item => login._gridSlots.get(item);
    const pageItems = () => login._pages[login._gridPage];
    const isWide = ({width, height} = Main.layoutManager.primaryMonitor) => width >= 1600 * s && height >= 900 * s;
    const checkPasswordName = user => {
        const widget = prompt._userWell.child;
        const label = widget?.label_actor;
        const text = label?.clutter_text;
        const layout = text?.get_layout();
        const [columnX, , columnWidth] = greeterRect(prompt._userWell);
        const [labelX, , labelWidth] = label ? greeterRect(label) : [];
        const expected = user.get_real_name();
        const fullName = layout?.copy();
        fullName?.set_text(expected, -1);
        fullName?.set_width(-1);
        fullName?.set_ellipsize(Pango.EllipsizeMode.NONE);
        const fullWidth = (fullName?.get_size()[0] ?? 0) / Pango.SCALE;
        const resourceScale = text?.get_resource_scale() ?? 1;
        const expectEllipsis = fullWidth > Math.round(prompt._userWell.allocation.get_width() * resourceScale);
        const relation = widget?.get_accessible().ref_relation_set().get_relation_by_type(Atk.RelationType.LABELLED_BY);
        const accessibleName = relation?.get_target()[0]?.get_name();
        check('login Rev 35: password shows the real name on one line within its column',
            widget?._user === user && label?.mapped && !widget._label.visible &&
            layout?.get_text() === expected && layout.get_line_count() === 1 &&
            text.ellipsize === Pango.EllipsizeMode.END &&
            greeterNear([labelX, labelWidth], [columnX, columnWidth]) &&
            layout.is_ellipsized() === expectEllipsis,
        {expected, text: layout?.get_text(), labelWidth, columnWidth, expectEllipsis, ellipsized: layout?.is_ellipsized()});
        check('login Rev 35: password exposes the full real name to accessibility',
            accessibleName === expected, {expected, accessibleName});
    };
    const checkGrid = count => {
        const monitor = Main.layoutManager.primaryMonitor;
        const items = pageItems();
        const columns = login._gridColumns;
        const wide = isWide(monitor);
        const [face, slotWidth, gap] = count <= 3 ? [190, wide ? 280 : 200, wide ? 40 : 38]
            : [120, wide ? 200 : 130, wide ? 40 : 22];
        const avatars = items.map(item => greeterRect(avatarOf(item)));
        const labels = items.map(item => {
            const label = nameOf(item);
            const text = label.clutter_text;
            const layout = text.get_layout();
            const relation = item.get_accessible().ref_relation_set().get_relation_by_type(Atk.RelationType.LABELLED_BY);
            return {rect: greeterRect(label), text: layout.get_text(), lines: layout.get_line_count(),
                alignment: text.line_alignment, wrap: text.line_wrap_mode, ellipsize: text.ellipsize,
                accessibleName: relation?.get_target()[0]?.get_name()};
        });
        const ymin = Math.min(...avatars.map(rect => rect[1]));
        const bottom = ({rect}) => rect[1] + rect[3];
        const ymax = Math.max(...labels.map(bottom));
        const rows = new Map();
        for (const item of items) {
            const slot = slotSize(item);
            if (!rows.has(slot.y))
                rows.set(slot.y, []);
            rows.get(slot.y).push(item);
        }
        const paged = login._pages.length > 1;
        const fullHeight = rows.size === Math.max(...login._pages.map(page => Math.ceil(page.length / columns)));
        const [, gridY] = login._grid.get_transformed_position();
        const blockTop = gridY + login._gridBounds.y;
        const blockBottom = blockTop + login._gridBounds.height;
        const blockCenter = (blockTop + blockBottom) / 2;
        check(`login Rev 36: ${count} users page ${login._gridPage + 1} fits the centered block`,
            Math.abs(blockCenter - monitor.y - monitor.height / 2) <= 1 &&
            (paged && fullHeight ? Math.abs(ymin - blockTop) <= 1 && ymax <= blockBottom + 1
                : Math.abs((ymin + ymax) / 2 - blockCenter) <= 1) &&
            [...rows.values()].every(row => {
                const faces = row.map(item => greeterRect(avatarOf(item)));
                const left = Math.min(...faces.map(rect => rect[0]));
                const right = Math.max(...faces.map(rect => rect[0] + rect[2]));
                return Math.abs((left + right) / 2 - monitor.x - monitor.width / 2) <= 1;
            }), {ymin, ymax, blockTop, blockBottom, monitor, labels, avatars});
        const gapDifference = avatars[columns]?.[1] - Math.max(...labels.slice(0, columns).map(bottom)) -
            (wide ? 48 : 32) * s;
        check('login Rev 35: slot and face sizes, row sizes and gaps follow the monitor layout',
            dialog.has_style_class_name('andromeda-login-wide') === wide && (!wide || columns === 5) &&
            avatars.every(rect => greeterNear(rect.slice(2), [face * s, face * s])) &&
            [...rows.values()].map(row => row.length).join() ===
                (items.length > columns ? [columns, items.length - columns] : [items.length]).join() &&
            [...rows.values()].every(row => row.every((item, i) => slotSize(item).width === slotWidth * s &&
                (i === 0 || Math.abs(slotSize(item).x - slotSize(row[i - 1]).x) === (slotWidth + gap) * s))) &&
            (rows.size < 2 || (paged ? gapDifference >= -1 : Math.abs(gapDifference) <= 1)),
        {wide, avatars, slots: items.map(slotSize)});
        check('login Rev 35: names use the full slot and wrap to at most two centered lines',
            labels.every(({rect, lines, alignment, wrap, ellipsize}, i) =>
                lines >= 1 && lines <= 2 && alignment === Pango.Alignment.CENTER &&
                wrap === Pango.WrapMode.WORD_CHAR && ellipsize === Pango.EllipsizeMode.END &&
                greeterNear([rect[2], rect[0] + rect[2] / 2, rect[1]],
                    [slotWidth * s, avatars[i][0] + avatars[i][2] / 2,
                        avatars[i][1] + avatars[i][3] + (count <= 3 ? 16 : 10) * s])) &&
            (count !== 3 || (labels.some(label => label.lines === 1) && labels.some(label => label.lines === 2))),
        {labels, avatars});
        if (rows.size === 2 && columns === 5)
            check('login Rev 35: the centered grid includes rows of different heights',
                Math.max(...labels.slice(0, columns).map(({rect}) => rect[3])) >
                Math.max(...labels.slice(columns).map(({rect}) => rect[3])), labels);
        check('login Rev 35: painted and accessible names are the full real name',
            labels.every(({text, accessibleName}, i) => {
                const name = items[i].user.get_real_name();
                return text === name && accessibleName === name && !items[i]._userWidget._label.visible;
            }), labels);
    };
    const restoreUserLookup = stubGreeterUserLookup(dialog);
    try {
        login.showCurtain(false);
        for (const user of saved.users)
            list.removeUser(user);
        let added = 0;
        for (const count of [1, 3, 9, 14]) {
            driver._greeterPhase = `Rev 34 ${count} users`;
            for (const user of users.slice(added, count))
                list.addUser(user);
            added = count;
            await paintFrame();
            greeterSwipe(login, 0, 60);
            await settle();
            check(`login Rev 34: raise route with ${count} users`, count === 1
                ? login.page === 'bouncer' && dialog._user === users[0] && !login._grid.mapped
                : login.page === 'users' && !prompt.visible && !login.backButton.visible);
            if (count === 1) {
                pendingPassword();
                await settle();
                const user = users[0];
                checkPasswordName(user);
                const name = user.get_real_name();
                user._name = `${name} ${name} ${name}`;
                user.emit('changed');
                await settle();
                checkPasswordName(user);
                user._name = name;
                user.notify('is-loaded');
                await settle();
                checkPasswordName(user);
                login.backButton.emit('clicked', 1);
                await settle();
                check('login Rev 34: one-user Back returns to curtain', login.page === 'curtain');
                continue;
            }
            check('login Rev 34: initial focus uses most recent LoginTime',
                list.getItemFromUserName(users[count - 1].get_user_name()).has_key_focus());
            checkGrid(count);
            if (count === 3) {
                const user = users[1];
                const name = user.get_real_name();
                const label = nameOf(list.getItemFromUserName(user.get_user_name()));
                user._name = '';
                user.emit('changed');
                const fallback = label.text;
                user._name = name.repeat(3);
                user.emit('changed');
                await paintFrame();
                const layout = label.clutter_text.get_layout();
                const truncated = layout.get_line_count() === 2 && layout.is_ellipsized();
                user._name = name;
                user.notify('is-loaded');
                check('login Rev 35: a long unbroken name ellipsizes on the second line', truncated);
                check('login Rev 35: account signals refresh the name and an empty real name uses the login name',
                    fallback === user.get_user_name() && label.text === name);
            }
            if (count <= 9) {
                login._changeGridPage(0, false);
                await settle();
                const items = pageItems();
                const rows = new Set(items.map(item => slotSize(item).y)).size;
                const timed = items[0];
                const indicator = timed._timedLoginIndicator;
                const geometry = () => items.map(item => [...greeterRect(avatarOf(item)), ...greeterRect(nameOf(item))]);
                const before = geometry();
                timed.showTimedLoginIndicator(2);
                try {
                    await poll(() => indicator.scale_x > 0);
                    await paintFrame();
                    const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                    const label = greeterRect(nameOf(timed));
                    const color = indicator.get_theme_node().get_background_color();
                    const after = geometry();
                    check(`login Rev 34: the timed login indicator leaves avatar and name rects fixed with ${count} users`,
                        rows === (count === 3 ? 1 : 2) &&
                        before.every((rect, i) => rect.every((value, j) => value === after[i][j])), {rows, before, after});
                    check('login Rev 34: the timed login indicator paints its line 6 px below the name',
                        indicator.mapped && indicator.scale_x > 0 && indicator.height === 2 * s && color.alpha > 0 &&
                        Math.abs(greeterRect(indicator)[1] - label[1] - label[3] - 6 * s) <= 1);
                } finally {
                    timed.hideTimedLoginIndicator();
                }
                const user = users[count === 3 ? 1 : 3];
                list.getItemFromUserName(user.get_user_name()).emit('activate');
                pendingPassword();
                await settle();
                checkPasswordName(user);
                login.goBack();
                await settle();
            }
            if (count === 14)
                break;
            if (count === 3) {
                const user = users[added++];
                list.addUser(user);
                const target = list.getItemFromUserName(user.get_user_name());
                list.scrollToItem(target);
                const sizedForPaint = target.visible && pageItems().every(item => avatarOf(item)._iconSize === 120);
                let firstFrame;
                const id = global.stage.connect('after-paint', () => {
                    firstFrame ??= pageItems().map(avatarOf).filter(avatar => avatar.mapped)
                        .map(avatar => greeterRect(avatar).slice(2));
                });
                try {
                    await paintFrame();
                } finally {
                    global.stage.disconnect(id);
                }
                const size = 120 * St.ThemeContext.get_for_stage(global.stage).scale_factor;
                check('login Rev 34: scrolling to a newly added fourth user paints 120px avatars on the first frame',
                    sizedForPaint && firstFrame?.length === 4 && firstFrame.every(rect => greeterNear(rect, [size, size])),
                    {sizedForPaint, firstFrame});
                await tapBouncerKey(Clutter.KEY_Escape);
            } else {
                greeterSwipe(login, 0, -60);
            }
            await settle();
            check('login Rev 34: Escape or downward swipe returns from users to curtain', login.page === 'curtain');
        }

        const [prev, next] = login._pageArrows;
        const columns = login._gridColumns;
        const capacity = columns * 2;
        const pageCount = Math.ceil(users.length / capacity);
        const lastPage = pageCount - 1;
        check('login Rev 34: last page contains the remaining users and shows Previous',
            login._pages.length === pageCount && login._gridPage === lastPage &&
            pageItems().length === users.length - lastPage * capacity &&
            prev.visible && !next.visible && login._pageDots.get_n_children() === pageCount &&
            prev.accessible_name === 'Previous page of users' && next.accessible_name === 'Next page of users');
        const expectedOrder = login._pages.flat().map(item => item.user);
        check('login Rev 34: pages preserve stock order', expectedOrder.every((user, i) => user === users[i]));
        const [gridX, gridY] = login._grid.get_transformed_position();
        const block = login._gridBounds;
        const arrowGap = isWide() ? 40 : 24;
        const dotsGap = isWide() ? 40 : 24;
        const dotSpacing = isWide() ? 12 : 8;
        const [arrowX, arrowY, arrowWidth, arrowHeight] = greeterRect(prev);
        const [dotX, dotY, dotWidth, dotHeight] = greeterRect(login._pageDots);
        const dots = login._pageDots.get_children().map(greeterRect);
        check('login Rev 35: arrows and dots are positioned around the centered block',
            greeterNear([arrowX + arrowWidth, arrowY + arrowHeight / 2, arrowWidth, arrowHeight],
                [gridX + block.x - arrowGap * s, gridY + block.y + block.height / 2, 40 * s, 40 * s]) &&
            greeterNear([dotX + dotWidth / 2, dotY, dotWidth, dotHeight],
                [gridX + login._gridWidth / 2, gridY + block.y + block.height + dotsGap * s,
                    ((8 + dotSpacing) * pageCount - dotSpacing) * s, 8 * s]) &&
            dots.every(([x, y, w, h], i) => greeterNear([x, y, w, h], [dotX + i * (8 + dotSpacing) * s, dotY, 8 * s, 8 * s])));
        prev.emit('clicked', 1);
        check('login Rev 34: paging starts one page width away',
            login._pageSlide?.from === lastPage && login._grid.translation_x === -login._gridWidth);
        check('login Rev 34: adjacent pages keep the 250 ms slide',
            await poll(() => login._grid.get_transition('translation-x')?.duration === motionTime(250), 500));
        await settle();
        check('login Rev 34: Previous lands centered at the preceding page',
            prev.visible === (lastPage > 1) && next.visible &&
            login._gridPage === lastPage - 1 && login._grid.translation_x === 0);
        login._changeGridPage(0, false);
        await settle();
        checkGrid(14);
        const [nextX, nextY, nextWidth, nextHeight] = greeterRect(next);
        const firstBlock = login._gridBounds;
        check('login Rev 35: Next sits outside the widest row on the first page',
            greeterNear([nextX, nextY + nextHeight / 2, nextWidth, nextHeight],
                [gridX + firstBlock.x + firstBlock.width + arrowGap * s,
                    gridY + firstBlock.y + firstBlock.height / 2, 40 * s, 40 * s]));

        // Fill two pages even at five columns and leave a short third page.
        const extraUsers = Array.from({length: 7}, (_, i) => new GreeterProbeUser(
            i === 2 ? 'ኃይለ ሥላሴ ተፈሪ መኮንን ወልደ ሚካኤል' : `Person ${15 + i}`, 0, null, `person${15 + i}`));
        const laterUsers = [...users.slice(capacity), ...extraUsers];
        let tallItem, tallStyle;
        try {
            // Re-create the later pages under the curtain so their new actors have never mapped.
            login.showCurtain(false);
            const addedWhileHidden = !login._grid.mapped;
            for (const user of laterUsers)
                list.addUser(user);
            const nextPage = laterUsers.slice(0, capacity).map(user => list.getItemFromUserName(user.get_user_name()));
            tallItem = nextPage[columns];
            tallStyle = tallItem._userWidget.style;
            // Make this row's maximum depend on the hidden user widget's CSS spacing at every scale.
            tallItem._userWidget.style = 'spacing: 72px;';
            login.showUsers();
            await settle();
            const firstVisit = addedWhileHidden && login._gridPage === 0 &&
                nextPage.every((item, i) => login._pages[1][i] === item && !item.mapped);
            const edges = ({x1, y1, x2, y2}) => [x1, y1, x2, y2];
            const controls = () => [
                ...[prev, next].map(arrow => {
                    const slot = arrow.get_parent().allocation;
                    // Compare the reserved slot when the arrow is unavailable at the edge.
                    return arrow.mapped ? edges(arrow.allocation).map((edge, i) => edge + (i % 2 ? slot.y1 : slot.x1))
                        : edges(slot);
                }),
                edges(login._pageDots.allocation),
            ];
            const rowTops = () => pageItems().filter((_, i) => i % columns === 0).map(item => greeterRect(avatarOf(item))[1]);
            const first = {controls: controls(), rows: rowTops()};
            const firstPageRowHeights = pageItems().slice(columns).map(item => slotSize(item).height);
            const {y, height} = login._gridBounds;
            const reservedRowHeight = y + height - slotSize(pageItems()[columns]).y;
            const frames = [];
            const settings = St.Settings.get();
            const animated = settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE;
            const id = global.stage.connect('after-paint', () =>
                frames.push({controls: controls(), sliding: !!login._pageSlide}));
            try {
                next.emit('clicked', 1);
                await settle();
            } finally {
                global.stage.disconnect(id);
            }
            const second = {controls: controls(), rows: rowTops()};
            const tallHeight = slotSize(tallItem)?.height;
            const secondPageRowHeights = pageItems().slice(columns)
                .filter(item => item !== tallItem).map(item => slotSize(item).height);
            check('login Rev 36: the tallest second-row item starts on a page that has never mapped',
                firstVisit && tallItem.mapped && tallHeight > Math.max(...firstPageRowHeights, ...secondPageRowHeights),
                {firstVisit, tallHeight, firstPageRowHeights, secondPageRowHeights});
            check('login Rev 36: the first page reserves the height of the unseen second-row item',
                firstVisit && tallItem.mapped && reservedRowHeight === tallHeight, {reservedRowHeight, tallHeight});
            const stationary = rects => rects.every((rect, i) => rect.every((edge, j) => edge === first.controls[i][j]));
            check('login Rev 36: both arrows and the dots stay fixed on every frame of paging',
                login._gridPage === 1 && prev.visible && next.visible && stationary(second.controls) &&
                frames.length > 0 && (!animated || frames.some(frame => frame.sliding)) &&
                frames.every(frame => stationary(frame.controls)), {first, second, frames});
            check('login Rev 36: both full pages align their avatar rows',
                login._pages.slice(0, 2).every(page => page.length === capacity) &&
                first.rows.length === 2 && first.rows.join() === second.rows.join(), {first, second});

            const item = pageItems().find(actor => !actor.hover && !actor.has_key_focus());
            const {frame, ring} = login._items.get(item) ?? {};
            check('login Rev 36: the focus ring is separate from the avatar', ring &&
                ring.get_parent() === frame && frame.contains(avatarOf(item)) && ring.get_n_children() === 0);
            if (ring) {
                const ringSize = ring.allocation.get_size();
                const frameSize = frame.allocation.get_size();
                const paddedAvatar = avatarOf(item).allocation.get_size().map(size => size + 10 * s);
                check('login Rev 36: the ring layer fills the padded avatar frame',
                    ring.mapped && frameSize.every((size, i) => size === paddedAvatar[i] && size === ringSize[i]),
                    {ringSize, frameSize, paddedAvatar});
                for (const [focus, opacity] of [[item, 255], [next, 0]]) {
                    const values = [ring.opacity];
                    const signal = ring.connect('notify::opacity', () => values.push(ring.opacity));
                    try {
                        const start = GLib.get_monotonic_time();
                        focus.grab_key_focus();
                        const immediate = ring.opacity === opacity;
                        const onTime = await poll(() => ring.opacity === opacity, 200) &&
                            GLib.get_monotonic_time() - start <= 200000;
                        check(`login Rev 36: ring reaches opacity ${opacity} within 200 ms of the focus change`,
                            values[0] === 255 - opacity && focus.has_key_focus() && !item.hover && onTime &&
                            (animated ? values.some(value => value > 0 && value < 255) : immediate), values);
                    } finally {
                        ring.disconnect(signal);
                    }
                }
            }
        } finally {
            login._changeGridPage(0, false);
            if (tallItem)
                tallItem._userWidget.style = tallStyle;
            for (const user of extraUsers)
                list.removeUser(user);
            await settle();
        }
        const timed = login._pages[1][1];
        const timedUser = timed.user.get_user_name();
        const userManager = dialog._userManager;
        try {
            // The probe populated the list, so take stock's path for a loaded user manager.
            dialog._userManager = {is_loaded: true, get_user: userManager.get_user.bind(userManager)};
            try {
                dialog._startTimedLogin(timedUser, 1);
            } finally {
                dialog._userManager = userManager;
            }
            const sliding = !!login._pageSlide;
            await settle();
            check('login Rev 34: stock timed login leaves its non-edge row focused after the page slide',
                sliding && !login._pageSlide && login._gridPage === 1 && timed.has_key_focus());
            check('login Rev 34: the stock countdown reaches GDM for the focused user',
                await poll(() => autoLoginUser === timedUser, 1500));
        } finally {
            dialog._timedLoginBatch?.cancel();
            dialog._timedLoginBatch = null;
            timed.hideTimedLoginIndicator();
        }
        login._changeGridPage(0, false);
        await settle();
        await tapBouncerKey(Clutter.KEY_Page_Down);
        await settle();
        check('login Rev 34: Page Down reaches page one', login._gridPage === 1);
        await tapBouncerKey(Clutter.KEY_Page_Up);
        await settle();
        check('login Rev 34: Page Up reaches page zero', login._gridPage === 0);
        pageItems()[columns - 1].grab_key_focus();
        await tapBouncerKey(Clutter.KEY_Right);
        check('login Rev 34: Right crosses rows within the same page',
            login._gridPage === 0 && pageItems()[columns].has_key_focus());
        await tapBouncerKey(Clutter.KEY_Up);
        check('login Rev 34: Up moves by one row in the same column', pageItems()[0].has_key_focus());
        await tapBouncerKey(Clutter.KEY_Down);
        check('login Rev 34: Down moves by one row in the same column', pageItems()[columns].has_key_focus());
        pageItems().at(-1).grab_key_focus();
        await tapBouncerKey(Clutter.KEY_Right);
        await settle();
        check('login Rev 34: keyboard can cross the page edge', login._gridPage === 1 && pageItems()[0].has_key_focus());
        await tapBouncerKey(Clutter.KEY_Left);
        await settle();
        check('login Rev 34: Left from the first item focuses the previous page’s last item',
            login._gridPage === 0 && pageItems().at(-1).has_key_focus());
        await tapBouncerKey(Clutter.KEY_Right);
        await settle();
        greeterSwipe(login, -60, 0);
        await settle();
        check('login Rev 34: horizontal swipe pages through stock gesture input', login._gridPage === 0);

        const pointer = global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        const savedPointer = global.get_pointer().slice(0, 2);
        const button = state => pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
        const move = async (x, y) => {
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
            await poll(() => {
                const [pointerX, pointerY] = global.get_pointer();
                return Math.abs(pointerX - x) <= 1 && Math.abs(pointerY - y) <= 1;
            }, 200);
            await paintFrame();
        };
        const startItem = pageItems()[columns - 1];
        const {x, y, width: avatarWidth, height: avatarHeight} = allocatedBounds(avatarOf(startItem));
        const startX = Math.round(x + avatarWidth / 2), startY = Math.round(y + avatarHeight / 2);
        const ring = login._items.get(startItem).ring;
        const controls = () => [...[prev, next].map(arrow => arrow.get_parent()), login._pageDots]
            .flatMap(({allocation: {x1, y1, x2, y2}}) => [x1, y1, x2, y2]).join();
        const fixedControls = controls();
        const frames = [];
        const watch = global.stage.connect('after-paint', () => frames.push(controls()));
        let pressed = false;
        try {
            for (const [fraction, target] of [[0.2, 0], [0.6, 1]]) {
                await move(startX, startY);
                const wasHovered = startItem.hover && await poll(() => ring.opacity === 255, 200);
                button(Clutter.ButtonState.PRESSED);
                pressed = true;
                const samples = [];
                for (let i = 1; i <= 8; i++) {
                    const distance = -Math.round(login._gridWidth * fraction * i / 8);
                    await move(startX + distance, startY);
                    samples.push({distance, offset: login._grid.translation_x, page: login._gridPage,
                        dragging: login._pageSlide?.dragging});
                }
                // Let the pan's velocity history expire so the release tests distance.
                await wait(200);
                check(`login Rev 37: the ${fraction * 100}% mouse drag tracks the pointer before committing`,
                    samples.every(sample => sample.dragging && sample.page === 0 &&
                        Math.abs(sample.distance - sample.offset) <= 2), samples);
                check(`login Rev 37: the ${fraction * 100}% drag fades the account ring`, wasHovered && ring.opacity === 0);
                button(Clutter.ButtonState.RELEASED);
                pressed = false;
                await settle();
                check(`login Rev 37: the ${fraction * 100}% mouse drag settles on page ${target + 1} without selecting the account`,
                    login.page === 'users' && login._gridPage === target && login._grid.translation_x === 0 &&
                    (!target || pageItems()[0].has_key_focus()));
            }
            check('login Rev 37: both arrow slots and the dots stay fixed on every drag and snap frame',
                frames.length > 0 && frames.every(frame => frame === fixedControls));

            login._changeGridPage(0, false);
            await settle();
            await move(startX, startY);
            const scroll = async (dx, dy) => {
                const send = (x, y, flags) => pointer.notify_scroll_continuous(GLib.get_monotonic_time(),
                    x, y, Clutter.ScrollSource.FINGER, flags);
                for (let i = 0; i < 8; i++) {
                    send(dx, dy, Clutter.ScrollFinishFlags.NONE);
                    await wait(20);
                }
                send(0, 0, Clutter.ScrollFinishFlags.HORIZONTAL | Clutter.ScrollFinishFlags.VERTICAL);
                await settle();
            };
            await scroll(0, -40);
            check('login Rev 37: two-finger vertical scroll leaves the users page in place',
                login.page === 'users' && login._gridPage === 0 && login._grid.translation_x === 0);
            await scroll(40, 0);
            check('login Rev 37: two-finger horizontal scroll reaches the next page',
                login.page === 'users' && login._gridPage === 1 && login._grid.translation_x === 0);

            login._changeGridPage(0, false);
            await settle();
            await move(startX, startY);
            button(Clutter.ButtonState.PRESSED);
            pressed = true;
            await move(startX - 2, startY);
            button(Clutter.ButtonState.RELEASED);
            pressed = false;
            const picked = await poll(() => login.page === 'bouncer' && dialog._user === startItem.user, 1000);
            check('login Rev 37: a mouse click under the drag threshold selects the account', picked);
            await settle();
            if (picked) {
                login.goBack();
                await settle();
            }
        } finally {
            if (pressed)
                button(Clutter.ButtonState.RELEASED);
            global.stage.disconnect(watch);
            await move(...savedPointer);
        }

        const direction = login._grid.get_text_direction();
        login._grid.set_text_direction(Clutter.TextDirection.RTL);
        try {
            await paintFrame();
            const [x, , width] = greeterRect(next);
            check('login Rev 34: RTL mirrors the next arrow and stock order on screen',
                Math.abs(x + width - gridX - login._gridBounds.x + arrowGap * s) <= 1 &&
                greeterRect(avatarOf(pageItems()[0]))[0] > greeterRect(avatarOf(pageItems()[columns - 1]))[0]);
            pageItems().at(-1).grab_key_focus();
            await tapBouncerKey(Clutter.KEY_Left);
            await settle();
            check('login Rev 34: RTL crosses the left page edge', login._gridPage === 1 && pageItems()[0].has_key_focus());
            await tapBouncerKey(Clutter.KEY_Page_Up);
            await settle();
        } finally {
            login._grid.set_text_direction(direction);
        }

        next.emit('clicked', 1);
        await settle();
        const focused = global.stage.key_focus;
        const pageSize = pageItems().length;
        const extra = new GreeterProbeUser('New account', 0);
        list.addUser(extra);
        await paintFrame();
        list.removeUser(extra);
        await paintFrame();
        check('login Rev 34: adding and removing an account keeps the current page and focus',
            login._gridPage === 1 && pageItems().length === pageSize && global.stage.key_focus === focused);
        const removed = pageItems()[0];
        const removedUser = removed.user;
        prev.emit('clicked', 1);
        await settle();
        next.emit('clicked', 1);
        check('login Rev 34: page slide has the first arriving user as its focus target', login._pageSlide?.item === removed);
        list.removeUser(removedUser);
        check('login Rev 34: removal drops the actor from cached pages and slots synchronously',
            !login._pages.flat().includes(removed) && !login._gridSlots.has(removed));
        // Interrupt in the same turn, before the account-change idle can repack.
        login._finishPageSlide();
        await settle();
        check('login Rev 34: a removed slide target is replaced by a current item for focus',
            login._gridPage === 1 && pageItems()[0].has_key_focus() && !login._grid.get_children().includes(removed));
        list.addUser(removedUser);
        await settle();

        const selected = list.getItemFromUserName(users[11].get_user_name());
        selected.grab_key_focus();
        const animations = St.Settings.get();
        const finish = login._finishUsersFade;
        const landings = [];
        login._finishUsersFade = function (...args) {
            const transition = this._userTransition;
            if (transition?.clone)
                landings.push([greeterRect(transition.clone), greeterRect(transition.target)]);
            return finish.apply(this, args);
        };
        try {
            await tapBouncerKey(Clutter.KEY_Return);
            const moving = await poll(() => !!login._userTransition?.clone, 600, 15);
            check('login Rev 34: shared avatar starts before PAM answers', moving &&
                !dialog._notListedButton.reactive && login.page === 'bouncer');
            check('login Rev 34: the pick paints a stand-in while the real entry waits for PAM',
                login._pickField?.mapped && !login._pickField.reactive && login._pickField.allocation.get_height() > 0 &&
                !prompt._entryArea.visible && !prompt._entry.reactive);
            const firstAnswer = pendingPassword;
            selected.emit('activate');
            check('login Rev 34: activation is ignored during the glide', pendingPassword === firstAnswer);
            const fieldFrames = [];
            const fieldPaint = global.stage.connect('after-paint', () => {
                const standIn = login._pickField;
                const field = standIn ?? prompt._entryArea;
                fieldFrames.push({standIn: !!standIn, opacity: field.mapped ? field.get_paint_opacity() : 0,
                    time: GLib.get_monotonic_time() / 1000,
                    elapsed: prompt._inputWell.get_transition('opacity')?.get_elapsed_time()});
            });
            try {
                await poll(() => {
                    const frame = fieldFrames.at(-1);
                    return frame?.standIn && frame.opacity >= 64 && frame.opacity < 255;
                }, 400);
                pendingInfo();
                await settle();
            } finally {
                global.stage.disconnect(fieldPaint);
            }
            const partial = fieldFrames.find(frame => frame.standIn && frame.opacity >= 64 && frame.opacity < 255);
            const full = fieldFrames.find(frame => !frame.standIn && frame.opacity === 255);
            check('login Rev 34: painted field opacity never drops at the swap and reaches 255 during the controls fade',
                partial && full && fieldFrames.some(frame => !frame.standIn && frame.opacity < 255) &&
                fieldFrames.every((frame, i) => i === 0 || frame.opacity >= fieldFrames[i - 1].opacity) &&
                full.time - partial.time + partial.elapsed <= motionTime(150) + outputPeriodMs(), fieldFrames);
            check('login Rev 34: a PAM info message enables the real password entry before the first question',
                !login._pickField && prompt._entryArea.mapped && prompt._entry === prompt._passwordEntry &&
                prompt._entry.reactive && prompt._entry.clutter_text.editable && prompt._entry.clutter_text.has_key_focus());
            await tapBouncerKey(Clutter.KEY_x);
            const typedEarly = prompt._entry.text === 'x';
            pendingPassword();
            await tapBouncerKey(Clutter.KEY_y);
            check('login Rev 34: typing works both before and after the first PAM question',
                typedEarly && prompt._entry.reactive && prompt._entry.text === 'xy');
            const widget = prompt._userWell.child;
            check('login Rev 34: password has a plain name label and fully visible controls', widget._user === selected.user &&
                widget.label_actor?.get_parent() === widget && !widget.label_actor.reactive &&
                widget.label_actor.get_paint_opacity() === 255 &&
                !widget.get_children().some(actor => actor instanceof St.Button) &&
                widget._avatar.get_paint_opacity() === 255 && prompt._inputWell.opacity === 255 &&
                login.backButton.opacity === 255 && login.signInButton.opacity === 255 && !login._grid.mapped);
            checkPasswordName(selected.user);
            login.backButton.emit('clicked', 1);
            await settle();
            check('login Rev 34: Back reverses the glide to the current page and selected item',
                login._gridPage === 1 && selected.has_key_focus() && !login.backButton.visible && !prompt.visible &&
                selected.get_paint_opacity() === 255 && avatarOf(selected).get_paint_opacity() === 255);
            check('login Rev 34: both glides land within one pixel of the real avatar',
                landings.length === 2 && landings.every(([clone, avatar]) => greeterNear(clone, avatar)), landings);
            selected.emit('activate');
            pendingPassword();
            await settle();
            await tapBouncerKey(Clutter.KEY_Escape);
            const reversing = await poll(() => !!login._userTransition?.reverse && !!login._userTransition.clone, 600, 15);
            await settle();
            check('login Rev 34: Escape reverses the glide to the selected user',
                reversing && login.page === 'users' && selected.has_key_focus() && !prompt.visible);
            animations.inhibit_animations();
            try {
                prev.emit('clicked', 1);
                check('login Rev 34: animations off pages immediately', login._gridPage === 0 &&
                    !login._pageSlide && login._grid.translation_x === 0);
                next.emit('clicked', 1);
                await settle();
                selected.emit('activate');
                await poll(() => dialog._userSelectionBox.get_transition('opacity'), 600, 10);
                check('login Rev 34: animations off uses the 100 ms cross-fade without a clone',
                    !login._userTransition?.clone && dialog._userSelectionBox.get_transition('opacity')?.duration === motionTime(100));
                pendingPassword();
                await settle();
                login.goBack();
                await settle();
            } finally {
                animations.uninhibit_animations();
            }
        } finally {
            delete login._finishUsersFade;
        }

        for (const disabled of [false, true]) {
            const route = disabled ? 'disabled list' : 'Other user';
            const target = disabled ? 'curtain' : 'users';
            const openUsername = async () => {
                if (disabled) {
                    login.showCurtain(false);
                    dialog._disableUserList = true;
                    greeterSwipe(login, 0, 60);
                } else {
                    dialog._notListedButton.emit('clicked', 1);
                }
                await settle();
            };
            const submitUsername = async () => {
                pendingPassword = pendingButton = null;
                prompt._entry.grab_key_focus();
                prompt._entry.text = 'typed-user';
                await paintFrame();
                await tapBouncerKey(Clutter.KEY_Return);
            };
            await openUsername();
            check(`login Rev 34: ${route} opens the username question directly`, login.page === 'bouncer' &&
                prompt._entry === prompt._textEntry && !login._grid.mapped && !dialog._notListedButton.mapped &&
                prompt._userWell.child._avatar.child instanceof St.Bin);
            await tapBouncerKey(Clutter.KEY_Escape);
            await settle();
            check(`login Rev 34: Escape from ${route} username returns to ${target}`, login.page === target && !prompt.visible);
            await openUsername();
            const well = prompt._userWell;
            const avatar = well.child._avatar;
            const name = well.child._label;
            const sample = () => [well, avatar].flatMap(actor => [...greeterRect(actor), actor.opacity,
                actor.scale_x, actor.scale_y, actor.translation_x, actor.translation_y]);
            const waiting = [];
            const answering = [];
            const baseline = sample();
            let answered = false;
            const signal = global.stage.connect('after-paint', () => {
                if (!pendingPassword)
                    return;
                const frame = {geometry: sample(), areaMapped: prompt._entryArea.mapped, areaOpacity: prompt._entryArea.opacity,
                    areaDuration: prompt._entryArea.get_transition('opacity')?.duration, nameOpacity: name.opacity};
                if (answered) {
                    const incoming = [prompt._chromeosTitle.clutter_text, prompt._entry.clutter_text, login.signInButton.child, name];
                    answering.push({...frame, durations: incoming.map(actor => actor.get_transition('opacity')?.duration)});
                } else {
                    const fade = login._usernameFade;
                    waiting.push({...frame, snapshot: fade?.actor?.mapped, text: fade?.pieces.map(([piece]) => piece.text),
                        nextSensitive: login.signInButton.reactive});
                }
            });
            try {
                await submitUsername();
                await paintFrame();
                if (!disabled)
                    prompt.setMessage('Probe PAM error while waiting', MessageType.ERROR);
                await paintFrame();
                await paintFrame();
                check(`login Rev 34: ${route} keeps the submitted username visible while PAM waits`,
                    waiting.length >= 3 && waiting.every(frame => frame.areaMapped && frame.areaOpacity === 255 &&
                        frame.areaDuration === undefined && frame.snapshot && frame.nameOpacity === 0 &&
                        frame.text?.join() === 'Enter username,typed-user,Next' && !frame.nextSensitive), waiting);
                const answer = pendingPassword;
                answered = true;
                answer?.();
                const finished = await poll(() => !login._usernameFade && prompt._passwordEntry.clutter_text.opacity === 255, 250);
                await paintFrame();
                check(`login Rev 34: Enter submits ${route} username and advances to the password question`,
                    !!answer && prompt._entry === prompt._passwordEntry && prompt._chromeosTitle.text === 'Enter password' &&
                    login.signInButton.label === 'Sign in' && name.text === 'typed-user' && finished);
                const passwordReactive = prompt._passwordEntry.reactive;
                const passwordFocused = prompt._passwordEntry.clutter_text.has_key_focus();
                check(`login Rev 34: the password field takes keyboard focus after the ${route} username`,
                    passwordReactive && passwordFocused, {passwordReactive, passwordFocused});
                const maxWidth = name.get_theme_node().get_max_width();
                const labelWidth = name.allocation.get_width();
                check(`login Rev 35: ${route} password caps the typed name at 248 UI px`,
                    maxWidth === 248 * s && labelWidth <= 248 * s, {maxWidth, labelWidth, scale: s});
                check('login Rev 34: only the incoming text fades over 100 ms after PAM replies',
                    answering[0]?.nameOpacity === 0 &&
                    answering.some(frame => frame.durations.every(duration => duration === motionTime(100))) &&
                    answering.every(frame => frame.areaMapped && frame.areaOpacity === 255 && frame.areaDuration === undefined) &&
                    name.opacity === 255, answering);
                check('login Rev 34: the generic avatar and name well stay stationary during the fade',
                    [...waiting, ...answering].every(({geometry}) => greeterNear(geometry, baseline)) &&
                    well.child._avatar === avatar, {baseline, waiting, answering});
            } finally {
                global.stage.disconnect(signal);
            }
            login.backButton.emit('clicked', 1);
            await settle();
            check(`login Rev 34: Back from ${route} password returns to ${target}`, login.page === target && !prompt.visible);

            await openUsername();
            await submitUsername();
            const snapshot = login._usernameFade?.actor;
            if (disabled)
                prompt.reset();
            else
                await tapBouncerKey(Clutter.KEY_Escape);
            check(`login Rev 34: ${disabled ? 'prompt.reset()' : 'Escape'} clears the held username snapshot`,
                !!snapshot && !login._usernameFade && !dialog.get_children().includes(snapshot) &&
                prompt._chromeosTitle.clutter_text.opacity === 255 && login.signInButton.child.opacity === 255);
            await settle();
            if (disabled) {
                await openUsername();
                await submitUsername();
                const fade = login._usernameFade;
                pendingPassword?.(false);
                const fading = fade?.started && login._usernameFade === fade;
                await settle();
                check('login Rev 34: a non-secret PAM question also fades in with the entered name',
                    fading && prompt._entry === prompt._textEntry && prompt._chromeosTitle.text === 'One-time code' &&
                    prompt._userWell.child._label.text === 'typed-user' && prompt._userWell.child._label.opacity === 255 &&
                    prompt._textEntry.clutter_text.opacity === 255);
                login.goBack();
                await settle();
            } else {
                await openUsername();
                await submitUsername();
                const snapshot = login._usernameFade?.actor;
                pendingButton?.();
                const cleared = !login._usernameFade && !dialog.get_children().includes(snapshot);
                await paintFrame();
                check('login Rev 34: a button answer replaces the held username immediately',
                    !!snapshot && cleared && prompt._authButton.mapped && prompt._authButton.label === buttonLabel &&
                    !prompt._entryArea.visible);
                login.goBack();
                await settle();
            }
        }
        // Narrow the allocation to exercise sheet fallback and to verify that
        // wide mode still follows the monitor while the allocation is narrower.
        dialog._disableUserList = false;
        login.raiseCurtain();
        await settle();
        const allocate = login.allocate;
        let width = login._gridWidth;
        login.allocate = function (box) {
            const x = box.x1 + Math.round((box.get_width() - width) / 2);
            allocate.call(this, new Clutter.ActorBox({x1: x, y1: box.y1, x2: x + width, y2: box.y2}));
        };
        try {
            const layouts = isWide() ? [[1500, 5, '10,4']] : [[800, 4, '8,6'], [570, 3, '6,6,2']];
            for (const [logicalWidth, columns, pages] of layouts) {
                login._changeGridPage(0, false);
                await settle();
                pageItems()[0].grab_key_focus();
                width = logicalWidth * s;
                const frames = [];
                const signal = global.stage.connect('after-paint', () => {
                    const [left, top, viewportWidth, viewportHeight] = greeterRect(login._gridViewport);
                    if (viewportWidth !== width)
                        return;
                    const arrows = [prev, next].filter(arrow => arrow.mapped).map(greeterRect);
                    const rects = new Map();
                    const outside = [];
                    for (const item of login._grid.get_children().filter(actor => actor.mapped)) {
                        const rect = greeterRect(item);
                        const [x, y, w, h] = rect;
                        if (x >= left + viewportWidth || x + w <= left)
                            continue; // Outgoing items can still be mapped beyond the viewport clip.
                        const name = item.user.get_user_name();
                        rects.set(name, rect);
                        if (x < left || y < top || x + w > left + viewportWidth || y + h > top + viewportHeight ||
                            arrows.some(([ax, ay, aw, ah]) => x < ax + aw && x + w > ax && y < ay + ah && y + h > ay))
                            outside.push(name);
                    }
                    frames.push({rects, outside});
                });
                try {
                    dialog.queue_relayout();
                    await poll(() => login._gridWidth === width && login._gridColumns === columns);
                    await settle();
                } finally {
                    global.stage.disconnect(signal);
                }
                const settled = new Map(pageItems().map(item => [item.user.get_user_name(), greeterRect(item)]));
                check(`login Rev 34: every painted item is in its final slot from the first ${logicalWidth}px frame`,
                    frames.length > 0 && frames.every(({rects, outside}) => rects.size === settled.size && !outside.length &&
                        [...rects].every(([name, rect]) => settled.has(name) && greeterNear(rect, settled.get(name)))),
                frames.map(({rects, outside}) => ({items: [...rects], outside})));
                check(`login Rev 34: ${logicalWidth}px gives ${columns} columns and pages of ${pages}`,
                    login._gridWidth === width && login._gridColumns === columns &&
                    login._pages.map(items => items.length).join() === pages &&
                    login._pageDots.get_n_children() === pages.split(',').length);
                checkGrid(14);
                const [x, , arrowWidth] = greeterRect(next);
                const [dialogX] = dialog.get_transformed_position();
                check('login Rev 34: the next arrow fits inside the narrow dialogue with its outer margin',
                    arrowWidth === 40 * s && x + arrowWidth <= dialogX + width - 24 * s + 1);
                pageItems()[columns - 1].grab_key_focus();
                await tapBouncerKey(Clutter.KEY_Down);
                check('login Rev 34: Down uses the narrow column count',
                    pageItems()[2 * columns - 1].has_key_focus());
                await tapBouncerKey(Clutter.KEY_Right);
                await settle();
                check('login Rev 34: Right crosses the narrow page boundary',
                    login._gridPage === 1 && pageItems()[0].has_key_focus());
                if (login._pages.length > 2) {
                    login._changeGridPage(0, false);
                    await settle();
                    const outgoing = pageItems();
                    const distant = new GreeterProbeUser('New distant account');
                    const viewport = login._gridViewport;
                    const frames = [];
                    // Keep the first paint even if another layout is already queued.
                    const signal = global.stage.connect('after-paint', () => {
                        const {x: left, width: viewportWidth} = allocatedBounds(viewport);
                        const items = pageItems().map(item => {
                            const {x, width: itemWidth} = allocatedBounds(item);
                            return {mapped: item.mapped, opacity: item.get_paint_opacity(), x, width: itemWidth};
                        });
                        frames.push({viewport: [left, viewportWidth], allocated: viewport.has_allocation(),
                            outgoingMapped: outgoing.filter(item => item.mapped).length, items});
                    });
                    try {
                        list.addUser(distant);
                        const target = list.getItemFromUserName(distant.get_user_name());
                        list.scrollToItem(target);
                        const jumpState = {page: login._gridPage, slide: !!login._pageSlide,
                            translation: login._grid.translation_x, visible: target.visible, onPage: pageItems().includes(target)};
                        const jumped = jumpState.page === 2 && !jumpState.slide && jumpState.translation === 0 &&
                            jumpState.visible && jumpState.onPage;
                        global.stage.queue_redraw();
                        const allocated = await poll(() => frames.some(frame => frame.allocated));
                        const focus = target.has_key_focus();
                        check('login Rev 34: immediately scrolling to a newly added distant user jumps without a slide',
                            jumped && focus && allocated && frames.every(({viewport: [left, viewportWidth], outgoingMapped, items}) =>
                                viewportWidth > 0 && !outgoingMapped && items.length > 0 &&
                                items.every(({mapped, opacity, x, width: w}) => mapped && opacity > 0 && w > 0 &&
                                    x >= left && x + w <= left + viewportWidth)), {...jumpState, focus, allocated, frames});
                    } finally {
                        global.stage.disconnect(signal);
                        list.removeUser(distant);
                    }
                }
            }
        } finally {
            delete login.allocate;
            dialog.queue_relayout();
            await paintFrame();
        }
        check('login Rev 34: painted grid items and clones stay inside their permitted bounds',
            driver._greeterViolations.length === 0, driver._greeterViolations);
        const errors = shellErrorsSince(logOffset, /JS ERROR|CRITICAL|double free/);
        check('login Rev 34: username submission, Back and account removal produce no Shell errors', !errors.length, errors);
    } finally {
        restoreUserLookup();
        login.showCurtain(false);
        prompt._userVerifier.begin = saved.begin;
        prompt._userVerifier.needsUsername = saved.needsUsername;
        dialog._greeter = saved.greeter;
        dialog._disableUserList = saved.disable;
        dialog._userListLoaded = saved.loaded;
        delete list.addUser;
        for (const item of [...list._items.values()])
            list.removeUser(item.user);
        for (const user of saved.users)
            list.addUser(user);
        await restoreScale?.();
        driver._greeterPhase = 'after Rev 34';
    }
}

async function loginFooterRev23(ext, check) {
    const dialog = Main.screenShield._dialog;
    const login = ext.stateObj._features.get('login-screen')._dialogs.get(dialog);
    const list = dialog._userList;
    const prompt = dialog._authPrompt;
    const originalBegin = prompt.begin;
    const originalNeedsUsername = prompt._userVerifier.needsUsername;
    const originalGreeter = dialog._greeter;
    const originalUsers = [...list._items.values()].map(item => item.user);
    const originalDisable = dialog._disableUserList;
    const originalLoaded = dialog._userListLoaded;
    const users = ['Alex', 'Sam', 'Taylor'].map(name => new GreeterProbeUser(name));
    const bounds = actor => {
        const [x, y] = actor.get_transformed_position();
        const [w, h] = actor.get_transformed_size();
        return {x, y, w, h};
    };
    const near = (a, b) => Math.abs(a - b) <= 1;
    const resets = [];
    const resetId = prompt.connect('reset', (_prompt, type) => resets.push(type));
    // Keep the real reset, selection and prompt paths; only PAM's begin is stubbed.
    prompt.begin = function ({hold} = {}) {
        this.verificationStatus = AuthPromptStatus.VERIFYING;
        this.updateEntry(true);
        this.setQuestion('Password');
        this.emit('prompted');
        hold?.release();
    };
    prompt._userVerifier.needsUsername = () => true;
    dialog._greeter = {call_select_session() { return Promise.resolve(); }};
    const resetForUsername = async () => {
        prompt._entry.grab_key_focus();
        // Shell 51 reset() accepts no beginRequest: needsUsername() plus a status
        // other than VERIFICATION_IN_PROGRESS selects ResetType.PROVIDE_USERNAME.
        prompt.verificationStatus = AuthPromptStatus.NOT_VERIFYING;
        resets.length = 0;
        dialog._authPrompt.reset();
        await wait(700);
        check('loginFooterRev23: stock reset requests a username', resets[0] === ResetType.PROVIDE_USERNAME,
            {resets});
    };
    const restoreUserLookup = stubGreeterUserLookup(dialog);
    try {
        list.addUser = function (user) {
            if (user instanceof GreeterProbeUser)
                Object.getPrototypeOf(this).addUser.call(this, user);
        };
        dialog._userListLoaded = true;
        dialog._disableUserList = false;
        login.showCurtain(false);
        for (const user of originalUsers)
            list.removeUser(user);
        for (const user of users)
            list.addUser(user);
        login.raiseCurtain();
        await wait(700);
        const screen = bounds(dialog);
        const other = bounds(dialog._notListedButton);
        check('loginFooterRev23: Other user is centered on the users page', login.page === 'users' &&
            dialog._userSelectionBox.visible && !login.backButton.visible && !login.signInButton.visible &&
            near(other.x + other.w / 2, screen.x + screen.w / 2), {page: login.page, other, screen});
        loginA11yPanel('users after reset', login, check);
        await shot('login-users-footer', global.stage, 0);

        list.getItemFromUserName('sam').emit('activate');
        await wait(400);
        check('loginFooterRev23: password keeps Back and Sign in in the footer',
            login.page === 'bouncer' && prompt.visible && prompt._entry === prompt._passwordEntry &&
            login.backButton.visible && login.signInButton.visible && !dialog._userSelectionBox.visible);
        loginA11yPanel('password after reset', login, check);
        await shot('login-password-footer', global.stage, 0);

        await resetForUsername();
        check('loginFooterRev23: password reset with several users hides Back and Sign in',
            login.page === 'users' && dialog._userSelectionBox.visible && !prompt.visible &&
            !login.backButton.visible && !login.signInButton.visible,
        {page: login.page, selection: dialog._userSelectionBox.visible,
            back: login.backButton.visible, signIn: login.signInButton.visible});
        login.showCurtain();
        login.sync();
        check('loginFooterRev23: returning users keep Back and Sign in hidden', login._returningUsers &&
            !login.backButton.visible && !login.signInButton.visible);
        await wait(700);

        for (const user of users.slice(1))
            list.removeUser(user);
        login.raiseCurtain();
        await wait(700);
        check('loginFooterRev23: one user opens their password page', login.page === 'bouncer' &&
            dialog._user === users[0] && prompt.visible && prompt._entry === prompt._passwordEntry);
        await resetForUsername();
        check('loginFooterRev23: password reset with one user returns to the curtain',
            login.page === 'curtain' && !dialog._userSelectionBox.visible && !prompt.visible &&
            !login.backButton.visible && !login.signInButton.visible && !login._returning && login._progress.value === 0,
        {page: login.page, selection: dialog._userSelectionBox.visible,
            back: login.backButton.visible, signIn: login.signInButton.visible});
    } finally {
        restoreUserLookup();
        login.showCurtain(false);
        prompt.disconnect(resetId);
        prompt.begin = originalBegin;
        prompt._userVerifier.needsUsername = originalNeedsUsername;
        dialog._greeter = originalGreeter;
        dialog._disableUserList = originalDisable;
        dialog._userListLoaded = originalLoaded;
        delete list.addUser;
        for (const item of [...list._items.values()])
            list.removeUser(item.user);
        for (const user of originalUsers)
            list.addUser(user);
    }
}

export {greeterCoverProbe, greeterLoginBlurProbe, loginBouncerSheet, loginFooterRev23, loginGridRev34};

import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import System from 'system';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {QuickToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';

import {startDecodeHeartbeat} from './wallpaperDecodeGap.js';

export async function greeterUserScenes(ext, check,
    {User, poll, paintFrame, probeScale, contrastRatio, sampleGreeterBackdrop, log, expectCard = false}) {
    const dialog = Main.screenShield._dialog;
    const login = ext.stateObj._features.get('login-screen')._dialogs.get(dialog);
    const {_userList: list, _authPrompt: prompt} = dialog;
    const {paletteFromData, greeterUsersDirectory} = await import(`file://${ext.path}/lib/greeterTheme.js`);
    const {deriveGreeterPaletteData} = await import(`file://${ext.path}/lib/greeterScheme.js`);
    const {buildScheme, dynamicColorStats} = await import(`file://${ext.path}/features/dynamicColor.js`);
    const {bouncerCardStyle, bouncerInk} = await import(`file://${ext.path}/lib/bouncer.js`);
    const {BOUNCER_DIM, curtainDim, curtainScrimOpacity} = await import(`file://${ext.path}/lib/lockCurtainDim.js`);
    const {GreeterCover, rememberGreeterUid} = await import(`file://${ext.path}/lib/greeterCover.js`);
    const {deleteTree} = await import(`file://${ext.path}/lib/desktopActions.js`);
    const root = Gio.File.new_for_path(greeterUsersDirectory());
    const uid = new Gio.Credentials().get_unix_user();
    const coverStripe = 0xfa9660ff;
    const fixtures = [
        {name: 'Scene-light', uid, time: 2, seed: 0xff2b6b31, light: true, color: 0x293d56ff},
        {name: 'Scene-dark', uid: uid + 1, time: 1, seed: 0xff7542be, light: false, color: 0x27193aff},
        {name: 'Scene-invalid', uid: uid + 2, time: 0, invalid: true},
        {name: 'Scene-foreign', uid: uid + 3, time: 0, foreign: true},
        {name: 'Scene-missing', uid: uid + 4, time: 0, missing: true},
        {name: 'Scene-shared-light', uid: uid + 5, time: 0, sameAsShared: true, seed: 0xff476a98, light: true},
        {name: 'Scene-shared-dark', uid: uid + 6, time: 0, sameAsShared: true, seed: 0xffba583a, light: false},
    ];
    for (const fixture of fixtures) {
        const {seed = 0xff225588, light = false} = fixture;
        fixture.theme = {seed, style: 'standard', contrast: 'standard', light};
        fixture.palette = paletteFromData(deriveGreeterPaletteData(fixture.theme)).palette;
    }
    const users = fixtures.map(fixture => new User(fixture.name, fixture.time, fixture.uid));
    const saved = {users: [...list._items.values()].map(item => item.user), addUser: list.addUser,
        begin: prompt._userVerifier.begin, needsUsername: prompt._userVerifier.needsUsername, greeter: dialog._greeter,
        loaded: dialog._userListLoaded, disabled: dialog._disableUserList,
        style: dialog.style, rootLight: dialog.has_style_class_name('andromeda-login-light')};
    const accessibility = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const savedContrast = accessibility.get_boolean('high-contrast');
    const savedBlur = login.theme.blur;
    const savedRead = login._scenes._read;
    const colorsFeature = ext.stateObj._features.get('dynamic-color');
    const savedDeviceTheme = colorsFeature._shellTheme;
    const deviceTheme = savedDeviceTheme && !fixtures.some(fixture => fixture.seed === savedDeviceTheme.seed)
        ? savedDeviceTheme : {seed: 0xff275bb4, style: 'standard', contrast: 'standard', light: false};
    const qs = Main.panel.statusArea.quickSettings.menu;
    const toggle = new QuickToggle({title: 'Menu tint probe', icon_name: 'emblem-ok-symbolic',
        toggle_mode: true, checked: true});
    const fills = new Map();
    const installedSeed = () => colorsFeature._installedSet?.data.seed;
    const sampleToggle = async theme => {
        const ready = await poll(() => installedSeed() === theme.seed, 4500);
        qs.open({animate: false});
        try {
            const mapped = await poll(() => toggle.mapped);
            await paintFrame();
            const {red, green, blue, alpha} = toggle.get_theme_node().get_background_color();
            const fill = (red << 16) | (green << 8) | blue;
            const expected = buildScheme(theme.seed, !theme.light, theme.style, theme.contrast, 'greeter').roles.primary & 0xffffff;
            fills.set(theme.seed, fill);
            check(`greeter menu tint: seed ${theme.seed.toString(16)} paints the checked Quick Settings toggle`,
                ready && mapped && alpha === 255 && fill === expected, {ready, mapped, fill, expected, alpha});
        } finally {
            qs.close({animate: false});
            await poll(() => !qs.actor.mapped);
        }
    };
    let frame = 0;
    const installs = [];
    const parses = [];
    const install = colorsFeature._installShell;
    const prepareShell = colorsFeature._prepareGreeterShell;
    const pacer = ext.stateObj._features.get('gc-pacing')?.pacer;
    let paintId = 0;
    let pauseSceneTiming = null;
    let pickSpans = null;
    const recordPickTiming = (name, start) => {
        const end = GLib.get_monotonic_time();
        pickSpans?.push({name, start, end});
        return (end - start) / 1000;
    };
    let releaseCold;
    let stalledRead;
    const coldGate = new Promise(resolve => { releaseCold = resolve; });
    login._scenes._read = async (id, ...args) => {
        if (id === stalledRead?.uid)
            await stalledRead.ready;
        if (id === fixtures[1].uid)
            await coldGate;
        const fixture = fixtures.find(candidate => candidate.uid === id);
        if (fixture?.sameAsShared)
            return {sameAsShared: true, palette: fixture.palette, theme: fixture.theme};
        return savedRead(id, ...args);
    };
    const savedPower = login._powerSaving;
    const restoreScale = await probeScale(check);
    await login._wallpaperLoad?.ready;
    const savedBackdrop = login._sharedBackdrop;
    if (!savedBackdrop?.content) {
        // Default probe runs have no exported device wallpaper. Give the shared
        // fallback a texture so the check distinguishes it from an empty layer.
        const pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 32, 32);
        pixbuf.fill(0x2e3436ff);
        const content = login._wallpaperTexture({bytes: GLib.Bytes.new(pixbuf.get_pixels()),
            width: pixbuf.width, height: pixbuf.height, stride: pixbuf.rowstride, alpha: false}, 1, login._sceneSize);
        login._setSharedWallpaper(content, pixbuf);
    }
    const paths = [];
    const syntheticOwners = new Map();
    const query = Gio.File.prototype.query_info_finish;
    const sceneSettled = () => !login._userTransition && !login._sceneChange && !login._returning && !login._pageSlide &&
        !login._pageIdle && !login._pagePaint && !login._panelInkPaint && !login._syncId &&
        !login._progress.get_transition('value');
    const settle = () => poll(sceneSettled, 4500);
    const item = index => list.getItemFromUserName(users[index].get_user_name());
    const pick = index => dialog._onUserListActivated(item(index));
    const panelLight = () => Main.panel.statusArea.quickSettings.has_style_class_name('chromeos-status-bar-light');
    const themeReady = fixture => {
        const set = colorsFeature._preparedSets.get(colorsFeature._greeterThemeKey(fixture.theme));
        return installedSeed() === fixture.seed || set?.greeterTheme?.pending.length === 0;
    };
    let swapsAtUnmap = dynamicColorStats.themeSwaps;
    const measurePick = (index, gcFirst = false) => {
        const target = item(index);
        const methods = [[prompt, 'show'], [prompt, 'grab_key_focus'], [prompt, 'setUser'], [prompt, 'begin'],
            [login, '_finishPanelInk'], [login, '_prepareSceneChange']];
        const descriptors = methods.map(([object, name]) => Object.getOwnPropertyDescriptor(object, name));
        const pickTimings = {};
        const styleChangesBy = Object.fromEntries(['show', 'grab_key_focus', 'rest']
            .map(name => [name, {prompt: 0, item: 0, other: 0}]));
        let activeMethod = 'rest';
        let styleChanges = 0;
        let styleHook = 0;
        const styleSignal = GObject.signal_lookup('style-changed', St.Widget.$gtype);
        try {
            for (const [object, name] of methods) {
                const original = object[name];
                const calls = pickTimings[name] = [];
                object[name] = function (...args) {
                    const previousMethod = activeMethod;
                    activeMethod = name;
                    const started = GLib.get_monotonic_time();
                    try {
                        return original.apply(this, args);
                    } finally {
                        calls.push(recordPickTiming(name, started));
                        activeMethod = previousMethod;
                    }
                };
            }
            if (gcFirst)
                System.gc();
            const swapsWhileHidden = dynamicColorStats.themeSwaps - swapsAtUnmap;
            const focusFrom = global.stage.key_focus?.get_style_class_name?.() ?? null;
            const userWidget = prompt._userWell.child;
            const pickField = login._pickField;
            // Catch restyles during insertion too, before a child-added handler could connect.
            styleHook = GObject.signal_add_emission_hook(styleSignal, 0, (_hint, [actor]) => {
                const group = actor === prompt || prompt.contains(actor) ? 'prompt'
                    : actor === target || target.contains(actor) ? 'item' : 'other';
                const counts = styleChangesBy[activeMethod] ?? styleChangesBy.rest;
                counts[group]++;
                if (group === 'prompt')
                    styleChanges++;
                return true;
            });
            const started = GLib.get_monotonic_time();
            dialog._onUserListActivated(target);
            const pickMs = recordPickTiming('_onUserListActivated', started);
            const promptHasFocus = prompt.has_key_focus();
            return {gcFirst, pickMs, swapsWhileHidden, focusFrom, promptHasFocus,
                reusedUserWidget: userWidget === prompt._userWell.child,
                reusedPickField: !!pickField && pickField === login._pickField, styleChanges, styleChangesBy, pickTimings};
        } finally {
            if (styleHook)
                GObject.signal_remove_emission_hook(styleSignal, styleHook);
            methods.forEach(([object, name], index) => {
                const descriptor = descriptors[index];
                if (descriptor)
                    Object.defineProperty(object, name, descriptor);
                else
                    delete object[name];
            });
        }
    };
    const ready = index => poll(() => login._preparedScene?.uid === fixtures[index].uid &&
        login._preparedScene.prepared && !!login._preparedScene.scene, 4000);
    const focus = index => {
        item(index).grab_key_focus();
        return ready(index);
    };
    const promptStylesReady = index => poll(() => {
        const scene = login._preparedScene?.scene;
        const warm = login._warmedPromptStyles;
        return warm && scene?.uid === fixtures[index].uid && warm.palette === scene.palette &&
            warm.theme === login._themeContext.get_theme() && warm.user === users[index] &&
            warm.widget === prompt._userWell.child && !login._promptStyleWarmId;
    });
    const stallPreselected = () => {
        stalledRead = {uid: fixtures[0].uid};
        stalledRead.ready = new Promise(resolve => { stalledRead.release = resolve; });
        login._clearPreparedScene();
        login._scenes.clear();
        login._sceneRequest = null;
    };
    const releaseStall = async () => {
        const {uid, release} = stalledRead;
        stalledRead = null;
        release();
        return poll(() => !!login._scenes.lookup(uid), 4000);
    };
    const sharedFade = async action => {
        let mixed = false;
        const painted = global.stage.connect('after-paint', () => {
            const change = login._sceneChange;
            mixed ||= !!(change?.started && !change.scene && change.mix > 0 && change.mix < 1 &&
                login._incomingBackground.content === (login._sharedBackdrop?.content ?? null) &&
                login._incomingBackground.opacity > 0 && login._incomingBackground.opacity < 255 &&
                login._sceneBlurEffects().every(effect => effect._incoming === null && effect.sourceReady(null)));
        });
        try {
            action();
            return await settle() && mixed;
        } finally {
            global.stage.disconnect(painted);
        }
    };
    const shared = () => !login._scene && login._background.content === (login._sharedBackdrop?.content ?? null) &&
        login.theme.palette === login._devicePalette;
    const onScene = (fixture, bouncer) => {
        const {source, palette} = login._scene ?? {};
        const pixels = login._wallpaper?.new_subpixbuf(0, 0, 1, 1).get_pixels();
        const rgb = [24, 16, 8].map(shift => fixture.color >>> shift & 255);
        const blurSources = login._sceneBlurEffects().flatMap(effect => effect._samples.filter(sample => sample.source === source));
        const ink = bouncerInk(login._card, palette ?? login._devicePalette);
        return source?.identity === fixture.identity && login._background.content === source.content &&
            pixels && rgb.every((channel, i) => Math.abs(pixels[i] - channel) <= 3) &&
            blurSources.length > 0 && blurSources.every(sample => sample.source === source && sample.entry.texture) &&
            palette?.light === fixture.light && palette?.clock === fixture.palette.clock &&
            (bouncer ? login.theme.palette === palette && login._card.style === bouncerCardStyle(palette, true) &&
                prompt._chromeosInk?.text === ink.text && prompt._passwordEntry.style === ink.fieldStyle &&
                prompt._userWell.child._avatar.child.style.includes(palette.card) &&
                panelLight() === ink.sheet
                : login.theme.palette === login._devicePalette) &&
            dialog.style === saved.style && dialog.has_style_class_name('andromeda-login-light') === saved.rootLight;
    };
    const promptMappedId = prompt.connect('notify::mapped', () => {
        if (!prompt.mapped)
            swapsAtUnmap = dynamicColorStats.themeSwaps;
    });
    const warmPromptStyles = login._warmPromptStyles;
    let warmSlices = 0, warmWorstMs = 0;
    login._warmPromptStyles = function (...args) {
        const started = GLib.get_monotonic_time();
        try {
            return warmPromptStyles.apply(this, args);
        } finally {
            warmSlices++;
            warmWorstMs = Math.max(warmWorstMs, recordPickTiming('_warmPromptStyles', started));
        }
    };
    try {
        const type = login._card._geometry ? 'card' : 'sheet';
        const scale = global.display.get_monitor_scale(Main.layoutManager.primaryIndex);
        const label = `user scenes at ${scale} (${type})`;
        const {primaryMonitor: monitor, monitors} = Main.layoutManager;
        if (expectCard || monitor.width === 1366 && monitor.height === 768)
            check(`${label}: dedicated monitor uses the expected bouncer layout`, type === (expectCard ? 'card' : 'sheet'),
                {width: monitor.width, height: monitor.height, monitors: monitors.length});
        const sheet = type === 'sheet';
        const rgb = argb => [24, 16, 8].map(shift => argb >>> shift & 255);
        const colors = new Map(fixtures.filter(fixture => fixture.color)
            .map(fixture => [fixture.uid, rgb(fixture.color)]));
        const sharedPixel = login._sharedBackdrop?.pixbuf?.new_subpixbuf(0, 0, 1, 1).get_pixels().slice(0, 3);
        const sharedColor = sharedPixel ? [...sharedPixel] : [46, 52, 54]; // The greeter blur fallback color.
        const asColor = ([red, green, blue]) => ({red, green, blue});
        const panelContrast = () => {
            const change = login._sceneChange;
            const color = (scene) => colors.get(scene?.uid) ?? sharedColor;
            const over = (under, over, opacity) => under.map((channel, i) => channel * (1 - opacity) + over[i] * opacity);
            let background = over(color(login._scene), color(change?.scene), login._incomingBackground.opacity / 255);
            background = over(background, [0, 0, 0], login._scrim.child.opacity / 255 * BOUNCER_DIM);
            for (const veil of [login._veil, login._incomingVeil]) {
                if (!veil.opacity)
                    continue;
                const {red, green, blue, alpha} = veil.get_theme_node().get_background_color();
                background = over(background, [red, green, blue], alpha * veil.opacity / (255 * 255));
            }
            for (const [i, actor] of login._panelContrast.entries())
                background = over(background, Array(3).fill(i * 255), actor.opacity / 255);
            const ink = Array(3).fill(panelLight() ? 0 : 255);
            return contrastRatio(asColor(ink), asColor(background));
        };
        const dir = root.get_path();
        if (dir !== GLib.getenv('ANDROMEDA_PROBE_GREETER_USERS_DIR'))
            throw new Error('The greeter user probe requires its isolated fixture directory');
        for (const fixture of fixtures.filter(item => !item.missing && !item.sameAsShared)) {
            const folder = root.get_child(String(fixture.uid));
            folder.make_directory(null);
            paths.push(folder);
            fixture.identity = String(fixtures.indexOf(fixture) + 1).repeat(64);
            const state = folder.get_child('state').get_path();
            const cover = folder.get_child('cover.jpg').get_path();
            GLib.file_set_contents(state, JSON.stringify({identity: fixture.identity, theme: fixture.theme}));
            if (fixture.invalid) {
                GLib.file_set_contents(cover, 'invalid JPEG');
            } else {
                const art = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 640, 400);
                art.fill(fixture.color ?? 0xff0000ff);
                if (fixture === fixtures[0])
                    art.new_subpixbuf(128, 72, 128, 256).fill(coverStripe);
                art.savev(cover, 'jpeg', ['quality'], ['92']);
            }
            if (!fixture.foreign && fixture.uid !== uid) {
                syntheticOwners.set(state, fixture.uid);
                syntheticOwners.set(cover, fixture.uid);
            }
        }
        // The nested shell runs without chown. Model the two extra fixture owners
        // only on verified open fds. The foreign user's files keep their real owner.
        Gio.File.prototype.query_info_finish = function (result) {
            const info = query.call(this, result);
            const path = this.get_path();
            if (path?.startsWith('/proc/self/fd/') && info.get_attribute_uint32('unix::uid') === uid) {
                const owner = syntheticOwners.get(GLib.file_read_link(path));
                if (owner !== undefined)
                    info.set_attribute_uint32('unix::uid', owner);
            }
            return info;
        };
        login._clearPreparedScene();
        login._scenes.clear();
        login._sceneRequest = null;
        accessibility.set_boolean('high-contrast', false);
        login.theme.blur = true;
        login._powerSaver._callback(false);
        dialog._disableUserList = false;
        dialog._userListLoaded = true;
        const sessions = [];
        dialog._greeter = {
            call_select_session() { return Promise.resolve(); },
            call_start_session_when_ready(service) {
                sessions.push({service, content: login._background.content, uid: login._scene?.uid});
                return Promise.resolve();
            },
        };
        prompt._userVerifier.needsUsername = () => true;
        prompt._userVerifier.begin = (_name, hold) => {
            hold?.release();
            return Promise.resolve();
        };
        list.addUser = function (user) {
            if (user instanceof User)
                saved.addUser.call(this, user);
        };
        login.showCurtain(false);
        for (const user of saved.users)
            list.removeUser(user);
        for (const user of users)
            list.addUser(user);
        check(`${label}: curtain uses most recent LoginTime`, await settle() && onScene(fixtures[0], false));

        // Replay the startup cover over the settled curtain. Each replay holds the cover's takeover of
        // the curtain backdrop and its fade until the body releases them, and records every painted frame.
        const lastUid = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_config_dir(), 'andromeda', 'last-uid']));
        const savedUid = lastUid.query_exists(null) ? lastUid.load_contents(null)[1] : null;
        const backdrop = [login._blackBackdrop, login._background, login._scrim, login._veil,
            login._incomingBackground, login._incomingVeil];
        const controls = [...dialog.get_children().filter(actor => !backdrop.includes(actor)), Main.panel];
        const matches = (samples, reference, tolerance) => samples.every((pixel, i) =>
            pixel.every((channel, j) => Math.abs(channel - reference[i][j]) <= tolerance));
        const dimmed = (colors, light) => colors.map(color =>
            color.map(channel => Math.round(channel * (1 - curtainDim(light)))));
        const replayCover = async (lastUser, body) => {
            const cover = new GreeterCover(ext.stateObj);
            const coverReady = cover._dialogReady.bind(cover);
            const replay = {cover, frames: [], allowFade: false};
            cover._dialogReady = () => replay.allowFade && coverReady();
            cover._curtainBackdrop = () => null;
            replay.takeOver = () => {
                delete cover._curtainBackdrop;
                return poll(() => cover._matchesCurtain() && cover._wallpaper.content === login._background.content, 2500);
            };
            replay.fade = async name => {
                const before = await sampleGreeterBackdrop(`${name}-before-fade`);
                replay.allowFade = true;
                let transition, fadeOpacity, during;
                await poll(() => {
                    const actor = cover.actor;
                    if (!actor)
                        return true;
                    if (actor.opacity < 185 && actor.opacity > 70) {
                        transition = actor.get_transition('opacity');
                        fadeOpacity = actor.opacity;
                        // Keep the intermediate opacity while the screenshot waits for a paint.
                        transition?.pause();
                    }
                    return !!transition;
                }, 1500);
                if (transition) {
                    try {
                        during = await sampleGreeterBackdrop(`${name}-during-fade`);
                    } finally {
                        transition.start();
                    }
                }
                const faded = await poll(() => !cover.actor, 1500) && cover._fading;
                const after = await sampleGreeterBackdrop(`${name}-after-fade`);
                return {before, during, after, faded, fadeOpacity};
            };
            const painted = global.stage.connect('after-paint', () => {
                const wallpaper = cover._wallpaper;
                if (!wallpaper?.mapped)
                    return;
                const box = wallpaper.allocation, area = cover._backdrop.allocation;
                replay.frames.push({content: wallpaper.content, image: wallpaper.style.includes('background-image:'),
                    dim: cover._scrim.opacity, fill: !!cover._backdrop.layout_manager.fill,
                    covered: box.x1 <= 0 && box.y1 <= 0 && box.x2 >= area.get_width() && box.y2 >= area.get_height()});
            });
            const opacities = controls.map(actor => actor.opacity);
            try {
                controls.forEach(actor => (actor.opacity = 0));
                rememberGreeterUid(lastUser);
                cover.enable();
                await cover.ready;
                await body(replay);
            } finally {
                global.stage.disconnect(painted);
                cover.destroy();
                controls.forEach((actor, i) => (actor.opacity = opacities[i]));
            }
        };
        // Change the primary monitor's logical size under the cover, then put it back.
        const otherScale = scale === 1 ? 2 : 1;
        const changeMonitor = async () => {
            const restore = await probeScale(check, otherScale, true);
            const {primaryMonitor: changed} = Main.layoutManager;
            if (restore && (changed.width !== monitor.width || changed.height !== monitor.height))
                return restore;
            await restore?.();
            return null;
        };
        const imagePainted = frames => frames.length > 0 && frames.every(frame => (frame.content || frame.image) && frame.covered);
        try {
            // Reuse the curtain's fixture for the last signed-in user's startup cover.
            await replayCover(uid, async replay => {
                const {cover} = replay;
                const stripes = [coverStripe, fixtures[0].color, coverStripe, fixtures[0].color].map(rgb);
                const expected = dimmed(stripes, fixtures[0].light);
                const loaded = await poll(() => !cover._userCoverLoad, 2500) && !!cover._wallpaper.content &&
                    cover._wallpaper.content !== login._background.content;
                const own = await sampleGreeterBackdrop('gdm-user-cover-own');
                check(`${label}: per-user startup cover paints the dimmed primary-monitor crop`,
                    loaded && matches(own, expected, 3), {own, expected});

                // A monitor change keeps this image until the decode for the new size lands.
                const ownTexture = cover._wallpaper.content;
                const load = cover._loadUserCover;
                let release;
                const gate = new Promise(resolve => { release = resolve; });
                cover._loadUserCover = async function (...args) {
                    await gate;
                    return load.apply(this, args);
                };
                const first = replay.frames.length;
                const restoreMonitor = await changeMonitor();
                if (restoreMonitor) {
                    const kept = cover._wallpaper.content === ownTexture && !!cover._userCoverLoad &&
                        cover._backdrop.layout_manager.fill;
                    const stale = await sampleGreeterBackdrop('gdm-user-cover-monitor-change');
                    check(`${label}: a monitor change keeps the startup cover image, zoomed, while its replacement decodes`,
                        kept && matches(stale, expected, 3), {stale, expected, kept});
                    release();
                    const replaced = await poll(() => !cover._userCoverLoad && !!cover._wallpaper.content &&
                        cover._wallpaper.content !== ownTexture, 2500) && !cover._backdrop.layout_manager.fill;
                    const fresh = await sampleGreeterBackdrop('gdm-user-cover-monitor-replaced');
                    check(`${label}: the replacement cover swaps in at the new monitor size`,
                        replaced && matches(fresh, expected, 3), {fresh, expected, replaced});
                    await restoreMonitor();
                    const restored = await poll(() => !cover._userCoverLoad && !cover._backdrop.layout_manager.fill, 2500);
                    const frames = replay.frames.slice(first);
                    check(`${label}: no startup cover frame is black or uncovered across monitor changes`,
                        restored && imagePainted(frames) && frames.every(frame => frame.dim === frames[0].dim),
                        {restored, frames: frames.length, bad: frames.filter(frame => !frame.content || !frame.covered).length});
                    check(`${label}: curtain returns to the preselected scene after the monitor changes`,
                        await settle() && await poll(() => onScene(fixtures[0], false), 4000));
                } else {
                    release();
                    log(`${label}: startup cover monitor change SKIP scale ${otherScale} is not available`);
                }
                delete cover._loadUserCover;

                const taken = await replay.takeOver() && cover._scrim.opacity === login._scrim.child.opacity;
                const {before, during, after, faded, fadeOpacity} = await replay.fade('gdm-user-cover');
                check(`${label}: startup cover takes over the curtain's scene texture and dim with no pixel change`,
                    taken && matches(before, own, 2), {own, before});
                check(`${label}: per-user startup cover fades into the same curtain crop`,
                    faded && matches(after, expected, 3) && matches(after, before, 1), {before, after});
                check(`${label}: dimmed wallpaper color stays constant mid-fade`,
                    !!during && matches(during, before, 1) && matches(during, after, 1), {before, during, after, fadeOpacity});
            });

            // The curtain of a user who shares the device wallpaper paints it with that user's own dim.
            const sharedUser = fixtures.find(fixture => fixture.sameAsShared && fixture.light !== login._devicePalette.light);
            const ownUser = fixtures.find(fixture => fixture.color && fixture.light !== sharedUser.light);
            const sharedItem = login._grid.get_children().find(candidate => candidate.user === users[fixtures.indexOf(sharedUser)]);
            const sharedDim = curtainScrimOpacity(sharedUser.light);
            const onShared = () => login._scene?.uid === sharedUser.uid && !login._scene.source && !login._sceneChange &&
                login._background.content === login._sharedBackdrop.content && login._scrim.child.opacity === sharedDim;
            const sharedExpected = dimmed(Array(4).fill(sharedColor), sharedUser.light);
            const deviceExpected = dimmed(Array(4).fill(sharedColor), login._devicePalette.light);
            const uniform = !GLib.getenv('PROBE_GREETER_THEME') && !savedBackdrop?.content;
            login._preselectedItem = () => sharedItem;
            try {
                login.queueSync();
                check(`${label}: a shared-wallpaper user's curtain uses their own dim`,
                    await poll(onShared, 4000) && await settle() &&
                    sharedDim !== curtainScrimOpacity(login._devicePalette.light),
                    {scene: login._scene?.uid, dim: login._scrim.child.opacity, sharedDim});
                // No per-user files: the cover starts from the device cover and the device dim.
                await replayCover(sharedUser.uid, async replay => {
                    const {cover} = replay;
                    const device = await poll(() => !cover._userCoverLoad, 2500) && !cover._wallpaper.content &&
                        cover._scrim.opacity === curtainScrimOpacity(login._devicePalette.light);
                    const taken = await replay.takeOver();
                    const dim = cover._scrim.opacity;
                    const {before, during, after, faded, fadeOpacity} = await replay.fade('gdm-shared-user-cover');
                    check(`${label}: shared-wallpaper user's startup cover takes the curtain's dim before it fades`,
                        device && taken && dim === sharedDim && faded &&
                        (!uniform || matches(before, sharedExpected, 3) && !matches(before, deviceExpected, 1)),
                        {device, taken, dim, sharedDim, before, sharedExpected, deviceExpected});
                    check(`${label}: shared-wallpaper user's cover fade starts on its end frame`,
                        !!during && matches(before, after, 1) && matches(during, before, 1) && matches(during, after, 1),
                        {before, during, after, fadeOpacity});
                });
                // Another user's cover is up when the monitor changes and no replacement arrives:
                // it stays until the curtain's texture and dim replace both in one frame.
                await replayCover(ownUser.uid, async replay => {
                    const {cover} = replay;
                    const ownExpected = dimmed(Array(4).fill(rgb(ownUser.color)), ownUser.light);
                    const loaded = await poll(() => !cover._userCoverLoad, 2500) && !!cover._wallpaper.content;
                    const ownTexture = cover._wallpaper.content;
                    const ownDim = cover._scrim.opacity;
                    cover._loadUserCover = async () => {};
                    const first = replay.frames.length;
                    const restoreMonitor = await changeMonitor();
                    if (restoreMonitor) {
                        const kept = cover._wallpaper.content === ownTexture && !cover._userCoverLoad &&
                            cover._backdrop.layout_manager.fill;
                        const stale = await sampleGreeterBackdrop('gdm-other-user-cover-monitor-change');
                        check(`${label}: a monitor change without a replacement keeps the startup cover image`,
                            kept && matches(stale, ownExpected, 3), {stale, ownExpected, kept});
                        await restoreMonitor();
                    } else {
                        log(`${label}: startup cover fallback monitor change SKIP scale ${otherScale} is not available`);
                    }
                    const settled = await settle() && await poll(onShared, 4000);
                    const held = await sampleGreeterBackdrop('gdm-other-user-cover-held');
                    const taken = await replay.takeOver();
                    const {before, during, after, faded} = await replay.fade('gdm-other-user-cover');
                    const frames = replay.frames.slice(first);
                    const curtainTexture = login._background.content;
                    const pairs = frames.every(frame => frame.content === ownTexture && frame.dim === ownDim ||
                        frame.content === curtainTexture && frame.dim === sharedDim && !frame.fill);
                    check(`${label}: the kept cover holds until the curtain backdrop is ready`,
                        loaded && settled && matches(held, ownExpected, 3) && ownDim !== sharedDim, {held, ownExpected, ownDim});
                    check(`${label}: curtain image and dim replace the kept cover in one frame, never a black frame`,
                        taken && imagePainted(frames) && pairs && frames.some(frame => frame.content === curtainTexture),
                        {frames: frames.length, pairs, bad: frames.filter(frame => !frame.content || !frame.covered).length});
                    check(`${label}: another user's cover also fades from the curtain's own frame`,
                        faded && !!during && matches(before, after, 1) && matches(during, before, 1) &&
                        (!uniform || matches(after, sharedExpected, 3)), {before, during, after, sharedExpected});
                });
            } finally {
                delete login._preselectedItem;
                login.queueSync();
            }
            check(`${label}: curtain returns to the most recent user's scene`,
                await poll(() => onScene(fixtures[0], false), 4000) && await settle());
        } finally {
            if (savedUid)
                lastUid.replace_contents(savedUid, null, false, Gio.FileCreateFlags.PRIVATE, null);
            else if (lastUid.query_exists(null))
                lastUid.delete(null);
        }

        // A default probe profile has no device export. Supply its theme inputs
        // in that case and use the same preparation and install path as an export.
        qs.addItem(toggle);
        colorsFeature._shellTheme = deviceTheme;
        colorsFeature.queueGreeterTheme();
        paintId = global.stage.connect('after-paint', () => frame++);
        colorsFeature._prepareGreeterShell = function (...args) {
            const resume = pauseSceneTiming?.();
            const started = GLib.get_monotonic_time();
            try {
                const parsed = prepareShell.apply(this, args);
                const ms = recordPickTiming('_prepareGreeterShell', started);
                if (parsed)
                    parses.push(ms);
                return parsed;
            } finally {
                resume?.();
            }
        };
        colorsFeature._installShell = function (...args) {
            const moving = login.greeterThemeMotion;
            const menu = this._greeterMenusOpen();
            const resume = pauseSceneTiming?.();
            const started = GLib.get_monotonic_time();
            try {
                return install.apply(this, args);
            } finally {
                installs.push({frame, moving, menu, ms: recordPickTiming('_installShell', started)});
                resume?.();
            }
        };
        await sampleToggle(fixtures[0].theme);

        const curtainTexture = login._background.content;
        const firstClock = login._curtain.digits.get_first_child().style;
        login.raiseCurtain();
        check(`${label}: users page keeps the curtain texture`, await settle() &&
            login.page === 'users' && login._background.content === curtainTexture);

        let painted = 0, glidePaint = 0;
        const coldPaint = global.stage.connect('after-paint', () => { painted++; });
        const glide = login._glideUser;
        login._glideUser = function (...args) {
            glidePaint = painted;
            return glide.apply(this, args);
        };
        try {
            pick(1);
            check(`${label}: a cold pick starts the glide at the first paint`,
                await poll(() => glidePaint > 0) && glidePaint === 1 && login._pickedShared &&
                login._userTransition?.running, {glidePaint});
        } finally {
            delete login._glideUser;
            global.stage.disconnect(coldPaint);
            releaseCold();
        }
        check(`${label}: the late result is cached and the open bouncer stays shared`,
            await ready(1) && await settle() && shared());
        login.goBack();
        await settle();

        let darkTexture;
        for (const target of [1, 0]) {
            if (target === 0) {
                // Enter a light bouncer from shared so its incoming sheet tint visibly fades.
                dialog._notListedButton.emit('clicked', 1);
                await settle();
                login.showUsers();
                await settle();
            }
            const fixture = fixtures[target];
            check(`${label}: focus prefetch prepares ${fixture.name}`, await focus(target));
            const holdMenu = target === 1;
            const previousSeed = holdMenu ? fixtures[0].seed : deviceTheme.seed;
            const previousTheme = await poll(() => installedSeed() === previousSeed, 4500);
            await colorsFeature.whenIdle();
            const preparedTheme = await poll(() => themeReady(fixture), 4500);
            const stylesReady = await promptStylesReady(target);
            const beforePick = installedSeed();
            const changes = [];
            const watched = [login._card, prompt, login.backButton, login.signInButton];
            const ids = watched.map((actor, index) => actor.connect('style-changed', () => {
                if (login._userTransition?.running)
                    changes.push(index);
            }));
            let warm = false, mixed = false, sheetMixed = false;
            let minimumPanelContrast = Infinity, panelFlippedEarly = false, panelFrames = 0;
            const frames = global.stage.connect('after-paint', () => {
                if (sheet && (login._userTransition || login._holdPanelInk)) {
                    panelFrames++;
                    minimumPanelContrast = Math.min(minimumPanelContrast, panelContrast());
                    panelFlippedEarly ||= panelLight();
                }
                const change = login._sceneChange;
                if (!change)
                    return;
                const {opacity} = login._incomingBackground;
                warm ||= opacity === 0 && !change.started && prompt.opacity === 0 &&
                    login.theme.palette.clock === fixture.palette.clock;
                mixed ||= opacity > 0 && opacity < 255 && !!login._userTransition?.clone &&
                    login._sceneBlurEffects().every(effect => effect._mix === change.mix);
                sheetMixed ||= login._incomingVeil.opacity > 0 && login._incomingVeil.opacity < 255;
            });
            const timings = {};
            const cssBuilds = dynamicColorStats.cssBuilds;
            const spans = pickSpans = [];
            let stop = startDecodeHeartbeat();
            // The budget pauses for separately measured work. Keep a continuous
            // sample too so a slow install or parse can still be attributed.
            const stopContinuous = startDecodeHeartbeat();
            let worstGap, continuousGap;
            const stopTiming = () => {
                if (stop) {
                    stop((start, end) => {
                        if (!worstGap || end - start > worstGap.end - worstGap.start)
                            worstGap = {start, end};
                    });
                    stop = null;
                }
            };
            pauseSceneTiming = () => {
                if (!stop)
                    return null;
                stopTiming();
                return () => { stop = startDecodeHeartbeat(); };
            };
            const patches = [[login, '_wallpaperTexture'], [login, '_wallpaperSupportsDarkText'],
                [login, '_applyBouncerPalette'], [ext.stateObj._wallpaperBlur, '_prepareTexture'],
                [login, '_startSceneFade'], [login, '_startSheetFade'], [login, '_glideUser'],
                [login, '_finishSceneChange'], [login, '_finishUsersFade'], [login, '_finishPanelInk'],
                [login, '_syncSceneInk'], [colorsFeature, '_setTheme']];
            if (pacer)
                patches.push([pacer, '_collectNow']);
            const budgetMethods = new Set(['_onUserListActivated', '_wallpaperTexture', '_wallpaperSupportsDarkText',
                '_applyBouncerPalette', '_prepareTexture', '_renderShellCss', '_startSceneFade', '_glideUser',
                '_startSheetFade', '_finishUsersFade', '_finishSceneChange', '_finishPanelInk']);
            for (const method of budgetMethods)
                timings[method] = [];
            for (const [object, method] of patches) {
                const original = object[method];
                object[method] = function (...args) {
                    const started = GLib.get_monotonic_time();
                    try {
                        return original.apply(this, args);
                    } finally {
                        const ms = recordPickTiming(method, started);
                        if (budgetMethods.has(method))
                            timings[method].push(ms);
                    }
                };
            }
            let updateAt, paintAt, updateView;
            const stage = global.stage;
            const frameIds = [
                stage.connect('before-update', (_stage, view) => {
                    updateView = view;
                    updateAt = GLib.get_monotonic_time();
                    paintAt = null;
                }),
                stage.connect('before-paint', (_stage, view) => {
                    if (view !== updateView)
                        return;
                    paintAt = GLib.get_monotonic_time();
                    recordPickTiming('stage.update', updateAt);
                }),
                stage.connect('after-paint', (_stage, view) => {
                    if (view === updateView && paintAt)
                        recordPickTiming('stage.paint', paintAt);
                }),
            ];
            const renderCss = colorsFeature._renderShellCss;
            colorsFeature._renderShellCss = function* (...args) {
                const render = renderCss.apply(this, args);
                // Time the work in each dispatch, excluding waits between slices.
                for (;;) {
                    const started = GLib.get_monotonic_time();
                    const {value, done} = render.next();
                    timings._renderShellCss.push(recordPickTiming('_renderShellCss', started));
                    if (done)
                        return value;
                    yield;
                }
            };
            let pickSample, settled;
            try {
                // Focus prefetch has already prepared the theme. The same
                // pending work a real pick would see stays in this interval.
                pickSample = measurePick(target);
                if (holdMenu) {
                    // The menu grab blocks a real grid pick. Open it after
                    // timing the pick and before the incoming theme commits.
                    const resume = pauseSceneTiming();
                    const started = GLib.get_monotonic_time();
                    try {
                        qs.open({animate: false});
                    } finally {
                        recordPickTiming('quickSettings.open', started);
                        resume?.();
                    }
                }
                settled = await settle();
                if (settled)
                    await paintFrame();
            } finally {
                stopTiming();
                stopContinuous((start, end) => { continuousGap = {start, end}; });
                pickSpans = null;
                pauseSceneTiming = null;
                delete colorsFeature._renderShellCss;
                for (const [object, method] of patches)
                    delete object[method];
                frameIds.forEach(id => stage.disconnect(id));
                global.stage.disconnect(frames);
                watched.forEach((actor, index) => actor.disconnect(ids[index]));
            }
            check(`${label}: ${fixture.name} stages palette before the glide and blends both wallpapers`,
                settled && warm && mixed && onScene(fixture, true) && (!fixture.light || sheetMixed),
                {settled, warm, mixed, sheetMixed});
            check(`${label}: ${fixture.name} fade keeps card, prompt and actions styled`, !changes.length, {changes});
            if (sheet && fixture.light)
                check(`${label}: forward panel ink stays readable and switches after the fade`,
                    panelFrames >= 2 && minimumPanelContrast >= 4.5 && !panelFlippedEarly &&
                    panelLight() && panelContrast() >= 4.5,
                    {panelFrames, minimumPanelContrast, panelFlippedEarly});
            timings._onUserListActivated.push(pickSample.pickMs);
            const measured = spans.filter(({name}) => budgetMethods.has(name)).sort((a, b) => a.start - b.start);
            let measuredUntil = 0;
            let totalUs = 0;
            for (const {start, end} of measured) {
                // Synchronous callbacks can call each other, including during the pick.
                totalUs += Math.max(0, end - Math.max(start, measuredUntil));
                measuredUntil = Math.max(measuredUntil, end);
            }
            const totalMs = totalUs / 1000;
            const coldBuilds = dynamicColorStats.cssBuilds - cssBuilds;
            const pickStart = spans.find(({name}) => name === '_onUserListActivated').start;
            const sincePick = start => (start - pickStart) / 1000;
            const block = ({start, end}) => ({startMs: sincePick(start), ms: (end - start) / 1000,
                overlaps: spans.filter(span => span.start < end && span.end > start)
                    .map(span => ({name: span.name, startMs: sincePick(span.start), ms: (span.end - span.start) / 1000}))});
            const worstBlock = block(worstGap);
            const worst = worstBlock.ms;
            const continuousBlock = block(continuousGap);
            const includesExcludedWork = continuousBlock.ms > worst && continuousBlock.overlaps.some(({name}) =>
                name === '_installShell' || name === '_prepareGreeterShell' || name === 'quickSettings.open');
            check(`${label}: ${fixture.name} pick main-thread blocks stay within 50 ms and 80 ms total`,
                previousTheme && preparedTheme && stylesReady && settled &&
                Object.values(timings).flat().every(ms => ms <= 50) &&
                pickSample.pickMs <= 50 && worst <= 50 && totalMs <= 80,
                {previousTheme, preparedTheme, stylesReady, coldBuilds, ...pickSample, worst, worstBlock, warmWorstMs, totalMs, timings,
                    ...(includesExcludedWork ? {worstBlockIncludingExcludedWork: continuousBlock} : {})}, true);
            if (holdMenu) {
                check(`${label}: open Quick Settings defers the committed theme`,
                    qs.actor.mapped && installedSeed() === beforePick, {beforePick, installed: installedSeed()});
                qs.close();
                check(`${label}: the new theme installs after Quick Settings closes`,
                    await poll(() => !qs.actor.mapped && installedSeed() === fixture.seed, 4500));
            }
            await sampleToggle(fixture.theme);
            if (target === 1) {
                darkTexture = login._background.content;
                check(`${label}: clock ink sampled again for the selected wallpaper`,
                    login._sampleWallpaper === login._wallpaper && login._curtain.digits.get_first_child().style !== firstClock);
            }
            let reverseMixed = false, earlyDevice = false;
            minimumPanelContrast = Infinity;
            panelFlippedEarly = false;
            panelFrames = 0;
            const reverseFrames = global.stage.connect('after-paint', () => {
                const transition = login._userTransition;
                const mix = login._sceneChange?.mix;
                if (transition?.reverse) {
                    reverseMixed ||= !!transition.clone && mix > 0 && mix < 1;
                    earlyDevice ||= login.theme.palette === login._devicePalette;
                }
                if (sheet && fixture.light && (transition || login._holdPanelInk)) {
                    panelFrames++;
                    minimumPanelContrast = Math.min(minimumPanelContrast, panelContrast());
                    panelFlippedEarly ||= !panelLight();
                }
            });
            try {
                login.goBack();
                check(`${label}: Back restores the preselected texture and device ink`,
                    await settle() && login.page === 'users' && onScene(fixtures[0], false) && !earlyDevice &&
                    (target !== 1 || reverseMixed) && !login._incomingBackground.content &&
                    login._incomingBackground.opacity === 0, {reverseMixed, earlyDevice});
                if (sheet && fixture.light)
                    check(`${label}: reverse panel ink stays readable and switches after the fade`,
                        panelFrames >= 2 && minimumPanelContrast >= 4.5 && !panelFlippedEarly &&
                        !panelLight() && panelContrast() >= 4.5,
                        {panelFrames, minimumPanelContrast, panelFlippedEarly});
            } finally {
                global.stage.disconnect(reverseFrames);
            }
        }
        // Verify an actual render miss separately, during prefetch on the user grid.
        const prepared = await focus(1);
        const previousTheme = await poll(() => installedSeed() === fixtures[0].seed, 4500);
        await colorsFeature.whenIdle();
        const coldFixture = fixtures[1];
        const renderCss = colorsFeature._renderShellCss;
        const coldSlices = [];
        const builds = dynamicColorStats.cssBuilds;
        colorsFeature._renderShellCss = function* (...args) {
            if (args[3].seed === coldFixture.seed)
                args[5] = new Map();
            const render = renderCss.apply(this, args);
            for (;;) {
                const started = GLib.get_monotonic_time();
                const {done, value} = render.next();
                if (args[3].seed === coldFixture.seed)
                    coldSlices.push((GLib.get_monotonic_time() - started) / 1000);
                if (done)
                    return value;
                yield;
            }
        };
        try {
            colorsFeature._preparedSets.delete(colorsFeature._greeterThemeKey(coldFixture.theme));
            colorsFeature.queueGreeterTheme();
            const ready = await poll(() =>
                themeReady(coldFixture) && dynamicColorStats.cssBuilds > builds, 4500);
            check(`${label}: a cold stylesheet prefetch renders in idle slices under 50 ms`,
                ready && coldSlices.length > 1 && coldSlices.every(ms => ms <= 50),
                {ready, coldSlices}, true);
        } finally {
            delete colorsFeature._renderShellCss;
        }
        // Replay the dark pick after both normal samples so the forced GC cannot affect them.
        await colorsFeature.whenIdle();
        const stylesReady = await promptStylesReady(1);
        const sample = measurePick(1, true);
        log(`${label}: ${fixtures[1].name} pick after GC ${JSON.stringify({prepared, previousTheme, stylesReady, ...sample})}`);
        await settle();
        login.goBack();
        await settle();
        for (const target of [2, 3, 4]) {
            check(`${label}: ${fixtures[target].name} fades to the prepared shared backdrop`,
                await sharedFade(() => pick(target)) && shared());
            login.goBack();
            await settle();
        }
        for (const target of [5, 6]) {
            if (!login._pageItems().includes(item(target))) {
                login._changeGridPage(login._pages.findIndex(page => page.includes(item(target))));
                await settle();
            }
            const prepared = await focus(target);
            pick(target);
            const {palette, uid: sceneUid} = fixtures[target];
            check(`${label}: ${fixtures[target].name} uses its own palette on the shared texture`,
                prepared && await settle() && login._scene?.uid === sceneUid && login._scene.source === null &&
                login._background.content === login._sharedBackdrop.content && login.theme.palette === palette &&
                login._sceneBlurEffects().every(effect => effect._source === null && effect.sourceReady(null)));
            check(`${label}: ${fixtures[target].name} keeps the device menu theme`,
                await poll(() => installedSeed() === deviceTheme.seed, 4500));
            login.goBack();
            await settle();
        }
        const otherFade = await sharedFade(() => dialog._notListedButton.emit('clicked', 1));
        const username = otherFade && login.page === 'bouncer' && prompt._entry === prompt._textEntry;
        check(`${label}: Other user takes the shared wallpaper`, username && shared());
        await sampleToggle(deviceTheme);
        check(`${label}: green, violet and device toggle fills differ`, new Set(fills.values()).size === 3);
        if (username) {
            prompt._entry.grab_key_focus();
            prompt._entry.text = users[1].get_user_name();
            prompt._activateNext();
            prompt._onAskQuestion({serviceName: 'gdm-password', question: 'Password:', secret: true, answerHandler() {}});
        }
        check(`${label}: typing a listed name keeps the shared wallpaper`,
            username && await settle() && login._otherUsername === users[1].get_user_name() && shared());

        login.showCurtain(false);
        await settle();
        login.raiseCurtain();
        await settle();
        const effects = login._sceneBlurEffects();
        const personalBeforeOther = login._scene?.uid === fixtures[0].uid;
        let takenOver;
        for (const effect of effects) {
            const paintSamples = effect._paintSamples;
            effect._paintSamples = function (source) {
                return source === null ? [] : paintSamples.call(this, source);
            };
        }
        try {
            dialog._notListedButton.emit('clicked', 1);
            takenOver = await settle() && login.page === 'bouncer' && login._background.mapped && shared() &&
                effects.every(effect => effect._source === null && !effect.sourceReady(null));
        } finally {
            for (const effect of effects) {
                delete effect._paintSamples;
                effect.get_actor()?.queue_redraw();
            }
        }
        check(`${label}: Other user replaces personal wallpaper while device blur is pending`,
            personalBeforeOther && takenOver && !!login._background.content &&
            await poll(() => effects.every(effect => effect.sourceReady(null))) && shared());

        login.goBack();
        await settle();
        check(`${label}: dark scene is ready before stalling Back`, await focus(1));
        pick(1);
        await settle();
        await poll(() => installedSeed() === fixtures[1].seed, 4500);
        stallPreselected();
        let started = GLib.get_monotonic_time();
        login.goBack();
        const backOnTime = await poll(() => login._userTransition?.running, 400);
        let elapsed = (GLib.get_monotonic_time() - started) / 1000;
        check(`${label}: Back starts within the navigation deadline plus a paint frame`,
            backOnTime && await settle() && login.page === 'users' && shared(), {elapsed});
        await sampleToggle(deviceTheme);
        check(`${label}: the late Back scene is cached while the users page stays shared`,
            await releaseStall() && await settle() && shared());

        stallPreselected();
        login.showCurtain(false);
        for (const user of users.slice(1))
            list.removeUser(user);
        started = GLib.get_monotonic_time();
        login.raiseCurtain();
        const raiseOnTime = await poll(() => login._progress.value > 0, 400);
        elapsed = (GLib.get_monotonic_time() - started) / 1000;
        check(`${label}: a stalled single-user curtain raises on shared at the deadline`,
            raiseOnTime && await settle() && login.page === 'bouncer' && shared(), {elapsed});
        check(`${label}: the late single-user scene is cached while the bouncer stays shared`,
            await releaseStall() && await settle() && shared());
        login.showCurtain(false);
        for (const user of users.slice(1))
            list.addUser(user);

        dialog._disableUserList = true;
        login.raiseCurtain();
        check(`${label}: disabled list takes the shared wallpaper`, await settle() && shared());
        login.showCurtain(false);
        dialog._disableUserList = false;
        accessibility.set_boolean('high-contrast', true);
        await poll(() => St.Settings.get().high_contrast);
        login.raiseCurtain();
        await settle();
        pick(1);
        check(`${label}: high contrast takes the shared wallpaper`, await settle() && shared());
        login.showCurtain(false);
        accessibility.set_boolean('high-contrast', false);
        await poll(() => !St.Settings.get().high_contrast);
        login.raiseCurtain();
        await settle();
        await focus(1);
        pick(1);
        await settle();
        const chosenTheme = await poll(() => installedSeed() === fixtures[1].seed, 4500);
        const texture = login._background.content;
        login.startSession('probe-user-scene');
        check(`${label}: sign-in keeps the selected texture at the GDM handoff`,
            await poll(() => sessions.length === 1, 2500) && texture && texture !== curtainTexture &&
            sessions[0].service === 'probe-user-scene' && sessions[0].uid === fixtures[1].uid &&
            sessions[0].content === texture && login._background.content === texture && !!darkTexture &&
            chosenTheme && installedSeed() === fixtures[1].seed);

        login.restoreSession();
        await settle();
        login.raiseCurtain();
        await settle();
        pick(1);
        dialog._startSession('probe-monitors-changed');
        const pending = !login._userTransition?.running && login._pendingSession?.serviceName === 'probe-monitors-changed';
        Main.layoutManager.emit('monitors-changed');
        const handedOff = await poll(() => sessions.length === 2, 2500);
        await paintFrame();
        await paintFrame();
        check(`${label}: monitor change during preparation hands sign-in to GDM once`,
            pending && handedOff && sessions.length === 2 && sessions[1].service === 'probe-monitors-changed' &&
            !login._pendingSession && !login._pendingSessionWatchdog && !login._sessionWatchdog);
        check(`${label}: no stylesheet installs during motion or an open menu`,
            installs.length >= 3 && installs.every(({moving, menu}) => !moving && !menu), {installs});
        check(`${label}: at most one stylesheet install per frame and at most 200 ms per install`,
            new Set(installs.map(entry => entry.frame)).size === installs.length &&
            installs.every(({ms}) => ms <= 200) && parses.every(ms => ms <= 200), {installs, parses}, true);
        check(`${label}: prompt style warm idle blocks stay within 50 ms`,
            warmSlices > 0 && warmWorstMs <= 50, {warmSlices, warmWorstMs}, true);
    } finally {
        delete login._warmPromptStyles;
        prompt.disconnect(promptMappedId);
        if (paintId) {
            global.stage.disconnect(paintId);
            delete colorsFeature._installShell;
            delete colorsFeature._prepareGreeterShell;
        }
        qs.close({animate: false});
        toggle.destroy();
        colorsFeature._shellTheme = savedDeviceTheme;
        colorsFeature.queueGreeterTheme();
        releaseCold();
        stalledRead?.release();
        login._scenes._read = savedRead;
        if (!savedBackdrop?.content)
            login._setSharedWallpaper(savedBackdrop?.content ?? null, savedBackdrop?.pixbuf);
        login.restoreSession();
        for (const user of users)
            list.removeUser(user);
        list.addUser = saved.addUser;
        for (const user of saved.users)
            list.addUser(user);
        prompt._userVerifier.begin = saved.begin;
        prompt._userVerifier.needsUsername = saved.needsUsername;
        dialog._greeter = saved.greeter;
        dialog._userListLoaded = saved.loaded;
        dialog._disableUserList = saved.disabled;
        accessibility.set_boolean('high-contrast', savedContrast);
        login.theme.blur = savedBlur;
        login._powerSaver._callback(savedPower);
        login.showCurtain(false);
        await paintFrame();
        await settle();
        Gio.File.prototype.query_info_finish = query;
        for (const path of paths)
            await deleteTree(path, null);
        await restoreScale?.();
    }
}

export async function greeterQueuedDestroy(ext, check, {poll, paintFrame}) {
    const {LoginDialog} = await import('resource:///org/gnome/shell/gdm/loginDialog.js');
    const feature = ext.stateObj._features.get('login-screen');
    const dialog = new LoginDialog(Main.screenShield._dialog.get_parent());
    const login = feature._dialogs.get(dialog);
    await poll(() => dialog._userListLoaded);
    const savedMethods = [...login._savedMethods];
    const originalDescriptor = (target, name, saved) => {
        const current = Object.getOwnPropertyDescriptor(target, name);
        return saved ? current?.value === saved.value && current?.get === saved.get && current?.set === saved.set : !current;
    };
    let handoffs = 0;
    dialog._greeter = {call_start_session_when_ready() { handoffs++; }};
    login._startUserTransition(null, false);
    login._clearPreparedScene();
    login._preparedScene = {};
    const warmPaint = login._waitForScenePaint(login._preparedScene);
    dialog._startSession('gdm-password');
    const pending = login._pendingSession?.serviceName === 'gdm-password' &&
        login._pendingSessionWatchdog && !login._userTransition.running && login._pageIdle;
    dialog.destroy();
    await paintFrame();
    check('Destroying a greeter with sign-in queued clears sources and restores stock methods',
        pending && dialog._greeter === null && !handoffs && !feature._dialogs.has(dialog) &&
        !login._pendingSession && !login._pendingSessionWatchdog && !login._pageIdle && !login._pagePaint &&
        !login._userTransition && !login._sceneChange && !login._signInTimeline && !await warmPaint &&
        savedMethods.every(args => originalDescriptor(...args)));
}

import Atk from 'gi://Atk';
import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {MessageType} from 'resource:///org/gnome/shell/gdm/userVerifier.js';
import {AuthPrompt, AuthPromptStatus} from 'resource:///org/gnome/shell/gdm/authPrompt.js';
import * as FingerprintManager from 'resource:///org/gnome/shell/gdm/fingerprintManager.js';
import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {UnlockDialog} from 'resource:///org/gnome/shell/ui/unlockDialog.js';
import {pngPixels} from '../lottiePixels.js';
import {measureMainLoopGap} from '../wallpaperDecodeGap.js';
import {
    driver,
    featureReady,
    log,
    mode,
    motionPreferenceSettled,
    motionTime,
    out,
    paintFrame,
    poll,
    shellErrorsSince,
    shellLogOffset,
    shot,
    wait,
} from '../common.js';

async function lockFingerprint(ext, check) {
    const feature = ext.stateObj._features.get('lock-screen');
    if (!feature) {
        log('lock-fingerprint: SKIP feature disabled');
        return;
    }
    const start = shellLogOffset();
    const manager = FingerprintManager.getFingerprintManager();
    const savedReader = manager.readerType;
    const savedCheck = Object.getOwnPropertyDescriptor(manager, 'checkReaderType');
    const savedBegin = AuthPrompt.prototype.begin;
    const authSettings = new Gio.Settings({schema_id: 'org.gnome.login-screen'});
    const key = 'enable-fingerprint-authentication';
    const savedSetting = authSettings.get_value(key);
    let dialog;
    try {
        manager.checkReaderType = async () => {};
        manager.readerType = FingerprintManager.FingerprintReaderType.PRESS;
        manager.emit('reader-type-changed');
        authSettings.set_boolean(key, true);
        // Keep real AuthServices and their queue, but never open a PAM conversation.
        AuthPrompt.prototype.begin = function () {
            this.verificationStatus = AuthPromptStatus.VERIFYING;
            this.updateEntry(true);
            this.setQuestion('Password');
            for (const service of this._userVerifier._authServices) {
                service._userName = GLib.get_user_name();
                if (service._fingerprintManager) {
                    // Stock marks fingerprint ready once its conversation runs for the user
                    // (efd4f9d6 gates the cue on it); copies keep the shared Mechanisms intact.
                    service._enabledMechanisms = service._enabledMechanisms.map(m =>
                        m.role === 'fingerprint' ? {...m, ready: true} : m);
                    service._selectedMechanism = service._enabledMechanisms.find(m => m.role === 'password');
                }
            }
        };
        // uiGroup has no_layout=true. A direct child becomes a native shallow
        // relayout root; queued requests can outlive its destruction and call
        // St's preferred-size/theme vfuncs before our child layout guard runs.
        // Real unlock dialogs have a layout-managed parent. Keep that hierarchy
        // here too, with a surviving root for the destruction frame to allocate.
        dialog = new UnlockDialog(Main.layoutManager.modalDialogGroup);
        driver._fingerprintFixture = {identity: String(dialog), phase: 'created', stack: new Error().stack};
        log(`lock-fingerprint: fixture ${JSON.stringify(driver._fingerprintFixture)}`);
        dialog.add_constraint(new Clutter.BindConstraint({source: Main.uiGroup,
            coordinate: Clutter.BindCoordinate.ALL}));
        const lock = feature._locks.get(dialog);
        dialog.open();
        lock.showPrompt();
        await wait(800);
        const prompt = dialog._authPrompt;
        const state = prompt._chromeosFingerprint;
        await poll(() => !!state._animations, 2000);
        const verifier = prompt._userVerifier;
        const services = () => verifier._authServices.filter(service => service._fingerprintManager);
        check('lock-fingerprint: stock legacy fingerprint service exists', services().length > 0);
        if (!services().length)
            return;
        const info = () => services().forEach(service =>
            service._handleOnInfo('gdm-fingerprint', 'Place your finger on the fingerprint reader'));
        const problem = () => services().forEach(service =>
            service._handleOnProblem('gdm-fingerprint', 'Failed to match fingerprint'));
        const color = (actor, hex) => {
            const value = actor.get_theme_node().get_foreground_color();
            return value.alpha === 255 && [value.red, value.green, value.blue].every((channel, i) =>
                channel === parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16));
        };
        const shown = () => state._icons?.mapped && state._fingerprint.mapped &&
            state._icons.get_paint_opacity() === 255 && prompt._message.get_paint_opacity() === 255 &&
            state._icons.height > 0 && prompt._message.height > 0;
        const painted = () => {
            const glyph = state._fingerprint;
            const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 80, 80);
            const cr = new Cairo.Context(surface);
            glyph.animation.draw(cr, glyph.frame, 80, 80, glyph.colours);
            const path = `${out}/lock-fingerprint-frame.png`;
            surface.writeToPNG(path);
            cr.$dispose();
            const pixels = pngPixels(GLib.file_get_contents(path)[1]);
            GLib.unlink(path);
            return pixels;
        };

        // Diagnose the original report on the unmodified stock message path. Keep
        // text, opacity, queue and paint geometry in the log instead of guessing CSS.
        state.disable();
        verifier._clearMessageQueue();
        info();
        await wait(100);
        log(`lock-fingerprint: stock HINT ${JSON.stringify({
            text: prompt._message.text, opacity: prompt._message.opacity,
            paintOpacity: prompt._message.get_paint_opacity(), mapped: prompt._message.mapped,
            size: prompt._message.get_transformed_size(),
            ink: prompt._message.get_theme_node().get_foreground_color().to_string(),
            queue: verifier._messageQueue.map(item => ({service: item.serviceName, type: item.type})),
        })}`);
        check('lock-fingerprint: stock queue delivers HINT to the message label',
            prompt._message.has_style_class_name('login-dialog-message-hint') &&
            prompt._message.text.length > 0 && prompt._message.opacity === 255);
        await wait(2100);
        prompt._entry.grab_key_focus();
        prompt._entry.text = 'p';
        await wait(550);
        check('lock-fingerprint: stock typing fades the consumed HINT', prompt._message.opacity === 0);
        verifier._clearMessageQueue();
        state.enable();

        const savedPalette = lock._palette;
        for (const light of [false, true]) {
            state._reset();
            const tag = light ? 'light' : 'dark';
            lock._palette = {...savedPalette, light,
                card: light ? '#f0f0f0' : '#2b2b2b', onCard: light ? '#1f1f1f' : '#ffffff',
                onCardVariant: light ? '#44474a' : '#e0e0e0', cardError: light ? '#ba1a1a' : '#ffb4ab'};
            // Exercise the light page even on the probe's smaller default monitor.
            const monitor = Main.layoutManager.primaryMonitor;
            lock._card._geometry = {width: Math.min(1280, monitor.width - 40),
                height: Math.min(720, monitor.height - 40)};
            lock._card.style = `background-color: ${lock._palette.card};`;
            lock._syncPromptInk(prompt);
            lock.syncProgress(1);
            dialog.queue_relayout();
            info();
            await wait(100);
            const ink = prompt._chromeosInk;
            check(`lock-fingerprint: ${tag} idle glyph and line`, shown() &&
                prompt._message.text === 'Touch the fingerprint sensor' &&
                state._fingerprint.width === state._icons.width && state._fingerprint.colours.onPrimary === ink.text &&
                state._fingerprint.paintedFrame === 0 && painted().count > 100 && color(prompt._message, ink.variant));
            prompt._entry.grab_key_focus();
            prompt._entry.text = 'typed-password';
            await wait(100);
            check(`lock-fingerprint: ${tag} typing keeps the cue`, shown() &&
                prompt._message.text === 'Touch the fingerprint sensor');
            if (mode === 'shots')
                await shot(`lock-fingerprint-morph-${tag}-idle`, dialog);
            problem();
            const translated = [];
            let id = global.stage.connect('after-paint', () => translated.push(prompt._message.translation_x));
            // If a check below throws, the step ends with this hook alive: drop it with the
            // label rather than read a disposed actor on every later frame (26k CRITICALs).
            const dropTranslate = () => {
                if (id)
                    global.stage.disconnect(id);
                id = 0;
            };
            prompt._message.connect('destroy', dropTranslate);
            await wait(120);
            check(`lock-fingerprint: ${tag} scan error colors and text`, shown() &&
                prompt._message.text === 'Fingerprint not recognized' &&
                state._fingerprint.colours.red200 === ink.error && color(prompt._message, ink.error) &&
                painted().count > 20 &&
                prompt._entry.text === 'typed-password');
            if (mode === 'shots')
                await shot(`lock-fingerprint-morph-${tag}-mid`, dialog);
            await poll(() => !!state._errorTimeout, motionTime(350) + 100);
            const errorPixels = painted();
            check(`lock-fingerprint: ${tag} error end paints a red exclamation`, errorPixels.red > 300 &&
                [26, 33, 42, 49, 50].every(y => errorPixels.pixel(40, y)[3] > 200) &&
                errorPixels.pixel(40, 46)[3] === 0 && errorPixels.pixel(40, 54)[3] === 0);
            if (mode === 'shots')
                await shot(`lock-fingerprint-morph-${tag}-error`, dialog);
            await poll(() => !prompt._message.get_transition('translation-x') &&
                Math.abs(prompt._message.translation_x) < 0.1, motionTime(1000));
            dropTranslate();
            check(`lock-fingerprint: ${tag} scan wiggles once and settles`,
                (!St.Settings.get().enable_animations || translated.some(x => Math.abs(x) > 0.1)) &&
                Math.abs(prompt._message.translation_x) < 0.1);
            await poll(() => state._fingerprint.animation === state._animations.error_to_fingerprint,
                motionTime(1500) + 200);
            await wait(100);
            if (mode === 'shots')
                await shot(`lock-fingerprint-morph-${tag}-back`, dialog);
            await poll(() => !state._error, motionTime(25 * 1000 / 60) + 100);
            check(`lock-fingerprint: ${tag} scan returns to idle`, shown() &&
                prompt._message.text === 'Touch the fingerprint sensor' &&
                painted().count > 100 && painted().red === 0 && color(prompt._message, ink.variant));
            verifier._clearMessageQueue();
            prompt.setMessage('Incorrect password. Try again.', MessageType.ERROR);
            check(`lock-fingerprint: ${tag} password error keeps the glyph`,
                state._icons.visible && prompt._message.text === 'Incorrect password. Try again.' &&
                state._fingerprint.colours.onPrimary === ink.text);
            prompt._entry.grab_key_focus();
            prompt._entry.text += 'x';
            await wait(550);
            check(`lock-fingerprint: ${tag} password error fades back to fingerprint`,
                prompt._message.text === 'Touch the fingerprint sensor');
            prompt._onVerificationFailed({serviceName: 'gdm-fingerprint', canRetry: true});
            check(`lock-fingerprint: ${tag} conversation failure preserves password`,
                prompt._entry.text === 'typed-passwordx');
        }
        manager.readerType = FingerprintManager.FingerprintReaderType.SWIPE;
        manager.emit('reader-type-changed');
        await wait(100);
        check('lock-fingerprint: swipe instruction', prompt._message.text === 'Swipe your finger across the sensor');
        authSettings.set_boolean(key, false);
        await wait(100);
        check('lock-fingerprint: setting off removes the row', !state._icons.visible);
        authSettings.set_boolean(key, true);
        await wait(100);
        // Force a mechanisms refresh as the nested helper does, without SSSD's
        // unrelated service (which has no supported PAM service list in a probe).
        for (const service of services()) {
            service._updateEnabledMechanisms();
            // The refresh rebuilds mechanisms un-ready; the conversation is still running.
            service._enabledMechanisms = service._enabledMechanisms.map(m =>
                m.role === 'fingerprint' ? {...m, ready: true} : m);
        }
        state.sync();
        check('lock-fingerprint: setting on restores the row', state._icons.visible);
        const enabled = services().map(service => [service, service._enabledMechanisms]);
        for (const [service] of enabled)
            service._enabledMechanisms = service._enabledMechanisms.filter(m => m.role !== 'fingerprint');
        state.sync();
        check('lock-fingerprint: disabled mechanism removes the row', !state._icons.visible);
        for (const [service, mechanisms] of enabled)
            service._enabledMechanisms = mechanisms;
        manager.readerType = FingerprintManager.FingerprintReaderType.NONE;
        manager.emit('reader-type-changed');
        await wait(100);
        check('lock-fingerprint: no reader leaves no glyph or gap', !state._icons.visible &&
            state._icons.get_preferred_height(-1)[1] > 0 && !state._active);
        manager.readerType = FingerprintManager.FingerprintReaderType.PRESS;
        manager.emit('reader-type-changed');
        await wait(100);
        // Real frame-clock timing, measured from the first clock tick (rather
        // than the call before the next vblank). Each callback must land within
        // one source frame of its motion-scaled duration.
        for (const [name, animation] of Object.entries(state._animations)) {
            let finished = false, firstTick, elapsed = 0;
            state._fingerprint.play(animation, () => {
                elapsed = firstTick === undefined ? 0 : (GLib.get_monotonic_time() - firstTick) / 1000;
                finished = true;
            });
            const clock = state._fingerprint._timeline;
            let id;
            if (clock) {
                id = clock.connect('new-frame', (_timeline, ms) => {
                    firstTick ??= GLib.get_monotonic_time() - ms * 1000;
                });
            }
            await poll(() => finished, motionTime(animation.duration) + 100);
            if (clock)
                clock.disconnect(id);
            check(`lock-fingerprint: ${name} frame-clock duration`, finished &&
                // Two frames: the start waits for a paint and the end lands on the next one.
                (!clock || Math.abs(elapsed - motionTime(animation.duration)) <= 2 * 1000 / animation.data.fr + 3),
            {elapsed, expected: motionTime(animation.duration)});
            check(`lock-fingerprint: ${name} end frame paints`, painted().count > 20);
        }
        state._reset();
        const successStart = GLib.get_monotonic_time();
        let successElapsed;
        const successId = prompt.connect('verification-complete', () => {
            successElapsed = (GLib.get_monotonic_time() - successStart) / 1000;
        });
        services()[0]._onVerificationComplete('gdm-fingerprint');
        check('lock-fingerprint: success holds stock while morphing', !state._fingerprint.animated ||
            (!!state._completion && prompt.verificationStatus !== AuthPromptStatus.VERIFICATION_SUCCEEDED));
        await wait(250);
        if (mode === 'shots')
            await shot('lock-fingerprint-morph-unlock', dialog);
        await poll(() => !state._completion, 450);
        prompt.disconnect(successId);
        // The 600 ms cap (or the morph's end) releases stock, whose unlock path then takes a
        // few frames: 640-655 ms measured. The check guards against holding the unlock.
        check('lock-fingerprint: success releases stock within the 600 ms cap (+100 ms)',
            successElapsed <= 700 &&
            state._fingerprint.frame === 31 && !state._unlockTimeout &&
            prompt.verificationStatus === AuthPromptStatus.VERIFICATION_SUCCEEDED, {successElapsed});
        prompt.reset();
        problem();
        const retained = prompt._onShowMessage;
        state.disable();
        retained.call(prompt, {message: 'Stock message restored', type: MessageType.INFO});
        check('lock-fingerprint: disable cancels feedback and restores stock handling',
            !state._icons && !state._errorTimeout && prompt._message.text === 'Stock message restored');
        state.enable();
        // UnlockDialog.open() grabs uiGroup. Release that grab and its saved
        // focus before destroying the standalone fixture, while it is alive.
        dialog.popModal();
        global.stage.set_key_focus(null);
        dialog.clear_constraints();
        dialog.hide();
        await paintFrame();
        await paintFrame();
        problem();
        driver._fingerprintFixture = {...driver._fingerprintFixture, phase: 'destroy', stack: new Error().stack};
        log(`lock-fingerprint: fixture ${JSON.stringify(driver._fingerprintFixture)}`);
        dialog.destroy();
        dialog = null;
        check('lock-fingerprint: destroy cancels pending error recovery', !state._enabled && !state._errorTimeout);
        await paintFrame();
        await paintFrame();
        await wait(100);
    } finally {
        try {
            if (dialog) {
                try {
                    dialog.popModal();
                    global.stage.set_key_focus(null);
                    dialog.clear_constraints();
                    dialog.hide();
                    await paintFrame();
                    log(`lock-fingerprint: fixture cleanup ${JSON.stringify(driver._fingerprintFixture)}`);
                } finally {
                    dialog.destroy();
                    dialog = null;
                }
            }
            await paintFrame();
            await paintFrame();
        } finally {
            // A canceled run or failed frame must still release the fixture's
            // AuthPrompt override and fingerprint settings for subsequent steps.
            AuthPrompt.prototype.begin = savedBegin;
            authSettings.set_value(key, savedSetting);
            if (savedCheck)
                Object.defineProperty(manager, 'checkReaderType', savedCheck);
            else
                delete manager.checkReaderType;
            manager.readerType = savedReader;
            manager.emit('reader-type-changed');
        }
    }
    const errors = shellErrorsSince(start, /CRITICAL|JS ERROR/);
    check('lock-fingerprint: no CRITICAL or JS ERROR', errors.length === 0, errors);
}

async function unlockAnimation(ext, check) {
    const extension = ext.stateObj;
    const feature = () => extension._features.get('lock-screen');
    const desktop = extension._features.get('desktop');
    if (!feature() || !desktop) {
        log('unlock-animation: SKIP lock screen or desktop disabled');
        return;
    }
    await motionPreferenceSettled(ext);
    const start = shellLogOffset();
    const shield = Main.screenShield;
    const api = await import(`file://${ext.path}/lib/unlockAnimation.js`);
    const {traceUnlock} = await import(`file://${ext.path}/tools/probe/unlockAnimation.js`);
    const savedBegin = AuthPrompt.prototype.begin;
    const settings = extension.getSettings();
    const savedEnabled = settings.get_user_value('lock-screen-enabled');
    const savedAlwaysShow = settings.get_value('taskbar-always-show');
    const interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const motionSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const savedAnimations = interfaceSettings.get_value('enable-animations');
    const savedMotion = motionSettings.get_value('reduced-motion');
    const savedFavorites = global.settings.get_value('favorite-apps');
    const fixtures = new Map();
    const minimized = [];
    let child, trace, backdropProbe;
    const removeFixtures = () => {
        for (const [item, actor] of fixtures) {
            desktop._actors.delete(item);
            actor.destroy();
        }
        fixtures.clear();
    };
    const until = async (name, predicate) => {
        if (!await poll(predicate, 6000, 10))
            throw new Error(`unlock-animation: timeout ${name}`);
    };
    const unlockFeaturesReady = async () => {
        await until('unlock complete', () => !shield.locked && !shield._dialog && Main.sessionMode.currentMode === 'user');
        await featureReady(ext);
    };
    // Initialization also sends SetTimeRange. Let its native finish run
    // before another mode switch disposes this stock calendar proxy.
    const calendarReady = () => until('calendar proxy', () => {
        const source = Main.panel.statusArea.dateMenu?._eventSource;
        return source && (!('_initialized' in source) || source._initialized) &&
            !driver._pendingProxyCalls?.get(source._dbusProxy);
    });
    const unlockReady = async () => {
        await unlockFeaturesReady();
        await calendarReady();
    };
    const lock = async () => {
        shield.lock(false);
        await until('locked', () => shield.locked && !!shield._dialog && Main.sessionMode.currentMode === 'unlock-dialog');
        shield._longLightbox.lightOff();
        shield._shortLightbox.lightOff();
        shield._dialog._showPrompt();
        await wait(500);
        return shield._dialog._authPrompt;
    };
    const succeed = prompt => {
        prompt._onVerificationComplete();
        shield.deactivate(false); // logind Unlock, after successful GDM verification
    };
    const observeBackdrop = (animation, name) => {
        const group = shield._lockDialogGroup;
        const previous = group.offscreen_redirect;
        const originalPlay = animation._playStage;
        const hadPlay = Object.hasOwn(animation, '_playStage');
        const frames = [], captures = [];
        const monitor = Main.layoutManager.primaryMonitor;
        // Lower right wallpaper, clear of the centred test client, desktop fixtures,
        // lock clock and taskbar. Read a small area to limit per-frame GPU readback.
        const size = Math.max(1, Math.min(64, Math.floor(monitor.width / 8), Math.floor(monitor.height / 8)));
        const region = {x: monitor.x + Math.max(0, monitor.width - size - 24),
            y: monitor.y + Math.max(0, monitor.height - size - 144), width: size, height: size};
        const capture = async frame => {
            const stream = Gio.MemoryOutputStream.new_resizable();
            try {
                await new Shell.Screenshot().screenshot_area(region.x, region.y, region.width, region.height, stream);
                stream.close(null);
                const pixels = pngPixels(stream.steal_as_bytes().get_data());
                let total = 0;
                for (let y = 0; y < pixels.height; y++) {
                    for (let x = 0; x < pixels.width; x++) {
                        const [r, g, b] = pixels.pixel(x, y);
                        total += (299 * r + 587 * g + 114 * b) / 1000;
                    }
                }
                frame.luma = total / (pixels.width * pixels.height);
            } catch (error) {
                frame.error = error.message;
            } finally {
                if (!stream.is_closed())
                    stream.close(null);
            }
        };
        animation._playStage = function (owner, actors, time, paint, complete) {
            if (owner !== this._run || !owner.contentStage)
                return originalPlay.call(this, owner, actors, time, paint, complete);
            let stage;
            stage = originalPlay.call(this, owner, actors, time, elapsed => {
                paint(elapsed);
                // Include the zero-time warm paint and every real stage frame;
                // omit the forced final paint after the clock has been retired.
                if (stage && !owner.stages.has(stage))
                    return;
                const frame = {elapsed, opacity: group.opacity, redirect: group.offscreen_redirect};
                frames.push(frame);
                captures.push(capture(frame));
            }, complete);
            return stage;
        };
        return {
            async verify() {
                await Promise.all(captures);
                const detail = {region, previous, restored: group.offscreen_redirect, frames};
                GLib.file_set_contents(`${out}/unlock-animation-${name}-backdrop.json`, JSON.stringify(detail, null, 2));
                check(`unlock-animation: ${name} backdrop is ALWAYS offscreen on every frame`, frames.length > 2 &&
                    frames.every(frame => frame.redirect === Clutter.OffscreenRedirect.ALWAYS), detail);
                check(`unlock-animation: ${name} completion restores the previous redirect`,
                    group.offscreen_redirect === previous, detail);
                const sampled = frames.length > 2 && frames.every(frame => Number.isFinite(frame.luma)) &&
                    frames[0].opacity === 255 && frames.at(-1).opacity === 0;
                check(`unlock-animation: ${name} wallpaper luma sampled on every backdrop frame`, sampled, detail);
                // 07 Rev 30: one clean dissolve. A dark lock backdrop brightens toward the desktop, a
                // light one (light shell) darkens toward it; either way the luma never turns back.
                const direction = sampled ? Math.sign(frames.at(-1).luma - frames[0].luma) || 1 : 1;
                const dips = frames.slice(1).flatMap((frame, i) =>
                    direction * (frame.luma - frames[i].luma) < -1 ? [{before: frames[i], after: frame}] : []);
                check(`unlock-animation: ${name} wallpaper luma moves one way (no reversal over 1) between frames`,
                    sampled && dips.length === 0, {region, direction, dips});
            },
            async stop() {
                if (hadPlay)
                    animation._playStage = originalPlay;
                else
                    delete animation._playStage;
                await Promise.all(captures);
            },
        };
    };
    try {
        interfaceSettings.set_boolean('enable-animations', true);
        motionSettings.set_string('reduced-motion', 'no-preference');
        await wait(200);
        AuthPrompt.prototype.begin = function () {
            this.verificationStatus = AuthPromptStatus.VERIFYING;
            this.updateEntry(true);
            this.setQuestion('Password');
        };
        Main.overview.hide();
        await until('overview hidden', () => !Main.overview.visible);
        // Ensure the Rev 28 alpha channel has an actual visible icon on both paths.
        const app = Shell.AppSystem.get_default().get_installed().find(info => !info.get_nodisplay());
        if (!app)
            throw new Error('unlock-animation: no installed app for taskbar alpha fixture');
        global.settings.set_strv('favorite-apps', [app.get_id()]);
        settings.set_boolean('taskbar-always-show', true);
        for (const actor of global.get_window_actors()) {
            const window = actor.meta_window;
            if (window.get_window_type() === Meta.WindowType.NORMAL && !window.minimized &&
                window.located_on_workspace(global.workspace_manager.get_active_workspace())) {
                minimized.push(window);
                window.minimize();
            }
        }
        // Mutter queues the minimize, so wait for the actors to hide, not only for _minimizing to empty.
        await until('windows minimized', () => minimized.every(window => !window.get_compositor_private().visible));
        await until('taskbar fixture visible', () => extension._features.get('taskbar')?.unlockItems()
            .some(button => button.app.get_id() === app.get_id()));

        // Measure a verified unlock before installing frame observers or capturing screenshots.
        const expectedUnlockFeatures = extension._unlockFeatureNames();
        let prompt = await lock();
        const previousTimings = extension._lastFeatureTimings;
        const gapMs = await measureMainLoopGap(async () => {
            succeed(prompt);
            await unlockFeaturesReady();
        });
        const timings = extension._lastFeatureTimings;
        log(`unlockFeatureTimings: ${JSON.stringify(timings)}`);
        log(`unlockHeartbeatGapMs: ${gapMs.toFixed(1)}`);
        const enabledNames = new Set(timings?.items.filter(item => item.action === 'enable').map(item => item.name));
        const missing = expectedUnlockFeatures.filter(name => !enabledNames.has(name));
        check('unlock-animation: timed every user-only feature enabled on unlock',
            timings?.reason === 'unlock' && timings !== previousTimings && timings.total > 0 && missing.length === 0,
            {reason: timings?.reason, total: timings?.total, missing});
        await calendarReady();

        await until('desktop layout settled', () => !!desktop._area && !desktop._later);
        const columns = desktop._gridColumns, rows = desktop._gridRows;
        const fixtureArea = desktop._area;
        const cells = [
            {col: Math.floor((columns - 1) / 2), row: Math.floor((rows - 1) / 2)},
            {col: 0, row: 0},
        ];
        // Give the fixtures a normal layout while their parents are mapped. A
        // manual allocation in the hidden tree is replaced on the reveal's warm
        // paint (and actor.x/y can already be zero while allocation is pending).
        cells.forEach((cell, index) => {
            const actor = new St.Widget({name: `unlock-probe-${index ? 'outer' : 'centre'}`, width: 64, height: 64,
                x: index ? 48 : fixtureArea.width / 2 - 32, y: index ? 48 : fixtureArea.height / 2 - 32,
                style: `background-color: ${index ? '#88aaff' : '#ffbb88'}; border-radius: 32px;`});
            actor.add_accessible_state(Atk.StateType.HORIZONTAL);
            const item = {type: 'app', ...cell};
            // unlockGrid() reads the cell each layout pass gives an actor (31 Rev 27).
            actor._displayCell = {col: cell.col, row: cell.row};
            desktop._layer.add_child(actor);
            fixtures.set(item, actor);
        });
        await until('desktop fixtures allocated', () => [...fixtures.values()].every(actor =>
            actor.mapped && actor.has_allocation()));
        prompt = await lock();
        check('unlock-animation: desktop actors survive lock', extension._features.get('desktop') === desktop);
        // Keep synthetic entries out of the renderer until locking has settled:
        // they are not store items, so a queued desktop render would retire them.
        for (const [item, actor] of fixtures)
            desktop._actors.set(item, actor);
        const area = {...desktop._area};
        const pivot = [area.x + area.width / 2, area.y + area.height / 2];
        const animation = feature()._unlockAnimation;
        const hiddenBoxes = new Map([...fixtures.values()].map(actor => [actor, api.stageBox(actor)]));
        trace = traceUnlock(animation, shield, extension._features.get('taskbar').unlockItems(), api, motionTime, removeFixtures);
        backdropProbe = observeBackdrop(animation, 'home');
        succeed(prompt);
        const run = animation._run;
        check('unlock-animation: verified password chooses the desktop reveal', !!run?.home && trace.run === run);
        if (!run)
            throw new Error('verified unlock did not start');
        const [centreActor, outerActor] = fixtures.values();
        const centre = run.reveal.find(({record}) => record.actor === centreActor)?.delay;
        const outer = run.reveal.find(({record}) => record.actor === outerActor)?.delay;
        check('unlock-animation: center starts before corner on the desktop', centre >= 0 && centre < outer && outer <= 1,
            {outer, centre, items: run.reveal.length});
        // The live reveal itself must use the whole stagger span: delays 0..1, or all 0 when every item is equidistant.
        const liveDelays = run.reveal.map(({delay}) => delay);
        const liveMin = Math.min(...liveDelays), liveMax = Math.max(...liveDelays);
        check('unlock-animation: live reveal delays span 0 to 1',
            liveMin === 0 && (liveMax === 1 || liveDelays.every(delay => delay === 0)), {liveMin, liveMax});
        const [centreFixture, outerFixture] = api.unlockOrder(
            [...fixtures].map(([{col, row}, actor]) => ({actor, col, row})), columns, rows);
        check('unlock-animation: fixture-only grid spans delays 0 to 1',
            centreFixture.delay === 0 && outerFixture.delay === 1,
            {centre: centreFixture.delay, outer: outerFixture.delay});
        const pivotOffsets = [...fixtures.values()].map(actor => {
            const record = run.records.get(actor);
            const measurement = trace.measurements.get(actor);
            const [x, y, w, h] = measurement?.box ?? [];
            return {actor: actor.name, hiddenBox: hiddenBoxes.get(actor), revealBox: measurement?.box,
                pivot: measurement?.pivot, expectedPivot: pivot,
                actual: record ? [record.dx, record.dy] : null,
                expected: [pivot[0] - x - w / 2, pivot[1] - y - h / 2]};
        });
        check('unlock-animation: fixture translations aim at the desktop work-area center', pivotOffsets.every(offset =>
            offset.actual && offset.actual.every((value, axis) => Math.abs(value - offset.expected[axis]) < 0.01) &&
            offset.pivot.every((value, axis) => Math.abs(value - pivot[axis]) < 0.01)), {area, actors: pivotOffsets});
        await until('backdrop stage starts after content', () => !!run.backdropStage);
        // Sample the backdrop stage shortly after the latest desktop items start.
        await until('home reveal reaches mid frame', () => run.backdropStage.timeline.get_elapsed_time() >=
            adjustAnimationTime(motionTime(api.HOME_UNLOCK_TIME)) * 0.46);
        if (mode === 'shots' || mode === 'unlock-animation')
            await shot('unlock-animation-home-mid', global.stage);
        await until('desktop reveal finishes', () => !animation.running);
        await unlockFeaturesReady();
        await backdropProbe.verify();
        await backdropProbe.stop();
        backdropProbe = null;
        const homeSummary = trace.verify(check, 'home');
        log(`unlock-animation: home stages ${JSON.stringify(homeSummary)} (frame cadence informational; shots include readback)`);
        trace.stop();
        trace = null;
        await calendarReady();
        if (mode === 'shots' || mode === 'unlock-animation')
            await shot('unlock-animation-home-end', global.stage);

        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`,
            'org.gnome.AndromedaUnlockProbe']);
        await until('test client mapped', () => global.get_window_actors().some(actor =>
            actor.meta_window.get_gtk_application_id() === 'org.gnome.AndromedaUnlockProbe'));
        await wait(400);
        prompt = await lock();
        const windowAnimation = feature()._unlockAnimation;
        trace = traceUnlock(windowAnimation, shield, extension._features.get('taskbar').unlockItems(), api, motionTime);
        backdropProbe = observeBackdrop(windowAnimation, 'window');
        succeed(prompt);
        const windowRun = windowAnimation._run;
        check('unlock-animation: client chooses window fade without desktop reveal', !!windowRun &&
            !windowRun.home && windowRun.reveal.length === 0 && windowRun.records instanceof Map && trace.run === windowRun);
        if (!windowRun)
            throw new Error('verified window unlock did not start');
        await until('window backdrop starts', () => !!windowRun.backdropStage);
        await until('window fade reaches mid frame', () => windowRun.backdropStage.timeline.get_elapsed_time() >=
            adjustAnimationTime(motionTime(api.WINDOW_UNLOCK_TIME)) * 0.25);
        if (mode === 'shots' || mode === 'unlock-animation')
            await shot('unlock-animation-window-mid', global.stage);
        await until('window fade finishes', () => !windowAnimation.running);
        await backdropProbe.verify();
        await backdropProbe.stop();
        backdropProbe = null;
        log(`unlock-animation: window stages ${JSON.stringify(trace.verify(check, 'window'))}`);
        trace.stop();
        trace = null;
        await unlockReady();
        child.force_exit();
        child = null;
        await wait(400);
        await lock();
        shield.deactivate(false);
        check('unlock-animation: unverified logind Unlock stays stock', !feature()._unlockAnimation.running &&
            shield._lockDialogGroup.translation_y < 0);
        await unlockReady();
        prompt = await lock();
        motionSettings.set_string('reduced-motion', 'reduce');
        await wait(100);
        succeed(prompt);
        check('unlock-animation: reduced motion stays stock', !feature()._unlockAnimation.running);
        await unlockReady();
        motionSettings.set_string('reduced-motion', 'no-preference');
        interfaceSettings.set_boolean('enable-animations', false);
        await wait(100);
        prompt = await lock();
        succeed(prompt);
        check('unlock-animation: animations off stays stock', !feature()._unlockAnimation.running);
        await unlockReady();
        interfaceSettings.set_boolean('enable-animations', true);
        await wait(100);
        prompt = await lock();
        const disablingAnimation = feature()._unlockAnimation;
        const previousRedirect = shield._lockDialogGroup.offscreen_redirect;
        succeed(prompt);
        await until('disable during backdrop', () => !!disablingAnimation._run?.backdropStage &&
            shield._lockDialogGroup.opacity > 0 && shield._lockDialogGroup.opacity < 255);
        check('unlock-animation: disable fixture reaches a flattened backdrop',
            shield._lockDialogGroup.offscreen_redirect === Clutter.OffscreenRedirect.ALWAYS);
        settings.set_boolean('lock-screen-enabled', false);
        await until('feature disabled', () => !feature());
        check('unlock-animation: disable mid-backdrop restores the previous redirect',
            !disablingAnimation.running && shield._lockDialogGroup.offscreen_redirect === previousRedirect,
        {previous: previousRedirect, restored: shield._lockDialogGroup.offscreen_redirect});
        await unlockReady();
        prompt = await lock();
        succeed(prompt);
        check('unlock-animation: feature off uses stock instant hide', shield._lockDialogGroup.translation_y < 0);
        await unlockReady();
    } finally {
        child?.force_exit();
        AuthPrompt.prototype.begin = savedBegin;
        feature()?._unlockAnimation?._stop(true);
        await backdropProbe?.stop();
        trace?.stop();
        removeFixtures();
        if (shield.locked) {
            if (shield._dialog?._authPrompt)
                shield._dialog._authPrompt.verificationStatus = AuthPromptStatus.VERIFYING;
            shield.deactivate(false);
        }
        await wait(400);
        for (const window of minimized)
            window.unminimize();
        if (savedEnabled === null)
            settings.reset('lock-screen-enabled');
        else
            settings.set_value('lock-screen-enabled', savedEnabled);
        interfaceSettings.set_value('enable-animations', savedAnimations);
        motionSettings.set_value('reduced-motion', savedMotion);
        global.settings.set_value('favorite-apps', savedFavorites);
        settings.set_value('taskbar-always-show', savedAlwaysShow);
        await featureReady(ext);
    }
    // Stock IBus cancellation when the headless prompt closes; keep every other error.
    const errors = shellErrorsSince(start, /CRITICAL|JS ERROR/);
    check('unlock-animation: no CRITICAL or JS ERROR', errors.length === 0, errors);
}

export {lockFingerprint, unlockAnimation};

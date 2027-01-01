import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Mtk from 'gi://Mtk';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

async function createPhonePanel(ext) {
    const [{PhonePanel}, {PhonePairing}, {PhoneFeature}] = await Promise.all([
        import(`file://${ext.path}/addons/phone-link/panel.js`),
        import(`file://${ext.path}/lib/phoneState.js`),
        import(`file://${ext.path}/addons/phone-link/phone.js`),
    ]);
    const fixture = new PhoneFeature(ext.stateObj);
    fixture._enabled = true;
    fixture._settings = ext.stateObj._settings;
    fixture._pairing = new PhonePairing();
    fixture._service = {status: {state: 'running', checks: {available: true, missing: [], soft: []}, conflict: null, error: null}};
    fixture.devices = {list: [], refresh() {}, hasOutgoingPair: () => false};
    return new PhonePanel(fixture);
}

// Liquid glass draws at every strength, stays on each frame while its backdrop moves and leaves nothing behind.
// PROBE_LIQUID_WALLPAPER=<file> shows a wallpaper of your own in the screenshots.
export async function liquidGlassProbe(ext, check, {poll, probeDesktop, probeScale, shot, wait}) {
    const {glassFor} = await import(`file://${ext.path}/lib/glassRegistration.js`);
    const {glassStats} = await import(`file://${ext.path}/lib/glass.js`);
    const {_settings: settings, _features: features} = ext.stateObj;
    const keys = ['frosted-glass-enabled', 'liquid-glass-enabled', 'liquid-glass-strength', 'rambler-enabled', 'rambler-ready-notified'];
    const saved = keys.map(key => [key, settings.get_user_value(key)]);
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
    const {menu} = Main.panel.statusArea.quickSettings;
    const effect = () => glassFor(menu._boxPointer);
    const glassy = () => menu.isOpen && effect()?._last?.valid && effect()._sources[0].filled && !effect()._failed;
    const until = async (name, predicate) => {
        const ok = await poll(predicate, 8000, 20);
        check(`liquid glass: ${name}`, ok, ok ? undefined : {failed: effect()?._failed, stats: {...glassStats}});
        if (!ok)
            throw new Error(`Liquid glass did not reach ${name}`);
    };
    const wallpaper = GLib.getenv('PROBE_LIQUID_WALLPAPER');
    let restoreScale, stripes, patch, phonePanel, frameId = 0;
    const extra = [];
    const removeExtra = ({actor, entry, renderer}) => {
        renderer.remove(actor, entry);
        actor.destroy();
    };
    try {
        await probeDesktop(ext, check, 'liquid glass');
        restoreScale = await probeScale(check);
        if (wallpaper) {
            const uri = Gio.File.new_for_path(wallpaper).get_uri();
            background.set_string('picture-uri', uri);
            background.set_string('picture-uri-dark', uri);
            await wait(3000);
        }
        settings.set_boolean('frosted-glass-enabled', true);
        settings.set_boolean('liquid-glass-enabled', true);
        settings.set_boolean('rambler-ready-notified', true);
        settings.set_boolean('rambler-enabled', true);
        await until('dictation on', () => features.get('rambler')?._pill);
        await until('switch on', () => features.get('frosted-glass')?._renderer?.liquid === 0.5);
        for (const scheme of ['prefer-dark', 'default']) {
            iface.set_string('color-scheme', scheme);
            await wait(1500);
            await features.get('dynamic-color')?.whenIdle();
            menu.open({animate: false});
            for (const strength of [0, 50, 100]) {
                settings.set_int('liquid-glass-strength', strength);
                await wait(300);
                await until(`${scheme} at ${strength}`, glassy);
                await shot(`liquid-${scheme}-${strength}`, menu.box, 40);
                if (strength === 50) {
                    const buttons = [];
                    const walk = actor => actor.get_children().forEach(child => {
                        if (child.mapped && child.has_style_class_name?.('andromeda-qs-toolbar-button') && !child.has_style_class_name('andromeda-qs-battery'))
                            buttons.push(child);
                        walk(child);
                    });
                    walk(menu.box);
                    buttons.forEach(button => button.add_style_pseudo_class('hover'));
                    await wait(400);
                    await shot(`liquid-highlight-qs-${scheme}`, menu.box, 40);
                    buttons.forEach(button => button.remove_style_pseudo_class('hover'));
                    // A detail page lies over the tiles, which stay in place at opacity 0.
                    const details = features.get('quick-settings')._details;
                    details.openPage('Audio');
                    await until(`${scheme} detail page`, () => !details.transitioning && details._active?.menu.isOpen);
                    await wait(500);
                    const glass = glassFor(menu._boxPointer);
                    const seen = (glass._texts ?? []).filter(({actor}) => actor.get_paint_opacity() > 0).map(({actor}) => actor);
                    const page = details._active.menu.actor;
                    check(`liquid glass: ${scheme} detail page has the blur behind its own text only`, seen.length > 0 && seen.some(actor => page.contains(actor)) &&
                        seen.every(actor => page.contains(actor) || !menu._grid?.contains(actor)), {seen: seen.map(actor => actor.text).slice(0, 12)});
                    await shot(`liquid-detail-${scheme}`, menu.box, 40);
                    details._active.menu.close({animate: false});
                    await wait(500);
                }
            }
            menu.close({animate: false});
            Main.osdWindowManager.showAll(new Gio.ThemedIcon({name: 'audio-volume-high-symbolic'}), null, 0.5, 1);
            const osd = () => features.get('osd')._windows[Main.layoutManager.primaryIndex].actor;
            await until(`${scheme} volume pop-up`, () => osd().mapped && glassFor(osd())?._last?.valid && !glassFor(osd())._failed);
            await wait(400);
            await shot(`liquid-osd-${scheme}`, osd(), 40);
            Main.osdWindowManager.hideAll();
            // Every surface has the same glass, with more blur behind its text.
            settings.set_int('liquid-glass-strength', 50);
            const drawer = features.get('app-drawer');
            const {dateMenu} = Main.panel.statusArea;
            const clipboard = features.get('clipboard')._panel.menu;
            const bar = features.get('taskbar')._bars[0];
            const appButton = () => [...bar.buttons.values()].find(item => item.mapped);
            const insert = features.get('quick-insert');
            const quickSwitch = features.get('quick-switch');
            const dictation = features.get('rambler');
            phonePanel ??= await createPhonePanel(ext);
            for (const [name, open, close, host, shown] of [
                ['calendar', () => dateMenu.menu.open({animate: false}), () => dateMenu.menu.close({animate: false}),
                    () => dateMenu.menu._boxPointer, () => dateMenu.menu.box],
                ['clipboard', () => clipboard.open({animate: false}), () => clipboard.close({animate: false}),
                    () => clipboard._boxPointer, () => clipboard.box],
                ['drawer', () => drawer.open(), () => drawer.close(), () => drawer._sheetMotion, () => drawer._panel],
                ['taskbar-menu', () => bar.popupMenu(400), () => bar._menu.close({animate: false}),
                    () => bar._menu?._boxPointer, () => bar._menu.actor],
                ['app-menu', () => appButton().popupMenu(), () => appButton()._menu.close({animate: false}),
                    () => appButton()._menu?._boxPointer, () => appButton()._menu.actor],
                ['desk-menu', () => bar.deskPill._openMenu(), () => bar.deskPill.closeMenu(), null, () => bar],
                ['drop-in', () => insert.open(), () => insert.close(false), () => insert._surfaces, () => insert._sheet],
                ['quick-switch', () => {
                    quickSwitch._modifierReleased = () => false;
                    quickSwitch._handler(global.display, null, null, {get_name: () => 'switch-applications',
                        is_reversed: () => false, get_mask: () => Clutter.ModifierType.MOD1_MASK});
                }, () => {
                    quickSwitch.close(false);
                    delete quickSwitch._modifierReleased;
                }, () => quickSwitch._panel, () => quickSwitch._panel],
                ['phone', () => phonePanel.open(appButton()),
                    () => phonePanel.close(false), () => phonePanel.actor, () => phonePanel.actor],
                ['dictation', () => dictation._show('Listening', {subtitle: 'Let go to type'}), () => dictation._hide(),
                    () => dictation._pill, () => dictation._pill]]) {
                await open();
                if (!host) {
                    await wait(900);
                    await shot(`liquid-${name}-${scheme}`, shown(), 40);
                    close();
                    await wait(700);
                    continue;
                }
                await until(`${scheme} ${name}`, () => glassFor(host())?._last?.valid && !glassFor(host())._failed);
                await wait(700);
                const {sigma} = glassFor(host())._liquid(scheme !== 'default');
                const texts = glassFor(host())._texts ?? [];
                check(`liquid glass: ${scheme} ${name} is as clear as Quick Settings and finds its text`, sigma < 6 && texts.length > 0,
                    {sigma, texts: texts.length});
                // The glass works out where a text is drawn before Clutter has painted it.
                const misplaced = texts.filter(({actor}) => actor instanceof Clutter.Text && !actor.editable).map(({actor, rects: [rect]}) => {
                    const [, logical] = actor.get_layout().get_pixel_extents();
                    const scale = actor.get_resource_scale(), [x, y] = actor.get_layout_offsets();
                    return {text: actor.text, x: rect.x - x - logical.x / scale, y: rect.y - y - logical.y / scale};
                }).filter(({x, y}) => Math.abs(x) > 1.5 || Math.abs(y) > 1.5);
                check(`liquid glass: ${scheme} ${name} knows where its text is`, !misplaced.length, misplaced.slice(0, 4));
                await shot(`liquid-${name}-${scheme}`, shown(), 40);
                if (name === 'drawer') {
                    drawer._entry.set_text('se');
                    const joined = () => [...drawer._resultSections.values()].map(({group}) => group)
                        .find(group => group?.mapped && group.has_style_class_name('andromeda-drawer-group') &&
                            drawer._resultChildren(group).length > 1);
                    const found = await poll(() => joined() && !drawer._searchTimeline, 8000, 20);
                    check(`liquid glass: ${scheme} drawer search has joined results`, found);
                    if (found) {
                        await wait(700);
                        const rows = drawer._resultChildren(joined());
                        check(`liquid glass: ${scheme} joined drawer results share one edge`,
                            joined().get_theme_node().get_box_shadow()?.inset &&
                            rows.every(row => row.has_style_pseudo_class('focus') || !row.get_theme_node().get_box_shadow()));
                        check(`liquid glass: ${scheme} drawer results keep their 66px steps`, rows.every((row, i) =>
                            Math.abs(row.y + row.height - (66 * i + 64)) < 1), rows.map(row => [row.y, row.height]));
                        await shot(`liquid-drawer-search-${scheme}`, shown(), 40);
                        rows[1].add_style_pseudo_class('hover');
                        await wait(400);
                        await shot(`liquid-highlight-drawer-${scheme}`, shown(), 40);
                        rows[1].remove_style_pseudo_class('hover');
                    }
                    drawer._entry.set_text('');
                    await wait(500);
                }
                if (name.endsWith('-menu') && name !== 'desk-menu') {
                    const rows = [];
                    const walk = actor => actor.get_children().forEach(child => {
                        if (child.has_style_class_name?.('andromeda-desktop-menu-card'))
                            rows.push(child);
                        walk(child);
                    });
                    walk(shown());
                    rows[1].add_style_pseudo_class('hover');
                    rows.at(-2).add_style_pseudo_class('active');
                    await wait(400);
                    await shot(`liquid-highlight-${name}-${scheme}`, shown(), 40);
                    rows[1].remove_style_pseudo_class('hover');
                    rows.at(-2).remove_style_pseudo_class('active');
                }
                close();
                await wait(700);
            }
            await shot(`liquid-taskbar-${scheme}`, bar, 20);
            // Joined notification cards share one rim. A card that is swiped away closes its own.
            const tray = features.get('notifications');
            const sources = ['One', 'Two', 'Three'].map(title => {
                const source = new MessageTray.Source({title: `Rim ${title}`, iconName: 'mail-unread-symbolic'});
                Main.messageTray.add(source);
                source.addNotification(new MessageTray.Notification({source, title, body: 'A joined card', isTransient: false}));
                return source;
            });
            try {
                tray._panel.menu.open({animate: false});
                const cards = () => tray._liveGroups();
                await until(`${scheme} notification cards`, () => cards().length >= 3 && cards().every(card => card.mapped));
                await wait(700);
                const ends = () => cards().map(card => card.get_effects().find(({_shape: shape}) => shape)._shape.slice(4).join());
                const joined = () => cards().map((_card, i, {length}) => `${Number(i === 0)},${Number(i === length - 1)}`);
                check(`liquid glass: ${scheme} notification cards close the rim only at the stack's ends`,
                    `${ends()}` === `${joined()}` && cards().every(card => !card.get_theme_node().get_box_shadow() &&
                        card.get_theme_node().lookup_color('-andromeda-rim', false)[0]), ends());
                await shot(`liquid-notifications-${scheme}`, tray._panel.menu.box, 40);
                const [above, swiped, below] = cards();
                for (const [card, top, bottom] of [[above, 0, 1], [swiped, 1, 1], [below, 1, 0]]) {
                    tray._corners.beginSwipe(card);
                    tray._corners.setSwipe(card, top, bottom);
                }
                swiped.translation_x = 60;
                await wait(300);
                check(`liquid glass: ${scheme} a swiped notification has a rim of its own`, ends()[1] === '1,1', ends());
                await shot(`liquid-notification-swipe-${scheme}`, tray._panel.menu.box, 40);
                swiped.translation_x = 0;
                [above, swiped, below].forEach(card => tray._corners.endSwipe(card));
                check(`liquid glass: ${scheme} notification cards join again`, `${ends()}` === `${joined()}`, ends());
            } finally {
                tray._panel.menu.close({animate: false});
                sources.forEach(source => source.destroy());
            }
            await wait(500);
        }
        settings.set_int('liquid-glass-strength', 50);

        // Moving stripes stand in for a video: a lost capture would show here first.
        const {x, y, width, height} = Main.layoutManager.primaryMonitor;
        stripes = new Clutter.Actor({x, y, width: width * 2, height});
        for (let i = 0; i < 40; i++) {
            stripes.add_child(new St.Widget({x: i * 80, width: 40, height,
                style: `background-color: ${i % 2 ? '#e04040' : '#40a0e0'};`}));
        }
        global.window_group.add_child(stripes);
        menu.open({animate: false});
        await until('open over motion', glassy);
        const live = effect();
        const draw = live._draw;
        let frames = 0, missed = 0, slow = 0, last = 0;
        const captures = glassStats.captures;
        live._draw = function (context, source, geometry, state, direct) {
            if (direct) {
                frames++;
                if (!state?.valid)
                    missed++;
            }
            return draw.call(this, context, source, geometry, state, direct);
        };
        frameId = global.stage.connect('after-paint', () => {
            const now = GLib.get_monotonic_time();
            if (last && now - last > 33000)
                slow++;
            last = now;
            stripes.x = x - (stripes.x < x - 79 ? 0 : x - stripes.x + 3);
        });
        stripes.x -= 1;
        await wait(3000);
        global.stage.disconnect(frameId);
        frameId = 0;
        delete live._draw;
        check('liquid glass: every frame over a moving backdrop has fresh glass',
            frames > 30 && !missed && glassStats.captures - captures >= frames - 1, {frames, missed, slow, captures: glassStats.captures - captures});
        console.log(`liquid glass motion: ${JSON.stringify({frames, missed, slow})}`);
        await shot('liquid-motion', menu.box, 40);
        stripes.destroy();
        stripes = null;

        // Something small passes behind and is gone: the last paint has to cover the whole glass, or its bent and
        // blurred colors stay where only the small area was painted. After that nothing may paint again.
        patch = new St.Widget({x: x + width, y: y + 120, width: 100, height: 100, style: 'background-color: #e04040;'});
        global.window_group.add_child(patch);
        await wait(300);
        const renderer = live._renderer, {_settleNow: settleNow} = renderer;
        let settles = 0;
        renderer._settleNow = function () {
            settles++;
            settleNow.call(this);
        };
        const chainsIn = async ms => {
            // Not across a minute change, which repaints the clocks.
            const left = 60000 - Date.now() % 60000;
            if (left < ms + 1000)
                await wait(left + 1500);
            const before = {chains: glassStats.chains, settles};
            await wait(ms);
            return {chains: glassStats.chains - before.chains, settles: settles - before.settles};
        };
        for (let i = 0; i < 12; i++) {
            patch.x -= 60;
            await wait(20);
        }
        // Titles that don't fit scroll in the panel, most of all with Large Text. That is motion too, so stop them.
        iface.set_boolean('enable-animations', false);
        menu.close({animate: false});
        menu.open({animate: false});
        await until('open without animations', glassy);
        await wait(700);
        // Count what the patch alone starts: a small change, then nothing more.
        settles = 0;
        patch.x = x + width - 200;
        const {_capture: capture} = live;
        let repainted = false;
        live._capture = function (...args) {
            const before = glassStats.chains, state = capture.apply(this, args);
            repainted ||= settles === 1 && glassStats.chains > before;
            return state;
        };
        await wait(500);
        delete live._capture;
        check('liquid glass: something passing behind leaves nothing in the glass', settles === 1 && repainted, {settles, repainted});
        let idle = await chainsIn(3000);
        check('liquid glass: idle again after something passed behind', idle.chains === 0 && idle.settles === 0, idle);

        // Overlapping surfaces, one cut off by the screen's edge and one that a repaint never covers whole.
        const monitor = Main.layoutManager.primaryMonitor;
        const right = monitor.x + monitor.width;
        for (const [dx, dy, short] of [[700, 200, false], [560, 260, true], [500, 330, false], [90, 280, false]]) {
            const actor = new St.Widget({x: right - dx, y: monitor.y + dy, width: 301, height: 203,
                style: 'background-color: #303030; border-radius: 8px;'});
            Main.uiGroup.add_child(actor);
            const entry = renderer.add(actor, {sources: [{actor}]});
            extra.push({actor, entry, renderer});
            if (short) {
                entry.effect.redrawView = function (paintedView) {
                    const state = this._views.get(paintedView);
                    if (state?.valid) {
                        state.settling = true;
                        Main.uiGroup.queue_redraw_with_clip(new Mtk.Rectangle({x: right - dx, y: monitor.y + dy, width: 50, height: 50}));
                    }
                };
            }
        }
        await until('overlapping surfaces', () => extra.every(({entry}) => entry.effect._last?.valid));
        await wait(700);
        settles = 0;
        patch.set_position(right - 480, monitor.y + 300);
        await wait(700);
        idle = {started: settles, ...await chainsIn(3000)};
        check('liquid glass: overlapping surfaces settle once and stay idle',
            idle.started === 1 && idle.chains === 0 && idle.settles === 0, idle);
        while (extra.length)
            removeExtra(extra.pop());
        delete renderer._settleNow;
        iface.reset('enable-animations');

        // The delayed redraw must not outlive what it was for. Here it waits 5 s, so only a cancel clears it.
        const {view} = live._last;
        const dropped = async (name, act) => {
            renderer.settle(view);
            const armed = renderer._settleId !== 0;
            GLib.source_remove(renderer._settleId);
            renderer._settleId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5000, () => {
                renderer._settleId = 0;
                return GLib.SOURCE_REMOVE;
            });
            const cleared = await act();
            check(`liquid glass: ${name} drops the waiting redraw`, armed && cleared, {armed, cleared});
            renderer.cancelSettle();
        };
        menu.close({animate: false});
        await wait(500);
        await dropped('a monitor change', () => {
            Main.layoutManager.emit('monitors-changed');
            return renderer._settleId === 0;
        });
        await wait(1000);
        await dropped('locking', async () => {
            let cleared = false;
            const id = Main.sessionMode.connect('updated', () => {
                cleared ||= Main.sessionMode.isLocked && renderer._settleId === 0;
            });
            Main.screenShield.lock(false);
            await poll(() => cleared, 3000, 20);
            Main.sessionMode.disconnect(id);
            return cleared;
        });
        Main.screenShield.deactivate(false);
        await until('unlocked', () => !Main.sessionMode.isLocked);
        await wait(1000);
        await dropped('switching off', async () => {
            settings.set_boolean('liquid-glass-enabled', false);
            return poll(() => renderer._settleId === 0, 1000, 20);
        });
        await until('switch off', () => features.get('frosted-glass')._renderer.liquid === null &&
            !Main.uiGroup.has_style_class_name('andromeda-liquid'));
        await dropped('turning frosted glass off', async () => {
            settings.set_boolean('frosted-glass-enabled', false);
            return poll(() => renderer._settleId === 0, 2000, 20);
        });
    } finally {
        phonePanel?.destroy();
        if (Main.sessionMode.isLocked)
            Main.screenShield.deactivate(false);
        if (frameId)
            global.stage.disconnect(frameId);
        stripes?.destroy();
        patch?.destroy();
        extra.forEach(removeExtra);
        iface.reset('enable-animations');
        menu.close({animate: false});
        for (const [key, value] of saved) {
            if (value)
                settings.set_value(key, value);
            else
                settings.reset(key);
        }
        iface.reset('color-scheme');
        if (wallpaper) {
            background.reset('picture-uri');
            background.reset('picture-uri-dark');
        }
        await restoreScale?.();
    }
}

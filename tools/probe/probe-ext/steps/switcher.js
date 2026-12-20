import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    bouncerKeyboardDevice,
    checkQuietFocus,
    disableFeatures,
    featureReady,
    log,
    mode,
    paintFrame,
    poll,
    shot,
    wait,
    watchInputGate,
    windowMotionDone,
} from '../common.js';

async function quickSwitch(ext, check) {
    const settings = ext.stateObj._settings;
    let restoreFeatures;
    const savedAlwaysShow = settings.get_user_value('taskbar-always-show');
    const descriptor = Object.getOwnPropertyDescriptor(Main.wm, 'setCustomKeybindingHandler');
    const setHandler = Main.wm.setCustomKeybindingHandler;
    const installed = new Map();
    const bindings = ['switch-applications', 'switch-applications-backward',
        'switch-windows', 'switch-windows-backward'];
    const children = [];
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const keyboard = bouncerKeyboardDevice();
    let feature = null;
    const key = (symbol, down) => keyboard.notify_keyval(GLib.get_monotonic_time(), symbol,
        down ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
    const tap = symbol => { key(symbol, true); key(symbol, false); };
    const until = async (name, predicate) => {
        const passed = await poll(predicate, 6000, 10);
        check(`quick-switch: ${name}`, passed);
        if (!passed)
            throw new Error(`quick-switch: timed out: ${name}`);
    };
    const windowFor = child => global.display.list_all_windows().find(window =>
        window.get_pid() === Number(child.get_identifier()));
    const invoke = (name = 'switch-applications') => installed.get(name).handler(global.display,
        global.display.focus_window, null, {get_name: () => name,
            is_reversed: () => name.endsWith('-backward'), get_mask: () => Clutter.ModifierType.MOD1_MASK});
    const hold = async () => {
        key(Clutter.KEY_Alt_L, true);
        await until('Alt held', () => !!(global.get_pointer()[2] & Clutter.ModifierType.MOD1_MASK));
    };
    const closedDuringInvoke = 'quick-switch: popup closed during invoke';
    const open = async (name = 'switch-applications') => {
        await hold();
        let closedBy = null;
        const ownClose = Object.getOwnPropertyDescriptor(feature, 'close');
        const childClasses = actor => ['first-child', 'last-child']
            .filter(name => actor.has_style_pseudo_class(name)).join(' ');
        const owner = {};
        const watched = new Set();
        const changes = [];
        const watch = actor => {
            if (actor instanceof St.Widget) {
                let before = childClasses(actor);
                actor.connectObject('notify::pseudo-class', () => {
                    const after = childClasses(actor);
                    if (after !== before) {
                        changes.push({actor: actor.get_style_class_name() || actor.constructor.name, before, after});
                        before = after;
                    }
                }, 'destroy', () => watched.delete(actor), owner);
                watched.add(actor);
            }
            for (const child of actor.get_children())
                watch(child);
        };
        const stopWatching = () => {
            for (const actor of watched)
                actor.disconnectObject(owner);
            watched.clear();
        };
        let panel = null, styleIdle = 0, settledStyles = null;
        try {
            // Record who closes the popup early, for the failure log below.
            feature.close = function (...args) {
                if (this.isOpen)
                    closedBy ??= `${new Error().stack.split('\n').slice(1, 6).join(' <- ')} mods=${global.get_pointer()[2]}`;
                return Object.getPrototypeOf(this).close.apply(this, args);
            };
            invoke(name);
            check('quick-switch: waits 150ms before showing',
                feature.isOpen && feature._panel && !feature._panel.visible && !!feature._delayId);
            check('quick-switch: card row is absent during show delay', !feature._row && !feature._cards.length);
            if (!feature._panel)
                throw new Error(closedDuringInvoke);
            panel = feature._panel;
            const show = panel.show;
            panel.show = function () {
                // Sample the fully built subtree while it is still hidden.
                watch(this);
                show.call(this);
                styleIdle = GLib.idle_add(GLib.PRIORITY_LOW, () => {
                    styleIdle = 0;
                    if (feature._panel === this && this.mapped)
                        settledStyles = {watched: watched.size, panelClasses: childClasses(this), changes};
                    stopWatching();
                    return GLib.SOURCE_REMOVE;
                });
            };
            await until('popup shown and motion settled', () => panel === feature._panel && panel.visible &&
                !feature._timeline && !feature._delayId && !styleIdle);
        } catch (e) {
            log(`quick-switch: closed early by ${closedBy}`);
            log(`quick-switch: open state at failure ${JSON.stringify({open: feature.isOpen, root: !!feature._root,
                visible: feature._panel?.visible, timeline: !!feature._timeline, delay: feature._delayId,
                modal: Main.modalCount, mods: global.get_pointer()[2]})}`);
            throw e;
        } finally {
            if (styleIdle)
                GLib.source_remove(styleIdle);
            stopWatching();
            if (panel && feature._panel === panel)
                delete panel.show;
            if (ownClose)
                Object.defineProperty(feature, 'close', ownClose);
            else
                delete feature.close;
        }
        await paintFrame();
        checkQuietFocus(check, 'quick-switch: root', feature._root);
        await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_LOW, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        }));
        const last = Main.layoutManager.uiGroup.get_last_child();
        const rootHasLastChild = feature._root?.has_style_pseudo_class('last-child');
        check('quickSwitch: uiGroup stop keeps :last-child off the switcher',
            last?.name === 'andromeda-ui-group-stop' && rootHasLastChild === false,
            {lastChildName: last?.name, lastChildType: last?.constructor.name, rootHasLastChild});
        check('quickSwitch: the open switcher holds :first-child/:last-child only where it held them hidden',
            settledStyles && !settledStyles.panelClasses && !settledStyles.changes.length,
            settledStyles ?? 'Panel was not mapped at the low-priority idle');
    };
    const restore = (name, value) => value ? settings.set_value(name, value) : settings.reset(name);
    Main.wm.setCustomKeybindingHandler = function (name, modes, handler) {
        installed.set(name, {modes, handler});
        return setHandler.call(this, name, modes, handler);
    };
    try {
        check('quick-switch: isolated settings backend', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
        Main.overview.hide();
        ext.stateObj._features.get('app-drawer')?.close(false);
        ext.stateObj._features.get('taskbar')?.closeMenus();
        Main.panel.statusArea.quickSettings.menu.close();
        restoreFeatures = disableFeatures(ext, ['taskbar']);
        settings.set_boolean('taskbar-always-show', true);
        await restoreFeatures();
        restoreFeatures = null;
        feature = await featureReady(ext, 'quick-switch');
        await until('desktop ready', () => !Main.overview.visible && !Main.overview.animationInProgress && Main.modalCount === 0);
        check('quick-switch: all four handlers installed in user mode', Main.sessionMode.currentMode === 'user' &&
            bindings.every(name => installed.get(name)?.handler === feature._handler &&
                installed.get(name).modes === Shell.ActionMode.NORMAL));
        check('quick-switch: group bindings remain stock', !installed.has('switch-group') && !installed.has('switch-group-backward'));
        for (let i = 0; i < 2; i++) {
            const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
            const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
            if (display)
                launcher.setenv('WAYLAND_DISPLAY', display, true);
            launcher.setenv('GDK_BACKEND', 'wayland', true);
            launcher.unsetenv('DISPLAY');
            const child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`,
                `org.gnome.AndromedaQuickSwitch${i}`]);
            children.push(child);
            await until(`fixture ${i} mapped`, () => !!windowFor(child)?.get_compositor_private()?.mapped);
            await until(`fixture ${i} motion complete`, () => windowMotionDone(windowFor(child)));
            windowFor(child).activate(global.get_current_time());
            await until(`fixture ${i} focused`, () => global.display.focus_window === windowFor(child));
        }
        const expected = global.display.get_tab_list(Meta.TabList.NORMAL, global.workspace_manager.get_active_workspace());
        check('quick-switch: fixture windows lead MRU list', expected[0] === windowFor(children[1]) &&
            expected[1] === windowFor(children[0]));
        for (const always of [true, false]) {
            settings.set_boolean('taskbar-always-show', always);
            await until(`shelf rebuilt (always show ${always})`, () => !ext.stateObj._features.get('taskbar')._rebuildLater);
            await paintFrame();
            await open();
            if (mode === 'quick-switch' || mode === 'shots')
                await shot(`quick-switch-${always ? 'shown' : 'autohide'}`, feature._panel, 120);
            const monitor = Main.layoutManager.primaryMonitor;
            const [x, y] = feature._panel.get_transformed_position();
            const barTop = monitor.y + monitor.height - 56 * scale;
            check(`quick-switch: card count and MRU order (always show ${always})`,
                feature._cards.length === expected.length && feature._cards.every((card, i) => card.window === expected[i]));
            check('quick-switch: cards are 168x276 with live rounded clones', feature._cards.every(card =>
                card.button.width === 168 * scale && card.button.height === 276 * scale &&
                card.preview.get_child_at_index(0) instanceof Clutter.Clone &&
                !!card.preview.get_effect('andromeda-quick-switch-clip')));
            check(`quick-switch: centered 24px above shown shelf (always show ${always})`,
                Math.abs(x + feature._panel.width / 2 - monitor.x - monitor.width / 2) <= 1 &&
                Math.abs(y + feature._panel.height + 24 * scale - barTop) <= 1 &&
                x >= monitor.x + 16 * scale && x + feature._panel.width <= monitor.x + monitor.width - 16 * scale);
            check('quick-switch: initial keyboard focus uses 3px ring 5px outside card', feature._selectedIndex === 1 &&
                feature._cards[1].ring.has_style_pseudo_class('focus') &&
                feature._cards[1].ring.width === (168 + 16) * scale &&
                feature._cards[1].ring.get_theme_node().get_border_width(St.Side.TOP) === 3 * scale);
            tap(Clutter.KEY_Escape);
            await until('Escape cancels and releases grab', () => !feature._root && Main.modalCount === 0);
            key(Clutter.KEY_Alt_L, false);
            await until('Alt released after cancel', () => !(global.get_pointer()[2] & Clutter.ModifierType.MOD1_MASK));
            check('quick-switch: cancel preserves focus', global.display.focus_window === expected[0]);
        }
        await open('switch-windows');
        tap(Clutter.KEY_Left);
        await until('Left selects first window', () => feature._selectedIndex === 0);
        tap(Clutter.KEY_Tab);
        await until('Tab selects next window', () => feature._selectedIndex === 1);
        key(Clutter.KEY_Shift_L, true);
        tap(Clutter.KEY_Tab);
        key(Clutter.KEY_Shift_L, false);
        await until('Shift+Tab selects previous window', () => feature._selectedIndex === 0);
        tap(Clutter.KEY_Right);
        await until('Right selects next window', () => feature._selectedIndex === 1);
        const rootGate = watchInputGate(feature._root);
        const panelGate = watchInputGate(feature._panel);
        key(Clutter.KEY_Alt_L, false);
        await until('modifier release activates selected window', () => global.display.focus_window === expected[1] &&
            !feature._root && Main.modalCount === 0);
        check('quick-switch: closing gates input without changing :insensitive', rootGate.finish() && panelGate.finish(),
            {root: rootGate.state, panel: panelGate.state});

        await hold();
        invoke();
        const tapCards = feature._cards;
        let flashed = false;
        feature._panel.connect('notify::visible', panel => { flashed ||= panel.visible; });
        const previous = feature._windows[1];
        await wait(25);
        key(Clutter.KEY_Alt_L, false);
        await until('quick tap switches and removes delayed popup', () => !feature._root && global.display.focus_window === previous);
        await wait(200);
        check('quick-switch: quick tap never flashes popup', !flashed && !feature._delayId && !feature._modifierLater);
        check('quick-switch: quick tap never builds cards', !tapCards.length);
        const raceTarget = global.display.get_tab_list(Meta.TabList.NORMAL,
            global.workspace_manager.get_active_workspace())[1];
        const raceCards = feature._cards;
        invoke(); // Alt was released before the grab, as in a very fast tap.
        await until('modifier released before grab switches without popup', () => !feature._root &&
            global.display.focus_window === raceTarget);
        check('quick-switch: release before grab never builds cards', !raceCards.length);

        await open('switch-applications-backward');
        check('quick-switch: backward binding selects oldest window', feature._selectedIndex === feature._cards.length - 1);
        const retained = feature._handler;
        let destroyed = false;
        feature._root.connect('destroy', () => { destroyed = true; });
        restoreFeatures = disableFeatures(ext, ['taskbar']);
        check('quick-switch: setting off immediately destroys popup and releases all state',
            !ext.stateObj._features.has('quick-switch') && destroyed && !feature._root && !feature._grab &&
            !feature._timeline && !feature._delayId && !feature._modifierLater && Main.modalCount === 0);
        check('quick-switch: setting off restores all four stock handlers', bindings.every(name =>
            installed.get(name).handler === feature._stockHandler && installed.get(name).modes === Shell.ActionMode.NORMAL));
        const stock = feature._stockHandler;
        let fallback = false;
        try {
            feature._stockHandler = () => { fallback = true; };
            retained(global.display, null, null, {});
            check('quick-switch: retained disabled callback falls back to stock', fallback);
        } finally {
            feature._stockHandler = stock;
        }
        key(Clutter.KEY_Alt_L, false);
        await restoreFeatures();
        restoreFeatures = null;
        feature = await featureReady(ext, 'quick-switch');
        Main.sessionMode.pushMode('unlock-dialog');
        try {
            check('quick-switch: absent on lock screen with stock handlers restored',
                !ext.stateObj._features.has('quick-switch') && bindings.every(name =>
                    installed.get(name).handler === feature._stockHandler));
        } finally {
            Main.sessionMode.popMode('unlock-dialog');
            feature = await featureReady(ext, 'quick-switch');
        }
        check('quick-switch: unlock reinstalls custom handlers', bindings.every(name =>
            installed.get(name).handler === feature._handler));
    } catch (error) {
        // Skip dependent popup checks after an early close or timeout.
        if (GLib.getenv('PROBE_CONTINUE') !== '1' ||
            ![closedDuringInvoke, 'quick-switch: timed out: popup shown and motion settled'].includes(error.message))
            throw error;
    } finally {
        await restoreFeatures?.().catch(error => check('features come back after the step', false, [String(error)]));
        key(Clutter.KEY_Shift_L, false);
        key(Clutter.KEY_Alt_L, false);
        try {
            ext.stateObj._features.get('quick-switch')?.close(false);
        } catch (e) {
            logError(e, 'quick-switch: close after failure');
        }
        try {
            for (const child of children)
                child.force_exit();
            await until('fixture windows removed', () => children.every(child => !windowFor(child)));
        } finally {
            try {
                restore('taskbar-always-show', savedAlwaysShow);
                await featureReady(ext);
            } finally {
                if (descriptor)
                    Object.defineProperty(Main.wm, 'setCustomKeybindingHandler', descriptor);
                else
                    delete Main.wm.setCustomKeybindingHandler;
            }
        }
    }
}

export {quickSwitch};

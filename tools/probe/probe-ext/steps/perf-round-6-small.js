import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {tapKey} from '../interactionPerf.js';
import {
    DESKTOP_SWITCH_TIME,
    OVERVIEW_CLOSE_TIME,
    OVERVIEW_OPEN_TIME,
    bouncerKeyboardDevice,
    featureReady,
    log,
    motionPreferenceSettled,
    paintFrame,
    poll,
    probeScale,
    taskbarInputReady,
} from '../common.js';

async function perfRound6Overview(features, wrap, verify, finish) {
    const now = GLib.get_monotonic_time;
    const taskbar = features.get('taskbar');
    const bars = taskbar._bars.filter(bar => bar.mapped && !bar._hidden);
    const buttons = bars.flatMap(bar => [bar.launcher, bar.phone, bar.deskPill, bar._overflow, ...bar._allButtons()]);
    const expected = buttons.map(button => [button, button.reactive, button.can_focus]);
    const signal = GObject.signal_lookup('style-changed', St.Widget.$gtype);
    let barStyles = 0, stillOn = buttons.length;
    const gateHook = GObject.signal_add_emission_hook(signal, 0, (_hint, [actor]) => {
        if (bars.some(bar => bar !== actor && bar.contains(actor)))
            barStyles++;
        return true;
    });
    try {
        for (const bar of bars)
            bar._updateInput(false);
        stillOn = buttons.filter(button => button.reactive || button.can_focus).length;
    } finally {
        try {
            for (const bar of bars)
                bar._updateInput();
        } finally {
            GObject.signal_remove_emission_hook(signal, gateHook);
        }
    }
    log(`round6: B8 ${barStyles}`);
    verify('B8', bars.length > 0 && bars[0].launcher.reactive && !stillOn && barStyles <= 5 && expected.every(([button, reactive, focus]) =>
        button.reactive === reactive && button.can_focus === focus &&
        (!button.mapped || !button.has_style_pseudo_class('insensitive'))),
    {barStyles, bars: bars.length, stillOn});

    const battery = features.get('battery');
    const status = features.get('status-icons');
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const textKey = 'text-scaling-factor';
    const savedText = desktop.get_user_value(textKey);
    const restorers = [];
    const started = new Map();
    const watched = new Set();
    const owner = {};
    let phase = '', styleUs = 0, gapUs = 0, styleHook = 0, textChanged = false;
    const syncs = [
        {feature: battery, queue: '_queueSync', later: '_syncLaterId', sync: '_sync', overview: 0, largeText: 0},
        {feature: status, queue: '_queueGaps', later: '_gapLater', sync: '_syncGaps', overview: 0, largeText: 0},
    ];
    try {
        if (!battery._state) {
            // Keep the battery icon mapped in the headless session, as in batteryColor.
            restorers.push(wrap(battery, '_readState', () =>
                ({level: 55, attribution: null, profile: 'default', glyphs: []})));
            restorers.push(wrap(battery, '_trackPluggedIn', () => {}));
            battery._sync();
        }
        await paintFrame();
        await finish('A5 panel work settled', () => syncs.every(({feature, later}) => !feature[later]), 250);
        const actors = new Set([battery._icon, battery._toggleIcon, ...battery._indicatorMirrors,
            ...status._gapActors.keys()]);
        for (const actor of actors) {
            if (!(actor instanceof St.Widget))
                continue;
            watched.add(actor);
            actor.connectObject('style-changed', () => {
                const start = started.get(actor);
                if (start !== undefined) {
                    styleUs += now() - start;
                    started.delete(actor);
                }
            }, GObject.ConnectFlags.AFTER, 'destroy', () => {
                watched.delete(actor);
                started.delete(actor);
            }, owner);
        }
        styleHook = GObject.signal_add_emission_hook(signal, 0, (_hint, [actor]) => {
            if (phase === 'overview' && watched.has(actor))
                started.set(actor, now());
            return true;
        });
        for (const record of syncs) {
            const {feature, queue, later, sync} = record;
            restorers.push(wrap(feature, queue, function (original, ...args) {
                const pending = this[later];
                const value = original.apply(this, args);
                if (!pending && this[later])
                    record.fromStyle = phase === 'overview' && started.size > 0;
                return value;
            }));
            restorers.push(wrap(feature, sync, function (original, ...args) {
                if (phase === 'largeText')
                    record.largeText++;
                if (record.fromStyle && new Error().stack.split('\n')[2]?.startsWith(`${queue}/`)) {
                    record.fromStyle = false;
                    if (phase === 'overview')
                        record.overview++;
                }
                return original.apply(this, args);
            }));
        }
        phase = 'overview';
        Main.overview.show();
        await finish('A5 overview open', () => Main.overview.visible && !Main.overview.animationInProgress,
            OVERVIEW_OPEN_TIME);
        Main.overview.hide();
        await finish('A5 overview close', () => !Main.overview.visible && !Main.overview.animationInProgress,
            OVERVIEW_CLOSE_TIME);
        await paintFrame();
        await finish('A5 overview work settled', () => syncs.every(({feature, later}) => !feature[later]), 250);
        phase = '';
        const start = now();
        status._syncGaps();
        gapUs = now() - start;
        await paintFrame();
        await finish('A5 comparison work settled', () => syncs.every(({feature, later}) => !feature[later]), 250);

        phase = 'largeText';
        const textScale = desktop.get_double(textKey);
        textChanged = desktop.set_double(textKey, textScale <= 1.1 ? 1.25 : 1);
        await finish('A5 Large Text syncs battery and status gaps',
            () => textChanged && syncs.every(record => record.largeText > 0), 250);
    } finally {
        phase = '';
        if (styleHook)
            GObject.signal_remove_emission_hook(signal, styleHook);
        for (const actor of watched)
            actor.disconnectObject(owner);
        for (const restore of restorers.reverse())
            restore();
        try {
            if (Main.overview.visibleTarget)
                Main.overview.hide();
            await poll(() => !Main.overview.visible && !Main.overview.animationInProgress, 3000);
        } finally {
            if (textChanged) {
                if (savedText)
                    desktop.set_value(textKey, savedText);
                else
                    desktop.reset(textKey);
            }
            battery._sync();
            await paintFrame();
        }
    }
    const [batterySyncs, gapSyncs] = syncs.map(record => record.overview);
    log(`round6: A5 ${batterySyncs} ${gapSyncs} style_us=${styleUs} syncGaps_us=${gapUs}`);
    verify('A5 style-queued syncs', batterySyncs === 0 && gapSyncs === 0, {batterySyncs, gapSyncs});
}

// Opening a menu again restacks nothing, and every raise still ends in the same order.
async function perfRound6Raise(menu, menuOpen, menuClosed, verify, finish) {
    const {uiGroup} = Main.layoutManager;
    await finish('R1 first menu open', menuOpen, 300, () => menu.open());
    await finish('R1 first menu close', menuClosed, 300, () => menu.close());
    let restacks = 0;
    const id = uiGroup.connect('notify::last-child', () => restacks++);
    try {
        await finish('R1 second menu open', menuOpen, 300, () => menu.open());
    } finally {
        uiGroup.disconnect(id);
        menu.close({animate: false});
    }
    log(`round6: R1 ${restacks}`);
    verify('R1', restacks === 0, {restacks});

    const saved = uiGroup.get_children();
    const stop = saved.at(-1);
    const widgets = saved.filter(child => child instanceof St.Widget);
    const wrong = [];
    const plain = new Clutter.Actor({width: 0, height: 0});
    try {
        // Menus, OSDs, tooltips and the tote's surfaces are all children here.
        for (const child of widgets) {
            const expected = uiGroup.get_children().filter(other => other !== child && other !== stop);
            uiGroup.set_child_above_sibling(child, null);
            const order = uiGroup.get_children();
            if (![...expected, child, stop].every((other, i) => order[i] === other))
                wrong.push(child.name || child.style_class || `${child}`);
        }
        uiGroup.insert_child_at_index(plain, 0);
        uiGroup.set_child_above_sibling(plain, null);
        const plainOnTop = uiGroup.get_last_child() === plain;
        uiGroup.set_child_above_sibling(widgets[0], null);
        const [below, last] = uiGroup.get_children().slice(-2);
        verify('R1 stacking', stop.name === 'andromeda-ui-group-stop' && widgets.length > 3 && !wrong.length &&
            plainOnTop && below === widgets[0] && last === stop, {widgets: widgets.length, wrong, plainOnTop});
    } finally {
        plain.destroy();
        for (const child of saved)
            Clutter.Actor.prototype.set_child_above_sibling.call(uiGroup, child, null);
        verify('R1 order restored', uiGroup.get_children().every((child, i) => child === saved[i]));
    }
}

async function perfRound6Scrims(features, wrap, verify, finish) {
    const status = features.get('status-bar');
    const manager = global.workspace_manager;
    const active = manager.get_active_workspace();
    const focus = global.display.focus_window;
    const controller = Main.wm._workspaceAnimation;
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const countKey = 'num-workspaces';
    const savedCount = wm.get_user_value(countKey);
    const settled = () => !controller._switchData && !Main.wm._switchInProgress;
    const scrims = new Map();
    const restore = wrap(status, '_repaintScrim', function (original, scrim, state) {
        if (scrim !== state.scrim) {
            const [width, height] = scrim.get_surface_size();
            const scale = scrim.get_resource_scale();
            const physicalHeight = Math.ceil(height * scale);
            let record = scrims.get(scrim);
            if (!record) {
                record = {area: 0, budget: 0, monitorWidth: 0, width: null, destroyed: false};
                record.destroyId = scrim.connect('destroy', () => { record.destroyed = true; });
                scrims.set(scrim, record);
            }
            record.area += Math.ceil(width * scale) * physicalHeight;
            record.budget = Math.max(record.budget, 2 * physicalHeight);
            record.monitorWidth = Main.layoutManager.monitors[state.monitorIndex].width;
        }
        return original.call(this, scrim, state);
    });
    const paintId = global.stage.connect('after-paint', () => {
        for (const [scrim, record] of scrims) {
            if (!record.destroyed && record.width === null && scrim.has_allocation())
                [record.width] = scrim.get_transformed_size();
        }
    });
    let added = null;
    Main.wm.blockWorkspaceUpdates();
    try {
        const next = manager.n_workspaces > 1
            ? manager.get_workspace_by_index(active.index() ? active.index() - 1 : 1)
            : (added = manager.append_new_workspace(false, global.get_current_time()));
        next.activate(global.get_current_time());
        await finish('A6 desk switch', () => manager.get_active_workspace() === next && settled(), DESKTOP_SWITCH_TIME);
    } finally {
        global.stage.disconnect(paintId);
        restore();
        for (const [scrim, {destroyed, destroyId}] of scrims) {
            if (!destroyed)
                scrim.disconnect(destroyId);
        }
        try {
            if (manager.get_active_workspace() !== active) {
                if (focus)
                    active.activate_with_focus(focus, global.get_current_time());
                else
                    active.activate(global.get_current_time());
                await finish('A6 restored desk', () => manager.get_active_workspace() === active && settled(),
                    DESKTOP_SWITCH_TIME);
            }
        } finally {
            try {
                if (added) {
                    manager.remove_workspace(added, global.get_current_time());
                    // Mutter's workspace API can write the static count itself.
                    if (savedCount)
                        wm.set_value(countKey, savedCount);
                    else
                        wm.reset(countKey);
                }
            } finally {
                Main.wm.unblockWorkspaceUpdates();
            }
        }
    }
    const records = [...scrims.values()].map(({area, budget, monitorWidth, width}) =>
        ({area, budget, monitorWidth, width}));
    const area = records.reduce((sum, record) => sum + record.area, 0);
    log(`round6: A6 ${area}`);
    verify('A6 scrim area and width', records.length > 0 && records.every(record =>
        record.area <= record.budget && record.width !== null && Math.abs(record.width - record.monitorWidth) < 0.5),
    records);
}

async function perfRound6Small(ext, check) {
    await featureReady(ext);
    await taskbarInputReady(check, 'round6');
    const features = ext.stateObj._features;
    const qs = Main.panel.statusArea.quickSettings;
    const menu = qs.menu;
    const quickSettings = features.get('quick-settings');
    const {_details: details, _shadeReveal: shade, _edit: editor} = quickSettings;
    const results = [];
    const verify = (label, passed, detail) => results.push([`round6 ${label}`, passed, detail]);
    const now = GLib.get_monotonic_time;
    const finish = async (label, predicate, duration, action = null) => {
        const start = now();
        // Catches a frame that never comes; a cold first open on a busy machine takes up to 2 s.
        const budget = adjustAnimationTime(duration) + 3000;
        action?.();
        const elapsed = () => (now() - start) / 1000;
        const settled = await poll(predicate, Math.max(0, budget - elapsed()));
        const ms = Math.round(elapsed());
        const passed = settled && ms <= budget;
        log(`round6: flow ${label} ${ms} ms`);
        verify(label, passed, {ms, budget});
        return passed;
    };
    const wrap = (target, name, hook) => {
        const own = Object.getOwnPropertyDescriptor(target, name);
        const original = target[name];
        target[name] = function (...args) {
            return hook.call(this, original, ...args);
        };
        return () => {
            if (own)
                Object.defineProperty(target, name, own);
            else
                delete target[name];
        };
    };
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = requested !== 1
        ? await probeScale(check, requested, false, Number.isInteger(requested) ? 2 : null) : null;
    try {
        await featureReady(ext, 'app-drawer');
        const drawer = features.get('app-drawer');
        await features.get('dynamic-color')?.whenIdle();
        await motionPreferenceSettled(ext);
        await paintFrame();
        const client = qs._bluetooth?._client;
        if (client) {
            let signals = 0;
            const id = client.connect('devices-changed', () => signals++);
            try {
                for (let i = 0; i < 50; i++)
                    client.emit('devices-changed');
                const unchanged = signals;
                const device = {get_object_path: () => '/round6/probe', alias: 'Round 6',
                    connected: true, paired: false, trusted: false};
                // Connected-only enters the signature without adding a stock row or touching BlueZ.
                const restore = wrap(client._client, 'get_devices', function (original) {
                    const store = original.call(this);
                    return {
                        get_n_items: () => store.get_n_items() + 1,
                        get_item: i => i < store.get_n_items() ? store.get_item(i) : device,
                        *[Symbol.iterator]() { yield* store; yield device; },
                    };
                });
                try {
                    client.emit('devices-changed');
                    const changed = signals - unchanged;
                    client.emit('device-removed', device.get_object_path());
                    client.emit('devices-changed');
                    const removed = signals - unchanged - changed;
                    log(`round6: B2 ${unchanged}`);
                    verify('B2', unchanged <= 1 && changed === 1 && removed === 1,
                        {unchanged, changed, removed});
                } finally {
                    restore();
                    client.emit('devices-changed');
                }
            } finally {
                client.disconnect(id);
            }
        } else {
            log('round6: B2 SKIP no Bluetooth client');
        }

        const redrawSites = [
            ['lib/shadeReveal.js', '_prepare'],
            ['features/appDrawer.js', '_queueSearchLayout'],
            ['features/appDrawer.js', '_queueResultReveal'],
            ['features/appDrawer.js', '_waitForPaint'],
            ['features/qsDetails.js', '_transition'],
            ['features/qsDetails.js', '_releaseTransitionLayout'],
        ];
        const redraws = Object.fromEntries(redrawSites.map(([, method]) => [method, 0]));
        const restoreRedraw = wrap(global.stage, 'queue_redraw', function (original, ...args) {
            const caller = new Error().stack.split('\n')[2];
            for (const [file, method] of redrawSites) {
                if (caller?.startsWith(method) && caller.includes(`/${file}:`))
                    redraws[method]++;
            }
            return original.apply(this, args);
        });
        const drawerOpen = () => drawer.isOpen && !drawer.isAnimating && drawer._actor.mapped;
        const drawerClosed = () => !drawer.isOpen && !drawer.isAnimating && !drawer._actor.mapped;
        const menuOpen = () => menu.isOpen && menu.actor.mapped && !shade.running;
        const menuClosed = () => !menu.isOpen && !menu.actor.mapped && !shade.running;
        let metrics = 0;
        try {
            if (await finish('B4 Quick Settings open', menuOpen, 300, () => menu.open())) {
                const pages = [...details._pages.values()].filter(page =>
                    page.item.mapped && (!page.menu.isEmpty() || page.appsEmpty?.visible));
                const page = pages.find(page => page.item.constructor.name === 'NMWirelessToggle') ??
                    pages.find(page => page.item.constructor.name === 'BluetoothToggle') ??
                    pages.find(page => page.item.menuEnabled);
                verify('B4 details tile available', !!page);
                if (page) {
                    if (await finish('B4 details open',
                        () => page.menu.isOpen && page.menu.actor.mapped && !details.transitioning,
                        500, () => page.menu.open())) {
                        await finish('B4 details close',
                            () => !page.menu.isOpen && !page.menu.actor.mapped && !details.transitioning,
                            500, () => page.menu.close());
                    }
                }
            }
            await finish('B4 Quick Settings close', menuClosed, 300, () => menu.close());
            menu.close({animate: false});

            await finish('B3 first drawer open', drawerOpen, 300, () => drawer.open());
            await finish('B4 first drawer close', drawerClosed, 250, () => drawer.close());
            const restoreMetrics = wrap(Pango.Context.prototype, 'get_metrics', function (original, ...args) {
                metrics++;
                return original.apply(this, args);
            });
            try {
                await finish('B3 second drawer open', drawerOpen, 300, () => drawer.open());
            } finally {
                restoreMetrics();
            }
            if (drawerOpen()) {
                const keyboard = bouncerKeyboardDevice();
                for (const [i, letter] of [...'se'].entries()) {
                    const ready = () => drawer._entry.get_text() === 'se'.slice(0, i + 1) &&
                        drawer._renderedGeneration === drawer._generation && !drawer.isAnimating;
                    const key = Clutter.unicode_to_keysym(letter.codePointAt(0));
                    if (!await finish(`B4 drawer key ${i + 1}`, ready, 300, () => tapKey(keyboard, key)))
                        break;
                }
                // Provider replies normally request this only when a result holds focus.
                const button = drawer._resultButtons.find(actor => actor.mapped && actor.can_focus);
                verify('B4 search result available', !!button);
                if (button) {
                    button.grab_key_focus();
                    await finish('B4 result reveal', () => !drawer._resultRevealButton, 100,
                        () => drawer._queueResultReveal(button));
                }
            }
            await finish('B4 second drawer close', drawerClosed, 250, () => drawer.close());
        } finally {
            restoreRedraw();
            if (!drawerClosed())
                drawer.close(false);
            if (!menuClosed())
                menu.close({animate: false});
        }
        const fullRedraws = Object.values(redraws).reduce((sum, count) => sum + count, 0);
        log(`round6: B3 ${metrics}`);
        log(`round6: B4 ${fullRedraws} ${JSON.stringify(redraws)}`);
        verify('B3', metrics <= 5, {metrics});
        verify('B4 full-stage redraws', fullRedraws === 0, redraws);

        await perfRound6Raise(menu, menuOpen, menuClosed, verify, finish);

        const tile = [...editor._records.values()].find(record => record.subtitle?.patches.length &&
            record.subtitle.value === record.actor.subtitle)?.actor;
        let same = 0, changed = 0;
        verify('B6 observed subtitle available', !!tile);
        if (tile) {
            const saved = tile.subtitle;
            let queued = 0;
            const restore = wrap(editor, '_queueApply', function (original, ...args) {
                const pending = this._applyLater;
                original.apply(this, args);
                if (!pending && this._applyLater)
                    queued++;
            });
            const writeSubtitle = async value => {
                if (!await poll(() => !editor._applyLater, 1500))
                    throw new Error('round6 B6 editor did not settle');
                const before = queued;
                tile.subtitle = value;
                return queued - before;
            };
            try {
                for (let i = 0; i < 20; i++)
                    same += await writeSubtitle(saved);
                changed = await writeSubtitle(saved === 'Round 6' ? 'Round 6 changed' : 'Round 6');
            } finally {
                restore();
                tile.subtitle = saved;
            }
        }
        log(`round6: B6 ${same} changed=${changed}`);
        verify('B6', same === 0 && changed === 1, {same, changed});

        await perfRound6Overview(features, wrap, verify, finish);
        await perfRound6Scrims(features, wrap, verify, finish);
    } finally {
        await restoreScale?.();
    }
    // Keep collecting before-run measurements even when the first budget fails.
    for (const result of results)
        check(...result, false, {fatal: false});
    check('round6 budgets and flows', results.every(([, passed]) => passed));
}

export {perfRound6Small};

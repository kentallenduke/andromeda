import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {featureReady, motionPreferenceSettled, paintFrame, poll, probeScale, wait} from '../common.js';

async function qsIconMotion(ext, check) {
    const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
    const layoutMode = Number.isInteger(requestedScale) && requestedScale > 1 ? 2 : null;
    const theme = St.ThemeContext.get_for_stage(global.stage);
    const settings = ext.stateObj.getSettings();
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const a11y = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const savedAnimations = desktop.get_value('enable-animations');
    const savedLayout = settings.get_string('qs-tiles');
    const panel = Main.panel.statusArea.quickSettings;
    const qs = panel.menu;
    const motion = await featureReady(ext, 'qs-icon-motion');
    const tiles = [
        ['bluetooth', panel._bluetooth?.quickSettingsItems[0]],
        ['dnd', panel._doNotDisturb.quickSettingsItems[0]],
        ['dark-mode', panel._darkMode.quickSettingsItems[0]],
        ['wifi', panel._network?._wirelessToggle],
    ].filter(([, tile]) => tile);
    const saved = tiles.map(([, tile]) => ({tile, checked: tile.checked, visible: tile.visible}));
    const wifi = tiles.find(([id]) => id === 'wifi')?.[1];
    let savedWifiStock;
    const client = panel._bluetooth?.quickSettingsItems[0]._client;
    const active = client && Object.getOwnPropertyDescriptor(client, 'active');
    await motionPreferenceSettled(ext);
    const savedMotion = a11y.get_user_value('reduced-motion');
    const toggle = tile => {
        tile.checked = !tile.checked;
        if (tile._client === client && client) {
            // Exercise the powered-state hook with or without an adapter in the nested shell.
            Object.defineProperty(client, 'active', {configurable: true, value: tile.checked});
            client.emit('devices-changed');
        }
    };

    let restoreScale;
    try {
        restoreScale = await probeScale(check, requestedScale, false, layoutMode);
        const monitorScale = () => global.display.get_monitor_scale(Main.layoutManager.primaryIndex);
        check('qs icon motion: requested monitor scale is active', await poll(() =>
            Math.abs(monitorScale() - requestedScale) < 0.01, 3000), {requestedScale, actual: monitorScale()});
        const expectedScale = layoutMode ? requestedScale : 1;
        check('qs icon motion: requested UI scale is active', await poll(() => theme.scale_factor === expectedScale, 3000));
        await motionPreferenceSettled(ext);
        desktop.set_boolean('enable-animations', true);
        a11y.set_string('reduced-motion', 'no-preference');
        const nightLight = ext.stateObj._features.get('quick-settings')._nightLight;
        if (nightLight) {
            check('qs icon motion: Night Light side icon keeps its binding inside the overlay',
                await poll(() => motion._records.get(nightLight.toggle)?.views.get(nightLight.icon)?.wrapper ===
                    nightLight.button.child && nightLight.icon.gicon?.equal(nightLight.toggle.gicon), 1500, 20));
        }
        settings.set_string('qs-tiles', JSON.stringify({
            order: tiles.map(([id]) => ({id, size: id === 'dnd' ? 'small' : 'wide'})),
            known: tiles.map(([id]) => id),
        }));
        for (const {tile} of saved)
            tile.show();
        qs.open({animate: false});
        await paintFrame();
        for (const [id, tile] of tiles) {
            check(`qs icon motion: ${id} mapped`, await poll(() => tile.mapped, 1500, 20));
            const record = motion._records.get(tile);
            const view = [...record.views.values()][0];
            if (client && id === 'bluetooth') {
                Object.defineProperty(client, 'active', {configurable: true, value: tile.checked});
                client.emit('devices-changed');
                await wait(30);
            }
            if (tile === wifi) {
                savedWifiStock = record.stock;
                // Exercise two owned Wi-Fi glyphs even if the nested Shell is on a hotspot.
                tile.icon_name = tile.checked ? 'network-wireless-signal-good-symbolic' :
                    'network-wireless-disabled-symbolic';
                check('qs icon motion: Wi-Fi source is owned', await poll(() => record.variant !== null, 1000, 10));
            }
            const before = record.state;
            toggle(tile);
            if (tile === wifi) {
                tile.icon_name = tile.checked ? 'network-wireless-signal-weak-symbolic' :
                    'network-wireless-disabled-symbolic';
            }
            check(`qs icon motion: ${id} changes state`, await poll(() => record.state !== before, 1000, 10));
            check(`qs icon motion: ${id} presents correct view`, view?.timeline &&
                view.icon.get_parent() === view.wrapper && view.icon.get_children().every(child => child.opacity === 0));
            const name = record.definition.icon(record.state, record.variant);
            check(`qs icon motion: ${id} requests the owned rest icon`, view?.icon.gicon instanceof Gio.FileIcon &&
                view.icon.gicon.get_file().get_basename() === `${name}.svg`);
            const iconSize = view?.icon.icon_size;
            const expectedSize = iconSize > 0 ? iconSize * theme.scale_factor
                : view?.icon.get_theme_node().get_length('icon-size');
            check(`qs icon motion: ${id} draws at the scaled icon size`,
                view?.frame?.size === Math.round(expectedSize) && (id !== 'dnd' || iconSize > 0),
                {drawn: view?.frame?.size, iconSize, expectedSize, scale: theme.scale_factor});
            check(`qs icon motion: ${id} restores the glyph`, await poll(() => view && !view.timeline &&
                view.icon.get_children().some(child => child.opacity > 0), 2500, 10));
        }
        qs.close({animate: false});
        check('qs icon motion: menu unmapped', await poll(() => !qs._boxPointer.mapped, 1500, 20));
        const dnd = tiles.find(([id]) => id === 'dnd')[1];
        const record = motion._records.get(dnd);
        const before = record.state;
        toggle(dnd);
        check('qs icon motion: closed tile updates without motion', await poll(() => record.state !== before &&
            [...record.views.values()].every(view => !view.timeline), 1000, 10));
    } finally {
        try {
            qs.close({animate: false});
            if (client) {
                if (active)
                    Object.defineProperty(client, 'active', active);
                else
                    delete client.active;
                client.emit('devices-changed');
            }
            for (const {tile, checked, visible} of saved)
                Object.assign(tile, {checked, visible});
            if (savedWifiStock?.gicon)
                wifi.gicon = savedWifiStock.gicon;
            else if (savedWifiStock?.name)
                wifi.icon_name = savedWifiStock.name;
            settings.set_string('qs-tiles', savedLayout);
            desktop.set_value('enable-animations', savedAnimations);
            if (savedMotion)
                a11y.set_value('reduced-motion', savedMotion);
            else
                a11y.reset('reduced-motion');
            await wait(150);
        } finally {
            await restoreScale?.();
        }
    }
}
// Spec 90 Rev 5: a tile toggled on the lock screen (the user session locks first) or the login screen plays.
async function qsIconMotionLockLogin(ext, check) {
    const greeter = Main.sessionMode.currentMode === 'gdm';
    const label = greeter ? 'qs icon motion (login)' : 'qs icon motion (locked)';
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const a11y = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const savedAnimations = desktop.get_value('enable-animations');
    const panel = Main.panel.statusArea.quickSettings;
    const qs = panel.menu;
    const shield = Main.screenShield;
    const before = greeter ? null : await featureReady(ext, 'qs-icon-motion');
    await motionPreferenceSettled(ext);
    const savedMotion = a11y.get_user_value('reduced-motion');
    let saved = null;
    try {
        desktop.set_boolean('enable-animations', true);
        a11y.set_string('reduced-motion', 'no-preference');
        if (!greeter) {
            shield.lock(false);
            // Open on the shown curtain, as a person would; keep it from blanking mid-step.
            check(`${label}: locked`, await poll(() => shield.locked &&
                Main.sessionMode.currentMode === 'unlock-dialog' &&
                shield._lockScreenState === MessageTray.State.SHOWN, 5000, 20));
            ext.stateObj._features.get('lock-screen')?._lockBlank?.cancel();
            shield._longLightbox.lightOff();
            shield._shortLightbox.lightOff();
            // Locking drops Quick Settings edit at the next redraw, and that closes the menu. An unanimated lock in
            // the headless Shell paints nothing until the menu opens, so let that frame pass first.
            const quickSettings = ext.stateObj._features.get('quick-settings');
            check(`${label}: edit left on locking`, await poll(() => {
                global.stage.queue_redraw();
                return !quickSettings._edit;
            }, 2000, 20));
        }
        const motion = await featureReady(ext, 'qs-icon-motion');
        if (!greeter)
            check(`${label}: the user-session instance stays on`, motion === before);
        const opened = qs.open({animate: false});
        await paintFrame();
        check(`${label}: menu opens`, await poll(() => qs.isOpen && qs._boxPointer.mapped, 1500, 20), {
            opened, open: qs.isOpen, boxMapped: qs._boxPointer.mapped, sourceMapped: panel.mapped,
            panelMapped: Main.panel.mapped, lockState: shield._lockScreenState, modal: Main.modalCount});
        const records = () => [...motion._records.values()].filter(record => record.tile.mapped &&
            ['dark-mode', 'dnd', 'night-light', 'keep-display-on', 'focus'].includes(record.id));
        check(`${label}: a two-state tile is watched`, await poll(() => records().length > 0, 1500, 20), {
            open: qs.isOpen, boxMapped: qs._boxPointer.mapped, boxOpacity: qs._boxPointer.get_paint_opacity(),
            tiles: [...motion._records.values()].map(({id, tile}) => [id, tile.visible, tile.mapped,
                tile.get_parent()?.constructor.name])});
        const record = records()[0];
        if (!record)
            return;
        const {tile, id} = record;
        const view = [...record.views.values()][0];
        saved = {tile, checked: tile.checked};
        const from = record.state;
        tile.checked = !tile.checked;
        check(`${label}: ${id} changes state`, await poll(() => record.state !== from, 1000, 10));
        check(`${label}: ${id} plays`, !!view?.timeline && view.icon.get_parent() === view.wrapper,
            {timeline: !!view?.timeline, mode: Main.sessionMode.currentMode});
        check(`${label}: ${id} restores the glyph`, await poll(() => view && !view.timeline &&
            view.icon.get_children().some(child => child.opacity > 0), 2500, 10));
    } finally {
        if (saved)
            saved.tile.checked = saved.checked;
        qs.close({animate: false});
        desktop.set_value('enable-animations', savedAnimations);
        if (savedMotion)
            a11y.set_value('reduced-motion', savedMotion);
        else
            a11y.reset('reduced-motion');
        if (shield.locked) {
            shield.deactivate(false);
            await poll(() => Main.sessionMode.currentMode === 'user', 5000, 20);
        }
        await wait(150);
    }
    if (!greeter)
        check(`${label}: the same instance survives the unlock`, ext.stateObj._features.get('qs-icon-motion') === before);
}

export {qsIconMotion, qsIconMotionLockLogin};

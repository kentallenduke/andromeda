import Atk from 'gi://Atk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {featureReady, mode, paintFrame, poll, shot, wait} from '../common.js';

// PROBE_MODE=keep-display-on (or PROBE_STEPS=keepDisplayOn) checks a temporary
// session-manager stand-in when the private probe bus has none, including lock and
// teardown. Starting gnome-session would reach the user's real systemd user manager.
async function keepDisplayOn(ext, check) {
    if (Main.sessionMode.currentMode !== 'user')
        return;
    const feature = await featureReady(ext, 'keep-display-on');
    await featureReady(ext, 'quick-settings');
    const settings = ext.stateObj.getSettings();
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const savedDuration = settings.get_value('keep-display-on-duration');
    const savedClock = iface.get_value('clock-format');
    const savedLayout = settings.get_value('qs-tiles');
    const qs = Main.panel.statusArea.quickSettings.menu;
    const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
    const inhibited = () => new Promise((resolve, reject) => {
        Gio.DBus.session.call('org.gnome.SessionManager', '/org/gnome/SessionManager',
            'org.gnome.SessionManager', 'IsInhibited', new GLib.Variant('(u)', [8]),
            new GLib.VariantType('(b)'), Gio.DBusCallFlags.NONE, -1, null, (bus, result) => {
                try {
                    resolve(bus.call_finish(result).deep_unpack()[0]);
                } catch (error) {
                    reject(error);
                }
            });
    });
    const expectInhibited = async (label, expected) => {
        const deadline = GLib.get_monotonic_time() + 3 * GLib.USEC_PER_SEC;
        let actual;
        do {
            actual = await inhibited();
            if (actual === expected)
                break;
            await wait(20);
        } while (GLib.get_monotonic_time() < deadline);
        check(`keep-display-on: ${label}`, actual === expected, {expected, actual});
    };
    const ready = async () => {
        check('keep-display-on: tile ready', await poll(() => !!feature._tile, 3000));
        await wait(200); // QS discovery and detail-page setup cross an idle.
        return feature._tile;
    };
    const screenshot = async name => {
        if (mode === 'shots' || mode === 'keep-display-on') {
            await paintFrame();
            await wait(450);
            await shot(`keep-display-on-${name}`, qs._boxPointer);
            if (name === 'on')
                await shot('keep-display-on-status', Main.panel);
        }
    };
    let exported = null;
    let ownerId = 0;
    try {
        const hasOwner = await new Promise((resolve, reject) => {
            Gio.DBus.session.call('org.freedesktop.DBus', '/org/freedesktop/DBus',
                'org.freedesktop.DBus', 'NameHasOwner',
                new GLib.Variant('(s)', ['org.gnome.SessionManager']), new GLib.VariantType('(b)'),
                Gio.DBusCallFlags.NONE, -1, null, (bus, result) => {
                    try {
                        resolve(bus.call_finish(result).deep_unpack()[0]);
                    } catch (error) {
                        reject(error);
                    }
                });
        });
        if (!hasOwner) {
            const inhibitors = new Map();
            let nextCookie = 1;
            exported = Gio.DBusExportedObject.wrapJSObject(`<node>
                <interface name="org.gnome.SessionManager">
                    <method name="Inhibit">
                        <arg name="app_id" type="s" direction="in"/>
                        <arg name="toplevel_xid" type="u" direction="in"/>
                        <arg name="reason" type="s" direction="in"/>
                        <arg name="flags" type="u" direction="in"/>
                        <arg name="cookie" type="u" direction="out"/>
                    </method>
                    <method name="Uninhibit"><arg name="cookie" type="u" direction="in"/></method>
                    <method name="IsInhibited">
                        <arg name="flags" type="u" direction="in"/>
                        <arg name="inhibited" type="b" direction="out"/>
                    </method>
                </interface></node>`, {
                Inhibit(_appId, _toplevelXid, _reason, flags) {
                    const cookie = nextCookie++;
                    inhibitors.set(cookie, flags);
                    return cookie;
                },
                Uninhibit(cookie) {
                    inhibitors.delete(cookie);
                },
                IsInhibited(flags) {
                    return [...inhibitors.values()].some(held => (held & flags) !== 0);
                },
            });
            exported.export(Gio.DBus.session, '/org/gnome/SessionManager');
            await new Promise((resolve, reject) => {
                ownerId = Gio.bus_own_name_on_connection(Gio.DBus.session, 'org.gnome.SessionManager',
                    Gio.BusNameOwnerFlags.DO_NOT_QUEUE, () => resolve(),
                    () => reject(new Error('Could not own the probe session-manager name')));
            });
        }
        Main.overview.hide();
        await poll(() => !Main.overview.visible && !Main.overview.animationInProgress, 5000);
        let tile = await ready();
        settings.set_int('keep-display-on-duration', 0);
        check('keep-display-on: starts off with no subtitle or status icon',
            !feature._session.active && !tile.checked && !tile.subtitle && !feature._icon.visible);
        await expectInhibited('starts without an idle inhibitor', false);
        check('keep-display-on: tile registered in the grid',
            tile.constructor.name === 'KeepDisplayOnToggle' && qs._grid.get_children().includes(tile));
        qs.open();
        await screenshot('off');
        tile.emit('clicked', 1);
        await expectInhibited('toggle on inhibits idle', true);
        check('keep-display-on: untimed subtitle and status icon',
            tile.checked && tile.subtitle === 'On' && feature._icon.visible && feature._indicator.visible);
        await screenshot('on');
        tile.emit('clicked', 1);
        await expectInhibited('toggle off releases idle', false);
        check('keep-display-on: off clears subtitle and status icon', !tile.subtitle && !feature._indicator.visible);

        const rows = feature._rows;
        check('keep-display-on: duration radio choices', rows.map(([minutes, row]) =>
            `${minutes}:${row.label.text}`).join('|') ===
            '0:Until you turn it off|30:For 30 minutes|60:For 1 hour|120:For 2 hours' &&
            rows.every(([, row]) => row.accessible_role === Atk.Role.RADIO_MENU_ITEM));
        rows.find(([minutes]) => minutes === 30)[1].emit('activate', null);
        await expectInhibited('duration choice turns on', true);
        const session = feature._session;
        const endTime = session.endTime;
        check('keep-display-on: 30 minutes stored with a wall-clock deadline',
            settings.get_int('keep-display-on-duration') === 30 &&
            Math.abs(endTime - GLib.get_real_time() / GLib.USEC_PER_SEC - 1800) < 3 &&
            session._timer !== 0 && rows.find(([minutes]) => minutes === 30)[1]._ornament === PopupMenu.Ornament.DOT);
        for (const format of ['12h', '24h']) {
            iface.set_string('clock-format', format);
            const time = GLib.DateTime.new_from_unix_local(Math.floor(endTime));
            const expected = `Until ${time.format(format === '12h' ? '%-I:%M %p' : '%H:%M')}`;
            check(`keep-display-on: ${format} timer subtitle`, await poll(() => tile.subtitle === expected));
        }
        qs.open();
        await screenshot('timer');
        tile.menu.open();
        check('keep-display-on: Andromeda details page', await poll(() =>
            ext.stateObj._features.get('quick-settings')._details._active?.item === tile, 3000));
        check('keep-display-on: details title and explanation', walk(tile.menu.box).some(actor =>
            actor instanceof St.Label && actor.text === 'Keep display on' && actor.has_style_class_name('chromeos-details-title')) &&
            walk(tile.menu.box).some(actor => actor instanceof St.Label &&
                actor.text === "Your screen won't dim, lock or sleep while this is on" &&
                actor.has_style_class_name('chromeos-details-subtitle')));
        await screenshot('details');
        qs.close({animate: false});
        await wait(200);

        // Removing a tile is a layout choice, independent of its active session.
        const editor = ext.stateObj._features.get('quick-settings')._edit;
        check('keep-display-on: stable edit catalog id', editor._records.get(tile)?.id === 'keep-display-on');
        editor.remove('keep-display-on');
        check('keep-display-on: can be removed from QS', !tile.visible);
        await expectInhibited('removing the tile keeps the session on', true);
        editor.add('keep-display-on');
        await wait(200);
        editor._flush();
        settings.set_value('qs-tiles', savedLayout);
        await wait(200);

        Main.screenShield.lock(false);
        check('keep-display-on: lock entered', await poll(() => Main.screenShield.locked &&
            Main.sessionMode.currentMode === 'unlock-dialog', 5000));
        await expectInhibited('lock releases idle', false);
        check('keep-display-on: user tile removed while locked', await poll(() => !feature._tile));
        check('keep-display-on: lock retains active session and deadline',
            feature._session === session && session.active && session.endTime === endTime);
        Main.screenShield.deactivate(false);
        check('keep-display-on: unlock entered', await poll(() => !Main.screenShield.locked &&
            Main.sessionMode.currentMode === 'user', 5000));
        await expectInhibited('unlock retakes idle', true);
        tile = await ready();
        check('keep-display-on: unlock retains deadline', tile.checked && session.endTime === endTime);
        tile.emit('clicked', 1);
        await expectInhibited('off after unlock releases idle', false);
        tile.emit('clicked', 1);
        await expectInhibited('on uses last duration', true);
        check('keep-display-on: toggle reuses 30 minutes', session.endTime > endTime &&
            session.endTime - GLib.get_real_time() / GLib.USEC_PER_SEC > 1795 && tile.subtitle.startsWith('Until '));
        feature.disable();
        await expectInhibited('disable leaves no idle inhibitor', false);
        check('keep-display-on: disable removes timer, tile and indicator',
            !session._timer && !feature._tile && !feature._indicator && !feature._sessionSource);
        feature.enable();
        await ready();
        check('keep-display-on: re-enable starts off but remembers the duration',
            !feature._session.active && !feature._tile.checked && !feature._tile.subtitle &&
            settings.get_int('keep-display-on-duration') === 30);
        await expectInhibited('re-enable stays uninhibited', false);
    } finally {
        try {
            qs.close({animate: false});
            if (Main.sessionMode.currentMode === 'unlock-dialog') {
                Main.screenShield.deactivate(false);
                await poll(() => Main.sessionMode.currentMode === 'user' && !Main.screenShield.locked, 5000);
            }
            if (!feature._enabled)
                feature.enable();
            feature._session.stop();
            settings.set_value('keep-display-on-duration', savedDuration);
            iface.set_value('clock-format', savedClock);
            settings.set_value('qs-tiles', savedLayout);
            await wait(250);
        } finally {
            if (ownerId)
                Gio.bus_unown_name(ownerId);
            exported?.unexport();
        }
    }
}

export {keepDisplayOn};

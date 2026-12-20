import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {CANNOT_ASK, chooseCaller} from '../../lib/agentAccess.js';
import {AGENTS_INTERFACE, AGENTS_PATH} from '../../lib/agentSessions.js';
import {callerProcesses} from '../../lib/callerProcess.js';
import {io} from '../../lib/desktopStore.js';
import {isLightShell} from '../../lib/shellStyle.js';

const CONTROL = 'MetaRemoteDesktopSessionHandle';
const CAST = 'MetaScreenCastSessionHandle';
const SHORTCUT = 'agent-control-stop-shortcut';
const REMOTE = 'org.gnome.Mutter.RemoteDesktop';
const SCREEN = 'org.gnome.Mutter.ScreenCast';

const FakeHandle = GObject.registerClass({Signals: {stopped: {}}},
class FakeHandle extends GObject.Object {
    get is_recording() {
        return false;
    }

    stop() {
        if (this.fail)
            throw new Error('probe stop failure');
        if (!this.stopped) {
            this.stopped = true;
            this.emit('stopped');
        }
    }
});

function call(bus, service, path, iface, method, args = null, reply = '()') {
    return io(bus, 'call', 'call_finish', service, path, iface, method, args,
        new GLib.VariantType(reply), Gio.DBusCallFlags.NO_AUTO_START, 3000, null);
}

async function realControl(bus, withCast) {
    const [path] = (await call(bus, REMOTE, '/org/gnome/Mutter/RemoteDesktop', REMOTE, 'CreateSession', null, '(o)')).deepUnpack();
    if (withCast) {
        const props = await call(bus, REMOTE, path, 'org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', [`${REMOTE}.Session`, 'SessionId']), '(v)');
        const [cast] = (await call(bus, SCREEN, '/org/gnome/Mutter/ScreenCast', SCREEN, 'CreateSession',
            new GLib.Variant('(a{sv})', [{'remote-desktop-session-id': props.get_child_value(0).get_variant()}]), '(o)')).deepUnpack();
        await call(bus, SCREEN, cast, `${SCREEN}.Session`, 'RecordVirtual', new GLib.Variant('(a{sv})', [{}]), '(o)');
    }
    await call(bus, REMOTE, path, `${REMOTE}.Session`, 'Start');
}

function descendants(actor) {
    return [actor, ...actor.get_children().flatMap(descendants)];
}

function labels(actor) {
    return descendants(actor).filter(child => child instanceof St.Label).map(label => label.text);
}

function hasPipeWire() {
    const runtime = GLib.getenv('XDG_RUNTIME_DIR');
    if (!runtime)
        return false;
    try {
        const socket = Gio.File.new_for_path(`${runtime}/pipewire-0`);
        const mode = socket.query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null).get_attribute_uint32('unix::mode');
        return (mode & 0o170000) === 0o140000;
    } catch (error) {
        if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            throw error;
        return false;
    }
}

function overlaps(a, b) {
    const [ax, ay] = a.get_transformed_position(), [aw, ah] = a.get_transformed_size();
    const [bx, by] = b.get_transformed_position(), [bw, bh] = b.get_transformed_size();
    return aw > 0 && ah > 0 && bw > 0 && bh > 0 && ax < bx + bw && bx < ax + aw && ay < by + bh && by < ay + ah;
}

const hex = ({red, green, blue}) => [red, green, blue].map(part => part.toString(16).padStart(2, '0')).join('');

export async function agentControlProbe(ext, check, {paintFrame, poll, shot, spawnTaskbarWindow, shots}) {
    const address = GLib.getenv('DBUS_SESSION_BUS_ADDRESS');
    if (!GLib.getenv('PROBE_OUT') || GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile' || !address)
        throw new Error('agentControl requires the isolated probe bus and settings backend');

    const runtime = ext.stateObj;
    const settings = runtime._settings;
    const control = await runtime.featureReady('agent-control');
    const originalOptions = runtime.probeOptions;
    const wasEnabled = !!control._controller;
    runtime.probeOptions = {...originalOptions, agentControlHeadless: false};
    if (!wasEnabled)
        control.enable();
    const originalIdentify = control._identify;
    const fakeOwners = new Map();
    control._identify = session => {
        if (fakeOwners.has(session.handle)) {
            const owner = fakeOwners.get(session.handle);
            if (owner) {
                session.resolved = [{keys: [`fake/${fakeOwners.size}`], ...owner}];
                control._applyOwners();
            }
        } else {
            originalIdentify.call(control, session);
        }
    };
    const stock = Main.panel.statusArea.screenSharing;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const saved = [[settings, SHORTCUT], [settings, 'bar-size'], [desktop, 'text-scaling-factor'], [desktop, 'color-scheme'],
        ...['addon-agents', 'agents-access', 'agents-chip', 'agents-grants', 'pressed-pill-enabled'].map(field => [settings, field])]
        .map(([store, key]) => [store, key, store.get_user_value(key)]);
    const seat = global.stage.context.get_backend().get_default_seat();
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const panel = Main.panel;
    const direction = panel.get_text_direction();
    const until = async (name, predicate, ms = 4000) => {
        const passed = await poll(predicate, ms, 20);
        check(`agent control: ${name}`, passed);
        if (!passed)
            throw new Error(`agent control: ${name}`);
    };
    const key = (sym, state) => keyboard.notify_keyval(GLib.get_monotonic_time(), sym, state);
    // Six key events in the same instant sometimes lose the chord on a loaded runner; press like a person.
    const shortcut = async (sym = Clutter.KEY_Escape) => {
        const chord = [Clutter.KEY_Super_L, Clutter.KEY_Control_L, sym];
        for (const [keys, state] of [[chord, Clutter.KeyState.PRESSED], [[...chord].reverse(), Clutter.KeyState.RELEASED]]) {
            for (const name of keys) {
                key(name, state);
                await new Promise(resolve => GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 30, resolve));
            }
        }
    };
    const press = async (actor, top = false) => {
        const [x, y] = actor.get_transformed_position();
        const [width, height] = actor.get_transformed_size();
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.floor(x + width / 2),
            Math.ceil(y + (top ? 1 : height / 2)));
        await paintFrame();
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    };
    // The upper edge of the bar is outside the painted Stop button.
    const pressStop = async () => {
        // A new pill fades in and takes its place in the next layout.
        await until('the pill is placed before pressing Stop', () => control._pillStop.mapped &&
            control._content.opacity === 255 && !control._content.get_transition('opacity'));
        await paintFrame();
        await press(control._pillStop, true);
    };
    const emptyCard = () => {
        const menu = control._panel.menu;
        panel.menuManager._changeMenu(menu);
        return !control._cardBody.visible && menu.isEmpty() && !menu.isOpen;
    };
    const settle = async () => {
        await new Promise(resolve => GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 600, resolve));
        await paintFrame();
    };
    const lightStacked = () => {
        const children = Main.uiGroup.get_children();
        const panelIndex = children.indexOf(Main.layoutManager.panelBox);
        return [...control._lights.values()].every(({strips, frame}) =>
            children.indexOf(strips) >= 0 && children.indexOf(strips) < panelIndex && children.indexOf(frame) > panelIndex);
    };
    const checkFullscreenStack = async () => {
        await settle();
        const monitor = Main.layoutManager.primaryMonitor;
        const children = Main.uiGroup.get_children();
        const float = control._floats.get(monitor);
        const {strips, frame} = control._lights.get(monitor);
        const windowIndex = children.indexOf(global.window_group);
        check('agent control: fullscreen light and float paint above the window group',
            windowIndex >= 0 && lightStacked() && [strips, frame, float.root].every(actor =>
                actor.mapped && actor.get_paint_opacity() > 0 && children.indexOf(actor) > windowIndex));
        const corners = runtime._features.get('screen-corners')?._corners ?? [];
        const owned = actor => corners.includes(actor) || /^(andromeda|chromeos)-/.test(actor.name ?? '') ||
            actor instanceof St.Widget && /\b(?:andromeda|chromeos)-/.test(actor.get_style_class_name() ?? '');
        for (const [actor, bounds] of [[strips, strips], [frame, frame], [float.root, float.pill]]) {
            const above = children.slice(children.indexOf(actor) + 1).filter(other =>
                other !== frame && other !== float.root && other.name !== 'andromeda-taskbar-edge' &&
                other.mapped && other.has_allocation() && other.get_paint_opacity() > 0 && owned(other) && overlaps(other, bounds));
            check(`agent control: no extension chrome covers ${actor.name} in fullscreen (${above.join(', ')})`, !above.length);
        }
    };
    const handles = new Set();
    const fake = (type, owner) => {
        const handle = new FakeHandle();
        handles.add(handle);
        if (type === CONTROL)
            fakeOwners.set(handle, owner);
        stock._onNewHandle(handle);
        control._onHandle(handle, type);
        return handle;
    };
    const shotState = async (variant, name, actor = global.stage) => {
        if (!shots)
            return;
        await settle();
        await shot(`agent-control-${variant}-${name}`, actor, 0);
    };
    const kinds = [
        ['claude', {agent: 'claude'}, 'Claude is using your desktop', 'f5c26b', true],
        ['codex', {agent: 'codex'}, 'Codex is using your desktop', 'ffffff', true],
        ['app', {app: {name: 'Files', terminal: false}}, 'Files is using your desktop', 'ff913c', false],
        ['unnamed', null, 'A program is using your desktop', 'ff913c', true],
        ['x11', {program: 'Xwayland'}, 'X11 apps can control your desktop', 'ff913c', true],
    ];
    let bus, client, window;
    try {
        const pipeWire = hasPipeWire();
        if (!pipeWire)
            log('agent control: SKIP no PipeWire');
        settings.set_strv(SHORTCUT, []);
        bus = await io(Gio.DBusConnection, 'new_for_address', 'new_for_address_finish', address,
            Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, null, null);
        const windowTitle = 'Desktop control fullscreen fixture';
        client = spawnTaskbarWindow(ext, 'org.gnome.Nautilus', `--title=${windowTitle}`);
        await until('fullscreen fixture is mapped', () => {
            window = global.get_window_actors().find(actor => actor.meta_window.get_title() === windowTitle)?.meta_window;
            return window?.get_compositor_private()?.mapped;
        });
        settings.set_boolean('addon-agents', true);
        settings.set_boolean('agents-chip', true);
        settings.set_boolean('agents-access', false);
        settings.reset('agents-grants');
        const agents = await runtime.featureReady('agents');
        settings.set_boolean('agents-access', true);
        const tool = async (name, args = {}) => {
            const result = await call(bus, 'org.gnome.Shell', AGENTS_PATH, AGENTS_INTERFACE, 'Call',
                new GLib.Variant('(ss)', [name, JSON.stringify(args)]), '(s)');
            return JSON.parse(result.deepUnpack()[0]);
        };
        const pending = tool('list_desks');
        await until('desktop access prompt opens before control', () => !!agents._access._prompt);
        const guard = fake(CONTROL, {agent: 'claude'});
        check('agent control: starting closes and refuses the open prompt', (await pending).text === CANNOT_ASK &&
            !agents._access._prompt);
        check('agent control: a new prompt is refused during control', (await tool('list_desks')).text === CANNOT_ASK);
        guard.stop();
        await until('access dialog releases its grab', () => Main.modalCount === 0);
        await until('the control light clears', () => !control._lights.size);

        const {key: caller} = chooseCaller(callerProcesses(new Gio.Credentials().get_unix_pid(), ''), '');
        settings.set_value('agents-grants', new GLib.Variant('a{sas}', {[caller]: ['names', 'switch']}));
        const activeDesk = global.workspace_manager.get_active_workspace_index() + 1;
        check('agent control: a one-shot desktop tool succeeds', (await tool('switch_desk', {index: activeDesk})).ok);
        await until('one-shot tool appears on the Agents chip', () => agents._chipLabel.text.endsWith('switched desks'));
        const message = agents._toolMessage;
        check('agent control: a reading tool leaves the chip message alone', (await tool('list_windows')).ok &&
            agents._toolMessage === message && !control._lights.size);
        await until('the one-shot message clears after four seconds', () => !agents._toolMessage, 5000);

        for (const variant of ['light', 'dark']) {
            desktop.set_string('color-scheme', `prefer-${variant}`);
            await until(`${variant} theme`, () => isLightShell() === (variant === 'light'));

            await until('the ended pill clears after four seconds', () => !control._panel.visible, 5000);
            check('agent control: the empty card cannot open through the menu manager', emptyCard());
            const late = fake(CONTROL, null);
            check('agent control: a pending name keeps the pill hidden and hides the stock icon',
                !control._panel.visible && !stock.container.visible);
            await until('name wait falls back to unnamed', () => control._showing &&
                control._labels.long.text === 'A program is using your desktop');
            await shotState(variant, 'name-pending');
            control._sessions.sessions[0].resolved = [{keys: ['fake/late'], agent: 'codex'}];
            control._applyOwners();
            await until('a late name updates the live pill', () => control._labels.long.text === 'Codex is using your desktop');
            await shotState(variant, 'name-arrived');
            await shortcut();
            // A loaded runner has lost this first press now and then; a second one is logged, never silent.
            if (!await poll(() => late.stopped, 1500, 20)) {
                const M = Clutter.ModifierType;
                const action = global.display.get_keybinding_action(9, M.SUPER_MASK | M.MOD4_MASK | M.CONTROL_MASK);
                const plain = global.display.get_keybinding_action(9, M.MOD4_MASK | M.CONTROL_MASK);
                log(`agent control: DIAG first press missed; chord action ${action}/${plain}, ` +
                    `caps ${seat.get_keymap().get_caps_lock_state()} num ${seat.get_keymap().get_num_lock_state()}`);
                await shortcut();
                log(`agent control: DIAG second press ${await poll(() => late.stopped, 1500, 20) ? 'worked' : 'missed'}`);
            }
            await until('shortcut works on the desktop', () => late.stopped);
            check('agent control: fallback binding preserves the empty user shortcut', !settings.get_strv(SHORTCUT).length);

            for (const [kind, owner, title, fill, light] of kinds) {
                const handle = fake(CONTROL, owner);
                await until(`${kind} pill text and light`, () => control._showing && control._panel.mapped &&
                    control._labels.long.text === title && (control._lights.size > 0) === light);
                check(`agent control: ${kind} tint and light`, hex(control._pill.get_theme_node().get_background_color()) === fill &&
                    (!light || [...control._lights.values()].every(({strips, frame}) => !strips.reactive && !frame.reactive &&
                        hex(frame.get_theme_node().get_border_color(St.Side.TOP)) === fill) && lightStacked()));
                await shotState(variant, kind);
                if (kind === 'x11') {
                    const [session] = control._sessions.sessions;
                    session.started -= 9800;
                    control._syncLight();
                    await until('X11 light expires and the pill stays', () => !control._lights.size && control._showing);
                    await shotState(variant, 'x11-light-off');
                    control.agentsWorkingChanged(true);
                    check('agent control: an agent working relights X11', control._lights.size > 0);
                    control.agentsWorkingChanged(false);
                }
                handle.stop();
            }

            const cast = fake(CAST);
            const handle = fake(CONTROL, {agent: 'claude'});
            await until('linked cast hides stock sharing icon', () => !stock.container.visible);
            const other = fake(CAST);
            await until('unrelated cast restores the sharing icon', () => stock.container.visible);
            await shotState(variant, 'unrelated-sharing');
            control._panel.menu.open({animate: false});
            await until('linked card text and shortcut', () => {
                const text = labels(control._panel.menu.box);
                return control._panel.menu.isOpen && text.includes('Or press') && text.includes('Started just now') &&
                    text.includes('It can see your screen and use the pointer and keyboard. It may also read what you copy.');
            });
            await until('card has 328 px of content inside 16 px padding', () => {
                const {scale_factor: scale} = control._theme;
                const body = control._cardBody;
                return body.has_allocation() && body.allocation.get_width() === 328 * scale &&
                    control._panel.menu.box.allocation.get_width() === 360 * scale;
            });
            await shotState(variant, 'card');
            settings.set_strv(SHORTCUT, ['<Super><Control>F8']);
            await until('editing the shortcut updates the open card', () => {
                const text = labels(control._cardBody);
                return text.includes('F8') && !text.includes('Esc');
            });
            await shortcut();
            await paintFrame();
            check('agent control: editing removes the old binding', !handle.stopped);
            control._panel.menu.open({animate: false});
            await until('card is open for the new shortcut', () => control._panel.menu.isOpen);
            // The menu takes its grab on open; press once that frame is out.
            await paintFrame();
            await shortcut(Clutter.KEY_F8);
            await until('shortcut from the card stops only linked handles', () => handle.stopped && cast.stopped && !other.stopped);
            settings.set_strv(SHORTCUT, []);
            other.stop();
            await shotState(variant, 'ended');
            const replacement = fake(CONTROL, null);
            check('agent control: a replacement skips the name wait during the ended message',
                control._showing && control._labels.long.text === 'A program is using your desktop');
            replacement.stop();

            const app = Shell.WindowTracker.get_default().get_window_app(window);
            const cardHandle = fake(CONTROL, {app: {name: 'Files', terminal: false}, shellApp: app});
            control._panel.menu.open({animate: false});
            await until('input-only card explains access and can show the window', () => {
                const text = labels(control._panel.menu.box);
                return text.includes('Show Files') &&
                    text.includes('It can use the pointer and keyboard. It may also read what you copy.');
            });
            await shotState(variant, 'card-input');
            descendants(control._panel.menu.box).find(actor => actor instanceof St.Button && actor.label_actor?.text === 'Stop')
                .emit('clicked', Clutter.BUTTON_PRIMARY);
            await until('card Stop ends the session', () => cardHandle.stopped);

            const one = fake(CONTROL, {agent: 'codex'});
            const two = fake(CONTROL, {app: {name: 'Files', terminal: false}});
            await until('multiple sessions pill', () => control._labels.long.text === '2 programs are using your desktop');
            control._panel.menu.open({animate: false});
            await until('card has a Stop button for each session', () => {
                const text = labels(control._panel.menu.box);
                return text.includes('Stop all') && text.filter(label => label === 'Stop').length === 2;
            });
            await shotState(variant, 'several');
            control._panel.menu.close({animate: false, deferForUnmap: false});
            settings.set_boolean('pressed-pill-enabled', true);
            await until('press-to-switch is enabled', () => panel.has_style_class_name('chromeos-pressed-pill'));
            const quickSettings = panel.statusArea.quickSettings.menu;
            quickSettings.open({animate: false});
            await until('Quick Settings is open before switching to the card', () => quickSettings.isOpen);
            await press(control._labels[control._panel.container._andromedaControlPillForm]);
            await until('pressing the pill switches from Quick Settings to the card', () => control._panel.menu.isOpen);
            control._panel.menu.close({animate: false, deferForUnmap: false});
            let cardOpened = false;
            const cardSignal = control._panel.menu.connect('open-state-changed', (_menu, open) => { cardOpened ||= open; });
            quickSettings.open({animate: false});
            await until('Quick Settings is open before pressing Stop', () => quickSettings.isOpen);
            await pressStop();
            await until('bar Stop ends all control without opening the card from Quick Settings',
                () => one.stopped && two.stopped && !cardOpened);
            settings.set_boolean('pressed-pill-enabled', false);
            await until('stock menu switching is restored', () => !panel.has_style_class_name('chromeos-pressed-pill'));
            const stockStop = fake(CONTROL, {agent: 'codex'});
            quickSettings.open({animate: false});
            await until('Quick Settings is open with stock menu switching', () => quickSettings.isOpen);
            await pressStop();
            await until('Stop works with the stock popup grab without hover opening the card', () => stockStop.stopped && !cardOpened);
            control._panel.menu.disconnect(cardSignal);
            settings.set_boolean('pressed-pill-enabled', true);

            const directStop = fake(CONTROL, {agent: 'codex'});
            await pressStop();
            await until('bar Stop works without a popup grab', () => directStop.stopped && !control._panel.menu.isOpen);

            const byKey = fake(CONTROL, {agent: 'codex'});
            control._panel.grab_key_focus();
            const arrow = direction === Clutter.TextDirection.RTL ? Clutter.KEY_Left : Clutter.KEY_Right;
            key(arrow, Clutter.KeyState.PRESSED);
            key(arrow, Clutter.KeyState.RELEASED);
            await until('keyboard can move from the pill to Stop', () => global.stage.key_focus === control._pillStop);
            key(Clutter.KEY_Return, Clutter.KeyState.PRESSED);
            key(Clutter.KEY_Return, Clutter.KeyState.RELEASED);
            await until('keyboard Stop ends control without opening the card', () => byKey.stopped && !control._panel.menu.isOpen);

            const overview = fake(CONTROL, {agent: 'codex'});
            Main.overview.show();
            await until('overview entered', () => Main.overview.visible && !Main.overview.animationInProgress);
            await shotState(variant, 'overview');
            await shortcut();
            await until('shortcut works in the overview', () => overview.stopped);
            Main.overview.hide();
            await until('overview exited', () => !Main.overview.visible && !Main.overview.animationInProgress);

            const fullscreen = fake(CONTROL, {agent: 'claude'});
            window.make_fullscreen();
            await until('fullscreen has a floating pill, light and hold', () =>
                control._floats.size === 1 && control._lights.size > 0 && control._unredirectHeld);
            settings.set_strv(SHORTCUT, ['<Super><Control>F8']);
            await until('editing the shortcut updates the floating pill', () =>
                [...control._floats.values()].some(({label}) => label.text.endsWith('Super+Ctrl+F8 to stop')));
            settings.set_strv(SHORTCUT, ['disabled']);
            await until('an unusable shortcut restores the default in the floating pill', () =>
                [...control._floats.values()].some(({label}) => label.text.endsWith('Super+Ctrl+Esc to stop')));
            settings.set_strv(SHORTCUT, []);
            await checkFullscreenStack();
            await shotState(variant, 'fullscreen');
            await until('floating pill expires and the fullscreen light keeps the hold', () =>
                !control._floats.size && control._lights.size > 0 && control._unredirectHeld, 5000);
            await shotState(variant, 'fullscreen-light');
            window.unmake_fullscreen();
            await until('leaving fullscreen releases the light hold', () => !control._unredirectHeld);
            window.make_fullscreen();
            await until('reentering fullscreen during control shows another float', () => control._floats.size === 1);
            await shotState(variant, 'fullscreen-reentry');
            const fading = control._animate();
            fullscreen.stop();
            if (fading) {
                check('agent control: the fullscreen hold stays through the light fade',
                    !control._floats.size && control._lights.size > 0 && control._unredirectHeld);
                const takeover = fake(CONTROL, {agent: 'codex'});
                await until('new control takes over during the fade and keeps the hold', () =>
                    control._lightTint === 'codex' && control._lights.size > 0 && lightStacked() && control._unredirectHeld);
                takeover.stop();
            }
            await until('fullscreen hold releases when the light is gone', () => !control._lights.size && !control._unredirectHeld);
            window.unmake_fullscreen();
            await until('fixture leaves fullscreen', () => !Main.layoutManager.primaryMonitor.inFullscreen);

            const named = fake(CONTROL, {app: {name: 'Files', terminal: false}});
            window.make_fullscreen();
            await until('fullscreen named app has only a floating pill', () =>
                control._floats.size === 1 && !control._lights.size && control._unredirectHeld);
            await shotState(variant, 'fullscreen-app');
            await until('named app releases fullscreen hold after the float', () =>
                !control._floats.size && !control._unredirectHeld, 5000);
            named.stop();
            window.unmake_fullscreen();
            await until('panel comes back', () => Main.layoutManager.panelBox.mapped);

            const locked = fake(CONTROL, {agent: 'codex'});
            control._panel.menu.open({animate: false});
            Main.screenShield.lock(false);
            await until('locked pill still shows with Stop and no card or light', () =>
                Main.sessionMode.isLocked && control._panel.mapped && control._pillStop.mapped &&
                !control._panel.menu.isOpen && !control._lights.size && !locked.stopped);
            check('agent control: the locked card cannot open through the menu manager', emptyCard());
            await shotState(variant, 'locked');
            Main.screenShield.deactivate(false);
            await until('unlock brings the light back', () => !Main.screenShield.locked && control._lights.size > 0);
            await shotState(variant, 'unlocked');
            locked.stop();

            const placement = fake(CONTROL, {agent: 'claude'});
            const overflow = await runtime.featureReady('panel-overflow');
            const right = panel._rightBox;
            const pill = control._panel.container;
            const hidden = overflow._layout._items(right).filter(item => item.visible);
            const filler = new St.Widget();
            filler._andromedaOwnArrival = true;
            const extra = new St.Widget({width: Main.layoutManager.primaryMonitor.width});
            extra._andromedaOwnArrival = true;
            try {
                panel.set_text_direction(Clutter.TextDirection.LTR);
                for (const item of hidden)
                    item.hide();
                await paintFrame();
                const center = () => {
                    const [x] = pill.get_transformed_position();
                    const [w] = pill.get_transformed_size();
                    const monitor = Main.layoutManager.primaryMonitor;
                    return x + w / 2 - monitor.x - monitor.width / 2;
                };
                await until('pill centers with an empty tray', () => Math.abs(center()) <= 1);
                await shotState(variant, 'centered');
                const width = panel.allocation.get_width();
                const marker = pill._andromedaControlPill;
                filler.width = Math.floor(width / 2 - marker.long() / 2 + 12);
                right.insert_child_at_index(filler, 0);
                await until('long pill slides beside tray items', () => center() < -15 && pill._andromedaControlPillForm === 'long');
                await shotState(variant, 'slid');
                const room = Math.floor((marker.long() + marker.short()) / 2);
                filler.width = Math.floor(width - panel._leftBox.allocation.x2 - 32 * control._theme.scale_factor - room);
                await until('crowded pill uses short form', () => pill._andromedaControlPillForm === 'short');
                await shotState(variant, 'short');
                filler.width -= overflow._dots.container.get_preferred_width(-1)[1] + overflow._layout.spacing;
                right.insert_child_at_index(extra, 0);
                await until('short pill sits beside overflow dots', () =>
                    overflow._dots.container.mapped && pill._andromedaControlPillForm === 'short');
                await shotState(variant, 'dots');
                panel.set_text_direction(Clutter.TextDirection.RTL);
                pill.set_text_direction(Clutter.TextDirection.RTL);
                await until('right-to-left mirrors the layout', () => center() > 15 && pill._andromedaControlPillForm === 'short');
                await shotState(variant, 'rtl');
                const shortWidth = marker.short();
                for (const textScale of [1, 1.25]) {
                    desktop.set_double('text-scaling-factor', textScale);
                    for (const size of ['normal', 'compact']) {
                        settings.set_string('bar-size', size);
                        await until(`${size} bar at text scale ${textScale} is active`, () =>
                            panel.has_style_class_name('andromeda-compact') === (size === 'compact'));
                        await paintFrame();
                        await until(`${size} Stop is inset at text scale ${textScale}`, () => {
                            const face = control._content._stopFace;
                            const pillHeight = control._pill.allocation.get_height();
                            const scale = control._theme.scale_factor;
                            const base = (size === 'compact' ? 20 : 24) * scale;
                            return face.has_allocation() && pillHeight - face.allocation.get_height() === 4 * scale &&
                                (textScale === 1 ? pillHeight === base : pillHeight > base);
                        });
                    }
                }
                await until('Large Text and compact bar relayout the pill', () =>
                    panel.has_style_class_name('andromeda-compact') && marker.short() !== shortWidth);
                await shotState(variant, 'large-text-compact');
            } finally {
                filler.destroy();
                extra.destroy();
                panel.set_text_direction(direction);
                pill.set_text_direction(direction);
                for (const item of hidden)
                    item.show();
                for (const [store, field, value] of saved.slice(1, 3)) {
                    if (value)
                        store.set_value(field, value);
                    else
                        store.reset(field);
                }
                placement.stop();
            }

            const failing = fake(CONTROL, {agent: 'claude'});
            const stoppable = fake(CONTROL, {agent: 'codex'});
            failing.fail = true;
            control._stop();
            check('agent control: Stop failure keeps the warning and shortcut for the live handle',
                control.active && control._panel.visible && control._binding && control._lights.size > 0 &&
                !stock.container.visible && !failing.stopped && stoppable.stopped);
            await shotState(variant, 'stop-error');
            failing.fail = false;
            failing.stop();
            // GNOME's own icon keeps its five-second minimum, and we keep it hidden until that is over.
            await until('the last stopped handle clears the control warning and binding', () =>
                !control.active && !control._showing && !control._binding && !control._lights.size);
            await until('the stock icon is left to GNOME after its minimum', () =>
                !control._stockHidden && (stock.container.visible || !stock.visible), 6000);

            if (!pipeWire)
                continue;
            for (const withCast of [false, true]) {
                await realControl(bus, withCast);
                await until(`Mutter control ${withCast ? 'with' : 'without'} a cast`, () =>
                    control._showing && !!control._sessions.sessions[0].cast === withCast);
                await shotState(variant, withCast ? 'mutter-linked' : 'mutter-input');
                control.disable();
                check('agent control: disabling leaves the Mutter session open and stock icon visible',
                    stock.container.visible && stock._handles.size === (withCast ? 2 : 1) && !control._unredirectHeld);
                await shotState(variant, withCast ? 'disabled-linked' : 'disabled-input');
                control.enable();
                await until('reenabling recovers the same live Mutter session', () =>
                    control._showing && control._sessions.sessions[0].cast === null &&
                    control._sessions.sessions[0].screen === withCast && stock.container.visible === withCast);
                control._panel.menu.open({animate: false});
                await until('the recovered card describes the screen hint', () =>
                    control._panel.menu.isOpen && labels(control._cardBody).some(text => withCast
                        ? text.startsWith('It can see your screen') : text.startsWith('It can use the pointer')));
                await shortcut();
                await until('Mutter ends its cast with the recovered control session', () => !control.active && !stock._handles.size);
            }
        }
    } finally {
        if (Main.screenShield.locked)
            Main.screenShield.deactivate(false);
        Main.overview.hide();
        for (const handle of handles) {
            handle.fail = false;
            handle.stop();
        }
        if (bus)
            await io(bus, 'close', 'close_finish', null);
        client?.force_exit();
        delete control._identify;
        if (!wasEnabled)
            control.disable();
        runtime.probeOptions = originalOptions;
        for (const [store, field, value] of saved) {
            if (value)
                store.set_value(field, value);
            else
                store.reset(field);
        }
    }
}

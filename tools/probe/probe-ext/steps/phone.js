import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    checkQuietFocus,
    featureReady,
    log,
    mode,
    paintFrame,
    poll,
    probeScale,
    shot,
    wait,
    waitForCheck,
    watchInputGate,
} from '../common.js';

async function phoneLink(ext, check) {
    if (Main.sessionMode.currentMode !== 'user') {
        log('phone-link: SKIP user-only pill and panel');
        return;
    }
    const until = async (name, predicate) => check(`phone-link: ${name}`, await poll(predicate, 5000));
    const restore = (object, name, value) => value === null ? object.reset(name) : object.set_value(name, value);
    const seat = global.stage.context.get_backend().get_default_seat();
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const key = symbol => {
        keyboard.notify_keyval(0, symbol, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(0, symbol, Clutter.KeyState.RELEASED);
    };
    Main.overview.hide();
    const extension = ext.stateObj;
    const settings = extension._settings;
    const textScale = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).get_double('text-scaling-factor');
    const savedEnabled = settings.get_user_value('phone-enabled');
    const savedPosition = settings.get_user_value('taskbar-position');
    const savedAlways = settings.get_user_value('taskbar-always-show');
    const savedBlur = settings.get_user_value('popup-blur-enabled');
    const [{PhonePanel}, {PhonePairing}] = await Promise.all([
        import(`file://${extension.path}/features/phone/panel.js`),
        import(`file://${extension.path}/lib/phoneState.js`),
    ]);
    let original;
    let fixture;
    let quickShare;
    let shareStub;
    const sends = [];
    const snapshots = [];
    const checks = {available: true, missing: [], soft: []};
    const running = {state: 'running', checks, conflict: null, error: null};
    let devices = [];
    const pairingDaemon = {
        RequestPair() {
            return new GLib.Variant('(s)', ['A1B2C3D4']);
        },
        RejectPairKey(device, key) {
            if (!key || device?.pairing?.key !== key)
                return false;
            device.pairing = null;
            return true;
        },
    };
    const pixel = {id: 'probe-pixel', name: 'Pixel 9', paired: true, connected: true,
        actions: {ring: true, mount: false},
        battery: {charging: true, iconName: 'battery-good-charging-symbolic', level: 72},
        connectivityReport: null,
        type: 'phone', mounted: false, mountUri: null};
    const bar = () => extension._features.get('taskbar')?._bars.find(item => item.monitorIndex === Main.layoutManager.primaryIndex);
    const ready = async () => {
        await until('phone pill allocated', () => bar()?.phone?.mapped && bar().phone.width > 0);
        await paintFrame();
        return bar();
    };
    // A labelled St.Button's own St.Label isn't always among its children.
    const text = actor => [actor instanceof St.Label ? actor.text : actor instanceof St.Button ? actor.label ?? '' : '',
        ...actor.get_children().map(text)].join('\n');
    try {
        settings.set_boolean('phone-enabled', true);
        settings.set_boolean('taskbar-always-show', true);
        original = await featureReady(ext, 'phone');
        await featureReady(ext, 'taskbar');
        original.open((await ready()).phone);
        const daemonController = original._service;
        Main.sessionMode.pushMode('unlock-dialog');
        try {
            await paintFrame();
            check('phone-link: lock hides pill and closes panel', !original.panelOpen && !bar().phoneSlot.visible);
            check('phone-link: lock retains daemon controller', extension._features.get('phone') === original &&
                original._service === daemonController);
        } finally {
            Main.sessionMode.popMode('unlock-dialog');
            await featureReady(ext, 'taskbar');
        }
        original.close(false);
        fixture = new original.constructor(extension);
        fixture._enabled = true;
        fixture._settings = settings;
        fixture._pairing = new PhonePairing();
        fixture._service = {status: running, recheck() {}, restart() { snapshots.push('restart'); }};
        fixture.devices = {get list() { return devices; }, refresh() { snapshots.push('refresh'); },
            pair(id) {
                const [key] = pairingDaemon.RequestPair().deep_unpack();
                devices.find(item => item.id === id).pairing = {state: 'outgoing', key};
                return true;
            }, cancelPair(id) {
                snapshots.push('cancel');
                const device = devices.find(item => item.id === id);
                return pairingDaemon.RejectPairKey(device, device?.pairing?.key);
            }};
        fixture._panel = new PhonePanel(fixture);
        extension._features.set('phone', fixture);
        quickShare = extension._features.get('quick-share');
        shareStub = {canSendToPhone: true, sendToPhone: (id, source) => sends.push([id, source, fixture.panelOpen])};
        extension._features.set('quick-share', shareStub);
        for (const scale of [1, 1.667]) {
            const restoreScale = await probeScale(check, scale);
            try {
                await ready();
                settings.set_string('taskbar-position', 'bottom');
                const cases = [
                    ['discover', running, [], null, 'Connect your phone'],
                    ['discover', {...running, checks: {...checks, soft: ['sshfs']}}, [{...pixel, paired: false},
                        {...pixel, id: 'probe-tablet', name: 'Pixel Tablet', type: 'tablet', paired: false}], null, 'Phones nearby'],
                    ['missing', {...running, state: 'missing', checks: {available: false, missing: ['andromeda-connectd'], soft: []}}, [], null, 'Phone Link needs the Andromeda Connect service'],
                    ['conflict', {...running, state: 'conflict', conflict: {name: 'KDE Connect'}}, [], null, 'Phone Link is off'],
                    ['conflict', {...running, state: 'conflict', conflict: {name: 'GSConnect'}}, [], null, 'Quit GSConnect'],
                    ['failed', {...running, state: 'failed', error: 'Phone Link stopped unexpectedly.'}, [], null, 'Restart'],
                    ['starting', {...running, state: 'starting'}, [], null, 'Starting Phone Link'],
                    ['disconnected', running, [{...pixel, connected: false}], null, 'Guest, hotel and office Wi-Fi often block this.'],
                    ['pairing', running, [{...pixel, paired: false}], {id: pixel.id, name: pixel.name, key: 'Verification key: A1B2C3D4'}, 'Waiting for your phone'],
                    ['connected', running, [pixel, {...pixel, id: 'probe-other', name: 'Other phone', connected: false}], null, 'Connected'],
                    ['connected', running, [{...pixel, mounted: false, mountUri: null}], null, 'Connected'],
                    ['connected', {...running, checks: {...checks, soft: ['sshfs']}}, [pixel], null, 'Connected'],
                    ['connected', running, [{...pixel, actions: {ring: true, mount: true}}], null, 'Files'],
                    ['connected', running, [{...pixel, actions: {ring: true, mount: true}, mounting: true}], null, 'Opening…'],
                    ['connected', running, [{...pixel, actions: {ring: true, mount: true}, mountError: true}], null, 'Can’t open'],
                ];
                for (const [index, [state, status, phones, pairing, expected]] of cases.entries()) {
                    fixture.close(false);
                    fixture._service.status = status;
                    devices = phones.map(item => ({...item}));
                    fixture._pairing.pending = pairing;
                    fixture._changed();
                    const current = await ready();
                    fixture.open(current.phone);
                    await paintFrame();
                    await wait(160);
                    check(`phone-link ${scale}: ${state} facts render expected text`,
                        fixture.view.state === state && text(fixture._panel.actor).includes(expected),
                        {state: fixture.view.state, text: text(fixture._panel.actor).split('\n').filter(Boolean)});
                    check(`phone-link ${scale}: ${state} focus stays on panel`, global.stage.key_focus === fixture._panel.actor);
                    checkQuietFocus(check, `phone-link ${scale}: ${state} panel`, fixture._panel.actor);
                    check(`phone-link ${scale}: ${state} panel width`,
                        Math.abs(fixture._panel.actor.width - 376 * St.ThemeContext.get_for_stage(global.stage).scale_factor) <= 1);
                    const {_scroll: scroll, _content: panelContent} = fixture._panel;
                    const contentWidth = panelContent.allocation.get_width();
                    const [, preferredHeight] = panelContent.get_preferred_height(contentWidth);
                    const scrollHeight = scroll.allocation.get_height();
                    const maxHeight = scroll.get_theme_node().get_max_height();
                    const capped = maxHeight >= 0 && preferredHeight > maxHeight;
                    check(`phone-link ${scale}: ${state} scroll height fits uncapped content`,
                        capped || Math.abs(scrollHeight - preferredHeight) <= 1,
                        {contentWidth, scrollHeight, preferredHeight, maxHeight});
                    check(`phone-link ${scale}: ${state} pill is active`, current.phone.checked);
                    const factor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                    const controls = fixture._panel._focusTargets;
                    const gear = controls.get('settings');
                    check(`phone-link ${scale}: ${state} settings is a transparent 40px circle`,
                        Math.abs(gear.width / factor - 40) <= 1 && Math.abs(gear.height / factor - 40) <= 1 &&
                        gear.get_theme_node().get_background_color().alpha === 0 && gear.child.icon_size === 20);
                    const content = panelContent.get_children();
                    const header = content[0];
                    const floor = ['discover', 'pairing'].includes(state) ? 44 : 56;
                    const preferred = header.get_preferred_height(header.width)[1] / factor;
                    const height = header.height / factor;
                    check(`phone-link ${scale}: ${state} header height`,
                        textScale === 1 ? height === floor : height + 1 >= Math.max(floor, preferred),
                        {height, floor, preferred, textScale});
                    if (state === 'discover') {
                        const groups = content.filter(child => child.has_style_class_name('andromeda-phone-group'));
                        check('phone-link: setup rows have 28px badges and a 56px minimum',
                            groups[0].get_children().every(row => row.height / factor >= 55 &&
                                Math.abs(row.get_first_child().width / factor - 28) <= 1 &&
                                Math.abs(row.get_first_child().height / factor - 28) <= 1));
                        check('phone-link: setup has section title and persistent discovery status',
                            text(fixture._panel.actor).includes('Phones nearby') &&
                            text(fixture._panel.actor).includes('Looking for phones on this network'));
                        check('phone-link: grouped rows have 2px gaps and only outer 20px corners', groups.every(group => {
                            const rows = group.get_children();
                            return Math.abs((group.height - rows.reduce((sum, row) => sum + row.height, 0)) / factor -
                                2 * (rows.length - 1)) <= 1 && rows.every((row, i) =>
                                [St.Corner.TOPLEFT, St.Corner.TOPRIGHT, St.Corner.BOTTOMRIGHT, St.Corner.BOTTOMLEFT]
                                    .every((corner, j) => Math.abs(row.get_theme_node().get_border_radius(corner) / factor -
                                        ((j < 2 ? i === 0 : i === rows.length - 1) ? 20 : 0)) <= 1));
                        }));
                        if (groups[1])
                            check('phone-link: nearby rows are 56px with 40px secondary Pair buttons',
                                groups[1].get_children().every(row => Math.abs(row.height / factor - 56) <= 1 &&
                                    Math.abs(row.get_last_child().height / factor - 40) <= 1 &&
                                    !row.get_last_child().has_style_class_name('andromeda-phone-primary')));
                    }
                    if (state === 'connected') {
                        const grid = fixture._panel._content.get_children().find(child => child.has_style_class_name('andromeda-phone-grid'));
                        const tiles = grid ? grid.get_children().flatMap(row => row.get_children()
                            .filter(child => child instanceof St.Button)) : [];
                        const files = phones[0].actions.mount;
                        const tileWidth = Math.floor((344 - 8 * (tiles.length - 1)) / tiles.length);
                        const tall = height => textScale === 1 ? Math.abs(height / factor - 72) <= 1 : height / factor >= 71;
                        check('phone-link: tiles are 72px tall and share one row with 8px gaps', tiles.length === (files ? 4 : 3) &&
                            grid.get_n_children() === 1 && tiles.every(tile => tall(tile.height) &&
                                Math.abs(tile.width / factor - tileWidth) <= 1) && tall(grid.height),
                        {tiles: tiles.map(tile => [tile.width / factor, tile.height / factor,
                            tile.child.get_children().map(child => [child.constructor.name, child.width / factor, child.height / factor])]),
                        grid: grid?.height / factor});
                        check('phone-link: tiles stack the icon over a short label',
                            tiles.every(tile => tile.child.orientation === Clutter.Orientation.VERTICAL &&
                                tile.child.get_children().every(child => Math.abs(child.x + child.width / 2 -
                                    tile.child.width / 2) <= 1)) &&
                            text(grid).includes('Locate') && !text(grid).includes('Locate phone') &&
                            controls.get('ring').accessible_name === 'Locate phone',
                        tiles.map(tile => [tile.child.width, ...tile.child.get_children().map(child => [child.x, child.width])]));
                        check('phone-link: Send follows Files and precedes Silent', JSON.stringify(tiles.map(tile => tile._phoneFocusKey)) ===
                            JSON.stringify(['ring', ...files ? ['mount'] : [], 'send', 'silent']) &&
                            controls.get('send').accessible_name === 'Send files to phone', tiles.map(tile => tile._phoneFocusKey));
                        check('phone-link: tile labels are not cut off', tiles.every(tile =>
                            !tile.child.get_last_child().clutter_text.get_layout().is_ellipsized()));
                        check('phone-link: header status says Connected', text(header).includes('Connected'));
                        check('phone-link: Locate and Silent are available before phone files', controls.has('ring') && controls.has('silent') &&
                            !controls.has('messages') && controls.has('mount') === files && !controls.has('clipboardPush'));
                    }
                    if (state === 'pairing')
                        check('phone-link: pairing instructions and grouped key',
                            text(fixture._panel.actor).includes('Accept the request on your phone. Check that it shows the same key:') &&
                            text(fixture._panel.actor).includes('A1B2 C3D4'));

                    if (mode === 'shots' || mode === 'phone-link')
                        await shot(`phone-${index}-${state}-${scale}`, global.stage, 0);
                    key(Clutter.KEY_Escape);
                    const closed = await poll(() => !fixture.panelOpen);
                    check('phone-link: Escape closes without canceling pairing', closed && fixture.pairing === pairing);
                }
                const card = (await ready()).phone;
                fixture._service.status = running;
                devices = [{...pixel}];
                fixture.open(card);
                fixture._panel._focusTargets.get('send').emit('clicked', Clutter.BUTTON_PRIMARY);
                const [sent] = sends.splice(0);
                check('phone-link: Send closes the card and starts from its pill', sent?.[0] === pixel.id && sent[1] === card &&
                    !sent[2] && !fixture.panelOpen);
                fixture._pairing.cancel();
                fixture._service.status = running;
                devices = [{...pixel, paired: false}];
                fixture._changed();
                const gated = fixture._panel.actor;
                const closedGate = {reactive: gated.reactive, insensitive: gated.has_style_pseudo_class('insensitive')};
                fixture.open((await ready()).phone);
                check('phone-link: opening restores input without changing :insensitive', !closedGate.reactive &&
                    gated.reactive && gated.has_style_pseudo_class('insensitive') === closedGate.insensitive, closedGate);
                fixture.pair(pixel.id);
                const beforeClose = snapshots.length;
                const panelGate = watchInputGate(gated);
                fixture.close(false);
                check('phone-link: closing gates input without changing :insensitive', panelGate.finish(), panelGate.state);
                check('phone-link: closing preserves daemon request', fixture.pairing?.key === 'A1B2C3D4' &&
                    !snapshots.slice(beforeClose).includes('cancel'));
                devices[0].paired = true;
                devices[0].pairing = null;
                fixture._changed();
                check('phone-link: closed pairing completion has an Open action',
                    fixture._notificationSource?.notifications.some(item => item.title === 'Phone Link is ready' &&
                        item.actions.some(action => action.label === 'Open')));
                fixture._notificationSource?.destroy();
                const connected = devices[0];
                devices = [{...connected, paired: false}];
                fixture.pair(pixel.id);
                fixture.cancelPair();
                check('phone-link: Cancel clears the keyed daemon request', !fixture.pairing && !devices[0].pairing);
                devices = [connected];
                fixture._changed();
                for (const edge of ['bottom', 'left', 'right']) {
                    fixture.close(false);
                    settings.set_string('taskbar-position', edge);
                    await wait(200);
                    const current = await ready();
                    const children = current.row.get_children();
                    check(`phone-link: ${edge} order follows launcher before divider`,
                        children.indexOf(current.phoneSlot) === children.indexOf(current.launcher) + 1 &&
                        children.indexOf(current.phoneSlot) < children.indexOf(current._dividerA));
                    const factor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                    check(`phone-link: ${edge} visual pill size`,
                        Math.abs(current.phone.child.width / factor - (edge === 'bottom' ? 48 : 40)) <= 1 &&
                        Math.abs(current.phone.child.height / factor - (edge === 'bottom' ? 40 : 48)) <= 1);
                    fixture.open(current.phone);
                    await wait(160);
                    const panel = fixture._panel.actor;
                    // Spec 108 Rev 1 F: the drawer, Phone Link and the desk menu share one 8 dp gap.
                    check(`phone-link: ${edge} panel stays beside bar with 8px gap`, edge === 'bottom'
                        ? Math.abs(current.y - panel.y - panel.height - 8 * factor) <= 1
                        : edge === 'left' ? Math.abs(panel.x - (current.x + current.width + 8 * factor)) <= 1
                            : Math.abs(current.x - (panel.x + panel.width) - 8 * factor) <= 1);
                    for (const blur of [false, true]) {
                        settings.set_boolean('popup-blur-enabled', blur);
                        check(`phone-link: opaque with Blur UI ${blur}`, !panel.get_effect('chromeos-blur') &&
                            !panel.has_style_class_name('chromeos-blur'));
                    }
                    const tabFrom = `${global.stage.key_focus}`;
                    key(Clutter.KEY_Tab);
                    await waitForCheck(`phone-link: ${edge} Tab reaches a control`,
                        () => panel.contains(global.stage.key_focus) && global.stage.key_focus !== panel, check,
                        () => ({from: tabFrom, to: `${global.stage.key_focus}`, open: fixture.panelOpen, state: fixture.view.state}));
                    fixture.close(false);
                    current.phone.grab_key_focus();
                    const modals = Main.modalCount;
                    key(Clutter.KEY_Return);
                    const opened = await poll(() => fixture.panelOpen);
                    check(`phone-link: ${edge} Enter opens ordinary popup`, opened && Main.modalCount === modals);
                    const area = Main.layoutManager.getWorkAreaForMonitor(current.monitorIndex);
                    pointer.notify_absolute_motion(0, area.x + area.width - 8, area.y + 8);
                    pointer.notify_button(0, Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
                    pointer.notify_button(0, Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
                    await until(`${edge} outside press closes`, () => !fixture.panelOpen);
                    if (edge === 'bottom') {
                        const direction = current.row.get_text_direction();
                        current.row.set_text_direction(Clutter.TextDirection.RTL);
                        await paintFrame();
                        check('phone-link: RTL mirrors launcher then phone',
                            current.phone.get_transformed_position()[0] < current.launcher.get_transformed_position()[0]);
                        current.row.set_text_direction(direction);
                    }
                }
            } finally {
                fixture.close(false);
                await restoreScale?.();
            }
        }
    } finally {
        if (fixture) {
            fixture._enabled = false;
            fixture._panel.destroy();
            fixture._notificationSource?.destroy();
        }
        if (shareStub && extension._features.get('quick-share') === shareStub) {
            if (quickShare)
                extension._features.set('quick-share', quickShare);
            else
                extension._features.delete('quick-share');
        }
        if (original) {
            extension._features.set('phone', original);
            original._changed();
        }
        restore(settings, 'phone-enabled', savedEnabled);
        restore(settings, 'taskbar-position', savedPosition);
        restore(settings, 'taskbar-always-show', savedAlways);
        restore(settings, 'popup-blur-enabled', savedBlur);
    }
}

export {phoneLink};

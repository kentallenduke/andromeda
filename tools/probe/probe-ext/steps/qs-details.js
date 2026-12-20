import AccountsService from 'gi://AccountsService';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import NM from 'gi://NM';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Dialog from 'resource:///org/gnome/shell/ui/dialog.js';
import {Component as NetworkAgent} from 'resource:///org/gnome/shell/ui/components/networkAgent.js';
import {QuickMenuToggle, QuickToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    allocatedBounds,
    disableAndromeda,
    featureReady,
    mode,
    poll,
    shot,
    wait,
    waitForState,
    wallpaperGroups,
} from '../common.js';

// Exercise the singleton directly: no session manager, inhibitors, timer, or update service.
async function wifiDialog(ext, check) {
    const feature = ext.stateObj._features.get('wifi-dialog');
    if (!feature)
        return;
    const {openWifiDialog} = await import(`file://${ext.path}/lib/wifiDialogBridge.js`);
    const {validPassword} = await import(`file://${ext.path}/features/wifiDialog.js`);
    let sent = false;
    const network = {name: 'Probe', secure: true, _connections: [],
        _securityType: NM.UtilsSecurityType.WPA2_PSK,
        _accessPoints: [], _device: {client: {add_and_activate_connection_async() { sent = true; }}}};
    const original = feature._original;
    openWifiDialog(network);
    await wait(500);
    const dialog = feature._dialog;
    check('wifi: open', !!dialog);
    check('wifi: class', dialog.dialogLayout._dialog.has_style_class_name('andromeda-wifi-dialog'));
    check('wifi: title', dialog._content.title === 'Probe');
    dialog._entry.text = 'short';
    check('wifi: short rejected', !dialog._connectButton.reactive);
    dialog._entry.text = 'longenough';
    check('wifi: valid accepted', dialog._connectButton.reactive);
    check('wifi: WEP validation', validPassword(NM.UtilsSecurityType.STATIC_WEP, 'abcde') &&
        !validPassword(NM.UtilsSecurityType.STATIC_WEP, 'zzzzzzzzzz'));
    check('wifi: SAE validation', validPassword(NM.UtilsSecurityType.SAE, 'x'));
    check('wifi: WPA hex validation', validPassword(NM.UtilsSecurityType.WPA2_PSK, 'a'.repeat(64)) &&
        !validPassword(NM.UtilsSecurityType.WPA2_PSK, 'z'.repeat(64)));
    if (mode === 'shots')
        await shot('wifi-dialog', dialog.dialogLayout._dialog);
    dialog.buttonLayout.get_first_child().emit('clicked', 1);
    await wait(300);
    check('wifi: canceled without connection', !feature._dialog && !sent);
    openWifiDialog(network);
    await wait(500);
    feature.disable();
    check('wifi: disable destroys dialog', !feature._dialog && !feature._pending);
    check('wifi: stock agent restored', typeof original === 'function' && NetworkAgent.prototype._handleRequest === original);
    feature.enable();
    check('wifi: reenable wraps agent', typeof NetworkAgent.prototype._handleRequest === 'function' && NetworkAgent.prototype._handleRequest !== original);
    const connection = new NM.SimpleConnection();
    connection.add_setting(new NM.SettingConnection({
        type: '802-11-wireless', id: 'Probe', uuid: GLib.uuid_string_random(),
    }));
    connection.add_setting(new NM.SettingWireless({ssid: new GLib.Bytes(new TextEncoder().encode('Probe'))}));
    connection.add_setting(new NM.SettingWirelessSecurity({key_mgmt: 'wpa-psk'}));
    const responses = [];
    const fake = {_dialogs: {}, _native: {respond(id, response) { responses.push([id, response]); }}};
    NetworkAgent.prototype._handleRequest.call(fake, 'probe-req', connection,
        '802-11-wireless-security', [], NM.SecretAgentGetSecretsFlags.REQUEST_NEW);
    const agentDialog = fake._dialogs['probe-req'];
    try {
        check('wifi: agent dialog class', agentDialog.dialogLayout._dialog.has_style_class_name('andromeda-wifi-dialog'));
        const content = agentDialog.contentLayout.get_first_child();
        check('wifi: agent dialog title', content.title === 'Probe');
        check('wifi: agent retry description', content.description === 'Wrong password. Try again.');
        check('wifi: agent show password', content.get_children().some(child =>
            child.getLabelActor?.().text === 'Show password'));
        await wait(300);
        if (mode === 'shots')
            await shot('wifi-agent-dialog', agentDialog.dialogLayout._dialog);
        agentDialog.cancel();
        await wait(300);
    } finally {
        if (fake._dialogs['probe-req'])
            agentDialog.destroy();
    }
    check('wifi: agent dialog removed', Object.keys(fake._dialogs).length === 0);
    check('wifi: agent canceled only', responses.length === 1 &&
        responses[0][0] === 'probe-req' && responses[0][1] === Shell.NetworkAgentResponse.USER_CANCELED);
}

async function endSession(ext, check) {
    const dialog = Main.endSessionDialog;
    const frame = dialog.dialogLayout._dialog;
    const saved = new Map(['_type', '_secondsLeft', '_totalSecondsToStayOpen',
        '_applications', '_sessions'].map(key => [key, dialog[key]]));
    const checkbox = {visible: dialog._checkBox.visible, checked: dialog._checkBox.checked};
    let fakeRow = null;
    const titles = ['Sign out?', 'Power off?', 'Restart?', 'Restart and install updates?'];
    const labels = ['Sign out', 'Power off', 'Restart', 'Restart and install'];
    try {
        for (let type = 0; type < 4; type++) {
            dialog._type = type;
            dialog._secondsLeft = 60;
            dialog._totalSecondsToStayOpen = 60;
            dialog._applications = [];
            dialog._sessions = [];
            dialog._checkBox.hide();
            dialog._checkBox.checked = false;
            dialog._updateButtons();
            check(`end-session-${type}: open`, dialog.open());
            dialog._sync();
            await wait(200);
            check(`end-session-${type}: class`, frame.has_style_class_name('andromeda-end-session'));
            check(`end-session-${type}: only the stock updates control`,
                dialog._messageDialogContent.get_children().filter(child => child instanceof St.Button)
                    .every(child => child === dialog._checkBox));
            check(`end-session-${type}: title`, dialog._messageDialogContent.title === titles[type]);
            const buttons = dialog.buttonLayout.get_children();
            check(`end-session-${type}: button-order`, buttons[0].label === 'Cancel' && buttons[1].label === labels[type]);
            const rtl = frame.get_text_direction() === Clutter.TextDirection.RTL;
            if (rtl) {
                const {_title: title, _description: description} = dialog._messageDialogContent;
                check(`end-session-${type}: RTL text and button row mirror`,
                    title.clutter_text.line_alignment === Pango.Alignment.RIGHT &&
                    description.clutter_text.line_alignment === Pango.Alignment.RIGHT &&
                    allocatedBounds(dialog.buttonLayout).x === allocatedBounds(dialog.contentLayout).x &&
                    allocatedBounds(buttons[0]).x > allocatedBounds(buttons[1]).x);
            }
            if (type === 0) {
                if (mode === 'shots')
                    await shot('end-session-logout', frame);
                const row = fakeRow = new Dialog.ListSectionItem({title: 'Probe editor',
                    description: 'Unsaved document', icon_actor: new St.Icon({
                        icon_name: 'text-editor-symbolic', icon_size: 64})});
                dialog._applicationSection.list.add_child(row);
                dialog._applications = [{}];
                dialog._sync();
                await wait(200);
                check('end-session: inhibitor blocks without a countdown', dialog._andromedaBlocked &&
                    dialog._messageDialogContent.title === 'Apps are blocking sign out' &&
                    dialog.buttonLayout.get_children()[1].label === 'Sign out anyway' && !dialog._timerId);
                if (mode === 'shots')
                    await shot('end-session-busy', frame);
                row.destroy();
                fakeRow = null;
                dialog._applications = [];
                dialog._sync();
            }
            if (type) {
                // Spec 14 Rev 17, with a fake logind answer.
                const feature = ext.stateObj._features.get('end-session-dialog');
                const manager = dialog._userManager;
                const user = AccountsService.UserManager.get_default().get_user('andromeda-probe-nobody');
                user.get_real_name = () => 'Sam Lee';
                dialog._userManager = {get_user: () => user};
                await feature._loadPeople(dialog, async () => [{username: 'sam', type: 'wayland', remote: false},
                    {username: 'sam', type: 'wayland', remote: true}]);
                dialog._userManager = manager;
                const people = dialog._sessionSection.list.get_children();
                await wait(200);
                check(`end-session-${type}: other people stop the countdown`, !dialog._timerId &&
                    dialog._messageDialogContent.description.includes('signs everyone out'),
                    {timer: dialog._timerId, description: dialog._messageDialogContent.description});
                check(`end-session-${type}: other people show by full name`, dialog._sessionSection.mapped && people.every(row => row.mapped) &&
                    people.map(row => row.title).join() === 'Sam Lee,Sam Lee (remote)', people.map(row => row.title));
                const section = allocatedBounds(dialog._sessionSection), surface = allocatedBounds(frame);
                check(`end-session-${type}: the list fits the dialog`, section.x >= surface.x && section.right <= surface.right &&
                    section.bottom <= surface.bottom && allocatedBounds(people[1]).height > 0, {section, surface});
                if (mode === 'shots')
                    await shot(`end-session-people-${type}`, frame);
                for (const row of people)
                    row.destroy();
                dialog._sessions = [];
                await feature._loadPeople(dialog, async () => []);
                check(`end-session-${type}: alone, the countdown is back`, !!dialog._timerId && !dialog._sessionSection.visible);
                dialog._stopTimer();
            }
            if (type === 1 || type === 2) {
                dialog._checkBox.show();
                dialog._checkBox.checked = true;
                dialog._checkBox.emit('clicked', 0);
                check(`end-session-${type}: checked-title`, dialog._messageDialogContent.title === titles[type]);
                await wait(100);
            }
            if (type === 3) {
                fakeRow = new Dialog.ListSectionItem({title: 'Probe editor', description: 'Unsaved document',
                    icon_actor: new St.Icon({icon_name: 'text-editor-symbolic', icon_size: 64})});
                dialog._applicationSection.list.add_child(fakeRow);
                dialog._applications = [{}];
                dialog._sync();
                const stockSync = ext.stateObj._features.get('end-session-dialog')._originals.get('_sync');
                disableAndromeda();
                await waitForState(ext, 2);
                check('end-session: disable-stock-class', !frame.has_style_class_name('andromeda-end-session'));
                check('end-session: disable restores the stock inhibitor row',
                    !('_andromedaBlocked' in dialog) && fakeRow.visible &&
                    dialog._applicationSection.list.get_children().length === 1 &&
                    dialog._applicationSection.get_parent() === dialog.contentLayout);
                check('end-session: disable-stock-method', dialog._sync === stockSync);
                check('end-session: disable-open', dialog.visible && dialog._messageDialogContent.title !== titles[type]);
                Main.extensionManager.enableExtension('andromeda@kent');
                await waitForState(ext, 1);
                check('end-session: reenable-open', frame.has_style_class_name('andromeda-end-session') &&
                    dialog._messageDialogContent.title === 'Apps are blocking restart');
                fakeRow.destroy();
                fakeRow = null;
                dialog._applications = [];
                dialog._sync();
                check('session-startup: late reenable has no cover',
                    wallpaperGroups().every(group => group.get_next_sibling()?.name !== 'andromeda-wallpaper-cover'));
            }
            dialog._stopTimer();
            // Stock closes with skipSignal only for a button that then confirms.
            dialog.close();
            await wait(200);
        }
    } finally {
        dialog._stopTimer();
        fakeRow?.destroy();
        dialog.close();
        await wait(200);
        for (const [key, value] of saved)
            dialog[key] = value;
        dialog._checkBox.visible = checkbox.visible;
        dialog._checkBox.checked = checkbox.checked;
    }
}

async function quickSettingsNightLight(ext, check) {
    const settings = ext.stateObj.getSettings();
    const panel = Main.panel.statusArea.quickSettings;
    const qs = panel.menu;
    qs.close({animate: false});
    await wait(200);
    let feature = ext.stateObj._features.get('quick-settings');
    const brightness = panel._brightness.quickSettingsItems[0];
    const toggle = panel._nightLight.quickSettingsItems[0];
    const visible = brightness.visible;
    try {
        // Headless shells have no backlight, so this path normally goes untested.
        brightness.show();
        check('qs-teardown: visible brightness removes stock tile',
            await poll(() => feature._nightLight?.brightness === brightness && !toggle.get_parent(), 2000, 20));
        const {brightnessSibling} = feature._nightLight;
        settings.set_boolean('quick-settings-enabled', false);
        await wait(200);
        check('qs-teardown: disable restores stock tile',
            !ext.stateObj._features.has('quick-settings') && toggle.get_parent() === qs._grid);
        check('qs-teardown: disable restores brightness order',
            !brightnessSibling || brightness.get_next_sibling() === brightnessSibling);
        settings.set_boolean('quick-settings-enabled', true);
        await featureReady(ext, 'quick-settings');
        // Pairing runs from a later that skips itself while the QS box pointer is still
        // unmapping and requeues on menu-closed; wait for it rather than a fixed 200 ms.
        const paired = () => {
            feature = ext.stateObj._features.get('quick-settings');
            return feature?._nightLight?.toggle === toggle && !toggle.get_parent();
        };
        check('qs-teardown: enable pairs stock tile again', await poll(paired, 2000, 20));

        // Exercise the destroy branch on the real grid with an orphan fixture;
        // destroying the stock toggle would prevent later lifecycle checks.
        const grid = qs._grid;
        const children = grid.get_children();
        let added = 0;
        const addedId = grid.connect('child-added', () => added++);
        const teardown = Object.create(Object.getPrototypeOf(feature));
        const orphan = new QuickToggle({title: 'Probe Night Light'});
        const button = new St.Button();
        let orphanDestroyed = false;
        orphan.connect('destroy', () => (orphanDestroyed = true));
        teardown._grid = grid;
        teardown._gridDestroying = true;
        teardown._nightLight = {toggle: orphan, brightness, button,
            sibling: feature._nightLight.sibling, brightnessSibling,
            bindings: [], moved: true,
            destroyId: orphan.connect('destroy', () => teardown._unpairNightLight(orphan))};
        try {
            teardown._restoreNightLightTile();
            teardown._unpairNightLight(brightness);
            check('qs-teardown: destroying grid disposes orphan', orphanDestroyed && !teardown._nightLight);
            const after = grid.get_children();
            check('qs-teardown: no grid additions or reordering', added === 0 &&
                children.length === after.length && children.every((child, i) => child === after[i]));
        } finally {
            grid.disconnect(addedId);
            teardown._unpairNightLight(brightness);
        }
    } finally {
        settings.set_boolean('quick-settings-enabled', true);
        await featureReady(ext, 'quick-settings');
        brightness.visible = visible;
    }
}

async function qsDetailsTeardown(ext, check) {
    const details = ext.stateObj._features.get('quick-settings')._details;
    const id = 'andromeda-probe-stopped.desktop';
    for (const destroyMenu of [false, true]) {
        const item = new QuickMenuToggle({title: 'Probe active apps'});
        const section = new PopupMenu.PopupMenuSection();
        item.menu.addMenuItem(section);
        item._appsSection = section;
        item._proxy = {BackgroundApps: []};
        const app = {get_id: () => id, get_name: () => 'Probe app',
            get_icon: () => new Gio.ThemedIcon({name: 'application-x-executable-symbolic'})};
        const row = new PopupMenu.PopupImageMenuItem(app.get_name(), app.get_icon());
        row.app = app;
        row.message = '';
        row._spinner = new St.Widget({visible: false});
        row.add_child(row._spinner);
        const button = new St.Button({label: 'Stop'});
        row.add_child(button);
        section.addMenuItem(row);
        const page = {item, menu: item.menu, created: new Set()};
        details._watchDeferredActor(item.menu.box);
        details._watchApps(page);
        let added = 0;
        item.menu.box.connect('child-added', () => added++);
        let destroyed = false;
        item.menu.actor.connect('destroy', () => (destroyed = true));
        try {
            button.emit('clicked', 1);
            if (destroyMenu)
                item.menu.actor.destroy();
            else
                row.destroy();
            check('qs-details: row destroy does not insert synchronously', added === 0);
            await wait(200);
            if (destroyMenu) {
                check('qs-details: menu destroy cancels stopped row', added === 0 && page.created.size === 0);
            } else {
                check('qs-details: live menu still gets stopped row',
                    added === 1 && page.stoppedRows.has(id));
            }
        } finally {
            if (!destroyed)
                item.menu.destroy();
            item.destroy();
            details._firstSeen.delete(id);
        }
    }
}

export {endSession, qsDetailsTeardown, quickSettingsNightLight, wifiDialog};

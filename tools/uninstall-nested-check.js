// Loaded by Eval inside the private Shell session from uninstall-nested-check.sh.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {State} from 'resource:///org/gnome/shell/ui/modalDialog.js';

const APP = 'org.andromeda.UninstallTest.desktop';
const APP_NAME = 'Andromeda Uninstall Test';
const SETTINGS = 'org.gnome.Settings.desktop';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function waitFor(object, signal, read, description) {
    const current = read();
    if (current)
        return Promise.resolve(current);
    return new Promise((resolve, reject) => {
        const id = object.connect(signal, () => {
            const value = read();
            if (value) {
                object.disconnect(id);
                GLib.source_remove(timeout);
                resolve(value);
            }
        });
        const timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 8000, () => {
            object.disconnect(id);
            reject(new Error(`Timed out waiting for ${description}`));
            return GLib.SOURCE_REMOVE;
        });
    });
}

function nextPaint() {
    const painted = new Promise(resolve => {
        const id = global.stage.connect('after-paint', () => {
            global.stage.disconnect(id);
            // Resume outside the compositor's paint callback.
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                resolve();
                return GLib.SOURCE_REMOVE;
            });
        });
    });
    global.stage.queue_redraw();
    return painted;
}

async function saveShot(directory, name) {
    await nextPaint();
    const stream = directory.get_child(`uninstall-dialog-${name}.png`).replace(null, false,
        Gio.FileCreateFlags.NONE, null);
    try {
        await new Shell.Screenshot().screenshot(false, stream);
    } finally {
        stream.close(null);
    }
}

function assertMenu(button, visible) {
    assert(button, 'Missing app icon');
    button.popupMenu();
    const menu = button._menu;
    assert(menu?.isOpen, 'The app icon menu did not open');
    const uninstall = menu._uninstallItem;
    assert(uninstall.label.text === 'Uninstall…' && uninstall.visible === visible,
        `Uninstall visibility was incorrect for ${button.app.get_id()}`);
    const items = menu._getMenuItems();
    if (visible)
        assert(items.indexOf(uninstall) === items.indexOf(menu._detailsItem) + 1, 'Uninstall is in the wrong menu position');
    return menu;
}

export async function run() {
    const result = GLib.getenv('ANDROMEDA_UNINSTALL_FAKE_RESULT');
    const extension = Main.extensionManager.lookup('andromeda@kent')?.stateObj;
    const uninstall = extension?._features.get('app-uninstall');
    const backend = uninstall?._backend;
    assert(GLib.getenv('ANDROMEDA_UNINSTALL_FAKE') === '1' && backend?.removed instanceof Map && backend.result === result,
        'The in-memory uninstall backend is required');
    const shotConfig = Gio.File.new_for_path(GLib.get_user_data_dir()).get_child('andromeda-uninstall-shot-dir');
    const shotDirectory = shotConfig.query_exists(null)
        ? Gio.File.new_for_path(new TextDecoder().decode(shotConfig.load_contents(null)[1]))
        : null;
    assert(uninstall.uninstallKind(APP) === 'flatpak-user', 'The fixture must be a removable user Flatpak');
    assert(uninstall.uninstallKind(SETTINGS) === 'none', 'Settings must be protected');

    await waitFor(Main.layoutManager, 'startup-complete', () => !Main.layoutManager._startingUp, 'Shell startup');
    if (Main.overview.visible) {
        const hidden = waitFor(Main.overview, 'hidden', () => !Main.overview.visible, 'the overview to close');
        Main.overview.hide();
        await hidden;
    }
    await nextPaint();
    const taskbar = extension._features.get('taskbar');
    const bar = taskbar._bars.find(candidate => candidate.monitorIndex === Main.layoutManager.primaryIndex);
    assertMenu(bar?.buttons.get(APP), false).close({animate: false});

    const drawer = extension._features.get('app-drawer');
    drawer.open();
    await waitFor(drawer._grid, 'child-added', () => drawer._appButtons.has(APP) && drawer._appButtons.has(SETTINGS),
        'the drawer app icons');
    await nextPaint();
    assertMenu(drawer._appButtons.get(SETTINGS), false).close({animate: false});
    const menu = assertMenu(drawer._appButtons.get(APP), true);

    const opened = waitFor(Main.layoutManager, 'system-modal-opened',
        () => uninstall._request?.dialog, 'the uninstall dialog');
    menu._uninstallItem.activate(null);
    const dialog = await opened;
    await waitFor(dialog, 'opened', () => dialog.state === State.OPENED, 'the dialog opening animation');
    assert(dialog._content.title === `Uninstall ${APP_NAME}?`, 'Unexpected dialog title');
    assert(dialog._content.description === `${APP_NAME} will be removed from this computer. This can't be undone.`,
        'Unexpected dialog body');
    const dataLabel = dialog._data.getLabelActor();
    assert(!dialog._data.checked && dataLabel.text === 'Also delete app data' &&
        dataLabel.get_parent().get_last_child().text === 'Settings and files the app stored in ~/.var/app/org.andromeda.UninstallTest',
    'Unexpected Flatpak data row');
    assert(global.stage.key_focus === dialog._cancelButton && dialog._removeButton.reactive,
        'Cancel should have initial focus and Uninstall should be available');
    if (shotDirectory)
        await saveShot(shotDirectory, result);
    if (result === 'success') {
        dialog._data.checked = true;
        if (shotDirectory)
            await saveShot(shotDirectory, `${result}-checked`);
    }

    let closed = false;
    dialog.connect('closed', () => { closed = true; });
    const completed = result === 'failure'
        ? waitFor(dialog._error, 'notify::text', () => dialog._error.text, 'the failure message')
        : waitFor(dialog, 'closed', () => closed, 'the confirmation to close');
    const tray = Main.messageTray;
    const notificationTitle = `Simulated uninstall of ${APP_NAME}`;
    const banner = result === 'success' ? waitFor(tray._bannerBin, 'child-added',
        () => tray._banner && tray._notification?.title === notificationTitle, 'the success banner') : null;
    dialog._removeButton.emit('clicked', Clutter.BUTTON_PRIMARY);
    assert(dialog._progress.visible && dialog._status.text === 'Uninstalling…' && !dialog._removeButton.reactive,
        'The dialog did not enter its busy state');
    await (banner ? Promise.all([completed, banner]) : completed);

    if (result === 'success') {
        const record = backend.removed.get(APP);
        assert(record?.kind === 'flatpak-user' && record.deleteData && !uninstall._request,
            'The fake did not record the confirmed uninstall and data choice');
        assert(uninstall.uninstallKind(APP) === 'none', 'The fake still offers to uninstall a removed app');
        return 'drawer menu, confirmation, fake removal, notification banner, protected Settings';
    }

    assert(!backend.removed.size && !uninstall._source, 'Only a successful removal should be recorded or notify');
    if (result === 'failure') {
        assert(!closed && dialog._error.visible && dialog._removeButton.reactive &&
            dialog._error.text === `Couldn't uninstall ${APP_NAME}: The removal failed.`,
        'Failure should keep the dialog open and allow a retry');
        dialog._cancelButton.emit('clicked', Clutter.BUTTON_PRIMARY);
        return 'drawer menu, failure message, retry available, protected Settings';
    }

    assert(closed && !uninstall._request, 'Authorization cancellation should close the dialog');
    return 'drawer menu, authorization cancellation, protected Settings';
}

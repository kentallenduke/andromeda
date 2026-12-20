import Gio from 'gi://Gio';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {waitForCheck} from '../common.js';

async function extensionSelfGuard(ext, check) {
    const features = ext.stateObj._features;
    await waitForCheck('extension guard: started', () => features.has('extension-guard'), check);
    const guard = features.get('extension-guard');
    const service = Main.shellDBusService?._extensionsService;
    const available = guard && !guard._developerMode() && typeof service?.DisableExtension === 'function' &&
        typeof service.UninstallExtension === 'function';
    check('extension guard: Shell methods available with developer mode off', Boolean(available));
    if (!available)
        return;

    const manager = Main.extensionManager;
    const bus = Gio.DBus.session;
    const states = [];
    const signalId = bus.signal_subscribe(bus.get_unique_name(), 'org.gnome.Shell.Extensions', 'ExtensionStateChanged',
        '/org/gnome/Shell', ext.uuid, Gio.DBusSignalFlags.NONE, (_bus, _sender, _path, _iface, _signal, parameters) => {
            const [, properties] = parameters.recursiveUnpack();
            states.push(properties.state);
        });
    let managerSignals = 0;
    const managerId = manager.connect('extension-state-changed', (_manager, extension) => {
        if (extension.uuid === ext.uuid)
            managerSignals++;
    });
    const titles = ['Use Uninstall to turn off Andromeda', 'Use Uninstall to remove Andromeda'];
    try {
        check('extension guard: stock D-Bus disable is refused', service.DisableExtension(ext.uuid) === false);

        // The probe uses a symlink to the worktree. Stop stock Remove at unload if the patch is broken.
        const unload = manager.unloadExtension;
        const descriptor = Object.getOwnPropertyDescriptor(manager, 'unloadExtension');
        let triedToUnload = false;
        let removed;
        manager.unloadExtension = function (extension, ...args) {
            if (extension.uuid !== ext.uuid)
                return unload.call(this, extension, ...args);
            triedToUnload = true;
            return false;
        };
        try {
            removed = service.UninstallExtension(ext.uuid);
        } finally {
            if (descriptor)
                Object.defineProperty(manager, 'unloadExtension', descriptor);
            else
                delete manager.unloadExtension;
        }
        check('extension guard: stock D-Bus remove is refused before unload', removed === false && !triedToUnload);
        await waitForCheck('extension guard: switch refresh arrives', () => states.length >= 2, check, () => ({states}));
        check('extension guard: only D-Bus sees the switch flip-back', states.length === 2 &&
            states[0] === ExtensionState.INACTIVE && states[1] === ExtensionState.ACTIVE &&
            ext.state === ExtensionState.ACTIVE && managerSignals === 0, {states, managerSignals, state: ext.state});
        const shown = guard._source?.notifications.map(notification => notification.title) ?? [];
        check('extension guard: both uninstall notices use one source', titles.every(title => shown.includes(title)), shown);
    } finally {
        bus.signal_unsubscribe(signalId);
        manager.disconnect(managerId);
        for (const notification of [...(guard._source?.notifications ?? [])]) {
            if (titles.includes(notification.title))
                notification.destroy(MessageTray.NotificationDestroyedReason.EXPIRED);
        }
    }
}

export {extensionSelfGuard};

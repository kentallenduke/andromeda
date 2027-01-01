import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as NotificationDaemon from 'resource:///org/gnome/shell/ui/notificationDaemon.js';
import {featureReady, paintFrame, poll, probeDesktop, wait, waitForCheck} from '../common.js';

async function phoneCopyButtons(tray, clipboardText, getClipboardEntries, check) {
    const phone = tray._addonSections?.phone?._enabled ? tray._addonSections.phone : null;
    const savedDevices = phone?.devices;
    const savedAction = phone?._notifications._deviceAction;
    const device = {id: 'probe-copy', name: 'Copy probe phone', paired: true, connected: false};
    let source;
    const sent = [];
    const code = '4046';
    const press = async label => {
        source = new NotificationDaemon.GtkNotificationDaemonAppSource('org.gnome.Andromeda.Phone', {emit_signal() {}});
        Main.messageTray.add(source);
        const notification = new MessageTray.Notification({source, title: 'VM-EXMPLE',
            body: '<#> 4046 is your OTP. kYp4fg8LQfy', acknowledged: true, urgency: MessageTray.Urgency.LOW});
        const remote = '0|com.example.messages|1|null|10';
        notification.id = `${device.id}|${remote}`;
        const add = name => notification.addAction(name, () => {
            if (!phone)
                return sent.push(name);
            const target = new GLib.Variant('(ssbv)', [device.id, 'activateNotification', true,
                new GLib.Variant('(ss)', [remote, name])]);
            notification._activateAction('app.device', target);
        });
        add('Mark as read');
        source.addNotification(notification);
        const action = add(label);
        const card = () => tray._addonSections?.messages.get(notification) ??
            tray._view._notificationSourceToGroup.get(source)?._notificationToMessage.get(notification);
        if (!await poll(() => card()?.mapped && notification.actions.some(item => item.label === `Copy ${code}`), 4000, 20))
            throw new Error(`Phone card did not show Copy ${code} beside ${label}`);
        card().expand(false);
        const button = card()._actions.get(action);
        if (!await poll(() => button.mapped, 4000, 20))
            throw new Error(`Phone button did not map: ${label}`);
        button.emit('clicked', 1);
        await waitForCheck(`copy code: ${label} dismissed the phone card`,
            () => !source.notifications.includes(notification) && !card(), check);
        if (Main.messageTray.getSources().includes(source))
            source.destroy(MessageTray.NotificationDestroyedReason.REPLACED);
    };
    try {
        if (phone) {
            phone.devices = {list: [device]};
            phone._notifications._deviceAction = (_id, action, parameter) => {
                if (action === 'activateNotification')
                    sent.push(parameter.deepUnpack()[1]);
            };
        }
        await press('Copy OTP');
        check('copy code: phone Copy OTP copied locally', await clipboardText() === code);
        check('copy code: phone Copy OTP skipped the remote action', sent.length === 0);
        await wait(250);
        const {pinned, recent} = getClipboardEntries();
        check('copy code: phone Copy OTP stayed out of clipboard history',
            [...pinned, ...recent].every(entry => entry.text !== code));
        await press('Copy link');
        check('copy code: Copy link reached the phone', sent.join() === 'Copy link');
    } finally {
        if (Main.messageTray.getSources().includes(source))
            source.destroy(MessageTray.NotificationDestroyedReason.REPLACED);
        if (phone) {
            phone._notifications._deviceAction = savedAction;
            phone.devices = savedDevices;
        }
    }
}

async function notificationCopyCode(ext, check) {
    const tray = await featureReady(ext, 'notifications');
    const feature = await featureReady(ext, 'notification-copy-code');
    const history = await featureReady(ext, 'clipboard');
    await history._pinsLoaded;
    const {getClipboardEntries, ignoreNextCopy} = await import(`file://${ext.path}/addons/clipboard/clipboard.js`);
    const clipboard = St.Clipboard.get_default();
    const clipboardText = () => new Promise(resolve =>
        clipboard.get_text(St.ClipboardType.CLIPBOARD, (_clipboard, text) => resolve(text)));
    const savedClipboard = await clipboardText();
    const code = '482913';
    const label = `Copy ${code}`;
    const body = `${code} is your verification code`;
    const daemon = Main.notificationDaemon._fdoNotificationDaemon;
    const menu = tray._panel.menu;
    const send = (text, actions, replacesId = 0) => new Promise((resolve, reject) => {
        const name = 'org.freedesktop.Notifications';
        const params = new GLib.Variant('(susssasa{sv}i)', ['Copy code probe', replacesId, 'mail-unread',
            'Example', text, actions, {urgency: new GLib.Variant('y', 0)}, -1]);
        Gio.DBus.session.call(name, '/org/freedesktop/Notifications', name, 'Notify', params,
            new GLib.VariantType('(u)'), Gio.DBusCallFlags.NONE, 3000, null, (bus, result) => {
                try {
                    resolve(bus.call_finish(result).deep_unpack()[0]);
                } catch (error) {
                    reject(error);
                }
            });
    });
    const card = id => {
        const notification = daemon._notifications.get(id);
        return tray._view._notificationSourceToGroup.get(notification?.source)?._notificationToMessage.get(notification);
    };
    const expandCard = async id => {
        if (!await poll(() => card(id)?.mapped, 4000, 20))
            throw new Error(`Copy code notification card did not map: id=${id} menuOpen=${menu.isOpen} ` +
                `menuMapped=${menu.actor.mapped} card=${!!card(id)}`);
        card(id).expand(false);
    };
    const appActions = ['read', 'Mark as read', 'open', 'Open'];
    const threeActions = [...appActions, 'reply', 'Reply'];
    const ids = [];
    const settings = ext.stateObj._settings;
    const savedAuto = settings.get_user_value('notification-auto-copy-code');
    let copied = false;
    try {
        await probeDesktop(ext, check, 'copy code');
        // The scale change can queue a tray close after DisplayConfig replies.
        // Let that close dispatch before opening the fixture's tray.
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
        await paintFrame();
        if (!await poll(() => !tray._closeLaterId && tray._settled(), 4000, 20))
            throw new Error('Notification tray did not settle after configuring the display');
        menu.open({animate: false});
        if (!await poll(() => menu.isOpen && menu.actor.mapped, 4000, 20))
            throw new Error('Notification tray did not open for the Copy code fixture');
        const id = await send(body, appActions);
        ids.push(id);
        await expandCard(id);
        await waitForCheck('copy code: chip is the first visible button', () => {
            const button = card(id)?._buttonBox?.get_first_child();
            return button?.mapped && button.label === label && button.accessible_name === `Copy code ${code}` &&
                button.has_style_class_name('andromeda-notification-primary');
        }, check);

        const replacement = await send(body, threeActions, id);
        if (replacement !== id)
            ids.push(replacement);
        check('copy code: update kept the same notification ID', replacement === id);
        await expandCard(id);
        const overflowButton = () => card(id)?._actionBin.child?.get_first_child()?.get_first_child();
        const overflowReady = () =>
            overflowButton()?.mapped && overflowButton().label === label &&
            card(id)._buttonBox.get_children().map(button => button.label).join('|') === 'Mark as read|Open|Reply';
        await waitForCheck('copy code: overflow chip above three app buttons', overflowReady, check);

        const actionAreaGone = () => {
            const message = card(id);
            return message && !message._buttonBox && !message._actionBin.child && !message._actionBin.visible;
        };
        await send('No code here', [], id);
        await waitForCheck('copy code: removing overflow and app actions detaches the stack and empty stock row',
            actionAreaGone, check);
        await send(body, [], id);
        await expandCard(id);
        await waitForCheck('copy code: stock recreates an inline row for the next chip', () => {
            const message = card(id);
            const button = message?._buttonBox?.get_first_child();
            return button?.mapped && button.label === label && message._actionBin.child === message._buttonBox;
        }, check);
        daemon._notifications.get(id).body = 'No code here';
        await waitForCheck('copy code: removing the last inline chip detaches the empty row', actionAreaGone, check);

        await send(body, threeActions, id);
        await expandCard(id);
        await waitForCheck('copy code: overflow is visible after recreating the action area', overflowReady, check);

        overflowButton().emit('clicked', 1);
        copied = true;
        check('copy code: copied to the clipboard', await clipboardText() === code);
        await waitForCheck('copy code: action dismissed the notification', () => !daemon._notifications.has(id), check);
        await wait(250);
        const {pinned, recent} = getClipboardEntries();
        check('copy code: clipboard history and pins exclude the code',
            [...pinned, ...recent].every(entry => entry.text !== code));

        const order = await send('Your order #48291375 has shipped', appActions);
        ids.push(order);
        await waitForCheck('copy code: order notification keeps both app buttons without a chip', () => {
            const notification = daemon._notifications.get(order);
            const record = feature._notifications.get(notification);
            const buttons = card(order)?._buttonBox?.get_children();
            return record?.idle === 0 && buttons?.map(button => button.label).join('|') === 'Mark as read|Open' &&
                notification.actions.length === 2;
        }, check);

        const plain = 'Not a code';
        const put = text => {
            ignoreNextCopy(text);
            clipboard.set_text(St.ClipboardType.CLIPBOARD, text);
        };
        const scanned = id => poll(() => feature._notifications.get(daemon._notifications.get(id))?.idle === 0, 4000, 20);
        put(plain);
        await phoneCopyButtons(tray, clipboardText, getClipboardEntries, check);
        put(plain);
        const manual = await send('551204 is your verification code', []);
        ids.push(manual);
        await scanned(manual);
        check('copy code: nothing is copied by itself by default', await clipboardText() === plain);
        settings.set_boolean('notification-auto-copy-code', true);
        const auto = await send('663315 is your verification code', []);
        ids.push(auto);
        await scanned(auto);
        check('copy code: a new code is copied by itself and its notification stays',
            await clipboardText() === '663315' && daemon._notifications.has(auto));
        await wait(250);
        const entries = getClipboardEntries();
        check('copy code: history leaves out an automatic copy',
            [...entries.pinned, ...entries.recent].every(entry => entry.text !== '663315'));
        put(plain);
        const again = await send('Reminder: 663315 is your verification code', []);
        ids.push(again);
        await scanned(again);
        check('copy code: the same code is not copied by itself twice', await clipboardText() === plain);
        await send('774426 is your verification code', [], again);
        // poll() doesn't await its predicate, so read the clipboard here.
        const deadline = GLib.get_monotonic_time() + 4000000;
        let text = await clipboardText();
        while (text !== '774426' && GLib.get_monotonic_time() < deadline) {
            await wait(20);
            text = await clipboardText();
        }
        check('copy code: a new code in the same notification is copied', text === '774426');
        put(plain);
        feature.disable();
        feature._autoCopied._times.clear();
        feature.enable();
        await scanned(auto);
        check('copy code: codes already in the tray are left alone', await clipboardText() === plain);
    } finally {
        if (savedAuto)
            settings.set_value('notification-auto-copy-code', savedAuto);
        else
            settings.reset('notification-auto-copy-code');
        menu.close({animate: false});
        for (const id of ids)
            daemon._notifications.get(id)?.destroy();
        if (copied) {
            if (savedClipboard)
                ignoreNextCopy(savedClipboard);
            clipboard.set_text(St.ClipboardType.CLIPBOARD, savedClipboard ?? '');
            await clipboardText();
        }
    }
}

export {notificationCopyCode};

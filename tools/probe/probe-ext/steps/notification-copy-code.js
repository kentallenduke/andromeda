import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {featureReady, paintFrame, poll, probeDesktop, wait, waitForCheck} from '../common.js';

async function notificationCopyCode(ext, check) {
    const tray = await featureReady(ext, 'notifications');
    const feature = await featureReady(ext, 'notification-copy-code');
    const history = await featureReady(ext, 'clipboard');
    await history._pinsLoaded;
    const {getClipboardEntries, ignoreNextCopy} = await import(`file://${ext.path}/features/clipboard.js`);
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
    } finally {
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

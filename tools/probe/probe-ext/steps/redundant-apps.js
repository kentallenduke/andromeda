import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {featureReady, poll} from '../common.js';

async function redundantApps(ext, check) {
    const tray = Main.messageTray;
    const owner = {};
    const notices = [];
    const localSendTitle = "You don't need LocalSend";
    const gsconnectTitle = "You don't need GSConnect";
    const record = (_source, notice) => {
        if (notice.title === localSendTitle || notice.title === gsconnectTitle)
            notices.push(notice);
    };
    const watch = (_tray, source) => {
        if (source.title !== 'Swoop Share')
            return;
        for (const notice of source.notifications)
            record(source, notice);
        source.connectObject('notification-added', record, owner);
    };
    tray.connectObject('source-added', watch, owner);
    for (const source of tray.getSources())
        watch(tray, source);

    try {
        const feature = await featureReady(ext, 'redundant-apps');
        const settings = ext.stateObj.getSettings();
        const notifiedKey = 'redundant-apps-notified';
        const recordedBoth = () => settings.get_strv(notifiedKey).sort().join(',') === 'gsconnect,localsend';
        const startupChecked = await poll(() =>
            !Main.layoutManager._startingUp && !feature._startupId && notices.length > 0, 15_000, 50);
        const localSendNotices = notices.filter(notice => notice.title === localSendTitle);
        const gsconnectNotices = notices.filter(notice => notice.title === gsconnectTitle);
        const gsconnect = Main.extensionManager.lookup('gsconnect@andyholmes.github.io');
        check('redundant apps: one LocalSend notification', startupChecked && localSendNotices.length === 1);
        check('redundant apps: one GSConnect notification for a disabled extension',
            startupChecked && gsconnect && !gsconnect.enabled && gsconnectNotices.length === 1);
        check('redundant apps: GSConnect offers Open Extensions',
            gsconnectNotices[0]?.actions.map(action => action.label).join(',') === 'Open Extensions');
        // The headless session can leave the second banner queued.
        for (const notice of notices)
            notice.acknowledged = true;
        check('redundant apps: both acknowledged notifications recorded', recordedBoth());

        const source = notices[0]?.source;
        feature.disable();
        const removed = source && !tray.getSources().includes(source);
        feature.enable();
        check('redundant apps: disable removes the source', removed);
        check('redundant apps: re-enable checks again without a second notification',
            !!feature._startupId && await poll(() => !feature._startupId, 15_000, 50) &&
            notices.length === 2 && recordedBoth());
    } finally {
        tray.disconnectObject(owner);
        for (const source of tray.getSources())
            source.disconnectObject(owner);
    }
}

export {redundantApps};

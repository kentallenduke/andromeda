import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {UpdateNoticeFeature} from '../../features/updateNotice.js';

export async function updateNotice(ext, check, {featureReady, poll}) {
    const active = await featureReady(ext, 'update-notice');
    if (!await poll(() => !Main.layoutManager._startingUp && !active._postId, 6000))
        throw new Error('Timed out waiting for the startup update notice check');

    const {metadata, _settings: settings} = ext.stateObj;
    const runningVersion = String(metadata['version-name'] ?? metadata.version ?? '');
    const key = 'last-run-version';
    const savedVersion = settings.get_user_value(key);
    const olderVersion = 'probe-previous-version';
    const feature = new UpdateNoticeFeature(ext.stateObj, settings);
    const previousSources = new Set(Main.messageTray.getSources());
    const notices = () => Main.messageTray.getSources().filter(source => !previousSources.has(source))
        .flatMap(source => source.notifications.filter(item => item.title === 'Andromeda was updated'));

    try {
        settings.set_string(key, olderVersion);
        feature.enable();
        check('update notice: waits before posting and remembering', settings.get_string(key) === olderVersion &&
            notices().length === 0);
        const posted = await poll(() => notices().length > 0, 5000, 50);
        const [notification, duplicate] = notices();
        check('update notice: one Andromeda was updated notification', posted && !duplicate &&
            notification.source.title === 'Andromeda' && notification.urgency === MessageTray.Urgency.NORMAL &&
            !notification.isTransient && !notification.resident);
        check('update notice: Whats New and Dismiss actions',
            notification?.actions.map(action => action.label).join('|') === "What's New|Dismiss");
        check('update notice: remembers the running version when posted', settings.get_string(key) === runningVersion);
        notification?.actions.find(action => action.label === 'Dismiss')?.activate();
        check('update notice: Dismiss removes the notification', notices().length === 0);
        feature.enable();
        check('update notice: checking the same version again stays silent', !feature._postId && notices().length === 0);
    } finally {
        feature.disable();
        if (savedVersion)
            settings.set_value(key, savedVersion);
        else
            settings.reset(key);
    }
}

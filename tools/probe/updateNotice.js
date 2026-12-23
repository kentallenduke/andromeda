import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {UpdateNoticeFeature} from '../../features/updateNotice.js';
import {runningCommit} from '../../lib/buildLabel.js';

export async function updateNotice(ext, check, {featureReady, poll}, sameVersion) {
    const active = await featureReady(ext, 'update-notice');
    if (!await poll(() => !Main.layoutManager._startingUp && !active._postId, 6000))
        throw new Error('Timed out waiting for the startup update notice check');

    const {metadata, _settings: settings} = ext.stateObj;
    const runningVersion = String(metadata['version-name'] ?? metadata.version ?? '');
    const runningRelease = Number(metadata.version) || 0;
    // Source checkouts have no build-info.json.
    const fixtureCommit = sameVersion && !runningCommit ? 'a'.repeat(40) : undefined;
    const commit = runningCommit ?? fixtureCommit;
    const runningBuild = commit ? `${runningVersion} ${commit}` : runningVersion;
    const key = 'last-run-version';
    const releaseKey = 'last-run-release';
    const savedBuild = settings.get_user_value(key);
    const savedRelease = settings.get_user_value(releaseKey);
    const olderCommit = (commit?.[0] === 'a' ? 'b' : 'a').repeat(40);
    const olderBuild = sameVersion ? `${runningVersion} ${olderCommit}` : 'probe-previous-version';
    const olderRelease = runningRelease - 1;
    const feature = new UpdateNoticeFeature(ext.stateObj, settings, fixtureCommit);
    const previousSources = new Set(Main.messageTray.getSources());
    const notices = () => Main.messageTray.getSources().filter(source => !previousSources.has(source))
        .flatMap(source => source.notifications.filter(item => item.title === 'Update installed'));

    try {
        settings.set_string(key, olderBuild);
        settings.set_int(releaseKey, olderRelease);
        feature.enable();
        check('update notice: waits before posting and remembering', settings.get_string(key) === olderBuild &&
            settings.get_int(releaseKey) === olderRelease && notices().length === 0);
        const posted = await poll(() => notices().length > 0, 5000, 50);
        const [notification, duplicate] = notices();
        check('update notice: one Update installed notification', posted && !duplicate &&
            notification.source.title === 'Andromeda' && notification.urgency === MessageTray.Urgency.NORMAL &&
            !notification.isTransient && !notification.resident);
        check('update notice: Whats New and Dismiss actions',
            notification?.actions.map(action => action.label).join('|') === "What's New|Dismiss");
        if (sameVersion && runningVersion.startsWith('nightly-'))
            check('update notice: a changed commit shows nine characters',
                notification?.body === `${runningVersion} · ${commit.slice(0, 9)}`);
        check('update notice: remembers the running build and release when posted',
            settings.get_string(key) === runningBuild && settings.get_int(releaseKey) === runningRelease);
        notification?.actions.find(action => action.label === 'Dismiss')?.activate();
        check('update notice: Dismiss removes the notification', notices().length === 0);
        feature.enable();
        check('update notice: checking the same build again stays silent', !feature._postId && notices().length === 0);
    } finally {
        feature.disable();
        if (savedBuild)
            settings.set_value(key, savedBuild);
        else
            settings.reset(key);
        if (savedRelease)
            settings.set_value(releaseKey, savedRelease);
        else
            settings.reset(releaseKey);
    }
}

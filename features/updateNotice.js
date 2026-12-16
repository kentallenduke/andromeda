import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {io} from '../lib/appColors.js';
import {runningCommit} from '../lib/buildLabel.js';
import {launchTips} from '../lib/tipsLauncher.js';
import {updateNotice, updateNoticeBody} from '../lib/updateNotice.js';
import {RELEASES} from '../lib/whatsNew.js';

const LAST_RUN_VERSION = 'last-run-version';

export class UpdateNoticeFeature {
    constructor(extension, settings, commit = runningCommit) {
        this._extension = extension;
        this._settings = settings;
        this._runningCommit = commit;
        this._whatsNew = launchTips.whatsNew(extension, settings, {GLib, io, logError});
        this._postId = 0;
        this._source = null;
    }

    enable() {
        const {metadata} = this._extension;
        const runningVersion = String(metadata['version-name'] ?? metadata.version ?? '');
        const commit = this._runningCommit;
        const runningBuild = runningVersion && commit ? `${runningVersion} ${commit}` : runningVersion;
        const lastBuild = this._settings.get_string(LAST_RUN_VERSION);
        // First-run setup commits its settings before it turns on the runtime.
        const setupStage = this._extension._setupGate ? 'ready' : this._settings.get_string('setup-stage');
        const {notify, remember} = updateNotice(lastBuild, runningBuild, setupStage);
        if (!notify) {
            if (remember)
                this._settings.set_string(LAST_RUN_VERSION, runningBuild);
            return;
        }

        const body = updateNoticeBody(lastBuild, runningVersion, commit, RELEASES);
        if (Main.layoutManager._startingUp) {
            Main.layoutManager.connectObject('startup-complete', () => {
                Main.layoutManager.disconnectObject(this);
                this._queueNotice(runningBuild, body);
            }, this);
        } else {
            this._queueNotice(runningBuild, body);
        }
    }

    _queueNotice(runningBuild, body) {
        this._postId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
            this._postId = 0;
            this._postNotice(runningBuild, body);
            return GLib.SOURCE_REMOVE;
        });
    }

    _postNotice(runningBuild, body) {
        const icon = Gio.icon_new_for_string(`${this._extension.path}/icons/andromeda-app-about.svg`);
        const source = this._source = new MessageTray.Source({title: 'Andromeda', icon});
        source.connectObject('destroy', () => { this._source = null; }, this);
        const notification = new MessageTray.Notification({source, title: 'Update installed',
            body, gicon: icon, urgency: MessageTray.Urgency.NORMAL,
            isTransient: false, resident: false});
        const openWhatsNew = () => this._whatsNew.open();
        notification.connectObject('activated', openWhatsNew, this);
        // MessageTray dismisses non-resident notifications after activation or an action.
        notification.addAction("What's New", openWhatsNew);
        notification.addAction('Dismiss', () => {});
        Main.messageTray.add(source);
        source.addNotification(notification);
        this._settings.set_string(LAST_RUN_VERSION, runningBuild);
    }

    disable() {
        Main.layoutManager.disconnectObject(this);
        if (this._postId)
            GLib.source_remove(this._postId);
        this._postId = 0;
        this._whatsNew.cancel();
        if (this._source)
            this._source.destroy();
    }
}

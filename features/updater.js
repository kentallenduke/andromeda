import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {io} from '../lib/appColors.js';
import {launchTips} from '../lib/tipsLauncher.js';
import {readBuildCommit, runUpdateWorker, selectedUpdateSource, UpdateState, updateReceiveGate,
    updateReleasesFile, updateWorkerAvailable} from '../lib/updateState.js';
import {andromedaUpdatePhase, updateChipView} from '../lib/updateView.js';
import {RUNNING_BUILD_PATH, RUNNING_BUILD_XML} from '../lib/updateSession.js';
import {UPDATE_ROLE, UpdatePill, updatePills} from './updatePill.js';

const CHECK_INTERVAL = 60 * 60;
const unixTime = () => Math.floor(GLib.get_real_time() / 1e6);

// Locking drops the feature instance while the same Shell and worker keep running.
const sessions = new Map();

export class UpdaterFeature extends UpdatePill {
    constructor(extension, settings) {
        super(UPDATE_ROLE);
        this._extension = extension;
        this._settings = settings;
        this._whatsNew = launchTips.whatsNew(extension, settings, {GLib, io, logError});
        this._initializeSource = 0;
    }

    enable() {
        const {path} = this._extension;
        if (!sessions.has(path))
            sessions.set(path, {runningCommit: readBuildCommit(path),
                version: String(this._extension.metadata['version-name'] ?? this._extension.metadata.version ?? ''),
                firstCheckAt: unixTime() + 60});
        this._session = sessions.get(path);
        // Preferences can start after Meson has replaced build-info.json on disk.
        this._runningBuild = Gio.DBusExportedObject.wrapJSObject(RUNNING_BUILD_XML, {
            GetRunningBuild: () => [this._session.runningCommit ?? '', this._session.version],
        });
        this._runningBuild.export(Gio.DBus.session, RUNNING_BUILD_PATH);
        const cancellable = this._cancellable = new Gio.Cancellable();
        // Forking the worker is expensive in Shell. Keep it off the unlock path.
        this._initializeSource = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 3, () => {
            this._initializeSource = 0;
            this._initialize(cancellable).catch(error => {
                if (!cancellable.is_cancelled())
                    logError(error, 'Andromeda updater could not start');
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    async _initialize(cancellable) {
        if (updateWorkerAvailable())
            await runUpdateWorker('reconcile', {cancellable});
        if (cancellable.is_cancelled())
            return;
        const {path} = this._extension;
        const {enabled} = await updateReceiveGate(path, cancellable);
        if (cancellable.is_cancelled() || !enabled)
            return;

        if (!this._session.clearedLater) {
            this._settings.reset('update-later');
            this._session.clearedLater = true;
        }
        this._state = new UpdateState(snapshot => this._refresh(snapshot));
        const buildInfo = Gio.File.new_for_path(path).get_child('build-info.json');
        this._buildMonitor = buildInfo.monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, null);
        this._buildMonitor.connectObject('changed', () => this._refresh(), this);
        this._settings.connectObject('changed::update-later', () => this._refresh(),
            'changed::update-channel', () => this._refresh(),
            'changed::update-branch', () => this._refresh(),
            'changed::update-auto-check', () => this._scheduleCheck(),
            'changed::update-last-check', () => this._scheduleCheck(), this);
        this._enablePill();
        updatePills.subscribe(this, key => {
            if (key === 'fedoraReady')
                this._refresh();
        });
        this._refresh();
        await this._session.checking;
        if (!cancellable.is_cancelled())
            this._scheduleCheck();
    }

    _clearCheck() {
        if (this._checkSource)
            GLib.source_remove(this._checkSource);
        this._checkSource = 0;
    }

    _scheduleCheck() {
        this._clearCheck();
        const session = this._session;
        if (!this._state || session.checking || !this._settings.get_boolean('update-auto-check'))
            return;
        // If the worker couldn't write the timestamp, wait an hour before retrying.
        const last = Math.max(this._settings.get_int64('update-last-check'), session.attemptedAt ?? 0);
        const due = session.firstCheckAt ?? last + CHECK_INTERVAL;
        this._checkSource = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT,
            Math.max(1, Math.min(0xffffffff, due - unixTime())), () => {
                this._checkSource = 0;
                if (unixTime() < due) {
                    this._scheduleCheck();
                    return GLib.SOURCE_REMOVE;
                }
                const cancellable = this._cancellable;
                session.checking = runUpdateWorker('check', {cancellable}).catch(error => {
                    if (!cancellable.is_cancelled())
                        logError(error);
                }).finally(() => {
                    session.checking = null;
                    if (!cancellable.is_cancelled()) {
                        session.firstCheckAt = null;
                        session.attemptedAt = unixTime();
                        this._scheduleCheck();
                    }
                });
                return GLib.SOURCE_REMOVE;
            });
    }

    _refresh(snapshot) {
        if (!this._state)
            return;
        snapshot ??= this._state.read();
        this._snapshot = snapshot;
        const {dismissedFailure, runningCommit} = this._session;
        const buildCommit = readBuildCommit(this._extension.path);
        const options = {...selectedUpdateSource(this._settings),
            laterTarget: this._settings.get_string('update-later'), dismissedFailure};
        updatePills.publish('andromeda', andromedaUpdatePhase(snapshot, runningCommit, buildCommit, options));
        this._view = updateChipView(snapshot, runningCommit, buildCommit, {...options, fedoraReady: updatePills.fedoraReady});
        this._syncPill();
    }

    _activate(id, target) {
        if (!this._cardOpen)
            return;
        if (id === 'dismiss') {
            this._session.dismissedFailure = {target: this._snapshot.target, failedAt: this._snapshot.failedAt};
            this._refresh();
        } else if (id === 'later') {
            const hideTarget = this._snapshot.phase === 'available' && this._view.card.actions.some(action => action.id === 'start');
            const {runningCommit} = this._session;
            const buildCommit = hideTarget ? readBuildCommit(this._extension.path) : null;
            const logoutPending = Boolean(runningCommit && buildCommit && runningCommit !== buildCommit);
            this._closeCard(true, !hideTarget || logoutPending);
            if (hideTarget)
                this._settings.set_string('update-later', this._snapshot.target);
        } else if (id === 'whats-new' || id === 'about') {
            this._closeCard();
            if (id === 'whats-new')
                this._openWhatsNew();
            else
                this._whatsNew.openAbout();
        } else if (id === 'logout') {
            this._closeCard();
            const actions = SystemActions.getDefault();
            if (actions.canLogout) {
                actions.activateLogout();
            } else {
                // Quick Settings uses the session manager directly when Shell hides Sign out.
                Main.overview.hide();
                actions._session.LogoutAsync(0).catch(logError);
            }
        } else {
            const cancellable = this._cancellable;
            runUpdateWorker(id, {target, cancellable}).then(ok => {
                if (!ok && !cancellable.is_cancelled())
                    this._refresh();
            }).catch(error => {
                if (!cancellable.is_cancelled())
                    logError(error);
            });
        }
    }

    _openWhatsNew() {
        const releasesPath = this._snapshot?.phase === 'available' ?
            updateReleasesFile(this._snapshot.target, this._state.directory) : null;
        return this._whatsNew.open(releasesPath);
    }

    disable() {
        if (this._initializeSource) {
            GLib.source_remove(this._initializeSource);
            this._initializeSource = 0;
        }
        this._runningBuild?.unexport();
        this._runningBuild = null;
        this._cancellable?.cancel();
        this._clearCheck();
        this._whatsNew.cancel();
        this._settings.disconnectObject(this);
        this._buildMonitor?.disconnectObject(this);
        this._buildMonitor?.cancel();
        this._buildMonitor = null;
        this._state?.destroy();
        this._state = null;
        this._snapshot = null;
        updatePills.unsubscribe(this);
        this._disablePill();
        // The user's systemd unit keeps running across extension teardown and screen lock.
    }
}

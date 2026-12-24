import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {OsUpdatesFeature} from '../../features/osUpdates.js';
import {QuickShareChip} from '../../features/quickSharePanelBase.js';
import {updatePills} from '../../features/updatePill.js';
import {io} from '../../lib/appColors.js';
import {DNF_NAME, DNF_PATH} from '../../lib/dnf5.js';
import {OS_UPDATES_DISMISSED, OS_UPDATES_ENABLED, OS_UPDATES_INTERFACE, OS_UPDATES_LATER,
    OS_UPDATES_PATH} from '../../lib/osUpdates.js';
import {checkPillFillsBar} from './quickShare.js';

export async function osUpdates(ext, check, {paintFrame, poll, shot, probeScale}) {
    const address = GLib.getenv('PROBE_DNF_BUS');
    const stateDirectory = GLib.getenv('PROBE_DNF_STATE');
    const updaterDir = GLib.getenv('ANDROMEDA_UPDATE_STATE_DIR');
    const runtime = GLib.get_user_runtime_dir();
    if (!address?.startsWith(`unix:path=${runtime}/dnf-bus,guid=`) ||
        stateDirectory !== `${runtime}/dnf-state/offline` || !updaterDir ||
        GLib.getenv('ANDROMEDA_UPDATE_WORKER') !== '/usr/bin/true')
        throw new Error('OS updates requires isolated daemon and updater fixtures');
    const extension = ext.stateObj;
    const config = extension._settings;
    check('OS updates: registry startup has the real daemon disabled', !config.get_boolean(OS_UPDATES_ENABLED) &&
        !extension._features.get('os-updates')?._client);
    const settings = new Gio.Settings({settings_schema: config.settings_schema, backend: Gio.memory_settings_backend_new()});
    const bus = await new Promise((resolve, reject) => {
        Gio.DBusConnection.new_for_address(address, Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT |
            Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, null, null, (_source, result) => {
            try {
                resolve(Gio.DBusConnection.new_for_address_finish(result));
            } catch (error) {
                reject(error);
            }
        });
    });
    const call = (connection, name, path, iface, method, args = null) =>
        io(connection, 'call', 'call_finish', name, path, iface, method, args, null, Gio.DBusCallFlags.NO_AUTO_START, 5000, null);
    const control = (method, args = null) => call(bus, DNF_NAME, DNF_PATH, 'org.andromeda.FakeDnf5', method, args);
    const scenario = data => control('SetScenario', new GLib.Variant('(s)', [JSON.stringify(data)]));
    const calls = async () => (await control('GetCalls')).deep_unpack()[0];
    const sessionCall = (method, args = null) =>
        call(Gio.DBus.session, 'org.gnome.Shell', OS_UPDATES_PATH, OS_UPDATES_INTERFACE, method, args);
    const activate = id => sessionCall('Activate', new GLib.Variant('(s)', [id]));
    const about = async () => JSON.parse((await sessionCall('GetState')).get_child_value(0).get_string()[0]);
    let metered = false;
    let detailsOpened = false;
    class ProbeUpdates extends OsUpdatesFeature {
        _systemBus() { return Promise.resolve(bus); }
        _stateDirectory() { return stateDirectory; }
        _packagesDirectory() { return `${GLib.path_get_dirname(stateDirectory)}/packages`; }
        _networkState() { return {available: true, metered}; }
        _reboot() { return call(bus, 'org.gnome.SessionManager', '/org/gnome/SessionManager', 'org.gnome.SessionManager', 'Reboot'); }
        _openSoftware() {
            detailsOpened = true;
            return Promise.resolve();
        }
    }
    const timing = {status: 0.1, firstCheck: 120, interval: 21600, settle: 0.15, foreignIdle: 1.5, foreignGrace: 0.5, packages: 0.65};
    const file = Gio.File.new_for_path(`${updaterDir}/state.json`);
    const savedState = file.query_exists(null) ? file.load_contents(null)[1] : null;
    const savedLater = config.get_string('update-later');
    const savedChannel = config.get_string('update-channel');
    const barSize = config.get_string('bar-size');
    let os;
    let shareChip;
    let source;
    let child;
    let restoreScale;
    let savedRunningCommit;
    const andromeda = extension._features.get('updater');
    const overflow = extension._features.get('panel-overflow');
    const andromedaChip = phase => GLib.file_set_contents(file.get_path(), JSON.stringify({
        schema: 1, phase, percent: 34, channel: 'branch', branch: 'master', target: 'b'.repeat(40), changes: [],
    }));
    const start = () => {
        os = new ProbeUpdates(extension, settings, timing);
        os.enable();
    };
    const expect = async (label, predicate, timeout = 4000) => {
        const result = await poll(predicate, timeout);
        check(`OS updates: ${label}`, Boolean(result));
        if (!result)
            throw new Error(`OS updates: ${label}`);
    };
    const chip = label => os._chipLabel?.text === label && os._chip?.mapped && os._chip.reactive;
    const still = pill => pill?.mapped && pill.opacity === 255 && pill.get_paint_opacity() === 255 &&
        !pill.get_transition('opacity') && !pill.container.get_transition('width') && !pill.container.clip_to_allocation;
    const labelFits = label => {
        if (!label.mapped || !label.has_allocation())
            return false;
        const [width, height] = label.allocation.get_size();
        return width + 1 >= label.get_preferred_width(-1)[1] &&
            height + 1 >= label.get_preferred_height(width)[1] && !label.clutter_text.get_layout().is_ellipsized();
    };
    const milliseconds = () => GLib.get_monotonic_time() / 1000;
    const wait = async ms => {
        const deadline = milliseconds() + ms;
        await poll(() => milliseconds() >= deadline, ms + 100);
    };
    const actions = () => os._card.actions.get_children().map(button => button.label).join('|');
    const open = async (label, title, buttons) => {
        await expect(`${label} pill is visible`, () => chip(label));
        os._openCard();
        await expect(`${title} card and actions`, () => os._cardOpen && os._card.actor.mapped &&
            os._card.actor.opacity === 255 && os._card.actor.has_allocation() && os._card.title.text === title && actions() === buttons);
        await paintFrame();
    };
    const ordered = () => {
        const children = Main.panel._rightBox.get_children();
        const index = children.indexOf(andromeda._chip?.container);
        return index >= 0 && children[index + 1] === os._chip?.container &&
            children[index + 2] === shareChip.container && children[index + 3] === Main.panel.statusArea.quickSettings.container;
    };

    try {
        const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
        if (requested !== 1) {
            const layoutMode = Number.isInteger(requested) && requested > 1 ? 2 : null;
            restoreScale = await probeScale(check, requested, false, layoutMode);
            check('OS updates: requested scale is active', Math.abs(restoreScale?.scale - requested) < 0.01);
        }
        const textScale = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).get_double('text-scaling-factor');
        check('OS updates: requested text scale is active', textScale === Number(GLib.getenv('PROBE_TEXT_SCALE') || 1));
        await expect('Andromeda worker is isolated and initialized', () => andromeda?._state);
        savedRunningCommit = andromeda._session.runningCommit;
        config.reset('update-later');
        // The staged Andromeda update below is a branch build; other channels ignore it.
        config.set_string('update-channel', 'branch');
        andromedaChip('idle');

        start();
        await expect('private daemon is connected and the missing offline folder is watched via its parent',
            () => os._client && os._watched?.get_path() === GLib.path_get_dirname(stateDirectory));
        check('OS updates: a missing package database has no monitor', !os._packagesMonitor);
        await control('RewritePackages');
        const {short, full} = os._names;
        await activate('check');
        await open(`Update ${short}`, 'Update available', 'Details|Later|Update');
        check('OS updates: Settings reads the same offer', (await about()).title === `${full} update available`);
        await activate('details');
        check('OS updates: Details uses the shared action handler', detailsOpened);
        await shot('os-updates-available', os._card.actor);
        const {statusArea, _rightBox} = Main.panel;
        shareChip = new QuickShareChip(0, '', true);
        shareChip.add_child(new St.Label({text: 'Swoop Share'}));
        Main.panel.addToStatusArea('andromeda-probe-swoop-share', shareChip,
            _rightBox.get_children().indexOf(statusArea.quickSettings.container), 'right');
        andromedaChip('available');
        await expect('Andromeda arriving second stays beside Fedora with Swoop Share in the bar', ordered);
        andromeda._openCard();
        check('OS updates: opening Andromeda closes Fedora', andromeda._cardOpen && !os._cardOpen && !os._card.actor.visible);
        os._openCard();
        check('OS updates: opening Fedora closes Andromeda', os._cardOpen && !andromeda._cardOpen && !andromeda._card.actor.visible);
        os._activate('later');
        await expect('Later removes only Fedora', () => !os._chip && andromeda._chip);
        check('OS updates: Later leaves Settings available', (await about()).title === `${full} update available`);
        settings.reset(OS_UPDATES_LATER);
        await expect('Fedora arriving second stays beside Andromeda with Swoop Share in the bar', ordered);
        shareChip.destroy();
        shareChip = null;

        config.set_string('bar-size', 'compact');
        await expect('both compact pills finish their arrival at full opacity', () => still(andromeda._chip) && still(os._chip));
        await paintFrame();
        checkPillFillsBar(check, 'OS updates: Fedora fits the compact bar', os._chip, config);
        checkPillFillsBar(check, 'OS updates: Andromeda fits the compact bar', andromeda._chip, config);
        for (const feature of [andromeda, os]) {
            const label = feature._chipLabel;
            check('OS updates: compact bar label fits', labelFits(label));
        }
        await shot('os-updates-both-compact', Main.panel, 12);
        config.set_string('bar-size', barSize);

        metered = true;
        os._refresh();
        await open(`Update ${short}`, 'Update available', 'Details|Later|Update Anyway');
        check('OS updates: metered card gives the download size',
            os._card.body.text.endsWith(`This connection is metered, and the download is ${GLib.format_size(1_700_000_000)}.`));
        await scenario({holdDownload: true});
        os._activate('start');
        await open(`${short} 34%`, 'Downloading updates', '');
        check('OS updates: no action row or spacing while downloading', !os._card.actions.visible &&
            os._chipWidthLabel.text === `${short} 100%`);
        await shot('os-updates-downloading', os._card.actor);
        const session = os._session;
        const transactionCalls = (await calls()).do_transaction;
        os.disable();
        check('OS updates: disable removes the monitor, export, card and chip during a download',
            !os._monitor && !os._export && !os._card && !os._chip && !session.listeners.size);
        await control('AdvanceDownload');
        await expect('the running download tracks progress with the feature disabled', () => session.percent === 56);
        start();
        await expect('reenable keeps the download and its timing and exact percent',
            () => os._session === session && chip(`${short} 56%`));
        check('OS updates: reenable watches an existing package database', Boolean(os._packagesMonitor));
        check('OS updates: reenable does not start another download', (await calls()).do_transaction === transactionCalls);
        await control('FinishDownload');
        await open('Restart to update', 'Ready to install', 'Later|Restart');
        check('OS updates: ready count comes from the transaction file',
            os._card.body.text === 'Your computer restarts to install 281 updates. Save your work first.');
        await shot('os-updates-ready', os._card.actor);

        andromedaChip('building');
        await expect('restart is withheld during Andromeda builds', () => actions() === 'Later' &&
            os._card.body.text === "Andromeda is updating. You can restart when it's done.");
        andromeda.disable();
        try {
            check('OS updates: removing the updater during lock preserves the busy restart guard',
                updatePills.andromeda === 'busy' && actions() === 'Later' && !(await about()).sensitive);
        } finally {
            andromeda.enable();
        }
        await expect('Andromeda reads its state again', () => andromeda._state, 6000);
        andromeda._session.runningCommit = 'a'.repeat(40);
        andromedaChip('installed');
        await expect('combined restart shows both names and replaces the logout pill', () =>
            os._card.meta.text === `${full} and Andromeda` && !andromeda._chip && actions() === 'Later|Restart');
        await paintFrame();
        await shot('os-updates-combined', os._card.actor);
        os._activate('later');
        await expect('combined Later restores the Andromeda logout pill', () =>
            !os._chip && andromeda._chipLabel?.text === 'Log out to finish');
        settings.reset(OS_UPDATES_LATER);
        await open('Restart to update', 'Ready to install', 'Later|Restart');
        os._activate('restart');
        await expect('reboot cancel refreshes the prepared update', () => !os._session.restarting &&
            os._session.status.status === 'download-complete');
        let counts = await calls();
        check('OS updates: reboot cancel unschedules our update', counts.Reboot === 1 && counts.cancel_with_options === 1);

        await scenario({status: 'download-complete', scheduleError: true, invalidateOnSchedule: true});
        await activate('restart');
        await expect('failed scheduling reads the now-available state', () => chip(`Update ${short}`));
        counts = await calls();
        check('OS updates: failed scheduling never reboots', counts.schedule_for_next_boot === 2 && counts.Reboot === 1);

        await scenario({status: 'transaction-incomplete'});
        await open(`${short} update failed`, 'Update failed', 'Details|Try Again');
        await shot('os-updates-install-failed', os._card.actor);
        if (textScale === 1.25) {
            config.set_string('bar-size', 'compact');
            await paintFrame();
            await expect('at Large Text both longest pill labels fit after the bar settles', () => {
                const hidden = overflow?._hidden ?? [];
                const children = _rightBox.get_children();
                return andromeda._chipLabel?.text === 'Log out to finish' && os._chipLabel?.text === `${short} update failed` &&
                    [andromeda, os].every(feature => still(feature._chip) && labelFits(feature._chipLabel)) &&
                    hidden.every(item => children.indexOf(item) < children.indexOf(andromeda._chip.container));
            });
            await shot('os-updates-large-text', Main.panel, 12);
            config.set_string('bar-size', barSize);
        }
        os._activate('dismiss');
        await expect('dismissing an install failure records its file time and snoozes', () =>
            !os._chip && settings.get_string(OS_UPDATES_DISMISSED).startsWith('install:') && settings.get_int64(OS_UPDATES_LATER) > 0);
        check('OS updates: dismissed failure remains visible in Settings', (await about()).title === `${full} update failed`);
        settings.reset(OS_UPDATES_LATER);
        settings.reset(OS_UPDATES_DISMISSED);
        await scenario({keepStatus: true, downloadError: 'Download did not finish'});
        await open(`${short} update failed`, 'Update failed', 'Details|Try Again');
        const installFailure = os._view.key;
        os._activate('start');
        check('OS updates: Try Again alone never dismisses the install failure for good',
            settings.get_string(OS_UPDATES_DISMISSED) === '');
        await open(`${short} update failed`, 'Update failed', 'Details|Try Again');
        await expect('a later download failure replaces the retried install failure', () =>
            os._card.body.text === "The download didn't finish. You can try again now.");
        check('OS updates: Settings also shows the later download failure', (await about()).subtitle === os._card.body.text);
        await shot('os-updates-download-failed', os._card.actor);
        os._activate('dismiss');
        await expect('dismissing a download failure snoozes the available offer', () =>
            !os._chip && settings.get_string(OS_UPDATES_DISMISSED) === installFailure);
        settings.reset(OS_UPDATES_LATER);
        await expect('the dismissed install failure stays away', () => chip(`Update ${short}`));

        await scenario({foreignDownload: true});
        let before = (await calls()).do_transaction;
        await activate('start');
        await open('Downloading', 'Downloading updates', '');
        check('OS updates: waiting has no reserve, percent or progress in either view',
            !os._chipWidthLabel.visible && os._view.card.progress === null &&
            os._chip.accessible_name === `Downloading ${short} updates` && (await about()).subtitle === '');
        // The lock screen disables the feature too, and the wait goes on behind it.
        os._locked = () => true;
        os.disable();
        await control('FinishForeignDownload');
        await expect('an offline-folder event resolves the foreign download while disabled', () => !session.downloading);
        start();
        await expect('a foreign download is ready on reenable', () => chip('Restart to update'));
        check('OS updates: waiting for another downloader never started a transaction', (await calls()).do_transaction === before);

        await scenario({foreignDownload: true});
        await expect('another foreign download starts over', () => chip(`Update ${short}`));
        await control('WriteForeignPackage');
        await activate('start');
        await expect('the pill waits again', () => chip('Downloading'));
        os.disable();
        await expect('turning Andromeda off ends the wait', () => !session.downloading);
        await wait(1700);
        check('OS updates: nothing starts after Andromeda is off', (await calls()).do_transaction === before);
        start();

        await scenario({foreignDownload: true});
        await expect('an incomplete offline transaction is available again', () => chip(`Update ${short}`));
        await control('WriteForeignPackage');
        await activate('start');
        await expect('a fresh foreign package puts the pill into waiting', () => chip('Downloading'));
        await wait(750);
        await control('WriteForeignPackage');
        await wait(950);
        check('OS updates: a package write extends waiting past the original deadline',
            os._session.percent === null && (await calls()).do_transaction === before);
        await expect('the idle timer starts our own download', () => os._session.percent > 0);
        await expect('the fallback download becomes ready', () => chip('Restart to update'));
        check('OS updates: the idle fallback starts one transaction', (await calls()).do_transaction === before + 1);

        await scenario({downloadError: 'Signature verification failed', downloadFailureStatus: 'download-complete'});
        await expect('the next update offer is available', () => chip(`Update ${short}`));
        await activate('start');
        await expect('a failed download checks for an already-complete update first', () =>
            chip('Restart to update') && !session.downloadFailure);
        await scenario({downloadError: 'Signature verification failed', downloadFailureStatus: 'download-incomplete'});
        await expect('the offer returns after an external clear', () => chip(`Update ${short}`));
        before = (await calls()).do_transaction;
        await activate('start');
        await expect('a failed download waits if another downloader became active', () =>
            chip('Downloading') && session.status.status === 'download-incomplete');
        await control('FinishForeignDownload');
        await expect('the concurrent download completes without a failure pill', () =>
            chip('Restart to update') && !session.downloadFailure);
        check('OS updates: recovery did not start a second transaction', (await calls()).do_transaction === before + 1);
        await scenario({});

        await open(`Update ${short}`, 'Update available', 'Details|Later|Update Anyway');
        source = new MessageTray.Source({title: 'Software', icon: new Gio.ThemedIcon({name: 'org.gnome.Software'})});
        source._appId = 'org.gnome.Software';
        Main.messageTray.add(source);
        const notify = id => {
            const notification = new MessageTray.Notification({source, title: id});
            notification.id = id;
            source.addNotification(notification);
            return notification;
        };
        const suppressed = notify('updates-available');
        const other = notify('an-unrelated-notice');
        check('OS updates: only the Software update banner is suppressed and its notice stays in the list',
            suppressed.acknowledged && suppressed._andromedaOsUpdateSilenced && source.notifications.includes(suppressed) &&
            Main.messageTray._notification !== suppressed && !Main.messageTray._notificationQueue.includes(suppressed) &&
            (Main.messageTray._notification === other || Main.messageTray._notificationQueue.includes(other) || !other.acknowledged));
        os._activate('later');
        await expect('snoozed pill is absent', () => !os._chip);
        const stock = notify('updates-available');
        check('OS updates: when the pill is hidden, Software gets its usual banner',
            Main.messageTray._notification === stock || Main.messageTray._notificationQueue.includes(stock) || !stock.acknowledged);
        source.destroy();
        source = null;
        settings.reset(OS_UPDATES_LATER);

        child = Gio.Subprocess.new(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`,
            'org.gnome.AndromedaOsUpdatesProbe'], Gio.SubprocessFlags.NONE);
        const pid = Number(child.get_identifier());
        let window;
        if (!await poll(() => {
            window = global.get_window_actors().find(actor => actor.mapped &&
                actor.meta_window.get_pid() === pid)?.meta_window;
            return window;
        }, 5000))
            throw new Error('OS updates fullscreen fixture window did not map');
        await open(`Update ${short}`, 'Update available', 'Details|Later|Update Anyway');
        window.move_to_monitor(Main.layoutManager.primaryIndex);
        Main.activateWindow(window);
        window.make_fullscreen();
        await expect('fullscreen hides the pill and closes the card with unredirect released', () =>
            Main.layoutManager.primaryMonitor.inFullscreen && !os._chip && !os._card.actor.visible && !os._unredirectHeld);
        window.unmake_fullscreen();
        await expect('exit fullscreen restores only the pill', () => chip(`Update ${short}`) && !os._cardOpen);

        await scenario({emptyResolve: true});
        before = (await calls()).do_transaction;
        await activate('start');
        await expect('an empty resolve clears the offer', () => !os._chip && session.count === 0);
        check('OS updates: an empty resolve starts no download', (await calls()).do_transaction === before);
        await scenario({});
        await activate('check');
        await expect('a new offer appears for the installed-package monitor test', () => chip(`Update ${short}`));

        await scenario({count: 0});
        const lists = (await calls())['Rpm.list'];
        await control('RewritePackages');
        await expect('rewriting packages.toml schedules a check', () => session.packagesDue > 0);
        const firstDue = session.packagesDue;
        await wait(100);
        await control('RewritePackages');
        await expect('rewriting packages.toml again re-arms the debounce', () => session.packagesDue > firstDue);
        await wait(timing.packages * 1000 + 75);
        check('OS updates: the package database check defers on metered networks',
            (await calls())['Rpm.list'] === lists && chip(`Update ${short}`));
        metered = false;
        os._scheduleCheck();
        await expect('the deferred check clears updates installed outside Andromeda', () => !os._chip && session.count === 0);
        check('OS updates: repeated database writes coalesce into one check', (await calls())['Rpm.list'] === lists + 1);

        settings.set_boolean(OS_UPDATES_ENABLED, false);
        await expect('turning off removes the pill, checks, monitor and Settings export', () =>
            !os._chip && !os._checkSource && !os._monitor && !os._packagesMonitor && !os._export);
    } finally {
        os?.disable();
        shareChip?.destroy();
        source?.destroy();
        child?.force_exit();
        config.set_string('bar-size', barSize);
        config.set_string('update-later', savedLater);
        config.set_string('update-channel', savedChannel);
        if (savedRunningCommit !== undefined)
            andromeda._session.runningCommit = savedRunningCommit;
        if (savedState !== null)
            GLib.file_set_contents(file.get_path(), savedState);
        else if (file.query_exists(null))
            file.delete(null);
        await restoreScale?.();
        bus.close_sync(null);
    }
}

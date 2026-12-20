import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import Shell from 'gi://Shell';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {isUserSession} from '../lib/sessionMode.js';
import {choiceSettings, normalizeChoices, SetupDialog} from './setupDialog.js';
import {setupSoundTheme} from './soundTheme.js';
import {adminArgv} from '../lib/adminHelper.js';
import {whenStored} from '../lib/dconfStored.js';
import {io} from '../lib/appColors.js';
import {CHROMIUM_FLATPAK_ID, findFlatpakChromium} from '../lib/compatibility.js';
import {GSCONNECT_BUS_NAME} from '../lib/phoneConflict.js';
import {installStash, syncDesktop, syncFilesComputer} from '../lib/toteScripts.js';
import {recordInstalledFlatpaks, recordInstalledPackages} from '../lib/setupPackages.js';
import {othersSignedIn} from '../lib/otherSessions.js';

import {motionTime, STANDARD} from '../lib/motion.js';
import {cubicBezier} from '../lib/easing.js';

let notifiedThisRun = false;
const progressEase = cubicBezier(...STANDARD);
const STEP_FAILURES = {
    login: "The login screen wasn't set up",
    firewall: "The firewall wasn't opened",
    'wifi-direct': "Swoop Share fast transfers weren't set up",
    plymouth: "The boot animation wasn't set up",
    'flatpak-chromium': "Chromium wasn't installed",
};
const PACKAGE_NAMES = {chromium: 'Chromium', tesseract: 'Tesseract', 'nautilus-python': 'Nautilus Python', sshfs: 'SSHFS'};

const SetupButton = GObject.registerClass({GTypeName: 'AndromedaSetupButton'},
class SetupButton extends PanelMenu.Button {
    _init(text, openDialog) {
        super._init(0.0, 'Andromeda setup', true);
        this._openDialog = openDialog;
        // The pill fills the bar between its 6px CSS margins, like the other highlights (spec 120).
        const box = new St.BoxLayout({style_class: 'andromeda-setup-panel-pill',
            y_align: Clutter.ActorAlign.FILL});
        box.add_accessible_state(Atk.StateType.HORIZONTAL);
        box.add_child(new St.Icon({icon_name: 'computer-symbolic', icon_size: 16,
            y_align: Clutter.ActorAlign.CENTER}));
        this._label = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        box.add_child(this._label);
        this.add_child(box);
        this.setLabel(text);
    }

    setLabel(text) {
        this._label.text = text;
        this.accessible_name = text;
    }

    vfunc_event(event) {
        if ((event.type() === Clutter.EventType.BUTTON_PRESS && event.get_button() === Clutter.BUTTON_PRIMARY) ||
            event.type() === Clutter.EventType.TOUCH_BEGIN ||
            (event.type() === Clutter.EventType.KEY_PRESS &&
                [Clutter.KEY_Return, Clutter.KEY_space].includes(event.get_key_symbol()))) {
            this._openDialog();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }
});

export class SetupGate {
    constructor(extension, settings, pretend) {
        this._extension = extension;
        this.settings = settings;
        this._pretend = pretend;
        this._enabled = false;
        this._notificationIdle = 0;
        this._openTimeout = 0;
        this._operation = null;
    }

    get path() {
        return this._extension.path;
    }

    get dryRun() {
        return GLib.getenv('ANDROMEDA_SETUP_DRY_RUN') === '1';
    }

    get quickShareVisibility() {
        return this._extension.setupQuickShareVisibility;
    }

    enable() {
        this._enabled = true;
        this._panel = new SetupButton(this._entryLabel(), () => this._queueDialog());
        Main.panel.addToStatusArea('andromeda-setup', this._panel, 0, 'right');
        this.settings.connectObject('changed::setup-stage', () => this._syncStage(), this);
        if (!notifiedThisRun && Main.layoutManager._startingUp) {
            Main.layoutManager.connectObject('startup-complete', () => {
                Main.layoutManager.disconnectObject(this);
                this.syncSessionMode();
            }, this);
        }
        this.syncSessionMode();
    }

    syncSessionMode() {
        if (isUserSession(Main.sessionMode)) {
            this._panel?.show();
            if (this._panel && !Main.layoutManager._startingUp)
                this._queueNotification();
            return;
        }
        this._panel?.hide();
        if (this._openTimeout)
            GLib.source_remove(this._openTimeout);
        this._openTimeout = 0;
        // Keep real Applying work before turn-on and during setup reruns.
        if (this._operation?.started && !this._operation.dryRun &&
            (this._operation.dialog._rerun || this.settings.get_string('setup-stage') !== 'finished'))
            return;
        this._closeDialog();
    }

    _entryLabel() {
        return this.settings.get_string('setup-stage') === 'ready' ? 'Finish setup' : 'Set up Andromeda';
    }

    _syncStage() {
        if (this.settings.get_string('setup-stage') === 'finished') {
            this._panel?.destroy();
            this._panel = null;
            this._removeNotification();
        } else {
            this._panel?.setLabel(this._entryLabel());
        }
    }

    saveState(stage, choices) {
        if (!this.settings.set_string('setup-choices', JSON.stringify(normalizeChoices(choices))) ||
            !this.settings.set_string('setup-stage', stage))
            throw new Error('Could not save setup choices');
    }

    _queueNotification() {
        if (!this._enabled || notifiedThisRun || this._notificationIdle || !isUserSession(Main.sessionMode))
            return;
        this._notificationIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._notificationIdle = 0;
            if (this._enabled && isUserSession(Main.sessionMode) && !notifiedThisRun &&
                this.settings.get_string('setup-stage') !== 'finished') {
                const ready = this.settings.get_string('setup-stage') === 'ready';
                const notification = this._notify(ready ? 'Your Andromeda setup is ready'
                    : 'Finish setting up Andromeda', ready
                    ? 'Your choices are saved. Continue setup to turn on Andromeda.'
                    : 'Andromeda is installed but not turned on. Run setup to start using it.');
                notification.connectObject('activated', () => this._queueDialog(), this);
                notification.addAction('Not now', () => {});
                notification.addAction(ready ? 'Continue setup' : 'Start setup', () => this._queueDialog());
                this._source.addNotification(notification);
                notifiedThisRun = true;
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _notify(title, body) {
        this._removeNotification();
        const source = new MessageTray.Source({title: 'Andromeda', iconName: 'computer-symbolic'});
        this._source = source;
        source.connectObject('destroy', () => {
            if (this._source === source)
                this._source = null;
        }, this);
        Main.messageTray.add(source);
        return new MessageTray.Notification({source, title, body, urgency: MessageTray.Urgency.HIGH});
    }

    openRerun() {
        this._enabled = true;
        this._queueDialog(true);
    }

    _queueDialog(rerun = false) {
        const canOpen = () => (this.settings.get_string('setup-stage') === 'finished') === rerun;
        if (!this._enabled || !isUserSession(Main.sessionMode) || this._dialog || this._openTimeout ||
            !canOpen())
            return;
        this._openTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 25, () => {
            this._openTimeout = 0;
            if (!this._enabled || !isUserSession(Main.sessionMode) || !canOpen())
                return GLib.SOURCE_REMOVE;
            this._removeNotification();
            const dialog = new SetupDialog({stage: this.settings.get_string('setup-stage'),
                choices: this.settings.get_string('setup-choices'), rerun}, this, this._pretend);
            this._dialog = dialog;
            dialog.connectObject('destroy', () => {
                if (this._dialog !== dialog)
                    return;
                this._dialog = null;
                if (this._enabled && (dialog._page === 'done' || this.settings.get_string('setup-stage') === 'finished'))
                    this._extension.finishSetup(this);
            }, this);
            if (!dialog.open())
                dialog.destroy();
            return GLib.SOURCE_REMOVE;
        });
    }

    _active(operation) {
        return this._enabled && this._operation === operation && !operation.cancellable.is_cancelled();
    }

    _delay(operation, ms) {
        return new Promise(resolve => {
            const done = () => {
                operation.waits.delete(source);
                resolve();
                return GLib.SOURCE_REMOVE;
            };
            const source = ms === 0 ? GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, done)
                : GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, done);
            operation.waits.set(source, resolve);
        });
    }

    _endDelays(operation) {
        for (const [source, resolve] of operation.waits) {
            GLib.source_remove(source);
            resolve();
        }
        operation.waits.clear();
    }

    cancel() {
        const operation = this._operation;
        this._operation = null;
        if (!operation)
            return;
        operation.cancellable.cancel();
        operation.dialog._cancellable = null;
        operation.process?.force_exit();
        operation.process = null;
        this._stopMeter(operation);
        this._endDelays(operation);
        if (operation.cursorChanged && !operation.choicesWritten)
            this._restoreCursorTheme(operation.cursorChanged);
    }

    restart(dialog, retry = null) {
        if (this._operation)
            return;
        const choices = retry ? null : dialog._effectiveChoices();
        const dryRun = this.dryRun;
        const packages = retry ? retry.flatMap(item => item.packages) : dialog._pendingPackages();
        const firewall = dialog._firewallStep();
        const retrySteps = retry?.flatMap(item => item.steps);
        const requested = retrySteps ? retrySteps.filter(name => name !== 'flatpak-chromium') : [
            dialog._wifiDirectStep() && 'wifi-direct',
            dialog._loginScreen() && 'login',
            firewall.length && 'firewall',
            packages.length && 'packages',
            dialog._bootAnimation() && 'plymouth',
        ].filter(Boolean);
        const steps = requested.map(name => ({
            'wifi-direct': {name, text: 'Setting up Swoop Share', weight: 800},
            login: {name, text: 'Setting up the login screen', weight: 2500},
            firewall: {name, text: 'Opening the firewall', weight: 500},
            packages: {name, text: `Installing ${packages.map(id => PACKAGE_NAMES[id] ?? id).join(', ')}`, weight: 6000},
            plymouth: {name, text: 'Setting up the boot animation', weight: 4000},
        })[name]);
        if (retrySteps ? retrySteps.includes('flatpak-chromium') : dialog._flatpakChromiumPending())
            steps.push({name: 'flatpak-chromium', text: 'Installing Chromium for Glint…', weight: 6000, pace: 60000});
        if (!retry && !dialog._rerun)
            steps.push({name: 'themes', text: 'Installing sounds and cursors', weight: 500},
                {name: 'andromeda', text: 'Turning on Andromeda', weight: 1500});
        if (choices?.quickShare && !dryRun)
            steps.push({name: 'visibility', text: 'Setting Swoop Share visibility', weight: 1000, pace: 7000});
        const total = steps.reduce((sum, step) => sum + step.weight, 0);
        let start = 0;
        for (const step of steps) {
            step.start = start;
            step.span = step.weight / total;
            start += step.span;
        }
        const result = dialog._result ?? {items: [], installed: new Set()};
        if (retry)
            result.items = result.items.filter(item => !retry.includes(item));
        const operation = {dialog, choices, steps, packages, firewall, requested, retry, result, reported: new Set(),
            cancellable: new Gio.Cancellable(), waits: new Map(), dryRun,
            started: false, step: null, transition: null, process: null};
        dialog._cancellable = operation.cancellable;
        this._operation = operation;
        this._run(operation).catch(error => {
            if (this._active(operation))
                this._fail(operation, error.message);
        });
    }

    _startStep(operation, name) {
        if (!this._active(operation))
            return;
        const {dialog, steps} = operation;
        const step = steps.find(step => step.name === name);
        if (!step)
            throw new Error(`Unexpected setup step: ${name}`);
        if (!operation.started) {
            operation.started = true;
            dialog._showPage('applying');
            const timeline = new Clutter.Timeline({actor: dialog._meter, duration: 1000, repeat_count: -1});
            operation.timeline = timeline;
            timeline.connectObject('new-frame', () => {
                const elapsed = (GLib.get_monotonic_time() - operation.stepTime) / 1000;
                const transition = operation.transition;
                dialog._meter.progress = transition
                    ? transition.from + (transition.to - transition.from) * progressEase(elapsed / adjustAnimationTime(motionTime(300)))
                    : operation.step.start + operation.step.span * 0.9 *
                        (1 - Math.exp(-elapsed / (operation.step.pace ?? operation.step.weight)));
            }, this);
        }
        operation.step = step;
        operation.stepTime = GLib.get_monotonic_time();
        operation.transition = null;
        dialog._meter.progress = step.start;
        dialog._stepLabel.text = step.text;
        dialog._stepCount.text = `${steps.indexOf(step) + 1} of ${steps.length}`;
        operation.timeline.start();
    }

    async _completeStep(operation, name) {
        if (!this._active(operation) || operation.step?.name !== name)
            throw new Error(`Unexpected setup completion: ${name}`);
        operation.transition = {from: operation.dialog._meter.progress,
            to: operation.step.start + operation.step.span};
        operation.stepTime = GLib.get_monotonic_time();
        await this._delay(operation, adjustAnimationTime(motionTime(300)) + 17);
        if (this._active(operation)) {
            operation.dialog._meter.progress = operation.transition.to;
            operation.timeline.stop();
        }
    }

    _stopMeter(operation) {
        operation.timeline?.stop();
        operation.timeline?.disconnectObject(this);
        operation.timeline?.set_actor(null);
        operation.timeline = null;
    }

    async _run(operation) {
        const {dialog, result, retry, choices, dryRun} = operation;
        if (!retry) {
            const values = choiceSettings(operation.choices);
            const keys = [...Object.keys(values), 'setup-choices', ...(dialog._rerun ? [] : ['setup-stage'])];
            const locked = keys.filter(key => !this.settings.is_writable(key));
            if (locked.length) {
                this._fail(operation, `These settings are locked: ${locked.join(', ')}`);
                return;
            }
            if (!dialog._rerun)
                this.saveState('ready', operation.choices);
        }
        if (!retry && !dialog._rerun && operation.requested.includes('login')) {
            // The login helper reads the cursor from the user's dconf database.
            operation.cursorChanged = this._trySelectCursorTheme(result.items);
            let inTime = false;
            const stopWatch = operation.cursorChanged ? whenStored(this.settings, () => {
                inTime = true;
                this._endDelays(operation);
            }) : null;
            if (stopWatch) {
                // Back and Cancel stop the operation from here on.
                dialog._auth = 'waiting';
                dialog._syncReady();
                await this._delay(operation, 5000);
                if (!inTime && this._active(operation))
                    console.warn('Andromeda setup: the login screen can keep its old cursor, dconf is slow to store the new one');
                // A late signal must not end the delays of the next steps.
                stopWatch();
                if (!this._active(operation))
                    return;
            }
        }
        if (operation.requested.length)
            await this._runHelper(operation);
        if (!this._active(operation))
            return;
        dialog._auth = 'new';
        const flatpakReady = operation.steps.some(step => step.name === 'flatpak-chromium') &&
            await this._runFlatpakChromium(operation);
        if (!this._active(operation))
            return;
        const pairPhone = !dryRun && choices?.phone;
        // The guard can remove the UUID before Phone Link reports the remaining service conflict.
        const replacesGSConnect = pairPhone && dialog._replacesGSConnect();
        if (!retry) {
            if (!dialog._rerun) {
                this._startStep(operation, 'themes');
                await this._delay(operation, 0);
                if (!this._active(operation))
                    return;
            }
            if (operation.dryRun) {
                for (const [key, value] of Object.entries(choiceSettings(operation.choices))) {
                    if (this.settings.get_default_value(key).deep_unpack() !== value)
                        console.log(`Andromeda setup: would set ${key}=${value}`);
                }
            }
            await this._writeChoices(operation.choices, dialog._rerun, result.items, operation.cancellable);
            if (!this._active(operation))
                return;
            operation.choicesWritten = true;
            if (!dialog._rerun) {
                await this._completeStep(operation, 'themes');
                if (!this._active(operation))
                    return;
                await this._turnOn(operation);
            }
        }
        if (this._active(operation) && choices?.quickShare && !result.startFailed && !dryRun)
            await this._setQuickShareVisibility(operation);
        let devices = null;
        if (this._active(operation) && pairPhone && !result.startFailed && this.settings.get_boolean('phone-enabled')) {
            if (dialog._page !== 'applying')
                dialog._showPage('applying');
            devices = await this._waitForPhoneDevices(operation, replacesGSConnect);
            if (dialog._rerun && devices?.list.some(device => device.paired))
                devices = null;
        }
        if (!this._active(operation))
            return;
        if (flatpakReady || ((retry || dialog._rerun) && !dryRun && operation.packages.includes('chromium')))
            this._extension.refreshSetupGlint();
        if (!retry || operation.requested.includes('packages'))
            result.filesNote = this._refreshFiles(operation);
        this.cancel();
        dialog._result = result;
        dialog._showPage(devices ? 'connectPhone' : 'done', 0, devices);
    }

    async _runHelper(operation) {
        const {dialog, dryRun, requested, packages, firewall} = operation;
        let status;
        let message;
        try {
            const lists = {packages, firewall};
            const argv = adminArgv(this.path, 'setup',
                ...requested.map(name => Object.hasOwn(lists, name) ? `--${name}=${lists[name].join(',')}` : `--${name}`),
                `hide-volume=${this.settings.get_boolean('status-icons-hide-volume')}`);
            if (dryRun) {
                console.log(`Andromeda setup: would run ${argv.join(' ')}`);
                for (const name of requested) {
                    this._startStep(operation, name);
                    await this._delay(operation, operation.step.weight);
                    if (!this._active(operation))
                        return;
                    const failed = GLib.getenv('ANDROMEDA_SETUP_DRY_RUN_FAIL') === name;
                    this._reportStep(operation, failed ? 'FAIL' : 'OK', name,
                        failed ? 'Simulated setup failure' : null);
                    await this._completeStep(operation, name);
                    if (!this._active(operation))
                        return;
                }
                return;
            }
            if (!operation.retry) {
                dialog._auth = 'waiting';
                dialog._syncReady();
            }
            ({status, message} = await this._helper(operation, argv));
        } catch (error) {
            message = error.message;
        }
        if (!this._active(operation))
            return;
        const missing = requested.filter(name => !operation.reported.has(name));
        const denied = !operation.started && [126, 127].includes(status);
        if (denied) {
            operation.result.items.push({title: "Administrator steps weren't done",
                detail: missing.map(name => operation.steps.find(step => step.name === name).text).join(' · '),
                steps: missing, packages});
        }
        for (const name of missing) {
            if (!denied)
                this._reportStep(operation, 'FAIL', name, message || 'The helper did not finish this step');
            if (operation.step?.name !== name)
                this._startStep(operation, name);
            await this._completeStep(operation, name);
            if (!this._active(operation))
                return;
        }
        if (status && !missing.length && !operation.result.items.some(item => item.steps))
            operation.result.items.push({title: 'The setup helper exited with an error',
                detail: message || `Exit status ${status}`});
    }

    async _runFlatpakChromium(operation) {
        const name = 'flatpak-chromium';
        const remoteAdd = ['flatpak', 'remote-add', '--user', '--if-not-exists', 'flathub', 'https://dl.flathub.org/repo/flathub.flatpakrepo'];
        const install = ['flatpak', 'install', '--user', '-y', '--noninteractive', 'flathub', CHROMIUM_FLATPAK_ID];
        this._startStep(operation, name);
        let ready = false;
        try {
            if (operation.dryRun) {
                for (const argv of [remoteAdd, install])
                    console.log(`Andromeda setup: would run ${argv.join(' ')}`);
                await this._delay(operation, operation.step.weight);
            } else {
                if (!findFlatpakChromium({appId: CHROMIUM_FLATPAK_ID})) {
                    if (!this._active(operation))
                        return false;
                    await this._flatpakCommand(operation, remoteAdd);
                    if (!this._active(operation))
                        return false;
                    if (!findFlatpakChromium({appId: CHROMIUM_FLATPAK_ID})) {
                        await this._flatpakCommand(operation, install);
                        try {
                            await recordInstalledFlatpaks([CHROMIUM_FLATPAK_ID]);
                        } catch (error) {
                            console.error(`Could not record Flatpaks installed by Andromeda: ${error.message}`);
                        }
                    }
                }
                ready = true;
            }
        } catch (error) {
            if (this._active(operation)) {
                const message = error.message.trim();
                const networkError = /could(?: not|n't) (?:resolve|connect)|failed to resolve|name resolution|name or service not known|error resolving|network is unreachable|no route to host|connection (?:timed out|refused|reset)|timeout was reached/i;
                this._reportStep(operation, 'FAIL', name,
                    networkError.test(message) ? 'No internet connection' : message.split('\n').at(-1).trim());
            }
        }
        if (this._active(operation))
            await this._completeStep(operation, name);
        return ready;
    }

    async _flatpakCommand(operation, argv) {
        const process = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_PIPE);
        operation.process = process;
        try {
            const [, , stderr] = await io(process, 'communicate_utf8_async', 'communicate_utf8_finish',
                null, operation.cancellable);
            if (!process.get_successful())
                throw new Error(stderr?.trim() || 'Flatpak could not finish');
        } finally {
            operation.process = null;
        }
    }

    _reportStep(operation, kind, name, detail) {
        const {result} = operation;
        operation.reported.add(name);
        const loginSoundWarning = name === 'login' && kind === 'WARN' && detail?.startsWith('sound theme: ');
        if (loginSoundWarning || (kind === 'OK' && ['login', 'plymouth'].includes(name)))
            result.installed.add(name);
        if (kind === 'OK')
            return;
        console.warn(`Andromeda setup: ${kind} ${name} ${detail ?? ''}`);
        let title = STEP_FAILURES[name];
        let packages = [];
        if (name === 'packages') {
            const [, ids, reason] = detail?.match(/^([a-z,-]+): (.*)$/) ?? [];
            const failed = ids?.split(',').filter(id => operation.packages.includes(id));
            packages = failed?.length ? failed : operation.packages;
            const names = packages.map(id => PACKAGE_NAMES[id] ?? id).join(', ');
            title = packages.length === 1 ? `${names} wasn't installed` : `${names} weren't installed`;
            if (failed?.length)
                detail = reason;
        } else if (loginSoundWarning) {
            title = "The login screen sound theme wasn't installed";
            detail = detail.slice('sound theme: '.length);
        }
        result.items.push({title, detail, steps: [name], packages});
    }

    async _turnOn(operation) {
        this._startStep(operation, 'andromeda');
        await this._delay(operation, 0);
        if (!this._active(operation))
            return;
        try {
            await Promise.race([
                this._extension.startSetupRuntime(this, operation.cancellable),
                this._delay(operation, 20000).then(() => { throw new Error('Andromeda startup timed out'); }),
            ]);
        } catch (error) {
            if (!this._active(operation))
                return;
            if (error.features?.length) {
                operation.result.items.push({title: `Some parts didn't start: ${error.features.join(', ')}`,
                    detail: 'Restart to try again'});
            } else {
                logError(error);
                operation.result.startFailed = true;
                try {
                    this._extension.stopSetupRuntime(this);
                } catch (cleanupError) {
                    logError(cleanupError);
                }
            }
        }
        if (this._active(operation))
            await this._completeStep(operation, 'andromeda');
    }

    async _setQuickShareVisibility(operation) {
        const {choices, cancellable: operationCancellable, dialog, result} = operation;
        this._startStep(operation, 'visibility');
        const cancellable = new Gio.Cancellable();
        const cancelId = operationCancellable.connect(() => cancellable.cancel());
        const timeout = this._delay(operation, 20000).then(() => null);
        let applied = false;
        try {
            applied = await Promise.race([
                this._extension.setSetupQuickShareVisibility(choices.quickShareVisibility, cancellable), timeout,
            ]);
        } catch (error) {
            if (this._active(operation))
                logError(error);
        } finally {
            if (cancelId)
                operationCancellable.disconnect(cancelId);
        }
        if (!this._active(operation))
            return;
        if (applied === null)
            cancellable.cancel();
        if (!applied) {
            console.warn(applied === null ? 'Andromeda setup: Swoop Share visibility timed out after 20 s'
                : "Andromeda setup: Swoop Share visibility wasn't set");
            const pending = normalizeChoices(this.settings.get_string('setup-choices')).quickShareVisibilityPending;
            if (!pending)
                result.items.push({title: "Swoop Share visibility wasn't set"});
            else if (dialog._rerun)
                result.items.push({title: "Swoop Share visibility isn't set yet",
                    detail: 'Andromeda will set it the next time you sign in.'});
        }
        await this._completeStep(operation, 'visibility');
    }

    async _waitForPhoneDevices(operation, replacesGSConnect) {
        // GSConnect's service has to quit before Phone Link can take its port.
        const timeout = this._delay(operation, replacesGSConnect ? 15000 : 5000).then(() => null);
        let phone;
        try {
            phone = await Promise.race([this._extension.featureReady('phone'), timeout]);
            if (!phone || !this._active(operation))
                return null;
            return await Promise.race([timeout, new Promise(resolve => {
                const sync = () => {
                    const {state, conflict} = phone.status;
                    if (state === 'running' && phone.devices?.available)
                        resolve(phone.devices);
                    else if (['off', 'missing', 'failed'].includes(state) ||
                        state === 'conflict' && !(replacesGSConnect && conflict?.busName === GSCONNECT_BUS_NAME))
                        resolve(null);
                };
                phone.connectObject('changed', sync, operation);
                sync();
            })]);
        } catch {
            return null;
        } finally {
            phone?.disconnectObject(operation);
        }
    }

    _refreshFiles(operation) {
        const files = Shell.AppSystem.get_default().lookup_app('org.gnome.Nautilus.desktop');
        if (!files)
            return null;
        if (files.get_windows().length)
            return "Close and reopen Files to see Andromeda's additions.";
        if (operation.dryRun || !GLib.find_program_in_path('nautilus'))
            return null;
        try {
            Gio.Subprocess.new(['nautilus', '-q'], Gio.SubprocessFlags.NONE);
        } catch (error) {
            console.warn(`Andromeda setup: could not refresh Files: ${error.message}`);
            return "Close and reopen Files to see Andromeda's additions.";
        }
        return null;
    }

    async _helper(operation, argv) {
        const process = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE);
        operation.process = process;
        const stream = new Gio.DataInputStream({base_stream: process.get_stdout_pipe()});
        const wait = new Promise((resolve, reject) => process.wait_async(operation.cancellable, (proc, result) => {
            try {
                proc.wait_finish(result);
                resolve(proc.get_if_exited() ? proc.get_exit_status() : -1);
            } catch (error) {
                reject(error);
            }
        }));
        let message = '';
        const read = async () => {
            try {
                while (this._active(operation)) {
                    const line = await new Promise((resolve, reject) =>
                        stream.read_line_async(GLib.PRIORITY_DEFAULT, operation.cancellable, (input, result) => {
                            try {
                                const [bytes] = input.read_line_finish(result);
                                resolve(bytes === null ? null : new TextDecoder().decode(bytes));
                            } catch (error) {
                                reject(error);
                            }
                        }));
                    if (line === null || !this._active(operation))
                        break;
                    if (line.startsWith('INSTALLED packages ') && operation.step?.name === 'packages') {
                        try {
                            await recordInstalledPackages(line.slice('INSTALLED packages '.length).split(','));
                        } catch (error) {
                            console.error(`Could not record packages installed by Andromeda: ${error.message}`);
                        }
                        continue;
                    }
                    const match = line.match(/^(STEP|OK|FAIL|WARN) (login|firewall|packages|plymouth|wifi-direct)(?: (.*))?$/);
                    if (!match) {
                        message = `${message}\n${line}`.trim().slice(-4096);
                        continue;
                    }
                    const [, kind, name, detail] = match;
                    if (!operation.requested.includes(name) || operation.reported.has(name))
                        throw new Error(`Unexpected setup step: ${line}`);
                    if (kind === 'STEP') {
                        this._startStep(operation, name);
                    } else {
                        if (operation.step?.name !== name)
                            throw new Error(`Unexpected setup completion: ${line}`);
                        this._reportStep(operation, kind, name, detail);
                        await this._completeStep(operation, name);
                    }
                }
            } finally {
                stream.close(null);
            }
        };
        // Wait for the helper to exit even if its output is malformed.
        const [exited, output] = await Promise.allSettled([wait, read()]);
        operation.process = null;
        if (exited.status === 'rejected')
            throw exited.reason;
        if (output.status === 'rejected')
            throw output.reason;
        return {status: exited.value, message};
    }

    async _writeChoices(choices, rerun, items, cancellable = null) {
        const settings = new Gio.Settings({settings_schema: this.settings.settings_schema});
        settings.delay();
        try {
            for (const [key, value] of Object.entries(choiceSettings(choices))) {
                const written = typeof value === 'string'
                    ? settings.set_string(key, value) : settings.set_boolean(key, value);
                if (!settings.is_writable(key) || !written)
                    throw new Error(`Could not write ${key}`);
            }
            // Keep the choice until the service acknowledges it.
            const quickShareVisibilityPending = choices.quickShare && !this.dryRun ? choices.quickShareVisibility : undefined;
            if (!settings.set_string('setup-choices', JSON.stringify({...choices, quickShareVisibilityPending})))
                throw new Error('Could not save setup choices');
            if (!rerun && (!settings.is_writable('setup-stage') || !settings.set_string('setup-stage', 'finished')))
                throw new Error('Could not finish setup');
            const warn = (title, error) => {
                console.warn(`Andromeda setup: ${title}: ${error.message}`);
                items.push({title, detail: error.message});
            };
            const attempt = (title, action) => {
                try {
                    if (action() === false)
                        throw new Error('A file with the same name already exists');
                } catch (error) {
                    warn(title, error);
                }
            };
            if (!rerun) {
                try {
                    await setupSoundTheme(this.path, this.settings, cancellable);
                } catch (error) {
                    warn("The sound theme wasn't installed", error);
                }
                if (cancellable?.is_cancelled()) {
                    settings.revert();
                    return;
                }
                this._trySelectCursorTheme(items);
            }
            attempt("Add to home screen wasn't installed in Files",
                () => syncDesktop(this.path, settings.get_boolean('desktop-icons-enabled')));
            attempt("Computer wasn't installed in Files",
                () => syncFilesComputer(this.path, settings.get_boolean('files-computer-enabled')));
            if (choices.toteScripts)
                attempt("Stash wasn't installed in Files", () => installStash(this.path));
            settings.apply();
        } catch (error) {
            settings.revert();
            throw error;
        }
    }

    _trySelectCursorTheme(items) {
        try {
            return this._selectCursorTheme();
        } catch (error) {
            const title = "The cursor theme wasn't selected";
            const detail = error.message;
            if (!items.some(item => item.title === title && item.detail === detail)) {
                console.warn(`Andromeda setup: ${title}: ${detail}`);
                items.push({title, detail});
            }
            return false;
        }
    }

    _selectCursorTheme() {
        if (!GLib.file_test('/usr/share/icons/Andromeda/cursor.theme', GLib.FileTest.IS_REGULAR))
            return false;
        const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        const current = desktop.get_string('cursor-theme');
        if (current === 'Andromeda')
            return false;
        const unset = !desktop.get_user_value('cursor-theme');
        if (!desktop.is_writable('cursor-theme') || !this.settings.set_string('cursor-theme-original', current) ||
            !desktop.set_string('cursor-theme', 'Andromeda'))
            throw new Error('Could not select the Andromeda cursor theme');
        return unset ? 'unset' : true;
    }

    _restoreCursorTheme(changed) {
        try {
            const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
            const original = this.settings.get_user_value('cursor-theme-original');
            if (!original || desktop.get_string('cursor-theme') !== 'Andromeda')
                return;
            // A cursor that only followed the default goes back to following it.
            if (changed === 'unset')
                desktop.reset('cursor-theme');
            else if (!desktop.set_string('cursor-theme', original.deep_unpack()))
                throw new Error('Could not restore the original cursor theme');
            this.settings.reset('cursor-theme-original');
        } catch (error) {
            console.warn(`Andromeda setup: ${error.message}`);
        }
    }

    _fail(operation, message) {
        if (!this._active(operation))
            return;
        const {dialog} = operation;
        this.cancel();
        dialog._failure = {what: 'Andromeda', message};
        dialog._auth = 'new';
        dialog._showPage('failed');
    }

    reboot(dialog) {
        if (this._operation || dialog._rerun || dialog._page !== 'done')
            return;
        if (this.dryRun) {
            console.log('Andromeda setup: dry run, would reboot');
            dialog.close();
            return;
        }
        const operation = {dialog, cancellable: new Gio.Cancellable(), waits: new Map()};
        this._operation = operation;
        dialog._lockRestart();
        this._reboot(operation).catch(logError);
    }

    async _reboot(operation) {
        const {dialog} = operation;
        try {
            // logind restarts at once, even with other people signed in. GNOME's dialog names them first.
            if (await othersSignedIn(Gio.DBus.system, operation.cancellable))
                throw new Error('Other people are signed in');
            await new Promise((resolve, reject) => {
                Gio.DBus.system.call('org.freedesktop.login1', '/org/freedesktop/login1',
                    'org.freedesktop.login1.Manager', 'Reboot', new GLib.Variant('(b)', [false]), null,
                    Gio.DBusCallFlags.NONE, -1, operation.cancellable, (connection, result) => {
                        try {
                            resolve(connection.call_finish(result));
                        } catch (error) {
                            reject(error);
                        }
                    });
            });
        } catch {
            if (!this._active(operation))
                return;
            // The card would paint above GNOME's restart dialog. Close it before asking GNOME,
            // which owns confirm and cancel from here. A cancel ends like Later.
            dialog.connectObject('closed', () => {
                if (!this._active(operation))
                    return;
                Gio.DBus.session.call('org.gnome.SessionManager', '/org/gnome/SessionManager',
                    'org.gnome.SessionManager', 'Reboot', null, null, Gio.DBusCallFlags.NONE, -1, null, null);
            }, this);
        }
        if (this._active(operation))
            dialog.close();
    }

    _removeNotification() {
        this._source?.destroy(MessageTray.NotificationDestroyedReason.SOURCE_CLOSED);
        this._source = null;
    }

    _closeDialog() {
        this.cancel();
        if (this._dialog) {
            this._dialog.popModal();
            this._dialog.destroy();
        }
        this._dialog = null;
    }

    destroy() {
        this._enabled = false;
        this.cancel();
        Main.layoutManager.disconnectObject(this);
        this.settings.disconnectObject(this);
        for (const source of [this._notificationIdle, this._openTimeout]) {
            if (source)
                GLib.source_remove(source);
        }
        this._notificationIdle = 0;
        this._openTimeout = 0;
        this._closeDialog();
        this._removeNotification();
        this._panel?.destroy();
        this._panel = null;
    }
}

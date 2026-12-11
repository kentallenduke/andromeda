import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {io} from './appColors.js';
import {DEV_ORIGIN_ERROR, parsePublishLine, parsePublishStatus, PUBLISH_STEPS} from './publishDev.js';
import {actionButton, actionRow, addIcon, addLines, contentRow, copyText, createStep, DEVELOPER_MODE_KEY,
    logLabel, rowAction} from './updatePreferences.js';

const short = sha => sha.slice(0, 7);
const commitCount = n => `${n} commit${n === 1 ? '' : 's'}`;

function spawn(argv, cwd, flags, env = {}) {
    const launcher = new Gio.SubprocessLauncher({flags});
    launcher.set_cwd(cwd);
    for (const [name, value] of Object.entries(env))
        launcher.setenv(name, value, true);
    return launcher.spawnv(argv);
}

async function readLines(pipe, cancellable, onLine) {
    const stream = new Gio.DataInputStream({base_stream: pipe});
    const decoder = new TextDecoder();
    for (;;) {
        const [line] = await io(stream, 'read_line_async', 'read_line_finish', GLib.PRIORITY_DEFAULT, cancellable);
        if (line === null)
            return;
        onLine(decoder.decode(line));
    }
}

export class PublishPreferences {
    constructor(path, settings) {
        Object.assign(this, {path, settings});
        this.group = new Adw.PreferencesGroup({title: 'Publish update',
            description: "Send this PC's version to your other PCs", visible: false});
        this.cancel = new Gio.Cancellable();
        this.rows = [];
        this.signal = this.settings.connect(`changed::${DEVELOPER_MODE_KEY}`, () => this._syncMode());
        this._syncMode();
    }

    _syncMode() {
        if (!this.settings.get_boolean(DEVELOPER_MODE_KEY)) {
            this.group.visible = false;
            this.toast?.dismiss();
            this.statusProcess?.force_exit();
            return;
        }
        if (!this.operation)
            this.ready = this._load();
        else
            this.group.visible = true;
    }

    async _load() {
        const request = new Gio.Cancellable();
        this.statusRequest?.cancel();
        this.statusRequest = request;
        try {
            const flags = Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE;
            let process = this.statusProcess = spawn(['git', 'rev-parse', '--show-toplevel'], this.path, flags);
            const [, path] = await io(process, 'communicate_utf8_async', 'communicate_utf8_finish', null, request);
            if (!this._current(request) || !process.get_successful())
                return;
            this.checkout = path.replace(/\n$/, '');
            this.script = GLib.build_filenamev([this.checkout, 'tools', 'publish-dev.sh']);
            if (!GLib.file_test(this.script, GLib.FileTest.IS_EXECUTABLE))
                return;
            this.group.visible = true;
            this._replace([actionRow('This PC', GLib.path_get_basename(this.checkout)),
                actionRow('Publish to', 'Dev'), actionRow('Checking this PC…')]);

            process = this.statusProcess = spawn([this.script, 'status'], this.checkout, flags);
            const [, output, log] = await io(process, 'communicate_utf8_async', 'communicate_utf8_finish', null, request);
            if (!this._current(request))
                return;
            if (!process.get_successful()) {
                const message = log.trim();
                if (message === DEV_ORIGIN_ERROR) {
                    this._showWrongOrigin();
                    return;
                }
                throw new Error(message || 'Could not read the checkout status.');
            }
            this.status = parsePublishStatus(output);
            this._showReady();
        } catch (error) {
            if (this._current(request) && this.group.visible) {
                const retry = actionRow('Could not read the checkout status');
                rowAction(retry, actionButton('Try Again', () => this.ready = this._load()));
                this._replace([retry, contentRow(logLabel(error.message)), this._errorRow(error.message)]);
            }
        } finally {
            if (this.statusRequest === request)
                this.statusProcess = null;
        }
    }

    _current(request) {
        return !request.is_cancelled() && !this.cancel.is_cancelled() &&
            this.settings.get_boolean(DEVELOPER_MODE_KEY);
    }

    _destination(branch) {
        return actionRow('Publish to', `Dev · ${branch}`);
    }

    _showWrongOrigin() {
        this.status = null;
        this._replace([actionRow('This PC', GLib.path_get_basename(this.checkout)),
            actionRow('Publish to', 'Dev'), this._publishRow(DEV_ORIGIN_ERROR)]);
    }

    _showReady() {
        const {branch, head, dirty, commits, blocked} = this.status;
        const checkout = actionRow('This PC');
        const location = [GLib.path_get_basename(this.checkout), branch, short(head)].join(' · ');
        checkout.use_markup = true;
        checkout.subtitle = `<tt>${GLib.markup_escape_text(location, -1)}</tt>`;
        if (blocked) {
            this._replace([checkout, this._destination(branch), this._publishRow(blocked)]);
            return;
        }
        const changes = new Adw.ExpanderRow({title: 'Not on GitHub yet', subtitle: commitCount(commits.length),
            use_markup: false, enable_expansion: commits.length > 0});
        addLines(changes, commits.slice(0, 3), commits.length > 3 ? `… ${commits.length - 3} more` : '');
        const reason = dirty ? 'Commit or stash your changes first' : commits.length === 0 ? 'Nothing to publish' : '';
        const publish = this._publishRow(reason);
        this._replace([checkout, this._destination(branch), changes, publish]);
    }

    _publishRow(reason = '') {
        const row = actionRow('', reason);
        const button = actionButton('Publish', () => this._run('publish'), true);
        button.sensitive = !reason;
        rowAction(row, button);
        row.name = 'publish-update';
        row.focusable = true;
        return row;
    }

    _errorRow(log) {
        const row = actionRow('Not published. Fix the problem above, then publish again.');
        addIcon(row, 'dialog-error-symbolic', 'error');
        rowAction(row, actionButton('Copy Log', () => copyText(row, log)));
        return row;
    }

    async _run(command, published) {
        if (this.operation || !this._current(this.cancel) || (command === 'publish' && !this.status))
            return;
        this.toast?.dismiss();
        const undo = command === 'undo';
        const steps = new Map(PUBLISH_STEPS.map(([id, title]) => [id, createStep(title)]));
        for (const step of steps.values())
            step.sync('pending');
        const status = actionRow(undo ? 'Undoing publish…' : 'Checking before publishing',
            `To Dev · ${short(undo ? published.head : this.status.head)}`);
        const cancel = actionButton('Cancel', () => {
            this.operation.cancelled = true;
            cancel.sensitive = false;
            this.operation.process?.send_signal(15);
        });
        if (!undo)
            rowAction(status, cancel);
        this._replace([status, ...(!undo ? [...steps.values()].map(step => step.row) : [])]);

        const operation = this.operation = {cancelled: false, pushing: undo};
        const log = [];
        let receipt;
        try {
            const args = undo ? [published.old, published.head] : [];
            const env = undo ? {PUBLISH_DEV_UNDO_BRANCH: published.branch, PUBLISH_DEV_UNDO_ORIGIN: published.origin}
                : {PUBLISH_DEV_BRANCH: this.status.branch, PUBLISH_DEV_HEAD: this.status.head,
                    PUBLISH_DEV_ORIGIN: this.status.origin};
            const flags = Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE;
            const process = operation.process = spawn([this.script, command, ...args], this.checkout, flags, env);
            await Promise.all([
                readLines(process.get_stdout_pipe(), this.cancel, line => {
                    const event = parsePublishLine(line);
                    if (!event)
                        return;
                    if (event.type === 'step') {
                        steps.get(event.id)?.sync(event.status, event.count);
                        if (event.id === 'push') {
                            operation.pushing = true;
                            cancel.visible = false;
                        }
                    } else {
                        receipt = event;
                    }
                }),
                readLines(process.get_stderr_pipe(), this.cancel, line => log.push(line)),
                io(process, 'wait_async', 'wait_finish', this.cancel),
            ]);
            if (this.cancel.is_cancelled())
                return;
            if (operation.cancelled && !receipt) {
                this._showReady();
                return;
            }
            if (!process.get_successful() || !receipt)
                throw new Error('The publishing command did not complete.');
            if (undo) {
                this._addToast(new Adw.Toast({title: 'Publish undone'}));
                this.ready = this._load();
            } else {
                this._showPublished(receipt);
            }
        } catch (error) {
            if (this.cancel.is_cancelled())
                return;
            const message = log.join('\n').trim() || error.message;
            if (!undo && log.includes(DEV_ORIGIN_ERROR)) {
                this._showWrongOrigin();
                return;
            }
            if (undo) {
                this._showPublished(published, false);
                const failure = actionRow('Could not undo publishing');
                addIcon(failure, 'dialog-error-symbolic', 'error');
                rowAction(failure, actionButton('Copy Log', () => copyText(failure, message)));
                this._add(failure);
                this._add(contentRow(logLabel(message.split('\n').slice(-6).join('\n'))));
            } else {
                cancel.visible = false;
                this._add(contentRow(logLabel(message.split('\n').slice(-6).join('\n'))));
                this._add(this._errorRow(message));
                const retry = actionRow();
                rowAction(retry, actionButton('Try Again', () => this.ready = this._load()));
                this._add(retry);
            }
        } finally {
            this.operation = null;
        }
    }

    _showPublished(published, offerUndo = true) {
        const row = actionRow('Published to Dev',
            `${short(published.head)} · just now. PCs on the Dev branch ${published.branch} see it at their next check, or now with Check Now.`);
        addIcon(row, 'object-select-symbolic', 'success');
        row.name = 'publish-update';
        row.focusable = true;
        this._replace([row, this._destination(published.branch),
            actionRow('Not on GitHub yet', 'Nothing, this PC is published')]);
        if (!offerUndo)
            return;
        const toast = new Adw.Toast({title: 'Published to Dev', timeout: 10});
        if (published.old) {
            toast.button_label = 'Undo';
            toast.connect('button-clicked', () => this._run('undo', published));
        }
        this._addToast(toast);
    }

    _addToast(toast) {
        if (this.group.visible) {
            this.toast = toast;
            this.group.get_root()?.add_toast(toast);
        }
    }

    _add(row) {
        this.rows.push(row);
        this.group.add(row);
    }

    _replace(rows) {
        for (const row of this.rows)
            this.group.remove(row);
        this.rows = [];
        for (const row of rows)
            this._add(row);
    }

    destroy() {
        this.cancel.cancel();
        this.statusRequest?.cancel();
        this.statusProcess?.force_exit();
        if (this.operation && !this.operation.pushing)
            this.operation.process?.send_signal(15);
        this.settings.disconnect(this.signal);
        this.toast?.dismiss();
        this.toast = null;
        this._replace([]);
    }
}

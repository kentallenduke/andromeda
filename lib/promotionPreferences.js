import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import {io} from './appColors.js';
import {actionButton, actionRow, rowAction} from './updatePreferences.js';

const CONTROL = '/usr/libexec/andromeda/promote.sh';
const TIMER = 'andromeda-promote.timer';

async function command(argv, input = null) {
    const flags = Gio.SubprocessFlags.STDERR_PIPE |
        (input === null ? Gio.SubprocessFlags.NONE : Gio.SubprocessFlags.STDIN_PIPE);
    const child = Gio.Subprocess.new(argv, flags);
    const [, , error] = await io(child, 'communicate_utf8_async', 'communicate_utf8_finish', input, null);
    if (!child.get_successful())
        throw new Error(error.trim() || 'Could not change nightly preparation.');
}

export class PromotionPreferences {
    constructor(settings, access) {
        this.group = new Adw.PreferencesGroup({title: 'Dev', visible: false});
        this.settings = settings;
        this.cancel = new Gio.Cancellable();
        this.stateDir = Gio.File.new_for_path(`${GLib.get_user_state_dir()}/andromeda`);
        this.plan = this.stateDir.get_child('promotion.json');
        this.hold = Gio.File.new_for_path(`${GLib.get_user_config_dir()}/andromeda/promote-hold`);
        this.ready = this._open(access).catch(error => this._error(error));
    }

    async _open(access) {
        if (!await access || this.cancel.is_cancelled() || !GLib.file_test(CONTROL, GLib.FileTest.IS_EXECUTABLE))
            return;
        GLib.mkdir_with_parents(this.stateDir.get_path(), 0o700);
        const schedule = new Adw.SwitchRow({name: 'promotion-schedule', title: 'Prepare a nightly every week',
            subtitle: 'Publish each prepared nightly when you’re ready'});
        const timer = Gio.Subprocess.new(['systemctl', '--user', 'is-enabled', '--quiet', TIMER],
            Gio.SubprocessFlags.NONE);
        await io(timer, 'wait_async', 'wait_finish', this.cancel);
        if (this.cancel.is_cancelled())
            return;
        schedule.active = timer.get_successful();
        schedule.connect('notify::active', async () => {
            if (!schedule.sensitive)
                return;
            const enabled = schedule.active;
            schedule.sensitive = false;
            try {
                await command(['systemctl', '--user', 'daemon-reload']);
                await command(['systemctl', '--user', enabled ? 'enable' : 'disable', '--now', TIMER]);
            } catch (error) {
                const current = Gio.Subprocess.new(['systemctl', '--user', 'is-enabled', '--quiet', TIMER],
                    Gio.SubprocessFlags.NONE);
                await io(current, 'wait_async', 'wait_finish', null);
                schedule.active = current.get_successful();
                this._error(error);
            } finally {
                schedule.sensitive = true;
            }
        });
        this.group.add(schedule);

        const cadence = new Adw.ComboRow({name: 'promote-interval-days', title: 'Preparation interval',
            model: Gtk.StringList.new(['Every week', 'Every two weeks']),
            selected: this.settings.get_int('promote-interval-days') === 14 ? 1 : 0,
            sensitive: this.settings.is_writable('promote-interval-days')});
        cadence.connect('notify::selected', () => this.settings.set_int('promote-interval-days', cadence.selected ? 14 : 7));
        this.group.add(cadence);

        const hold = new Adw.SwitchRow({name: 'promotion-hold', title: 'Hold promotion',
            active: this.hold.query_exists(null)});
        hold.connect('notify::active', () => {
            if (!hold.sensitive)
                return;
            try {
                if (hold.active) {
                    GLib.mkdir_with_parents(this.hold.get_parent().get_path(), 0o700);
                    this.hold.create(Gio.FileCreateFlags.PRIVATE, null).close(null);
                } else {
                    this.hold.delete(null);
                }
            } catch (error) {
                hold.sensitive = false;
                hold.active = this.hold.query_exists(null);
                hold.sensitive = true;
                this._error(error);
            }
        });
        this.group.add(hold);
        this.reviewRow = actionRow('Nightly draft');
        this.reviewButton = actionButton('Review', () => this.review());
        rowAction(this.reviewRow, this.reviewButton);
        this.group.add(this.reviewRow);
        this.monitor = this.stateDir.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, this.cancel);
        this.monitor.connect('changed', (_monitor, file, other) => {
            if (file.equal(this.plan) || other?.equal(this.plan))
                this._refresh();
        });
        this._refresh();
        this.group.visible = true;
    }

    _readPlan() {
        try {
            const [, bytes] = this.plan.load_contents(null);
            const plan = JSON.parse(new TextDecoder().decode(bytes));
            if (plan.schema === 1 && /^[0-9a-f]{32}$/.test(plan.token))
                return plan;
        } catch {
            // There may be no draft on this machine yet.
        }
        return null;
    }

    _refresh() {
        const plan = this._readPlan();
        this.reviewButton.sensitive = plan?.status === 'ready' || plan?.status === 'publishing';
        this.reviewRow.subtitle = this.reviewButton.sensitive ? plan.version : 'No nightly is ready';
    }

    review() {
        if (this.dialog || !this.reviewButton?.sensitive || !this.group.get_mapped())
            return;
        const plan = this._readPlan();
        if (!plan || !['ready', 'publishing'].includes(plan.status))
            return;
        const since = GLib.DateTime.new_from_iso8601(plan.since, null).to_local().format('%x');
        const days = Math.floor((Date.now() - Date.parse(plan.since)) / 86400000);
        const lanes = [['s1', 'Scale 1'], ['s1667', 'Scale 1.667'], ['s2', 'Scale 2'], ['lt', 'Large Text']]
            .map(([id, label]) => `${label} (${plan.sweep.lanes[id].passed})`).join(', ');
        const view = new Gtk.TextView({wrap_mode: Gtk.WrapMode.WORD_CHAR,
            left_margin: 12, right_margin: 12, top_margin: 12, bottom_margin: 12, editable: plan.status === 'ready'});
        view.buffer.text = plan.notes;
        view.update_property([Gtk.AccessibleProperty.LABEL], ['Release notes']);
        const scroll = new Gtk.ScrolledWindow({child: view, min_content_height: 200, hscrollbar_policy: Gtk.PolicyType.NEVER});
        const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 12});
        box.append(new Gtk.Label({label: `Candidate ${plan.candidate}`, xalign: 0, wrap: true,
            wrap_mode: Pango.WrapMode.WORD_CHAR, selectable: true}));
        box.append(new Gtk.Label({label: `Installed on Dev on ${since}, ${days} ${days === 1 ? 'day' : 'days'} ago.`,
            xalign: 0, wrap: true}));
        box.append(new Gtk.Label({label: `Hardware passed. Probe checks passed at ${lanes}.`, xalign: 0, wrap: true}));
        box.append(scroll);
        const dialog = this.dialog = new Adw.AlertDialog({heading: `${plan.version} is ready`, extra_child: box,
            close_response: 'close', default_response: 'close'});
        dialog.add_response('close', 'Close');
        dialog.add_response('publish', 'Publish');
        dialog.set_response_appearance('publish', Adw.ResponseAppearance.SUGGESTED);
        if (plan.status === 'ready')
            dialog.add_response('save', 'Save Notes');
        dialog.connect('response', async (_dialog, response) => {
            this.dialog = null;
            if (response === 'close')
                return;
            try {
                if (plan.status === 'ready' && plan.notes !== view.buffer.text) {
                    await command([CONTROL, 'revise', plan.token], view.buffer.text);
                }
                if (response === 'publish') {
                    await command(['systemd-run', '--user', '--collect', '--unit=andromeda-promote-publish',
                        CONTROL, 'publish', plan.token]);
                    this.group.get_root()?.add_toast(new Adw.Toast({title: `Publishing ${plan.version}…`, use_markup: false}));
                }
            } catch (error) {
                this._error(error);
            }
        });
        dialog.present(this.group);
    }

    _error(error) {
        if (!this.cancel.is_cancelled())
            this.group.get_root()?.add_toast(new Adw.Toast({title: error.message, use_markup: false}));
    }

    destroy() {
        this.cancel.cancel();
        this.monitor?.cancel();
        this.dialog?.force_close();
    }
}

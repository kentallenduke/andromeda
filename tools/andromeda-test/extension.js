import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {defaultChoices, normalizeChoices, SetupDialog} from './setupDialog.js';

// User-mode extensions are re-enabled after unlocking, in the same shell process.
let notifiedThisRun = false;

const SetupButton = GObject.registerClass(
class SetupButton extends PanelMenu.Button {
    _init(text, openDialog) {
        super._init(0.0, 'Andromeda setup', true);
        this._openDialog = openDialog;
        this.resetMenu = new PopupMenu.PopupMenu(this, 0.0, St.Side.TOP, 0);
        Main.uiGroup.add_child(this.resetMenu.actor);
        this.resetMenu.actor.hide();
        this._resetMenuManager = new PopupMenu.PopupMenuManager(this);
        this._resetMenuManager.addMenu(this.resetMenu);
        this.connect('destroy', () => {
            this._resetMenuManager.removeMenu(this.resetMenu);
            this.resetMenu.destroy();
        });
        const box = new St.BoxLayout({
            style_class: 'andromeda-test-panel-pill',
            orientation: Clutter.Orientation.HORIZONTAL,
            y_align: Clutter.ActorAlign.CENTER,
        });
        box.add_accessible_state(Atk.StateType.HORIZONTAL);
        box.add_child(new St.Icon({
            icon_name: 'computer-symbolic', icon_size: 16,
            y_align: Clutter.ActorAlign.CENTER,
        }));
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
        const type = event.type();
        if (type === Clutter.EventType.BUTTON_PRESS && event.get_button() === Clutter.BUTTON_SECONDARY) {
            this.resetMenu.toggle();
            return Clutter.EVENT_STOP;
        }
        if ((type === Clutter.EventType.BUTTON_PRESS && event.get_button() === Clutter.BUTTON_PRIMARY) ||
            type === Clutter.EventType.TOUCH_BEGIN) {
            this._openDialog();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }
});

export default class AndromedaTest extends Extension {
    enable() {
        this._enabled = true;
        this._dialog = null;
        this._source = null;
        this._notificationIdle = 0;
        this._openTimeout = 0;
        this._pretend = {requirements: false, distro: null};
        this._stateFile = Gio.File.new_for_path(GLib.build_filenamev([
            GLib.get_user_state_dir(), 'andromeda-test', 'state.json',
        ]));
        this._state = this._loadState();

        this._panel = new SetupButton(this._entryLabel(), () => this._queueDialog());
        this._pretendItems = new Map();
        for (const [key, title] of [
            ['requirements', 'Pretend old GNOME and a missing package'],
            ['ubuntu', 'Pretend Ubuntu'],
            ['other', 'Pretend another distribution'],
            ['atomic', 'Pretend atomic'],
        ]) {
            const item = new PopupMenu.PopupSwitchMenuItem(title, false);
            item.connectObject('toggled', (_item, state) => {
                if (key === 'requirements') {
                    this._pretend.requirements = state;
                } else if (state) {
                    this._pretend.distro = key;
                    for (const [other, item] of this._pretendItems) {
                        if (other !== 'requirements' && other !== key)
                            item.setToggleState(false);
                    }
                } else if (this._pretend.distro === key) {
                    this._pretend.distro = null;
                }
            }, this);
            this._pretendItems.set(key, item);
            this._panel.resetMenu.addMenuItem(item);
        }
        const reset = new PopupMenu.PopupMenuItem('Reset test');
        reset.connectObject('activate', () => this._reset(), this);
        this._panel.resetMenu.addMenuItem(reset);
        Main.panel.addToStatusArea(this.uuid, this._panel, 0, 'right');
        this._scheduleNotification();
    }

    _loadState() {
        try {
            const [, contents] = this._stateFile.load_contents(null);
            const state = JSON.parse(new TextDecoder().decode(contents));
            if (['new', 'ready', 'finished'].includes(state.stage))
                return {stage: state.stage, choices: normalizeChoices(state.choices)};
        } catch (_error) {
            // Missing, unreadable or invalid state starts a fresh test.
        }
        return {stage: 'new', choices: defaultChoices()};
    }

    _saveState(stage, choices) {
        this._state = {stage, choices: normalizeChoices(choices)};
        this._panel.setLabel(this._entryLabel());
        try {
            const directory = this._stateFile.get_parent().get_path();
            if (GLib.mkdir_with_parents(directory, 0o700) !== 0)
                throw new Error('Could not create the state directory');
            this._stateFile.replace_contents(new TextEncoder().encode(JSON.stringify(this._state)),
                null, false, Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        } catch (error) {
            console.error(`Andromeda Test: could not save state: ${error.message}`);
        }
    }

    _entryLabel() {
        if (this._state.stage === 'ready')
            return 'Finish setup';
        return this._state.stage === 'finished' ? 'Run setup again' : 'Set up Andromeda';
    }

    _scheduleNotification() {
        if (notifiedThisRun || this._state.stage === 'finished')
            return;
        if (Main.layoutManager._startingUp) {
            Main.layoutManager.connectObject('startup-complete', () => {
                Main.layoutManager.disconnectObject(this);
                this._queueNotification();
            }, this);
        } else {
            this._queueNotification();
        }
    }

    _queueNotification() {
        if (this._notificationIdle)
            return;
        this._notificationIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._notificationIdle = 0;
            if (this._enabled && !notifiedThisRun && this._state.stage !== 'finished')
                this._showNotification();
            return GLib.SOURCE_REMOVE;
        });
    }

    _showNotification() {
        const ready = this._state.stage === 'ready';
        const source = new MessageTray.Source({title: 'Andromeda', iconName: 'computer-symbolic'});
        this._source = source;
        source.connectObject('destroy', () => {
            if (this._source === source)
                this._source = null;
        }, this);
        Main.messageTray.add(source);
        const notification = new MessageTray.Notification({
            source,
            title: ready ? 'Restart to finish setting up Andromeda' : 'Finish setting up Andromeda',
            body: ready
                ? 'Your choices are saved. Andromeda turns on when you restart from setup.'
                : 'Andromeda is installed but not turned on. Run setup to start using it.',
            urgency: MessageTray.Urgency.HIGH,
        });
        notification.connectObject('activated', () => this._queueDialog(), this);
        // Non-resident notification actions dismiss themselves after the callback.
        notification.addAction('Not now', () => {});
        notification.addAction(ready ? 'Continue setup' : 'Start setup', () => this._queueDialog());
        source.addNotification(notification);
        notifiedThisRun = true;
    }

    _queueDialog() {
        if (!this._enabled || this._dialog || this._openTimeout)
            return;
        this._panel.resetMenu.close();
        // Let the panel popup finish unmapping before taking the modal grab.
        this._openTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 25, () => {
            if (this._panel.resetMenu.actor.visible)
                return GLib.SOURCE_CONTINUE;
            this._openTimeout = 0;
            this._removeNotification();
            const dialog = new SetupDialog(this._state, (stage, choices) => this._saveState(stage, choices),
                this._pretend);
            this._dialog = dialog;
            dialog.connectObject('destroy', () => {
                if (this._dialog === dialog)
                    this._dialog = null;
            }, this);
            if (!dialog.open())
                dialog.destroy();
            return GLib.SOURCE_REMOVE;
        });
    }

    _removeNotification() {
        this._source?.destroy(MessageTray.NotificationDestroyedReason.SOURCE_CLOSED);
        this._source = null;
    }

    _closeDialog() {
        if (this._openTimeout)
            GLib.source_remove(this._openTimeout);
        this._openTimeout = 0;
        const dialog = this._dialog;
        this._dialog = null;
        if (dialog) {
            // Release the grab and destroy synchronously, even with animations disabled.
            dialog.popModal();
            dialog.destroy();
        }
    }

    _reset() {
        this._closeDialog();
        this._pretend.requirements = false;
        this._pretend.distro = null;
        for (const item of this._pretendItems.values())
            item.setToggleState(false);
        try {
            this._stateFile.delete(null);
        } catch (error) {
            if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                console.error(`Andromeda Test: could not reset state: ${error.message}`);
        }
        this._state = {stage: 'new', choices: defaultChoices()};
        this._panel.setLabel(this._entryLabel());
        this._removeNotification();
        notifiedThisRun = false;
        Main.layoutManager.disconnectObject(this);
        this._scheduleNotification();
    }

    disable() {
        this._enabled = false;
        Main.layoutManager.disconnectObject(this);
        if (this._notificationIdle)
            GLib.source_remove(this._notificationIdle);
        this._notificationIdle = 0;
        this._closeDialog();
        this._removeNotification();
        this._panel?.destroy();
        this._panel = null;
        this._pretendItems = null;
        this._pretend = null;
        this._stateFile = null;
        this._state = null;
    }
}

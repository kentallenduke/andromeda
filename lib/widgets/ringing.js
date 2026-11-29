import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {themeSound} from '../soundTheme.js';

// Both widgets own one of these. A single repeating source covers sound and the
// one-minute limit; cancelling also stops a sound already being played.
export class WidgetRing {
    constructor(owner, changed) {
        this._owner = owner;
        this._changed = changed;
        this.active = false;
    }

    start(title, body, snooze = null) {
        this.stop();
        this.active = true;
        this._started = GLib.get_real_time();
        this._cancellable = new Gio.Cancellable();
        this._soundSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.sound'});
        const silence = () => {
            if (!this._soundEnabled())
                this._cancellable.cancel();
        };
        this._soundSettings.connectObject('changed::event-sounds', silence, this);
        const source = this._source = new MessageTray.Source({title: 'Clock', iconName: 'alarm-symbolic'});
        const notification = this._notification = new MessageTray.Notification({source, title, body,
            urgency: MessageTray.Urgency.CRITICAL, privacyScope: MessageTray.PrivacyScope.SYSTEM});
        notification._andromedaClockRing = true;
        source.connectObject('destroy', () => {
            this._source = null;
            this.stop(false);
        }, this._owner);
        notification.connectObject('destroy', () => {
            this._notification = null;
            // Source owns removal/destruction after this signal. Never destroy
            // it recursively while its notification is still being removed.
            this.stop(false);
        }, this._owner);
        if (snooze) {
            notification.addAction('Snooze', () => {
                if (this._notification !== notification || !this.active)
                    return;
                // Snooze owns the state transition. The ordinary stop callback
                // would retire and persist a Once alarm before it can be rearmed.
                this.stop(false, false);
                snooze();
            });
        }
        // addAction destroys the notification after the callback returns.
        notification.addAction('Stop', () => this.stop(false));
        Main.messageTray.add(source);
        source.addNotification(notification);
        const play = () => {
            if (!this._soundEnabled())
                return;
            if (this._cancellable.is_cancelled())
                this._cancellable = new Gio.Cancellable();
            const player = global.display.get_sound_player();
            try {
                player.play_from_theme(themeSound('alarm-clock-elapsed', 'complete'), title, this._cancellable);
            } catch (_) {
                player.play_from_theme('complete', title, this._cancellable);
            }
        };
        play();
        this._repeat = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 7000, () => {
            if (GLib.get_real_time() - this._started >= 60000000) {
                this._repeat = 0;
                this.stop();
                return GLib.SOURCE_REMOVE;
            }
            play();
            return GLib.SOURCE_CONTINUE;
        });
        this._changed();
    }

    _soundEnabled() {
        return this._soundSettings.get_boolean('event-sounds');
    }

    stop(destroyNotification = true, notifyOwner = true) {
        const active = this.active;
        this.active = false;
        if (this._repeat)
            GLib.source_remove(this._repeat);
        this._repeat = 0;
        this._cancellable?.cancel();
        this._cancellable = null;
        this._soundSettings?.disconnectObject(this);
        this._soundSettings = null;
        const source = this._source, notification = this._notification;
        this._source = this._notification = null;
        notification?.disconnectObject(this._owner);
        source?.disconnectObject(this._owner);
        if (destroyNotification)
            source?.destroy();
        if (active && notifyOwner)
            this._changed();
    }

    destroy() { this.stop(); }
}

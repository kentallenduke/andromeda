// Dev-only helper for tools/nested.sh --with-ext: simulates a press-type fingerprint reader on
// the lock screen through the stock code paths (FingerprintManager reader type, then the
// gdm-fingerprint service's info/problem messages), since the nested shell has no fprintd
// device or GDM reauthentication channel. Screenshots go to $FAKE_FINGERPRINT_OUT if set.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as FingerprintManager from 'resource:///org/gnome/shell/gdm/fingerprintManager.js';
import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import {AuthPrompt, AuthPromptStatus} from 'resource:///org/gnome/shell/gdm/authPrompt.js';

const SERVICE = 'gdm-fingerprint';

export default class FakeFingerprint extends Extension {
    enable() {
        this._enabled = true;
        this._played = false;
        this._sources = new Set();
        this._demo = GLib.getenv('FAKE_FINGERPRINT_DEMO');
        this._injections = new InjectionManager();
        if (this._demo === 'password') {
            const demo = this;
            this._injections.overrideMethod(AuthPrompt.prototype, 'begin', original => function (...args) {
                if (!demo._enabled)
                    return original.apply(this, args);
                this.verificationStatus = AuthPromptStatus.VERIFYING;
                this._onAskQuestion({serviceName: 'gdm-password', question: 'Password:', secret: true,
                    answerHandler: () => demo._after(400, () => demo._completePassword(this))});
            });
        }
        this._manager = FingerprintManager.getFingerprintManager();
        // The password demo is a device without a fingerprint reader: leave stock's reader alone.
        if (this._demo !== 'password') {
            this._checkReaderType = this._manager.checkReaderType;
            // The real fprintd has no device here; keep our reader type.
            this._manager.checkReaderType = async () => {};
            this._manager.readerType = FingerprintManager.FingerprintReaderType.PRESS;
            this._manager.emit('reader-type-changed');
        }
        this._out = GLib.getenv('FAKE_FINGERPRINT_OUT');
        if (this._out)
            GLib.mkdir_with_parents(this._out, 0o700);
        if (GLib.getenv('FAKE_FINGERPRINT_WINDOW') === '1') {
            const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
            launcher.setenv('WAYLAND_DISPLAY', global.context.get_wayland_compositor().get_wayland_display(), true);
            launcher.setenv('GDK_BACKEND', 'wayland', true);
            launcher.unsetenv('DISPLAY');
            this._window = launcher.spawnv(['gjs', '-m', `${this.path}/window.js`]);
        }
        // The extension stays enabled across the lock, so start from the session mode change.
        Main.sessionMode.connectObject('updated', () => {
            if (Main.sessionMode.isLocked && !this._played) {
                this._played = true;
                this._after(2500, () => this._play());
            }
        }, this);
        if (this._demo === 'password') {
            this._prepareDesktop().catch(error => {
                log(`fake-fingerprint: desktop setup failed: ${error.message}; locking anyway`);
                this._after(500, () => Main.screenShield.lock(true));
            });
        } else {
            this._after(4000, () => Main.screenShield.lock(true));
        }
    }

    async _prepareDesktop() {
        const extension = Main.extensionManager.lookup('andromeda@kent');
        await extension.stateObj._firstSync;
        await extension.stateObj.featureReady();
        const {desktopHost, io} = await import(`file://${extension.path}/lib/desktopStore.js`);
        const {widgetDefinition} = await import(`file://${extension.path}/lib/desktopWidgets.js`);
        if (!this._enabled)
            return;
        const host = desktopHost();
        await host.ready;
        if (!this._enabled)
            return;
        // nested.sh supplies a throwaway HOME, including this desktop and its store.
        const directory = Gio.File.new_for_path(`${GLib.get_home_dir()}/Desktop`);
        GLib.mkdir_with_parents(directory.get_path(), 0o700);
        const folders = ['Projects', 'Photos', 'Downloads'];
        const files = ['Welcome.txt', 'Ideas.txt', 'Todo.txt'];
        for (const name of folders)
            GLib.mkdir_with_parents(directory.get_child(name).get_path(), 0o700);
        for (const name of files) {
            await io(directory.get_child(name), 'replace_contents_bytes_async', 'replace_contents_finish',
                new GLib.Bytes(new TextEncoder().encode(`${name}\nAndromeda unlock demo\n`)),
                null, false, Gio.FileCreateFlags.NONE, null);
            if (!this._enabled)
                return;
        }
        // A full taskbar so the hotseat ring is visible: pin up to ten installed apps
        // (nested.sh's keyfile settings, never the user's dconf).
        const pinned = Shell.AppSystem.get_default().get_installed()
            .filter(info => info.should_show() && info.get_id())
            .map(info => info.get_id()).sort().slice(0, 10);
        if (pinned.length)
            global.settings.set_strv('favorite-apps', pinned);
        host._settings.set_boolean('desktop-icons-enabled', true);
        host._settings.set_boolean('desktop-widgets-enabled', true);
        const widget = widgetDefinition('clock-analog');
        // A copied desktop may already be full: the widget is optional for the demo.
        const widgetAdded = !!(widget && host.addWidget(widget));
        if (!widgetAdded)
            log('fake-fingerprint: no room for the sample clock widget; continuing without it');
        const deadline = GLib.get_monotonic_time() + 15000000;
        const wait = () => {
            const entries = [...host._actors];
            const shown = ([, actor]) => actor.visible && actor.mapped && actor.has_allocation() && actor.opacity === 255;
            if ([...folders, ...files].every(name => entries.some(entry =>
                entry[0].type === 'file' && entry[0].name === name && shown(entry))) &&
                (!widgetAdded || entries.some(entry => entry[0].type === 'widget' && entry[0].kind === widget.kind && shown(entry))) &&
                !host._widgetAdd && !host._later) {
                // Observe a painted desktop, then leave the paint stack before locking.
                this._desktopPaintId = global.stage.connect('after-paint', () => {
                    global.stage.disconnect(this._desktopPaintId);
                    this._desktopPaintId = 0;
                    this._after(500, () => Main.screenShield.lock(true));
                });
                global.stage.queue_redraw();
            } else if (GLib.get_monotonic_time() < deadline) {
                this._after(100, wait);
            } else {
                log('fake-fingerprint: sample desktop did not appear in time; locking anyway');
                Main.screenShield.lock(true);
            }
        };
        wait();
    }

    _after(ms, callback) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._sources.delete(id);
            callback();
            return GLib.SOURCE_REMOVE;
        });
        this._sources.add(id);
    }

    _services() {
        const prompt = Main.screenShield._dialog?._authPrompt;
        // Only the services that track a fingerprint reader route gdm-fingerprint messages.
        return (prompt?._userVerifier?._authServices ?? []).filter(s => s._handleOnInfo && '_fingerprintManager' in s);
    }

    async _shot(name) {
        if (!this._out)
            return;
        try {
            const screenshot = new Shell.Screenshot();
            const file = `${this._out}/${name}.png`;
            const stream = Gio.File.new_for_path(file).replace(null, false, 0, null);
            await screenshot.screenshot(false, stream);
            stream.close(null);
        } catch (e) {
            log(`fake-fingerprint: screenshot ${name} failed: ${e.message}`);
        }
    }

    _play() {
        const dialog = Main.screenShield._dialog;
        if (!dialog)
            return this._after(1000, () => this._play());
        // Open the password page, as a key press or swipe would.
        dialog._showPrompt?.();
        if (this._demo === 'password') {
            this._after(1500, () => this._typePassword(dialog));
            return;
        }
        this._after(1500, () => {
            const services = this._services();
            log(`fake-fingerprint: ${services.length} auth services, reader ${this._manager.readerType}`);
            for (const s of services) {
                try {
                    s._updateEnabledMechanisms();
                    // What stock does 500 ms after a real gdm-fingerprint conversation starts.
                    s._setFingerprintReady?.(true);
                } catch (e) {
                    log(`fake-fingerprint: mechanism update failed: ${e.message}`);
                }
                log(`fake-fingerprint: mechanisms ${s._enabledMechanisms?.map(m => m.role).join(',')}`);
            }
            this._shot('1-password-page');
            const hint = () => services.forEach(s => s._handleOnInfo(SERVICE, 'Place your finger on the fingerprint reader'));
            hint();
            this._after(1200, () => this._shot('2-place-finger-hint'));
            this._after(4000, () => {
                services.forEach(s => s._handleOnProblem(SERVICE, 'Failed to match fingerprint'));
                this._after(150, () => this._shot('3-failed-scan-wiggle'));
                this._after(1500, () => this._shot('4-failed-scan-message'));
            });
            this._after(8000, () => {
                hint();
                this._after(800, () => this._shot('5-hint-again'));
            });
            this._after(12000, () => {
                services.forEach(s => s._handleOnProblem(SERVICE, 'Failed to match fingerprint'));
                this._after(4000, hint);
            });
            // A second fail/hint cycle, then the same completion callback that a
            // successful PAM fingerprint conversation delivers. Stock unlocks the
            // nested session after Andromeda's bounded lock-open morph.
            this._after(18000, () => {
                const service = this._services()[0];
                if (!service)
                    return;
                service._onVerificationComplete(SERVICE);
                // Real GDM also asks logind to unlock; a nested shell has no
                // reauthentication channel, so enter that stock path locally.
                Main.screenShield.deactivate(false);
                this._after(800, () => this._shot('6-unlocking'));
                this._after(1600, () => this._shot('7-unlocked'));
            });
        });
    }

    _typePassword(dialog) {
        const prompt = dialog._authPrompt;
        prompt._entry.grab_key_focus();
        // Type into the entry itself: a nested shell has no reauthentication channel, so the
        // stock Enter path can't verify anything; the completion below stands in for PAM.
        const text = prompt._entry.clutter_text;
        [...'andromeda'].forEach((letter, index) => this._after(100 * index, () => text.insert_text(letter, -1)));
        this._after(1100, () => this._shot('p1-typed'));
        this._after(2000, () => this._completePassword(prompt));
    }

    _completePassword(prompt) {
        const services = prompt._userVerifier?._authServices ?? [];
        const service = services.find(s => s._enabledMechanisms?.some(mechanism => mechanism.serviceName === 'gdm-password')) ??
            services.find(s => s._onVerificationComplete);
        if (!service)
            throw new Error('fake-fingerprint: no stock password service');
        service._onVerificationComplete('gdm-password');
        Main.screenShield.deactivate(false);
        this._after(250, () => this._shot('p2-unlocking'));
        this._after(1500, () => this._shot('p3-unlocked'));
    }

    disable() {
        this._enabled = false;
        if (this._desktopPaintId)
            global.stage.disconnect(this._desktopPaintId);
        this._desktopPaintId = 0;
        Main.sessionMode.disconnectObject(this);
        this._injections.clear();
        this._window?.force_exit();
        this._window = null;
        this._keyboard = null;
        for (const id of this._sources)
            GLib.source_remove(id);
        this._sources.clear();
        if (this._manager && this._checkReaderType) {
            this._manager.checkReaderType = this._checkReaderType;
            this._manager.readerType = FingerprintManager.FingerprintReaderType.NONE;
            this._manager.emit('reader-type-changed');
            this._manager.checkReaderType();
        }
        this._manager = null;
    }
}

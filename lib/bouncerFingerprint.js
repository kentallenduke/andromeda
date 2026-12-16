import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {Role} from 'resource:///org/gnome/shell/gdm/authServices.js';
import {AuthPromptStatus} from 'resource:///org/gnome/shell/gdm/authPrompt.js';
import {getFingerprintManager, FingerprintReaderType} from 'resource:///org/gnome/shell/gdm/fingerprintManager.js';
import {FINGERPRINT_AUTHENTICATION_KEY} from 'resource:///org/gnome/shell/gdm/settings.js';
import {MessageType} from 'resource:///org/gnome/shell/gdm/userVerifier.js';
import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';

import {destroyFromStockParent, stable} from './a11y.js';
import {animationFile, loadAnimation} from './lottie.js';
import {LottieActor} from './lottieActor.js';
import {motionTime} from './motion.js';

// Lock only. Keep the stock message label and queue, but make the fingerprint hint
// persistent. The verifier's show-message payload omits the service name; its current
// queue item still identifies the service without matching translated PAM strings.
export class BouncerFingerprint {
    constructor(prompt, palette) {
        this._prompt = prompt;
        this._ink = {text: palette.onSurface, variant: palette.onSurfaceVariant, error: palette.error};
    }

    enable() {
        this._enabled = true;
        this._active = this._error = this._success = this._idleOnMap = false;
        const loadToken = this._loadToken = {};
        const names = ['fingerprint_to_error', 'error_to_fingerprint', 'fingerprint_to_unlock'];
        Promise.all(names.map(name => loadAnimation(animationFile(name)))).then(animations => {
            if (!this._enabled || this._loadToken !== loadToken)
                return;
            this._animations = Object.fromEntries(names.map((name, i) => [name, animations[i]]));
            this._render();
        }).catch(e => console.warn(`Andromeda fingerprint animations: ${e.message}`));
        this._overrides = new Map();
        this._services = new Set();
        this._manager = getFingerprintManager();
        const prompt = this._prompt;
        this._verifier = prompt._userVerifier;
        this._settings = this._verifier._settings;
        const message = prompt._message;
        this._stockMessage = {message: message.text, opacity: message.opacity,
            type: message.has_style_class_name('login-dialog-message-warning') ? MessageType.ERROR
                : message.has_style_class_name('login-dialog-message-hint') ? MessageType.HINT : MessageType.INFO};
        this._messageStyle = message.style;
        this._passwordMessage = message.opacity > 0 && this._stockMessage.type !== MessageType.HINT &&
            !this._isFingerprint(this._verifier.currentMessage?.serviceName)
            ? this._stockMessage : null;
        this._manager.connectObject('reader-type-changed', () => this.sync(), this);
        this._settings.connectObject(`changed::${FINGERPRINT_AUTHENTICATION_KEY}`, () => this.sync(), this);
        prompt.connectObject('mechanisms-changed', () => this.sync(),
            'prompted', () => this.sync(), 'reset', () => this._reset(),
            'notify::mapped', () => {
                if (prompt.mapped) {
                    // Sync can restyle the stock message and insert the glyph next to it.
                    this._mapIdle ||= GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        this._mapIdle = 0;
                        if (!this._enabled || !prompt.mapped)
                            return GLib.SOURCE_REMOVE;
                        if (this._idleOnMap && !this._error && !this._success && this._icons && this._animations) {
                            const animation = this._animations.fingerprint_to_error;
                            this._fingerprint.showFrame(animation, animation.data.ip);
                        }
                        this._idleOnMap = false;
                        this.sync();
                        return GLib.SOURCE_REMOVE;
                    });
                } else {
                    // A pending error recovery can't run while hidden; drop the error so a
                    // remap (e.g. a reversed swipe) shows the idle fingerprint, not a stuck error.
                    if (this._error || this._errorTimeout)
                        this._idleOnMap = true;
                    this._cancelError();
                    this._error = false;
                    this._wiggleToken = null;
                    this._fingerprint?.stop();
                }
            },
            'destroy', () => this.disable(false), this);
        prompt._entryArea.connectObject('child-added', () => this.sync(),
            'child-removed', () => this.sync(), this);
        message.connectObject('notify::opacity', () => {
            if (this._writing || message.opacity !== 0)
                return;
            this._stockMessage.opacity = 0;
            this._passwordMessage = false;
            this._render();
        }, this);
        // stock: gdm/authPrompt.js AuthPrompt
        this._override(prompt, 'setMessage', (original, args) => {
            const [text, type] = args;
            this._stockMessage = {message: text, type, opacity: text ? 255 : 0};
            const fingerprint = this._isFingerprint(this._messageService);
            if (!fingerprint)
                this._passwordMessage = text ? {message: text, type} : null;
            if (!this._active)
                return original.apply(prompt, args);
            if (fingerprint && text && type === MessageType.ERROR)
                this._fail();
            this._render();
        });
        // stock: gdm/authPrompt.js AuthPrompt
        this._override(prompt, '_onShowMessage', (original, [args]) => {
            this.sync();
            this._messageService = this._verifier.currentMessage?.serviceName;
            try {
                if (!this._active || !this._isFingerprint(this._messageService))
                    return original.call(prompt, args);
                // Let stock show/announce the line and resolve its queue, running its
                // message wiggle exactly once with Andromeda's motion timing.
                let stockPromise;
                original.call(prompt, {...args, shouldWiggle: false,
                    showMessageResolver: promise => (stockPromise = promise)});
                const feedback = args.message && args.type === MessageType.ERROR
                    ? this._wiggleMessage(message) : Promise.resolve();
                args.showMessageResolver?.(Promise.all([stockPromise, feedback]));
            } finally {
                this._messageService = null;
            }
        });
        // stock: gdm/authPrompt.js AuthPrompt
        this._override(prompt, '_fadeOutMessage', (original, args) => {
            if (this._active && !this._passwordMessage) {
                this._stockMessage.opacity = 0;
                return;
            }
            return original.apply(prompt, args);
        });
        // stock: gdm/authPrompt.js AuthPrompt
        this._override(prompt, '_onVerificationFailed', (original, [args]) => {
            if (!this._active || !this._isFingerprint(args.serviceName) ||
                prompt._queryingService === args.serviceName)
                return original.call(prompt, args);
            // Stock retries the selected password mechanism even when the failed
            // conversation was fingerprint, clearing the entry in the process.
            prompt.stopSpinning();
            if (!args.canRetry)
                prompt.verificationStatus = AuthPromptStatus.VERIFICATION_FAILED;
        });
        // stock: gdm/authPrompt.js AuthPrompt
        this._override(prompt, 'finish', (original, args) => {
            // ScreenShield receives logind's Unlock separately from GDM's
            // verification-complete. Keep its finish/clear path behind the same
            // bounded animation, or it would dispose the verifier mid-morph.
            if (this._completion) {
                this._finishes ??= [];
                this._finishes.push(() => original.apply(prompt, args));
                return;
            }
            return original.apply(prompt, args);
        });
        this.sync();
    }

    _override(target, name, handler) {
        const original = target[name];
        const saved = {name, original, descriptor: Object.getOwnPropertyDescriptor(target, name)};
        if (!this._overrides.has(target))
            this._overrides.set(target, []);
        this._overrides.get(target).push(saved);
        const state = this;
        target[name] = function (...args) {
            if (!state._enabled || !state._overrides.get(target)?.includes(saved))
                return original.apply(this, args);
            return handler(original, args);
        };
    }

    _restore(target) {
        for (const {name, descriptor} of this._overrides.get(target) ?? []) {
            if (descriptor)
                Object.defineProperty(target, name, descriptor);
            else
                delete target[name];
        }
        this._overrides.delete(target);
    }

    _isFingerprint(serviceName) {
        return !!serviceName && (this._verifier._authServices ?? []).some(service =>
            service._enabledMechanisms?.some(m => m.role === Role.FINGERPRINT && m.serviceName === serviceName));
    }

    sync() {
        if (!this._enabled || !this._prompt.get_stage())
            return;
        const services = this._verifier._authServices ?? [];
        for (const service of [...this._services]) {
            if (!services.includes(service)) {
                if (this._completion?.service === service)
                    this._releaseCompletion(false);
                service.disconnectObject(this);
                this._restore(service);
                this._services.delete(service);
            }
        }
        for (const service of services) {
            if (this._services.has(service))
                continue;
            this._services.add(service);
            service.connectObject('mechanisms-changed', () => this.sync(), 'destroy', () => {
                if (this._completion?.service === service)
                    this._releaseCompletion(false);
                this._restore(service);
                this._services.delete(service);
            }, this);
            // AuthServices emits verification-complete without its service argument.
            // Observe it before stock discards that argument and starts the unlock.
            // stock: gdm/authServices.js AuthServices
            this._override(service, '_onVerificationComplete', (original, args) => {
                if (this._active && this._isFingerprint(args[0])) {
                    this._succeed(service, original, args);
                    return;
                }
                return original.apply(service, args);
            });
        }
        const active = this._manager.readerFound &&
            this._settings.get_boolean(FINGERPRINT_AUTHENTICATION_KEY) &&
            // Stock marks the mechanism ready only once the gdm-fingerprint conversation runs for
            // this user (a reader with no enrolled finger never gets there): no cue before that.
            services.some(service => service._enabledMechanisms?.some(m => m.role === Role.FINGERPRINT && m.ready !== false)) &&
            this._prompt._entry === this._prompt._passwordEntry;
        const changed = active !== this._active;
        this._active = active;
        if (!active) {
            this._resetFeedback();
            this._icons?.hide();
            if (changed)
                this._restoreMessage();
            this._releaseCompletion();
            return;
        }
        if (!this._icons) {
            this._icons = stable(new St.Widget({style_class: 'andromeda-bouncer-fingerprint',
                layout_manager: new Clutter.BinLayout(), x_align: Clutter.ActorAlign.CENTER}));
            this._fingerprint = new LottieActor();
            this._icons.add_child(this._fingerprint);
            this._prompt._inputWell.insert_child_below(this._icons, this._prompt._message);
        }
        this._icons.show();
        this._render();
    }

    _render() {
        if (!this._enabled || !this._active || !this._prompt.get_stage())
            return;
        const ink = this._prompt._chromeosInk ?? this._ink;
        const text = this._passwordMessage ? this._passwordMessage.message
            : this._error ? 'Fingerprint not recognized'
                : this._manager.readerType === FingerprintReaderType.SWIPE
                    ? 'Swipe your finger across the sensor' : 'Touch the fingerprint sensor';
        const type = this._passwordMessage ? this._passwordMessage.type
            : this._error ? MessageType.ERROR : MessageType.HINT;
        this._writing = true;
        try {
            const original = this._overrides.get(this._prompt).find(saved => saved.name === 'setMessage').original;
            // Avoid repeating the accessible notification on unrelated prompt updates.
            const message = this._prompt._message;
            if (message.text !== text || message.opacity !== 255 ||
                message.has_style_class_name('login-dialog-message-warning') !== (type === MessageType.ERROR))
                original.call(this._prompt, text, type);
            // The sheet prompt also owns the label color while fingerprint is inactive.
            if (!ink.sheet)
                message.style = `color: ${type === MessageType.ERROR ? ink.error : ink.variant};`;
            if (this._fingerprint) {
                // AOSP's primary fill is a solid background disc. Leave that fill
                // transparent on our wallpaper/card; primary/onPrimary ink stays
                // onSurface and every red layer uses the lock palette's error.
                this._fingerprint.colours = {primary: {fl: '#00000000', st: ink.text},
                    onPrimary: ink.text, red200: ink.error};
                if (!this._fingerprint.animation && this._animations) {
                    const name = this._success ? 'fingerprint_to_unlock' : 'fingerprint_to_error';
                    const animation = this._animations[name];
                    this._fingerprint.showFrame(animation, this._error || this._success ? animation.data.op : animation.data.ip);
                }
                this._fingerprint.queue_repaint();
            }
        } finally {
            this._writing = false;
        }
    }

    _fail() {
        if (this._success)
            return;
        this._cancelError();
        this._error = true;
        this._play('fingerprint_to_error', () => {
            this._errorTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, motionTime(1500), () => {
                this._errorTimeout = 0;
                this._play('error_to_fingerprint', () => {
                    this._error = false;
                    this._render();
                });
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    _play(name, complete = null, maxDuration = Infinity) {
        if (this._animations && this._fingerprint)
            this._fingerprint.play(this._animations[name], complete, maxDuration);
        else
            complete?.();
    }

    _succeed(service, original, args) {
        if (this._completion)
            return;
        this._cancelError();
        this._error = false;
        this._success = true;
        this._render();
        this._completion = {service, original, args};
        // A stalled/unmapped frame clock must never strand authentication. Start
        // the watchdog before play(), which completes inline with motion off.
        const duration = Math.min(600, adjustAnimationTime(motionTime(this._animations?.fingerprint_to_unlock.duration ?? 0)));
        if (duration > 0 && this._fingerprint?.animated) {
            this._unlockTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, duration, () => {
                this._unlockTimeout = 0;
                const animation = this._animations.fingerprint_to_unlock;
                this._fingerprint.showFrame(animation, animation.data.op);
                this._releaseCompletion();
                return GLib.SOURCE_REMOVE;
            });
        }
        this._play('fingerprint_to_unlock', () => this._releaseCompletion(), 600);
    }

    _releaseCompletion(deliver = true) {
        if (this._unlockTimeout)
            GLib.source_remove(this._unlockTimeout);
        this._unlockTimeout = 0;
        const pending = this._completion;
        this._completion = null;
        const finishes = this._finishes ?? [];
        this._finishes = [];
        if (deliver && pending)
            pending.original.apply(pending.service, pending.args);
        if (deliver) {
            for (const finish of finishes)
                finish();
        }
    }

    _cancelError() {
        if (this._errorTimeout)
            GLib.source_remove(this._errorTimeout);
        this._errorTimeout = 0;
    }

    _resetFeedback() {
        this._cancelError();
        this._error = this._success = false;
        if (!this._icons)
            return;
        this._fingerprint.stop();
        if (this._animations) {
            const animation = this._animations.fingerprint_to_error;
            this._fingerprint.showFrame(animation, animation.data.ip);
        }
        this._prompt._message.remove_transition('translation-x');
        this._prompt._message.translation_x = 0;
    }

    _reset() {
        this._releaseCompletion(false);
        this._passwordMessage = false;
        this._stockMessage.opacity = 0;
        this._resetFeedback();
        this.sync();
    }

    _restoreMessage() {
        if (!this._prompt.get_stage())
            return;
        this._writing = true;
        try {
            const original = this._overrides.get(this._prompt).find(saved => saved.name === 'setMessage').original;
            original.call(this._prompt, this._stockMessage.message, this._stockMessage.type);
            this._prompt._message.opacity = this._stockMessage.opacity;
            if (!this._prompt._chromeosInk?.sheet)
                this._prompt._message.style = this._messageStyle;
        } finally {
            this._writing = false;
        }
    }

    async _wiggleMessage(message) {
        if (!St.Settings.get().enable_animations)
            return;
        const token = this._wiggleToken = {};
        const offset = 6 * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        message.translation_x = 0;
        try {
            for (const params of [
                {translation_x: -offset, mode: Clutter.AnimationMode.EASE_OUT_QUAD},
                {translation_x: offset, mode: Clutter.AnimationMode.LINEAR, repeatCount: 3, autoReverse: true},
                {translation_x: 0, mode: Clutter.AnimationMode.EASE_IN_QUAD},
            ]) {
                if (this._wiggleToken !== token)
                    return;
                await message.easeAsync({...params, duration: motionTime(65)});
            }
        } catch (error) {
            if (this._wiggleToken === token)
                console.warn(`Andromeda fingerprint wiggle: ${error.message}`);
        } finally {
            if (this._wiggleToken === token)
                this._wiggleToken = null;
        }
    }

    disable(restore = true) {
        if (!this._enabled)
            return;
        this._enabled = false;
        this._active = false;
        this._loadToken = null;
        // Stopping easeAsync resolves its promise. Its next leg must never run
        // after disable, or after the prompt's parent has disposed the label.
        this._wiggleToken = null;
        if (this._mapIdle)
            GLib.source_remove(this._mapIdle);
        this._mapIdle = 0;
        this._cancelError();
        if (!restore)
            this._releaseCompletion(false);
        else
            this._fingerprint?.stop();
        this._manager.disconnectObject(this);
        this._settings.disconnectObject(this);
        this._prompt.disconnectObject(this);
        // AuthPrompt destroys its entries/input well in its earlier destroy handler.
        if (restore) {
            this._prompt._entryArea.disconnectObject(this);
            this._prompt._message.disconnectObject(this);
            this._prompt._message.remove_transition('translation-x');
            this._prompt._message.translation_x = 0;
            this._restoreMessage();
            destroyFromStockParent(this._icons);
            this._icons = this._fingerprint = null;
        }
        for (const service of this._services)
            service.disconnectObject(this);
        for (const target of this._overrides.keys())
            this._restore(target);
        this._services.clear();
        if (restore)
            this._releaseCompletion();
        this._icons = this._fingerprint = null;
    }
}

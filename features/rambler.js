import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Spinner} from 'resource:///org/gnome/shell/ui/animation.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js';

import {copyPrivateText} from './clipboard.js';
import {bottomOsdPosition} from './osd.js';
import {stable} from '../lib/a11y.js';
import {hasImFocus, insertText, isTerminal} from '../lib/insertText.js';
import {easeActor, STANDARD_ACCELERATE, STANDARD_DECELERATE} from '../lib/motion.js';
import {exportRamblerStatus, modelStatus, RamblerHelper} from '../lib/ramblerHelper.js';
import {RamblerSession} from '../lib/ramblerSession.js';
import {markUsed} from '../lib/tipsUsage.js';

const SHORTCUT = 'rambler-shortcut';
const READY_NOTIFIED = 'rambler-ready-notified';
const MIC = 'audio-input-microphone-symbolic';
const FINISH_KEYS = [Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_ISO_Enter, Clutter.KEY_space];
let activeRambler = null;
const now = () => GLib.get_monotonic_time() / 1000;
const clock = {
    now,
    after(ms, callback) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.ceil(ms), () => {
            callback();
            return GLib.SOURCE_REMOVE;
        });
        return () => GLib.source_remove(id);
    },
};

function shortcutLabel(binding, event) {
    const M = Clutter.ModifierType;
    const modifiers = binding.get_modifiers();
    const names = [[M.CONTROL_MASK, 'Ctrl'], [M.MOD1_MASK, 'Alt'], [M.SHIFT_MASK, 'Shift'],
        [M.SUPER_MASK | M.MOD4_MASK, 'Super'], [M.HYPER_MASK, 'Hyper'], [M.META_MASK, 'Meta'],
        [M.MOD2_MASK, 'Mod2'], [M.MOD3_MASK, 'Mod3'], [M.MOD5_MASK, 'Mod5']];
    const symbol = event.get_key_symbol();
    const unicode = Clutter.keysym_to_unicode(symbol);
    const key = unicode > 32 && unicode !== 127 ? String.fromCodePoint(unicode).toUpperCase()
        : Clutter.keyval_name(symbol)?.replaceAll('_', ' ');
    return [...names.filter(([mask]) => modifiers & mask).map(([, label]) => label), key].join('+');
}

export function dictationContext(window) {
    const hadImFocus = hasImFocus();
    const [surrounding, cursor] = hadImFocus ? Main.inputMethod.getSurroundingText() : [null, null];
    const beforeCaret = typeof surrounding === 'string' && Number.isInteger(cursor)
        ? Array.from(surrounding).slice(0, cursor).join('') : null;
    return {window, beforeCaret, hadImFocus, terminal: isTerminal(window)};
}

export function dictationAvailable() {
    return activeRambler !== null;
}

export function dictationShortcutLabel() {
    const accelerator = activeRambler?._settings.get_strv(SHORTCUT)[0] ?? '';
    const match = /^((?:<[A-Za-z0-9_]+>)*)([A-Za-z0-9_]+)$/u.exec(accelerator);
    if (!match)
        return '';
    const [, modifiers, key] = match;
    const order = ['Super', 'Ctrl', 'Alt', 'Shift'];
    const names = new Map([
        ['super', 'Super'], ['mod4', 'Super'],
        ['control', 'Ctrl'], ['primary', 'Ctrl'], ['ctrl', 'Ctrl'], ['ctl', 'Ctrl'],
        ['alt', 'Alt'], ['mod1', 'Alt'], ['shift', 'Shift'], ['shft', 'Shift'],
    ]);
    const parsed = [...modifiers.matchAll(/<([^>]+)>/gu)].map(([, modifier]) => names.get(modifier.toLowerCase()));
    if (parsed.includes(undefined))
        return '';
    return [...order.filter(name => parsed.includes(name)), key[0].toUpperCase() + key.slice(1)].join('+');
}

export function startDictation(context) {
    const feature = activeRambler;
    if (feature?._session.phase !== 'idle')
        return false;
    feature._monitor = context.window?.get_monitor() ?? global.display.get_current_monitor();
    feature._session.press({...context, toggle: true, mask: 0, keycode: null, shortcut: dictationShortcutLabel()},
        feature._microphoneMessage());
    markUsed(feature._settings, 'dictation');
    return true;
}

const DictationPill = GObject.registerClass(
class DictationPill extends St.Widget {
    _init() {
        super._init({style_class: 'chromeos-osd andromeda-dictation', visible: false,
            accessible_role: Atk.Role.STATUSBAR, layout_manager: new Clutter.BinLayout(),
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY});
        this.set_pivot_point(0.5, 0.5);
        stable(this);

        const center = Clutter.ActorAlign.CENTER;
        const row = stable(new St.BoxLayout({style_class: 'andromeda-dictation-row'}));
        this.add_child(row);
        this.circle = stable(new St.Widget({style_class: 'andromeda-dictation-circle', y_align: center,
            layout_manager: new Clutter.BinLayout()}));
        row.add_child(this.circle);
        this.glyph = new St.Icon({icon_size: 18, x_align: center, y_align: center});
        this.spinner = new Spinner(18, {hideOnStop: true});
        this.spinner.set_x_align(center);
        this.spinner.set_y_align(center);
        this.circle.add_child(this.glyph);
        this.circle.add_child(this.spinner);
        this.meter = stable(new St.BoxLayout({style_class: 'andromeda-dictation-meter', y_align: center}));
        row.add_child(this.meter);
        this.bars = Array.from({length: 12}, () => {
            const bar = new St.Widget({style_class: 'andromeda-dictation-bar', y_align: center});
            bar.set_pivot_point(0.5, 0.5);
            this.meter.add_child(bar);
            return bar;
        });
        const labels = stable(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, y_align: center,
            style_class: 'andromeda-dictation-labels'}));
        this.titleLabel = new St.Label({style_class: 'andromeda-dictation-title'});
        this.subtitleLabel = new St.Label({style_class: 'andromeda-dictation-subtitle'});
        labels.add_child(this.titleLabel);
        labels.add_child(this.subtitleLabel);
        row.add_child(labels);
    }

    setContent(title, {subtitle = '', icon = MIC, listening = false, working = false} = {}) {
        this.remove_style_pseudo_class('live');
        this._live = false;
        this.meter.visible = listening;
        if (listening) {
            for (const bar of this.bars) {
                bar.remove_all_transitions();
                bar.scale_y = 0.2;
            }
        }
        this.titleLabel.text = title;
        this.subtitleLabel.text = subtitle;
        this.subtitleLabel.visible = !!subtitle;
        this.accessible_name = subtitle ? `${title}. ${subtitle}` : title;
        this.glyph.icon_name = icon;
        const spin = working && St.Settings.get().enable_animations;
        this.glyph.visible = !spin;
        if (spin)
            this.spinner.play();
        else
            this.spinner.stop();
    }

    live() {
        this._live = true;
        this.add_style_pseudo_class('live');
    }

    level(value) {
        if (!this._live || !this.meter.visible)
            return;
        value = Math.max(0, Math.min(1, value));
        const animate = St.Settings.get().enable_animations;
        this.bars.forEach((bar, i) => {
            const weight = 1 - Math.abs(i - 5.5) / 8;
            const scale_y = 0.2 + 0.8 * value * weight;
            if (animate)
                easeActor(bar, {scale_y, duration: 80}, STANDARD_DECELERATE);
            else
                bar.scale_y = scale_y;
        });
    }

    measure() {
        // Measure the layout directly; measuring a uiGroup child through the actor queues a relayout.
        const theme = this.get_theme_node();
        const [minWidth, width] = this.layout_manager.get_preferred_width(this, -1);
        const [, naturalWidth] = theme.adjust_preferred_width(minWidth, width);
        const [minHeight, height] = this.layout_manager.get_preferred_height(this, width);
        const [, naturalHeight] = theme.adjust_preferred_height(minHeight, height);
        return [naturalWidth, naturalHeight];
    }
});

export class RamblerFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._privacy = new Gio.Settings({schema_id: 'org.gnome.desktop.privacy'});
        this._mixer = getMixerControl();
        this._theme = St.ThemeContext.get_for_stage(global.stage);
        this._pill = new DictationPill();
        Main.uiGroup.add_child(this._pill);
        let allocatedWidth, allocatedHeight;
        this._pill.connectObject(
            'button-press-event', (_pill, event) => this._pressEvent(event),
            'touch-event', (_pill, event) => event.type() === Clutter.EventType.TOUCH_BEGIN
                ? this._pressEvent(event) : Clutter.EVENT_PROPAGATE,
            'style-changed', () => this._queuePosition(),
            'notify::allocation', pill => {
                // Text can settle to a different size after mapping at fractional scale.
                const box = pill.allocation;
                const width = box.get_width();
                const height = box.get_height();
                if (width === allocatedWidth && height === allocatedHeight)
                    return;
                allocatedWidth = width;
                allocatedHeight = height;
                this._queuePosition();
            }, this);
        const keys = new Clutter.KeyController();
        keys.connectObject('key-press', controller => {
            const [, symbol] = controller.get_key();
            if (symbol === Clutter.KEY_Escape)
                this._session.cancel();
            else if (this._session.isToggle && FINISH_KEYS.includes(symbol) &&
                !(Clutter.get_current_event()?.get_flags() & Clutter.EventFlags.FLAG_REPEATED))
                this._session.finish();
            return Clutter.EVENT_STOP;
        }, 'key-release', controller => {
            const [, , keycode] = controller.get_key();
            this._session.keyReleased(keycode);
            this._session.modifiersChanged();
            return Clutter.EVENT_STOP;
        }, 'modifier-change', () => this._session.modifiersChanged(), this);
        this._pill.add_action(keys);
        this._keys = keys;
        this._theme.connectObject('changed', () => this._queuePosition(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this._queuePosition(), this);
        this._settings.connectObject('changed::taskbar-enabled', () => this._queuePosition(),
            'changed::taskbar-position', () => this._queuePosition(), this);
        this._privacy.connectObject('changed::disable-microphone', () => {
            if (this._privacy.get_boolean('disable-microphone'))
                this._session.cancel();
        }, this);

        this._helper = new RamblerHelper(this._extension.path,
            event => this._helperEvent(event), () => this._helperFailed());
        this._session = new RamblerSession({
            clock, helper: this._helper,
            pill: {
                listening: toggle => this._show('Listening', {listening: true,
                    subtitle: toggle ? 'Enter to type · Esc cancels' : 'Let go to type · Esc cancels'}),
                live: () => this._pill.live(),
                level: value => this._pill.level(value),
                grab: () => this._grabPill(),
                ungrab: () => this._ungrabPill(),
                writing: () => this._show('Writing…', {working: true, icon: 'content-loading-symbolic'}),
                message: title => this._show(title, {icon: 'dialog-information-symbolic'}),
                hide: duration => this._hide(duration),
            },
            target: {
                modifiers: () => global.get_pointer()[2],
                isFocused: ({window}) => !!window && global.display.focus_window === window,
                insert: (text, {window}, onInserted, inputDeadline) => {
                    this._insertion = new Gio.Cancellable();
                    return insertText(text, {window, waitForImFocus: true, pasteFallback: false,
                        waitForSafeInput: true, inputDeadline, onInserted, cancellable: this._insertion});
                },
                cancelInsert: () => {
                    this._insertion?.cancel();
                    this._insertion = null;
                },
                copy: copyPrivateText,
            },
        });
        activeRambler = this;

        const feature = this;
        this._modelStatus = ['installing', 0];
        this._statusObject = exportRamblerStatus({
            get ModelStatus() {
                return feature._modelStatus;
            },
            Retry() {
                feature._prepare();
            },
        });
        this._prepare();
        Main.wm.addKeybinding(SHORTCUT, this._settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL, (_display, _window, event, binding) => this._press(event, binding));
        this._keybinding = true;
    }

    _press(event, binding) {
        if (this._session.phase !== 'idle')
            return;
        const window = global.display.focus_window;
        const context = dictationContext(window);
        this._monitor = window?.get_monitor() ?? global.display.get_current_monitor();
        this._session.press({...context,
            mask: binding.get_mask(), keycode: event.get_key_code(), shortcut: shortcutLabel(binding, event)},
            this._microphoneMessage());
        markUsed(this._settings, 'dictation');
    }

    _microphoneMessage() {
        if (this._privacy.get_boolean('disable-microphone'))
            return 'Microphone access is off';
        const source = this._mixer.get_default_source();
        if (!source)
            return 'No microphone found';
        return source.is_muted ? 'Microphone is muted' : null;
    }

    _grabPill() {
        this._pill.reactive = true;
        this._grab = Main.pushModal(this._pill, {actionMode: Shell.ActionMode.NONE});
        if (!this._grab || this._grab.is_revoked())
            return false;
        this._grab.connectObject('notify::revoked', grab => {
            if (grab.is_revoked())
                this._session.cancel();
        }, this);
        return true;
    }

    _ungrabPill() {
        const grab = this._grab;
        this._grab = null;
        if (grab) {
            grab.disconnectObject(this);
            Main.popModal(grab);
        }
        this._pill.reactive = false;
    }

    _pressEvent(event) {
        if (this._session.phase !== 'holding')
            return Clutter.EVENT_PROPAGATE;
        if (this._session.isToggle) {
            // Under the modal grab, presses outside the pill also arrive here.
            const [x, y] = event.get_coords();
            const {origin, size} = this._pill.get_transformed_extents();
            if (x >= origin.x && x < origin.x + size.width && y >= origin.y && y < origin.y + size.height) {
                this._session.finish();
                return Clutter.EVENT_STOP;
            }
        }
        this._session.cancel();
        return Clutter.EVENT_STOP;
    }

    _show(title, options) {
        const pill = this._pill;
        if (this._fading) {
            this._fading = false;
            pill.remove_all_transitions();
            pill.opacity = 255;
        }
        pill.setContent(title, options);
        if (!pill.visible) {
            const animate = St.Settings.get().enable_animations;
            pill.opacity = animate ? 0 : 255;
            pill.set_scale(animate ? 0.95 : 1, animate ? 0.95 : 1);
            global.compositor.disable_unredirect();
            this._unredirect = true;
            pill.show();
            if (animate)
                easeActor(pill, {opacity: 255, scale_x: 1, scale_y: 1, duration: 150}, STANDARD_DECELERATE);
        }
        Main.uiGroup.set_child_above_sibling(pill, null);
        this._queuePosition();
    }

    _hide(duration = 0) {
        this._cancelPosition();
        const pill = this._pill;
        const finish = () => {
            this._fading = false;
            pill.spinner.stop();
            pill.hide();
            if (this._unredirect) {
                global.compositor.enable_unredirect();
                this._unredirect = false;
            }
        };
        pill.remove_all_transitions();
        if (duration && pill.visible && St.Settings.get().enable_animations) {
            this._fading = true;
            easeActor(pill, {opacity: 0, duration, onComplete: finish}, STANDARD_ACCELERATE);
        } else {
            finish();
        }
    }

    _queuePosition() {
        if (!this._pill.visible || this._positionId)
            return;
        this._positionId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._positionId = 0;
            const monitor = Main.layoutManager.monitors[this._monitor] ?? Main.layoutManager.primaryMonitor;
            if (monitor) {
                const [width, height] = this._pill.measure();
                const [x, y] = bottomOsdPosition(monitor, width, height, this._theme.scale_factor, this._settings);
                this._pill.set_position(Math.round(x), Math.round(y));
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelPosition() {
        if (this._positionId)
            global.compositor.get_laters().remove(this._positionId);
        this._positionId = 0;
    }

    _prepare() {
        if (this._preparePending)
            return;
        this._preparePending = true;
        this._setStatus(['installing', 0]);
        if (!this._helper.send('prepare'))
            this._setStatus(['engine-install-failed', 0]);
    }

    _helperEvent(event) {
        const status = modelStatus(event);
        if (status)
            this._setStatus(status);
        if (event.code === 'transcription-failed')
            console.warn('Andromeda Dictation: transcription failed');
        else if (event.code === 'download-failed')
            console.warn('Andromeda Dictation: model download failed');
        this._session.event(event);
    }

    _helperFailed() {
        this._setStatus([this._modelStatus[0] === 'downloading' ? 'download-failed' : 'engine-install-failed', 0]);
        this._session.helperFailed();
    }

    _setStatus(status) {
        this._modelStatus = status;
        this._statusObject?.emit_property_changed('ModelStatus', new GLib.Variant('(si)', status));
        if (status[0] !== 'installing' && status[0] !== 'downloading')
            this._preparePending = false;
        if (status[0] === 'ready' && !this._settings.get_boolean(READY_NOTIFIED)) {
            this._settings.set_boolean(READY_NOTIFIED, true);
            const source = this._readySource = new MessageTray.Source({title: 'Dictation', iconName: MIC});
            source.connectObject('destroy', () => { this._readySource = null; }, this);
            Main.messageTray.add(source);
            const label = dictationShortcutLabel();
            const notification = new MessageTray.Notification({source, title: 'Dictation is ready',
                body: label ? `Hold ${label} and speak.` : 'Pick Dictate in Drop-in and speak.',
                isTransient: false, urgency: MessageTray.Urgency.NORMAL});
            notification._andromedaSilent = true;
            source.addNotification(notification);
        }
    }

    disable() {
        activeRambler = null;
        const source = this._readySource;
        this._readySource = null;
        source?.disconnectObject(this);
        source?.destroy();
        if (this._keybinding)
            Main.wm.removeKeybinding(SHORTCUT);
        this._keybinding = false;
        this._statusObject?.unexport();
        this._statusObject = null;
        this._preparePending = false;
        this._session?.disable();
        this._session = null;
        this._helper = null;
        this._settings.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._theme?.disconnectObject(this);
        this._privacy?.disconnectObject(this);
        this._keys?.disconnectObject(this);
        this._pill?.disconnectObject(this);
        this._pill?.destroy();
        this._pill = this._keys = this._mixer = this._privacy = this._theme = null;
    }
}

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {isUserSession} from '../lib/sessionMode.js';
import {holdStable, stable, stableTree} from '../lib/a11y.js';
import {ASSISTANTS} from '../lib/assistants.js';
import {addCompactButton, compactButtonMinWidth} from '../lib/compactCircle.js';
import {EnergyEffect, prepareEnergy} from '../lib/energyEffect.js';
import {ensureDesktopEntry} from '../lib/magicPointerDesktopEntry.js';
import {placeInStatusArea} from '../lib/panelOrder.js';
import {markUsed} from '../lib/tipsUsage.js';
import {topBarHighlightHeight} from '../lib/topBarHeight.js';
import {WiggleDetector} from '../lib/wiggleDetector.js';
import {MagicPointerOverlay} from './magicPointerOverlay.js';

export class MagicPointerFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._enabled = true;
        this._active = false;
        this._energyWarmup = new Gio.Cancellable();
        this._energyWarmupId = 0;
        this._desktopEntryCancellable = new Gio.Cancellable();
        this._desktopEntryId = 0;
        this._desktopEntryPromise = Promise.resolve();
        this._wiggleSampleId = 0;
        this._touchpad = false;
        this._detector = new WiggleDetector(this._settings.get_int('magic-pointer-sensitivity'));
        this._detector.connect('triggered', () => {
            if (!this._active && Main.modalCount === 0 && !Main.overview.visible)
                this.toggle();
        });
        this._panel = new PanelMenu.Button(0.0, 'Glint', true);
        const themeContext = St.ThemeContext.get_for_stage(global.stage);
        addCompactButton(this._panel, Main.panel, themeContext);
        this._panel.add_style_class_name('andromeda-magic-pointer-button');
        this._icon = new St.Icon({
            gicon: Gio.icon_new_for_string(`${this._extension.path}/icons/magic-pointer-cursor-symbolic.svg`),
            style_class: 'system-status-icon andromeda-magic-pointer-icon',
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
        });
        const scale = themeContext.scale_factor;
        this._circle = stable(new St.Bin({
            y_expand: false, x_expand: false, x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER, child: this._icon}));
        // PanelMenu.ButtonBox allocates its first child to the entire bar height.
        const centre = stable(new St.Widget({layout_manager: new Clutter.BinLayout()}));
        centre.add_child(this._circle);
        this._panel.add_child(centre);
        stableTree(this._panel.container);
        this._buttonEnergy = new EnergyEffect(ASSISTANTS[0], {kind: 'button', fill: true, scale});
        this._buttonEnergy.intensity = 0;
        this._circle.add_effect_with_name('andromeda-energy', this._buttonEnergy);
        this._syncAssistant();
        // Follow the panel font for the fill height and leave room for the glyph.
        const syncCircle = () => {
            const nextScale = themeContext.scale_factor;
            const node = Main.panel.get_theme_node();
            const height = topBarHighlightHeight(node, nextScale);
            const compact = Main.panel.has_style_class_name('andromeda-compact');
            const width = compactButtonMinWidth(node, nextScale, compact) - 2 * node.get_length('-andromeda-highlight-inset');
            const glyph = this._icon.get_stage() ? this._icon.get_theme_node().get_length('icon-size') : 16 * nextScale;
            const {geometry} = this._buttonEnergy;
            geometry.scale = nextScale;
            geometry.radius = height / (2 * nextScale);
            this._circle.set_size(Math.max(width, height, Math.round(glyph + 8 * nextScale)), height);
        };
        themeContext.connectObject('notify::scale-factor', syncCircle, this);
        Main.panel.connectObject('style-changed', syncCircle, this);
        this._icon.connectObject('style-changed', syncCircle, this);
        this._panel.connectObject('button-press-event', () => {
            this.toggle();
            return Clutter.EVENT_STOP;
        }, 'key-press-event', (_actor, event) => {
            if ([Clutter.KEY_space, Clutter.KEY_Return].includes(event.get_key_symbol())) {
                this.toggle();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }, this);
        Main.panel.addToStatusArea(`${this._extension.uuid}-magic-pointer`, this._panel);
        placeInStatusArea(this._panel, 'magic-pointer');
        syncCircle();
        this._overlay = new MagicPointerOverlay(this._extension, this._settings, this._panel,
            () => this._setActive(false), this._buttonEnergy, () => {
                if (this._enabled && !this._active)
                    this._setActive(true);
            }, () => this._queueDesktopEntry());
        Main.wm.addKeybinding('magic-pointer-shortcut', this._settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.POPUP, () => this.toggle());
        this._settings.connectObject('changed::magic-pointer-sensitivity', () =>
            this._detector.setSensitivity(this._settings.get_int('magic-pointer-sensitivity')),
        'changed::magic-pointer-wiggle', () => this._resetWiggle(),
        'changed::cursor-shake-enabled', () => this._resetWiggle(),
        'changed::magic-pointer-web-engine', () => this._queueDesktopEntry(),
        'changed::magic-pointer-assistant', () => this._syncAssistant(), this);
        this._deviceChanged(global.backend.get_last_input_device());
        global.backend.connectObject('last-device-changed', (_backend, device) => this._deviceChanged(device),
            'keymap-layout-group-changed', () => this._detector.reset(), this);
        global.backend.get_cursor_tracker().connectObject('position-invalidated', () => this._queueWiggleSample(), this);
        global.stage.connectObject('captured-event', (_stage, event) => {
            const type = event.type();
            if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.BUTTON_RELEASE)
                this._detector.ignore(GLib.get_monotonic_time() / 1000, type === Clutter.EventType.BUTTON_PRESS);
            return Clutter.EVENT_PROPAGATE;
        }, this);
        global.display.connectObject('grab-op-begin', () =>
            this._detector.ignore(GLib.get_monotonic_time() / 1000, true),
        'grab-op-end', () => this._detector.ignore(GLib.get_monotonic_time() / 1000), this);
        Main.layoutManager.connectObject('monitors-changed', () => {
            this._detector.reset();
            this._setActive(false);
        }, this);
        if (Main.layoutManager._startingUp) {
            Main.layoutManager.connectObject('startup-complete', () => {
                this._queueEnergyWarmup();
                this._queueDesktopEntry();
            }, this);
        } else {
            this._queueEnergyWarmup();
            this._queueDesktopEntry();
        }
    }

    _queueDesktopEntry() {
        if (!this._enabled || this._desktopEntryId || !isUserSession(Main.sessionMode))
            return;
        this._desktopEntryId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            this._desktopEntryId = 0;
            if (this._enabled && isUserSession(Main.sessionMode)) {
                const cancellable = this._desktopEntryCancellable;
                // An icon can arrive during the initial write. Let its refresh
                // finish last so an older fallback cannot overwrite the site icon.
                this._desktopEntryPromise = this._desktopEntryPromise.then(() => {
                    if (!cancellable.is_cancelled())
                        return ensureDesktopEntry(this._extension.path, this._settings, cancellable);
                    return undefined;
                }).catch(error => {
                    if (!cancellable.is_cancelled())
                        console.warn(`Glint desktop entry: ${error.message}`);
                });
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _queueEnergyWarmup() {
        if (!this._enabled || this._energyWarmupId || !isUserSession(Main.sessionMode))
            return;
        this._energyWarmupId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            this._energyWarmupId = 0;
            if (this._enabled && isUserSession(Main.sessionMode))
                prepareEnergy(this._energyWarmup);
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncAssistant() {
        const provider = ASSISTANTS.find(item => item.id === this._settings.get_string('magic-pointer-assistant')) ?? ASSISTANTS[0];
        this._buttonEnergy?.setProvider(provider);
        this._buttonEnergy?.get_actor()?.queue_redraw();
    }

    _deviceChanged(device) {
        const type = device?.get_device_type();
        if (![Clutter.InputDeviceType.POINTER_DEVICE, Clutter.InputDeviceType.TOUCHPAD_DEVICE,
            Clutter.InputDeviceType.TABLET_DEVICE].includes(type))
            return;
        this._touchpad = type === Clutter.InputDeviceType.TOUCHPAD_DEVICE;
        this._detector.reset();
    }

    _wiggleEnabled() {
        return this._settings.get_boolean('magic-pointer-wiggle') &&
            !this._settings.get_boolean('cursor-shake-enabled');
    }

    _queueWiggleSample() {
        if (this._wiggleSampleId || !this._enabled || !this._wiggleEnabled())
            return;
        // Sample at up to the 120 Hz frame cadence without requesting a compositor update.
        this._wiggleSampleId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 8, () => {
            this._wiggleSampleId = 0;
            const [x, y] = global.get_pointer();
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            this._detector.feed(x / scale, y / scale, GLib.get_monotonic_time() / 1000, this._touchpad);
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelWiggleSample() {
        if (this._wiggleSampleId)
            GLib.source_remove(this._wiggleSampleId);
        this._wiggleSampleId = 0;
    }

    _resetWiggle() {
        this._cancelWiggleSample();
        this._detector.reset();
    }

    get active() {
        return this._active;
    }

    toggle() {
        if (this._enabled)
            this._setActive(!this._active);
    }

    openForTips() {
        if (!this._enabled)
            return false;
        if (!this._active)
            this._setActive(true);
        return this._opening ?? this._active;
    }

    _setActive(active) {
        const serial = this._activationSerial = (this._activationSerial ?? 0) + 1;
        this._active = active;
        if (this._buttonEnergy)
            this._buttonEnergy.intensity = 0;
        const circle = this._buttonEnergy?.get_actor();
        circle?.queue_redraw();
        this._icon?.[active ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('active');
        this._resetWiggle();
        if (active) {
            this._extension._features.get('cursor-shake')?.stop();
            this._opening = this._overlay.open().then(opened => {
                if (!this._enabled || this._activationSerial !== serial)
                    return false;
                this._opening = null;
                if (opened)
                    markUsed(this._settings, 'glint');
                else
                    this._setActive(false);
                return opened;
            });
        } else {
            this._opening = null;
            if (this._overlay._root || this._overlay._cancellable)
                this._overlay.close(false, this._enabled && !this._extension._shuttingDown);
            // A release inside the modal overlay does not pass through the stage listener.
            this._detector.ignore(GLib.get_monotonic_time() / 1000);
        }
    }

    disable() {
        this._enabled = false;
        this._cancelWiggleSample();
        this._active = false;
        this._opening = null;
        this._desktopEntryCancellable.cancel();
        this._desktopEntryCancellable = null;
        if (this._desktopEntryId)
            GLib.source_remove(this._desktopEntryId);
        this._desktopEntryId = 0;
        this._energyWarmup.cancel();
        this._energyWarmup = null;
        if (this._energyWarmupId)
            GLib.source_remove(this._energyWarmupId);
        this._energyWarmupId = 0;
        try {
            this._overlay.destroy();
        } catch (error) {
            console.warn(`Glint close: ${error.message}`);
        }
        this._overlay = null;
        global.backend.get_cursor_tracker().disconnectObject(this);
        global.backend.disconnectObject(this);
        global.stage.disconnectObject(this);
        global.display.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._settings.disconnectObject(this);
        Main.wm.removeKeybinding('magic-pointer-shortcut');
        this._detector.disconnectAll();
        this._detector = null;
        this._panel.disconnectObject(this);
        this._icon.disconnectObject(this);
        Main.panel.disconnectObject(this);
        St.ThemeContext.get_for_stage(global.stage).disconnectObject(this);
        // ButtonBox.destroy() removes its wrapper too; protect that wrapper's stock parent.
        const parent = this._panel.container?.get_parent();
        const restore = parent instanceof St.Widget ? holdStable(parent) : null;
        try {
            this._panel.destroy();
        } finally {
            this._panel = this._icon = this._circle = this._buttonEnergy = null;
            restore?.();
        }
    }
}

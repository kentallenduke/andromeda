import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {addSoftShadow, removeSoftShadow} from '../lib/softShadow.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';
import {loadInterfaceXML} from 'resource:///org/gnome/shell/misc/fileUtils.js';
import {SliderFill, SliderOverlayLayout, SLIDER_THUMB_HEIGHT} from '../lib/slider.js';
import {SliderGlyph} from '../lib/sliderGlyph.js';
import {isHeadphoneIcon} from '../lib/sliderIconMotion.js';
import {outputHeadphoneIcon} from '../lib/audioIcons.js';
import {AsyncProxy} from '../lib/asyncProxy.js';
import {taskbarEdge, taskbarTable} from '../lib/taskbarGeometry.js';
import {setTimelineBezier} from '../lib/easing.js';
import {easeActor, STANDARD_ACCELERATE, STANDARD_DECELERATE, motionTime, STANDARD} from '../lib/motion.js';
import {topBarRect} from '../lib/topBars.js';
import {cancelQuickSettingsOpen, openQuickSettings, quickSettingsOpenSerial} from '../lib/quickSettingsOpen.js';

import {isUserSession} from '../lib/sessionMode.js';
const KeyboardProxy = Gio.DBusProxy.makeProxyWrapper(
    loadInterfaceXML('org.gnome.SettingsDaemon.Power.Keyboard'));

export function bottomOsdPosition(monitor, width, height, scale, settings) {
    // TaskbarFeature creates a bar on every monitor, including when auto-hidden.
    const hasTaskbar = isUserSession(Main.sessionMode) && settings.get_boolean('taskbar-enabled');
    const offset = (hasTaskbar && taskbarEdge(settings) === 'bottom'
        ? taskbarTable(settings, monitor).thickness + 12 : 48) * scale;
    return [monitor.x + Math.round((monitor.width - width) / 2),
        monitor.y + monitor.height - height - offset];
}

// Owns one reactive surface; the feature owns its lifetime, including deferred layout.
class Osd {
    constructor(feature, monitor) {
        this.feature = feature;
        this.monitor = monitor;
        this.laters = new Set();
        this.stock = new Set();
        this.actor = new St.BoxLayout({reactive: true, track_hover: true, visible: false});
        Main.uiGroup.add_child(this.actor);
        this.actor.connectObject('notify::hover', () => {
            if (this.actor.hover)
                this._onEnter();
            else
                this._onLeave();
        }, this);
    }

    later(callback) {
        const id = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this.laters.delete(id);
            callback();
            return GLib.SOURCE_REMOVE;
        });
        this.laters.add(id);
    }

    _clearTimeout() {
        if (this._hideTimeoutId)
            GLib.source_remove(this._hideTimeoutId);
        this._hideTimeoutId = 0;
    }

    _onEnter() {
        this.held = true;
        this._clearTimeout();
    }

    _onLeave() {
        this.held = false;
        this._arm();
    }

    _arm() {
        this._clearTimeout();
        if (this.held || this.dragging || !this.actor.visible)
            return;
        this._hideTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
            this._hideTimeoutId = 0;
            this.hide();
            return GLib.SOURCE_REMOVE;
        });
    }

    watch(object, signal, callback) {
        // QuickSlider itself has no stream-updated signal; only volume's
        // StreamSlider subclass supplies it. Optional targets can be plain sliders.
        if (!object || !GObject.signal_lookup(signal.split('::')[0], object.constructor.$gtype))
            return;
        if (!this.stock.has(object)) {
            this.stock.add(object);
            object.connectObject('destroy', () => {
                this.stock.delete(object);
                this.hide();
            }, this);
        }
        object.connectObject(signal, callback, this);
    }

    disconnect() {
        for (const object of this.stock)
            object.disconnectObject(this);
        this.stock.clear();
    }

    _clearContent() {
        this._endDrag();
        this.disconnect();
        for (const id of this.laters)
            global.compositor.get_laters().remove(id);
        this.laters.clear();
        this.actor.destroy_all_children();
        this.contentActive = false;
        this.slider = null;
        this._requestIcon = null;
    }

    show(icon, label, level, maxLevel = 1) {
        if (!icon)
            return;
        maxLevel = maxLevel > 0 ? maxLevel : 1;
        const names = icon instanceof Gio.ThemedIcon ? icon.get_names() : [];
        const hasLevel = level != null;
        this.hasLevel = hasLevel;
        const kind = hasLevel && names.some(n => /^(audio-volume-|audio-output-)/.test(n) || isHeadphoneIcon(n)) ? 'volume'
            : hasLevel && names.some(n => n.startsWith('display-brightness-')) ? 'brightness'
            : hasLevel && names.some(n => n.startsWith('keyboard-brightness-')) ? 'keyboard'
            : 'generic';
        const steps = this.feature.keyboard?.Steps;
        const count = Number.isInteger(steps) && steps > 1 && steps <= 10 ? steps - 1 : 3;
        const mic = kind === 'generic' && names.some(name => /^microphone-sensitivity-.+-symbolic$/.test(name));
        const variant = `${kind}:${kind === 'keyboard' ? count : mic ? 'mic' : ''}`;
        const visible = this.actor.visible;
        this.actor.remove_all_transitions();
        if (this.variant !== variant || !this.contentActive) {
            this._clearContent();
            this.kind = kind;
            this.variant = variant;
            this.actor.style_class = `chromeos-osd chromeos-osd-${kind}`;
            removeSoftShadow(this.actor);
            addSoftShadow(this.actor, {radius: ['brightness', 'keyboard'].includes(kind) ? 24 : 28});
            if (kind === 'generic') {
                this.glyph = mic ? new SliderGlyph({kind: 'microphone', icon_size: 20}) : new St.Icon({icon_size: 20});
                this.actor.add_child(new St.Bin({style_class: 'chromeos-osd-generic-icon', y_align: Clutter.ActorAlign.CENTER, child: this.glyph}));
                this.label = new St.Label({y_align: Clutter.ActorAlign.CENTER});
                this.actor.add_child(this.label);
            } else if (kind === 'keyboard') {
                const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                const rtl = this.actor.get_text_direction() === Clutter.TextDirection.RTL;
                const layout = new Clutter.GridLayout({column_homogeneous: true, column_spacing: 4 * scale});
                const track = new St.Widget({layout_manager: layout, x_expand: true,
                    y_align: Clutter.ActorAlign.CENTER});
                const overlay = new St.Widget({style_class: 'chromeos-osd-segments', x_expand: true,
                    y_align: Clutter.ActorAlign.CENTER, layout_manager: new Clutter.BinLayout()});
                this.glyph = new SliderGlyph({kind, icon_size: 24, style_class: 'chromeos-osd-slider-icon',
                    x_expand: true, x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.CENTER});
                overlay.add_child(track);
                overlay.add_child(this.glyph);
                this.actor.add_child(overlay);
                this.segments = [];
                for (let n = 1; n <= count; n++) {
                    const b = new St.Button({style_class: 'chromeos-osd-segment', x_expand: true,
                        accessible_name: `Keyboard brightness ${n} of ${count}`});
                    if (n === 1)
                        b.add_style_class_name('chromeos-osd-segment-first');
                    if (n === count)
                        b.add_style_class_name('chromeos-osd-segment-last');
                    if (count === 1)
                        b.add_style_class_name('chromeos-osd-segment-only');
                    b.connectObject('clicked', () => {
                        if (!this.feature.keyboard?.g_name_owner)
                            return;
                        const value = Math.round(100 * n / count);
                        this.feature.keyboard.Brightness = value;
                        this._segments(value / 100);
                    }, this);
                    layout.attach(b, rtl ? count - n : n - 1, 0, 1, 1);
                    this.segments.push(b);
                }
            } else {
                this._buildSlider(kind);
            }
        }
        this.contentActive = true;
        const output = kind === 'volume'
            ? Main.panel.statusArea.quickSettings?._volumeOutput?.quickSettingsItems[0] : null;
        const headphone = output ? outputHeadphoneIcon(output) : null;
        this._requestIcon = icon;
        if (kind === 'volume' && names.some(n => n.startsWith('audio-output-'))) {
            // Thresholds as stock getIcon(): level is relative to 100%, whatever maxLevel is.
            const name = level <= 0 ? 'muted' : level > 1 ? 'overamplified'
                : level <= 1 / 3 ? 'low' : level <= 2 / 3 ? 'medium' : 'high';
            this._requestIcon = Gio.ThemedIcon.new_with_default_fallbacks(`audio-volume-${name}-symbolic`);
        }
        if (kind === 'generic') {
            if (mic)
                this.glyph.setGicon(this._requestIcon);
            else
                this.glyph.gicon = this._requestIcon;
            this.label.text = label ?? (hasLevel ? `${Math.round(100 * level / maxLevel)}%` : '');
            this.label.visible = !!this.label.text;
            this.actor.set_style(this.label.visible ? null : 'padding: 0 8px; spacing: 0;');
        } else {
            this.actor.set_style(null);
            if (this.slider) {
                const value = Math.max(0, Math.min(level, maxLevel));
                const muted = kind === 'volume' ? value === 0 || names.includes('audio-volume-muted-symbolic') : undefined;
                if (this.dragging) {
                    this._pendingLevel = {value, maxLevel};
                    if (kind === 'volume')
                        this.glyph.setMuted(muted);
                } else {
                    this._setLevel(value, maxLevel, visible, muted);
                }
                if (headphone)
                    this.glyph.setIconName(headphone);
                else if (kind === 'volume')
                    this.glyph.setGicon(this._requestIcon);
            } else {
                this._segments(level / maxLevel);
            }
        }
        if (!this.unredirect) {
            global.compositor.disable_unredirect();
            this.unredirect = true;
        }
        this.actor.show();
        Main.uiGroup.set_child_above_sibling(this.actor, null);
        this.actor.opacity = visible ? 255 : 0;
        easeActor(this.actor, {opacity: 255, duration: 100}, STANDARD_DECELERATE);
        this.queuePosition();
        this._arm();
    }

    _segments(value) {
        const active = Math.round(value * this.segments.length);
        this.segments.forEach((b, i) => (b.checked = i < active));
        this.glyph.setLevel(value);
        if (active > 0)
            this.glyph.remove_style_class_name('chromeos-qs-slider-icon-rest');
        else
            this.glyph.add_style_class_name('chromeos-qs-slider-icon-rest');
        this._syncKeyboardReactive();
    }

    _syncKeyboardReactive() {
        if (this.kind !== 'keyboard' || !this.contentActive)
            return;
        for (const button of this.segments) {
            button.reactive = !!this.feature.keyboard?.g_name_owner;
            button.can_focus = button.reactive;
        }
    }

    _progress(animate = true) {
        this.fill.remove_all_transitions();
        const progress = this.slider.value / this.slider.maximum_value;
        if (animate) {
            this.fill.ease_property('progress', progress, {duration: motionTime(this.dragging === 'pressed' ? 250 : 100)});
            const transition = this.fill.get_transition('progress');
            if (transition)
                setTimelineBezier(transition, ...STANDARD);
        } else {
            this.fill.progress = progress;
        }
    }

    _syncGlyphLevel(muted) {
        const {value, maximum_value: maxLevel} = this.slider;
        const level = this.kind === 'volume' ? Math.min(1, value) : value / maxLevel;
        this.glyph.setLevel(level, muted);
    }

    _setLevel(value, maxLevel, animate = true, muted) {
        this.syncing = true;
        this.slider.maximum_value = maxLevel;
        this.slider.value = value;
        this.syncing = false;
        this._syncGlyphLevel(muted);
        this._progress(animate);
    }

    _buildSlider(kind) {
        const qs = Main.panel.statusArea.quickSettings;
        const item = kind === 'volume' ? qs?._volumeOutput?.quickSettingsItems[0]
            : kind === 'brightness' ? qs?._brightness?.quickSettingsItems[0] : null;
        let target = item?.slider;
        this.slider = new Slider(0);
        this.slider.height = SLIDER_THUMB_HEIGHT * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this.slider.x_expand = true;
        const syncReactive = () => {
            this.slider.reactive = !!target &&
                (kind === 'volume' ? !!item.stream : item.visible);
            this.slider.can_focus = this.slider.reactive;
        };
        syncReactive();
        this.slider.accessible_name = kind === 'volume' ? 'Volume' : 'Brightness';
        this.fill = new SliderFill({style_class: 'chromeos-osd-slider-fill'});
        const thumb = new St.Widget({style_class: 'chromeos-osd-slider-thumb'});
        const rest = new St.Widget({style_class: 'chromeos-osd-slider-rest'});
        this.glyph = new SliderGlyph({kind, icon_size: 24, style_class: 'chromeos-osd-slider-icon', opacity: 0});
        const overlay = new St.Widget({style_class: 'chromeos-osd-slider', x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            layout_manager: new SliderOverlayLayout({fill: this.fill, thumb, rest, icon: this.glyph, iconAtStart: true},
                update => this.later(update))});
        for (const child of [rest, this.fill, thumb, this.slider, this.glyph])
            overlay.add_child(child);
        this.actor.add_child(overlay);
        const moveHandle = this.slider._moveHandle;
        this.slider._moveHandle = (...args) => {
            if (!this.dragging)
                return moveHandle.apply(this.slider, args);
            const pressed = this.dragging === 'pressed';
            this._movingHandle = true;
            try {
                moveHandle.apply(this.slider, args);
            } finally {
                this._movingHandle = false;
                this._progress(pressed);
                this.dragging = 'moving';
            }
        };
        this.slider.connectObject('notify::value', () => {
            if (!this._movingHandle)
                this._progress(!this.dragging);
            if (!this.syncing) {
                this._syncGlyphLevel();
                if (target && (kind !== 'brightness' || item.visible)) {
                    this._writingTarget = true;
                    try {
                        target.value = this.slider.value;
                    } finally {
                        this._writingTarget = false;
                    }
                }
            }
        }, 'drag-begin', () => {
            this.dragging = 'pressed';
            this._pendingLevel = null;
            if (kind === 'volume' && item) {
                this._dragItem = item;
                item._inDrag = true;
            }
            this._clearTimeout();
        }, 'drag-end', () => {
            this._endDrag(true);
            this._arm();
        }, this);
        if (target) {
            this.watch(target, 'notify::value', () => {
                if (this._writingTarget && target.value === this.slider.value)
                    return;
                if (this.dragging)
                    this._pendingLevel = {value: target.value, maxLevel: target.maximum_value};
                else
                    this._setLevel(target.value, target.maximum_value);
            });
            // Dragging this slider changes the volume without a new show().
            if (kind === 'volume') {
                this.watch(item, 'stream-updated', () => {
                    syncReactive();
                    if (item.stream)
                        this.glyph.setMuted(item.stream.is_muted);
                    const name = outputHeadphoneIcon(item) ?? item.getIcon();
                    if (name)
                        this.glyph.setIconName(name);
                    else
                        this.glyph.setGicon(this._requestIcon);
                });
            }
            this.watch(item, 'notify::visible', syncReactive);
        }
        if (kind === 'volume' && isUserSession(Main.sessionMode)) {
            const circle = new St.Bin({style_class: 'chromeos-osd-sound-circle',
                child: new St.Icon({icon_size: 18, gicon: new Gio.FileIcon({file:
                    Gio.File.new_for_path(`${this.feature._extension.path}/icons/tune-symbolic.svg`)})})});
            const button = new St.Button({style_class: 'chromeos-osd-sound', child: circle, y_align: Clutter.ActorAlign.CENTER,
                can_focus: true, accessible_name: 'Sound settings'});
            button.connectObject('clicked', () => this.feature._openSoundSettings(), this);
            this.actor.add_child(button);
        } else if (kind === 'volume') {
            // No Sound settings button outside the user session: pad the end like the start.
            this.actor.add_style_class_name('chromeos-osd-volume-bare');
        }
        if (kind === 'brightness') {
            const toggle = qs?._nightLight?.quickSettingsItems[0];
            const button = new St.Button({style_class: 'chromeos-osd-night-light', can_focus: true,
                accessible_name: 'Night Light', child: new St.Icon({icon_name: 'night-light-symbolic', icon_size: 20})});
            const sync = () => {
                button.visible = !!toggle?.visible;
                button.checked = !!toggle?.checked;
            };
            button.connectObject('clicked', () => {
                if (toggle?.visible)
                    toggle.checked = !toggle.checked;
            }, this);
            this.watch(toggle, 'notify::checked', sync);
            this.watch(toggle, 'notify::visible', sync);
            sync();
            this.actor.add_child(button);
        }
    }

    _endDrag(feedback = false) {
        this.dragging = false;
        const pending = this._pendingLevel;
        this._pendingLevel = null;
        if (feedback && pending && this.slider)
            this._setLevel(pending.value, pending.maxLevel);
        const item = this._dragItem;
        this._dragItem = null;
        if (item) {
            item._inDrag = false;
            if (feedback && item.stream)
                item._notifyVolumeChange();
        }
    }

    get bottomAligned() {
        return this.kind !== 'volume' && this.kind !== 'brightness';
    }

    queuePosition() {
        this.later(() => {
            if (this.actor.visible)
                this._position();
        });
    }

    _position() {
        const m = Main.layoutManager.monitors[this.monitor];
        if (!m)
            return;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const [, width] = this.actor.get_preferred_width(-1);
        const [, height] = this.actor.get_preferred_height(width);
        if (this.bottomAligned) {
            this.actor.set_position(...bottomOsdPosition(m, width, height, scale, this.feature._settings));
            return;
        }
        const rtl = this.actor.get_text_direction() === Clutter.TextDirection.RTL;
        this.actor.set_position(rtl ? m.x + 24 * scale : m.x + m.width - width - 24 * scale,
            m.y + (topBarRect(this.monitor)?.height ?? 0) + 8 * scale);
    }

    hide(immediate = false) {
        this._clearTimeout();
        this._endDrag();
        this.disconnect();
        this.contentActive = false;
        this.actor.remove_all_transitions();
        const finish = () => {
            this.actor.hide();
            this.held = false;
            if (this.unredirect) {
                global.compositor.enable_unredirect();
                this.unredirect = false;
            }
        };
        if (immediate || !this.actor.visible)
            finish();
        else
            easeActor(this.actor, {opacity: 0, duration: 100, onComplete: finish}, STANDARD_ACCELERATE);
    }

    destroy() {
        this.hide(true);
        this._clearContent();
        this.actor.disconnectObject(this);
        this.actor.destroy();
    }
}

export class OsdFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
        this._audioPageLaterId = 0;
    }

    enable() {
        this.keyboard = null;
        this._keyboardProxy = new AsyncProxy(KeyboardProxy, Gio.DBus.session,
            'org.gnome.SettingsDaemon.Power', '/org/gnome/SettingsDaemon/Power', (proxy, error) => {
                if (error)
                    return;
                this.keyboard = proxy;
                const sync = () => this._windows.forEach(osd => osd._syncKeyboardReactive());
                proxy.connectObject('notify::g-name-owner', sync, this);
                sync();
            });
        this._windows = [];
        this._rebuild();
        this._settings.connectObject('changed::bar-size', () => {
            for (const osd of this._windows) {
                if (osd.actor.visible && osd.bottomAligned)
                    osd.queuePosition();
            }
        }, this);
        Main.layoutManager.connectObject('monitors-changed', () => {
            this._cancelAudioPage();
            this._rebuild();
        }, this);
        Main.sessionMode.connectObject('updated', () => {
            this._cancelAudioPage();
            for (const osd of this._windows) {
                osd.hide(true);
                osd.variant = null;
                osd.later(() => osd._clearContent());
            }
        }, this);
        this._quickSettingsMenu = Main.panel.statusArea.quickSettings?.menu;
        this._quickSettingsMenu?.connectObject('open-state-changed', (_menu, open) => {
            if (!open) {
                this._cancelAudioPage();
                return;
            }
            for (const osd of this._windows) {
                if (osd.hasLevel)
                    osd.hide(true);
            }
        }, this);
        const suppress = level => level !== undefined && level !== null &&
            (this._quickSettingsMenu?.isOpen || this._quickSettingsMenu?.actor.visible);
        const manager = Main.osdWindowManager;
        manager.hideAll();
        manager.show = (icon, label, levels) => {
            if (Object.values(levels).some(entry => suppress(entry?.level)))
                return;
            this._windows.forEach((osd, i) => {
                if (levels[i])
                    osd.show(icon, label, levels[i].level, levels[i].maxLevel);
                else
                    osd.hide();
            });
        };
        manager.showAll = (icon, label, level, maxLevel) => {
            if (suppress(level))
                return;
            for (const osd of this._windows)
                osd.show(icon, label, level, maxLevel);
        };
        manager.hideAll = () => this.hideAll();
    }

    _rebuild() {
        for (const osd of this._windows)
            osd.destroy();
        this._windows = Main.layoutManager.monitors.map((_m, i) => new Osd(this, i));
    }

    hideAll() {
        for (const osd of this._windows)
            osd.hide();
    }

    _openSoundSettings() {
        this.hideAll();
        this._cancelAudioPage();
        openQuickSettings(this, this._extension, () => {
            const serial = quickSettingsOpenSerial();
            this._audioPageLaterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                this._audioPageLaterId = 0;
                const qs = Main.panel.statusArea.quickSettings;
                if (serial === quickSettingsOpenSerial() && qs?.menu?.isOpen)
                    qs._volumeOutput?.quickSettingsItems[0]?.menu.open();
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    _cancelAudioPage() {
        if (this._audioPageLaterId)
            global.compositor.get_laters().remove(this._audioPageLaterId);
        this._audioPageLaterId = 0;
    }

    disable() {
        cancelQuickSettingsOpen(this);
        this._cancelAudioPage();
        this._settings.disconnectObject(this);
        this._quickSettingsMenu?.disconnectObject(this);
        this._quickSettingsMenu = null;
        Main.layoutManager.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        for (const method of ['show', 'showAll', 'hideAll'])
            delete Main.osdWindowManager[method];
        for (const osd of this._windows)
            osd.destroy();
        this._windows = [];
        this.keyboard?.disconnectObject(this);
        this._keyboardProxy.destroy();
        this._keyboardProxy = null;
        this.keyboard = null;
    }
}

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {holdStable, stable} from '../lib/a11y.js';
import {addSoftShadow, removeSoftShadow} from '../lib/softShadow.js';
import {glassFor, registerGlassProvider, unregisterGlassProvider} from '../lib/glassRegistration.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';
import {loadInterfaceXML} from 'resource:///org/gnome/shell/misc/fileUtils.js';
import {setSliderMuted, SliderFill, SliderOverlayLayout, SLIDER_THUMB_HEIGHT} from '../lib/slider.js';
import {SliderGlyph} from '../lib/sliderGlyph.js';
import {OsdGlyph, osdMotionTime} from '../lib/osdGlyph.js';
import {ICON_SHAKE, osdLabel} from '../lib/osdIconMotion.js';
import {ICON_MOTIONS} from '../lib/qsIconMotion.js';
import {isHeadphoneIcon} from '../lib/sliderIconMotion.js';
import {outputHeadphoneIcon} from '../lib/audioIcons.js';
import {unmuteOnRelease} from '../lib/mutedLevel.js';
import {mediaKeyIcon, nothingPlaying} from '../lib/mediaKeys.js';
import {AsyncProxy} from '../lib/asyncProxy.js';
import {taskbarEdge, taskbarTable} from '../lib/taskbarGeometry.js';
import {setTimelineBezier} from '../lib/easing.js';
import {easeActor, EMPHASIZED_DECELERATE, STANDARD_ACCELERATE, STANDARD_DECELERATE, motionTime, STANDARD} from '../lib/motion.js';
import {motionTimeline, stopMotionTimeline} from '../lib/motionTimeline.js';
import {topBarRect} from '../lib/topBars.js';
import {cancelQuickSettingsOpen, openQuickSettings, quickSettingsOpenSerial} from '../lib/quickSettingsOpen.js';

import {isUserSession} from '../lib/sessionMode.js';
const KeyboardProxy = Gio.DBusProxy.makeProxyWrapper(
    loadInterfaceXML('org.gnome.SettingsDaemon.Power.Keyboard'));

export function bottomOsdPosition(monitor, width, height, scale, settings) {
    // TaskbarFeature creates a bar on every monitor, including when auto-hidden.
    const hasTaskbar = isUserSession(Main.sessionMode);
    const offset = (hasTaskbar && taskbarEdge(settings) === 'bottom'
        ? taskbarTable(settings, monitor).thickness + 12 : 48) * scale;
    return [monitor.x + Math.round((monitor.width - width) / 2),
        monitor.y + monitor.height - height - offset];
}

const OsdLabelClip = GObject.registerClass({GTypeName: 'AndromedaOsdLabelClip'},
class OsdLabelClip extends St.Widget {
    _init(label) {
        super._init({clip_to_allocation: true, y_align: Clutter.ActorAlign.CENTER});
        stable(this);
        this._label = label;
        this.add_child(label);
    }

    vfunc_get_preferred_width() {
        return [0, this._label.get_preferred_width(-1)[1]];
    }

    vfunc_get_preferred_height() {
        return this._label.get_preferred_height(-1);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const width = Math.ceil(this._label.get_preferred_width(-1)[1]);
        const rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
        const x = rtl ? Math.round(box.get_width()) - width : 0;
        this._label.allocate(new Clutter.ActorBox({x1: x, y1: 0, x2: x + width, y2: box.get_height()}));
    }
});

function volumeLevelState(level) {
    return level > 1 ? 4 : level <= 1 / 3 ? 1 : level <= 2 / 3 ? 2 : 3;
}

function startingGlyphState(kind, target, last, level) {
    switch (kind) {
    case 'volume':
        return target === 0 ? volumeLevelState(level) : last ?? target;
    case 'headphones':
        return target.muted ? {...target, muted: false} : last ?? target;
    case 'microphone':
        return target === 0 ? last || 3 : last ?? 0;
    case 'brightness':
        return last === undefined ? target : Math.max(target - 0.25, Math.min(target + 0.25, last));
    default:
        return last ?? target;
    }
}

// Owns one reactive surface; the feature owns its lifetime, including deferred layout.
class Osd {
    constructor(feature, monitor) {
        this.feature = feature;
        this.monitor = monitor;
        this.laters = new Set();
        this.stock = new Set();
        this._lastGlyphStates = new Map();
        this._leadId = 0;
        this._positionId = 0;
        this._widthTarget = null;
        this._widthTimeline = null;
        this._opening = false;
        this._fading = false;
        this.glyph = null;
        this._nightGlyph = null;
        this._sliderKind = null;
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
        return id;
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
        this._endGlyphMotion();
        this._endDrag();
        this.disconnect();
        for (const id of this.laters)
            global.compositor.get_laters().remove(id);
        this.laters.clear();
        this._positionId = 0;
        this.actor.destroy_all_children();
        this.contentActive = false;
        this.slider = null;
        this.glyph = null;
        this._nightGlyph = null;
        this._sliderKind = null;
        this._requestIcon = null;
    }

    show(icon, label, level, maxLevel = 1, motion) {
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
        const newContent = this.variant !== variant || !this.contentActive;
        if (newContent) {
            this._clearContent();
            this.kind = kind;
            this.variant = variant;
            this.actor.style_class = `chromeos-osd chromeos-osd-${kind}`;
            removeSoftShadow(this.actor);
            addSoftShadow(this.actor, {radius: ['brightness', 'keyboard'].includes(kind) ? 24 : 28});
            const glass = glassFor(this.actor);
            if (glass) {
                // St keeps a hidden actor's old style until it is shown.
                this.actor.ensure_style();
                glass.refreshClasses();
            }
            if (kind === 'generic') {
                this._sliderKind = mic ? 'microphone' : null;
                const align = {x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER};
                this.glyph = mic ? new SliderGlyph({kind: 'microphone', icon_size: 20, ...align}) : new OsdGlyph(align);
                this.actor.add_child(stable(new St.Bin({style_class: 'chromeos-osd-generic-icon',
                    y_align: Clutter.ActorAlign.CENTER, child: this.glyph})));
                this.label = new St.Label();
                this.label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
                this.label.clutter_text.connectObject('resource-scale-changed', () => this.queuePosition(),
                    GObject.ConnectFlags.AFTER, this.label);
                this._labelClip = new OsdLabelClip(this.label);
                this.actor.add_child(this._labelClip);
            } else if (kind === 'keyboard') {
                this._sliderKind = kind;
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
                this._sliderKind = kind;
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
            const name = ['muted', 'low', 'medium', 'high', 'overamplified'][level <= 0 ? 0 : volumeLevelState(level)];
            this._requestIcon = Gio.ThemedIcon.new_with_default_fallbacks(`audio-volume-${name}-symbolic`);
        }
        if (kind === 'generic') {
            if (mic)
                this.glyph.setGicon(this._requestIcon);
            else
                this.glyph.setGicon(this._requestIcon, {motion, lead: visible ? 0 : 150});
            this.label.text = label ?? (hasLevel ? `${Math.round(100 * level / maxLevel)}%` : osdLabel(names[0]));
            this._labelClip.visible = this.label.visible = !!this.label.text;
            this.actor.set_style(this.label.visible ? null : 'padding: 0 8px; spacing: 0;');
        } else {
            this.actor.set_style(null);
            if (this.slider) {
                const muteRequest = kind === 'volume' &&
                    this._requestIcon.get_names().some(n => n.startsWith('audio-volume-muted-'));
                const muted = kind === 'volume' ? level <= 0 || muteRequest : undefined;
                // A mute request can carry level 0, and can arrive before the sink reports the mute.
                // Keep the meter at the volume unmuting returns to.
                const shown = muteRequest && level <= 0 && output?.stream ? output.getLevel() : level;
                const value = Math.max(0, Math.min(shown, maxLevel));
                if (this.dragging) {
                    this._pendingLevel = {value, maxLevel};
                } else {
                    this._setLevel(value, maxLevel, !newContent, muted);
                }
                if (kind === 'volume')
                    this._setMuted(muted);
                if (headphone)
                    this.glyph.setIconName(headphone);
                else if (kind === 'volume')
                    this.glyph.setGicon(this._requestIcon);
            } else {
                this._segments(level / maxLevel);
            }
        }
        if (newContent && this._sliderKind)
            this._holdGlyph(visible);
        if (!this.unredirect) {
            global.compositor.disable_unredirect();
            this.unredirect = true;
        }
        const animate = osdMotionTime(1000) > 0;
        if (!visible) {
            this._opening = animate && this.bottomAligned;
            this.actor.translation_y = this._opening ? 24 * St.ThemeContext.get_for_stage(global.stage).scale_factor : 0;
            this.actor.opacity = animate ? 0 : 255;
        }
        this.actor.show();
        Main.uiGroup.set_child_above_sibling(this.actor, null);
        if (!visible && animate) {
            easeActor(this.actor, {opacity: 255, duration: 100}, STANDARD_DECELERATE);
            if (this._opening)
                easeActor(this.actor, {translation_y: 0, duration: 350}, EMPHASIZED_DECELERATE);
        } else if (this._fading) {
            this.actor.remove_transition('opacity');
            this.actor.opacity = 255;
            if (animate && this.actor.translation_y > 0)
                easeActor(this.actor, {translation_y: 0, duration: 350}, EMPHASIZED_DECELERATE);
        }
        if (visible && !this.bottomAligned) {
            // The last kind may still be rising from the bottom.
            this.actor.remove_transition('translation-y');
            this.actor.translation_y = 0;
        }
        this._fading = false;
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

    _glyphKind() {
        return this._sliderKind === 'volume' && typeof this.glyph.target === 'object'
            ? 'headphones' : this._sliderKind;
    }

    _holdGlyph(visible) {
        const target = this.glyph.target;
        const lead = osdMotionTime(this.bottomAligned ? 150 : 120);
        if (target === null || !lead)
            return;
        const kind = this._glyphKind();
        const from = startingGlyphState(kind, target, this._lastGlyphStates.get(kind), this.slider?.value);
        this.glyph.hold(from);
        if (visible) {
            this._releaseGlyph();
            return;
        }
        // Gray waits for the cross. Unmuting never starts gray: it would flash before the accent.
        if (this._sliderKind === 'volume')
            setSliderMuted([this.fill, this.thumb, this.glyph], false);
        this._leadId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, lead, () => {
            this._leadId = 0;
            this._releaseGlyph();
        });
    }

    _clearLead() {
        if (this._leadId)
            GLib.Source.remove(this._leadId);
        this._leadId = 0;
    }

    _releaseGlyph() {
        this._clearLead();
        if (this._sliderKind === 'volume')
            setSliderMuted([this.fill, this.thumb, this.glyph], this._muted);
        this.glyph.release();
    }

    _endGlyphMotion() {
        this._clearLead();
        if (this.contentActive && this._sliderKind && this.glyph.target !== null)
            this._lastGlyphStates.set(this._glyphKind(), this.glyph.target);
        this.glyph?.freeze();
        this._nightGlyph?.freeze();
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
        if (animate && osdMotionTime(1000)) {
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

    _setMuted(muted) {
        this._muted = muted;
        this.glyph.setMuted(muted);
        if (!this._leadId)
            setSliderMuted([this.fill, this.thumb, this.glyph], muted);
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
        const thumb = this.thumb = new St.Widget({style_class: 'chromeos-osd-slider-thumb'});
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
        // stock: ui/slider.js Slider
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
            if (this._leadId)
                this._releaseGlyph();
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
            const syncTarget = () => {
                // Stock's slider reads 0 while muted when Quick Settings isn't restyled.
                const value = kind === 'volume' && item.stream?.is_muted ? item.getLevel() : target.value;
                if (this.dragging)
                    this._pendingLevel = {value, maxLevel: target.maximum_value};
                else
                    this._setLevel(value, target.maximum_value);
            };
            this.watch(target, 'notify::value', () => {
                if (!this._writingTarget || target.value !== this.slider.value)
                    syncTarget();
            });
            // Dragging this slider changes the volume without a new show().
            if (kind === 'volume') {
                this.watch(item, 'stream-updated', () => {
                    syncReactive();
                    if (item.stream) {
                        this._setMuted(item.stream.is_muted);
                        // The request can arrive before the sink reports the mute.
                        if (item.stream.is_muted)
                            syncTarget();
                    }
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
            const glyph = this._nightGlyph = new OsdGlyph({
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
            });
            const gicon = new Gio.ThemedIcon({name: 'night-light-symbolic'});
            const button = new St.Button({style_class: 'chromeos-osd-night-light', can_focus: true,
                accessible_name: 'Night Light', child: glyph});
            let state;
            const sync = () => {
                button.visible = !!toggle?.visible;
                button.checked = !!toggle?.checked;
                const to = button.checked ? 'on' : 'off';
                if (state !== to) {
                    glyph.setGicon(gicon, {motion: {definition: ICON_MOTIONS['night-light'], from: state ?? to, to},
                        play: button.mapped});
                    state = to;
                } else if (!button.mapped) {
                    glyph.settle();
                }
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
        const item = this._dragItem;
        this._dragItem = null;
        // Before the resync: a late level must not unmute a drag that ended at 0.
        if (feedback && item)
            unmuteOnRelease(item.stream, this.slider);
        if (feedback && pending && this.slider)
            this._setLevel(pending.value, pending.maxLevel);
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
        if (this._positionId)
            return;
        this._positionId = this.later(() => {
            this._positionId = 0;
            if (this.actor.visible && !this._fading)
                this._position();
        });
    }

    _measure() {
        // Reading preferred sizes directly on a uiGroup child can queue duplicate relayouts.
        const {actor} = this;
        actor.ensure_style();
        if (this.kind === 'generic') {
            this.actor.get_first_child().ensure_style();
            this.label.ensure_style();
        }
        const node = actor.get_theme_node();
        const layout = actor.layout_manager;
        const [, width] = node.adjust_preferred_width(...layout.get_preferred_width(actor, -1));
        const [, height] = node.adjust_preferred_height(...layout.get_preferred_height(actor, node.adjust_for_width(width)));
        return [Math.ceil(width), Math.ceil(height)];
    }

    _position() {
        const m = Main.layoutManager.monitors[this.monitor];
        if (!m)
            return;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const [width, height] = this._measure();
        const opening = this._opening;
        this._opening = false;
        if (this.bottomAligned) {
            const [x, y] = bottomOsdPosition(m, width, height, scale, this.feature._settings);
            this.actor.y = y;
            if (this.kind === 'generic' && osdMotionTime(opening ? 350 : 250)) {
                this._openWidth(m, width, x, opening, scale);
            } else {
                this._resetWidth();
                this.actor.x = x;
            }
            return;
        }
        this._resetWidth();
        const rtl = this.actor.get_text_direction() === Clutter.TextDirection.RTL;
        this.actor.set_position(rtl ? m.x + 24 * scale : m.x + m.width - width - 24 * scale,
            m.y + (topBarRect(this.monitor)?.height ?? 0) + 8 * scale);
    }

    _openWidth(monitor, width, x, opening, scale) {
        if (this._widthTarget === width)
            return;
        const {actor} = this;
        const allocated = actor.allocation.get_width();
        const from = opening ? 56 * scale : Number.isFinite(allocated) ? Math.round(allocated) : width;
        this._resetWidth();
        if (from === width) {
            actor.x = x;
            return;
        }
        const resize = value => {
            actor.width = value;
            actor.x = monitor.x + Math.round((monitor.width - value) / 2);
        };
        resize(from);
        this._widthTarget = width;
        this._widthTimeline = motionTimeline(actor, {from, to: width, duration: opening ? 350 : 250,
            delay: opening ? 100 : 0, curve: EMPHASIZED_DECELERATE, update: value => resize(Math.round(value)),
            complete: () => this._resetWidth()}, this);
        this._widthTimeline.start();
    }

    _resetWidth() {
        this._stopWidth();
        this.actor.width = -1;
    }

    _stopWidth() {
        stopMotionTimeline(this._widthTimeline, this);
        this._widthTimeline = null;
        this._widthTarget = null;
    }

    settleMotion() {
        if (this._fading) {
            this.hide(true);
        } else if (this.actor.visible) {
            this.actor.remove_all_transitions();
            this.actor.opacity = 255;
            this.actor.translation_y = 0;
            this._opening = false;
            this._resetWidth();
            if (this._leadId)
                this._releaseGlyph();
            this.glyph.settle();
            if (this.slider)
                this._progress(false);
            this.queuePosition();
        }
    }

    hide(immediate = false) {
        this._clearTimeout();
        if (this._fading && !immediate)
            return;
        this._endGlyphMotion();
        this._endDrag();
        this.disconnect();
        this.contentActive = false;
        this.actor.remove_all_transitions();
        this._stopWidth();
        this._opening = false;
        this._fading = true;
        const finish = () => {
            this._fading = false;
            this.actor.hide();
            this._resetWidth();
            this.actor.translation_y = 0;
            this.held = false;
            if (this.unredirect) {
                global.compositor.enable_unredirect();
                this.unredirect = false;
            }
        };
        if (immediate || !this.actor.visible || !osdMotionTime(150))
            finish();
        else
            easeActor(this.actor, {opacity: 0, duration: this.kind === 'generic' ? 150 : 100,
                onComplete: finish}, STANDARD_ACCELERATE);
    }

    destroy() {
        this.hide(true);
        this._clearContent();
        this.actor.disconnectObject(this);
        this.actor.destroy();
    }
}

// A custom shortcut runs its command after the key press. A later change has nothing to do with the key.
const DND_SHORTCUT_US = 1500000;

const POWER_ICONS = ['power-saver', 'balanced', 'performance'].map(mode => `power-profile-${mode}-symbolic`);

class PowerOsdIcon {
    constructor(container, icon) {
        this.container = container;
        this.icon = icon;
        this._lastMode = -1;
        this._parent = icon.get_parent();
        const index = this._parent.get_children().indexOf(icon);
        const {visible, x_align, y_align, x_expand, y_expand} = icon;
        const release = holdStable(this._parent);
        this._parent.remove_child(icon);
        if (!visible)
            icon.hide();
        this.glyph = new OsdGlyph({stockIcon: icon, x_align, y_align, x_expand, y_expand});
        this._parent.insert_child_at_index(this.glyph, index);
        release();
        icon.connectObject('notify::icon-name', () => this._sync(false), this);
        container.connectObject('notify::visible', () => this._sync(true), this);
        this._sync(true);
    }

    _sync(opening) {
        if (!this.container.visible) {
            this.glyph.settle();
            return;
        }
        const to = POWER_ICONS.indexOf(this.icon.icon_name);
        if (to < 0) {
            this.glyph.settle();
            return;
        }
        if (!opening && this._lastMode === to)
            return;
        const from = this._lastMode < 0 || this._lastMode === to ? (to + 2) % 3 : this._lastMode;
        this._lastMode = to;
        this.glyph.setGicon(this.icon.gicon, {motion: {definition: ICON_MOTIONS['power-mode'], from, to},
            lead: opening ? 120 : 0});
    }

    destroy(dying) {
        this.container.disconnectObject(this);
        this.icon.disconnectObject(this);
        if (dying) {
            this.glyph.freeze();
            return;
        }
        this.glyph.settle();
        this.icon.disconnectObject(this.glyph);
        const {visible} = this.icon;
        const release = holdStable(this._parent);
        const index = this._parent.get_children().indexOf(this.glyph);
        this.glyph.remove_child(this.icon);
        if (!visible)
            this.icon.hide();
        this._parent.remove_child(this.glyph);
        this._parent.insert_child_at_index(this.icon, index);
        this.glyph.destroy();
        release();
    }
}

export class OsdFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
        this._audioPageLaterId = 0;
        this._mediaKeyIcon = null;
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
        this._powerIcons = new Map();
        this._uiGroup = Main.layoutManager.uiGroup;
        this._uiGroup.connectObject('child-added', (_group, child) => this._bindPowerCard(child),
            'child-removed', (_group, child) => this._unbindPowerCard(child), this);
        for (const child of this._uiGroup.get_children())
            this._bindPowerCard(child);
        this._glass = registerGlassProvider(update => this._registerGlass(update));
        this._rebuild();
        this._motionSettings = St.Settings.get();
        const settle = () => {
            if (!osdMotionTime(1000))
                this._windows.forEach(osd => osd.settleMotion());
        };
        this._motionSettings.connectObject('notify::enable-animations', settle, 'notify::reduced-motion', settle, this);
        this._theme = St.ThemeContext.get_for_stage(global.stage);
        this._theme.connectObject('changed', () => {
            for (const osd of this._windows) {
                if (osd.actor.visible && !osd._fading)
                    osd.queuePosition();
            }
        }, this);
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
        // GNOME ignores a keyboard's Do Not Disturb key. Whoever grabbed it first keeps it.
        this._notificationSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        // A custom shortcut that switches Do Not Disturb gets the pill too. The Quick Settings tile never does.
        this._shortcutTime = 0;
        this._notificationSettings.connectObject('changed::show-banners', () => {
            if (GLib.get_monotonic_time() - this._shortcutTime < DND_SHORTCUT_US &&
                !this._quickSettingsMenu?.isOpen && isUserSession(Main.sessionMode))
                this._showDnd();
        }, this);
        this._dndAction = global.display.grab_accelerator('XF86DoNotDisturb', Meta.KeyBindingFlags.IGNORE_AUTOREPEAT);
        if (this._dndAction !== Meta.KeyBindingAction.NONE) {
            Main.wm.allowKeybinding(Meta.external_binding_name_for_action(this._dndAction),
                Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP);
        }
        // Fires before gnome-settings-daemon hears about the key, so before its OSD request.
        global.display.connectObject('accelerator-activated', (display, action) => {
            // Menus on the lock and login screens use popup mode too.
            if (action === this._dndAction && action !== Meta.KeyBindingAction.NONE) {
                this._shortcutTime = 0;
                if (isUserSession(Main.sessionMode))
                    this._toggleDnd();
            } else {
                this._shortcutTime = GLib.get_monotonic_time();
            }
            this._mediaKeyIcon = mediaKeyIcon(action, (keycode, control) =>
                display.get_keybinding_action(keycode, control ? Clutter.ModifierType.CONTROL_MASK : 0));
        }, this);
        const suppress = level => level !== undefined && level !== null &&
            (this._quickSettingsMenu?.isOpen || this._quickSettingsMenu?.actor.visible);
        const manager = Main.osdWindowManager;
        manager.hideAll();
        // stock: ui/osdWindow.js OsdWindowManager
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
        // stock: ui/osdWindow.js OsdWindowManager
        manager.showAll = (icon, label, level, maxLevel) => {
            if (suppress(level))
                return;
            const names = icon instanceof Gio.ThemedIcon ? icon.get_names() : [];
            const media = nothingPlaying(names, label, level, this._mediaKeyIcon);
            if (media) {
                icon = new Gio.ThemedIcon({name: media.iconName});
                label = media.label;
            }
            for (const osd of this._windows)
                osd.show(icon, label, level, maxLevel, media ? ICON_SHAKE : undefined);
        };
        // stock: ui/osdWindow.js OsdWindowManager
        manager.hideAll = () => this.hideAll();
    }

    _toggleDnd() {
        const settings = this._notificationSettings;
        settings.set_boolean('show-banners', !settings.get_boolean('show-banners'));
        this._showDnd();
    }

    _showDnd() {
        const on = !this._notificationSettings.get_boolean('show-banners');
        Main.osdWindowManager.showAll(new Gio.ThemedIcon({
            name: on ? 'notifications-disabled-symbolic' : 'preferences-system-notifications-symbolic',
        }), on ? 'Do Not Disturb Enabled' : 'Do Not Disturb Disabled');
    }

    _bindPowerCard(container) {
        if (!(container instanceof St.Widget) || !container.has_style_class_name('axb35-power-osd-container'))
            return;
        const card = container.get_children().find(child => child instanceof St.Widget &&
            child.has_style_class_name('axb35-power-osd'));
        const icon = card?.get_children().find(child => child instanceof St.Icon &&
            child.has_style_class_name('axb35-power-osd-icon'));
        if (!icon)
            return;
        this._powerIcons.set(container, new PowerOsdIcon(container, icon));
        container.connectObject('destroy', () => this._unbindPowerCard(container, true), this);
    }

    _unbindPowerCard(container, dying = false) {
        const binding = this._powerIcons.get(container);
        if (binding) {
            this._powerIcons.delete(container);
            container.disconnectObject(this);
            binding.destroy(dying);
        }
    }

    _rebuild() {
        for (const osd of this._windows)
            osd.destroy();
        this._windows = Main.layoutManager.monitors.map((_m, i) => new Osd(this, i));
        if (this._glass.update)
            this._registerGlass(this._glass.update);
    }

    _registerGlass(update) {
        for (const {actor} of this._windows)
            update(actor, () => ({sources: [{actor}], fullscreen: true}));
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
        if (this._dndAction !== Meta.KeyBindingAction.NONE) {
            global.display.ungrab_accelerator(this._dndAction);
            // allowKeybinding keeps modes by action name, and every grab gets a new name.
            delete Main.wm._allowedKeybindings[Meta.external_binding_name_for_action(this._dndAction)];
        }
        this._notificationSettings.disconnectObject(this);
        this._notificationSettings = null;
        this._uiGroup.disconnectObject(this);
        for (const container of this._powerIcons.keys())
            this._unbindPowerCard(container);
        this._motionSettings.disconnectObject(this);
        this._theme.disconnectObject(this);
        unregisterGlassProvider(this._glass);
        cancelQuickSettingsOpen(this);
        this._cancelAudioPage();
        this._settings.disconnectObject(this);
        this._quickSettingsMenu?.disconnectObject(this);
        this._quickSettingsMenu = null;
        Main.layoutManager.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        global.display.disconnectObject(this);
        this._mediaKeyIcon = null;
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

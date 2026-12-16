import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from '../lib/st.js';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {QuickMenuToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';

import {isUserSession} from '../lib/sessionMode.js';
import {holdStable, isDisposed, stable} from '../lib/a11y.js';
import {stopMotionTimeline} from '../lib/motionTimeline.js';
import {AXB35_POWER_UUID} from '../lib/panelOrder.js';
import {ICON_MOTIONS, paintIconFrame} from '../lib/qsIconMotion.js';
import {TILE_IDS} from '../lib/qsTiles.js';
import {WIFI_STOCK_ICONS, arrivalIconOpacity, bluetoothTileState, primaryNetworkCanContinue,
    primaryNetworkStart, topBarIconBindings} from '../lib/topBarIconMotion.js';
import {canAnimateChip} from './quickSharePanelBase.js';

const STOCK_INDICATORS = ['_network', '_bluetooth', '_rfkill', '_powerProfiles',
    '_doNotDisturb', '_darkMode', '_nightLight', '_autoRotate'];
const OWN_TILES = ['focus', 'keep-display-on', 'quick-share'];
const ICON_LAYOUT = ['x_align', 'y_align', 'x_expand', 'y_expand'];
const PROFILES = {'power-profile-power-saver-symbolic': 0,
    'power-profile-balanced-symbolic': 1, 'power-profile-performance-symbolic': 2};
const TOP_BAR_STOCK_ICONS = {
    'power-mode': Object.keys(PROFILES),
    'night-light': ['night-light-symbolic'],
    airplane: ['airplane-mode-symbolic'],
    vpn: ['network-vpn-symbolic', 'network-vpn-acquiring-symbolic', 'network-vpn-disabled-symbolic'],
    bluetooth: ['bluetooth-active-symbolic'],
};
const HANDOFF_WAIT = 250;

function stockName({gicon, name}) {
    return gicon instanceof Gio.ThemedIcon ? gicon.get_names()[0] : name;
}

function tileState({tile, id, client, stock, state}) {
    switch (id) {
    case 'bluetooth':
        return bluetoothTileState(client);
    case 'nm-bluetooth':
        // A tether plays Bluetooth's Off/On motion; it has no connected icon (no dots).
        return tile.checked ? 1 : 0;
    case 'power-mode': {
        const name = stockName(stock);
        return Object.hasOwn(PROFILES, name) ? PROFILES[name] : state ?? 1;
    }
    default:
        return tile.checked ? 'on' : 'off';
    }
}

function tileIcon(tile) {
    if (tile.iconButton) {
        const child = tile.iconButton.child;
        return child instanceof St.Icon ? child : child?.get_first_child();
    }
    return (tile instanceof QuickMenuToggle ? tile._box.get_first_child() : tile)._icon;
}

function powerIndicatorIcon(actor) {
    if (actor instanceof St.Icon && actor.has_style_class_name('axb35-power-indicator-icon'))
        return actor;
    for (const child of actor.get_children()) {
        const icon = powerIndicatorIcon(child);
        if (icon)
            return icon;
    }
    return null;
}

const TopBarIconWrapper = GObject.registerClass({GTypeName: 'AndromedaTopBarIconWrapper'},
class TopBarIconWrapper extends St.Widget {
    vfunc_get_preferred_width(forHeight) {
        return this.get_first_child()?.get_preferred_width(forHeight) ?? [0, 0];
    }

    vfunc_get_preferred_height(forWidth) {
        return this.get_first_child()?.get_preferred_height(forWidth) ?? [0, 0];
    }
});

const IconMotionArea = GObject.registerClass({GTypeName: 'AndromedaQSIconMotionArea'},
class IconMotionArea extends St.DrawingArea {
    vfunc_allocate(box) {
        // Small tiles have no padding around their St.Icon. Leave the extra
        // paint room for waves without increasing the wrapper's preferred size.
        const size = 44 * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        // Spec 96's leading gap is part of the wrapper's size, outside the glyph.
        const icon = this.get_parent()?._andromedaStatusIcon;
        if (icon?.visible)
            box = icon.allocation;
        const width = Math.max(size, box.get_width());
        const height = Math.max(size, box.get_height());
        const x = Math.round((box.x1 + box.x2 - width) / 2);
        const y = Math.round((box.y1 + box.y2 - height) / 2);
        super.vfunc_allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + width, y2: y + height}));
    }
});

function paintMotionArea(area, definition, frame, color, warning, center) {
    const cr = area.get_context();
    try {
        if (!frame)
            return;
        const [width, height] = area.get_surface_size();
        const {size} = frame;
        cr.translate(Math.round((center?.x ?? width / 2) - size / 2),
            Math.round((center?.y ?? height / 2) - size / 2));
        cr.scale(size / 16, size / 16);
        if (definition.clip) {
            cr.rectangle(0, 0, 16, 16);
            cr.clip();
        }
        const {red, green, blue, alpha} = color;
        cr.setSourceRGBA(red / 255, green / 255, blue / 255, alpha / 255);
        paintIconFrame(cr, definition, frame, warning);
    } finally {
        cr.$dispose();
    }
}

function motionFrame(icon, definition, from, to, fromVariant, toVariant, targetIcon) {
    const node = icon.get_theme_node();
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const size = icon.icon_size > 0 ? icon.icon_size * scale : node.get_length('icon-size');
    return {from, to, fromVariant, toVariant, targetIcon, ms: definition.duration(to, from),
        t: 0, size: Math.round(size || 16 * scale)};
}

class IconOverlay {
    constructor(icon, definition, queue, iconDestroyed, wrapperDestroyed,
        wrapper = new St.Widget({layout_manager: new Clutter.BinLayout()})) {
        this.icon = icon;
        this.definition = definition;
        this.textures = new Map();
        this._textureIcons = new WeakMap();
        this.parent = icon.get_parent();
        this.single = this.parent instanceof St.Bin;
        this.wrapper = stable(wrapper);
        this.area = stable(new IconMotionArea({x_expand: true, y_expand: true}));
        this.parent.connectObject('destroy', () => (this.parent = null), this);
        this.wrapper.connectObject('destroy', () => {
            if (this.icon?.get_parent() === this.wrapper)
                iconDestroyed?.();
            this.wrapper = null;
            wrapperDestroyed?.();
            this.destroy(true);
            queue();
        }, this);
        this.area.connectObject('repaint', () => this._paint(), 'destroy', () => {
            this.area = null;
            queue();
        }, this);
        this._queue = queue;
        icon.connectObject('destroy', () => {
            this.icon = null;
            iconDestroyed?.();
            queue();
        }, 'notify::mapped', () => {
            if (!icon.mapped)
                this.interrupted = true;
            queue();
        }, 'style-changed', () => this.area?.queue_repaint(),
        'notify::gicon', queue, 'child-added', (_icon, child) => {
            // St keeps the old child until the requested texture can replace it.
            this._textureIcons.set(child, icon.gicon);
            if (this.frame)
                this._hideTexture(child);
            queue();
        }, this);
        // A texture already showing at attach never emits child-added; record it for the current icon.
        const shown = icon.get_first_child();
        if (shown)
            this._textureIcons.set(shown, icon.gicon);
        const align = () => {
            for (const property of ICON_LAYOUT)
                this.wrapper[property] = this.icon[property];
        };
        for (const property of ICON_LAYOUT)
            icon.connectObject(`notify::${property.replace('_', '-')}`, align, this);
        align();

        const visible = icon.visible;
        const index = this.parent.get_children().indexOf(icon);
        const release = holdStable(this.parent);
        if (this.single) {
            this.parent.child = null;
            this.parent.child = this.wrapper;
        } else {
            this.parent.remove_child(icon);
            this.parent.insert_child_at_index(this.wrapper, index);
        }
        // Clear show-on-set-parent while the hidden icon has no parent.
        if (!visible)
            icon.hide();
        this.wrapper.add_child(icon);
        this.wrapper.add_child(this.area);
        release();
    }

    play(from, to, fromVariant, toVariant, targetIcon) {
        this.prepare(from, to, fromVariant, toVariant, targetIcon)?.start();
    }

    prepare(from, to, fromVariant, toVariant, targetIcon) {
        const duration = Math.round(adjustAnimationTime(this.definition.duration(to, from)));
        if (duration <= 0)
            return null;
        this.frame = motionFrame(this.icon, this.definition, from, to, fromVariant, toVariant, targetIcon);
        const {ms} = this.frame;
        for (const child of this.icon.get_children())
            this._hideTexture(child);
        this.area.queue_repaint();

        this.timeline = new Clutter.Timeline({actor: this.area, duration});
        this.timeline.connectObject('new-frame', (_timeline, elapsed) => {
            this.frame.t = Math.min(ms, elapsed / duration * ms);
            this.area?.queue_repaint();
        }, 'completed', () => {
            this.frame.t = ms;
            this.finished = true;
            this.area?.queue_repaint();
            this._handoffTimer = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, HANDOFF_WAIT, () => {
                this._handoffTimer = 0;
                this._queue();
            });
            this._queue();
        }, this);
        return this.timeline;
    }

    updateTarget(toVariant, targetIcon) {
        if (!this.frame)
            return;
        this.frame.toVariant = toVariant;
        this.frame.targetIcon = targetIcon;
        this.area?.queue_repaint();
    }

    updateRest() {
        if (!this.finished)
            return;
        // St can still be displaying the child from an earlier request.
        if (this._handoffTimer) {
            const child = this.icon?.get_first_child();
            if (!child?.content || !this._textureIcons.get(child)?.equal(this.frame.targetIcon))
                return;
        }
        this.stop();
    }

    _hideTexture(child) {
        if (this.textures.has(child))
            return;
        const hide = () => {
            if (child.opacity)
                child.opacity = 0;
        };
        const owner = {};
        this.textures.set(child, owner);
        child.connectObject('destroy', () => this.textures.delete(child),
            'notify::opacity', hide, 'notify::content', this._queue, owner);
        hide();
    }

    _paint() {
        const frame = this.icon ? this.frame : null;
        if (frame && this.captureFrames)
            this.paintedFrame = {...frame, opacity: this.area.opacity};
        const node = frame ? this.icon.get_theme_node() : null;
        paintMotionArea(this.area, this.definition, frame,
            node?.get_foreground_color(), node?.get_icon_colors().warning);
    }

    stop(restore = true) {
        if (this._handoffTimer) {
            GLib.Source.remove(this._handoffTimer);
            this._handoffTimer = 0;
        }
        if (!this.timeline)
            return;
        this.timeline.disconnectObject(this);
        this.timeline.stop();
        this.timeline = null;
        this.finished = false;
        this.frame = this.paintedFrame = null;
        for (const [child, owner] of this.textures) {
            child.disconnectObject(owner);
            if (restore)
                child.opacity = 255;
        }
        if (restore && this.area) {
            this.area.opacity = 255;
            this.area.queue_repaint();
        }
        this.textures.clear();
    }

    destroy(dying = false) {
        this.stop(!dying);
        this.icon?.disconnectObject(this);
        this.area?.disconnectObject(this);
        this.wrapper?.disconnectObject(this);
        this.parent?.disconnectObject(this);
        if (dying)
            return;
        if (this.icon && this.wrapper && this.parent &&
            this.icon.get_parent() === this.wrapper && this.wrapper.get_parent() === this.parent) {
            const visible = this.icon.visible;
            const release = holdStable(this.parent);
            this.wrapper.remove_child(this.icon);
            if (!visible)
                this.icon.hide();
            if (this.single) {
                this.parent.child = this.icon;
            } else {
                const index = this.parent.get_children().indexOf(this.wrapper);
                this.parent.remove_child(this.wrapper);
                this.parent.insert_child_at_index(this.icon, index);
            }
            release();
        }
        this.wrapper?.destroy();
    }
}

export class QSIconMotionFeature {
    constructor(extension) {
        this._extension = extension;
    }

    enable() {
        this._panel = Main.panel.statusArea.quickSettings;
        this._menu = this._panel.menu;
        this._records = new Map();
        this._deadTiles = new WeakSet();
        this._deadIcons = new WeakSet();
        this._deadPowerButtons = new WeakSet();
        this._icons = new Map();
        this._topBarRecords = new Map();
        this._topBarReady = false;
        this._settleTopBar = false;
        this._enabled = true;
        this._motion = St.Settings.get();
        const queue = () => this.queueSync();
        this._menu._grid.connectObject('child-added', queue, 'child-removed', queue,
            'notify::opacity', queue, 'destroy', () => this._disable(true), this);
        this._menu.connectObject('open-state-changed', queue, 'menu-closed', queue, this);
        this._motion.connectObject('notify::enable-animations', queue, 'notify::reduced-motion', queue,
            'notify::slow-down-factor', queue, this);
        this._rightBox = Main.panel._rightBox;
        this._statusRow = this._panel._indicators;
        this._statusRow?.connectObject('notify::opacity', queue, 'notify::translation-x', queue,
            'destroy', () => (this._statusRow = null), this);
        this._rightBox.connectObject('child-added', queue, 'child-removed', queue, 'destroy', () => {
            this._rightBox = null;
        }, this);
        const settle = () => {
            this._settleTopBar = true;
            queue();
        };
        Main.sessionMode.connectObject('updated', settle, this);
        Main.layoutManager.connectObject('startup-complete', settle, 'monitors-changed', settle, this);
        Main.panel.connectObject('notify::mapped', queue, 'notify::opacity', queue,
            'notify::translation-y', queue, this);
        global.display?.connectObject('in-fullscreen-changed', queue, this);
        const records = this._topBarRecords;
        const ready = () => {
            if (this._enabled && this._topBarRecords === records)
                this._topBarReady = true;
        };
        this._extension.featureReady().then(ready, ready);
        this.queueSync();
    }

    queueSync() {
        if (!this._enabled || this._idle)
            return;
        // Stock writes checked, icon and device state through separate bindings.
        // Apply once after those bindings and outside map/unmap.
        this._idle = GLib.idle_add_once(GLib.PRIORITY_HIGH_IDLE, () => {
            this._idle = 0;
            this._sync();
        });
    }

    get _quickSettings() {
        return this._extension._features.get('quick-settings');
    }

    get _shadeClosing() {
        return this._quickSettings?._shadeReveal?.closing;
    }

    _sync() {
        this._syncPowerIndicator();
        this._syncTopBar();
        if (this._shadeClosing) {
            // The shade keeps isOpen set until its reverse finishes.
            for (const record of this._records.values())
                record.play = false;
            return;
        }
        if (!this._menu.isOpen && this._menu._boxPointer.mapped) {
            // Closing still owns the actor tree. Resume cleanup after menu-closed.
            for (const record of this._records.values()) {
                record.play = false;
                for (const view of record.views.values()) {
                    view.timeline?.pause();
                    view.interrupted = true;
                }
            }
            return;
        }
        for (const key of STOCK_INDICATORS) {
            for (const tile of this._panel[key]?.quickSettingsItems ?? [])
                this._watch(tile, TILE_IDS[tile.constructor.name]);
        }
        for (const id of OWN_TILES) {
            const tile = this._extension._features.get(id)?._tile;
            if (tile)
                this._watch(tile, id);
        }
        for (const [id, tile] of this._quickSettings?._edit?._owned ?? [])
            this._watch(tile, id);

        const nightLight = this._quickSettings?._nightLight;
        for (const record of this._records.values()) {
            for (const [icon, view] of record.views) {
                if (!view.icon || !view.area) {
                    record.views.delete(icon);
                    view.destroy();
                }
            }
            this._addView(record, tileIcon(record.tile));
            if (nightLight?.toggle === record.tile)
                this._addView(record, nightLight.icon);
            this._syncTile(record);
        }
    }

    _syncPowerIndicator() {
        const button = Main.panel.statusArea[AXB35_POWER_UUID];
        const container = button && !this._deadPowerButtons.has(button) ? button.container : null;
        const present = this._rightBox?.get_children().includes(container);
        let record = this._powerRecord;
        if (record && (!present || record.button !== button || !record.icon || !record.view.wrapper || !record.view.area)) {
            this._dropPowerIndicator();
            record = null;
        }
        if (!record) {
            const icon = present ? powerIndicatorIcon(button) : null;
            if (!icon)
                return;
            record = this._watchPowerIndicator(button, container, icon);
        }

        const {icon, view, state: from} = record;
        const {definition} = view;
        const to = this._readTopBarIcon(record) ? PROFILES[record.stockName] ?? null : null;
        const canPlay = !view.interrupted && icon.mapped && icon.get_paint_opacity() > 0 &&
            this._motion.enable_animations && this._motion.reducedMotion !== St.ReducedMotion.REDUCE;
        const changed = from !== to;
        record.state = to;
        view.interrupted = false;
        if (changed || !canPlay || to === null)
            view.stop();
        if (to === null)
            return;

        const variant = definition.variant(to);
        const target = this._getIcon(definition.icon(to, variant));
        if (!icon.gicon?.equal(target)) {
            record.owned = target;
            icon.gicon = target;
        }
        if (changed && from !== null && canPlay)
            view.play(from, to, definition.variant(from), variant, target);
        view.updateRest();
    }

    _watchPowerIndicator(button, container, icon) {
        const record = this._watchTopBarIcon({id: 'power-mode', button, container, icon});
        record.state = null;
        this._powerRecord = record;
        return record;
    }

    _dropPowerIndicator() {
        const record = this._powerRecord;
        this._powerRecord = null;
        if (record)
            this._dropTopBarIcon(record);
    }

    get _statusIcons() {
        return this._extension._features.get('status-icons');
    }

    _watchTopBarIcon(binding) {
        const {icon, button, id, source, signal = 'notify::checked', extraSignal} = binding;
        const queue = () => this.queueSync();
        const parent = icon.get_parent();
        const container = binding.container ?? button?.container ?? parent;
        const wrapper = new TopBarIconWrapper({layout_manager: new Clutter.BinLayout()});
        if (button)
            wrapper.add_style_class_name('andromeda-icon-motion-wrapper');
        else
            wrapper._andromedaStatusIcon = icon;
        const view = new IconOverlay(icon, ICON_MOTIONS[id], queue, () => this._deadIcons.add(icon), null, wrapper);
        view.captureFrames = binding.kind === 'status' || binding.kind === 'chip';
        const glyphs = new Set();
        const motionIds = id === 'network' ? ['wifi', 'wired'] : [id];
        for (const motionId of motionIds) {
            const definition = ICON_MOTIONS[motionId];
            const names = motionId === 'wifi' ? WIFI_STOCK_ICONS : [null];
            for (const state of definition.states) {
                for (const name of names) {
                    const variant = definition.variant(state, name);
                    if (variant != null)
                        glyphs.add(definition.icon(state, variant));
                }
            }
        }
        if (id === 'dnd')
            glyphs.add('bell-dot-symbolic');
        const record = {...binding, container, view, glyphs: [...glyphs].map(name => this._getIcon(name))};
        record.state = this._readTopBarIcon(record) && id !== 'network' ? binding.read?.(source, record.stockName) : null;
        record.wasMapped = icon.mapped;
        record.shown = icon.mapped ? record.state : null;
        icon.connectObject('destroy', () => {
            record.icon = null;
            queue();
        }, record);
        container.connectObject('notify::opacity', queue, 'destroy', () => {
            record.container = null;
            queue();
        }, record);
        button?.connectObject('destroy', () => {
            if (id === 'power-mode') {
                this._deadPowerButtons.add(button);
                this._powerRecord = null;
            }
            record.button = null;
            queue();
        }, record);
        if (source) {
            source.connectObject(signal, queue, record);
            if (source instanceof Clutter.Actor) {
                source.connectObject('destroy', () => {
                    record.source = null;
                    queue();
                }, record);
            }
            if (extraSignal)
                source.connectObject(extraSignal, queue, record);
        }
        binding.binding?.connectObject('notify::source', queue, record);
        if (!button) {
            const syncVisibility = () => {
                wrapper.visible = icon.visible;
                // SystemIndicator scans its actual children when a stock icon changes visibility.
                parent._syncIndicatorsVisible?.();
            };
            icon.connectObject('notify::visible', syncVisibility, record);
            syncVisibility();
            this._statusIcons?.replaceIconMotionUnit(icon, icon, wrapper);
        }
        return record;
    }

    _readTopBarIcon(record) {
        const {icon, id} = record;
        const gicon = icon.gicon;
        if (record.owned && gicon?.equal(record.owned))
            return true;
        record.owned = null;
        const name = gicon instanceof Gio.ThemedIcon ? gicon.get_names()[0] : null;
        if (id === 'network' || TOP_BAR_STOCK_ICONS[id]?.includes(name)) {
            record.stock = gicon;
            record.stockName = name;
            return true;
        }
        if (!record.glyphs.some(glyph => gicon?.equal(glyph)))
            return false;
        record.stock ??= gicon;
        return true;
    }

    _dropTopBarIcon(record) {
        const {view, icon} = record;
        record.leave?.area?.destroy();
        for (const actor of new Set([record.button, record.container, icon, record.source, record.binding])) {
            if (!isDisposed(actor))
                actor.disconnectObject(record);
        }
        if (icon && view.wrapper?._andromedaStatusIcon)
            this._statusIcons?.replaceIconMotionUnit(icon, view.wrapper, icon);
        this._restoreTopBarIcon(record);
        if (view.wrapper)
            view.destroy();
        if (icon && view.parent?._syncIndicatorsVisible)
            view.parent._syncIndicatorsVisible();
    }

    _restoreTopBarIcon(record) {
        const {icon, id, owned, stock} = record;
        if (owned && icon?.gicon?.equal(owned)) {
            // Status icons can adopt an identical FileIcon without notify::gicon.
            const glyph = id === 'bluetooth' ? this._statusIcons?.bluetoothIndicatorIcon(icon) ?? stock : stock;
            if (!icon.gicon.equal(glyph))
                icon.gicon = glyph;
        }
        record.owned = null;
    }

    _canPlayTopBar() {
        return this._enabled && this._topBarReady && !this._settleTopBar && !Main.layoutManager._startingUp &&
            isUserSession(Main.sessionMode) && canAnimateChip() && this._motion.slow_down_factor > 0;
    }

    _syncTopBar() {
        const valid = binding => !this._deadIcons.has(binding.icon) && !isDisposed(binding.icon) &&
            !isDisposed(binding.source) && binding.icon.get_parent() &&
            (!binding.button || !isDisposed(binding.button) &&
                binding.button.container.get_parent() === this._rightBox) &&
            (binding.button || this._statusRow?.contains(binding.icon));
        const bindings = new Map(topBarIconBindings(this._panel, this._extension._features)
            .filter(valid).map(binding => [binding.icon, binding]));
        for (const [icon, record] of this._topBarRecords) {
            if (!record.icon || !record.view.wrapper || !record.view.area || bindings.get(icon)?.source !== record.source) {
                this._topBarRecords.delete(icon);
                this._dropTopBarIcon(record);
            }
        }
        for (const [icon, binding] of bindings) {
            if (!this._topBarRecords.has(icon))
                this._topBarRecords.set(icon, this._watchTopBarIcon(binding));
        }
        const canPlay = this._canPlayTopBar();
        for (const record of this._topBarRecords.values())
            this._syncTopBarIcon(record, canPlay);
        this._settleTopBar = false;
    }

    _syncTopBarIcon(record, canPlay) {
        const {icon, view, state: from, variant: fromVariant, kind, id} = record;
        if (!this._readTopBarIcon(record)) {
            view.stop();
            record.leave?.area?.destroy();
            record.state = record.variant = record.shown = null;
            return;
        }
        if (id === 'network') {
            this._syncPrimaryNetworkIcon(record, canPlay);
            return;
        }
        const mapped = icon.mapped && !icon.is_in_clone_paint();
        const visible = mapped && icon.get_paint_opacity() > 0;
        const to = record.read(record.source, record.stockName);
        const unseenDot = record.readUnseenDot?.();
        const variant = to === null ? null : view.definition.variant(to, record.stockName, unseenDot);
        const changed = from !== to;
        if (kind === 'status') {
            // Visibility owns the transition. In particular, Night Light's
            // setting can change a turn before the color daemon hides the icon.
            if (mapped)
                record.shown = id === 'bluetooth' ? 2 : 'on';
            if (id === 'bluetooth' && !mapped && to !== 2) {
                record.hiddenState = to;
                // The device can disconnect before the adapter's powered state changes.
                if (to === 0 && record.leave?.holding && record.leave.to === 1)
                    record.leave.play(1, 0);
            }
            const state = id === 'bluetooth' ? 2 : 'on';
            const targetIcon = this._setTopBarIcon(record, state, view.definition.variant(state, record.stockName));
            if (view.frame && mapped && !view.frame.targetIcon?.equal(targetIcon))
                view.updateTarget(view.definition.variant(state, record.stockName), targetIcon);
            if (!canPlay || !mapped && !this._statusIcons?._previousStatusNodes?.has(icon))
                view.stop();
        } else {
            const targetIcon = this._setTopBarIcon(record, to, variant);
            const canPlayHere = canPlay &&
                (id !== 'focus' && id !== 'dnd' || !Main.layoutManager.primaryMonitor?.inFullscreen);
            // The departure later needs the in-flight drawing if the owner hid the Focus chip.
            const departing = kind === 'chip' && !mapped &&
                this._extension._features.get('panel-overflow')?.hasFocusDeparture(record.container);
            if (!departing || !canPlayHere) {
                if (changed || !canPlayHere || !visible || variant === null || view.interrupted)
                    view.stop();
                if (changed && canPlayHere && visible && record.wasMapped && !view.interrupted &&
                    fromVariant != null && variant != null) {
                    const startVariant = id === 'dnd' ? view.definition.variant(from, record.stockName, unseenDot) : fromVariant;
                    view.play(from, to, startVariant, variant, targetIcon);
                } else if (fromVariant !== variant || id === 'dnd' && view.frame?.targetIcon !== targetIcon) {
                    // The bell drawing keeps its starting variants even if the tray changes the handoff icon.
                    view.updateTarget(id === 'dnd' ? view.frame?.toVariant : variant, targetIcon);
                }
            }
            if (mapped && visible)
                record.shown = to;
        }
        record.wasMapped = mapped;
        record.state = to;
        record.variant = variant;
        view.interrupted = false;
        if (mapped)
            view.updateRest();
    }

    _syncPrimaryNetworkIcon(record, canPlay) {
        const {icon, view, network: previous} = record;
        const current = record.read(record.source, record.stockName);
        const {id, state, variant} = current;
        const row = this._panel._indicators;
        const mapped = icon.mapped && !icon.is_in_clone_paint();
        const canPlayHere = canPlay && row.opacity === 255 && row.translation_x === 0 &&
            mapped && icon.get_paint_opacity() > 0 && !view.interrupted;
        if (!canPlayHere || !primaryNetworkCanContinue(previous, current))
            view.stop();
        view.definition = ICON_MOTIONS[id] ?? null;
        const target = this._setTopBarIcon(record, state, variant);
        const start = primaryNetworkStart(previous, current);
        if (start && canPlayHere && (id === 'wired' || record.wasMapped))
            view.play(start.from, state, start.fromVariant, variant, target);
        else if (previous?.variant !== variant)
            view.updateTarget(variant, target);
        record.network = current;
        record.wasMapped = mapped;
        view.interrupted = false;
        if (mapped)
            view.updateRest();
    }

    stockStatusIconName(icon) {
        const record = this._topBarRecords.get(icon);
        return record?.owned && icon.gicon?.equal(record.owned) ? record.stockName : icon.icon_name;
    }

    _setTopBarIcon(record, state, variant) {
        if (record.button)
            return record.icon.gicon; // Notifications owns the dot and Focus owns its icon.
        if (variant == null) {
            this._restoreTopBarIcon(record);
            return record.icon.gicon;
        }
        const target = this._getIcon(record.view.definition.icon(state, variant));
        if (!record.icon.gicon?.equal(target)) {
            record.owned = target;
            record.icon.gicon = target;
        }
        return target;
    }

    _prepareTopBarArrival(record, from, to) {
        const {icon, view, stockName: name} = record;
        if (!this._canPlayTopBar() || !view.area || !icon?.mapped || !icon.get_paint_opacity() || from === to)
            return null;
        const fromVariant = view.definition.variant(from, name);
        const toVariant = view.definition.variant(to, name);
        if (fromVariant == null || toVariant == null)
            return null;
        view.stop();
        view.interrupted = false;
        const target = this._setTopBarIcon(record, to, toVariant);
        const timeline = view.prepare(from, to, fromVariant, toVariant, target);
        if (!timeline)
            return null;
        const frame = view.frame;
        record.state = record.shown = to;
        record.variant = toVariant;
        record.wasMapped = true;
        const fade = elapsed => {
            if (view.frame === frame && view.area)
                view.area.opacity = arrivalIconOpacity(elapsed);
        };
        fade(0);
        view.paintedFrame = {...frame, opacity: 0};
        const start = () => {
            if (view.timeline === timeline)
                timeline.start();
        };
        return {start, fade, cancel: () => {
            if (view.frame === frame)
                view.stop();
        }};
    }

    claimStatusIconArrival(icon) {
        const record = this._topBarRecords.get(icon);
        if (record?.kind !== 'status' || !record.icon || !this._readTopBarIcon(record))
            return null;
        const {id, source, stockName: name} = record;
        if (!source)
            return null;
        const to = record.read(source, name);
        if (to !== (id === 'bluetooth' ? 2 : 'on'))
            return null;
        const from = record.leave?.to ?? (id === 'bluetooth' ? record.hiddenState ?? 1 : 'off');
        const arrival = this._prepareTopBarArrival(record, from, to);
        arrival?.start();
        return arrival?.fade ?? null;
    }

    claimStatusIconLeave(icon, bounds, queue) {
        const record = this._topBarRecords.get(icon);
        if (record?.kind !== 'status')
            return null;
        return this._makeTopBarLeave(record, bounds, queue);
    }

    _focusRecord(container) {
        const feature = this._extension._features.get('focus');
        const record = this._topBarRecords.get(feature?._icon);
        if (record?.container === container)
            return record;
        return null;
    }

    claimFocusIconArrival(container) {
        const record = this._focusRecord(container);
        if (!record?.source || !record.icon || !this._readTopBarIcon(record))
            return null;
        return this._prepareTopBarArrival(record, 'off', record.read(record.source));
    }

    claimFocusIconLeave(container, queue) {
        const record = this._focusRecord(container);
        const icon = record?.icon;
        const button = record?.button;
        const slotBox = container.get_parent();
        if (!button || !icon?.get_stage() || !slotBox)
            return null;
        let x = 0, y = 0;
        const {allocation: glyph} = icon;
        for (let actor = icon; actor !== button; actor = actor.get_parent()) {
            if (!actor)
                return null;
            x += actor.allocation.x1 + actor.translation_x;
            y += actor.allocation.y1 + actor.translation_y;
        }
        const width = Math.round(button.allocation.get_width());
        const height = Math.round(button.allocation.get_height());
        const opacity = Math.ceil(icon.get_paint_opacity() * 255 / slotBox.get_paint_opacity());
        if (opacity && width > 0 && height > 0) {
            const center = {x: x + glyph.get_width() / 2, y: y + glyph.get_height() / 2};
            return this._makeTopBarLeave(record, {opacity, center}, queue, slotBox);
        }
        return null;
    }

    _makeTopBarLeave(record, bounds, queue, slotBox = null) {
        if (!this._canPlayTopBar() || Main.layoutManager.primaryMonitor?.inFullscreen ||
            !record.icon || !record.view.area || !record.source || !this._readTopBarIcon(record))
            return null;
        const {view, icon, stockName: name, shown: from} = record;
        const {definition} = view;
        const to = record.read(record.source, name);
        // An owner hide during the on motion fades the frame that was painted.
        const displayed = view.paintedFrame ?? view.frame;
        if (!displayed && (from == null || from === to))
            return null;
        let frame = displayed;
        const {uiGroup, panelBox} = Main.layoutManager;
        const node = icon.get_theme_node();
        const color = node.get_foreground_color();
        const warning = node.get_icon_colors().warning;
        const {center} = bounds;
        let fixedBounds;
        if (!slotBox) {
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const width = Math.max(bounds.width, 44 * scale);
            const height = Math.max(bounds.height, 44 * scale);
            fixedBounds = {x: Math.round(bounds.x + (bounds.width - width) / 2),
                y: Math.round(bounds.y + (bounds.height - height) / 2), width, height};
        }
        const opacity = Math.round(bounds.opacity * (displayed?.opacity ?? view.area.opacity) / 255);
        const area = stable(new St.DrawingArea({reactive: false, opacity, accessible_role: Atk.Role.REDUNDANT_OBJECT,
            ...fixedBounds}));
        const leave = record.leave = {area, holding: false, to};
        let timeline;
        area.connectObject('repaint', () => paintMotionArea(area, definition, frame, color, warning, center),
            'destroy', () => {
                stopMotionTimeline(timeline, leave);
                leave.area = null;
                leave.holding = false;
                queue();
                if (!isDisposed(icon))
                    icon.disconnectObject(leave);
                if (record.leave === leave)
                    record.leave = null;
            }, leave);
        icon.connectObject('destroy', () => area.destroy(), leave);
        view.stop();
        if (slotBox) {
            area._andromedaPanelLeaveCopy = true;
            slotBox.add_child(area);
        } else {
            uiGroup.insert_child_above(area, panelBox);
        }
        area.queue_repaint();
        leave.play = (start, end) => {
            stopMotionTimeline(timeline, leave);
            timeline = null;
            frame = motionFrame(icon, definition, start, end,
                definition.variant(start, name), definition.variant(end, name), null);
            const duration = Math.round(adjustAnimationTime(frame.ms));
            leave.to = end;
            leave.holding = duration > 0;
            if (!leave.holding) {
                frame.t = frame.ms;
                area.queue_repaint();
                return;
            }
            timeline = new Clutter.Timeline({actor: area, duration});
            timeline.connectObject('new-frame', (_timeline, elapsed) => {
                frame.t = Math.min(frame.ms, elapsed * frame.ms / duration);
                area.queue_repaint();
            }, 'completed', () => {
                frame.t = frame.ms;
                area.queue_repaint();
                leave.holding = false;
                queue();
            }, leave);
            area.queue_repaint();
            timeline.start();
        };
        if (!displayed)
            leave.play(from, to);
        return leave;
    }

    settleStatusIconMotions() {
        for (const record of this._topBarRecords.values()) {
            if (record.kind === 'status')
                record.view.stop();
        }
    }

    _watch(tile, id) {
        const definition = ICON_MOTIONS[id];
        if (!definition || this._records.has(tile) || this._deadTiles.has(tile))
            return;
        const client = id === 'bluetooth' ? tile._client : null;
        const record = {tile, id, client, definition, views: new Map(),
            stock: {gicon: tile.gicon, name: tile.icon_name}};
        record.state = tileState(record);
        record.variant = definition.variant(record.state, stockName(record.stock));
        this._records.set(tile, record);
        const queueState = () => {
            if ([...record.views.values()].some(view => this._canPlay(view)))
                record.play = true;
            this.queueSync();
        };
        const iconChanged = property => {
            if (record.writing)
                return;
            if (property === 'name' && tile instanceof QuickMenuToggle)
                record.stock = {gicon: null, name: tile.icon_name};
            else if (!record.owned || !tile.gicon || !record.owned.equal(tile.gicon))
                record.stock = {gicon: tile.gicon, name: tile.icon_name};
            queueState();
        };
        tile.connectObject('notify::checked', queueState,
            'notify::icon-name', () => iconChanged('name'),
            'notify::gicon', () => iconChanged('gicon'),
            'destroy', () => {
                this._deadTiles.add(tile);
                this._drop(record, true);
            }, record);
        client?.connectObject('notify::active', queueState, 'devices-changed', queueState, record);
    }

    _addView(record, icon) {
        if (!(icon instanceof St.Icon) || this._deadIcons.has(icon) ||
            record.views.has(icon) || !icon.get_parent())
            return;
        const view = new IconOverlay(icon, record.definition, () => this.queueSync(),
            () => this._deadIcons.add(icon), () => record.views.delete(icon));
        record.views.set(icon, view);
    }

    _canPlay(view) {
        return view.icon?.mapped && view.icon.get_paint_opacity() > 0 &&
            this._menu.isOpen && !this._shadeClosing && !this._quickSettings?._edit?.editing &&
            this._motion.enable_animations && this._motion.reducedMotion !== St.ReducedMotion.REDUCE;
    }

    _syncTile(record) {
        const {definition, state: from, variant: fromVariant} = record;
        const to = tileState(record);
        const toVariant = definition.variant(to, stockName(record.stock));
        record.state = to;
        record.variant = toVariant;
        const targetIcon = this._applyIcon(record);

        const changed = from !== to;
        for (const view of record.views.values()) {
            const canPlay = !view.interrupted && this._canPlay(view);
            view.interrupted = false;
            if (changed || !canPlay || toVariant === null)
                view.stop();
            if (changed && canPlay && record.play && fromVariant !== null && toVariant !== null)
                view.play(from, to, fromVariant, toVariant, targetIcon);
            else if (fromVariant !== toVariant)
                view.updateTarget(toVariant, targetIcon);
            view.updateRest();
        }
        record.play = false;
    }

    _applyIcon(record) {
        if (record.variant === null) {
            this._restoreIcon(record, true);
            return null;
        }
        const name = record.definition.icon(record.state, record.variant);
        const gicon = this._getIcon(name);
        const {tile} = record;
        const icon = tileIcon(tile);
        record.owned = gicon;
        record.stockNameAsGicon = null;
        if (tile.gicon && gicon.equal(tile.gicon) && icon && !this._deadIcons.has(icon) &&
            icon.gicon && gicon.equal(icon.gicon))
            return gicon;
        record.writing = true;
        try {
            if (tile.gicon && gicon.equal(tile.gicon))
                tile.notify('gicon');
            else
                tile.gicon = gicon;
        } finally {
            record.writing = false;
        }
        return gicon;
    }

    _getIcon(name) {
        let gicon = this._icons.get(name);
        if (!gicon) {
            gicon = new Gio.FileIcon({file: Gio.File.new_for_path(`${this._extension.path}/icons/${name}.svg`)});
            this._icons.set(name, gicon);
        }
        return gicon;
    }

    _restoreIcon(record, passThrough = false) {
        const {tile, stock} = record;
        if (!record.owned && (!record.stockNameAsGicon ||
            (passThrough && !stock.gicon && record.stockNameAsGicon === stock.name)))
            return;
        record.writing = true;
        try {
            if (passThrough && tile instanceof QuickMenuToggle) {
                // A null gicon clears the inner St.Icon and its visible texture.
                // Request the stock glyph directly so St can replace it when ready.
                record.stockNameAsGicon = stock.gicon ? null : stock.name;
                const gicon = stock.gicon ?? Gio.ThemedIcon.new_with_default_fallbacks(stock.name);
                if (!tile.gicon || !gicon.equal(tile.gicon))
                    tile.gicon = gicon;
            } else if (tile instanceof QuickMenuToggle) {
                if (stock.gicon) {
                    tile.icon_name = stock.name;
                    tile.gicon = stock.gicon;
                } else {
                    // The tile's icon-name never changed under the owned glyph, so an equal write
                    // stops at the bindings and leaves the cleared St.Icon blank (lock screen).
                    // Pass through null so the name reaches the inner St.Icon again.
                    tile.gicon = null;
                    tile.icon_name = null;
                    tile.icon_name = stock.name;
                }
                tile.notify(stock.gicon ? 'gicon' : 'icon-name');
            } else if (stock.gicon || !stock.name) {
                tile.gicon = stock.gicon;
            } else {
                tile.icon_name = stock.name;
            }
        } finally {
            record.owned = null;
            record.writing = false;
        }
    }

    _drop(record, dying = false, gridDying = false) {
        this._records.delete(record.tile);
        record.client?.disconnectObject(record);
        if (!this._deadTiles.has(record.tile))
            record.tile.disconnectObject(record);
        for (const view of record.views.values())
            view.destroy(dying || (gridDying && view.wrapper && this._menu._grid.contains(view.wrapper)));
        record.views.clear();
        if (!dying)
            this._restoreIcon(record);
    }

    disable() {
        this._disable(false);
    }

    _disable(gridDying) {
        if (!this._enabled)
            return;
        this._enabled = false;
        if (this._idle)
            GLib.Source.remove(this._idle);
        this._idle = 0;
        this._menu._grid.disconnectObject(this);
        this._menu.disconnectObject(this);
        this._motion.disconnectObject(this);
        this._rightBox?.disconnectObject(this);
        this._rightBox = null;
        this._statusRow?.disconnectObject(this);
        this._statusRow = null;
        for (const source of [Main.panel, Main.layoutManager, Main.sessionMode, global.display]) {
            if (!isDisposed(source))
                source.disconnectObject(this);
        }
        this._statusIcons?.cancelIconMotionClaims();
        this._extension._features.get('panel-overflow')?.cancelFocusIconMotion();
        for (const record of this._topBarRecords.values())
            this._dropTopBarIcon(record);
        this._topBarRecords.clear();
        this._dropPowerIndicator();
        if (!gridDying && (this._shadeClosing || (!this._menu.isOpen && this._menu._boxPointer.mapped)))
            // disable() runs outside any unmap callback; finish now so no actor is restored under the shade.
            this._menu.close({animate: false, deferForUnmap: false});
        for (const record of this._records.values())
            this._drop(record, gridDying && this._menu._grid.contains(record.tile), gridDying);
        this._icons.clear();
    }
}

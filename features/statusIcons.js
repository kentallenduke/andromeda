import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isUserSession} from '../lib/sessionMode.js';
import {acquireOutputIcons, outputHeadphoneKind} from '../lib/audioIcons.js';
import {addCompactButton} from '../lib/compactCircle.js';
import {deferIconScales} from '../lib/deskIcon.js';
import {PanelLeaveCopy} from '../lib/leaveCopy.js';
import {motionTimeline, stopMotionTimeline} from '../lib/motionTimeline.js';
import {AXB35_POWER_UUID, placeInStatusArea} from '../lib/panelOrder.js';
import {addSoftShadow} from '../lib/softShadow.js';
import {arrivalAnchor, arrivalChildSlot, arrivalGapChanges, arrivalGapSize, arrivalSlotSize,
    canReserveArrivalSpace, statusArrivalDeficit, statusArrivalFrame,
    STATUS_ARRIVAL_DURATION, STATUS_LEAVE_FADE_DURATION, STATUS_SLOT_DURATION} from '../lib/statusIconArrival.js';
import {statusBoxGap, visibleStatusLeaves} from '../lib/statusIconGaps.js';
import {loadStatusIconRenderer, measureStatusSvg, NO_ICON_INK_INSETS} from '../lib/statusIconInk.js';
import {notifyStatusOrderChanged} from '../lib/statusMirror.js';
import {heldIconLeaveFrame} from '../lib/topBarIconMotion.js';
import {canAnimateChip} from './quickSharePanelBase.js';

export class StatusIconsFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._releaseIconScales = deferIconScales(Main.panel._rightBox);
        this._actors = new Set();
        this._deadActors = new WeakSet();
        this._actorOwner = {};
        this._signal = this._settings.connect('changed::status-icons-hide-volume', () => {
            this._refreshVolumeIndicator();
            this._syncVolumeIcon();
        });
        this._companionSession = Main.sessionMode;
        this._companionSession.connectObject('updated', () => this._watchCompanion(), this);
        this._watchCompanion();
        let tries = 0;
        if (!this._sync()) {
            this._retryId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
                if (this._sync() || ++tries >= 20) {
                    this._retryId = 0;
                    return GLib.SOURCE_REMOVE;
                }
                return GLib.SOURCE_CONTINUE;
            });
        }
    }

    _watchActors(...actors) {
        for (const actor of actors) {
            if (!actor || this._actors.has(actor) || this._deadActors.has(actor))
                continue;
            this._actors.add(actor);
            actor.connectObject('destroy', () => {
                this._deadActors.add(actor);
                this._actors.delete(actor);
            }, this._actorOwner);
        }
    }

    _alive(actor) {
        return !!actor && !this._deadActors.has(actor);
    }

    _sync() {
        const qs = Main.panel.statusArea.quickSettings;
        if (qs?._indicators && this._deadActors.has(qs._indicators))
            return true;
        if (qs?._indicators && !this._indicators) {
            this._indicators = qs._indicators;
            this._watchActors(this._indicators);
            this._indicators.add_style_class_name('andromeda-status-indicators');
            this._startGaps();
        }
        if (qs?._network && !this._network)
            this._patchNetwork(qs._network);
        if (this._alive(this._network) && !this._networkStockNext)
            this._moveNetwork(qs);
        if (qs?._bluetooth?._indicator && !this._bluetoothIndicator)
            this._patchBluetooth(qs._bluetooth._indicator);
        if (qs?._powerProfiles && !this._powerIndicator)
            this._patchPowerProfiles(qs._powerProfiles);
        if (!qs?._volumeOutput?.get_parent())
            return false;
        this._patchVolume(qs._volumeOutput);
        return true;
    }

    _patchVolume(volume) {
        this._volumeOutput = volume;
        const {_output: output, _indicator: indicator} = volume;
        this._watchActors(volume, output, indicator);
        this._releaseOutputIcons = acquireOutputIcons(output);
        const sync = () => this._syncVolumeIcon();
        output.connectObject('stream-updated', sync, GObject.ConnectFlags.AFTER, this);
        sync();
    }

    _refreshVolumeIndicator() {
        const {_output: output, _indicator: indicator} = this._volumeOutput ?? {};
        if (!this._alive(output) || !this._alive(indicator))
            return;
        const icon = output.getIcon();
        if (icon)
            indicator.icon_name = icon;
        indicator.visible = icon !== null;
    }

    _syncVolumeIcon() {
        const {_output: output, _indicator: indicator} = this._volumeOutput ?? {};
        if (!this._alive(output) || !this._alive(indicator))
            return;
        const hide = this._settings.get_boolean('status-icons-hide-volume');
        const headphone = hide ? outputHeadphoneKind(output) : null;
        if (headphone) {
            indicator.icon_name = headphone;
            indicator.visible = true;
        }
        this._hideVolume = hide && !headphone;
        if (this._volumeLater || this._hideVolume === !!this._hidden)
            return;
        this._volumeLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._volumeLater = 0;
            this._syncVolumePosition();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncVolumePosition() {
        if (!this._hideVolume) {
            this._restore();
            return;
        }
        const actor = this._volumeOutput;
        const parent = this._indicators;
        if (this._hidden || !this._alive(actor) || !this._alive(parent) || actor.get_parent() !== parent)
            return;
        const children = parent.get_children();
        const index = children.indexOf(actor);
        this._hidden = {actor, parent, index, following: children.slice(index + 1)};
        this._watchActors(...this._hidden.following);
        parent.remove_child(actor);
    }

    _startGaps() {
        this._gapActors = new Map();
        this._gapOwner = {};
        const cache = this._gapInk = new Map();
        this._gapTheme = St.IconTheme.new();
        this._gapTheme.add_resource_path('/org/gnome/shell/icons');
        this._gapContext = St.ThemeContext.get_for_stage(global.stage);
        this._startArrivals();
        // Follow the Shell's theme invalidation. Icon lookup and rendering use our own path.
        St.TextureCache.get_default().connectObject('icon-theme-changed', () => {
            this._gapInk.clear();
            this._gapTheme.rescan_if_needed();
            this._queueGaps();
        }, this._gapOwner);
        loadStatusIconRenderer().then(Rsvg => {
            if (this._gapInk === cache) {
                this._rsvg = Rsvg;
                this._queueGaps();
            }
        });
        this._queueGaps();
    }

    _queueGaps() {
        if (!this._gapActors || this._gapLater)
            return;
        this._gapLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._gapLater = 0;
            this._syncGaps();
            return GLib.SOURCE_REMOVE;
        });
    }

    _gapTree(actor, seen, shown, parent = null, siblings = [], index = -1) {
        seen.add(actor);
        const icon = actor instanceof St.Icon;
        const isLabel = actor instanceof St.Label;
        let state = this._gapActors.get(actor);
        if (!state) {
            state = {};
            const actors = this._gapActors;
            const queue = () => this._queueGaps();
            const added = () => {
                if (!this._arrivalsReady || Main.layoutManager._startingUp || !this._canAnimateArrivals())
                    this._settleArrivals = true;
                queue();
            };
            const removed = child => {
                if (this._arrivals.size)
                    this._arrivalInterruptions.add(child);
                queue();
            };
            const signals = [
                'notify::visible', () => actor.visible ? added() : removed(actor),
                'notify::mapped', () => {
                    if (!actor.is_in_clone_paint())
                        queue();
                },
                'destroy', () => {
                    this._deadActors.add(actor);
                    actors.delete(actor);
                    queue();
                },
            ];
            if (actor instanceof St.Widget) {
                signals.push('style-changed', () => {
                    if (this._gapLater)
                        return;
                    const inputs = this._gapStyle(actor);
                    if (!inputs || !state.inputs || inputs.some((value, i) => value !== state.inputs[i]))
                        queue();
                }, 'notify::style', queue);
            }
            if (icon) {
                signals.push('notify::gicon', queue, 'notify::fallback-gicon', queue, 'notify::icon-size', queue,
                    'resource-scale-changed', queue);
            } else if (isLabel) {
                // A leave closes from the width of the last sync (battery 90% -> 100%).
                signals.push('notify::text', queue);
            } else if (!isLabel) {
                signals.push('child-added', added, 'child-removed', (_parent, child) => removed(child),
                    'notify::text-direction', () => this._queueArrivalSettlement());
                if (actor instanceof St.BoxLayout)
                    signals.push('notify::layout-manager', queue, 'notify::orientation', queue);
            }
            actor.connectObject(...signals, this._gapOwner);
            this._gapActors.set(actor, state);
        }
        if (actor instanceof St.Widget)
            state.inputs = this._gapStyle(actor);

        const node = {actor, visible: actor.visible, isLabel};
        if (node.visible && (!parent || shown.has(parent)))
            shown.set(actor, {parent, following: siblings.slice(index + 1)});
        if (!icon && !isLabel) {
            const {_andromedaStatusIcon: statusIcon} = actor;
            const children = statusIcon
                ? actor.get_children().filter(child => child === statusIcon) : actor.get_children();
            if (statusIcon || children.length || actor instanceof St.BoxLayout || !(actor instanceof St.Widget)) {
                node.isPowerGroup = actor.has_style_class_name?.('power-status');
                node.children = children.map((child, i) => this._gapTree(child, seen, shown, actor, children, i));
                if (actor.get_text_direction() === Clutter.TextDirection.RTL)
                    node.children.reverse();
            }
        }
        return node;
    }

    _gapStyle(actor) {
        if (!actor.get_stage())
            return null;
        // Arrivals save preferred widths at unconstrained height. Keep only values
        // since St disposes the old theme nodes when the theme changes.
        const node = actor.get_theme_node();
        const {LEFT, RIGHT} = St.Side;
        const inputs = [node.get_width(), node.get_min_width(), node.get_max_width(),
            node.get_horizontal_padding(), node.get_border_width(LEFT), node.get_border_width(RIGHT),
            node.get_margin(LEFT), node.get_margin(RIGHT)];
        if (actor instanceof St.Icon) {
            inputs.push(actor.icon_size > 0 ? actor.icon_size : Math.round(node.get_length('icon-size')),
                node.get_icon_style());
        } else if (actor instanceof St.Label) {
            inputs.push(node.get_font().to_string(), node.get_letter_spacing(), node.get_font_features());
        } else {
            inputs.push(actor.has_style_class_name('power-status'));
            if (actor instanceof St.BoxLayout)
                inputs.push(node.get_length('spacing'));
            if (actor instanceof St.DrawingArea) {
                const [found, height] = node.lookup_length('-andromeda-battery-height', false);
                inputs.push(found ? Math.round(height) : null);
            }
        }
        return inputs;
    }

    _measureGapLeaf(actor) {
        // Measure the gap from the 6 px disc inside the 8 px icon, even with a ring.
        if (actor instanceof St.Icon && actor.has_style_class_name('andromeda-update-dot'))
            return {size: actor.icon_size, left: 1 / 8, right: 1 / 8};
        if (!(actor instanceof St.Icon) || !this._rsvg || !actor.get_stage())
            return {size: 0, ...NO_ICON_INK_INSETS};
        const node = actor.get_theme_node();
        const scale = this._gapContext.scale_factor;
        // St rounds the theme size in stage pixels before converting to logical pixels.
        const themedSize = Math.round(node.get_length('icon-size'));
        const size = actor.icon_size > 0 ? actor.icon_size : Math.trunc(themedSize / scale) || 48;
        const renderScale = Math.ceil(scale * actor.get_resource_scale());
        const style = node.get_icon_style();
        let flags = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL
            ? St.IconLookupFlags.DIR_RTL : St.IconLookupFlags.DIR_LTR;
        if (style === St.IconStyle.SYMBOLIC)
            flags |= St.IconLookupFlags.FORCE_SYMBOLIC;
        else if (style === St.IconStyle.REGULAR)
            flags |= St.IconLookupFlags.FORCE_REGULAR;

        let file = null;
        for (const gicon of [actor.gicon, actor.fallback_gicon]) {
            if (gicon instanceof St.ImageContent || gicon instanceof Gio.EmblemedIcon)
                break;
            const info = gicon && this._gapTheme.lookup_by_gicon_for_scale(gicon, size, renderScale, flags);
            if (!info)
                continue;
            const name = info.get_filename();
            if (gicon instanceof Gio.FileIcon)
                file = gicon.get_file();
            else if (name?.startsWith('/org/gnome/shell/icons/') || name?.startsWith('/org/gtk/libgtk/icons/'))
                file = Gio.File.new_for_uri(`resource://${name}`);
            else if (name)
                file = Gio.File.new_for_path(name);
            break;
        }
        return {size, ...measureStatusSvg(this._rsvg, file, size, this._gapInk)};
    }

    _syncGaps() {
        const seen = new Set();
        const shown = new Map();
        const leaves = [];
        const gaps = new Map();
        if (this._alive(this._indicators)) {
            let previous = null;
            for (const leaf of visibleStatusLeaves(this._gapTree(this._indicators, seen, shown))) {
                const current = {...leaf, ...this._measureGapLeaf(leaf.actor)};
                gaps.set(leaf.actor, statusBoxGap(previous, current));
                leaves.push(current);
                previous = current;
            }
        }

        for (const [actor, state] of this._gapActors) {
            if (gaps.has(actor)) {
                const current = actor.get_style();
                if (current !== state.applied)
                    state.original = this._originalGapStyle(current, state);
                const original = state.original ?? '';
                // Ignore CSS comments when checking for a final semicolon.
                const base = original.replace(/\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/gu,
                    token => token[0] === '/' ? '' : token).trimEnd();
                const separator = base && !base.endsWith(';') ? ';' : '';
                state.declaration = `margin-left: ${gaps.get(actor)}px !important;`;
                state.applied = original ? `${original}${separator} ${state.declaration}` : state.declaration;
                if (current !== state.applied)
                    actor.set_style(state.applied);
            } else {
                this._restoreGapStyle(actor, state);
            }
            if (!seen.has(actor) && this._gapActors.delete(actor))
                actor.disconnectObject(this._gapOwner);
        }
        if (this._arrivalSources)
            this._syncArrivals(leaves, shown, seen);
    }

    _originalGapStyle(current, {applied, original, declaration}) {
        if (current === applied)
            return original;
        if (!declaration || !current || current === original)
            return current;
        // Prefer the known insertion point if another extension appended to our style.
        const index = current.startsWith(applied) ? applied.length - declaration.length : current.lastIndexOf(declaration);
        if (index < 0)
            return current;
        const start = current[index - 1] === ' ' ? index - 1 : index;
        return current.slice(0, start) + current.slice(index + declaration.length);
    }

    _restoreGapStyle(actor, state) {
        if (state.applied === undefined)
            return;
        const current = actor.get_style();
        const original = this._originalGapStyle(current, state);
        state.applied = undefined;
        state.declaration = undefined;
        if (current !== original)
            actor.set_style(original);
    }

    _startArrivals() {
        const {layoutManager, panel, sessionMode} = Main;
        const row = this._indicators;
        const qs = panel.statusArea.quickSettings;
        const settings = St.Settings.get();
        const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        const sources = this._arrivalSources = [row, qs, panel, layoutManager.panelBox, layoutManager,
            sessionMode, settings, this._gapContext, desktop, global.display];
        this._arrivalLayouts = new Map();
        this._arrivals = new Map();
        this._leaves = new Map();
        this._arrivalInterruptions = new Set();
        this._arrivalBatch = 0;
        this._statusArrivalOrder = new Map();
        this._arrivalsReady = false;
        this._settleArrivals = false;
        const settle = () => this._queueArrivalSettlement();
        const checkMotion = () => {
            if ((this._gapLater || this._arrivals.size || this._leaves.size) && !this._canAnimateArrivals())
                settle();
        };
        row.connectObject('notify::mapped', checkMotion, 'notify::translation-x', checkMotion,
            'notify::opacity', checkMotion, this);
        const watchMenu = () => this._anchorArrivalMenu(qs);
        qs.connectObject('menu-set', watchMenu, this);
        watchMenu();
        panel.connectObject('notify::mapped', checkMotion, 'notify::translation-y', checkMotion,
            'notify::opacity', checkMotion, 'notify::text-direction', settle, this);
        layoutManager.panelBox.connectObject('notify::mapped', checkMotion, this);
        layoutManager.connectObject('monitors-changed', settle, 'startup-complete', settle, this);
        global.display.connectObject('in-fullscreen-changed', () => {
            if (this._leaves.size)
                this._queueGaps();
        }, this);
        sessionMode.connectObject('updated', settle, this);
        settings.connectObject('notify::enable-animations', checkMotion, 'notify::reduced-motion', checkMotion,
            'notify::slow-down-factor', checkMotion, this);
        this._gapContext.connectObject('notify::scale-factor', settle, this);
        desktop.connectObject('changed::text-scaling-factor', settle, this);
        if (isUserSession(sessionMode))
            this._installArrivalLayout(row);
        const ready = () => {
            if (this._arrivalSources === sources)
                this._arrivalsReady = true;
        };
        this._extension.featureReady().then(ready, ready);
    }

    _canAnimateArrivals() {
        const row = this._indicators;
        return isUserSession(Main.sessionMode) && this._alive(row) && row.mapped &&
            row.translation_x === 0 && row.opacity === 255 &&
            canAnimateChip() && St.Settings.get().slow_down_factor > 0;
    }

    _anchorArrivalMenu(qs) {
        this._releaseArrivalMenu?.();
        this._releaseArrivalMenu = null;
        const menu = qs.menu;
        const pointer = menu?._boxPointer;
        if (!pointer)
            return;

        const original = Object.hasOwn(pointer, '_reposition') ? pointer._reposition : null;
        const prototype = Object.getPrototypeOf(pointer);
        const owner = {};
        let active = true;
        let edgeOffset;
        let previousDirection;
        menu.connectObject('open-state-changed', (_menu, open) => {
            if (open)
                edgeOffset = undefined;
        }, owner);
        const reposition = function (box, ...args) {
            const place = original ?? prototype._reposition;
            if (!active || this._sourceActor !== qs || !isUserSession(Main.sessionMode) || !qs.has_allocation())
                return place.call(this, box, ...args);

            const direction = qs.get_text_direction();
            const edge = direction === Clutter.TextDirection.RTL ? 0 : 1;
            const width = qs.get_theme_node().get_content_box(qs.allocation).get_width();
            if (width <= 0)
                return place.call(this, box, ...args);

            // Keep the initial arrow target relative to the pill's fixed screen edge.
            // BoxPointer still places and sizes the menu normally for that target.
            const alignment = this._sourceAlignment;
            if (edgeOffset === undefined || previousDirection !== direction) {
                edgeOffset = (alignment - edge) * width;
                previousDirection = direction;
            }
            // Bias toward the same floored pixel if the ratio rounds differently at a new width.
            this._sourceAlignment = edge + (edgeOffset + 1e-7) / width;
            try {
                return place.call(this, box, ...args);
            } finally {
                this._sourceAlignment = alignment;
            }
        };
        // stock: ui/boxpointer.js BoxPointer
        pointer._reposition = reposition;
        this._releaseArrivalMenu = () => {
            active = false;
            menu.disconnectObject(owner);
            if (pointer._reposition === reposition) {
                if (original)
                    pointer._reposition = original;
                else
                    delete pointer._reposition;
            }
        };
    }

    _queueArrivalSettlement() {
        this._settleArrivals = true;
        this._queueGaps();
    }

    _arrivalLayoutFor(container) {
        if (!this._alive(container) || !(container instanceof St.BoxLayout))
            return null;
        const layout = container.layout_manager;
        const existing = this._arrivalLayouts.get(container);
        if (!canReserveArrivalSpace(layout, Clutter.Orientation.HORIZONTAL))
            return null;
        return (existing ? layout === existing.layout : layout.constructor === Clutter.BoxLayout) ? layout : null;
    }

    _installArrivalLayout(container) {
        const original = this._arrivalLayoutFor(container);
        if (!original)
            return null;
        if (this._arrivalLayouts.has(container))
            return original;
        const layout = new StatusArrivalLayout(original);
        this._arrivalLayouts.set(container, {original, layout});
        layout.connectObject('notify::homogeneous', () => this._queueGaps(), this);
        container.layout_manager = layout;
        return layout;
    }

    _restoreArrivalLayout(container, {original, layout}) {
        layout.setArrivalSlots(new Map());
        layout.disconnectObject(this);
        if (this._alive(container) && container.layout_manager === layout) {
            original.spacing = layout.spacing;
            original.orientation = layout.orientation;
            original.homogeneous = layout.homogeneous;
            container.layout_manager = original;
        }
        this._arrivalLayouts.delete(container);
    }

    get _iconMotion() {
        return this._extension?._features?.get('qs-icon-motion');
    }

    replaceIconMotionUnit(icon, oldUnit, newUnit) {
        const previous = this._previousStatusNodes;
        const node = previous?.get(oldUnit);
        if (!node)
            return;
        const arrival = this._arrivals.get(oldUnit);
        if (arrival)
            this._finishStatusArrival(arrival);
        const leave = this._leaves.get(oldUnit);
        if (leave)
            this._finishStatusLeave(leave);
        // Reparenting the glyph is a change of host, not a new visible unit.
        const updated = new Map();
        for (const [actor, entry] of previous) {
            if (actor === oldUnit) {
                updated.set(newUnit, entry);
                if (newUnit !== icon)
                    updated.set(icon, {parent: newUnit, following: [], width: node.width});
            } else if (actor !== icon) {
                updated.set(actor, entry);
            }
            entry.following = entry.following.map(sibling => sibling === oldUnit ? newUnit : sibling);
        }
        this._previousStatusNodes = updated;
        this._arrivalInterruptions.delete(oldUnit);
        this._arrivalInterruptions.delete(icon);
        this._queueGaps();
    }

    cancelIconMotionClaims() {
        if (!this._arrivalSources)
            return;
        for (const arrival of this._arrivals.values()) {
            if (arrival.fadeIcon)
                this._finishStatusArrival(arrival);
        }
        for (const leave of this._leaves.values()) {
            if (leave.motion)
                this._finishStatusLeave(leave);
        }
        this._updateStatusArrivals();
    }

    _syncArrivals(leaves, shown, seen) {
        const row = this._indicators;
        const previous = this._previousStatusNodes;
        const rtl = this._alive(row) && row.get_text_direction() === Clutter.TextDirection.RTL;
        const order = rtl ? [...leaves].reverse() : leaves;
        this._statusArrivalOrder = new Map(order.map(({actor}, index) => [actor, 2 * index + 1]));
        const animate = !this._settleArrivals && this._arrivalsReady &&
            !Main.layoutManager._startingUp && this._canAnimateArrivals();
        const animateLeaves = animate && !Main.layoutManager.primaryMonitor?.inFullscreen;
        const batch = animate && previous ? ++this._arrivalBatch : null;
        this._settleArrivals = false;
        // Capture the departing leaves before an interrupted arrival restores their opacity.
        if (animateLeaves && previous)
            this._collectStatusLeaves(this._previousStatusLeaves, shown, previous, rtl, batch);
        for (const leave of this._leaves.values()) {
            const {container} = leave;
            if (!animateLeaves || (container !== row && !shown.has(container)) || !this._canLayoutArrival(container))
                this._finishStatusLeave(leave);
            else if (!shown.has(leave.unit) && leave.motion && !leave.timeline && !leave.motion.holding)
                this._closeStatusLeave(leave);
        }
        if (!animate)
            this._iconMotion?.settleStatusIconMotions();
        for (const arrival of [...this._arrivals.values()]) {
            const {unit, container, actors} = arrival;
            if (!animate || !this._alive(unit) || shown.get(unit)?.parent !== container ||
                !this._canLayoutArrival(container) ||
                actors.some(actor => !shown.has(actor) || (actor !== unit && !unit.contains(actor)))) {
                this._finishStatusArrival(arrival);
                continue;
            }
            if ([...this._arrivalInterruptions].some(actor => actor === unit || actors.includes(actor) ||
                this._alive(actor) && actor.contains(unit)))
                this._restartStatusArrival(arrival);
        }
        this._arrivalInterruptions.clear();
        for (const [container, layouts] of this._arrivalLayouts) {
            if (!seen.has(container))
                this._restoreArrivalLayout(container, layouts);
        }
        if (this._alive(row) && isUserSession(Main.sessionMode))
            this._installArrivalLayout(row);
        if (animate && previous)
            this._collectStatusArrivals(leaves, shown, previous, batch);
        for (const leave of this._leaves.values()) {
            if (shown.has(leave.unit))
                this._finishStatusLeave(leave);
        }
        this._updateStatusArrivals();
        for (const [actor, record] of shown)
            record.width = actor.get_preferred_width(-1)[1] + (this._arrivalLayoutFor(actor)?._arrivalDeficit ?? 0);
        this._previousStatusNodes = shown;
        this._previousStatusLeaves = leaves;
    }

    _canLayoutArrival(container) {
        for (let actor = container; actor; actor = actor.get_parent()) {
            if (!this._arrivalLayoutFor(actor))
                return false;
            if (actor === this._indicators)
                return true;
        }
        return false;
    }

    _collectStatusArrivals(leaves, shown, previous, batchId) {
        const row = this._indicators;
        const statusLeaves = leaves.filter(({actor}) => actor instanceof St.Icon || actor instanceof St.Label);
        const batch = new Map();
        const byLeaf = new Map();
        for (const [unit, {parent: container}] of shown) {
            if (previous.has(unit) || (container !== row && !previous.has(container)) ||
                this._arrivals.has(unit) || !this._canLayoutArrival(container))
                continue;
            const actors = statusLeaves.filter(({actor}) => actor === unit || unit.contains(actor))
                .map(({actor}) => actor);
            if (!actors.length)
                continue;
            const candidate = {container, actors, gapSize: 0};
            batch.set(unit, candidate);
            for (const actor of actors)
                byLeaf.set(actor, candidate);
        }

        if (!batch.size)
            return;
        const scale = this._gapContext.scale_factor;
        for (const change of arrivalGapChanges(leaves, byLeaf))
            byLeaf.get(change.before.actor).gapSize += arrivalGapSize(change, scale);

        for (const [unit, {container, actors, gapSize}] of batch) {
            const layout = this._installArrivalLayout(container);
            const opacity = unit.opacity;
            // There is one fewer gap than children, even when every child arrives.
            const children = container.get_children().filter(child => child.visible);
            const hasSurvivor = children.some(child => !batch.has(child));
            const spacing = hasSurvivor || children[0] !== unit ? layout.spacing : 0;
            const leave = this._leaves.get(unit);
            const surplus = leave ? statusArrivalDeficit(leave.elapsed, leave.size) : 0;
            const fadeIcon = actors.length === 1 ? this._iconMotion?.claimStatusIconArrival(actors[0]) : null;
            if (leave)
                this._finishStatusLeave(leave);
            const size = Math.max(0, arrivalSlotSize(unit.get_preferred_width(-1)[1], spacing, gapSize) - surplus);
            const arrival = {unit, container, actors, batch: batchId, opacity, appliedOpacity: opacity, elapsed: 0, size, fadeIcon};
            this._arrivals.set(unit, arrival);
            this._startStatusArrival(arrival);
        }
    }

    _restartStatusArrival(arrival) {
        // Both visibility changes happened before paint. Keep the displayed
        // room while restarting the fade and opening the remaining space.
        const {unit, actors, elapsed, size} = arrival;
        const {deficit} = statusArrivalFrame(elapsed, size, arrival.opacity);
        this._finishStatusArrival(arrival);
        const opacity = unit.opacity;
        const fadeIcon = actors.length === 1 ? this._iconMotion?.claimStatusIconArrival(actors[0]) : null;
        const restarted = {...arrival, opacity, appliedOpacity: opacity, elapsed: 0, size: deficit, fadeIcon};
        this._arrivals.set(unit, restarted);
        this._startStatusArrival(restarted);
    }

    _startStatusArrival(arrival) {
        this._startStatusMotion(arrival, STATUS_ARRIVAL_DURATION, () => this._finishStatusArrival(arrival));
    }

    _startStatusMotion(record, duration, finish) {
        record.timeline = motionTimeline(this._indicators, {
            duration, from: 0, to: duration,
            update: elapsed => {
                record.elapsed = elapsed;
                if (!this._settleArrivals)
                    this._updateStatusArrivals();
            },
            complete: () => {
                finish();
                if (!this._settleArrivals)
                    this._updateStatusArrivals();
            },
        }, record);
        // Mutter advances timelines before BEFORE_REDRAW laters, and the first tick has zero delta.
        record.timeline.start();
    }

    _finishStatusArrival(arrival) {
        const {unit, timeline, opacity, appliedOpacity} = arrival;
        this._arrivals.delete(unit);
        stopMotionTimeline(timeline, arrival);
        if (arrival.fadeIcon)
            arrival.fadeIcon(STATUS_ARRIVAL_DURATION);
        else if (this._alive(unit) && unit.opacity === appliedOpacity)
            unit.opacity = opacity;
    }

    _collectStatusLeaves(leaves, shown, previous, rtl, batch) {
        const row = this._indicators;
        const candidates = new Map();
        for (const [unit, {parent: container, following, width}] of previous) {
            if (!shown.has(unit) && (container === row || shown.has(container)) &&
                this._canLayoutArrival(container))
                candidates.set(unit, {unit, container, following, width, actors: [], gapSize: 0});
        }
        if (!candidates.size)
            return;

        // Use the previous tree for ownership, including units that have been destroyed.
        const order = rtl ? [...leaves].reverse() : leaves;
        const byLeaf = new Map();
        for (const [index, {actor}] of order.entries()) {
            if (!(actor instanceof St.Icon || actor instanceof St.Label))
                continue;
            for (let node = actor; node; node = previous.get(node)?.parent) {
                const candidate = candidates.get(node);
                if (candidate) {
                    candidate.actors.push(actor);
                    candidate.last = index;
                    byLeaf.set(actor, candidate);
                    break;
                }
            }
        }
        const scale = this._gapContext.scale_factor;
        for (const change of arrivalGapChanges(leaves, byLeaf))
            byLeaf.get(change.before.actor).gapSize += arrivalGapSize(change, scale);

        for (const {unit, container, following, width, actors, gapSize, last} of candidates.values()) {
            if (!actors.length)
                continue;
            const layout = this._installArrivalLayout(container);
            const siblings = [...previous].filter(([, node]) => node.parent === container).map(([child]) => child);
            const hasSurvivor = siblings.some(child => shown.get(child)?.parent === container);
            const spacing = hasSurvivor || siblings[0] !== unit ? layout.spacing : 0;
            const ownDeficit = this._arrivalLayouts.get(unit)?.layout._arrivalDeficit ?? 0;
            const arrival = this._arrivals.get(unit);
            const deficit = arrival ? statusArrivalDeficit(arrival.elapsed, arrival.size) : 0;
            const size = Math.max(0, arrivalSlotSize(width, spacing, gapSize) - ownDeficit - deficit);
            const edgeLeaves = order.slice(last + 1).map(({actor}) => actor);
            const leave = {unit, container, following, edgeLeaves, batch, size, elapsed: 0, copies: new Map()};
            for (const actor of actors) {
                if (!shown.has(actor))
                    this._copyStatusLeaf(actor, leave, previous, actors.length === 1);
            }
            if (arrival)
                this._finishStatusArrival(arrival);
            if (size || leave.copies.size)
                this._startStatusLeave(leave);
        }
    }

    _copyStatusLeaf(source, leave, previous, claimable) {
        if (!this._alive(source) || !source.get_stage())
            return;
        const paintOpacity = source.get_paint_opacity();
        const {allocation} = source;
        const width = Math.round(allocation.get_width());
        const height = Math.round(allocation.get_height());
        if (!paintOpacity || width <= 0 || height <= 0)
            return;

        const {uiGroup, panelBox} = Main.layoutManager;
        let x = 0, y = 0;
        for (let actor = source; actor !== uiGroup;) {
            if (!this._alive(actor))
                return;
            const parent = actor.get_parent();
            if (actor !== this._indicators && previous.has(actor) && previous.get(actor).parent !== parent)
                return;
            x += actor.allocation.x1 + actor.translation_x;
            y += actor.allocation.y1 + actor.translation_y;
            actor = parent;
        }
        let opacity = Math.ceil(paintOpacity * 255 / uiGroup.get_paint_opacity());
        x = Math.round(x);
        y = Math.round(y);
        if (claimable) {
            leave.motion = this._iconMotion?.claimStatusIconLeave(source, {x, y, width, height, opacity},
                () => this._queueGaps());
            if (leave.motion)
                opacity = leave.motion.area.opacity;
        }
        const copy = leave.motion?.area ?? new PanelLeaveCopy({source, opacity, reactive: false, accessible_role: Atk.Role.REDUNDANT_OBJECT,
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY,
            x, y, width, height});
        copy.add_accessible_state(Atk.StateType.HORIZONTAL);
        copy.remove_accessible_state(Atk.StateType.FOCUSABLE);
        copy.connectObject('destroy', () => leave.copies.delete(copy), leave);
        leave.copies.set(copy, opacity);
        if (!leave.motion) {
            source.connectObject('destroy', () => copy.destroy(), copy);
            uiGroup.insert_child_above(copy, panelBox);
        }
    }

    _startStatusLeave(leave) {
        this._leaves.set(leave.unit, leave);
        if (!leave.motion?.holding)
            this._closeStatusLeave(leave);
    }

    _closeStatusLeave(leave) {
        this._startStatusMotion(leave, STATUS_SLOT_DURATION, () => this._finishStatusLeave(leave));
    }

    _finishStatusLeave(leave) {
        this._leaves.delete(leave.unit);
        stopMotionTimeline(leave.timeline, leave);
        for (const copy of leave.copies.keys())
            copy.destroy();
    }

    _updateStatusArrivals() {
        const order = this._statusArrivalOrder;
        const slots = new Map();
        const spaces = [];
        const positions = new Map();
        const setSlot = (container, child, key, value) => {
            if (!value)
                return;
            if (!slots.has(container))
                slots.set(container, new Map());
            const children = slots.get(container);
            if (!children.has(child))
                children.set(child, {slot: 0, anchor: 0});
            children.get(child)[key] += value;
        };
        for (const {container, following, edgeLeaves, elapsed, size, batch, copies, motion} of this._leaves.values()) {
            if (!this._alive(container))
                continue;
            const surplus = heldIconLeaveFrame(elapsed, size, 255, motion?.holding).surplus;
            const children = container.get_children();
            const slot = following.find(child => this._alive(child) && children.includes(child) && child.visible);
            const edgeLeaf = edgeLeaves.find(actor => order.has(actor));
            const index = edgeLeaf ? order.get(edgeLeaf) - 1 : 2 * order.size + 2;
            spaces.push({index, batch, deficit: -surplus});
            setSlot(container, slot ?? container, 'slot', -surplus);
            for (const [copy, opacity] of copies) {
                copy.opacity = heldIconLeaveFrame(elapsed, size, opacity, motion?.holding).opacity;
                if (elapsed >= STATUS_LEAVE_FADE_DURATION)
                    copy.destroy();
            }
        }
        for (const arrival of this._arrivals.values()) {
            const {unit, container, size, elapsed, appliedOpacity, batch} = arrival;
            if (!this._alive(unit) || arrival.actors.some(actor => !order.has(actor)))
                continue;
            let first = order.get(unit);
            let last = first;
            if (first === undefined) {
                for (const [actor, index] of order) {
                    if (this._alive(actor) && unit.contains(actor)) {
                        first ??= index;
                        last = index;
                    }
                }
            }
            if (first === undefined)
                continue;
            const {deficit, opacity} = statusArrivalFrame(elapsed, size, arrival.opacity);
            positions.set(arrival, last);
            // The unit's deficit moves the units on its clock side, outside its own leaves.
            spaces.push({index: first - 1, batch, deficit});
            setSlot(container, unit, 'slot', deficit);
            if (arrival.fadeIcon) {
                arrival.fadeIcon(elapsed);
            } else if (unit.opacity === appliedOpacity) {
                arrival.appliedOpacity = opacity;
                unit.opacity = opacity;
            }
        }
        for (const [arrival, index] of positions) {
            const {container, unit, batch} = arrival;
            let anchor = arrivalAnchor(index, batch, spaces);
            for (let parent = container; this._alive(parent) && parent !== this._indicators; parent = parent.get_parent()) {
                const ancestor = this._arrivals.get(parent);
                if (positions.has(ancestor)) {
                    anchor -= arrivalAnchor(positions.get(ancestor), ancestor.batch, spaces);
                    break;
                }
            }
            setSlot(container, unit, 'anchor', anchor);
        }
        const empty = new Map();
        for (const [container, {layout}] of this._arrivalLayouts) {
            const children = this._arrivalLayoutFor(container) ? slots.get(container) : null;
            layout.setArrivalSlots(children ?? empty);
        }
    }

    _stopArrivals() {
        if (!this._arrivalSources)
            return;
        for (const source of this._arrivalSources) {
            if (this._alive(source))
                source.disconnectObject(this);
        }
        this._releaseArrivalMenu?.();
        this._releaseArrivalMenu = null;
        this._arrivalSources = null;
        this._iconMotion?.settleStatusIconMotions();
        this._previousStatusNodes = null;
        this._previousStatusLeaves = null;
        this._arrivalInterruptions.clear();
        this._statusArrivalOrder.clear();
        for (const arrival of this._arrivals.values())
            this._finishStatusArrival(arrival);
        for (const leave of this._leaves.values())
            this._finishStatusLeave(leave);
        this._updateStatusArrivals();
        for (const [container, layouts] of this._arrivalLayouts)
            this._restoreArrivalLayout(container, layouts);
    }

    _stopGaps() {
        const actors = this._gapActors;
        if (!actors)
            return;
        this._gapActors = null;
        this._stopArrivals();
        if (this._gapLater)
            global.compositor.get_laters().remove(this._gapLater);
        this._gapLater = 0;
        St.TextureCache.get_default().disconnectObject(this._gapOwner);
        for (const [actor, state] of actors) {
            this._restoreGapStyle(actor, state);
            if (actors.delete(actor))
                actor.disconnectObject(this._gapOwner);
        }
        this._gapContext = null;
        this._gapOwner = null;
        this._gapTheme = null;
        this._gapInk = null;
        this._rsvg = null;
    }

    // GNOME hides the network icon while nothing is connected; show a "no network" icon instead.
    _patchNetwork(network) {
        this._network = network;
        this._watchActors(network, network._wirelessToggle, network._primaryIndicator);
        const feature = this;
        // stock: ui/status/network.js Indicator
        network._updateIcon = function () {
            Object.getPrototypeOf(this)._updateIcon.call(this);
            feature._syncNetwork();
        };
        network._wirelessToggle.connectObject('notify::visible', () => this._syncNetwork(), this);
        this._syncNetwork();
    }

    _moveNetwork(qs) {
        const row = this._indicators;
        if (!row || this._network.get_parent() !== row || qs._unsafeMode.get_parent() !== row)
            return;
        this._networkStockNext = qs._darkMode;
        this._watchActors(this._networkStockNext);
        row.set_child_below_sibling(this._network, qs._unsafeMode);
        const bluetooth = qs._bluetooth;
        if (bluetooth && bluetooth.get_parent() === row) {
            this._bluetooth = bluetooth;
            this._bluetoothStockNext = qs._rfkill;
            this._watchActors(bluetooth, this._bluetoothStockNext);
            row.set_child_below_sibling(bluetooth, this._network);
        }
        notifyStatusOrderChanged(this._indicators);
        this._queueGaps();
    }

    _syncNetwork() {
        const network = this._network;
        if (!this._alive(network) || !this._alive(network._wirelessToggle) || !this._alive(network._primaryIndicator))
            return;
        const client = network._client;
        if (!client)
            return;
        if (!this._client) {
            this._client = client;
            client.connectObject('notify::wireless-enabled', () => this._syncNetwork(), this);
        }
        const indicator = network._primaryIndicator;
        const name = this._iconMotion?.stockStatusIconName(indicator) ?? indicator.icon_name;
        if (network._primaryIndicatorBinding.source || indicator.visible && this._offlineIcon !== name)
            return;
        if (!network._wirelessToggle.visible)
            this._offlineIcon = 'network-offline-symbolic';
        else if (!client.wireless_enabled)
            this._offlineIcon = 'network-wireless-disabled-symbolic';
        else
            this._offlineIcon = 'network-wireless-offline-symbolic';
        indicator.icon_name = this._offlineIcon;
        indicator.visible = true;
    }

    _patchBluetooth(indicator) {
        this._bluetoothIndicator = indicator;
        this._watchActors(indicator);
        this._bluetoothIcon = new Gio.FileIcon({file: Gio.File.new_for_path(
            `${this._extension.path}/icons/andromeda-bluetooth-connected-symbolic.svg`)});
        if (indicator.icon_name === 'bluetooth-active-symbolic')
            indicator.gicon = this._bluetoothIcon;
    }

    bluetoothIndicatorIcon(icon) {
        return icon === this._bluetoothIndicator ? this._bluetoothIcon : null;
    }

    _unpatchBluetooth() {
        const indicator = this._bluetoothIndicator;
        if (this._alive(indicator) && indicator.gicon?.equal(this._bluetoothIcon))
            indicator.icon_name = 'bluetooth-active-symbolic';
        this._bluetoothIndicator = null;
        this._bluetoothIcon = null;
    }

    _watchCompanion() {
        if (!isUserSession(this._companionSession)) {
            this._unwatchCompanion();
            this._syncPowerProfiles();
            return;
        }
        if (this._companionBox)
            return;
        this._companionBox = Main.panel._rightBox;
        const changed = (_box, child) => {
            if (child === Main.panel.statusArea[AXB35_POWER_UUID]?.container || child === this._companion?.container)
                this._queueCompanionSync();
        };
        this._companionBox.connectObject('child-added', changed, 'child-removed', changed, this);
        this._queueCompanionSync();
    }

    _queueCompanionSync() {
        if (this._companionLater)
            return;
        // Leave the panel's child signal before moving its container.
        this._companionLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._companionLater = 0;
            this._syncCompanion();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncCompanion() {
        const button = Main.panel.statusArea[AXB35_POWER_UUID];
        const companion = button?.container.get_parent() === this._companionBox ? button : null;
        if (companion !== this._companion) {
            this._clearCompanion();
            if (companion) {
                this._companion = companion;
                const {container} = companion;
                this._companionNext = container.get_next_sibling();
                placeInStatusArea(companion, 'axb35-power');
                this._releaseCompanionCircle = addCompactButton(companion, Main.panel,
                    St.ThemeContext.get_for_stage(global.stage));
                const menuBox = companion.menu?.box;
                // The first reveal reads the menu radius before calling PopupMenu.open().
                if (menuBox?.has_style_class_name('axb35-power-menu'))
                    this._extension._unifiedMenus?.watch(companion.menu);
                if (menuBox && !menuBox.get_effect('andromeda-soft-shadow')) {
                    addSoftShadow(menuBox, {radius: 24});
                    this._companionShadow = {box: menuBox, effect: menuBox.get_effect('andromeda-soft-shadow')};
                    // PanelMenu.Button destroys its menu before our button destroy handler runs.
                    menuBox.connectObject('destroy', () => { this._companionShadow = null; }, this);
                }
                const queue = () => this._queueCompanionSync();
                container.connectObject('notify::opacity', queue, this);
                companion.connectObject('notify::visible', queue, 'notify::style-class', queue, 'destroy', () => {
                    this._removeCompanionShadow();
                    this._releaseCompanionCircle = null;
                    delete container._chromeosPanelRole;
                    this._companion = this._companionNext = null;
                    queue();
                }, this);
            }
        }
        this._syncPowerProfiles();
    }

    _removeCompanionShadow() {
        const shadow = this._companionShadow;
        this._companionShadow = null;
        if (shadow) {
            const {box, effect} = shadow;
            box.disconnectObject(this);
            if (box.get_effect('andromeda-soft-shadow') === effect)
                box.remove_effect(effect);
        }
    }

    _clearCompanion() {
        const companion = this._companion;
        const next = this._companionNext;
        this._companion = this._companionNext = null;
        this._removeCompanionShadow();
        if (companion) {
            this._releaseCompanionCircle?.();
            this._releaseCompanionCircle = null;
            const {container} = companion;
            const box = this._companionBox;
            companion.disconnectObject(this);
            container.disconnectObject(this);
            companion.remove_style_class_name('chromeos-compact-button');
            delete container._chromeosPanelRole;
            if (next && container.get_parent() === box && box.get_children().includes(next))
                box.set_child_below_sibling(container, next);
        }
    }

    _unwatchCompanion() {
        this._companionBox?.disconnectObject(this);
        if (this._companionLater)
            global.compositor.get_laters().remove(this._companionLater);
        this._companionLater = 0;
        this._clearCompanion();
        this._companionBox = null;
    }

    // GNOME shows the profile's icon in the top bar whenever it isn't Balanced. The battery
    // already marks power saver with a plus, like Android, so the leaf stays out.
    _patchPowerProfiles(indicator) {
        this._powerIndicator = indicator._indicator;
        this._powerToggle = indicator._powerProfilesToggle;
        this._watchActors(this._powerIndicator, this._powerToggle);
        const sync = () => this._syncPowerProfiles();
        this._powerIndicator.connectObject('notify::visible', sync, 'notify::icon-name', sync, this);
        sync();
    }

    _syncPowerProfiles() {
        if (!this._alive(this._powerToggle) || !this._alive(this._powerIndicator))
            return;
        const companion = this._companion;
        // Panel overflow hides the container by setting its opacity to zero.
        const companionLinked = companion?.visible && companion.container.opacity > 0 &&
            companion.has_style_class_name('axb35-power-linked');
        const visible = this._powerToggle.checked &&
            this._powerIndicator.icon_name !== 'power-profile-power-saver-symbolic' && !companionLinked;
        if (this._powerIndicator.visible !== visible)
            this._powerIndicator.visible = visible;
    }

    _unpatchPowerProfiles() {
        if (this._alive(this._powerIndicator)) {
            this._powerIndicator.disconnectObject(this);
            // GNOME binds the icon's visibility to the toggle being checked.
            if (this._alive(this._powerToggle))
                this._powerIndicator.visible = this._powerToggle.checked;
        }
        this._powerIndicator = null;
        this._powerToggle = null;
    }

    _unpatchNetwork() {
        const network = this._network;
        if (!network)
            return;
        if (this._alive(network)) {
            delete network._updateIcon;
            if (this._alive(network._wirelessToggle))
                network._wirelessToggle.disconnectObject(this);
        }
        this._client?.disconnectObject(this);
        if (this._alive(network) && this._alive(network._wirelessToggle) &&
            this._alive(network._primaryIndicator) && network._client)
            network._updateIcon();
        this._network = null;
        this._client = null;
        this._offlineIcon = null;
    }

    _restoreOrder() {
        const row = this._indicators;
        if (this._alive(row)) {
            let moved = false;
            for (const [actor, sibling] of [[this._network, this._networkStockNext],
                [this._bluetooth, this._bluetoothStockNext]]) {
                if (this._alive(actor) && this._alive(sibling) &&
                    actor.get_parent() === row && sibling.get_parent() === row) {
                    row.set_child_below_sibling(actor, sibling);
                    moved = true;
                }
            }
            if (moved)
                notifyStatusOrderChanged(row);
        }
        this._networkStockNext = null;
        this._bluetooth = null;
        this._bluetoothStockNext = null;
    }

    _restore() {
        if (!this._hidden)
            return;
        const {actor, parent, index, following} = this._hidden;
        if (this._alive(actor) && this._alive(parent) && !actor.get_parent()) {
            const children = parent.get_children();
            // These groups may have moved here while the volume indicator was hidden.
            let next;
            if (children.includes(this._bluetooth))
                next = this._bluetooth;
            else if (this._networkStockNext && children.includes(this._network))
                next = this._network;
            else
                next = following.find(child => this._alive(child) && child.get_parent() === parent);
            parent.insert_child_at_index(actor, next ? children.indexOf(next) : Math.min(index, children.length));
        }
        this._hidden = null;
    }

    _unpatchVolume() {
        if (this._volumeLater)
            global.compositor.get_laters().remove(this._volumeLater);
        this._volumeLater = 0;
        const output = this._volumeOutput?._output;
        if (this._alive(output))
            output.disconnectObject(this);
        this._restore();
        this._releaseOutputIcons?.();
        this._releaseOutputIcons = null;
        this._refreshVolumeIndicator();
        this._volumeOutput = null;
    }

    disable() {
        if (this._retryId)
            GLib.source_remove(this._retryId);
        this._retryId = 0;
        this._settings.disconnect(this._signal);
        this._companionSession?.disconnectObject(this);
        this._companionSession = null;
        this._unwatchCompanion();
        this._stopGaps();
        this._unpatchVolume();
        if (this._alive(this._indicators))
            this._indicators.remove_style_class_name('andromeda-status-indicators');
        this._restoreOrder();
        this._unpatchNetwork();
        this._indicators = null;
        this._unpatchBluetooth();
        this._unpatchPowerProfiles();
        for (const actor of this._actors) {
            actor.disconnectObject(this);
            actor.disconnectObject(this._actorOwner);
        }
        this._actors.clear();
        this._releaseIconScales?.();
        this._releaseIconScales = null;
        this._signal = 0;
        this._settings = null;
        this._extension = null;
    }
}

const StatusArrivalLayout = GObject.registerClass(
class StatusArrivalLayout extends Clutter.BoxLayout {
    constructor(original) {
        super({orientation: original.orientation, spacing: original.spacing, homogeneous: original.homogeneous});
        this._arrivalDeficit = 0;
        this._arrivalSlots = new Map();
    }

    setArrivalSlots(slots) {
        const previous = this._arrivalSlots;
        if (previous.size === slots.size && [...slots].every(([child, {slot, anchor}]) => {
            const old = previous.get(child);
            return old?.slot === slot && old.anchor === anchor;
        }))
            return;

        this._arrivalSlots = slots;
        this._arrivalDeficit = [...slots.values()].reduce((total, {slot}) => total + slot, 0);
        this.layout_changed();
    }

    vfunc_get_preferred_width(container, forHeight) {
        const [minimum, natural] = super.vfunc_get_preferred_width(container, forHeight);
        if (!this._arrivalSlots.size || !canReserveArrivalSpace(this, Clutter.Orientation.HORIZONTAL))
            return [minimum, natural];
        // The animated allocator uses natural widths. A stock parent can otherwise
        // squeeze an arriving group's labels down to their ellipsized minimum and
        // shift the group's screen-edge anchor until the slots are gone.
        const width = Math.max(0, Math.round(natural - this._arrivalDeficit));
        return [width, width];
    }

    vfunc_allocate(container, box) {
        if (!this._arrivalSlots.size || !canReserveArrivalSpace(this, Clutter.Orientation.HORIZONTAL)) {
            super.vfunc_allocate(container, box);
            return;
        }

        // Stock BoxLayout allocates at least the children's minimum widths,
        // even when their occupied span extends beyond the content box. Use
        // that same edge while an outer slot opens around a nested arrival.
        const rtl = container.get_text_direction() === Clutter.TextDirection.RTL;
        const [minimum] = super.vfunc_get_preferred_width(container, box.get_height());
        const overflow = Math.max(0, Math.round(minimum - this._arrivalDeficit - box.get_width()));
        const edgeSlot = this._arrivalSlots.get(container)?.slot ?? 0;
        let edge = Math.round(rtl ? box.x1 - edgeSlot - overflow : box.x2 + edgeSlot + overflow);
        for (const child of container.get_children().reverse()) {
            if (!child.visible)
                continue;
            const width = Math.round(child.get_preferred_width(box.get_height())[1]);
            const {x, next} = arrivalChildSlot(edge, width, this.spacing, this._arrivalSlots.get(child) ?? {}, rtl);
            child.allocate(new Clutter.ActorBox({x1: x, x2: x + width, y1: box.y1, y2: Math.max(1, box.y2)}));
            edge = next;
        }
    }
});

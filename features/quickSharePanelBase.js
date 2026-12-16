import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from '../lib/st.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {isDisposed, stable, stableTree} from '../lib/a11y.js';
import {settleChildStyles} from '../lib/childStyles.js';
import {setTimelineBezier} from '../lib/easing.js';
import {STANDARD} from '../lib/motion.js';
import {openAnchoredPopup, closeAnchoredPopup, isAnchoredPopupOpenHeld} from '../lib/popupMotion.js';
import {createQuickShareFileTile} from '../lib/quickShareFileTile.js';
import {addSoftShadow, ShadowedBoxLayout} from '../lib/softShadow.js';
import {topBarActor, topBarRect} from '../lib/topBars.js';

const vertical = Clutter.Orientation.VERTICAL;
const center = Clutter.ActorAlign.CENTER;
export const leavingChips = new Set();
const leavingPanels = new Map();
const chipLostPanels = new Set();

export const QuickShareChip = GObject.registerClass(
class QuickShareChip extends PanelMenu.Button {
    vfunc_allocate(box) {
        // ButtonBox subtracts padding even when the bin is narrower than that padding.
        // Keep the button at full width and let the bin clip it during the width ease.
        if (this._unclippedWidth !== undefined) {
            if (this.get_text_direction() === Clutter.TextDirection.RTL)
                box.x1 = Math.min(box.x1, box.x2 - this._unclippedWidth);
            else
                box.x2 = Math.max(box.x2, box.x1 + this._unclippedWidth);
        }
        super.vfunc_allocate(box);
    }
});

const QuickShareWrappingLabel = GObject.registerClass(
class QuickShareWrappingLabel extends St.Label {
    vfunc_get_preferred_width(forHeight) {
        const [minimum] = super.vfunc_get_preferred_width(forHeight);
        return [minimum, minimum];
    }
});

export function canAnimateChip({requireMotion = true} = {}) {
    const settings = St.Settings.get();
    // The transfer chips live on the primary panel, including for a panel opened on a secondary.
    const bar = topBarActor(Main.layoutManager.primaryIndex);
    return (!requireMotion || settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE) &&
        !Main.sessionMode.isLocked && bar?.mapped && Main.panel.mapped &&
        Main.panel.translation_y === 0 && Main.panel.opacity === 255;
}

export function easeChipWidth(container, width, onStopped) {
    // These durations are specified in elapsed ms, with the STANDARD curve from motion.js.
    let stopped = false;
    container.ease({width, duration: 250, mode: Clutter.AnimationMode.CUBIC_BEZIER, onStopped: finished => {
        stopped = true;
        onStopped(finished);
    }});
    if (!stopped) {
        const transition = container.get_transition('width');
        if (transition)
            setTimelineBezier(transition, ...STANDARD);
    }
}

export function releaseChipWidth(chip) {
    chip._unclippedWidth = undefined;
    chip.container.width = -1;
    chip.container.clip_to_allocation = false;
}

export function prepareChipArrival(chip) {
    const {container} = chip;
    chip._unclippedWidth = Math.round(chip.get_preferred_width(-1)[1]);
    chip.setSensitive(false);
    container.clip_to_allocation = true;
    container.width = 0;
    chip.offscreen_redirect = Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY;
    chip.opacity = 0;
}

export function animateChipLeave(chip, width, finish) {
    const {container} = chip;
    container.remove_all_transitions();
    chip.remove_all_transitions();
    chip.setSensitive(false);
    container.clip_to_allocation = true;
    container.width = width;
    chip._unclippedWidth ??= Math.round(chip.get_preferred_width(-1)[1]);
    chip.offscreen_redirect = Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY;
    chip.ease({opacity: 0, duration: 100, mode: Clutter.AnimationMode.LINEAR});
    easeChipWidth(container, 0, finished => {
        if (finished)
            finish();
    });
}

function releasePressedButtons(actor) {
    if (actor instanceof St.Button && actor.pressed)
        actor.fake_release();
    actor.get_children().forEach(releasePressedButtons);
}

export function finishQuickShareChipLeaves() {
    for (const finish of leavingChips)
        finish();
}

export function finishQuickSharePanelLeaves(fullscreenOnly = false) {
    finishPanelLeaves(fullscreenOnly);
    for (const panel of chipLostPanels) {
        if (!fullscreenOnly || panel.monitor?.inFullscreen)
            panel.actor.destroy();
    }
}

function finishPanelLeaves(fullscreenOnly = false) {
    for (const [finish, monitor] of leavingPanels) {
        if (!fullscreenOnly || monitor?.inFullscreen)
            finish();
    }
}

export function box(properties = {}) {
    return stable(new St.BoxLayout(properties));
}

export function label(text, styleClass = '', {ellipsize = Pango.EllipsizeMode.NONE, wrapToFit = false} = {}) {
    const Label = wrapToFit ? QuickShareWrappingLabel : St.Label;
    const actor = new Label({text, style_class: styleClass, x_expand: true});
    actor.clutter_text.set({line_wrap: ellipsize === Pango.EllipsizeMode.NONE,
        line_wrap_mode: Pango.WrapMode.WORD_CHAR, ellipsize});
    return actor;
}

export function scroll(child) {
    const actor = stable(new St.ScrollView({overlay_scrollbars: true, x_expand: true,
        hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC}));
    actor.set_child(child);
    return actor;
}

export class QuickSharePanelBase {
    constructor(gicon, direction, onShow, monitor = null) {
        this.isOpen = false;
        this._gicon = gicon;
        this._direction = direction;
        this._onShow = onShow;
        this._targetMonitor = monitor;
        this._theme = St.ThemeContext.get_for_stage(global.stage);
        this.actor = new ShadowedBoxLayout({orientation: vertical, style_class: 'andromeda-quick-share-panel',
            visible: false, reactive: true, can_focus: true, accessible_name: 'Swoop Share',
            accessible_role: Atk.Role.PANEL});
        this._buildOrDestroy(() => this._buildActor());
    }

    _buildActor() {
        stable(this.actor);
        this._content = box({orientation: vertical, style_class: 'andromeda-share-content'});
        this._bodyScroll = scroll(this._content);
        this.actor.add_child(this._bodyScroll);
        addSoftShadow(this.actor, {radius: 36});
        // Fade the panel and cards together. The actor's volume includes the shadow
        // so Clutter's flatten effect can size its framebuffer before the shadow effect runs.
        this.actor.offscreen_redirect = Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY;

        this.actor.connectObject('captured-event', (_actor, event) => {
            if ([Clutter.EventType.BUTTON_PRESS, Clutter.EventType.TOUCH_BEGIN].includes(event.type())) {
                this._focusFromKeyboard = false;
                if (this._unfocused)
                    this.show(false, false);
            }
            return this._keyPress(event);
        }, this.actor);
    }

    _buildOrDestroy(build) {
        try {
            build();
        } catch (error) {
            this._destroying = true;
            this._disconnectPanel();
            this.actor.destroy();
            this._chip?.destroy();
            throw error;
        }
    }

    attach() {
        this._buildOrDestroy(() => {
            // Register only after the subclass and the chip are built.
            this._addChip(this._gicon, this._direction);
            this._theme.connectObject('changed', () => this._queuePosition(), this.actor);
            global.display.connectObject('workareas-changed', () => this._queuePosition(), this.actor);
            this.actor.connect('destroy', () => {
                if (this._destroying)
                    return;
                this._destroying = true;
                this.isOpen = false;
                this._grab = null; // Shell releases the grab on actor destruction.
                this._stopTracking();
                this._disconnectPanel();
                this._removeChip(false);
                this._actorDestroyed();
            });
            Main.layoutManager.addTopChrome(this.actor);
        });
    }

    // Shell can destroy the actor without calling destroy().
    _actorDestroyed() {}

    get monitor() {
        const {monitors, primaryMonitor} = Main.layoutManager;
        return monitors.includes(this._targetMonitor) ? this._targetMonitor : primaryMonitor;
    }

    _header({text, suffix}, closeButton = null) {
        const header = box({style_class: 'andromeda-share-header'});
        const tileBin = stable(new St.Bin({y_align: closeButton ? Clutter.ActorAlign.START : center}));
        header.add_child(tileBin);
        const titles = box({orientation: vertical, x_expand: true, y_align: center, style_class: 'andromeda-share-titles'});
        titles.add_child(label('Swoop Share', 'andromeda-share-title'));
        const summary = box({style_class: 'andromeda-share-secondary', x_align: Clutter.ActorAlign.START});
        summary.add_child(label(text, '', {ellipsize: Pango.EllipsizeMode.MIDDLE}));
        summary.add_child(new St.Label({text: suffix}));
        titles.add_child(summary);
        header.add_child(titles);
        if (closeButton) {
            closeButton.y_align = Clutter.ActorAlign.START;
            header.add_child(closeButton);
        }
        return {header, tileBin};
    }

    _setTile(tileBin, tile, scale, resourceScale) {
        tileBin.child?.destroy();
        tileBin.child = createQuickShareFileTile(tile, scale, resourceScale, 40, 12);
    }

    _addChip(gicon, direction) {
        const index = this._chipIndex();
        const chip = this._chip = new QuickShareChip(0, '', true);
        chip._tooltipName = null;
        chip.container._andromedaOwnArrival = true;
        chip.accessible_role = Atk.Role.PUSH_BUTTON;
        chip.add_style_class_name('andromeda-share-chip');
        const pill = box({style_class: 'andromeda-share-chip-pill',
            y_expand: true, y_align: Clutter.ActorAlign.FILL});
        pill.add_child(new St.Icon({gicon, icon_size: 14, y_align: center}));
        const labels = stable(new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: false, y_align: center}));
        const receive = direction === 'Receiving';
        this._chipWidthLabel = new St.Label({text: `${direction} 100%`, opacity: 0,
            accessible_role: Atk.Role.REDUNDANT_OBJECT});
        this._chipWidthLabel.hide();
        this._chipLabel = new St.Label({x_expand: true, x_align: Clutter.ActorAlign.START, y_align: center,
            accessible_role: Atk.Role.REDUNDANT_OBJECT});
        for (const label of [this._chipWidthLabel, this._chipLabel]) {
            label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            labels.add_child(label);
        }
        if (receive)
            chip.add_accessible_state(Atk.StateType.EXPANDABLE);
        pill.add_child(labels);
        chip.add_child(new St.Bin({child: pill}));
        stableTree(chip.container);
        const role = this._chipRole = `andromeda-quick-share-${receive ? 'receive' : 'send'}`;
        const {statusArea} = Main.panel;
        let replacement;
        const markRemoving = () => {
            if (this._chipRemoving)
                return;
            this._chipRemoving = true;
            this._chip = this._chipLabel = this._chipWidthLabel = null;
            this._cancelChipArrival();
        };
        chip.connectObject('destroy', () => {
            // Shell's destroy handler deletes the role even if another chip owns it now.
            replacement = statusArea[role];
            markRemoving();
        }, this);
        chip.container.connectObject('destroy', markRemoving, this);
        // Shell clears the saved focus before _chipLost() releases the grab.
        chip.connect_after('destroy', () => {
            if (replacement !== chip && !isDisposed(replacement) && !statusArea[role])
                statusArea[role] = replacement;
            if (this._destroying)
                return;
            this._chipLost();
            chipLostPanels.add(this);
            // Destroy the popup outside the chip's destroy signal.
            this._chipDestroySource = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._chipDestroySource = 0;
                this.actor.destroy();
                return GLib.SOURCE_REMOVE;
            });
        });
        const toggle = keyboard => {
            if (this.isOpen && !this._unfocused)
                this.hide();
            else
                this.show(true, keyboard);
            return Clutter.EVENT_STOP;
        };
        chip.connectObject('button-press-event', (_actor, event) =>
            event.get_button() === Clutter.BUTTON_PRIMARY ? toggle(false) : Clutter.EVENT_PROPAGATE,
        'touch-event', (_actor, event) =>
            event.type() === Clutter.EventType.TOUCH_BEGIN ? toggle(false) : Clutter.EVENT_PROPAGATE,
        'key-press-event', (_actor, event) =>
            [Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space].includes(event.get_key_symbol())
                ? toggle(true) : Clutter.EVENT_PROPAGATE, this.actor);
        settleChildStyles(chip);
        Main.panel.addToStatusArea(role, chip, index, 'right');
        this._chipArrivalPending = true;
    }

    _chipLost() {
        this._hide(true);
        this._disconnectPanel();
        this.actor.remove_all_transitions();
        this.actor.hide();
    }

    _chipIndex() {
        const {statusArea, _rightBox} = Main.panel;
        // A nearby chip can still be collapsing when a send or receive chip arrives.
        const before = this._direction === 'Receiving' && statusArea['andromeda-quick-share-send'] ||
            statusArea['andromeda-quick-share-nearby'] || statusArea.quickSettings;
        return Math.max(0, _rightBox.get_children().indexOf(before.container));
    }

    _setChipLabel(percent, defaultName, defaultText = 'Swoop Share') {
        const chip = this._chip;
        if (!chip)
            return;
        const {container} = chip;
        const text = percent === null ? defaultText : `${this._direction} ${percent}%`;
        const changed = this._chipLabel.text !== text;
        const width = changed ? Math.round(container.allocation.get_width()) : 0;
        if (changed) {
            this._chipLabel.text = text;
            this._chipWidthLabel.visible = percent !== null;
        }
        const name = percent === null ? defaultName : `Swoop Share, ${this._direction.toLowerCase()}, ${percent} percent`;
        if (chip.accessible_name !== name)
            chip.accessible_name = name;
        if (this._chipArrivalPending) {
            this._chipArrivalPending = false;
            if (canAnimateChip())
                this._queueChipArrival();
        } else if (changed && !this._chipArrivalPaint) {
            // The label queues layout. Measure the button before pinning the bin
            // so equal-width percentage steps never set a fixed width or clip.
            const preferred = Math.round(chip.get_preferred_width(-1)[1]);
            if (this._chipArrivalGrowing)
                this._growChip(preferred);
            else if (width > 0 && width !== preferred && chip.mapped && canAnimateChip())
                this._growChip(preferred, width);
            else if (chip._unclippedWidth !== undefined)
                container.remove_transition('width');
        }
    }

    _queueChipArrival() {
        const chip = this._chip;
        // Both panels set their first label before the chip's first allocation.
        // Paint the collapsed bin once before asking Clutter to ease its width.
        prepareChipArrival(chip);
        // Run after the popup's warm-paint handler, even when the receive
        // chip was queued before the panel opened.
        this._chipArrivalPaint = global.stage.connect_after('after-paint', () => {
            if (isAnchoredPopupOpenHeld(this.actor))
                return;
            this._cancelChipArrival();
            if (chip.mapped && canAnimateChip()) {
                this._chipArrivalGrowing = true;
                this._growChip(Math.round(chip.get_preferred_width(-1)[1]));
            } else {
                releaseChipWidth(chip);
                chip.opacity = 255;
                chip.setSensitive(true);
            }
        });
        global.stage.queue_redraw();
    }

    _cancelChipArrival() {
        if (this._chipArrivalPaint)
            global.stage.disconnect(this._chipArrivalPaint);
        this._chipArrivalPaint = 0;
    }

    _growChip(width, fromWidth) {
        const chip = this._chip;
        const {container} = chip;
        if (chip._unclippedWidth === width && container.get_transition('width'))
            return;
        const arriving = this._chipArrivalGrowing;
        chip._unclippedWidth = width;
        if (!arriving) {
            container.remove_transition('width');
            container.clip_to_allocation = true;
            container.width = fromWidth;
        }
        easeChipWidth(container, width, finished => {
            // A replacement ease owns the width as soon as its target is set.
            if (this._chipRemoving || chip._unclippedWidth !== width)
                return;
            releaseChipWidth(chip);
            if (!arriving)
                return;
            this._chipArrivalGrowing = false;
            const restoreInput = finished => {
                if (this._chipRemoving)
                    return;
                if (!finished)
                    chip.opacity = 255;
                chip.setSensitive(true);
                chip.queue_relayout();
            };
            if (finished)
                chip.ease({opacity: 255, duration: 100, mode: Clutter.AnimationMode.LINEAR, onStopped: restoreInput});
            else
                restoreInput(false);
        });
    }

    _removeChip(animate) {
        // A panel that was never attached, or whose chip is already gone, has nothing to remove.
        if (this._chipRemoving || !this._chip)
            return;
        this._chipRemoving = true;
        this._cancelChipArrival();
        const chip = this._chip;
        const {container} = chip;
        const role = this._chipRole;
        const {statusArea} = Main.panel;
        const width = Math.round(container.allocation.get_width());
        const forget = () => leavingChips.delete(finish);
        const finish = () => {
            if (!forget())
                return;
            container.remove_all_transitions();
            chip.remove_all_transitions();
            releaseChipWidth(chip);
            chip.destroy();
        };
        leavingChips.add(finish);
        if (!animate || !(width > 0) || !chip.mapped || !canAnimateChip()) {
            finish();
            return;
        }
        if (statusArea[role] === chip)
            delete statusArea[role];
        chip.connectObject('destroy', forget, this);
        container.connectObject('destroy', forget, this);
        animateChipLeave(chip, width, finish);
    }

    showUnfocused() {
        if (!this._chip || this.isOpen || !this.monitor || this.monitor.inFullscreen)
            return;
        this._onShow?.();
        this._unfocused = true;
        this._focusFromKeyboard = false;
        this._open();
        this._chip.add_accessible_state(Atk.StateType.EXPANDED);
    }

    _open() {
        finishPanelLeaves();
        this._bar = topBarActor(this.monitor.index);
        this._bar?.connectObject('notify::height', () => this._queuePosition(), 'destroy', () => {
            this._bar = null;
            this._queuePosition();
        }, this.actor);
        this.isOpen = true;
        this.actor.can_focus = true;
        Shell.util_set_hidden_from_pick(this.actor, false);
        // Reopening during the close fade can leave the panel mapped.
        if (!this.actor.mapped)
            settleChildStyles(this.actor);
        openAnchoredPopup(this.actor, 'top');
        this._position();
        this.actor.queue_relayout();
    }

    show(fromChip = false, keyboard = true) {
        // A share hidden by the overview keeps its chip; it opens again after the overview.
        if (!this._chip || !this.monitor || this.monitor.inFullscreen || Main.overview.visible || Main.overview.visibleTarget)
            return;
        const opening = !this.isOpen;
        const receive = this._direction === 'Receiving';
        if (receive && !this._grab && global.stage.get_grab_actor())
            return;
        if (opening)
            this._onShow?.();
        const focus = global.stage.get_key_focus();
        if (opening || this._unfocused) {
            this._focusFromKeyboard = keyboard;
            const chipFocused = focus && this._chip.contains(focus);
            this._returnToChip = fromChip || chipFocused;
            if (!this._returnToChip || this._previousFocus === undefined && !chipFocused)
                this._previousFocus = focus;
        }
        this._unfocused = false;
        if (opening)
            this._open();
        if (receive && !this._grab) {
            this._grab = Main.pushModal(this.actor, {actionMode: Shell.ActionMode.POPUP});
            this._chip.add_accessible_state(Atk.StateType.EXPANDED);
        }
        if (!focus || !this.actor.contains(focus))
            (keyboard ? this._focusOnShow() : this.actor).grab_key_focus();
        if (this._filter)
            return;
        // Pick before dispatch so this also sees presses on Wayland clients.
        this._filter = Clutter.Event.add_filter(null, event => {
            if (!this._chip)
                return Clutter.EVENT_PROPAGATE;
            if ([Clutter.EventType.BUTTON_PRESS, Clutter.EventType.TOUCH_BEGIN].includes(event.type())) {
                const target = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...event.get_coords());
                // The receive grab routes presses on the chip to the panel.
                if (this._grab && target && this._chip.contains(target) &&
                    (event.type() === Clutter.EventType.TOUCH_BEGIN || event.get_button() === Clutter.BUTTON_PRIMARY)) {
                    this.hide();
                    return Clutter.EVENT_STOP;
                }
                if (!target || (!this.actor.contains(target) && !this._chip.contains(target)))
                    this.hide();
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    _keyPress(event) {
        if (this._unfocused || event.type() !== Clutter.EventType.KEY_PRESS)
            return Clutter.EVENT_PROPAGATE;
        const key = event.get_key_symbol();
        if (key === Clutter.KEY_Escape) {
            this.hide();
            return Clutter.EVENT_STOP;
        }
        const focus = global.stage.get_key_focus();
        const tab = key === Clutter.KEY_Tab || key === Clutter.KEY_ISO_Left_Tab;
        const direction = {
            [Clutter.KEY_Left]: St.DirectionType.LEFT,
            [Clutter.KEY_Right]: St.DirectionType.RIGHT,
            [Clutter.KEY_Up]: St.DirectionType.UP,
            [Clutter.KEY_Down]: St.DirectionType.DOWN,
        }[key];
        if (tab || direction !== undefined || key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter)
            this._focusFromKeyboard = true;
        if (tab) {
            const backward = key === Clutter.KEY_ISO_Left_Tab ||
                !!(event.get_state() & Clutter.ModifierType.SHIFT_MASK);
            const moved = this._content.navigate_focus(focus === this.actor ? null : focus,
                backward ? St.DirectionType.TAB_BACKWARD : St.DirectionType.TAB_FORWARD, true);
            if (!moved && focus === this.actor)
                this._focusOnShow().grab_key_focus();
            return Clutter.EVENT_STOP;
        }
        if (focus === this.actor && direction !== undefined) {
            if (!this._content.navigate_focus(null, direction, false))
                this._focusOnShow().grab_key_focus();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _queuePosition() {
        if (!this._chip || !this.isOpen || this._positionSource)
            return;
        this._positionSource = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._positionSource = 0;
            this._position();
            return GLib.SOURCE_REMOVE;
        });
    }

    _position() {
        const monitor = this.monitor;
        if (!this._chip || !monitor)
            return;
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const bar = topBarRect(monitor.index);
        const node = this.actor.get_theme_node();
        const gap = Math.round(node.get_length('-andromeda-share-panel-gap'));
        const maxWidth = node.get_length('-andromeda-share-panel-width');
        const [adaptive, minWidth] = node.lookup_length('-andromeda-share-panel-min-width', false);
        const horizontalPadding = node.get_horizontal_padding();
        let preferredWidth = maxWidth;
        if (adaptive) {
            const [, contentWidth] = this._content.get_preferred_width(-1);
            preferredWidth = Math.min(maxWidth, Math.max(minWidth, contentWidth + horizontalPadding));
        }
        const width = Math.round(Math.min(preferredWidth, Math.max(1, area.width - 2 * gap)));
        const y = Math.round(Math.max(area.y, bar ? bar.y + bar.height : area.y) + gap);
        const maxHeight = Math.max(1, Math.min(area.height - 2 * gap, area.y + area.height - gap - y));
        const padding = node.get_vertical_padding();
        const innerWidth = Math.max(1, width - horizontalPadding);
        const innerHeight = Math.max(1, maxHeight - padding);
        const scale = this._theme.scale_factor;
        this.actor.width = width;
        this._bodyScroll.set_style(`max-height: ${innerHeight / scale}px;`);
        this._sizeContent?.({innerWidth, innerHeight, maxHeight, padding, scale});
        this.actor.set_position(Math.round(area.x + area.width - width - gap), y);
    }

    hide(animate = true) {
        const wasOpen = this.isOpen;
        this._hide();
        if (!animate) {
            this.actor.remove_all_transitions();
            this.actor.hide();
        } else if (wasOpen) {
            closeAnchoredPopup(this.actor, 'top');
        }
    }

    _stopTracking() {
        if (!isDisposed(this._bar))
            this._bar.disconnectObject(this.actor);
        this._bar = null;
        if (this._filter)
            Clutter.Event.remove_filter(this._filter);
        this._filter = 0;
        if (this._positionSource)
            GLib.source_remove(this._positionSource);
        this._positionSource = 0;
        this._unfocused = false;
    }

    _hide(ending = false) {
        this.isOpen = false;
        this._stopTracking();
        releasePressedButtons(this.actor);
        if (this._grab) {
            const grab = this._grab;
            this._grab = null;
            Main.popModal(grab);
        }
        const focus = global.stage.get_key_focus();
        if (focus && (this.actor.contains(focus) || ending && this._chip?.contains(focus))) {
            const previous = !ending && this._returnToChip && this._chip?.mapped
                ? this._chip : this._previousFocus;
            global.stage.set_key_focus(!isDisposed(previous) && previous.mapped ? previous : null);
        }
        Shell.util_set_hidden_from_pick(this.actor, true);
        this.actor.can_focus = false;
        this.actor.queue_relayout();
        if (this._direction === 'Receiving')
            this._chip?.remove_accessible_state(Atk.StateType.EXPANDED);
    }

    _disconnectPanel() {
        if (this._chipDestroySource)
            GLib.source_remove(this._chipDestroySource);
        this._chipDestroySource = 0;
        chipLostPanels.delete(this);
        this._theme.disconnectObject(this.actor);
        global.display.disconnectObject(this.actor);
        if (!this._chipRemoving)
            this._chip?.disconnectObject(this.actor);
    }

    destroy(animate = true, animatePanel = animate) {
        if (this._destroying)
            return;
        this._destroying = true;
        this._hide(true);
        this._disconnectPanel();
        const finish = () => {
            leavingPanels.delete(finish);
            this.actor.remove_all_transitions();
            this.actor.destroy();
        };
        if (animatePanel && this._chip && this.actor.visible && !this.monitor?.inFullscreen) {
            leavingPanels.set(finish, this.monitor);
            this.actor.connectObject('destroy', () => leavingPanels.delete(finish), this);
            closeAnchoredPopup(this.actor, 'top', finish);
        } else {
            finish();
        }
        this._removeChip(animate);
    }
}

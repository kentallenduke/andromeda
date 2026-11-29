import Clutter from 'gi://Clutter';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {MonitorGroup} from 'resource:///org/gnome/shell/ui/workspaceAnimation.js';

import {RUBBER_BAND_FRICTION, rubberBand, setTimelineBezier} from '../lib/easing.js';
import {DESK_SCROLL_TIME, STANDARD} from '../lib/motion.js';

let loggedMissingBaseDistance = false;

// Spec 12 Rev 57: the horizontal gap between desks, in logical px.
const DESK_SPACING = 200;
// Swiping toward a workspace that doesn't exist pulls the workspaces after the fingers into a
// black edge, like ChromeOS's RootWindowDeskSwitchAnimator::UpdateSwipeAnimation, then springs
// back over kContinuousAnimationDuration with FAST_OUT_SLOW_IN. The pull is rubber-banded so it
// stiffens as it nears kEdgePaddingRatio of the screen, showing there's nothing further.
// GNOME's swipe tracker clamps at the edges instead, so its update and end steps are wrapped.
// The black comes from the .workspace-animation groups (see stylesheet.css), which GNOME stacks
// over the windows for the whole gesture.
const EDGE_PADDING_RATIO = 0.1;
const CONTINUOUS_ANIMATION_DURATION = 300;
const FAST_OUT_SLOW_IN = [new Graphene.Point({x: 0.4, y: 0}), new Graphene.Point({x: 0.2, y: 1})];
// SwipeTracker's State.SCROLLING.
const SCROLLING = 1;
// GNOME SwipeTracker's fling thresholds in px/ms.
const TOUCHPAD_FLING_THRESHOLD = 0.6;
const TOUCH_FLING_THRESHOLD = 0.3;
// A workspace shortcut that has nowhere to go bumps the workspace into the black edge and back.
// The bump goes half the swipe padding out, quickly, then springs back like a swipe.
const BUMP_RATIO = EDGE_PADDING_RATIO / 2;
const BUMP_OUT_DURATION = 150;
const WORKSPACE_BINDINGS = ['switch', 'move'].flatMap(action =>
    ['left', 'right', 'up', 'down'].map(target => `${action}-to-workspace-${target}`));
const BINDING_MODES = Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW;
// Workspace switches decelerate like macOS's Spaces, darting off then easing to a stop,
// unhurried: halfway in about 110ms, 90% in 275ms, settled at SWITCH_TIME. GNOME's
// EASE_OUT_CUBIC over 250ms (or as little as 100ms after a swipe) reads as a linear snap.
// A released swipe finishes the same way as a shortcut, whatever the fingers' speed.
export const SWITCH_TIME = 600;
export const DECELERATE = [new Graphene.Point({x: 0.3, y: 0.75}), new Graphene.Point({x: 0.25, y: 1})];
// The overview's swipe ends at the app grid. Swiping past it pulls the grid up against the same
// rubber band, shrinking the workspace strip above so its bottom edge follows the grid, and
// releasing springs both back like a workspace swipe. That stretch stiffens sooner, at half the
// workspace edge's padding, so the grid only nudges up.
const OVERVIEW_PADDING_RATIO = EDGE_PADDING_RATIO / 2;
// The overview's own workspace swipe and shortcuts meet the same edge, pulling its workspace
// strips instead, by the padding's share of a workspace in the strip. So does the app grid's
// page swipe, pulling the grid past its first or last page.

export class WorkspaceWallFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._animation = Main.wm._workspaceAnimation;
        const tracker = this._tracker = this._animation._swipeTracker;
        // GNOME stops a desktop swipe at the next workspace, however far the fingers go; like
        // the overview's swipe, it now carries on through every workspace until they lift.
        this._longSwipes = tracker.allowLongSwipes;
        tracker.allowLongSwipes = true;
        this._resetGesture();
        this._edgeRelease = false;
        // Instance properties shadow SwipeTracker's methods, which it looks up on every event.
        const update = tracker._updateGesture;
        const end = tracker._endGesture;
        tracker._updateGesture = (delta, distance) => {
            if (!this._update(delta / distance))
                update.call(tracker, delta, distance);
        };
        tracker._endGesture = (velocity, distance, isTouchpad) => {
            if (!this._end(velocity, distance, isTouchpad))
                end.call(tracker, velocity, distance, isTouchpad);
        };
        // GNOME connected its own end handler first, so its eases are already running here.
        this._settle = null;
        this._swipeRelease = null;
        tracker.connectObject(
            'begin', () => {
                if (tracker._state !== SCROLLING)
                    return;
                this._restoreSwipeInput();
                this._settle = null;
                this._resetGesture();
            },
            'end', (_tracker, _duration, endProgress) => {
                const switchData = this._animation._switchData;
                // GNOME eases back to the edge workspace while the pull springs back, and
                // _shouldAnimate() snaps any shortcut meanwhile, so a shortcut ends it first.
                if (this._edgeRelease)
                    this._settle = switchData && {switchData, endProgress};
                else
                    this._retimeSwitch(SWITCH_TIME);
                this._commit(endProgress);
                this._releaseSwipeInput(switchData, endProgress);
                this._resetGesture();
            }, this);
        const animation = this._animation;
        animation.animateSwitch = (...args) => {
            // Desks overrides the prototype while enabled. Resolve it at call time
            // so toggling desks also restores the slide under this wrapper.
            Object.getPrototypeOf(animation).animateSwitch.apply(animation, args);
            if (this._animation === animation)
                this._retimeSwitch(SWITCH_TIME);
        };
        this._committing = false;
        global.workspace_manager.connectObject('active-workspace-changed', () => {
            this._redirect();
            this.dismissClearAll();
        }, 'notify::n-workspaces', () => this.resetClearAll(),
        'workspaces-reordered', () => this.resetClearAll(),
        'notify::layout-rows', () => this.resetClearAll(), this);
        Main.overview.connectObject('hiding', () => this.resetClearAll(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this.resetClearAll(), this);
        // GNOME does nothing visible when a shortcut points past the first or last workspace.
        for (const name of WORKSPACE_BINDINGS) {
            Main.wm.setCustomKeybindingHandler(name, BINDING_MODES,
                (...args) => this._onWorkspaceBinding(...args));
        }
        Main.layoutManager.uiGroup.add_style_class_name('chromeos-workspace-wall');

        const overviewTracker = this._overviewTracker = Main.overview._swipeTracker;
        this._overviewStretch = 0;
        this._overviewOvershoot = 0;
        const overviewUpdate = overviewTracker._updateGesture;
        overviewTracker._updateGesture = (delta, distance) => {
            if (!this._updateOverview(delta / distance))
                overviewUpdate.call(overviewTracker, delta, distance);
        };
        overviewTracker.connectObject(
            'begin', () => (this._overviewStretch = 0),
            'end', () => this._releaseOverview(), this);

        const viewTracker = this._viewTracker = this._workspacesDisplay()._swipeTracker;
        this._clearAllState = null;
        this._resetViewGesture();
        const viewUpdate = viewTracker._updateGesture;
        const viewEnd = viewTracker._endGesture;
        viewTracker._updateGesture = (delta, distance) => {
            if (!this._updateView(delta / distance))
                viewUpdate.call(viewTracker, delta, distance);
        };
        viewTracker._endGesture = (velocity, distance, isTouchpad) => {
            if (!this._endView(velocity, distance, isTouchpad))
                viewEnd.call(viewTracker, velocity, distance, isTouchpad);
        };
        viewTracker.connectObject(
            'begin', () => this._beginViewGesture(),
            'end', () => {
                if (this._clearAllState === 'pull')
                    this.resetClearAll(); // Interrupted via SwipeTracker._interrupt().
                else if (this._clearAllState === 'open')
                    this._desksOverview()?.syncClearAll();
                this._resetViewGesture();
            }, this);

        const gridTracker = this._gridTracker = this._appGrid()._swipeTracker;
        this._gridOvershoot = 0;
        this._gridStretch = 0;
        const gridUpdate = gridTracker._updateGesture;
        const gridEnd = gridTracker._endGesture;
        gridTracker._updateGesture = (delta, distance) => {
            if (!this._updateGrid(delta / distance))
                gridUpdate.call(gridTracker, delta, distance);
        };
        gridTracker._endGesture = (velocity, distance, isTouchpad) => {
            if (!this._endGrid(velocity, distance, isTouchpad))
                gridEnd.call(gridTracker, velocity, distance, isTouchpad);
        };
        gridTracker.connectObject(
            'begin', () => this._resetGridGesture(),
            'end', () => this._resetGridGesture(), this);

        this._overrideDeskSpacing();
    }

    _overrideDeskSpacing() {
        const prototype = MonitorGroup.prototype;
        const original = Object.getOwnPropertyDescriptor(prototype, 'baseDistance');
        if (typeof original?.get !== 'function' || !original.configurable) {
            if (!loggedMissingBaseDistance) {
                loggedMissingBaseDistance = true;
                console.warn('Andromeda workspace wall: missing MonitorGroup.baseDistance; keeping stock desk spacing');
            }
            return;
        }
        const feature = this;
        const override = {
            ...original,
            get() {
                if (global.workspace_manager.layout_rows === -1)
                    return original.get.call(this);

                const width = this._monitor.width;
                if (this._andromedaDeskSpacing === undefined) {
                    this._andromedaDeskSpacing = feature._baseDistanceDescriptor === original
                        ? DESK_SPACING * St.ThemeContext.get_for_stage(global.stage).scale_factor
                        : original.get.call(this) - width;
                    // Keep the spacing when disable() restores the prototype getter.
                    Object.defineProperty(this, 'baseDistance', override);
                }
                return width + this._andromedaDeskSpacing;
            },
        };
        // Cache stock spacing for any switch that began before enable().
        for (const group of this._groups())
            override.get.call(group);
        Object.defineProperty(prototype, 'baseDistance', override);
        this._baseDistanceDescriptor = original;
    }

    _appGrid() {
        return Main.overview._overview._controls._appDisplay;
    }

    _workspacesDisplay() {
        return Main.overview._overview._controls._workspacesDisplay;
    }

    // Returns false to leave the step to GNOME.
    _updateOverview(step) {
        // WorkspacesDisplay can confirm a zero swipe distance before its first
        // allocation (or during a monitor rebuild). Never send NaN to stock.
        if (!Number.isFinite(step))
            return true;
        const tracker = this._overviewTracker;
        if (tracker._state !== SCROLLING)
            return false;
        const target = tracker._progress + this._overviewStretch + step;
        const [lower, upper] = tracker._getBounds(tracker._initialProgress);
        // Only the app grid end is a wall; below the desktop there is nothing to pull.
        const stretch = upper === tracker._snapPoints.at(-1) ? Math.max(target - upper, 0) : 0;
        tracker._progress = Math.clamp(target, lower, upper);
        this._overviewStretch = stretch;
        if (stretch || this._overviewOvershoot) {
            // The overview's swipe distance is the screen height, as is the padding's base.
            const padding = OVERVIEW_PADDING_RATIO * (Main.layoutManager.primaryMonitor?.height ?? 0) /
                global.screen_height;
            this._overviewOvershoot = this._rubberBand(stretch, padding);
            const pull = this._overviewOvershoot * global.screen_height;
            const grid = this._appGrid();
            grid.remove_transition('translation-y');
            grid.translation_y = -pull;
            // Shrunk from its top edge, which stays put under the search entry. The gesture
            // keeps a relayout queued, during which height reads as the preferred 0, so the
            // last allocation is used.
            const workspaces = this._workspacesDisplay();
            const height = workspaces.allocation.get_height();
            workspaces.remove_transition('scale-x');
            workspaces.remove_transition('scale-y');
            workspaces.set_pivot_point(0.5, 0);
            workspaces.scale_x = workspaces.scale_y = height > 0 ? Math.max(1 - pull / height, 0) : 1;
        }
        tracker.emit('update', tracker._progress);
        return true;
    }

    _releaseOverview() {
        this._overviewStretch = 0;
        if (!this._overviewOvershoot)
            return;
        this._overviewOvershoot = 0;
        const grid = this._appGrid();
        grid.ease({
            translation_y: 0,
            duration: CONTINUOUS_ANIMATION_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
        grid.get_transition('translation-y')?.set_cubic_bezier_progress(...FAST_OUT_SLOW_IN);
        const workspaces = this._workspacesDisplay();
        workspaces.ease({
            scale_x: 1,
            scale_y: 1,
            duration: CONTINUOUS_ANIMATION_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
        for (const property of ['scale-x', 'scale-y'])
            workspaces.get_transition(property)?.set_cubic_bezier_progress(...FAST_OUT_SLOW_IN);
    }

    // Stretches the eases GNOME just started on each monitor and swaps in the curve.
    _retimeSwitch(duration) {
        if (this._animation._switchData?._andromedaDesksAnimation)
            return;
        const settings = St.Settings.get();
        if (!settings.enable_animations)
            return;
        for (const group of this._groups()) {
            const transition = group.get_transition('progress');
            if (!transition)
                continue;
            transition.set_duration(duration * settings.slow_down_factor);
            transition.set_cubic_bezier_progress(...DECELERATE);
        }
    }

    _onWorkspaceBinding(display, window, event, binding) {
        // Vertical overview motion owns the cards through an exit's last paint.
        // Ignore edge bumps too, even when the workspace action itself is blocked.
        if (this._extension?._features?.get('desks')?._overview?._workspaceScrollLocked)
            return;
        // A bump or edge release still on screen would leave its groups in a real switch's way,
        // so they end here and whatever comes next picks up their pull.
        const offsets = this._wallOffsets();
        this._endBump();
        this._endSettle();
        const manager = global.workspace_manager;
        const name = binding.get_name();
        const target = name.split('-').at(-1);
        if (Main.actionMode === Shell.ActionMode.OVERVIEW && name.startsWith('switch-') &&
            ['left', 'right'].includes(target)) {
            const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
            if (this.stepClearAll((target === 'right') !== rtl ? 1 : -1))
                return;
        }
        const direction = Meta.MotionDirection[target.toUpperCase()];
        const active = manager.get_active_workspace();
        const atEdge = active.get_neighbor(direction) === active;
        Main.wm._showWorkspaceSwitcher(display, window, event, binding);
        // GNOME may still have moved, e.g. by prepending a workspace for a window moved left.
        const vertical = this._vertical();
        const alongLayout = vertical === ['up', 'down'].includes(target);
        if (!atEdge || !alongLayout || manager.get_active_workspace() !== active) {
            this._carry(offsets);
            return;
        }
        if (Main.actionMode === Shell.ActionMode.NORMAL)
            this._bump(target === (vertical ? 'down' : 'right'), offsets);
        else if (Main.actionMode === Shell.ActionMode.OVERVIEW)
            this._bumpView(['right', 'down'].includes(target));
    }

    // The overview's bump: the strips slide toward the missing workspace and spring back.
    // Unlike the desktop's groups they sit in screen space, so forward is right or down.
    _bumpView(forward, stopDistance = 0) {
        if (!St.Settings.get().enable_animations)
            return;
        const property = this._vertical() ? 'translation_y' : 'translation_x';
        for (const view of this._views()) {
            const length = BUMP_RATIO * this._viewLength(view);
            const baseline = stopDistance ? this._viewClearAllOffset(view, stopDistance) : 0;
            view.remove_transition(property.replace('_', '-'));
            view.ease({
                [property]: baseline + (forward ? -length : length),
                duration: BUMP_OUT_DURATION,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: () => this._springBack(view, baseline),
            });
        }
    }

    // How far each monitor's workspace is pulled toward the edge by a bump or edge release.
    _wallOffsets() {
        const switchData = this._animation._switchData;
        if (!switchData || (switchData !== this._bumpData && switchData !== this._settle?.switchData))
            return new Map();
        const property = this._vertical() ? 'translation_y' : 'translation_x';
        return new Map(switchData.monitors.map(group => [group.index, group._container[property]]));
    }

    // Starts the switch GNOME just began from where the wall's pull left the workspace, easing
    // the pull out alongside it, instead of snapping back to the edge first.
    _carry(offsets) {
        const switchData = this._animation._switchData;
        if (!offsets.size || !switchData || !St.Settings.get().enable_animations)
            return;
        const property = this._vertical() ? 'translation_y' : 'translation_x';
        for (const group of switchData.monitors) {
            const offset = offsets.get(group.index);
            if (!offset)
                continue;
            const container = group._container;
            container[property] = offset;
            container.ease({
                [property]: 0,
                duration: SWITCH_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
            container.get_transition(property.replace('_', '-'))?.set_cubic_bezier_progress(...DECELERATE);
        }
    }

    // GNOME activates a released swipe's workspace only once its ease completes, which now
    // takes SWITCH_TIME, so a shortcut meanwhile moved from the workspace the swipe left.
    // Activate it as the fingers lift instead; the ease carries on and finds it active.
    _commit(endProgress) {
        const workspace = this._animation._switchData?.baseMonitorGroup?.findClosestWorkspace(endProgress);
        if (!workspace || workspace.active)
            return;
        this._committing = true;
        try {
            workspace.activate(global.get_current_time());
        } finally {
            this._committing = false;
        }
    }

    _releaseSwipeInput(switchData, endProgress) {
        const animation = this._animation;
        if (!switchData?.gestureActivated || animation._switchData !== switchData || this._swipeRelease)
            return;
        const release = this._swipeRelease = {switchData, endProgress, groups: new Set(switchData.monitors)};
        for (const group of release.groups) {
            group.connectObject('destroy', () => {
                release.groups.delete(group);
                if (!release.groups.size)
                    this._clearSwipeRelease();
            }, this);
            Shell.util_set_hidden_from_pick(group, true);
            group.queue_relayout();
        }
        if (animation._grab) {
            Main.popModal(animation._grab);
            animation._grab = null;
        }
    }

    _restoreSwipeInput() {
        const release = this._swipeRelease;
        if (!release)
            return;
        const animation = this._animation;
        if (animation._switchData === release.switchData && !animation._grab)
            animation._grab = Main.pushModal(global.stage, {actionMode: Shell.ActionMode.NORMAL});
        this._clearSwipeRelease();
    }

    _clearSwipeRelease() {
        const release = this._swipeRelease;
        this._swipeRelease = null;
        if (this._settle?.switchData === release.switchData)
            this._settle = null;
        for (const group of release.groups) {
            group.disconnectObject(this);
            Shell.util_set_hidden_from_pick(group, false);
            group.queue_relayout();
        }
    }

    // While a released swipe eases, GNOME switches workspaces without animating, then its ease
    // completes by activating the swipe's workspace again, undoing a shortcut or Super+3. Ease
    // to the newly active workspace instead, dropping GNOME's completion.
    _redirect() {
        const animation = this._animation;
        const switchData = animation._switchData;
        if (this._committing || !switchData?.gestureActivated || this._tracker._state === SCROLLING ||
            switchData === this._bumpData)
            return;
        if (this._settle?.switchData === switchData)
            this._settle = null;
        const workspace = global.workspace_manager.get_active_workspace();
        const groups = switchData.monitors;
        for (const group of groups)
            group.remove_transition('progress');
        // A workspace the swipe didn't lay out, such as a new one, gets no animation.
        if (!groups.every(group => group._workspaceGroups.some(g => g.workspace === workspace))) {
            animation._finishWorkspaceSwitch(switchData);
            return;
        }
        const release = this._swipeRelease;
        if (release?.switchData === switchData)
            release.endProgress = switchData.baseMonitorGroup.getWorkspaceProgress(workspace);
        const finish = () => {
            if (animation._switchData === switchData)
                animation._finishWorkspaceSwitch(switchData);
        };
        for (const group of groups) {
            group.ease_property('progress', group.getWorkspaceProgress(workspace), {
                duration: SWITCH_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: group === switchData.baseMonitorGroup ? finish : undefined,
            });
        }
        this._retimeSwitch(SWITCH_TIME);
    }

    // Finishes an edge release's switch as GNOME's ease would on completion.
    _endSettle() {
        const settle = this._settle;
        this._settle = null;
        const animation = this._animation;
        if (!settle || animation._switchData !== settle.switchData)
            return;
        const {switchData, endProgress} = settle;
        // Removing the eases skips their onComplete, which would finish a later switch.
        for (const group of switchData.monitors)
            group.remove_transition('progress');
        const workspace = switchData.baseMonitorGroup.findClosestWorkspace(endProgress);
        if (!workspace.active)
            workspace.activate(global.get_current_time());
        animation._finishWorkspaceSwitch(switchData);
    }

    // Like the edge of a swipe: the workspace slides toward the missing one, then springs back.
    // It starts from any pull still left by the previous one.
    _bump(forward, offsets) {
        const animation = this._animation;
        if (animation._switchData || !St.Settings.get().enable_animations)
            return;
        animation._swipeTracker.enabled = false;
        animation._prepareWorkspaceSwitch([global.workspace_manager.get_active_workspace_index()]);
        const switchData = this._bumpData = animation._switchData;
        switchData.inProgress = true;
        const groups = switchData.monitors;
        for (const [i, group] of groups.entries()) {
            const length = BUMP_RATIO * this._monitorLength(group._monitor);
            let property = 'translation_x';
            let offset = forward ? -length : length;
            if (this._vertical())
                property = 'translation_y';
            else if (group.get_text_direction() === Clutter.TextDirection.RTL)
                offset = -offset;
            const container = group._container;
            container[property] = offsets.get(group.index) ?? 0;
            container.ease({
                [property]: offset,
                duration: BUMP_OUT_DURATION,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: () => {
                    container.ease({
                        [property]: 0,
                        duration: CONTINUOUS_ANIMATION_DURATION,
                        mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                        onStopped: i === 0 ? () => this._endBump() : undefined,
                    });
                    container.get_transition(property.replace('_', '-'))
                        ?.set_cubic_bezier_progress(...FAST_OUT_SLOW_IN);
                },
            });
        }
    }

    _endBump() {
        const switchData = this._bumpData;
        if (!switchData)
            return;
        this._bumpData = null;
        const animation = this._animation;
        // Something else, such as the overview, may have finished it already.
        if (animation._switchData === switchData)
            animation._finishWorkspaceSwitch(switchData);
        animation._swipeTracker.enabled = !Main.overview.visible;
    }

    _resetGesture() {
        // How far the fingers are past the edge, in swipe progress.
        this._stretch = 0;
        this._overshoot = 0;
    }

    // Returns false to leave the step to GNOME.
    _update(step) {
        if (!Number.isFinite(step))
            return true;
        const tracker = this._tracker;
        if (tracker._state !== SCROLLING)
            return false;
        const padding = this._padding();
        if (!padding)
            return false;
        const stretch = this._stretch = this._stepPastEdge(tracker, this._stretch, step);
        // Leave a previous gesture's spring-back running until this one pulls on the edge.
        if (stretch || this._overshoot)
            this._setOvershoot(this._rubberBand(stretch, padding), padding);
        tracker.emit('update', tracker._progress);
        return true;
    }

    // Moves the tracker as GNOME would, clamped to the workspaces, and returns how far past the
    // first or last one the fingers now are. Past an edge they first take up the stretch, then
    // move the workspaces.
    _stepPastEdge(tracker, stretch, step) {
        const points = tracker._snapPoints;
        const target = tracker._progress + stretch + step;
        const [lower, upper] = tracker._getBounds(tracker._initialProgress);
        tracker._progress = Math.clamp(target, lower, upper);
        if (target < lower && lower === points[0])
            return target - lower;
        if (target > upper && upper === points.at(-1))
            return target - upper;
        return 0;
    }

    _resetViewGesture() {
        this._viewStretch = 0;
        this._viewOvershoot = 0;
        this._viewRevealDistance = 0;
    }

    get clearAllState() {
        return this._clearAllState;
    }

    _desksOverview() {
        return this._extension?._features?.get('desks')?._overview;
    }

    _clearAllDistance() {
        return this._vertical() ? 0 : this._desksOverview()?.clearAllRevealDistance ?? 0;
    }

    _setClearAllState(state) {
        if (this._clearAllState === state)
            return;
        this._clearAllState = state;
        this._desksOverview()?.syncClearAll();
    }

    stepClearAll(direction) {
        const tracker = this._viewTracker;
        if (!tracker || tracker._state === SCROLLING)
            return false;
        const distance = this._clearAllDistance();
        const scroll = this._workspacesDisplay()._scrollAdjustment;
        if (!distance || scroll.value !== 0 || scroll.get_transition('value') ||
            global.workspace_manager.get_active_workspace_index() !== 0)
            return false;
        if (direction > 0)
            return this.dismissClearAll();
        if (this._clearAllState === 'open') {
            const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
            this._bumpView(rtl, distance);
        } else if (this._clearAllState !== 'opening') {
            this._easeClearAll(distance, false);
        }
        return true;
    }

    dismissClearAll() {
        if (!this._clearAllState)
            return false;
        if (this._clearAllState !== 'closing')
            this._easeClearAll(0, false);
        return true;
    }

    resetClearAll() {
        if (!this._clearAllState)
            return;
        this._resetViewGesture();
        this._setClearAllState(null);
        for (const view of this._views()) {
            view.remove_transition('translation-x');
            view.translation_x = 0;
        }
    }

    _viewClearAllOffset(view, distance) {
        return view.get_text_direction() === Clutter.TextDirection.RTL ? -distance : distance;
    }

    _easeClearAll(distance, spring) {
        const state = distance ? 'opening' : spring ? 'returning' : 'closing';
        const primary = this._primaryView();
        if (!primary) {
            this.resetClearAll();
            return;
        }
        this._setClearAllState(state);
        // Drive completion from the primary view, after moving the other views in
        // case transitions complete inline (disabled animations or a no-op).
        for (const view of [...this._views().filter(view => view !== primary), primary]) {
            view.ease({
                translation_x: this._viewClearAllOffset(view, distance),
                duration: spring ? CONTINUOUS_ANIMATION_DURATION : DESK_SCROLL_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: view === primary ? () => {
                    if (this._clearAllState === state)
                        this._setClearAllState(distance ? 'open' : null);
                } : undefined,
            });
            const transition = view.get_transition('translation-x');
            if (transition && spring)
                transition.set_cubic_bezier_progress(...FAST_OUT_SLOW_IN);
            else if (transition)
                setTimelineBezier(transition, ...STANDARD);
        }
    }

    _beginViewGesture() {
        this._resetViewGesture();
        if (this._viewTracker._state !== SCROLLING || !this._clearAllState)
            return;
        const primary = this._primaryView();
        const pitch = primary && this._viewLength(primary);
        const distance = this._clearAllDistance();
        if (this._viewTracker._progress !== 0 || !pitch || !distance) {
            this.resetClearAll();
            return;
        }
        const pull = Math.max(0, this._viewClearAllOffset(primary, primary.translation_x));
        // Recover the finger position when taking over a running spring or bump.
        const excess = Math.max(0, (pull - distance) / pitch);
        this._viewStretch = -(Math.min(pull, distance) / pitch +
            EDGE_PADDING_RATIO * excess / (RUBBER_BAND_FRICTION * Math.max(Number.EPSILON, EDGE_PADDING_RATIO - excess)));
        this._viewOvershoot = -pull / pitch;
        this._viewRevealDistance = distance;
        for (const view of this._views())
            view.remove_transition('translation-x');
        this._setClearAllState('pull');
    }

    // The overview's swipe, where a workspace is one unit of progress, so the padding is a
    // share of one.
    _updateView(step) {
        if (!Number.isFinite(step))
            return true;
        const tracker = this._viewTracker;
        if (tracker._state !== SCROLLING)
            return false;
        const stretch = this._viewStretch = this._stepPastEdge(tracker, this._viewStretch, step);
        if (stretch || this._viewOvershoot || this._clearAllState === 'pull') {
            const primary = stretch < 0 ? this._primaryView() : null;
            const pitch = primary && this._viewLength(primary);
            if (pitch && !this._viewRevealDistance)
                this._viewRevealDistance = this._clearAllDistance();
            const distance = pitch ? this._viewRevealDistance : 0;
            const reveal = distance ? Math.min(-stretch * pitch, distance) : 0;
            const overshoot = distance
                ? this._rubberBand(Math.min(0, stretch + distance / pitch), EDGE_PADDING_RATIO)
                : this._rubberBand(stretch, EDGE_PADDING_RATIO);
            this._viewOvershoot = distance ? overshoot - reveal / pitch : overshoot;
            if (distance || this._clearAllState === 'pull')
                this._setClearAllState(distance ? 'pull' : null);
            const vertical = this._vertical();
            const property = vertical ? 'translation_y' : 'translation_x';
            for (const view of this._views()) {
                view.remove_transition(property.replace('_', '-'));
                const offset = reveal - overshoot * this._viewLength(view);
                view[property] = vertical ? offset : this._viewClearAllOffset(view, offset);
            }
        }
        tracker.emit('update', tracker._progress);
        return true;
    }

    _resetGridGesture() {
        this._gridStretch = 0;
        this._gridOvershoot = 0;
    }

    // The app grid's page swipe, where a page is one unit of progress. Past the first or last
    // page the grid slides inside its scroll view, which clips it, leaving a gap at the edge.
    _updateGrid(step) {
        if (!Number.isFinite(step))
            return true;
        const tracker = this._gridTracker;
        if (tracker._state !== SCROLLING)
            return false;
        const stretch = this._gridStretch = this._stepPastEdge(tracker, this._gridStretch, step);
        if (stretch || this._gridOvershoot) {
            const overshoot = this._gridOvershoot = this._rubberBand(stretch, EDGE_PADDING_RATIO);
            const grid = this._appGrid()._grid;
            let offset = -overshoot * grid.allocation.get_width();
            if (grid.get_text_direction() === Clutter.TextDirection.RTL)
                offset = -offset;
            grid.remove_transition('translation-x');
            grid.translation_x = offset;
        }
        tracker.emit('update', tracker._progress);
        return true;
    }

    _endGrid(velocity, distance, isTouchpad) {
        return this._gridOvershoot !== 0 &&
            this._releaseEdge(this._gridTracker, velocity, distance, isTouchpad, [this._appGrid()._grid]);
    }

    _endView(velocity, distance, isTouchpad) {
        const tracker = this._viewTracker;
        const fling = velocity <= -(isTouchpad ? TOUCHPAD_FLING_THRESHOLD : TOUCH_FLING_THRESHOLD);
        const revealDistance = this._viewStretch < 0 || this._clearAllState === 'pull'
            ? this._viewRevealDistance
            : fling && tracker._progress === 0 ? this._clearAllDistance() : 0;
        if (revealDistance && tracker._progress === 0) {
            const primary = this._primaryView();
            const pulled = primary && -this._viewStretch * this._viewLength(primary);
            const reveal = !tracker._cancelled && (pulled >= revealDistance / 2 || fling);
            return this._releaseEdge(tracker, velocity, distance, isTouchpad, [],
                () => this._easeClearAll(reveal ? revealDistance : 0, true), tracker._cancelled ? undefined : 0);
        }
        return this._viewOvershoot !== 0 && this._releaseEdge(tracker, velocity, distance, isTouchpad, this._views());
    }

    // The overview's workspace strips that scroll between workspaces, one per monitor showing
    // them; a secondary monitor showing only its own workspace has nothing to pull.
    _views() {
        return (this._workspacesDisplay()._workspacesViews ?? [])
            .map(view => view._workspacesView ?? view)
            .filter(view => view._workspaces?.length);
    }

    _primaryView() {
        const display = this._workspacesDisplay()._workspacesViews?.[Main.layoutManager.primaryIndex];
        return display?._workspacesView ?? display;
    }

    // One workspace's length along the layout in a strip.
    _viewLength(view) {
        const [workspace] = view._workspaces;
        return workspace ? (this._vertical() ? workspace.allocation.get_height() : workspace.allocation.get_width()) : 0;
    }

    // Eases an actor back from the edge as ChromeOS does once nothing pulls on it.
    _springBack(actor, translationX = 0) {
        actor.ease({
            translation_x: translationX,
            translation_y: 0,
            duration: CONTINUOUS_ANIMATION_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
        for (const property of ['translation-x', 'translation-y'])
            actor.get_transition(property)?.set_cubic_bezier_progress(...FAST_OUT_SLOW_IN);
    }

    // Ends a swipe held past an edge, which GNOME would end as if from inside it: the pulled
    // actors spring back while GNOME eases back to the edge workspace over the same duration,
    // keeping them on screen meanwhile. Returns false to leave the end to GNOME.
    _releaseEdge(tracker, velocity, distance, isTouchpad, actors, settle = null, target = undefined) {
        if (tracker._state !== SCROLLING || !tracker.enabled ||
            (tracker._allowedModes & Main.actionMode) === 0)
            return false;
        const endProgress = target ?? tracker._getEndProgress(velocity, distance, isTouchpad);
        for (const actor of actors)
            this._springBack(actor);
        settle?.();
        tracker._reset();
        this._edgeRelease = true;
        tracker.emit('end', CONTINUOUS_ANIMATION_DURATION, endProgress);
        this._edgeRelease = false;
        return true;
    }

    _rubberBand(stretch, padding) {
        return rubberBand(stretch, padding);
    }

    _end(velocity, distance, isTouchpad) {
        return this._overshoot !== 0 && this._releaseEdge(this._tracker, velocity, distance,
            isTouchpad, this._groups().map(group => group._container));
    }

    _groups() {
        return this._animation._switchData?.monitors ?? [];
    }

    _vertical() {
        return global.workspace_manager.layout_rows === -1;
    }

    _monitorLength(monitor) {
        return this._vertical() ? monitor.height : monitor.width;
    }

    // The edge padding in swipe progress, where 1 is one workspace.
    _padding() {
        const group = this._animation._switchData?.baseMonitorGroup;
        if (!group)
            return 0;
        const padding = EDGE_PADDING_RATIO * this._monitorLength(group._monitor) / group.baseDistance;
        return Number.isFinite(padding) && padding > 0 ? padding : 0;
    }

    // Moves the workspaces as MonitorGroup's progress setter would, by each monitor's padding.
    _setOvershoot(overshoot, padding) {
        const valid = Number.isFinite(overshoot) && Number.isFinite(padding) && padding > 0;
        this._overshoot = valid ? overshoot : 0;
        for (const group of this._groups()) {
            const distance = valid ? overshoot / padding * EDGE_PADDING_RATIO * this._monitorLength(group._monitor) : 0;
            const offset = Number.isFinite(distance) ? distance : 0;
            const container = group._container;
            container.remove_transition('translation-x');
            container.remove_transition('translation-y');
            if (this._vertical())
                container.translation_y = -offset;
            else if (group.get_text_direction() === Clutter.TextDirection.RTL)
                container.translation_x = offset;
            else
                container.translation_x = -offset;
        }
    }

    disable() {
        if (this._baseDistanceDescriptor) {
            Object.defineProperty(MonitorGroup.prototype, 'baseDistance', this._baseDistanceDescriptor);
            this._baseDistanceDescriptor = null;
        }
        const tracker = this._tracker;
        tracker.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        Main.overview.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this.resetClearAll();
        delete tracker._updateGesture;
        delete tracker._endGesture;
        tracker.allowLongSwipes = this._longSwipes;
        const animation = this._animation;
        delete animation.animateSwitch;
        const release = this._swipeRelease;
        // Finish the slide so an open menu keeps its grab.
        if (release && animation._switchData === release.switchData) {
            const {switchData, endProgress} = release;
            for (const group of switchData.monitors)
                group.remove_transition('progress');
            this._commit(endProgress);
            animation._finishWorkspaceSwitch(switchData);
        }
        if (this._swipeRelease)
            this._clearSwipeRelease();
        this._settle = null;
        for (const name of WORKSPACE_BINDINGS)
            Main.wm.setCustomKeybindingHandler(name, BINDING_MODES, Main.wm._showWorkspaceSwitcher.bind(Main.wm));
        this._endBump();
        for (const group of this._groups()) {
            group._container.remove_all_transitions();
            group._container.translation_x = 0;
            group._container.translation_y = 0;
        }
        Main.layoutManager.uiGroup.remove_style_class_name('chromeos-workspace-wall');
        const overviewTracker = this._overviewTracker;
        overviewTracker.disconnectObject(this);
        delete overviewTracker._updateGesture;
        const grid = this._appGrid();
        grid.remove_transition('translation-y');
        grid.translation_y = 0;
        const workspaces = this._workspacesDisplay();
        workspaces.remove_transition('scale-x');
        workspaces.remove_transition('scale-y');
        workspaces.scale_x = workspaces.scale_y = 1;
        const viewTracker = this._viewTracker;
        viewTracker.disconnectObject(this);
        delete viewTracker._updateGesture;
        delete viewTracker._endGesture;
        for (const view of this._views()) {
            view.remove_transition('translation-x');
            view.remove_transition('translation-y');
            view.translation_x = view.translation_y = 0;
        }
        const gridTracker = this._gridTracker;
        gridTracker.disconnectObject(this);
        delete gridTracker._updateGesture;
        delete gridTracker._endGesture;
        const appGrid = this._appGrid()._grid;
        appGrid.remove_transition('translation-x');
        appGrid.translation_x = 0;
        this._gridTracker = null;
        this._viewTracker = null;
        this._overviewTracker = null;
        this._tracker = null;
        this._animation = null;
    }
}

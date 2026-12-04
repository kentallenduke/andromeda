import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {WorkspaceGroup} from 'resource:///org/gnome/shell/ui/workspaceAnimation.js';

import {isHiddenPlayerWindow} from '../lib/hiddenWindows.js';
import {DECELERATE, SWITCH_TIME} from './workspaceWall.js';

const loggedMissing = new Set();

// Where a replaced switch continues from. Desks added or removed since the remembered frame
// move that place with its desk, and it stays inside the strip: past the last desk there is no
// workspace, and stock's progress -> adjustment binding sets NaN on every frame up there.
function resumedProgress(position, start, points) {
    if (!position)
        return start;
    const progress = position.progress + (start - position.anchor);
    return Number.isFinite(progress) ? Math.max(Math.min(...points), Math.min(Math.max(...points), progress)) : start;
}

export class DesksAnimation {
    constructor() {
        this._run = null;
    }

    enable() {
        this._enabled = true;
        this._resume = null;
        this._resumeIdle = 0;
        this._controller = Main.wm._workspaceAnimation;
        this._injections = new InjectionManager();
        const prototype = this._controller && Object.getPrototypeOf(this._controller);
        // animateSwitch is the keyboard/programmatic entry point. Gestures call
        // prepare/update/end directly, so none of their tracking needs an override.
        for (const name of ['animateSwitch', 'cancelSwitchAnimation', '_prepareWorkspaceSwitch', '_finishWorkspaceSwitch']) {
            if (typeof prototype?.[name] === 'function')
                continue;
            if (!loggedMissing.has(name)) {
                loggedMissing.add(name);
                console.warn(`Andromeda desks: missing ${name}; skipping switch animation`);
            }
            return;
        }
        const feature = this;
        this._injections.overrideMethod(WorkspaceGroup.prototype, '_shouldShowWindow', original => function (window) {
            return (!feature._enabled || !isHiddenPlayerWindow(window)) && original.call(this, window);
        });
        this._injections.overrideMethod(prototype, 'animateSwitch', original => function (...args) {
            if (!feature._enabled || this !== feature._controller)
                return original.apply(this, args);
            return feature._animate(original, ...args);
        });
        // Mutter cancels before starting a replacement switch. Remember the visible
        // position before stock destroys the groups; a lone kill expires at idle.
        this._injections.overrideMethod(prototype, 'cancelSwitchAnimation', original => function (...args) {
            if (feature._enabled && this === feature._controller)
                feature._rememberProgress();
            return original.apply(this, args);
        });
        this._injections.overrideMethod(prototype, '_finishWorkspaceSwitch', original => function (data) {
            const ours = feature._enabled && this === feature._controller && feature._run?.data === data;
            if (ours)
                feature._stop();
            const result = original.call(this, data);
            // kill-switch-workspace completes the WM operation itself, so do not
            // invoke our onComplete when stock or Mutter finishes the switch.
            if (ours)
                this._swipeTracker.enabled = true;
            return result;
        });
        Main.layoutManager.connectObject('monitors-changed', () => {
            this._clearResume();
            this._complete();
        }, this);
        St.Settings.get().connectObject(
            'notify::enable-animations', settings => {
                if (!settings.enable_animations)
                    this._complete();
            },
            'notify::slow-down-factor', settings => {
                if (settings.slow_down_factor <= 0)
                    this._complete();
            }, this);
    }

    _animate(original, from, to, direction, onComplete) {
        const controller = this._controller;
        // Also handle direct successive calls, without Mutter's cancel signal.
        let movingWindow = controller.movingWindow;
        if (this._run)
            this._rememberProgress();
        const resume = this._resume;
        this._clearResume();
        this._complete();
        const fromWorkspace = global.workspace_manager.get_workspace_by_index(from);
        const toWorkspace = global.workspace_manager.get_workspace_by_index(to);
        // A repeated move-and-follow sets movingWindow before Mutter cancels the
        // old switch; stock finish clears it. Keep it only for its new destination.
        if (!movingWindow && resume?.movingWindow && resume.movingWorkspace === toWorkspace)
            movingWindow = resume.movingWindow;
        controller.movingWindow = movingWindow;
        if (controller._switchData || !fromWorkspace || !toWorkspace || from === to ||
            global.workspace_manager.layout_rows === -1 ||
            ![Meta.MotionDirection.LEFT, Meta.MotionDirection.RIGHT].includes(direction))
            return original.call(controller, from, to, direction, onComplete);

        const settings = St.Settings.get();
        if (!settings.enable_animations || settings.slow_down_factor <= 0) {
            controller.movingWindow = null;
            onComplete();
            controller._swipeTracker.enabled = true;
            return;
        }
        controller._swipeTracker.enabled = false;
        // Like a gesture, lay out every desk. Stock keeps movingWindow in its
        // stationary sticky group while the workspace groups slide underneath.
        controller._prepareWorkspaceSwitch();
        const data = controller._switchData;
        const groups = data?.monitors ?? [];
        const primary = groups.find(group => group.index === Main.layoutManager.primaryIndex);
        if (!primary || !groups.every(group => [fromWorkspace, toWorkspace].every(workspace =>
            group._workspaceGroups?.some(g => g.workspace === workspace)))) {
            if (data)
                controller._finishWorkspaceSwitch(data);
            controller.movingWindow = movingWindow;
            return original.call(controller, from, to, direction, onComplete);
        }
        data.inProgress = true;
        // WorkspaceWall must not retime these already configured transitions.
        data._andromedaDesksAnimation = true;
        const run = this._run = {data, onComplete, to: toWorkspace};
        for (const group of groups) {
            const position = resume?.from === fromWorkspace ? resume.monitors.get(group.index) : null;
            group.progress = resumedProgress(position, group.getWorkspaceProgress(fromWorkspace), group.getSnapPoints());
            // Keep any unfinished WorkspaceWall carry alongside the desk motion.
            if (position?.offset) {
                const container = group._container;
                container.translation_x = position.offset;
                container.ease({
                    translation_x: 0,
                    duration: SWITCH_TIME,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
                container.get_transition('translation-x')?.set_cubic_bezier_progress(...DECELERATE);
            }
        }
        // Finish on the primary, last: an unmapped actor can complete an ease
        // synchronously and stock finish destroys every monitor group.
        for (const group of [...groups.filter(g => g !== primary), primary]) {
            group.ease_property('progress', group.getWorkspaceProgress(toWorkspace), {
                duration: SWITCH_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: group === primary ? () => {
                    if (this._run === run)
                        this._complete();
                } : undefined,
            });
            if (this._run !== run)
                return;
            // ease_property applies Shell's slow-down factor once.
            group.get_transition('progress')?.set_cubic_bezier_progress(...DECELERATE);
        }
    }

    _rememberProgress() {
        this._clearResume();
        const run = this._run;
        if (!run)
            return;
        this._resume = {from: run.to,
            movingWindow: this._controller.movingWindow,
            movingWorkspace: this._controller.movingWindow?.get_workspace(),
            // The anchor is the place of the desk the next switch starts from.
            monitors: new Map(run.data.monitors.map(group => [group.index, {progress: group.progress,
                anchor: group._workspaceGroups?.some(g => g.workspace === run.to) ? group.getWorkspaceProgress(run.to) : NaN,
                offset: group._container.translation_x}]))};
        this._resumeIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._resumeIdle = 0;
            this._resume = null;
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearResume() {
        if (this._resumeIdle)
            GLib.Source.remove(this._resumeIdle);
        this._resumeIdle = 0;
        this._resume = null;
    }

    _stop() {
        const run = this._run;
        if (!run)
            return;
        this._run = null;
        // Removing a transition skips onComplete. Settle the shared overview
        // adjustment before stock destroys its bindings with the monitor groups.
        const active = global.workspace_manager.get_active_workspace_index();
        for (const group of run.data.monitors) {
            group.remove_transition('progress');
            if (group._workspacesAdjustment)
                group._workspacesAdjustment.value = active;
        }
    }

    _complete() {
        const run = this._run;
        if (!run)
            return;
        const controller = this._controller;
        this._stop();
        controller._finishWorkspaceSwitch(run.data);
        run.onComplete();
        controller._swipeTracker.enabled = true;
    }

    disable() {
        this._enabled = false;
        this._clearResume();
        this._complete();
        Main.layoutManager.disconnectObject(this);
        St.Settings.get().disconnectObject(this);
        this._injections.clear();
        this._injections = this._controller = null;
    }
}

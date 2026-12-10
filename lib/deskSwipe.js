// Spec 12 Rev 71: follow the desk that fills most of the base monitor during a swipe.
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export class DeskSwipeFollower {
    constructor(onChange) {
        this._onChange = onChange;
    }

    enable() {
        this._animation = this._swipe = null;
        const animation = Main.wm._workspaceAnimation;
        this._tracker = animation?._swipeTracker;
        if (this._tracker) {
            this._animation = animation;
            this._tracker.connectObject(
                'update', (_tracker, progress) => this._follow(progress),
                'end', (_tracker, _duration, endProgress) => this._follow(endProgress), this);
        }
        global.workspace_manager.connectObject('active-workspace-changed', () => { this._swipe = null; }, this);
    }

    _follow(progress) {
        const data = this._animation._switchData;
        if (!data?.baseMonitorGroup) {
            // With animations off, stock finishes the switch inside its own end handler, before this one.
            // A cancel then activates nothing, so drop the override here and refresh.
            if (this._swipe) {
                this._swipe = null;
                this._onChange();
            }
            return;
        }
        const index = data.baseMonitorGroup.findClosestWorkspace(progress).index();
        if (this._swipe?.data === data && this._swipe.index === index)
            return;
        this._swipe = {data, index};
        this._onChange();
    }

    get index() {
        if (this._swipe && this._swipe.data === this._animation._switchData)
            return this._swipe.index;
        this._swipe = null;
        return global.workspace_manager.get_active_workspace_index();
    }

    disable() {
        this._tracker?.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        this._tracker = this._animation = this._swipe = null;
    }
}

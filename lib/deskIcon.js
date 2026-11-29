import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

export const DeskIcon = GObject.registerClass(
class DeskIcon extends St.Icon {
    _init(params) {
        super._init(params);
        this.connect('destroy', () => {
            if (this._scaleIdle)
                GLib.source_remove(this._scaleIdle);
            this._scaleIdle = 0;
        });
    }

    vfunc_resource_scale_changed() {
        // St.Icon can synchronously replace a cached texture and queue relayout
        // during Clutter's stage-view traversal, after allocation has finished.
        // Let St read the latest scale on the next main-loop iteration.
        if (this._scaleIdle)
            return;
        this._scaleIdle = GLib.idle_add(GLib.PRIORITY_HIGH_IDLE, () => {
            this._scaleIdle = 0;
            super.vfunc_resource_scale_changed();
            return GLib.SOURCE_REMOVE;
        });
    }
});

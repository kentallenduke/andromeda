import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {BoxPointer} from 'resource:///org/gnome/shell/ui/boxpointer.js';

export class WindowMenuAnchor {
    constructor() {
        this._manager = null;
        this._originalShow = null;
    }

    enable() {
        if (this._manager)
            return;
        const manager = Main.wm._windowMenuManager;
        const original = manager.showWindowMenuForWindow;
        this._manager = manager;
        this._originalShow = original;
        const fix = this;
        this._open = BoxPointer.prototype.open;
        const open = this._open;
        BoxPointer.prototype.open = function (...args) {
            const source = this._sourceActor;
            if (!fix._manager || !source?.mapped || source.has_allocation())
                return open.apply(this, args);
            if (Main.panel.contains(source)) {
                // Mutter allocates the newest queued root first. If the button has moved,
                // stock would read its stale extents before the panel's layout runs.
                const {x1, y1, x2, y2} = source.allocation;
                if (Number.isFinite(x1) && Number.isFinite(y1) && Number.isFinite(x2) && Number.isFinite(y2)) {
                    const {panelBox} = Main.layoutManager;
                    // Match Mutter's shallow relayout, including its fixed origin.
                    const [positioned, x, y] = panelBox.get_fixed_position();
                    panelBox.allocate_preferred_size(positioned ? x : 0, positioned ? y : 0);
                    if (source.has_allocation())
                        return open.apply(this, args);
                }
            }
            // Ensure the source's allocation before stock reads its transformed extents.
            source.get_allocation_box();
            const result = open.apply(this, args);
            // That relayout ran while this popup was still hidden and dropped the one
            // setPosition queued, so a reopened popup kept its old place (the desktop
            // menu at the previous click). Queue it again now that it is shown.
            this.queue_relayout();
            return result;
        };
        this._reposition = BoxPointer.prototype._reposition;
        const reposition = this._reposition;
        this._laters = new Map();
        BoxPointer.prototype._reposition = function (box, ...args) {
            if (!fix._manager)
                return reposition.call(this, box, ...args);
            // A session mode change re-adds every panel indicator. If an open
            // popup is allocated before its re-added source, the source's
            // extents are NaN and stock allocates the popup at NaN. Keep the
            // last position (and the extents _updateFlip reads next) and retry
            // once the source has its allocation.
            const source = this._sourceActor;
            if (!source)
                return reposition.call(this, box, ...args);
            const finite = rect => rect && [rect.get_x(), rect.get_y(), rect.get_width(), rect.get_height()]
                .every(Number.isFinite);
            // Mutter 51.2 warns for a never-allocated actor and returns an empty
            // rect where 51.1 returned NaN: read the stored box, which forces no
            // layout, before asking for the extents.
            if (source.allocation.is_initialized() && finite(source.get_transformed_extents()))
                return reposition.call(this, box, ...args);
            // A first-open source has no cached extents yet. Passing it to
            // stock poisoned the entire box, then its DrawingArea and Bin.
            // Give _updateFlip a finite placeholder until the source is ready.
            if (!this._workArea) {
                const index = Main.layoutManager.findIndexForActor(this._sourceActor);
                this._workArea = Main.layoutManager.getWorkAreaForMonitor(
                    index < 0 ? Main.layoutManager.primaryIndex : index);
            }
            if (!finite(this._sourceExtents)) {
                this._sourceExtents = new Graphene.Rect();
                this._sourceExtents.init(this._workArea.x, this._workArea.y, 0, 0);
            }
            const {x1, y1} = this.allocation;
            box.set_origin(Number.isFinite(x1) ? x1 : 0, Number.isFinite(y1) ? y1 : 0);
            if (fix._laters.has(this))
                return undefined;
            fix._laters.set(this, global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                fix._laters.delete(this);
                this.disconnectObject(fix);
                this.queue_relayout();
                return false;
            }));
            this.connectObject('destroy', () => {
                global.compositor.get_laters().remove(fix._laters.get(this));
                fix._laters.delete(this);
            }, fix);
            return undefined;
        };
        // stock: ui/windowMenu.js WindowMenuManager
        manager.showWindowMenuForWindow = function (window, type, rect) {
            if (fix._manager === manager && type === Meta.WindowMenuType.WM &&
                Main.sessionMode.hasWmMenus) {
                // BoxPointer reads transformed extents before ensuring allocation.
                // Allocate the hidden stock anchor before opening to avoid NaNs and nested relayout.
                const source = this._sourceActor;
                source.set_size(Math.max(1, rect.width), Math.max(1, rect.height));
                source.set_position(rect.x, rect.y);
                source.show();
                if (!source.has_allocation())
                    source.get_allocation_box();
            }
            return original.call(this, window, type, rect);
        };
    }

    disable() {
        if (!this._manager)
            return;
        this._manager.showWindowMenuForWindow = this._originalShow;
        BoxPointer.prototype.open = this._open;
        BoxPointer.prototype._reposition = this._reposition;
        for (const [pointer, id] of this._laters) {
            global.compositor.get_laters().remove(id);
            pointer.disconnectObject(this);
        }
        this._laters.clear();
        this._open = this._reposition = null;
        this._manager = null;
        this._originalShow = null;
    }
}

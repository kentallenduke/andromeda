import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import {stable} from './a11y.js';
import {DeskIcon} from './deskIcon.js';
import {followUpdateInk} from './updateIcons.js';

const mirrors = new Set();

export function notifyStatusOrderChanged(source) {
    for (const mirror of mirrors) {
        if (mirror._source === source)
            mirror._queueRebuild();
    }
}

// Keep the indicator groups, since their visibility and spacing also affect the pill.
export class StatusMirror {
    constructor(source) {
        this.actor = stable(new St.BoxLayout());
        this.actor.connect('destroy', () => this._onDestroy());
        this._source = source;
        this._watched = new Set();
        this._bindings = [];
        this._rebuildLater = 0;
        this._rebuild();
        mirrors.add(this);
    }

    _queueRebuild() {
        if (!this.actor || this._rebuildLater)
            return;
        this._rebuildLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._rebuildLater = 0;
            this._rebuild();
            return GLib.SOURCE_REMOVE;
        });
    }

    _watchChildren(source) {
        this._watched.add(source);
        const queue = () => this._queueRebuild();
        source.connectObject('child-added', queue, 'child-removed', queue, 'destroy', () => {
            this._watched.delete(source);
            if (source === this._source)
                this._source = null;
            queue();
        }, this);
    }

    _copy(source, target, visibility = source) {
        const icon = source._andromedaStatusIcon;
        if (icon) {
            // The wrapper owns visibility in the row and can be detached
            // before its static glyph is reinserted.
            this._watchChildren(source);
            return source.get_children().includes(icon) ? this._copy(icon, target, source) : null;
        }
        const properties = ['visible', 'style-class'];
        if (source instanceof St.Icon) {
            target = new DeskIcon({y_align: source.y_align, y_expand: source.y_expand});
            // Each bar can have different ink. Only bind the source GIcon for stock icons.
            if (source.has_style_class_name('andromeda-update-dot'))
                followUpdateInk(target, 'update');
            else
                properties.push('gicon');
            properties.push('fallback-gicon', 'icon-size', 'style');
        } else if (source instanceof St.Label) {
            target = new St.Label({y_align: source.y_align, y_expand: source.y_expand});
            properties.push('text', 'style');
        } else if (source._andromedaCreateStatusMirror) {
            target = source._andromedaCreateStatusMirror();
            properties.push('style');
        } else {
            this._watchChildren(source);
            const children = source.get_children().map(child => this._copy(child)).filter(Boolean);
            if (!target && !children.length)
                return null;
            target ??= stable(new St.BoxLayout({y_align: source.y_align, y_expand: source.y_expand,
                ...(source instanceof St.BoxLayout ? {orientation: source.orientation} : {})}));
            for (const child of children)
                target.add_child(child);
        }
        for (const property of properties) {
            if (property !== 'style-class' || source instanceof St.Widget) {
                const owner = property === 'visible' ? visibility : source;
                this._bindings.push(owner.bind_property(property, target, property, GObject.BindingFlags.SYNC_CREATE));
            }
        }
        return target;
    }

    _clear() {
        for (const source of this._watched)
            source.disconnectObject(this);
        this._watched.clear();
        for (const binding of this._bindings) {
            if (binding.dup_source() && binding.dup_target())
                binding.unbind();
        }
        this._bindings.length = 0;
    }

    _rebuild() {
        this._clear();
        this.actor.destroy_all_children();
        if (this._source)
            this._copy(this._source, this.actor);
    }

    _onDestroy() {
        mirrors.delete(this);
        if (this._rebuildLater)
            global.compositor.get_laters().remove(this._rebuildLater);
        this._rebuildLater = 0;
        this.actor = null;
        this._clear();
        this._source = null;
    }
}

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {stable} from './a11y.js';
import {RoundedBoxClip} from './roundedClip.js';

const ThumbnailLayout = GObject.registerClass(
class ThumbnailLayout extends Clutter.BinLayout {
    vfunc_allocate(container, box) {
        const [glyph, image] = container.get_children();
        glyph.allocate_align_fill(box, 0.5, 0.5, false, false);
        const texture = image.content?.get_texture();
        if (!texture) {
            image.allocate(box);
            return;
        }
        const width = texture.get_width(), height = texture.get_height();
        const zoom = Math.max(box.get_width() / width, box.get_height() / height);
        const w = Math.round(width * zoom), h = Math.round(height * zoom);
        const x = Math.round((box.x1 + box.x2 - w) / 2), y = Math.round((box.y1 + box.y2 - h) / 2);
        image.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + w, y2: y + h}));
    }
});

export function quickShareTileIcon(name) {
    return name === 'application-pdf-symbolic'
        ? Gio.content_type_get_symbolic_icon('application/pdf') : new Gio.ThemedIcon({name});
}

export function createQuickShareFileTile(tile, scale, resourceScale, thumbnailSize = 72, radius = 14) {
    const badge = tile.count > 1;
    const layout = new Clutter.BinLayout();
    const actor = stable(new St.Widget({layout_manager: layout,
        style_class: tile.thumbnail ? 'andromeda-notification-tile-frame andromeda-notification-tile-large'
            : 'andromeda-notification-tile-frame', y_align: Clutter.ActorAlign.START}));
    const gicon = tile.thumbnail ? tile.fallbackGicon ?? Gio.ThemedIcon.new('image-x-generic-symbolic') : tile.gicon;
    const glyph = new St.Icon({style_class: 'andromeda-notification-tile-glyph', gicon});
    if (tile.thumbnail) {
        const image = St.TextureCache.get_default().load_file_async(tile.gicon.get_file(), thumbnailSize, thumbnailSize, scale, resourceScale);
        const surface = stable(new St.Widget({style_class: 'andromeda-notification-file-tile',
            layout_manager: new ThumbnailLayout(), clip_to_allocation: true, x_expand: true, y_expand: true}));
        surface.add_effect(new RoundedBoxClip(Math.round(radius * scale), {local: true}));
        surface.add_child(glyph);
        surface.add_child(image);
        image.connectObject('notify::content', () => surface.queue_relayout(), surface);
        actor.add_child(surface);
    } else {
        if (badge) {
            actor.add_child(new St.Bin({style_class: 'andromeda-notification-file-tile andromeda-notification-tile-rear',
                x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.END}));
        }
        actor.add_child(stable(new St.Bin({child: glyph,
            style_class: badge ? 'andromeda-notification-file-tile andromeda-notification-tile-stacked'
                : 'andromeda-notification-file-tile', x_expand: true, y_expand: true,
            x_align: badge ? Clutter.ActorAlign.START : Clutter.ActorAlign.FILL,
            y_align: badge ? Clutter.ActorAlign.START : Clutter.ActorAlign.FILL})));
        if (badge) {
            actor.add_child(new St.Label({style_class: 'andromeda-notification-badge andromeda-notification-count-badge',
                text: tile.count > 99 ? '99+' : `${tile.count}`, accessible_name: `${tile.count} files`,
                x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.END}));
        }
    }
    return actor;
}

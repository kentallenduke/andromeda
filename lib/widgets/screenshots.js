import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {LocalFilesSource} from './localFiles.js';
import {localCardLayout, LocalCard, accessible, button, fileThumbnail, label, openUri} from './localWidget.js';
import {allocateMeter, widgetScale} from './systemDrawing.js';

// screenshot.js uses Shell's gettext domain, with home as the missing-dir fallback.
export function captureFolders() {
    return [[GLib.UserDirectory.DIRECTORY_PICTURES, 'Screenshots'],
        [GLib.UserDirectory.DIRECTORY_VIDEOS, 'Screencasts']].map(([kind, name]) =>
        Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_special_dir(kind) || GLib.get_home_dir(),
            GLib.dgettext('gnome-shell', name)])));
}

export function newestCaptures(records) {
    return records.filter(record => !record.directory && /^(image|video)\//u.test(record.mime))
        .sort((a, b) => b.modified - a.modified || a.uri.localeCompare(b.uri));
}

let shared = null;

export class ScreenshotsSource extends LocalFilesSource {
    _start() {
        this._cancellable = new Gio.Cancellable();
        this._folders = captureFolders();
        for (const folder of this._folders)
            this._monitor(folder, true);
        this.refresh();
    }

    _queue() {
        if (this._idle || !this._users.size) return;
        this._idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._idle = 0;
            this.refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    async refresh() {
        if (!this._users.size) return;
        if (this._reading) { this._pending = true; return; }
        const cancellable = this._cancellable, serial = this._serial;
        this._reading = true;
        this._pending = false;
        try {
            const batches = await Promise.all(this._folders.map(async folder => {
                try { return await this._directory(folder, cancellable, 0, {left: Infinity}); }
                catch (_) { return []; }
            }));
            if (cancellable.is_cancelled() || serial !== this._serial) return;
            this.records = newestCaptures(batches.flat()).slice(0, 120);
            this._emit();
        } finally {
            if (serial === this._serial) {
                this._reading = false;
                if (this._pending) this._queue();
            }
        }
    }

    _stop() {
        super._stop();
        this._reading = this._pending = false;
        this._folders = null;
        if (shared === this) shared = null;
    }
}

export const screenshotsSource = () => shared ??= new ScreenshotsSource();

export function captureGrid(width, height, scale, spans = null) {
    const gap = 8 * scale;
    const rows = (spans?.h ?? 2) >= 3 ? 2 : 1;
    const tileHeight = Math.max(0, (height - (rows - 1) * gap) / rows);
    const columns = rows === 1 ? Math.max(1, Math.round(width / Math.max(1, height * 1.6)))
        : Math.max(1, Math.floor((width + gap) / (tileHeight * 1.6 + gap)));
    const tileWidth = Math.max(0, rows === 1 ? (width - (columns - 1) * gap) / columns : Math.min(width, tileHeight * 1.6));
    return {columns, rows, tileWidth, tileHeight, gap, count: columns * rows};
}

const CaptureGrid = GObject.registerClass(
class CaptureGrid extends St.Widget {
    _init(makeTile, spans) {
        super._init({clip_to_allocation: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._makeTile = makeTile;
        this._spans = spans;
        this._records = [];
        this._count = 1;
        this.connect('destroy', () => {
            if (this._idle) GLib.source_remove(this._idle);
            this._idle = 0;
        });
    }

    update(records) {
        this._records = records;
        this.destroy_all_children();
        const shown = records.slice(0, this._count);
        shown.forEach((record, i) => this.add_child(this._makeTile(record,
            i === shown.length - 1 ? records.length - shown.length : 0)));
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const width = box.get_width(), height = box.get_height();
        const layout = captureGrid(width, height, widgetScale(), this._spans);
        const {tileHeight, gap, count} = layout;
        if (count !== this._count && !this._idle) {
            // Rebuilding thumbnails must happen outside allocation.
            this._idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._idle = 0;
                this._count = count;
                this.update(this._records);
                return GLib.SOURCE_REMOVE;
            });
        }
        const tiles = this.get_children();
        const columns = layout.rows === 1 ? Math.max(1, Math.min(layout.columns, tiles.length)) : layout.columns;
        const tileWidth = layout.rows === 1 ? Math.max(0, (width - (columns - 1) * gap) / columns) : layout.tileWidth;
        const left = Math.max(0, (width - columns * tileWidth - (columns - 1) * gap) / 2);
        tiles.forEach((tile, i) => allocateMeter(tile,
            left + i % columns * (tileWidth + gap), Math.floor(i / columns) * (tileHeight + gap), tileWidth, tileHeight));
    }
});

export const ScreenshotsWidget = GObject.registerClass(
class ScreenshotsWidget extends LocalCard {
    _init(context = {}) {
        super._init(context, 'Screenshots');
        this._grid = new CaptureGrid((record, more) => this._tile(record, more), context.noteItem);
        this.add_child(this._grid);
        this._cancellable = new Gio.Cancellable();
        this.connect('destroy', () => {
            this._cancellable.cancel();
        });
        this._update(context.preview ? Array.from({length: 4}, (_, i) => ({name: `Sample screenshot ${i + 1}`, sample: true})) : []);
    }

    containsInput(actor) { return this._grid.contains(actor) || super.containsInput(actor); }

    _watch() {
        if (this._context.preview) return;
        this._source = screenshotsSource();
        this._releases.push(this._source.ref(() => {
            if (this._alive) this._update(this._source.records);
        }));
    }

    _update(records) {
        this._body.destroy_all_children();
        this._grid.visible = records.length > 0;
        this._scroll.visible = !records.length;
        this.accessible_name = `Screenshots, ${records.length ? `${records.length} captures, latest ${records[0].name}` : 'No screenshots yet'}`;
        this._grid.update(records);
        if (records.length) return;
        this._empty('No screenshots yet');
        this._body.add_child(button('Take a screenshot', label('Take a screenshot'), () => Main.screenshotUI.open(), this._interactive));
    }

    _tile(record, more = 0) {
        const video = record.mime?.startsWith('video/');
        const surface = accessible(new St.Widget({layout_manager: new Clutter.BinLayout(),
            style_class: 'andromeda-widget-capture-tile', clip_to_allocation: true,
            x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.FILL}));
        const thumbnail = record.sample ? new St.Icon({icon_name: 'image-x-generic-symbolic', icon_size: 32})
            : fileThumbnail(record, 640, 12);
        if (!record.sample) {
            thumbnail.set_size(-1, -1);
            thumbnail.x_expand = thumbnail.y_expand = true;
            thumbnail.x_align = thumbnail.y_align = Clutter.ActorAlign.FILL;
        }
        surface.add_child(thumbnail);
        if (video) {
            const badge = accessible(new St.BoxLayout({style_class: 'andromeda-widget-capture-badge',
                style: 'margin: 8px;', x_expand: true, y_expand: true,
                x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.END}));
            badge.add_child(new St.Icon({icon_name: 'media-playback-start-symbolic', icon_size: 16}));
            if (record.duration) badge.add_child(label(record.duration, 'andromeda-widget-local-detail'));
            surface.add_child(badge);
        }
        if (more) {
            const chip = label(`+${more}`, 'andromeda-widget-capture-badge');
            // BinLayout honors actor alignment only on expanding children.
            chip.x_expand = chip.y_expand = true;
            chip.x_align = Clutter.ActorAlign.END;
            chip.y_align = Clutter.ActorAlign.END;
            chip.set_style('margin: 8px;');
            surface.add_child(chip);
        }
        const tile = button(record.name, surface, () => openUri(record.uri), this._interactive,
            'andromeda-widget-capture-button');
        tile._capture = record;
        tile.connect('key-press-event', (_actor, event) => {
            if (event.get_key_symbol() !== Clutter.KEY_Menu && !(event.get_key_symbol() === Clutter.KEY_F10 &&
                event.get_state() & Clutter.ModifierType.SHIFT_MASK)) return Clutter.EVENT_PROPAGATE;
            this.showThumbnailMenu(tile);
            return Clutter.EVENT_STOP;
        });
        return tile;
    }

    showThumbnailMenu(target) {
        if (!this._interactive) return false;
        const tile = this._grid.get_children().find(child => child.contains(target));
        if (!tile) return false;
        const record = tile._capture;
        const action = callback => () => { if (this._alive) return callback(); };
        this._context.showItemMenu?.(tile, null, [
            ['Open', 'document-open-symbolic', action(() => openUri(record.uri))],
            ['Copy', 'edit-copy-symbolic', action(() => this._copy(record))],
            ['Show in Files', 'folder-open-symbolic', action(() => this._showFile(record))],
            ['Delete', 'user-trash-symbolic', action(() => this._trash(record))],
        ]);
        return true;
    }

    // St.Clipboard takes one format per copy. Screenshots are PNG files, so their bytes go on the
    // clipboard as they are; other captures (recordings) are copied as their file URI.
    _copy(record) {
        const clipboard = St.Clipboard.get_default();
        const file = Gio.File.new_for_uri(record.uri);
        if (record.mime !== 'image/png') {
            clipboard.set_content(St.ClipboardType.CLIPBOARD, 'text/uri-list',
                new GLib.Bytes(new TextEncoder().encode(`${record.uri}\r\n`)));
            return;
        }
        file.load_contents_async(this._cancellable, (object, result) => {
            let bytes;
            try { [, bytes] = object.load_contents_finish(result); } catch (_) { return; /* Canceled or gone. */ }
            if (this._alive) clipboard.set_content(St.ClipboardType.CLIPBOARD, 'image/png', new GLib.Bytes(bytes));
        });
    }

    _showFile(record) {
        Gio.DBus.session.call('org.freedesktop.FileManager1', '/org/freedesktop/FileManager1',
            'org.freedesktop.FileManager1', 'ShowItems', new GLib.Variant('(ass)', [[record.uri], '']),
            null, Gio.DBusCallFlags.NONE, -1, this._cancellable, (object, result) => {
                try { object.call_finish(result); } catch (error) {
                    if (!this._cancellable.is_cancelled()) Main.notify('Could not show capture', error.message);
                }
            });
    }

    _trash(record) {
        if (this._context.trashFile) return this._context.trashFile(record.uri);
        Gio.File.new_for_uri(record.uri).trash_async(GLib.PRIORITY_DEFAULT, this._cancellable, (file, result) => {
            try { file.trash_finish(result); } catch (error) {
                if (!this._cancellable.is_cancelled()) Main.notify('Could not delete capture', error.message);
            }
        });
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const s = widgetScale(), w = box.get_width(), h = box.get_height();
        const {inset, head} = localCardLayout(w, h, s);
        allocateMeter(this._header, inset, 0, w - 2 * inset, head);
        const body = this._grid.visible ? this._grid : this._scroll;
        allocateMeter(body, inset, head, w - 2 * inset, h - head - inset);
    }
});

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isUserSession} from '../sessionMode.js';
import {TextRow} from '../textLayout.js';
import {clipboardHistoryEnabled, copyClipboardEntry, getClipboardEntries,
    unwatchClipboardEntries, watchClipboardEntries} from '../../features/clipboard.js';
import {localCardLayout, LocalCard, accessible, button, fileThumbnail, label} from './localWidget.js';
import {allocateMeter, widgetScale} from './systemDrawing.js';

const ICONS = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_parent().get_child('icons');

export function clipboardRows(entries) {
    const pinned = entries.pinned.filter(entry => !entry.sensitive);
    const hashes = new Set(pinned.map(entry => entry.hash));
    return [...pinned.map(entry => ({...entry, pinned: true})),
        ...entries.recent.filter(entry => !entry.sensitive && !hashes.has(entry.hash))];
}

export function clipboardText(entry) {
    if (entry.type === 'text')
        return entry.text.slice(0, 4096).replace(/\s+/gu, ' ').trim().slice(0, 201);
    return entry.uris?.slice(0, 4).map(uri => Gio.File.new_for_uri(uri).get_basename()).join(', ').slice(0, 201) || 'Copied image';
}

export const ClipboardWidget = GObject.registerClass(
class ClipboardWidget extends LocalCard {
    _init(context = {}) {
        super._init(context, 'Clipboard');
        this._body.set_style('spacing: 4px; padding-bottom: 0;');
        if (context.preview) {
            this._render([{type: 'text', text: 'Sample copied text', pinned: true},
                {type: 'text', text: 'https://example.com'}, {type: 'text', text: 'Meeting at 3 pm'}]);
        } else {
            this._watchId = watchClipboardEntries(() => this._update());
            Main.sessionMode.connectObject('updated', () => this._update(), this);
            this.connect('destroy', () => {
                unwatchClipboardEntries(this._watchId);
                Main.sessionMode.disconnectObject(this);
            });
            this._update();
        }
    }

    _update() {
        if (!this._alive) return;
        const off = Main.sessionMode.isLocked || !isUserSession(Main.sessionMode) || !clipboardHistoryEnabled();
        this._render(off ? [] : clipboardRows(getClipboardEntries()), off);
    }

    _render(rows, off = false) {
        this._body.destroy_all_children();
        if (!rows.length) {
            const message = off ? 'Clipboard history is off' : 'Things you copy will show up here';
            this._empty(message);
            this.accessible_name = `Clipboard, ${message}`;
            return;
        }
        this.accessible_name = `Clipboard, ${rows.length} copies, ${rows.filter(row => row.pinned).length} pinned`;
        for (const entry of rows) {
            const text = clipboardText(entry);
            const row = accessible(new TextRow({style_class: 'andromeda-widget-clipboard-row',
                x_expand: true, min_width: 0}));
            if (entry.type === 'image') {
                row.add_child(new St.Icon({gicon: entry.bytes ? new Gio.BytesIcon({bytes: entry.bytes})
                    : new Gio.FileIcon({file: Gio.File.new_for_uri(entry.uris[0])}), icon_size: 40}));
            } else if (entry.uris?.length) {
                const [type] = Gio.content_type_guess(Gio.File.new_for_uri(entry.uris[0]).get_basename(), null);
                row.add_child(fileThumbnail({uri: entry.uris[0], mime: 'application/octet-stream', size: 0,
                    icon: Gio.content_type_get_icon(type || 'application/octet-stream')}, 40));
            } else {
                // Adwaita has no chain link: its insert-link-symbolic is an "insert" arrow.
                const icon = /^https?:\/\/\S+$/iu.test(text)
                    ? {gicon: new Gio.FileIcon({file: ICONS.get_child('andromeda-link-symbolic.svg')})}
                    : {icon_name: 'text-x-generic-symbolic'};
                row.add_child(new St.Icon({...icon, icon_size: 24, y_align: Clutter.ActorAlign.CENTER}));
            }
            const name = label(text, 'andromeda-widget-local-text', 2);
            name.set_style('text-align: left;');
            name.y_align = Clutter.ActorAlign.CENTER;
            row.add_child(name);
            if (entry.pinned)
                row.add_child(new St.Icon({gicon: new Gio.FileIcon({file: ICONS.get_child('pin-filled-symbolic.svg')}), icon_size: 16,
                    y_align: Clutter.ActorAlign.CENTER}));
            const item = button(`${entry.pinned ? 'Pinned, ' : ''}${text}`, row, () => {
                if (copyClipboardEntry(entry)) this._context.desktopSnackbar?.('Copied');
            }, this._interactive);
            item.add_style_class_name('andromeda-widget-clipboard-item');
            this._body.add_child(item);
        }
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const s = widgetScale(), w = box.get_width(), h = box.get_height();
        const {inset, head} = localCardLayout(w, h, s);
        allocateMeter(this._header, inset, 0, w - 2 * inset, head);
        allocateMeter(this._scroll, inset, head, w - 2 * inset, h - head - inset);
    }
});

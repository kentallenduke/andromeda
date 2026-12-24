import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

import {editWhileFocused} from '../entryFocus.js';
import {localFolder} from './localFiles.js';
import {loadImage} from './imageLoader.js';
import {RevealBounds, RoundedBoxClip} from '../roundedClip.js';
import {isLightShell} from '../shellStyle.js';
import {allocateScaled, widgetContentScale} from './resizeLayout.js';
import {singleLineText} from './text.js';

export const accessible = actor => { actor.add_accessible_state(Atk.StateType.HORIZONTAL); return actor; };
export const column = (props = {}) => accessible(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, min_width: 0, ...props}));
export function avatar(contact, size = 56) {
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const circle = accessible(new St.Widget({layout_manager: new Clutter.BinLayout(),
        style_class: 'andromeda-widget-contact-avatar', width: size * scale, height: size * scale,
        clip_to_allocation: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
    circle.add_effect(new RevealBounds());
    circle.add_effect(new RoundedBoxClip(9999, {local: true}));
    circle.add_child(new St.Icon({gicon: contact?.avatar ?? new Gio.ThemedIcon({name: 'avatar-default-symbolic'}),
        icon_size: size, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
    return circle;
}
function wrappedLineHeight(layout, maxLines, scale) {
    const iter = layout.get_iter();
    for (let i = 1; i < maxLines; i++) {
        if (!iter.next_line()) break;
    }
    const [, bottom] = iter.get_line_yrange();
    return bottom / (Pango.SCALE * scale);
}

function wrappedLayout(actor, width, scale, value = actor.text, attrs = actor.clutter_text.attributes) {
    const text = actor.clutter_text;
    const layout = text.create_pango_layout(value);
    layout.set_font_description(actor.get_theme_node().get_font());
    // Match ClutterText's wrapping at the render buffer's pixel grid.
    if (scale !== 1) {
        const scaled = new Pango.AttrList();
        scaled.insert(Pango.attr_scale_new(scale));
        for (const attr of attrs?.get_attributes() ?? []) {
            const value = attr.as_float()?.value;
            // Attribute.equal checks type as well as value. AttrClass isn't accessible in GJS.
            if (value !== undefined && attr.equal(Pango.attr_scale_new(value))) {
                const span = Pango.attr_scale_new(value * scale);
                span.start_index = attr.start_index;
                span.end_index = attr.end_index;
                scaled.insert(span);
            } else {
                scaled.insert(attr);
            }
        }
        attrs = scaled;
    }
    layout.set_attributes(attrs ?? null);
    layout.set_width(width < 0 ? -1 : Math.round(width * scale) * Pango.SCALE);
    layout.set_wrap(Pango.WrapMode.WORD_CHAR);
    if (text.single_line_mode) layout.set_single_paragraph_mode(true);
    return layout;
}

export function wrappedTextHeight(actor, width, maxLines) {
    const node = actor.get_theme_node();
    const padding = node.get_vertical_padding() + node.get_border_width(St.Side.TOP) +
        node.get_border_width(St.Side.BOTTOM);
    const contentWidth = width < 0 ? -1 : Math.max(0, width - node.get_horizontal_padding() -
        node.get_border_width(St.Side.LEFT) - node.get_border_width(St.Side.RIGHT));
    const scale = actor.clutter_text.get_resource_scale();
    return Math.ceil(wrappedLineHeight(wrappedLayout(actor, contentWidth, scale), maxLines, scale) + padding);
}

// `attrs` builds the attribute list for a given text, so each shortened candidate is measured as it renders.
export function previewText(actor, width, value, attrs, maxLines = 2) {
    const scale = actor.clutter_text.get_resource_scale();
    const layout = wrappedLayout(actor, width, scale, value, attrs(value));
    const next = layout.get_line_readonly(maxLines);
    if (!next)
        return value;

    // Pango can ignore soft breaks on the last line and fit the remaining text
    // without an ellipsis, or draw those breaks as boxes. Cut at the actual wrap
    // boundary and mark the omission.
    const bytes = new TextEncoder().encode(value);
    const decoder = new TextDecoder();
    const start = layout.get_line_readonly(maxLines - 1).get_start_index();
    const prefix = decoder.decode(bytes.subarray(0, start));
    const line = decoder.decode(bytes.subarray(start, next.get_start_index())).replace(/[\s\u2060]+$/u, '');
    // Shorten the last line by whole graphemes until the ellipsis fits on it.
    const last = [...new Intl.Segmenter().segment(line)].map(({segment}) => segment);
    for (;;) {
        const cut = `${prefix}${last.join('').replace(/[\s\u2060]+$/u, '')}…`;
        if (!last.length || !wrappedLayout(actor, width, scale, cut, attrs(cut)).get_line_readonly(maxLines))
            return cut;
        last.pop();
    }
}

const WrappedLabel = GObject.registerClass(
class WrappedLabel extends St.Label {
    vfunc_get_preferred_height(width) {
        if (!(this.maxLines > 1))
            return super.vfunc_get_preferred_height(width);
        const height = wrappedTextHeight(this, width, this.maxLines);
        // Scroll views use minimum height for their contents.
        return [height, height];
    }

    vfunc_allocate(box) {
        const wraps = this.maxLines > 1;
        if (!wraps && !this.fitFirstLine) {
            super.vfunc_allocate(box);
            return;
        }
        this.set_allocation(box);
        const content = this.get_theme_node().get_content_box(box);
        const width = content.get_width(), height = content.get_height();
        const text = this.clutter_text;
        const scale = text.get_resource_scale();
        const layout = wrappedLayout(this, width, scale);
        let available = height;
        let cappedHeight;
        for (;;) {
            layout.set_ellipsize(Pango.EllipsizeMode.NONE);
            cappedHeight = wraps ? Math.min(available, Math.ceil(wrappedLineHeight(layout, this.maxLines, scale))) : available;
            if (!this.fitFirstLine || height <= 0)
                break;

            // Pango can keep an ellipsized first line even when its ink exceeds the height budget.
            layout.set_ellipsize(text.ellipsize);
            if (wraps) layout.set_height(Math.round(cappedHeight * scale) * Pango.SCALE);
            const [ink, logical] = layout.get_iter().get_line_extents();
            const firstLine = Math.max(ink.y + ink.height, logical.y + logical.height) / (Pango.SCALE * scale);
            if (firstLine <= available)
                break;

            // Give the scaled text the same visual width, then measure the line cap at that width.
            available = Math.ceil(firstLine);
            const textWidth = Math.floor(width * available / height);
            content.x2 = content.x1 + textWidth;
            layout.set_width(Math.round(textWidth * scale) * Pango.SCALE);
        }
        content.y2 = content.y1 + cappedHeight;
        text.allocate(content);
        if (this.fitFirstLine) {
            const fit = available > height ? height / available : 1;
            text.set_scale(fit, fit);
        }
    }
});

export function softLineBreaks(value) {
    // Soft breaks let Pango ellipsize across the text. Keep character offsets
    // for rich-text spans, including both characters in a CRLF pair.
    return value.replace(/\r\n|[\r\n\u2029]/gu, match => match === '\r\n' ? '\u2060\u2028' : '\u2028');
}

export function label(value, style = 'andromeda-widget-local-text', maxLines = 0) {
    const Label = maxLines ? WrappedLabel : St.Label;
    const text = maxLines > 1 ? softLineBreaks(value) : singleLineText(value);
    const actor = new Label({text, style_class: style, x_expand: true, min_width: 0,
        clip_to_allocation: maxLines > 0});
    actor.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    if (maxLines) {
        actor.maxLines = maxLines;
        actor.clutter_text.line_wrap = maxLines > 1;
        actor.clutter_text.single_line_mode = maxLines === 1;
        actor.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    }
    return actor;
}
export function button(name, child, action, active = true, style = 'andromeda-widget-local-button') {
    const actor = accessible(new St.Button({style_class: style, accessible_name: name, child,
        reactive: active, can_focus: active, x_expand: true, min_width: 0}));
    actor.connect('clicked', () => { if (active) action(); });
    return actor;
}
export function iconButton(name, icon, action, active = true, Icon = St.Icon) {
    const actor = button(name, new Icon({icon_name: icon, icon_size: 24}), action, active, 'andromeda-widget-local-action');
    actor.x_expand = false;
    actor.x_align = actor.y_align = Clutter.ActorAlign.CENTER;
    return actor;
}

const TOOLTIP_DELAY = 500;
const TOOLTIP_GAP = 8;

// Hover labels for icon-only controls, named by their accessible names. The label
// lives in uiGroup: the card clips its children and sits below windows. It dies with
// `owner`, and hides on click or when the owner unmaps.
export function hoverTooltips(owner, targets) {
    const tooltip = accessible(new St.Label({style_class: 'andromeda-widget-tooltip', visible: false, reactive: false}));
    Main.layoutManager.uiGroup.add_child(tooltip);
    let timeout = 0, alive = true;
    const cancel = () => {
        if (timeout) GLib.source_remove(timeout);
        timeout = 0;
    };
    const hide = () => {
        cancel();
        if (alive) tooltip.hide();
    };
    const show = target => {
        if (!alive || !target.hover || !target.mapped)
            return;
        tooltip.text = target.accessible_name;
        tooltip[isLightShell() ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-widget-tooltip-light');
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const [x, y] = target.get_transformed_position();
        const [width, height] = target.get_transformed_size();
        const [, tipWidth] = tooltip.get_preferred_width(-1);
        const [, tipHeight] = tooltip.get_preferred_height(tipWidth);
        const gap = TOOLTIP_GAP * scale;
        const monitor = Main.layoutManager.findMonitorForActor(target) ?? Main.layoutManager.primaryMonitor;
        let left = x + (width - tipWidth) / 2, top = y + height + gap;
        if (monitor) {
            left = Math.max(monitor.x + gap, Math.min(left, monitor.x + monitor.width - tipWidth - gap));
            if (top + tipHeight > monitor.y + monitor.height - gap)
                top = y - gap - tipHeight;
        }
        tooltip.set_position(Math.round(left), Math.round(top));
        Main.layoutManager.uiGroup.set_child_above_sibling(tooltip, null);
        tooltip.show();
    };
    for (const target of targets) {
        target.track_hover = true;
        target.connectObject('notify::hover', () => {
            hide();
            if (!target.hover || !target.reactive)
                return;
            timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TOOLTIP_DELAY, () => {
                timeout = 0;
                show(target);
                return GLib.SOURCE_REMOVE;
            });
        }, 'clicked', hide, tooltip);
    }
    owner.connectObject('notify::mapped', () => { if (!owner.mapped) hide(); }, tooltip);
    owner.connect('destroy', () => {
        cancel();
        alive = false;
        tooltip.destroy();
    });
}

// Closing a modal gives the focus back at once, which must not happen while the desktop below it is unmapping.
export function destroyLater(dialog) {
    if (!dialog)
        return;
    const laters = global.compositor.get_laters();
    let later = laters.add(Meta.LaterType.IDLE, () => {
        later = 0;
        dialog.destroy();
        return GLib.SOURCE_REMOVE;
    });
    dialog.connect('destroy', () => {
        if (later)
            laters.remove(later);
        later = 0;
    });
}

export function openUri(uri, details = true) {
    Gio.AppInfo.launch_default_for_uri_async(uri, global.create_app_launch_context(0, -1), null, (_object, result) => {
        try { Gio.AppInfo.launch_default_for_uri_finish(result); } catch (error) { Main.notify('Could not open item', details ? error.message : ''); }
    });
}

// Gio supplies valid freedesktop thumbnails; local images fall back to a bounded
// decode. Each image owns its request and releases it on unmap/destruction.
const FileThumbnail = GObject.registerClass(
class FileThumbnail extends St.Widget {
    _init(record, size, radius = 16) {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        super._init({style_class: 'andromeda-widget-file-thumbnail', clip_to_allocation: true,
            width: size * scale, height: size * scale,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
            x_expand: false, y_expand: false});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.add_effect(new RevealBounds());
        this.add_effect(new RoundedBoxClip(radius * scale, {local: true}));
        this._icon = new St.Icon({gicon: record.icon ?? Gio.content_type_get_icon(record.mime || 'application/octet-stream'),
            icon_size: Math.min(size, 32)});
        this.add_child(this._icon);
        const path = record.thumbnail;
        const image = record.mime.startsWith('image/') && record.size <= 40 * 1024 * 1024;
        if (path || image) {
            const file = path ? Gio.File.new_for_path(path) : Gio.File.new_for_uri(record.uri);
            this._image = loadImage(file, size, Math.ceil(scale));
            this.add_child(this._image);
        }
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const width = box.get_width(), height = box.get_height();
        this._icon.allocate(new Clutter.ActorBox({x1: 0, y1: 0, x2: width, y2: height}));
        if (!this._image)
            return;
        const iw = this._image.get_preferred_width(-1)[1], ih = this._image.get_preferred_height(-1)[1];
        const cover = iw > 0 && ih > 0 ? Math.max(width / iw, height / ih) : 1;
        const w = iw > 0 ? iw * cover : width, h = ih > 0 ? ih * cover : height;
        this._image.allocate(new Clutter.ActorBox({x1: (width - w) / 2, y1: (height - h) / 2,
            x2: (width + w) / 2, y2: (height + h) / 2}));
    }
});

export const fileThumbnail = (record, size = 40, radius = 16) => new FileThumbnail(record, size, radius);

export function fileRow(record, action, active) {
    const row = accessible(new St.BoxLayout({style_class: 'andromeda-widget-file-row', x_expand: true}));
    row.add_child(fileThumbnail(record, 56));
    const names = column({x_expand: true, y_align: Clutter.ActorAlign.CENTER});
    const name = label(record.name);
    names.add_child(name);
    names.add_child(label(record.directory ? 'Folder' : Gio.content_type_get_description(record.mime) || 'File',
        'andromeda-widget-local-detail'));
    row.add_child(names);
    return button(name.text, row, action, active);
}

// Keep every local card aligned with the Files header.
export function localCardLayout(width, height, scale = 1, factor = 1) {
    return {head: Math.min(56 * scale * factor, height),
        inset: Math.min(12 * scale * factor, width / 2, height / 2)};
}

export const LocalCard = GObject.registerClass(
class LocalCard extends St.Widget {
    _init(context = {}, title = '') {
        super._init({style_class: 'andromeda-widget andromeda-widget-local',
            x_expand: true, y_expand: true, clip_to_allocation: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._alive = true;
        this._context = context;
        this._config = {...context.config};
        this._interactive = !context.preview && !!context.saveConfig;
        this._dialogs = new Set();
        this._releases = [];
        this._header = accessible(new St.BoxLayout({style_class: 'andromeda-widget-local-header'}));
        this._title = label(title, 'andromeda-widget-local-title');
        this._title.y_align = Clutter.ActorAlign.CENTER;
        this._header.add_child(this._title);
        this.add_child(this._header);
        this._body = column({style_class: 'andromeda-widget-local-body', x_expand: true});
        // NEVER propagates the child's minimum width. Long row text must not
        // turn the viewport into a wider actor than the card's inset allocation.
        this._scroll = accessible(new St.ScrollView({style_class: 'andromeda-widget-list-scroll',
            x_expand: true, y_expand: true, min_width: 0, min_height: 0,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC, clip_to_allocation: true}));
        this._scroll.set_child(this._body);
        this.add_child(this._scroll);
        this.connect('notify::mapped', () => this._sync());
        this.connect('notify::visible', () => this._sync());
        this.connect('destroy', () => {
            this._alive = false;
            this._release();
            for (const dialog of [...this._dialogs])
                dialog.destroy();
            this._dialogs.clear();
        });
    }

    _save(patch) {
        this._config = {...this._config, ...patch};
        this._context.saveConfig?.(this._config);
    }

    _show(dialog) {
        if (!this._alive) {
            dialog.destroy();
            return;
        }
        this._dialogs.add(dialog);
        dialog.connect('destroy', () => this._dialogs.delete(dialog));
        dialog.open();
    }

    _release() {
        for (const release of this._releases.splice(0))
            release?.();
    }

    _sync() {
        this._release();
        if (this._alive && this.mapped && this.visible)
            this._watch();
    }

    _watch() {}

    containsInput(actor) {
        return this._scroll.contains(actor) || this._header.get_children().some(child => child instanceof St.Button && child.contains(actor));
    }

    _empty(message) {
        const hint = label(message, 'andromeda-widget-local-detail', 2);
        this._body.add_child(hint);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const w = box.get_width() / s, h = box.get_height() / s;
        const factor = this._defaultSpans ? widgetContentScale(w, h, ...this._defaultSpans, this._context.noteItem) : 1;
        const {head, inset} = localCardLayout(w, h, 1, factor);
        allocateScaled(this._header, {x: inset, y: 0, width: w - 2 * inset, height: head}, s, factor);
        allocateScaled(this._scroll, {x: inset, y: head, width: w - 2 * inset,
            height: Math.max(0, h - inset - head)}, s, factor);
    }
});

// A local folder chooser is intentionally Shell-native. Suggested folders and
// a path entry work without importing Gtk or creating an external helper process.
export const PathDialog = GObject.registerClass(
class PathDialog extends ModalDialog.ModalDialog {
    _init(title, initial, accept, {name = false, choices = []} = {}) {
        super._init({styleClass: 'andromeda-note-dialog', destroyOnClose: true});
        this._alive = true;
        this._cancellable = new Gio.Cancellable();
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this.contentLayout.add_style_class_name('andromeda-widget');
        this.contentLayout.add_style_class_name('andromeda-widget-surface');
        this.contentLayout.width = Math.min(420 * s, Main.layoutManager.primaryMonitor.width - 64 * s);
        this.contentLayout.add_child(label(title, 'andromeda-widget-local-title'));
        this.entry = new St.Entry({hint_text: name ? 'Folder name' : '/home/you/Pictures', can_focus: true,
            style_class: 'andromeda-widget-note-title-entry'});
        editWhileFocused(this.entry, this);
        this.entry.text = initial;
        this.contentLayout.add_child(this.entry);
        this.error = label('', 'andromeda-widget-local-detail');
        this.contentLayout.add_child(this.error);
        for (const [text, value] of choices) {
            this.contentLayout.add_child(button(text, label(text), () => {
                if (!this._alive || this._closing) return;
                this.close(); accept(value);
            }));
        }
        this.setButtons([{label: 'Cancel', key: Clutter.KEY_Escape, action: () => this.close()},
            {label: name ? 'Create' : 'Choose folder', default: true, action: () => {
                if (!this._alive || this._closing) return;
                const value = this.entry.text.trim();
                if (name) {
                    if (!value || value === '.' || value === '..' || value.includes('/')) {
                        this.error.text = 'Enter a folder name without /';
                        return;
                    }
                    this.close(); accept(value);
                    return;
                }
                if (!(value.startsWith('/') || value === '~' || value.startsWith('~/') || value.startsWith('file://'))) {
                    this.error.text = 'Enter a full local folder path';
                    return;
                }
                const file = localFolder(value);
                if (!file.is_native()) {
                    this.error.text = 'Choose a local folder';
                    return;
                }
                this._cancellable.cancel();
                const cancellable = this._cancellable = new Gio.Cancellable();
                file.query_info_async('standard::type', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable,
                    (object, result) => {
                        try {
                            const info = object.query_info_finish(result);
                            if (!this._alive || this._closing || this._cancellable !== cancellable)
                                return;
                            if (info.get_file_type() !== Gio.FileType.DIRECTORY) {
                                this.error.text = 'Choose a folder';
                                return;
                            }
                            this.close(); accept(file.get_path());
                        } catch (_) {
                            if (this._alive && !this._closing && this._cancellable === cancellable)
                                this.error.text = 'Folder is not available';
                        }
                    });
            }}]);
        this.setInitialKeyFocus(this.entry);
        this.connect('destroy', () => { this._alive = false; this._cancellable.cancel(); });
    }

    close(timestamp) {
        this._closing = true;
        this._cancellable.cancel();
        super.close(timestamp);
    }
});

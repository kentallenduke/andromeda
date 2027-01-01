import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

import {isLightAt} from '../darkGlass.js';
import {connectShellStyle, disconnectShellStyle} from '../shellStyle.js';
import {NoteWidget, fadeNoteScroll, followInk} from './note.js';
import {desktopHost, io} from '../desktopStore.js';
import {widgetDefinition} from '../widgetDefinitions.js';
import {RevealBounds, RoundedBoxClip} from '../roundedClip.js';
import {noteSurface} from '../noteColors.js';
import {noteAttributes} from '../notesRender.js';
import {checklistItemState, checklistPatch} from '../notesFormatting.js';
import {loadImage} from './imageLoader.js';
import {label as widgetLabel, previewText} from './localWidget.js';
import {singleLineText} from './text.js';

const accessible = actor => { actor.add_accessible_state(Atk.StateType.HORIZONTAL); return actor; };
const scale = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;
const column = props => accessible(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, min_width: 0, ...props}));
const icons = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_parent().get_child('icons');
const glyph = name => new Gio.FileIcon({file: icons.get_child(`${name}.svg`)});
const label = (text, style_class = '') => {
    const actor = new St.Label({text: singleLineText(text), style_class, x_expand: true, min_width: 0});
    actor.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return actor;
};
const scroll = child => {
    const actor = accessible(new St.ScrollView({x_expand: true, y_expand: true, min_width: 0, min_height: 0,
        hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC,
        overlay_scrollbars: true, style_class: 'andromeda-widget-note-scroll'}));
    fadeNoteScroll(actor);
    actor.set_child(child);
    return actor;
};
const iconButton = (name, icon, action, active = true, primary = false) => {
    const button = new St.Button({style_class: `andromeda-widget-note-action${primary ? ' primary' : ''}`,
        can_focus: active, reactive: active, x_expand: true, y_expand: false,
        x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER, accessible_name: name,
        child: new St.Icon({gicon: icon.startsWith('andromeda-') ? glyph(icon) : new Gio.ThemedIcon({name: icon}), icon_size: 20})});
    button.add_accessible_state(Atk.StateType.HORIZONTAL);
    button.connect('clicked', () => { if (active) action(); });
    return button;
};


// St.Widget's FixedLayout allocated the Notes list at its natural height before
// _allocateCollection sized it, which scrolled a scrolled list back to the top on
// every relayout (spec 32 Rev 49). Allocate the children once, at their real boxes.
const CollectionLayout = GObject.registerClass(
class CollectionLayout extends Clutter.FixedLayout {
    constructor(allocate) {
        super();
        this._allocateChildren = allocate;
    }

    vfunc_allocate(_container, box) {
        this._allocateChildren(box.get_width(), box.get_height());
    }
});
export function singleNoteLayout(width, height, headerHeight, spacing, scale = 1) {
    const head = height < 140 * scale ? 0 : Math.min(headerHeight, height);
    const top = head ? Math.min(height, head + spacing) : 0;
    return {header: {x: 0, y: 0, width, height: head},
        body: {x: 0, y: top, width, height: height - top}};
}

export function noteCollectionLayout(width, height, count = 5) {
    // Five 32dp circles cannot fit a padded 2x2 card, even without gaps.
    const size = Math.min(height, Math.max(32, Math.min(40, (height - (count - 1) * 4) / count)));
    const gap = Math.max(4, Math.min(8, (height - count * size) / Math.max(1, count - 1)));
    const slots = Math.min(count, Math.max(1, Math.floor((height + gap) / Math.max(1, size + gap))));
    const shown = slots < count ? slots - 1 : count;
    const columnWidth = Math.min(width, size + 8);
    const listWidth = Math.max(0, width - columnWidth - 8);
    const button = i => ({x: (columnWidth - size) / 2, y: i * (size + gap), width: size, height: size});
    return {list: {x: 0, y: 0, width: listWidth, height},
        column: {x: width - columnWidth, y: 0, width: columnWidth, height},
        buttons: Array.from({length: shown}, (_, i) => button(i)), more: shown < count ? button(shown) : null};
}

// Notes are edited in place on the desktop (user: no separate editor). Reuse the
// note's own widget, or add one for it.
export function editNote(store, id) {
    if (!store?.notes.get(id))
        return;
    const host = desktopHost();
    const item = store.items.find(entry => entry.type === 'widget' && entry.kind === 'note' && entry.config?.noteId === id);
    if (item) {
        if (!item.config?.locked)
            host?._actors?.get(item)?._content?.beginEditing?.();
        return;
    }
    const definition = widgetDefinition('note');
    if (definition)
        host?.addWidget(definition, {noteId: id}, null, null, null, true);
}

const NoteChooser = GObject.registerClass(
class NoteChooser extends ModalDialog.ModalDialog {
    _init(store, choose) {
        super._init({styleClass: 'andromeda-note-dialog', destroyOnClose: true});
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this.contentLayout.add_style_class_name('andromeda-widget');
        this.contentLayout.add_style_class_name('andromeda-widget-surface');
        this.contentLayout.set_size(360 * s, Math.min(400 * s, Main.layoutManager.primaryMonitor.height - 128 * s));
        this.contentLayout.add_child(label('Your notes', 'andromeda-widget-note-title'));
        const list = column({x_expand: true});
        for (const note of [...store.notes.notes].sort((a, b) => b.updated - a.updated)) {
            const title = label(note.title || store.notes.text(note.id).split('\n')[0] || 'Untitled note');
            title.x_align = Clutter.ActorAlign.START;
            const button = new St.Button({child: title, min_width: 0,
                style_class: 'andromeda-widget-note-list-row', x_expand: true, can_focus: true});
            button.connectObject('clicked', () => { this.close(); choose(note.id); }, this);
            list.add_child(button);
        }
        if (!store.notes.notes.length)
            list.add_child(label('Notes you add appear here', 'andromeda-widget-detail'));
        this.contentLayout.add_child(scroll(list));
        this.setButtons([{label: 'Close', key: Clutter.KEY_Escape, action: () => this.close()}]);
    }
});

const ChecklistRow = GObject.registerClass(
class ChecklistRow extends St.BoxLayout {
    _init(marker, editor) {
        super._init({style_class: 'andromeda-widget-checklist-row',
            x_expand: true, y_expand: false, y_align: Clutter.ActorAlign.START});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._editor = editor;
        this.add_child(marker);
        this.add_child(editor);
    }

    vfunc_get_preferred_height(width) {
        const [min, natural] = super.vfunc_get_preferred_height(width);
        // St's CSS minimum can be shorter than one line of the entry at Large Text.
        const [line] = this._editor.entry.get_preferred_height(-1);
        const height = Math.max(min, line);
        return [height, Math.max(height, natural)];
    }
});

const NoteImage = GObject.registerClass(
class NoteImage extends St.Widget {
    _init(file, strip = false) {
        super._init({x_expand: true, y_expand: !strip, clip_to_allocation: strip});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._strip = strip;
        this.aspect = 0;
        const s = scale();
        this._texture = loadImage(file, 768, Math.ceil(s));
        this.add_child(this._texture);
        const clip = strip ? this : this._texture;
        if (strip)
            clip.add_effect(new RevealBounds());
        clip.add_effect(new RoundedBoxClip(Math.round(12 * s), {local: true}));
        this._texture.connectObject('notify::content', () => {
            const texture = this._texture.content.get_texture();
            this.aspect = texture.get_height() / texture.get_width();
            this.queue_relayout();
        }, this);
    }

    vfunc_get_preferred_height() {
        const height = this._strip && this.aspect ? Math.round(96 * scale()) : 0;
        return [height, height];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const width = box.get_width(), height = box.get_height(), aspect = this.aspect;
        if (!aspect || width <= 0 || height <= 0) {
            this._texture.allocate(new Clutter.ActorBox());
            return;
        }
        const fit = this._strip ? Math.max : Math.min;
        const imageWidth = Math.max(1, Math.round(fit(width, height / aspect)));
        const imageHeight = Math.max(1, Math.round(fit(height, width * aspect)));
        const x = Math.round((width - imageWidth) / 2), y = Math.round((height - imageHeight) / 2);
        this._texture.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + imageWidth, y2: y + imageHeight}));
    }
});

export const NotesWidget = GObject.registerClass(
class NotesWidget extends St.Widget {
    _init(context = {}) {
        super._init({style_class: 'andromeda-widget andromeda-widget-surface andromeda-widget-notes',
            x_expand: true, y_expand: true, min_width: 0, min_height: 0, clip_to_allocation: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._store = context.noteStore;
        this._item = context.noteItem;
        this._deleteNote = context.deleteNote;
        this._preview = context.preview === true;
        this._quickNote = context.quickNote === true;
        this._interactive = !!this._store && !this._preview;
        this._kind = context.kind ?? 'note';
        this._alive = true;
        this._dialogs = new Set();
        this._buttons = [];
        if (this._kind !== 'note') {
            const props = {style_class: 'andromeda-widget-notes',
                x_expand: true, y_expand: true, min_width: 0, min_height: 0};
            this._layout = accessible(this._kind === 'note-collection'
                ? new St.Widget({...props, layout_manager: new CollectionLayout((width, height) => this._allocateCollection(width, height))})
                : new St.BoxLayout(props));
            this.add_child(this._layout);
        }
        if (this._kind === 'note')
            this._single(context);
        else if (this._kind === 'note-collection')
            this._collection();
        else
            this._capture();
        this._unwatch = this._store?.watchNotes(() => this._update());
        this.connect('style-changed', () => {
            if (this._light !== isLightAt(this))
                this._syncStyle();
        });
        connectShellStyle(() => this._syncStyle(), this);
        this.connect('destroy', () => {
            this._alive = false;
            if (this._headerIdle) GLib.source_remove(this._headerIdle);
            if (this._draftIdle) GLib.source_remove(this._draftIdle);
            this._saveChecklist();
            if (this._renaming) {
                this._renaming = null;
                if (this._titleEntry.clutter_text.has_key_focus())
                    global.stage.set_key_focus(null);
            }
            this._unwatch?.();
            disconnectShellStyle(this);
            for (const dialog of [...this._dialogs])
                dialog.destroy();
            this._dialogs.clear();
            this._store?.flush();
        });
        this._update();
        this.connect('notify::mapped', () => { if (!this.mapped) this.endEditing(); });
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

    _edit(id) {
        if (this._interactive)
            editNote(this._store, id);
    }

    _new(checklist = false, text = '') {
        if (!this._interactive)
            return;
        const note = this._store.createNote(checklist);
        if (text)
            this._store.updateNote(note.id, {text});
        this._edit(note.id);
    }

    _choose() {
        if (!this._interactive || this.locked)
            return;
        this._show(new NoteChooser(this._store, id => {
            if (this._kind === 'note' && this._item)
                this._store.pinNote(this._item, id);
            else
                this._edit(id);
        }));
    }

    _single(context) {
        const header = this._header = accessible(new St.BoxLayout({style_class: 'andromeda-widget-note-header', min_width: 0,
            visible: !this._quickNote}));
        this._title = label('', 'andromeda-widget-note-title');
        const choose = new St.Button({child: this._title, x_expand: true, min_width: 0, can_focus: this._interactive, reactive: this._interactive,
            accessible_name: 'Choose a note'});
        this._chooseButton = choose;
        choose.connectObject('clicked', () => this._choose(), this);
        const title = accessible(new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true, min_width: 0}));
        title.add_child(choose);
        this._titleEntry = new St.Entry({style_class: 'andromeda-widget-note-title-entry', hint_text: 'Note',
            accessible_name: 'Note title', can_focus: this._interactive, x_expand: true, min_width: 0, visible: false});
        followInk(this._titleEntry);
        const hint = this._titleEntry.get_hint_actor?.();
        if (hint) {
            hint.min_width = 0;
            hint.clip_to_allocation = true;
            hint.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        }
        const text = this._titleEntry.clutter_text;
        text.ellipsize = Pango.EllipsizeMode.END;
        text.editable = false;
        text.connectObject('key-focus-in', () => {
            text.editable = !!this._renaming && !this.locked;
        }, 'key-focus-out', () => this._finishRename(true), GObject.ConnectFlags.AFTER,
        'activate', () => this._finishRename(true),
        'key-press-event', (_text, event) => {
            if (event.get_key_symbol() !== Clutter.KEY_Escape)
                return Clutter.EVENT_PROPAGATE;
            this._finishRename(false);
            return Clutter.EVENT_STOP;
        }, this);
        title.add_child(this._titleEntry);
        header.add_child(title);
        this._buttons.push(choose);
        this._pin = new St.Icon({gicon: glyph('pin-filled-symbolic'), icon_size: 16,
            accessible_name: 'Pinned on top', visible: false, y_align: Clutter.ActorAlign.CENTER});
        header.add_child(this._pin);
        this._lock = new St.Icon({gicon: glyph('andromeda-lock-symbolic'), icon_size: 16,
            accessible_name: 'Locked', visible: false, y_align: Clutter.ActorAlign.CENTER});
        header.add_child(this._lock);
        this.add_child(header);
        this._imageName = '';
        this._imageButton = null;
        this._body = new NoteWidget({...context, noteStore: this._preview ? null : this._store,
            config: this._preview ? {text: this._store?.notes.text(this._id()) ?? ''} : context.config ?? {}});
        this._body.add_style_class_name('andromeda-widget-note-inline-body');
        this.add_child(this._body);
        this._checklist = column({style_class: 'andromeda-widget-checklist', x_expand: true,
            y_expand: false, y_align: Clutter.ActorAlign.START});
        this._checkRows = new Map();
        this._checkScroll = scroll(this._checklist);
        this.add_child(this._checkScroll);
    }

    _syncImage(name) {
        if (name === this._imageName)
            return;
        this._imageName = name;
        this._imageButton?.destroy();
        this._imageButton = null;
        if (!name)
            return;
        const file = this._store.noteDirectory.get_child(name);
        const image = new NoteImage(file);
        const button = this._imageButton = new St.Button({child: image,
            style_class: 'andromeda-widget-note-screenshot', accessible_name: 'Open screenshot',
            reactive: false, can_focus: false});
        if (this._interactive) {
            const cancellable = new Gio.Cancellable();
            button.connect('destroy', () => cancellable.cancel());
            button.connect('clicked', () => {
                io(Gio.AppInfo, 'launch_default_for_uri_async', 'launch_default_for_uri_finish', file.get_uri(),
                    global.create_app_launch_context(0, -1), cancellable).catch(() => {});
            });
        }
        image._texture.connectObject('notify::content', () => {
            button.reactive = button.can_focus = this._interactive && !!image.aspect;
            this.queue_relayout();
        }, button);
        this.insert_child_above(button, this._header);
    }

    vfunc_allocate(box) {
        // St.BoxLayout's automatic layout would allocate a single note's
        // children again at their natural sizes, overwriting the bounded body.
        this.set_allocation(box);
        const node = this.get_theme_node();
        const content = node.get_content_box(box);
        if (this._kind !== 'note') {
            this._layout.allocate(content);
            return;
        }
        const headerHeight = this._quickNote ? 0 : this._header.get_preferred_height(content.get_width())[1];
        const layout = singleNoteLayout(content.get_width(), content.get_height(), headerHeight, node.get_length('spacing'),
            St.ThemeContext.get_for_stage(global.stage).scale_factor);
        this._showHeader = layout.header.height > 0;
        if (this._header.visible !== this._showHeader && !this._headerIdle) {
            this._headerIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._headerIdle = 0;
                if (!this._showHeader) this._finishRename(true);
                this._header.visible = this._showHeader;
                return GLib.SOURCE_REMOVE;
            });
        }
        const toBox = b => new Clutter.ActorBox({x1: content.x1 + b.x, y1: content.y1 + b.y,
            x2: content.x1 + b.x + b.width, y2: content.y1 + b.y + b.height});
        this._header.allocate(toBox(layout.header));
        this._header.set_clip(0, 0, layout.header.width, layout.header.height);
        if (this._imageButton) {
            const {body} = layout;
            const gap = Math.round(node.get_length('spacing'));
            const aspect = this._imageButton.child.aspect;
            const height = aspect ? Math.max(0, Math.min(Math.floor(content.get_height() / 2),
                Math.floor(body.height - gap), Math.max(1, Math.round(body.width * aspect)))) : 0;
            this._imageButton.allocate(toBox({...body, height}));
            if (height) {
                body.y += height + gap;
                body.height -= height + gap;
            }
        }
        const bodyBox = toBox(layout.body);
        // Reserve the header, then give the active editor the whole content box;
        // its unwrapped natural size must not determine the compact card's body.
        for (const actor of [this._body, this._checkScroll]) {
            if (actor.visible)
                actor.allocate(bodyBox);
        }
        if (this._checkScroll.visible && this._newItemRow)
            this._layoutDraft(layout);
    }

    _layoutDraft({header, body}) {
        const compact = !this._quickNote && !header.height;
        let fits = true;
        if (compact && !this.locked) {
            const [height] = this._newItemRow.get_preferred_height(body.width);
            const standardHeight = this._newItemRow.get_theme_node().get_min_height();
            const gap = this._checklist.get_theme_node().get_length('spacing');
            // Keep the standard rows' scroll layout. If the font grows the draft
            // past that height, leave room for a whole row before showing it.
            const preceding = this._checkRows.size && height > standardHeight ? height + gap : 0;
            fits = preceding + height <= body.height;
        }
        if (!fits && this._draftFits !== false && this._newItem.entry.clutter_text.has_key_focus())
            this._revealDraft = true;
        this._draftFits = fits;
        if (this._draftIdle || (!this._revealDraft && this._newItemRow.visible === this._draftVisible()))
            return;
        this._draftIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._draftIdle = 0;
            this._syncDraftVisibility();
            if (this._revealDraft && this._newItem?.entry.clutter_text.has_key_focus()) {
                const adjustment = this._checkScroll.vadjustment;
                adjustment.value = Math.max(adjustment.lower, adjustment.upper - adjustment.page_size);
            }
            this._revealDraft = false;
            return GLib.SOURCE_REMOVE;
        });
    }

    _draftVisible() {
        return !this.locked && (this._draftFits !== false || this._newItem.entry.clutter_text.has_key_focus());
    }

    _syncDraftVisibility() {
        if (this._newItemRow)
            this._newItemRow.visible = this._draftVisible();
    }

    _beginChecklistDraft() {
        if (!this._newItem || this.locked)
            return;
        this._revealDraft = this._draftFits === false;
        this._newItemRow.show();
        this._newItem.beginEditing();
    }

    _collection() {
        this._listImages = new Map();
        this._noteRows = new Map();
        this._list = column({style_class: 'andromeda-widget-note-list', x_expand: true});
        this._listScroll = scroll(this._list);
        this._listScroll.clip_to_allocation = true;
        this._layout.add_child(this._listScroll);
        this._capture(true);
    }

    noteIdAt(actor) {
        if (actor && this._list.contains(actor)) {
            for (const [id, row] of this._noteRows) {
                if (row.contains(actor))
                    return id;
            }
        }
        return null;
    }

    _allocateCollection(width, height) {
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const layout = noteCollectionLayout(width / s, height / s);
        const allocate = (actor, b, focusable = false) => {
            if (focusable)
                actor.can_focus = this._interactive && !!b?.width && !!b?.height;
            b ??= {x: 0, y: 0, width: 0, height: 0};
            actor.allocate(new Clutter.ActorBox({x1: b.x * s, y1: b.y * s,
                x2: (b.x + b.width) * s, y2: (b.y + b.height) * s}));
            actor.set_clip(0, 0, b.width * s, b.height * s);
        };
        allocate(this._listScroll, layout.list);
        allocate(this._toolbar, layout.column);
        this._sideButtons.forEach((actor, i) => allocate(actor, layout.buttons[i], true));
        allocate(this._moreButton, layout.more, true);
        this._overflowStart = layout.buttons.length;
    }

    _moreCapture() {
        if (!this._interactive)
            return;
        const dialog = new ModalDialog.ModalDialog({styleClass: 'andromeda-note-dialog', destroyOnClose: true});
        dialog.contentLayout.add_style_class_name('andromeda-widget');
        dialog.contentLayout.add_style_class_name('andromeda-widget-surface');
        dialog.contentLayout.add_child(label('More note actions', 'andromeda-widget-note-title'));
        for (const [name, , action] of this._captureActions.slice(this._overflowStart)) {
            const button = new St.Button({label: name, style_class: 'andromeda-widget-note-list-row',
                x_expand: true, can_focus: true});
            button.connectObject('clicked', () => { dialog.close(); action(); }, this);
            dialog.contentLayout.add_child(button);
        }
        dialog.setButtons([{label: 'Close', key: Clutter.KEY_Escape, action: () => dialog.close()}]);
        this._show(dialog);
    }

    _capture(vertical = false) {
        const props = {
            style_class: `andromeda-widget-capture${vertical ? ' side' : ''}`, x_expand: !vertical,
            y_expand: !vertical, y_align: vertical ? Clutter.ActorAlign.START : Clutter.ActorAlign.FILL};
        const toolbar = accessible(vertical ? new St.Widget(props) : new St.BoxLayout(props));
        if (!vertical)
            toolbar.layout_manager.homogeneous = true;
        const actions = this._captureActions = [
            ['New note', 'list-add-symbolic', () => this._new()],
            ['New checklist', 'view-list-symbolic', () => this._new(true)],
            ['Paste into a new note', 'andromeda-paste-symbolic', () => {
                St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_clipboard, value) => {
                    if (this._alive)
                        this._new(false, value ?? '');
                });
            }],
            ['Find a note', 'edit-find-symbolic', () => this._choose()],
            ['Quick note', 'andromeda-quick-note-symbolic', () => {
                const id = this._store?._noteItem?.config?.noteId ?? this._store?.quickNoteId;
                if (id) this._edit(id); else this._new();
            }],
        ];
        this._sideButtons = [];
        for (const [i, [name, icon, action]] of actions.entries()) {
            const button = iconButton(name, icon, action, this._interactive, i === 0);
            if (vertical) button.x_expand = false;
            toolbar.add_child(button);
            this._buttons.push(button);
            if (vertical) this._sideButtons.push(button);
        }
        if (vertical) {
            this._toolbar = toolbar;
            this._moreButton = iconButton('More note actions', 'view-more-symbolic', () => this._moreCapture(), this._interactive);
            this._moreButton.x_expand = false;
            toolbar.add_child(this._moreButton);
            this._buttons.push(this._moreButton);
        }
        this._layout.add_child(toolbar);
    }

    _id() {
        return this._item?.config?.noteId ?? (this._quickNote ? this._store?.noteId() : this._preview ? this._store?.quickNoteId : null);
    }

    get locked() { return this._body?.locked ?? !!this._item?.config?.locked; }

    get entry() { return (this._checkScroll?.visible && this._newItem ? this._newItem : this._body)?.entry; }

    setText(value) {
        this._body?.setText(value);
        this._update();
    }

    _syncStyle() {
        const light = this._light = isLightAt(this);
        if (this._kind === 'note') {
            this.set_style(noteSurface(this._store?.notes.get(this._id())?.color, light));
        } else if (this._kind === 'note-collection') {
            for (const [button, color] of this._noteColors)
                button.set_style(noteSurface(color, light));
        }
    }

    _update() {
        if (!this._alive)
            return;
        if (this._kind === 'note') {
            const locked = !!this.locked;
            this._lock.visible = locked;
            this._pin.visible = !!this._item?.config?.pinned;
            this._chooseButton.reactive = this._chooseButton.can_focus = this._interactive && !locked;
            if (locked) {
                this._finishRename(false);
                this.endEditing();
            }
            const note = this._store?.notes.get(this._id());
            if (!this._quickNote)
                this._syncImage(note?.image ?? '');
            if (this._preview)
                this._body.setText(this._store?.notes.text(this._id()) ?? '');
            this._title.text = singleLineText(note?.title || 'Note');
            const checklist = note?.checklist;
            this._body.visible = !checklist;
            this._checkScroll.visible = !!checklist;
            this._syncChecklist(note, locked);
        } else if (this._kind === 'note-collection') {
            const notes = this._store ? [...this._store.notes.notes].sort((a, b) => b.updated - a.updated) : [
                {id: 'preview', title: 'Notes', text: 'Your ideas, all in one place', checklist: null},
            ];
            const focusId = this.noteIdAt(global.stage.get_key_focus());
            const focusIndex = focusId === null ? -1 : [...this._noteRows.keys()].indexOf(focusId);
            // Keep decoded images while rows rebuild on each text edit.
            const images = this._listImages;
            for (const image of images.values())
                image.get_parent().remove_child(image);
            this._listImages = new Map();
            this._list.destroy_all_children();
            this._noteRows.clear();
            this._noteColors = new Map();
            for (const note of notes) {
                const content = column({x_expand: true, y_expand: false, y_align: Clutter.ActorAlign.START});
                content.add_child(label(note.title || 'Untitled note', 'andromeda-widget-note-collection-title'));
                if (note.image) {
                    const image = images.get(note.id) ?? new NoteImage(this._store.noteDirectory.get_child(note.image), true);
                    images.delete(note.id);
                    this._listImages.set(note.id, image);
                    content.add_child(image);
                }
                const value = note.checklist ? note.checklist.map(item => `${item.checked ? '☑' : '☐'} ${item.text}`).join('\n') : note.text;
                const excerpt = widgetLabel(value, 'andromeda-widget-note-excerpt', 3);
                followInk(excerpt);
                const source = excerpt.text;
                // Native ellipsizing merges the remaining lines into the last one and can still
                // draw their soft breaks as boxes; clip instead and add the ellipsis when cutting.
                excerpt.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
                const attributes = () => excerpt.clutter_text.set_attributes(noteAttributes(excerpt.text, note.spans));
                // Pango draws soft breaks past the third line as boxes (spec 32 Rev 46). Width
                // notifications arrive during allocation, so cut the excerpt from an idle.
                let cutIdle = 0;
                const cut = () => {
                    cutIdle ||= GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        cutIdle = 0;
                        const width = excerpt.clutter_text.allocation.get_width();
                        const text = width > 0 && excerpt.get_stage()
                            ? previewText(excerpt, width, source, text => noteAttributes(text, note.spans), 3) : source;
                        if (excerpt.text !== text) {
                            excerpt.text = text;
                            attributes();
                        }
                        return GLib.SOURCE_REMOVE;
                    });
                };
                attributes();
                excerpt.connect_after('style-changed', () => {
                    attributes();
                    cut();
                });
                excerpt.clutter_text.connect('notify::width', cut);
                excerpt.clutter_text.connect('resource-scale-changed', cut);
                excerpt.connect('destroy', () => {
                    if (cutIdle)
                        GLib.source_remove(cutIdle);
                });
                if (!value)
                    excerpt.hide();
                content.add_child(excerpt);
                const button = new St.Button({child: content, style_class: 'andromeda-widget-note-list-row',
                    x_expand: true, y_expand: false, y_align: Clutter.ActorAlign.START,
                    can_focus: this._interactive, reactive: this._interactive});
                button.connectObject('clicked', () => this._edit(note.id), this);
                if (this._interactive && this._deleteNote) {
                    button.connectObject('key-press-event', (_button, event) => {
                        const key = event.get_key_symbol();
                        if (key !== Clutter.KEY_Delete && key !== Clutter.KEY_KP_Delete)
                            return Clutter.EVENT_PROPAGATE;
                        // A held key would delete one note per repeat, and only the last could be undone.
                        if (!(event.get_flags() & Clutter.EventFlags.FLAG_REPEATED))
                            this._deleteNote(note.id);
                        return Clutter.EVENT_STOP;
                    }, this);
                }
                const surface = noteSurface(note.color, isLightAt(this));
                if (surface) excerpt.set_style('color: inherit;');
                this._noteRows.set(note.id, button);
                this._noteColors.set(button, note.color);
                this._list.add_child(button);
            }
            for (const image of images.values())
                image.destroy();
            if (!notes.length)
                this._list.add_child(label('Notes you add appear here', 'andromeda-widget-detail'));
            else if (focusIndex >= 0) {
                const focus = this._noteRows.get(focusId) ?? this._list.get_child_at_index(Math.min(focusIndex, notes.length - 1));
                focus.grab_key_focus();
            }
        }
        this._syncStyle();
        this.queue_relayout();
    }

    _itemEditor(config, save, activate) {
        const editor = new NoteWidget({config, saveConfig: this._interactive ? save : null,
            checklistItem: true, saveImmediately: true, editingRoot: this._checkScroll, hint: 'List item',
            onActivate: activate, onEditing: editing => {
                if (editing) this._checkEditing = true;
                else if (!this._updatingChecklist) this.endEditing();
            }});
        editor.add_style_class_name('andromeda-widget-note-inline-body');
        editor.entry.add_style_class_name('andromeda-widget-checklist-entry');
        return editor;
    }

    _syncChecklist(note, locked) {
        if (this._updatingChecklist) return;
        this._updatingChecklist = true;
        try {
            if (this._checkId !== note?.id || !note?.checklist) {
                this._saveChecklist();
                this._checklist.destroy_all_children();
                this._checkRows.clear();
                this._newItem = null;
                this._newItemRow = null;
                this._draftFits = true;
                this._revealDraft = false;
                this._draft = {text: '', spans: []};
                this._checkId = note?.id;
            }
            this._checkButtons = [];
            if (!note?.checklist) return;
            for (const [id, row] of this._checkRows) {
                if (!note.checklist.some(item => item.id === id)) {
                    this._checkRows.delete(id);
                    this._checklist.remove_child(row);
                    row.destroy();
                }
            }
            for (const [index, item] of note.checklist.entries()) {
                let row = this._checkRows.get(item.id);
                const config = {...checklistItemState(note, index), color: note.color, locked};
                if (!row) {
                    const toggle = new St.Button({style_class: 'andromeda-widget-checklist-item', label: '☐',
                        y_align: Clutter.ActorAlign.START});
                    const editor = this._itemEditor(config, state => {
                        const current = this._store?.notes.get(note.id);
                        if (!this._alive || this.locked || !current?.checklist) return;
                        const items = current.checklist.map(entry => entry.id === item.id ? {...entry, text: state.text} : entry);
                        this._store.updateNote(note.id, checklistPatch(current, items, item.id, state));
                    }, () => this._beginChecklistDraft());
                    row = new ChecklistRow(toggle, editor);
                    row._toggle = toggle;
                    toggle.connectObject('clicked', () => {
                        if (this._interactive && !this.locked)
                            this._store.toggleNoteItem(note.id, item.id);
                    }, row);
                    this._checkRows.set(item.id, row);
                    this._checklist.insert_child_at_index(row, index);
                } else {
                    this._checklist.set_child_at_index(row, index);
                    row._editor.setConfig(config);
                }
                row._toggle.reactive = row._toggle.can_focus = this._interactive && !locked;
                row._toggle.accessible_name = `${item.checked ? 'Uncheck' : 'Check'} ${item.text}`;
                row._toggle.child.text = item.checked ? '☑' : '☐';
                this._checkButtons.push(row._toggle);
            }
            if (!this._newItem && this._interactive) {
                this._newItem = this._itemEditor({...this._draft, color: note.color, locked}, state => {
                    this._draft = {text: state.text, spans: state.spans};
                }, () => { this._commitDraft(); this._beginChecklistDraft(); });
                this._newItem.entry.clutter_text.connectObject('key-focus-out', () => this.queue_relayout(), this._newItem);
                const plus = new St.Label({text: '+', style_class: 'andromeda-widget-checklist-item',
                    y_align: Clutter.ActorAlign.START});
                this._newItemRow = new ChecklistRow(plus, this._newItem);
                this._checklist.add_child(this._newItemRow);
            }
            if (this._newItem) {
                this._newItem.setConfig({...this._draft, color: note.color, locked});
                this._newItem.visible = !locked;
                this._syncDraftVisibility();
            }
        } finally { this._updatingChecklist = false; }
    }

    _commitDraft() {
        const note = this._store?.notes.get(this._checkId);
        if (!this._draft?.text.trim() || !note?.checklist) return;
        const state = this._draft;
        this._draft = {text: '', spans: []};
        const item = {id: GLib.uuid_string_random(), text: state.text, checked: false};
        this._store.updateNote(note.id, checklistPatch(note, [...note.checklist, item], item.id, state));
        if (this._alive)
            this._newItem?.setConfig({...this._draft, color: note.color, locked: !!this.locked});
    }

    _saveChecklist() {
        this._commitDraft();
        const note = this._store?.notes.get(this._checkId);
        if (this._checkEditing && note?.checklist?.some(item => !item.text.trim()))
            this._store.updateNote(note.id, checklistPatch(note, note.checklist.filter(item => item.text.trim())));
        this._checkEditing = false;
    }

    hasTabStops() {
        const button = this._imageButton;
        return !!(button && button.mapped && button.can_focus && !this._renaming && !this._checkEditing &&
            !this._body.entry.clutter_text.editable);
    }

    vfunc_navigate_focus(from, direction) {
        if ((direction === St.DirectionType.TAB_FORWARD || direction === St.DirectionType.TAB_BACKWARD) && this.hasTabStops()) {
            if (from === this._imageButton)
                return false;
            this._imageButton.grab_key_focus();
            return true;
        }
        return super.vfunc_navigate_focus(from, direction);
    }

    containsInput(actor) {
        if (this._imageButton?.contains(actor))
            return true;
        if (this.locked)
            return false;
        if (this._renaming && this._titleEntry.contains(actor))
            return true;
        return this._buttons.some(button => button.contains(actor)) || this._checkScroll?.contains(actor) ||
            this._list?.contains(actor) || this._body?.contains(actor);
    }

    beginRenaming() {
        const note = this._store?.notes.get(this._id());
        if (!this._alive || !this._interactive || this.locked || !note || this._renaming)
            return;
        this.endEditing();
        this._renaming = note.id;
        const text = this._titleEntry.clutter_text;
        text.editable = false;
        this._titleEntry.text = note.title;
        this._chooseButton.hide();
        this._titleEntry.show();
        text.grab_key_focus();
        text.set_selection(0, -1);
    }

    _finishRename(commit) {
        if (!this._renaming)
            return;
        const id = this._renaming;
        this._renaming = null;
        const text = this._titleEntry.clutter_text;
        if (text.has_key_focus())
            global.stage.set_key_focus(null);
        text.editable = false;
        const title = this._titleEntry.text.trim();
        this._titleEntry.hide();
        this._chooseButton.show();
        if (commit && this._alive && !this.locked)
            this._store.updateNote(id, {title});
    }

    beginEditing() {
        if (!this._alive || !this._interactive || this.locked)
            return;
        if (this._store?.notes.get(this._id())?.checklist)
            this._beginChecklistDraft();
        else
            this._body?.beginEditing();
    }

    endEditing() {
        if (!this._alive || this._endingChecklist) return;
        this._endingChecklist = true;
        this._finishRename(true);
        this._body?.endEditing();
        this._newItem?.endEditing();
        for (const row of this._checkRows?.values() ?? []) row._editor.endEditing();
        this._saveChecklist();
        this._syncDraftVisibility();
        this._endingChecklist = false;
    }
});

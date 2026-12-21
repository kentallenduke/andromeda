import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {filesSource, localFolder, specialFolder} from './localFiles.js';
import {LocalCard, PathDialog, accessible, button, column, fileRow, fileThumbnail, iconButton, label, openUri} from './localWidget.js';
import {singleLineText} from './text.js';

export const collectionGroups = () => [
    {id: 'pictures', title: 'Pictures', folder: specialFolder('Pictures'), rule: 'all'},
    {id: 'downloads', title: 'Downloads', folder: specialFolder('Downloads'), rule: 'all'},
    {id: 'documents', title: 'Documents', folder: specialFolder('Documents'), rule: 'documents'},
    {id: 'images', title: 'Recent images', folder: specialFolder('Downloads'), rule: 'images'},
];

export const FilesWidget = GObject.registerClass(
class FilesWidget extends LocalCard {
    _init(context = {}) {
        super._init(context, context.kind === 'file-collections' ? 'File collections' : 'Recent files');
        this._collections = context.kind === 'file-collections';
        this._open = context.openUri ?? openUri;
        this._sourceFactory = context.filesSource ?? filesSource;
        this._groups = this._collectionGroups();
        this._back = iconButton('Back to collections', 'go-previous-symbolic', () => {
            this._folder = null; this._rule = 'all'; this._sync();
        }, this._interactive);
        this._back.visible = false;
        this._header.insert_child_at_index(this._back, 0);
        if (this._collections) {
            this._header.add_child(iconButton('Choose a folder', 'folder-open-symbolic', () => this._choose(), this._interactive));
        } else {
            this._header.add_child(iconButton('Search files', 'system-search-symbolic', () => context.searchFiles?.(), this._interactive));
        }
        this._render();
    }

    _collectionGroups() {
        const hidden = Array.isArray(this._config.hidden) ? this._config.hidden : [];
        const folder = this._config.folder;
        return [...folder ? [{id: 'picked', title: localFolder(folder).get_basename(), folder, rule: 'all'}] : [],
            ...collectionGroups().filter(group => !hidden.includes(group.id))];
    }

    _choose() {
        const hidden = Array.isArray(this._config.hidden) ? this._config.hidden : [];
        // The chosen folder can share a default's name (~/Documents), so its button says which it is.
        const choices = this._groups.map(group => [group.id === 'picked' ? `Remove chosen folder ${group.title}`
            : `Remove ${group.title}`, {remove: group.id}]);
        if (hidden.length)
            choices.push(['Restore default collections', {restore: true}]);
        this._show(new PathDialog('Choose a collection folder', this._config.folder ?? GLib.get_home_dir(), value => {
            if (!this._alive)
                return;
            if (typeof value === 'string')
                this._save({folder: value});
            else if (value.restore)
                this._save({hidden: []});
            else if (value.remove === 'picked')
                this._save({folder: null});
            else
                this._save({hidden: [...hidden, value.remove]});
            this._groups = this._collectionGroups();
            this._folder = null;
            this._sync();
        }, {choices}));
    }

    _watch() {
        this._sources = [];
        if (this._collections && !this._folder) {
            for (const group of this._groups) {
                const source = this._sourceFactory(group.folder, {rule: group.rule});
                this._sources.push(source);
                this._releases.push(source.ref(() => this._render()));
            }
        } else {
            const source = this._source = this._sourceFactory(this._folder ?? null, {rule: this._rule ?? 'all'});
            this._releases.push(source.ref(() => this._render()));
        }
        this._render();
    }

    _drill(record, rule = 'all') {
        if (record.directory) {
            this._folder = record.uri;
            this._rule = rule;
            this._sync();
        } else {
            this._open(record.uri);
        }
    }

    _render() {
        if (!this._alive)
            return;
        this._body.destroy_all_children();
        this._back.visible = !!this._folder;
        this._title.text = this._folder ? singleLineText(localFolder(this._folder).get_basename())
            : this._collections ? 'File collections' : 'Recent files';
        if (this._collections && !this._folder) {
            for (let i = 0; i < this._groups.length; i += 2) {
                const row = accessible(new St.BoxLayout({style_class: 'andromeda-widget-collection-row', x_expand: true}));
                row.layout_manager.homogeneous = true;
                for (const [j, group] of this._groups.slice(i, i + 2).entries()) {
                    const source = this._sources?.[i + j];
                    const record = source?.records.find(file => !file.directory);
                    const content = column({x_expand: true, style_class: 'andromeda-widget-collection-tile'});
                    const image = record ?? {uri: localFolder(group.folder).get_uri(), name: group.title, mime: 'inode/directory',
                        icon: new Gio.ThemedIcon({name: 'folder-symbolic'}), size: 0};
                    content.add_child(fileThumbnail(image, 88));
                    content.add_child(label(group.title));
                    const count = source?.records.length ?? 0;
                    content.add_child(label(source?.loading ? 'Loading…' : source?.error ? 'Unavailable'
                        : count === 1 ? '1 item' : `${count} items`, 'andromeda-widget-local-detail'));
                    row.add_child(button(group.title, content, () => this._drill({uri: localFolder(group.folder).get_uri(), directory: true}, group.rule),
                        this._interactive));
                }
                this._body.add_child(row);
            }
            if (!this._groups.length)
                this._empty('No collections. Choose a folder to add one.');
            return;
        }
        const source = this._source, records = source?.records ?? [];
        for (const record of records)
            this._body.add_child(fileRow(record, () => this._drill(record), this._interactive));
        if (!records.length)
            this._empty(source?.loading ? 'Loading files…' : source?.error || (this._folder ? 'This folder is empty'
                : 'Open a local file to see it here'));
        if (this._folder)
            this._body.add_child(button('Open folder in Files', label('Open in Files'), () => this._open(localFolder(this._folder).get_uri()), this._interactive));
        else if (!this._collections)
            this._body.add_child(button('Open Files', label('Open Files'), () => this._open(localFolder('~').get_uri()), this._interactive));
    }
});

export const FileActionsWidget = GObject.registerClass(
class FileActionsWidget extends St.Widget {
    _init(context = {}) {
        super._init({style_class: 'andromeda-widget andromeda-widget-local', x_expand: true, y_expand: true, clip_to_allocation: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._alive = true;
        this._dialogs = new Set();
        this._cancellable = new Gio.Cancellable();
        const active = !context.preview && !!context.saveConfig;
        const open = context.openUri ?? openUri;
        const actions = [
            ['New folder in Home', 'folder-new-symbolic', () => {
                const dialog = new PathDialog('New folder in Home', '', name => {
                    const file = Gio.File.new_for_path(GLib.get_home_dir()).get_child(name);
                    file.make_directory_async(GLib.PRIORITY_DEFAULT, this._cancellable, (object, result) => {
                        try {
                            object.make_directory_finish(result);
                            if (this._alive) open(object.get_uri());
                        } catch (error) {
                            if (this._alive) Main.notify('Could not create folder', error.message);
                        }
                    });
                }, {name: true});
                this._dialogs.add(dialog);
                dialog.connect('destroy', () => this._dialogs.delete(dialog));
                dialog.open();
            }],
            ['Open Files', 'folder-symbolic', () => open(localFolder('~').get_uri())],
            ['Open Downloads', 'folder-download-symbolic', () => open(localFolder(specialFolder('Downloads')).get_uri())],
            ['Search files', 'system-search-symbolic', () => context.searchFiles?.()],
        ];
        this._buttons = actions.map(([name, icon, action]) => {
            const actor = iconButton(name, icon, action, active);
            actor.x_align = actor.y_align = Clutter.ActorAlign.FILL;
            this.add_child(actor);
            return actor;
        });
        this._buttons[0].add_style_class_name('primary');
        this.connect('destroy', () => {
            this._alive = false;
            this._cancellable.cancel();
            for (const dialog of [...this._dialogs]) dialog.destroy();
            this._dialogs.clear();
        });
    }

    containsInput(actor) { return this._buttons.some(control => control.contains(actor)); }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor, w = box.get_width(), h = box.get_height();
        const inset = 12 * s, gap = 8 * s, width = Math.max(0, (w - 2 * inset - 3 * gap) / 4);
        this._buttons.forEach((actor, i) => actor.allocate(new Clutter.ActorBox({x1: inset + i * (width + gap),
            y1: inset, x2: inset + i * (width + gap) + width, y2: Math.max(inset, h - inset)})));
    }
});

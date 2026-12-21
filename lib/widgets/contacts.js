import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

import {contactActions, contactGlyph, contactLayout, contactTileLayout, contactsSource,
    individualContactActions, individualContactLayout} from './contactsData.js';
import {LocalCard, accessible, avatar, button, column, iconButton, label, openUri} from './localWidget.js';
import {singleLineText} from './text.js';
import {watchClock} from './clock.js';
import {RevealBounds, RoundedBoxClip} from '../roundedClip.js';

export function openContact(contact, app = GioUnix.DesktopAppInfo.new('org.gnome.Contacts.desktop')) {
    if (!app) {
        Main.notify('Contacts is not installed');
        return;
    }
    const context = global.create_app_launch_context(0, -1);
    const launch = args => {
        // Flatpak exports wrap URI placeholders in @@ markers. Launch the app
        // directly so contact options reach Contacts, not Flatpak's file forwarder.
        const command = app.get_string('X-Flatpak') === 'org.gnome.Contacts'
            ? ['flatpak', 'run', 'org.gnome.Contacts']
            : GLib.shell_parse_argv(app.get_commandline())[1]
                .filter(arg => !/^%[fFuU]$/u.test(arg) && !arg.startsWith('@@'));
        command.push(...args);
        Gio.AppInfo.create_from_commandline(command.map(arg => GLib.shell_quote(arg.replaceAll('%', '%%'))).join(' '),
            'Contacts', Gio.AppInfoCreateFlags.NONE).launch([], context);
    };
    if (contact?.individualId) {
        try { launch(['--individual', contact.individualId]); return; } catch (error) {
            console.warn(`andromeda contact: ${error.message}`);
        }
    }
    if (contact?.email) {
        try { launch(['--email', contact.email]); return; } catch (error) {
            console.warn(`andromeda contact: ${error.message}`);
        }
    }
    app.launch([], context);
}

const ContactPerson = GObject.registerClass(
class ContactPerson extends St.Widget {
    _init(contact) {
        super._init({min_width: 0});
        accessible(this);
        this._avatar = avatar(contact, 48);
        this._nameLabel = label(contact.name, 'andromeda-widget-contact-name');
        this.add_child(this._avatar);
        this.add_child(this._nameLabel);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const w = box.get_width(), h = box.get_height();
        const nameHeight = Math.max(16 * s, Math.ceil(this._nameLabel.get_preferred_height(w)[1]));
        const layout = contactTileLayout(w / s, h / s, Math.min(nameHeight, h) / s);
        for (const [actor, b] of [[this._avatar, layout.avatar], [this._nameLabel, layout.name]])
            actor.allocate(new Clutter.ActorBox({x1: Math.round(b.x * s), y1: Math.round(b.y * s),
                x2: Math.round((b.x + b.width) * s), y2: Math.round((b.y + b.height) * s)}));
    }
});

const ContactChooser = GObject.registerClass(
class ContactChooser extends ModalDialog.ModalDialog {
    _init(source, selected, choose, single = false) {
        super._init({styleClass: 'andromeda-note-dialog', destroyOnClose: true});
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this.contentLayout.add_style_class_name('andromeda-widget');
        this.contentLayout.add_style_class_name('andromeda-widget-surface');
        this.contentLayout.set_size(Math.min(400 * s, Main.layoutManager.primaryMonitor.width - 64 * s),
            Math.min(460 * s, Main.layoutManager.primaryMonitor.height - 128 * s));
        this.contentLayout.add_child(label(single ? 'Choose a contact' : 'Choose up to four contacts', 'andromeda-widget-local-title'));
        const picked = new Set(selected);
        const list = column({x_expand: true});
        const render = () => {
            list.destroy_all_children();
            for (const contact of source.records) {
                const checked = picked.has(contact.id);
                const row = accessible(new St.BoxLayout({style_class: 'andromeda-widget-file-row', x_expand: true}));
                row.add_child(avatar(contact, 40));
                const nameLabel = label(contact.name);
                nameLabel.y_align = Clutter.ActorAlign.CENTER;
                nameLabel.x_expand = true;
                row.add_child(nameLabel);
                row.add_child(new St.Icon({icon_name: 'object-select-symbolic', icon_size: 16,
                    opacity: checked ? 255 : 0, y_align: Clutter.ActorAlign.CENTER}));
                const control = button(`${nameLabel.text}${checked ? ', selected' : ''}`, row, () => {
                    if (single) {
                        this.close(); choose([contact.id]);
                        return;
                    }
                    if (picked.has(contact.id)) picked.delete(contact.id);
                    else if (picked.size < 4) picked.add(contact.id);
                    render();
                });
                control.x_align = Clutter.ActorAlign.FILL;
                list.add_child(control);
            }
            if (!source.records.length)
                list.add_child(label(source.loading ? 'Loading contacts…' : 'Add contacts in Contacts first', 'andromeda-widget-local-detail'));
        };
        const scroll = accessible(new St.ScrollView({x_expand: true, y_expand: true,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC}));
        scroll.set_child(list);
        this.contentLayout.add_child(scroll);
        const release = source.ref(render);
        this.setButtons([{label: 'Cancel', key: Clutter.KEY_Escape, action: () => this.close()},
            ...(single ? [] : [{label: 'Use selected', default: true, action: () => { this.close(); choose([...picked]); }}])]);
        this.connect('destroy', release);
    }
});

export const ContactsWidget = GObject.registerClass(
class ContactsWidget extends LocalCard {
    _init(context = {}) {
        super._init(context, 'Favorite contacts');
        this._single = context.kind === 'contact';
        this._body.y_expand = false;
        this._title.visible = false;
        this._contacts = context.contactsSource ?? contactsSource;
        this._open = context.openUri ?? openUri;
        this._handler = context.uriHandler;
        this._now = context.now ?? (() => new Date());
        this._launchContact = context.openContact ?? openContact;
        // typeof keeps display-free test loaders (imports stripped) working without the glyph.
        this._glyph = typeof contactGlyph === 'function' ? contactGlyph : null;
        this._favoriteRow = accessible(new St.Widget());
        this.add_child(this._favoriteRow);
        this._chooseButton = iconButton(this._single ? 'Choose contact' : 'Choose contacts', 'list-add-symbolic',
            () => this.chooseContact(), this._interactive);
        this._header.add_child(this._chooseButton);
        if (this._single)
            this._buildIndividual();
        this._render();
    }

    chooseContact() {
        if (!this._alive || !this._interactive)
            return;
        this._show(new ContactChooser(this._contacts, this._selected().map(contact => contact.id), ids => {
            if (this._alive) { this._save({contactIds: ids}); this._render(); }
        }, this._single));
    }

    _buildIndividual() {
        this.add_style_class_name('andromeda-widget-individual');
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this.add_effect(new RevealBounds());
        this.add_effect(new RoundedBoxClip(28 * s, {local: true}));
        this._portrait = accessible(new St.Widget({clip_to_allocation: true}));
        this.insert_child_at_index(this._portrait, 0);
        this._cardButton = button('Choose a contact', accessible(new St.Widget()), () => {
            if (!this._alive) return;
            const contact = this._selected()[0];
            if (contact) {
                // Folks links EDS personas sharing email. Its chosen persona may
                // belong to another book, so let Contacts resolve that address.
                const linked = contact.email && this._contacts.records.some(other => other.id !== contact.id &&
                    other.email?.toLowerCase() === contact.email.toLowerCase());
                this._launchContact(linked ? {...contact, individualId: null} : contact);
            } else {
                this.chooseContact();
            }
        }, this._interactive, 'andromeda-widget-contact-open');
        this.add_child(this._cardButton);
        this._scrim = accessible(new St.Widget({style_class: 'andromeda-widget-contact-scrim'}));
        this.add_child(this._scrim);
        this._personName = label('', 'andromeda-widget-individual-name', 2);
        this.add_child(this._personName);
        this._birthdayChip = label('🎂 Today', 'andromeda-widget-contact-chip');
        this.add_child(this._birthdayChip);
        this._actions = accessible(new St.Widget());
        this.add_child(this._actions);
    }

    _selected() {
        const ids = Array.isArray(this._config.contactIds) ? this._config.contactIds : null;
        if (this._single) {
            if (this._context.preview && !ids?.length)
                return [this._contacts.records[0] ?? {id: 'sample', name: 'Jamie', phone: '+1555010100'}];
            return (ids ? ids.map(id => this._contacts.records.find(contact => contact.id === id)).filter(Boolean) : []).slice(0, 1);
        }
        // An explicit empty list stays empty. Folks' vCard favorite flag is used
        // only until the user makes their own selection; EDS never gets modified.
        return (ids ? ids.map(id => this._contacts.records.find(contact => contact.id === id)).filter(Boolean)
            : this._contacts.records.filter(contact => contact.favorite)).slice(0, 4);
    }

    _watch() {
        this._releases.push(this._contacts.ref(() => this._render()));
        if (this._single) {
            this._releases.push(watchClock(this, () => {
                if (this._alive && this._now().toDateString() !== this._today)
                    this._syncBirthday();
            }));
        }
    }

    _syncBirthday() {
        if (!this._alive)
            return;
        const now = this._now(), birthday = this._selected()[0]?.birthday;
        this._today = now.toDateString();
        this._birthdayChip.visible = !!birthday && birthday.month === now.getMonth() + 1 && birthday.day === now.getDate();
        this.queue_relayout();
    }

    _renderIndividual() {
        const contact = this._selected()[0];
        this._favoriteRow.visible = this._scroll.visible = this._header.visible = false;
        this._portrait.destroy_all_children();
        this._actions.destroy_all_children();
        this._photo = null;
        this._hasPhoto = !!contact?.avatar && this.mapped;
        this[this._hasPhoto ? 'add_style_class_name' : 'remove_style_class_name']('has-photo');
        if (this._hasPhoto) {
            const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            try {
                this._photo = St.TextureCache.get_default().load_gicon(this.get_theme_node(), contact.avatar, 768, Math.ceil(s), 1);
            } catch (error) {
                console.warn(`andromeda contact photo: ${error.message}`);
                this._hasPhoto = false;
                this.remove_style_class_name('has-photo');
            }
        }
        if (!this._photo) {
            this._photo = label(contact?.name.trim().slice(0, 1).toLocaleUpperCase() || '＋', 'andromeda-widget-contact-monogram');
        }
        this._portrait.add_child(this._photo);
        this._scrim.visible = this._hasPhoto;
        // The prompt wraps so it reads in full, also with larger text; a chosen name stays on one line.
        this._personName.maxLines = contact ? 1 : 3;
        this._personName.clutter_text.line_wrap = !contact;
        this._personName.clutter_text.single_line_mode = !!contact;
        this._personName.text = singleLineText(contact?.name ?? 'Choose a contact');
        this._cardButton.accessible_name = contact ? `Open ${this._personName.text} in Contacts` : 'Choose a contact';
        this.accessible_name = this._cardButton.accessible_name;
        for (const action of individualContactActions(contact, this._handler)) {
            const control = iconButton(action.name, action.icon, () => {
                if (this._alive) this._open(action.uri);
            }, this._interactive);
            control.add_style_class_name('andromeda-widget-contact-action');
            // Fill the 56 dp slot; the shared icon button centers a 40 px circle.
            control.x_align = control.y_align = Clutter.ActorAlign.FILL;
            if (action.glyph && this._glyph)
                control.child.gicon = this._glyph(action.glyph);
            this._actions.add_child(control);
        }
        this._syncBirthday();
    }

    _showActions(contact) {
        const actions = contactActions(contact, this._handler);
        const dialog = new ModalDialog.ModalDialog({styleClass: 'andromeda-note-dialog', destroyOnClose: true});
        dialog.contentLayout.add_style_class_name('andromeda-widget');
        dialog.contentLayout.add_style_class_name('andromeda-widget-surface');
        dialog.contentLayout.set_style('padding: 16px; spacing: 8px;');
        dialog.contentLayout.add_child(avatar(contact, 76));
        const nameLabel = label(contact.name, 'andromeda-widget-local-title');
        nameLabel.set_style('text-align: center;');
        dialog.contentLayout.add_child(nameLabel);
        if (!actions.length)
            dialog.contentLayout.add_child(label('No email or calling app is available', 'andromeda-widget-local-detail'));
        dialog.setButtons([{label: 'Close', key: Clutter.KEY_Escape, action: () => dialog.close()}, ...actions.map(action => ({
            label: action.name, action: () => { dialog.close(); this._open(action.uri); },
        }))]);
        this._show(dialog);
    }

    _render() {
        if (!this._alive)
            return;
        if (this._single) {
            this._renderIndividual();
            return;
        }
        this._body.destroy_all_children();
        const selected = this._selected();
        this._favoriteRow.destroy_all_children();
        this._favoriteRow.visible = !!selected.length;
        // A one-row card has no room for a scrolled hint: the message is the title, beside the add button.
        this._scroll.visible = false;
        this._title.visible = !selected.length;
        for (const contact of selected) {
            this._favoriteRow.add_child(button(contact.name, new ContactPerson(contact),
                () => this._showActions(contact), this._interactive));
        }
        if (!selected.length) {
            this._title.text = this._contacts.loading ? 'Loading contacts…' : this._contacts.available
                ? 'Choose contacts to show here' : 'No address book available';
        }
    }

    containsInput(actor) {
        return super.containsInput(actor) || !!this._favoriteRow?.contains(actor) ||
            !!this._cardButton?.contains(actor) || !!this._actions?.contains(actor);
    }

    vfunc_allocate(box) {
        if (this._single) {
            this._allocateIndividual(box);
            return;
        }
        this.set_allocation(box);
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor, w = box.get_width(), h = box.get_height();
        if (!this._selected().length) {
            const inset = Math.min(12 * s, w / 2), height = Math.min(h, Math.ceil(this._header.get_preferred_height(w - 2 * inset)[1]));
            this._header.allocate(new Clutter.ActorBox({x1: inset, y1: Math.round((h - height) / 2),
                x2: w - inset, y2: Math.round((h + height) / 2)}));
            return;
        }
        const layout = contactLayout(w / s, h / s, this._selected().length);
        const put = (actor, b) => actor.allocate(new Clutter.ActorBox({x1: b.x * s, y1: b.y * s,
            x2: (b.x + b.width) * s, y2: (b.y + b.height) * s}));
        put(this._header, layout.header);
        this._favoriteRow.allocate(new Clutter.ActorBox({x1: 0, y1: 0, x2: w, y2: h}));
        this._favoriteRow.get_children().forEach((tile, i) => put(tile, layout.tiles[i]));
    }

    _allocateIndividual(box) {
        this.set_allocation(box);
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const w = box.get_width(), h = box.get_height();
        const controls = this._actions.get_children();
        const nameHeight = Math.ceil(this._personName.get_preferred_height(w - 32 * s)[1]) / s;
        const chipHeight = this._birthdayChip.visible
            ? Math.ceil(this._birthdayChip.get_preferred_height(Math.min(116 * s, w - 32 * s))[1]) / s : 0;
        const layout = individualContactLayout(w / s, h / s, controls.length, this._birthdayChip.visible,
            Math.max(30, nameHeight), Math.max(40, chipHeight));
        const put = (actor, b) => actor.allocate(new Clutter.ActorBox({x1: Math.round(b.x * s), y1: Math.round(b.y * s),
            x2: Math.round((b.x + b.width) * s), y2: Math.round((b.y + b.height) * s)}));
        const full = {x: 0, y: 0, width: w / s, height: h / s};
        for (const actor of [this._portrait, this._cardButton, this._actions]) put(actor, full);
        put(this._personName, layout.name);
        put(this._scrim, layout.scrim);
        put(this._birthdayChip, layout.chip);
        controls.forEach((control, i) => put(control, layout.buttons[i]));
        if (this._hasPhoto) {
            const [ok, iw, ih] = this._photo.content?.get_preferred_size() ?? [false, 0, 0];
            const cover = ok && iw > 0 && ih > 0 ? Math.max(w / iw, h / ih) : 1;
            const width = ok && iw > 0 ? iw * cover : w, height = ok && ih > 0 ? ih * cover : h;
            this._photo.allocate(new Clutter.ActorBox({x1: (w - width) / 2, y1: (h - height) / 2,
                x2: (w + width) / 2, y2: (h + height) / 2}));
        } else {
            const b = layout.avatar;
            const height = Math.ceil(this._photo.get_preferred_height(b.width * s)[1]) / s;
            // Retain the usual portrait position when the glyph fits. A
            // larger monogram can use the full-width portrait beneath the name.
            const top = Math.max(b.y, layout.name.y + layout.name.height);
            const bottom = layout.buttons[0]?.y ?? h / s;
            const visible = top + height <= bottom;
            const portrait = height <= b.height ? b :
                {x: 0, y: Math.min(top, h / s), width: w / s, height: visible ? height : 0};
            this._photo.set_clip(0, 0, portrait.width * s, portrait.height * s);
            put(this._photo, portrait);
        }
    }
});

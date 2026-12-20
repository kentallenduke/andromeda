import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

import {accelerators, ANDROMEDA, conflictMessage, CONFLICT_SCHEMAS, CUSTOM_LIST_KEY, CUSTOM_SHORTCUT, findConflict,
    isValidRecording, keyLimit, MEDIA_KEYS, MUTTER, pickCustomPath, sameShortcut, SHORTCUT_GROUPS} from './lib/shortcutCatalog.js';

const commandModifiers = Gdk.ModifierType.CONTROL_MASK | Gdk.ModifierType.ALT_MASK | Gdk.ModifierType.SUPER_MASK;
const modifierMask = commandModifiers | Gdk.ModifierType.SHIFT_MASK;
const compareAccelerators = {parse: Gtk.accelerator_parse, keyvalToLower: Gdk.keyval_to_lower, modifierMask};
const recordingHint = 'Hold Super, Ctrl, Alt or Shift and press a key. Esc cancels.';
const conflictNavigationKeys = [Gdk.KEY_Tab, Gdk.KEY_ISO_Left_Tab, Gdk.KEY_Return, Gdk.KEY_KP_Enter, Gdk.KEY_space];

let shortcutProvider = null;
function ensureShortcutStyle() {
    if (shortcutProvider)
        return;
    shortcutProvider = new Gtk.CssProvider();
    shortcutProvider.load_from_string(`
        .andromeda-shortcut-changed { min-width: 8px; min-height: 8px; border-radius: 4px; background: var(--accent-bg-color); }
        .andromeda-shortcut-or { font-size: 0.9em; }
        row.andromeda-shortcut-recording { outline: 2px solid var(--accent-color); outline-offset: -2px; border-radius: 12px; }
        .andromeda-shortcut-warning { color: var(--warning-color); }
    `);
    Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), shortcutProvider,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
}

const readKeys = ({settings, key}) => accelerators(settings.get_value(key).deep_unpack());
const includesShortcut = (values, accelerator) =>
    findConflict(accelerator, [{accelerators: values}], null, compareAccelerators).length > 0;
const changed = ({settings, key}) => {
    const value = settings.get_user_value(key);
    return value !== null && !value.equal(settings.get_default_value(key));
};
const keycap = accelerator => new Adw.ShortcutLabel({accelerator, valign: Gtk.Align.CENTER});
const keySuffix = () => new Gtk.Box({spacing: 8, valign: Gtk.Align.CENTER});
const dimLabel = label => new Gtk.Label({label, css_classes: ['dim-label']});

function writeKeys({settings, key}, values) {
    return settings.get_value(key).get_type_string() === 'as'
        ? settings.set_strv(key, values)
        : settings.set_string(key, values[0] ?? '');
}

function fillSuffix(box, values, {modified = false, range = false, overlay = false} = {}) {
    while (box.get_first_child())
        box.remove(box.get_first_child());
    if (modified) {
        box.append(new Gtk.Box({valign: Gtk.Align.CENTER, tooltip_text: 'Changed',
            css_classes: ['andromeda-shortcut-changed']}));
    }
    if (!values.length) {
        box.append(dimLabel('Off'));
        return;
    }
    values.forEach((value, index) => {
        if (index) {
            const separator = dimLabel(range ? 'to' : 'or');
            if (!range)
                separator.add_css_class('andromeda-shortcut-or');
            box.append(separator);
        }
        if (!overlay) {
            box.append(keycap(value));
        } else if (['Super', 'Super_L', 'Super_R'].includes(value)) {
            box.append(keycap('<Super>'));
        } else {
            box.append(new Gtk.Label({label: Gtk.accelerator_get_label(Gdk.keyval_from_name(value), 0)}));
        }
    });
}

// A process-wide settings object must not keep a removed widget alive through its callback.
function connectWeak(settings, signal, sync) {
    const callback = new WeakRef(sync);
    return settings.connect(signal, () => callback.deref()?.());
}

function disconnectSettings(ids) {
    for (const [settings, id] of ids)
        settings.disconnect(id);
}

function watch(activeWatches, widget, watches, sync, until = 'destroy') {
    const ids = watches.map(([settings, signal]) => [settings, connectWeak(settings, signal, sync)]);
    activeWatches.add(ids);
    const disconnect = () => {
        sync = null;
        if (activeWatches.delete(ids))
            disconnectSettings(ids);
    };
    widget.connect(until, disconnect);
    sync();
    return disconnect;
}

function createDialog(title, content) {
    const dialog = new Adw.Dialog({title, content_width: 420});
    const header = new Adw.HeaderBar();
    const toolbar = new Adw.ToolbarView({content});
    toolbar.add_top_bar(header);
    dialog.set_child(toolbar);
    return {dialog, header};
}

class ShortcutRecorder {
    constructor(dialog, row, shortcuts, target, {read, save, canSave, title, update}) {
        Object.assign(this, {dialog, row, shortcuts, target, read, save, canSave, title, update});
        this.recording = false;
        this.conflicts = [];
        this.surface = null;
        this.icon = new Gtk.Image({icon_name: 'input-keyboard-symbolic', visible: false});
        this.pressed = keycap('');
        this.pressed.visible = false;
        row.add_prefix(this.icon);
        row.add_prefix(this.pressed);
        this.suffix = keySuffix();
        if (title)
            row.add_suffix(this.suffix);
        this.warning = new Gtk.Box({spacing: 12, visible: false});
        this.warning.append(new Gtk.Image({icon_name: 'dialog-warning-symbolic', valign: Gtk.Align.START,
            css_classes: ['andromeda-shortcut-warning']}));
        this.message = new Gtk.Label({wrap: true, xalign: 0, hexpand: true});
        this.warning.append(this.message);
        this.cancel = new Gtk.Button({label: 'Cancel', css_classes: ['pill'], visible: false});
        this.replace = new Gtk.Button({label: 'Replace', css_classes: ['pill', 'suggested-action'], visible: false});
        this.cancel.connect('clicked', () => this.stop());
        this.replace.connect('clicked', () => this._replace());
        this.controller = new Gtk.EventControllerKey({propagation_phase: Gtk.PropagationPhase.NONE});
        this.controller.connect('key-pressed', (controller, keyval, keycode, state) =>
            this._keyPressed(controller, keyval, keycode, state));
        dialog.add_controller(this.controller);
        dialog.connect('closed', () => this.stop(false));
    }

    start() {
        if (this.recording || !this.canSave())
            return;
        this.recording = true;
        this.hint = recordingHint;
        this.surface = this.dialog.get_root()?.get_surface();
        this.surface?.inhibit_system_shortcuts(null);
        this.controller.propagation_phase = Gtk.PropagationPhase.CAPTURE;
        this.refresh();
        this.row.grab_focus();
    }

    stop(refresh = true) {
        this.surface?.restore_system_shortcuts();
        this.surface = null;
        this.controller.propagation_phase = Gtk.PropagationPhase.NONE;
        this.recording = false;
        this.conflicts = [];
        if (refresh)
            this.refresh();
    }

    refresh() {
        const {row, recording, conflicts} = this;
        const hasConflict = conflicts.length > 0;
        row.title = recording ? (hasConflict ? '' : 'Press a new shortcut') : this.title;
        row.subtitle = recording && !hasConflict ? this.hint : '';
        if (recording)
            row.add_css_class('andromeda-shortcut-recording');
        else
            row.remove_css_class('andromeda-shortcut-recording');
        this.icon.visible = recording && !hasConflict;
        this.pressed.visible = hasConflict;
        if (hasConflict) {
            this.pressed.accelerator = this.pending;
            const [, keyval, mods] = Gtk.accelerator_parse(this.pending);
            const label = Gtk.accelerator_get_label(keyval, mods);
            this.message.label = conflictMessage(label, conflicts);
        }
        this.warning.visible = this.cancel.visible = hasConflict;
        this.replace.visible = hasConflict && conflicts.every(({replaceable}) => replaceable);
        if (this.title) {
            row.activatable = !recording;
            this.suffix.visible = !recording;
            if (!recording)
                fillSuffix(this.suffix, this.read());
        } else {
            row.visible = recording;
        }
        this.update?.();
    }

    _keyPressed(controller, keyval, keycode, state) {
        const event = controller.get_current_event();
        if (event.is_modifier())
            return true;
        const mods = state & modifierMask;
        if (keyval === Gdk.KEY_Escape && !mods) {
            this.stop();
            return true;
        }
        if (this.conflicts.length && !(mods & commandModifiers) && conflictNavigationKeys.includes(keyval))
            return false;
        const [translated, unshifted] = this.dialog.get_display().translate_key(keycode, 0, event.get_layout());
        keyval = translated ? Gdk.keyval_to_lower(unshifted) : 0;
        // GDK omits the XF86 prefix from names in the XF86 keysym range.
        const keyName = (keyval & 0xffff0000) === 0x10080000 ? 'XF86' : Gdk.keyval_name(keyval);
        if (!isValidRecording(keyName, mods, commandModifiers)) {
            this._showHint('Add Super, Ctrl or Alt to this key.');
            return true;
        }
        const accelerator = Gtk.accelerator_name(keyval, mods);
        const [valid, parsedKeyval, parsedMods] = Gtk.accelerator_parse(accelerator);
        if (!valid || parsedKeyval !== keyval || parsedMods !== mods)
            this._showHint("This key can't be used for a shortcut.");
        else
            this._check(accelerator);
        return true;
    }

    _showHint(hint) {
        this.conflicts = [];
        this.hint = hint;
        this.refresh();
    }

    checkConflict(accelerator) {
        const conflicts = this.shortcuts.findConflict(accelerator, this.target);
        if (!conflicts.length)
            return false;
        this.pending = accelerator;
        this.conflicts = conflicts;
        if (this.recording)
            this.refresh();
        else
            this.start();
        return true;
    }

    _check(accelerator) {
        if (!this.canSave() || includesShortcut(this.read(), accelerator)) {
            this.stop();
            return;
        }
        if (!this.checkConflict(accelerator)) {
            this.stop();
            this.save(accelerator);
        }
    }

    _replace() {
        if (!this.replace.visible)
            return;
        const accelerator = this.pending;
        if (!this.canSave(accelerator)) {
            this.stop();
            return;
        }
        // A new owner or a newly locked key needs a new warning before any writes.
        const conflicts = this.shortcuts.findConflict(accelerator, this.target);
        if (conflicts.some(({source, replaceable}) => !replaceable ||
            !this.conflicts.some(conflict => sameShortcut(source, conflict.source)))) {
            this.conflicts = conflicts;
            this.refresh();
            return;
        }
        const cleared = [];
        const replaced = conflicts.every(({source, remaining}) => {
            const previous = source.settings.get_user_value(source.key);
            if (!writeKeys(source, remaining))
                return false;
            cleared.push({source, previous});
            return true;
        });
        if (replaced) {
            this.stop();
            if (this.save(accelerator))
                return;
        }
        for (const {source: {settings, key}, previous} of cleared) {
            if (previous === null)
                settings.reset(key);
            else
                settings.set_value(key, previous);
        }
    }
}

export class ShortcutPreferences {
    constructor(settings) {
        this.settings = settings;
        this._schemaSource = Gio.SettingsSchemaSource.get_default();
        this._settingsBySchema = new Map([[ANDROMEDA, settings]]);
        this._watches = new Set();
        const custom = this._schemaSource?.lookup(CUSTOM_SHORTCUT, true);
        this._customSchema = ['name', 'command', 'binding'].every(key => custom?.has_key(key)) ? custom : null;
    }

    destroy() {
        for (const ids of this._watches)
            disconnectSettings(ids);
        this._watches.clear();
    }

    _settingsFor(schema) {
        if (!this._settingsBySchema.has(schema)) {
            const definition = this._schemaSource?.lookup(schema, true);
            this._settingsBySchema.set(schema, definition ? new Gio.Settings({settings_schema: definition}) : null);
        }
        return this._settingsBySchema.get(schema);
    }

    _availableRows(rows) {
        return rows.flatMap(row => {
            const settings = this._settingsFor(row.schema);
            const keys = row.rangeKeys ?? [row.key];
            return keys.every(key => settings?.settings_schema.has_key(key)) ? [{...row, settings, keys}] : [];
        });
    }

    _customSettings(path) {
        return new Gio.Settings({settings_schema: this._customSchema, path});
    }

    _resetCustom(settings) {
        settings.delay();
        for (const key of ['name', 'command', 'binding'])
            settings.reset(key);
        settings.apply();
    }

    _customPaths() {
        const media = this._settingsFor(MEDIA_KEYS);
        return media?.settings_schema.has_key(CUSTOM_LIST_KEY) ? media.get_strv(CUSTOM_LIST_KEY) : null;
    }

    _customSources(paths) {
        if (!this._customSchema)
            return [];
        return [...new Set(paths)].flatMap(path => {
            if (!path.startsWith('/') || !path.endsWith('/') || path.includes('//'))
                return [];
            const settings = this._customSettings(path);
            return [{schema: CUSTOM_SHORTCUT, key: 'binding', path, settings,
                title: settings.get_string('name') || 'Custom shortcut'}];
        });
    }

    findConflict(accelerator, self) {
        const sources = SHORTCUT_GROUPS.flatMap(group => group.rows.flatMap(row => {
            const settings = this._settingsFor(row.schema);
            return (row.rangeKeys ?? [row.key]).filter(key => settings?.settings_schema.has_key(key))
                .map(key => ({...row, key, settings}));
        }));
        for (const schema of CONFLICT_SCHEMAS) {
            const settings = this._settingsFor(schema);
            for (const key of settings?.settings_schema.list_keys() ?? []) {
                if (key === CUSTOM_LIST_KEY || sources.some(source => source.schema === schema && source.key === key))
                    continue;
                if (['as', 's'].includes(settings.get_value(key).get_type_string())) {
                    sources.push({schema, key, settings, summary: settings.settings_schema.get_key(key).get_summary()});
                }
            }
        }
        sources.push(...this._customSources(this._customPaths() ?? []));
        return findConflict(accelerator, sources.map(source => ({...source, accelerators: readKeys(source),
            writable: source.settings.is_writable(source.key)})), self, compareAccelerators);
    }

    createPage() {
        ensureShortcutStyle();
        const page = new Adw.PreferencesPage({name: 'keyboard', title: 'Keyboard', icon_name: 'input-keyboard-symbolic'});
        const editable = [];
        for (const {title, rows} of SHORTCUT_GROUPS) {
            const available = this._availableRows(rows);
            if (!available.length)
                continue;
            const group = new Adw.PreferencesGroup({title});
            for (const row of available) {
                group.add(this._createRow(row));
                if (row.editable)
                    editable.push(row);
            }
            page.add(group);
        }
        const custom = this._createCustomGroup();
        if (custom)
            page.add(custom);
        const last = new Adw.PreferencesGroup();
        const reset = new Adw.ButtonRow({title: 'Reset all shortcuts', css_classes: ['destructive-action']});
        reset.connect('activated', () => this._resetAll(reset, editable));
        last.add(reset);
        page.add(last);
        return page;
    }

    createRow(key, title, name) {
        ensureShortcutStyle();
        return this._createRow({schema: ANDROMEDA, settings: this.settings, key, keys: [key], title, name, editable: true});
    }

    _createRow(binding) {
        const {settings, keys, title, subtitle = '', subtitleKey, editable, name, rangeKeys, schema, key} = binding;
        const row = new Adw.ActionRow({title, subtitle, activatable: editable});
        if (name) {
            row.name = name;
            row.focusable = true;
        }
        const suffix = keySuffix();
        row.add_suffix(suffix);
        const watches = keys.map(name => [settings, `changed::${name}`]);
        const showSubtitle = subtitleKey && this.settings.settings_schema.has_key(subtitleKey);
        if (showSubtitle)
            watches.push([this.settings, `changed::${subtitleKey}`]);
        watch(this._watches, row, watches, () => {
            if (subtitleKey)
                row.subtitle = showSubtitle && this.settings.get_boolean(subtitleKey) ? subtitle : '';
            let values = readKeys(binding);
            if (rangeKeys) {
                const first = values[0];
                const last = readKeys({settings, key: keys.at(-1)})[0];
                values = first && last ? [first, last] : [];
            }
            fillSuffix(suffix, values, {modified: editable && changed(binding), range: !!rangeKeys,
                overlay: schema === MUTTER && key === 'overlay-key'});
        });
        if (editable)
            row.connect('activated', () => this._editShortcut(row, binding));
        return row;
    }

    _editShortcut(parent, binding) {
        const {settings, key, title} = binding;
        const body = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 18,
            margin_start: 24, margin_end: 24, margin_bottom: 24});
        body.append(new Gtk.Label({label: title, xalign: 0, wrap: true, css_classes: ['title-2']}));
        const summary = settings.settings_schema.get_key(key).get_summary();
        if (summary)
            body.append(new Gtk.Label({label: summary, xalign: 0, wrap: true, css_classes: ['dim-label']}));
        const list = new Gtk.ListBox({selection_mode: Gtk.SelectionMode.NONE, css_classes: ['boxed-list']});
        body.append(list);
        const add = new Adw.ButtonRow({title: 'Add shortcut', start_icon_name: 'list-add-symbolic'});
        const recordingRow = new Adw.ActionRow({visible: false, focusable: true, activatable: false});
        list.append(add);
        list.append(recordingRow);
        const footer = new Gtk.Box({spacing: 12});
        const reset = new Gtk.Button({label: 'Reset to default', css_classes: ['flat']});
        const done = new Gtk.Button({label: 'Done', css_classes: ['pill', 'suggested-action']});
        const {dialog} = createDialog('Edit shortcut', body);
        const read = () => readKeys(binding);
        const canSave = accelerator => {
            const values = read();
            return settings.is_writable(key) && values.length < keyLimit(settings.get_value(key).get_type_string()) &&
                !includesShortcut(values, accelerator);
        };
        const recorder = new ShortcutRecorder(dialog, recordingRow, this, binding, {
            read, canSave, title: '', save: value => writeKeys(binding, [...read(), value]),
            update: () => {
                add.visible = !recorder.recording && read().length < keyLimit(settings.get_value(key).get_type_string());
                done.visible = !recorder.conflicts.length;
            },
        });
        body.append(recorder.warning);
        footer.append(reset);
        footer.append(new Gtk.Box({hexpand: true}));
        for (const button of [done, recorder.cancel, recorder.replace])
            footer.append(button);
        body.append(footer);
        add.connect('activated', () => recorder.start());
        done.connect('clicked', () => { recorder.stop(); dialog.close(); });
        reset.connect('clicked', () => { recorder.stop(); settings.reset(key); });

        let rows = [];
        watch(this._watches, dialog, [[settings, `changed::${key}`]], () => {
            for (const row of rows)
                list.remove(row);
            rows = read().map((accelerator, index) => {
                const row = new Adw.ActionRow();
                row.add_prefix(keycap(accelerator));
                const button = new Gtk.Button({icon_name: 'user-trash-symbolic', tooltip_text: 'Remove',
                    css_classes: ['flat'], valign: Gtk.Align.CENTER});
                const [, keyval, mods] = Gtk.accelerator_parse(accelerator);
                button.update_property([Gtk.AccessibleProperty.LABEL], [`Remove ${Gtk.accelerator_get_label(keyval, mods)}`]);
                button.connect('clicked', () => {
                    recorder.stop();
                    writeKeys(binding, read().filter((_, position) => position !== index));
                });
                row.add_suffix(button);
                list.insert(row, index);
                return row;
            });
            reset.sensitive = !settings.get_value(key).equal(settings.get_default_value(key));
            if (recorder.recording && !canSave())
                recorder.stop();
            else
                recorder.refresh();
        }, 'closed');
        dialog.present(parent);
    }

    _createCustomGroup() {
        const media = this._settingsFor(MEDIA_KEYS);
        if (!this._customSchema || !media?.settings_schema.has_key(CUSTOM_LIST_KEY))
            return null;
        const group = new Adw.PreferencesGroup({title: 'Custom shortcuts'});
        const add = new Adw.ButtonRow({title: 'Add custom shortcut', name: 'custom-shortcuts',
            start_icon_name: 'list-add-symbolic'});
        add.connect('activated', () => this._editCustom(add));
        group.add(add);
        let rows = [];
        watch(this._watches, group, [[media, `changed::${CUSTOM_LIST_KEY}`]], () => {
            for (const {row, disconnect} of rows) {
                disconnect();
                group.remove(row);
            }
            group.remove(add);
            rows = this._customSources(this._customPaths()).map(binding => {
                const row = new Adw.ActionRow({activatable: true, use_markup: false});
                const suffix = keySuffix();
                row.add_suffix(suffix);
                const disconnect = watch(this._watches, row, [[binding.settings, 'changed']], () => {
                    row.title = binding.settings.get_string('name') || 'Custom shortcut';
                    fillSuffix(suffix, readKeys(binding));
                });
                row.connect('activated', () => this._editCustom(row, binding));
                group.add(row);
                return {row, disconnect};
            });
            group.add(add);
        });
        return group;
    }

    _editCustom(parent, binding = null) {
        const editing = !!binding;
        const page = new Adw.PreferencesPage();
        const {dialog, header} = createDialog(editing ? 'Edit custom shortcut' : 'Add custom shortcut', page);
        header.show_start_title_buttons = header.show_end_title_buttons = false;
        const cancel = new Gtk.Button({label: 'Cancel'});
        const confirm = new Gtk.Button({label: editing ? 'Save' : 'Add', css_classes: ['suggested-action']});
        header.pack_start(cancel);
        header.pack_end(confirm);
        const group = new Adw.PreferencesGroup();
        const initial = {
            name: binding?.settings.get_string('name') ?? '',
            command: binding?.settings.get_string('command') ?? '',
            binding: binding ? readKeys(binding)[0] ?? '' : '',
        };
        const name = new Adw.EntryRow({title: 'Name', text: initial.name});
        const command = new Adw.EntryRow({title: 'Command', text: initial.command});
        const row = new Adw.ActionRow({activatable: true});
        for (const widget of [name, command, row])
            group.add(widget);
        page.add(group);
        let accelerator = initial.binding;
        const warning = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 12, visible: false});
        const recorder = new ShortcutRecorder(dialog, row, this, binding, {
            title: 'Shortcut', read: () => accelerators(accelerator),
            // A locked binding must not offer Replace: the owner would lose the key for nothing.
            canSave: () => !binding || binding.settings.is_writable('binding'),
            save: value => { accelerator = value; recorder.refresh(); return true; },
            update: () => warning.visible = recorder.conflicts.length > 0,
        });
        const buttons = new Gtk.Box({spacing: 12, halign: Gtk.Align.END});
        buttons.append(recorder.cancel);
        buttons.append(recorder.replace);
        warning.append(recorder.warning);
        warning.append(buttons);
        group.add(warning);
        recorder.refresh();
        row.connect('activated', () => recorder.start());
        const sync = () => confirm.sensitive = !!name.text.trim() && !!command.text.trim();
        name.connect('changed', sync);
        command.connect('changed', sync);
        sync();
        cancel.connect('clicked', () => { recorder.stop(); dialog.close(); });
        const media = this._settingsFor(MEDIA_KEYS);
        confirm.connect('clicked', () => {
            if (!confirm.sensitive || (!editing && !media.is_writable(CUSTOM_LIST_KEY)))
                return;
            const paths = this._customPaths();
            const path = binding?.path ?? pickCustomPath(paths);
            if (editing && !paths.includes(path)) {
                dialog.close();
                return;
            }
            const fields = {name: name.text, command: command.text, binding: accelerator};
            // A new path may hold leftovers from an unlisted shortcut: write every field.
            const edits = Object.entries(fields).filter(([key, value]) => !editing || value !== initial[key]);
            if (accelerator !== initial.binding && recorder.checkConflict(accelerator))
                return;
            const settings = this._customSettings(path);
            settings.delay();
            if (!edits.every(([key, value]) => settings.set_string(key, value.trim()))) {
                settings.revert();
                return;
            }
            settings.apply();
            if (!editing && !media.set_strv(CUSTOM_LIST_KEY, [...paths, path])) {
                this._resetCustom(settings);
                return;
            }
            recorder.stop();
            dialog.close();
        });
        if (editing) {
            const removeGroup = new Adw.PreferencesGroup();
            const remove = new Adw.ButtonRow({title: 'Remove shortcut', css_classes: ['destructive-action']});
            remove.connect('activated', () => {
                const paths = this._customPaths();
                if (media.set_strv(CUSTOM_LIST_KEY, paths.filter(path => path !== binding.path)))
                    this._resetCustom(this._customSettings(binding.path));
                recorder.stop();
                dialog.close();
            });
            removeGroup.add(remove);
            page.add(removeGroup);
        }
        dialog.present(parent);
    }

    _resetAll(parent, rows) {
        const dialog = new Adw.AlertDialog({
            heading: 'Reset all shortcuts?',
            body: 'Every shortcut on this page goes back to its default. Custom shortcuts stay.',
            default_response: 'cancel', close_response: 'cancel',
        });
        dialog.add_response('cancel', 'Cancel');
        dialog.add_response('reset', 'Reset');
        dialog.set_response_appearance('reset', Adw.ResponseAppearance.DESTRUCTIVE);
        dialog.connect('response::reset', () => {
            let clipboard;
            for (const row of rows) {
                if (row.key === 'clipboard-shortcut')
                    clipboard = row;
                else
                    row.settings.reset(row.key);
            }
            // Free any conflicting Super+V before the clipboard tries to take it.
            if (clipboard)
                clipboard.settings.reset(clipboard.key);
        });
        dialog.present(parent);
    }
}

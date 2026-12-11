import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

import {assistantIcon} from './assistants.js';
import {checkLocalModels, loopbackModelReady, parseServerAddress, pickModel} from './localModel.js';

export function bindRewriteAvailability(settings, row) {
    const sync = () => {
        row.sensitive = loopbackModelReady(settings);
        row.subtitle = row.sensitive ? '' : 'Rewrite needs a model server on this computer';
    };
    const ids = ['local-model-ready', 'local-model-server'].map(key => settings.connect(`changed::${key}`, sync));
    row.connect('destroy', () => ids.forEach(id => settings.disconnect(id)));
    sync();
}

export function assistantIconFactory(path, assistants) {
    const factory = new Gtk.SignalListItemFactory();
    factory.connect('setup', (_factory, item) => {
        const box = new Gtk.Box({spacing: 8});
        box.append(new Gtk.Image({pixel_size: 20, accessible_role: Gtk.AccessibleRole.PRESENTATION}));
        box.append(new Gtk.Label({xalign: 0}));
        item.child = box;
    });
    factory.connect('bind', (_factory, item) => {
        const provider = assistants.find(assistant => assistant.name === item.item.string);
        const icon = item.child.get_first_child();
        icon.gicon = Gio.FileIcon.new(Gio.File.new_for_path(`${path}/${assistantIcon(provider)}`));
        icon.get_next_sibling().label = provider.name;
    });
    return factory;
}

export function localModelRows(settings, canSave, mapRow) {
    const model = new Adw.ComboRow({name: 'glint-local-model', title: 'Model', use_markup: false});
    const address = new Adw.ActionRow({name: 'glint-local-server', title: 'Server address', activatable: true});
    const entry = new Gtk.Entry({placeholder_text: 'Automatic', valign: Gtk.Align.CENTER, hexpand: true,
        input_purpose: Gtk.InputPurpose.URL});
    entry.update_property([Gtk.AccessibleProperty.LABEL], ['Server address']);
    address.add_suffix(entry);
    address.activatable_widget = entry;
    const status = new Adw.ActionRow({name: 'glint-local-status', title: 'No model server found', use_markup: false});
    const checkAgain = new Gtk.Button({label: 'Check again', valign: Gtk.Align.CENTER});
    status.add_suffix(checkAgain);
    status.activatable_widget = checkAgain;
    const rows = [model, address, status];

    let pending = null;
    let catalog = [];
    let syncing = false;
    const stop = () => {
        const operation = pending;
        pending = null;
        operation?.cancel();
        checkAgain.sensitive = true;
    };
    const syncModel = () => {
        const saved = settings.get_string('local-model-name');
        syncing = true;
        model.selected = Math.max(0, catalog.findIndex(item => item.id === saved) + 1);
        syncing = false;
    };
    const setModels = models => {
        catalog = models;
        // Prefer a model that can take Glint's selection. List text-only models too.
        const suitable = models.filter(item => item.vision !== false);
        const automatic = suitable.length ? pickModel(suitable, {vision: true}) : null;
        syncing = true;
        model.model = Gtk.StringList.new([automatic ? `Automatic (${automatic.id})` : 'Automatic', ...models.map(item => item.id)]);
        syncing = false;
        syncModel();
    };
    const setStatus = (title, description = '') => {
        const current = parseServerAddress(settings.get_string('local-model-server'));
        status.title = current && !current.loopback ? `Your selections are sent to ${current.host}` : title;
        status.subtitle = current && !current.loopback ? [title, description,
            `Desk suggestions and Tidy desks send window titles to ${current.host}`].filter(Boolean).join('\n') : description;
    };
    const check = async () => {
        stop();
        setModels([]);
        setStatus('Looking for a model server…');
        checkAgain.sensitive = false;
        const operation = pending = new Gio.Cancellable();
        try {
            const {server, models} = await checkLocalModels(settings, operation);
            if (operation !== pending)
                return;
            setModels(models);
            if (models.length)
                setStatus(`Connected to ${server.name}`);
            else
                setStatus('No usable local model found');
        } catch {
            if (operation === pending)
                setStatus('No model server found', 'Start Ollama, LM Studio or a llama.cpp server');
        } finally {
            if (operation === pending)
                stop();
        }
    };
    const syncAddress = () => {
        entry.text = settings.get_string('local-model-server');
        entry.remove_css_class('error');
        entry.tooltip_text = null;
        if (mapRow.get_mapped())
            check();
    };
    const saveAddress = () => {
        const text = entry.text.trim();
        const value = parseServerAddress(text);
        if (text && !value) {
            entry.add_css_class('error');
            entry.tooltip_text = 'Enter an HTTP or HTTPS server address';
            return;
        }
        entry.remove_css_class('error');
        entry.tooltip_text = null;
        const normalized = value?.url ?? '';
        if (canSave() && normalized !== settings.get_string('local-model-server')) {
            settings.set_boolean('local-model-ready', false);
            settings.set_string('local-model-server', normalized);
        }
        entry.text = normalized;
    };
    const syncVisibility = () => {
        const selected = settings.get_string('magic-pointer-assistant') === 'local';
        for (const row of rows)
            row.visible = selected;
    };
    const focus = new Gtk.EventControllerFocus();
    focus.connect('leave', saveAddress);
    entry.add_controller(focus);
    entry.connect('activate', saveAddress);
    checkAgain.connect('clicked', check);
    const mapId = mapRow.connect('map', check);
    const unmapId = mapRow.connect('unmap', stop);
    model.connect('notify::selected', () => {
        if (syncing || !canSave())
            return;
        const choice = catalog[model.selected - 1]?.id ?? '';
        if (choice !== settings.get_string('local-model-name'))
            settings.set_string('local-model-name', choice);
    });
    const ids = [settings.connect('changed::magic-pointer-assistant', syncVisibility),
        settings.connect('changed::local-model-server', syncAddress),
        settings.connect('changed::local-model-name', syncModel)];
    syncAddress();
    syncVisibility();
    setModels([]);
    const cleanup = () => {
        if (!ids.length)
            return;
        stop();
        mapRow.disconnect(mapId);
        mapRow.disconnect(unmapId);
        for (const id of ids.splice(0))
            settings.disconnect(id);
    };
    status.connect('destroy', cleanup);
    return {rows, cleanup};
}

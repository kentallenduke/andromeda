import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

import {assistantIcon} from './assistants.js';
import {adminArgv} from './adminHelper.js';
import {isAtomic, packageManager} from './compatibility.js';
import {checkLocalModels, parseServerAddress, pickModel} from './localModel.js';
import {canRunLocalModel, modelGraphics} from './localModelHardware.js';
import {canSetUpModel, driverChecked, installedModel, MODEL_SERVER_UNIT, MODEL_SETUP_UNIT, modelHelperArgv,
    modelManifest, modelRuntime, runModelCommand, SETUP_TERMINAL_STATES, setupState, setupUnitActive,
    stopModelUnit, waitForModelInstall} from './modelServer.js';

const NO_MODEL = 'No model on this computer yet';
const DOWNLOAD_DESCRIPTION = 'Download one to ask questions without the internet. Ollama, LM Studio and llama.cpp work too';
const DOWNLOAD_FAILED = "Couldn't download the model";
const DRIVER_DESCRIPTION = 'Installs Vulkan support. Asks for your password';
const LIBRARY_DESCRIPTION = 'Installs missing system libraries. Asks for your password';
const LIBRARY_UNAVAILABLE = 'This system is missing a library the model needs';
const RECOMMENDED = 'Recommended: Qwen3-VL 4B with about 8 GB of graphics memory, or Qwen3-VL 30B-A3B with about 24 GB';

export async function removeManagedModel() {
    const {code} = await runModelCommand(modelHelperArgv('remove'));
    if (code)
        throw new Error("Couldn't remove the model");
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

export function localModelRows(settings, canSave, {path, assistantKey, modelKey, rowPrefix, sentTo,
    extraDescription = null, enabledKey = null, mapRow = null, preferVision = true, supported = null}) {
    const model = new Adw.ComboRow({name: `${rowPrefix}-local-model`, title: 'Model', use_markup: false,
        subtitle: RECOMMENDED});
    const address = new Adw.ActionRow({name: `${rowPrefix}-local-server`, title: 'Server address', activatable: true});
    const entry = new Gtk.Entry({placeholder_text: 'Automatic', valign: Gtk.Align.CENTER, hexpand: true,
        input_purpose: Gtk.InputPurpose.URL});
    entry.update_property([Gtk.AccessibleProperty.LABEL], ['Server address']);
    address.add_suffix(entry);
    address.activatable_widget = entry;
    const status = new Adw.ActionRow({name: `${rowPrefix}-local-status`, title: 'No model server found', use_markup: false});
    const checkAgain = new Gtk.Button({label: 'Check again', valign: Gtk.Align.CENTER});
    const manage = new Gtk.Button({visible: false, valign: Gtk.Align.CENTER});
    status.add_suffix(manage);
    status.add_suffix(checkAgain);
    status.activatable_widget = checkAgain;
    const graphics = new Adw.ActionRow({name: `${rowPrefix}-local-graphics`, visible: false,
        title: 'Answers are slow without a graphics driver', subtitle: DRIVER_DESCRIPTION});
    const installGraphics = new Gtk.Button({label: 'Install', valign: Gtk.Align.CENTER});
    graphics.add_suffix(installGraphics);
    graphics.activatable_widget = installGraphics;
    const rows = [model, address, status, graphics];
    let unsupported;
    if (supported) {
        unsupported = new Adw.ActionRow({name: `${rowPrefix}-local-unsupported`, title: 'Only commands work with this choice',
            subtitle: 'A local model needs at least 16 GB of memory. Choose Gemini, ChatGPT or Claude to ask questions, or use a model server on another computer.'});
        rows.unshift(unsupported);
    }
    mapRow ??= model;

    let pending = null;
    let watching = null;
    let installing = null;
    let monitor = null;
    let manifest = null;
    let hardware = null;
    let available = [];
    let choice = '';
    let installed = null;
    let setup = null;
    let action = null;
    let driver = false;
    let busy = false;
    let stateRead = 0;
    let catalog = [];
    let syncing = false;
    const automaticAddress = () => !settings.get_string('local-model-server').trim();
    const stop = () => {
        const operation = pending;
        pending = null;
        operation?.cancel();
        checkAgain.sensitive = true;
    };
    const syncModel = () => {
        if (available.length)
            return;
        const saved = settings.get_string(modelKey);
        syncing = true;
        model.selected = Math.max(0, catalog.findIndex(item => item.id === saved) + 1);
        syncing = false;
    };
    const setModels = models => {
        available = [];
        catalog = models;
        // Prefer a model that can take Glint's selection. List text-only models too.
        const suitable = preferVision ? models.filter(item => item.vision !== false) : models;
        const automatic = suitable.length ? pickModel(suitable, {vision: preferVision}) : null;
        syncing = true;
        model.subtitle = RECOMMENDED;
        model.model = Gtk.StringList.new([automatic ? `Automatic (${automatic.title ?? automatic.id})` : 'Automatic',
            ...models.map(item => item.title ?? item.id)]);
        syncing = false;
        syncModel();
    };
    const setStatus = (title, description = '') => {
        const current = parseServerAddress(settings.get_string('local-model-server'));
        const remote = current && !current.loopback;
        status.title = remote ? sentTo(current.host) : title;
        status.subtitle = remote ? [title, description, extraDescription?.(current.host)].filter(Boolean).join('\n') : description;
    };
    const buttons = (operation, label, check = false) => {
        action = operation;
        manage.label = label;
        manage.visible = Boolean(operation);
        manage.sensitive = !busy;
        checkAgain.visible = check;
        manage.remove_css_class('suggested-action');
        manage.remove_css_class('destructive-action');
        if (operation === 'download' && check)
            manage.add_css_class('suggested-action');
        if (operation === 'remove')
            manage.add_css_class('destructive-action');
        status.activatable_widget = operation ? manage : check ? checkAgain : null;
    };
    const packageDriver = () => {
        graphics.visible = status.visible && driver && automaticAddress();
    };
    const modelSize = id => manifest?.models[id]?.displaySize ??
        (installed ? `${(installed.size / 1e9).toFixed(1)} GB` : available[model.selected]?.[1].displaySize);
    const setupInProgress = () => ['downloading', 'checking'].includes(setup?.state);
    // An unfinished download of a model that isn't offered anymore can't continue.
    const dropRetired = () => {
        if (manifest && setup && setup.state !== 'ready' && !setupInProgress() && !manifest.models[setup.id])
            setup = null;
    };
    const downloadChoices = () => {
        hardware ??= modelGraphics();
        available = Object.entries(manifest.models).filter(([, item]) => !item.minVram || hardware.vram >= item.minVram);
        const wanted = available.findIndex(([id]) => id === (choice || setup?.id));
        syncing = true;
        model.model = Gtk.StringList.new(available.map(([, item]) => `${item.title} (${item.displaySize})`));
        model.selected = Math.max(wanted, 0);
        model.subtitle = available[model.selected][1].note;
        syncing = false;
    };
    const renderSetup = () => {
        if (!automaticAddress())
            return false;
        const state = setup?.state;
        if (manifest && !installed)
            downloadChoices();
        model.sensitive = !setupInProgress() && !busy;
        if (state === 'downloading') {
            const progress = Math.min(100, Math.max(0, Number(setup.progress) || 0));
            setStatus(`Downloading the model ${progress}%`, 'You can close Settings');
            buttons('cancel', 'Cancel');
        } else if (state === 'checking') {
            setStatus('Getting the model ready…');
            buttons(null, '');
        } else if (installed) {
            setStatus(installed.starts === false ? 'Model downloaded' : 'Connected to this computer',
                `${installed.title}, ${modelSize(installed.model)}. Loads when you ask and frees its memory afterwards`);
            buttons('remove', 'Remove');
        } else if (state === 'no-network') {
            setStatus('No internet connection', 'The download continues where it stopped');
            buttons('download', 'Try again');
        } else if (state === 'no-space') {
            const size = modelSize(setup.id);
            setStatus('Not enough space on this computer', size ? `The model needs ${size}` : '');
            buttons('download', 'Try again');
        } else if (state === 'cancelled') {
            setStatus('Download stopped', 'It continues where it stopped');
            buttons('download', 'Download');
        } else if (state === 'download-failed' || state === 'failed') {
            setStatus(DOWNLOAD_FAILED, 'Check your connection and try again');
            buttons('download', 'Try again');
        } else if (manifest) {
            setStatus(NO_MODEL, DOWNLOAD_DESCRIPTION);
            buttons('download', 'Download', true);
        } else {
            return false;
        }
        if (action === 'download' && (!manifest || !canSetUpModel()))
            buttons(null, '', true);
        return true;
    };
    const check = async () => {
        stop();
        if (busy)
            return;
        installed = null;
        driver = false;
        packageDriver();
        setModels([]);
        model.sensitive = true;
        buttons(null, '', true);
        setStatus('Looking for a model server…');
        checkAgain.sensitive = false;
        const operation = pending = new Gio.Cancellable();
        const automatic = automaticAddress();
        try {
            const [result, data] = await Promise.all([
                checkLocalModels(settings, operation).catch(() => null),
                automatic && !manifest ? modelManifest(operation) : manifest,
            ]);
            if (operation !== pending)
                return;
            manifest = data;
            dropRetired();
            const {server, models} = result ?? {server: null, models: []};
            setModels(models);
            const downloaded = automatic ? server?.installed ?? await installedModel(operation) : null;
            if (operation !== pending)
                return;
            installed = server?.installed ?? (downloaded?.starts === false ? downloaded : null);
            if (installed) {
                model.subtitle = '';
                const {engine, gpu, starts} = installed;
                const broken = starts === false;
                const canRepair = !isAtomic() && Boolean(packageManager());
                const needsDriver = broken || !gpu && canRepair && modelGraphics().card &&
                    await driverChecked(operation) !== engine;
                if (operation !== pending)
                    return;
                driver = needsDriver;
                graphics.title = broken ? "The model can't start yet" : 'Answers are slow without a graphics driver';
                graphics.subtitle = broken ? (canRepair ? LIBRARY_DESCRIPTION : LIBRARY_UNAVAILABLE) : DRIVER_DESCRIPTION;
                installGraphics.visible = canRepair;
                graphics.activatable_widget = canRepair ? installGraphics : null;
                packageDriver();
            }
            if (automatic && (installed || (setup && setup.state !== 'ready') || !models.length) && renderSetup())
                return;
            if (models.length) {
                setStatus(`Connected to ${server.name}`);
            } else if (server) {
                setStatus('No usable local model found');
            } else {
                setStatus('No model server found', 'Start Ollama, LM Studio or a llama.cpp server');
            }
        } catch {
            if (operation === pending) {
                if (!renderSetup())
                    setStatus('No model server found', 'Start Ollama, LM Studio or a llama.cpp server');
            }
        } finally {
            if (operation === pending)
                stop();
        }
    };
    const showSetup = next => {
        const previous = setup?.state;
        setup = next;
        dropRetired();
        if (setupInProgress() || (setup && setup.state !== 'ready' && !installed)) {
            renderSetup();
        } else if (setup?.state !== previous) {
            if (!setup)
                settings.set_boolean('local-model-ready', false);
            check();
        }
    };
    const refreshState = async (operation, verify = false) => {
        const read = ++stateRead;
        const next = await setupState(operation);
        const current = () => operation === watching && automaticAddress();
        if (!current())
            return;
        if (read === stateRead)
            showSetup(next);
        const needsCheck = () => !installing && !busy && setupInProgress();
        if (verify && needsCheck() && !await setupUnitActive(operation).catch(() => false) && current() && needsCheck()) {
            const latest = await setupState(operation);
            if (current() && needsCheck()) {
                stateRead++;
                showSetup(SETUP_TERMINAL_STATES.has(latest?.state) ? latest : {state: 'failed', id: setup.id});
            }
        }
    };
    const watch = async () => {
        check();
        if (!canSetUpModel())
            return;
        const operation = watching = new Gio.Cancellable();
        try {
            const dir = await modelRuntime(operation);
            if (operation !== watching)
                return;
            monitor = dir.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, operation);
            monitor.connect('changed', (_monitor, file, other) => {
                if ([file, other].some(item => item?.get_basename() === 'model-setup.json'))
                    refreshState(operation);
            });
            await refreshState(operation, true);
        } catch {
            // Discovery and manually configured servers still work.
        }
    };
    const unwatch = () => {
        stop();
        watching?.cancel();
        watching = null;
        // The transient unit outlives the wait for systemd-run.
        installing?.cancel();
        installing = null;
        monitor?.cancel();
        monitor = null;
    };
    const download = async id => {
        if (!id || busy || installing || !canSave())
            return;
        const operation = installing = new Gio.Cancellable();
        setup = {state: 'downloading', id, progress: 0};
        renderSetup();
        try {
            await waitForModelInstall(id, operation);
        } catch {
            // The state file supplies the result even when the unit exits with an error.
        }
        if (installing !== operation)
            return;
        const next = await setupState(operation);
        if (installing !== operation)
            return;
        installing = null;
        if (automaticAddress() && !busy) {
            stateRead++;
            showSetup(SETUP_TERMINAL_STATES.has(next?.state) ? next : {state: 'failed', id});
        }
    };
    const manageModel = async operation => {
        if (busy || !canSave())
            return;
        busy = true;
        manage.sensitive = model.sensitive = false;
        try {
            if (operation === 'cancel') {
                const {code} = await stopModelUnit(MODEL_SETUP_UNIT);
                if (code && await setupUnitActive(null).catch(() => false))
                    throw new Error(DOWNLOAD_FAILED);
                installing?.cancel();
                installing = null;
                stateRead++;
                setup = {...setup, state: 'cancelled'};
            } else {
                await removeManagedModel();
                setup = installed = null;
                settings.set_boolean('local-model-ready', false);
            }
        } catch {
            if (ids.length && canSave() && automaticAddress()) {
                setStatus(operation === 'remove' ? "Couldn't remove the model" : DOWNLOAD_FAILED,
                    operation === 'remove' ? '' : 'Check your connection and try again');
                manage.sensitive = model.sensitive = true;
            }
            return;
        } finally {
            busy = false;
        }
        if (ids.length && automaticAddress()) {
            renderSetup();
            if (operation === 'remove')
                check();
        }
    };
    manage.connect('clicked', () => {
        if (action === 'download') {
            download(available[model.selected]?.[0]);
            return;
        }
        if (action === 'cancel') {
            manageModel(action);
            return;
        }
        const size = modelSize(installed.model);
        const dialog = new Adw.AlertDialog({heading: 'Remove the model?', body: manifest && !manifest.models[installed.model]
            ? `This deletes ${size}. Andromeda doesn't offer this model anymore, so you can't download it here again`
            : `This deletes ${size}. You can download it again`});
        dialog.add_response('cancel', 'Cancel');
        dialog.add_response('remove', 'Remove');
        dialog.default_response = dialog.close_response = 'cancel';
        dialog.set_response_appearance('remove', Adw.ResponseAppearance.DESTRUCTIVE);
        dialog.connect('response', (_dialog, response) => {
            if (response === 'remove' && ids.length)
                manageModel('remove');
        });
        dialog.present(status.get_root());
    });
    installGraphics.connect('clicked', async () => {
        if (!canSave())
            return;
        installGraphics.sensitive = false;
        try {
            const helper = adminArgv(path, 'status', '--json', 'vulkan').slice(1);
            const statusResult = await runModelCommand(helper);
            const vulkan = statusResult.code === 0 ? JSON.parse(statusResult.stdout).vulkan : null;
            if (typeof vulkan !== 'boolean')
                throw new Error();
            if (!vulkan) {
                const {code, stdout} = await runModelCommand(adminArgv(path, 'packages-install', 'vulkan'));
                if (code === 126)
                    return;
                if (code || !stdout.split('\n').includes('OK packages'))
                    throw new Error();
            }
            const {code} = await runModelCommand(modelHelperArgv('check'));
            if (code)
                throw new Error();
            await stopModelUnit(MODEL_SERVER_UNIT);
            if (ids.length)
                check();
        } catch {
            if (ids.length)
                graphics.subtitle = "Couldn't install it";
        } finally {
            if (ids.length)
                installGraphics.sensitive = true;
        }
    });
    const syncAddress = () => {
        entry.text = settings.get_string('local-model-server');
        entry.remove_css_class('error');
        entry.tooltip_text = null;
        const wasVisible = model.visible;
        syncVisibility();
        if (mapRow.get_mapped() && (mapRow !== model || (wasVisible && model.visible))) {
            check();
            if (automaticAddress() && watching)
                refreshState(watching, true);
        }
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
        const selected = settings.get_string(assistantKey) === 'local' && (!enabledKey || settings.get_boolean(enabledKey));
        const canRun = supported ? supported() : canRunLocalModel(settings.get_string('local-model-server'));
        address.visible = selected;
        model.visible = status.visible = selected && canRun;
        packageDriver();
        if (unsupported)
            unsupported.visible = selected && !canRun;
    };
    const focus = new Gtk.EventControllerFocus();
    focus.connect('leave', saveAddress);
    entry.add_controller(focus);
    entry.connect('activate', saveAddress);
    checkAgain.connect('clicked', check);
    const mapId = mapRow.connect('map', watch);
    const unmapId = mapRow.connect('unmap', unwatch);
    model.connect('notify::selected', () => {
        if (syncing || !canSave())
            return;
        if (available.length) {
            const [id, {note}] = available[model.selected];
            choice = id;
            model.subtitle = note;
            return;
        }
        const selected = catalog[model.selected - 1]?.id ?? '';
        if (selected !== settings.get_string(modelKey))
            settings.set_string(modelKey, selected);
    });
    const ids = [settings.connect(`changed::${assistantKey}`, syncVisibility),
        settings.connect('changed::local-model-server', syncAddress),
        settings.connect(`changed::${modelKey}`, syncModel)];
    if (enabledKey)
        ids.push(settings.connect(`changed::${enabledKey}`, syncVisibility));
    syncAddress();
    setModels([]);
    const cleanup = () => {
        if (!ids.length)
            return;
        unwatch();
        mapRow.disconnect(mapId);
        mapRow.disconnect(unmapId);
        for (const id of ids.splice(0))
            settings.disconnect(id);
    };
    status.connect('destroy', cleanup);
    return {rows, cleanup};
}

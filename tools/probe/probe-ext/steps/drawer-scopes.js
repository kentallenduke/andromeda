import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {allocatedBounds, bouncerKeyboardDevice, featureReady, mode, paintFrame, paintsActor, poll, probeDesktop, probeScale,
    shellErrorsSince, shellLogOffset, shot, spawnTaskbarWindow} from '../common.js';
import {tapKey} from '../interactionPerf.js';

function searchLabels(actor) {
    return actor instanceof St.Label ? [actor] : actor.get_children().flatMap(searchLabels);
}

async function withSearch(ext, check, name, run) {
    if (!['keyfile', 'memory'].includes(GLib.getenv('GSETTINGS_BACKEND')))
        throw new Error(`${name} requires isolated settings`);
    const offset = shellLogOffset();
    const settings = ext.stateObj._settings;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const drawer = await featureReady(ext, 'app-drawer');
    const saved = [];
    const save = (owner, ...keys) => {
        for (const key of keys)
            saved.push([owner, key, owner.get_user_value(key)]);
    };
    save(settings, 'drawer-calculator', 'drawer-search-personal', 'drawer-dictionary',
        'drawer-web-suggestions', 'drawer-web-suggestions-asked');
    save(iface, 'color-scheme');
    const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
    const textScale = Number(GLib.getenv('PROBE_TEXT_SCALE') || 1);
    const until = async (label, predicate) => check(`${name}: ${label}`, await poll(predicate, 6000, 20));
    const rows = key => {
        const section = drawer._resultSections.get(key);
        return section ? drawer._resultChildren(section.group) : [];
    };
    const search = async query => {
        if (!drawer.isOpen)
            drawer.open(null, Main.layoutManager.primaryIndex);
        drawer._entry.grab_key_focus();
        await until('entry focused', () => drawer.isOpen && !drawer.isAnimating &&
            drawer._entry.clutter_text.has_key_focus() && !!Main.inputMethod.currentFocus);
        drawer._entry.set_text(query);
        await until(`results for ${query}`, () => drawer._results.mapped && drawer._renderedQuery === query &&
            !drawer.isAnimating && !drawer._searchTimeoutId && !drawer._resultsRenderId);
        await paintFrame();
    };
    const shots = async (subject, target, verify) => {
        if (mode !== 'shots')
            return;
        const {isLightShell, wantsLightClass} = await import(`file://${ext.path}/lib/shellStyle.js`);
        for (const [scheme, light] of [['prefer-light', true], ['prefer-dark', false]]) {
            iface.set_string('color-scheme', scheme);
            await until(`${scheme} ready`, () => isLightShell() === light &&
                drawer._panel.has_style_class_name('andromeda-drawer-light') === wantsLightClass());
            await ext.stateObj._features.get('dynamic-color')?.whenIdle();
            await paintFrame();
            await until('result allocated', () => target()?.has_allocation());
            drawer._scrollToButton(target());
            await paintFrame();
            await verify?.();
            await shot(`drawer-${subject}-${light ? 'light' : 'dark'}-s${scale}-text${textScale}`, drawer._panel);
        }
    };
    let restoreScale;
    try {
        await probeDesktop(ext, check, name);
        if (scale !== 1)
            restoreScale = await probeScale(check, scale, false, scale === 2 ? 2 : null);
        check(`${name}: display and text scales`,
            Math.abs(global.display.get_monitor_scale(Main.layoutManager.primaryIndex) - scale) < 0.01 &&
            Math.abs(iface.get_double('text-scaling-factor') - textScale) < 0.01);
        settings.set_boolean('drawer-calculator', true);
        settings.set_boolean('drawer-search-personal', true);
        settings.set_boolean('drawer-dictionary', false);
        settings.set_boolean('drawer-web-suggestions', false);
        settings.set_boolean('drawer-web-suggestions-asked', true);
        // Earlier scope searches share the bus with the FileManager1 fixture.
        const disabled = drawer._searchSettings.get_strv('disabled');
        if (!disabled.includes('org.gnome.Nautilus.desktop')) {
            save(drawer._searchSettings, 'disabled');
            drawer._searchSettings.set_strv('disabled', [...disabled, 'org.gnome.Nautilus.desktop']);
        }
        await run({drawer, settings, save, search, rows, shots, until});
    } finally {
        drawer.close(false);
        for (const [owner, key, value] of saved.reverse()) {
            if (value)
                owner.set_value(key, value);
            else
                owner.reset(key);
        }
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
        await restoreScale?.();
    }
    const errors = shellErrorsSince(offset, /JS ERROR|CRITICAL|Can't update stage views/);
    check(`${name}: no shell errors`, !errors.length, errors);
}

const clipboardText = () => new Promise(resolve =>
    St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_clipboard, value) => resolve(value)));

async function withClipboard(ext, run) {
    const history = await featureReady(ext, 'clipboard');
    await history._pinsLoaded;
    const {copyPrivateText} = await import(`file://${ext.path}/features/clipboard.js`);
    const previous = await clipboardText();
    const items = history._items.splice(0);
    const newest = history._newestHash;
    try {
        await run(history);
    } finally {
        copyPrivateText(previous ?? '');
        history._items.splice(0, history._items.length, ...items);
        history._newestHash = newest;
        history._refresh();
    }
}

export async function drawerCalculator(ext, check) {
    await withSearch(ext, check, 'drawerCalculator', async ({drawer, settings, search, shots, until}) => {
        const card = () => drawer._resultRows.get('calculator');
        const texts = () => searchLabels(card()).map(label => label.text);
        settings.set_boolean('drawer-dictionary', true);
        await withClipboard(ext, async () => {
            await search('15% of 240');
            check('drawerCalculator: math card leads results', card() && drawer._resultButtons[0] === card() &&
                drawer._resultChildren(drawer._results)[0] === card() && texts().includes('36') &&
                texts().includes('15% of 240 =') && texts().includes('Calculated on this computer'));
            await shots('calculator', card);
            card()._drawerButtons[1].emit('clicked', Clutter.BUTTON_PRIMARY);
            check('drawerCalculator: Copy copies 36', drawer.isOpen && texts().includes('Copied') &&
                await clipboardText() === '36');
            await until('Copy feedback clears', () => texts().includes('Copy'));
            await search('2^10');
            tapKey(bouncerKeyboardDevice(), Clutter.KEY_Return);
            await until('Enter copies the first result', () => texts().includes('Copied'));
            check('drawerCalculator: copied number has no thousands separators',
                texts().includes('1,024') && await clipboardText() === '1024');
            await search('5 ft in cm');
            const chips = () => card()._drawerButtons.slice(2);
            check('drawerCalculator: equivalent lengths', texts().includes('152.4 cm') && texts().includes('5 ft =') &&
                texts().includes('Also: tap one to copy it') && chips().map(chip => chip.label).join('|') === '1.524 m|60 in|1.667 yd');
            const checkChips = () => until('three chips and labels paint inside the card', () => {
                if (!card()?.has_allocation() || chips().length !== 3)
                    return false;
                const bounds = allocatedBounds(card());
                return chips().every(chip => {
                    if (!chip.has_allocation() || !paintsActor(chip.child) || !chip.child.has_allocation())
                        return false;
                    const rect = allocatedBounds(chip);
                    const style = chip.get_theme_node();
                    return rect.width > 0 && rect.height > 0 && rect.x >= bounds.x && rect.right <= bounds.right &&
                        rect.y >= bounds.y && rect.bottom <= bounds.bottom && chip.child.text === chip.label &&
                        chip.child.width > 0 && chip.child.height > 0 && style.get_border_width(St.Side.TOP) > 0 &&
                        style.get_border_color(St.Side.TOP).alpha > 0;
                });
            });
            await checkChips();
            const node = card().get_theme_node();
            const [, height] = card().child.get_preferred_height(node.adjust_for_width(card().width));
            check('drawerCalculator: content fits before the next section',
                card().height >= node.adjust_preferred_height(height, height)[1] - 1 &&
                card().get_next_sibling().allocation.y1 >= card().allocation.y2 &&
                chips().every(chip => chip.allocation.y2 <= chip.get_parent().height + 1));
            await shots('calculator-units', card, checkChips);
            // Leave room for just the first two even on a wide display.
            const [first, second, third] = chips();
            const row = first.get_parent();
            const gap = row.get_theme_node().get_length('spacing');
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const inset = Math.max(0, Math.floor((row.width - first.width - second.width - gap) / scale));
            try {
                row.set_style(`margin-right: ${inset}px;`);
                await until('third chip wraps below the first', () =>
                    third.has_allocation() && third.allocation.y1 >= first.allocation.y2);
                await checkChips();
                card()._drawerButtons[1].grab_key_focus();
                for (const chip of chips()) {
                    tapKey(bouncerKeyboardDevice(), Clutter.KEY_Tab);
                    await until(`Tab focuses ${chip.label}`, () => chip.can_focus && chip.has_key_focus());
                }
            } finally {
                row.set_style(null);
            }
            card()._drawerButtons[3].emit('clicked', Clutter.BUTTON_PRIMARY);
            check('drawerCalculator: chip copies its own value', await clipboardText() === '60 in');
            settings.set_boolean('drawer-calculator', false);
            await until('switch removes the card', () => !card());
            settings.set_boolean('drawer-calculator', true);
            await until('switch restores the card', () => !!card());
            await search('2026');
            check('drawerCalculator: year has no answer card', !card() && !drawer._resultRows.has('dictionary') &&
                !drawer._resultRows.has('translate'));
        });
    });
}

// Feed the real history reader a KeePassXC selection, then a normal selection.
function seedCopy(history, text, password = false) {
    const clipboard = history._clipboard;
    try {
        history._clipboard = {
            get_mimetypes: () => password ? ['text/plain', 'x-kde-passwordManagerHint'] : ['text/plain'],
            get_text: (_type, callback) => callback(clipboard, text),
        };
        history._readClipboard({});
    } finally {
        history._clipboard = clipboard;
    }
}

export async function drawerClipboardNotes(ext, check) {
    await withSearch(ext, check, 'drawerClipboardNotes', async ({drawer, settings, save, search, rows, shots, until}) => {
        save(settings, 'desktop-widgets-enabled');
        settings.set_boolean('desktop-widgets-enabled', true);
        const desktop = await featureReady(ext, 'desktop');
        await until('desktop ready', () => desktop._ready);
        const {desktopStore} = await import(`file://${ext.path}/lib/desktopStore.js`);
        const store = await desktopStore().load();
        const saved = {items: store.items, quickNote: store.quickNote, quickNoteId: store.quickNoteId};
        const secret = 'inv-password-fixture';
        const ordinary = 'Invoice reference 42';
        const created = [];
        const noteWidget = () => desktop._actors.get(store.noteWidgets(created[0]?.id)[0])?._content;
        try {
            store.items = [];
            desktop._queueRender();
            created.push(store.createNote(false, {title: 'Accounts', text: 'Review the invoice'}));
            created.push(store.createNote(false, {text: 'Shopping list'}));
            const note = () => drawer._resultRows.get(`notes:${created[0].id}`);
            await withClipboard(ext, async history => {
                seedCopy(history, secret, true);
                seedCopy(history, ordinary);
                check('drawerClipboardNotes: KeePassXC marker recognized',
                    history._items.some(item => item.text === secret && item.sensitive));
                await search('in');
                check('drawerClipboardNotes: two characters hide personal results',
                    !rows('clipboard').length && !rows('notes').length);
                await search('inv');
                const [copy] = rows('clipboard');
                check('drawerClipboardNotes: matching copy and note only', rows('clipboard').length === 1 &&
                    copy._drawerTitleLabel.text === ordinary && copy._drawerSubtitleLabel.text.includes('Copied ') &&
                    rows('notes').length === 1 && rows('notes')[0] === note() && note()._drawerTitleLabel.text === 'Accounts' &&
                    note()._drawerSubtitleLabel.text.includes('Edited ') &&
                    !searchLabels(drawer._results).some(label => label.text.includes(secret)));
                const sections = drawer._resultChildren(drawer._results);
                const index = key => sections.indexOf(drawer._resultSections.get(key).header);
                check('drawerClipboardNotes: Web Search, Clipboard, Notes', index('web') < index('clipboard') &&
                    index('clipboard') < index('notes'));
                settings.set_boolean('drawer-search-personal', false);
                await until('personal sections hidden', () => !rows('clipboard').length && !rows('notes').length);
                settings.set_boolean('drawer-search-personal', true);
                await until('live results return from the pool', () => rows('clipboard')[0] === copy && !!note());
                await shots('clipboard-notes', note);
                rows('clipboard')[0].emit('clicked', Clutter.BUTTON_PRIMARY);
                check('drawerClipboardNotes: activating clipboard closes and copies',
                    !drawer.isOpen && await clipboardText() === ordinary);
                await until('drawer closed', () => !drawer.isAnimating);
                await search('inv');
                note().emit('clicked', Clutter.BUTTON_PRIMARY);
                await until('activating the note opens its desktop editor', () => !drawer.isOpen &&
                    noteWidget()?.entry.clutter_text.has_key_focus() && noteWidget().entry.text === created[0].text);
            });
        } finally {
            noteWidget()?.endEditing();
            desktop.select(null);
            for (const note of created)
                store.takeNote(note.id);
            store.items = saved.items;
            store.changed(null, saved);
            desktop._queueRender();
        }
    });
}

export async function drawerShortcuts(ext, check) {
    await withSearch(ext, check, 'drawerShortcuts', async ({drawer, save, search, rows, shots, until}) => {
        const bindings = new Gio.Settings({schema_id: 'org.gnome.shell.keybindings'});
        const key = 'show-screenshot-ui';
        save(bindings, key);
        const current = () => rows('shortcuts').find(row => row._drawerTitleLabel.text === 'Screenshot');
        const caps = () => current()?.child.get_last_child().get_children().map(cap => cap.text).join('|');
        const {acceleratorLabel} = await import(`file://${ext.path}/lib/drawerScopes.js`);
        const first = bindings.get_strv(key).find(value => value && value !== 'disabled');
        if (!first)
            bindings.set_strv(key, ['Print']);
        const initial = acceleratorLabel(first || 'Print').join('|');
        await search('screenshot shortcut');
        check('drawerShortcuts: current Screenshot keys', caps() === initial && !current()._drawerSubtitleLabel);
        current().grab_key_focus();
        const letter = initial === 'Super|Shift|S' ? 'P' : 'S';
        bindings.set_strv(key, [`<Shift><Super>${letter.toLowerCase()}`, 'Print']);
        await until('changed binding updates the focused result', () =>
            caps() === `Super|Shift|${letter}` && global.stage.key_focus === current());
        await paintFrame();
        check('drawerShortcuts: keycaps keep their label widths', current().child.get_last_child().get_children()
            .every(cap => cap.width >= cap.get_preferred_width(-1)[1] - 1));
        await shots('shortcuts', current);
        const open = drawer._openSetting;
        let destination;
        try {
            drawer._openSetting = entry => { destination = {...entry, closed: !drawer.isOpen}; };
            current().emit('clicked', Clutter.BUTTON_PRIMARY);
            check('drawerShortcuts: closes before opening Keyboard shortcuts', destination?.closed &&
                destination.page === 'keyboard' && destination.id === 'keyboard-shortcuts');
        } finally {
            drawer._openSetting = open;
        }
    });
}

export async function drawerCommands(ext, check) {
    await withSearch(ext, check, 'drawerCommands', async ({drawer, settings, save, search, rows, shots, until}) => {
        const terminal = new Gio.Settings({schema_id: 'org.gnome.desktop.default-applications.terminal'});
        const lockdown = new Gio.Settings({schema_id: 'org.gnome.desktop.lockdown'});
        save(settings, 'drawer-commands');
        save(terminal, 'exec', 'exec-arg');
        save(lockdown, 'disable-command-line');
        // Enter waits for every provider before it searches the web, and a cold one can take longer than the poll.
        save(drawer._searchSettings, 'disable-external');
        drawer._searchSettings.set_boolean('disable-external', true);
        const folder = GLib.dir_make_tmp('andromeda-command-XXXXXX');
        const script = `${folder}/fake-terminal`;
        const output = Gio.File.new_for_path(`${folder}/output`);
        const row = () => rows('command')[0];
        try {
            GLib.file_set_contents(script, `#!/bin/sh\nprintf '%s\\n' "$@" > "${folder}/part"\nmv "${folder}/part" "${folder}/output"\n`);
            GLib.chmod(script, 0o755);
            terminal.set_string('exec', script);
            terminal.set_string('exec-arg', '-x');
            await search('mktemp --help');
            check('drawerCommands: one row for a program', rows('command').length === 1 &&
                row()._drawerTitleLabel.text === 'Run mktemp --help');
            check('drawerCommands: Enter picks it when no app matches', !drawer._appResults.length &&
                drawer._firstSearchResult() === row());
            await shots('command', row);
            await search('mktemp president');
            check('drawerCommands: Enter leaves ordinary words alone', !!row() && drawer._firstSearchResult() !== row());
            const searchWeb = drawer._searchWeb;
            let searched = '';
            try {
                drawer._searchWeb = query => { searched = query; };
                tapKey(bouncerKeyboardDevice(), Clutter.KEY_Return);
                check('drawerCommands: Enter searches the web for ordinary words',
                    await poll(() => searched === 'mktemp president', 6000, 20),
                    {searched, open: drawer.isOpen, providers: drawer._providers.map(({id}) => id)});
                check('drawerCommands: ordinary words launch nothing', !output.query_exists(null));
            } finally {
                drawer._searchWeb = searchWeb;
            }
            await search('nosuchprogramhere');
            check('drawerCommands: no row for an unknown word', !row());
            await search('mktemp');
            settings.set_boolean('drawer-commands', false);
            await until('the setting hides the row', () => !row());
            settings.set_boolean('drawer-commands', true);
            await until('the setting shows the row', () => !!row());
            lockdown.set_boolean('disable-command-line', true);
            await until('lockdown hides the row', () => !row());
            lockdown.set_boolean('disable-command-line', false);
            await until('lockdown off shows the row', () => !!row());
            await search("> echo 'a b' | cat; printf 100%");
            check('drawerCommands: > skips web suggestions', drawer._skipWebSuggestions);
            tapKey(bouncerKeyboardDevice(), Clutter.KEY_Return);
            await until('Enter launches the terminal', () => output.query_exists(null));
            const [, bytes] = output.load_contents(null);
            const args = new TextDecoder().decode(bytes);
            check('drawerCommands: the command arrives intact', !drawer.isOpen && args.startsWith('-x\n') &&
                args.endsWith("\necho 'a b' | cat; printf 100%\n"));
        } finally {
            for (const name of ['fake-terminal', 'part', 'output'])
                GLib.unlink(`${folder}/${name}`);
            GLib.rmdir(folder);
        }
    });
}

export async function drawerSearchSwitches(ext, check) {
    await withSearch(ext, check, 'drawerSearchSwitches', async ({settings, save, search, rows, until}) => {
        save(settings, 'drawer-search-windows', 'drawer-search-desks', 'drawer-search-shortcuts');
        const client = spawnTaskbarWindow(ext, 'org.gnome.AndromedaSwitchProbe', '--title=Zebra crossing');
        try {
            const pid = Number(client.get_identifier());
            await until('window mapped', () => global.display.list_all_windows()
                .some(window => window.get_pid() === pid && window.get_compositor_private()?.mapped));
            for (const [section, query] of [['windows', 'zebra'], ['desks', 'desks'], ['shortcuts', 'screenshot shortcut']]) {
                await search(query);
                await until(`${section} show by default`, () => rows(section).length > 0);
                settings.set_boolean(`drawer-search-${section}`, false);
                await until(`${section} hide in open results`, () => !rows(section).length);
                await search('zz');
                await search(query);
                check(`drawerSearchSwitches: ${section} stay hidden on a new search`, !rows(section).length);
                settings.set_boolean(`drawer-search-${section}`, true);
                await until(`${section} come back in open results`, () => rows(section).length > 0);
            }
        } finally {
            client.force_exit();
        }
    });
}

export async function drawerDownloadsDesks(ext, check) {
    const busName = 'org.freedesktop.FileManager1';
    const shown = [];
    const service = Gio.DBusExportedObject.wrapJSObject(`<node>
        <interface name="${busName}">
            <method name="ShowItems">
                <arg type="as" direction="in"/>
                <arg type="s" direction="in"/>
            </method>
        </interface></node>`, {
        ShowItems(uris) { shown.push(...uris); },
    });
    service.export(Gio.DBus.session, '/org/freedesktop/FileManager1');
    let owner, acquired = false;
    try {
        // Queue behind any Files search still winding down from another step.
        owner = Gio.bus_own_name_on_connection(Gio.DBus.session, busName, Gio.BusNameOwnerFlags.NONE,
            () => { acquired = true; }, () => { acquired = false; });
        if (!await poll(() => acquired, 15000, 20))
            throw new Error('Probe could not own FileManager1');
        await withSearch(ext, check, 'drawerDownloadsDesks', async api => {
            await checkDownloads(api, check, shown);
            await checkDesks(ext, check, api);
        });
    } finally {
        if (owner)
            Gio.bus_unown_name(owner);
        service.unexport();
    }
}

async function checkDownloads({drawer, settings, save, search, rows, shots, until}, check, shown) {
    save(settings, 'tote-recent');
    const [file, stream] = Gio.File.new_tmp('drawer-report-XXXXXX');
    try {
        stream.close(null);
        const now = Math.floor(Date.now() / 1000);
        const uri = file.get_uri();
        settings.set_strv('tote-recent', [`download:${now}:${uri}-missing`, `download:${now - 60}:${uri}`]);
        await search('drawer-report');
        const result = () => rows('downloads')[0];
        await until('only the existing download appears', () => rows('downloads').length === 1 &&
            result()._drawerTitleLabel.text === file.get_basename() &&
            result()._drawerSubtitleLabel.text.includes(`Downloaded 1 min ago · ${GLib.format_size(0)}`));
        settings.set_boolean('drawer-search-personal', false);
        await until('personal switch hides Downloads', () => !result());
        settings.set_boolean('drawer-search-personal', true);
        await until('Downloads restored', () => !!result());
        await shots('downloads', result);
        const button = result()._drawerButtons[1];
        check('drawerDownloadsDesks: Show in folder is keyboard accessible', button.can_focus &&
            button.accessible_name === 'Show in folder' && button.child.icon_name === 'folder-open-symbolic' &&
            drawer._resultButtons.includes(button));
        button.emit('clicked', Clutter.BUTTON_PRIMARY);
        await until('Show in folder closes and reveals the right file', () =>
            !drawer.isOpen && !drawer.isAnimating && shown.length === 1 && shown[0] === uri);
    } finally {
        file.delete(null);
    }
}

async function checkDesks(ext, check, {drawer, save, search, rows, shots, until}) {
    const manager = global.workspace_manager;
    const previous = manager.get_active_workspace();
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    save(mutter, 'dynamic-workspaces');
    save(wm, 'num-workspaces', 'workspace-names');
    const appId = 'org.gnome.AndromedaSearchDeskProbe';
    const directory = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/applications`);
    const file = directory.get_child(`${appId}.desktop`);
    const appName = 'Orbit Planner';
    const tracker = Shell.WindowTracker.get_default();
    let client, pid, installed = false;
    const window = () => global.display.list_all_windows().find(w => w.get_pid() === pid);
    try {
        mutter.set_boolean('dynamic-workspaces', false);
        wm.set_int('num-workspaces', Math.max(4, manager.n_workspaces));
        wm.set_strv('workspace-names', ['Home', 'Research', 'Mail', 'Music', ...wm.get_strv('workspace-names').slice(4)]);
        await until('at least four desks', () => manager.n_workspaces >= 4);
        const first = manager.get_workspace_by_index(0);
        const second = manager.get_workspace_by_index(1);
        first.activate(global.get_current_time());
        if (file.query_exists(null))
            throw new Error('Desk fixture already installed');
        GLib.mkdir_with_parents(directory.get_path(), 0o755);
        GLib.file_set_contents(file.get_path(), `[Desktop Entry]\nType=Application\nName=${appName}\nExec=true\nIcon=utilities-terminal\n`);
        installed = true;
        await until('fixture app indexed', () => !!Shell.AppSystem.get_default().lookup_app(file.get_basename()));
        client = spawnTaskbarWindow(ext, appId, '--title=Calendar');
        pid = Number(client.get_identifier());
        await until('fixture window mapped', () => window()?.get_compositor_private()?.mapped &&
            tracker.get_window_app(window())?.get_name() === appName);
        window().change_workspace(second);
        first.activate(global.get_current_time());
        await until('fixture on second desk', () => manager.get_active_workspace() === first && window().get_workspace() === second);
        await search('research');
        const target = () => drawer._resultRows.get('desks:1');
        check('drawerDownloadsDesks: matches by name', target()?._drawerTitleLabel.text === 'Research' &&
            target()._drawerSubtitleLabel.text.includes('Desk 2 · 1 window'));
        await search('orbit');
        check('drawerDownloadsDesks: matches by app', target()?._drawerSubtitleLabel.text.includes(`Desk 2 · ${appName}`));
        await search('desks');
        const desks = rows('desks');
        const checked = desks.filter(row => row.child.get_last_child().icon_name === 'object-select-symbolic');
        check('drawerDownloadsDesks: every desk and a single current check', desks.length === manager.n_workspaces &&
            checked.length === 1 && checked[0] === desks[0] && desks[0].accessible_name === 'Home, current desk');
        await shots('desks', () => rows('desks')[3]);
        target().emit('clicked', Clutter.BUTTON_PRIMARY);
        await until('activating switches desks', () => !drawer.isOpen && !drawer.isAnimating &&
            manager.get_active_workspace() === second);
    } finally {
        drawer.close(false);
        if (client) {
            client.force_exit();
            await poll(() => !window(), 5000);
        }
        previous.activate(global.get_current_time());
        if (installed)
            file.delete(null);
    }
}

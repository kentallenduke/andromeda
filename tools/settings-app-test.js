// No real display or dconf: gjs -m tools/settings-app-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import {checkEmptySystemBus, isolateSystemBus, startEmptySystemBus} from './isolate-system-bus.js';

if (ARGV[0] === '--window')
    checkEmptySystemBus(ARGV[1]);
else
    isolateSystemBus(import.meta.url);

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const assert = (condition, message) => { if (!condition) throw new Error(message); };

async function waitFor(predicate) {
    // Loading a page and moving focus takes over 2 s on a busy machine.
    const deadline = GLib.get_monotonic_time() + 10000000;
    while (!predicate() && GLib.get_monotonic_time() < deadline) {
        await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 25, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        }));
    }
    return predicate();
}

async function testApplicationLoop() {
    const application = new Gio.Application({flags: Gio.ApplicationFlags.NON_UNIQUE});
    assert(typeof application.runAsync === 'function', 'Settings application loop test needs Gio.Application.runAsync');
    let resolved = false;
    application.connect('activate', () => {
        application.hold();
        const timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
            application.release();
            return GLib.SOURCE_REMOVE;
        });
        new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        })).then(() => {
            resolved = true;
            GLib.Source.remove(timeout);
            application.release();
        });
    });
    assert(await application.runAsync([]) === 0 && resolved,
        'a Promise continuation runs during application activation');
    print('PASS: Settings application loop dispatches Promise continuations');
}

function testNavigationGuard() {
    const source = new TextDecoder().decode(root.resolve_relative_path('settings/window.js').load_contents(null)[1]);
    const SettingsWindow = new Function('GObject', 'Adw', 'SETTINGS_INDEX', `
        ${source.replace(/^import[^;]+;\n/gmu, '').replace('export const ', 'const ')}
        return SettingsWindow;
    `)({registerClass: klass => klass}, {ApplicationWindow: class {}}, []);
    let removing = 'agents';
    const pages = new Map([['agents', {title: 'Agents'}], ['glint', {title: 'Glint'}]]);
    const released = [];
    const window = Object.assign(Object.create(SettingsWindow.prototype), {
        _contentStack: {visible_child_name: 'agents', get visible_child() { return pages.get(this.visible_child_name); }},
        _pageRows: pages,
        _pageList: {select_row(row) { this.selected = row; }},
        _contentPage: {title: 'Agents'},
        _about: null,
        _cancelFocus() {},
        _pages: {
            refuseFirmwareClose: () => false,
            removingAddonPage: () => removing,
            closeFirmwarePage() {},
            popAgentAccessPage() {},
            releaseAddonGroups(name) { released.push(name); },
        },
    });
    window._showPage('glint');
    assert(window._contentStack.visible_child_name === 'agents' && window._pageList.selected === pages.get('agents') &&
        !released.length, 'a refused sidebar change restores the Agents selection and keeps its groups');
    removing = null;
    window._showPage('glint');
    assert(window._contentStack.visible_child_name === 'glint' && window._contentPage.title === 'Glint' &&
        released.join() === 'agents', 'sidebar navigation releases the previous feature groups');
}

async function testWindow(schemaDir) {
    const resource = GLib.get_system_data_dirs()
        .map(dir => `${dir}/gnome-shell/org.gnome.Shell.Extensions.src.gresource`)
        .find(file => GLib.file_test(file, GLib.FileTest.EXISTS));
    assert(resource, 'GNOME Shell prefs resource is installed');
    Gio.Resource.load(resource)._register();
    const [{default: Adw}, {default: Gtk}, {PreferencesPages}, {ASSISTANTS}, {SettingsWindow}] = await Promise.all([
        import('gi://Adw?version=1'),
        import('gi://Gtk?version=4.0'),
        import('../prefsPages.js'),
        import('../lib/assistants.js'),
        import('../settings/window.js'),
    ]);

    const metadata = JSON.parse(new TextDecoder().decode(root.get_child('metadata.json').load_contents(null)[1]));
    const source = Gio.SettingsSchemaSource.new_from_directory(schemaDir, Gio.SettingsSchemaSource.get_default(), false);
    const settings = new Gio.Settings({settings_schema: source.lookup(metadata['settings-schema'], true)});
    const application = new Adw.Application();
    application.register(null);
    const pages = new PreferencesPages({path: root.get_path(), uuid: metadata.uuid, metadata, assistants: ASSISTANTS});
    let pageNames = [];
    let aboutClosed = 0;
    let destroyed = 0;
    const createPages = pages.createPreferencesPages.bind(pages);
    pages.createPreferencesPages = settings => {
        const preferences = createPages(settings);
        pageNames = preferences.map(page => page.name);
        return preferences;
    };
    const closeAbout = pages.closeAboutSubpage.bind(pages);
    pages.closeAboutSubpage = () => {
        aboutClosed++;
        closeAbout();
    };
    const destroy = pages.destroy.bind(pages);
    pages.destroy = () => {
        destroyed++;
        destroy();
    };

    const find = (widget, predicate) => {
        if (predicate(widget))
            return widget;
        for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
            const match = find(child, predicate);
            if (match)
                return match;
        }
        return null;
    };
    const window = new SettingsWindow(application, settings, pages);
    window.present();
    try {
        const sidebar = [];
        for (let row = window._pageList.get_first_child(); row; row = row.get_next_sibling())
            sidebar.push(row._pageName);
        assert(pageNames.join() === 'top-bar,appearance,home-screen,glint,agents,phone,sounds,keyboard,lock-login,screen-saver,hot-corners' &&
            sidebar.join() === [...pageNames, 'about'].join(),
            'the sidebar lists the preference pages in order, then About');

        settings.set_int('screen-saver-delay', 17);
        settings.set_int('screen-saver-plugged-in-time', 90);
        settings.set_boolean('screen-saver-song', false);
        settings.set_string('prefs-initial-page', 'screen-saver');
        const saver = window._contentStack.visible_child;
        const saverRow = name => find(saver, widget => widget instanceof Adw.PreferencesRow && widget.name === `screen-saver-${name}`);
        const idle = saverRow('delay');
        const pluggedIn = saverRow('plugged-in-time');
        const session = new Gio.Settings({schema_id: 'org.gnome.desktop.session'});
        const previewButton = find(saverRow('preview'), widget => widget instanceof Gtk.Button && widget.label === 'Preview');
        session.set_uint('idle-delay', 0);
        assert(saverRow('never').visible && previewButton.sensitive, 'Never still allows Preview');
        session.set_uint('idle-delay', 300);
        assert(!saverRow('never').visible, 'Screen Blank updates the page live');
        session.set_uint('idle-delay', 0);
        find(saverRow('never'), widget => widget instanceof Gtk.Button && widget.label === 'Start anyway').emit('clicked');
        assert(!saverRow('never').visible && settings.get_user_value('screen-saver-enabled') !== null,
            'Start anyway records an explicit choice and hides the row');
        session.reset('idle-delay');
        const saverSwitch = find(saver, widget => widget instanceof Adw.SwitchRow && widget.title === 'Screen saver');
        saverSwitch.active = false;
        assert(saver.name === 'screen-saver' && !pluggedIn.is_sensitive() &&
            idle instanceof Adw.ComboRow && idle.selected_item.string === '17 minutes' && pluggedIn.selected_item.string === 'After 90 minutes' &&
            settings.get_int('screen-saver-delay') === 17 && settings.get_int('screen-saver-plugged-in-time') === 90,
        'Turning the saver off keeps custom times and disables the dependent controls');
        assert(!previewButton.sensitive, 'Preview waits until the saver is on');
        saverSwitch.active = true;
        assert(previewButton.sensitive, 'Turning the saver on enables Preview');
        previewButton.emit('clicked');
        assert(settings.get_boolean('screen-saver-preview-requested'), 'Preview asks the Shell to start the saver');
        assert(!settings.get_boolean('screen-saver-download-requested'), 'Turning Prism on needs no download');
        idle.selected = 9;
        assert(settings.get_int('screen-saver-delay') === 0 && idle.selected_item.string === 'Forever',
            'Forever replaces a custom delay');
        idle.selected = 5;
        pluggedIn.selected = 4;
        assert(settings.get_int('screen-saver-delay') === 60 && settings.get_int('screen-saver-plugged-in-time') === 0 &&
            !!find(saver, widget => widget instanceof Gtk.Label &&
                widget.label === 'Plugged in, the screen saver starts after 1 hour and keeps running until you come back. On battery, the screen saver starts after 1 hour or when GNOME would blank the screen, whichever comes first. The screen turns off 5 minutes later unless the computer suspends sooner.'),
        'The dropdowns write integers and update the power caption');
        assert(!saverRow('photo-folder').visible, 'Prism has no folder row');
        settings.set_string('screen-saver-photo-folder', 'file:///nonexistent/andromeda-saver-test');
        settings.set_string('screen-saver-scene', 'drift');
        const selectedTile = find(saverRow('scene'), widget => widget instanceof Gtk.CheckButton && widget.active);
        assert(selectedTile.get_accessible_role() === Gtk.AccessibleRole.RADIO && saverRow('photo-folder').visible &&
            await waitFor(() => saverRow('photo-folder').subtitle.endsWith('(folder not found)')),
        'A photo scene checks its radio tile and shows a missing folder');
        settings.set_string('screen-saver-download', 'error');
        assert(!saverRow('retry').visible, 'A photo scene hides stale download errors');
        settings.set_string('screen-saver-download', 'ready');
        find(saverRow('scene'), widget => widget instanceof Gtk.CheckButton &&
            find(widget, child => child instanceof Gtk.Label && child.label === 'Sky')).active = true;
        assert(settings.get_boolean('screen-saver-download-requested'), 'Choosing Sky requests pictures even after ready');
        settings.set_boolean('screen-saver-download-requested', false);
        saverSwitch.active = false;
        saverSwitch.active = true;
        assert(settings.get_boolean('screen-saver-download-requested'), 'Turning Sky on requests pictures even after ready');
        settings.set_boolean('screen-saver-download-requested', false);
        settings.set_string('screen-saver-download', 'downloading 45');
        assert(saverRow('retry').title === 'Downloading pictures… 45%', 'Download progress follows the Shell');
        settings.set_string('screen-saver-download', 'error');
        find(saverRow('retry'), widget => widget instanceof Gtk.Button && widget.label === 'Try again').emit('clicked');
        assert(settings.get_boolean('screen-saver-download-requested'), 'Retry sets the download request');
        settings.set_string('screen-saver-download', 'ready');
        assert(!saverRow('retry').visible, 'Ready removes the download row');
        for (const key of ['enabled', 'delay', 'plugged-in-time', 'scene', 'photo-folder', 'song', 'preview-requested', 'download', 'download-requested'])
            settings.reset(`screen-saver-${key}`);

        const gtkSettings = Gtk.Settings.get_default();
        gtkSettings.gtk_decoration_layout = 'close,minimize,maximize:appmenu';
        assert(window._split.sidebar.title === 'Settings' && window.title === 'Andromeda Settings',
            'window buttons on the left shorten the sidebar title only');
        gtkSettings.gtk_decoration_layout = 'appmenu:minimize,maximize,close';
        assert(window._split.sidebar.title === 'Andromeda Settings', 'the full sidebar title returns with the buttons on the right');

        settings.set_string('prefs-initial-search', 'dark');
        assert(await waitFor(() => window._sidebarStack.visible_child_name === 'results'), 'dark shows search results');
        const firstResult = window._results.get_row_at_index(0);
        assert(firstResult?._destination.startsWith('appearance/'),
            'the first dark result is on Appearance');
        const focus = window.get_focus();
        assert(window._contentStack.visible_child_name === 'appearance' &&
            window._results.get_selected_row() === firstResult &&
            (focus === window._searchEntry || focus?.is_ancestor(window._searchEntry)),
        'search previews and selects the first result while the search entry keeps focus');
        assert(settings.get_string('prefs-initial-search') === '', 'the search request is reset');

        settings.set_string('prefs-initial-page', 'unknown-page');
        assert(settings.get_string('prefs-initial-page') === '' &&
            window._searchBar.search_mode_enabled && window._searchEntry.text === 'dark' &&
            window.get_focus() === focus && window._results.get_selected_row() === firstResult,
        'an unknown page request is reset and leaves the current search and focus intact');

        const hasClipboardIconResult = () => {
            for (let row = window._results.get_first_child(); row; row = row.get_next_sibling()) {
                if (row._destination === 'top-bar/clipboard-show-icon')
                    return true;
            }
            return false;
        };
        settings.set_boolean('clipboard-enabled', true);
        settings.set_string('prefs-initial-search', 'clipboard');
        assert(await waitFor(hasClipboardIconResult), 'clipboard search includes the dependent icon result');
        settings.set_boolean('clipboard-enabled', false);
        const firstClipboardResult = window._results.get_row_at_index(0);
        assert(!hasClipboardIconResult() && window._searchEntry.text === 'clipboard' &&
            window._sidebarStack.visible_child_name === 'results' && firstClipboardResult &&
            window._contentStack.visible_child_name === firstClipboardResult._destination.split('/')[0] &&
            window._results.get_selected_row() === firstClipboardResult && window.get_focus() === focus,
        'turning off clipboard removes its dependent result and preserves the query, first preview and search focus');

        const entry = window._searchEntry;
        GObject.signal_handlers_block_matched(entry, {signalId: 'search-changed'});
        try {
            entry.text = ' dark theme ';
            assert(window._results.get_row_at_index(0) === firstClipboardResult &&
                firstClipboardResult._destination !== 'appearance/dark-theme',
            'before Enter, the results still show the clipboard query');
            entry.emit('activate');
        } finally {
            GObject.signal_handlers_unblock_matched(entry, {signalId: 'search-changed'});
        }
        assert(window._results.get_row_at_index(0)?._destination === 'appearance/dark-theme' &&
            window._contentStack.visible_child_name === 'appearance' && !window._searchBar.search_mode_enabled &&
            window._sidebarStack.visible_child_name === 'pages', 'Enter refreshes the query, opens Appearance and closes search');
        // The focus itself lands on a frame tick, which headless Broadway never delivers; check the queued target.
        assert(window._focusRow?.title === 'Dark theme', 'Enter queues focus on the preference row for the first result');

        const clockDestinations = ['clock-style', 'clock-color']
            .map(id => `lock-login/${id}`);
        const clockResults = () => {
            const destinations = [];
            for (let row = window._results.get_first_child(); row; row = row.get_next_sibling()) {
                if (clockDestinations.includes(row._destination))
                    destinations.push(row._destination);
            }
            return destinations;
        };
        settings.set_boolean('lock-screen-enabled', true);
        settings.set_string('prefs-initial-search', 'clock');
        assert(await waitFor(() => clockResults().length === 2), 'clock search finds the style and color');
        settings.set_string('prefs-initial-page', 'lock-login/clock-style');
        const {faces, chips, tone} = pages._clockPicker;
        assert(await waitFor(() => faces.get_mapped() && faces.get_width() > 0) &&
            faces.get_child_at_index(9)?.name === 'bubble' && !faces.get_child_at_index(10) &&
            chips.get_child_at_index(9)?.child instanceof Gtk.ToggleButton && !tone.visible,
            'the clock style deep link maps the native picker, with the Automatic slider hidden');
        faces.get_child_at_index(7).activate();
        assert(settings.get_string('lock-clock-face') === 'weather', 'native GTK tile activation selects the face');
        settings.set_boolean('lock-screen-enabled', false);
        assert(!faces.is_sensitive(), 'the native picker follows lock-screen-enabled');
        settings.set_string('prefs-initial-search', 'clock');
        assert(await waitFor(() => window._sidebarStack.visible_child_name === 'results') && !clockResults().length,
            'clock search omits the four dependent controls when the lock screen is disabled');

        settings.set_string('prefs-initial-page', 'home-screen');
        assert(window._contentStack.visible_child_name === 'home-screen' &&
            settings.get_string('prefs-initial-page') === '' && window._sidebarStack.visible_child_name === 'pages',
        'the page request switches to Home Screen, closes search and resets the key');

        for (const [name, icon] of [['glint', 'magic-pointer-cursor-symbolic'],
            ['agents', 'andromeda-agents-symbolic']]) {
            assert(window._pageRows.get(name).child.get_first_child().icon_name === icon, `${name} uses its sidebar glyph`);
        }
        const focused = row => window.get_focus() === row || window.get_focus()?.is_ancestor(row);

        settings.set_value('agents-grants', new GLib.Variant('a{sas}', {claude: []}));
        settings.set_boolean('agents-access', true);
        settings.set_boolean('addon-agents', true);
        settings.set_string('prefs-initial-page', 'agents/agents-sound');
        const agents = window._contentStack.get_child_by_name('agents');
        await pages.loadAddonGroups('agents');
        const sound = find(agents, widget => widget.name === 'agents-sound');
        assert(await waitFor(() => focused(sound)) && pages.addonHeaderRow('agents').activatable_widget.label === 'Turn off',
            'a link to a switch focuses the loaded Agents row on the sidebar page');
        const change = find(agents, widget => widget instanceof Gtk.Button && widget.label === 'Change');
        change.emit('clicked');
        assert(window._contentNavigation.get_visible_page().name === 'agents-grant', 'Change pushes the agent permissions page');
        window.lookup_action('search').activate(null);
        assert(window._contentNavigation.get_visible_page() === window._contentPage &&
            window._searchBar.search_mode_enabled && find(agents, widget => widget.name === 'agents-sound') === sound,
        'starting search pops Change and keeps the Agents groups');
        window.lookup_action('search').activate(null);
        change.emit('clicked');
        settings.set_string('prefs-initial-page', 'agents/agents-access');
        assert(window._contentNavigation.get_visible_page() === window._contentPage &&
            find(agents, widget => widget.name === 'agents-sound') === sound,
        'following an Agents link pops Change and keeps the existing groups');

        const removing = pages.removingAddonPage.bind(pages);
        pages.removingAddonPage = () => 'agents';
        try {
            window._pageList.select_row(window._pageRows.get('glint'));
            settings.set_string('prefs-initial-page', 'appearance');
            settings.set_string('prefs-initial-search', 'dark');
            window.close();
            assert(window._contentStack.visible_child === agents &&
                window._pageList.get_selected_row() === window._pageRows.get('agents') &&
                !window._searchBar.search_mode_enabled && destroyed === 0,
            'the removal guard refuses sidebar changes, deep links, search, and window close');
        } finally {
            pages.removingAddonPage = removing;
        }
        window._pageList.select_row(window._pageRows.get('glint'));
        assert(!find(agents, widget => widget.name === 'agents-sound'), 'leaving Agents drops its live groups');
        settings.set_string('prefs-initial-page', 'add-ons/agents-sound');
        await pages.loadAddonGroups('agents');
        const rebuiltSound = find(agents, widget => widget.name === 'agents-sound');
        assert(rebuiltSound && rebuiltSound !== sound, 'returning builds fresh Agents groups');
        find(agents, widget => widget instanceof Gtk.Button && widget.label === 'Change').emit('clicked');
        settings.set_boolean('addon-agents', false);
        assert(window._contentNavigation.get_visible_page() === window._contentPage &&
            !find(agents, widget => widget.name === 'agents-sound') &&
            pages.addonHeaderRow('agents').activatable_widget.label === 'Turn on',
        'turning Agents off externally pops Change and clears the groups');
        settings.reset('agents-access');
        settings.reset('agents-grants');

        settings.set_string('prefs-initial-page', 'about/firmware-updates');
        assert(window._contentStack.visible_child_name === 'about' &&
            window._contentNavigation.get_visible_page() === window._contentPage && window._contentPage.title === 'About',
        'selecting Firmware updates opens About in the content navigation');
        assert(!await pages.whenAboutReady('firmware') && !pages._aboutFirmware.group.visible &&
            window._contentNavigation.get_visible_page() === window._contentPage,
        'without fwupd the firmware row and nested page both stay hidden');
        window._pageList.select_row(window._pageRows.get('top-bar'));
        assert(aboutClosed === 1 && !window._contentStack.get_child_by_name('about'),
            'leaving About closes its workers and removes the page');
        window.close();
        assert(destroyed === 1, 'closing the window destroys PreferencesPages');
    } finally {
        if (!destroyed)
            window.close();
    }
    print('PASS: Settings window builds real pages, searches, handles deep links and closes its workers');
}

async function runBroadway() {
    const broadway = GLib.find_program_in_path('gtk4-broadwayd');
    assert(broadway, 'gtk4-broadwayd is required for the Settings window test');
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-settings-app-XXXXXX'));
    const runtime = directory.get_path();
    const http = directory.get_child('http.socket');
    const launcher = Gio.SubprocessLauncher.new(Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_PIPE);
    launcher.setenv('XDG_RUNTIME_DIR', runtime, true);
    let daemon = null;
    let systemBus = null;
    try {
        daemon = launcher.spawnv([broadway, `--unixsocket=${http.get_path()}`, ':22']);
        if (!await waitFor(() => http.query_exists(null))) {
            daemon.force_exit();
            const [, , failure] = daemon.communicate_utf8(null, null);
            if (/bind|listen/i.test(failure) && /Operation not permitted|Permission denied/.test(failure)) {
                print('SKIP: Settings window test cannot bind its private Broadway display');
                return;
            }
            throw new Error(failure.trim() || 'Private Broadway display did not start');
        }
        Gio.Subprocess.new(['glib-compile-schemas', `--targetdir=${runtime}`,
            root.get_child('schemas').get_path()], Gio.SubprocessFlags.NONE).wait_check(null);
        launcher.set_flags(Gio.SubprocessFlags.NONE);
        launcher.setenv('GDK_BACKEND', 'broadway', true);
        launcher.setenv('BROADWAY_DISPLAY', ':22', true);
        launcher.setenv('GSETTINGS_BACKEND', 'memory', true);
        launcher.setenv('GTK_A11Y', 'none', true);
        systemBus = startEmptySystemBus(directory, launcher);
        const script = Gio.File.new_for_uri(import.meta.url).get_path();
        launcher.spawnv(['timeout', '30s', 'gjs', '-m', script, '--window', runtime]).wait_check(null);
    } finally {
        for (const process of [daemon, systemBus]) {
            process?.force_exit();
            process?.wait(null);
        }
        const files = directory.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        let info;
        while ((info = files.next_file(null)))
            directory.get_child(info.get_name()).delete(null);
        files.close(null);
        directory.delete(null);
    }
}

if (ARGV[0] === '--window')
    await testWindow(ARGV[1]);
else {
    testNavigationGuard();
    await testApplicationLoop();
    await runBroadway();
}

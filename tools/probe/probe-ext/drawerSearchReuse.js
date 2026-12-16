import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

function tree(actor) {
    return [actor.constructor.name, actor.get_style_class_name?.(), actor.name, actor.text, actor.visible,
        actor.get_children().map(tree)];
}

export async function drawerSearchReuse(ext, check, {featureReady, poll, spawnTaskbarWindow}) {
    if (!['keyfile', 'memory'].includes(GLib.getenv('GSETTINGS_BACKEND')))
        throw new Error('drawerSearchReuse requires isolated settings');
    const {IconPlate} = await import(`file://${ext.path}/lib/iconPlate.js`);
    const settings = ext.stateObj._settings;
    const saved = ['taskbar-enabled', 'app-drawer-enabled', 'drawer-recent-apps', 'drawer-show-recent', 'drawer-web-suggestions',
        'drawer-web-suggestions-asked', 'drawer-dictionary', 'drawer-search-engine'].map(key => [key, settings.get_user_value(key)]);
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const textScale = 'text-scaling-factor';
    const savedTextScale = desktop.get_user_value(textScale);
    const appId = 'org.gnome.AndromedaDrawerReuseProbe';
    const desktopId = `${appId}.desktop`;
    const directory = `${GLib.get_user_data_dir()}/applications`;
    const file = Gio.File.new_for_path(`${directory}/${desktopId}`);
    const install = name => GLib.file_set_contents(file.get_path(),
        `[Desktop Entry]\nType=Application\nName=${name}\nExec=true\nIcon=utilities-terminal\n`);
    const until = async (label, predicate) => {
        if (!await poll(predicate, 10000, 20))
            throw new Error(`drawerSearchReuse: timed out waiting for ${label}`);
    };
    let drawer, client, installed = false;
    const init = IconPlate.prototype._init;
    try {
        Main.overview.hide();
        Main.panel.statusArea.quickSettings.menu.close({animate: false});
        settings.set_boolean('taskbar-enabled', true);
        settings.set_boolean('app-drawer-enabled', true);
        settings.set_boolean('drawer-web-suggestions', false);
        settings.set_boolean('drawer-web-suggestions-asked', true);
        settings.set_boolean('drawer-dictionary', false);
        settings.set_boolean('drawer-show-recent', false);
        drawer = await featureReady(ext, 'app-drawer');
        drawer.close(false);
        if (file.query_exists(null))
            throw new Error('drawerSearchReuse fixture already exists');
        GLib.mkdir_with_parents(directory, 0o755);
        install('Recent Probe');
        installed = true;
        const indexed = name => drawer._appsById.get(desktopId)?.get_name() === name &&
            !drawer._refreshId && !drawer._gridBuildId;
        await until('fixture app', () => indexed('Recent Probe'));
        client = spawnTaskbarWindow(ext, appId, '--title=Recent window', '--renamed-title=Recent changes');
        const pid = Number(client.get_identifier());
        const windowFor = () => global.display.list_all_windows().find(window => window.get_pid() === pid);
        await until('fixture window', () => windowFor()?.get_compositor_private()?.mapped);
        const window = windowFor();
        const keys = [`applications:${desktopId}`, `windows:${window.get_stable_sequence()}`, 'andromeda-settings:show-recent-apps'];
        const open = async () => {
            drawer.open();
            await until('entry focus', () => drawer.isOpen && !drawer.isAnimating && drawer._entry.clutter_text.has_key_focus());
        };
        await open();
        // Exercise local typing only. Remote replies and suggestions are deliberately disposable.
        drawer._startSearch = () => {};
        drawer._destroyParkedResults();
        let rows = 0, plates = 0, rendering = false;
        const build = drawer._buildResultRow;
        drawer._buildResultRow = function (...args) {
            rows++;
            return build.apply(this, args);
        };
        const render = drawer._renderResults;
        drawer._renderResults = function () {
            rendering = true;
            try {
                return render.call(this);
            } finally {
                rendering = false;
            }
        };
        IconPlate.prototype._init = function (...args) {
            if (rendering)
                plates++;
            init.apply(this, args);
        };
        const type = async () => {
            rows = plates = 0;
            // Observe the entry's own repaint. A stage redraw would mask the damage from each key.
            let paints = 0;
            const id = global.stage.connect('after-paint', () => paints++);
            try {
                for (const letter of 'recent') {
                    const before = paints;
                    drawer._entry.clutter_text.insert_text(letter, -1);
                    await until('letter paint', () => paints > before);
                }
            } finally {
                global.stage.disconnect(id);
            }
            await until('results', () => !drawer.isAnimating && !drawer._searchTimeoutId &&
                !drawer._resultsRenderId && keys.every(key => drawer._resultRows.has(key)));
            return JSON.stringify(tree(drawer._results));
        };
        const clear = async () => {
            drawer._entry.set_text('');
            await until('empty results', () => !drawer.isAnimating && !drawer._resultRows.size &&
                !drawer._resultChildren(drawer._results).length);
        };
        const fresh = await type();
        check('drawerSearchReuse: cold search constructs rows and icon plates', rows > 0 && plates > 0, {rows, plates});
        const [app, result, toggle] = keys.map(key => drawer._resultRows.get(key));
        const sections = [...drawer._resultSections];
        await clear();
        const repeat = await type();
        check('drawerSearchReuse: repeated typing builds no rows or icon plates', rows === 0 && plates === 0, {rows, plates});
        check('drawerSearchReuse: same tree and section pairs', repeat === fresh &&
            sections.every(([key, section]) => drawer._resultSections.get(key) === section));
        await clear();
        settings.set_boolean('drawer-show-recent', true);
        client.send_signal(10);
        install('Recent Renamed');
        await until('parked changes', () => indexed('Recent Renamed') && window.get_title() === 'Recent changes');
        await type();
        check('drawerSearchReuse: returning rows show the renamed app, retitled window and changed toggle',
            drawer._resultRows.get(keys[0]) === app && app.accessible_name === 'Recent Renamed' &&
            app.child.get_last_child().text === app.accessible_name && drawer._resultRows.get(keys[1]) === result &&
            result._drawerTitleLabel.text === window.get_title() && drawer._resultRows.get(keys[2]) === toggle &&
            toggle._drawerSwitch.state);

        const staleRows = new Map(drawer._resultRows);
        const staleSections = new Map(drawer._resultSections);
        const stale = new Set([...staleRows.values(), ...[...staleSections.values()].flatMap(({header, group}) => [header, group])]);
        for (const actor of stale)
            actor.connect('destroy', () => stale.delete(actor));
        toggle.grab_key_focus();
        let focusOuts = 0, unmapped = false, painted = false;
        toggle.connect('key-focus-out', () => focusOuts++);
        toggle.connect('notify::mapped', () => unmapped ||= !toggle.mapped);
        const paintId = global.stage.connect('after-paint', () => painted = true);
        try {
            desktop.set_double(textScale, desktop.get_double(textScale) === 1 ? 1.25 : 1);
            global.stage.queue_redraw();
            await until('a frame after the text scale change', () => painted);
        } finally {
            global.stage.disconnect(paintId);
        }
        check('drawerSearchReuse: text scale change keeps the visible results mapped and focused',
            !focusOuts && !unmapped && global.stage.key_focus === toggle &&
            [...staleRows].every(([key, row]) => drawer._resultRows.get(key) === row) &&
            [...staleSections].every(([key, section]) => drawer._resultSections.get(key) === section));
        await clear();
        check('drawerSearchReuse: stale rows and sections are destroyed on leaving the results', !stale.size &&
            !drawer._parkedRows.size && !drawer._parkedSections.size);

        drawer.close(false);
        const warmedWeb = async previous => {
            await until('idle launcher rows', () => !drawer._rowWarmup.pending && drawer._parkedRows.has('web') &&
                drawer._parkedRows.get('web') !== previous);
            return drawer._parkedRows.get('web');
        };
        const beforeBrowser = await warmedWeb();
        const getBrowser = Gio.AppInfo.get_default_for_uri_scheme_async;
        const browser = drawer._appsById.get(desktopId).get_app_info();
        try {
            Gio.AppInfo.get_default_for_uri_scheme_async = async () => browser;
            drawer._appInfoMonitor.emit('changed');
        } finally {
            Gio.AppInfo.get_default_for_uri_scheme_async = getBrowser;
        }
        const afterBrowser = await warmedWeb(beforeBrowser);
        check('drawerSearchReuse: default browser change refreshes the parked web action', drawer._browser === browser);
        const google = settings.get_string('drawer-search-engine') !== 'google';
        settings.set_string('drawer-search-engine', google ? 'google' : 'duckduckgo');
        const afterEngine = await warmedWeb(afterBrowser);
        await open();
        await type();
        check('drawerSearchReuse: first search reuses the action warmed for the new browser and engine',
            drawer._resultRows.get('web') === afterEngine && afterEngine.accessible_name ===
                (google ? 'Search on Google' : 'Search on DuckDuckGo'));
        check('drawerSearchReuse: returning search builds new rows and section pairs', keys.every(key =>
            drawer._resultRows.get(key) !== staleRows.get(key)) && [...staleSections].every(([key, section]) =>
            drawer._resultSections.has(key) && drawer._resultSections.get(key) !== section));
        const rebuilt = keys.map(key => drawer._resultRows.get(key));
        await clear();
        const live = new Set(drawer._parkedRows.values());
        for (const {header, group} of drawer._parkedSections.values()) {
            if (header)
                live.add(header);
            live.add(group);
        }
        check('drawerSearchReuse: all three fixtures are parked before disable', rebuilt.every(row => live.has(row)));
        for (const actor of live)
            actor.connect('destroy', () => live.delete(actor));
        settings.set_boolean('app-drawer-enabled', false);
        await until('disable', () => !ext.stateObj._features.has('app-drawer'));
        check('drawerSearchReuse: disable destroys every parked actor', !live.size && !drawer._parkedRows.size &&
            !drawer._parkedSections.size && !drawer._resultRows.size && !drawer._resultSections.size);
    } finally {
        IconPlate.prototype._init = init;
        if (drawer) {
            delete drawer._renderResults;
            delete drawer._buildResultRow;
            delete drawer._startSearch;
            if (drawer._enabled)
                drawer.close(false);
        }
        client?.force_exit();
        if (installed)
            file.delete(null);
        if (savedTextScale)
            desktop.set_value(textScale, savedTextScale);
        else
            desktop.reset(textScale);
        for (const [key, value] of saved.reverse()) {
            if (value)
                settings.set_value(key, value);
            else
                settings.reset(key);
        }
    }
}

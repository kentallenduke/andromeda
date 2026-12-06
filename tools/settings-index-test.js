// No display, session bus or user settings: gjs -m tools/settings-index-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';

import {SETTINGS_INDEX} from '../lib/settingsIndex.js';
import {deskSwitcherPlacement} from '../lib/desksSettings.js';
import {ICON_SHAPES, iconShapeOutline} from '../lib/iconShapeGeometry.js';
import {compareNames} from '../lib/drawerLayout.js';
import {ASSISTANTS} from '../lib/assistants.js';
import {formatMinute, scheduleSubtitle, wallpaperScheduleFile} from '../lib/darkThemeSchedule.js';
import {CONNECT_BUS_NAME, CONNECT_OBJECT_PATH, CONNECT_INTERFACE} from '../lib/phoneDevices.js';
import {quickShareWifiOnlyNotice} from '../lib/quickShare.js';
import {updateAboutRows} from '../lib/updateView.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = name => new TextDecoder().decode(root.resolve_relative_path(name).load_contents(null)[1]);
const assert = (value, message) => { if (!value) throw new Error(message); };
const stripImports = source => source.replace(/^import[^;]+;\n/gmu, '');
const temporary = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-settings-index-XXXXXX'));
function remove(file) {
    if (file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) === Gio.FileType.DIRECTORY) {
        const children = file.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        let info;
        while ((info = children.next_file(null)))
            remove(file.get_child(info.get_name()));
        children.close(null);
    }
    file.delete(null);
}

// The same lightweight nodes as desktop-test's PrefNode, with GTK parent/child walking.
class Node {
    constructor(props = {}) {
        this.children = []; this.signals = new Map(); this.ticks = new Map(); this.nextCallback = 0;
        Object.assign(this, props);
    }
    connect(name, callback) {
        assert(name !== 'notify::mapped', 'GTK widgets emit map, not notify::mapped');
        const id = ++this.nextCallback; this.signals.set(id, {name, callback}); return id;
    }
    disconnect(id) { this.signals.delete(id); }
    emit(name, ...args) {
        for (const signal of [...this.signals.values()]) if (signal.name === name) signal.callback(this, ...args);
    }
    add(child) { child.parent = this; this.children.push(child); }
    add_row(child) { this.add(child); }
    remove(child) { this.children = this.children.filter(candidate => candidate !== child); child.parent = null; }
    append(child) { this.add(child); }
    add_suffix(child) { this.add(child); }
    add_controller() {}
    add_mark() {}
    set_value(value) { this.value = value; }
    bind_property(property, target, targetProperty) {
        if (targetProperty === 'sensitive' && this.boundSchema === 'org.gnome.shell.extensions.andromeda') {
            assert(property === 'active', 'sensitivity follows a boolean setting');
            (target.sensitiveKeys ??= []).push(this.boundKey);
        }
    }
    get_first_child() { return this.children[0] ?? null; }
    get_next_sibling() { return this.parent?.children[this.parent.children.indexOf(this) + 1] ?? null; }
    get_parent() { return this.parent ?? null; }
    get_mapped() { return this._mapped ?? false; }
    map() { this._mapped = true; this.emit('map'); }
    unmap() { this._mapped = false; this.emit('unmap'); }
    get_width() { return this.width ?? 0; }
    get_height() { return this.height ?? 0; }
    add_tick_callback(callback) { const id = ++this.nextCallback; this.ticks.set(id, callback); return id; }
    remove_tick_callback(id) { this.ticks.delete(id); }
    tick() { for (const [id, callback] of [...this.ticks]) if (!callback(this)) this.ticks.delete(id); }
    grab_focus() { this.focused = true; return true; }
}
class Row extends Node {
    compute_point(target, point) {
        this.pointTarget = target;
        this.pointOrigin = point;
        return [this.computePointOk ?? true, {x: point.x, y: (this.contentY ?? 0) + point.y}];
    }
}
class SwitchRow extends Row {}
class ExpanderRow extends Row { constructor(props) { super(props); this.enable_expansion = true; } }
class EntryRow extends Row {}
class ComboRow extends Row {}
class ToggleButton extends Node {
    update_property() {}
    set_group() {}
    connect_after(name, callback) { return this.connect(name, callback); }
}
class HeaderBar extends Node { pack_end(child) { this.add(child); } }
class ToolbarView extends Node {
    constructor(props) { super(props); this.add(this.content); }
    add_top_bar(child) { this.add(child); }
}
class NavigationPage extends Node {
    constructor(props) { super(props); this.add(this.child); }
}
class SearchEntry extends Node {
    get text() { return this._text ?? ''; }
    set text(value) { this._text = value; this.textWrites = (this.textWrites ?? 0) + 1; }
    set_position(position) { this.position = position; }
}
class Viewport extends Node {
    constructor() {
        super();
        this.vadjustment = new Node({lower: 20, upper: 2020, page_size: 400, value: 123});
    }
    get_child() { return this.get_first_child(); }
    scroll_to(row, options) { this.scrolledRow = row; this.scrollOptions = options; }
}
const Adw = {PreferencesPage: Node, PreferencesGroup: Node, PreferencesRow: Row,
    ActionRow: Row, SwitchRow, ExpanderRow, EntryRow, ComboRow, Banner: Node, HeaderBar, ToolbarView, NavigationPage};
const gtk = {Button: Node, Switch: Node, Label: Node, Image: Node, Box: Node, LinkButton: Node, Viewport,
    Scale: Node, Adjustment: Node, GestureClick: Node, ToggleButton, SearchEntry, MenuButton: Node,
    DrawingArea: class extends Node { set_draw_func() {} }, AccessibleProperty: {LABEL: 0},
    StringList: {new: labels => labels},
    Align: {CENTER: 0}, Orientation: {HORIZONTAL: 0, VERTICAL: 1}, Justification: {CENTER: 0},
    PositionType: {BOTTOM: 0}, CssProvider: class { load_from_string() {} },
    StyleContext: {add_provider_for_display() {}}, IconTheme: {get_for_display: () => ({add_search_path() {}})}};
gtk.CheckButton = Node;
const checks = {blocked: {gnome: false, packages: false, displayManager: false},
    magicAvailable: true, phone: {available: true}, loginAvailable: true, bootAvailable: true};
let phoneList = [];
class PhoneDevices extends Node {
    constructor() { super(); this.list = phoneList; this.computerName = 'Test computer'; }
    async enable() {}
    disable() {}
}

try {
    const schemas = temporary.get_child('schemas');
    schemas.make_directory(null);
    const schemaName = 'org.gnome.shell.extensions.andromeda';
    GLib.file_set_contents(schemas.get_child(`${schemaName}.gschema.xml`).get_path(), read(`schemas/${schemaName}.gschema.xml`));
    assert(Gio.Subprocess.new(['glib-compile-schemas', '--strict', schemas.get_path()], Gio.SubprocessFlags.NONE)
        .wait_check(null), 'fixture schema compiles');
    const schema = Gio.SettingsSchemaSource.new_from_directory(schemas.get_path(), Gio.SettingsSchemaSource.get_default(), false)
        .lookup(schemaName, false);
    const memory = new Gio.Settings({settings_schema: schema, backend: Gio.memory_settings_backend_new()});
    const settings = new Proxy(memory, {get(target, key) {
        if (key === 'bind') return (name, widget, property) => {
            assert(schema.has_key(name), `preferences binds a real key: ${name}`);
            if (property === 'sensitive')
                (widget.sensitiveKeys ??= []).push(name);
            else {
                widget.boundKey = name;
                widget.boundSchema = schemaName;
            }
            widget[property.replaceAll('-', '_')] = target.get_value(name).deep_unpack();
        };
        const value = target[key];
        return typeof value === 'function' ? value.bind(target) : value;
    }});
    const gio = new Proxy(Gio, {get(target, key) {
        if (key === 'DBusProxy') return {new_for_bus() {}};
        if (key !== 'Settings') return target[key];
        return class extends Node {
            constructor({schema_id: id}) {
                super();
                this.schemaId = id;
                this.values = {
                    'org.gnome.desktop.interface': {'color-scheme': 'prefer-dark', 'clock-format': '24h', 'enable-animations': true},
                    'org.gnome.desktop.background': {'picture-uri': '', 'picture-uri-dark': ''},
                    'org.gnome.shell': {'enabled-extensions': []},
                }[id];
                assert(this.values, `preferences uses an isolated settings fixture: ${id}`);
            }
            get_string(name) { return this.values[name]; }
            get_strv(name) { return this.values[name]; }
            bind(name, widget, property) {
                widget.boundKey = name;
                widget.boundSchema = this.schemaId;
                widget[property] = this.values[name];
            }
        };
    }});
    const glib = Object.create(GLib, {
        file_test: {value: () => false},
        get_user_special_dir: {value: () => '/fixture/Desktop'},
    });
    const visionFile = {load_contents() { throw new Error('No vision status'); }, monitor_file() { throw new Error('No monitor'); }};
    // Add the source-code index entry back if metadata.json gains a url.
    const metadata = JSON.parse(read('metadata.json'));
    let nautilusPython = true;
    let finishPermissionCheck;
    let finishEdidRead;
    let receiveReason = null;
    let finishUpdates;
    class UpdatesPreferences {
        constructor() {
            this.group = new Node({title: receiveReason ? '' : 'Updates'});
            const descriptors = updateAboutRows({phase: 'idle', channel: 'stable'}, null, null, {reason: receiveReason});
            for (const descriptor of descriptors) {
                const Type = {choice: ComboRow, switch: SwitchRow}[descriptor.kind] ?? Row;
                this.group.add(new Type({title: descriptor.title, subtitle: descriptor.subtitle,
                    name: ['update-status', 'updates-unavailable'].includes(descriptor.id) ? 'update-status' : ''}));
            }
            this.ready = new Promise(resolve => { finishUpdates = resolve; });
        }
        destroy() { this.destroyed = true; }
    }
    class PublishPreferences {
        constructor() {
            this.group = new Node({title: 'Publish update', visible: false,
                description: "Send this PC's version to your other PCs"});
        }
        destroy() { this.destroyed = true; }
    }
    const Pages = new Function('Adw', 'Gdk', 'Gio', 'GLib', 'GObject', 'Gtk', 'Config',
        'runChecks', 'parsePretend', 'snapAnimationScale', 'visionStatusFile', 'visionSubtitle', 'PhoneDevices', 'GalaxyView',
        'formatMinute', 'scheduleSubtitle', 'wallpaperScheduleFile', 'PowerSaverWatch', 'hasNautilusPython', 'stashInstalled',
        'adminArgv', 'AdminHelperError', 'adminHelperUpdateNotice', 'CONNECT_BUS_NAME', 'CONNECT_OBJECT_PATH',
        'CONNECT_INTERFACE', 'quickShareWifiOnlyNotice', 'WIFI_DIRECT_TITLE', 'watchWifiDirectAccess',
        'wifiDirectAccessAvailable', 'wifiDirectAllowed', 'wifiDirectGrantPresent', 'wifiDirectCleanupPending', 'readDisplayEdids',
        'wifiDirectStatus', 'UpdatesPreferences', 'PublishPreferences', 'DEVELOPER_MODE_KEY', 'ICON_SHAPES', 'iconShapeOutline',
        'deskSwitcherPlacement',
        stripImports(read('prefsPages.js')).replace('export class ', 'class ') + '\nreturn PreferencesPages;')(
        Adw, {Display: {get_default: () => ({})}}, gio, glib, {BindingFlags: {SYNC_CREATE: 0}}, gtk,
        {PACKAGE_VERSION: '51'}, () => checks, () => ({}), value => value, () => visionFile, () => '', PhoneDevices, Node,
        formatMinute, scheduleSubtitle, wallpaperScheduleFile, class { active = false; destroy() {} }, () => nautilusPython, () => false,
        (path, ...args) => ['pkexec', `${path}/gdm-install.sh`, ...args], class extends Error {},
        async () => null, CONNECT_BUS_NAME, CONNECT_OBJECT_PATH, CONNECT_INTERFACE, quickShareWifiOnlyNotice,
        'Fast transfers without shared Wi-Fi', () => () => {}, () => true, async () => false,
        () => new Promise(resolve => { finishPermissionCheck = resolve; }), () => false,
        cancellable => new Promise(resolve => { finishEdidRead = {resolve, cancellable}; }), async () => null,
        UpdatesPreferences, PublishPreferences, 'extension-guard-developer-mode', ICON_SHAPES, iconShapeOutline, deskSwitcherPlacement);
    // Prevent administrator helper/subprocess work, while building the actual static rows.
    // GDM's unconfigured path does no IO; boot's helper fails before spawning anything.
    const build = () => {
        const pages = new Pages({path: temporary.get_path(), uuid: metadata.uuid, metadata, assistants: ASSISTANTS});
        return {pages, widgets: pages.createPreferencesPages(settings)};
    };
    const {pages, widgets} = build();
    const collect = widgets => {
        const rows = [];
        const walk = (widget, page) => {
            // The hidden, untitled login helper warning is a status line, not a setting.
            const statusLine = widget.visible === false && !widget.title;
            // Spec 103 indexes the Dictation group through its switch.
            if (widget instanceof Row && !['update-status', 'dictation-shortcut'].includes(widget.name) &&
                widget.title !== 'Author' && !statusLine)
                rows.push({page, row: widget});
            for (const child of widget.children) walk(child, page);
        };
        for (const page of widgets) walk(page, page);
        return rows;
    };
    assert(widgets.map(page => page.name).join() === 'top-bar,appearance,home-screen,glint,phone,lock-login,hot-corners' &&
        widgets.at(-2).title === 'Lock & Login', 'Hot corners follows Lock & Login and About is absent from the switcher');
    const hotCorners = widgets.at(-1);
    const [cornerGroup] = hotCorners.children;
    assert(hotCorners.title === 'Hot corners' && hotCorners.icon_name === 'andromeda-hot-corners-symbolic' &&
        hotCorners.children.length === 1 && cornerGroup.title === '' &&
        cornerGroup.description === 'Choose the following areas to customize corner shortcuts' &&
        cornerGroup.children.map(row => row.title).join() ===
            'Bottom-left corner,Bottom-right corner,Top-left corner,Top-right corner' &&
        cornerGroup.children.every(row => row.activatable), 'the four corner shortcuts are directly on the Hot corners tab');
    const about = pages.createAboutSubpage();
    const aboutPage = about.child.content;
    assert(about instanceof NavigationPage && about.title === 'About' && about.child instanceof ToolbarView &&
        about.child.children.some(child => child instanceof HeaderBar) && aboutPage.name === 'about',
    'About uses its own header and wraps the existing About preferences page');
    const [aboutHeader] = aboutPage.children[0].children;
    const [, titleRow] = aboutHeader.children;
    const [aboutTitle, betaTag] = titleRow.children;
    assert(aboutTitle.label === 'Andromeda' && betaTag.label === 'Beta' && betaTag.css_classes.includes('andromeda-tag'),
        'the About header shows a Beta tag next to Andromeda');
    assert(aboutPage.children.map(group => group.title).join('|') === '|Updates|Details|Developer|Publish update' &&
        !aboutPage.children.at(-1).visible, 'updates follow the header and publishing is hidden below Developer mode');
    const updates = aboutPage.children[1];
    assert(updates.children.map(row => row.title).join('|') ===
        'Andromeda is up to date|Update channel|Check for updates automatically', 'the idle update rows precede Details');
    const rows = collect([...widgets, aboutPage]);
    assert(rows.find(({row}) => row.title === 'Version').row.subtitle === '1.0 Beta 5.0.3',
        'the About Version row shows the beta version name from metadata');
    nautilusPython = false;
    const withoutPython = build();
    const filesEntry = SETTINGS_INDEX.find(entry => entry.id === 'stash-files-scripts');
    assert(filesEntry.requiresNautilusPython &&
        !collect(withoutPython.widgets).some(({row}) => row.title === filesEntry.title),
    'Stash integration is absent from preferences without nautilus-python');
    withoutPython.pages.destroy();
    nautilusPython = true;
    assert(!rows.some(({page, row}) => page.name === 'glint' && row.title === 'Customize corner shortcuts'),
        'Glint no longer has a corner shortcuts row');
    const cornerEntry = SETTINGS_INDEX.find(entry => entry.id === 'corner-shortcuts');
    assert(cornerEntry?.page === hotCorners.name && cornerEntry.pageTitle === hotCorners.title &&
        cornerEntry.title === hotCorners.title && cornerEntry.subtitle === 'Customize corner shortcuts' &&
        cornerEntry.kind === 'action' && cornerEntry.key === null, 'drawer search indexes the Hot corners tab itself');
    assert(new Set(SETTINGS_INDEX.map(entry => entry.id)).size === SETTINGS_INDEX.length, 'index IDs are unique');
    const weather = widgets[0].children.find(group => group.title === 'Bar')?.children[0];
    assert(weather instanceof SwitchRow && weather.title === 'Weather in top bar' &&
        weather.boundKey === 'clock-left-weather' && !weather.sensitiveKeys?.length,
    'Weather in top bar is the first row in Bar and has an independent switch');
    const weatherEntry = SETTINGS_INDEX.find(entry => entry.id === 'weather-in-top-bar');
    assert(weatherEntry?.page === 'top-bar' && weatherEntry.kind === 'switch' &&
        weatherEntry.key === weather.boundKey && !weatherEntry.requires,
    'weather is indexed as a standalone Top Bar switch');
    assert(schema.get_key('clock-left-enabled').get_default_value().deep_unpack() === true &&
        !rows.some(({row}) => row.boundKey === 'clock-left-enabled') &&
        !SETTINGS_INDEX.some(entry => entry.key === 'clock-left-enabled'),
    'the clock key defaults to on and has no preferences or search row');
    const appearanceGroups = widgets[1].children;
    const pixelShift = appearanceGroups.at(-1).children[0];
    assert(appearanceGroups.at(-2).title === 'Top bar' && appearanceGroups.at(-1).title === 'Display' &&
        pixelShift instanceof SwitchRow && pixelShift.title === 'Pixel shift' && pixelShift.active &&
        pixelShift.boundKey === 'burn-in-shift-enabled' && !pixelShift.sensitiveKeys?.length,
    'Pixel shift is a standalone Display switch enabled by default');
    const drawerSource = stripImports(read('features/appDrawer.js'));
    const matchItems = new Function('GLib', 'compareNames',
        drawerSource.slice(drawerSource.indexOf('function normalize('), drawerSource.indexOf('\nfunction label('))
            .replace(/^export /gm, '') + '\nreturn matchItems;')(GLib, compareNames);
    for (const [phrase, id] of [
        ['color style', 'color-style'], ['shell color style', 'shell-color-style'],
        ['apps color style', 'apps-color-style'], ['app color style', 'apps-color-style'],
        ['color contrast', 'color-contrast'], ['OLED', 'pixel-shift'],
        ['quick share', 'quick-share'], ['nearby share', 'quick-share'],
        ['quickshare', 'quick-share'], ['swoop', 'quick-share'],
    ]) {
        assert(matchItems(SETTINGS_INDEX, phrase, 3, entry => entry.title, entry => entry.keywords)
            .some(entry => entry.id === id), `whole-query keyword finds its row: ${phrase}`);
    }
    assert(SETTINGS_INDEX.filter(entry => entry.choices).map(entry => entry.id).sort().join() ===
        ['color-style', 'shell-color-style', 'apps-color-style', 'color-contrast', 'dark-theme-schedule',
            'resize-placeholder', 'web-search-engine', 'restore-apps', 'taskbar-position'].sort().join(),
    'only the nine inline choice rows expose choices');
    const runtimeSubtitles = new Map([
        ['dark-theme', 'Will turn off automatically at sunrise'],
        ['dark-theme-schedule', 'Uses your location in Weather, or your time zone'],
        ['dark-theme-start-time', ''], ['dark-theme-end-time', ''],
        ['wiggle-to-start', 'Off while Shake to find cursor is on'],
        ['desktop-folder', '/fixture/Desktop'], ['version', metadata['version-name'] ?? String(metadata.version)],
        ['gnome-shell-version', '51'], ['extension-id', metadata.uuid],
    ]);
    for (const entry of SETTINGS_INDEX) {
        if (entry === cornerEntry)
            continue; // Corner shortcuts opens the whole tab.
        if (['updates', 'publish-update'].includes(entry.id)) {
            assert(aboutPage.children.some(group => group.title === entry.title &&
                (group.description ?? '') === entry.subtitle), `About section matches the index: ${entry.id}`);
            continue;
        }
        const matches = rows.filter(({page, row}) => page.name === entry.page && row.title === entry.title);
        assert(matches.length === 1, `index entry matches exactly one real row: ${entry.id} (${matches.length})`);
        const {page, row} = matches[0];
        assert(page.title === entry.pageTitle, `page title matches: ${entry.id}`);
        assert((row.subtitle ?? '') === (runtimeSubtitles.get(entry.id) ?? entry.subtitle), `subtitle matches: ${entry.id}`);
        if (runtimeSubtitles.has(entry.id)) assert(entry.subtitle === '', `runtime subtitle is not frozen: ${entry.id}`);
        assert(['switch', 'expander', 'choice', 'slider', 'entry', 'action'].includes(entry.kind), `valid kind: ${entry.id}`);
        const owner = entry.schema ? Gio.SettingsSchemaSource.get_default().lookup(entry.schema, true) : schema;
        assert(owner, `schema resolves: ${entry.id}`);
        if (entry.key) {
            assert(owner.has_key(entry.key), `index key exists in a schema: ${entry.key}`);
            if (['switch', 'expander'].includes(entry.kind)) {
                const key = owner.get_key(entry.key);
                const type = key.get_value_type().dup_string();
                assert(type === 'b' && !entry.values || type === 's' && entry.values?.length === 2 &&
                    entry.values[0] !== entry.values[1] && entry.values.every(value =>
                        typeof value === 'string' && key.range_check(new GLib.Variant('s', value))),
                `switch has a boolean key or two valid string values: ${entry.id}`);
            }
        }
        if (row.boundKey) assert(row.boundKey === entry.key, `bound key matches: ${entry.id}`);
        if (row.boundSchema)
            assert(row.boundSchema === (entry.schema ?? schemaName), `bound schema matches: ${entry.id}`);
        if (entry.choices) {
            assert(entry.kind === 'choice' && entry.key && row instanceof ComboRow,
                `choices belong to a real choice row with a key: ${entry.id}`);
            const key = owner.get_key(entry.key);
            assert(key.get_value_type().dup_string() === 's' && entry.choices.length > 0 &&
                new Set(entry.choices.map(([value]) => value)).size === entry.choices.length &&
                entry.choices.every(choice => choice.length === 2 && choice.every(value => typeof value === 'string') &&
                    key.range_check(new GLib.Variant('s', choice[0]))),
            `choices have unique values valid for the string key: ${entry.id}`);
            assert(JSON.stringify(entry.choices.map(([, label]) => label)) === JSON.stringify(row.model),
                `choice labels and order match the preferences model: ${entry.id}`);
            const saved = settings.get_value(entry.key);
            for (const [index, [value]] of entry.choices.entries()) {
                row.selected = index;
                row.emit('notify::selected');
                assert(settings.get_string(entry.key) === value, `preferences writes the same choice: ${entry.id}/${index}`);
            }
            settings.set_value(entry.key, saved);
        }
        const required = [...(row.sensitiveKeys ?? [])];
        if (['shell-color-style', 'apps-color-style'].includes(entry.id)) {
            const saved = settings.get_value('dynamic-color-style');
            settings.set_string('dynamic-color-style', 'standard');
            assert(!row.visible, `custom color row is hidden with a shared style: ${entry.id}`);
            settings.set_string('dynamic-color-style', 'custom');
            assert(row.visible, `custom color row appears for Custom: ${entry.id}`);
            required.push('dynamic-color-style=custom');
            settings.set_value('dynamic-color-style', saved);
        }
        if (entry.id === 'app-window-shape') {
            const keys = ['dynamic-color-enabled', 'dynamic-color-apps'];
            const saved = keys.map(key => settings.get_value(key));
            for (const key of keys)
                settings.set_boolean(key, true);
            assert(row.sensitive, 'Googlebook windows is sensitive with both color settings on');
            for (const key of keys) {
                settings.set_boolean(key, false);
                assert(!row.sensitive, `Googlebook windows is insensitive with ${key} off`);
                settings.set_boolean(key, true);
            }
            keys.forEach((key, index) => settings.set_value(key, saved[index]));
            required.push(...keys);
        }
        if (['wiggle-to-start', 'wiggle-sensitivity'].includes(entry.id)) {
            const saved = settings.get_user_value('cursor-shake-enabled');
            settings.set_boolean('cursor-shake-enabled', true);
            assert(!row.sensitive, `${entry.id} is insensitive while shake is on`);
            if (entry.id === 'wiggle-to-start')
                assert(row.subtitle === 'Off while Shake to find cursor is on', 'wiggle explains the disabled switch');
            settings.set_boolean('cursor-shake-enabled', false);
            assert(row.sensitive, `${entry.id} becomes sensitive as soon as shake is off`);
            if (entry.id === 'wiggle-to-start')
                assert(row.subtitle === '', 'wiggle restores its ordinary subtitle');
            if (saved)
                settings.set_value('cursor-shake-enabled', saved);
            else
                settings.reset('cursor-shake-enabled');
            required.push('!cursor-shake-enabled');
        }
        for (let parent = row.get_parent(); parent; parent = parent.get_parent()) {
            if (parent instanceof ExpanderRow && parent.boundKey)
                required.push(parent.boundKey);
        }
        for (const requirement of entry.requires ?? []) {
            const negated = requirement.startsWith('!');
            const [name, value, extra] = (negated ? requirement.slice(1) : requirement).split('=');
            assert(schema.has_key(name) && extra === undefined, `requirement names an Andromeda key: ${entry.id}/${requirement}`);
            const key = schema.get_key(name);
            assert(value === undefined ? key.get_value_type().dup_string() === 'b'
                : !negated && key.get_value_type().dup_string() === 's' && key.range_check(new GLib.Variant('s', value)),
            `requirement is a boolean key, a negated boolean key or a valid string equality: ${entry.id}/${requirement}`);
        }
        assert(JSON.stringify([...(entry.requires ?? [])].sort()) === JSON.stringify(required.sort()),
            `requires matches preferences sensitivity, visibility and parent expanders: ${entry.id}`);
    }
    for (const {page, row} of rows) {
        if (page === hotCorners)
            continue;
        assert(SETTINGS_INDEX.filter(entry => entry.page === page.name && entry.title === row.title).length === 1,
            `real row has exactly one index entry: ${page.name}/${row.title}`);
    }
    assert(!SETTINGS_INDEX.some(entry => entry.key === 'popup-blur-enabled'), 'removed Blur row stays absent');
    // Hidden custom-color rows are static and indexed; paired device rows are runtime data.
    phoneList = [{id: 'phone-1', name: 'Runtime phone', paired: true}];
    const paired = build();
    paired.pages._phoneDevices.emit('changed');
    assert(collect(paired.widgets).filter(({row}) => row.title === 'Runtime phone').length === 1 &&
        !SETTINGS_INDEX.some(entry => entry.title === 'Runtime phone'), 'runtime phone rows are excluded');
    paired.pages.destroy();
    print(`PASS: ${SETTINGS_INDEX.length} settings index entries cover the tabs and About subpage; schemas, switches, choices and dependencies checked`);

    const searchIdles = new Map();
    let nextIdle = 0;
    const prefsGLib = Object.create(GLib, {
        idle_add: {value: (priority, callback) => {
            assert(priority === GLib.PRIORITY_DEFAULT_IDLE, 'search runs in an idle after mapping');
            const id = ++nextIdle;
            searchIdles.set(id, callback);
            return id;
        }},
        Source: {value: {remove: id => assert(searchIdles.delete(id), 'only remove a pending search idle')}},
    });
    const flushSearch = () => {
        for (const [id, callback] of [...searchIdles]) {
            searchIdles.delete(id);
            assert(callback() === GLib.SOURCE_REMOVE, 'search idle runs only once');
        }
    };
    const Preferences = new Function('ExtensionPreferences', 'PreferencesPages', 'ASSISTANTS', 'Adw', 'Gtk', 'Gio', 'GLib', 'Graphene', 'SETTINGS_INDEX',
        stripImports(read('prefs.js')).replace('export default ', '') + '\nreturn AndromedaPreferences;')(
        class {}, class {
            get wifiDirectAccess() { return pages.wifiDirectAccess; }
            createPreferencesPages() { return widgets; }
            createAboutSubpage() { return pages.createAboutSubpage(); }
            whenAboutReady(section) { return pages.whenAboutReady(section); }
            closeAboutSubpage() { pages.closeAboutSubpage(); }
            destroy() { this.closeAboutSubpage(); }
        }, ASSISTANTS, Adw, gtk, Gio, prefsGLib, Graphene, SETTINGS_INDEX);
    const preferences = new Preferences();
    preferences.getSettings = () => settings;
    const viewports = new Map();
    const outerViewport = new Viewport();
    const createWindow = (mapped = false) => new Node({_mapped: mapped, navigation: new Node(), pushes: 0,
        set_default_size() {}, add(page) {
        const viewport = new Viewport();
        const content = new Node();
        content.add(page);
        viewport.add(content);
        outerViewport.add(viewport);
        viewports.set(page.name, viewport);
    }, set_visible_page_name(name) {
        assert(settings.get_string('prefs-initial-page') === '', 'reset precedes showing the requested page');
        this.selectedPage = name;
    }, insert_action_group(name, group) {
        assert(name === 'win', 'preferences menu uses window actions');
        this.actionGroup = group;
    }, push_subpage(page) {
        this.pushes++;
        this.navigation.add(page);
        this.subpage = page;
    }, pop_subpage() {
        const page = this.subpage;
        this.subpage = null;
        this.navigation.children = [];
        page.parent = null;
        this.navigation.emit('popped', page);
    }});
    const allocate = row => { row.width = 320; row.height = 48; row.tick(); };
    const window = createWindow();
    settings.set_string('prefs-initial-page', 'appearance/rounded-screen-corners');
    preferences.fillPreferencesWindow(window);
    const corners = rows.find(({row}) => row.title === 'Rounded screen corners').row;
    corners.contentY = 700;
    assert(window.selectedPage === 'appearance' && !corners.focused && corners.signals.size === 1 && corners.ticks.size === 0,
        'fresh preferences waits for the requested row to map');
    corners.emit('map');
    assert(corners.ticks.size === 0, 'an unmapped row keeps waiting');
    corners.map();
    assert(corners.signals.size === 0 && corners.ticks.size === 1 && !corners.focused,
        'mapping disconnects the signal and schedules a frame');
    corners.tick();
    assert(!corners.focused && corners.ticks.size === 1 && !viewports.get('appearance').scrolledRow,
        'a frame before allocation keeps waiting');
    allocate(corners);
    const appearanceViewport = viewports.get('appearance');
    assert(corners.pointTarget === appearanceViewport.get_child() && corners.pointOrigin.x === 0 && corners.pointOrigin.y === 0,
        'row position is computed against the nearest viewport child from the row origin');
    assert(appearanceViewport.vadjustment.value === 524 && !appearanceViewport.scrolledRow &&
        outerViewport.vadjustment.value === 123 && !outerViewport.scrolledRow,
        'the nearest ancestor viewport centers the allocated row without scroll_to');
    assert(corners.focused && corners.ticks.size === 0, 'rounded corners receives focus and removes its tick');
    for (const [position, expected] of [[50, 20], [1950, 1620]]) {
        corners.contentY = position;
        appearanceViewport.vadjustment.value = 900;
        settings.set_string('prefs-initial-page', 'appearance/rounded-screen-corners');
        corners.tick();
        assert(appearanceViewport.vadjustment.value === expected && !appearanceViewport.scrolledRow && corners.ticks.size === 0,
            `centering clamps to the scroll limit: ${expected}`);
    }
    corners.contentY = 700;
    const uninstallRow = rows.find(({row}) => row.title === 'Uninstall Andromeda').row;
    uninstallRow.contentY = 1200;
    settings.set_string('prefs-initial-page', 'lock-login/uninstall-andromeda');
    assert(window.selectedPage === 'lock-login' && uninstallRow.get_parent().title === 'Uninstall' && !uninstallRow.focused,
        'The notification request selects Lock & Login and waits for the Uninstall row');
    uninstallRow.map();
    allocate(uninstallRow);
    assert(uninstallRow.focused && viewports.get('lock-login').vadjustment.value === 1024,
        'The notification request centers and focuses the Uninstall row');
    const glint = rows.find(({row}) => row.title === 'Use Glint').row;
    const wiggle = rows.find(({row}) => row.title === 'Wiggle to start').row;
    wiggle.contentY = 950;
    glint.enable_expansion = true;
    settings.set_string('prefs-initial-page', 'glint/wiggle-to-start');
    assert(window.selectedPage === 'glint' && glint.expanded, 'already open prefs expands the parent');
    assert([...wiggle.signals.values()].filter(({name}) => name === 'map').length === 1 && !wiggle.focused,
        'already open prefs also waits for mapping');
    wiggle.map();
    allocate(wiggle);
    assert(wiggle.focused && viewports.get('glint').vadjustment.value === 774 &&
        wiggle.pointTarget === viewports.get('glint').get_child(), 'expanded child row is centered and focused');
    corners.focused = false;
    settings.set_string('prefs-initial-page', 'appearance/rounded-screen-corners');
    assert(corners.signals.size === 0 && corners.ticks.size === 1 && !corners.focused,
        'an already mapped row still waits for a frame');
    glint.expanded = false;
    glint.enable_expansion = false;
    wiggle.focused = false;
    settings.set_string('prefs-initial-page', 'glint/wiggle-to-start');
    corners.tick();
    assert(!glint.expanded && corners.ticks.size === 0 && !corners.focused,
        'a second request removes the earlier tick and leaves disabled expanders closed');
    settings.set_string('prefs-initial-page', 'appearance/not-a-row');
    wiggle.tick();
    assert(window.selectedPage === 'appearance' && wiggle.ticks.size === 0 && !wiggle.focused,
        'unknown row shows the page and cancels earlier focus');
    corners.unmap();
    settings.set_string('prefs-initial-page', 'appearance/rounded-screen-corners');
    settings.set_string('prefs-initial-page', 'top-bar');
    corners.map();
    assert(window.selectedPage === 'top-bar' && corners.signals.size === 0 && corners.ticks.size === 0 && !corners.focused,
        'a page-only request disconnects an earlier mapping wait');
    settings.set_string('prefs-initial-page', 'missing/rounded-screen-corners');
    assert(window.selectedPage === 'top-bar', 'unknown page leaves selection alone');
    corners.computePointOk = false;
    appearanceViewport.vadjustment.value = 400;
    settings.set_string('prefs-initial-page', 'appearance/rounded-screen-corners');
    corners.tick();
    assert(appearanceViewport.scrolledRow === corners && appearanceViewport.scrollOptions === null &&
        appearanceViewport.vadjustment.value === 400 && corners.focused && corners.ticks.size === 0,
        'failed compute_point falls back to scroll_to and focuses the row without changing the adjustment');
    appearanceViewport.scroll_to = undefined;
    corners.focused = false;
    settings.set_string('prefs-initial-page', 'appearance/rounded-screen-corners');
    corners.tick();
    assert(corners.focused && corners.ticks.size === 0, 'older GTK without viewport.scroll_to still focuses the row');
    corners.focused = false;
    corners.unmap();
    settings.set_string('prefs-initial-page', 'appearance/rounded-screen-corners');
    window.emit('close-request');
    corners.map();
    assert(corners.signals.size === 0 && corners.ticks.size === 0 && !corners.focused,
        'closing preferences disconnects a pending mapping wait');
    settings.set_string('prefs-initial-page', 'top-bar');
    assert(window.selectedPage === 'appearance', 'closing preferences disconnects the settings handler');
    settings.set_string('prefs-initial-page', 'appearance/rounded-screen-corners');
    const reopenedWindow = createWindow();
    preferences.fillPreferencesWindow(reopenedWindow);
    assert(corners.ticks.size === 1, 'reopened preferences schedules a frame for an already mapped row');
    reopenedWindow.emit('close-request');
    corners.tick();
    assert(corners.ticks.size === 0 && !corners.focused, 'closing preferences removes a pending tick');
    print('PASS: preferences wait for GTK mapping and allocation, center and clamp rows, fall back to scroll_to, focus, expand, cancel and clean up');

    const phonePage = widgets.find(page => page.name === 'phone');
    const direct = rows.find(({row}) => row.title === 'Fast transfers without shared Wi-Fi').row;
    const quickShare = rows.find(({row}) => row.title === 'Swoop Share').row;
    const wifiWindow = createWindow();
    const openWifiDirect = () => settings.set_string('prefs-initial-page', 'phone/quick-share-fast-transfers');
    const finishPermission = async (granted) => {
        finishPermissionCheck(granted);
        await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        }));
    };
    const quickShareEnabled = settings.get_boolean('quick-share-enabled');
    settings.set_boolean('quick-share-enabled', false);
    openWifiDirect();
    preferences.fillPreferencesWindow(wifiWindow);
    phonePage.map();
    quickShare.map();
    assert(wifiWindow.selectedPage === 'phone' && !direct.signals.size && !quickShare.ticks.size,
        'the Wi-Fi Direct request waits for the permission check');
    await finishPermission(false);
    allocate(quickShare);
    assert(quickShare.focused && !direct.visible && !direct.signals.size,
        'the hidden Wi-Fi Direct row falls back to Quick Share');
    settings.set_boolean('quick-share-enabled', true);
    direct.map();
    allocate(direct);
    assert(direct.visible && !direct.focused && !direct.ticks.size,
        'enabling Quick Share later does not focus the Wi-Fi Direct row');
    direct.unmap();
    phonePage.unmap();
    settings.set_boolean('quick-share-enabled', false);
    openWifiDirect();
    phonePage.map();
    await finishPermission(true);
    direct.map();
    allocate(direct);
    assert(direct.visible && direct.focused, 'a grant preserves the Wi-Fi Direct target with Quick Share off');
    direct.focused = false;
    direct.unmap();
    phonePage.unmap();
    openWifiDirect();
    phonePage.map();
    settings.set_string('prefs-initial-page', 'top-bar');
    await finishPermission(true);
    direct.map();
    allocate(direct);
    assert(!direct.focused, 'a newer page request cancels the pending permission wait');
    phonePage.unmap();
    wifiWindow.emit('close-request');
    settings.set_boolean('quick-share-enabled', quickShareEnabled);
    print('PASS: Wi-Fi Direct search waits for permission, focuses the visible row and clears canceled requests');

    const aboutWindow = createWindow();
    const header = new HeaderBar();
    const headerStart = new Node();
    headerStart.add(new ToggleButton({icon_name: 'edit-find-symbolic'}));
    header.add(headerStart);
    Node.prototype.add.call(aboutWindow, header);
    settings.set_string('prefs-initial-page', 'about/version');
    preferences.fillPreferencesWindow(aboutWindow);
    const firstAbout = aboutWindow.subpage;
    const version = collect([firstAbout]).find(({row}) => row.title === 'Version').row;
    assert(firstAbout.title === 'About' && aboutWindow.pushes === 1 && !aboutWindow.selectedPage &&
        settings.get_string('prefs-initial-page') === '' && !version.focused,
    'an initial about/version request pushes the About subpage and waits for the Version row to map');
    version.map();
    allocate(version);
    assert(version.focused, 'the request focuses Version once it is mapped and allocated');
    const menuButton = header.children.at(-1);
    const menu = menuButton.menu_model;
    assert(menuButton.icon_name === 'open-menu-symbolic' && menuButton.tooltip_text === 'Main Menu' &&
        menu.get_n_items() === 1 &&
        menu.get_item_attribute_value(0, 'label', null).deep_unpack() === 'About Andromeda' &&
        menu.get_item_attribute_value(0, 'action', null).deep_unpack() === 'win.about',
    'the header containing the search toggle gets the About window menu');
    const aboutAction = aboutWindow.actionGroup.lookup_action('about');
    aboutAction.activate(null);
    version.focused = false;
    settings.set_string('prefs-initial-page', 'about/version');
    version.tick();
    assert(aboutWindow.pushes === 1 && aboutWindow.subpage === firstAbout && version.focused,
        'the menu and deep links reuse the shown About page, and a deep link can focus Version again');
    settings.set_string('prefs-initial-page', 'about/update-channel');
    const firstUpdates = pages._aboutUpdates;
    const updateChannelRow = collect([firstAbout]).find(({row}) => row.title === 'Update channel').row;
    updateChannelRow.map();
    assert(!updateChannelRow.ticks.size, 'update row links wait for the receive gate');
    finishUpdates();
    await Promise.resolve();
    allocate(updateChannelRow);
    assert(updateChannelRow.focused, 'update channel deep links focus the mounted row after the gate');
    aboutWindow.pop_subpage();
    assert(firstUpdates.destroyed, 'leaving About cleans up the receive controller');
    receiveReason = 'installer';
    settings.set_string('prefs-initial-page', 'about/update-auto-check');
    const unavailable = aboutWindow.subpage.child.content.children[1].children[0];
    unavailable.map();
    finishUpdates();
    await Promise.resolve();
    allocate(unavailable);
    assert(unavailable.title === 'Run the installer once to turn on updates' && unavailable.focused,
        'an unavailable update route focuses the installer row');
    const developerRow = collect([aboutWindow.subpage]).find(({row}) => row.title === 'Developer mode').row;
    developerRow.map();
    settings.set_string('prefs-initial-page', 'about/publish-update');
    await Promise.resolve();
    allocate(developerRow);
    assert(developerRow.focused, 'a hidden publish group routes its search result to Developer mode');
    receiveReason = null;
    assert(aboutWindow.pushes === 2 && aboutWindow.subpage !== firstAbout, 'reopening About builds a fresh subpage');
    settings.set_string('prefs-initial-page', 'lock-login/android-lock-screen');
    assert(!aboutWindow.subpage && aboutWindow.selectedPage === 'lock-login' && aboutWindow.search_enabled,
        'opening a Lock & Login search result returns to the tab switcher and restores search');
    const lockScreen = rows.find(({row}) => row.title === 'Android lock screen').row;
    lockScreen.map();
    allocate(lockScreen);
    assert(lockScreen.focused, 'the request focuses Android lock screen once it is mapped and allocated');
    settings.set_string('prefs-initial-page', 'hot-corners/corner-shortcuts');
    assert(aboutWindow.selectedPage === 'hot-corners' && aboutWindow.search_enabled &&
        cornerGroup.children.every(row => !row.focused && !row.ticks.size),
    'the Hot corners search result selects the tab without focusing an individual shortcut');
    aboutAction.activate(null);
    aboutWindow.emit('close-request');
    aboutWindow.pop_subpage();
    aboutAction.activate(null);
    assert(aboutWindow.actionGroup === null && aboutWindow.navigation.signals.size === 0 && aboutWindow.pushes === 3,
        'closing preferences removes the menu action and navigation signal');
    print('PASS: seven tabs and About main menu, fresh subpages, Version, Lock & Login and Hot corners deep links and cleanup');

    const searchWindow = createWindow();
    const mapSignals = window => [...window.signals.values()].filter(signal => signal.name === 'map');
    settings.set_string('prefs-initial-search', 'dark');
    preferences.fillPreferencesWindow(searchWindow);
    assert(settings.get_string('prefs-initial-search') === '' && searchIdles.size === 0 && mapSignals(searchWindow).length === 1,
        'opening unmapped preferences resets the search request and waits for GTK map without scheduling an idle');
    const hiddenPage = new Node();
    const pageEntries = [new SearchEntry(), new SearchEntry()];
    for (const entry of pageEntries) {
        const combo = new ComboRow();
        hiddenPage.add(combo);
        combo.add(entry);
    }
    Node.prototype.add.call(searchWindow, hiddenPage);
    const chrome = new Node();
    const toggleBox = new Node();
    const iconOnly = new Node({icon_name: 'edit-find-symbolic'});
    const unrelatedToggle = new ToggleButton({icon_name: 'view-more-symbolic'});
    const searchToggle = new ToggleButton({icon_name: 'edit-find-symbolic'});
    const searchEntry = new SearchEntry();
    const otherToggle = new ToggleButton({icon_name: 'edit-find-symbolic'});
    const otherEntry = new SearchEntry();
    // Search widgets may be built after fillPreferencesWindow returns.
    Node.prototype.add.call(searchWindow, chrome);
    chrome.add(iconOnly);
    chrome.add(unrelatedToggle);
    chrome.add(toggleBox);
    toggleBox.add(searchToggle);
    chrome.add(searchEntry);
    chrome.add(otherToggle);
    chrome.add(otherEntry);
    flushSearch();
    assert(!searchToggle.active && searchEntry.text === '' && !searchEntry.focused,
        'an idle before window mapping cannot apply the search');
    searchWindow.map();
    assert(mapSignals(searchWindow).length === 0 && searchIdles.size === 1 && !searchToggle.active,
        'mapping disconnects the one-shot handler and schedules search for the next idle');
    flushSearch();
    assert(searchToggle.active === true && searchEntry.text === 'dark' && searchEntry.position === -1 &&
        searchEntry.focused && settings.get_string('prefs-initial-search') === '' &&
        !iconOnly.active && !unrelatedToggle.active && !otherToggle.active && !otherEntry.focused &&
        pageEntries.every(entry => entry.text === '' && !entry.textWrites && !entry.focused),
    'widget walking finds the header entry near the first search toggle and leaves earlier hidden page entries untouched');
    searchWindow.emit('map');
    assert(searchIdles.size === 0 && searchEntry.text === 'dark' && searchEntry.textWrites === 1,
        'later map signals do not schedule or apply another search');
    settings.set_string('prefs-initial-page', 'appearance/rounded-screen-corners');
    assert(searchToggle.active === false && settings.get_string('prefs-initial-search') === '' && corners.ticks.size === 1,
        'page requests leave search and schedule row focus');
    settings.set_string('prefs-initial-search', 'color style');
    assert(corners.ticks.size === 0 && settings.get_string('prefs-initial-search') === '' &&
        searchIdles.size === 1 && mapSignals(searchWindow).length === 0,
    'search in a mapped window cancels pending row focus, clears its request and schedules an idle directly');
    flushSearch();
    corners.tick();
    assert(searchEntry.text === 'color style' && searchEntry.focused && !corners.focused &&
        searchWindow.selectedPage === 'appearance' && searchIdles.size === 0 &&
        pageEntries.every(entry => entry.text === '' && !entry.textWrites && !entry.focused),
    'search keeps the selected page and focuses the header entry without changing hidden page entries');
    corners.unmap();
    settings.set_string('prefs-initial-page', 'appearance/rounded-screen-corners');
    assert(corners.signals.size === 1, 'row focus can also be waiting for mapping');
    settings.set_string('prefs-initial-search', 'old query');
    settings.set_string('prefs-initial-search', 'new query');
    assert(corners.signals.size === 0 && searchIdles.size === 1, 'new searches cancel mapping waits and replace pending searches');
    flushSearch();
    assert(searchEntry.text === 'new query', 'the latest search wins');
    settings.set_string('prefs-initial-search', 'canceled');
    settings.set_string('prefs-initial-page', 'top-bar');
    assert(searchIdles.size === 0 && !searchToggle.active, 'a page request cancels pending search');
    settings.set_string('prefs-initial-search', 'closing');
    searchWindow.emit('close-request');
    assert(searchIdles.size === 0, 'closing preferences removes a pending search idle');
    settings.set_string('prefs-initial-search', 'after close');
    assert(searchIdles.size === 0 && settings.get_string('prefs-initial-search') === 'after close',
        'closing preferences disconnects the search handler');

    const waitingWindow = createWindow();
    const waitingToggle = new ToggleButton({icon_name: 'edit-find-symbolic'});
    const waitingEntry = new SearchEntry();
    Node.prototype.add.call(waitingWindow, waitingToggle);
    Node.prototype.add.call(waitingWindow, waitingEntry);
    settings.set_string('prefs-initial-search', 'old unmapped query');
    preferences.fillPreferencesWindow(waitingWindow);
    settings.set_string('prefs-initial-search', 'new unmapped query');
    assert(mapSignals(waitingWindow).length === 1 && searchIdles.size === 0,
        'a newer request replaces the pending window map handler');
    waitingWindow.map();
    flushSearch();
    assert(waitingEntry.text === 'new unmapped query' && mapSignals(waitingWindow).length === 0,
        'only the newest unmapped request runs after mapping');
    waitingWindow.unmap();
    settings.set_string('prefs-initial-search', 'canceled before map');
    settings.set_string('prefs-initial-page', 'top-bar');
    assert(mapSignals(waitingWindow).length === 0 && searchIdles.size === 0 && !waitingToggle.active,
        'a page request disconnects a pending search map handler');
    settings.set_string('prefs-initial-search', 'closed before map');
    assert(mapSignals(waitingWindow).length === 1 && searchIdles.size === 0,
        'an unmapped window waits for mapping again');
    waitingWindow.emit('close-request');
    assert(mapSignals(waitingWindow).length === 0 && searchIdles.size === 0,
        'closing before mapping leaves no search source or map signal');
    waitingWindow.map();
    flushSearch();
    assert(waitingEntry.text === 'new unmapped query' && searchIdles.size === 0,
        'mapping a closed window cannot apply a canceled search');

    const mappedWindow = createWindow(true);
    const mappedEntry = new SearchEntry();
    Node.prototype.add.call(mappedWindow, new ToggleButton({icon_name: 'edit-find-symbolic'}));
    Node.prototype.add.call(mappedWindow, mappedEntry);
    settings.set_string('prefs-initial-search', 'already mapped');
    preferences.fillPreferencesWindow(mappedWindow);
    assert(searchIdles.size === 1 && mapSignals(mappedWindow).length === 0,
        'an initially mapped window schedules search without waiting for map');
    flushSearch();
    assert(mappedEntry.text === 'already mapped' && searchIdles.size === 0,
        'an initially mapped window applies search in a single idle');
    mappedWindow.emit('close-request');
    for (const missing of ['both', 'toggle', 'entry']) {
        const missingWindow = createWindow(true);
        if (missing === 'toggle') Node.prototype.add.call(missingWindow, new SearchEntry());
        if (missing === 'entry') Node.prototype.add.call(missingWindow, new ToggleButton({icon_name: 'edit-find-symbolic'}));
        preferences.fillPreferencesWindow(missingWindow);
        settings.set_string('prefs-initial-search', 'missing widgets');
        flushSearch();
        assert(searchIdles.size === 0 && missingWindow.children.every(widget =>
            !widget.active && !widget.focused && (!(widget instanceof SearchEntry) || widget.text === '')),
            `missing search widgets leave the window alone: ${missing}`);
        missingWindow.emit('close-request');
    }
    settings.set_string('prefs-initial-page', 'top-bar');
    settings.set_string('prefs-initial-search', 'stale query');
    const pageWindow = createWindow();
    preferences.fillPreferencesWindow(pageWindow);
    assert(pageWindow.selectedPage === 'top-bar' && settings.get_string('prefs-initial-search') === '' && !searchIdles.size,
        'an initial page request clears a stale search request');
    pageWindow.emit('close-request');
    print('PASS: preferences search waits for GTK map, finds the header entry past hidden page entries, handles mapped requests, missing widgets, page precedence and cleanup');
    const pixelShiftSubtitle = pixelShift.subtitle;
    pixelShift.map();
    const cancelledRead = finishEdidRead;
    pixelShift.unmap();
    assert(cancelledRead.cancellable.is_cancelled(), 'unmapping Pixel shift cancels the EDID read');
    cancelledRead.resolve([{oled: true, name: 'Stale panel'}]);
    await Promise.resolve();
    assert(pixelShift.subtitle === pixelShiftSubtitle, 'a cancelled read leaves the subtitle alone');
    pixelShift.map();
    finishEdidRead.resolve([{oled: true, name: 'Panel A'}, {oled: false, name: 'LCD'},
        {oled: true, name: null, connector: 'DP-2'}]);
    await Promise.resolve();
    assert(pixelShift.subtitle === `${pixelShiftSubtitle}\nOLED display detected: Panel A, DP-2`,
        'Pixel shift lists the detected OLED panels on a second line');
    pixelShift.unmap();
    pixelShift.map();
    finishEdidRead.resolve([{oled: false, name: 'LCD'}]);
    await Promise.resolve();
    assert(pixelShift.subtitle === `${pixelShiftSubtitle}\nNo OLED display detected` && pixelShift.active,
        'with no OLED panel, Pixel shift still exposes the switch');
    pixelShift.unmap();
    pages.destroy();
} finally {
    remove(temporary);
}

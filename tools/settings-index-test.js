// No display, session bus or user settings: gjs -m tools/settings-index-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import System from 'system';

import {ADDONS} from '../lib/addons.js';
import {requirementsMet, SEARCH_REQUIREMENT_KEYS, SETTINGS_INDEX, settingsDestination, settingsSearchItems} from '../lib/settingsIndex.js';
import {GRANTS, TOOLS, orderedGrants, savedGrants, unpackGrantValues} from '../lib/agentAccess.js';
import {AGENT_NAMES, AGENTS_INTERFACE, AGENTS_PATH} from '../lib/agentSessions.js';
import {RESET_KEYS} from '../lib/settingsReset.js';
import {buttonSide, moveButtons} from '../lib/buttonLayout.js';
import * as ShortcutCatalog from '../lib/shortcutCatalog.js';
import {installedGreeterDirectory} from '../lib/greeterTheme.js';
import {createTravelGroup} from '../lib/prefsTravelGroup.js';
import {ICON_SHAPES, iconShapeOutline} from '../lib/iconShapeGeometry.js';
import {matchIndex, matchItems} from '../lib/textMatch.js';
import {ASSISTANTS, assistantIcon, carryAssistantIntoGlint, glintAssistant} from '../lib/assistants.js';
import {formatMinute, scheduleSubtitle, wallpaperScheduleFile} from '../lib/darkThemeSchedule.js';
import {CONNECT_BUS_NAME, CONNECT_OBJECT_PATH, CONNECT_INTERFACE} from '../lib/phoneDevices.js';
import {quickShareWifiOnlyNotice} from '../lib/quickShare.js';
import {DICTATION_LANGUAGE_CHOICES, dictationLanguageSubtitle, RAMBLER_BUS_NAME, RAMBLER_OBJECT_PATH} from '../lib/ramblerHelper.js';
import {OS_UPDATES_ENABLED, OS_UPDATES_SWITCH_SUBTITLE,
    OS_UPDATES_REMINDER, REMINDER_SUBTITLE, reminderTitle, osNames, osUpdatesSwitchTitle} from '../lib/osUpdates.js';
import {updateAboutRows} from '../lib/updateView.js';
import {removeVoices, voiceDirectory, voiceDiskSize, VOICE_ERRORS, VOICES_TITLE} from '../lib/translationVoice.js';
import {Hct} from '../lib/material-color-utilities/hct/hct.js';
import {hexFromArgb} from '../lib/material-color-utilities/utils/string_utils.js';
import {installModelArgv, SETUP_TERMINAL_STATES} from '../lib/modelServer.js';
import {isolateSystemBus} from './isolate-system-bus.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = name => new TextDecoder().decode(root.resolve_relative_path(name).load_contents(null)[1]);
const assert = (value, message) => { if (!value) throw new Error(message); };

function testLocalModelSearch(lowMemory) {
    const readContents = GLib.file_get_contents;
    const memoryKb = (lowMemory ? 8 : 16) * 1024 ** 2;
    let memoryReads = 0;
    GLib.file_get_contents = (path, ...args) => {
        if (path !== '/proc/meminfo')
            return readContents(path, ...args);
        memoryReads++;
        return [true, new TextEncoder().encode(`MemTotal: ${memoryKb} kB\n`)];
    };
    try {
        const entries = SETTINGS_INDEX.filter(entry => entry.id.startsWith('glint-local-'));
        const visible = address => {
            const settings = {get_string(key) {
                assert(key === 'local-model-server', 'Local model availability uses the configured server');
                return address;
            }};
            return entries.filter(entry => requirementsMet(entry, settings)).map(entry => entry.id);
        };
        const all = ['glint-local-model', 'glint-local-server', 'glint-local-status'];
        const local = lowMemory ? ['glint-local-server'] : all;
        assert(visible('').join() === local.join() && visible('http://localhost:11434').join() === local.join(),
            'Local model and status are searchable on a computer with enough memory, and server address is always searchable');
        assert(visible('https://models.example').join() === all.join(), 'A remote server makes all three rows searchable');
        assert(memoryReads === 1, 'Settings search reads total memory once');
    } finally {
        GLib.file_get_contents = readContents;
    }
}

const lowMemory = ARGV[0] === '--low-memory-search';
if (lowMemory) {
    testLocalModelSearch(true);
    System.exit(0);
}

isolateSystemBus(import.meta.url);
Gio.Subprocess.new(['gjs', '-m', Gio.File.new_for_uri(import.meta.url).get_path(), '--low-memory-search'],
    Gio.SubprocessFlags.NONE).wait_check(null);
testLocalModelSearch(false);
print('PASS: local model search visibility on low-memory and normal computers, remote server and cached memory');

const [{default: Gdk}, {default: Gtk}] = await Promise.all([
    import('gi://Gdk?version=4.0'), import('gi://Gtk?version=4.0'),
]);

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
        let result;
        for (const signal of [...this.signals.values()]) {
            if (signal.name === name)
                result = signal.callback(this, ...args);
        }
        return result;
    }
    add(child) { child.parent = this; this.children.push(child); }
    add_row(child) { this.add(child); }
    remove(child) { this.children = this.children.filter(candidate => candidate !== child); child.parent = null; }
    append(child) { this.add(child); }
    add_suffix(child) { this.add(child); }
    add_prefix(child) { this.add(child); }
    add_controller(controller) { this.controller = controller; }
    add_css_class(name) { (this.css_classes ??= []).push(name); }
    remove_css_class(name) { this.css_classes = this.css_classes?.filter(candidate => candidate !== name); }
    update_property(_properties, [label]) { this.accessibleLabel = label; }
    add_mark() {}
    set_value(value) { this.value = value; }
    bind_property(property, target, targetProperty) {
        if (targetProperty === 'sensitive' && this.boundSchema === 'org.gnome.shell.extensions.andromeda') {
            assert(property === 'active', 'sensitivity follows a boolean setting');
            (target.sensitiveKeys ??= []).push(this.boundKey);
        }
    }
    get_first_child() { return this.children[0] ?? null; }
    get_last_child() { return this.children.at(-1) ?? null; }
    get_next_sibling() { return this.parent?.children[this.parent.children.indexOf(this) + 1] ?? null; }
    get_parent() { return this.parent ?? null; }
    get_ancestor(type) {
        let parent = this.parent;
        while (parent && parent.constructor.$gtype !== type)
            parent = parent.parent;
        return parent ?? null;
    }
    hide() { this.visible = false; }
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
class ComboRow extends Row {
    get selected() { return this._selected; }
    set selected(value) {
        if (value !== this._selected) {
            this._selected = value;
            this.emit('notify::selected');
        }
    }
}
class Button extends Node {}
class Picture extends Node { set_filename(filename) { this.filename = filename; } }
class ToggleButton extends Node {
    update_property() {}
    set_group() {}
    connect_after(name, callback) { return this.connect(name, callback); }
}
class Scale extends Node {
    get_value() { return this.value; }
    set_value(value) {
        if (this.value === value)
            return;
        super.set_value(value);
        this.emit('value-changed');
    }
    set_flippable() {}
}
class HeaderBar extends Node {
    pack_start(child) { this.add(child); }
    pack_end(child) { this.add(child); }
}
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
class Revealer extends Node {}
class Viewport extends Node {
    constructor() {
        super();
        this.vadjustment = new Node({lower: 20, upper: 2020, page_size: 400, value: 123});
    }
    get_child() { return this.get_first_child(); }
    scroll_to(row, options) { this.scrolledRow = row; this.scrollOptions = options; }
}
class ShortcutLabel extends Node {
    constructor(props) {
        super(props);
        const keycaps = new Node();
        this.add(keycaps);
        for (const label of props.accelerator === '<Super>' ? ['Super'] : [props.accelerator])
            keycaps.add(new Node({label}));
    }
}
let openDialog;
const surface = {inhibited: false,
    inhibit_system_shortcuts() { this.inhibited = true; },
    restore_system_shortcuts() { this.inhibited = false; }};
class Dialog extends Node {
    set_child(child) { this.add(child); }
    present(parent) { this.presentedFrom = parent; openDialog = this; }
    close() { this.emit('closed'); openDialog = null; }
    get_root() { return {get_surface: () => surface}; }
    get_display() { return {translate_key: keycode => [true, keycode]}; }
    add_response(id, label) { (this.responses ??= {})[id] = label; }
    set_response_appearance(id, appearance) { this.destructiveResponse = [id, appearance]; }
}
class ListBox extends Node {
    insert(child, index) { child.parent = this; this.children.splice(index, 0, child); }
}
const styleManager = new Node({dark: false, get_accent_color_rgba: () => ({red: 0.15, green: 0.45, blue: 0.76})});
const Adw = {PreferencesPage: Node, Clamp: Node, PreferencesGroup: Node, PreferencesRow: Row, WrapBox: Node,
    ActionRow: Row, ButtonRow: Row, ShortcutLabel, Dialog, AlertDialog: Dialog, ResponseAppearance: {DESTRUCTIVE: 0},
    Toast: Node,
    SwitchRow, ExpanderRow, EntryRow, ComboRow, SpinRow: Row, Banner: Node, HeaderBar, ToolbarView, NavigationPage,
    WindowTitle: Node, StyleManager: {get_default: () => styleManager},
    NavigationView: Object.assign(class extends Node {}, {$gtype: 'NavigationView'})};
const gtk = {Button, Switch: Node, Label: Node, Image: Node, Box: Node, LinkButton: Node, Viewport, Revealer, Spinner: Node,
    Picture, ContentFit: {COVER: 2}, Overflow: {HIDDEN: 1},
    Scale, Adjustment: Node, GestureClick: Node, ToggleButton, SearchEntry, MenuButton: Node,
    ListBox, ListBoxRow: Node, SelectionMode: {NONE: 0}, PropagationPhase: Gtk.PropagationPhase,
    Entry: Node, EventControllerFocus: Node, SignalListItemFactory: Node, InputPurpose: {URL: 0},
    EventControllerKey: class extends Node { get_current_event() { return this.event; } },
    accelerator_parse: Gtk.accelerator_parse, accelerator_get_label: Gtk.accelerator_get_label, accelerator_name: Gtk.accelerator_name,
    DrawingArea: class extends Node { set_draw_func(draw) { this.draw = draw; } queue_draw() { this.redraw = true; } },
    AccessibleProperty: {LABEL: 0}, AccessibleRole: {PRESENTATION: 0},
    StringList: {new: labels => Object.assign(labels, {append(label) { this.push(label); }})},
    Align: {CENTER: 0, START: 1, END: 2}, Orientation: {HORIZONTAL: 0, VERTICAL: 1}, Justification: {CENTER: 0},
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
    const {MUTTER, MEDIA_KEYS, CUSTOM_SHORTCUT, CUSTOM_LIST_KEY, pickCustomPath} = ShortcutCatalog;
    const shellKeys = 'org.gnome.shell.keybindings';
    const wmKeys = 'org.gnome.desktop.wm.keybindings';
    // A mix of present and missing keys, with both supported value types.
    GLib.file_set_contents(schemas.get_child('test-shortcuts.gschema.xml').get_path(), `<schemalist>
        <schema id="${MUTTER}" path="/org/gnome/mutter/">
            <key name="overlay-key" type="s"><default>'Super_L'</default></key>
        </schema>
        <schema id="${shellKeys}" path="/org/gnome/shell/keybindings/">
            <key name="toggle-application-view" type="as"><default>['&lt;Super&gt;a']</default></key>
            ${Array.from({length: 9}, (_, i) => `<key name="switch-to-application-${i + 1}" type="as"><default>['&lt;Super&gt;${i + 1}']</default></key>`).join('')}
        </schema>
        <schema id="${wmKeys}" path="/org/gnome/desktop/wm/keybindings/">
            <key name="maximize" type="as"><default>['&lt;Super&gt;Up']</default></key>
            <key name="switch-windows" type="as"><default>['&lt;Alt&gt;Tab']</default><summary>Cycle windows</summary></key>
        </schema>
        <schema id="${MEDIA_KEYS}" path="/org/gnome/settings-daemon/plugins/media-keys/">
            <key name="magnifier" type="s"><default>'disabled'</default></key>
            <key name="${CUSTOM_LIST_KEY}" type="as"><default>[]</default></key>
        </schema>
        <schema id="${CUSTOM_SHORTCUT}">
            <key name="name" type="s"><default>''</default></key>
            <key name="command" type="s"><default>''</default></key>
            <key name="binding" type="s"><default>''</default></key>
        </schema>
    </schemalist>`);
    assert(Gio.Subprocess.new(['glib-compile-schemas', '--strict', schemas.get_path()], Gio.SubprocessFlags.NONE)
        .wait_check(null), 'fixture schema compiles');
    const schemaSource = Gio.SettingsSchemaSource.new_from_directory(schemas.get_path(), null, false);
    const schema = schemaSource.lookup(schemaName, false);
    const backend = Gio.memory_settings_backend_new();
    const memory = new Gio.Settings({settings_schema: schema, backend});
    const settings = new Proxy(memory, {get(target, key) {
        if (key === 'bind') return (name, widget, property, flags) => {
            assert(schema.has_key(name), `preferences binds a real key: ${name}`);
            if (property === 'sensitive')
                (widget.sensitiveKeys ??= []).push(name);
            else {
                widget.boundKey = name;
                widget.boundSchema = schemaName;
                widget.bindFlags = flags;
            }
            const value = target.get_value(name).deep_unpack();
            widget[property.replaceAll('-', '_')] = flags & Gio.SettingsBindFlags.INVERT_BOOLEAN ? !value : value;
        };
        const value = target[key];
        return typeof value === 'function' ? value.bind(target) : value;
    }});
    const layoutKey = 'button-layout';
    const defaultLayout = 'appmenu:minimize,maximize,close';
    const layoutSettings = new Node({writable: true, userValue: null, writes: [],
        get_string: () => layoutSettings.userValue ?? defaultLayout,
        get_default_value: () => new GLib.Variant('s', defaultLayout),
        is_writable: () => layoutSettings.writable,
        set_string(key, value) {
            assert(key === layoutKey, 'prefs writes the GNOME layout key');
            this.writes.push(value);
            this.userValue = value;
            this.emit(`changed::${key}`);
        },
        reset(key) {
            assert(key === layoutKey, 'prefs resets the GNOME layout key');
            this.writes.push(null);
            this.userValue = null;
            this.emit(`changed::${key}`);
        },
    });
    const gio = new Proxy(Gio, {get(target, key) {
        if (key === 'DBusProxy') return {new_for_bus() {}};
        if (key === 'SettingsSchemaSource') return {get_default: () => schemaSource};
        if (key === 'Subprocess') return {new(argv, flags) {
            if (argv.join(' ') !== `${temporary.get_path()}/gdm-install.sh status --json`)
                return Gio.Subprocess.new(argv, flags);
            return {
                communicate_utf8_async(_input, _cancellable, callback) { callback(this, null); },
                communicate_utf8_finish() { return [true, '{"plymouth":{"available":true,"active":false}}', '']; },
                get_successful() { return true; },
            };
        }};
        if (key !== 'Settings') return target[key];
        return class extends Node {
            constructor({schema_id: id, ...props}) {
                super();
                if (props.settings_schema)
                    return new Gio.Settings({...props, backend});
                if (id === 'org.gnome.desktop.wm.preferences')
                    return layoutSettings;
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
    const hueTimers = new Map();
    let nextHueTimer = -1;
    const glib = Object.create(GLib, {
        find_program_in_path: {value: name => name === 'tesseract'
            ? (checks.tesseract === false ? null : '/fixture/tesseract') : GLib.find_program_in_path(name)},
        file_test: {value: () => false},
        get_user_special_dir: {value: () => '/fixture/Desktop'},
        timeout_add: {value: (priority, ms, callback) => {
            if (ms !== 250)
                return GLib.timeout_add(priority, ms, callback);
            const id = nextHueTimer--;
            hueTimers.set(id, callback);
            return id;
        }},
        source_remove: {value: id => id < 0 ? hueTimers.delete(id) : GLib.source_remove(id)},
    });
    const visionFile = {load_contents() { throw new Error('No vision status'); }, monitor_file() { throw new Error('No monitor'); }};
    // Add the source-code index entry back if metadata.json gains a url.
    const metadata = JSON.parse(read('metadata.json'));
    let nautilusPython = true;
    let finishPermissionCheck;
    let finishEdidRead;
    let receiveReason = null;
    let finishUpdates;
    let uninstallCalls = 0;
    class UpdatesPreferences {
        constructor() {
            this.group = new Node({title: 'Updates'});
            const descriptors = updateAboutRows({phase: 'idle', channel: 'stable'}, null, null, {reason: receiveReason});
            for (const descriptor of descriptors) {
                const Type = {choice: ComboRow, switch: SwitchRow}[descriptor.kind] ?? Row;
                this.group.add(new Type({title: descriptor.title, subtitle: descriptor.subtitle,
                    name: ['update-status', 'updates-unavailable'].includes(descriptor.id) ? 'update-status' : ''}));
            }
            this.group.add(new SwitchRow({title: osUpdatesSwitchTitle(osNames(GLib.get_os_info('NAME')).short),
                subtitle: OS_UPDATES_SWITCH_SUBTITLE, boundKey: OS_UPDATES_ENABLED}));
            this.group.add(new ComboRow({title: reminderTitle(osNames(GLib.get_os_info('NAME')).short),
                subtitle: REMINDER_SUBTITLE, boundKey: OS_UPDATES_REMINDER, sensitiveKeys: [OS_UPDATES_ENABLED]}));
            this.ready = new Promise(resolve => { finishUpdates = resolve; });
        }
        suspend() { this.suspended = true; }
        resume() { this.suspended = false; }
        destroy() { this.destroyed = true; }
    }
    class PublishPreferences {
        constructor() {
            this.group = new Node({title: 'Publish update', visible: false,
                description: "Send this PC's version to your other PCs"});
        }
        destroy() { this.destroyed = true; }
    }
    class FirmwarePreferences {
        constructor() {
            this.group = new Node({title: '', visible: false});
            this.group.add(new Row({title: 'Firmware updates'}));
            this.ready = Promise.resolve(true);
        }
        open() { this.opens = (this.opens ?? 0) + 1; }
        closePage() {}
        refuseClose() { return false; }
        destroy() { this.destroyed = true; }
    }
    const gdk = Object.create(Gdk, {Display: {value: {get_default: () => ({})}}});
    const ShortcutPreferences = new Function('Adw', 'Gdk', 'Gio', 'Gtk', ...Object.keys(ShortcutCatalog),
        stripImports(read('prefsShortcuts.js')).replace('export class ', 'class ') + '\nreturn ShortcutPreferences;')(
        Adw, gdk, gio, gtk, ...Object.values(ShortcutCatalog));
    const {loopbackModelReady, parseServerAddress, pickModel, remoteModelHost} = await import('../lib/localModel.js');
    const localChecks = [];
    const flushLocal = async () => {
        for (let step = 0; step < 16; step++)
            await Promise.resolve();
    };
    let localServer = {name: 'Ollama'};
    let modelSetup = null;
    let modelSupport = false;
    let enoughMemoryForGlint = true;
    let atomic = false;
    let manager = 'dnf';
    let graphicsCard = true;
    let modelManifestWait = null;
    let unitActive = false;
    let setupChecks = 0;
    let stopCode = 0;
    let installWait;
    let vulkanResult = 0;
    let graphicsChecked = null;
    let graphicsMemory = 0;
    const modelCommands = [];
    const modelMonitor = new Node({cancel() {}});
    const modelFixture = {
        adminArgv: (_path, ...args) => ['pkexec', 'admin', ...args],
        isAtomic: () => atomic,
        packageManager: () => manager,
        canRunLocalModel: address => enoughMemoryForGlint || parseServerAddress(address)?.loopback === false,
        modelGraphics: () => ({vram: graphicsMemory, card: graphicsCard}),
        canSetUpModel: () => modelSupport,
        driverChecked: async () => graphicsChecked,
        installedModel: async () => localServer?.installed,
        MODEL_SERVER_UNIT: 'server',
        MODEL_SETUP_UNIT: 'setup',
        modelHelperArgv: (...args) => args,
        modelManifest: async () => {
            await modelManifestWait;
            return JSON.parse(read('data/model-server.json'));
        },
        modelRuntime: async () => ({monitor_directory: () => modelMonitor}),
        runModelCommand: async argv => {
            modelCommands.push(argv);
            if (argv.includes('status'))
                return {code: 0, stdout: '{"vulkan":false}'};
            if (argv.includes('packages-install'))
                return {code: vulkanResult, stdout: vulkanResult ? '' : 'OK packages\n'};
            if (argv[0] === 'check')
                graphicsChecked = localServer.installed.engine;
            if (argv[0] === 'remove')
                modelSetup = localServer = null;
            return {code: 0};
        },
        setupState: async () => modelSetup,
        SETUP_TERMINAL_STATES,
        setupUnitActive: async () => {
            setupChecks++;
            return unitActive;
        },
        stopModelUnit: async unit => {
            modelCommands.push(['stop', unit]);
            return {code: stopCode};
        },
        waitForModelInstall: (id, operation) => {
            modelCommands.push(['install', id]);
            return new Promise(resolve => { installWait = {resolve, operation}; });
        },
    };
    const {assistantIconFactory, localModelRows} = new Function('Adw', 'Gio', 'Gtk', 'assistantIcon',
        'checkLocalModels', 'parseServerAddress', 'pickModel',
        ...Object.keys(modelFixture),
        stripImports(read('lib/localModelPreferences.js')).replaceAll('export ', '') +
        '\nreturn {assistantIconFactory, localModelRows};')(
        Adw, Gio, gtk, assistantIcon, async (settings, operation) => {
            localChecks.push(operation);
            await Promise.resolve();
            if (!localServer)
                throw new Error('no-server');
            const item = localServer.installed;
            const models = localServer.empty || item?.starts === false ? []
                : [item ? {id: item.model, title: item.title, vision: true} : {id: 'qwen3-vl:4b', vision: true}];
            if (!operation.is_cancelled())
                settings.set_boolean('local-model-ready', models.length > 0);
            return {server: item?.starts === false ? {name: 'Ollama'} : localServer, models};
        }, parseServerAddress, pickModel, ...Object.values(modelFixture));
    let agentsInstalled = false;
    let connectAgent = async () => {};
    let agentsConnected = false;
    let codexAllowed = true;
    const agentLookups = [];
    let agentPluginRemovals = 0;
    const agentsModule = new Function('Adw', 'Gio', 'GLib', 'Gtk', 'connect', 'disconnect', 'findAgent', 'hooksAllowed', 'isConnected', 'removePlugin',
        'GRANTS', 'TOOLS', 'orderedGrants', 'savedGrants', 'unpackGrantValues', 'AGENT_NAMES', 'AGENTS_INTERFACE', 'AGENTS_PATH', 'io',
        stripImports(read('settings/addons/agents.js')).replaceAll('export ', '') +
        '\nreturn {found, createGroups, remove};')(
        Adw, Gio, GLib, gtk, (...args) => connectAgent(...args), async () => {}, () => agentsInstalled ? '/fixture/bin' : null,
        async () => codexAllowed, async agent => { agentLookups.push(agent); return agentsConnected; },
        async () => { agentPluginRemovals++; },
        GRANTS, TOOLS, orderedGrants, savedGrants, unpackGrantValues, AGENT_NAMES, AGENTS_INTERFACE, AGENTS_PATH,
        async () => { throw new Error('No Shell in fixture'); });
    const speechStatusCalls = [];
    const speechModelStatus = ['ready', 0];
    class FakeStatusProxy {
        constructor(_bus, _name, path, callback) {
            this.path = path;
            speechStatusCalls.push(path);
            callback(this, null);
        }
        get_cached_property() { return new GLib.Variant('(si)', speechModelStatus); }
        connect(_signal, refresh) { this.refresh = refresh; return 1; }
        disconnect() { this.disconnected = true; }
        RetryRemote(callback) { this.retried = true; callback(null, null); }
    }
    const createSpeechStatusRow = new Function('Adw', 'Gio', 'Gtk', 'RAMBLER_BUS_NAME', 'RamblerStatusProxy',
        stripImports(read('lib/speechStatusRow.js')).replaceAll('export ', '') + '\nreturn createSpeechStatusRow;')(
        Adw, {Cancellable: Gio.Cancellable, DBus: {session: {}}}, gtk, RAMBLER_BUS_NAME, FakeStatusProxy);
    let loadAgents = null;
    const loadAddon = async addon => {
        if (addon.id === 'agents' && loadAgents)
            return loadAgents;
        if (addon.id === 'agents')
            return agentsModule;
        throw new Error(`unexpected addon load: ${addon.id}`);
    };
    const createSurfacePicker = new Function('Adw', 'Gdk', 'Gio', 'Gtk',
        stripImports(read('lib/prefsSurfacePicker.js')).replace('export function', 'function') + '\nreturn createSurfacePicker;')(
        Adw, gdk, gio, gtk);
    const Pages = new Function('Adw', 'Gdk', 'Gio', 'GLib', 'GObject', 'Gtk', 'Config', 'ADDONS', 'loadAddon', 'runningBuildLabel',
        'runChecks', 'parsePretend', 'snapAnimationScale', 'visionStatusFile', 'visionSubtitle', 'PhoneDevices', 'GalaxyView',
        'formatMinute', 'scheduleSubtitle', 'wallpaperScheduleFile', 'PowerSaverWatch', 'hasNautilusPython', 'stashInstalled',
        'adminArgv', 'AdminHelperError', 'adminHelperUpdateNotice', 'CONNECT_BUS_NAME', 'CONNECT_OBJECT_PATH',
        'CONNECT_INTERFACE', 'quickShareWifiOnlyNotice', 'WIFI_DIRECT_TITLE', 'watchWifiDirectAccess',
        'wifiDirectAccessAvailable', 'wifiDirectAllowed', 'wifiDirectGrantPresent', 'wifiDirectCleanupPending', 'readDisplayEdids',
        'wifiDirectStatus', 'UpdatesPreferences', 'FirmwarePreferences', 'PublishPreferences', 'DEVELOPER_MODE_KEY', 'ICON_SHAPES', 'iconShapeOutline',
        'ShortcutPreferences', 'createClockPicker', 'createSurfacePicker', 'createTravelGroup', 'Hct', 'hexFromArgb', 'installedGreeterDirectory',
        'assistantIconFactory', 'localModelRows', 'loopbackModelReady', 'remoteModelHost', 'canRunLocalModel', 'readInstalledFlatpaks',
        'buttonSide', 'moveButtons', 'createUninstallProgress', 'uninstall', 'bootAnimationStatus', 'setupAdminStatus',
        'firewallStatus', 'FIREWALL_FEATURES', 'DICTATION_LANGUAGE_CHOICES', 'dictationLanguageSubtitle',
        'RAMBLER_OBJECT_PATH', 'ANDROMEDA', 'createSpeechStatusRow', 'glintAssistant', 'carryAssistantIntoGlint',
        'hasVoicePacks', 'removeVoices', 'voiceDirectory', 'voiceDiskSize', 'VOICE_ERRORS', 'VOICES_TITLE',
        stripImports(read('prefsPages.js')).replace('export class ', 'class ') + '\nreturn PreferencesPages;')(
        Adw, gdk, gio, glib, {BindingFlags: {SYNC_CREATE: 0}}, gtk,
        {PACKAGE_VERSION: '51'}, ADDONS, loadAddon, () => 'Andromeda Nightly', () => checks, () => ({}), value => value, () => visionFile, () => '', PhoneDevices, Node,
        formatMinute, scheduleSubtitle, wallpaperScheduleFile, class { active = false; destroy() {} }, () => nautilusPython, () => false,
        (path, ...args) => ['pkexec', `${path}/gdm-install.sh`, ...args], class extends Error {},
        async () => null, CONNECT_BUS_NAME, CONNECT_OBJECT_PATH, CONNECT_INTERFACE, quickShareWifiOnlyNotice,
        'Fast transfers without shared Wi-Fi', () => () => {}, () => true, async () => false,
        () => new Promise(resolve => { finishPermissionCheck = resolve; }), () => false,
        cancellable => new Promise(resolve => { finishEdidRead = {resolve, cancellable}; }), async () => null,
        UpdatesPreferences, FirmwarePreferences, PublishPreferences, 'extension-guard-developer-mode', ICON_SHAPES, iconShapeOutline,
        ShortcutPreferences,
        () => ({faces: new Node(), chips: new Node(), tone: new Node(), destroy() {}}), createSurfacePicker, createTravelGroup,
        Hct, hexFromArgb, installedGreeterDirectory,
        assistantIconFactory, localModelRows, loopbackModelReady, remoteModelHost, modelFixture.canRunLocalModel,
        async () => [], buttonSide, moveButtons,
        () => ({dialog: Object.assign(new Dialog(), {force_close() { this.close(); }}), setProgress() {}}),
        async () => {
            uninstallCalls++;
            assert(pages._aboutUpdates.suspended, 'About pauses update listeners before uninstall starts');
            return {canceled: true};
        }, () => ({available: false}), async () => ({gdmFilesInstalled: false, gdmConfigured: false}),
        () => ({active: false, allowed: new Set()}), {phone: 'Phone Link', share: 'Swoop Share'},
        DICTATION_LANGUAGE_CHOICES, current => dictationLanguageSubtitle(current, ['en_US.UTF-8', 'C']),
        RAMBLER_OBJECT_PATH, ShortcutCatalog.ANDROMEDA, createSpeechStatusRow, glintAssistant, carryAssistantIntoGlint,
        () => false, removeVoices, voiceDirectory, voiceDiskSize, VOICE_ERRORS, VOICES_TITLE);
    // Prevent administrator helper/subprocess work, while building the actual static rows.
    const build = () => {
        const pages = new Pages({path: temporary.get_path(), uuid: metadata.uuid, metadata, assistants: ASSISTANTS});
        pages._createScreenSaverPage = () => new Adw.PreferencesPage({name: 'screen-saver', title: 'Screen Saver'});
        return {pages, widgets: pages.createPreferencesPages(settings)};
    };
    settings.set_boolean('magic-pointer-enabled', false);
    settings.set_string('assistant', 'chatgpt');
    settings.set_boolean('magic-pointer-follows-assistant', true);
    const {pages, widgets} = build();
    const glintProviderRow = widgets.find(page => page.name === 'glint').children[1].children[5];
    assert(glintProviderRow.selected === 1 && settings.get_string('magic-pointer-assistant') === 'chatgpt' &&
        settings.get_user_value('assistant') === null && settings.get_user_value('magic-pointer-follows-assistant') === null,
    'Opening Settings migrates before building the Glint row even when Glint is off');
    settings.reset('magic-pointer-enabled');
    settings.reset('magic-pointer-assistant');
    const lockPage = widgets.find(page => page.name === 'lock-login');
    const clock = lockPage.children[1];
    const clockEntries = ['clock-style', 'clock-color'];
    assert(lockPage.children[0].title === 'Lock screen' && clock.title === 'Clock' &&
        clock.children.filter(row => row instanceof Row).map(row => row.name).join() === clockEntries.join(),
        'Lock & Login lists the two searchable Clock controls after Lock screen');
    assert(SETTINGS_INDEX.filter(entry => clockEntries.includes(entry.id)).map(entry => entry.key).join() ===
        'lock-clock-face,lock-clock-color',
        'clock search entries point to the face and color keys');
    const collect = widgets => {
        const rows = [];
        const walk = (widget, page) => {
            // The hidden, untitled login helper warning is a status line, not a setting.
            const statusLine = widget.visible === false && !widget.title;
            if (widget instanceof Row && widget.name !== 'update-status' &&
                widget.title !== 'Author' && widget.title !== 'UX/UI feedback' && !statusLine)
                rows.push({page, row: widget});
            for (const child of widget.children) walk(child, page);
        };
        for (const page of widgets) walk(page, page);
        return rows;
    };
    assert(widgets.map(page => page.name).join() === 'top-bar,appearance,home-screen,glint,agents,phone,sounds,keyboard,lock-login,screen-saver,hot-corners' &&
        widgets.at(-2).title === 'Screen Saver', 'Screen Saver sits between Lock & Login and Hot corners');
    const home = widgets.find(page => page.name === 'home-screen');
    const windowsGroup = home.children[home.children.findIndex(group => group.title === 'Taskbar') - 1];
    const [windowButtons, minimizeEffect] = windowsGroup.children;
    const windowButtonsEntry = SETTINGS_INDEX.find(entry => entry.id === 'window-buttons');
    assert(windowsGroup.title === 'Windows' && windowsGroup.children.length === 2 && windowButtons instanceof ComboRow &&
        windowButtons.model.join() === 'Right,Left' && windowButtons.title === windowButtonsEntry.title &&
        windowButtons.subtitle === windowButtonsEntry.subtitle && windowButtonsEntry.page === home.name &&
        windowButtonsEntry.kind === 'action' && windowButtonsEntry.key === null && !windowButtonsEntry.choices,
    'Window buttons is the first Windows row above Taskbar and opens preferences from drawer search');
    const minimizeEntry = SETTINGS_INDEX.find(entry => entry.id === 'minimize-effect');
    assert(minimizeEffect instanceof ComboRow && minimizeEffect.title === 'Minimize effect' &&
        minimizeEffect.subtitle === 'How windows move to the taskbar' && minimizeEffect.model.join() === 'Shrink,Magic Lamp,GNOME' &&
        minimizeEffect.selected === 1 && settings.get_string('minimize-effect') === 'magic-lamp',
    'Minimize effect follows Window buttons and starts with Magic Lamp');
    assert(minimizeEntry.page === home.name && minimizeEntry.title === minimizeEffect.title &&
        minimizeEntry.subtitle === minimizeEffect.subtitle && minimizeEntry.kind === 'choice' && minimizeEntry.key === 'minimize-effect' &&
        JSON.stringify(minimizeEntry.choices) === JSON.stringify([['shrink', 'Shrink'], ['magic-lamp', 'Magic Lamp'], ['gnome', 'GNOME']]),
    'Minimize effect is an inline choice in drawer search');
    assert(windowButtons.selected === 0 && windowButtons.sensitive && !layoutSettings.writes.length,
        'opening Home screen syncs the layout and writability without writing the setting');
    windowButtons.selected = 1;
    assert(layoutSettings.userValue === 'close,minimize,maximize,appmenu:' && layoutSettings.writes.length === 1,
        'choosing Left moves the existing buttons once');
    windowButtons.selected = 0;
    assert(layoutSettings.userValue === null && layoutSettings.writes.length === 2 && layoutSettings.writes[1] === null,
        'choosing Right resets a layout that matches the packaged default');
    layoutSettings.userValue = 'menu,close:spacer';
    layoutSettings.emit(`changed::${layoutKey}`);
    assert(windowButtons.selected === 1 && layoutSettings.writes.length === 2,
        'an outside change syncs the row without writing');
    layoutSettings.writable = false;
    layoutSettings.emit(`writable-changed::${layoutKey}`);
    assert(!windowButtons.sensitive, 'a locked layout disables the row');
    windowButtons.selected = 0;
    assert(layoutSettings.writes.length === 2, 'the row cannot write a locked layout');
    layoutSettings.writable = true;
    layoutSettings.emit(`writable-changed::${layoutKey}`);
    layoutSettings.emit(`changed::${layoutKey}`);
    windowButtons.selected = 0;
    assert(windowButtons.sensitive && layoutSettings.userValue === 'menu:spacer,close' && layoutSettings.writes.length === 3,
        'a non-default right layout remains a user value and preserves its other tokens');
    windowButtons.emit('destroy');
    layoutSettings.userValue = 'close:';
    layoutSettings.emit(`changed::${layoutKey}`);
    layoutSettings.writable = false;
    layoutSettings.emit(`writable-changed::${layoutKey}`);
    assert(windowButtons.selected === 0 && windowButtons.sensitive && !layoutSettings.signals.size &&
        layoutSettings.writes.length === 3, 'destroy disconnects both watches without writing');
    layoutSettings.userValue = null;
    layoutSettings.writable = true;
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
        'the About header shows a Nightly tag next to Andromeda');
    assert(aboutPage.children.map(group => group.title).join('|') ===
        '|Updates||Details|Developer|Publish update|Reset and uninstall' && !aboutPage.children.at(-2).visible &&
        !aboutPage.children[2].visible && aboutPage.children[2].children[0].title === 'Firmware updates',
    'the hidden firmware group sits between Updates and Details');
    const osUpdates = SETTINGS_INDEX[SETTINGS_INDEX.findIndex(entry => entry.id === 'update-auto-check') + 1];
    assert(osUpdates.key === 'os-updates-enabled' && osUpdates.aboutSection === 'updates' &&
        osUpdates.subtitle === OS_UPDATES_SWITCH_SUBTITLE, 'the OS updates switch opens About Updates');
    const reminder = SETTINGS_INDEX[SETTINGS_INDEX.indexOf(osUpdates) + 1];
    assert(reminder.key === OS_UPDATES_REMINDER && reminder.requires.includes(OS_UPDATES_ENABLED),
        'The reminder follows the switch and requires background updates');
    const firmware = SETTINGS_INDEX[SETTINGS_INDEX.indexOf(reminder) + 1];
    assert(firmware.id === 'firmware-updates' && firmware.aboutSection === 'firmware' &&
        firmware.keywords.join() === 'fwupd,lvfs,dock,headset,mouse,keyboard,receiver,device update',
    'Firmware updates has its own About destination and device search terms');
    const devRows = ['Prepare a nightly every week', 'Preparation interval', 'Hold promotion', 'Nightly draft'];
    assert(collect([aboutPage]).every(({row}) => !devRows.includes(row.title)) &&
        SETTINGS_INDEX.every(entry => entry.page !== 'about' || !devRows.includes(entry.title)),
    'About and Settings search omit the Dev section rows');
    const details = aboutPage.children.find(group => group.title === 'Details');
    assert(details.children.map(row => row.title).join('|') === 'Version|Author|GNOME Shell|Extension ID|System info',
        'System info follows Extension ID in the About Details group');
    const systemInfo = details.children.at(-1);
    assert(systemInfo.activatable_widget instanceof Button && systemInfo.children.includes(systemInfo.activatable_widget),
        'the System info row activates its suffix button');
    const systemInfoEntry = SETTINGS_INDEX[SETTINGS_INDEX.findIndex(entry => entry.id === 'extension-id') + 1];
    assert(systemInfoEntry.id === 'system-info' && systemInfoEntry.page === 'about' && systemInfoEntry.kind === 'action',
        'the System info action is indexed after Extension ID');
    assert(aboutPage.children.at(-1).children.map(row => row.title).join('|') ===
        'Run setup again|Reset all settings|Uninstall Andromeda', 'Uninstall is the last About row, after Reset');
    const updates = aboutPage.children[1];
    assert(updates.children.map(row => row.title).join('|') ===
        `Andromeda is up to date|Update channel|Check for updates automatically|${osUpdates.title}|${reminder.title}`,
        'the OS switch follows Andromeda updates and precedes Details');
    const agentsPage = widgets.find(page => page.name === 'agents');
    assert(widgets.find(page => page.name === 'glint').icon_name === 'magic-pointer-cursor-symbolic',
        'Glint uses its top bar glyph');
    for (const [page, addon] of [[agentsPage, ADDONS[0]]]) {
        const [header, footer] = page.children;
        const [row] = header.children;
        const [icon, badge, button] = row.children;
        const entry = SETTINGS_INDEX.find(entry => entry.id === addon.id);
        assert(entry.page === page.name && entry.pageTitle === page.title &&
            ['add-ons', 'experimental'].every(keyword => entry.keywords.includes(keyword)),
        'the feature is indexed under its page and matched by the legacy keyword');
        assert(page.children.length === 2 && page.title === addon.title && page.icon_name === addon.icon &&
            row.name === addon.id && row.subtitle === addon.subtitle && row.title === addon.title &&
            icon.icon_name === addon.icon && icon.pixel_size === 20 && icon.css_classes.includes('andromeda-feature-icon') &&
            badge.label === 'Experimental' && badge.css_classes.includes('experimental') &&
            button.label === 'Turn on' && button.sensitive && button === row.activatable_widget &&
            footer.visible && footer.children[0].label === 'Experimental features can still change or break.' &&
            footer.children[0].css_classes.includes('dim-label'),
        'the off page has the feature header, its icon, tag, Turn on, and the dim footnote');
    }
    assert(settingsDestination('add-ons').join('/') === 'agents' &&
        settingsDestination('add-ons/unknown').join('/') === 'agents' &&
        settingsDestination('add-ons/agents-access').join('/') === 'agents/agents-access',
    'legacy links route Agents rows and default to its main page');

    const agentsHeader = agentsPage.children[0].children[0];
    const flushAddon = async () => {
        for (let i = 0; i < 6; i++)
            await Promise.resolve();
    };
    agentsInstalled = true;
    agentsPage.map();
    await flushAddon();
    assert(agentsHeader.subtitle.endsWith('All three are on this computer'), 'Agents detects all three installed agents on map');
    const agentKeywords = SETTINGS_INDEX.find(entry => entry.id === 'agents').keywords;
    assert(['antigravity', 'agy', 'gemini'].every(keyword => agentKeywords.includes(keyword)),
        'Agents is indexed under Antigravity and its alternate names');
    agentsPage.unmap();
    agentsInstalled = false;
    agentsPage.map();
    await flushAddon();
    assert(agentsHeader.subtitle === ADDONS[0].subtitle, 'the next map checks detection again');
    agentsPage.unmap();

    settings.set_boolean('addon-agents', true);
    let finishLoad;
    loadAgents = new Promise(resolve => { finishLoad = resolve; });
    agentsPage.map();
    const firstBuild = pages.loadAddonGroups('agents');
    assert(firstBuild && firstBuild === pages.loadAddonGroups('agents'), 'mapping and deep links share a pending build');
    agentsPage.unmap();
    pages.releaseAddonGroups('agents');
    finishLoad(agentsModule);
    await firstBuild;
    loadAgents = null;
    assert(agentsPage.children.length === 2, 'a build completed after sidebar navigation leaves no groups behind');
    agentsPage.map();
    await pages.loadAddonGroups('agents');
    const agentsGroups = agentsPage.children.slice(2);
    assert(agentsGroups.map(group => group.title).join('|') === 'Connected agents|Status|Desktop access|Recent access' &&
        agentsHeader.activatable_widget.label === 'Turn off' && !agentsPage.children[1].visible &&
        agentsHeader.subtitle === ADDONS[0].subtitle,
    'the on page puts the existing Agents groups after its header and hides the footnote');
    agentsPage.unmap();
    assert(agentsPage.children[2] === agentsGroups[0], 'unmapping by itself keeps the groups');

    const wasInstalled = agentsInstalled;
    agentsInstalled = true;
    const leaving = new Gio.Cancellable();
    const [leftGroup] = agentsModule.createGroups(pages._addonContext(settings, agentsPage, leaving));
    await flushAddon();
    let finishConnect;
    let connectArguments;
    connectAgent = (...args) => {
        connectArguments = args;
        return new Promise(resolve => { finishConnect = resolve; });
    };
    const connecting = leftGroup.children[0].activatable_widget.emit('clicked');
    await flushAddon();
    leaving.cancel();
    const returning = new Gio.Cancellable();
    const [freshGroup] = agentsModule.createGroups(pages._addonContext(settings, agentsPage, returning));
    const freshButton = freshGroup.children[0].activatable_widget;
    await flushAddon();
    assert(!connectArguments.includes(leaving) && !freshButton.sensitive,
        'leaving Agents lets a started Connect finish, and the next visit waits for it');
    agentsConnected = true;
    finishConnect();
    await connecting;
    await flushAddon();
    assert(freshButton.sensitive && freshButton.label === 'Disconnect', 'the next visit shows the finished Connect');
    returning.cancel();
    codexAllowed = false;
    const asking = new Gio.Cancellable();
    const [askingGroup] = agentsModule.createGroups(pages._addonContext(settings, agentsPage, asking));
    await flushAddon();
    const [claudeRow, codexRow, agyRow] = askingGroup.children;
    assert(claudeRow.activatable_widget.label === 'Disconnect' && codexRow.activatable_widget.label === 'Allow' &&
        codexRow.subtitle === 'Codex needs your OK before the plugin can run', 'a plugin Codex does not run yet asks for permission');
    assert(agyRow.title === 'Antigravity' && agyRow.activatable_widget.label === 'Disconnect' &&
        agyRow.subtitle === 'Connected. Sessions started from now on show up', 'Antigravity follows Codex and connects directly');
    connectAgent = async () => {};
    await codexRow.activatable_widget.emit('clicked');
    assert(codexRow.activatable_widget.label === 'Disconnect', 'Allow finishes the connection');
    agentLookups.length = 0;
    await codexRow.activatable_widget.emit('clicked');
    assert(codexRow.activatable_widget.label === 'Connect', 'a disconnected plugin no longer asks for permission');
    assert(agentLookups.join() === 'claude,agy' && agentPluginRemovals === 0,
        'Disconnect checks both remaining agents and keeps their shared plugin');
    agentsConnected = false;
    await agyRow.activatable_widget.emit('clicked');
    assert(agyRow.subtitle === 'Adds an Andromeda plugin to Antigravity' && agentPluginRemovals === 1,
        'Disconnect restores the Antigravity subtitle and removes an unused shared plugin');
    asking.cancel();
    codexAllowed = true;
    connectAgent = async () => {};
    agentsInstalled = wasInstalled;

    const agentsButton = agentsHeader.activatable_widget;
    agentsPage.map();
    let toggle = agentsButton.emit('clicked');
    await flushAddon();
    assert(openDialog.heading === 'Turn off Agents?' &&
        openDialog.body === 'This turns off Agents and disconnects any plugins it added.' &&
        openDialog.responses.cancel === 'Cancel' && openDialog.responses['turn-off'] === 'Turn off' &&
        openDialog.close_response === 'cancel' && openDialog.default_response === 'cancel' &&
        openDialog.destructiveResponse.join() === 'turn-off,0',
    'Turn off asks for destructive confirmation, with Cancel as the default');
    openDialog.emit('response', 'cancel');
    await toggle;
    assert(agentsButton.sensitive && settings.get_boolean('addon-agents') && !pages.removingAddonPage(),
        'cancel keeps Agents on and lets the user navigate');

    const removeAgents = agentsModule.remove;
    let failRemove;
    agentsModule.remove = () => new Promise((_resolve, reject) => { failRemove = reject; });
    toggle = agentsButton.emit('clicked');
    await flushAddon();
    openDialog.emit('response', 'turn-off');
    await flushAddon();
    assert(pages.removingAddonPage() === 'agents' && !agentsButton.sensitive && settings.get_boolean('addon-agents'),
        'while Turn off runs, the button is insensitive and the window must refuse navigation and close');
    failRemove(new Error());
    await toggle;
    assert(agentsButton.sensitive && agentsHeader.subtitle === "Couldn't turn off Agents" &&
        settings.get_boolean('addon-agents') && !pages.removingAddonPage() && agentsPage.children[2] === agentsGroups[0],
    'failed removal reports the fallback error and keeps Agents on');
    agentsModule.remove = removeAgents;
    toggle = agentsButton.emit('clicked');
    await flushAddon();
    assert(agentsHeader.subtitle === ADDONS[0].subtitle, 'pressing Turn off again clears the error');
    openDialog.emit('response', 'turn-off');
    await toggle;
    assert(!settings.get_boolean('addon-agents') && agentsButton.sensitive && agentsButton.label === 'Turn on' &&
        agentsPage.children.length === 2 && agentsPage.children[1].visible && !pages.removingAddonPage(),
    'successful Turn off clears the key and removes the groups in place');
    agentsPage.unmap();

    const rows = [
        ...collect([...widgets, aboutPage]),
        ...collect(agentsGroups).filter(({row}) => ['agents-chip', 'agents-sound', 'agents-access'].includes(row.name))
            .map(({row}) => ({page: agentsPage, row})),
    ];
    assert(!settings.get_boolean('agents-access') && !Object.keys(settings.get_value('agents-grants').deepUnpack()).length &&
        RESET_KEYS.includes('agents-access') && RESET_KEYS.includes('agents-grants') && !RESET_KEYS.includes('addon-agents'),
    'desktop access and grants have expected defaults and reset rules');
    const keyboard = widgets.find(page => page.name === 'keyboard');
    const [andromedaKeys, , windows, taskbar, system, accessibility, custom, resetShortcuts] = keyboard.children;
    assert(keyboard.title === 'Keyboard' && keyboard.icon_name === 'input-keyboard-symbolic' &&
        keyboard.children.map(group => group.title ?? '').join('|') ===
            'Andromeda|Desks|Windows|Taskbar|System|Accessibility|Custom shortcuts|' &&
        windows.children.length === 1 && system.children.length === 1,
    'Keyboard preserves group order and omits unavailable keys and empty groups');
    const drawerRow = andromedaKeys.children[0];
    const drawerKeycap = drawerRow.children[0].children[0];
    const taskbarRow = taskbar.children[0];
    const addCustom = custom.children.at(-1);
    assert(drawerRow.title === 'Open the app drawer' && drawerRow.name === 'keyboard-shortcuts' &&
        !drawerRow.activatable && drawerKeycap.accelerator === '<Super>' &&
        drawerKeycap.get_first_child().visible !== false && drawerKeycap.get_first_child().children.length === 1 &&
        !taskbarRow.activatable && taskbarRow.children[0].children[1].label === 'to',
    'the search target shows a single Super keycap and the read-only taskbar row shows a range');
    const newSettings = (id, props = {}) => new gio.Settings({settings_schema: schemaSource.lookup(id, false), ...props});
    const shellBindings = newSettings(shellKeys);
    shellBindings.set_strv('switch-to-application-9', ['disabled']);
    assert(taskbarRow.children[0].children[0].label === 'Off', 'the taskbar range follows changes to its last key live');
    const quarterKey = ShortcutCatalog.QUARTER_TILING_KEY;
    settings.set_boolean(quarterKey, false);
    assert(windows.children[0].subtitle === '', 'quarter-tiling subtitle is hidden with the feature off');
    settings.set_boolean(quarterKey, true);
    assert(windows.children[0].subtitle === 'From a half: its top quarter', 'quarter-tiling subtitle changes live');
    settings.reset(quarterKey);

    const toggleKey = 'clipboard-shortcut';
    const otherPageRow = rows.find(({page, row}) => page.name === 'top-bar' && row.title === 'Clipboard shortcut').row;
    const clipboard = andromedaKeys.children.find(row => row.title === 'Clipboard history');
    settings.set_strv(toggleKey, ['<Super>b', 'disabled', '', '<Alt>c']);
    for (const row of [clipboard, otherPageRow]) {
        const [dot, first, separator, second] = row.children[0].children;
        assert(row.activatable && !(row instanceof EntryRow) && dot.tooltip_text === 'Changed' &&
            first.accelerator === '<Super>b' && separator.label === 'or' && second.accelerator === '<Alt>c',
        'both shortcut rows show live keycaps without disabled entries');
    }
    for (const id of ['clipboard-shortcut', 'drop-in-shortcuts', 'dictation-shortcut', 'glint-shortcut']) {
        const entry = SETTINGS_INDEX.find(entry => entry.id === id);
        const row = rows.find(({page, row}) => page.name === entry.page && row.title === entry.title).row;
        assert(row.activatable && !(row instanceof EntryRow) && row.name === id,
            `${entry.title} uses the keycap editor and has its search id as its name`);
    }
    const keyval = key => typeof key === 'number' ? key : Gdk.keyval_from_name(key);
    const emitKey = (key, modifiers = 0, unshifted = key, modifier = false) => {
        const controller = openDialog.controller;
        controller.event = {is_modifier: () => modifier, get_layout: () => 0};
        assert(controller.propagation_phase === Gtk.PropagationPhase.CAPTURE, 'the recorder is capturing keys');
        return controller.emit('key-pressed', keyval(key), keyval(unshifted), modifiers);
    };
    const press = (...args) => assert(emitKey(...args) === true, `recording consumes ${args[0]}`);
    otherPageRow.emit('activated');
    assert(openDialog.title === 'Edit shortcut' && openDialog.content_width === 420 &&
        openDialog.presentedFrom === otherPageRow, 'the original row opens the same shortcut editor');
    const editor = openDialog.children[0].content;
    const [list] = editor.children.filter(child => child instanceof ListBox);
    const [reset, , done, cancelCapture, replace] = editor.children.at(-1).children;
    const [addBinding, capture] = list.children.slice(-2);
    assert(list.children[0].children[1].accessibleLabel.startsWith('Remove ') && reset.sensitive,
        'the editor shows accessible remove buttons and an enabled per-key reset');
    addBinding.emit('activated');
    assert(surface.inhibited && !addBinding.visible && capture.visible, 'recording inhibits system shortcuts');
    press('Control_L', 0, 'Control_L', true);
    press('a', Gdk.ModifierType.SHIFT_MASK);
    assert(capture.subtitle === 'Add Super, Ctrl or Alt to this key.', 'invalid keys keep recording active');
    press(0x1008ff07);
    assert(capture.subtitle === "This key can't be used for a shortcut." && settings.get_strv(toggleKey).length === 4,
        'an XF86 key that cannot round-trip keeps recording active without writing');
    const conflictLabel = editor.children.at(-2).children[1];
    press('1', Gdk.ModifierType.SUPER_MASK);
    assert(conflictLabel.label.endsWith('is used by “Open taskbar app 1 to 9”, which can\'t be changed here. Press a different shortcut.') &&
        !done.visible && cancelCapture.visible && cancelCapture.css_classes.includes('pill') && !replace.visible,
        'a read-only owner shows the warning and a pill-shaped Cancel, with Replace hidden');
    press('Tab', Gdk.ModifierType.ALT_MASK);
    assert(conflictLabel.label.includes('“Cycle windows”') &&
        !done.visible && cancelCapture.visible && replace.visible, 'conflicts include off-page keys by schema summary');
    for (const key of ['Tab', 'ISO_Left_Tab', 'Return', 'KP_Enter', 'space']) {
        assert(emitKey(key, key === 'ISO_Left_Tab' ? Gdk.ModifierType.SHIFT_MASK : 0) === false,
            `${key} reaches the dialog during a conflict`);
    }
    cancelCapture.emit('clicked');
    const windowBindings = newSettings(wmKeys);
    assert(!surface.inhibited && windowBindings.get_strv('switch-windows').join() === '<Alt>Tab' &&
        settings.get_strv(toggleKey).length === 4, 'cancelling a conflict preserves both keys');
    addBinding.emit('activated');
    press('Tab', Gdk.ModifierType.ALT_MASK);
    const glintKey = 'magic-pointer-shortcut';
    settings.set_strv(glintKey, ['<Alt>Tab', '<Super>g']);
    replace.emit('clicked');
    assert(conflictLabel.label.includes('“Glint” and “Cycle windows”. Replace them') &&
        windowBindings.get_strv('switch-windows').join() === '<Alt>Tab' &&
        settings.get_strv(glintKey).join() === '<Alt>Tab,<Super>g' && settings.get_strv(toggleKey).length === 4,
        'Replace reports a newly conflicting owner without changing any settings');
    replace.emit('clicked');
    assert(!surface.inhibited && !windowBindings.get_strv('switch-windows').length &&
        settings.get_strv(glintKey).join() === '<Super>g' && settings.get_strv(toggleKey).at(-1) === '<Alt>Tab',
        'Replace clears the accelerator from all owners and retains unrelated bindings');
    settings.reset(glintKey);
    addBinding.emit('activated');
    press('braceleft', Gdk.ModifierType.CONTROL_MASK | Gdk.ModifierType.SHIFT_MASK, 'bracketleft');
    assert(!surface.inhibited && settings.get_strv(toggleKey).at(-1) === '<Shift><Control>bracketleft' &&
        !addBinding.visible, 'the level-0 key is recorded and the fourth accelerator fills the key');
    list.children[0].children[1].emit('clicked');
    assert(settings.get_strv(toggleKey).length === 3 && addBinding.visible, 'remove writes immediately and opens a slot');
    addBinding.emit('activated');
    press('Escape');
    assert(!surface.inhibited && settings.get_strv(toggleKey).length === 3, 'plain Escape cancels recording');
    addBinding.emit('activated');
    openDialog.close();
    assert(!surface.inhibited, 'closing the dialog restores shortcuts during recording');
    settings.reset(toggleKey);
    assert(list.children.length === 5, 'the closed dialog stops following changes');

    const zoom = accessibility.children[0];
    const media = newSettings(MEDIA_KEYS);
    zoom.emit('activated');
    const zoomList = openDialog.children[0].content.children.find(child => child instanceof ListBox);
    zoomList.children[0].emit('activated');
    press('AudioPlay');
    assert(media.get_string('magnifier') === 'AudioPlay' && !zoomList.children.at(-2).visible,
        'a bare XF86 key fills a string binding');
    openDialog.close();

    addCustom.emit('activated');
    let toolbar = openDialog.children[0];
    let [name, command, shortcut] = toolbar.content.children[0].children;
    let confirm = toolbar.children.at(-1).children.at(-1);
    assert(!confirm.sensitive && openDialog.title === 'Add custom shortcut', 'custom Add starts insensitive');
    name.text = ' My command ';
    command.text = ' example-command ';
    command.emit('changed');
    shortcut.emit('activated');
    press('AudioPlay');
    const [warning, actions] = toolbar.content.children[0].children.at(-1).children;
    assert(warning.children[1].label.includes('“Zoom”') && media.get_string('magnifier') === 'AudioPlay',
        'the custom recorder warns before changing the existing binding');
    actions.children[1].emit('clicked');
    assert(media.get_string('magnifier') === '' && !media.get_strv(CUSTOM_LIST_KEY).length,
        'custom Replace clears the conflicting string key before confirming the draft');
    media.set_string('magnifier', 'AudioPlay');
    shortcut.emit('activated');
    press('F5');
    assert(confirm.sensitive && !media.get_strv(CUSTOM_LIST_KEY).length, 'recording a custom shortcut only edits the draft');
    confirm.emit('clicked');
    const path = pickCustomPath([]);
    const customSettings = newSettings(CUSTOM_SHORTCUT, {path});
    const customRow = custom.children[0];
    assert(media.get_strv(CUSTOM_LIST_KEY).join() === path && customRow.title === 'My command' &&
        customSettings.get_string('command') === 'example-command' && customSettings.get_string('binding') === 'F5' &&
        customRow.children[0].children[0].accelerator === 'F5',
    'Add trims and saves the GNOME custom shortcut before adding its row');
    customSettings.set_string('name', '');
    assert(customRow.title === 'Custom shortcut', 'custom rows follow external name changes');
    settings.set_strv(toggleKey, ['<Super>x']);
    windowBindings.set_strv('maximize', ['<Super>v']);
    let maximizeAtClipboardReset = '';
    const clipboardChanged = settings.connect(`changed::${toggleKey}`, () => {
        maximizeAtClipboardReset = windowBindings.get_strv('maximize').join();
    });
    resetShortcuts.children[0].emit('activated');
    assert(openDialog.heading === 'Reset all shortcuts?' && openDialog.default_response === 'cancel', 'reset asks for confirmation');
    openDialog.emit('response::reset');
    settings.disconnect(clipboardChanged);
    openDialog.close();
    assert(maximizeAtClipboardReset === '<Super>Up', 'reset frees Super+V from Maximize before resetting the clipboard');
    assert(media.get_string('magnifier') === 'disabled' && shellBindings.get_strv('switch-to-application-9').join() === 'disabled' &&
        customSettings.get_string('binding') === 'F5', 'reset restores editable keys and preserves read-only and custom shortcuts');
    customSettings.set_string('name', 'My command');
    customRow.emit('activated');
    toolbar = openDialog.children[0];
    [name, command, shortcut] = toolbar.content.children[0].children;
    confirm = toolbar.children.at(-1).children.at(-1);
    assert(openDialog.title === 'Edit custom shortcut' && confirm.label === 'Save', 'custom rows open in edit mode');
    customSettings.set_string('name', 'External name');
    customSettings.set_string('binding', 'F6');
    name.text = 'Draft name';
    name.text = 'My command';
    command.text = ' edited-command ';
    name.emit('changed');
    confirm.emit('clicked');
    assert(!openDialog && customSettings.get_string('name') === 'External name' &&
        customSettings.get_string('command') === 'edited-command' && customSettings.get_string('binding') === 'F6',
        'Save writes only the edited command and preserves concurrent changes to the other fields');

    customRow.emit('activated');
    toolbar = openDialog.children[0];
    [name, command, shortcut] = toolbar.content.children[0].children;
    confirm = toolbar.children.at(-1).children.at(-1);
    name.text = 'Draft name';
    shortcut.emit('activated');
    press('F7');
    windowBindings.set_strv('maximize', ['F7']);
    confirm.emit('clicked');
    const [saveWarning, saveActions] = toolbar.content.children[0].children.at(-1).children;
    assert(saveWarning.visible && saveWarning.children[1].label.includes('“Maximize”') && surface.inhibited &&
        customSettings.get_string('name') === 'External name' && customSettings.get_string('binding') === 'F6' &&
        windowBindings.get_strv('maximize').join() === 'F7', 'Save rechecks the draft binding before writing any field');
    saveActions.children[1].emit('clicked');
    assert(!surface.inhibited && !windowBindings.get_strv('maximize').length &&
        customSettings.get_string('binding') === 'F6', 'Replace at Save clears the owner and keeps the draft open');
    customSettings.set_string('command', 'external-command');
    confirm.emit('clicked');
    assert(!openDialog && customSettings.get_string('name') === 'Draft name' &&
        customSettings.get_string('command') === 'external-command' && customSettings.get_string('binding') === 'F7',
        'Save applies the renamed shortcut and preserves the latest value of the unedited field');
    windowBindings.reset('maximize');
    customSettings.set_string('name', '');
    customRow.emit('activated');
    toolbar = openDialog.children[0];
    toolbar.content.children.at(-1).children[0].emit('activated');
    assert(!media.get_strv(CUSTOM_LIST_KEY).length && custom.children[0] === addCustom &&
        !customSettings.get_string('binding') && !customSettings.get_string('command'),
    'remove drops the custom path and resets its keys');
    customSettings.set_string('name', 'Removed');
    assert(customRow.title === 'Custom shortcut', 'a removed custom row stops following changes');
    customSettings.reset('name');
    windowBindings.reset('switch-windows');
    shellBindings.reset('switch-to-application-9');
    assert(rows.find(({row}) => row.title === 'Version').row.subtitle === metadata['version-name'],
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
    const saverEntries = SETTINGS_INDEX.filter(entry => entry.page === 'screen-saver');
    const saverChoices = ['enabled', 'delay', 'lock-screen-delay', 'lock', 'plugged-in-time', 'battery-time',
        'scene', 'photo-folder', 'clock', 'weather', 'song'].map(name => `screen-saver-${name}`);
    assert(saverEntries.filter(entry => entry.key).map(entry => entry.key).join() === saverChoices.join() &&
        saverEntries.every(entry => entry.pageTitle === 'Screen Saver' && (!entry.key || schema.has_key(entry.key))),
    'Screen Saver search includes every choice with its schema key');
    const saverEntry = name => saverEntries.find(entry => entry.id === `screen-saver-${name}`);
    assert(['forever', 'never'].every(word => saverEntry('delay').keywords.includes(word)),
        'Search finds the desktop delay by its Forever choice');
    settings.set_boolean('screen-saver-enabled', false);
    assert(!saverEntry('preview').key && !saverEntry('retry').key &&
        !requirementsMet(saverEntry('preview'), settings) && !requirementsMet(saverEntry('delay'), settings),
    'Preview and the timers wait until the saver is on, and the two actions have no reset key');
    settings.reset('screen-saver-enabled');
    assert(requirementsMet(saverEntry('preview'), settings) && requirementsMet(saverEntry('delay'), settings) &&
        !requirementsMet(saverEntry('photo-folder'), settings),
        'Search offers Preview and timers while enabled and hides the folder for Prism & Ember');
    settings.set_string('screen-saver-scene', 'clothesline');
    settings.set_string('screen-saver-download', 'error');
    assert(requirementsMet(saverEntry('photo-folder'), settings) && !requirementsMet(saverEntry('retry'), settings) &&
        settingsDestination('screen-saver/screen-saver-scene').join() === 'screen-saver,screen-saver-scene' &&
        matchIndex(settingsSearchItems(false, false), 'clothesline', 3).some(result => result.id === saverEntry('scene').id),
    'Photo folder becomes searchable, and scene names find the Picture row');
    settings.set_string('screen-saver-scene', 'sky');
    assert(requirementsMet(saverEntry('retry'), settings), 'Retry is searchable for a picture scene with an error');
    for (const key of ['screen-saver-enabled', 'screen-saver-scene', 'screen-saver-download'])
        settings.reset(key);
    const topBarGroups = widgets[0].children;
    const barGroup = topBarGroups.find(group => group.title === 'Bar');
    const weather = barGroup?.children[0];
    assert(weather instanceof SwitchRow && weather.title === 'Weather in top bar' &&
        weather.boundKey === 'clock-left-weather' && !weather.sensitiveKeys?.length,
    'Weather in top bar is the first row in Bar and has an independent switch');
    const warnings = topBarGroups.find(group => group.title === 'Weather warnings');
    const warningSwitch = warnings.children[0];
    assert(topBarGroups[topBarGroups.indexOf(warnings) + 1].title === 'Time to leave' &&
        warningSwitch instanceof SwitchRow && warningSwitch.title === 'Weather warnings' &&
        warningSwitch.subtitle === 'From the US National Weather Service' && warningSwitch.boundKey === 'glance-weather-alerts' &&
        warnings.description.includes('weather.gov') && warnings.description.includes('keep phone alerts on.'),
    'Weather warnings shows the service and privacy description above Time to leave');
    const systemTray = barGroup.children.at(-1);
    assert(barGroup.children.at(-2).title === 'Media chip' && systemTray instanceof SwitchRow &&
        systemTray.title === 'System tray' && systemTray.boundKey === 'system-tray-enabled',
    'System tray is the last row in Top Bar > Bar after Media chip');
    assert(!topBarGroups.some(group => group.title === 'Sounds') &&
        !topBarGroups.find(group => group.title === 'Files').children.some(row => row.boundKey === 'files-computer-on-launch') &&
        schema.get_key('files-computer-on-launch').get_default_value().deep_unpack() === false &&
        !SETTINGS_INDEX.some(entry => entry.key === 'files-computer-on-launch'),
    'Top Bar drops the Sounds group and Open Files on Computer while keeping its key');
    const soundsPage = widgets.find(page => page.name === 'sounds');
    assert(soundsPage.title === 'Sounds' && soundsPage.icon_name === 'audio-volume-high-symbolic' &&
        soundsPage.children.length === 1 && soundsPage.children[0].title === '' &&
        soundsPage.children[0].children.map(row => row.title).join('|') ===
            'Notification sounds|Alert sounds|Volume change sound|Sound when signing in and out',
    'Sounds is its own page with one untitled group and the four sound switches');
    const soundEntries = SETTINGS_INDEX.filter(entry => entry.page === 'sounds');
    const volumeEntry = soundEntries.at(-2);
    const volumeRow = soundsPage.children[0].children.at(-2);
    assert(soundEntries.map(entry => entry.title).join('|') ===
        soundsPage.children[0].children.map(row => row.title).join('|') &&
        volumeEntry.id === 'volume-change-sound' && volumeEntry.kind === 'switch' &&
        volumeEntry.key === volumeRow.boundKey && volumeEntry.subtitle === volumeRow.subtitle &&
        volumeEntry.keywords.includes('beep'), 'sound search follows the page order and indexes the volume switch');
    const weatherEntry = SETTINGS_INDEX.find(entry => entry.id === 'weather-in-top-bar');
    assert(weatherEntry?.page === 'top-bar' && weatherEntry.kind === 'switch' &&
        weatherEntry.key === weather.boundKey && !weatherEntry.requires,
    'weather is indexed as a standalone Top Bar switch');
    assert(schema.get_key('clock-left-enabled').get_default_value().deep_unpack() === true &&
        !rows.some(({row}) => row.boundKey === 'clock-left-enabled') &&
        !SETTINGS_INDEX.some(entry => entry.key === 'clock-left-enabled'),
    'the clock key defaults to on and has no preferences or search row');
    const appearanceGroups = widgets[1].children;
    assert(appearanceGroups.map(group => group.title).join('|') ===
        'Menus and panels|Theme colors|Dark theme|Desktop layout|App drawer|Desks|Animations|Shapes|Display',
    'Appearance starts with Menus and panels and places App drawer after Desktop layout');
    const [surfaceRow] = appearanceGroups[0].children;
    const [solidTile, glassTile] = surfaceRow.child.children;
    assert(appearanceGroups[0].children.length === 1 && surfaceRow.title === 'Frosted glass' && surfaceRow.name === 'frosted-glass' &&
        solidTile.boundKey === 'frosted-glass-enabled' && solidTile.bindFlags === (Gio.SettingsBindFlags.GET | Gio.SettingsBindFlags.INVERT_BOOLEAN) &&
        glassTile.boundKey === 'frosted-glass-enabled' && glassTile.bindFlags === Gio.SettingsBindFlags.GET &&
        schema.get_key('frosted-glass-enabled').get_default_value().deep_unpack() === false,
    'Solid and Frosted glass tiles follow the same key, and Solid is the default');
    const surfacePreviews = [solidTile, glassTile].map(tile => tile.child.children[0].child);
    for (const [tile, value] of [[glassTile, true], [solidTile, false]]) {
        tile.emit('clicked');
        assert(settings.get_boolean('frosted-glass-enabled') === value, 'a click on a surface tile saves it');
    }
    settings.reset('frosted-glass-enabled');
    const shownPreviews = () => surfacePreviews.map(preview => preview.filename).join();
    const previewPaths = theme => ['solid', 'glass'].map(id =>
        `${temporary.get_path()}/data/previews/settings-${theme}-${id}.jpg`).join();
    assert(shownPreviews() === previewPaths('light'), 'surface tiles start with the light pictures');
    styleManager.dark = true;
    styleManager.emit('notify::dark');
    assert(shownPreviews() === previewPaths('dark'), 'surface tiles switch to the dark pictures');
    styleManager.dark = false;
    styleManager.emit('notify::dark');
    for (const where of ['settings', 'setup']) {
        for (const theme of ['light', 'dark']) {
            for (const id of ['solid', 'glass'])
                assert(root.resolve_relative_path(`data/previews/${where}-${theme}-${id}.jpg`).query_exists(null), `${where} ships its ${theme} ${id} picture`);
        }
    }
    const desktopLayout = appearanceGroups.find(group => group.title === 'Desktop layout');
    const appDrawerGroup = appearanceGroups.find(group => group.title === 'App drawer');
    assert(desktopLayout.children.map(row => row.title).join('|') ===
        'Layout picker|Window suggestions|Picture-in-Picture|Resize placeholder|Round window corners|Show tips while I work' &&
        appDrawerGroup.children.map(row => row.title).join('|') ===
        'Web search engine|Search results|Show recent apps',
    'Desktop layout and App drawer hold the expected rows in order');
    assert(desktopLayout.children[2].boundKey === 'picture-in-picture-enabled' &&
        schema.get_key('picture-in-picture-enabled').get_default_value().deep_unpack() === true,
    'Picture-in-Picture starts on');
    const searchRows = appDrawerGroup.children[1].children;
    assert(searchRows.map(row => row.title).join('|') ===
        'Translate in search|Local model for Translate|Translation voices|Calculator in search|' +
        'Time zones in search|Weather in search|Dictionary in search|' +
        'Wikipedia in search|Open windows in search|Commands in search|Desks in search|Keyboard shortcuts in search|' +
        'Web suggestions in search|Clipboard, notes and downloads in search',
    'Search results holds every search switch in drawer order');
    const translateSetup = searchRows[1];
    assert(translateSetup.visible && translateSetup.subtitle === 'Not set up. Translate opens Google Translate until then',
        'Translate offers local setup while the model is unavailable');
    settings.set_boolean('drawer-translate', false);
    assert(!translateSetup.visible, 'Turning off Translate hides its setup row');
    settings.reset('drawer-translate');
    settings.set_boolean('local-model-ready', true);
    assert(!translateSetup.visible, 'A ready loopback model hides Translate setup');
    settings.set_string('local-model-server', 'https://models.example');
    assert(translateSetup.visible && translateSetup.subtitle === 'Translate only uses a model on this computer',
        'A remote model shows the loopback requirement');
    settings.reset('local-model-ready');
    settings.reset('local-model-server');
    const themeColors = appearanceGroups.find(group => group.title === 'Theme colors');
    assert(themeColors.description === 'Theme the shell and apps with colors from the wallpaper or a color you choose' &&
        themeColors.header_suffix.boundKey === 'dynamic-color-enabled' &&
        themeColors.children.map(row => row.title).join() === 'Colors from,Select a color,Style,Shell,Apps,Contrast,Bold text,Color apps',
    'Theme colors shows the required rows and keeps the header switch');
    assert(schema.get_key('app-window-shape').get_default_value().deep_unpack() === true &&
        !rows.some(({row}) => row.boundKey === 'app-window-shape') &&
        !SETTINGS_INDEX.some(entry => entry.key === 'app-window-shape'), 'window shape keeps its default and has no search row');
    {
        const group = pages._createColorGroup(settings);
        const [source, color] = group.children;
        const [swatch, scale] = color.children;
        const sourceKey = 'dynamic-color-source';
        const hueKey = 'dynamic-color-custom-hue';
        assert(!color.visible && color.name === 'custom-color' && scale.get_value() === 269 &&
            swatch.content_width === 24 && swatch.content_height === 24 && scale.width_request === 240 &&
            scale.adjustment.lower === 0 && scale.adjustment.upper === 359 && scale.adjustment.step_increment === 1,
        'the hue row starts hidden with the specified default, sizes and scale range');
        settings.set_string(sourceKey, 'custom');
        assert(color.visible, 'the hue row appears when the source changes to Custom color');
        scale.set_value(0);
        const firstTimer = [...hueTimers.keys()][0];
        scale.set_value(140);
        assert(hueTimers.size === 1 && !hueTimers.has(firstTimer) && settings.get_int(hueKey) === 269 && swatch.redraw,
            'dragging repaints immediately and restarts a single 250 ms timer');
        let rgb;
        swatch.draw(swatch, {setSourceRGB(...channels) { rgb = channels; }, arc() {}, fill() {}}, 24, 24);
        const argb = Hct.from(140, 48, 50).toInt();
        assert(rgb.map(channel => Math.round(channel * 255)).join() === [16, 8, 0].map(shift => (argb >> shift) & 0xff).join(),
            'the swatch paints the current drag hue at tone 50');
        const [[id, callback]] = hueTimers;
        hueTimers.delete(id);
        assert(callback() === GLib.SOURCE_REMOVE && settings.get_int(hueKey) === 140 && !hueTimers.size,
            'the debounce saves the last hue once');
        scale.set_value(359);
        settings.set_int(hueKey, 50);
        assert(scale.get_value() === 50 && !hueTimers.size, 'an external hue change cancels the pending write and updates the scale');
        scale.set_value(90);
        color.emit('unrealize');
        assert(settings.get_int(hueKey) === 90 && !hueTimers.size, 'closing the realized row flushes its pending hue');
        scale.set_value(100);
        pages._uninstalling = true;
        color.emit('unrealize');
        scale.set_value(110);
        assert(settings.get_int(hueKey) === 90 && !hueTimers.size, 'uninstall suppresses pending and new writes');
        pages._uninstalling = false;
        scale.set_value(359);
        color.emit('destroy');
        assert(settings.get_int(hueKey) === 359 && !hueTimers.size, 'destroy flushes the last hue and removes the timer');
        settings.reset(hueKey);
        settings.reset(sourceKey);
        assert(scale.get_value() === 359 && color.visible, 'destroy disconnects both external watches');
        source.emit('destroy');
        group.emit('destroy');
    }
    const pixelShift = appearanceGroups.at(-1).children[0];
    assert(appearanceGroups.at(-2).title === 'Shapes' && appearanceGroups.at(-1).title === 'Display' &&
        pixelShift instanceof SwitchRow && pixelShift.title === 'Pixel shift' && pixelShift.active &&
        pixelShift.boundKey === 'burn-in-shift-enabled' && !pixelShift.sensitiveKeys?.length,
    'Pixel shift is a standalone Display switch enabled by default');
    const tips = desktopLayout.children.find(row => row.title === 'Show tips while I work');
    assert(tips instanceof SwitchRow && tips.active === true && tips.boundKey === 'tips-nudges' &&
        tips.subtitle === 'Short hints when a shortcut could help' && !tips.sensitiveKeys?.length,
    'Tips is a standalone Desktop layout switch enabled by default');
    const homePage = widgets.find(page => page.name === 'home-screen');
    assert(homePage.children.map(group => group.title).join() === 'Desktop,Icons,Windows,Taskbar' &&
        schema.get_key('desktop-menu-enabled').get_default_value().deep_unpack() === true &&
        !SETTINGS_INDEX.some(entry => entry.key === 'desktop-menu-enabled'),
    'Home screen drops the Context menu group while keeping desktop-menu-enabled');
    const glintPage = widgets.find(page => page.name === 'glint');
    const glintGroup = glintPage.children[1];
    assert(glintGroup.title === '' && !glintGroup.children.some(row => row instanceof ExpanderRow) &&
        glintGroup.children[0] instanceof SwitchRow &&
        glintGroup.children[1] instanceof SwitchRow && glintGroup.children[1].boundKey === 'magic-pointer-show-icon' &&
        glintGroup.children.filter(row => row.visible !== false).map(row => row.title).join('|') ===
            'Use Glint|Show in top bar|Wiggle to start|Cursor wiggling sensitivity|Keyboard shortcut|Assistant|Suggest actions|Run Glint setup again|Vision processor',
    'Glint settings are always expanded as top-level rows in order');
    const localModelGroup = glintPage.children[2];
    assert(localModelGroup.title === 'Local model' &&
        localModelGroup.children.map(row => row.name).join('|') ===
            'glint-local-model|glint-local-server|glint-local-status|glint-local-graphics',
    'Glint shows the local model rows in their own group');
    checks.tesseract = false;
    const noOcr = build();
    const noOcrRow = noOcr.widgets.find(page => page.name === 'glint').children[1].children[6];
    assert(noOcrRow.title === 'Suggest actions' && !noOcrRow.sensitive &&
        noOcrRow.subtitle === 'Install Tesseract to use this', 'Suggest actions explains why OCR is unavailable');
    noOcr.pages.destroy();
    delete checks.tesseract;
    checks.magicAvailable = false;
    checks.magicReason = 'Glint unavailable in fixture';
    const unavailableGlint = build();
    const unavailableGroup = unavailableGlint.widgets.find(page => page.name === 'glint').children[1];
    const [unavailableUseGlint, ...unavailableDependents] = unavailableGroup.children;
    assert(unavailableUseGlint instanceof SwitchRow && !unavailableUseGlint.sensitive &&
        !unavailableUseGlint.active && unavailableUseGlint.subtitle === 'Glint unavailable in fixture' &&
        unavailableDependents.find(row => row.title === 'Assistant').sensitive &&
        unavailableDependents.filter(row => row.title !== 'Assistant').every(row => row.visible === false || !row.sensitive),
    'When web engines are unavailable, Assistant can still select a local model');
    unavailableGlint.pages.destroy();
    checks.magicAvailable = true;
    delete checks.magicReason;
    for (const [phrase, id] of [
        ['color style', 'color-style'], ['shell color style', 'shell-color-style'],
        ['apps color style', 'apps-color-style'], ['app color style', 'apps-color-style'],
        ['color contrast', 'color-contrast'], ['OLED', 'pixel-shift'],
        ['material you', 'colors-from'], ['hue', 'custom-color'],
        ['quick share', 'quick-share'], ['nearby share', 'quick-share'],
        ['quickshare', 'quick-share'], ['swoop', 'quick-share'],
        ['keyboard shortcuts', 'keyboard-shortcuts'], ['launch', 'custom-shortcuts'], ['rephrase', 'drop-in'], ['rewrite', 'drop-in'], ['grammar', 'drop-in'],
        ['tips', 'tips-nudges'], ['compact', 'bar-size'], ['dense', 'bar-size'],
        ['title bar', 'window-buttons'], ['close', 'window-buttons'], ['minimize', 'window-buttons'], ['macOS', 'window-buttons'],
        ['genie', 'minimize-effect'], ['lamp', 'minimize-effect'], ['minimize effect', 'minimize-effect'],
        ['blur', 'frosted-glass'], ['transparent', 'frosted-glass'], ['translucent', 'frosted-glass'],
        ['glass', 'frosted-glass'], ['blur my shell', 'frosted-glass'],
        ['german', 'dictation-language'], ['portuguese', 'dictation-language'],
        ['japanese', 'dictation-language'], ['chinese', 'dictation-language'], ['mandarin', 'dictation-language'],
    ]) {
        assert(matchItems(SETTINGS_INDEX, phrase, 3, entry => entry.title, entry => entry.keywords)
            .some(entry => entry.id === id), `whole-query keyword finds its row: ${phrase}`);
    }
    settings.set_string('magic-pointer-assistant', 'gemini');
    const translateMatches = matchIndex(settingsSearchItems(false, false), 'translate', 3)
        .filter(({andromeda}) => requirementsMet(andromeda, settings));
    assert(['drawer-translate', 'glint-local-status'].every(id => translateMatches.some(result => result.id === id)),
        'Searching for translate finds both the switch and model setup with Gemini selected');
    settings.reset('magic-pointer-assistant');
    assert(SETTINGS_INDEX.filter(entry => entry.choices).map(entry => entry.id).sort().join() ===
        ['colors-from', 'color-style', 'shell-color-style', 'apps-color-style', 'color-contrast', 'dark-theme-schedule',
            'resize-placeholder', 'web-search-engine', 'restore-apps', 'taskbar-position', 'bar-size', 'minimize-effect'].sort().join(),
    'only the twelve inline choice rows expose choices');
    const runtimeSubtitles = new Map([
        ['dark-theme', 'Will turn off automatically at sunrise'],
        ['dark-theme-schedule', 'Uses your location in Weather, or your time zone'],
        ['dark-theme-start-time', ''], ['dark-theme-end-time', ''],
        ['wiggle-to-start', 'Off while Shake to find cursor is on'],
        ['desktop-folder', '/fixture/Desktop'], ['version', metadata['version-name'] ?? String(metadata.version)],
        ['gnome-shell-version', '51'], ['extension-id', metadata.uuid],
        ['system-info', 'Copy your device, system and displays for a bug report'],
    ]);
    for (const entry of SETTINGS_INDEX) {
        if (entry === cornerEntry)
            continue; // Corner shortcuts opens the whole tab.
        if (entry.page === 'screen-saver')
            continue; // The GTK page is exercised by settings-app-test.js.
        if (['updates', 'publish-update'].includes(entry.id)) {
            assert(aboutPage.children.some(group => group.title === entry.title &&
                (group.description ?? '') === entry.subtitle), `About section matches the index: ${entry.id}`);
            continue;
        }
        const matches = rows.filter(({page, row}) => page.name === entry.page &&
            (entry.page === 'keyboard' || entry.id === 'glint-local-status' ? row.name === entry.id : row.title === entry.title));
        assert(matches.length === 1, `index entry matches exactly one real row: ${entry.id} (${matches.length})`);
        const {page, row} = matches[0];
        assert(page.title === entry.pageTitle, `page title matches: ${entry.id}`);
        const subtitle = entry.id === 'travel-links' ? row.subtitle.replace(/<a href="[^"]+">|<\/a>/gu, '') : row.subtitle ?? '';
        // The tiles' group describes Frosted glass, so its row has no subtitle of its own.
        if (entry.page !== 'keyboard' && entry.id !== 'frosted-glass')
            assert(subtitle === (runtimeSubtitles.get(entry.id) ?? entry.subtitle), `subtitle matches: ${entry.id}`);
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
        if (['glint-local-model', 'glint-local-server', 'glint-local-status'].includes(entry.id)) {
            settings.set_boolean('magic-pointer-enabled', false);
            for (const {id} of ASSISTANTS) {
                settings.set_string('magic-pointer-assistant', id);
                assert(row.visible !== false && requirementsMet(entry, settings), `${entry.id} is searchable with ${id} and Glint off`);
            }
            settings.reset('magic-pointer-assistant');
            settings.reset('magic-pointer-enabled');
        }
        const addon = ADDONS.find(candidate => candidate.pageName === entry.page);
        if (addon && entry.id !== addon.id)
            required.push(addon.key);
        if (row.get_parent()?.title === 'Time to leave' && entry.id !== 'time-to-leave') {
            const enabled = row.get_parent().children.find(child => child.boundKey === 'glance-travel');
            const needsAddress = row instanceof EntryRow;
            const savedEnabled = settings.get_value('glance-travel');
            const savedStart = settings.get_value('glance-travel-start');
            const setEnabled = active => {
                settings.set_boolean('glance-travel', active);
                enabled.active = active;
                enabled.emit('notify::active');
            };
            for (const active of [false, true]) {
                setEnabled(active);
                for (const start of ['location', 'address']) {
                    settings.set_string('glance-travel-start', start);
                    const visible = active && (!needsAddress || start === 'address');
                    assert(row.visible === visible && requirementsMet(entry, settings) === visible,
                        `travel row visibility matches search: ${entry.id}/${active}/${start}`);
                }
            }
            setEnabled(savedEnabled.get_boolean());
            settings.set_value('glance-travel-start', savedStart);
            required.push('glance-travel');
            if (needsAddress)
                required.push('glance-travel-start=address');
        }
        if (['shell-color-style', 'apps-color-style'].includes(entry.id)) {
            const saved = settings.get_value('dynamic-color-style');
            settings.set_string('dynamic-color-style', 'standard');
            assert(!row.visible, `custom color row is hidden with a shared style: ${entry.id}`);
            settings.set_string('dynamic-color-style', 'custom');
            assert(row.visible, `custom color row appears for Custom: ${entry.id}`);
            required.push('dynamic-color-style=custom');
            settings.set_value('dynamic-color-style', saved);
        }
        if (entry.id === 'custom-color') {
            const saved = settings.get_value('dynamic-color-source');
            settings.set_string('dynamic-color-source', 'wallpaper');
            assert(!row.visible, 'Select a color is hidden while colors come from the wallpaper');
            settings.set_string('dynamic-color-source', 'custom');
            assert(row.visible, 'Select a color appears for Custom color');
            required.push('dynamic-color-source=custom');
            settings.set_value('dynamic-color-source', saved);
        }
        if (['wiggle-to-start', 'wiggle-sensitivity'].includes(entry.id)) {
            const savedShake = settings.get_user_value('cursor-shake-enabled');
            const savedGlint = settings.get_user_value('magic-pointer-enabled');
            settings.set_boolean('magic-pointer-enabled', true);
            settings.set_boolean('cursor-shake-enabled', true);
            assert(!row.sensitive, `${entry.id} is insensitive while shake is on`);
            if (entry.id === 'wiggle-to-start')
                assert(row.subtitle === 'Off while Shake to find cursor is on', 'wiggle explains the disabled switch');
            settings.set_boolean('cursor-shake-enabled', false);
            assert(row.sensitive, `${entry.id} becomes sensitive as soon as shake is off`);
            if (entry.id === 'wiggle-to-start')
                assert(row.subtitle === '', 'wiggle restores its ordinary subtitle');
            settings.set_boolean('magic-pointer-enabled', false);
            assert(!row.sensitive, `${entry.id} is insensitive while Glint is off`);
            settings.set_boolean('magic-pointer-enabled', true);
            assert(row.sensitive, `${entry.id} returns when Glint is back on`);
            if (savedShake)
                settings.set_value('cursor-shake-enabled', savedShake);
            else
                settings.reset('cursor-shake-enabled');
            if (savedGlint)
                settings.set_value('magic-pointer-enabled', savedGlint);
            else
                settings.reset('magic-pointer-enabled');
            required.push('magic-pointer-enabled', '!cursor-shake-enabled');
        }
        for (let parent = row.get_parent(); parent; parent = parent.get_parent()) {
            required.push(...(parent.sensitiveKeys ?? []));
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
    const retiredKeys = ['assistant', 'magic-pointer-follows-assistant'];
    assert(SEARCH_REQUIREMENT_KEYS.has('local-model-server'), 'Search refreshes when the local model server changes');
    assert(['magic-pointer-assistant', ...retiredKeys].every(key => !SEARCH_REQUIREMENT_KEYS.has(key)),
        'Search requirements are independent of assistant choices');
    assert(SETTINGS_INDEX.every(entry => entry.page !== 'assistant' && !retiredKeys.includes(entry.key)) &&
        retiredKeys.every(key => RESET_KEYS.includes(key)) && !RESET_KEYS.includes('assistant-placement'),
    'Search omits the retired page and Reset All clears both migration keys');
    for (const {page, row} of rows) {
        if (page === hotCorners || page === keyboard ||
            ['glint-local-status', 'glint-local-graphics', 'translate-setup'].includes(row.name))
            continue;
        assert(SETTINGS_INDEX.filter(entry => entry.page === page.name && entry.title === row.title).length === 1,
            `real row has exactly one index entry: ${page.name}/${row.title}`);
    }
    const [assistantRow, actionsRow] = glintGroup.children.slice(5, 7);
    const [modelRow, addressRow, statusRow] = localModelGroup.children;
    assert(actionsRow.boundKey === 'glint-actions', 'Suggest actions binds its own switch');
    const selectedItem = {position: 0, item: {string: 'ChatGPT'}};
    assistantRow.factory.emit('setup', selectedItem);
    assistantRow.factory.emit('bind', selectedItem);
    const selectedIcon = selectedItem.child.get_first_child();
    assert(selectedIcon.gicon.get_file().get_basename() === 'chatgpt-symbolic.svg' &&
        selectedIcon.pixel_size === 20 && selectedIcon.get_next_sibling().label === 'ChatGPT',
    'The selected row binds the model item and displays its symbolic icon');
    assert(assistantRow.model.at(-1) === 'Local model' && modelRow.visible && addressRow.visible !== false && statusRow.visible,
        'Local model is last and its group is visible with the default assistant');
    const checksBefore = localChecks.length;
    assistantRow.map();
    await flushLocal();
    assert(settings.get_boolean('local-model-ready') && statusRow.visible && localChecks.length === checksBefore + 1,
        'Opening Glint with a web assistant discovers the local model once');
    assert(loopbackModelReady(settings), 'Automatic local discovery enables Rewrite in Drop-in');
    settings.set_string('magic-pointer-assistant', 'local');
    statusRow.map();
    assert(statusRow.title === 'Connected to Ollama' && modelRow.model[0] === 'Automatic (qwen3-vl:4b)',
        'The local model group shows the discovered automatic model');
    assert(localChecks.length === checksBefore + 1, 'Switching assistants and mapping status keep the single check');
    const addressEntry = addressRow.activatable_widget;
    addressEntry.text = 'ftp://models.example';
    addressEntry.emit('activate');
    assert(settings.get_string('local-model-server') === '' && addressEntry.css_classes.includes('error'),
        'Invalid address text is never saved');
    addressEntry.text = 'https://models.example:4321/v1';
    addressEntry.emit('activate');
    assert(settings.get_string('local-model-server') === 'https://models.example:4321' &&
        statusRow.title === 'Your selections are sent to models.example' &&
        statusRow.subtitle.includes('Desk suggestions and Tidy desks send window titles to models.example'),
        'Remote address is normalized and the status explains where desk window titles go');
    assert(!settings.get_boolean('local-model-ready') && !loopbackModelReady(settings),
        'Changing the server clears local Rewrite readiness');
    settings.set_string('magic-pointer-assistant', 'gemini');
    assert(statusRow.title === 'Looking for a model server…' &&
        statusRow.subtitle === 'Desk suggestions and Tidy desks send window titles to models.example' &&
        localChecks.length === checksBefore + 2, 'Gemini updates the pending status without rechecking');
    assistantRow.unmap();
    assert(localChecks.length === checksBefore + 2 && localChecks.at(-1).is_cancelled(),
        'Leaving Glint cancels the pending address check');
    assistantRow.map();
    assert(localChecks.length === checksBefore + 3, 'Reopening Glint starts one new check');
    await flushLocal();
    assert(settings.get_boolean('local-model-ready') && !loopbackModelReady(settings) &&
        statusRow.title === 'Connected to models.example' &&
        statusRow.subtitle === 'Desk suggestions and Tidy desks send window titles to models.example',
    'A successful remote check keeps Rewrite disabled and updates the Glint status');
    settings.set_string('magic-pointer-assistant', 'local');
    assert(statusRow.title === 'Your selections are sent to models.example' &&
        statusRow.subtitle === 'Connected to Ollama\nDesk suggestions and Tidy desks send window titles to models.example' &&
        localChecks.length === checksBefore + 3, 'Local assistant adds the selection message without rechecking');
    addressEntry.text = 'http://[::1]:11434';
    addressEntry.emit('activate');
    assert(!loopbackModelReady(settings), 'The new loopback address waits for its own readiness check');
    await flushLocal();
    assert(loopbackModelReady(settings), 'A ready loopback address enables Rewrite');
    enoughMemoryForGlint = false;
    addressEntry.text = 'https://models.example';
    addressEntry.emit('activate');
    assert(modelRow.visible && statusRow.visible, 'Saving a remote address lets Glint use a low-memory computer');
    addressEntry.text = '';
    addressEntry.emit('activate');
    assert(!modelRow.visible && !statusRow.visible && addressRow.visible !== false, 'Saving Automatic hides the unsupported Glint rows');
    enoughMemoryForGlint = true;
    assistantRow.unmap();
    settings.reset('local-model-ready');
    settings.reset('local-model-server');
    settings.reset('magic-pointer-assistant');
    statusRow.title = 'No model server found';
    statusRow.subtitle = '';
    print('Glint local preferences: assistant, visibility, discovery, model choice, address validation and privacy PASS');
    {
        localServer = {name: 'Ollama', empty: true};
        modelSupport = true;
        settings.set_string('magic-pointer-assistant', 'local');
        const flush = flushLocal;
        const state = async (name, progress = 0) => {
            modelSetup = name ? {state: name, progress, id: 'qwen3-vl-4b'} : null;
            modelMonitor.emit('changed', {get_basename: () => 'model-setup.json'}, null);
            await flush();
        };
        const bindRows = () => localModelRows(settings, () => true, {path: '/fixture', rowPrefix: 'install-test',
            assistantKey: 'magic-pointer-assistant', modelKey: 'local-model-name', sentTo: host => host});
        let fixture = bindRows();
        let [downloads, , status] = fixture.rows;
        let releaseManifest;
        modelManifestWait = new Promise(resolve => { releaseManifest = resolve; });
        downloads.map();
        await flush();
        assert(status.title === 'Looking for a model server…', 'Wait for the manifest when Ollama has no models');
        releaseManifest();
        modelManifestWait = null;
        await flush();
        assert(downloads.model.join('|') === 'Qwen3-VL 4B (3.3 GB)|Gemma 4 E4B (6.1 GB)' && downloads.selected === 0,
            'A smaller GPU lists both small models and selects Qwen');
        assert(status.title === 'No model on this computer yet' && status.children[0].label === 'Download',
            'An empty Ollama offers Download');
        fixture.cleanup();
        localServer = null;
        graphicsMemory = 20464 * 1024 ** 2;
        fixture = bindRows();
        let driver;
        [downloads, , status, driver] = fixture.rows;
        status.get_root = () => null;
        downloads.map();
        await flush();
        assert(downloads.model.join('|') === 'Qwen3-VL 4B (3.3 GB)|Gemma 4 E4B (6.1 GB)|Gemma 4 26B A4B (15.6 GB)' &&
            downloads.subtitle === 'The smallest download, a good start for most computers',
        'A 20 GB GPU also lists the large download');
        for (const [selected, note] of [[1, 'Better at requests with several steps, but needs more free memory'],
            [2, 'The best answers, but the longest download'], [0, 'The smallest download, a good start for most computers']]) {
            downloads.selected = selected;
            assert(downloads.subtitle === note, `Choosing download ${selected} explains it`);
        }
        let [manage, check] = status.children;
        const assertState = (title, description, button, checkAgain = false) => {
            assert(status.title === title && status.subtitle === description && check.visible === checkAgain &&
                manage.visible === Boolean(button) && (!button || manage.label === button), `Model setup displays ${title}`);
        };
        assertState('No model on this computer yet',
            'Download one to ask questions without the internet. Ollama, LM Studio and llama.cpp work too', 'Download', true);
        assert(manage.css_classes.includes('suggested-action'), 'Download is suggested');
        const installArgv = installModelArgv('qwen3-vl-4b');
        assert(installArgv.includes('--user') && installArgv.indexOf('--wait') < installArgv.indexOf('python3') &&
            installArgv.includes('--wait'), 'The transient setup client waits for the user unit');
        manage.emit('clicked');
        await flush();
        assert(modelCommands.at(-1).join() === 'install,qwen3-vl-4b', 'Download launches the selected model');
        await state('downloading');
        installWait.resolve();
        await flush();
        assertState("Couldn't download the model", 'Check your connection and try again', 'Try again');
        manage.emit('clicked');
        const background = installWait;
        downloads.unmap();
        assert(background.operation.is_cancelled() && modelCommands.at(-1)[0] === 'install',
            'Closing Settings cancels only the wait and leaves the setup unit running');
        background.resolve();
        await flush();
        downloads.map();
        await flush();
        assert(setupChecks === 1, 'Reopening asks once whether the setup unit is active');
        assertState("Couldn't download the model", 'Check your connection and try again', 'Try again');
        manage.emit('clicked');
        await state('downloading', 43);
        assertState('Downloading the model 43%', 'You can close Settings', 'Cancel');
        stopCode = 5;
        manage.emit('clicked');
        await flush();
        assert(modelCommands.at(-1).join() === 'stop,setup', 'Cancel asks systemd to stop the unit');
        assertState('Download stopped', 'It continues where it stopped', 'Download');
        installWait.resolve();
        stopCode = 0;
        for (const [name, title, description, button] of [
            ['checking', 'Getting the model ready…', '', ''],
            ['no-network', 'No internet connection', 'The download continues where it stopped', 'Try again'],
            ['no-space', 'Not enough space on this computer', 'The model needs 3.3 GB', 'Try again'],
            ['cancelled', 'Download stopped', 'It continues where it stopped', 'Download'],
            ['download-failed', "Couldn't download the model", 'Check your connection and try again', 'Try again'],
            ['failed', "Couldn't download the model", 'Check your connection and try again', 'Try again'],
        ]) {
            await state(name);
            assertState(title, description, button);
        }
        for (const name of ['no-network', 'no-space', 'cancelled', 'failed']) {
            modelSetup = {state: name, progress: 40, id: 'qwen3-vl-30b'};
            modelMonitor.emit('changed', {get_basename: () => 'model-setup.json'}, null);
            await flush();
            assertState('No model on this computer yet',
                'Download one to ask questions without the internet. Ollama, LM Studio and llama.cpp work too', 'Download', true);
        }
        localServer = {name: 'Ollama'};
        await state('no-network');
        check.emit('clicked');
        await flush();
        assertState('No internet connection', 'The download continues where it stopped', 'Try again');
        modelSetup = {state: 'cancelled', progress: 40, id: 'qwen3-vl-30b'};
        modelMonitor.emit('changed', {get_basename: () => 'model-setup.json'}, null);
        await flush();
        assertState('Connected to Ollama', '', '', true);
        assert(downloads.model[0].startsWith('Automatic'), 'A retired download leaves the own server in charge');
        fixture.cleanup();
        fixture = bindRows();
        fixture.rows[0].map();
        await flush();
        assert(fixture.rows[2].title === 'Connected to Ollama', 'A retired download found at the start counts as none');
        fixture.cleanup();
        modelSetup = localServer = null;
        fixture = bindRows();
        [downloads, , status, driver] = fixture.rows;
        status.get_root = () => null;
        [manage, check] = status.children;
        downloads.map();
        await flush();
        localServer = {installed: {model: 'qwen3-vl-4b', title: 'Qwen3-VL 4B', gpu: false, engine: 'b13418', size: 3333461920}};
        await state('ready');
        assertState('Connected to this computer', 'Qwen3-VL 4B, 3.3 GB. Loads when you ask and frees its memory afterwards', 'Remove');
        assert(downloads.subtitle === '', 'A downloaded model needs no recommendation');
        const small = localServer.installed;
        localServer.installed = {...small, model: 'qwen3-vl-30b', title: 'Qwen3-VL 30B-A3B', size: 19640186752};
        check.emit('clicked');
        await flush();
        assertState('Connected to this computer', 'Qwen3-VL 30B-A3B, 19.6 GB. Loads when you ask and frees its memory afterwards', 'Remove');
        manage.emit('clicked');
        assert(openDialog.body === "This deletes 19.6 GB. Andromeda doesn't offer this model anymore, so you can't download it here again",
            'Removing a retired model says that it is gone for good');
        openDialog.emit('response', 'cancel');
        localServer.installed = small;
        check.emit('clicked');
        await flush();
        assert(driver.visible && driver.title === 'Answers are slow without a graphics driver' &&
            driver.subtitle === 'Installs Vulkan support. Asks for your password', 'Missing Vulkan offers the driver row');
        vulkanResult = 126;
        driver.children[0].emit('clicked');
        await flush();
        assert(driver.subtitle === 'Installs Vulkan support. Asks for your password', 'Dismissing authentication preserves the row');
        vulkanResult = 1;
        driver.children[0].emit('clicked');
        await flush();
        assert(driver.subtitle === "Couldn't install it", 'Package failure updates the subtitle');
        vulkanResult = 0;
        driver.children[0].emit('clicked');
        await flush();
        assert(!driver.visible && modelCommands.at(-1).join() === 'stop,server', 'Checking the driver restarts on the next question');
        localServer.installed.starts = false;
        graphicsCard = false;
        check.emit('clicked');
        await flush();
        assertState('Model downloaded', 'Qwen3-VL 4B, 3.3 GB. Loads when you ask and frees its memory afterwards', 'Remove');
        assert(driver.visible && driver.title === "The model can't start yet" && driver.children[0].visible &&
            driver.subtitle === 'Installs missing system libraries. Asks for your password',
        'A downloaded engine that cannot start offers library repair even without a GPU');
        for ([atomic, manager] of [[true, 'dnf'], [false, null]]) {
            check.emit('clicked');
            await flush();
            assert(driver.visible && !driver.children[0].visible && !driver.activatable_widget &&
                driver.subtitle === 'This system is missing a library the model needs',
            'Systems without package installs show the missing library with no button');
        }
        manager = 'dnf';
        graphicsCard = true;
        manage.emit('clicked');
        assert(openDialog.heading === 'Remove the model?' && openDialog.body === 'This deletes 3.3 GB. You can download it again',
            'Remove asks for confirmation with the model size');
        openDialog.emit('response', 'cancel');
        assert(modelCommands.at(-1)[0] !== 'remove', 'Cancel leaves the model installed');
        manage.emit('clicked');
        openDialog.emit('response', 'remove');
        await flush();
        assert(modelCommands.at(-1)[0] === 'remove', 'Confirm removes the managed model');
        fixture.cleanup();
        modelSupport = false;
        localServer = {name: 'Ollama'};
        settings.reset('magic-pointer-assistant');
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
    const fillPreferencesWindow = new Function('PreferencesPages', 'settingsDestination', 'ASSISTANTS', 'Adw', 'Gtk', 'Gio', 'GLib', 'Graphene', 'SETTINGS_INDEX',
        stripImports(read('lib/prefsWindow.js')).replace('export function ', 'function ') + '\nreturn fillLegacyPreferencesWindow;')(
        class {
            get wifiDirectAccess() { return pages.wifiDirectAccess; }
            createPreferencesPages() { return widgets; }
            createAboutSubpage() { return pages.createAboutSubpage(); }
            whenAboutReady(section) { return pages.whenAboutReady(section); }
            openFirmwarePage() { return pages.openFirmwarePage(); }
            closeFirmwarePage() { pages.closeFirmwarePage(); }
            refuseFirmwareClose() { return pages.refuseFirmwareClose(); }
            loadAddonGroups(name) { return pages.loadAddonGroups(name); }
            addonHeaderRow(name) { return pages.addonHeaderRow(name); }
            popAgentAccessPage() { pages.popAgentAccessPage(); }
            removingAddonPage() { return pages.removingAddonPage(); }
            closeAboutSubpage() { pages.closeAboutSubpage(); }
            destroy() { this.closeAboutSubpage(); }
        }, settingsDestination, ASSISTANTS, Adw, gtk, Gio, prefsGLib, Graphene, SETTINGS_INDEX);
    const preferences = {fillPreferencesWindow(window) { fillPreferencesWindow(this, window); },
        getSettings: () => settings};
    const viewports = new Map();
    const outerViewport = new Viewport();
    const createWindow = (mapped = false) => new Node({_mapped: mapped,
        navigation: new Node({get_previous_page: () => null}), pushes: 0,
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
    settings.set_string('magic-pointer-assistant', 'gemini');
    translateSetup.activatable_widget.emit('clicked');
    assert(window.selectedPage === 'glint' && statusRow.visible, 'The local model link opens a visible status row');
    statusRow.map();
    allocate(statusRow);
    assert(statusRow.focused, 'The link focuses the local model status row');
    statusRow.unmap();
    settings.reset('magic-pointer-assistant');
    const bootRow = rows.find(({row}) => row.title === 'Boot animation').row;
    bootRow.contentY = 1200;
    settings.set_string('prefs-initial-page', 'lock-login/boot-animation');
    assert(window.selectedPage === 'lock-login' && bootRow.get_parent().title === 'Startup' && !bootRow.focused,
        'A Lock & Login request selects the page and waits for the Boot animation row');
    bootRow.map();
    allocate(bootRow);
    assert(bootRow.focused && viewports.get('lock-login').vadjustment.value === 1024,
        'A Lock & Login request centers and focuses the Boot animation row');
    const clipboardExpander = rows.find(({row}) => row.title === 'Clipboard history').row;
    const clipboardIcon = rows.find(({row}) => row.title === 'Show in top bar').row;
    clipboardIcon.contentY = 950;
    clipboardExpander.enable_expansion = true;
    settings.set_string('prefs-initial-page', 'top-bar/clipboard-show-icon');
    assert(window.selectedPage === 'top-bar' && clipboardExpander.expanded, 'already open prefs expands the parent');
    assert([...clipboardIcon.signals.values()].filter(({name}) => name === 'map').length === 1 && !clipboardIcon.focused,
        'already open prefs also waits for mapping');
    const revealer = new Revealer({reveal_child: true, child_revealed: false});
    revealer.parent = clipboardIcon.parent;
    clipboardIcon.parent = revealer;
    clipboardIcon.map();
    allocate(clipboardIcon);
    assert(!clipboardIcon.focused, 'a nested row waits while its fold-out opens');
    revealer.child_revealed = true;
    clipboardIcon.tick();
    assert(!clipboardIcon.focused, 'the finished fold-out gets one layout before the scroll');
    clipboardIcon.tick();
    clipboardIcon.parent = revealer.parent;
    assert(clipboardIcon.focused && viewports.get('top-bar').vadjustment.value === 774 &&
        clipboardIcon.pointTarget === viewports.get('top-bar').get_child(), 'expanded child row is centered and focused');
    for (const row of [drawerRow, addCustom]) {
        settings.set_string('prefs-initial-page', `keyboard/${row.name}`);
        row.map();
        allocate(row);
        assert(window.selectedPage === 'keyboard' && row.focused, `drawer search focuses the named ${row.name} row`);
    }
    corners.focused = false;
    settings.set_string('prefs-initial-page', 'appearance/rounded-screen-corners');
    assert(corners.signals.size === 0 && corners.ticks.size === 1 && !corners.focused,
        'an already mapped row still waits for a frame');
    clipboardExpander.expanded = false;
    clipboardExpander.enable_expansion = false;
    clipboardIcon.focused = false;
    settings.set_string('prefs-initial-page', 'top-bar/clipboard-show-icon');
    corners.tick();
    assert(!clipboardExpander.expanded && corners.ticks.size === 0 && !corners.focused,
        'a second request removes the earlier tick and leaves disabled expanders closed');
    settings.set_string('prefs-initial-page', 'appearance/not-a-row');
    clipboardIcon.tick();
    assert(window.selectedPage === 'appearance' && clipboardIcon.ticks.size === 0 && !clipboardIcon.focused,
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
    settings.set_string('prefs-initial-page', 'about/firmware-updates');
    assert(pages._aboutFirmware.opens === 1 && aboutWindow.subpage === firstAbout &&
        await pages.whenAboutReady('firmware'), 'a live firmware deep link opens the nested page from the same About');
    settings.set_string('prefs-initial-page', 'about/version');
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
    settings.set_string('prefs-initial-page', 'about/uninstall-andromeda');
    const uninstallRow = collect([firstAbout]).find(({row}) => row.title === 'Uninstall Andromeda').row;
    assert(aboutWindow.pushes === 1 && uninstallRow.get_parent().title === 'Reset and uninstall' && !uninstallRow.focused,
        'The Uninstall notification request reuses About and waits for the Uninstall row');
    uninstallRow.map();
    allocate(uninstallRow);
    assert(uninstallRow.focused, 'The Uninstall notification request focuses the Uninstall row in About');
    const firstUpdates = pages._aboutUpdates;
    const uninstallButton = uninstallRow.activatable_widget;
    uninstallButton.get_root = () => aboutWindow;
    const confirmUninstall = async () => {
        await uninstallButton.emit('clicked');
        const confirmation = openDialog;
        assert(confirmation.heading === 'Uninstall Andromeda?', 'The Uninstall button asks for confirmation');
        await confirmation.emit('response', 'uninstall');
    };
    for (const [field, activity] of [['pending', 'install'], ['checking', Promise.resolve(true)]]) {
        firstUpdates[field] = activity;
        await confirmUninstall();
        assert(!uninstallCalls && !firstUpdates.suspended && openDialog.heading === 'Wait for the update to finish',
            `Uninstall asks the user to wait while ${field} is set`);
        firstUpdates[field] = null;
    }
    await confirmUninstall();
    assert(uninstallCalls === 1 && !firstUpdates.suspended, 'Canceling uninstall resumes About updates');
    print('PASS: uninstall waits for pending update actions and checks, pauses About updates and resumes on cancel');

    settings.set_string('prefs-initial-page', 'about/update-auto-check');
    const autoCheckRow = collect([firstAbout]).find(({row}) => row.title === 'Check for updates automatically').row;
    autoCheckRow.map();
    assert(!autoCheckRow.ticks.size, 'update row links wait for the receive gate');
    finishUpdates();
    await Promise.resolve();
    allocate(autoCheckRow);
    assert(autoCheckRow.focused, 'update row deep links focus the mounted row after the gate');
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
    print('PASS: eleven tabs and About main menu, fresh subpages, Version, Lock & Login and Hot corners deep links and cleanup');

    const featureWindow = createWindow();
    preferences.fillPreferencesWindow(featureWindow);
    settings.set_string('prefs-initial-page', 'add-ons/agents-sound');
    agentsHeader.map();
    allocate(agentsHeader);
    assert(featureWindow.selectedPage === 'agents' && !featureWindow.subpage && agentsHeader.focused,
        'an old link to a switch focuses the Agents header when Agents is off');
    settings.set_boolean('addon-agents', true);
    settings.set_string('prefs-initial-page', 'add-ons/agents-sound');
    await pages.loadAddonGroups('agents');
    const soundRow = collect([agentsPage]).find(({row}) => row.name === 'agents-sound').row;
    soundRow.map();
    allocate(soundRow);
    assert(featureWindow.selectedPage === 'agents' && !featureWindow.subpage && soundRow.focused,
        'an old link focuses the Agents sound switch in place');
    featureWindow.emit('close-request');
    settings.reset('addon-agents');
    print('PASS: Agents page, activation, removal, retained groups and deep links');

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
    settings.set_boolean('addon-agents', true);
    await pages.loadAddonGroups('agents');
    pages.destroy();
    assert(agentsPage.children.length === 2 && !styleManager.signals.size,
        'destroy releases the retained feature groups and their signals');
} finally {
    remove(temporary);
}

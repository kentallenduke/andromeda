// No display, Shell or D-Bus: node tools/shell-style-test.js
/* global require, __dirname */
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const plain = source => source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '');

const stNamespace = new Function('St', read('lib/st.js').replace(/^import .*;$/gm, '').replace('export default', 'return'));
const currentSt = {ReducedMotion: {REDUCE: 1}};
assert.equal(stNamespace(currentSt), currentSt);

class Signals {
    constructor(allowed) { this.allowed = allowed; this.signals = []; }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2) {
            assert(this.allowed.includes(args[i]), `valid signal: ${args[i]}`);
            this.signals.push({name: args[i], callback: args[i + 1], owner});
        }
    }
    disconnectObject(owner) { this.signals = this.signals.filter(signal => signal.owner !== owner); }
    emit(name) {
        for (const signal of [...this.signals].filter(signal => signal.name === name))
            signal.callback(this);
    }
}
const settings = Object.assign(new Signals(['notify::color-scheme', 'notify::high-contrast']),
    {color_scheme: 0, high_contrast: false});
const session = Object.assign(new Signals(['updated']),
    {colorScheme: 'prefer-dark', currentMode: 'user', isGreeter: false});
const St = {Settings: {get: () => settings}, SystemColorScheme: {DEFAULT: 0, PREFER_DARK: 1, PREFER_LIGHT: 2}};
const Main = {sessionMode: session, getStyleVariant: () => {
    switch (session.colorScheme) {
    case 'force-dark': return 'dark';
    case 'force-light': return 'light';
    case 'prefer-dark': return settings.color_scheme === St.SystemColorScheme.PREFER_LIGHT ? 'light' : 'dark';
    case 'prefer-light': return settings.color_scheme === St.SystemColorScheme.PREFER_DARK ? 'dark' : 'light';
    default: return '';
    }
}};
settings.notify = name => settings.emit(`notify::${name}`);
const sources = new Map();
let nextId = 0;
const Meta = {LaterType: {BEFORE_REDRAW: 'before-redraw'}};
const laters = {
    add(type, callback) {
        assert.equal(type, Meta.LaterType.BEFORE_REDRAW);
        sources.set(++nextId, callback);
        return nextId;
    },
    remove(id) { assert(sources.delete(id), 'remove an existing later'); }};
const flush = () => {
    for (const [id, callback] of [...sources]) {
        sources.delete(id);
        assert.equal(callback(), false);
    }
};
const errors = [];
const api = new Function('Main', 'St', 'Meta', 'global', 'console', `${plain(read('lib/shellStyle.js'))}
    return {isLightShell, wantsLightClass, usesStaticColors, wantsLightShell, setDynamicShell, setShellVariant, connectShellStyle, disconnectShellStyle};`)(
    Main, St, Meta, {compositor: {get_laters: () => laters}}, {error: error => errors.push(error)});
const {isLightShell, usesStaticColors, setDynamicShell, setShellVariant, connectShellStyle, disconnectShellStyle} = api;
for (const dynamic of [false, true]) {
    setDynamicShell(dynamic);
    for (const highContrast of [false, true]) {
        settings.high_contrast = highContrast;
        for (const colorScheme of ['force-dark', 'prefer-dark']) {
            session.colorScheme = colorScheme;
            for (const scheme of Object.values(St.SystemColorScheme)) {
                settings.color_scheme = scheme;
                const stock = Main.getStyleVariant() === 'light';
                const painted = colorScheme !== 'force-dark' && scheme !== St.SystemColorScheme.PREFER_DARK;
                assert.equal(isLightShell(), dynamic && !highContrast ? painted : stock,
                    JSON.stringify({dynamic, highContrast, colorScheme, scheme}));
                session.isGreeter = true;
                assert.equal(isLightShell(), Main.getStyleVariant() === 'light', 'greeter follows stock even if dynamic was active');
                session.isGreeter = false;
                session.currentMode = 'gdm';
                assert.equal(isLightShell(), Main.getStyleVariant() === 'light', 'gdm follows stock');
                session.currentMode = 'user';
            }
        }
    }
}
flush();
assert.equal(sources.size + settings.signals.length + session.signals.length, 0,
    'dynamic flips finish their notification without listeners');
setDynamicShell(false);
flush();
Object.assign(settings, {color_scheme: St.SystemColorScheme.DEFAULT, high_contrast: false});
session.colorScheme = 'prefer-dark';
const first = {}, second = {};
const calls = [];
const callback = () => calls.push(isLightShell());
connectShellStyle(callback, first);
connectShellStyle(callback, first);
connectShellStyle(() => calls.push('second'), second);
assert.equal(settings.signals.length, 2, 'one subscription per Settings signal');
assert.equal(session.signals.length, 1, 'one session subscription');
assert.equal(sources.size, 0, 'connecting does not schedule a notification');
setDynamicShell(true);
assert.equal(isLightShell(), true, 'dynamic startup is synchronous for default');
settings.emit('notify::color-scheme');
settings.emit('notify::high-contrast');
session.emit('updated');
assert.deepEqual(calls, [], 'callbacks wait for BEFORE_REDRAW');
assert.equal(sources.size, 1, 'one later per burst');
flush();
assert.deepEqual(calls, [true, 'second'], 'each listener runs once per burst');
setDynamicShell(true);
assert.equal(sources.size, 0, 'an unchanged dynamic flag does not notify');
settings.color_scheme = St.SystemColorScheme.PREFER_DARK;
settings.emit('notify::color-scheme');
assert.equal(isLightShell(), false, 'scheme changes are synchronous');
flush();
assert.deepEqual(calls.slice(-2), [false, 'second']);
settings.color_scheme = St.SystemColorScheme.DEFAULT;
settings.high_contrast = true;
settings.emit('notify::high-contrast');
assert.equal(isLightShell(), false, 'high contrast falls back before dynamicColor handles the signal');
flush();
assert.deepEqual(calls.slice(-2), [false, 'second']);
settings.high_contrast = false;
session.colorScheme = 'force-dark';
session.emit('updated');
flush();
assert.deepEqual(calls.slice(-2), [false, 'second']);
session.colorScheme = 'prefer-dark';
session.currentMode = 'unlock-dialog';
session.emit('updated');
assert.equal(isLightShell(), true, 'dynamic state survives locking');
flush();
setDynamicShell(false);
assert.equal(isLightShell(), false, 'disabling restores the stock answer synchronously');
flush();
assert.deepEqual(calls.slice(-2), [false, 'second']);
settings.emit('notify::color-scheme');
disconnectShellStyle(first);
flush();
assert.equal(calls.at(-1), 'second', 'the remaining listener stays connected');
settings.emit('notify::color-scheme');
disconnectShellStyle(second);
assert.equal(sources.size + settings.signals.length + session.signals.length, 0,
    'last disconnect removes the pending later and all upstream connections');
disconnectShellStyle(second);
settings.emit('notify::color-scheme');
setDynamicShell(true);
flush();
assert.equal(sources.size, 0, 'only the external variant notification runs without listeners');

// A callback can tear down another feature during a style notification.
connectShellStyle(() => disconnectShellStyle(second), first);
connectShellStyle(() => assert.fail('never call a disconnected owner'), second);
session.emit('updated');
flush();
disconnectShellStyle(first);
flush();
assert.equal(sources.size + settings.signals.length + session.signals.length, 0);

// Exercise the real uiGroup class lifecycle with the shared helper.
class Widget extends Signals {
    constructor() { super(['child-added', 'child-removed', 'destroy']); this.classes = new Set(); this.styleChanges = 0; }
    connect(name, callback) { this.connectObject(name, callback, this); }
    has_style_class_name(name) { return this.classes.has(name); }
    add_style_class_name(name) { this.styleChanges++; this.classes.add(name); }
    remove_style_class_name(name) { this.styleChanges++; this.classes.delete(name); }
    get style_class() { return [...this.classes].join(' '); }
    set style_class(names) { this.styleChanges++; this.set_style_class_name(names); }
    set_style_class_name(names) { this.classes = new Set(names.split(' ')); }
    get_children() { return []; }
}
St.Widget = Widget;
const group = new Widget();
Main.layoutManager = {uiGroup: group};
Main.panel = {statusArea: {}};
const PopupMenu = {PopupMenu: class { open() {} }, PopupSubMenu: class { open() {} }};
const open = PopupMenu.PopupMenu.prototype.open;
const panelClasses = new Function(`${plain(read('lib/menuOwner.js'))}\nreturn PANEL_CLASSES;`)();
const glass = new Function(`${plain(read('lib/glassRegistration.js'))}\nreturn {registerGlassProvider, unregisterGlassProvider};`)();
const UnifiedMenus = new Function('Main', 'St', 'PopupMenu', 'MenuOwner', 'isForeignMenu', 'PANEL_CLASSES',
    ...Object.keys(api), ...Object.keys(glass), `${plain(read('lib/unifiedMenus.js'))}\nreturn UnifiedMenus;`)(
    Main, St, PopupMenu, class { enable() {} disable() {} }, () => false, panelClasses, ...Object.values(api), ...Object.values(glass));
setDynamicShell(false);
const menus = new UnifiedMenus();
menus.enable();
const expectStatic = variant => assert.deepEqual(
    [...group.classes].filter(name => name.startsWith('andromeda-static-')),
    variant ? [`andromeda-static-${variant}`] : [],
    `uiGroup static variant is ${variant ?? 'unset'}`);
assert(usesStaticColors() && !group.has_style_class_name('andromeda-menus-light'));
expectStatic('dark');
setDynamicShell(true);
flush();
assert(group.has_style_class_name('andromeda-menus-light') && usesStaticColors(),
    'variant preference changes before a palette is installed');
expectStatic('light');
const styleChanges = group.styleChanges;
session.emit('updated');
flush();
assert.equal(group.styleChanges, styleChanges, 'unchanged state makes no class calls');
setShellVariant(true);
flush();
assert(!usesStaticColors() && group.has_style_class_name('andromeda-menus-light'));
expectStatic(null);
const generatedStyleChanges = group.styleChanges;
setShellVariant(false);
flush();
assert(!isLightShell() && group.has_style_class_name('andromeda-menus-light'));
assert.equal(group.styleChanges, generatedStyleChanges, 'switching generated palettes writes no uiGroup classes');
settings.high_contrast = true;
settings.emit('notify::high-contrast');
flush();
assert(usesStaticColors(), 'high contrast opts into the fallback even with a palette installed');
expectStatic('dark');
settings.high_contrast = false;
settings.emit('notify::high-contrast');
flush();
assert(!usesStaticColors());
expectStatic(null);
setShellVariant(null);
flush();
assert(usesStaticColors());
expectStatic('light');
setDynamicShell(false);
flush();
assert(!group.has_style_class_name('andromeda-menus-light'), 'dynamic disable updates uiGroup');
expectStatic('dark');
session.currentMode = 'gdm';
setShellVariant(true);
flush();
expectStatic(null);
assert(!group.has_style_class_name('andromeda-menus-light'), 'generated greeter CSS selects its own variant');
const greeterStyleChanges = group.styleChanges;
setShellVariant(false);
flush();
assert.equal(group.styleChanges, greeterStyleChanges, 'switching greeter palettes never restyles the uiGroup');
setShellVariant(null);
flush();
expectStatic('dark');
session.currentMode = 'unlock-dialog';
setDynamicShell(true);
menus.disable();
flush();
assert.equal(PopupMenu.PopupMenu.prototype.open, open);
assert(!group.has_style_class_name('andromeda-menus-light'), 'disable restores the original class');
expectStatic(null);
assert.equal(sources.size + settings.signals.length + session.signals.length, 0);

// Already-open surfaces must follow the dynamic flip as well as their open path.
const method = (file, name, extra = {}) => {
    const body = read(file).match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0];
    return new Function(...Object.keys(api), 'St', ...Object.keys(extra), `return ({${body}}).${name};`)(
        ...Object.values(api), St, ...Object.values(extra));
};
const appMenu = new Widget(), phoneMenu = new Widget(), overflowMenu = new Widget(), overflowAppMenu = new Widget();
const allButtons = read('features/taskbar.js').match(/^    \*_allButtons\([\s\S]*?^    }/m)[0];
const bar = Object.assign(new Widget(), {_phoneMenu: {actor: phoneMenu}, _overflowMenu: {actor: overflowMenu},
    buttons: new Map([['app', {_menu: {actor: appMenu}}]]),
    _allButtons: new Function(`return {${allButtons}};`)()._allButtons, _windowButtons: new Map(),
    _overflowButtons: new Map([['app', {_menu: {actor: overflowAppMenu}}]])});
const taskbar = {_bars: [bar], _tooltip: new Widget(), _previews: new Widget()};
const drawer = {_panel: new Widget(), _scrim: new Widget(), _menuButton: {_menu: {actor: new Widget()}},
    _folderView: {panel: new Widget()}, _styleWarmup: {queue() {}}};
const sprite = new Widget();
drawer._createFolderIcon = () => sprite;
assert.equal(method('features/appDrawer.js', 'getDragActor').call({folderId: 'folder', _drawer: drawer}), sprite);
const desktop = {_layer: new Widget(), _pinnedLayer: new Widget(), _folder: {panel: new Widget()}};
const calendar = {_panel: new Widget(), _styleWarmup: {queue() {}}};
const plate = new Widget();
const switchShadows = new Set();
const switchTheme = new Signals(['notify::scale-factor']);
const switchWm = {_startSwitcher() {}, setCustomKeybindingHandler() {}};
const switchBindings = {...api, St: {...St, Widget, ThemeContext: {get_for_stage: () => switchTheme}},
    Main: {...Main, wm: switchWm, layoutManager: new Signals(['monitors-changed', 'system-modal-opened'])},
    global: {stage: {}, display: new Signals(['workareas-changed']), workspace_manager: new Signals(['active-workspace-changed'])},
    GObject: {registerClass: klass => klass}, Shell: {ActionMode: {NORMAL: 1}}, cubicBezier: () => value => value,
    ShadowPreparation: class {
        constructor(blur, radius) { this.key = [blur, radius]; switchShadows.add(this); }
        destroy() { assert(switchShadows.delete(this), 'Quick Switch releases its preparation once'); }
    },
    removeSoftShadow() {},
    addSoftShadow(actor, {radius, layers}) {
        actor.shadowAlpha = layers[0].alpha;
        assert.deepEqual([...switchShadows].map(shadow => shadow.key), [[layers[0].blur, radius]]);
    }};
const QuickSwitchFeature = new Function(...Object.keys(switchBindings),
    `${plain(read('features/quickSwitch.js'))}\nreturn QuickSwitchFeature;`)(...Object.values(switchBindings));
const quickSwitch = new QuickSwitchFeature(null, new Signals(['changed::taskbar-always-show', 'changed::taskbar-position']));
assert.equal(switchShadows.size, 0);
quickSwitch.enable();
assert.deepEqual([...switchShadows].map(shadow => shadow.key), [[40, 28]], 'Quick Switch prepares its popup on enable');
Object.assign(quickSwitch, {_row: new Widget(), _panel: new Widget()});
const setup = {actor: new Widget()};
const views = [
    [taskbar, method('features/taskbar.js', '_syncStyle')],
    [drawer, method('features/appDrawer.js', '_syncStyle')],
    [desktop, method('features/desktop.js', '_syncStyle')],
    [calendar, method('features/calendar.js', '_syncStyle')],
    [plate, method('lib/iconPlate.js', '_syncGlyphScheme')],
    [setup, method('features/magicPointerSetup.js', '_syncStyle', {PREFIX: 'setup'})],
];
for (const [owner, sync] of views)
    connectShellStyle(() => sync.call(owner), owner);
const paletteLight = method('features/dynamicColor.js', '_isLight');
assert.equal(paletteLight.call({_greeter: true, _shellTheme: {light: true}}), true,
    'the greeter keeps its exported palette');
for (const [variant, scheme, light, lightClass] of [
    [null, St.SystemColorScheme.DEFAULT, false, false],
    [null, St.SystemColorScheme.PREFER_LIGHT, true, true],
    [true, St.SystemColorScheme.PREFER_LIGHT, true, true],
    [false, St.SystemColorScheme.PREFER_DARK, false, true],
    [null, St.SystemColorScheme.PREFER_DARK, false, false],
]) {
    settings.color_scheme = scheme;
    settings.emit('notify::color-scheme');
    setShellVariant(variant);
    flush();
    assert.equal(paletteLight.call({_greeter: false}), light, 'dynamicColor uses the requested variant');
    for (const view of [bar, taskbar._tooltip, taskbar._previews, appMenu, phoneMenu, overflowMenu,
        overflowAppMenu, drawer._menuButton._menu.actor])
        assert.equal(view.has_style_class_name('andromeda-taskbar-light'), lightClass);
    for (const view of [drawer._panel, drawer._scrim, sprite])
        assert.equal(view.has_style_class_name('andromeda-drawer-light'), lightClass);
    for (const view of [desktop._layer, desktop._pinnedLayer, desktop._folder.panel, drawer._folderView.panel])
        assert.equal(view.has_style_class_name('andromeda-desktop-light'), lightClass);
    assert.equal(calendar._panel.has_style_class_name('chromeos-calendar-light'), lightClass);
    assert.equal(plate.has_style_class_name('andromeda-themed-icons-light'), lightClass);
    assert.equal(quickSwitch._panel.has_style_class_name('andromeda-quick-switch-light'), lightClass);
    assert.equal(quickSwitch._panel.shadowAlpha, light ? 0.1 : 0.2, 'Quick Switch shadow follows the painted scheme');
    assert.equal(setup.actor.has_style_class_name('setup-dark'), !light);
}
settings.high_contrast = true;
settings.emit('notify::high-contrast');
flush();
assert(calendar._panel.has_style_class_name('chromeos-calendar-high-contrast'));
assert(!calendar._panel.has_style_class_name('chromeos-calendar-light'));
sprite.emit('destroy');
session.emit('updated');
for (const [owner] of views)
    disconnectShellStyle(owner);
quickSwitch.disable();
assert.equal(switchShadows.size, 0, 'Quick Switch disable releases the prepared shadow');
flush();
assert.equal(sources.size + settings.signals.length + session.signals.length, 0);

// Recursive grep in-process so the check also runs where child processes are restricted.
const files = directory => fs.readdirSync(path.join(root, directory), {withFileTypes: true})
    .flatMap(entry => entry.isDirectory() ? files(`${directory}/${entry.name}`) : [`${directory}/${entry.name}`]);
const matches = [...files('features'), ...files('lib'), 'extension.js']
    .filter(name => name.endsWith('.js') && /getStyleVariant/.test(read(name)));
assert.deepEqual(matches, ['lib/shellStyle.js']);
assert.deepEqual(errors, [], 'every style callback completes without an exception');

// Theme switches and tray rebuilds must reuse shader source identity. Cogl's
// program cache keys snippets by identity, even when their GLSL is identical.
for (const [file, start, end, names] of [
    ['features/notifications.js', 'const NotificationImageEffect =', '// Measure the stock ScaleLayout',
        ['NotificationImageEffect', 'NotificationCircleEffect']],
    ['lib/labelMarquee.js', 'const LabelFadeEffect =', 'export const LabelMarquee', ['LabelFadeEffect']],
]) {
    const text = read(file);
    const begin = text.includes(start) ? text.indexOf(start) : text.indexOf(`const ${names[0]} =`);
    const chunk = text.slice(begin, text.indexOf(end, begin));
    const helper = read('lib/shaderEffect.js').replace(/^import .*;\n|^export /gm, '');
    const effects = new Function('Clutter', 'Cogl', 'GObject', `${helper}\n${chunk}\nreturn [${names.join(',')}];`)(
        {ShaderEffect: class {}}, {SnippetHook: {FRAGMENT: 1}, Snippet: {new: () => ({set_replace() {}})}},
        {registerClass: klass => klass});
    const snippets = effects.map(Effect => new Effect().vfunc_get_static_snippet());
    for (let i = 0; i < 100; i++) {
        effects.forEach((Effect, index) => assert.equal(new Effect().vfunc_get_static_snippet(), snippets[index],
            `${names[index]} shares its snippet across rebuilds`));
    }
    assert.equal(new Set(snippets).size, names.length, 'different masks keep their own shader');
}
console.log('Shell style: truth table, synchronous queries, coalesced signals, lock/greeter, teardown and callers PASS');

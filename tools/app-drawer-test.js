// No display, Shell or D-Bus: node tools/app-drawer-test.js
/* global require, __dirname, process */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const {DrawerRowPool} = require('../lib/drawerRowPool.js');
const {isUserSession} = require('../lib/sessionMode.js');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
Math.clamp ??= (value, min, max) => Math.max(min, Math.min(max, value));
const source = read('features/appDrawer.js');
{
    class Effect {
        constructor() { this._init(); }
        _init({enabled = true} = {}) { this.enabled = enabled; }
        set_uniform_float(name, _count, values) { assert.equal(name, 'surfaceAlpha'); [this.alpha] = values; }
        vfunc_paint(node, context, flags) { this.paint = {node, context, flags}; }
        get_target_size() { return this.targetSize; }
    }
    const Clutter = {Effect, ShaderEffect: Effect, Constraint: class {}, EffectPaintFlags: {ACTOR_DIRTY: 1}};
    const GObject = {registerClass: klass => klass};
    const strip = file => read(file).replace(/^import .*;\n|^export /gm, '');
    const DrawerSurface = new Function('Clutter', 'GObject', `${strip('lib/shaderEffect.js')}
${strip('lib/drawerSurface.js')}\nreturn DrawerSurface;`)(Clutter, GObject);
    for (const name of ['paint', 'pre_paint', 'post_paint', 'paint_node', 'paint_target'])
        assert(!Object.hasOwn(DrawerSurface.prototype, `vfunc_${name}`));
    const DrawerMotionTrace = new Function('Clutter', 'GObject', 'MotionTrace', 'DrawerSurface',
        `${strip('lib/drawerMotionTrace.js')}\nreturn DrawerMotionTrace;`)(Clutter, GObject,
        class { watch() {} hook() {} start() {} stop() {} }, DrawerSurface);
    for (const enabled of [false, true]) {
        const panel = {
            effects: [],
            get_effects() { return [...this.effects]; },
            get_effect(name) { return this.effects.find(effect => effect.name === name); },
            add_effect(effect) { this.effects.push(effect); },
            add_effect_with_name(name, effect) { effect.name = name; this.add_effect(effect); },
            remove_effect(effect) { this.effects.splice(this.effects.indexOf(effect), 1); },
            connect() {}, disconnect() {},
        };
        const original = new DrawerSurface();
        original.enabled = enabled;
        original.setAlpha(enabled ? 0 : 1);
        const prefix = new Effect(), bounds = new Effect(), first = new Effect(), last = new Effect();
        panel.add_effect_with_name('prefix', prefix);
        panel.add_effect_with_name('andromeda-drawer-bounds', bounds);
        panel.add_effect_with_name('andromeda-drawer-surface', original);
        panel.add_effect_with_name('first', first);
        panel.add_effect_with_name('last', last);
        const drawer = {_surface: original, _panel: panel, _extension: {path: ''},
            _grid: {add_constraint() {}, remove_constraint() {}, connect() {}, disconnect() {}},
            _actor: {visible: enabled}, isAnimating: enabled};
        const trace = new DrawerMotionTrace(drawer);
        const surface = drawer._surface;
        assert.notEqual(surface.constructor, DrawerSurface);
        const sourceTrace = panel.get_effect('andromeda-drawer-source-trace');
        assert(sourceTrace);
        assert.deepEqual(panel.get_effects(), [prefix, bounds, surface, first, last, sourceTrace]);
        assert.equal(panel.get_effect('andromeda-drawer-surface'), surface);
        assert.equal(panel.get_effect('last'), last);
        assert.equal(surface.enabled, enabled);
        assert.equal(surface.alpha, original.alpha, 'the traced surface preserves invisible warm paints');
        surface.targetSize = [true, 256, 512];
        surface.vfunc_paint('node', 'context', Clutter.EffectPaintFlags.ACTOR_DIRTY);
        assert.deepEqual(surface.paint, {node: 'node', context: 'context', flags: Clutter.EffectPaintFlags.ACTOR_DIRTY});
        assert.deepEqual(surface.stats.fbo, {width: 256, height: 512});
        surface.targetSize = [false, 0, 0];
        surface.vfunc_paint('node', 'context', 0);
        assert.deepEqual([surface.stats.composites, surface.stats.dirtyPaints, surface.stats.fbo], [2, 1, null]);
        surface.setAlpha(0.5);
        surface.enabled = !enabled;
        trace.destroy();
        const restored = drawer._surface;
        assert.equal(restored.constructor, DrawerSurface);
        assert.deepEqual(panel.get_effects(), [prefix, bounds, restored, first, last]);
        assert.equal(panel.get_effect('andromeda-drawer-surface'), restored);
        assert.equal(restored.enabled, !enabled);
        assert.equal(restored.alpha, 0.5);
    }
}
{
    const methods = ['_createAppButton', 'popupMenu'].map(name => source.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]);
    const {popupMenu, _createAppButton} = new Function('TaskbarAppMenu', 'St', 'Main', 'wantsLightClass', 'addGroupedMenuShadow',
        'IconPlate', 'DRAWER_ICON_SIZE', `return {${methods.join(',')}};`)(
        class {
            actor = {add_style_class_name() {}, remove_style_class_name() {}, hide() {}};
            _actionSection = {connectObject() {}};
            constructor(_anchor, _side, options) { this.options = options; }
            connectObject() {}
            setApp(app) { this.app = app; }
            open() {}
        }, {Side: {TOP: 0}}, {uiGroup: {add_child() {}, set_child_above_sibling() {}}},
        () => false, () => {}, class {}, 48);
    const calls = [];
    const drawer = {_enabled: true, isOpen: true, _closeMenu() {}, _menuManager: {addMenu() {}},
        _taskbar: {
            activateApp: app => calls.push(`activate ${app.get_name()}`),
            launchNewWindowFromMenu(app, activate) {
                calls.push(`menu ${app.get_name()}`);
                activate();
            },
        },
        _createCell: app => ({app, _drawer: drawer, _iconPlate: {}, _draggable: {_dndGesture: {}}, cancelDrag() {}}),
        _wireButton: (button, activate) => { button.activate = activate; }};
    const app = {get_name: () => 'fixture', activate: () => calls.push('stock activate')};
    const button = _createAppButton.call(drawer, app, 1);
    button.activate();
    popupMenu.call(button);
    assert.equal(button._menu.options.context, 'drawer');
    const activate = () => calls.push('open new window');
    button._menu.options.launchNewWindow(button._menu.app, activate);
    drawer._taskbar = null;
    button.activate();
    button._menu.options.launchNewWindow(button._menu.app, activate);
    assert.deepEqual(calls, ['activate fixture', 'menu fixture', 'open new window', 'stock activate', 'open new window']);
}
const {gridColumn, adjacentSlot} = new Function(`${read('lib/gridSlots.js').replace(/^export /gm, '')}
return {gridColumn, adjacentSlot};`)();
{
    let textScale = 1, reads = 0, metrics = 0, ascent = 10;
    const watch = () => ({
        connectObject(signal, callback) { this[signal] = () => callback(this); },
    });
    const settings = {...watch(), get_double(key) {
        assert.equal(key, 'text-scaling-factor');
        reads++;
        return textScale;
    }};
    const backend = watch();
    const start = source.indexOf('\n', source.indexOf('        this._a11ySettings = new Gio.Settings')) + 1;
    const end = source.indexOf('        this._themeContext =', start);
    const captions = source.slice(source.indexOf('const DrawerRoot'), source.indexOf('const ResultTextLayout'));
    class Label {
        vfunc_allocate() { this.stockAllocations++; }
        set_allocation() {}
    }
    const Caption = new Function('GObject', 'St', 'Pango', 'Gio', 'global', 'largeTextEnabled', 'wholeLineHeight', `
        ${captions}
        ${source.slice(start, end)}
        return DrawerAppCaption;
    `).call({}, {registerClass: klass => klass}, {Widget: class {}, Label},
        {SCALE: 1024, WrapMode: {WORD_CHAR: 1}}, {Settings: function () { return settings; }},
        {stage: {context: {get_backend: () => backend}}},
        () => settings.get_double('text-scaling-factor') > 1, () => 36);
    const node = {
        get_font: () => 'Caption font',
        adjust_for_width: width => width,
        adjust_preferred_height: (min, natural) => [min, natural],
        get_content_box: () => ({y1: 0, get_width: () => 48, get_height: () => 40}),
    };
    const caption = (theme = node) => Object.assign(new Caption(), {
        stockAllocations: 0,
        get_theme_node: () => theme,
        get_parent: () => null,
        clutter_text: {
            get_pango_context: () => ({get_metrics(font) {
                assert.equal(font, theme.get_font());
                metrics++;
                return {get_ascent: () => ascent * 1024, get_descent: () => 2.5 * 1024};
            }}),
            allocate(box) { this.box = box; },
        },
    });
    const first = caption(), second = caption();
    for (const label of [first, second, first]) {
        assert.deepEqual(label.vfunc_get_preferred_height(48), [26, 26]);
        label.vfunc_allocate({});
    }
    assert.equal(metrics, 1, 'captions sharing a theme node measure the two-line height once');
    assert.equal(reads, 1, 'the caption vfuncs share the enable-time settings read');
    assert.equal(first.stockAllocations, 2);

    textScale = 1.25;
    settings['changed::text-scaling-factor']();
    assert.deepEqual(first.vfunc_get_preferred_height(48), [36, 36], 'an existing caption follows Large Text');
    first.vfunc_allocate({});
    assert.equal(first.clutter_text.box.y2, 36);
    textScale = 1;
    settings['changed::text-scaling-factor']();
    first.vfunc_allocate({});
    assert.equal(first.stockAllocations, 3, 'switching Large Text off restores the stock allocation');
    assert.equal(reads, 3, 'each text-scale change reads the setting once');

    ascent = 14;
    assert.deepEqual(caption({...node}).vfunc_get_preferred_height(48), [34, 34], 'a new theme node is measured');
    backend['font-changed']();
    assert.deepEqual(second.vfunc_get_preferred_height(48), [34, 34], 'font options invalidate an unchanged theme node');
    assert.equal(metrics, 3);
}
{
    const {slotAtPoint} = new Function(`${read('lib/drawerReorder.js').replace(/^export /gm, '')}
return {slotAtPoint};`)();
    const {folderPreview, FOLDER_ICON_SIZE} = new Function(`${read('lib/folderPreview.js').replace(/^export /gm, '')}
return {folderPreview, FOLDER_ICON_SIZE};`)();
    const columns = 3, count = 5;
    const entries = ['a', 'b', 'c', 'd', 'e'];
    for (const rtl of [false, true]) {
        const physicalColumns = entries.map((_id, index) => gridColumn(index, columns, rtl));
        assert.deepEqual(physicalColumns, rtl ? [2, 1, 0, 2, 1] : [0, 1, 2, 0, 1]);
        const cells = physicalColumns.map((column, index) => {
            const row = Math.floor(index / columns);
            return {x1: column * 100, y1: row * 100, x2: (column + 1) * 100, y2: (row + 1) * 100};
        });
        cells.forEach(({x1, y1}, index) => assert.equal(slotAtPoint(cells, x1 + 50, y1 + 50, 0, 0), index));
        assert.equal(slotAtPoint(cells, rtl ? 50 : 250, 150, 0, 0), -1, 'empty last-row slot has no target');
        assert.equal(adjacentSlot(1, count, columns, 1, 0, rtl), rtl ? 0 : 2, 'Right goes to the physical right');
        assert.equal(adjacentSlot(1, count, columns, -1, 0, rtl), rtl ? 2 : 0, 'Left goes to the physical left');
        const forward = rtl ? -1 : 1;
        assert.equal(adjacentSlot(2, count, columns, forward, 0, rtl), -1, 'grouping stops at the row end');
        assert.equal(adjacentSlot(2, count, columns, forward, 0, rtl, true), 3, 'rearrange can wrap to the next row');
        assert.equal(adjacentSlot(1, count, columns, 0, 1, rtl), 4, 'Down preserves the column');
        assert.equal(adjacentSlot(2, count, columns, 0, 1, rtl), 4, 'Down clamps to the short row');
        assert.equal(adjacentSlot(4, count, columns, 0, -1, rtl), 1, 'Up preserves the column');
    }
    for (let count = 1; count <= 4; count++) {
        const mirrored = folderPreview(count, true);
        folderPreview(count).forEach(({x, y, size}, index) => {
            assert(Math.abs(mirrored[index].x - (FOLDER_ICON_SIZE - x - size)) < 1e-9);
            assert.equal(mirrored[index].y, y);
            assert.equal(mirrored[index].size, size);
        });
    }
    console.log('app drawer: mirrored grid columns, drop slots and adjacent navigation PASS');
}
{
    const stage = {x1: 0, y1: 0, x2: 1600, y2: 1000};
    const sheet = {x1: 760, y1: 840, x2: 1030, y2: 990};
    class Widget {
        relayouts = 0;
        has_allocation() { return !this.relayoutPending; }
        queue_relayout() { this.relayouts++; this.relayoutPending = true; }
        get_children() { return [{pick: context => context.log_pick(sheet, sheet)}]; }
        vfunc_pick(context) { context.log_pick(stage, this); }
    }
    const rootSource = source.slice(source.indexOf('const DrawerRoot ='), source.indexOf('const DrawerAppCaption ='));
    const DrawerRoot = new Function('GObject', 'St', `${rootSource}\nreturn DrawerRoot;`)(
        {registerClass: klass => klass}, {Widget});
    const root = new DrawerRoot();
    const newBar = box => ({visible: true, box, signals: new Map(), connectObject(...args) {
        assert.equal(args.pop(), root);
        for (let i = 0; i < args.length; i += 2)
            this.signals.set(args[i], args[i + 1]);
    }, disconnectObject(owner) {
        assert.equal(owner, root);
        this.signals.clear();
    }, pick(context) {
        if (this.visible)
            context.log_pick(this.box, this);
    }});
    const picks = (x, y, box) => x >= box.x1 && x < box.x2 && y >= box.y1 && y < box.y2;
    // The stage picks the bars first (they are stacked below the root); the last record wins.
    const pick = (x, y, bars) => {
        let hit = null;
        const context = {log_pick(box, actor) {
            if (picks(x, y, box))
                hit = actor;
        }};
        for (const bar of bars)
            bar.pick(context);
        root.vfunc_pick(context);
        return hit;
    };
    const bar = newBar({x1: 799, y1: 920, x2: 1600, y2: 970});
    const otherBar = newBar({x1: 0, y1: 950, x2: 700, y2: 1000});
    const topBar = newBar({x1: 0, y1: 0, x2: 1600, y2: 32});
    const all = [topBar, bar, otherBar];
    assert.equal(pick(1200, 945, all), root, 'without a pass-through list the root covers the bars');
    assert.equal(pick(820, 945, all), sheet);
    root.setPassThrough(all);
    assert.equal(root.relayouts, 1, 'changing drawer pick geometry repicks a stationary pointer');
    root.setPassThrough([...all]);
    assert.equal(root.relayouts, 1, 'the same list changes nothing');
    for (const [x, y] of [[799, 920], [820, 945], [1599, 969]])
        assert.equal(pick(x, y, all), bar, 'the taskbar wins even under the moving sheet');
    assert.equal(pick(100, 960, all), otherBar, "another monitor's taskbar keeps its first press");
    assert.equal(pick(1500, 10, all), topBar, 'a top bar under the root keeps its press');
    for (const [x, y, expected] of [[500, 945, root], [798, 945, sheet], [820, 919, sheet], [820, 970, sheet]])
        assert.equal(pick(x, y, all), expected, 'the scrim area and sheet keep picking outside the bars');

    bar.visible = false;
    root.relayoutPending = false;
    bar.signals.get('notify::visible')();
    assert.equal(root.relayouts, 2);
    assert.equal(pick(820, 945, all), sheet, 'a hidden taskbar restores the drawer pick');
    const replacement = newBar({x1: 0, y1: 0, x2: 64, y2: 1000});
    root.setPassThrough([replacement]);
    assert(!bar.signals.size && !otherBar.signals.size && !topBar.signals.size);
    assert.equal(pick(100, 960, [replacement, otherBar]), root, 'a rebuilt list releases the old bars');
    assert.equal(pick(63, 945, [replacement]), replacement, 'the side rail is picked above the root');
    assert.equal(root.relayouts, 2, 'a pending allocation already schedules a repick');
    replacement.signals.get('destroy')();
    replacement.pick = () => assert.fail('a destroyed bar is never picked');
    assert.equal(pick(63, 945, []), root, 'destroying the rail restores the drawer pick');
    console.log('app drawer: bars picked above the root and moving sheet PASS');
}
{
    const methods = ['_queueRefresh', '_readLayout', '_resortRenamedApps', '_writeLayout', '_storeCustomLayout', '_restoreGridLayout',
        '_syncGridMenuOrder', '_buildGrid', '_syncGridButtons',
        '_gridButton', '_addGridButton', '_buildMissingGridButtons',
        '_shouldShowApp', '_visibleApps', '_refreshAppData', '_syncAppButton', '_attachGridButton', '_updateGridLayout', '_updateScrollSections',
        '_syncKeyboardLayout', '_moveFocusedGridEntry', '_adjacentSlot', '_moveGridEntry',
        '_changeFolderLayout', '_putInFolder', '_syncFolderDrop', '_finishFolderRename',
        '_providerKey', '_reloadProviders', '_queueRowWarmup'].map(name => source.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]);
    const idles = new Map();
    let idleId = 0;
    const glib = {idle_add(_priority, callback) { idles.set(++idleId, callback); return idleId; },
        source_remove(id) { idles.delete(id); }, get_monotonic_time: () => 0, SOURCE_REMOVE: false, SOURCE_CONTINUE: true};
    let providers = [];
    const layoutSource = read('lib/drawerLayout.js').replace(/^export /gm, '');
    const clutter = {KEY_Left: 'Left', KEY_Right: 'Right', KEY_Up: 'Up', KEY_Down: 'Down', TextDirection: {RTL: 'rtl'}};
    const RefreshDrawer = new Function('GLib', 'global', 'Clutter', 'compareApps', 'ROW_HEIGHT', 'loadRemoteSearchProviders', 'SETTINGS_ID',
        'gridColumn', 'adjacentSlot', `${layoutSource}\nreturn class {${methods.join('\n')}};`)(glib, {stage: {}}, clutter,
        (a, b) => a.get_name().localeCompare(b.get_name()), 108, () => providers, undefined, gridColumn, adjacentSlot);
    for (const cancel of [false, true]) {
        const rename = new RefreshDrawer();
        rename._gridEntries = [{folder: 'folder-1', name: 'Original', apps: ['one.desktop', 'two.desktop']}];
        rename._folderButtons = new Map();
        rename._fastScroller = {queueSync() {}};
        let focused = true, writes = 0;
        const text = {editable: true, has_key_focus: () => focused};
        const entry = {clutter_text: text, get text() { return this.name ?? '  New   name '; },
            set text(name) {
                assert(!text.editable, 'normalize the drawer name only after disabling editing');
                this.name = name;
            }};
        const panel = {grab_key_focus() {
            assert(focused && text.editable, 'the drawer name stays editable until Clutter releases focus');
            focused = false;
            rename._finishFolderRename(view);
        }};
        const view = {id: 'folder-1', editing: true, entry, panel};
        rename._changeFolderLayout = change => { writes++; return change(rename._gridEntries); };
        rename._updateGridLayout = entries => { rename._gridEntries = entries; };
        rename._finishFolderRename(view, cancel);
        assert(!focused && !text.editable && !view.editing);
        assert.equal(writes, cancel ? 0 : 1, 'synchronous blur never commits a second or canceled rename');
        assert.equal(entry.text, cancel ? 'Original' : 'New name');
    }
    console.log('app drawer: inline rename releases focus before normalization and commits once PASS');
    const app = (id, name, iconName) => {
        const icon = {name: iconName, equal(other) { return this.name === other.name; }};
        return {get_id: () => id, get_name: () => name, get_icon: () => icon, should_show: () => true};
    };
    const original = app('fixture.desktop', 'Fixture', 'original-icon');
    const replacement = app('fixture.desktop', 'New fixture name', 'custom-icon');
    const neighbor = app('neighbor.desktop', 'Neighbor', 'neighbor-icon');
    let installed = [original, neighbor];
    const signals = new Set();
    const system = {get_installed: () => installed, lookup_app: id => installed.find(info => info.get_id() === id),
        connectObject(_signal, callback) { signals.add(callback); }};
    const identitySource = read('lib/appIdentity.js').replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
    const watch = new Function('Shell', 'appIcon', `${identitySource}\nreturn watchAppIdentity;`)(
        {AppSystem: {get_default: () => system}}, info => info.get_icon());
    const drawer = new RefreshDrawer();
    let storedLayout = '', storedCustom = '';
    Object.assign(drawer, {_apps: [], _appButtons: new Map(), _folderButtons: new Map(), _styleWarmup: {queue() {}},
        _rowWarmup: {queue() {}},
        _providers: [], _previous: new Map(), _terms: [],
        _settings: {
            get_string: key => key === 'drawer-layout' ? storedLayout : storedCustom,
            set_string(key, value) {
                if (key === 'drawer-layout')
                    storedLayout = value;
                else
                    storedCustom = value;
                return true;
            },
        },
        _appSystem: system, _parentalControls: {initialized: true, shouldShowApp: () => true},
        _themeContext: {scale_factor: 1}, _columns: 6,
        _providerResults: new Map(), _panelKeywords: new Map(), _indexApps() {},
        _grid: {get_text_direction: () => 'ltr', layout_manager: {attach() {}, get_child_meta: () => ({set_property() {}})}},
        _cellWidth: () => 96, _queueLayout() {}, _syncRecentRow() {}, _syncOpenFolder() {},
        _createAppButton(info) {
            const label = {text: info.get_name()};
            const icon = {gicon: info.get_icon()};
            const button = {app: info, accessible_name: label.text, child: {get_last_child: () => label}, icon,
                set_size() {}, cancelDrag() {}, destroy() { this.destroyed = true; },
                _menu: {setApp(newApp) { this.app = newApp; }}};
            watch(icon, info, ({icon: gicon}) => { icon.gicon = gicon; });
            return button;
        }});
    let requeries = 0;
    drawer._queryChanged = () => requeries++;
    system.connectObject('installed-changed', () => drawer._queueRefresh(), drawer);
    const refresh = () => {
        for (const notify of [...signals])
            notify();
        for (const [id, callback] of idles) {
            if (!callback())
                idles.delete(id);
        }
    };
    const provider = path => ({id: neighbor.get_id(), appInfo: neighbor,
        proxy: {g_name: 'org.example.Provider', g_object_path: path, g_interface_name: 'org.gnome.Shell.SearchProvider2'}});
    drawer._refreshAppData();
    assert.equal(drawer._appButtons.size, 0, 'loading the search data creates no grid actors');
    providers = [provider('/Search')];
    refresh();
    assert.equal(storedCustom, '', 'an alphabetical layout does not seed custom order');
    const button = drawer._appButtons.get(original.get_id());
    const neighborButton = drawer._appButtons.get(neighbor.get_id());
    assert(button && neighborButton, 'the first grid refresh builds actors for indexed apps');
    const originalIcon = button.icon;
    const originalProvider = drawer._providers[0];
    assert.equal(requeries, 1, 'the first provider load requeries with the app IDs already indexed');
    installed = [replacement, neighbor];
    providers = [provider('/Search')];
    refresh();
    assert.equal(drawer._appButtons.get(original.get_id()), button);
    assert.equal(drawer._appButtons.get(neighbor.get_id()), neighborButton);
    assert.equal(button.icon, originalIcon);
    assert.equal(button.icon.gicon, replacement.get_icon());
    assert.equal(button.app, replacement);
    assert.equal(button._menu.app, replacement);
    assert.equal(button.accessible_name, 'New fixture name');
    assert.equal(button.child.get_last_child().text, 'New fixture name');
    assert.equal(drawer._providers[0], originalProvider);
    assert.equal(requeries, 1, 'metadata refresh keeps the current provider query');
    installed = [original, neighbor];
    refresh();
    assert.equal(button.child.get_last_child().text, 'Fixture');
    assert.equal(button.icon.gicon, original.get_icon());

    const added = app('added.desktop', 'Added', 'added-icon');
    installed = [original, neighbor, added];
    refresh();
    const addedButton = drawer._appButtons.get(added.get_id());
    assert.equal(addedButton.app, added);
    assert.equal(drawer._appButtons.get(original.get_id()), button);
    assert.equal(requeries, 2, 'adding an app still requeries');
    installed = [neighbor, added];
    refresh();
    assert(button.destroyed && !drawer._appButtons.has(original.get_id()));
    assert.equal(drawer._appButtons.get(added.get_id()), addedButton);
    assert.equal(drawer._appButtons.get(neighbor.get_id()), neighborButton);
    assert.equal(requeries, 3, 'removing an app still requeries');
    providers = [provider('/OtherSearch')];
    refresh();
    assert.equal(drawer._providers[0], providers[0]);
    assert.equal(requeries, 4, 'a changed provider endpoint still requeries');

    let dismissals = 0;
    drawer._sortSnackbar = {dismiss() { dismissals++; }};
    installed = [neighbor];
    refresh();
    assert.deepEqual(JSON.parse(storedLayout), [{app: neighbor.get_id()}], 'automatic pruning writes the surviving apps');
    assert.equal(dismissals, 0, 'automatic pruning keeps Sort Undo available');
    installed = [neighbor, added];
    refresh();
    const customOrder = [{app: neighbor.get_id()}, {app: added.get_id()}];
    drawer._writeLayout(customOrder);
    assert.equal(dismissals, 1, 'a user layout write dismisses Sort Undo');
    assert.deepEqual(JSON.parse(storedCustom), customOrder, 'a shuffled layout write also saves the custom order');
    drawer._writeLayout([...customOrder].reverse());
    assert.deepEqual(JSON.parse(storedCustom), customOrder, 'an alphabetical write keeps the saved custom order');
    drawer._parentalControls.initialized = false;
    installed = [neighbor];
    drawer._restoreGridLayout(customOrder);
    assert.deepEqual(JSON.parse(storedLayout), customOrder, 'restoring before parental controls are ready keeps the saved apps');
    drawer._parentalControls.initialized = true;
    drawer._restoreGridLayout(customOrder);
    assert.deepEqual(JSON.parse(storedLayout), customOrder.slice(0, 1), 'restoring reconciles the saved order with the visible apps');
    assert.deepEqual(JSON.parse(storedCustom), customOrder, 'a custom order that reconciles to alphabetical is still saved');

    installed = [neighbor, added];
    refresh();
    const legacyOrder = [customOrder[0], {app: 'removed.desktop'}, customOrder[1]];
    storedLayout = JSON.stringify(legacyOrder);
    storedCustom = '';
    drawer._parentalControls.initialized = false;
    drawer._readLayout();
    assert.equal(storedCustom, '', 'an early layout read waits for parental controls before seeding');
    drawer._parentalControls.initialized = true;
    assert.deepEqual(drawer._readLayout().entries, customOrder, 'the grid receives the reconciled layout');
    assert.equal(storedCustom, JSON.stringify(legacyOrder), 'the first ready read saves the stored order before reconciliation');
    storedLayout = JSON.stringify(customOrder);
    drawer._readLayout();
    assert.equal(storedCustom, JSON.stringify(legacyOrder), 'later reads keep an existing custom order');

    {
        // Spec 113 Rev 2: an A–Z drawer saved while Explore was named Tips is re-sorted and saved, once.
        const tipsId = 'org.gnome.Andromeda.Tips.desktop';
        const files = app('files.desktop', 'Files', 'files-icon');
        const zoom = app('zoom.desktop', 'Zoom', 'zoom-icon');
        const saved = {apps: drawer._apps, byId: drawer._appsById, settings: drawer._settings};
        let applied, layout, custom, writable, writes;
        const setApps = (...apps) => {
            drawer._apps = apps;
            drawer._appsById = new Map(apps.map(info => [info.get_id(), info]));
        };
        const start = (stored, tipsName, ...others) => {
            [applied, layout, custom, writable, writes] = [[], JSON.stringify(stored), '', true, []];
            setApps(...others, app(tipsId, tipsName, 'tips-icon'));
        };
        drawer._settings = {get_string: key => key === 'drawer-layout' ? layout : custom, set_string(key, value) {
            writes.push(key);
            if (!writable)
                return false;
            if (key === 'drawer-layout')
                layout = value;
            else
                custom = value;
            return true;
        }, get_strv: () => [...applied], set_strv(_key, value) {
            writes.push('applied');
            applied = value;
            return true;
        }};
        const oldAZ = [{app: 'files.desktop'}, {app: tipsId}];
        const az = [{app: tipsId}, {app: 'files.desktop'}];

        start([...oldAZ, {app: 'gone.desktop'}], 'Explore', files);
        let read = drawer._readLayout();
        assert.deepEqual(read.entries, az, 'an old A–Z layout shows A–Z under the new name');
        assert(!read.changed, 'the grid build has nothing left to write');
        assert.deepEqual(JSON.parse(layout), az, 'the re-sorted layout is saved, without the uninstalled app');
        assert.deepEqual(writes, ['drawer-layout', 'applied'], 'the rename is recorded after the layout is saved');
        assert.deepEqual(applied, [tipsId]);
        assert.equal(custom, '', 'an A–Z drawer gets no custom backup from the rename');
        layout = JSON.stringify(oldAZ);
        custom = 'custom';
        assert.deepEqual(drawer._readLayout().entries, oldAZ, 'a later move to the old position is kept');

        start(oldAZ, 'Explore', files, zoom, app('calc.desktop', 'Calculator', 'calc-icon'));
        const withNew = [{app: 'calc.desktop'}, {app: tipsId}, {app: 'files.desktop'}, {app: 'zoom.desktop'}];
        assert.deepEqual(drawer._readLayout().entries, withNew, 'apps installed while the drawer was off keep an old A–Z layout A–Z');
        assert.deepEqual(JSON.parse(layout), withNew);
        assert.equal(custom, '');
        assert.deepEqual(applied, [tipsId]);

        start(oldAZ, 'Tutorials', files);
        drawer._readLayout();
        assert.deepEqual([applied, JSON.parse(layout)], [[], oldAZ], 'another launcher name leaves the rename pending');
        setApps(files, app(tipsId, 'Explore', 'tips-icon'));
        custom = '';
        assert.deepEqual(drawer._readLayout().entries, az, 'the rename applies once Explore shows');
        assert.deepEqual([applied, JSON.parse(layout)], [[tipsId], az]);

        start(oldAZ, 'Explore', files);
        writable = false;
        assert.deepEqual(drawer._readLayout().entries, az, 'a rejected write still shows A–Z');
        assert.deepEqual([applied, JSON.parse(layout), custom], [[], oldAZ, ''], 'a rejected write leaves the rename pending');
        assert(!writes.includes('applied') && !writes.includes('drawer-layout-custom'));
        writable = true;
        drawer._readLayout();
        assert.deepEqual([applied, JSON.parse(layout)], [[tipsId], az], 'the next read saves it and records the rename');

        const ownOrder = [{app: 'zoom.desktop'}, {app: tipsId}, {app: 'files.desktop'}];
        start(ownOrder, 'Explore', files, zoom);
        assert.deepEqual(drawer._readLayout().entries, ownOrder, 'the user’s own order is kept');
        assert.deepEqual([applied, JSON.parse(layout), custom], [[tipsId], ownOrder, JSON.stringify(ownOrder)],
            'a custom order consumes the rename and is backed up as before');

        start([{app: tipsId}, {app: 'zoom.desktop'}], 'Explore', zoom);
        drawer._readLayout();
        assert.deepEqual(writes, ['applied'], 'a layout that is A–Z under both names only records the rename');

        start(oldAZ, 'Explore', files);
        drawer._parentalControls.initialized = false;
        drawer._readLayout();
        assert.deepEqual([applied, writes], [[], []], 'the rename waits for parental controls');
        drawer._parentalControls.initialized = true;

        // Review of 869eab6b: arranged by hand under another name, then renamed back to Explore.
        start(oldAZ, 'Explore', files);
        custom = JSON.stringify(oldAZ);
        read = drawer._readLayout();
        assert.deepEqual(read.entries, oldAZ, 'a layout that is the saved custom order is kept');
        assert.deepEqual(applied, [tipsId], 'the custom order uses up the rename');
        drawer._apps = saved.apps;
        drawer._appsById = saved.byId;
        drawer._settings = saved.settings;
    }

    const extra = app('extra.desktop', 'Extra', 'extra-icon');
    const ids = [added, neighbor, original, extra].map(info => info.get_id());
    const [first, sourceId, targetId, last] = ids;
    const topLevel = app => ({app});
    const folder = {folder: 'folder-1', name: '', apps: [targetId, last]};
    installed = [added, neighbor, original, extra];
    storedLayout = JSON.stringify([topLevel(sourceId), topLevel(first), folder]);
    drawer._grid.get_text_direction = () => 'ltr';
    drawer._fastScroller = {stop() {}, queueSync() {}};
    drawer._createFolderButton = entry => ({folderId: entry.folder, _folderEntry: entry, cancelDrag() {}, destroy() {}});
    drawer._syncFolderButton = (button, entry) => { button._folderEntry = entry; };
    let revealed, opened;
    drawer._queueMoveFocus = focused => { revealed = focused; };
    drawer._openFolder = entry => { opened = entry; };
    refresh();

    storedLayout = JSON.stringify(ids.map(topLevel));
    drawer._queueRefresh();
    drawer._moveFocusedGridEntry(neighborButton, clutter.KEY_Right, false);
    assert.deepEqual(JSON.parse(storedLayout), [first, targetId, sourceId, last].map(topLevel),
        'Ctrl+Right uses the focused app’s slot in the external layout before the refresh runs');
    assert.equal(storedCustom, storedLayout, 'a keyboard shuffle updates the saved custom order');
    assert.equal(revealed, neighborButton);
    assert(drawer._gridBuildId && !drawer._appButtons.has(targetId), 'the keyboard move keeps missing cells in the idle build');

    drawer._moveFocusedGridEntry(neighborButton, clutter.KEY_Right, true);
    assert.deepEqual(opened?.apps, [last, sourceId], 'Ctrl+Shift+Right groups with the neighbor even before its cell is built');
    refresh();
    assert.deepEqual(drawer._gridEntries, [topLevel(first), topLevel(targetId), opened],
        'the pending refresh preserves the keyboard changes');
}
console.log('app drawer: installed-change actor reuse, provider requery and keyboard moves during refresh PASS');
{
    const sectionSource = source.slice(source.indexOf('    _section('), source.indexOf('    _syncResultSections('));
    const placementSource = source.slice(source.indexOf('    _resultChildren('), source.indexOf('    _windowResultRow('));
    const subtitleSource = source.slice(source.indexOf('function resultSubtitle('), source.indexOf('const DrawerRoot'));
    const {SectionDrawer, resultSubtitle} = new Function('Clutter', `${subtitleSource}
        return {SectionDrawer: class {${sectionSource}${placementSource}}, resultSubtitle};`)(
        {TextDirection: {RTL: 1}});
    for (const rtl of [false, true]) {
        const firstStop = {}, lastStop = {};
        const children = [firstStop, lastStop];
        const group = {
            layout_manager: {get_child_meta(_group, row) {
                assert.equal(row.parent, group, 'a tile gets its cell after insertion inside the stops');
                return row;
            }},
            get_children: () => children,
            get_child_at_index: index => children[index],
            insert_child_at_index(row, index) { children.splice(index, 0, row); row.parent = this; },
            set_child_at_index(row, index) { children.splice(children.indexOf(row), 1); children.splice(index, 0, row); },
        };
        const rows = Array.from({length: 5}, () => ({left_attach: -1, top_attach: -1,
            get_parent() { return this.parent; }, has_style_class_name: () => false, add_style_class_name() {},
            set_property(property, value) { this[property.replace('-', '_')] = value; }}));
        const header = {_drawerSectionTitle: 'Apps'};
        const drawer = Object.assign(new SectionDrawer(), {_resultSections: new Map([['applications', {header, group}]]),
            _results: {get_text_direction: () => Number(rtl)}});
        for (const shown of [rows, rows.slice(0, 2), [rows[1], rows[0], rows[2]], rows.slice(1)]) {
            drawer._resultButtons = [];
            drawer._section('applications', 'Apps', shown, true);
            for (const row of drawer._resultChildren(group)) {
                if (!shown.includes(row)) {
                    children.splice(children.indexOf(row), 1);
                    row.parent = null;
                    row.left_attach = row.top_attach = -1;
                }
            }
            const indices = shown.map((_row, i) => rtl ? shown.length - 1 - i : i);
            assert.deepEqual(shown.map(row => row.left_attach), indices);
            assert(shown.every(row => row.top_attach === 0));
            assert.deepEqual(children, [firstStop, ...shown, lastStop]);
            assert.deepEqual(drawer._resultChildren(group), shown);
            assert.deepEqual(drawer._resultButtons, shown, 'keyboard order remains ranked when results are reused');
        }
        assert.equal(resultSubtitle('Settings', drawer._results), rtl ? '\u200f• Settings' : ' • Settings');
    }
}
// Result rows also host the settings switches/choice pills. Odd line and row
// heights must not put either text label on a half pixel.
{
    class ActorBox {
        set_origin(x, y) { Object.assign(this, {x, y}); }
        set_size(width, height) { Object.assign(this, {width, height}); }
    }
    let scale = 1;
    const textLayoutSource = source.slice(source.indexOf('const ResultTextLayout'), source.indexOf('const DrawerFastScroller'));
    const TextLayout = new Function('GObject', 'Clutter', 'St', 'global', `${textLayoutSource}\nreturn ResultTextLayout;`)(
        {registerClass: klass => klass}, {LayoutManager: class {}, ActorBox, TextDirection: {RTL: 1}},
        {ThemeContext: {get_for_stage: () => ({scale_factor: scale})}}, {stage: {}});
    for (const [monitorScale, stScale] of [[1, 1], [1.6666667, 1], [2, 2]]) {
        scale = stScale;
        for (const textScale of [1, 1.25, 1.5]) {
            for (const rtl of [false, true]) {
                const children = [61, 99].map(width => ({
                    get_preferred_width: () => [0, width * scale * textScale],
                    get_preferred_height: () => [0, Math.ceil(17 * scale * textScale)],
                    allocate(box) { this.box = box; },
                }));
                const width = 147 * scale, height = 57 * scale + 1;
                new TextLayout().vfunc_allocate({get_children: () => children, get_text_direction: () => Number(rtl)},
                    {x1: 0, y1: 0, get_size: () => [width, height]});
                for (const {box} of children) {
                    assert(Object.values(box).every(Number.isInteger), `${monitorScale}: whole-pixel result text`);
                    assert.equal(box.height, Math.ceil(17 * scale * textScale), 'Large Text keeps its measured height');
                    assert(Math.abs(box.y + box.height / 2 - height / 2) <= 0.5, 'center to the nearest pixel');
                }
                const boxes = children.map(child => child.box).sort((a, b) => a.x - b.x);
                assert.equal(boxes[0].x + boxes[0].width, boxes[1].x, 'adjacent text allocations share a rounded boundary');
                assert(boxes[0].x >= 0 && boxes[1].x + boxes[1].width <= width);
            }
        }
    }
}
const methods = ['toggle', 'open', 'close', 'disable', '_prepareOpen', '_onGrabRevoked', '_setWindowsHiddenFromPick', '_releaseGrab',
    '_capturedEvent', '_destroyGridMenu', '_setLauncherMonitor', '_hide', '_restorePickAfterDragClose', '_endGridDrag',
    '_cancelMoveFocus', '_stopAnimation', '_animate', '_setOpenProgress', 'endGesture',
    '_handleEvent', '_handlePress', '_cancelHandleDrag', '_clipSheet', '_setSheetTranslation', '_setGestureProgress',
    '_prepareSurface', '_finishSurfaceWarm', '_releaseSurface', '_waitForPaint', '_cancelRecentMotion', 'syncStacking',
    '_animateSearchState', '_destroyClosingFolder', '_destroyParkedResults']
    .map(name => source.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]).join('\n');
const {cubicBezier} = new Function(`${read('lib/easing.js').replace(/^import .*;\n/gm, '').replace(/^export /gm, '')}\nreturn {cubicBezier};`)();
const curves = source.slice(source.indexOf('const standard ='), source.indexOf('// Clutter smooth-scroll'));
const paints = new Map(), laters = new Map(), timers = new Map(), idles = new Map();
let nextId = 1;
let unredirectHolds = 0;
const disconnectObject = () => {};
class Actor {
    constructor(parent = null, reactive = false) {
        this.parent = parent;
        this.reactive = reactive;
    }
    get_parent() { return this.parent; }
    contains(actor) {
        for (let parent = actor; parent; parent = parent.get_parent()) {
            if (parent === this)
                return true;
        }
        return false;
    }
}
class BoxPointer extends Actor {}
class Button extends Actor {}
class PanelMenuButton extends Actor {}
const uiGroup = new Actor();
const inputPanel = new Actor();
const inputPanelKey = new Actor(inputPanel, true);
const compositor = {get_laters: () => later, disable_unredirect: () => unredirectHolds++,
    enable_unredirect: () => assert(unredirectHolds-- > 0),
    get_input_panel_group: () => inputPanel};
const stage = {connect(_signal, call) { const id = nextId++; paints.set(id, call); return id; },
    disconnect(id) { paints.delete(id); }, disconnectObject, queue_redraw() {},
    connectObject(_signal, callback) { this.capture = callback; },
    get_grab_actor: () => grabs.at(-1)?.actor, get_event_actor: event => event.actor};
const later = {add(_type, call) { const id = nextId++; laters.set(id, call); return id; },
    remove(id) { laters.delete(id); }};
const settings = {enable_animations: true, slow_down_factor: 1, drag_threshold: 8};
const st = {Button, Settings: {get: () => settings}, ReducedMotion: {REDUCE: 1}};
class Timeline {
    constructor(options) { Object.assign(this, options); this.signals = new Map(); this.elapsed = 0; }
    connectObject(...args) {
        args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.signals.set(args[i], args[i + 1]);
    }
    disconnectObject() { this.signals.clear(); }
    start() { this.playing = true; }
    stop() { this.playing = false; }
    set_actor(actor) { this.actor = actor; }
    get_elapsed_time() { return this.elapsed; }
    frame(fraction) { this.elapsed = this.duration * fraction; this.signals.get('new-frame')(); }
    complete() { this.signals.get('completed')(); }
}
stage.grab = () => ({connectObject() {}, disconnectObject() {}, is_revoked: () => false, dismiss() { this.dismissed = true; }});
const eventTypes = {MOTION: 1, BUTTON_RELEASE: 2, KEY_PRESS: 3, BUTTON_PRESS: 4, TOUCH_BEGIN: 5, SCROLL: 6,
    TOUCH_END: 7, TOUCH_CANCEL: 8};
const cl = {Timeline, EventType: eventTypes, ModifierType: {BUTTON1_MASK: 1}, BUTTON_PRIMARY: 1,
    KEY_Escape: 27, KEY_Left: 'Left', KEY_Right: 'Right', KEY_Up: 'Up', KEY_Down: 'Down',
    KEY_Tab: 'Tab', KEY_ISO_Left_Tab: 'ISO_Left_Tab', KEY_Menu: 'Menu',
    TextDirection: {RTL: 1}, EVENT_STOP: true, EVENT_PROPAGATE: false};
const grabs = [];
const main = {uiGroup, sessionMode: {currentMode: 'user', disconnectObject}, overview: {hide() {}, disconnectObject},
    layoutManager: {primaryIndex: 0, findIndexForActor: () => 0, disconnectObject},
    pushModal(actor) {
        const previous = grabs.at(-1);
        const grab = {actor, is_revoked() { return grabs.at(-1) !== this; },
            connectObject(_signal, notify) { this.notify = notify; }, disconnectObject() { this.notify = null; }};
        if (!previous)
            compositor.disable_unredirect();
        grabs.push(grab);
        previous?.notify?.(previous);
        return grab;
    },
    popModal(grab) {
        assert(grabs.includes(grab));
        const wasActive = grabs.at(-1) === grab;
        grabs.splice(grabs.indexOf(grab), 1);
        if (!grabs.length)
            compositor.enable_unredirect();
        else if (wasActive)
            grabs.at(-1).notify?.(grabs.at(-1));
    }};
const topBar = new Actor(uiGroup, true);
const statusButton = new PanelMenuButton(topBar, true);
const pillButton = new Button(topBar, true);
const topBarActor = () => topBar;
const windowGroups = Array.from({length: 2}, () => ({
    hidden: false, changes: [], queue_relayout() { this.changes.push(this.hidden); },
}));
const shell = {ActionMode: {NORMAL: 1}, util_set_hidden_from_pick(group, hidden) {
    assert.notEqual(group.hidden, hidden, 'change pickability only once on each transition');
    group.hidden = hidden;
}};
const shellGlobal = {stage, compositor, display: {disconnectObject},
    window_group: windowGroups[0], top_window_group: windowGroups[1]};
const tokens = {STANDARD: [0.2, 0, 0, 1], EMPHASIZED_ACCELERATE: [0.3, 0, 0.8, 0.15]};
const atk = {StateType: {HORIZONTAL: 1}};
const gobject = {BindingFlags: {SYNC_CREATE: 2}};
const Drawer = new Function('isUserSession', 'St', 'Clutter', 'Meta', 'GLib', 'global', 'Main', 'motionTime', 'adjustAnimationTime',
    'cubicBezier', 'STANDARD', 'EMPHASIZED_ACCELERATE', 'setTimelineBezier', 'EMPHASIZED_DECELERATE', 'Shell', 'topBarActor',
    'disconnectShellStyle', 'flushPendingMenus', 'BoxPointer', 'PanelMenu', 'GObject', 'cancelQuickSettingsOpen', 'kickFrame', 'glassFor', 'unregisterGlassProvider',
    `${curves}\nreturn class {${methods}};`)(isUserSession, st, cl, {LaterType: {BEFORE_REDRAW: 0}}, {
        timeout_add(_priority, delay, callback) {
            assert.equal(delay, 250);
            const id = nextId++; timers.set(id, callback); return id;
        },
        idle_add(_priority, callback) { const id = nextId++; idles.set(id, callback); return id; },
        source_remove(id) { assert(timers.delete(id) || idles.delete(id), 'remove a live source'); },
    },
    shellGlobal, main, Math.round,
    ms => ms * settings.slow_down_factor, cubicBezier, tokens.STANDARD, tokens.EMPHASIZED_ACCELERATE,
    (timeline, ...curve) => { timeline.curve = curve; }, [0.05, 0.7, 0.1, 1], shell, topBarActor, () => {}, () => {},
    BoxPointer, {Button: PanelMenuButton}, gobject, () => {}, () => { frameKicks++; }, actor => actor?.glass, () => {});
let frameKicks = 0;
{
    const button = slot => ({slot, grab_key_focus() { stage.key_focus = this; }});
    class Widget {
        constructor(properties) { Object.assign(this, {visible: true}, properties); }
        grab_key_focus() {
            assert(this.can_focus, 'the App grid stop is focusable only while the grid is visible');
            stage.key_focus = this;
        }
    }
    const setupGridFocus = new Function('St', 'Clutter', 'GObject', source.slice(
        source.indexOf('        this._gridFocus = new St.Widget('), source.indexOf('        this._grid._delegate =')));
    // A pending incremental build can leave a hole in the saved slots.
    const grid = [0, 1, 2, 4, 5].map(button);
    const recent = [button(0), button(1)];
    for (const rtl of [false, true]) {
        const entry = {...button('search'), contains: () => false};
        const result = button('result');
        const drawer = Object.assign(new Drawer(), {
            _enabled: true, isOpen: true, _columns: 3, _terms: [], _gridButtons: grid, _recentButtons: recent,
            _entry: entry, _clearIcon: {visible: false}, _recentSection: {visible: true},
            _grid: {visible: true, get_text_direction: () => Number(rtl),
                bind_property(property, target, targetProperty, flags) {
                    assert.equal(flags, gobject.BindingFlags.SYNC_CREATE);
                    Object.defineProperty(target, targetProperty.replace('-', '_'), {get: () => this[property]});
                }},
            _results: {visible: false}, _resultButtons: [result], _folderButtons: new Map(),
            _applySearchProgress() {}, _syncRecentRow() {}, _clearResults() {}, _fastScroller: {queueSync() {}},
        });
        setupGridFocus.call(drawer, {Widget}, {ActorAlign: {START: 0}}, gobject);
        const gridFocus = drawer._gridFocus;
        assert.equal(gridFocus.width, 0);
        assert.equal(gridFocus.height, 0);
        const forward = rtl ? cl.KEY_Left : cl.KEY_Right;
        const backward = rtl ? cl.KEY_Right : cl.KEY_Left;
        const move = (from, key, to, description) => {
            from.grab_key_focus();
            const event = {type: () => eventTypes.KEY_PRESS, get_key_symbol: () => key, get_state: () => 0};
            assert.equal(drawer._capturedEvent(event), cl.EVENT_STOP);
            assert.equal(stage.key_focus, to, description);
        };
        move(grid[0], forward, grid[1], 'focus moves to the physical neighbor');
        move(grid[2], forward, grid[3], 'focus wraps forward at a row end');
        move(grid[3], backward, grid[2], 'focus wraps backward at a row start');
        move(recent[1], forward, grid[0], 'focus wraps from recent apps into the grid');
        move(grid[0], backward, recent[1], 'focus wraps from the grid back to recent apps');
        move(grid[3], forward, grid[4], 'focus advances through the compact button list during a rebuild');
        move(grid.at(-1), cl.KEY_Tab, gridFocus, 'Tab reaches the App grid stop');
        move(gridFocus, cl.KEY_Tab, entry, 'Tab wraps from the App grid stop to search');
        move(gridFocus, cl.KEY_ISO_Left_Tab, grid.at(-1), 'backward Tab returns to the last app');
        move(gridFocus, cl.KEY_Up, entry, 'Up from the App grid stop returns to search');
        move(gridFocus, cl.KEY_Down, recent[0], 'Down from the App grid stop starts at the first visible app');

        const restoreFromRemovedFolder = expected => {
            const child = button('folder app');
            drawer._closingFolder = {id: 'removed', wheelScroll: {destroy() {}},
                panel: {contains: actor => actor === child, remove_all_transitions() {}, destroy() {}}};
            child.grab_key_focus();
            drawer._destroyClosingFolder();
            assert.equal(stage.key_focus, expected);
        };
        restoreFromRemovedFolder(gridFocus);
        drawer._terms = ['query'];
        drawer._animateSearchState(false);
        assert(gridFocus.visible && !gridFocus.can_focus, 'the stop stays visible during search');
        assert.equal(stage.key_focus, entry, 'search takes focus from the App grid stop');
        move(entry, cl.KEY_Tab, result, 'Tab from search reaches a result');
        move(result, cl.KEY_Tab, entry, 'Tab wraps from results to search');
        restoreFromRemovedFolder(entry);
        drawer._terms = [];
        drawer._animateSearchState(false);
        assert(gridFocus.visible && gridFocus.can_focus, 'clearing search restores the keyboard stop');
        move(grid.at(-1), cl.KEY_Tab, gridFocus, 'Tab reaches the stop again after clearing search');
    }
    stage.key_focus = null;
    console.log('app drawer: LTR and RTL navigation, App grid focus across search and folder focus restoration PASS');
}
const paint = () => { for (const call of [...paints.values()]) call(); };
const redraw = () => { for (const [id, call] of [...laters]) { laters.delete(id); call(); } };
function drawer(progress = 1) {
    const d = new Drawer();
    Object.assign(d, {_enabled: true, isOpen: true, _shiftRange: 800, _openProgress: progress,
        launcherMonitor: 0, _extension: {_features: new Map()},
        _warmTranslation: null,
        _surface: {enabled: false, setAlpha(value) { this.alpha = value; }},
        _panel: {opacity: 255}, _sheetMotion: {translation_y: (1 - progress) * 800},
        _scrim: {opacity: Math.round(progress * 255)},
        _actor: {visible: true, hide() { this.visible = false; }}, _previous: new Set(),
        _rowWarmup: {cancel() {}, queue() { assert(!d._actor.visible, 'queue rows after hiding the drawer'); }},
        _styleWarmup: {queue() { assert(!d._actor.visible, 'queue styles after hiding the drawer'); },
            remove() { assert(d._actor, 'remove style warm-up before destroying the drawer'); }},
        _wheelScroll: {stop() {}}, _fastScroller: {stop() {}}, _browse: {remove_transition() {}},
        _cancelHandleDrag() {}, _closeMenu() {}, _closeFolder() {}, _destroyClosingFolder() {}, _cancelSearch() {},
        _clearResults() {}, _clearWindowSearch() {}, _cancelResultsRender() {}, _cancelResultReveal() {}, _stopSearchAnimation() {}, _clipSheet() {},
        _prepareOpen() { this.isOpen = true; this._actor.visible = true; return true; }});
    return d;
}
for (const factor of [0.5, 1, 4]) {
    settings.slow_down_factor = factor;
    const d = drawer(0.72);
    const initial = [d._sheetMotion.translation_y, d._openProgress, d._scrim.opacity, d._panel.opacity];
    d.close();
    assert(!d.isOpen && d._paintId && !d._timeline);
    assert.deepEqual([d._sheetMotion.translation_y, d._openProgress, d._scrim.opacity, d._panel.opacity], initial,
        'pending close preserves the current sheet and scrim');
    paint();
    assert(d._animationLater && !d._timeline);
    assert.deepEqual([d._sheetMotion.translation_y, d._openProgress, d._scrim.opacity, d._panel.opacity], initial);
    redraw();
    const timeline = d._timeline;
    assert.equal(timeline.duration, 250 * factor);
    timeline.frame(0);
    assert.equal(d._sheetMotion.translation_y, initial[0]);
    timeline.frame(0.5);
    const progress = cubicBezier(...tokens.EMPHASIZED_ACCELERATE)(0.5);
    assert(Math.abs(d._sheetMotion.translation_y - (initial[0] + (800 - initial[0]) * progress)) < 1e-10);
    assert(Math.abs(d._openProgress - 0.72 * (1 - progress)) < 1e-12);
    assert.equal(d._scrim.opacity, Math.round(255 * d._openProgress));
    assert.equal(d.launcherMonitor, 0, 'the launcher reveals the bars through the close animation');
    assert.equal(unredirectHolds, 1, 'the closing sheet keeps scanout inhibited');
    timeline.complete();
    assert(!d._actor.visible && !d._timeline && d._openProgress === 0);
    assert.equal(d.launcherMonitor, -1, 'hiding the sheet ends the reveal');
    assert.equal(unredirectHolds, 0, 'the closing sheet releases the hold');
}
settings.slow_down_factor = 1;
{
    const drainIdles = () => {
        for (const [id, callback] of [...idles]) {
            idles.delete(id);
            callback();
        }
    };
    const open = (d = drawer()) => {
        delete d._prepareOpen;
        d.isOpen = false;
        Object.assign(d, {_windowsHiddenFromPick: false, launcherMonitor: -1, _syncSearchState() {}, _position() {},
            syncStacking() {}, _entry: {get_text: () => '', grab_key_focus() {}}, _scroll: {vadjustment: {}}});
        Object.assign(d._actor, {show() { this.visible = true; }, contains: () => false});
        Object.assign(d._panel, {get_transformed_position: () => [20, 30], get_transformed_size: () => [400, 500]});
        const start = source.indexOf("        global.stage.connectObject('captured-event'");
        const end = source.indexOf("        Main.layoutManager.connectObject('monitors-changed'", start);
        new Function('Main', 'global', 'Clutter', source.slice(start, end)).call(d, main, shellGlobal, cl);
        for (const group of windowGroups)
            group.changes.length = 0;
        const baseline = unredirectHolds;
        d.open();
        assert(d.isOpen && stage.get_grab_actor() === stage);
        assert.equal(unredirectHolds, baseline + 1, 'open holds unredirect through pushModal');
        for (const group of windowGroups)
            assert.deepEqual(group.changes, [true], 'both window groups leave pick and queue a relayout');
        paint(); redraw();
        d._timeline.complete();
        return d;
    };
    const checkRestored = () => {
        for (const group of windowGroups) {
            assert(!group.hidden);
            assert.deepEqual(group.changes, [true, false], 'both groups restore pick and queue a relayout once');
        }
    };
    const disable = d => {
        const start = source.indexOf('        this._releaseSearchIconScales =');
        assert(start >= 0);
        const watchEntry = new Function('deferIconScales', source.slice(start, source.indexOf('\n', start)));
        let watchedEntry;
        watchEntry.call(d, entry => {
            assert.equal(entry, d._entry, 'watch the search entry and its icons');
            watchedEntry = entry;
            return () => {
                assert.equal(watchedEntry, entry);
                watchedEntry = null;
            };
        });
        for (const name of ['_appInfoMonitor', '_settings', '_backgroundGroup', '_themeContext', '_appSystem',
            '_searchSettings', '_parentalControls', '_clearIcon', '_handleBand'])
            d[name] = {disconnectObject};
        let captionDisconnects = 0;
        for (const name of ['_captionSettings', '_captionBackend']) {
            d[name] = {disconnectObject(owner) {
                assert.equal(owner, d);
                captionDisconnects++;
            }};
        }
        for (const name of ['_panelKeywords', '_appButtons', '_folderButtons', '_appsById', '_backgroundActors', '_providerResults', '_resultRows',
            '_resultSections', '_foreignSettings'])
            d[name] = new Map();
        d._foreignSettings.set('org.gnome.desktop.interface', {disconnectObject});
        d._parkedRows = new DrawerRowPool();
        let destroyed = 0, removed = false;
        const actor = () => ({destroy() { destroyed++; }});
        d._parkedRows.park('andromeda-settings:fixture', actor());
        d._parkedSections = new Map([['applications', {header: actor(), group: actor()}]]);
        d._rowBuild = {stylePath: [1, 0]};
        d._rowWarmup = {remove() { removed = true; }};
        d._entry.clutter_text = {disconnectObject};
        d._grid = {};
        d._panel.disconnectObject = disconnectObject;
        d._recentButtons = d._resultButtons = [];
        d._searchDataCancellable = {cancel() {}};
        d._webSuggestionsClient = {destroy() {}};
        d._dictionary = {trim() {}, destroy() {}};
        for (const actor of [d._actor, d._wheelScroll, d._fastScroller]) {
            actor.destroy ??= () => {};
            actor.disconnectObject ??= disconnectObject;
        }
        d._scrim.destroy ??= () => {};
        d.disable();
        assert(removed && destroyed === 3 && !d._parkedRows.size && !d._parkedSections.size);
        assert.equal(d._rowBuild, null, 'disable discards the unfinished search style walk');
        assert.equal(captionDisconnects, 2, 'disabling the drawer disconnects both caption signals');
        assert.equal(d._styleWarmup, null, 'disabling the drawer clears the style warm-up handle');
        assert.equal(watchedEntry, null, 'disabling the drawer releases the search entry icon watch');
    };

    {
        class Widget extends Actor {
            visible = true;
            add_child(actor) { actor.parent = this; }
            add_accessible_state() {}
            setPassThrough() {}
            show() { this.visible = true; this.syncVisible?.(); }
            hide() { this.visible = false; this.syncVisible?.(); }
            bind_property(property, target, targetProperty, flags) {
                assert.equal(property, 'visible');
                assert.equal(flags, gobject.BindingFlags.SYNC_CREATE);
                this.syncVisible = () => { target[targetProperty] = this.visible; };
                this.syncVisible();
            }
            destroy() {
                uiGroup.remove_child(this);
                this.destroyed = true;
            }
        }

        const bottom = new Widget(), side = new Widget(), shield = new Widget(), previews = new Widget();
        const children = [topBar];
        const next = actor => children[children.indexOf(actor) + 1];
        Object.assign(uiGroup, {
            add_child(actor) { children.push(actor); actor.parent = this; },
            remove_child(actor) {
                assert.equal(actor.get_parent(), this);
                children.splice(children.indexOf(actor), 1);
                actor.parent = null;
            },
            set_child_below_sibling(actor, sibling) {
                assert.equal(sibling.get_parent(), this);
                this.remove_child(actor);
                children.splice(children.indexOf(sibling), 0, actor);
                actor.parent = this;
            },
        });
        for (const actor of [side, bottom, shield, previews])
            uiGroup.add_child(actor);
        Object.assign(main.layoutManager, {monitors: [{index: 0}, {index: 1}], screenShieldGroup: shield});

        const bars = [bottom, side];
        const d = drawer();
        delete d._prepareOpen;
        Object.assign(d, {isOpen: false, _monitorIndex: 0, _actor: new Widget(),
            _entry: {get_text: () => '', grab_key_focus() {}}, _scroll: {vadjustment: {}},
            _animate() {}, _syncSearchState() {}, _position() {},
            _taskbar: {getBarActor: index => bars[index], getPreviewsActor: () => previews,
                hideTooltip() {}, closeMenus() {}, setLauncherHandler() {}, setLauncherExpanded() {}, syncVisibility() {}}});
        d._actor.hide();
        const start = source.indexOf('        this._scrim = new St.Widget');
        const end = source.indexOf('        // Translate a parent', start);
        new Function('St', 'Atk', 'Shell', 'Main', 'GObject', source.slice(start, end))
            .call(d, {Widget}, atk, shell, main, gobject);
        uiGroup.add_child(d._actor);
        const scrim = d._scrim;
        d.syncStacking();
        assert.equal(scrim.get_parent(), uiGroup);
        assert.equal(next(scrim), bottom, 'the scrim is directly below the bottom bar');
        assert.equal(next(d._actor), shield, 'the drawer root stays just below the shield');
        assert.equal(next(shield), previews, 'the previews stay above the drawer');
        assert(scrim.hidden && !scrim.reactive && !scrim.visible);

        d.open();
        assert(scrim.visible);
        bottom.destroy();
        bars[0] = new Widget();
        uiGroup.add_child(bars[0]);
        uiGroup.set_child_below_sibling(bars[0], shield);
        d.syncStacking();
        assert.equal(next(scrim), bars[0], 'the scrim follows the rebuilt bar');
        d.close(false);
        assert(!scrim.visible);

        d.open(null, 1);
        assert(scrim.visible);
        assert.equal(next(topBar), scrim, 'the scrim dims the top bar below a side rail');
        assert.equal(next(scrim), side, 'opening on another monitor restacks the scrim below its rail');

        bars[1] = new Widget();
        d.syncStacking();
        assert.equal(next(scrim), d._actor, 'a detached bar falls back to the drawer root');
        bars[1] = null;
        d.syncStacking();
        assert.equal(next(scrim), d._actor, 'a missing bar falls back to the drawer root');
        disable(d);
        assert(scrim.destroyed && !scrim.visible);
        assert.equal(scrim.get_parent(), null);
        assert.equal(d._scrim, null);
        console.log('app drawer: scrim stacking, monitor changes, visibility and teardown PASS');
    }

    const baseline = unredirectHolds;
    const d = open();
    d.close();
    checkRestored();
    assert(d._closingUnredirect && d._actor.visible && !grabs.length);
    assert.equal(unredirectHolds, baseline + 1, 'the closing hold replaces the modal hold');
    paint(); redraw();
    d._timeline.complete();
    assert(!d._closingUnredirect && !d._actor.visible);
    assert.equal(unredirectHolds, baseline, 'open and animated close balance unredirect');

    const revoked = open();
    const foreign = main.pushModal({});
    drainIdles();
    assert(!revoked.isOpen && !revoked._actor.visible);
    checkRestored();
    main.popModal(foreign);
    assert.equal(unredirectHolds, baseline, 'a revoked drawer releases its modal hold');

    const disabled = open();
    disabled._barTouch = {slot: 0, device: {}};
    disable(disabled);
    assert.equal(disabled._barTouch, null, 'disabling clears any pending bar touch');
    checkRestored();
    assert.equal(unredirectHolds, baseline, 'disabling an open drawer releases its modal hold');

    const closing = open();
    closing.close();
    paint(); redraw();
    assert(closing._timeline.playing && closing._closingUnredirect);
    disable(closing);
    checkRestored();
    assert(!closing._timeline && !closing._closingUnredirect);
    assert.equal(unredirectHolds, baseline, 'disabling mid-close releases the closing hold');

    const press = (actor, x = 10, y = 10, type = eventTypes.BUTTON_PRESS) =>
        ({actor, type: () => type, get_coords: () => [x, y]});
    const popupItem = fields => new Actor(new Actor(Object.assign(new BoxPointer(uiGroup), fields)), true);
    const escape = {type: () => eventTypes.KEY_PRESS, get_key_symbol: () => cl.KEY_Escape, get_state: () => 0};
    const pill = new Actor(), icon = new Actor();
    const taskbar = {getBarActor: () => ({contains: actor => actor === pill || actor === icon,
        launcher: {contains: actor => actor === pill}}), getPreviewsActor: () => null,
        setLauncherExpanded() {}, syncVisibility() {}};
    {
        const d = open();
        d._taskbar = taskbar;
        d._warmTranslation = 800;
        assert.equal(stage.capture(stage, press(pill, 100, 200)), cl.EVENT_PROPAGATE);
        assert(d.isOpen, 'the launcher pill handles its own toggle during opening');
        d._warmTranslation = null;
        assert.equal(stage.capture(stage, press(icon, 100, 200)), cl.EVENT_PROPAGATE);
        assert(!d.isOpen, 'an icon press closes the drawer even inside the moving sheet bounds');
        d.close(false);
        checkRestored();
    }
    {
        const d = open();
        d._taskbar = taskbar;
        const touchscreen = {};
        const touch = (type, actor = icon, slot = 0, device = touchscreen) => {
            assert.equal(stage.capture(stage, {...press(actor, 100, 200, type),
                get_source_device: () => device, get_event_sequence: () => ({get_slot: () => slot})}), cl.EVENT_PROPAGATE);
        };
        touch(eventTypes.TOUCH_BEGIN, pill);
        touch(eventTypes.TOUCH_END, pill);
        assert(d.isOpen, 'the launcher pill handles its own touch');
        touch(eventTypes.TOUCH_BEGIN);
        assert(d.isOpen && d.launcherMonitor === 0, 'the launcher keeps the bar revealed for a possible long press');
        touch(eventTypes.TOUCH_END, icon, 1);
        touch(eventTypes.TOUCH_END, icon, 0, {});
        assert(d.isOpen, 'unrelated touches leave the drawer open');
        touch(eventTypes.TOUCH_CANCEL);
        touch(eventTypes.TOUCH_END);
        assert(d.isOpen, 'cancelling forgets the pending bar touch');
        touch(eventTypes.TOUCH_BEGIN);
        touch(eventTypes.TOUCH_END, null);
        assert(!d.isOpen, 'ending the matching bar touch closes the drawer even away from the bar');
        d.close(false);
        checkRestored();
    }
    const closeEvents = [
        [null, 'the launcher pill'],
        [escape, 'Escape'],
        [press(new Actor(uiGroup, true)), 'an outside press'],
        [press(popupItem({_sourceActor: statusButton, _delegate: {sourceActor: statusButton}})), 'an unrelated popup press'],
        [press(topBar), 'an empty top-bar press'],
        [press(new Actor(topBar), 100, 200), 'a press on a non-reactive top-bar box within the sheet bounds'],
        [press(new Actor(new Button(topBar), true)), 'a press within a non-reactive top-bar button'],
    ];
    const taskbarSource = read('features/taskbar.js');
    const taskbarMethod = name => taskbarSource.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0];
    const {setLauncherExpanded} = new Function(`return {${taskbarMethod('setLauncherExpanded')}};`)();
    const {syncVisibility} = new Function('Main', 'global', 'GLib', `return {${taskbarMethod('syncVisibility')}};`)(
        {...main, layoutManager: {monitors: [{}]}}, {...shellGlobal, get_pointer: () => [-1, -1]},
        {get_monotonic_time: () => 1});
    for (const [event, description] of closeEvents) {
        const d = drawer();
        const launcher = {checked: false};
        const bar = {launcher, monitorIndex: 0, _monitor: {inFullscreen: false}, _hideAfter: 0, deskPill: {syncHold() {}},
            _restingRect: {x: 0, y: 0, width: 0, height: 0}, translation_x: 0, translation_y: 0, _overlapsWindow: () => true, _cancelHide() {},
            _setShown(shown) { this.visible = shown; }, syncVisibility};
        d._taskbar = bar.feature = {_bars: [bar], _extension: {_features: new Map()}, _tooltip: {}, _previews: {},
            interactive: true, getBarActor: () => null, getPreviewsActor: () => null, setLauncherExpanded,
            hideTooltip() {}, closeMenus() {}, _drawerTracking: () => false, _drawer: () => d,
            syncVisibility() { bar.syncVisibility(); }};
        open(d);
        const capture = event => stage.capture(stage, event);
        assert.equal(capture(press(new Actor(statusButton, true))), cl.EVENT_PROPAGATE, 'a status item gets its press');
        d._warmTranslation = 800;
        assert.equal(capture(press(pillButton, 100, 200)), cl.EVENT_PROPAGATE,
            'a top-bar pill under the root gets its press before the warm and bounds checks');
        d._warmTranslation = null;
        assert.equal(capture(press(inputPanelKey)), cl.EVENT_PROPAGATE);
        assert(d.isOpen, 'an on-screen keyboard press outside the sheet stays with the keyboard');
        assert.equal(capture(press(popupItem({_sourceActor: inputPanelKey}))), cl.EVENT_PROPAGATE);
        assert(d.isOpen, 'a keyboard BoxPointer item press keeps the drawer open');
        assert.equal(capture(press(popupItem({_delegate: {sourceActor: inputPanelKey}}),
            10, 10, eventTypes.TOUCH_BEGIN)), cl.EVENT_PROPAGATE);
        assert(d.isOpen, 'a keyboard menu item tap keeps the drawer open');
        const popup = main.pushModal({_delegate: {sourceActor: statusButton}});
        drainIdles();
        assert(d.isOpen && windowGroups.every(group => group.hidden));
        assert.equal(capture(escape), cl.EVENT_PROPAGATE, 'the popup handles Escape while it holds the grab');
        main.popModal(popup);
        assert(d.isOpen && stage.get_grab_actor() === stage);
        assert(launcher.checked && bar.visible, 'opening checks the launcher and shows the auto-hide bar');
        if (event)
            assert.equal(capture(event), cl.EVENT_STOP, `the drawer consumes ${description}`);
        else
            d.toggle(launcher);
        assert(!d.isOpen, `${description} closes the drawer after the modal popup closes`);
        assert(!launcher.checked, `${description} unchecks the launcher synchronously to start L1`);
        assert(d._actor.visible && d.launcherMonitor === 0 && bar.visible,
            'the drawer keeps the auto-hide bar and fullscreen reveal during close');
        paint(); redraw();
        d._timeline.complete();
        assert(!d._actor.visible && d.launcherMonitor === -1 && !bar.visible,
            'the drawer releases both visibility conditions when the sheet is gone');
        checkRestored();
        assert.equal(unredirectHolds, baseline);
    }
    assert.equal(paints.size + laters.size + timers.size + idles.size + grabs.length, 0);
    console.log('app drawer: modal pick, unredirect cleanup, keyboard popups, top-bar input and grab recovery PASS');
}
{
    const d = drawer();
    d.isOpen = false;
    d.open();
    assert.equal(d._sheetMotion.translation_y, 0, 'warm where the sheet is actually paintable');
    assert.equal(d._warmTranslation, 800, 'retain the intended hidden starting position');
    assert.equal(d._openProgress, 0);
    assert.equal(d._surface.alpha, 0, 'warm shader draws invisibly without actor opacity=0');
    assert(d._surface.enabled && !d._timeline);
    d._gridBuildId = 42;
    paint(); redraw();
    assert(!d._timeline && d._paintId, 'a cold grid must finish before the clock starts');
    d._gridBuildId = 0;
    d._layoutId = 43;
    paint(); redraw();
    assert(!d._timeline && d._paintId, 'wait for the grid layout to paint too');
    d._layoutId = 0;
    d._fastScroller._syncId = 44;
    paint();
    d._fastScroller._syncId = 0;
    redraw();
    assert(!d._timeline && d._paintId, 'finishing work after paint still needs another painted frame');
    paint(); redraw();
    assert(d._timeline && d._warmTranslation === null && d._sheetMotion.translation_y === 800);
    assert.equal(d._surface.alpha, 1);
    d._timeline.frame(0.01);
    assert(d._openProgress > 0 && d._openProgress < 0.2);
    d._timeline.complete();
    assert(!d._surface.enabled && d._sheetMotion.translation_y === 0);
    d.close(false);
}
for (const phase of ['paint', 'later', 'running']) {
    for (const action of ['reopen', 'instant', 'stop']) {
        const d = drawer();
        d.close();
        if (phase !== 'paint') paint();
        if (phase === 'running') redraw();
        const old = d._timeline;
        if (action === 'reopen') d.open();
        else if (action === 'instant') d.close(false);
        else d._stopAnimation();
        assert(!old || !old.playing && old.actor === null && old.signals.size === 0);
        if (action === 'reopen') {
            paint(); redraw();
            assert.equal(d._timeline.duration, 300, 'open uses its 300ms source duration');
            d._timeline.complete();
            assert(d.isOpen && d._actor.visible && d._openProgress === 1);
        } else {
            paint(); redraw();
            assert(!d._timeline && !d._paintId && !d._animationLater);
        }
        d.close(false);
        assert(!d._surface.enabled && d._warmTranslation === null && !d._afterPaint);
        assert.equal(paints.size + laters.size + timers.size, 0);
        assert.equal(unredirectHolds, 0, 'interrupting a close releases its hold');
    }
}
for (const reduced of [false, true]) {
    settings.enable_animations = reduced;
    settings.reduced_motion = reduced ? 1 : 0;
    const d = drawer();
    d.close();
    assert(!d._actor.visible && !d._timeline && !d._paintId);
}
settings.enable_animations = true;
settings.reduced_motion = 0;
for (const phase of ['paint', 'later', 'running', 'gesture']) {
    const d = drawer(0);
    d.isOpen = false;
    d.open();
    if (phase === 'later' || phase === 'running') paint();
    if (phase === 'running') redraw();
    if (phase === 'gesture') d._gesture = {tracking: true, progress: 0.3};
    d._actor.remove_clip = () => {};
    // Use the real overview signal handler, including its close(false) route.
    let showing;
    const start = source.indexOf("        Main.overview.connectObject('showing'");
    const end = source.indexOf('        Main.sessionMode.connectObject', start);
    new Function('Main', source.slice(start, end)).call(d, {overview: {
        connectObject(_signal, callback) { showing = callback; },
    }});
    showing();
    paint(); redraw();
    assert(!d.isOpen && !d._actor.visible && !d._gesture && !d._timeline && !d._afterPaint,
        `overview showing cancels the drawer during ${phase}`);
    assert.equal(paints.size + laters.size + timers.size, 0);
}
{
    const d = drawer(0);
    d._gesture = {tracking: true, closing: false, progress: 0, travel: 864};
    d._sheetMotion.translation_y = 864;
    const glassOpacity = [];
    d._sheetMotion.glass = {setSourceOpacity: (actor, opacity) => {
        assert.equal(actor, d._panel);
        glassOpacity.push(opacity);
    }};
    d._prepareSurface(true);
    assert.deepEqual(glassOpacity, [0], 'the backdrop is invisible during the warm paint');
    const kicksBefore = frameKicks;
    d._waitForPaint(() => {});
    assert.equal(frameKicks - kicksBefore, 1, 'warming requests the first frame');
    d._setGestureProgress(0.3);
    assert.equal(d._sheetMotion.translation_y, 0);
    assert.equal(d._warmTranslation, 864 * 0.7, 'finger updates survive the invisible warm paint');
    d.endGesture(true);
    assert(!d._timeline, 'an early release must not start the settle clock during warming');
    paint(); redraw();
    assert.equal(frameKicks - kicksBefore, 2, 'after-paint requests a frame for the animation later');
    assert.equal(d._sheetMotion.translation_y, 864 * 0.7);
    assert.deepEqual(glassOpacity, [0, 1], 'glass shows when the held paint finishes');
    assert.equal(d._timeline.duration, 210, 'settle uses the release progress and source duration');
    d._stopAnimation();
    assert(!d._surface.enabled && !d._afterPaint && paints.size + laters.size === 0);
}
for (const [from, open, expected] of [[0.6, false, 150], [0.25, true, 225]]) {
    const d = drawer(from);
    d._gesture = {tracking: true, closing: true, progress: from};
    d.endGesture(open);
    assert.equal(d._timeline.duration, expected, 'gesture settling uses the source duration');
    d._stopAnimation();
}
const {barRestingRect, sideDrawerGeometry} = new Function(`${read('lib/taskbarGeometry.js').replace(/^import .*;\n|^export /gm, '')}\nreturn {barRestingRect, sideDrawerGeometry};`)();
for (const edge of ['left', 'right']) {
    for (const scale of [1, 2]) {
        const monitor = {x: -1920 * scale, y: 100 * scale, width: 1920 * scale, height: 1080 * scale};
        const area = {...monitor, y: 132 * scale, height: 1048 * scale};
        const bar = barRestingRect(monitor, edge, 56 * scale);
        const width = 672 * scale;
        const geometry = sideDrawerGeometry(monitor, area, bar, edge, width, scale, null);
        assert.equal(geometry.height, 800 * scale);
        assert.equal(geometry.y + geometry.height / 2, area.y + area.height / 2);
        const startY = area.y + 8 * scale;
        assert.equal(sideDrawerGeometry(monitor, area, bar, edge, width, scale, startY).y, startY);
        const launcherY = bar.y + 8 * scale;
        assert.equal(sideDrawerGeometry(monitor, area, bar, edge, width, scale, launcherY).y, startY);
        assert.equal(sideDrawerGeometry(monitor, monitor, bar, edge, width, scale, launcherY).y, launcherY);
        const bottom = area.y + area.height;
        assert.equal(sideDrawerGeometry(monitor, area, bar, edge, width, scale, bottom - 8 * scale).y,
            bottom - 8 * scale - geometry.height);
        assert.equal(edge === 'left' ? geometry.x - bar.x - bar.width : bar.x - geometry.x - geometry.width, 8 * scale);
        assert.equal(geometry.shift, (edge === 'left' ? -680 : 680) * scale);
        assert.equal(edge === 'left' ? geometry.clip.x : geometry.clip.x + geometry.clip.width,
            edge === 'left' ? bar.x + bar.width : bar.x);
        const d = drawer(0);
        Object.assign(d, {_side: true, _edge: edge, _sideGeometry: geometry, _shiftRange: geometry.shift,
            _sheetClip: {set_clip(...rect) { this.rect = rect; }}});
        d._sheetMotion = {translation_x: geometry.shift, translation_y: 0};
        d.isOpen = false;
        d.open();
        assert.equal(d._sheetMotion.translation_x, 0, 'side surface warms at rest');
        assert.equal(d._warmTranslation, geometry.shift);
        paint(); redraw();
        assert.equal(d._sheetMotion.translation_x, geometry.shift);
        d._timeline.frame(0.1);
        assert(Math.abs(d._sheetMotion.translation_x) < Math.abs(geometry.shift));
        assert.equal(d._sheetMotion.translation_y, 0);
        d._timeline.complete();
        d.close();
        paint(); redraw();
        d._timeline.frame(0.5);
        assert.equal(d._sheetMotion.translation_y, 0);
        assert(Math.sign(d._sheetMotion.translation_x) === Math.sign(geometry.shift));
        d._timeline.complete();
        assert.equal(d._sheetMotion.translation_x, geometry.shift);
        d._gesture = {tracking: true, progress: 0, travel: Math.abs(geometry.shift)};
        d._setGestureProgress(0.25);
        assert.equal(d._sheetMotion.translation_x, geometry.shift * 0.75);
        assert.equal(d._scrim.opacity, Math.round(255 * 0.25));
        d._gesture = null;
        // The real clip method excludes the whole bar side, including in motion.
        Drawer.prototype._clipSheet.call(d);
        assert.deepEqual(d._sheetClip.rect, Object.values(geometry.clip));
        d._stopAnimation();
    }
}
console.log('app drawer: left/right placement, signed x open/close/gesture travel, surface warming and bar clip PASS');
for (const edge of ['left', 'right', 'bottom']) {
    const side = edge !== 'bottom';
    const sign = edge === 'left' ? -1 : 1;
    const event = (type, distance = 0, cross = 0, time = 0, held = true) => ({type: () => type,
        get_coords: () => side ? [1000 + distance * sign, 500 + cross] : [1000 + cross, 500 + distance],
        get_state: () => held ? 1 : 0, get_button: () => 1, get_time: () => time, is_pointer_emulated: () => false});
    const d = drawer();
    Object.assign(d, {_side: side, _edge: edge, _themeContext: {scale_factor: 1},
        _touchClose: {}, _canCloseGesture: () => true, _handleBand: {},
        _cancelHandleDrag: Drawer.prototype._cancelHandleDrag,
        _beginGesture() { this._gesture = {travel: 680, progress: 1}; return true; },
        updateGesture(progress) { this._setGestureProgress(progress); },
        _settleGesture(velocity) { this.velocity = velocity; }});
    d._handlePress(event(0));
    d._handleDrag.body = true;
    d._handleEvent(event(eventTypes.MOTION, 200, 3, 80));
    assert(d._handleGrab, 'body drag towards bar grabs after crossing threshold');
    assert.equal(d._gesture.progress, 1 - 200 / 680);
    assert(Math.abs(d._sheetMotion[side ? 'translation_x' : 'translation_y'] - 200 * sign) < 1e-10);
    const grab = d._handleGrab;
    d._handleEvent(event(eventTypes.BUTTON_RELEASE, 300, 3, 120));
    assert(!d._handleDrag && !d._handleGrab && grab.dismissed && d.velocity > 0);
    for (const [distance, cross] of [[-100, 0], [4, 100]]) {
        d._handlePress(event(0));
        d._handleDrag.body = true;
        d._handleEvent(event(eventTypes.MOTION, distance, cross, 80));
        assert(!d._handleDrag && !d._handleGrab, 'outward or cross-axis body motion drops the candidate');
    }
}
console.log('app drawer: pointer drag axis, threshold, inward rejection, release and grab cleanup PASS');

{
    const probe = read('tools/probe/probe-ext/extension.js');
    const installed = new Map();
    const files = [];
    const create = new Function('GLib', 'Gio',
        `${probe.match(/^function desktopAppDropFixtures\([\s\S]*?^}/m)[0]}\nreturn desktopAppDropFixtures;`)(
        {get_user_data_dir: () => '/probe/data', mkdir_with_parents() {},
            file_set_contents(file, contents) { installed.set(file, contents); }},
        {File: {new_for_path: file => ({get_path: () => file,
            get_basename: () => path.basename(file), query_exists: () => installed.has(file)})}});
    const apps = create((_name, passed) => assert(passed), files);
    assert.equal(apps.length, 20, 'enough independent apps to exercise overflow');
    assert.equal(new Set(apps).size, apps.length);
    assert.deepEqual(files.map(file => file.get_basename()), apps, 'track every fixture for cleanup');
    for (const file of files) {
        const contents = installed.get(file.get_path());
        assert.equal(path.dirname(file.get_path()), '/probe/data/applications');
        assert.match(contents, /^Type=Application$/m);
        assert.match(contents, /^Exec=true$/m);
        assert.doesNotMatch(contents, /^(Categories|NoDisplay|Hidden)=/m,
            'fixture apps are visible and cannot enter category-based stock folders');
    }
    const collisions = [];
    assert.throws(() => create((_name, passed) => assert(passed), collisions));
    assert.equal(collisions.length, 0, 'never claim an existing app for cleanup');

    const saved = ['org.gnome.Settings.desktop', 'org.gnome.Calculator.desktop'];
    const pinsSource = probe.match(/^        const pins = .*;$/m)[0];
    const pins = new Function('apps', 'global', `${pinsSource}\nreturn pins;`)(apps,
        {settings: {get_strv: () => saved}});
    assert.deepEqual(pins.slice(0, 2), [apps[1], apps[2]], 'direct drag sources precede overflow');
    assert(saved.every(id => pins.includes(id)), 'preserve stock favorites so setup and restore cannot empty a folder');
    assert(pins.every(id => saved.includes(id) || apps.includes(id)), 'only pin our own fixtures');
    assert(!pins.includes(apps[0]) && !pins.includes(apps[3]), 'keep drawer-only sources unpinned');

    const errorCheck = probe.match(/^    check\('desktop-app-drop: no CRITICAL or JS ERROR'.*$/m)[0];
    const shellErrorLines = new Function(`${read('tools/probe/probe-ext/shellLog.js').replaceAll('export function', 'function')}
        return shellErrorLines;`)();
    const clean = output => {
        let result;
        const errors = shellErrorLines(output, /\(gnome-shell:\d+\): .*(CRITICAL|JS ERROR)/);
        new Function('check', 'errors', errorCheck)((_name, passed) => { result = passed; }, errors);
        return result;
    };
    assert(clean('(gnome-shell:1): probe: desktop-app-drop: PASS'));
    assert(!clean('(gnome-shell:1): Gjs-CRITICAL **: Object Gjs_ui_appDisplay_FolderIcon has been already disposed'));
    assert(!clean('(gnome-shell:1): Gjs-CRITICAL **: JS ERROR: Item [FolderIcon] is not part of the IconGrid'));
}
console.log('app drawer: isolated drop fixtures, stock favorites preserved and unfiltered Shell errors PASS');


async function traceReports() {
    const probe = read('tools/probe/probe-ext/extension.js');
    const summarize = new Function(`${probe.match(/^function drawerTraceSummary\([\s\S]*?^}/m)[0]}\nreturn drawerTraceSummary;`)();
    const sample = (progress, warm = false) => ({gap_us: 6944, actors: {
        sheet: {progress, warm, pending: warm, tickDeltaMs: warm ? null : 7,
            timelineCount: Number(progress > 0 && progress < 1),
            surface: true, width: 672, height: 800, resourceScale: 2},
        grid: {relayouts: 0, allocations: 0, allocationChanges: 0, styles: 0, sourcePaints: 0,
            composites: 1, dirtyPaints: 0, blurRedraws: 0, fbo: {width: 1350, height: 1606}},
    }});
    const frames = () => [sample(0, true), sample(.01), sample(.4), sample(.9), sample(1)];
    const result = summarize(frames(), true, 144, true);
    assert(result.checks.every(([, passed]) => passed));
    assert.equal(result.summary.firstMoveFraction, .01);
    assert.equal(result.summary.maxGap_us, 6944);
    assert.equal(result.summary.relayouts, 0);
    assert.deepEqual(result.summary.fbos, ['1350x1606']);
    const changed = frames();
    changed[2].gap_us = 40000;
    changed[2].actors.grid.relayouts = 2;
    changed[2].actors.grid.fbo = {width: 5000, height: 4000};
    const late = summarize(changed, true, 144, true);
    assert.equal(late.summary.maxGap_us, 40000);
    assert.equal(late.summary.relayouts, 2);
    assert.deepEqual(late.summary.fbos, ['1350x1606', '5000x4000']);
    assert(late.checks.some(([name, passed]) => name.startsWith('no gap') && !passed));
    assert(late.checks.some(([name, passed]) => name.startsWith('framebuffer') && !passed));
    // full5-lt / full5-s2: both cached mid-motion gaps and the final opening
    // cache-to-direct-paint handoff count, even with no grid/layout/style work.
    for (const [opening, final, gap] of [[true, false, 111472], [true, false, 134143],
        [true, true, 339354], [true, true, 129518], [true, true, 111337], [false, false, 75701]]) {
        const stalled = frames();
        if (!opening) {
            for (const row of stalled)
                row.actors.sheet.progress = 1 - row.actors.sheet.progress;
        }
        const row = stalled[final ? 4 : 2];
        row.gap_us = gap;
        row.layout_us = 948;
        row.paint_us = 5283;
        if (final) {
            row.actors.sheet.surface = false;
            row.actors.grid.sourcePaints = 1;
            row.actors.grid.composites = 0;
        }
        const measured = summarize(stalled, opening, 60, true);
        assert.deepEqual(measured.checks.filter(([, passed]) => !passed).map(([name]) => name),
            ['no gap over 1.5 refresh periods after first moving frame'],
            'small CPU brackets and an empty grid-work counter cannot excuse a real painted-frame gap');
        assert.equal(measured.summary.maxGap_us, gap);
        assert(summarize(stalled, opening, 60, true, true).checks.every(([, passed]) => passed),
            'an isolated low-work software gap keeps the geometry and motion checks');
        row.actors.grid.allocationChanges = 1;
        assert(summarize(stalled, opening, 60, true, true).checks.some(([name, passed]) =>
            name.startsWith('no gap') && !passed), 'software does not excuse extra layout work');
    }
    for (const broken of [[], [sample(1)], frames()]) {
        if (broken.length > 1) {
            broken[2].gap_us = null;
            delete broken[2].actors.sheet;
            broken[2].actors.grid.relayouts = null;
        }
        const missing = summarize(broken, true, 144, true);
        assert(missing.checks.some(([, passed]) => !passed), 'missing motion must not pass');
        if (broken.length > 1) {
            assert.equal(missing.summary.missing.progress, 1);
            assert.equal(missing.summary.missing.gaps, 1);
            assert.equal(missing.summary.missing.relayouts, 1);
        }
    }
    const unknown = summarize(frames(), true, null, true);
    assert(unknown.checks.some(([name, passed]) => name.startsWith('output refresh') && !passed));
    const close = frames().map(row => ({...row, actors: {...row.actors,
        sheet: {...row.actors.sheet, progress: 1 - row.actors.sheet.progress}}}));
    assert(summarize(close, false, 120, true).checks.every(([, passed]) => passed));

    const logs = [];
    const checkSource = probe.match(/^    const check = \(name, passed, detail, showDetail = false[^\n]*\n[\s\S]*?^    };/m)[0];
    const check = new Function('log', 'GLib', `${checkSource}\nreturn check;`)(line => logs.push(line), {getenv() { return null; }});
    const feature = {_motionTrace: {rows: [], header: {refresh_hz: 144}, start() {}, mark() {}}};
    const sampleSource = probe.match(/^    const sample = async \(label, opening, action, timed = true[^\n]*\n[\s\S]*?^    };/m)[0];
    const runSample = new Function('feature', 'check', 'settled', 'poll', 'paintFrame',
        'prepareTimedWindow', 'adjustAnimationTime', 'motionTime', 'drawerTraceSummary', 'log',
        `${sampleSource}\nreturn sample;`)(
        feature, check, () => true, async () => true, async () => {}, async () => {},
        ms => ms, ms => ms, summarize, line => logs.push(line));
    await runSample('good', true, () => feature._motionTrace.rows.push(...frames().map(row => ({type: 'frame', ...row}))));
    assert(logs[0].startsWith('good: trace summary: PASS '), 'successful checks must print summary details too');
    assert.equal(JSON.parse(logs[0].split(': PASS ')[1]).firstMoveFraction, .01);
    logs.length = 0;
    feature._motionTrace.rows = [];
    await assert.rejects(runSample('empty', true, () => {}), /empty: trace summary/);
    assert(logs[0].startsWith('empty: trace summary: ERROR '), 'summary must precede a fail-fast exception');
    assert.equal(JSON.parse(logs[0].split(': ERROR ')[1]).maxGap_us, null);
}
traceReports().then(() => {
    console.log('app drawer: close duration/curve, pending state, both deferred stages, cancellation, reopen, reduced motion, gesture timing and trace summaries PASS');
}).catch(error => {
    console.error(error);
    process.exitCode = 1;
});

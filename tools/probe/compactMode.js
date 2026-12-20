// PROBE_STEPS=compactMode runs on all four scale/text lanes. PROBE_MODE=shots adds PNGs.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isLightShell, wantsLightClass} from '../../lib/shellStyle.js';

const RECT_FIELDS = ['x', 'y', 'width', 'height'];
const sameRect = (a, b) => RECT_FIELDS.every(key => a[key] === b[key]);
// The plate's sub-pixel phase (syncIconPhase, at most half a px) can round the target 1 px off the painted plate.
const nearPosition = (a, b) => Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1;
const rectForLog = rect => Object.fromEntries(RECT_FIELDS.map(key => [key, rect[key]]));
const allocated = actor => actor?.mapped && actor.has_allocation();

function automaticSize(height) {
    switch (height) {
    case 768: return 'compact';
    case 960: return 'normal';
    case 800: return 'compact';
    default: return height <= 800 ? 'compact' : 'normal';
    }
}

function handlerCount(object, signalId) {
    const match = {signalId};
    const count = GObject.signal_handlers_block_matched(object, match);
    GObject.signal_handlers_unblock_matched(object, match);
    return count;
}

function labelHeight(label) {
    if (!allocated(label))
        return {text: label.text, height: 0, preferred: null};
    const {allocation} = label;
    const [, preferred] = label.get_preferred_height(allocation.get_width());
    return {text: label.text, height: allocation.get_height(), preferred};
}

function* mappedLabels(actor) {
    if (!actor.mapped)
        return;
    if (actor instanceof St.Label && actor.text)
        yield actor;
    for (const child of actor.get_children())
        yield* mappedLabels(child);
}

const labelFits = ({height, preferred}) => preferred > 0 && height >= preferred;

export async function compactModeProbe(ext, check, {featureReady, taskbarInputReady, paintFrame, poll, probeScale,
    shellLogOffset, shellErrorsSince, allocatedBounds, shot, spawnTaskbarWindow, motionPreferenceSettled, shots}) {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('compactMode requires the isolated settings backend');

    const {_settings: settings, _features: features} = ext.stateObj;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const saved = [...['bar-size', 'taskbar-position', 'taskbar-centered', 'taskbar-window-titles', 'taskbar-always-show',
        'phone-enabled'].map(key => [settings, key]),
    [desktop, 'text-scaling-factor'], [global.settings, 'favorite-apps']]
        .map(([store, key]) => [store, key, store.get_user_value(key)]);
    const layout = Main.layoutManager;
    const panel = Main.panel;
    const shield = Main.screenShield;
    const monitor = () => layout.primaryMonitor;
    const taskbar = () => features.get('taskbar');
    const bar = () => taskbar()?.getBarActor(layout.primaryIndex);
    const theme = St.ThemeContext.get_for_stage(global.stage);
    const scale = () => theme.scale_factor;
    const handlerSources = [
        ['Gio.Settings', settings, ['changed']],
        ['St.ThemeContext', theme, ['changed', 'notify']],
        ['St.Settings', St.Settings.get(), ['notify']],
        ['stage', global.stage, ['notify', 'after-paint']],
        ['layout manager', layout, ['monitors-changed', 'startup-complete']],
        ['display', global.display, ['notify', 'workareas-changed', 'window-created', 'window-entered-monitor',
            'window-left-monitor', 'restacked', 'in-fullscreen-changed', 'grab-op-begin']],
        ['workspace manager', global.workspace_manager, ['active-workspace-changed']],
        ['panel', panel, ['notify']],
        ['panel left box', panel._leftBox, ['child-added', 'child-removed']],
        ['panel right box', panel._rightBox, ['child-added', 'child-removed']],
    ];
    const handlerCounts = () => ({
        ...Object.fromEntries(handlerSources.flatMap(([name, object, signals]) =>
            signals.map(signal => [`${name} ${signal}`, handlerCount(object, signal)]))),
        // SessionMode uses Shell's JS EventEmitter.
        'session mode updated': Main.sessionMode._signalConnectionsByName.updated.length,
    });
    const until = async (label, predicate, detail = () => undefined, timeout = 6000) => {
        const ready = await poll(predicate, timeout, 20);
        check(`compactMode: ${label}`, ready, detail());
        if (!ready)
            throw new Error(`compactMode: ${label}`);
    };
    const barMetrics = () => {
        const current = bar();
        const box = current?.allocation;
        const thickness = current?._side ? box.get_width() : box?.get_height();
        return {scale: scale(), panel: panel.allocation.get_height(),
            topCompact: panel.has_style_class_name('andromeda-compact'), edge: current?._edgeName, thickness,
            taskbarCompact: current?.has_style_class_name('andromeda-taskbar-compact')};
    };
    const barsMatch = (size, edge, textScale) => {
        if (!allocated(panel) || !allocated(bar()))
            return false;
        const m = barMetrics();
        const compact = size === 'compact';
        const top = (compact ? 28 : 36) * m.scale;
        return m.topCompact === compact && m.taskbarCompact === compact && m.edge === edge &&
            m.thickness === (compact ? 36 : 56) * m.scale && (textScale === 1 ? m.panel === top : m.panel >= top);
    };
    const barsAt = (label, size, edge = 'bottom', previous = null) => until(label, () =>
        bar() !== previous && barsMatch(size, edge, 1), barMetrics);
    const screenshot = async (name, actor) => {
        if (shots) {
            await paintFrame();
            await shot(name, actor);
        }
    };
    const compactShots = async entries => {
        if (!shots)
            return;
        const savedScheme = desktop.get_user_value('color-scheme');
        const colors = features.get('dynamic-color');
        try {
            for (const [scheme, light] of [['prefer-light', true], ['prefer-dark', false]]) {
                desktop.set_string('color-scheme', scheme);
                await until(`${scheme} compact theme is active`, () => isLightShell() === light &&
                    bar().has_style_class_name('andromeda-taskbar-light') === wantsLightClass());
                await colors?.whenIdle();
                await motionPreferenceSettled(ext);
                for (const [name, actor] of entries)
                    await screenshot(`${name}-${light ? 'light' : 'dark'}`, actor());
            }
        } finally {
            savedScheme ? desktop.set_value('color-scheme', savedScheme) : desktop.reset('color-scheme');
            await colors?.whenIdle();
            await motionPreferenceSettled(ext);
        }
    };

    const files = [];
    const fixtures = [];
    const appSystem = Shell.AppSystem.get_default();
    const tracker = Shell.WindowTracker.get_default();
    const clients = () => global.display.list_all_windows();
    const openWindows = async count => {
        const batch = [];
        for (let i = 0; i < count; i++) {
            const {appId, title} = files[fixtures.length];
            const child = spawnTaskbarWindow(ext, appId, `--title=${title}`);
            const fixture = {child, pid: Number(child.get_identifier()), id: `${appId}.desktop`, title};
            batch.push(fixture);
            fixtures.push(fixture);
        }
        let windows;
        await until(`${fixtures.length} fixture windows opened as distinct taskbar apps`, () => {
            const byPid = new Map(clients().map(window => [window.get_pid(), window]));
            windows = batch.map(({pid}) => byPid.get(pid));
            return windows.every((window, i) => allocated(window?.get_compositor_private()) &&
                tracker.get_window_app(window)?.get_id() === batch[i].id) &&
                batch.every(({id}) => bar().buttons.has(id));
        }, () => batch.map(({id, pid}, i) => ({id, pid, actual: windows[i] && tracker.get_window_app(windows[i])?.get_id()})));
        return windows;
    };
    const stopWindows = async (keep = 0) => {
        const closing = fixtures.splice(keep);
        for (const {child} of closing)
            child.force_exit();
        await Promise.all(closing.map(({child}) => new Promise(resolve => child.wait_async(null, () => resolve()))));
        const pids = new Set(closing.map(({pid}) => pid));
        if (pids.size)
            await until('closed fixture windows leave the compositor', () => clients().every(window => !pids.has(window.get_pid())));
    };
    const rowSettled = () => !taskbar()._rebuildLater && !taskbar()._pending && !taskbar()._iconGeometryLater &&
        !bar()._titleLayoutDirty && !bar()._overflowLater;
    const indicatorReady = button => allocated(button) && allocated(button._iconPlate) &&
        allocated(button._indicator) && !button._bounceTimeline && !button._indicator.get_transition('scale-x');
    const indicatorGeometry = button => {
        const line = allocatedBounds(button._indicator);
        return {edgeGap: allocatedBounds(bar()).bottom - line.bottom,
            plateGap: line.y - allocatedBounds(button._iconPlate).bottom};
    };
    const shown = button => allocated(button) && !button._titleSlotAnimating && !button._titleHiding;

    let restoreScale;
    try {
        const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
        // Automatic uses the logical output height, including at integer scale 2.
        if (requested !== 1 || global.display.get_monitor_scale(layout.primaryIndex) !== 1)
            restoreScale = await probeScale(check, requested, false, 1);
        await until('requested output scale is active', () =>
            Math.abs(global.display.get_monitor_scale(layout.primaryIndex) - requested) < 0.01);
        await paintFrame();
        const height = monitor().height;
        const laneHeight = requested === 2 ? 800 : Math.abs(requested - 5 / 3) < 0.01 ? 960 : null;
        if (laneHeight !== null)
            check('compactMode: scaled output has its logical lane height', height === laneHeight, {requested, height, laneHeight});

        Main.overview.hide();
        features.get('app-drawer')?.close(false);
        desktop.set_double('text-scaling-factor', 1);
        global.settings.set_strv('favorite-apps', []);
        settings.set_string('taskbar-position', 'bottom');
        settings.set_boolean('taskbar-centered', false);
        settings.set_boolean('taskbar-window-titles', false);
        settings.set_boolean('taskbar-always-show', true);
        settings.set_boolean('phone-enabled', true);
        settings.set_string('bar-size', 'auto');
        await featureReady(ext, 'taskbar');
        await featureReady(ext, 'phone');
        const drawer = await featureReady(ext, 'app-drawer');
        await taskbarInputReady(check, 'compactMode');
        const automatic = automaticSize(height);
        await barsAt(`Automatic gives ${automatic} bars at ${height} logical px`, automatic);

        // Real windows drive the title fit and overflow; desktop entries give them distinct Shell app IDs.
        const directory = `${GLib.get_user_data_dir()}/applications`;
        GLib.mkdir_with_parents(directory, 0o755);
        const count = Math.floor(monitor().width / (36 * scale())) + 1;
        const examples = [['Quarterly plan', 'x-office-spreadsheet'], ['Meeting notes', 'accessories-text-editor'],
            ['Project timeline', 'x-office-calendar']];
        for (let i = 0; i < count; i++) {
            const appId = `org.probe.AndromedaCompact${i}`;
            const [title, icon] = examples[i] ?? [`Project planning document ${i}`, 'utilities-terminal'];
            const file = Gio.File.new_for_path(`${directory}/${appId}.desktop`);
            if (file.query_exists(null))
                throw new Error(`compactMode fixture already exists: ${appId}`);
            files.push({file, appId, title});
            GLib.file_set_contents(file.get_path(), `[Desktop Entry]\nType=Application\nName=${title}\nExec=true\nIcon=${icon}\n`);
        }
        await until('fixture applications are indexed', () => files.every(({appId}) => appSystem.lookup_app(`${appId}.desktop`)),
            () => files.filter(({appId}) => !appSystem.lookup_app(`${appId}.desktop`)).map(({appId}) => appId), 12000);
        const [maximized] = await openWindows(1);
        maximized.move_to_monitor(layout.primaryIndex);
        maximized.maximize();
        const workArea = () => layout.getWorkAreaForMonitor(layout.primaryIndex);
        const betweenBars = () => {
            const {x, width} = monitor();
            const y = allocatedBounds(panel).bottom;
            return {x, y, width, height: allocatedBounds(bar()).y - y};
        };
        await until('maximized frame and work area meet both bar edges exactly', () =>
            maximized.is_maximized() && maximized.get_monitor() === layout.primaryIndex &&
            sameRect(workArea(), betweenBars()) && sameRect(maximized.get_frame_rect(), betweenBars()),
        () => ({expected: betweenBars(), workArea: rectForLog(workArea()), frame: rectForLog(maximized.get_frame_rect())}));

        settings.set_string('bar-size', 'normal');
        await barsAt('normal baseline before switching sizes', 'normal');
        await until('normal taskbar row settles before counting handlers', rowSettled);
        await paintFrame();
        const logOffset = shellLogOffset();
        const switchWithDrawer = async (setting, size) => {
            const previous = bar();
            drawer.open(previous.launcher);
            await until(`drawer is open before switching to ${setting}`,
                () => drawer.isOpen && !drawer.isAnimating && drawer._actor.mapped);
            settings.set_string('bar-size', setting);
            await barsAt(`switching to ${setting} rebuilds the taskbar and applies ${size} sizes`, size, 'bottom', previous);
            await until(`switching to ${setting} closes the drawer`,
                () => !drawer.isOpen && !drawer.isAnimating && !drawer._actor.mapped);
        };
        // One warm-up round first: the drawer and the first compact build connect some handlers once, for good.
        await switchWithDrawer('compact', 'compact');
        await switchWithDrawer('normal', 'normal');
        await until('normal taskbar row settles after the warm-up round', rowSettled);
        await paintFrame();
        // Each size switch drops the overview built in advance. Both counts need the finished replacement, which holds its own handlers.
        const desks = await featureReady(ext, 'desks');
        const overview = desks._overview;
        const overviewBuilt = () => overview._prebuilt && !overview._prebuildWarmup.pending && !overview._retired.length &&
            overview._prebuilt.signature === overview._prebuildSignature();
        await until('overview built in advance before counting handlers', overviewBuilt, undefined, 15000);
        const before = handlerCounts();
        // End where the count started (Normal) so both counts see the same bar sizes.
        for (const [setting, size] of [['compact', 'compact'], ['auto', automatic], ['normal', 'normal']])
            await switchWithDrawer(setting, size);
        await until('normal taskbar row settles before recounting handlers', rowSettled);
        await paintFrame();
        await until('overview built in advance before recounting handlers', overviewBuilt, undefined, 15000);
        const after = handlerCounts();
        // A leak grows a count. Lazily built menus and tooltips can leave a count lower after a rebuild.
        check('compactMode: size switches add no handlers to the settings and Shell objects',
            before['Gio.Settings changed'] > 0 && Object.keys(before).every(key => after[key] <= before[key]),
            {before, after});
        const errors = shellErrorsSince(logOffset, /JS ERROR|CRITICAL|Can't update stage views/);
        check('compactMode: size round trip adds no Shell errors or stage-view warnings', errors.length === 0, errors);

        maximized.unmaximize();
        const windows = [maximized, ...await openWindows(2)];
        const appButton = () => bar().buttons.get(fixtures[0].id);
        if (shots) {
            settings.set_string('bar-size', 'normal');
            await barsAt('normal bottom bar for the reference shot', 'normal');
            await until('normal icon row is allocated', () => rowSettled() && indicatorReady(appButton()));
            await screenshot('normal-bottom', bar());
        }
        settings.set_string('bar-size', 'compact');
        await barsAt('compact icon-only bottom bar', 'compact');
        await until('compact icon-only running line is allocated', () => rowSettled() && indicatorReady(appButton()));
        const iconOnly = indicatorGeometry(appButton());
        await compactShots([['compact-bottom-icons', bar], ['compact-topbar', () => panel]]);

        const titleButtons = () => windows.map(window => bar()._windowButtons.get(window.get_stable_sequence()));
        const titlesReady = () => bar()?._showTitles && bar()._titleMode === 'labeled' &&
            rowSettled() && titleButtons().every((button, i) => shown(button) && indicatorReady(button) &&
                allocated(button._titleLabel) && button._titleLabel.text === fixtures[i].title);
        settings.set_boolean('taskbar-window-titles', true);
        await until('three labeled buttons are shown', titlesReady);
        const labels = titleButtons().map(button => ({height: button.allocation.get_height(), ...indicatorGeometry(button)}));
        check('compactMode: labeled buttons are 32 dp tall', labels.every(label => label.height === 32 * scale()), labels);
        check('compactMode: labeled running lines match the icon-only gap and clear the plate',
            iconOnly.edgeGap > 0 && iconOnly.plateGap > 0 && labels.every(({edgeGap, plateGap}) =>
                edgeGap > 0 && plateGap > 0 && Math.abs(edgeGap - iconOnly.edgeGap) <= 1), {iconOnly, labels});
        await compactShots([['compact-bottom-titles', bar]]);

        try {
            for (const factor of [1.25, 1.5]) {
                desktop.set_double('text-scaling-factor', factor);
                const {quickSettings} = panel.statusArea;
                const expectedHighlight = Math.round(20 * factor) * scale();
                const expectedPanel = expectedHighlight + 8 * scale();
                const highlightHeight = () => {
                    if (!allocated(quickSettings))
                        return null;
                    const node = quickSettings.get_theme_node();
                    return quickSettings.allocation.get_height() - node.get_border_width(St.Side.TOP) -
                        node.get_border_width(St.Side.BOTTOM);
                };
                await until(`Large Text ${factor} grows the compact top bar and highlight`, () =>
                    barsMatch('compact', 'bottom', factor) && panel.allocation.get_height() === expectedPanel &&
                    highlightHeight() === expectedHighlight,
                () => ({...barMetrics(), highlight: highlightHeight(), expectedHighlight, expectedPanel}));
                await until(`Large Text ${factor} keeps the labeled row allocated`, titlesReady);
                const panelLabels = [...mappedLabels(panel)].map(labelHeight);
                check(`compactMode: Large Text ${factor} panel labels fit their preferred heights`,
                    panelLabels.length > 0 && panelLabels.every(labelFits), panelLabels);
                const titles = titleButtons().map(button =>
                    ({...labelHeight(button._titleLabel), ellipsized: button.titleEllipsized}));
                check(`compactMode: Large Text ${factor} shows whole window titles`,
                    titles.every(title => labelFits(title) && !title.ellipsized), titles);
            }
        } finally {
            desktop.set_double('text-scaling-factor', 1);
        }
        await barsAt('compact bar returns to its default text height', 'compact');
        await until('compact titles settle at default text size', titlesReady);

        const rtlBar = bar();
        const direction = rtlBar.get_text_direction();
        const rowDirection = rtlBar.row.get_text_direction();
        const titleGeometryReady = () => titlesReady() && allocated(rtlBar.launcher);
        const rowGeometry = () => ({
            launcher: rectForLog(allocatedBounds(rtlBar.launcher)),
            titles: titleButtons().map(button => {
                const node = button.get_theme_node();
                const bounds = allocatedBounds(button);
                const plate = allocatedBounds(button._iconPlate);
                const label = allocatedBounds(button._titleLabel);
                return {button: rectForLog(bounds), left: node.get_padding(St.Side.LEFT),
                    right: node.get_padding(St.Side.RIGHT), plateRight: bounds.right - plate.right,
                    labelLeft: label.x - bounds.x, labelBeforePlate: label.right < plate.x};
            }),
        });
        const setDirection = (barDirection, titleDirection) => {
            rtlBar.set_text_direction(barDirection);
            rtlBar.row.set_text_direction(titleDirection);
            titleButtons().forEach(button => button.style_changed());
        };
        try {
            setDirection(Clutter.TextDirection.LTR, Clutter.TextDirection.LTR);
            await until('LTR title row is allocated before mirroring', titleGeometryReady);
            const ltr = rowGeometry();
            const mirrorAxis = 2 * monitor().x + monitor().width;
            const mirrorsX = (left, right) => Math.abs(left.x + right.x + right.width - mirrorAxis) <= 1 &&
                Math.abs(left.width - right.width) <= 1;
            setDirection(Clutter.TextDirection.RTL, Clutter.TextDirection.RTL);
            await until('RTL mirrors the launcher, title row and compact padding', () => {
                if (!titleGeometryReady())
                    return false;
                const rtl = rowGeometry();
                const s = scale();
                return Math.abs(monitor().x + monitor().width - rtl.launcher.x - rtl.launcher.width - 8 * s) <= 1 &&
                    mirrorsX(ltr.launcher, rtl.launcher) && rtl.titles.every((title, i) =>
                        mirrorsX(ltr.titles[i].button, title.button) && ltr.titles[i].left === 2 * s &&
                        ltr.titles[i].right === 12 * s && title.left === 12 * s && title.right === 2 * s &&
                        Math.abs(title.plateRight - 2 * s) <= 1 && Math.abs(title.labelLeft - 12 * s) <= 1 &&
                        title.labelBeforePlate);
            }, () => ({ltr, rtl: titleGeometryReady() ? rowGeometry() : null, scale: scale()}));
        } finally {
            setDirection(direction, rowDirection);
        }
        await paintFrame();
        await until('titles settle after restoring text direction', titlesReady);

        const plate = allocatedBounds(titleButtons()[0]._iconPlate);
        const target = Object.fromEntries(RECT_FIELDS.map(key => [key, Math.round(plate[key])]));
        const [hasIcon, geometry] = maximized.get_icon_geometry();
        maximized.minimize();
        await until('minimize targets the exact 28 dp plate with position within 1 px', () => {
            const [valid, rect] = maximized.get_icon_geometry();
            const size = 28 * scale();
            // Only the target set at minimize counts: the probe's RTL round trip (never done at runtime) leaves
            // the earlier target mirrored until the taskbar refreshes it on minimize.
            return maximized.minimized && hasIcon && valid && [target, rect].every(({width, height}) =>
                width === size && height === size) && nearPosition(rect, target);
        }, () => ({plate: target, before: hasIcon && rectForLog(geometry),
            after: maximized.get_icon_geometry()[0] && rectForLog(maximized.get_icon_geometry()[1])}));

        if (automatic === 'normal') {
            settings.set_string('bar-size', 'auto');
            await barsAt('Automatic starts the fill check with normal bars', 'normal');
            await until('Automatic starts the fill check with three titles and no overflow',
                () => titlesReady() && !bar()._overflow.mapped && sameRect(workArea(), betweenBars()));
        }
        const fillArea = rectForLog(workArea());
        const fillSize = automatic === 'normal' ? 'normal' : 'compact';
        const checkFillGeometry = state => {
            const area = rectForLog(workArea());
            check(`compactMode: ${state} keeps the ${fillSize} bars and work area unchanged`,
                barsMatch(fillSize, 'bottom', 1) && sameRect(fillArea, area),
                {...barMetrics(), before: fillArea, after: area});
        };
        while (bar()._titleMode === 'labeled' && fixtures.length < count) {
            const [window] = await openWindows(1);
            await until('new window participates in the title fit', () => rowSettled() &&
                bar()._windowButtons.has(window.get_stable_sequence()));
        }
        await until('crowded titles combine into app icons before overflow', () => bar()._titleMode === 'combined' &&
            !bar()._overflow.mapped && titleButtons().every(button => !button.mapped) &&
            fixtures.every(({id}) => shown(bar().buttons.get(id))),
        () => ({apps: fixtures.length, mode: bar()._titleMode, capacity: bar()._overflowCapacity}));
        checkFillGeometry('combining titles');

        // Add one more app than the icon row can hold, a few clients at a time.
        const overflowCount = Math.min(count, fixtures.length + bar()._overflowCapacity - bar()._orderedApps.length + 1);
        while (fixtures.length < overflowCount)
            await openWindows(Math.min(5, overflowCount - fixtures.length));
        await until('more app windows show the overflow button while combined', () => rowSettled() &&
            bar()._titleMode === 'combined' && allocated(bar()._overflow) && bar()._hiddenApps.length > 0,
        () => ({apps: fixtures.length, capacity: bar()._overflowCapacity, hidden: bar()._hiddenApps.length}));
        checkFillGeometry('overflowing app icons');
        await stopWindows(3);

        settings.set_string('bar-size', 'compact');
        for (const edge of ['left', 'right']) {
            settings.set_string('taskbar-position', edge);
            await barsAt(`${edge} bar is 36 dp thick`, 'compact', edge);
            const pills = () => [bar().launcher.child, bar().phone.child.get_last_child()];
            const state = () => ({bar: allocatedBounds(bar()), pills: pills().map(allocatedBounds)});
            await until(`${edge} launcher and Phone Link pills fit inside the bar`, () => {
                if (!pills().every(allocated))
                    return false;
                const {bar: bounds, pills: pillBounds} = state();
                return pillBounds.every(pill => pill.width > 0 && pill.height > 0 &&
                    pill.x >= bounds.x && pill.right <= bounds.right && pill.y >= bounds.y && pill.bottom <= bounds.bottom);
            }, state);
            if (edge === 'left')
                await screenshot('compact-left', bar());
        }
        settings.set_string('taskbar-position', 'bottom');
        await barsAt('compact bottom bars before locking', 'compact');
        await taskbarInputReady(check, 'compactMode lock');
        try {
            shield.lock(false);
            await paintFrame();
            await until('unlock-dialog shows the compact 28 dp panel', () => shield.locked && shield._dialog &&
                Main.sessionMode.currentMode === 'unlock-dialog' && allocated(panel) &&
                panel.has_style_class_name('andromeda-compact') && panel.allocation.get_height() === 28 * scale(),
            () => ({mode: Main.sessionMode.currentMode, locked: shield.locked, ...barMetrics()}));
        } finally {
            if (shield.locked || shield._dialog)
                shield.deactivate(false);
            await taskbarInputReady(check, 'compactMode unlock');
        }
        await featureReady(ext);
        await barsAt('both user bars stay compact after unlocking', 'compact');
    } finally {
        try {
            features.get('app-drawer')?.close(false);
            await stopWindows();
        } finally {
            for (const [store, key, value] of saved)
                value ? store.set_value(key, value) : store.reset(key);
            try {
                for (const {file} of files) {
                    if (file.query_exists(null))
                        file.delete(null);
                }
            } finally {
                await restoreScale?.();
            }
            await featureReady(ext);
            await paintFrame();
            const setting = settings.get_string('bar-size');
            const size = setting === 'auto' ? automaticSize(monitor().height) : setting;
            const edge = settings.get_string('taskbar-position');
            await until('restored bar size and edge settle', () => barsMatch(size, edge, desktop.get_double('text-scaling-factor')),
                barMetrics);
        }
    }
}

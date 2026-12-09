import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {QuickMenuToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {shellErrorLines} from './probe-ext/shellLog.js';

// These are user-session regressions. No Phone Link / Quick Share fixtures or services.
const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
const pointerDevice = () => global.stage.context.get_backend().get_default_seat()
    .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
const move = (pointer, x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
const restore = (settings, saved) => {
    for (const [key, value] of saved)
        settings.set_value(key, value);
};

async function ready(check, name, predicate, {poll}, timeout = 4000) {
    const ok = await poll(predicate, timeout, 20);
    check(name, ok);
    // Dependent checks cannot safely run against missing actors, even with PROBE_CONTINUE.
    if (!ok)
        throw new Error(name);
}

async function closeMenus(ext, {wait, poll}) {
    Main.overview.hide();
    Main.panel.statusArea.quickSettings.menu.close({animate: false});
    Main.panel.statusArea.dateMenu.menu.close({animate: false});
    ext.stateObj._features.get('quick-settings')?._pill?.button.menu.close({animate: false});
    for (const actor of Main.layoutManager._backgroundGroup.get_children())
        actor._backgroundMenu?.close({animate: false});
    const taskbar = ext.stateObj._features.get('taskbar');
    taskbar?.closeMenus();
    taskbar?.hideTooltip?.();
    taskbar?._previews?.dismiss?.();
    await wait(350); // Deferred stock restoration must finish before the next surface.
    if (!await poll(() => !Main.overview.visible && !Main.overview.animationInProgress, 4000, 20))
        throw new Error('recent features: overview did not release its surface');
}

export async function largeText(ext, check, api) {
    const {wait, paintFrame, shot, mode, log} = api;
    const factor = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).get_double('text-scaling-factor');
    if (factor === 1) {
        log('largeText: SKIP text-scaling-factor=1');
        return;
    }
    await closeMenus(ext, api);
    const settings = ext.stateObj._settings;
    const saved = [['taskbar-always-show', settings.get_value('taskbar-always-show')]];
    const pointer = pointerDevice(), savedPointer = global.get_pointer().slice(0, 2);
    const modal = Main.modalCount;
    const calendar = ext.stateObj._features.get('calendar');
    const subtitle = ext.stateObj._features.get('quick-settings')?._quickNote?.tile?._subtitle;
    let child = null, window = null, button = null;
    const inspect = (surface, root) => {
        const qsLabels = new Set([...ext.stateObj._features.get('quick-settings')._tiles.keys()]
            .flatMap(item => {
                const contents = item instanceof QuickMenuToggle ? item._box.get_first_child() : item;
                return [contents._title, contents._subtitle];
            }));
        const labels = walk(root).filter(actor => actor instanceof St.Label && actor.mapped &&
            actor.get_paint_opacity() > 0 && actor.text);
        const bad = [];
        for (const label of labels) {
            const box = label.allocation;
            const width = box.get_width(), height = box.get_height();
            const [min, natural] = label.get_preferred_width(-1);
            const preferredHeight = label.get_preferred_height(width)[1];
            // Explicit ellipsize sites: QS tile labels, calendar._label(), Quick Note,
            // and taskbarPreviews' title/name. St.Label's default alone is no exception.
            const configured = label === subtitle ||
                (surface === 'quick-settings' && qsLabels.has(label)) ||
                (surface === 'date-menu' && calendar?._panel.contains(label) && !calendar._calendar.contains(label)) ||
                label.has_style_class_name('andromeda-taskbar-window-title') ||
                label.has_style_class_name('andromeda-taskbar-previews-name');
            const ellipsize = configured && label.clutter_text.ellipsize !== Pango.EllipsizeMode.NONE;
            // Wrapped text may request less width, but still needs the full wrapped height.
            const preferredWidth = ellipsize || label.clutter_text.line_wrap ? min : natural;
            if (width + 1 < preferredWidth || height + 1 < preferredHeight ||
                (label.clutter_text.get_layout().is_ellipsized() && !ellipsize))
                bad.push({text: label.text, width, height, min, natural, preferredHeight, ellipsize});
        }
        check(`largeText: ${surface} labels fit preferred size`, labels.length > 0 && !bad.length,
            {factor, labels: labels.length, bad});
    };
    try {
        settings.set_boolean('taskbar-always-show', true);
        for (const [name, menu] of [
            ['quick-settings', Main.panel.statusArea.quickSettings.menu],
            ['date-menu', Main.panel.statusArea.dateMenu.menu],
            ['desktop-menu', Main.layoutManager._backgroundGroup.get_children()
                .find(actor => actor._backgroundMenu && actor.visible)?._backgroundMenu],
        ]) {
            check(`largeText: ${name} available`, !!menu);
            if (!menu) continue;
            try {
                const monitor = Main.layoutManager.primaryMonitor;
                Main.layoutManager.setDummyCursorGeometry(monitor.x + monitor.width / 3,
                    monitor.y + monitor.height / 3, 0, 0);
                menu.open({animate: false});
                await wait(700);
                await paintFrame();
                if (mode === 'shots') await shot(`large-text-${name}`, menu._boxPointer);
                inspect(name, menu.box);
            } finally {
                menu.close({animate: false});
                await wait(350);
            }
        }
        // Use the taskbar step's real GTK client and hover path, including its delay.
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (display) launcher.setenv('WAYLAND_DISPLAY', display, true);
        launcher.unsetenv('DISPLAY');
        child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`,
            'org.gnome.AndromedaLargeTextProbe']);
        await ready(check, 'largeText: preview client mapped', () => {
            window = global.display.list_all_windows().find(w => w.get_pid() === Number(child.get_identifier()));
            return window?.get_compositor_private()?.mapped;
        }, api, 8000);
        const taskbar = ext.stateObj._features.get('taskbar');
        await ready(check, 'largeText: running taskbar button available', () => {
            const app = Shell.WindowTracker.get_default().get_window_app(window);
            button = taskbar._bars.flatMap(bar => [...bar.buttons.values()]).find(b => b.app === app && b.mapped);
            return !!button;
        }, api);
        move(pointer, global.stage.width / 2, global.stage.height / 2);
        await wait(100);
        const [x, y] = button.get_transformed_position();
        move(pointer, x + button.width / 2, y + button.height / 2);
        await ready(check, 'largeText: hover preview open', () => taskbar._previews.visible &&
            taskbar._previews.button === button && taskbar._previews.opacity === 255 &&
            taskbar._previews.scale_x === 1 && taskbar._previews.translation_y === 0, api);
        await paintFrame();
        if (mode === 'shots') await shot('large-text-taskbar-preview', taskbar._previews);
        inspect('taskbar-preview', taskbar._previews);
    } finally {
        // Dismiss before destroying the preview's client, including early assertion failures.
        const taskbar = ext.stateObj._features.get('taskbar');
        taskbar?.hideTooltip?.();
        taskbar?._previews?.dismiss?.();
        if (child) {
            const pid = Number(child.get_identifier());
            child.force_exit();
            await new Promise(resolve => child.wait_async(null, (process, result) => {
                process.wait_finish(result); resolve();
            }));
            await api.poll(() => !global.display.list_all_windows().some(w =>
                w.get_pid() === pid), 4000, 20);
        }
        restore(settings, saved);
        move(pointer, ...savedPointer);
        await closeMenus(ext, api);
        check('largeText: cleanup releases menus and modal grabs', Main.modalCount === modal,
            {baseline: modal, actual: Main.modalCount, overview: Main.overview.visible});
    }
}

export async function previewHoverStable(ext, check, api) {
    const {wait, paintFrame, motionPreferenceSettled} = api;
    await closeMenus(ext, api);
    await motionPreferenceSettled(ext);
    const settings = ext.stateObj._settings;
    const taskbar = ext.stateObj._features.get('taskbar');
    const previews = taskbar._previews;
    const desktopSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const motionSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const savedAlwaysShow = settings.get_value('taskbar-always-show');
    const savedAnimations = desktopSettings.get_value('enable-animations');
    const savedMotion = motionSettings.get_value('reduced-motion');
    const animation = St.Settings.get();
    const savedSlowdown = animation.slow_down_factor;
    const pointer = pointerDevice(), savedPointer = global.get_pointer().slice(0, 2);
    const injections = new InjectionManager();
    const rebuilds = [];
    let child = null, pid = null, windows, button;
    const clientWindows = () => global.display.list_all_windows().filter(w => w.get_pid() === pid);
    const contentFor = index => previews._cards[index]?.get_child().get_last_child();
    const hoveringCard = index => previews._pointerInside && previews._cards[index]?.get_parent()?.hover;
    const sample = () => ({y: previews.y, height: previews.height,
        contentY: contentFor(0)?.get_transformed_position()[1]});
    const moveOntoCard = async index => {
        const [startX, startY] = global.get_pointer();
        for (let i = 1; i <= 8; i++) {
            // A regression can replace the cards between pointer events.
            const content = contentFor(index);
            if (!content?.mapped)
                return;
            const [x, y] = content.get_transformed_position();
            const fraction = i / 8;
            move(pointer, startX + (x + content.width / 2 - startX) * fraction,
                startY + (y + content.height / 2 - startY) * fraction);
            await wait(16);
        }
    };
    try {
        settings.set_boolean('taskbar-always-show', true);
        motionSettings.set_string('reduced-motion', 'no-preference');
        desktopSettings.set_boolean('enable-animations', true);
        animation.slow_down_factor = 1;
        await ready(check, 'previewHoverStable: animations enabled', () =>
            animation.enable_animations && animation.reducedMotion !== St.ReducedMotion.REDUCE, api);

        move(pointer, global.stage.width / 2, global.stage.height / 3);
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (display) launcher.setenv('WAYLAND_DISPLAY', display, true);
        launcher.unsetenv('DISPLAY');
        child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`,
            'org.gnome.AndromedaPreviewHoverProbe', '--windows=2',
            '--title=A long window title that does not fit in the taskbar preview card']);
        pid = Number(child.get_identifier());
        await ready(check, 'previewHoverStable: two client windows mapped', () => {
            windows = clientWindows().filter(w => w.get_compositor_private()?.mapped);
            return windows.length === 2;
        }, api, 8000);
        const tracker = Shell.WindowTracker.get_default();
        await ready(check, 'previewHoverStable: one taskbar button for both windows', () => {
            const app = tracker.get_window_app(windows[0]);
            if (!app || tracker.get_window_app(windows[1]) !== app)
                return false;
            button = taskbar._bars.flatMap(bar => [...bar.buttons.values()]).find(b => b.app === app && b.mapped);
            return !!button;
        }, api);
        await wait(300);
        injections.overrideMethod(previews, '_rebuild', original => function (...args) {
            const mapped = this.mapped;
            const result = original.apply(this, args);
            rebuilds.push({mapped, height: this.height});
            return result;
        });
        const [x, y] = button.get_transformed_position();
        move(pointer, x + button.width / 2, y + button.height / 2);
        await ready(check, 'previewHoverStable: both cards open and settled', () =>
            previews.mapped && previews.button === button && previews._cards.length === 2 &&
            previews.opacity === 255 && previews.scale_x === 1 && previews.scale_y === 1 &&
            previews.translation_x === 0 && previews.translation_y === 0 && !previews._syncId, api);
        await paintFrame();
        const settledHeight = previews.height;
        const openingBuilds = rebuilds.length;
        // Compare against a mapped measurement even when opening queues no rebuild.
        previews._queueSync();
        await ready(check, 'previewHoverStable: mapped preview remeasured', () => rebuilds.length > openingBuilds, api);
        await paintFrame();
        const first = rebuilds[0], mapped = rebuilds.at(-1);
        check('previewHoverStable: first build matches the settled and mapped heights',
            first?.mapped === false && mapped.mapped && first.height === settledHeight && first.height === mapped.height,
            {first, settledHeight, mapped});

        const before = sample(), beforeCount = rebuilds.length;
        const sameGeometry = state => state.y === before.y && state.height === before.height &&
            state.contentY === before.contentY;
        await moveOntoCard(0);
        const samples = [];
        let panned = false;
        for (let i = 0; i < 6; i++) {
            await wait(150);
            samples.push(sample());
            panned ||= Boolean(previews._cards[0]?._titleLabel.translation_x);
        }
        check('previewHoverStable: first card stays fixed as its title pans',
            hoveringCard(0) && panned && rebuilds.length === beforeCount && samples.every(sameGeometry),
            {hover: hoveringCard(0), panned, before, samples, beforeCount, rebuildCount: rebuilds.length});

        await moveOntoCard(1);
        await wait(150);
        const after = sample();
        check('previewHoverStable: moving across both cards keeps the preview fixed',
            hoveringCard(1) && rebuilds.length === beforeCount && sameGeometry(after),
            {hover: hoveringCard(1), before, after, beforeCount, rebuildCount: rebuilds.length});
    } finally {
        injections.clear();
        try {
            taskbar.hideTooltip();
            previews.dismiss();
            if (child) {
                child.force_exit();
                await new Promise(resolve => child.wait_async(null, (process, result) => {
                    process.wait_finish(result); resolve();
                }));
                await ready(check, 'previewHoverStable: fixture windows removed', () =>
                    clientWindows().length === 0, api);
            }
        } finally {
            animation.slow_down_factor = savedSlowdown;
            desktopSettings.set_value('enable-animations', savedAnimations);
            motionSettings.set_value('reduced-motion', savedMotion);
            settings.set_value('taskbar-always-show', savedAlwaysShow);
            move(pointer, ...savedPointer);
            await closeMenus(ext, api);
        }
    }
}

// Called with media()'s two exported MPRIS names, before its usual checks.
export async function mediaScroll(ext, check, api) {
    const {wait, poll, paintFrame, shot, mode, shellLogOffset, readShellLogSince} = api;
    const pill = ext.stateObj._features.get('quick-settings')._pill;
    const carousel = pill._carousel;
    const pointer = pointerDevice(), savedPointer = global.get_pointer().slice(0, 2);
    const offset = shellLogOffset();
    const natural = new Gio.Settings({schema_id: 'org.gnome.desktop.peripherals.touchpad'})
        .get_boolean('natural-scroll') ? 1 : -1;
    const send = (dx, dy, flags = Clutter.ScrollFinishFlags.NONE) =>
        pointer.notify_scroll_continuous(GLib.get_monotonic_time(), dx * natural, dy * natural,
            Clutter.ScrollSource.FINGER, flags);
    const injections = new InjectionManager();
    let sampleScroll = null;
    try {
        await closeMenus(ext, api);
        pill.button.menu.open({animate: false});
        await wait(600);
        check('media-scroll: two MPRIS cards mapped', pill._cards.size >= 2 && carousel.mapped);
        injections.overrideMethod(carousel, '_syncPosition', original => function () {
            original.call(this);
            sampleScroll?.({position: this._position, selectedIndex: this.selectedIndex,
                scrolling: this._scrolling, sliding: !!this._timeline});
        });
        for (const axis of ['vertical', 'horizontal']) {
            carousel.select(0, false);
            await paintFrame();
            const hero = [...pill._cards.values()][0].actor;
            const [x, y] = hero.get_transformed_position();
            move(pointer, x + hero.width / 2, y + hero.height / 2);
            await wait(80);
            const start = carousel._position;
            // Virtual deltas are pixels; Mutter converts to touchpad units (/10).
            // First 24 px must move immediately, well before the old fixed-slide threshold.
            const horizontal = axis === 'horizontal';
            const delta = () => send(horizontal ? 24 : 0, horizontal ? 0 : 24);
            const finish = () => send(0, 0, horizontal
                ? Clutter.ScrollFinishFlags.HORIZONTAL : Clutter.ScrollFinishFlags.VERTICAL);
            const travel = 24 / 200; // ITEM_TRAVEL: 200 logical px per card.
            const matches = (sample, expected) => sample?.scrolling && !sample.sliding &&
                Math.abs(sample.position - expected) < 0.001 && sample.selectedIndex === Math.round(expected);
            const end = start + 6 * travel;
            let first = null, last = null;
            // Sample on delivery and queue the rest of the gesture immediately.
            // Timer sleeps between synthetic events can expire the 150 ms fallback.
            sampleScroll = sample => {
                if (!first) {
                    first = sample;
                    for (let i = 0; i < 5; i++)
                        delta();
                } else if (!sample.scrolling || sample.position >= end - 0.001) {
                    last = sample;
                    sampleScroll = null;
                    finish();
                }
            };
            delta();
            if (!await poll(() => last !== null)) {
                sampleScroll = null;
                finish();
            }
            check(`media-scroll: ${axis} follows first finger delta`, matches(first, start + travel),
                {start, first, expected: start + travel});
            check(`media-scroll: ${axis} keeps following fingers`, matches(last, end),
                {first, last, expected: end});
            await ready(check, `media-scroll: ${axis} settles on next card`, () => !carousel._scrolling &&
                !carousel._scrollTimeout && !carousel._timeline && carousel.selectedIndex === 1 &&
                Math.abs(carousel._position - 1) < 0.001, api);
            if (mode === 'shots') await shot(`media-scroll-${axis}`, pill.button.menu._boxPointer);
        }
    } finally {
        injections.clear();
        send(0, 0, Clutter.ScrollFinishFlags.HORIZONTAL | Clutter.ScrollFinishFlags.VERTICAL);
        pill.button.menu.close({animate: false});
        carousel.select(0, false);
        move(pointer, ...savedPointer);
        await wait(400);
    }
    const journal = readShellLogSince(offset);
    const errors = shellErrorLines(journal, /Can't update stage views|CRITICAL/);
    check('media-scroll: journal has no stage-view warnings or CRITICALs', !errors.length, errors);
}

// Swap just the host's store, preserving the shared user-session probe store and notes.
async function desktopFixture(ext, check, api, name, run) {
    const settings = ext.stateObj._settings;
    const keys = ['desktop-icons-enabled', 'desktop-widgets-enabled', 'desktop-drives-enabled'];
    const saved = keys.map(key => [key, settings.get_value(key)]);
    let feature = null, store = null, fixture = null;
    await closeMenus(ext, api);
    const modal = Main.modalCount;
    try {
        settings.set_boolean('desktop-icons-enabled', true);
        settings.set_boolean('desktop-widgets-enabled', true);
        settings.set_boolean('desktop-drives-enabled', false);
        feature = await api.featureReady(ext, 'desktop');
        await feature.ready;
        await ready(check, `${name}: desktop ready`, () => feature._ready && !Main.overview.visible &&
            !feature._scanning && !feature._scanIdle, api);
        const {DesktopStore} = await import(`file://${ext.path}/lib/desktopStore.js`);
        fixture = new DesktopStore(Gio.File.new_for_path(`${api.out}/${name}-desktop.json`));
        // Do not load/seed a default layout; every item belongs to this step.
        fixture.grid = 3;
        store = feature._store;
        feature._clearWidgetMotion();
        feature._store = fixture;
        feature._changed();
        await api.paintFrame();
        await api.paintFrame();
        await run(feature);
    } finally {
        if (feature && store) {
            for (const dialog of [...feature._dialogs]) dialog.destroy();
            for (const menu of feature._menus) menu.close({animate: false});
            feature.endWidgetPreviewDrag(true, true);
            feature.cancelDrag();
            feature.endResize(true);
            feature._clearWidgetMotion();
            feature._dismissSnackbar();
            feature.select(null);
            fixture.items = [];
            feature._changed();
            await api.paintFrame();
            feature._store = store;
            feature._changed();
            await fixture.flush();
        }
        restore(settings, saved);
        await closeMenus(ext, api);
        check(`${name}: cleanup releases dialogs and modal grabs`, Main.modalCount === modal &&
            (!feature || !feature._dialogs.size) && (!store || feature._store === store),
        {baseline: modal, actual: Main.modalCount, dialogs: feature?._dialogs.size ?? 0,
            storeRestored: !store || feature._store === store, overview: Main.overview.visible});
    }
}

async function addWidget(feature, definition, check, name, api, config = {}) {
    check(`${name}: adds ${definition.kind}`, feature.addWidget(definition, config));
    const item = feature._store.items.at(-1);
    await ready(check, `${name}: ${definition.kind} mapped`, () => !feature._widgetAdd &&
        feature._actors.get(item)?._content?.mapped, api);
    return item;
}

function checkWidgetLabels(card, name, check) {
    if (!card.mapped || !card.has_allocation()) {
        check(`widgetLargeText: ${name} allocated`, false);
        return;
    }
    const bounds = actor => {
        const [x, y] = actor.get_transformed_position();
        const [width, height] = actor.get_transformed_size();
        return {x, y, right: x + width, bottom: y + height};
    };
    const box = bounds(card);
    const bad = [];
    let labels = 0;
    const inspect = (actor, viewport = null) => {
        if (!actor.mapped) return;
        // Some widgets drop optional rows by explicitly clipping them away.
        if (actor.has_clip && actor.get_clip().slice(2).some(size => size <= 0)) return;
        if (actor instanceof St.ScrollView) {
            const clip = bounds(actor);
            viewport = viewport ? {y: Math.max(viewport.y, clip.y), bottom: Math.min(viewport.bottom, clip.bottom)} : clip;
        }
        if (actor instanceof St.Label) {
            labels++;
            if (!actor.has_allocation() || !actor.clutter_text.has_allocation()) {
                bad.push({text: actor.text, unallocated: true});
                return;
            }
            const raw = bounds(actor);
            // ScrollView keeps its rows mapped so they can scroll into view.
            // Apply the vertical viewport clip before testing the painted box.
            const y = viewport ? Math.max(raw.y, viewport.y) : raw.y;
            const bottom = viewport ? Math.min(raw.bottom, viewport.bottom) : raw.bottom;
            const text = actor.clutter_text;
            const scale = text.get_resource_scale();
            const [layoutWidth, layoutHeight] = text.get_layout().get_pixel_size().map(size => size / scale);
            const width = text.allocation.get_width(), height = text.allocation.get_height();
            const overflow = text.text && (layoutHeight > height + 1 ||
                (layoutWidth > width + 1 && text.ellipsize === Pango.EllipsizeMode.NONE));
            if (!Object.values(raw).every(Number.isFinite) || raw.x < box.x - 1 || raw.right > box.right + 1 ||
                (y <= bottom && (y < box.y - 1 || bottom > box.bottom + 1)) || overflow)
                bad.push({text: actor.text, raw, viewport, scale, layoutWidth, layoutHeight, width, height, ellipsize: text.ellipsize});
        }
        for (const child of actor.get_children()) inspect(child, viewport);
    };
    inspect(card);
    check(`widgetLargeText: ${name} labels fit`, !bad.length, {box, labels, bad}, true);
}

export async function widgetLargeText(ext, check, api) {
    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const key = 'text-scaling-factor', factor = settings.get_double(key);
    if (factor === 1) {
        api.log('widgetLargeText: SKIP text-scaling-factor=1');
        return;
    }
    const {WIDGETS, CLOCK_FACES, widgetDefinition} = await import(`file://${ext.path}/lib/desktopWidgets.js`);
    const theme = St.ThemeContext.get_for_stage(global.stage);
    const settle = async () => {
        await api.paintFrame();
        await api.wait(80);
        await api.paintFrame();
    };
    await desktopFixture(ext, check, api, 'widgetLargeText', async feature => {
        async function measureFont(getLabel) {
            // Change only the probe's private keyfile and allow St's DPI/theme
            // notification to arrive before measuring either font.
            check('widgetLargeText: isolated text settings', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
            if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile') return;
            const saved = settings.get_user_value(key), resolution = theme.get_resolution();
            const fontSize = () => getLabel()?.get_theme_node().get_font().get_size();
            const scaled = fontSize();
            try {
                settings.set_double(key, 1);
                await ready(check, 'widgetLargeText: text-1 theme settled', () =>
                    Math.abs(theme.get_resolution() - resolution / factor) < 1 && getLabel()?.mapped, api);
                await settle();
                const baseline = fontSize(), ratio = scaled / baseline;
                check('widgetLargeText: calendar weekday font follows text scale',
                    Math.abs(ratio - factor) < 0.04, {baseline, scaled, ratio, factor}, true);
            } finally {
                if (saved) settings.set_value(key, saved);
                else settings.reset(key);
                await ready(check, 'widgetLargeText: requested text scale restored', () =>
                    Math.abs(theme.get_resolution() - resolution) < 1, api);
                await settle();
            }
        }

        const store = feature._store;
        const note = store.createNote(), checklist = store.createNote(true);
        const firstLine = 'First line\r\n', secondLine = 'Second line';
        const checklistText = `${firstLine}${secondLine}\nThird line\u2029Fourth line`;
        const checklistSpan = {start: 2 + firstLine.length, end: 2 + firstLine.length + secondLine.length, style: 'bold'};
        store.updateNote(note.id, {title: 'Large text sample', text: 'A longer note excerpt that wraps across several lines.'});
        store.updateNote(checklist.id, {title: 'Large text checklist',
            checklist: [{id: 'item', checked: false, text: checklistText}], spans: [checklistSpan]});
        const configs = {
            note: {noteId: note.id},
            fly: {squashed: [{x: 120, y: 120, angle: 0, monitor: Main.layoutManager.primaryIndex}]},
        };
        const cases = WIDGETS.map(definition => [definition, definition.kind, configs[definition.kind] ?? {}]);
        const analog = widgetDefinition('clock-analog');
        for (const face of CLOCK_FACES.slice(1))
            cases.push([analog, `clock-analog/${face}`, {face}]);
        cases.push([widgetDefinition('note'), 'checklist', {noteId: checklist.id}]);
        for (const [definition, name, config] of cases) {
            try {
                const item = await addWidget(feature, definition, check, 'widgetLargeText', api, config);
                const card = () => feature._actors.get(item)?._content;
                for (const [size, spans] of [['default', definition.spans], ['minimum', definition.minSpans]]) {
                    if (item.w !== spans[0] || item.h !== spans[1]) {
                        [item.w, item.h] = spans;
                        feature._changed(item);
                    }
                    await settle();
                    // A compact note hides its header from an idle after allocation,
                    // which invalidates that allocation and needs another layout.
                    await ready(check, `widgetLargeText: ${name} ${size} mapped`, () => {
                        const current = card();
                        return current?.mapped && current.has_allocation() && !current._headerIdle && !current._draftIdle;
                    }, api);
                    if (name === 'disk-space')
                        await ready(check, 'widgetLargeText: disk sample ready', () =>
                            card()?._cards.length > 0 && card().has_allocation(), api);
                    checkWidgetLabels(card(), `${name} ${size} ${spans.join('x')}`, check);
                    if (name === 'calendar' && size === 'default')
                        await measureFont(() => card()?._weekday);
                    if (name === 'at-a-glance' && size === 'default') {
                        const day = card()._day;
                        check('widgetLargeText: At a Glance date fits at its default span',
                            day.mapped && !!day.text && !day.clutter_text.get_layout().is_ellipsized(), {date: day.text});
                    }
                    if (name === 'checklist' && size === 'default') {
                        const editor = card()._checkRows.get('item')._editor;
                        const text = editor.entry.clutter_text;
                        editor.beginEditing();
                        check('widgetLargeText: checklist editing restores hard breaks and formatting',
                            text.editable && text.text === checklistText && text.attributes.get_attributes().some(attr =>
                                attr.start_index === firstLine.length && attr.end_index === firstLine.length + secondLine.length));
                        editor.endEditing();
                        await settle();
                        const layout = text.get_layout();
                        const lines = layout.get_line_count();
                        const ellipsized = layout.is_ellipsized();
                        const preview = layout.get_text();
                        const previewEllipsis = preview.endsWith('…');
                        const resourceScale = text.get_resource_scale();
                        const height = layout.get_pixel_size()[1] / resourceScale;
                        const allocationHeight = text.allocation.get_height();
                        const allocationWidth = text.allocation.get_width();
                        const {editable, mapped} = text;
                        const storedTextUnchanged = store.notes.get(checklist.id).checklist[0].text === checklistText;
                        const keptFirstTwoLines = preview.replace(/…$/u, '') === `First line\u2060\u2028${secondLine}`;
                        check('widgetLargeText: checklist hard breaks ellipsize to two lines after editing',
                            mapped && !editable && lines === 2 && (ellipsized || previewEllipsis) &&
                            height <= allocationHeight + 1 && storedTextUnchanged && keptFirstTwoLines,
                            {lines, ellipsized, previewEllipsis, height, allocationHeight, allocationWidth, resourceScale,
                                editable, mapped, storedTextUnchanged, keptFirstTwoLines}, true);
                    }
                }
            } finally {
                feature.select(null);
                store.items = [];
                feature._changed();
                await api.paintFrame();
            }
        }

        // Exercise data-rich previews even with no live MPRIS player, calendar
        // service or address book. Focus lives in a panel, outside the desktop grid.
        const {DeclarativeWidget} = await import(`file://${ext.path}/lib/widgets/declarative.js`);
        const {parseLayout} = await import(`file://${ext.path}/lib/widgets/declarativeModel.js`);
        const {FocusPanel} = await import(`file://${ext.path}/features/focus/panel.js`);
        const sdk = {kind: 'x:com.andromeda.probe.LargeText', spans: [2, 2], minSpans: [2, 1], document: parseLayout({
            format: 1, layouts: {'2x1': {type: 'text', style: 'body', maxLines: 2,
                text: 'SDK widget\nSecond line\nThird line\nFourth line'}},
        })};
        const previews = ['now-playing', 'volume-mixer', 'quick-toggles', 'up-next', 'contact', 'contacts-favorites', 'disk-space']
            .map(kind => widgetDefinition(kind));
        const today = new Date();
        const contacts = [{id: 'large-text', name: 'Alexandra Very Long Contact Name', favorite: true,
            phone: '+1555010100', birthday: {month: today.getMonth() + 1, day: today.getDate()}}];
        const contactsSource = {records: contacts, available: true, ref(callback) { callback(); return () => {}; }};
        const s = theme.scale_factor, board = new St.Widget({layout_manager: new Clutter.FixedLayout()});
        board.add_accessible_state(Atk.StateType.HORIZONTAL);
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        board.set_position(area.x + 24 * s, area.y + 24 * s);
        Main.uiGroup.add_child(board);
        try {
            const focus = await api.featureReady(ext, 'focus');
            for (const width of [344, 288]) {
                const view = new FocusPanel(focus, {title: true});
                view.width = width * s;
                board.add_child(view);
                try {
                    await settle();
                    checkWidgetLabels(view, `Focus panel ${width}dp`, check);
                } finally { view.destroy(); }
            }
            for (const definition of [...previews, sdk]) {
                const sizes = [definition.spans, definition.minSpans];
                if (definition.kind === 'quick-toggles') sizes.push([4, 2]); // The two-row card shows captions.
                for (const [w, h] of sizes) {
                    const context = {preview: true, noteItem: {w, h}, contactsSource, uriHandler: () => true};
                    const view = definition === sdk ? new DeclarativeWidget({...context, definition}) : definition.create(context);
                    board.add_child(view);
                    try {
                        if (definition.kind === 'now-playing') {
                            view._sample.trackTitle = 'A long track title that wraps when the text is larger';
                            view._sync();
                        }
                        view.set_size((104 * w - 24) * s, (104 * h - 24) * s);
                        await settle();
                        checkWidgetLabels(view, `${definition.kind} sample ${w}x${h}`, check);
                        if (definition === sdk) {
                            const layout = view._tree.actor.clutter_text.get_layout();
                            const lines = layout.get_line_count();
                            check(`widgetLargeText: SDK root text ellipsizes to two lines at ${w}x${h}`,
                                lines === 2 && layout.is_ellipsized(), {lines});
                        }
                        if (definition.kind === 'disk-space' && w === 2 && h === 2) {
                            const row = view._cards[0];
                            for (const [name, label] of [['amount', row._amount], ['total', row._total]]) {
                                check(`widgetLargeText: 2x2 Disk space ${name} fits without ellipsis`,
                                    label.mapped && !!label.text && !label.clutter_text.get_layout().is_ellipsized(), {text: label.text});
                            }
                        }
                    } finally { view.destroy(); }
                }
            }
        } finally { board.destroy(); }
    });
}

export async function widgetLimit(ext, check, api) {
    const {widgetDefinition} = await import(`file://${ext.path}/lib/desktopWidgets.js`);
    await desktopFixture(ext, check, api, 'widget-limit', async feature => {
        const definition = widgetDefinition('eyes');
        for (let i = 0; i < 5; i++)
            await addWidget(feature, definition, check, 'widget-limit', api);
        const items = [...feature._store.items];
        const sources = new Set(Main.messageTray.getSources());
        const notifications = new Set([...sources].flatMap(source => source.notifications));
        const addedNotices = () => Main.messageTray.getSources().flatMap(source => source.notifications)
            .filter(notification => !notifications.has(notification));
        try {
            const added = feature.addWidget(definition);
            await api.poll(() => addedNotices().length > 0, 1000, 20);
            check('widget-limit: sixth copy refused with notice and unchanged store', added === false &&
                feature.widgetCount('eyes') === 5 && feature._store.items.length === items.length &&
                items.every((item, i) => feature._store.items[i] === item) &&
                addedNotices().some(n => n.title === 'You can have up to 5 of each widget'),
            {notices: addedNotices().map(n => n.title)});
        } finally {
            for (const notification of addedNotices()) notification.destroy();
            for (const source of Main.messageTray.getSources()) {
                if (!sources.has(source) && !source.notifications.length) source.destroy();
            }
            await api.wait(400);
        }
        await addWidget(feature, widgetDefinition('clock-digital'), check, 'widget-limit', api);
        check('widget-limit: another kind still adds', feature.widgetCount('clock-digital') === 1 &&
            feature.widgetCount('eyes') === 5);
        const picker = feature.openWidgetPicker();
        await ready(check, 'widget-limit: picker open', () => picker?.mapped && picker.card.opacity === 255, api);
        picker.selectApp('Toys');
        await api.paintFrame();
        const preview = picker.previews.get('eyes');
        check('widget-limit: limited preview disabled with count and accessible name', !!preview &&
            preview.opacity === 97 && !preview.reactive && !preview.can_focus &&
            !preview.addButton.reactive && !preview.addButton.can_focus && preview._sizeLabel.text === '5 on desktop' &&
            preview.accessible_name === `${definition.app} ${definition.title}: 5 already on the desktop`);
        await feature.remove(items[0]);
        await ready(check, 'widget-limit: removing a copy re-enables picker preview', () =>
            preview.reactive && preview.can_focus && preview.addButton.reactive && preview.opacity === 255 &&
            preview._sizeLabel.text !== '5 on desktop', api);
        picker.destroy(); // Releases the modal immediately, even with animations disabled.
    });
}

export async function sleepyCat(ext, check, api) {
    const {widgetDefinition} = await import(`file://${ext.path}/lib/desktopWidgets.js`);
    await api.motionPreferenceSettled(ext);
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const savedAnimations = iface.get_value('enable-animations');
    try {
        await desktopFixture(ext, check, api, 'sleepy-cat', async feature => {
            const savedPointer = global.get_pointer().slice(0, 2), pointer = pointerDevice();
            const keyboard = global.stage.context.get_backend().get_default_seat()
                .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
            let child = null, cat = null, pressed = false;
            const notifications = new Set(Main.messageTray.getSources().flatMap(source => source.notifications));
            const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const shot = async (state, actor) => {
                if (api.mode === 'shots') {
                    await api.paintFrame();
                    await api.shot(`sleepy-cat-${state}`, actor, actor === global.stage ? 0 : 72);
                }
            };
            const hasTransitions = () => walk(cat).some(actor =>
                ['scale-x', 'scale-y', 'translation-x', 'translation-y', 'rotation-angle-z', 'opacity']
                    .some(property => !!actor.get_transition(property)));
            const stopped = () => cat._picture.pose === 'nap' && !hasTransitions() && !cat._timeline &&
                !cat._stateTimer && !cat._tracker;
            const restLoops = () => !!cat._picture._parts.body.get_transition('scale-y') &&
                (cat._state === 'curled' ? !!cat._picture._parts.ear.get_transition('rotation-angle-z') :
                    cat._labels.slice(0, 3).every(label => !!label.get_transition('opacity')));
            const click = async (x, y) => {
                move(pointer, Math.round(x), Math.round(y)); await api.wait(80);
                pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
                pressed = true;
                await api.wait(50);
                pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
                pressed = false;
                await api.wait(80);
            };
            const proximity = async dp => {
                const [x, y] = cat.get_transformed_position(), d = cat._design;
                const left = x + d.x + d.width * 20 / 120, right = x + d.x + d.width * 107 / 120;
                const px = Math.round(right + 130 * s < global.stage.width - 8 ? right + dp * s : left - dp * s);
                const py = Math.round(y + d.y + d.height * 44 / 84);
                check('sleepy-cat: proximity point lies on stage', px > 0 && px < global.stage.width && py > 0 && py < global.stage.height);
                move(pointer, px, py);
                await ready(check, `sleepy-cat: pointer reaches ${dp} dp from body box`, () => {
                    const [cx, cy] = global.get_pointer();
                    return Math.abs(cx - px) <= 1 && Math.abs(cy - py) <= 1;
                }, api);
                await api.wait(80); // Let the cursor tracker's invalidation reach the cat, including no-change cases.
            };
            let jiggle = 0;
            const nap = async () => {
                // A real motion each time: the cat only wanders for a user active within the last minute.
                move(pointer, global.stage.width - 10 - (jiggle++ % 2) * 6, global.stage.height - 10);
                await ready(check, 'sleepy-cat: naps at home', () => cat._state === 'napping' && !cat._layer, api, 14000);
                await ready(check, 'sleepy-cat: home loops and geometry settled', () => restLoops() && !cat._geometryLater && !!cat._tracker, api);
            };
            try {
                check('sleepy-cat: animations enabled', St.Settings.get().enable_animations);
                move(pointer, global.stage.width - 10, global.stage.height - 10);
                const definition = widgetDefinition('sleepy-cat');
                const item = await addWidget(feature, definition, check, 'sleepy-cat', api);
                const actor = feature._actors.get(item);
                cat = actor._content;
                await ready(check, 'sleepy-cat: initial nap visible', () => cat._shown && cat._state === 'napping', api);
                check('sleepy-cat: no external actor or frame source while napping', !cat._layer && !cat._timeline && !!cat._wanderTimer);
                await ready(check, 'sleepy-cat: napping z visible and rising', () => cat._labels.slice(0, 3)
                    .some(label => label.opacity >= 60 && label.translation_y < -1), api);
                await shot('napping', actor);
                await proximity(115);
                check('sleepy-cat: 115 dp keeps a napping cat napping', cat._state === 'napping');
                await proximity(103);
                await ready(check, 'sleepy-cat: inside 104 dp curls the cat', () => cat._state === 'curled' &&
                    cat._picture.pose === 'curled' && cat.accessible_name === 'Sleepy cat, curled up', api);
                const ear = cat._picture._parts.ear;
                check('sleepy-cat: curled ear flick uses 2.4 s loop', ear.get_transition('rotation-angle-z')?.get_duration() === 2400);
                await ready(check, 'sleepy-cat: curled ear actually flicks', () => Math.abs(ear.rotation_angle_z) >= 3, api, 3000);
                await shot('curled', actor);
                await ready(check, 'sleepy-cat: curled ear returns to rest', () => Math.abs(ear.rotation_angle_z) < 0.1, api, 3000);
                await proximity(115);
                check('sleepy-cat: 115 dp keeps a curled cat curled', cat._state === 'curled');
                await proximity(129);
                await ready(check, 'sleepy-cat: beyond 128 dp restores napping', () => cat._state === 'napping' && cat._picture.pose === 'nap', api);
                const [cx, cy] = cat.get_transformed_position(), d = cat._design;
                await click(cx + d.x + d.width * 0.5, cy + d.y + d.height * 54 / 84);
                check('sleepy-cat: click starts stretch', cat._state === 'waking' && cat._picture.pose === 'stretch');
                check('sleepy-cat: click crossfades the old pose', !!cat._ghost);
                await api.wait(300);
                check('sleepy-cat: pose ghost is gone after 300 ms', !cat._ghost);
                await ready(check, 'sleepy-cat: stretch reaches extended pose', () => cat._picture.pose === 'stretch' &&
                    (cat._picture.get_transition('scale-x')?.get_elapsed_time() ?? 0) >= 600, api, 1500);
                await shot('stretch', actor);
                await ready(check, 'sleepy-cat: stretch leads to yawn', () => cat._picture.pose === 'yawn', api, 3000);
                await ready(check, 'sleepy-cat: yawn reaches head tilt', () => cat._picture.pose === 'yawn' &&
                    cat._picture.headGroup.rotation_angle_z <= -6, api, 1500);
                await shot('yawn', actor);
                await ready(check, 'sleepy-cat: yawn leads to awake', () => cat._state === 'awake', api, 3000);
                await ready(check, 'sleepy-cat: awake sits with eyes open', () => cat._picture.pose === 'sit' &&
                    cat._picture._parts.eyes.scale_y >= 0.95, api);
                await shot('awake', actor);
                await click(cx + d.x + d.width * 60 / 120, cy + d.y + d.height * 54 / 84);
                check('sleepy-cat: second click purrs', cat._state === 'purring' && cat.accessible_name === 'Sleepy cat, purring');
                await ready(check, 'sleepy-cat: purr labels visible', () => cat._state === 'purring' &&
                    cat._labels.slice(3).some(label => label.opacity >= 60), api, 2000);
                await shot('purring', actor);
                // _after keeps its callback private; exercise the real 8 s deadline with a bounded poll.
                await ready(check, 'sleepy-cat: purr returns to awake', () => cat._state === 'awake' && !!cat._stateTimer, api);
                const awakeAt = GLib.get_monotonic_time();
                move(pointer, global.stage.width - 10, global.stage.height - 10);
                await ready(check, 'sleepy-cat: eight seconds without a click starts settling', () => cat._state === 'settling', api, 9500);
                check('sleepy-cat: awake timeout lasts eight seconds', GLib.get_monotonic_time() - awakeAt >= 7750000);
                await ready(check, 'sleepy-cat: settling reaches mid-turn', () => cat._state === 'settling' &&
                    cat._picture.scale_x < -0.25 && cat._picture.rotation_angle_z < -4, api, 1500);
                await shot('settling', actor);
                await ready(check, 'sleepy-cat: settling ends in napping', () => cat._state === 'napping' && cat._picture.pose === 'nap', api, 2000);
                actor.grab_key_focus();
                await ready(check, 'sleepy-cat: keyboard focus reaches card', () => global.stage.get_key_focus() === actor, api);
                keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Return, Clutter.KeyState.PRESSED);
                keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Return, Clutter.KeyState.RELEASED);
                await ready(check, 'sleepy-cat: Enter wakes like a body click', () => cat._state === 'waking' && cat._picture.pose === 'stretch', api);
                await ready(check, 'sleepy-cat: keyboard wake reaches awake', () => cat._state === 'awake' && cat._picture.pose === 'sit', api);

                // Capture the actual core-monitor callbacks without changing the shared GI object.
                const monitor = cat._idleMonitor, callbacks = {};
                cat._idleMonitor = {
                    add_idle_watch(ms, callback) {
                        check('sleepy-cat: core idle watch is 60 seconds', ms === 60000);
                        callbacks.idle = callback;
                        return monitor.add_idle_watch(ms, callback);
                    },
                    add_user_active_watch(callback) {
                        callbacks.active = callback;
                        return monitor.add_user_active_watch(callback);
                    },
                    remove_watch: id => monitor.remove_watch(id),
                };
                try {
                    monitor.remove_watch(cat._idleWatch); cat._idleWatch = 0; cat._watchIdle();
                    for (const state of ['awake', 'napping', 'curled']) {
                        if (state !== 'awake') {
                            await proximity(state === 'curled' ? 103 : 129);
                            await ready(check, `sleepy-cat: ${state} loops running before idle`, () => cat._state === state && restLoops(), api);
                        }
                        const timers = [cat._stateTimer, cat._wanderTimer].filter(Boolean);
                        callbacks.idle();
                        await ready(check, `sleepy-cat: idle stops ${state} motion and every timer`, () => !cat._active && stopped() &&
                            !cat._wanderTimer && !cat._geometryLater, api);
                        check(`sleepy-cat: idle removes ${state} sources and waits for user activity`, !cat._idleWatch && !!cat._activeWatch &&
                            timers.every(id => !GLib.MainContext.default().find_source_by_id(id)) && !cat.forceWander());
                        await api.paintFrame();
                        check('sleepy-cat: idle stays static across a frame', stopped() && !cat._wanderTimer);
                        // Mutter's active watches are one-shot; remove the real watch before simulating it.
                        monitor.remove_watch(cat._activeWatch);
                        callbacks.active();
                        await ready(check, 'sleepy-cat: user-active resumes rest loops and wander deadline', () => cat._active &&
                            !!cat._idleWatch && !cat._activeWatch && !!cat._wanderTimer && restLoops(), api);
                    }
                } finally {
                    for (const id of [cat._idleWatch, cat._activeWatch]) if (id) monitor.remove_watch(id);
                    cat._idleWatch = cat._activeWatch = 0;
                    cat._idleMonitor = monitor;
                    cat._active = monitor.get_idletime() < 60000;
                    cat._watchIdle(); cat._sync();
                }
                await nap();
                const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
                launcher.setenv('GDK_BACKEND', 'wayland', true);
                const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
                if (display) launcher.setenv('WAYLAND_DISPLAY', display, true);
                launcher.unsetenv('DISPLAY');
                child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, 'org.gnome.AndromedaSleepyCatProbe']);
                let window;
                await ready(check, 'sleepy-cat: probe window mapped', () => {
                    window = global.display.list_all_windows().find(w => w.get_pid() === Number(child.get_identifier()));
                    return window?.get_compositor_private()?.mapped;
                }, api, 8000);
                const catMonitor = Main.layoutManager.findMonitorForActor(cat);
                const area = Main.layoutManager.getWorkAreaForMonitor(catMonitor.index);
                window.unmaximize();
                window.move_to_monitor(catMonitor.index);
                const placeWindow = async () => {
                    const x = Math.round(area.x + area.width - 600 * s), y = Math.round(area.y + 180 * s);
                    window.move_resize_frame(false, x, y, Math.round(520 * s), Math.round(260 * s));
                    window.raise();
                    await ready(check, 'sleepy-cat: probe window leaves card visible with a suitable edge', () => {
                        const r = window.get_frame_rect();
                        return r.x === x && r.y === y && r.width >= 240 * s && cat._shown;
                    }, api);
                };
                await placeWindow();

                try {
                    iface.set_boolean('enable-animations', false);
                    await ready(check, 'sleepy-cat: animations off leaves a static nap', () => !St.Settings.get().enable_animations &&
                        stopped() && !cat._wanderTimer, api);
                    check('sleepy-cat: animations off refuses wander even with a suitable window', !cat.forceWander());
                    await click(cx + d.x + d.width * 0.5, cy + d.y + d.height * 54 / 84);
                    await ready(check, 'sleepy-cat: animations off wakes straight to sit', () => cat._state === 'awake' &&
                        cat._picture.pose === 'sit', api);
                    await api.paintFrame();
                    check('sleepy-cat: reduced-motion wake has no cat transitions or wander', !hasTransitions() && !cat._timeline && !cat.forceWander());
                } finally {
                    iface.set_value('enable-animations', savedAnimations);
                }
                await ready(check, 'sleepy-cat: animations preference restored', () => St.Settings.get().enable_animations, api);
                await nap();
                const [cardX, cardY] = cat.get_transformed_position(), [cardW, cardH] = cat.get_transformed_size();
                for (const state of ['napping', 'curled']) {
                    await proximity(state === 'curled' ? 103 : 129);
                    await ready(check, `sleepy-cat: ${state} loops before coverage`, () => cat._state === state && restLoops(), api);
                    window.move_resize_frame(false, Math.max(area.x, Math.floor(cardX - 12 * s)), Math.max(area.y, Math.floor(cardY - 12 * s)),
                        Math.ceil(Math.max(520 * s, cardW + 24 * s)), Math.ceil(Math.max(300 * s, cardH + 24 * s)));
                    window.raise();
                    await ready(check, `sleepy-cat: raised window covers card and stops ${state} loops`, () => !cat._shown && stopped(), api);
                    await api.paintFrame();
                    check('sleepy-cat: covered card stays static across a frame', stopped());
                    await placeWindow();
                    await ready(check, `sleepy-cat: uncovering resumes ${state} loops`, () => cat._shown && cat._state === state && restLoops(), api);
                }
                await nap();
                check('sleepy-cat: hook starts wander onto probe window', cat.forceWander() && cat._route.window === window &&
                    cat._layer.get_parent() === Main.layoutManager.uiGroup && !cat._picture.visible);
                await ready(check, 'sleepy-cat: walking advances mid-route', () => cat._layer?.pose === 'walk' && !!cat._timeline &&
                    ['approach', 'edge'].includes(cat._routePhase) && !cat._travel.leap &&
                    cat._timeline.get_progress() >= 0.3 && cat._timeline.get_progress() <= 0.7 &&
                    Math.hypot(cat._position.x - cat._awayHome.x, cat._position.y - cat._awayHome.y) >= 40 * s, api, 16000);
                await shot('walking', global.stage);
                await ready(check, 'sleepy-cat: sits on window edge without ticker', () => cat._routePhase === 'perch' && !cat._timeline, api, 40000);
                check('sleepy-cat: feet meet top frame edge', cat._position.y === window.get_frame_rect().y);
                await shot('perch', global.stage);
                await shot('exploring', global.stage); // Preserve the existing shot name as well.
                await ready(check, 'sleepy-cat: full route comes home', () => !cat.isAway(), api, 40000);
                check('sleepy-cat: home card has its cat again', cat._picture.visible && !cat._layer && cat._state === 'settling');
                await shot('home', actor);
                await nap();
                check('sleepy-cat: starts mid-walk card recall', cat.forceWander());
                await ready(check, 'sleepy-cat: cat has walked away before card recall', () => !!cat._timeline &&
                    Math.hypot(cat._position.x - cat._awayHome.x, cat._position.y - cat._awayHome.y) >= 54 * s, api, 4000);
                // The walking cat starts on its own card; click the card's empty top corner, not the cat.
                await click(cx + d.x + d.width * 0.15, cy + d.y + d.height * 0.12);
                check('sleepy-cat: card calls cat home', cat._returning || !cat.isAway());
                await ready(check, 'sleepy-cat: card recall lands home', () => !cat.isAway(), api, 15000);
                await nap();
                check('sleepy-cat: starts menu recall', cat.forceWander());
                await ready(check, 'sleepy-cat: walking before menu recall', () => !!cat._timeline &&
                    Math.hypot(cat._position.x - cat._awayHome.x, cat._position.y - cat._awayHome.y) >= 18 * s, api, 4000);
                feature.itemMenu(actor);
                const menu = [...feature._menus].find(value => value.isOpen);
                const recall = menu?._getMenuItems().find(row => row.label?.text === 'Call cat home');
                check('sleepy-cat: item menu offers Call cat home', !!recall);
                recall.activate(Clutter.get_current_event());
                await ready(check, 'sleepy-cat: menu recall lands home', () => !cat.isAway(), api, 15000);
                await nap();
                check('sleepy-cat: second copy refused', feature.addWidget(definition) === false && feature.widgetCount('sleepy-cat') === 1);
                check('sleepy-cat: removal during wander starts from live layer', cat.forceWander());
                const layer = cat._layer;
                await feature.remove(item);
                await ready(check, 'sleepy-cat: removal destroys card and wandering actor', () => !cat._alive, api);
                check('sleepy-cat: removal leaves no actors, timelines, sources, idle watches or tracker', !cat._layer && !cat._timeline &&
                    !cat._stateTimer && !cat._wanderTimer && !cat._geometryLater && !cat._idleWatch && !cat._activeWatch && !cat._tracker &&
                    !Main.layoutManager.uiGroup.get_children().includes(layer));
            } finally {
                if (Main.overview.visible) Main.overview.hide();
                try {
                    if (child) {
                        child.force_exit();
                        let exited = false;
                        child.wait_async(null, (process, result) => { process.wait_finish(result); exited = true; });
                        await ready(check, 'sleepy-cat: probe window exits', () => exited, api, 8000);
                    }
                } finally {
                    for (const source of Main.messageTray.getSources()) {
                        for (const notification of [...source.notifications]) if (!notifications.has(notification)) notification.destroy();
                    }
                    if (pressed) pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
                    move(pointer, ...savedPointer);
                }
            }
        });
    } finally {
        iface.set_value('enable-animations', savedAnimations);
    }
}

export async function desktopClearFade(ext, check, api) {
    const {widgetDefinition} = await import(`file://${ext.path}/lib/desktopWidgets.js`);
    await api.motionPreferenceSettled(ext);
    await desktopFixture(ext, check, api, 'desktop-clear', async feature => {
        check('desktop-clear: animations enabled', St.Settings.get().enable_animations &&
            St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE);
        await addWidget(feature, widgetDefinition('eyes'), check, 'desktop-clear', api);
        const app = Shell.AppSystem.get_default().get_installed().find(info => !info.get_nodisplay());
        check('desktop-clear: app icon fixture available', !!app);
        const item = {type: 'app', app: app.get_id(), col: 2, row: 0, anchor: 'start'};
        feature._store.items.push(item);
        feature._changed();
        await ready(check, 'desktop-clear: icon and widget mapped', () => feature._actors.get(item)?.mapped &&
            feature._actors.size >= 2, api);
        const entries = [...feature._actors.entries()];
        const live = new Set(entries.map(([, actor]) => actor));
        for (const actor of live) actor.connect('destroy', () => live.delete(actor));
        await feature._resetDesktop();
        check('desktop-clear: reset restores the seed and detaches old actors', !feature._store.items.includes(item) &&
            feature._store.items.some(i => i.type === 'widget' && i.kind === 'up-next') && entries.every(([i, actor]) =>
                !feature._actors.has(i) && feature._widgetRemovals.has(actor) && !actor.reactive));
        await ready(check, 'desktop-clear: icon and widget fade together', () => entries.every(([, actor]) =>
            live.has(actor) && actor.opacity > 0 && actor.opacity < 255), api, 1000);
        check('desktop-clear: fade uses 200ms motion timing', entries.every(([, actor]) =>
            !!actor.get_transition('opacity') && actor.get_transition('opacity').get_duration() ===
                adjustAnimationTime(200)));
        await ready(check, 'desktop-clear: faded actors destroyed with no leftovers', () =>
            !live.size && !feature._widgetRemovals.size && entries.every(([i]) => !feature._actors.has(i)), api);
        await api.paintFrame();
        check('desktop-clear: cleared items stay removed after render', entries.every(([i]) => !feature._actors.has(i)));
    });
}

export async function qsNightLightLayout(ext, check, api) {
    const settings = ext.stateObj._settings;
    const saved = [['qs-tiles', settings.get_value('qs-tiles')]];
    const feature = ext.stateObj._features.get('quick-settings'), editor = feature._edit;
    const panel = Main.panel.statusArea.quickSettings, qs = panel.menu;
    await closeMenus(ext, api);
    const modal = Main.modalCount;
    const brightness = panel._brightness.quickSettingsItems[0];
    const toggle = panel._nightLight.quickSettingsItems[0];
    const visible = brightness.visible;
    const toggleVisible = toggle.visible;
    try {
        check('night-light-layout: settings use isolated keyfile', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
        // Put it between two real stock tiles; preserve all known IDs so discovery cannot
        // silently append another tile and obscure the saved-position assertion.
        const records = [...editor._records.values()];
        const ids = records.map(r => r.id).filter(id => id && id !== 'night-light');
        check('night-light-layout: two neighboring stock tiles available', ids.length >= 2);
        const order = [ids[0], 'night-light', ids[1]].map(id => ({id, size: 'wide'}));
        const custom = JSON.stringify({order, known: records.map(r => r.id).filter(Boolean)});
        settings.set_string('qs-tiles', custom);
        brightness.show();
        toggle.show(); // Headless ColorManager/backlight services normally hide these controls.
        qs.open({animate: false});
        await ready(check, 'night-light-layout: customized layout keeps brightness side button', () =>
            editor.customized && feature._nightLight?.brightness === brightness &&
            feature._nightLight.button.mapped && !toggle.get_parent(), api);
        const {button} = feature._nightLight;
        check('night-light-layout: saved Night Light entry retained',
            JSON.parse(settings.get_string('qs-tiles')).order.some(e => e.id === 'night-light'));
        editor.enter();
        await ready(check, 'night-light-layout: editor open', () => editor.editing && !!editor._available, api);
        await api.paintFrame();
        check('night-light-layout: editor keeps pairing and omits tile and catalog entry', button.get_parent() ===
            feature._sliders.get(brightness).box && !toggle.get_parent() && !editor._previews.has('night-light') &&
            !walk(editor._available).some(actor => actor.accessible_name === `Add ${toggle.title}`));
        editor.leave(false);
        brightness.hide();
        await ready(check, 'night-light-layout: hiding brightness restores tile at saved position', () => {
            const children = qs._grid.get_children();
            const before = records.find(r => r.id === ids[0]).actor;
            const after = records.find(r => r.id === ids[1]).actor;
            return toggle.get_parent() === qs._grid && toggle.visible &&
                children.indexOf(before) < children.indexOf(toggle) && children.indexOf(toggle) < children.indexOf(after);
        }, api);
        editor.enter();
        await ready(check, 'night-light-layout: unpaired tile returns to editor', () => editor.editing &&
            editor._previews.has('night-light') && walk(editor._available).some(actor =>
                actor.accessible_name === `Add ${toggle.title}`), api);
    } finally {
        editor.leave(false);
        qs.close({animate: false});
        await api.wait(350);
        brightness.visible = visible;
        toggle.visible = toggleVisible;
        restore(settings, saved);
        await api.wait(400);
        check('night-light-layout: cleanup closes editor and menu', !editor.editing && !qs.isOpen &&
            Main.modalCount === modal && settings.get_value('qs-tiles').equal(saved[0][1]),
        {baseline: modal, actual: Main.modalCount, editing: editor.editing, menuOpen: qs.isOpen});
    }
}

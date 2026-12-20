import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';
import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as ParentalControlsManager from 'resource:///org/gnome/shell/misc/parentalControlsManager.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import {AppMenu} from 'resource:///org/gnome/shell/ui/appMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ControlsState} from 'resource:///org/gnome/shell/ui/overviewControls.js';
import {shellErrorLines} from '../shellLog.js';
import {tapKey} from '../interactionPerf.js';
import {
    allocatedBounds,
    bouncerKeyboardDevice,
    captureArea,
    checkQuietFocus,
    checkSoftShadow,
    desksTouchpadSwipe,
    disableAndromeda,
    disableFeatures,
    drawerAboveTaskbar,
    featureReady,
    graphicsMemoryGrowth,
    iconPlateExpected,
    iconPlateRim,
    log,
    mode,
    motionPreferenceSettled,
    motionTime,
    out,
    paintFrame,
    paintsActor,
    pixelAt,
    poll,
    prepareTimedWindow,
    probeDesktop,
    probePaintLatency,
    probeScale,
    readShellLogSince,
    readingStartX,
    shellErrorsMatching,
    shellErrorsSince,
    shellLogOffset,
    shot,
    softwareRenderer,
    spawnTaskbarWindow,
    taskbarInputReady,
    taskbarMove,
    uiGroupStackIndex,
    wait,
    waitForState,
    windowMotionDone,
    withoutFeature,
} from '../common.js';

// A drawer slot point that is no folder target: half a cell below the icon center, which is
// also half a row above the next row's icon (the 38 px folder radius reached it at Large Text).
function drawerSlotPoint(cell, bounds = allocatedBounds(cell)) {
    const well = allocatedBounds(cell._iconWell);
    const y = Math.min(well.y + well.height / 2 + bounds.height / 2, bounds.bottom - 1);
    return [Math.round(bounds.x + bounds.width / 2), Math.floor(y)];
}

function shellThreadTiming() {
    try {
        // Linux schedstat fields are CPU time and time runnable on the run queue.
        const [cpuNs, runnableNs] = new TextDecoder().decode(GLib.file_get_contents('/proc/thread-self/schedstat')[1])
            .trim().split(/\s+/).map(Number);
        return {cpuNs, runnableNs};
    } catch {
        return null;
    }
}

function actorChain(actor) {
    const chain = [];
    for (let a = actor; a && a !== global.stage; a = a.get_parent())
        chain.push([a.constructor.name, a.style_class ?? '', a.x, a.y, a.translation_x, a.translation_y,
            a.scale_x, a.scale_y, a.width, a.height, a.visible, a.mapped, a.pivot_point?.x, a.pivot_point?.y,
            a.z_position, a.rotation_angle_z, a.vadjustment?.value, a.hadjustment?.value, a.get_transformed_position()[1]].map(v => typeof v === 'number' && !Number.isFinite(v) ? `${v}` : v));
    return chain;
}

async function iconPlateSymbolic(ext, parent, before, check) {
    const {IconPlate} = await import(`file://${ext.path}/lib/iconPlate.js`);
    const gicon = new Gio.ThemedIcon({name: 'folder-symbolic'});
    const app = {create_icon_texture: size => new St.Icon({gicon, icon_size: size}),
        get_app_info: () => ({get_icon: () => gicon})};
    const view = new IconPlate(app, 44);
    parent.insert_child_below(view, before);
    try {
        view.setKind('full');
        check('icon plates: full state removes the symbolic foreground override',
            !view._icon.has_style_class_name('andromeda-icon-plate-glyph'));
        view.setKind('plate');
        check('icon plates: symbolic fixture loaded', await poll(() => view._icon.is_symbolic));
        const tag = 'drawer-symbolic-icon-prefer-dark';
        await iconPlateRim(tag, view, check);
        const expected = iconPlateExpected().glyph;
        const image = GdkPixbuf.Pixbuf.new_from_file(`${out}/${tag}.png`);
        const pixels = image.get_pixels();
        let glyphPixels = 0;
        for (let y = Math.floor(image.height * 0.25); y < image.height * 0.75; y++) {
            for (let x = Math.floor(image.width * 0.25); x < image.width * 0.75; x++) {
                const offset = y * image.rowstride + x * image.n_channels;
                if (expected.every((value, i) => Math.abs(pixels[offset + i] - value) < 32))
                    glyphPixels++;
            }
        }
        const color = view._icon.get_theme_node().get_foreground_color();
        check('icon plates: symbolic plate renders onSurface glyph pixels in prefer-dark',
            view._plate.visible && [color.red, color.green, color.blue].every((value, i) => value === expected[i]) &&
            glyphPixels > 0, {glyphPixels, foreground: [color.red, color.green, color.blue, color.alpha]});
    } finally {
        view.destroy();
    }
}

async function iconPlateSchemeChanges(ext, check) {
    const {IconPlate} = await import(`file://${ext.path}/lib/iconPlate.js`);
    const settings = ext.stateObj._settings;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const savedScheme = desktop.get_value('color-scheme');
    const savedColors = settings.get_value('dynamic-color-enabled');
    const savedStyle = settings.get_value('dynamic-color-style');
    const gicon = new Gio.ThemedIcon({name: 'folder-symbolic'});
    const app = {create_icon_texture: size => new St.Icon({gicon, icon_size: size}),
        get_app_info: () => ({get_icon: () => gicon})};
    const view = new IconPlate(app, 44);
    Main.uiGroup.add_child(view);
    const icon = view._icon;
    let destroyed = false;
    try {
        for (const dynamic of [false, true]) {
            settings.set_boolean('dynamic-color-enabled', dynamic);
            await featureReady(ext);
            for (const scheme of ['default', 'prefer-dark']) {
                desktop.set_string('color-scheme', scheme);
                await ext.stateObj._features.get('dynamic-color')?.whenIdle();
                await wait(200);
                await iconPlateRim(`icon-plate-live-${dynamic}-${scheme}`, view, check);
                const expected = iconPlateExpected().glyph;
                const color = view._icon.get_theme_node().get_foreground_color();
                check(`icon plates: live detached view, dynamic=${dynamic}, ${scheme}`,
                    view.mapped && view._icon === icon &&
                    [color.red, color.green, color.blue].every((value, i) => value === expected[i]));
            }
        }
        for (const style of ['neutral', 'vivid']) {
            settings.set_string('dynamic-color-style', style);
            await ext.stateObj._features.get('dynamic-color')?.whenIdle();
            await iconPlateRim(`icon-plate-palette-${style}`, view, check);
            check(`icon plates: ${style} palette keeps the mapped glyph`, view._icon === icon && view.mapped);
        }
        let stale = 0;
        view._syncStyle = () => stale++;
        view.destroy();
        destroyed = true;
        desktop.set_string('color-scheme', 'default');
        await wait(200);
        check('icon plates: destroyed view disconnects scheme watcher', stale === 0);
    } finally {
        if (!destroyed)
            view.destroy();
        desktop.set_value('color-scheme', savedScheme);
        settings.set_value('dynamic-color-style', savedStyle);
        settings.set_value('dynamic-color-enabled', savedColors);
        await featureReady(ext);
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
    }
}

async function appDrawerMenus(ext, feature, check, key, pointer, keyboard) {
    const {compareApps} = await import(`file://${ext.path}/features/appDrawer.js`);
    const {TaskbarAppMenu} = await import(`file://${ext.path}/features/taskbar.js`);
    const {reconcile} = await import(`file://${ext.path}/lib/drawerLayout.js`);
    const {getShadeReveal} = await import(`file://${ext.path}/lib/shadeReveal.js`);
    const names = ['Files', 'File Shredder', 'File Roller', 'Eyedropper', 'Eye of GNOME', 'toolBLEx', 'mpv'];
    const apps = names.map((name, i) => ({get_name: () => name, get_id: () => `fixture-${i}`,
        get_app_info: () => ({get_keywords: () => [], get_generic_name: () => ''})}));
    const sorted = ['Eye of GNOME', 'Eyedropper', 'File Roller', 'File Shredder', 'Files', 'mpv', 'toolBLEx'];
    check('drawer rev12: whole-word, case-insensitive alphabetical fixtures',
        JSON.stringify(apps.sort(compareApps).map(app => app.get_name())) === JSON.stringify(sorted));
    const installed = feature._apps, terms = feature._terms;
    const gridEntries = feature._gridEntries, appsById = feature._appsById;
    try {
        feature._apps = apps;
        feature._indexApps();
        feature._terms = ['fi'];
        check('drawer rev12: search uses the same alphabetical tie-break',
            feature._matchApps().map(app => app.get_name()).join(',') === 'File Roller,File Shredder,Files');
        feature._terms = ['eye'];
        check('drawer rev12: Eye of GNOME precedes Eyedropper in search',
            feature._matchApps().map(app => app.get_name()).join(',') === 'Eye of GNOME,Eyedropper');
        // The scroller follows the reconciled grid layout. Start the fixtures from an empty layout.
        const {entries} = reconcile([], apps);
        feature._appsById = new Map(apps.map(app => [app.get_id(), app]));
        feature._updateGridLayout(entries);
        check('drawer rev12: scroller sections include lower-case mpv and mixed-case toolBLEx',
            feature._scrollSections.map(section => section.name).join(',') === 'E,F,M,T');
        const sameName = id => ({get_name: () => 'Same name', get_id: () => id});
        check('drawer rev12: identical names tie-break by app id', compareApps(sameName('a'), sameName('b')) < 0);
    } finally {
        feature._apps = installed;
        feature._indexApps();
        feature._terms = terms;
        feature._appsById = appsById;
        feature._updateGridLayout(gridEntries);
    }
    check('drawer rev12: prewarm constructs no menus', feature._gridButtons.every(button => !button._menu));
    const button = feature._gridButtons[0];
    const now = () => GLib.get_monotonic_time();
    const click = async (actor, which = Clutter.BUTTON_PRIMARY) => {
        const [x, y] = actor.get_transformed_position();
        const [width, height] = actor.get_transformed_size();
        pointer.notify_absolute_motion(now(), x + width / 2, y + height / 2);
        await wait(40);
        pointer.notify_absolute_motion(now(), x + width / 2, y + height / 2);
        await wait(40);
        pointer.notify_button(now(), which, Clutter.ButtonState.PRESSED);
        await wait(40);
        pointer.notify_button(now(), which, Clutter.ButtonState.RELEASED);
        await wait(100);
    };
    const opened = async source => {
        check('drawer rev12: menu open above drawer with its own modal', await poll(() =>
            source._menu?.isOpen && feature.isOpen && feature._menuManager.activeMenu === source._menu &&
            Main.uiGroup.get_children().indexOf(source._menu.actor) > Main.uiGroup.get_children().indexOf(feature._actor)));
        // Stock BoxPointer swallows clicks until its open ease completes; a stuck mute
        // would leave every item dead, so it must lift, and clicks wait for it.
        check('drawer rev12: menu accepts clicks once opened', await poll(() =>
            !source._menu._boxPointer._muteInput.enabled, 2000));
        // The mute lifts before the menu reveal has painted: at 1.667 the items were still at half
        // scale and opacity 0 for ~100 ms, so a click aimed at an item's rect landed on the row
        // above it once the menu grew. Aim only at the settled layout.
        check('drawer rev12: menu reveal settled before clicks', await poll(() =>
            !getShadeReveal(source._menu)?.running && source._menu._boxPointer.opacity === 255, 2000));
    };
    button.popupMenu(); // A real secondary click lands on the probe's cover pane.
    await opened(button);
    check('drawer: shared Googlebook app menu, Add to Taskbar, style and shadow', button._menu instanceof TaskbarAppMenu &&
        button._menu instanceof AppMenu && !button._menu._windowSection.actor.visible &&
        !button._menu._newWindowItem.visible && button._menu._toggleFavoriteItem.visible &&
        button._menu.actor.has_style_class_name('andromeda-taskbar-menu') &&
        button._menu.actor.has_style_class_name('andromeda-desktop-menu'));
    // The paint volume is null until the just-opened menu has been allocated.
    // Spec 36 Rev 3: app icon menus shadow each group card, not the whole box.
    let groupCard;
    await poll(() => {
        groupCard = button._menu._groups?.surface?._shadows.actors.find(actor => actor?.opacity > 0);
        return !!groupCard?.get_paint_volume();
    }, 2000);
    check('drawer rev12 app menu: whole box has no shadow, group cards do',
        !button._menu.box.get_effect('andromeda-soft-shadow') && !!groupCard);
    if (groupCard)
        await checkSoftShadow('drawer rev12 app menu card', groupCard, check, 3);
    check('drawer rev12: menu cancels pending press-drag', !button._draggable._dndGesture.enabled && !button._dragging);
    check('drawer rev12: drawer capture leaves menu keys and scroll alone',
        [Clutter.EventType.KEY_PRESS, Clutter.EventType.SCROLL, Clutter.EventType.BUTTON_PRESS].every(type =>
            feature._capturedEvent({type: () => type}) === Clutter.EVENT_PROPAGATE));
    key(Clutter.KEY_Escape);
    check('drawer rev12: Escape closes only menu', await poll(() => !button._menu.isOpen && feature.isOpen));
    button.grab_key_focus();
    key(Clutter.KEY_Menu);
    await opened(button);
    const favorites = AppFavorites.getAppFavorites();
    const savedFavorites = global.settings.get_user_value('favorite-apps');
    const wasPinned = favorites.isFavorite(button.app.get_id());
    try {
        const pinItem = button._menu._toggleFavoriteItem;
        // Its ClickGesture's states, for the intermittent POSSIBLE -> CANCELLED failure.
        const pinEvents = [];
        const pinActivateId = pinItem.connect('activate', () => pinEvents.push('activate'));
        const pinStateId = pinItem._clickGesture.connect('notify::state', () =>
            pinEvents.push(`state ${pinItem._clickGesture.state}`));
        await click(pinItem);
        pinItem.disconnect(pinActivateId);
        pinItem._clickGesture.disconnect(pinStateId);
        check('drawer: Add/Remove from Taskbar leaves drawer open and updates taskbar', await poll(() => feature.isOpen &&
            !button._menu.isOpen && favorites.isFavorite(button.app.get_id()) !== wasPinned &&
            ext.stateObj._features.get('taskbar')._bars.every(bar =>
                bar._pinnedIds.has(button.app.get_id()) === !wasPinned)),
        {drawerOpen: feature.isOpen, menuOpen: button._menu.isOpen, wasPinned, pinEvents,
            pinned: favorites.isFavorite(button.app.get_id()), app: button.app.get_id(),
            bars: ext.stateObj._features.get('taskbar')._bars.map(bar => bar._pinnedIds.has(button.app.get_id()))});
    } finally {
        if (savedFavorites)
            global.settings.set_value('favorite-apps', savedFavorites);
        else
            global.settings.reset('favorite-apps');
    }
    button.grab_key_focus();
    keyboard.notify_keyval(now(), Clutter.KEY_Shift_L, Clutter.KeyState.PRESSED);
    key(Clutter.KEY_F10);
    keyboard.notify_keyval(now(), Clutter.KEY_Shift_L, Clutter.KeyState.RELEASED);
    await opened(button);
    const monitor = Main.layoutManager.monitors[feature._monitorIndex];
    pointer.notify_absolute_motion(now(), monitor.x + 2, monitor.y + monitor.height / 2);
    await wait(50);
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    check('drawer rev12: outside click closes only menu', await poll(() => !button._menu.isOpen && feature.isOpen));
    feature._entry.grab_key_focus();
    feature._entry.set_text(button.app.get_name());
    check('drawer rev12: search app result ready', await poll(() => feature._resultButtons[0]?.app &&
        !feature._searchTimeoutId && !feature._searchTimeline, 4000));
    const result = feature._resultButtons[0];
    result.popupMenu(); // A real secondary click lands on the probe's cover pane.
    await opened(result);
    feature._renderResults();
    await wait(300);
    check('drawer rev24: a late result keeps the open menu', result._menu?.isOpen && result.mapped &&
        feature._resultButtons.includes(result) && feature._resultsPending);
    key(Clutter.KEY_Escape);
    check('drawer rev12: search menu Escape preserves query', await poll(() => !result._menu.isOpen && feature.isOpen &&
        feature._entry.get_text() === button.app.get_name()));
    if (result._menu._boxPointer.visible) {
        feature._renderResults();
        check('drawer rev24: render still waits during the close animation',
            feature._resultsPending && !feature._resultsRenderId);
    } else {
        log('drawer rev24: SKIP close animation already finished');
    }
    check('drawer rev24: deferred render runs after the menu closes', await poll(() =>
        !feature._resultsPending && !feature._resultsRenderId, 2000) && result.mapped);
    result.grab_key_focus();
    key(Clutter.KEY_Menu);
    await opened(result);
    check('drawer: system New Window stays hidden', !result._menu._newWindowItem.visible);
    let launched = false;
    const shortcut = result._menu._actionSection.addAction('Probe app shortcut', () => { launched = true; });
    shortcut.activate(null);
    check('drawer: app shortcut runs then closes the drawer', launched && !feature.isOpen && !result._menu.isOpen);
    shortcut.destroy();
    feature.open();
    await poll(() => !feature.isAnimating && !feature._searchTimeline);
}

async function drawerSearchDetails(ext, feature, check, key, sectionRows, sectionTitles, pointer) {
    feature.open();
    await poll(() => !feature.isAnimating);
    await paintFrame();
    const rtl = feature._entry.get_text_direction() === Clutter.TextDirection.RTL;
    const start = actor => readingStartX(actor, rtl);
    const separator = rtl ? '\u200f• ' : ' • ';
    const hintInset = start(feature._entry.get_hint_actor()) - start(feature._entry);
    feature._entry.set_text('Andromeda drawer');
    check('drawer rev13: providers and search transition settle', await poll(() =>
        feature._providerResults.size === 2 && !feature.isAnimating));
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const near = (actual, expected) => Math.abs(actual - expected * scale) <= 1;
    const position = actor => actor.get_transformed_position();
    const corners = (actor, expected) => [St.Corner.TOPLEFT, St.Corner.TOPRIGHT,
        St.Corner.BOTTOMRIGHT, St.Corner.BOTTOMLEFT].every((corner, i) =>
        near(actor.get_theme_node().get_border_radius(corner), expected[i]));
    const geometry = async scheme => {
        feature._scroll.vadjustment.value = 0;
        await paintFrame();
        const panelStart = start(feature._panel);
        const [, pillY] = position(feature._entry);
        const [, scrollY] = position(feature._scroll);
        const results = feature._resultChildren(feature._results);
        const headers = results.filter(actor => actor._drawerSectionTitle);
        check(`drawer rev13: ${scheme} pill 52px, 28px inset, scroll 12px below`,
            near(feature._entry.height, 52) && near(start(feature._entry) - panelStart, 28) &&
            near(feature._panel.width - feature._entry.width, 56) &&
            near(scrollY - pillY - feature._entry.height, 12));
        const typedInset = start(feature._entry.clutter_text) - start(feature._entry);
        check(`drawer rev13: ${scheme} hint and typed text share a start edge`,
            Math.abs(typedInset - hintInset) <= 1, {typedInset, hintInset});
        check(`drawer rev13: ${scheme} clear button is a plain 24px close in 48px slot`,
            feature._clearIcon.visible && near(feature._clearIcon.width, 48) && near(feature._clearIcon.height, 48) &&
            feature._clearIcon.child.icon_name === 'window-close-symbolic' && feature._clearIcon.child.icon_size === 24);
        check(`drawer rev13: ${scheme} 48px headers, 16px margin (first 4, text 40 below the pill), text inset33`, headers.every((header, index) => {
            const title = header.child instanceof St.Label ? header.child : header.child.first_child;
            return near(header.height, 48) && near(header.get_theme_node().get_margin(St.Side.TOP), index ? 16 : 4) &&
                near(start(title) - panelStart, 33) && near(position(title)[1] + title.height / 2 - position(header)[1], 24) &&
                (index || near(position(title)[1] + title.height / 2 - pillY - feature._entry.height, 40));
        }), headers.map(header => {
            const title = header.child instanceof St.Label ? header.child : header.child.first_child;
            return {height: header.height, margin: header.get_theme_node().get_margin(St.Side.TOP), inset: start(title) - panelStart, y: position(title)[1] + title.height / 2 - position(header)[1], pill: position(title)[1] + title.height / 2 - pillY - feature._entry.height};
        }));
        const groups = results.filter(actor => actor.has_style_class_name('andromeda-drawer-group'));
        check(`drawer rev13: ${scheme} groups inset18, rows64, gap2, outer28 and inner4`, groups.every(group => {
            const rows = feature._resultChildren(group);
            return near(start(group) - panelStart, 18) && near(feature._panel.width - group.width, 36) &&
                rows.every((row, i) => near(row.height, 64) &&
                    (!i || near(row.y - rows[i - 1].y - rows[i - 1].height, 2)) &&
                    corners(row, [i ? 4 : 28, i ? 4 : 28, i === rows.length - 1 ? 28 : 4,
                        i === rows.length - 1 ? 28 : 4]));
        }));
        check(`drawer rev13: ${scheme} scroll content ends with 18px padding`,
            near(feature._results.get_theme_node().get_padding(St.Side.BOTTOM), 18));
        const circles = groups.flatMap(group => feature._resultChildren(group)).map(row => row.child.first_child)
            .filter(icon => icon.has_style_class_name('andromeda-drawer-symbolic-icon'));
        check(`drawer rev13: ${scheme} symbolic circles40, glyph24 and row/text insets16/12`, circles.length > 0 &&
            circles.every(icon => near(icon.width, 40) && near(icon.height, 40) && icon.child.icon_size === 24 &&
                corners(icon, [20, 20, 20, 20]) &&
                Math.abs(icon.get_theme_node().get_background_color().alpha - 255 * 0.08) <= 1) &&
            groups.every(group => feature._resultChildren(group).every(row => {
                const [icon, text] = row.child.get_children();
                return near(start(icon) - start(row), 16) && near(start(text) - start(icon) - icon.width, 12);
            })));
        const webHeader = feature._resultRows.get('web-header');
        const chevron = webHeader.child.last_child;
        check(`drawer rev13: ${scheme} Web Search header chevron20 centred45 from end`,
            chevron.icon_size === 20 && near(readingStartX(chevron, !rtl) - readingStartX(feature._panel, !rtl) + chevron.width / 2, 45) &&
            webHeader.can_focus && webHeader.accessible_name === 'Web Search');
        // Compare with the grid's columns, not its first buttons: a non-app tile in the first row
        // shifts _gridButtons (apps only), so the fourth result has no fourth app to match.
        const columns = [...new Set(feature._gridButtons.map(button => Math.round(start(button))))];
        const appCells = sectionRows('Apps').map(start);
        check(`drawer rev13: ${scheme} app cells stay aligned to grid columns`, appCells.every((edge, i) =>
            columns.some(x => Math.abs(edge - x) <= 1) && (!i || edge > appCells[i - 1])), {cells: appCells, columns});
        const file = sectionRows('Files')[0];
        const texts = file.child.last_child.get_children();
        check(`drawer rev13: ${scheme} subtitle is inline after title with bullet`, texts.length === 2 &&
            texts[1].text === `${separator}Documents` &&
            Math.abs(start(texts[1]) - start(texts[0]) - texts[0].width) <= 1);
    };
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const scheme = desktop.get_value('color-scheme');
    try {
        for (const value of ['prefer-dark', 'default']) {
            desktop.set_string('color-scheme', value);
            await ext.stateObj._features.get('dynamic-color')?.whenIdle();
            await wait(200);
            await geometry(value);
            if (mode === 'shots' || mode === 'drawer-search')
                await shot(value === 'prefer-dark' ? 'drawer-search-dark' : 'drawer-search-light', feature._panel);
        }
    } finally {
        desktop.set_value('color-scheme', scheme);
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
    }
    const webHeader = feature._resultRows.get('web-header');
    const webRow = sectionRows('Web Search')[0];
    sectionRows('Apps').at(-1).grab_key_focus();
    key(Clutter.KEY_Down);
    check('drawer rev13: Down from app cells focuses Settings', await poll(() => global.stage.key_focus === sectionRows('Settings')[0]));
    sectionRows('Settings').at(-1).grab_key_focus();
    key(Clutter.KEY_Down);
    check('drawer rev13: Down from Settings focuses Web Search header', await poll(() => global.stage.key_focus === webHeader));
    key(Clutter.KEY_Tab);
    check('drawer rev13: Tab follows header with query row', await poll(() => global.stage.key_focus === webRow));
    key(Clutter.KEY_Down);
    check('drawer rev13: Down follows query with Files', await poll(() => global.stage.key_focus === sectionRows('Files')[0]));
    const provider = feature._providers.find(item => item.id === 'org.gnome.Nautilus.desktop');
    const result = feature._providerResults.get(provider.id);
    const previous = result.metas[0];
    const rowKey = `${provider.id}:${previous.id}`;
    const previousRow = feature._resultRows.get(rowKey);
    let destroyed = false;
    previousRow.connect('destroy', () => { destroyed = true; });
    result.metas[0] = {...previous, description: 'Updated folder',
        createIcon: size => new St.Icon({icon_name: 'document-open-symbolic', icon_size: size})};
    feature._renderResults();
    await paintFrame();
    const replacement = feature._resultRows.get(rowKey);
    check('drawer rev13: reused provider id updates icon and inline subtitle', destroyed &&
        replacement.accessible_name.endsWith(', Updated folder') &&
        replacement.child.first_child.child.icon_name === 'document-open-symbolic' &&
        replacement.child.last_child.last_child.text === `${separator}Updated folder`);
    result.metas[0] = {...previous, createIcon: size => new St.Icon({icon_name: 'image-x-generic', icon_size: size})};
    feature._renderResults();
    await paintFrame();
    const thumbnail = feature._resultRows.get(rowKey).child.first_child;
    check('drawer rev13: mime/thumbnail icon keeps 40px box',
        near(thumbnail.width, 40) && near(thumbnail.height, 40), {w: thumbnail.width, h: thumbnail.height, effect: !!thumbnail.get_effect('andromeda-drawer-thumbnail-clip')});
    result.metas[0] = previous;
    const providers = feature._providers;
    let launched = null;
    const openPreferences = ext.stateObj.openPreferences;
    let prefsCalls = 0;
    const extras = Array.from({length: 7}, (_, i) => ({id: `andromeda-provider-${i}.desktop`, canLaunchSearch: i < 6,
        appInfo: {get_name: () => `Provider ${i}`, get_display_name: () => `Provider ${i}`,
            get_icon: () => new Gio.ThemedIcon({name: 'folder-symbolic'})},
        launchSearch: terms => { launched = terms; }}));
    try {
        // An obsolete row index used to launch a real preferences window here,
        // leaving it alive through the later motion checks (base2-s1 shell.log).
        ext.stateObj.openPreferences = () => { prefsCalls++; };
        feature._providers = [...extras, ...providers];
        feature._providerResults.set(extras[0].id, {provider: extras[0], metas: [{id: 'other-result',
            name: 'Other provider result', description: 'Inline detail'}]});
        feature._renderResults();
        await paintFrame();
        check('drawer rev13: provider sections retain visual order',
            sectionTitles().join(',') === 'Apps,Settings,Web Search,Files,Provider 0,Search in Apps');
        const actions = sectionRows('Search in Apps');
        // Spec 65 Rev 3 adds one Andromeda row outside the browser + five-provider cap.
        check('drawer rev13: browser and five providers plus Andromeda Settings in order', actions.length === 7 &&
            actions.map(row => row.accessible_name).join(',') ===
                'Search on DuckDuckGo,Search on Files,Search on Settings,Search on Andromeda Settings,Search on Provider 0,Search on Provider 1,Search on Provider 2' &&
            actions[3] === feature._resultRows.get('launch:andromeda-settings'));
        const {IconPlate} = await import(`file://${ext.path}/lib/iconPlate.js`);
        check('drawer rev13: provider launchers use 40px app plates', actions.slice(1).every(row =>
            row.child.first_child instanceof IconPlate && near(row.child.first_child.width, 40)));
        feature._resultRows.get(`launch:${extras[0].id}`)._drawerActivate();
        check('drawer rev13: another loaded provider launches with current terms', !feature.isOpen &&
            launched?.join(' ') === 'Andromeda drawer' && prefsCalls === 0);
    } finally {
        ext.stateObj.openPreferences = openPreferences;
        feature._providers = providers;
        feature._providerResults.delete(extras[0].id);
    }
    const searchWeb = feature._searchWeb;
    let query = null;
    try {
        feature._searchWeb = value => { query = value; };
        feature.open();
        feature._entry.set_text('Andromeda drawer');
        let target;
        const aimed = await poll(() => {
            const header = feature._resultRows.get('web-header');
            const chevron = header?.child.last_child;
            if (!feature.isOpen || feature.isAnimating || feature._providerResults.size !== 2 ||
                !chevron?.mapped || !chevron.has_allocation() || !feature._scroll.has_allocation())
                return false;

            const box = allocatedBounds(chevron);
            const viewport = allocatedBounds(feature._scroll);
            const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height / 2);
            target = {x, y, viewport};
            if (y < viewport.y || y >= viewport.bottom) {
                const adjustment = feature._scroll.vadjustment;
                adjustment.value = Math.clamp(adjustment.value + y - (viewport.y + viewport.height / 2),
                    adjustment.lower, Math.max(adjustment.lower, adjustment.upper - adjustment.page_size));
                return false;
            }
            const [px, py] = global.get_pointer();
            if (Math.abs(px - x) > 1 || Math.abs(py - y) > 1) {
                pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
                return false;
            }
            const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, px, py);
            return !!picked?.has_pointer && header.contains(picked);
        }, 3000, 20);
        if (aimed) {
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        }
        const activated = aimed && await poll(() => !feature.isOpen && query === 'Andromeda drawer');
        check('drawer rev13: clicking header chevron searches query and closes drawer', activated,
            {aimed, target, pointer: global.get_pointer(), open: feature.isOpen, animating: feature.isAnimating,
                providers: feature._providerResults.size, query});
    } finally {
        feature._searchWeb = searchWeb;
        feature.close(false);
    }
    await iconPlateSchemeChanges(ext, check);
}

function drawerTraceSummary(frames, opening, hz, timed, software = false) {
    const initial = opening ? 0 : 1, target = opening ? 1 : 0;
    const progress = frames.map(row => row.actors?.sheet?.progress);
    // A timeline's zero-delta first tick need not paint. The measured gaps
    // start between moving paints, after that tick and the warm paint.
    const first = frames.findIndex((row, i) => Number.isFinite(progress[i]) &&
        !row.actors.sheet.warm && progress[i] !== initial && (!timed || row.actors.sheet.tickDeltaMs > 0));
    const end = frames.findIndex((row, i) => i >= first && !row.actors?.sheet?.pending &&
        !row.actors?.sheet?.timelineCount && progress[i] === target);
    const moving = first < 0 ? [] : frames.slice(first, end < 0 ? undefined : end + 1);
    const gaps = moving.slice(1).map(row => row.gap_us);
    const knownGaps = gaps.filter(Number.isFinite);
    const missing = {progress: progress.filter(value => !Number.isFinite(value)).length,
        gaps: gaps.length - knownGaps.length};
    const firstMoveFraction = moving.length ? Math.abs(progress[first] - initial) : null;
    const monotonic = progress.every((value, i) => Number.isFinite(value) && (!i ||
        (opening ? value >= progress[i - 1] : value <= progress[i - 1])));
    const limitUs = 1500000 / hz;
    const late = moving.slice(1).flatMap(row => {
        const tickDeltaMs = row.actors?.sheet?.tickDeltaMs;
        const dispatchLate = tickDeltaMs * 1000 > limitUs;
        if (!dispatchLate && !(row.gap_us > limitUs))
            return [];
        return [{frame: row.frame, gap_us: row.gap_us, tickDeltaMs,
            kind: dispatchLate ? 'timeline-dispatch' : 'paint-gap', layout_us: row.layout_us,
            paint_us: row.paint_us, progress: row.actors?.sheet?.timelineProgress,
            surface: row.actors?.sheet?.surface, grid: row.actors?.grid}];
    });
    const counts = {};
    for (const key of ['relayouts', 'allocations', 'allocationChanges', 'styles',
        'sourcePaints', 'composites', 'dirtyPaints', 'blurRedraws']) {
        const values = moving.map(row => row.actors?.grid?.[key]);
        missing[key] = values.filter(value => !Number.isFinite(value)).length;
        const known = values.filter(Number.isFinite);
        counts[key] = known.length ? known.reduce((a, b) => a + b, 0) : null;
    }
    const surfaces = moving.filter(row => row.actors?.sheet?.surface);
    const fbos = surfaces.map(row => row.actors?.grid?.fbo);
    const knownFbos = fbos.filter(fbo => Number.isFinite(fbo?.width) && Number.isFinite(fbo?.height));
    missing.fbo = fbos.length - knownFbos.length;
    const bounded = surfaces.length > 0 && surfaces.every(row => {
        const sheet = row.actors.sheet, fbo = row.actors?.grid?.fbo;
        return fbo?.width > 0 && fbo?.height > 0 && Number.isFinite(sheet.width) &&
            Number.isFinite(sheet.height) && sheet.resourceScale > 0 &&
            fbo.width <= Math.ceil((sheet.width + 4) * sheet.resourceScale) &&
            fbo.height <= Math.ceil((sheet.height + 4) * sheet.resourceScale);
    });
    const checks = [
        ['complete motion samples recorded', first >= 0 && end >= first && moving.length > 1 &&
            Object.values(missing).every(count => count === 0), {missing}],
        ['output refresh is known', hz > 0, {hz}],
        ['progress is monotonic', monotonic, {progress}],
        ['framebuffer is bounded to the sheet', bounded, {fbos}],
    ];
    if (timed) {
        // On software, allow isolated gaps between cheap cached paints if
        // the timeline kept ticking on time.
        const cachedLate = late.filter(row => {
            const {grid} = row;
            return row.kind === 'paint-gap' && Number.isFinite(row.layout_us) && Number.isFinite(row.paint_us) &&
                row.layout_us + row.paint_us <= limitUs &&
                !grid?.allocationChanges && !grid?.styles && !grid?.blurRedraws;
        });
        const tolerated = software && cachedLate.length === late.length &&
            late.length <= Math.floor(knownGaps.length / 10) + 1;
        checks.push(['no gap over 1.5 refresh periods after first moving frame', hz > 0 &&
            knownGaps.length > 0 && !missing.gaps && (!late.length || tolerated),
        {hz, software, late}]);
        checks.push(['first moving frame travels less than 20 percent',
            firstMoveFraction !== null && firstMoveFraction < 0.2, {firstMoveFraction}]);
    }
    const missedMotion = moving.length === 1 && progress[first] === target &&
        frames.slice(0, first).some(row => row.actors?.sheet?.surface && row.actors.sheet.timelineCount &&
            Number.isFinite(row.actors.sheet.duration_ms)) &&
        moving[0].gap_us >= frames[first - 1]?.actors?.sheet?.duration_ms * 1000;
    return {checks, summary: {hz, timed, software, missedMotion, frames: moving.length, totalFrames: frames.length,
        maxGap_us: knownGaps.length ? Math.max(...knownGaps) : null, firstMoveFraction,
        ...counts, fbos: [...new Set(knownFbos.map(fbo => `${fbo.width}x${fbo.height}`))], missing}};
}

async function drawerWindows(ext, check, requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1)) {
    if (!['keyfile', 'memory'].includes(GLib.getenv('GSETTINGS_BACKEND')))
        throw new Error('drawerWindows requires isolated settings');
    const settings = ext.stateObj._settings;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const manager = global.workspace_manager;
    const previousDesk = manager.get_active_workspace();
    const saved = [[settings, 'drawer-web-suggestions'], [settings, 'drawer-web-suggestions-asked'], [settings, 'drawer-dictionary'],
        [desktop, 'text-scaling-factor'], [mutter, 'dynamic-workspaces'], [wm, 'num-workspaces'], [wm, 'workspace-names']]
        .map(([object, key]) => [object, key, object.get_user_value(key)]);
    const monitorScale = global.display.get_monitor_scale(Main.layoutManager.primaryIndex);
    const restoreScale = Math.abs(monitorScale - requestedScale) < 0.01
        ? null : await probeScale(check, requestedScale, false, requestedScale === 2 ? 2 : null);
    const appId = 'org.gnome.AndromedaDrawerWindowProbe';
    const desktopId = `${appId}.desktop`;
    const directory = `${GLib.get_user_data_dir()}/applications`;
    const file = Gio.File.new_for_path(`${directory}/${desktopId}`);
    const appSystem = Shell.AppSystem.get_default();
    const tracker = Shell.WindowTracker.get_default();
    const clients = new Map();
    const appName = 'Drawer Window Probe';
    const offset = shellLogOffset();
    let drawer, fixtureInstalled = false;
    const until = async (label, predicate) => {
        const passed = await poll(predicate, 12000, 20);
        check(`drawerWindows: ${label}`, passed);
        if (!passed)
            throw new Error(label);
    };
    const windowFor = pid => global.display.list_all_windows().find(window => window.get_pid() === pid);
    const launch = async (title, desk, ...args) => {
        const client = spawnTaskbarWindow(ext, appId, `--title=${title}`, ...args);
        const pid = Number(client.get_identifier());
        clients.set(client, pid);
        await until(`${title} mapped`, () => windowFor(pid)?.get_compositor_private()?.mapped &&
            tracker.get_window_app(windowFor(pid))?.get_id() === desktopId);
        const window = windowFor(pid);
        window.move_to_monitor(Main.layoutManager.primaryIndex);
        window.change_workspace(desk);
        return {window, client};
    };
    const rowFor = window => drawer._resultRows.get(`windows:${window.get_stable_sequence()}`);
    const open = async query => {
        drawer.open();
        await until('drawer opened', () => drawer.isOpen && !drawer.isAnimating);
        drawer._entry.set_text(query);
        await until('search transition finished', () => drawer._results.mapped && !drawer.isAnimating);
    };
    try {
        Main.overview.hide();
        Main.panel.statusArea.quickSettings.menu.close({animate: false});
        settings.set_boolean('drawer-web-suggestions', false);
        settings.set_boolean('drawer-web-suggestions-asked', true);
        settings.set_boolean('drawer-dictionary', false);
        mutter.set_boolean('dynamic-workspaces', false);
        wm.set_int('num-workspaces', Math.max(3, manager.n_workspaces));
        const names = wm.get_strv('workspace-names');
        wm.set_strv('workspace-names', ['Home', 'Research Workspace', '', ...names.slice(3)]);
        await until('at least three desks available', () => manager.n_workspaces >= 3);
        const [first, second, third] = [0, 1, 2].map(index => manager.get_workspace_by_index(index));
        first.activate(global.get_current_time());
        drawer = await featureReady(ext, 'app-drawer');
        drawer.close(false);
        if (file.query_exists(null))
            throw new Error('drawerWindows fixture desktop file already exists');
        GLib.mkdir_with_parents(directory, 0o755);
        GLib.file_set_contents(file.get_path(), `[Desktop Entry]\nType=Application\nName=${appName}\nExec=true\nIcon=utilities-terminal\n`);
        fixtureInstalled = true;
        await until('fixture app indexed', () => appSystem.lookup_app(desktopId) && drawer._apps.some(app => app.get_id() === desktopId));
        await launch('Drawer window notes', first);
        const renamed = `Café archive plan ${'with a long window title '.repeat(8).trim()}`;
        const target = await launch('Café archive', second, `--renamed-title=${renamed}`);
        const closing = await launch('Quarterly ledger', third);
        first.activate(global.get_current_time());
        target.window.minimize();
        await until('window on the second desk minimized', () => target.window.minimized &&
            target.window.get_workspace() === second && closing.window.get_workspace() === third);

        await open('cafe arc');
        const row = rowFor(target.window);
        check('drawerWindows: folded title finds the minimized window and its named desk', !!row &&
            drawer._resultChildren(drawer._results)[0] === drawer._resultSections.get('windows').header &&
            row._drawerDeskPill.text === 'Research Workspace' &&
            row.accessible_name === `Café archive, ${appName}, Research Workspace`);
        if (!row)
            throw new Error('drawerWindows: missing minimized window row');
        drawer._entry.set_text('cafe archive');
        row.grab_key_focus();
        target.client.send_signal(10); // SIGUSR1 changes the title in the GTK fixture.
        await until('retitle refreshes the same focused row', () => rowFor(target.window) === row &&
            row._drawerTitleLabel.text === renamed && global.stage.key_focus === row);

        desktop.set_double('text-scaling-factor', Math.max(1.75, desktop.get_double('text-scaling-factor')));
        const pill = row._drawerDeskPill;
        const title = row._drawerTitleLabel;
        const uiScale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        for (const [direction, rtl] of [[Clutter.TextDirection.LTR, false], [Clutter.TextDirection.RTL, true]]) {
            row.child.set_text_direction(direction);
            await paintFrame();
            const bounds = allocatedBounds(pill);
            const titleBounds = allocatedBounds(title);
            check(`drawerWindows: ${rtl ? 'RTL' : 'LTR'} keeps the Large Text pill whole`,
                bounds.width >= pill.get_preferred_width(-1)[1] - 1 && bounds.height >= 24 * uiScale - 1 &&
                titleBounds.width < title.get_preferred_width(-1)[1] &&
                (rtl ? bounds.right <= titleBounds.x : bounds.x >= titleBounds.right));
        }
        row.emit('clicked', Clutter.BUTTON_PRIMARY);
        await until('activation closes the drawer, switches to the second desk and focuses the window', () =>
            !drawer.isOpen && !drawer.isAnimating && manager.get_active_workspace() === second &&
            global.display.focus_window === target.window && !target.window.minimized);

        await open('quarterly ledger');
        check('drawerWindows: a desk with no custom name uses its number', rowFor(closing.window)?._drawerDeskPill.text === 'Desk 3');
        closing.window.delete(global.get_current_time());
        await until('closing a window removes its section with the drawer still open', () =>
            drawer.isOpen && !drawer._resultSections.has('windows'));
        drawer._entry.set_text('drawer win');
        const app = drawer._resultRows.get(`applications:${desktopId}`);
        check('drawerWindows: Windows stays above Apps', !!app && drawer._resultSections.has('windows') &&
            drawer._resultChildren(drawer._results)[0] === drawer._resultSections.get('windows').header);
        const activate = Shell.App.prototype.activate;
        let activated = null;
        try {
            Shell.App.prototype.activate = function () { activated = this.get_id(); };
            await drawer._activateFirst();
            check('drawerWindows: Enter still activates a matching app-name prefix', activated === desktopId && !drawer.isOpen);
        } finally {
            Shell.App.prototype.activate = activate;
        }
    } finally {
        drawer?.close(false);
        for (const client of clients.keys())
            client.force_exit();
        await poll(() => [...clients.values()].every(pid => !windowFor(pid)), 5000, 20);
        previousDesk.activate(global.get_current_time());
        for (const [object, key, value] of saved.reverse()) {
            if (value)
                object.set_value(key, value);
            else
                object.reset(key);
        }
        if (fixtureInstalled)
            file.delete(null);
        await restoreScale?.();
    }
    const errors = shellErrorLines(readShellLogSince(offset), /JS ERROR|CRITICAL/);
    check('drawerWindows: no Shell errors or criticals', !errors.length, errors);
}

async function drawerDictionary(ext, check, requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1)) {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('drawerDictionary requires the isolated keyfile backend');
    const settings = ext.stateObj._settings;
    const keys = ['drawer-dictionary', 'drawer-web-suggestions'];
    const saved = new Map(keys.map(key => [key, settings.get_user_value(key)]));
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const savedScheme = desktop.get_user_value('color-scheme');
    const clipboard = St.Clipboard.get_default();
    const clipboardText = () => new Promise(resolve =>
        clipboard.get_text(St.ClipboardType.CLIPBOARD, (_clipboard, text) => resolve(text)));
    const savedClipboard = await clipboardText();
    const offset = shellLogOffset();
    const monitorScale = () => global.display.get_monitor_scale(Main.layoutManager.primaryIndex);
    const restoreScale = Math.abs(monitorScale() - requestedScale) < 0.01
        ? null : await probeScale(check, requestedScale);
    const rss = () => Number(/VmRSS:\s+(\d+) kB/.exec(
        new TextDecoder().decode(GLib.file_get_contents('/proc/self/status')[1]))?.[1]);
    const labels = actor => actor instanceof St.Label ? [actor.text] : actor.get_children().flatMap(labels);
    const current = () => drawer._resultRows.get('dictionary');
    const settled = () => drawer._renderedQuery === drawer._entry.get_text() &&
        !drawer._searchTimeoutId && !drawer._searchTimeline && !drawer._resultsRenderId;
    const expectedClipboard = [
        'ad hoc', 'adjective', '1. often improvised or impromptu ("an ad hoc committee meeting")',
        '2. for or concerned with one specific purpose ("a coordinated policy instead of ad hoc decisions")',
        'adverb', '1. for one specific case ("they were appointed ad hoc")',
    ].join('\n');
    let releaseFirstLookup;
    const firstLookupMayRender = new Promise(resolve => { releaseFirstLookup = resolve; });
    let drawer, reader, measurements;
    try {
        settings.set_boolean('drawer-dictionary', true);
        settings.set_boolean('drawer-web-suggestions', false);
        drawer = await featureReady(ext, 'app-drawer');
        drawer.close(false);
        drawer.open();
        if (!await poll(() => drawer.isOpen && !drawer.isAnimating, 3000))
            throw new Error('drawerDictionary: app drawer did not open');
        check('drawerDictionary: requested scale is active', Math.abs(monitorScale() - requestedScale) < 0.01);
        reader = drawer._dictionary._dictionary;
        const lookup = reader.lookup;
        reader.lookup = async function (...args) {
            delete reader.lookup;
            const indexCached = !!reader._index;
            const beforeKiB = rss();
            const start = GLib.get_monotonic_time();
            const result = await lookup.apply(reader, args);
            const elapsedMs = (GLib.get_monotonic_time() - start) / 1000;
            measurements = {elapsedMs, beforeKiB, afterKiB: rss(), indexCached};
            log(`drawerDictionary: first lookup ${JSON.stringify(measurements)}`);
            await firstLookupMayRender;
            return result;
        };

        const focusEntry = async () => {
            drawer._entry.grab_key_focus();
            await paintFrame();
            if (!await poll(() => global.stage.key_focus === drawer._entry.clutter_text &&
                !!Main.inputMethod.currentFocus))
                throw new Error('drawerDictionary: search entry did not acquire input-method focus');
        };
        const type = async query => {
            await focusEntry();
            drawer._entry.set_text(query);
            // Let Clutter process the editable text update before moving focus to a result.
            await paintFrame();
        };
        await type('what is ad-hoc');
        const web = drawer._resultRows.get('web-query');
        web?.grab_key_focus();
        releaseFirstLookup();
        if (!await poll(() => settled() && current()?.mapped, 4000))
            throw new Error('drawerDictionary: ad hoc card did not appear');
        check('drawerDictionary: first lookup time and RSS measured',
            Number.isFinite(measurements?.elapsedMs) && measurements.beforeKiB > 0 && measurements.afterKiB > 0);
        check('drawerDictionary: a late card keeps the focused row', !!web && global.stage.key_focus === web);
        drawer._entry.grab_key_focus();
        drawer._scroll.vadjustment.value = 0;
        await paintFrame();
        const card = current();
        const copy = card._drawerButtons[1];
        check('drawerDictionary: card first, then Copy in keyboard order',
            drawer._resultChildren(drawer._results)[0] === card && drawer._resultButtons[0] === card &&
            drawer._resultButtons[1] === copy && card.can_focus && copy.can_focus &&
            card.accessible_name === 'Definition of ad hoc: adjective, often improvised or impromptu' &&
            copy.accessible_name === 'Copy definition');
        check('drawerDictionary: ad hoc headword, adjective and first definition',
            ['ad hoc', 'adjective', 'often improvised or impromptu'].every(text => labels(card).includes(text)));
        const {x1, x2, y1, y2} = card.allocation;
        const node = card.get_theme_node();
        const [, contentHeight] = card.child.get_preferred_height(node.adjust_for_width(x2 - x1));
        const [, requiredHeight] = node.adjust_preferred_height(contentHeight, contentHeight);
        const nextHeader = card.get_next_sibling();
        check('drawerDictionary: the card fits its wrapped content above the next section',
            y2 - y1 >= requiredHeight - 1 && !!nextHeader?._drawerSectionTitle && nextHeader.allocation.y1 >= y2 &&
            !nextHeader.has_style_class_name('andromeda-drawer-section-first'),
            {height: y2 - y1, requiredHeight, nextHeaderY: nextHeader?.allocation.y1});

        if (mode === 'shots') {
            // Imported here: host tests run this step's scale path without the Shell's modules.
            const {isLightShell, wantsLightClass} = await import(`file://${ext.path}/lib/shellStyle.js`);
            for (const [scheme, light] of [['prefer-light', true], ['prefer-dark', false]]) {
                desktop.set_string('color-scheme', scheme);
                const themeReady = await poll(() =>
                    isLightShell() === light && drawer._panel.has_style_class_name('andromeda-drawer-light') === wantsLightClass(), 3000);
                check(`drawerDictionary: ${scheme} theme ready`, themeReady);
                await ext.stateObj._features.get('dynamic-color')?.whenIdle();
                await paintFrame();
                await shot(`drawer-dictionary-${light ? 'light' : 'dark'}`, drawer._panel);
            }
        }

        const seat = global.stage.context.get_backend().get_default_seat();
        const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        const keyboard = bouncerKeyboardDevice();
        const [x, y] = copy.get_transformed_position();
        const [width, height] = copy.get_transformed_size();
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x + width / 2, y + height / 2);
        await paintFrame();
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        check('drawerDictionary: clicking Copy shows Copied and copies only the displayed senses',
            await poll(() => labels(copy).includes('Copied')) && await clipboardText() === expectedClipboard &&
            drawer.isOpen);
        check('drawerDictionary: Copy label resets', await poll(() => labels(copy).includes('Copy'), 2000));
        clipboard.set_text(St.ClipboardType.CLIPBOARD, '');
        await focusEntry();
        tapKey(keyboard, Clutter.KEY_Return);
        check('drawerDictionary: entry Enter copies the first result and leaves the drawer open',
            await poll(() => labels(copy).includes('Copied')) && await clipboardText() === expectedClipboard &&
            drawer.isOpen);

        await type('serendipity');
        check('drawerDictionary: lone word shows when Apps and Settings are empty',
            await poll(() => settled() && !!current(), 6000) && labels(current()).includes('serendipity'));
        await type('terminal');
        await poll(settled, 3000);
        check('drawerDictionary: a Terminal app match suppresses the card',
            settled() && drawer._appResults.length > 0 && !current());

        await type('what is ad-hoc');
        check('drawerDictionary: explicit query restores the card', await poll(() => settled() && !!current(), 3000));
        settings.set_boolean('drawer-dictionary', false);
        check('drawerDictionary: turning the key off removes the current card',
            await poll(() => !current()));
        await type('');
        await type('what is ad-hoc');
        check('drawerDictionary: explicit query stays hidden while the key is off',
            await poll(settled, 3000) && !current());
        settings.set_boolean('drawer-dictionary', true);
        await paintFrame();
        check('drawerDictionary: enabling takes effect on the next query', !current());
    } finally {
        releaseFirstLookup();
        if (reader)
            delete reader.lookup;
        drawer?.close(false);
        clipboard.set_text(St.ClipboardType.CLIPBOARD, savedClipboard ?? '');
        for (const [key, value] of saved) {
            if (value)
                settings.set_value(key, value);
            else
                settings.reset(key);
        }
        if (savedScheme)
            desktop.set_value('color-scheme', savedScheme);
        else
            desktop.reset('color-scheme');
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
        await restoreScale?.();
    }
    const errors = shellErrorsSince(offset, /JS ERROR|CRITICAL|Can't update stage views/);
    check('drawerDictionary: no shell errors', !errors.length, errors);
}

async function drawerFilletsUndimmed(ext, check) {
    const step = 'drawerFilletsUndimmed';
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error(`${step} requires the isolated keyfile backend`);
    const settings = ext.stateObj._settings;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const switches = ['taskbar-always-show',
        'window-tiling-quarters', 'window-tiling-divider'];
    const saved = new Map([...switches, 'taskbar-position'].map(key => [key, settings.get_value(key)]));
    const scheme = iface.get_value('color-scheme');
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = requested !== 1 ? await probeScale(check, requested, false, requested === 2 ? 2 : null) : null;
    const offset = shellLogOffset();
    const until = async (name, predicate) => {
        if (!await poll(predicate, 5000, 10))
            throw new Error(`${step}: ${name}`);
    };
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    launcher.setenv('GDK_BACKEND', 'wayland', true);
    launcher.unsetenv('DISPLAY');
    const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
    if (display)
        launcher.setenv('WAYLAND_DISPLAY', display, true);
    const clients = [];
    let drawer;
    try {
        await probeDesktop(ext, check, step);
        for (const key of switches)
            settings.set_boolean(key, true);
        settings.set_string('taskbar-position', 'bottom');
        iface.set_string('color-scheme', 'prefer-light');
        const taskbar = await featureReady(ext, 'taskbar');
        const tiling = await featureReady(ext, 'window-tiling');
        drawer = await featureReady(ext, 'app-drawer');
        await until('light theme is ready', () => drawer._scrim.has_style_class_name('andromeda-drawer-light'));
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
        const monitor = Main.layoutManager.primaryIndex;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        check(`${step}: requested scale is active`, Math.abs(global.display.get_monitor_scale(monitor) - requested) < 0.01 &&
            scale === (requested === 2 ? 2 : 1));
        await until('bottom taskbar reserves a strut', () => {
            const area = Main.layoutManager.getWorkAreaForMonitor(monitor);
            return taskbar.getBarActor(monitor)?._edgeName === 'bottom' &&
                taskbar.getBottomBarSurface(monitor, area.y + area.height)?.mapped;
        });
        const windows = [];
        for (const side of ['left', 'right']) {
            const child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`,
                `org.gnome.AndromedaDrawerFillets.${side}`, '--gtk-headerbar', '--background=#202020']);
            clients.push(child);
            let window;
            await until(`${side} fixture mapped`, () => {
                window = global.display.list_all_windows().find(candidate => candidate.get_pid() === Number(child.get_identifier()));
                return window && tiling._windows.has(window) && windowMotionDone(window);
            });
            await tiling.tile(window, side, monitor);
            await until(`${side} fixture snapped`, () => tiling.getTile(window) === side && windowMotionDone(window));
            windows.push(window);
        }
        const bar = taskbar.getBarActor(monitor);
        const barY = bar._restingRect.y;
        const fillet = () => bar._tileFillets?.get(`${windows[0].get_id()}:bottom-left`);
        await until('split pair and bottom fillet are painted', () =>
            tiling._dividers.get(monitor)?.hasPair(...windows) && fillet()?.mapped);
        const frame = windows[0].get_frame_rect();
        const windowPoint = [frame.x + 32 * scale, frame.y + Math.floor(frame.height / 3)];
        const pointer = global.stage.get_context().get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), ...windowPoint);
        await paintFrame();
        const corner = fillet();
        const [filletX, filletY] = corner.get_transformed_position().map(Math.round);
        const [filletWidth, filletHeight] = corner.get_transformed_size().map(Math.round);
        const captureArc = async () => {
            // Exclude the seam at the bottom of the fillet.
            const image = await captureArea(filletX, filletY, filletWidth, filletHeight - 2 * scale);
            const pixels = image.get_pixels();
            return Array.from({length: image.width * image.height}, (_, index) => {
                const offset = Math.floor(index / image.width) * image.rowstride + index % image.width * image.n_channels;
                return [...pixels.slice(offset, offset + 3)];
            });
        };
        const captureBehindArc = async () => {
            corner.hide();
            try {
                await paintFrame();
                return await captureArc();
            } finally {
                corner.show();
            }
        };
        const seamX = frame.x + Math.floor(frame.width / 4);
        const barColor = await pixelAt(frame.x + scale, barY + 2 * scale);
        const before = await pixelAt(...windowPoint);
        const closedArc = await captureArc();
        const undimmedBehindArc = await captureBehindArc();

        drawer.open(null, monitor);
        await until('drawer is fully open', () => drawer.isOpen && drawer._openProgress === 1 && !drawer.isAnimating);
        await paintFrame();
        check(`${step}: scrim sits directly below the taskbar`, drawer._scrim.get_parent() === Main.uiGroup &&
            drawer._scrim.get_next_sibling() === bar);
        const filletColor = await pixelAt(filletX + scale, barY - scale - 1);
        const seamColor = await pixelAt(seamX, barY - 1);
        const after = await pixelAt(...windowPoint);
        const matchesBar = pixel => pixel.every((value, i) => Math.abs(value - barColor[i]) <= 2);
        check(`${step}: fillet matches the bar`, matchesBar(filletColor), {filletColor, barColor});
        check(`${step}: seam matches the bar`, matchesBar(seamColor), {seamColor, barColor});
        // Light scrim: black at 20%.
        check(`${step}: window is dimmed by the scrim`,
            after.every((value, i) => Math.abs(value - Math.round(before[i] * 0.8)) <= 2), {before, after});

        const openArc = await captureArc();
        const dimmedBehindArc = await captureBehindArc();
        // Infer coverage from the closed drawer. Use the strongest contrast to
        // keep rounding noise small, then blend once over the dimmed background.
        let arc = null;
        for (const [index, closed] of closedArc.entries()) {
            const background = undimmedBehindArc[index];
            const contrast = barColor.map((value, channel) => value - background[channel]);
            const channel = contrast.reduce((best, value, i) => Math.abs(value) > Math.abs(contrast[best]) ? i : best, 0);
            const strongest = Math.abs(contrast[channel]);
            if (strongest < 24)
                continue;
            const coverage = (closed[channel] - background[channel]) / contrast[channel];
            if (coverage < 0.25 || coverage > 0.75 || strongest <= (arc?.contrast ?? 0))
                continue;
            const dimmed = dimmedBehindArc[index];
            const expected = barColor.map((value, i) => Math.round(value * coverage + dimmed[i] * (1 - coverage)));
            arc = {coverage, contrast: strongest, actual: openArc[index], expected};
        }
        check(`${step}: fillet arc is one blend over the dimmed window`,
            !!arc && arc.actual.every((value, i) => Math.abs(value - arc.expected[i]) <= 3), arc);
    } finally {
        drawer?.close(false);
        for (const child of clients)
            child.force_exit();
        await Promise.all(clients.map(child => new Promise(resolve => child.wait_async(null, () => resolve()))));
        for (const [key, value] of saved)
            settings.set_value(key, value);
        iface.set_value('color-scheme', scheme);
        await restoreScale?.();
    }
    const errors = shellErrorsSince(offset, /JS ERROR|CRITICAL/);
    check(`${step}: no JS errors or criticals`, !errors.length, errors);
}

async function drawerMemory(ext, check) {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('drawerMemory requires the isolated keyfile backend');
    const settings = ext.stateObj._settings;
    const keys = ['debug-motion-trace'];
    const saved = keys.map(key => settings.get_user_value(key));
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = requested !== 1 ? await probeScale(check, requested) : null;
    let drawer;
    try {
        if (requested !== 1)
            check('drawerMemory: requested scale available', !!restoreScale && Math.abs(restoreScale.scale - requested) < 0.01);
        await probeDesktop(ext, check, 'drawerMemory');
        settings.set_boolean('debug-motion-trace', false);
        drawer = await featureReady(ext, 'app-drawer');
        await motionPreferenceSettled(ext);

        let offscreens = 0;
        const result = await graphicsMemoryGrowth('drawerMemory', 20, async () => {
            for (const open of [true, false]) {
                drawer[open ? 'open' : 'close']();
                let offscreen = false;
                if (!await poll(() => {
                    offscreen ||= drawer._surface.enabled;
                    return drawer.isOpen === open && !drawer.isAnimating;
                }, 5000))
                    throw new Error(`drawerMemory: ${open ? 'open' : 'close'} did not settle`);
                offscreens += offscreen;
            }
        }, () => { offscreens = 0; });
        if (!result)
            return;
        check('drawerMemory: every motion used the offscreen surface', offscreens === 40, {offscreens});
        check('drawerMemory: graphics memory grew by less than 100 MB', result.grown < 100_000_000, result, true);
    } finally {
        drawer?.close(false);
        keys.forEach((key, i) => saved[i] ? settings.set_value(key, saved[i]) : settings.reset(key));
        await restoreScale?.();
    }
}

// PROBE_MODE=drawer-motion (normal-speed timings); motion also saves filmstrips.
async function drawerOpenTrace(ext, check, film = mode === 'motion') {
    check('drawer trace: isolated settings backend', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = await probeScale(check, requested);
    // Let the scale change's dynamic color apply and greeter export finish before measuring.
    await ext.stateObj._features.get('dynamic-color')?.whenIdle();
    await paintFrame();
    check('drawer trace: exact requested scale available', !!restoreScale &&
        Math.abs(restoreScale.scale - requested) < 0.01);
    const settings = ext.stateObj._settings;
    const keys = ['taskbar-always-show', 'debug-motion-trace'];
    const saved = keys.map(key => settings.get_user_value(key));
    const a11y = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.keyboard'});
    const sticky = a11y.get_user_value('stickykeys-enable');
    const animation = St.Settings.get(), factor = animation.slow_down_factor;
    const seat = global.stage.context.get_backend().get_default_seat();
    let keyboard, pointer;
    const now = () => GLib.get_monotonic_time();
    const offset = shellLogOffset();
    let feature;
    const settled = () => !feature.isAnimating && !feature._gesture;
    const sample = async (label, opening, action, timed = true, software = false, retryMissed = false) => {
        await prepareTimedWindow();
        const recorder = feature._motionTrace;
        recorder.start(label);
        recorder.mark('drawer.sample', {label, opening, from: feature._openProgress});
        const begin = recorder.rows.length;
        const threadBefore = label === 'drawer-launcher-cold-open' ? shellThreadTiming() : null;
        action();
        const didSettle = await poll(() => settled() && feature.isOpen === opening,
            adjustAnimationTime(motionTime(600)) + 5000);
        await paintFrame();
        const threadAfter = threadBefore && shellThreadTiming();
        const frames = recorder.rows.slice(begin).filter(row => row.type === 'frame');
        const {summary, checks} = drawerTraceSummary(frames, opening, recorder.header.refresh_hz, timed, software);
        if (threadAfter) {
            summary.shellThread = {cpuMs: (threadAfter.cpuNs - threadBefore.cpuNs) / 1e6,
                runnableWaitMs: (threadAfter.runnableNs - threadBefore.runnableNs) / 1e6};
        }
        checks.unshift(['settles', didSettle]);
        summary.failedChecks = checks.filter(([, passed]) => !passed).map(([name]) => name);
        if (retryMissed && software && didSettle && summary.missedMotion) {
            log(`${label}: renderer missed the whole transition between paints ${JSON.stringify(summary)}`);
            return false;
        }
        // Print measurements before a failed check can throw, independently of analyze.py.
        check(`${label}: trace summary`, summary.failedChecks.length === 0, summary, true);
        for (const [name, passed, detail] of checks)
            check(`${label}: ${name}`, passed, detail);
        return true;
    };
    const superKey = () => tapKey(keyboard, Clutter.KEY_Super_L);
    const launcher = async () => {
        const bar = ext.stateObj._features.get('taskbar')._bars.find(item =>
            item.monitorIndex === Main.layoutManager.primaryIndex);
        const [x, y] = bar.launcher.get_transformed_position();
        const [width, height] = bar.launcher.get_transformed_size();
        pointer.notify_absolute_motion(now(), x + width / 2, y + height / 2);
        await paintFrame();
        return () => {
            pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        };
    };
    try {
        keyboard = bouncerKeyboardDevice();
        pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        // A fresh virtual pointer starts at (0, 0), over the primary hot corner.
        const monitor = Main.layoutManager.primaryMonitor;
        pointer.notify_absolute_motion(now(), Math.round(monitor.x + monitor.width / 2),
            Math.round(monitor.y + monitor.height / 2));
        await paintFrame();
        Main.overview.hide();
        await poll(() => !Main.overview.visible && !Main.overview.animationInProgress);
        await motionPreferenceSettled(ext);
        check('drawer trace: animations enabled', animation.enable_animations &&
            animation.reducedMotion !== St.ReducedMotion.REDUCE);
        a11y.set_boolean('stickykeys-enable', false);
        settings.set_boolean('taskbar-always-show', true);
        settings.set_boolean('debug-motion-trace', true);
        await featureReady(ext, 'taskbar');
        // The first drawer enable creates a visible Settings desktop entry in the
        // fresh probe profile. Let AppSystem index it before measuring a fixed grid.
        const {ensureSettingsDesktopEntry} = await import(`file://${ext.path}/lib/settingsDesktopEntry.js`);
        await ensureSettingsDesktopEntry(ext.path, null);
        const appSystem = Shell.AppSystem.get_default();
        const indexed = await poll(() => appSystem.get_installed().some(info =>
            info.get_id() === 'org.gnome.Andromeda.Settings.desktop'), 10000, 50);
        check('drawer trace: Settings entry indexed', indexed);
        if (!indexed)
            return;
        const software = softwareRenderer();
        // Five opens per input path: a fresh drawer, then four retained-grid opens.
        // Shared St.TextureCache entries may already be warm from the taskbar.
        for (const route of ['super', 'launcher']) {
            await withoutFeature(ext, ['app-drawer'], () => {});
            await featureReady(ext, 'app-drawer');
            feature = ext.stateObj._features.get('app-drawer');
            let grid = feature._grid;
            let buttons;
            for (let run = 0; run < 5; run++) {
                const action = route === 'super' ? superKey : await launcher();
                const name = `drawer-${route}-${run ? `warm-${run}` : 'cold'}`;
                await sample(`${name}-open`, true, action, true, software);
                if (!buttons)
                    buttons = [...feature._gridButtons];
                check(`${name}: reuses the same grid and app actors`, grid === feature._grid &&
                    buttons.length === feature._gridButtons.length &&
                    buttons.every((button, i) => button === feature._gridButtons[i]));
                if (!await sample(`${name}-close`, false, action, true, software, run === 0)) {
                    // Recreate the drawer so the repeated close still uses a
                    // fresh instance. A second missing trace is a failure.
                    await withoutFeature(ext, ['app-drawer'], () => {});
                    await featureReady(ext, 'app-drawer');
                    feature = ext.stateObj._features.get('app-drawer');
                    grid = feature._grid;
                    const retry = route === 'super' ? superKey : await launcher();
                    await sample(`${name}-retry-open`, true, retry, true, software);
                    buttons = [...feature._gridButtons];
                    await sample(`${name}-close`, false, retry, true, software);
                }
                await wait(100);
            }
        }
        // Same cached surface during finger tracking and both settle directions.
        for (const opening of [true, false]) {
            await sample(`drawer-gesture-${opening ? 'open' : 'close'}`, opening, () => {
                if (opening)
                    feature.beginGesture(Main.layoutManager.primaryIndex);
                else
                    feature._beginGesture(1);
                const start = now();
                const drive = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 8, () => {
                    if (!feature._gesture?.tracking)
                        return GLib.SOURCE_REMOVE;
                    const fraction = Math.min(1, (now() - start) / 350000);
                    feature.updateGesture(opening ? fraction : 1 - fraction);
                    if (fraction < 0.75)
                        return GLib.SOURCE_CONTINUE;
                    feature.endGesture(opening);
                    return GLib.SOURCE_REMOVE;
                });
                // The source self-removes; retain its id only for exceptional cleanup below.
                feature._probeDrive = drive;
            }, false);
            feature._probeDrive = 0;
        }
        if (film) {
            animation.slow_down_factor = factor * 4;
            for (const opening of [true, false]) {
                if (opening)
                    feature.open();
                else
                    feature.close();
                let index = 0;
                do {
                    // Fixed sheet rectangle, including the scrim and the resting clip.
                    const rect = feature._sheetRect;
                    const area = {get_transformed_position: () => [rect.x, rect.y],
                        get_transformed_size: () => [rect.width, rect.height]};
                    await shot(`film-drawer-${opening ? 'open' : 'close'}-${String(index++).padStart(3, '0')}`, area, 8);
                    await wait(150);
                } while (!settled());
            }
        }
        const errors = shellErrorsMatching(offset, /JS ERROR|CRITICAL|Can't update stage views/);
        check('drawer trace: no Shell errors or stage-view allocation warnings', !errors.length, errors);
    } finally {
        if (feature?._probeDrive) {
            // A completed timeout id must never be removed twice.
            const source = GLib.MainContext.default().find_source_by_id(feature._probeDrive);
            source?.destroy();
            feature._probeDrive = 0;
        }
        pointer?.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        keyboard?.notify_keyval(now(), Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
        feature?.close(false);
        animation.slow_down_factor = factor;
        // Flush while actors and instrumentation still exist.
        settings.set_boolean('debug-motion-trace', false);
        keys.forEach((key, i) => saved[i] ? settings.set_value(key, saved[i]) : settings.reset(key));
        if (sticky)
            a11y.set_value('stickykeys-enable', sticky);
        else
            a11y.reset('stickykeys-enable');
        pointer?.run_dispose();
        await restoreScale?.();
        await wait(250); // asynchronous trace write
    }
}

async function appDrawerClose(feature, check) {
    const animation = St.Settings.get();
    if (!animation.enable_animations || animation.reducedMotion === St.ReducedMotion.REDUCE)
        return;
    const frames = [];
    let duration = null;
    const id = global.stage.connect('after-paint', () => {
        if (feature._timeline)
            duration = feature._timeline.duration;
        frames.push({travel: feature._sheetMotion.translation_y / feature._shiftRange,
            progress: feature._openProgress, scrim: feature._scrim.opacity});
    });
    try {
        feature.close();
        check('drawer rev28: close waits for paint without changing the sheet',
            !!feature._paintId && !feature._timeline && feature._sheetMotion.translation_y === 0 &&
            feature._openProgress === 1 && feature._scrim.opacity === 255);
        await paintFrame();
        check('drawer rev28: close completes', await poll(() => !feature.isAnimating && !feature._actor.visible,
            adjustAnimationTime(motionTime(250)) + 2000));
        const first = frames.find(frame => frame.travel > 0);
        check('drawer rev28: close is 250ms at speed 1', duration === adjustAnimationTime(motionTime(250)), {duration});
        check('drawer rev28: first moving painted frame travels less than 25 percent',
            !!first && first.travel < 0.25 && frames[0]?.travel === 0, {first, frames: frames.slice(0, 6)});
        check('drawer rev28: scrim and open progress follow the sheet throughout close', frames.every(frame =>
            Math.abs(frame.progress - (1 - frame.travel)) < 0.000001 &&
            Math.abs(frame.scrim - 255 * frame.progress) <= 1));
    } finally {
        global.stage.disconnect(id);
        feature.close(false);
    }
    // Exercise both pending phases with real stage/compositor callbacks.
    for (const phase of ['after-paint', 'before-redraw']) {
        for (const action of ['reopen', 'close(false)']) {
            feature.open();
            check(`drawer rev28: ${phase} ${action} starts open`, await poll(() => !feature.isAnimating));
            let pending = false;
            const cancel = () => {
                pending = phase === 'after-paint' ? !!feature._paintId : !!feature._animationLater;
                if (action === 'reopen')
                    feature.open();
                else
                    feature.close(false);
            };
            feature.close();
            if (phase === 'after-paint') {
                cancel();
            } else {
                const paintId = global.stage.connect('after-paint', () => {
                    global.stage.disconnect(paintId);
                    cancel();
                });
                await paintFrame();
            }
            check(`drawer rev28: ${phase} ${action} cancels pending close`, pending);
            check(`drawer rev28: ${phase} ${action} leaves no stale close`, await poll(() =>
                !feature.isAnimating && (action === 'reopen' ? feature.isOpen && feature._openProgress === 1
                    : !feature._actor.visible && feature._openProgress === 0)));
            feature.close(false);
        }
    }
    feature.open();
    check('drawer rev28: restored open', await poll(() => !feature.isAnimating));
}

async function appDrawer(ext, check, requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1)) {
    const {isLightShell, wantsLightClass} = await import(`file://${ext.path}/lib/shellStyle.js`);
    check('app-drawer: isolated settings backend', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    const restoreScale = requestedScale !== 1 ? await probeScale(check, requestedScale) : null;
    if (requestedScale !== 1)
        check(`app-drawer: requested scale ${requestedScale} available`,
            !!restoreScale && Math.abs(restoreScale.scale - requestedScale) < 0.01);
    const settings = ext.stateObj._settings;
    let restoreFeatures;
    const savedAlwaysShow = settings.get_user_value('taskbar-always-show');
    const savedAsked = settings.get_user_value('drawer-web-suggestions-asked');
    const savedLayout = settings.get_user_value('drawer-layout');
    const savedCustomLayout = settings.get_user_value('drawer-layout-custom');
    const savedShowRecent = settings.get_user_value('drawer-show-recent');
    const savedRecents = settings.get_user_value('drawer-recent-apps');
    const a11y = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.keyboard'});
    const savedSticky = a11y.get_user_value('stickykeys-enable');
    const activation = Object.getOwnPropertyDescriptor(Shell.App.prototype, 'activate');
    const seat = global.stage.context.get_backend().get_default_seat();
    const keyboard = bouncerKeyboardDevice();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const now = () => GLib.get_monotonic_time();
    const key = symbol => {
        keyboard.notify_keyval(now(), symbol, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), symbol, Clutter.KeyState.RELEASED);
    };
    const until = async (name, predicate, detail = null) => {
        for (let i = 0; i < 100; i++) {
            if (predicate()) {
                check(`app-drawer: ${name}`, true);
                return;
            }
            await wait(30);
        }
        check(`app-drawer: ${name}`, false, detail?.());
    };
    const restore = (object, name, value) => value ? object.set_value(name, value) : object.reset(name);
    const errorOffset = shellLogOffset();
    let feature = null;
    let scrollTime = 0;
    const scroll = (dx, dy, x, y, inverted = false, elapsed = 30) => {
        scrollTime += elapsed;
        const event = {
            type: () => Clutter.EventType.SCROLL,
            get_scroll_direction: () => Clutter.ScrollDirection.SMOOTH,
            get_scroll_source: () => Clutter.ScrollSource.FINGER,
            get_scroll_delta: () => [dx, inverted ? -dy : dy],
            get_scroll_flags: () => inverted ? Clutter.ScrollFlags.INVERTED : Clutter.ScrollFlags.NONE,
            get_scroll_finish_flags: () => Clutter.ScrollFinishFlags.NONE,
            get_time: () => scrollTime,
            get_coords: () => [x, y],
        };
        return feature._scrollSequence ? feature.handleScroll(event) : feature._capturedEvent(event);
    };
    let locked = false;
    let paintId = 0;
    let unrelated = 0;
    const fixtureFiles = [];
    // A listener connected before the drawer must remain active while stock is blocked.
    const unrelatedId = global.display.connect('overlay-key', () => unrelated++);
    try {
        Main.overview.hide();
        await wait(250);
        a11y.set_boolean('stickykeys-enable', false);
        settings.reset('drawer-layout');
        settings.reset('drawer-layout-custom');
        settings.set_boolean('drawer-show-recent', false);
        settings.set_boolean('taskbar-always-show', true);
        await withoutFeature(ext, ['app-drawer'], () => {});
        await featureReady(ext, 'taskbar');
        await featureReady(ext, 'app-drawer');
        await wait(250);
        feature = ext.stateObj._features.get('app-drawer');
        await until('enabled', () => {
            feature = ext.stateObj._features.get('app-drawer');
            return !!feature;
        });
        await until('grid prewarmed in idles', () => !feature._gridBuildId && !feature._refreshId);
        const beforeRefresh = new Map(feature._gridButtons.map(button => [button.app.get_id(), button]));
        feature._appSystem.emit('installed-changed');
        await until('installed-changed grid refresh finished', () => !feature._gridBuildId && !feature._refreshId);
        check('app-drawer: installed-changed retains every unchanged app actor', beforeRefresh.size > 0 &&
            feature._gridButtons.every(button => beforeRefresh.get(button.app.get_id()) === button));
        const bar = ext.stateObj._features.get('taskbar');
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const edgePixels = async (index, name) => {
            const monitor = Main.layoutManager.monitors[index];
            const shelf = bar._bars.find(item => item.monitorIndex === index);
            // Mark the area behind the opaque drawer to detect any gap at the shelf.
            const marker = new St.Widget({x: monitor.x, y: shelf.y - 120 * scale,
                width: monitor.width, height: 120 * scale, style: 'background-color: #ff00ff;'});
            marker.add_accessible_state(Atk.StateType.HORIZONTAL);
            global.window_group.add_child(marker);
            try {
                await paintFrame();
                const file = Gio.File.new_for_path(`${out}/app-drawer-bar-edge-${name}.png`);
                const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
                try {
                    await new Shell.Screenshot().screenshot_area(monitor.x, monitor.y, monitor.width, monitor.height, stream);
                } finally {
                    stream.close(null);
                }
                const image = GdkPixbuf.Pixbuf.new_from_file(file.get_path());
                const pixels = image.get_pixels();
                const pixelScale = image.width / monitor.width;
                const pixel = (x, y) => {
                    const offset = Math.floor((y - monitor.y) * pixelScale) * image.rowstride +
                        Math.floor((x - monitor.x) * pixelScale) * image.n_channels;
                    return [...pixels.slice(offset, offset + 3)];
                };
                const edges = [monitor.x + 2 * scale, monitor.x + monitor.width - 2 * scale];
                return {above: edges.map(x => pixel(x, shelf.y - 2 * scale)),
                    bar: edges.map(x => pixel(x, shelf.y + 2 * scale))};
            } finally {
                marker.destroy();
            }
        };
        const drawerGeometry = index => {
            const monitor = Main.layoutManager.monitors[index];
            const area = Main.layoutManager.getWorkAreaForMonitor(index);
            const bottom = monitor.y + monitor.height - 64 * scale;
            const height = Math.max(0, Math.floor(Math.min(800 * scale,
                monitor.height * 3 / 4, bottom - area.y - 8 * scale)));
            const columns = 6;
            const width = (36 + columns * 96 + (columns - 1) * 12) * scale;
            return feature._columns === columns && feature._panel.width === width && feature._panel.height === height &&
                Math.abs(feature._panel.x + feature._panel.width / 2 - monitor.x - monitor.width / 2) <= 1 &&
                feature._panel.y + height === bottom && feature._panel.y >= area.y + 8 * scale;
        };
        const scrimGeometry = index => {
            const monitor = Main.layoutManager.monitors[index];
            const taskbar = ext.stateObj._features.get('taskbar');
            const hasBar = taskbar?._bars.some(shelf => shelf.monitorIndex === index);
            return feature._scrim.x === monitor.x && feature._scrim.y === monitor.y &&
                feature._scrim.width === monitor.width &&
                feature._scrim.height === monitor.height - (hasBar ? 56 * scale : 0);
        };
        let slideMatches = true;
        paintId = global.stage.connect('after-paint', () => {
            if (feature?._actor?.visible) {
                const progress = 1 - (feature._warmTranslation ?? feature._sheetMotion.translation_y) / feature._shiftRange;
                slideMatches &&= feature._panel.opacity === 255 &&
                    Math.abs(feature._scrim.opacity - 255 * progress) <= 1;
            }
        });
        key(Clutter.KEY_Super_L);
        await until('Super opens drawer without overview', () => feature.isOpen && !Main.overview.visible);
        await until('drawer open animation settled', () => !feature.isAnimating);
        await appDrawerClose(feature, check);
        await wait(50);
        check('app-drawer: other overlay listeners preserved', unrelated > 0);
        check('app-drawer: modal and entry focused', !!feature._grab &&
            feature._entry.contains(global.stage.key_focus));
        const monitor = Main.layoutManager.primaryMonitor;
        const primaryBar = bar._bars[Main.layoutManager.primaryIndex];
        check('app-drawer: six columns, centered, capped at 800dp and bottom 64 above monitor bottom',
            drawerGeometry(Main.layoutManager.primaryIndex));
        if (Math.abs(monitor.width / scale - 2560) <= 1 && Math.abs(monitor.height / scale - 1440) <= 1)
            check('app-drawer: large logical desktop has six columns and at most 800dp height',
                feature._columns === 6 && feature._panel.height / scale <= 800);
        if (Math.abs(monitor.width / scale - 1536) <= 1 && Math.abs(monitor.height / scale - 960) <= 1)
            check('app-drawer: laptop keeps master six columns and 720dp sheet', feature._columns === 6 &&
                feature._panel.width === 672 * scale && feature._panel.height === Math.floor(720 * scale));
        const columns = 6;
        const cellWidth = (96 + 12 * (columns - 1) / columns) * scale;
        const searchInset = 28 * scale;
        check('app-drawer: search painted size, 28px inset and placeholder', feature._entry.height === 52 * scale &&
            feature._entry.width === feature._panel.width - 2 * searchInset && feature._entry.x === searchInset &&
            feature._entry.y === 0 && feature._searchBox.y === 42 * scale &&
            feature._entry.hint_text === 'Search web and more' &&
            feature._entry.accessible_name === 'Search web and more');
        const searchIcon = feature._entry.get_primary_icon();
        check('app-drawer: 48px search icon slot with 24px glyph', searchIcon.width === 48 * scale &&
            searchIcon.height === 48 * scale && searchIcon.child.icon_size === 24);
        const expected = Shell.AppSystem.get_default().get_installed()
            .filter(info => info.should_show() && ParentalControlsManager.getDefault().shouldShowApp(info))
            .map(info => Shell.AppSystem.get_default().lookup_app(info.get_id())).filter(Boolean)
            .sort((a, b) => a.get_name().localeCompare(b.get_name(), undefined, {sensitivity: 'base', numeric: true}) ||
                a.get_id().localeCompare(b.get_id())).map(app => app.get_id());
        check('app-drawer: installed apps in locale alphabetical order', JSON.stringify(expected) ===
            JSON.stringify(feature._gridButtons.map(button => button.app.get_id())));
        // Menu checks click through the probe's cover pane; a failure must not hide later checks.
        await appDrawerMenus(ext, feature, check, key, pointer, keyboard).catch(error => log(`drawer menu checks stopped: ${error.message}`));
        const cells = feature._gridButtons;
        check('app-drawer: distributed desktop cells, 108px row pitch and 48px icons', cells.length >= columns &&
            cells.slice(0, columns).every((button, i) => Math.abs(button.width - cellWidth) <= 1 && button.y === cells[0].y &&
                button.child.first_child.width === 48 * scale && button.child.first_child.height === 48 * scale &&
                (!i || Math.abs(Math.abs(button.x - cells[i - 1].x) - cellWidth) <= 1)) &&
            (cells.length <= columns || cells[columns].y - cells[0].y === 108 * scale && cells[columns].x === cells[0].x));
        await paintFrame();
        const circleGeometry = button => {
            const view = button._iconPlate;
            const [x, y] = view.get_transformed_position();
            const [w, h] = view.get_transformed_size();
            const [ix, iy] = view._icon.get_transformed_position();
            const [iw, ih] = view._icon.get_transformed_size();
            const [slotX, slotY] = button.child.first_child.get_transformed_position();
            const size = (view.kind === 'full' ? 44 : 44 * 0.7) * scale;
            return Math.abs(w - 44 * scale) <= 1 && Math.abs(h - 44 * scale) <= 1 &&
                Math.abs(x - slotX - 2 * scale) <= 1 && Math.abs(y - slotY - 2 * scale) <= 1 &&
                Math.abs(iw - size) <= 1 && Math.abs(ih - size) <= 1 &&
                Math.abs(ix + iw / 2 - x - w / 2) <= 1 && Math.abs(iy + ih / 2 - y - h / 2) <= 1 &&
                view._plate.visible === (view.kind === 'plate');
        };
        check('app-drawer: 44px discs centered in unchanged 48px slots, artwork at 70 percent', cells.every(circleGeometry));
        const discButton = cells.find(button => button._iconPlate.kind === 'plate');
        check('app-drawer: grid contains a plated icon fixture', !!discButton);
        if (discButton) {
            const drag = discButton.getDragActor();
            try {
                check('app-drawer: drag actor shares 44px circle and exact 70 percent artwork',
                    drag._diameter === 44 && drag.kind === 'plate' && drag._plate.visible &&
                    Math.abs(drag._icon.icon_size * drag._icon.scale_x - 44 * 0.7) < 0.01);
            } finally {
                drag.destroy();
            }
        }
        const [, cellY] = cells[0].get_transformed_position();
        const [panelX] = feature._panel.get_transformed_position();
        const [, searchY] = feature._entry.get_transformed_position();
        const gridRtl = feature._grid.get_text_direction() === Clutter.TextDirection.RTL;
        const gridInset = readingStartX(cells[0], gridRtl) - readingStartX(feature._panel, gridRtl);
        check('app-drawer: first app is in the start-most column', Math.abs(gridInset - 18 * scale) <= 1 &&
            cells.slice(1, columns).every(cell => readingStartX(cell, gridRtl) > readingStartX(cells[0], gridRtl)));
        check('app-drawer: grid side inset and search gap', Math.abs(gridInset - 18 * scale) <= 1 &&
            cellY - searchY - feature._entry.height === 16 * scale,
        {inset: gridInset, gap: cellY - searchY - feature._entry.height, scale,
            scroll: feature._scroll.vadjustment.value, animating: feature.isAnimating,
            layout: Object.fromEntries(Object.entries({panel: feature._panel, search: feature._searchBox,
                entry: feature._entry, body: feature._body, scroll: feature._scroll, content: feature._content,
                grid: feature._grid, cell: cells[0]}).map(([name, actor]) =>
                [name, [...actor.get_transformed_position(), actor.width, actor.height].map(Math.round)]))});
        const [scrollBounds, scrollFade] = feature._scroll.get_effects() ?? [];
        const margins = scrollFade?.fade_margins;
        check('app-drawer: viewport bounds precede the 24px top-only scroll fade',
            scrollBounds?.name === 'andromeda-drawer-scroll-bounds' &&
            scrollFade instanceof St.ScrollViewFade && scrollFade.name === 'andromeda-drawer-scroll-fade' &&
            !scrollFade.fade_edges && margins.top === 24 * scale && !margins.right && !margins.bottom && !margins.left);
        check('app-drawer: labels still wrap at two lines inside the unchanged transparent 48px slots', cells.every(button => {
            const name = button.child.last_child;
            return name.clutter_text.line_wrap && name.clutter_text.ellipsize === Pango.EllipsizeMode.END &&
                name.clutter_text.get_layout().get_line_count() <= 2 &&
                button.child.first_child.get_theme_node().get_background_color().alpha === 0;
        }));
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        check('app-drawer: capped at work-area top with overlay scrolling',
            feature._panel.y >= area.y + 8 * scale - 1 && feature._scroll.overlay_scrollbars &&
            (!feature._scroll.vscrollbar_visible || feature._scroll.vadjustment.upper > feature._scroll.vadjustment.page_size));
        const fast = feature._fastScroller;
        await until('grid fast scroller reflects scroll range', () => !fast._syncId &&
            fast.visible === (feature._scroll.vadjustment.upper > feature._scroll.vadjustment.page_size));
        const {upper, lower, page_size: pageSize} = feature._scroll.vadjustment;
        const range = upper - lower;
        const height = range > 0 ? Math.round(fast.height * pageSize / range) : fast.height;
        const expectedHeight = Math.min(fast.height, Math.max(52 * scale, height));
        check('app-drawer: source scrollbar dimensions and external policy',
            feature._scroll.vscrollbar_policy === St.PolicyType.EXTERNAL &&
            fast._track.width === 6 * scale && fast._thumb.width === 8 * scale &&
            Math.abs(fast._thumb.height - expectedHeight) <= 1,
        {expectedHeight, actualHeight: fast._thumb.height, upper, lower, page_size: pageSize, fastHeight: fast.height, scale});
        const [, panelTop] = feature._panel.get_transformed_position();
        const [, bodyTop] = feature._body.get_transformed_position();
        // A hidden scroller has no current allocation; use its configured body offset.
        const trackTop = fast.visible ? fast.get_transformed_position()[1] : bodyTop + fast.y;
        check('app-drawer: fast track stays 14 below body top, 28 above card bottom, touch target 58',
            Math.abs(trackTop - bodyTop - 14 * scale) <= 1 &&
            Math.abs(panelTop + feature._panel.height - trackTop - fast.height - 28 * scale) <= 1 &&
            fast.width === 58 * scale,
        {trackTop, bodyTop, panelTop, panelHeight: feature._panel.height, fastHeight: fast.height,
            bodyHeight: feature._body.height, scrollHeight: feature._scroll.height, visible: fast.visible, scale});
        if (fast.visible) {
            const [thumbX, thumbY] = fast._thumb.get_transformed_position();
            check('app-drawer: thumb right edge stays eight pixels inside card',
                Math.abs(panelX + feature._panel.width - thumbX - fast._thumb.width - 8 * scale) <= 1);
            pointer.notify_absolute_motion(now(), thumbX + fast._thumb.width / 2, thumbY + fast._thumb.height / 2);
            pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            await until('fast-scroll drag owns a grab and letter popup', () => !!fast._grab && fast._popup.visible);
            const animated = St.Settings.get().enable_animations &&
                St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE;
            const scaled = (button, value) => Math.abs(button.scale_x - value) < 0.001 &&
                Math.abs(button.scale_y - value) < 0.001;
            const durationMatches = (button, ms) => !animated || ['scale-x', 'scale-y'].every(name =>
                Math.abs((button.get_transition(name)?.get_duration() ?? -1) - adjustAnimationTime(motionTime(ms))) <= 17);
            const firstSection = feature._scrollSections[0];
            const firstButton = feature._appButtons.get(firstSection.id);
            await until('fast-scroll first section activation starts after settling', () => fast._highlightedButton === firstButton);
            check('drawer rev29: first app grows over 270ms around its center', durationMatches(firstButton, 225) &&
                firstButton.get_pivot_point().every(value => value === 0.5));
            await until('fast-scroll first app reaches 1.15', () => scaled(firstButton, 1.15));
            check('drawer rev29: only the first app scales, cell allocations stay fixed',
                cells.every(button => button === firstButton || scaled(button, 1)) &&
                firstButton.width === cellWidth && firstButton.height === 108 * scale);
            await until('active 10px thumb still ends 8px inside card', () => {
                const [x] = fast._thumb.get_transformed_position();
                return fast._thumb.width === 10 * scale &&
                    Math.abs(panelX + feature._panel.width - x - fast._thumb.width - 8 * scale) <= 1;
            });
            const [, fastY] = fast.get_transformed_position();
            pointer.notify_absolute_motion(now(), thumbX + 4 * scale, fastY + fast.height - 26 * scale);
            await until('fast-scroll drag reaches later alphabetical section', () =>
                feature._scroll.vadjustment.value > 0 && fast._popup.text.length > 0);
            const lastSection = feature._scrollSections.at(-1);
            const lastButton = feature._appButtons.get(lastSection.id);
            await until('fast-scroll second section activation starts', () => fast._highlightedButton === lastButton);
            check('drawer rev29: changing letters shrinks old app over 330ms and grows new over 270ms',
                firstButton !== lastButton && durationMatches(firstButton, 275) && durationMatches(lastButton, 225));
            await until('fast-scroll second app reaches 1.15 and previous returns to 1', () =>
                scaled(firstButton, 1) && scaled(lastButton, 1.15));
            check('drawer rev29: selected app is the first of its letter, others stay at 1',
                feature._apps.find(app => {
                    const initial = Array.from(app.get_name())[0] ?? '';
                    return (/\p{L}/u.test(initial) ? initial.toLocaleUpperCase() : '#') === lastSection.name;
                })?.get_id() === lastSection.id && cells.every(button => button === lastButton || scaled(button, 1)));
            pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
            await until('fast-scroll release clears target', () => !fast._grab && !fast._highlightedButton);
            check('drawer rev29: release shrinks selected app over 330ms', durationMatches(lastButton, 275));
            await until('fast-scroll release restores idle width and releases grab', () =>
                !fast._grab && fast._thumb.width === 8 * scale && !fast._popup.visible && scaled(lastButton, 1));
            feature._scroll.vadjustment.value = 0;
            await paintFrame();
            check('drawer rev29: ordinary adjustment scrolling leaves every app at 1',
                !fast._targetSection && !fast._highlightId && cells.every(button => scaled(button, 1)));
        }
        check('app-drawer: sheet has no shadow and scrim has no effects',
            !feature._panel.get_effect('andromeda-soft-shadow') && feature._scrim.get_effects().length === 0);
        const scrimColor = feature._scrim.get_theme_node().get_background_color();
        const light = Main.getStyleVariant() === 'light';
        check('app-drawer: scrim dims its monitor and sits below the taskbar',
            scrimGeometry(Main.layoutManager.primaryIndex) && !feature._scrim.reactive &&
            feature._scrim.get_parent() === Main.uiGroup && feature._scrim.get_next_sibling() === primaryBar &&
            feature._scrim.visible && feature._sheetClip.get_parent() === feature._actor && feature._sheetClip.has_clip);
        check('app-drawer: scrim follows light/dark with black 20/32 percent',
            isLightShell() === light && feature._scrim.has_style_class_name('andromeda-drawer-light') === wantsLightClass() &&
            scrimColor.red === 0 && scrimColor.green === 0 && scrimColor.blue === 0 &&
            Math.abs(scrimColor.alpha - 255 * (light ? 0.20 : 0.32)) <= 1);
        check('app-drawer: launcher expanded', bar._launcherExpanded && primaryBar.launcher.checked);
        await until('opaque open slide and scrim complete', () => feature._panel.opacity === 255 &&
            feature._sheetMotion.translation_y === 0 && feature._scrim.opacity === 255);
        if (mode === 'shots')
            await shot('app-drawer-grid', feature._panel);
        const plateSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        const plateScheme = plateSettings.get_value('color-scheme');
        try {
            for (const scheme of ['default', 'prefer-dark']) {
                plateSettings.set_string('color-scheme', scheme);
                await ext.stateObj._features.get('dynamic-color')?.whenIdle();
                await wait(200);
                if (discButton)
                    await iconPlateRim(`drawer-icon-rim-${scheme}`, discButton._iconPlate, check);
                if (scheme === 'prefer-dark')
                    await iconPlateSymbolic(ext, feature._body, feature._bodyEndStop, check);
                if (mode === 'shots' && scheme === 'prefer-dark')
                    await shot('app-drawer-dark', feature._panel);
            }
        } finally {
            plateSettings.set_value('color-scheme', plateScheme);
            await ext.stateObj._features.get('dynamic-color')?.whenIdle();
        }

        // Start keyboard navigation from the entry after the preceding menu and pointer checks.
        feature._entry.grab_key_focus();
        settings.set_boolean('taskbar-always-show', false);
        await until('open drawer forces rebuilt autohide bars shown', () => bar._bars.every(shelf =>
            !shelf._alwaysShow && shelf.visible && shelf.translation_y === 0 && shelf.launcher.checked));
        check('app-drawer: rebuilt autohide bars stay below the open drawer',
            bar._bars.every(shelf => drawerAboveTaskbar(feature, shelf)));
        check('app-drawer: autohide keeps three-quarter height and monitor-bottom anchor',
            drawerGeometry(Main.layoutManager.primaryIndex) && scrimGeometry(Main.layoutManager.primaryIndex));
        settings.set_boolean('taskbar-always-show', true);
        await until('Always show restores drawer launcher and struts', () => bar._bars.every(shelf =>
            shelf._alwaysShow && shelf.launcher.checked));
        check('app-drawer: rebuilt persistent bars stay below the open drawer',
            bar._bars.every(shelf => drawerAboveTaskbar(feature, shelf)));
        const keyboardDetail = (firstCell = feature._gridButtons[0]) => {
            const focus = global.stage.key_focus;
            return {focusName: focus?.name ?? null, focusClass: focus?.constructor.name ?? null,
                firstCellMapped: feature._grid.get_children().includes(firstCell) && firstCell.mapped};
        };
        await until('rebuilt bars leave the drawer entry focused and grid ready', () => {
            const focus = global.stage.key_focus;
            return feature.isOpen && feature._grab && !feature._grab.is_revoked() && !feature._menuButton &&
                focus && feature._entry.contains(focus) && !feature._terms.length &&
                !feature._refreshId && !feature._gridBuildId && feature._gridButtons[0]?.mapped && feature._gridButtons[1]?.mapped;
        }, keyboardDetail);
        const [firstCell, secondCell] = feature._gridButtons;
        const forward = gridRtl ? Clutter.KEY_Left : Clutter.KEY_Right;
        const backward = gridRtl ? Clutter.KEY_Right : Clutter.KEY_Left;
        key(Clutter.KEY_Down);
        await until('arrow focuses first app', () => global.stage.key_focus === firstCell, () => keyboardDetail(firstCell));
        key(forward);
        await until('horizontal arrow moves to the visual neighbor', () => global.stage.key_focus === secondCell,
            () => keyboardDetail(secondCell));
        key(backward);
        await until('opposite horizontal arrow returns to the first app', () => global.stage.key_focus === firstCell,
            () => keyboardDetail(firstCell));
        const rowEnd = feature._gridButtons[feature._columns - 1];
        const nextRow = feature._gridButtons[feature._columns];
        rowEnd.grab_key_focus();
        key(forward);
        await until('horizontal arrow wraps from the row end to the next row', () => global.stage.key_focus === nextRow,
            () => keyboardDetail(nextRow));
        key(backward);
        await until('opposite horizontal arrow wraps back to the previous row', () => global.stage.key_focus === rowEnd,
            () => keyboardDetail(rowEnd));
        firstCell.grab_key_focus();
        key(Clutter.KEY_Tab);
        await until('Tab advances to second app', () => global.stage.key_focus === secondCell, () => keyboardDetail(firstCell));
        key(Clutter.KEY_Super_L);
        await until('Super closes drawer and launcher', () => !feature.isOpen && !bar._launcherExpanded);
        await until('close hides actor and scrim after opaque slide', () =>
            !feature._actor.visible && feature._scrim.opacity === 0);
        check('app-drawer: opaque sheet and scrim track translation through open and close', slideMatches);
        global.stage.disconnect(paintId);
        paintId = 0;

        // Headless Mutter cannot synthesize touchpad scroll streams. Drive the
        // same progress/settle API used by the taskbar and background handlers.
        for (const progress of [0.3, 0.8]) {
            const index = Main.layoutManager.monitors.at(-1).index;
            const shelf = bar._bars.find(item => item.monitorIndex === index);
            const closedPixels = progress > 0.5 ? await edgePixels(index, 'closed') : null;
            const focus = global.stage.key_focus;
            const modals = Main.modalCount;
            // Exercise opening from stale chrome order, independently of rebuild's repair.
            Main.uiGroup.set_child_below_sibling(shelf, Main.layoutManager.screenShieldGroup);
            check(`app-drawer: begin gesture at p=${progress}`, feature.beginGesture(index));
            feature.updateGesture(progress);
            check(`app-drawer: p=${progress} sheet and scrim draw above taskbar before first frame`,
                drawerAboveTaskbar(feature, shelf),
                {drawerIndex: uiGroupStackIndex(feature._actor), barIndex: uiGroupStackIndex(shelf)});
            await paintFrame();
            // 10 Rev 31: the first frame warms the cached card invisibly; fingers apply after it.
            const warmStart = GLib.get_monotonic_time();
            while (feature._warmTranslation !== null && GLib.get_monotonic_time() - warmStart < 500000)
                await paintFrame();
            check(`app-drawer: p=${progress} warm-up frame ends within 500 ms`, feature._warmTranslation === null,
                (GLib.get_monotonic_time() - warmStart) / 1000);
            const travel = feature._panel.height + 64 * scale;
            const [clipX, clipY, clipWidth, clipHeight] = feature._actor.get_clip();
            const gestureMonitor = Main.layoutManager.monitors[index];
            check(`app-drawer: p=${progress} follows fingers without fade, focus or modal`,
                !feature.isOpen && !feature._grab && Main.modalCount === modals &&
                global.stage.key_focus === focus && feature._panel.opacity === 255 &&
                Math.abs(feature._sheetMotion.translation_y - (1 - progress) * travel) < 0.01 &&
                Math.abs(feature._scrim.opacity - progress * 255) <= 1 && feature._monitorIndex === index,
                {open: feature.isOpen, grab: !!feature._grab, modals: [Main.modalCount, modals], focus: global.stage.key_focus === focus,
                    panelOpacity: feature._panel.opacity, ty: feature._sheetMotion.translation_y, want: (1 - progress) * travel,
                    scrim: feature._scrim.opacity, warm: feature._warmTranslation, monitor: [feature._monitorIndex, index]});
            check(`app-drawer: p=${progress} clip excludes taskbar`, feature._actor.has_clip &&
                clipX === gestureMonitor.x && clipY === gestureMonitor.y && clipWidth === gestureMonitor.width &&
                clipY + clipHeight === bar.getBarRect(index).y);
            feature.endGesture(progress > 0.5);
            if (progress > 0.5) {
                await until('p=0.8 settles open with modal, focus and launcher expanded', () =>
                    !feature._gesture && !feature.isAnimating && feature.isOpen && !!feature._grab &&
                    Main.modalCount === modals + 1 && feature._entry.contains(global.stage.key_focus) &&
                    bar._launcherExpanded && feature._sheetMotion.translation_y === 0 && feature._scrim.opacity === 255 &&
                    !feature._actor.has_clip);
                const openedPixels = await edgePixels(index, 'open');
                const alpha = feature._scrim.get_theme_node().get_background_color().alpha / 255;
                check('app-drawer: open scrim dims pixels above the bar and leaves the bar unchanged',
                    closedPixels.above.every(rgb => rgb.some(value => value > 16)) &&
                    openedPixels.above.every((rgb, i) =>
                        rgb.every((value, channel) =>
                            Math.abs(value - closedPixels.above[i][channel] * (1 - alpha)) <= 2) &&
                        rgb.some((value, channel) => value < closedPixels.above[i][channel] - 2)) &&
                    openedPixels.bar.every((rgb, i) => rgb.every((value, channel) =>
                        Math.abs(value - closedPixels.bar[i][channel]) <= 2)), {closedPixels, openedPixels, alpha});
                feature.close(false);
            } else {
                await until('p=0.3 settles closed without modal or clip', () =>
                    !feature._gesture && !feature.isAnimating && !feature.isOpen && !feature._grab &&
                    !feature._actor.visible && !feature._actor.has_clip && Main.modalCount === modals &&
                    feature._scrim.opacity === 0);
            }
        }
        feature.beginGesture(Main.layoutManager.primaryIndex);
        feature.updateGesture(0.4);
        Main.uiGroup.set_child_below_sibling(bar._bars[Main.layoutManager.primaryIndex], Main.layoutManager.screenShieldGroup);
        feature.open();
        check('app-drawer: normal open cancels tracking and its clip',
            !feature._gesture && !feature._actor.has_clip && feature.isOpen && !!feature._grab);
        check('app-drawer: normal open restores stacking before its first frame',
            bar._bars.every(shelf => drawerAboveTaskbar(feature, shelf)));
        feature.close(false);
        feature.beginGesture(Main.layoutManager.primaryIndex);
        feature.updateGesture(0.8);
        feature.endGesture(true);
        Main.layoutManager.emit('monitors-changed');
        check('app-drawer: monitor change cancels settling, modal and clip', !feature._gesture &&
            !feature.isAnimating && !feature._actor.visible && !feature._grab && !feature._actor.has_clip);

        // Feed finger scroll events through capture, as headless Mutter cannot
        // synthesize touchpad streams. Keep the release slow to test the threshold.
        const gestureClean = () => !feature._gesture && !feature.isAnimating &&
            !feature._actor.has_clip && !feature._scrollSequence;
        for (const progress of [0.3, 0.8]) {
            feature.open();
            await until('close swipe starts from settled drawer', () => !feature.isAnimating);
            const grab = feature._grab;
            const focus = global.stage.key_focus;
            const modals = Main.modalCount;
            const [x, y] = feature._panel.get_transformed_position();
            const travel = feature._panel.height + 64 * scale;
            const inverted = progress === 0.8;
            let consumed = true;
            for (let i = 0; i < 12; i++)
                consumed &&= scroll(0, (1 - progress) * travel / scale / 10 / 12,
                    x + 32 * scale, y + 32 * scale, inverted) === Clutter.EVENT_STOP;
            check(`app-drawer: close swipe to p=${progress} follows fingers with modal and focus`,
                consumed && feature._gesture?.closing && feature._gesture.tracking &&
                Math.abs(feature._sheetMotion.translation_y - (1 - progress) * travel) < 0.01 &&
                Math.abs(feature._scrim.opacity - progress * 255) <= 1 && feature._panel.opacity === 255 &&
                feature._grab === grab && global.stage.key_focus === focus && Main.modalCount === modals &&
                feature._actor.has_clip && bar._launcherExpanded);
            scroll(0, 0, x, y, inverted, 150);
            if (progress < 0.5) {
                await until('downward swipe past half closes without modal, clip or timeline', () =>
                    gestureClean() && !feature.isOpen && !feature._actor.visible && !feature._grab &&
                    Main.modalCount === modals - 1 && !bar._launcherExpanded && feature._scrim.opacity === 0);
            } else {
                await until('short downward swipe snaps back without changing modal or focus', () =>
                    gestureClean() && feature.isOpen && feature._grab === grab &&
                    global.stage.key_focus === focus && Main.modalCount === modals &&
                    feature._sheetMotion.translation_y === 0 && feature._scrim.opacity === 255);
                feature.close(false);
            }
        }
        feature.open();
        await until('scrolled apps swipe starts settled', () => !feature.isAnimating);
        const scrollHeight = feature._scroll.height;
        feature._scroll.height = Math.min(scrollHeight, 48 * scale);
        await wait(100);
        const appsAdjustment = feature._scroll.vadjustment;
        appsAdjustment.value = Math.min(32 * scale, (appsAdjustment.upper - appsAdjustment.page_size) / 2);
        const beforeScroll = appsAdjustment.value;
        check('app-drawer: apps list has scroll room for close-swipe check', beforeScroll > 0);
        const [scrollX, scrollY] = feature._scroll.get_transformed_position();
        const sx = scrollX + feature._scroll.width / 2;
        const sy = scrollY + feature._scroll.height / 2;
        pointer.notify_absolute_motion(now(), sx, sy);
        await wait(50);
        pointer.notify_absolute_motion(now(), sx, sy);
        await wait(50);
        check('app-drawer: downward sequence over scrolled apps propagates',
            scroll(0, 1, sx, sy) === Clutter.EVENT_PROPAGATE && !feature._gesture);
        pointer.notify_scroll_continuous(now(), 0, 60,
            Clutter.ScrollSource.FINGER, Clutter.ScrollFinishFlags.NONE);
        await until('downward sequence scrolls apps instead of closing', () =>
            appsAdjustment.value > beforeScroll && feature.isOpen && !feature._gesture);
        pointer.notify_scroll_continuous(now(), 0, 0, Clutter.ScrollSource.FINGER,
            Clutter.ScrollFinishFlags.HORIZONTAL | Clutter.ScrollFinishFlags.VERTICAL);
        await wait(250);
        scroll(0, 0, sx, sy, false, 150);
        const scrolled = appsAdjustment.value;
        const gestureMonitor = Main.layoutManager.monitors[feature._monitorIndex];
        const scrimX = gestureMonitor.x + 2;
        const scrimY = gestureMonitor.y + 100 * scale;
        check('app-drawer: scrim accepts close swipe over a scrolled list',
            scroll(0, 1, scrimX, scrimY) === Clutter.EVENT_STOP && feature._gesture?.closing);
        scroll(0, 0, scrimX, scrimY, false, 150);
        await until('scrim snap-back keeps apps scroll position and clears gesture', () =>
            gestureClean() && feature.isOpen && appsAdjustment.value === scrolled);
        feature._scroll.height = scrollHeight;
        feature.close(false);
        for (const cancel of ['open', 'close', 'monitors-changed']) {
            feature.open();
            await until('close-swipe cancellation starts settled', () => !feature.isAnimating);
            scroll(0, 1, scrimX, scrimY);
            if (cancel !== 'close')
                scroll(0, 0, scrimX, scrimY, false, 150);
            if (cancel === 'monitors-changed')
                Main.layoutManager.emit(cancel);
            else
                feature[cancel](false);
            scroll(0, 0, scrimX, scrimY);
            await until(`${cancel} cancels close swipe without stale clip or timeline`, gestureClean);
            feature.close(false);
        }

        const cached = [...feature._gridButtons];
        const warmTiming = {};
        await prepareTimedWindow();
        const milliseconds = await probePaintLatency(() => global.display.emit('overlay-key'),
            () => feature.isOpen && feature._panel.opacity > 0, warmTiming);
        log(`app-drawer: warm Super-to-first-painted-frame ${milliseconds} ms`);
        // The cached first paint still does real work on software. Include the
        // input handler and the paint, allowing one output period for dispatch.
        const warmWork = warmTiming.actionMs + warmTiming.updateMs + warmTiming.frameMs;
        check('app-drawer: warm open under 100ms with cached actors',
            (softwareRenderer() ? Math.min(milliseconds, warmWork) : milliseconds) < 100 &&
            cached.length === feature._gridButtons.length && cached.every((button, i) => feature._gridButtons[i] === button),
        {milliseconds, ...warmTiming});
        key(Clutter.KEY_Escape);
        await until('Escape closes', () => !feature.isOpen);
        a11y.set_boolean('stickykeys-enable', true);
        global.display.emit('overlay-key');
        check('app-drawer: sticky keys suppress Super', !feature.isOpen && !Main.overview.visible);
        a11y.set_boolean('stickykeys-enable', false);
        for (const shelf of bar._bars) {
            shelf.launcher.emit('clicked', 1);
            await wait(200);
            check(`app-drawer: launcher monitor ${shelf.monitorIndex} sheet geometry`, feature.isOpen &&
                feature._monitorIndex === shelf.monitorIndex && drawerGeometry(shelf.monitorIndex) &&
                scrimGeometry(shelf.monitorIndex));
            shelf.launcher.emit('clicked', 1);
            await until('launcher close animation settled', () => !feature.isAnimating);
        }
        St.Settings.get().inhibit_animations();
        try {
            feature.open();
            check('app-drawer: no animations sets sheet and scrim opaque immediately',
                feature._panel.opacity === 255 && feature._scrim.opacity === 255);
            feature.close();
            check('app-drawer: no animations hides sheet and scrim immediately',
                !feature._actor.visible && feature._scrim.opacity === 0);
        } finally {
            St.Settings.get().uninhibit_animations();
        }

        // The drawer must rank and activate a real installed app. Stub
        // just Shell.App.activate so this never starts a user application.
        let activated = null;
        Shell.App.prototype.activate = function () { activated = this.get_id(); };
        const app = feature._apps[0];
        feature.open();
        feature._entry.set_text(app.get_name());
        await until('app name is the first Apps result', () => !!feature._resultButtons[0] && feature._resultButtons[0] ===
            feature._resultRows.get(`applications:${app.get_id()}`));
        key(Clutter.KEY_Return);
        await until('Enter activates app and closes', () => activated === app.get_id() && !feature.isOpen);

        const directory = `${GLib.get_user_data_dir()}/applications`;
        GLib.mkdir_with_parents(directory, 0o755);
        const fixtureNames = ['Taskbar probe 1', 'Taskbar probe 2', 'Taskbar probe 3',
            'Andromeda drawer', 'Andromeda drawer Alpha', 'Andromeda drawer Beta',
            'Another Andromeda drawer', 'Zebra Andromeda drawer', 'Zulu Andromeda drawer',
            'Andromeda Weather', 'Fixture', 'AndromedaPhotoÉditor2Go', 'Andromeda北方工具',
            'Andromeda drawer Hidden', 'Controls'];
        const fixtureIds = fixtureNames.map((_name, i) => i === 14
            ? 'gnome-andromeda-drawer-probe-panel.desktop' : `org.gnome.AndromedaDrawerProbe${i}.desktop`);
        for (const [i, name] of fixtureNames.entries()) {
            const file = Gio.File.new_for_path(`${directory}/${fixtureIds[i]}`);
            check(`app-drawer: fixture ${i} unused`, !file.query_exists(null));
            fixtureFiles.push(file);
            GLib.file_set_contents(file.get_path(), '[Desktop Entry]\nType=Application\n' +
                `Name=${name}\nExec=true\nIcon=utilities-terminal\n` +
                (i === 9 ? 'Keywords=Fixture;Andromeda drawer;\nGenericName=ProbeGeneric Helper\nComment=Find things\n' : '') +
                (i >= 13 ? 'NoDisplay=true\nKeywords=Fixture;\n' : ''));
        }
        // AppSystem notices new desktop files only after GAppInfoMonitor's rate limit (> 5 s here).
        for (let i = 0; i < 400 && !fixtureIds.every(id => feature._appSystem.lookup_app(id)); i++)
            await wait(50);
        await until('search fixtures installed with hidden entries excluded from grid', () =>
            fixtureIds.every(id => feature._appSystem.lookup_app(id)) &&
            fixtureIds.slice(0, 13).every(id => feature._apps.some(item => item.get_id() === id)) &&
            fixtureIds.slice(13).every(id => !feature._apps.some(item => item.get_id() === id)));
        check('drawer rev12: later installs preserve the alphabetical grid and scroller sections',
            feature._layoutSorted && feature._scrollSections.length > 0 &&
            feature._gridEntries.length === feature._apps.length &&
            feature._gridEntries.every((entry, i) => entry.app === feature._apps[i].get_id()));

        // Stub the loaded provider list, while exercising the real asynchronous
        // result-set, metadata, activation and launchSearch paths in the drawer.
        const calls = [];
        const fake = (id, items) => ({
            id, isRemoteProvider: true, canLaunchSearch: true,
            async getInitialResultSet(terms, cancellable) {
                calls.push({method: 'initial', id, terms: [...terms], cancellable});
                await wait(20);
                return items.map((item, i) => item.id ?? `${id}:fixture${i ? `:${i}` : ''}`);
            },
            async getSubsearchResultSet(previous, terms, cancellable) {
                calls.push({method: 'subsearch', id, previous, terms: [...terms], cancellable});
                return previous;
            },
            async getResultMetas(ids, cancellable) {
                calls.push({method: 'metas', id, ids, cancellable});
                return ids.map((result, i) => ({...items[i], id: result,
                    createIcon: size => new St.Icon({icon_name: 'folder-symbolic', icon_size: size})}));
            },
            activateResult(result, terms) { calls.push({method: 'activate', id, result, terms}); },
            launchSearch(terms, timestamp) { calls.push({method: 'launch', id, terms, timestamp}); },
        });
        feature._providers = [
            fake('org.gnome.Nautilus.desktop', ['notes', 'plans', 'todo', 'extra'].map(name => ({
                name: `Andromeda drawer ${name}.txt`, description: 'Documents'}))),
            fake('org.gnome.Settings.desktop', [
                ...['Display', 'Network', 'Sound', 'Zebra'].map(name => ({name: `Andromeda drawer ${name}`})),
                {id: 'andromeda-drawer-probe', name: 'Controls'},
            ])];
        feature._previous.clear();
        const sectionRows = title => {
            const children = feature._resultChildren(feature._results);
            const index = children.findIndex(actor => actor._drawerSectionTitle === title);
            return index < 0 ? [] : feature._resultChildren(children[index + 1]);
        };
        const sectionTitles = () => feature._resultChildren(feature._results).filter(actor => actor._drawerSectionTitle)
            .map(actor => actor._drawerSectionTitle);
        const appNames = () => sectionRows('Apps').map(row => row.accessible_name);
        const settingsKeys = () => [...feature._resultRows]
            .filter(([, row]) => sectionRows('Settings').includes(row)).map(([key]) => key);
        const {matchItems} = await import(`file://${ext.path}/lib/textMatch.js`);
        const {SETTINGS_INDEX} = await import(`file://${ext.path}/lib/settingsIndex.js`);
        // Spec 65 Revs 1/2 merge Andromeda and system rows into Settings. Short
        // queries may match either source's names, but never panel keywords.
        const andromedaNameMatches = query => {
            const matches = matchItems(SETTINGS_INDEX, query, SETTINGS_INDEX.length,
                entry => entry.title, () => []);
            return settingsKeys().filter(key => key.startsWith('andromeda-settings:')).every(key =>
                matches.some(entry => key === `andromeda-settings:${entry.id}`));
        };
        const systemNameMatches = query => {
            const matches = matchItems(feature._systemTiles(), query, 3, meta => meta.name, () => []);
            return settingsKeys().filter(key => key.startsWith('quick-settings:')).every(key =>
                matches.some(meta => key === `quick-settings:${meta.id}`));
        };
        const search = async query => {
            feature._entry.set_text(query);
            await until(`providers finish query "${query}"`, () => !feature._searchTimeoutId &&
                feature._providerResults.size === 2 && !feature._searchTimeline);
            await wait(80);
            check(`app-drawer: "${query}" has at most five distinct apps`, appNames().length <= 5 &&
                new Set(appNames()).size === appNames().length);
        };
        feature.open();
        const installedApps = feature._apps;
        try {
            // Keep matcher expectations independent of other apps on the test image.
            feature._apps = installedApps.filter(item => fixtureIds.includes(item.get_id()));
            feature._apps.push(feature._apps[0]);
            feature._indexApps();
            await search('f');
            check('app-drawer: f matches only name word starts, never keywords or descriptions',
                appNames().includes('Fixture') && !appNames().includes('Andromeda Weather') &&
                appNames().every(name => /(^|[^\p{L}\p{N}]|\p{Nd})[fF]|\p{Ll}F/u.test(
                    GLib.utf8_normalize(name, -1, GLib.NormalizeMode.ALL).replace(/\p{M}/gu, ''))));
            check('app-drawer: GNOME Settings rows hidden for f',
                settingsKeys().every(key => !key.startsWith('org.gnome.Settings.desktop:')));
            check('app-drawer: f matches Andromeda setting names at word starts, never keywords',
                andromedaNameMatches('f'));
            check('app-drawer: f matches system setting names at word starts, never keywords', systemNameMatches('f'));
            for (const query of ['pro', 'tas', 'ask', 'robe']) {
                await search(query);
                check(`app-drawer: fixture word-start matching for ${query}`,
                    fixtureNames.slice(0, 3).every(name => appNames().includes(name) === ['pro', 'tas'].includes(query)));
            }
            await search('fi');
            check('app-drawer: two characters never use app or panel keywords',
                !appNames().includes('Andromeda Weather') &&
                settingsKeys().every(key => !key.startsWith('org.gnome.Settings.desktop:')));
            check('app-drawer: fi matches Andromeda setting names at word starts, never keywords',
                andromedaNameMatches('fi'));
            check('app-drawer: fi matches system setting names at word starts, never keywords', systemNameMatches('fi'));
            await search('fix');
            check('app-drawer: keyword fill follows name matches at three characters',
                appNames().includes('Andromeda Weather') && appNames().indexOf('Fixture') < appNames().indexOf('Andromeda Weather') &&
                sectionRows('Settings').some(row => row.accessible_name === 'Controls, Settings'));
            await search('probeg');
            check('app-drawer: generic-name word-start fill', appNames().includes('Andromeda Weather'));
            for (const query of ['editor', '2', 'go', '方']) {
                await search(query);
                check(`app-drawer: accent, camelCase, digit and Han matching for ${query}`,
                    appNames().includes(query === '方' ? 'Andromeda北方工具' : 'AndromedaPhotoÉditor2Go'));
            }
        } finally {
            feature._apps = installedApps;
            feature._indexApps();
        }
        const checkContainerChildPseudos = async phase => {
            await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_LOW, () => {
                resolve();
                return GLib.SOURCE_REMOVE;
            }));
            const affected = {};
            for (const field of ['_scroll', '_browse', '_results', '_fastScroller', '_grid', '_recentSection']) {
                const pseudos = ['first-child', 'last-child'].filter(pseudo => feature[field].has_style_pseudo_class(pseudo));
                if (pseudos.length)
                    affected[field] = pseudos;
            }
            check(`app-drawer: containers keep :first-child/:last-child off big children ${phase}`,
                Object.keys(affected).length === 0, affected);
        };
        await checkContainerChildPseudos('during search');
        feature._clearIcon.emit('clicked', 1);
        await until('clearing search restores the grid', () => feature._grid.mapped && !feature._results.visible);
        await checkContainerChildPseudos('after clearing search');
        // Spec 10 rev 16: until it is answered, the web suggestions prompt is
        // the second Web Search row; the row and size checks below predate it.
        settings.set_boolean('drawer-web-suggestions-asked', false);
        await search('Andromeda drawer');
        check('app-drawer: unanswered web suggestions prompt offers Turn on and No thanks',
            sectionRows('Web Search').length === 2 &&
            sectionRows('Web Search')[1].has_style_class_name('andromeda-drawer-web-prompt') &&
            sectionRows('Web Search')[1]._drawerButtons.map(button => button.label).join() === 'Turn on,No thanks');
        settings.set_boolean('drawer-web-suggestions-asked', true);
        await until('answered prompt leaves the web search row alone', () => sectionRows('Web Search').length === 1);
        // Let the updated search results allocate before measuring.
        await paintFrame();
        await wait(80);
        check('app-drawer: Files and Settings providers return metadata', feature._providerResults.size === 2);
        const text = actor => [actor.text ?? '', ...actor.get_children().flatMap(child => text(child))];
        const strings = text(feature._results);
        const rtl = feature._results.get_text_direction() === Clutter.TextDirection.RTL;
        check('app-drawer: search keeps fixed sheet geometry', drawerGeometry(Main.layoutManager.primaryIndex));
        check('app-drawer: Apps, Settings, Web Search, Files and Search in Apps sections', ['Apps', 'Files', 'Search in Apps',
            'Settings', rtl ? '\u200f• Documents' : ' • Documents', 'Search on DuckDuckGo', 'Search on Files', 'Search on Settings']
            .every(value => strings.includes(value)) &&
            sectionTitles().join(',') === 'Apps,Settings,Web Search,Files,Search in Apps');
        check('app-drawer: exact name, prefix, word-start rank with alphabetical ties and five-app cap',
            appNames().join(',') === fixtureNames.slice(3, 8).join(','));
        const appPositions = sectionRows('Apps').map(row => row.allocation.x1);
        check('app-drawer: app result positions follow reading order', appPositions.length > 1 &&
            appPositions.slice(1).every((x, i) => rtl ? x < appPositions[i] : x > appPositions[i]));
        if (rtl) {
            const meta = sectionRows('Files')[0]?._drawerSubtitleLabel;
            check('app-drawer: RTL subtitle keeps a gap at its reading start',
                meta?.get_theme_node().get_padding(St.Side.RIGHT) === 4 * scale);
        }
        check('app-drawer: Settings panels are separate from Apps and capped at three',
            sectionRows('Settings').length === 3 &&
            sectionRows('Settings').map(row => row.accessible_name).join(',') ===
                ['Display', 'Network', 'Sound'].map(name => `Andromeda drawer ${name}, Settings`).join(',') &&
            sectionRows('Apps').every(row => !row.accessible_name.endsWith(', Settings')));
        check('app-drawer: Files capped at three', sectionRows('Files').length === 3);
        const resultHeight = row => (row.has_style_class_name('andromeda-drawer-app') ? 108 : 64) * scale;
        check('app-drawer: icon result row, 64px rows, providers and actions', feature._resultButtons
            .filter(row => !row.has_style_class_name('andromeda-drawer-section-header')).every(row =>
                row.height === resultHeight(row)) && sectionRows('Apps').every(row => row.y === 0));
        check('app-drawer: search app results use the same centered 44px circles',
            sectionRows('Apps').every(circleGeometry), {chain: actorChain(sectionRows('Apps')[0]?._iconPlate),
                searchProgress: `${feature._searchProgress}`, timeline: !!feature._searchTimeline, searchHeight: `${feature._searchHeight}`,
                layout: feature._searchLayout.map(section => [`${section.height}`, section.rows.map(row => `${row.offset}`)]),
                rows: sectionRows('Apps').map(row => {
                    const view = row._iconPlate;
                    return view ? [view.kind, ...view.get_transformed_position(), ...view.get_transformed_size(),
                        ...view._icon.get_transformed_size(), ...row.child.first_child.get_transformed_position(),
                        view._plate.visible].map(v => `${v}`) : `${row}`;
                })});
        const adjustment = feature._scroll.vadjustment;
        const [, pillY] = feature._entry.get_transformed_position();
        check('app-drawer: overflowing results use grid overlay scroll view',
            feature._scroll.contains(feature._results) && feature._scroll.overlay_scrollbars &&
            !feature._scroll.vscrollbar_visible && adjustment.upper >= adjustment.page_size &&
            feature._resultButtons.length === 17 &&
            sectionRows('Search in Apps').map(row => row.accessible_name).join(',') ===
                'Search on DuckDuckGo,Search on Files,Search on Settings,Search on Andromeda Settings',
        {buttons: feature._resultButtons.length, upper: adjustment.upper, page: adjustment.page_size, bar: feature._scroll.vscrollbar_visible});
        const overflowing = adjustment.upper > adjustment.page_size;
        if (!overflowing)
            log(`app-drawer: SKIP overflow checks, results fit (${adjustment.upper} <= ${adjustment.page_size})`);
        check('app-drawer: results hide fast scrollbar and show clear-search control',
            !feature._fastScroller.visible && feature._clearIcon.visible);
        if (overflowing) {
            const last = feature._resultButtons.at(-1);
            keyboard.notify_keyval(now(), Clutter.KEY_Shift_L, Clutter.KeyState.PRESSED);
            key(Clutter.KEY_Tab);
            keyboard.notify_keyval(now(), Clutter.KEY_Shift_L, Clutter.KeyState.RELEASED);
            await until('Shift+Tab focuses last result clear of the top fade', () => {
                const [, y] = last.get_transformed_position();
                const [, scrollY] = feature._scroll.get_transformed_position();
                return global.stage.key_focus === last && adjustment.value > 0 &&
                    y >= scrollY + 24 * scale - 1 && y + last.height <= scrollY + feature._scroll.height + 1;
            }, () => ({chain: actorChain(last), adjustment: [adjustment.lower, adjustment.upper, adjustment.page_size],
                focus: `${global.stage.key_focus}`, last: `${last}`, value: adjustment.value,
                y: last.get_transformed_position()[1], height: last.height,
                scroll: [feature._scroll.get_transformed_position()[1], feature._scroll.height]}));
        }
        check('app-drawer: scrolling pins search and preserves every row height',
            feature._entry.get_transformed_position()[1] === pillY && feature._resultButtons
                .filter(row => !row.has_style_class_name('andromeda-drawer-section-header')).every(row =>
                    row.height === resultHeight(row)));
        if (overflowing) {
            key(Clutter.KEY_Tab);
            await until('Tab returns focus to query before close swipe', () => feature._entry.contains(global.stage.key_focus));
        }
        const queryBeforeSwipe = feature._entry.get_text();
        const focusBeforeSwipe = global.stage.key_focus;
        const grabBeforeSwipe = feature._grab;
        const providersBeforeSwipe = [...feature._providerResults];
        const resultsBeforeSwipe = [...feature._resultButtons];
        const [resultsX, resultsY] = feature._scroll.get_transformed_position();
        if (overflowing) {
            check('app-drawer: scrolled search results reject close swipe',
                scroll(0, 1, resultsX + 32 * scale, resultsY + 16 * scale) === Clutter.EVENT_PROPAGATE &&
                !feature._gesture);
        }
        adjustment.value = 0;
        if (overflowing) {
            check('app-drawer: rejected search sequence stays rejected after reaching top',
                scroll(0, 1, resultsX + 32 * scale, resultsY + 16 * scale) === Clutter.EVENT_PROPAGATE &&
                !feature._gesture);
        }
        scroll(0, 0, resultsX, resultsY, false, 150);
        scroll(0, 0.2 * (feature._panel.height + 64 * scale) / scale / 10,
            resultsX + 32 * scale, resultsY + 16 * scale);
        check('app-drawer: search results at top accept close swipe', feature._gesture?.closing === true);
        scroll(0, 0, resultsX, resultsY, false, 150);
        await until('search snap-back preserves query, results, scroll, focus and modal', () =>
            gestureClean() && feature.isOpen && feature._entry.get_text() === queryBeforeSwipe &&
            feature._providerResults.size === providersBeforeSwipe.length &&
            providersBeforeSwipe.every(([id, result]) => feature._providerResults.get(id) === result) &&
            feature._resultButtons.length === resultsBeforeSwipe.length &&
            resultsBeforeSwipe.every((row, i) => feature._resultButtons[i] === row) &&
            adjustment.value === 0 && global.stage.key_focus === focusBeforeSwipe && feature._grab === grabBeforeSwipe);
        key(Clutter.KEY_Down);
        await until('Down focuses first result and scrolls back to top', () =>
            global.stage.key_focus === feature._resultButtons[0] && adjustment.value < 32 * scale);
        key(Clutter.KEY_Tab);
        if (mode === 'shots')
            await shot('app-drawer-results', feature._panel);
        feature._entry.set_text('Andromeda drawer notes');
        await until('subsearch uses previous result set and new terms', () =>
            calls.filter(call => call.method === 'subsearch' &&
                call.terms.join(' ') === 'Andromeda drawer notes').length === 2 && feature._providerResults.size === 2);
        const launchFiles = feature._resultButtons.find(row => row.accessible_name === 'Search on Files');
        launchFiles.emit('clicked', 1);
        check('app-drawer: Search on Files launches provider and closes', !feature.isOpen && calls.some(call =>
            call.method === 'launch' && call.id === 'org.gnome.Nautilus.desktop' &&
            call.terms.join(' ') === 'Andromeda drawer notes' && typeof call.timestamp === 'number'));
        feature.open();
        feature._entry.set_text('Andromeda drawer');
        await until('provider results available again', () => feature._providerResults.size === 2 && !feature._resultsRenderId);
        feature._resultButtons.find(row => row.accessible_name === 'Search on Settings').emit('clicked', 1);
        check('app-drawer: Search on Settings launches provider', calls.some(call =>
            call.method === 'launch' && call.id === 'org.gnome.Settings.desktop'));
        feature.open();
        feature._entry.set_text('Andromeda drawer');
        await until('Settings panel available for activation', () => feature._providerResults.size === 2 && !feature._resultsRenderId);
        sectionRows('Settings')[0].emit('clicked', 1);
        check('app-drawer: Settings panel activation uses provider and closes', !feature.isOpen && calls.some(call =>
            call.method === 'activate' && call.id === 'org.gnome.Settings.desktop'));
        feature.open();
        feature._entry.set_text('Andromeda drawer');
        await until('file available for activation', () => feature._providerResults.size === 2 && !feature._resultsRenderId);
        feature._resultRows.get('org.gnome.Nautilus.desktop:org.gnome.Nautilus.desktop:fixture').emit('clicked', 1);
        check('app-drawer: file activation uses provider and closes', !feature.isOpen && calls.some(call =>
            call.method === 'activate' && call.id === 'org.gnome.Nautilus.desktop'));

        await drawerSearchDetails(ext, feature, check, key, sectionRows, sectionTitles, pointer);

        const filesProvider = feature._providers[0];
        const initial = filesProvider.getInitialResultSet;
        const subsearch = filesProvider.getSubsearchResultSet;
        let staleCancellable = null;
        // Deliberately ignore cancellation in this provider, to verify the drawer's
        // generation guard as well as the Gio.Cancellable it passes to real D-Bus.
        filesProvider.getInitialResultSet = filesProvider.getSubsearchResultSet = async (...args) => {
            const cancellable = args.at(-1);
            staleCancellable = cancellable;
            // Reply only after the close below, which starts once the scaled open has settled.
            await wait(1000);
            return ['stale'];
        };
        feature.open();
        feature._entry.set_text('stale query');
        await until('in-flight search started', () => !!staleCancellable);
        feature._entry.set_text('fresh query');
        check('app-drawer: keystroke cancels in-flight search', staleCancellable.is_cancelled());
        staleCancellable = null;
        await until('replacement search started', () => !!staleCancellable);
        // A close swipe only starts from a settled drawer.
        await until('drawer settled before close swipe', () => !feature.isAnimating);
        scroll(0, 0.7 * (feature._panel.height + 64 * scale) / scale / 10, scrimX, scrimY);
        scroll(0, 0, scrimX, scrimY, false, 150);
        await until('close swipe hides drawer and releases modal', () =>
            gestureClean() && !feature.isOpen && !feature._grab && !feature._actor.visible);
        check('app-drawer: close cancels in-flight search', staleCancellable.is_cancelled());
        await wait(1100);
        check('app-drawer: late responses do not update closed drawer', !feature.isOpen &&
            !feature._providerResults.has('org.gnome.Nautilus.desktop'));
        filesProvider.getInitialResultSet = initial;
        filesProvider.getSubsearchResultSet = subsearch;

        // The taskbar-always-show toggles above rebuilt the bars.
        bar._bars[Main.layoutManager.primaryIndex].launcher.emit('clicked', 1);
        await until('launcher opens drawer', () => feature.isOpen);
        await until('launcher open settles', () => !feature.isAnimating);
        await paintFrame();
        const {panelBox, monitors, primaryMonitor} = Main.layoutManager;
        const drawerMonitor = monitors[feature._monitorIndex] ?? primaryMonitor;
        const pick = (x, y) => global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
        const pressAt = async (x, y) => {
            pointer.notify_absolute_motion(now(), x, y);
            await paintFrame();
            pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        };
        const cornerX = drawerMonitor.x + 2, cornerY = drawerMonitor.y + 2;
        let cornerActor = pick(cornerX, cornerY);
        while (cornerActor && cornerActor !== panelBox &&
            !(cornerActor.reactive && (cornerActor instanceof St.Button || cornerActor instanceof PanelMenu.Button)))
            cornerActor = cornerActor.get_parent();
        if (feature.isOpen && cornerActor === panelBox) {
            await pressAt(cornerX, cornerY);
            await until('empty top bar closes', () => !feature.isOpen);
            feature.open(null, drawerMonitor.index);
            await until('drawer settles before scrim click', () => feature.isOpen && !feature.isAnimating);
            await paintFrame();
        }

        const sheet = allocatedBounds(feature._panel);
        const topBar = allocatedBounds(panelBox);
        const shelf = bar.getBarActor(drawerMonitor.index);
        const taskbar = shelf ? allocatedBounds(shelf) : null;
        const x = Math.floor(drawerMonitor.x + drawerMonitor.width / 2);
        const top = Math.max(drawerMonitor.y, topBar.bottom);
        const monitorBottom = drawerMonitor.y + drawerMonitor.height;
        const bottom = Math.min(monitorBottom, sheet.y,
            taskbar && x >= taskbar.x && x < taskbar.right ? taskbar.y : monitorBottom);
        const y = Math.floor((top + bottom) / 2);
        if (feature.isOpen && y >= top && y < bottom && pick(x, y) === feature._actor) {
            await pressAt(x, y);
            await until('scrim click closes', () => !feature.isOpen);
        } else {
            check('app-drawer: scrim click closes', false, {x, y, sheet, topBar, taskbar, open: feature.isOpen});
        }
        feature.open();
        Main.overview.show();
        await until('overview remains reachable and dismisses drawer', () => Main.overview.visible && !feature.isOpen);
        Main.overview.hide();
        await wait(250);
        feature.open();
        await until('grid ready before disable with menu open', () => !feature.isAnimating && !feature._gridBuildId);
        feature._gridButtons[0].popupMenu();
        const disabledMenu = feature._gridButtons[0]._menu;
        let disabledMenuDestroyed = false;
        disabledMenu.actor.connect('destroy', () => { disabledMenuDestroyed = true; });
        restoreFeatures = disableFeatures(ext, ['taskbar']);
        await until('taskbar off disables drawer and releases modal', () => !ext.stateObj._features.has('app-drawer') &&
            !feature.isOpen && !feature._actor && !feature._grab);
        check('drawer rev12: disable with menu open releases menu and manager',
            disabledMenuDestroyed && !feature._menuButton && !feature._menuManager);
        await restoreFeatures();
        restoreFeatures = null;
        await featureReady(ext, 'taskbar');
        await until('taskbar back on reenables drawer', () => !!ext.stateObj._features.get('app-drawer'));
        feature = ext.stateObj._features.get('app-drawer');
        feature.open();
        await until('reenabled drawer opens', () => feature.isOpen && !feature.isAnimating);
        check('app-drawer: attaches to re-enabled taskbar and excludes its rect from scrim',
            ext.stateObj._features.get('taskbar')._launcherExpanded && scrimGeometry(Main.layoutManager.primaryIndex));
        Main.sessionMode.pushMode('unlock-dialog');
        locked = true;
        await wait(100);
        check('app-drawer: lock closes and removes user-only feature', !feature.isOpen &&
            !ext.stateObj._features.has('app-drawer'));
        Main.sessionMode.popMode('unlock-dialog');
        await featureReady(ext);
        locked = false;
        await wait(100);
        feature = ext.stateObj._features.get('app-drawer');
        check('app-drawer: restored after unlock', !!feature);
        for (const phase of ['after-paint', 'before-redraw']) {
            feature.open();
            await until('disable pending close starts settled', () => !feature.isAnimating);
            feature.close();
            if (phase === 'after-paint') {
                restoreFeatures = disableFeatures(ext, ['app-drawer']);
            } else {
                const id = global.stage.connect('after-paint', () => {
                    global.stage.disconnect(id);
                    restoreFeatures = disableFeatures(ext, ['app-drawer']);
                });
                await paintFrame();
            }
            check(`drawer rev28: disable during ${phase} cancels close`,
                !feature._paintId && !feature._animationLater && !feature._timeline && !feature._actor);
            await restoreFeatures();
            restoreFeatures = null;
            await featureReady(ext, 'app-drawer');
            feature = ext.stateObj._features.get('app-drawer');
        }
        feature.open();
        await until('disable close-swipe check starts settled', () => !feature.isAnimating);
        scroll(0, 1, scrimX, scrimY);
        scroll(0, 0, scrimX, scrimY, false, 150);
        restoreFeatures = disableFeatures(ext, ['app-drawer']);
        check('app-drawer: disable removes modal and feature', !feature.isOpen && !feature._grab &&
            !ext.stateObj._features.has('app-drawer') && !feature._gesture && !feature.isAnimating &&
            !feature._scrollSequence && !feature._actor);
        global.display.emit('overlay-key');
        await until('disable restores stock Super overview', () => Main.overview.visible);
        Main.overview.hide();
        await until('stock overview closed before the launcher check', () => !Main.overview.visible);
        const stockBar = ext.stateObj._features.get('taskbar');
        stockBar._bars[Main.layoutManager.primaryIndex].launcher.emit('clicked', 1);
        await paintFrame();
        check('app-drawer: launcher is inert without a drawer handler',
            !Main.overview.visible && !stockBar._launcherExpanded && stockBar._launcherHandler === null,
            [`overview ${Main.overview.visible}, expanded ${stockBar._launcherExpanded}, handler ${stockBar._launcherHandler}`]);
    } finally {
        await restoreFeatures?.().catch(error => check('features come back after the step', false, [String(error)]));
        if (paintId)
            global.stage.disconnect(paintId);
        if (locked) {
            Main.sessionMode.popMode('unlock-dialog');
            await featureReady(ext);
        }
        ext.stateObj._features.get('app-drawer')?.close(false);
        Main.overview.hide();
        global.display.disconnect(unrelatedId);
        if (activation)
            Object.defineProperty(Shell.App.prototype, 'activate', activation);
        else
            delete Shell.App.prototype.activate;
        for (const file of fixtureFiles)
            file.delete(null);
        if (fixtureFiles.length) {
            const started = GLib.get_monotonic_time();
            const removed = await poll(() => !Shell.AppSystem.get_default().get_installed().some(info => {
                const id = info.get_id();
                return id.startsWith('org.gnome.AndromedaDrawerProbe') ||
                    id === 'gnome-andromeda-drawer-probe-panel.desktop';
            }) && (!feature?._enabled || !feature._refreshId && !feature._gridBuildId), 12000, 50);
            log(`app-drawer: fixture deletion absorbed=${removed} after ${Math.round((GLib.get_monotonic_time() - started) / 1000)} ms`);
        }
        restore(a11y, 'stickykeys-enable', savedSticky);
        restore(settings, 'taskbar-always-show', savedAlwaysShow);
        restore(settings, 'drawer-web-suggestions-asked', savedAsked);
        restore(settings, 'drawer-layout', savedLayout);
        restore(settings, 'drawer-layout-custom', savedCustomLayout);
        restore(settings, 'drawer-show-recent', savedShowRecent);
        restore(settings, 'drawer-recent-apps', savedRecents);
        await featureReady(ext);
        await wait(250);
        pointer.run_dispose();
        await restoreScale?.();
    }
    const errors = shellErrorsMatching(errorOffset, /JS ERROR|CRITICAL|Can't update stage views/);
    check('app-drawer: no new Shell errors or allocation warnings', errors.length === 0, errors);
}

async function styleWarmup(ext, check) {
    const isolated = GLib.getenv('GSETTINGS_BACKEND') === 'keyfile';
    check('styleWarmup: isolated settings backend', isolated);
    if (!isolated)
        return;
    const features = ext.stateObj._features;
    const original = features.get('app-drawer');
    const reopen = original?.isOpen && {monitor: original._monitorIndex, query: original._entry.get_text() || null,
        keepOverview: original._overOverview};
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    let drawer, restoreScale;
    try {
        if (requested !== 1) {
            restoreScale = await probeScale(check, requested);
            check('styleWarmup: requested scale available', !!restoreScale && Math.abs(restoreScale.scale - requested) < 0.01);
        }
        await featureReady(ext, 'app-drawer');
        drawer = features.get('app-drawer');
        drawer.close(false);
        Main.overview.hide();
        const ready = await poll(() => !Main.overview.visible && !Main.overview.visibleTarget &&
            !Main.overview.animationInProgress && Main.modalCount === 0 && !drawer._actor.mapped &&
            !drawer._refreshId && !drawer._refreshPending && !drawer._gridBuildId &&
            drawer._gridButtons.length > 0 && drawer._gridButtons.length === drawer._gridEntries.length, 5000, 20);
        check('styleWarmup: closed drawer has a complete grid', ready);
        if (!ready)
            return;
        await motionPreferenceSettled(ext);

        const dirty = () => {
            const name = 'andromeda-probe-style-warmup';
            drawer._content.add_style_class_name(name);
            drawer._content.remove_style_class_name(name);
        };
        const countOpenStyles = async label => {
            const signals = {};
            const widgets = new Set();
            const restyled = new Set();
            let total = 0;
            const watch = actor => {
                if (actor instanceof St.Widget) {
                    actor.connectObject('style-changed', () => restyled.add(actor),
                        'destroy', () => widgets.delete(actor), signals);
                    widgets.add(actor);
                    total++;
                }
                for (const child of actor.get_children())
                    watch(child);
            };
            try {
                watch(drawer._actor);
                drawer.open();
                await paintFrame();
                await paintFrame();
                check(`styleWarmup: ${label} drawer mapped`, drawer.isOpen && drawer._actor.mapped);
                const count = restyled.size;
                // Let post-map idles (icon plate shape colors) finish, as a real open would.
                await wait(300);
                return {count, total};
            } finally {
                for (const widget of widgets)
                    widget.disconnectObject(signals);
                drawer.close(false);
            }
        };

        dirty();
        const {count: cold, total: widgets} = await countOpenStyles('cold');
        log(`styleWarmup: cold=${cold} widgets=${widgets}`);
        check('styleWarmup: cold open restyles at least a quarter of the tree', cold >= widgets / 4);
        dirty();
        drawer._styleWarmup.queue();
        // Shell style callbacks are coalesced into an idle: a late class change re-queues after a short gap.
        let settled = false;
        for (let attempt = 0; attempt < 3 && !settled; attempt++) {
            if (!await poll(() => !drawer._styleWarmup.pending, 8000, 100))
                break;
            await wait(300);
            settled = !drawer._styleWarmup.pending;
        }
        check('styleWarmup: queue finishes without input', settled);
        const {count: warm} = await countOpenStyles('warm');
        log(`styleWarmup: cold=${cold} warm=${warm} widgets=${widgets}`);
        check('styleWarmup: warm open restyles under a tenth of the cold widgets', warm < cold / 10);
    } finally {
        try {
            await restoreScale?.();
        } finally {
            await featureReady(ext);
            if (reopen)
                original.open(null, reopen.monitor, {query: reopen.query, keepOverview: reopen.keepOverview});
        }
    }
}

async function drawerWheelScroll(ext, check) {
    check('drawer wheel: isolated settings backend', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = await probeScale(check, requested);
    const fixtures = [];
    let drawer, pointer, touch;
    let scrollId = 0;
    try {
        check('drawer wheel: requested scale available', !!restoreScale && Math.abs(restoreScale.scale - requested) < 0.01);
        Main.overview.hide();
        await featureReady(ext, 'app-drawer');
        drawer = ext.stateObj._features.get('app-drawer');

        const directory = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/applications`);
        GLib.mkdir_with_parents(directory.get_path(), 0o755);
        const prefix = `andromeda-drawer-wheel-${GLib.uuid_string_random()}`;
        for (let i = 0; i < 120; i++) {
            const file = directory.get_child(`${prefix}-${i}.desktop`);
            GLib.file_set_contents(file.get_path(), `[Desktop Entry]\nType=Application\nName=Drawer wheel fixture ${i}\n` +
                'Exec=true\nIcon=utilities-terminal\n');
            fixtures.push(file);
        }
        const fixturesReady = await poll(() => !drawer._refreshId && !drawer._gridBuildId &&
            fixtures.every(file => drawer._appButtons.has(file.get_basename())), 20000, 50);
        check('drawer wheel: app fixtures loaded', fixturesReady);
        if (!fixturesReady)
            return;

        await motionPreferenceSettled(ext);
        const animation = St.Settings.get();
        check('drawer wheel: animations enabled', animation.enable_animations &&
            animation.reducedMotion !== St.ReducedMotion.REDUCE);
        drawer.open();
        check('drawer wheel: drawer open', await poll(() => drawer.isOpen && !drawer.isAnimating, 5000));
        await paintFrame();

        const adjustment = drawer._scroll.vadjustment;
        const distance = Math.pow(adjustment.page_size, 2 / 3);
        const travel = adjustment.upper - adjustment.page_size - adjustment.value;
        check('drawer wheel: room for three notches', distance > 0 && travel >= 3 * distance, {distance, travel});
        const {x, y, width, height} = allocatedBounds(drawer._scroll);
        const seat = global.stage.context.get_backend().get_default_seat();
        pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        const gridX = Math.round(x + width / 2);
        const gridY = Math.round(y + height / 2);
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), gridX, gridY);
        check('drawer wheel: pointer over the grid', await poll(() => {
            const [pointerX, pointerY] = global.get_pointer();
            if (Math.abs(pointerX - gridX) > 1 || Math.abs(pointerY - gridY) > 1)
                return false;
            const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, pointerX, pointerY);
            return picked === drawer._scroll || !!picked && drawer._browse.contains(picked);
        }));
        await paintFrame();

        const notch = () => pointer.notify_discrete_scroll(GLib.get_monotonic_time(),
            Clutter.ScrollDirection.DOWN, Clutter.ScrollSource.WHEEL);
        for (const count of [1, 2]) {
            const start = adjustment.value;
            const target = start + count * distance;
            let early = null;
            const paintId = global.stage.connect('after-paint', () => {
                const value = adjustment.value;
                if (early !== null || value <= start || value >= start + distance || !adjustment.get_transition('value'))
                    return;
                early = value;
                if (count === 2)
                    notch();
            });
            let settled;
            try {
                notch();
                settled = await poll(() => adjustment.value !== start && !adjustment.get_transition('value'), 3000);
            } finally {
                global.stage.disconnect(paintId);
            }
            const detail = {start, early, target, end: adjustment.value};
            check(`drawer wheel: ${count === 1 ? 'one notch has an intermediate frame' : 'second notch sent mid-ease'}`,
                early !== null, detail);
            check(`drawer wheel: ${count === 1 ? 'one notch travels the stock distance' : 'two notches add to the target'}`,
                settled && Math.abs(adjustment.value - target) <= 1, detail);
        }

        const {flingParameters} = await import(`file://${ext.path}/lib/smoothScroll.js`);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const natural = new Gio.Settings({schema_id: 'org.gnome.desktop.peripherals.touchpad'}).get_boolean('natural-scroll');
        // Mutter divides the virtual delta by 10. Measure the delivered movement and its sign.
        let scrollTime = null;
        // The stage captures before the scroller, whose helper stops the scrolls it handles.
        scrollId = global.stage.connect('captured-event', (_actor, event) => {
            if (event.type() === Clutter.EventType.SCROLL && event.get_scroll_source() === Clutter.ScrollSource.FINGER &&
                event.get_scroll_direction() === Clutter.ScrollDirection.SMOOTH)
                scrollTime = event.get_time();
            return Clutter.EVENT_PROPAGATE;
        });
        const fingerScroll = (dy, finish = false) => {
            scrollTime = null;
            pointer.notify_scroll_continuous(GLib.get_monotonic_time(), 0, natural ? dy : -dy, Clutter.ScrollSource.FINGER,
                finish ? Clutter.ScrollFinishFlags.VERTICAL : Clutter.ScrollFinishFlags.NONE);
        };
        const moveFinger = async (dy, interval = 16) => {
            const start = adjustment.value;
            fingerScroll(dy);
            await wait(interval);
            await poll(() => scrollTime !== null, 150);
            const value = adjustment.value;
            return {time: scrollTime, value, move: value - start};
        };
        const liftFinger = async () => {
            fingerScroll(0, true);
            await poll(() => scrollTime !== null, 150);
            return scrollTime;
        };
        const centerScroll = async () => {
            drawer._wheelScroll.stop();
            adjustment.value = Math.round((adjustment.lower + adjustment.upper - adjustment.page_size) / 2);
            await paintFrame();
        };
        const fastSwipe = async () => {
            await centerScroll();
            const samples = [];
            for (let i = 0; i < 6; i++)
                samples.push(await moveFinger(20));
            const start = adjustment.value;
            const finish = await liftFinger();
            const first = samples.find(({time}) => time !== null && finish !== null && finish - time <= 100);
            const last = samples.at(-1);
            const velocity = first && last.time > first.time
                ? (last.value - first.value) * 1000 / ((last.time - first.time) * scale) : 0;
            return {samples, start, velocity};
        };

        const swipe = await fastSwipe();
        check('drawer touchpad: each event tracks finger travel',
            swipe.samples.every(({time, move}) => time !== null && Math.abs(Math.abs(move) - 20 * scale) <= 1),
            {scale, natural, samples: swipe.samples});
        const fling = flingParameters(swipe.velocity);
        const expected = swipe.start + (fling ? fling.distance * scale : 0);
        check('drawer touchpad: fast swipe has room for an unbounded fling',
            fling && expected > adjustment.lower && expected < adjustment.upper - adjustment.page_size,
            {velocity: swipe.velocity, fling, expected, lower: adjustment.lower, upper: adjustment.upper - adjustment.page_size});
        if (fling) {
            await wait(100);
            const early = adjustment.value;
            await wait(200);
            const at300 = adjustment.value;
            await wait(100);
            const at400 = adjustment.value;
            const direction = Math.sign(swipe.velocity);
            const earlyTravel = direction * (early - swipe.start);
            const lateTravel = direction * (at400 - at300);
            check('drawer touchpad: fling keeps moving past 300 ms and decelerates',
                lateTravel > 0 && lateTravel < earlyTravel, {earlyTravel, lateTravel, velocity: swipe.velocity});
            await wait(Math.max(0, Math.ceil(fling.duration) - 400) + 100);
            const end = adjustment.value;
            await wait(100);
            check('drawer touchpad: fling stops at the expected spline distance',
                adjustment.value === end && Math.abs(end - expected) <= Math.abs(fling.distance * scale) * 0.1,
                {start: swipe.start, end, expected, velocity: swipe.velocity});
        }

        await centerScroll();
        await moveFinger(5);
        const slow = await moveFinger(5, 60);
        const slowFinish = await liftFinger();
        await wait(250);
        check('drawer touchpad: a 60 ms pause before lift leaves the grid still',
            slowFinish !== null && Math.abs(Math.abs(slow.move) - 5 * scale) <= 1 && adjustment.value === slow.value,
            {beforeLift: slow.value, afterLift: adjustment.value});

        const interrupted = await fastSwipe();
        check('drawer touchpad: second fling starts', await poll(() => adjustment.value !== interrupted.start, 200));
        const interruption = await moveFinger(5);
        const interruptFinish = await liftFinger();
        await wait(300);
        check('drawer touchpad: new scroll stops the fling', interruption.time !== null && interruptFinish !== null &&
            adjustment.value === interruption.value, {interruption, end: adjustment.value});

        touch = seat.create_virtual_device(Clutter.InputDeviceType.TOUCHSCREEN_DEVICE);
        const now = () => GLib.get_monotonic_time();
        const iconPoint = () => {
            const view = allocatedBounds(drawer._scroll);
            const middle = view.y + view.height / 2;
            const centers = drawer._gridButtons.map(button => {
                const box = allocatedBounds(button);
                return [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)];
            });
            return centers.reduce((best, point) => Math.abs(point[1] - middle) < Math.abs(best[1] - middle) ? point : best);
        };
        // Finger up the screen by 30 logical px per event, starting on an app icon.
        const flick = async ({pause = 0, events = 6} = {}) => {
            const [px, py] = iconPoint();
            const before = adjustment.value;
            touch.notify_touch_down(now(), 0, px, py);
            for (let i = 1; i <= events; i++) {
                await wait(16);
                touch.notify_touch_motion(now(), 0, px, py - i * 30 * scale);
            }
            await wait(pause || 8);
            const lifted = adjustment.value;
            touch.notify_touch_up(now(), 0);
            return {before, lifted, finger: events * 30 * scale};
        };
        let launches = 0;
        const clicks = drawer._gridButtons.map(button => [button, button.connect('clicked', () => launches++)]);
        try {
            await centerScroll();
            const thrown = await flick();
            await wait(300);
            const coasted = adjustment.value;
            await wait(1500);
            const rest = adjustment.value;
            await wait(100);
            check('drawer touch: the list follows the finger, then coasts and comes to rest',
                thrown.lifted > thrown.before && thrown.lifted - thrown.before <= thrown.finger + 1 &&
                coasted > thrown.lifted + 100 * scale && rest > coasted && adjustment.value === rest,
                {...thrown, coasted, rest});

            await centerScroll();
            const short = await flick({events: 3});
            await wait(300);
            check('drawer touch: a three-event flick coasts', adjustment.value > short.lifted + 100 * scale,
                {...short, end: adjustment.value});

            await centerScroll();
            const held = await flick({pause: 120});
            await wait(300);
            check('drawer touch: a pause before lift leaves the grid still', adjustment.value === held.lifted,
                {...held, end: adjustment.value});

            await centerScroll();
            await flick();
            await wait(100);
            const moving = adjustment.value;
            touch.notify_touch_down(now(), 0, ...iconPoint());
            await wait(60);
            const caught = adjustment.value;
            touch.notify_touch_up(now(), 0);
            await wait(300);
            check('drawer touch: a tap stops the coasting list and opens nothing', caught >= moving &&
                adjustment.value === caught && launches === 0 && drawer.isOpen, {moving, caught, end: adjustment.value, launches});

            await centerScroll();
            await flick();
            await wait(100);
            const again = await flick();
            await wait(300);
            check('drawer touch: a second flick takes over from the first', launches === 0 &&
                again.lifted > again.before && adjustment.value > again.lifted + 100 * scale,
                {...again, end: adjustment.value, launches});

            await centerScroll();
            const [restX, restY] = iconPoint();
            touch.notify_touch_down(now(), 0, restX, restY);
            await wait(150);
            // One update below St's pan threshold and one above it.
            for (const offset of [4, 64]) {
                touch.notify_touch_motion(now(), 0, restX, restY - offset * scale);
                await wait(12);
            }
            const restLifted = adjustment.value;
            touch.notify_touch_up(now(), 0);
            await wait(300);
            check('drawer touch: a finger that rests first still flicks the list', launches === 0 &&
                adjustment.value > restLifted + 100 * scale, {restLifted, end: adjustment.value, launches});

            await centerScroll();
            await flick();
            await wait(100);
            const stopBox = allocatedBounds(drawer._scroll);
            touch.notify_touch_down(now(), 0, Math.round(stopBox.x + 8 * scale), Math.round(stopBox.y + stopBox.height / 2));
            await wait(1000);
            const menuOpened = !!drawer._grid._menu?.isOpen;
            touch.notify_touch_up(now(), 0);
            check('drawer touch: holding the touch that stops the list opens no menu', !menuOpened && drawer.isOpen);
            await wait(100);

            await centerScroll();
            touch.notify_touch_down(now(), 0, ...iconPoint());
            await wait(60);
            touch.notify_touch_up(now(), 0);
            check('drawer touch: a tap on a resting list still opens the app', await poll(() => launches === 1, 1000), {launches});
        } finally {
            for (const [button, id] of clicks)
                button.disconnect(id);
        }
    } finally {
        if (scrollId)
            global.stage.disconnect(scrollId);
        drawer?.close(false);
        pointer?.run_dispose();
        touch?.run_dispose();
        for (const file of fixtures)
            file.delete(null);
        if (fixtures.length)
            await poll(() => !drawer._refreshId && !drawer._gridBuildId &&
                fixtures.every(file => !drawer._appButtons.has(file.get_basename())), 12000, 50);
        await featureReady(ext);
        await restoreScale?.();
    }
}

async function drawerSortByName(ext, check) {
    const isolated = GLib.getenv('GSETTINGS_BACKEND') === 'keyfile';
    check('drawer sort: isolated settings backend', isolated);
    if (!isolated)
        return;
    const settings = ext.stateObj._settings;
    let restoreFeatures;
    const saved = new Map(['drawer-layout', 'drawer-layout-custom',
        'drawer-show-recent', 'drawer-recent-apps']
        .map(key => [key, settings.get_user_value(key)]));
    const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = await probeScale(check, requestedScale);
    const fixtures = [];
    const appSystem = Shell.AppSystem.get_default();
    let drawer, pointer, keyboard;
    const until = async (name, predicate, timeout = 5000) => {
        const passed = await poll(predicate, timeout);
        check(`drawer sort: ${name}`, passed);
        if (!passed)
            throw new Error(name);
    };
    try {
        check('drawer sort: requested scale available', !!restoreScale && Math.abs(restoreScale.scale - requestedScale) < 0.01);
        Main.overview.hide();
        drawer = await featureReady(ext, 'app-drawer');
        const directory = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/applications`);
        GLib.mkdir_with_parents(directory.get_path(), 0o755);
        const prefix = `andromeda-drawer-sort-${GLib.uuid_string_random()}`;
        for (let i = 1; i <= 3; i++) {
            const file = directory.get_child(`${prefix}-${i}.desktop`);
            GLib.file_set_contents(file.get_path(), `[Desktop Entry]\nType=Application\nName=Drawer sort fixture ${i}\n` +
                'Exec=true\nIcon=utilities-terminal\n');
            fixtures.push(file);
        }
        const ids = fixtures.map(file => file.get_basename());
        const ready = () => !drawer._refreshId && !drawer._gridBuildId;
        await until('fixture apps loaded', () => ready() && ids.every(id => drawer._appButtons.has(id)), 20000);
        const sorted = drawer._apps.map(app => app.get_id());
        const shuffled = [ids[2], ids[0], ids[1], ...sorted.filter(id => !ids.includes(id))];
        const serialize = order => JSON.stringify(order.map(app => ({app})));
        const gridMatches = order => ready() && drawer._gridButtons.length === order.length &&
            drawer._gridButtons.every((button, i) => {
                const cell = drawer._grid.layout_manager.get_child_meta(drawer._grid, button);
                return button.app.get_id() === order[i] && cell.left_attach === i % drawer._columns &&
                    cell.top_attach === Math.floor(i / drawer._columns);
            });
        settings.set_string('drawer-layout', serialize(sorted));
        settings.reset('drawer-layout-custom');
        await until('grid starts in alphabetical order', () => gridMatches(sorted));
        drawer.open();
        await until('drawer is open', () => drawer.isOpen && !drawer.isAnimating);
        await paintFrame();

        const seat = global.stage.context.get_backend().get_default_seat();
        pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        keyboard = bouncerKeyboardDevice();
        const now = () => GLib.get_monotonic_time();
        const clickAt = async (x, y, button) => {
            pointer.notify_absolute_motion(now(), Math.round(x), Math.round(y));
            await paintFrame();
            pointer.notify_button(now(), button, Clutter.ButtonState.PRESSED);
            pointer.notify_button(now(), button, Clutter.ButtonState.RELEASED);
        };
        const click = async actor => {
            const {x, y, width, height} = allocatedBounds(actor);
            await clickAt(x + width / 2, y + height / 2, Clutter.BUTTON_PRIMARY);
        };
        const {x, y} = allocatedBounds(drawer._body);
        const inset = 8 * drawer._themeContext.scale_factor;
        const menuReady = () => drawer._grid._menu?.isOpen && !drawer._grid._menu._boxPointer._muteInput.enabled;
        const openMenu = async () => {
            await clickAt(x + inset, y + inset, Clutter.BUTTON_SECONDARY);
            await until('secondary press on empty space opens the menu', menuReady);
            await paintFrame();
            return drawer._grid._menu;
        };
        drawer._entry.set_text('Drawer sort fixture');
        await until('search results shown', () => drawer._terms.length && drawer._results.opacity === 255 &&
            drawer._resultButtons.length > 0);
        await paintFrame();
        await clickAt(x + inset, y + inset, Clutter.BUTTON_SECONDARY);
        await paintFrame();
        check('drawer sort: secondary press on empty space during search leaves the menu closed',
            drawer.isOpen && !drawer._grid._menu?.isOpen);
        drawer._entry.set_text('');
        // The grid reaches full opacity a frame or two before the search timeline completes.
        await until('grid visible after clearing search', () => drawer._grid.visible && drawer._grid.opacity === 255 &&
            !drawer.isAnimating);

        const menu = await openMenu();
        const stacking = Main.uiGroup.get_children();
        check('drawer sort: the empty-space menu is stacked above the drawer',
            stacking.indexOf(menu.actor) > stacking.indexOf(drawer._actor));
        const items = menu._getMenuItems();
        const row = label => items.find(item => item.label?.text === label);
        const custom = row('Your own order');
        const hint = menu.sortItems.find(({item}) => item === custom)?.hint;
        const sort = row('Name, A to Z');
        const recent = row('Show recent apps');
        const separator = items.find(item => item instanceof PopupMenu.PopupSeparatorMenuItem);
        const checked = (row, current) => row.get_last_child().opacity === (current ? 255 : 0) &&
            row.get_accessible().ref_state_set().contains_state(Atk.StateType.CHECKED) === current;
        check('drawer sort: the two order rows precede the separator and recent apps',
            separator?.visible && items.length === 4 && [custom, sort, separator, recent].every((item, i) => item === items[i]));
        const labelX = allocatedBounds(sort.label).x;
        check('drawer sort: leading icons are 20 px and label positions line up',
            [custom, sort, recent].every(row => row._andromedaIcon.icon_size === 20 &&
                Math.abs(allocatedBounds(row.label).x - labelX) <= 1));
        check('drawer sort: alphabetical order is checked and custom order is insensitive with nothing stored',
            checked(sort, true) && checked(custom, false) && sort.sensitive && !custom.sensitive);
        check('drawer sort: the disabled custom order shows and announces the drag hint',
            hint?.mapped && hint.text === 'Drag apps to arrange them' && custom.label_actor === custom.label &&
            custom.accessible_name === 'Your own order, Drag apps to arrange them');
        const alpha = custom.label.get_theme_node().get_foreground_color().alpha / 255;
        check('drawer sort: the disabled custom order title uses 38% alpha', Math.abs(alpha - 0.38) <= 0.01, {alpha});
        for (const savedLayout of ['[]', '{']) {
            settings.set_string('drawer-layout-custom', savedLayout);
            check(`drawer sort: custom order is insensitive with ${savedLayout === '[]' ? 'an empty array' : 'invalid JSON'}`,
                !custom.sensitive);
        }
        settings.set_string('drawer-layout-custom', serialize(shuffled));
        check('drawer sort: saving a custom order enables the row and hides the hint immediately',
            custom.sensitive && hint && !hint.visible && custom.accessible_name === 'Your own order');
        settings.reset('drawer-layout-custom');
        await click(sort);
        await until('selecting the current alphabetical order just closes the menu', () =>
            !menu.actor.visible && !drawer._sortSnackbar && gridMatches(sorted));

        settings.set_string('drawer-layout', serialize(shuffled));
        await until('grid follows the shuffled layout and seeds the custom order', () => gridMatches(shuffled) &&
            settings.get_string('drawer-layout-custom') === serialize(shuffled));
        await openMenu();
        check('drawer sort: custom order is checked in the shuffled layout',
            checked(custom, true) && checked(sort, false) && custom.sensitive && sort.sensitive);
        await click(custom);
        await until('selecting the current custom order just closes the menu', () =>
            !menu.actor.visible && !drawer._sortSnackbar && gridMatches(shuffled));
        await openMenu();
        await click(sort);
        await until('sorting updates the grid and preserves the previous order', () => gridMatches(sorted) &&
            settings.get_string('drawer-layout') === serialize(sorted) &&
            settings.get_string('drawer-layout-custom') === serialize(shuffled));
        await until('the Undo snackbar is shown', () => drawer._sortSnackbar?.opacity === 255);
        const snackbar = drawer._sortSnackbar;
        check('drawer sort: the snackbar stays open and has an accessible Close button',
            !snackbar._timer && snackbar._closeButton.accessible_name === 'Close');
        await paintFrame();
        await click(snackbar._button);
        await until('Undo restores the shuffled grid and setting', () => gridMatches(shuffled) &&
            settings.get_string('drawer-layout') === serialize(shuffled) && !drawer._sortSnackbar);

        await openMenu();
        await click(sort);
        await until('sorting again leaves Undo available', () => gridMatches(sorted) && drawer._sortUndo && !menu.isOpen);
        const search = allocatedBounds(drawer._entry);
        pointer.notify_absolute_motion(now(), Math.round(search.x + search.width / 2), Math.round(search.y + search.height / 2));
        await paintFrame();
        for (const direction of [St.DirectionType.TAB_FORWARD, St.DirectionType.DOWN]) {
            drawer._gridFocus.grab_key_focus();
            check('drawer sort: St navigation from App grid reaches an app',
                drawer._content.navigate_focus(drawer._gridFocus, direction, false) &&
                [...drawer._recentButtons, ...drawer._gridButtons].includes(global.stage.key_focus), {direction});
        }
        drawer._gridFocus.grab_key_focus();
        keyboard.notify_keyval(now(), Clutter.KEY_Menu, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), Clutter.KEY_Menu, Clutter.KeyState.RELEASED);
        await until('Menu key on the grid background opens the menu', menuReady);
        const anchor = drawer._gridMenuAnchor.allocation;
        const grid = allocatedBounds(drawer._grid);
        const viewport = allocatedBounds(drawer._scroll);
        check('drawer sort: the keyboard menu opens at the visible grid origin',
            Math.abs(anchor.x1 - Math.max(grid.x, viewport.x)) <= 1 &&
            Math.abs(anchor.y1 - Math.max(grid.y, viewport.y)) <= 1 && menu.anchorMonitorIndex === drawer._monitorIndex);
        check('drawer sort: Name, A to Z is checked after sorting and Your own order is available',
            checked(sort, true) && checked(custom, false) && custom.sensitive && sort.sensitive);
        const showRecent = settings.get_boolean('drawer-show-recent');
        check('drawer sort: Show recent apps reflects the setting', recent.label.text === 'Show recent apps' && recent.state === showRecent);
        await click(recent);
        await until('the recent apps switch writes its setting and keeps the menu open', () =>
            menu.isOpen && settings.get_boolean('drawer-show-recent') === !showRecent && recent.state === !showRecent);
        settings.set_boolean('drawer-show-recent', showRecent);
        await until('external setting changes update the switch', () => menu.isOpen && recent.state === showRecent);
        await click(custom);
        await until('Your own order restores the shuffled layout and clears the snackbar', () =>
            !menu.actor.visible && !drawer._sortSnackbar && gridMatches(shuffled) &&
            settings.get_string('drawer-layout') === serialize(shuffled));
        await openMenu();
        check('drawer sort: the restored order has the custom check', checked(custom, true) && checked(sort, false));
        await click(sort);
        await until('sorting again opens a new snackbar', () => gridMatches(sorted) && drawer._sortSnackbar?.opacity === 255);
        await openMenu();

        const offset = shellLogOffset();
        let menuDestroyed = false, snackbarDestroyed = false;
        menu.actor.connect('destroy', () => { menuDestroyed = true; });
        drawer._sortSnackbar.connect('destroy', () => { snackbarDestroyed = true; });
        restoreFeatures = disableFeatures(ext, ['app-drawer']);
        await until('disabling destroys the open menu and snackbar and releases the grab', () =>
            !ext.stateObj._features.has('app-drawer') && menuDestroyed && snackbarDestroyed && !drawer._grab && !drawer._sortUndo);
        await paintFrame();
        const errors = shellErrorsSince(offset, /JS ERROR|CRITICAL/);
        check('drawer sort: disable logs no JS ERROR or CRITICAL', !errors.length, errors);
    } finally {
        await restoreFeatures?.().catch(error => check('features come back after the step', false, [String(error)]));
        if (drawer?.isOpen)
            drawer.close(false);
        pointer?.run_dispose();
        for (const file of fixtures)
            file.delete(null);
        if (fixtures.length)
            await poll(() => fixtures.every(file => !appSystem.lookup_app(file.get_basename())), 12000, 50);
        for (const [key, value] of saved)
            value ? settings.set_value(key, value) : settings.reset(key);
        await featureReady(ext);
        await restoreScale?.();
    }
}

async function drawerBlocksAppGrid(ext, check) {
    const isolated = GLib.getenv('GSETTINGS_BACKEND') === 'keyfile';
    check('drawer blocks app grid: isolated settings backend', isolated);
    if (!isolated)
        return;
    const controls = Main.overview._overview.controls;
    const adjustment = controls._stateAdjustment;
    const groups = Main.ctrlAltTabManager._items;
    const gridGroup = () => groups.findIndex(item => item.root === controls.appDisplay);
    const keyboard = bouncerKeyboardDevice();
    const press = (...symbols) => {
        for (const symbol of symbols)
            keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.PRESSED);
        for (const symbol of symbols.reverse())
            keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.RELEASED);
    };
    const superA = () => press(Clutter.KEY_Super_L, Clutter.KEY_a);
    const superAltUp = () => press(Clutter.KEY_Super_L, Clutter.KEY_Alt_L, Clutter.KEY_Up);
    const until = async (name, predicate) => {
        const passed = await poll(predicate, 5000, 10);
        check(`drawer blocks app grid: ${name}`, passed, {state: adjustment.value});
        if (!passed)
            throw new Error(name);
    };
    const settled = state => adjustment.value === state && !Main.overview.animationInProgress &&
        !adjustment.get_transition('value');
    let highest = 0;
    const valueId = adjustment.connect('notify::value', () => {
        highest = Math.max(highest, adjustment.value);
    });
    try {
        Main.overview.hide();
        const drawer = await featureReady(ext, 'app-drawer');
        drawer.close(false);
        await until('starts on the desktop', () => settled(0) && !Main.overview.visible);
        highest = 0;
        superA();
        await wait(500);
        check('drawer blocks app grid: Super+A on the desktop does nothing',
            highest === 0 && !Main.overview.visible && !drawer.isOpen, {highest});
        drawer.open();
        await until('drawer opens', () => drawer.isOpen && !drawer.isAnimating);
        superA();
        await wait(500);
        check('drawer blocks app grid: Super+A leaves the open drawer alone',
            highest === 0 && !Main.overview.visible && drawer.isOpen, {highest});
        drawer.close(false);
        superAltUp();
        superAltUp();
        await until('Super+Alt+Up opens the window picker', () => Main.overview.visible && settled(1));
        superAltUp();
        await wait(500);
        superA();
        await wait(500);
        check('drawer blocks app grid: no shortcut goes past the window picker',
            highest === 1 && settled(1) && !controls.dash.showAppsButton.checked, {highest});
        check('drawer blocks app grid: Ctrl+Alt+Tab has no Apps entry', gridGroup() === -1);
        Main.overview.hide();
        await until('overview closes', () => settled(0) && !Main.overview.visible);
    } finally {
        adjustment.disconnect(valueId);
        Main.overview.hide();
        await poll(() => !Main.overview.visible, 5000, 10);
    }
}

async function stockAppGrid(ext, check) {
    const isolated = GLib.getenv('GSETTINGS_BACKEND') === 'keyfile';
    check('stock app grid: isolated settings backend', isolated);
    if (!isolated)
        return;

    const {queueMappedDeferredWork} = await import(`file://${ext.path}/lib/desktopStartup.js`);
    const overview = Main.overview;
    const controls = overview._overview.controls;
    const grid = controls.appDisplay;
    const adjustment = controls._stateAdjustment;
    const shield = Main.screenShield;
    const settings = ext.stateObj._settings;
    const shell = global.settings;
    const appSystem = Shell.AppSystem.get_default();
    const folders = grid._folderSettings;
    const folderId = 'andromeda-probe-stock-grid';
    const folder = new Gio.Settings({schema_id: 'org.gnome.desktop.app-folders.folder',
        path: `${folders.path}folders/${folderId}/`});
    const layoutKeys = [...['name', 'translate', 'apps', 'categories', 'excluded-apps'].map(key => [folder, key]),
        [folders, 'folder-children'], [shell, 'app-picker-layout']];
    const saved = [[shell, 'favorite-apps'], ...layoutKeys, [shell, 'enabled-extensions'], [shell, 'disabled-extensions'],
        [settings, 'desks-enabled']]
        .map(([store, key]) => [store, key, store.get_user_value(key)]);
    const favorites = shell.get_strv('favorite-apps');
    const appIds = [...new Set(appSystem.get_installed().filter(info =>
        !favorites.includes(info.get_id()) && grid._parentalControlsManager.shouldShowApp(info))
        .map(info => info.get_id()))];
    check('stock app grid: six apps available for the layout fixture', appIds.length >= 6, {count: appIds.length});
    if (appIds.length < 6)
        return;

    const [first, second, third, folderApp, otherFolderApp, favorite] = appIds;
    const pages = [[second, first], [folderId, third]];
    const children = [folderApp, otherFolderApp];
    const layoutValue = new GLib.Variant('aa{sv}', pages.map(ids =>
        Object.fromEntries(ids.map((id, position) =>
            [id, new GLib.Variant('a{sv}', {position: GLib.Variant.new_int32(position)})]))));
    // Read when compared: Andromeda adds its own Settings and Tips entries after startup.
    const stockIds = () => [folderId, ...appSystem.get_installed().filter(info =>
        !favorites.includes(info.get_id()) && !children.includes(info.get_id()) &&
        grid._parentalControlsManager.shouldShowApp(info)).map(info => info.get_id())];
    const sameIds = (a, b) => a.length === b.length && new Set(a).symmetricDifference(new Set(b)).size === 0;
    const keyboard = bouncerKeyboardDevice();
    const press = (...symbols) => {
        for (const symbol of symbols)
            keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.PRESSED);
        for (const symbol of symbols.reverse())
            keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.RELEASED);
    };
    const superA = () => press(Clutter.KEY_Super_L, Clutter.KEY_a);
    const superAltUp = () => press(Clutter.KEY_Super_L, Clutter.KEY_Alt_L, Clutter.KEY_Up);
    const until = async (name, predicate) => {
        const passed = await poll(predicate, 6000, 10);
        check(`stock app grid: ${name}`, passed, {state: adjustment.value});
        if (!passed)
            throw new Error(name);
    };
    const settled = state => adjustment.value === state && !overview.animationInProgress &&
        !adjustment.get_transition('value');
    const desktop = async () => {
        overview.hide();
        await until('returns to desktop', () => settled(0) && !overview.visible);
    };
    const empty = name => {
        const items = grid.getAllItems().length;
        const folderCount = grid._folderIcons.length;
        check(`stock app grid: empty ${name}`, items === 0 && folderCount === 0 && grid.getAppInfos().length === 0,
            {items, folders: folderCount});
    };
    const dbus = async (method, args) => {
        // Exercise the exported handlers with an authorized invocation double.
        let replied = false;
        const invocation = {
            return_value: () => { replied = true; },
            return_gerror: error => { throw error; },
            return_error_literal: (_domain, _code, message) => { throw new Error(message); },
        };
        await Main.shellDBusService[method].call({_senderChecker: {checkInvocation: async () => {}}}, args, invocation);
        return replied;
    };
    let highest = 0;
    let loads = 0;
    const valueId = adjustment.connect('notify::value', () => {
        highest = Math.max(highest, adjustment.value);
    });
    const loadedId = grid.connect('view-loaded', () => loads++);
    let restoreScale;
    try {
        await featureReady(ext, 'stock-app-grid');
        empty('after startup');
        restoreScale = await probeScale(check);
        settings.set_boolean('desks-enabled', true);
        const drawer = await featureReady(ext, 'app-drawer');
        await featureReady(ext, 'desks');
        drawer.close(false);
        await desktop();

        folder.set_string('name', 'Probe Stock Folder');
        folder.set_boolean('translate', false);
        folder.set_strv('apps', children);
        folder.set_strv('categories', []);
        folder.set_strv('excluded-apps', []);
        folders.set_strv('folder-children', [folderId]);
        shell.set_value('app-picker-layout', layoutValue);
        const fixture = layoutKeys.map(([store, key]) => [store, key, store.get_value(key).get_data_as_bytes()]);
        const unchanged = name => check(`stock app grid: saved layout and folder unchanged ${name}`,
            fixture.every(([store, key, bytes]) => store.get_value(key).get_data_as_bytes().equal(bytes)));

        let before = loads;
        shell.set_strv('favorite-apps', [...favorites, favorite]);
        await until('favorites refresh the grid', () => loads > before);
        empty('after favorites change');
        shell.set_strv('favorite-apps', favorites);
        before = loads;
        appSystem.emit('installed-changed');
        // Run the work stock queued on the hidden actor at its next redraw slot.
        queueMappedDeferredWork(grid, grid._redisplayWorkId);
        await until('installed apps refresh the grid', () => loads > before);
        empty('after installed-changed');
        // Stock saves the page layout after drags, drops and folder changes.
        grid._savePages();
        unchanged('when stock saves the empty grid');

        for (const [name, open] of [
            ['show(APP_GRID)', () => overview.show(ControlsState.APP_GRID)],
            ['showApps()', () => overview.showApps()],
            ['selectApp()', () => overview.selectApp(first)],
            ['ShowApplications', () => dbus('ShowApplicationsAsync', [])],
            ['FocusApp', () => dbus('FocusAppAsync', [first])],
        ]) {
            highest = 0;
            const monitor = global.display.get_current_monitor();
            const reply = await open();
            await until(`${name} opens drawer on current monitor`, () => drawer.isOpen &&
                !drawer.isAnimating && drawer._monitorIndex === monitor);
            check(`stock app grid: ${name} leaves stock at or below the picker`, reply !== false && highest <= 1, {highest});
            drawer.close(false);
            await until('drawer closes', () => !drawer._actor.visible && Main.modalCount === 0);
        }

        const swipe = async name => {
            const desks = ext.stateObj._features.get('desks');
            const longSwipe = () => desksTouchpadSwipe(desks?._overview, 3, Array(18).fill([60, 16]), {paced: true});
            highest = 0;
            await longSwipe();
            await until(`long three-finger swipe stops at picker ${name}`, () => overview.visible && settled(1));
            await longSwipe();
            await until(`a second swipe stays at picker ${name}`, () => overview.visible && settled(1));
            check(`stock app grid: swipe never exceeds picker ${name}`, highest <= 1, {highest});
            await desktop();
        };
        await swipe('with desks');
        settings.set_boolean('desks-enabled', false);
        await until('desks disabled', () => !ext.stateObj._features.has('desks'));
        await swipe('without desks');
        settings.set_boolean('desks-enabled', true);
        await featureReady(ext, 'desks');

        const originalFeature = await featureReady(ext, 'stock-app-grid');
        shield.lock(true);
        await until('session locks', () => shield.locked && Main.sessionMode.currentMode === 'unlock-dialog');
        empty('while locked');
        overview.showApps();
        overview.selectApp(first);
        const lockedDrawer = ext.stateObj._features.get('app-drawer');
        check('stock app grid: locked calls leave overview hidden and drawer closed',
            settled(0) && !overview.visible && !lockedDrawer?.isOpen,
            {state: adjustment.value, animating: overview.animationInProgress, visible: overview.visible,
                drawer: Boolean(lockedDrawer), open: lockedDrawer?.isOpen ?? null});
        shield.deactivate(true);
        await until('session unlocks', () => !shield.locked && Main.sessionMode.currentMode === 'user' &&
            Main.actionMode === Shell.ActionMode.NORMAL && Main.modalCount === 0);
        await featureReady(ext, 'app-drawer');
        check('stock app grid: same feature across lock and unlock',
            await featureReady(ext, 'stock-app-grid') === originalFeature);
        empty('after unlock');
        await swipe('after unlock');
        unchanged('after refreshes and lock');

        let baseline;
        const logOffset = shellLogOffset();
        for (let round = 1; round <= 3; round++) {
            disableAndromeda();
            await waitForState(ext, 2);
            unchanged(`after disable ${round}`);
            superA();
            await until(`Super+A opens stock grid after disable ${round}`, () => overview.visible && settled(2));
            await until('stock work restores items and folder', () =>
                sameIds(grid.getAllItems().map(item => item.id), stockIds()) && grid._folderIcons.length === 1);
            const items = grid.getAllItems().map(item => item.id);
            const restored = grid._folderIcons[0];
            const snapshot = JSON.stringify([items, restored.getAppIds()]);
            baseline ??= snapshot;
            check(`stock app grid: order and folder restored after disable ${round}`,
                snapshot === baseline && grid._grid.nPages >= pages.length && pages.every((ids, page) =>
                    ids.every((id, position) => grid._grid.getItemsAtPage(page)[position]?.id === id)) &&
                restored.id === folderId && children.every(id => restored.getAppIds().includes(id)), {items});
            check(`stock app grid: one Apps group after disable ${round}`,
                Main.ctrlAltTabManager._items.filter(item => item.root === grid).length === 1);
            await desktop();
            if (round === 1) {
                superAltUp();
                await until('Super+Alt+Up first opens stock picker', () => settled(1));
                superAltUp();
                await until('Super+Alt+Up then opens stock grid', () => settled(2));
                await desktop();
            }
            if (!Main.extensionManager.enableExtension('andromeda@kent'))
                throw new Error('Could not reenable Andromeda');
            await waitForState(ext, 1);
            empty(`after enable ${round}`);
            unchanged(`after enable ${round}`);
        }
        await paintFrame();
        const errors = shellErrorsSince(logOffset, /JS ERROR|CRITICAL/);
        check('stock app grid: three disable and enable rounds without JS errors or criticals', errors.length === 0, errors);
    } finally {
        adjustment.disconnect(valueId);
        grid.disconnect(loadedId);
        if (shield.locked)
            shield.deactivate(false);
        overview.hide();
        try {
            await poll(() => !overview.visible, 5000, 10);
            if (ext.state !== ExtensionState.ACTIVE) {
                Main.extensionManager.enableExtension('andromeda@kent');
                await waitForState(ext, 1);
            }
        } finally {
            for (const [store, key, value] of saved) {
                if (value)
                    store.set_value(key, value);
                else
                    store.reset(key);
            }
            await restoreScale?.();
        }
    }
}

async function drawerAlwaysOn(ext, check) {
    const isolated = GLib.getenv('GSETTINGS_BACKEND') === 'keyfile';
    check('drawer always on: isolated settings backend', isolated);
    if (!isolated)
        return;

    const settings = ext.stateObj._settings;
    const keys = ['app-drawer-enabled', 'taskbar-enabled'];
    const saved = keys.map(key => [key, settings.get_user_value(key)]);
    const shellKeys = ['enabled-extensions', 'disabled-extensions']
        .map(key => [key, global.settings.get_user_value(key)]);
    const grid = Main.overview._overview.controls.appDisplay;
    const names = ['taskbar', 'app-drawer', 'quick-switch', 'stock-app-grid'];
    const readFeatures = () => names.map(name => ext.stateObj._features.get(name));
    const emptyGrid = () => grid.getAllItems().length === 0 &&
        grid._folderIcons.length === 0 && grid.getAppInfos().length === 0;

    let restoreFeatures = null;

    try {
        await featureReady(ext);
        const before = readFeatures();
        check('drawer always on: features and empty grid at startup', before.every(feature => !!feature) && emptyGrid());
        for (const [index, key] of keys.entries()) {
            settings.set_boolean(key, false);
            ext.stateObj._syncFeatures(true);
            await featureReady(ext);
            check(`drawer always on: legacy key ${index + 1} leaves all instances and grid intact`,
                !settings.get_boolean(key) && readFeatures().every((feature, i) => feature === before[i]) && emptyGrid());
        }
        Main.overview.hide();
        await poll(() => !Main.overview.visible, 5000, 10);
        disableAndromeda();
        await waitForState(ext, 2);
        check('drawer always on: disable releases the stock grid overrides',
            !Object.hasOwn(grid, '_loadApps') && !Object.hasOwn(grid, '_savePages'));
        if (!Main.extensionManager.enableExtension('andromeda@kent'))
            throw new Error('Could not reenable Andromeda');
        await waitForState(ext, 1);
        const after = readFeatures();
        check('drawer always on: features start with both legacy values false',
            keys.every(key => !ext.stateObj._settings.get_boolean(key)) &&
            after.every((feature, i) => feature && feature !== before[i]));
        check('drawer always on: stock grid is empty after restart', emptyGrid());

        // A drawer that can't start: the grid comes back and the Apps button reaches it.
        const state = ext.stateObj;
        const stock = state._features.get('stock-app-grid');
        const controls = Main.overview._overview.controls;
        const gridState = () => `visible ${Main.overview.visible}, state ${controls._stateAdjustment.value}, items ${
            grid.getAllItems().length}`;
        restoreFeatures = disableFeatures(ext, ['app-drawer']);
        stock._syncDrawer();
        const recovered = await poll(() => stock._undo === null, 5000, 10);
        check('drawer always on: a failed drawer gives the stock grid back', recovered, [gridState()]);
        const click = () => state._features.get('taskbar')._bars[Main.layoutManager.primaryIndex].launcher.emit('clicked', 1);
        click();
        const opened = await poll(() => Main.overview.visible && !Main.overview.animationInProgress &&
            controls._stateAdjustment.value === 2 && grid.getAllItems().length > 0, 5000, 10);
        // Stock refills a hidden grid when it maps, or after 20 s.
        check('drawer always on: the Apps button opens the recovered grid with its apps', opened, [gridState()]);
        click();
        const closed = await poll(() => !Main.overview.visible, 5000, 10);
        check('drawer always on: the Apps button closes the recovered grid', closed, [gridState()]);
        await restoreFeatures();
        restoreFeatures = null;
        stock._syncDrawer();
        const drawer = await featureReady(ext, 'app-drawer');
        click();
        const drawerOpened = await poll(() => drawer.isOpen, 5000, 10);
        check('drawer always on: a drawer that starts later takes the button and grid back',
            drawerOpened && !Main.overview.visible && emptyGrid(), [gridState()]);
        drawer.close(false);
    } finally {
        Main.overview.hide();
        await restoreFeatures?.().catch(error => check('features come back after the step', false, [String(error)]));
        for (const [store, values] of [[settings, saved], [global.settings, shellKeys]]) {
            for (const [key, value] of values) {
                if (value)
                    store.set_value(key, value);
                else
                    store.reset(key);
            }
        }
        await waitForState(ext, 1);
    }
}

async function drawerDeskSwitch(ext, check) {
    const isolated = GLib.getenv('GSETTINGS_BACKEND') === 'keyfile';
    check('drawer desk switch: isolated settings backend', isolated);
    if (!isolated)
        return;
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const animations = desktop.get_user_value('enable-animations');
    const dynamic = mutter.get_user_value('dynamic-workspaces');
    const count = wm.get_user_value('num-workspaces');
    const restoreScale = await probeScale(check);
    const manager = global.workspace_manager;
    const animation = Main.wm._workspaceAnimation;
    const tracker = animation._swipeTracker;
    const keyboard = bouncerKeyboardDevice();
    const quiet = () => !animation._switchData && !Main.wm._switchInProgress;
    let drawer;
    const until = async (name, predicate, timeout = 5000) => {
        const passed = await poll(predicate, timeout, 10);
        check(`drawer desk switch: ${name}`, passed);
        if (!passed)
            throw new Error(name);
    };
    const swipe = async (dx, steps, paced = true) => {
        const monitor = Main.layoutManager.primaryMonitor;
        let time = Math.floor(GLib.get_monotonic_time() / 1000);
        const send = (phase, delta = 0) => tracker._touchpadGesture._handleEvent(global.stage, {
            type: () => Clutter.EventType.TOUCHPAD_SWIPE,
            get_touchpad_gesture_finger_count: () => 3,
            get_gesture_phase: () => phase,
            get_gesture_motion_delta_unaccelerated: () => [delta, 0],
            get_time: () => time,
            get_coords: () => [monitor.x + monitor.width / 2, monitor.y + monitor.height / 2],
        });
        send(Clutter.TouchpadGesturePhase.BEGIN);
        for (let i = 0; i < steps; i++) {
            time += 16;
            send(Clutter.TouchpadGesturePhase.UPDATE, dx);
            if (paced)
                await wait(16);
        }
        time += 16;
        send(Clutter.TouchpadGesturePhase.END);
    };
    const run = async (name, act, moves, animated = true) => {
        manager.get_workspace_by_index(1).activate(global.get_current_time());
        await until(`${name}: starts on the middle desk`, () => manager.get_active_workspace_index() === 1 && quiet());
        drawer.open();
        await until(`${name}: drawer opens`, () => drawer.isOpen && !drawer.isAnimating);
        // Every painted frame of the sheet between the open and hidden states.
        const frames = [];
        const paintId = global.stage.connect('after-paint', () => {
            if (!drawer.isOpen && drawer._actor.visible)
                frames.push(drawer._openProgress);
        });
        try {
            await act();
            await until(`${name}: drawer closes`, () => !drawer.isOpen && !drawer._actor.visible);
        } finally {
            global.stage.disconnect(paintId);
        }
        const partial = frames.filter(progress => progress > 0.02 && progress < 0.98);
        check(`drawer desk switch: ${name}: sheet closes ${animated ? 'with its motion' : 'at once'}`, animated
            ? partial.length >= 3 && frames.every((progress, i) => i === 0 || progress <= frames[i - 1])
            : partial.length === 0, {frames});
        await until(`${name}: switch settles`, quiet);
        const active = manager.get_active_workspace_index();
        check(`drawer desk switch: ${name}: ${moves ? 'desk changes' : 'desk stays'}`, (active !== 1) === moves, {active});
        check(`drawer desk switch: ${name}: input is released`, Main.modalCount === 0 && !drawer._grab &&
            !drawer._windowsHiddenFromPick && !drawer._closingUnredirect && tracker.enabled, {modalCount: Main.modalCount});
    };
    const overview = async (name, paced) => {
        drawer.open();
        await until(`${name}: drawer opens`, () => drawer.isOpen && !drawer.isAnimating);
        const frames = [];
        const paintId = global.stage.connect('after-paint', () => {
            if (!drawer.isOpen && drawer._actor.visible)
                frames.push(drawer._openProgress);
        });
        try {
            await desksTouchpadSwipe(ext.stateObj._features.get('desks')?._overview, 3, Array(12).fill([30, 16]), {paced});
            await until(`${name}: drawer closes`, () => !drawer.isOpen && !drawer._actor.visible);
        } finally {
            global.stage.disconnect(paintId);
        }
        check(`drawer desk switch: ${name}: sheet closes with its motion`,
            frames.filter(progress => progress > 0.02 && progress < 0.98).length >= 3 &&
            frames.every((progress, i) => i === 0 || progress <= frames[i - 1]), {frames});
        await until(`${name}: overview opens`, () => Main.overview.visible && !Main.overview.animationInProgress);
        check(`drawer desk switch: ${name}: only the overview holds input`, Main.modalCount === 1 && !drawer._grab &&
            !drawer._windowsHiddenFromPick && !drawer._closingUnredirect, {modalCount: Main.modalCount});
        Main.overview.hide();
        await until(`${name}: overview closes`, () => !Main.overview.visible && Main.modalCount === 0);
    };
    try {
        Main.overview.hide();
        mutter.set_boolean('dynamic-workspaces', false);
        wm.set_int('num-workspaces', 3);
        drawer = await featureReady(ext, 'app-drawer');
        drawer.close(false);
        await until('three desks', () => manager.n_workspaces === 3 && !Main.overview.visible);
        await run('swipe', () => swipe(-60, 8), true);
        await run('canceled swipe', () => swipe(-4, 8), false);
        // Begins and ends before any idle runs.
        await run('flick', () => swipe(-60, 8, false), true);
        const shortcut = () => {
            for (const state of [Clutter.KeyState.PRESSED, Clutter.KeyState.RELEASED]) {
                for (const symbol of [Clutter.KEY_Super_L, Clutter.KEY_Page_Down])
                    keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, state);
            }
        };
        await run('shortcut', shortcut, true);
        await overview('overview swipe', true);
        await overview('overview flick', false);
        desktop.set_boolean('enable-animations', false);
        await until('animations off', () => !St.Settings.get().enable_animations);
        await run('shortcut without animations', shortcut, true, false);
    } finally {
        drawer?.close(false);
        Main.overview.hide();
        await poll(quiet, 3000, 10);
        manager.get_workspace_by_index(0).activate(global.get_current_time());
        await poll(quiet, 3000, 10);
        for (const [object, key, value] of [[mutter, 'dynamic-workspaces', dynamic], [wm, 'num-workspaces', count],
            [desktop, 'enable-animations', animations]]) {
            if (value)
                object.set_value(key, value);
            else
                object.reset(key);
        }
        await restoreScale?.();
    }
}

async function drawerRecentRow(ext, check) {
    const isolated = GLib.getenv('GSETTINGS_BACKEND') === 'keyfile';
    check('drawer recent: isolated settings backend', isolated);
    if (!isolated)
        return;
    const settings = ext.stateObj._settings;
    let restoreFeatures;
    const saved = new Map(['drawer-recent-apps', 'drawer-show-recent',
        'drawer-layout', 'drawer-layout-custom']
        .map(key => [key, settings.get_user_value(key)]));
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const animations = desktop.get_user_value('enable-animations');
    const restoreScale = await probeScale(check);
    const appSystem = Shell.AppSystem.get_default();
    const {STOPPED, STARTING, RUNNING} = Shell.AppState;
    const fixtures = [];
    let drawer, keyboard, pointer, changedId;
    const until = async (name, predicate, timeout = 5000) => {
        const passed = await poll(predicate, timeout);
        check(`drawer recent: ${name}`, passed);
        if (!passed)
            throw new Error(name);
    };
    // Shell.App's native state is read-only. Emit the real AppSystem signal with
    // installed Shell.App fixtures and supply their state to JS for that emission.
    const state = (app, next) => {
        app.get_state = () => next;
        try {
            appSystem.emit('app-state-changed', app);
        } finally {
            delete app.get_state;
        }
    };
    const launch = app => {
        state(app, RUNNING);
        state(app, STOPPED);
    };
    const equal = (actual, expected) => JSON.stringify(actual) === JSON.stringify(expected);
    const history = () => settings.get_strv('drawer-recent-apps');
    const rowIds = () => drawer._recentButtons.map(button => button.app.get_id());
    const openDrawer = async () => {
        drawer.open();
        await until('drawer opens and settles', () => drawer.isOpen && !drawer.isAnimating);
        await paintFrame();
    };
    try {
        const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
        check('drawer recent: requested scale available',
            !!restoreScale && Math.abs(restoreScale.scale - requestedScale) < 0.01);
        Main.overview.hide();
        settings.set_strv('drawer-recent-apps', []);
        settings.set_boolean('drawer-show-recent', true);
        drawer = await featureReady(ext, 'app-drawer');
        drawer.close(false);
        const directory = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/applications`);
        GLib.mkdir_with_parents(directory.get_path(), 0o755);
        const prefix = `andromeda-drawer-recent-${GLib.uuid_string_random()}`;
        for (let i = 0; i < 14; i++) {
            const file = directory.get_child(`${prefix}-${i}.desktop`);
            GLib.file_set_contents(file.get_path(), `[Desktop Entry]\nType=Application\nName=Drawer recent fixture ${i}\n` +
                'Exec=true\nIcon=utilities-terminal\n' + (i === 13 ? 'NoDisplay=true\n' : ''));
            fixtures.push(file);
        }
        const ids = fixtures.slice(0, -1).map(file => file.get_basename());
        const hiddenId = fixtures.at(-1).get_basename();
        await until('fixture apps loaded and filtered', () => !drawer._refreshId && !drawer._gridBuildId &&
            drawer._parentalControls.initialized && ids.every(id => drawer._appButtons.has(id)) &&
            !drawer._appButtons.has(hiddenId) && appSystem.lookup_app(hiddenId), 20000);
        const apps = ids.map(id => appSystem.lookup_app(id));
        let writes = 0;
        changedId = settings.connect('changed::drawer-recent-apps', () => writes++);
        state(apps[0], STARTING);
        launch(apps[1]);
        launch(apps[2]);
        state(apps[0], RUNNING);
        state(apps[0], STOPPED);
        launch(appSystem.lookup_app(hiddenId));
        launch(apps[2]);
        check('drawer recent: AppSystem events track three launches while closed and skip no-op writes',
            !drawer.isOpen && equal(history(), [ids[2], ids[1], ids[0]]) && writes === 3, {history: history(), writes});
        await openDrawer();
        check('drawer recent: hidden with three apps', !drawer._recentSection.mapped && !rowIds().length);
        const gridTop = allocatedBounds(drawer._grid).y;
        launch(apps[3]);
        await until('shown with four apps, newest first', () => drawer._recentSection.mapped &&
            equal(rowIds(), ids.slice(0, 4).reverse()));
        await paintFrame();

        const scale = drawer._themeContext.scale_factor;
        const row = allocatedBounds(drawer._recentRow);
        const line = allocatedBounds(drawer._recentDivider);
        const grid = allocatedBounds(drawer._grid);
        const gridCell = allocatedBounds(drawer._gridButtons[0]);
        const near = (actual, expected) => Math.abs(actual - expected) <= 1;
        const offset = row.height + 16 * scale;
        check('drawer recent: row, divider and grid offset at lane scale', row.height >= 108 * scale &&
            near(row.height, gridCell.height) && near(row.y, gridTop) && near(line.height, scale) &&
            near(line.y - row.bottom, 8 * scale) && near(grid.y - line.bottom, 7 * scale) &&
            near(grid.y - gridTop, offset), {scale, row, line, grid, gridTop});
        check('drawer recent: the partial row shares the grid columns and icon plates',
            drawer._recentButtons.every((button, index) => {
                const recent = allocatedBounds(button);
                const peer = allocatedBounds(drawer._gridButtons[index]);
                const counterpart = drawer._appButtons.get(button.app.get_id());
                return button.recent && !counterpart.recent && near(recent.x, peer.x) &&
                    near(recent.width, peer.width) && button._iconPlate.kind === counterpart._iconPlate.kind;
            }));

        const seat = global.stage.context.get_backend().get_default_seat();
        keyboard = bouncerKeyboardDevice();
        pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        const now = () => GLib.get_monotonic_time();
        const key = symbol => {
            keyboard.notify_keyval(now(), symbol, Clutter.KeyState.PRESSED);
            keyboard.notify_keyval(now(), symbol, Clutter.KeyState.RELEASED);
        };
        const focus = async (symbol, actor, name) => {
            key(symbol);
            await until(name, () => global.stage.key_focus === actor);
        };
        drawer._entry.grab_key_focus();
        await focus(Clutter.KEY_Down, drawer._recentButtons[0], 'Down from search enters the recent row');
        await focus(Clutter.KEY_Tab, drawer._recentButtons[1], 'Tab follows the recent row');
        await focus(Clutter.KEY_Down, drawer._gridButtons[1], 'Down enters the matching grid column');
        await focus(Clutter.KEY_Up, drawer._recentButtons[1], 'Up returns to the matching recent column');
        drawer._recentButtons.at(-1).grab_key_focus();
        await focus(Clutter.KEY_Tab, drawer._gridButtons[0], 'Tab from the last recent app enters the grid');

        drawer._entry.grab_key_focus();
        drawer._entry.set_text('Drawer recent fixture');
        await until('hidden during search', () => !drawer._recentSection.mapped && drawer._terms.length > 0);
        drawer._entry.set_text('');
        await until('shown again after clearing search', () => drawer._recentSection.mapped &&
            !drawer._searchTimeline && drawer._grid.opacity === 255);
        for (const app of apps.slice(4))
            launch(app);
        launch(apps[5]);
        const newest = [ids[5], ...ids.slice(1).reverse().filter(id => id !== ids[5])];
        check('drawer recent: history is newest first, deduped and capped at twelve',
            equal(history(), newest) && equal(rowIds(), newest.slice(0, drawer._columns)), history());
        drawer.close(false);
        await openDrawer();
        check('drawer recent: opening with history has no row transition',
            drawer._recentSection.mapped && !drawer._browse.get_transition('translation-y') &&
            drawer._browse.translation_y === 0);

        drawer._gridFocus.grab_key_focus();
        key(Clutter.KEY_Menu);
        await until('empty-space menu opens with the row shown', () => drawer._grid._menu?.isOpen &&
            !drawer._grid._menu._boxPointer._muteInput.enabled);
        const menu = drawer._grid._menu;
        const toggle = menu._getMenuItems().find(item => item instanceof PopupMenu.PopupSwitchMenuItem &&
            item.label.text === 'Show recent apps');
        check('drawer recent: menu has the Show recent apps switch', !!toggle);
        if (!toggle)
            return;
        const clickToggle = async () => {
            const {x, y, width, height} = allocatedBounds(toggle);
            pointer.notify_absolute_motion(now(), Math.round(x + width / 2), Math.round(y + height / 2));
            await paintFrame();
            pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        };
        const motion = St.Settings.get();
        const expectsEase = motion.enable_animations && motion.reduced_motion !== St.ReducedMotion.REDUCE;
        let hideMotion;
        const motionId = global.stage.connect('before-paint', () => {
            if (!drawer._recentSection.visible && !hideMotion) {
                hideMotion = {offset: drawer._browse.translation_y,
                    duration: drawer._browse.get_transition('translation-y')?.duration};
            }
        });
        try {
            await clickToggle();
            await until('menu switch hides the row, clears history and keeps the menu open', () =>
                menu.isOpen && drawer.isOpen && !settings.get_boolean('drawer-show-recent') &&
                !toggle.state && !drawer._recentSection.visible && !history().length && hideMotion);
        } finally {
            global.stage.disconnect(motionId);
        }
        check('drawer recent: the grid eases from its previous offset', expectsEase
            ? near(hideMotion?.offset, offset) && hideMotion.duration === adjustAnimationTime(motionTime(250))
            : hideMotion?.offset === 0 && hideMotion.duration === undefined, hideMotion);
        await until('grid motion settles', () => !drawer._browse.get_transition('translation-y'));
        await paintFrame();
        check('drawer recent: hiding reserves no space', near(allocatedBounds(drawer._grid).y, gridTop));
        const writesWhileOff = writes;
        launch(apps[0]);
        check('drawer recent: launches while switched off leave history empty', !history().length && writes === writesWhileOff);

        desktop.set_boolean('enable-animations', false);
        await until('Shell animations are off', () => !St.Settings.get().enable_animations);
        settings.set_strv('drawer-recent-apps', newest);
        await clickToggle();
        await until('menu switch restores the row immediately with animations off', () =>
            menu.isOpen && toggle.state && drawer._recentSection.mapped && drawer._browse.translation_y === 0 &&
            !drawer._browse.get_transition('translation-y'));
        const offsetBeforeDisable = shellLogOffset();
        let rowDestroyed = false;
        drawer._recentRow.connect('destroy', () => { rowDestroyed = true; });
        restoreFeatures = disableFeatures(ext, ['app-drawer']);
        await until('disabling destroys the visible recent row', () =>
            rowDestroyed && !ext.stateObj._features.has('app-drawer'));
        await paintFrame();
        const errors = shellErrorsSince(offsetBeforeDisable, /JS ERROR|CRITICAL/);
        check('drawer recent: disable logs no JS ERROR or CRITICAL', !errors.length, errors);
    } finally {
        await restoreFeatures?.().catch(error => check('features come back after the step', false, [String(error)]));
        if (drawer?.isOpen)
            drawer.close(false);
        if (changedId)
            settings.disconnect(changedId);
        pointer?.run_dispose();
        for (const file of fixtures)
            file.delete(null);
        if (fixtures.length)
            await poll(() => fixtures.every(file => !appSystem.lookup_app(file.get_basename())), 12000, 50);
        for (const [key, value] of saved)
            value ? settings.set_value(key, value) : settings.reset(key);
        animations ? desktop.set_value('enable-animations', animations) : desktop.reset('enable-animations');
        await featureReady(ext);
        await restoreScale?.();
    }
}

async function drawerDragReorder(ext, check) {
    const name = 'drawerDragReorder';
    const isolated = GLib.getenv('GSETTINGS_BACKEND') === 'keyfile';
    check(`${name}: isolated settings backend`, isolated);
    if (!isolated)
        return;
    const settings = ext.stateObj._settings;
    let restoreFeatures;
    const saved = new Map(['taskbar-always-show', 'taskbar-position',
        'drawer-layout', 'drawer-layout-custom', 'drawer-show-recent']
        .map(key => [key, settings.get_user_value(key)]));
    const favorites = global.settings.get_user_value('favorite-apps');
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const animations = desktop.get_user_value('enable-animations');
    const system = Shell.AppSystem.get_default();
    const restoreScale = await probeScale(check);
    const fixtures = [];
    let drawer, pointer, keyboard, draggable, layoutId, pressed = false;
    let writes = 0;
    const now = () => GLib.get_monotonic_time();
    const until = async (label, predicate, timeout = 5000) => {
        const passed = await poll(predicate, timeout, 10);
        check(`${name}: ${label}`, passed);
        if (!passed)
            throw new Error(label);
    };
    const button = down => {
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY,
            down ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
        pressed = down;
    };
    const key = (symbol, down) => keyboard.notify_keyval(now(), symbol,
        down ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
    const tap = symbol => {
        key(symbol, true);
        key(symbol, false);
    };
    const center = actor => {
        const {x, y, width, height} = allocatedBounds(actor);
        return [Math.round(x + width / 2), Math.round(y + height / 2)];
    };
    const atRest = () => drawer._gridButtons.every(cell => cell.translation_x === 0 && cell.translation_y === 0);
    const read = () => settings.get_string('drawer-layout');
    const open = async () => {
        drawer.open();
        await until('drawer settles', () => drawer.isOpen && !drawer.isAnimating && !drawer._gridBuildId);
        await paintFrame();
    };
    const begin = async (index = 0) => {
        const source = drawer._gridButtons[index];
        draggable = source._draggable;
        const [x, y] = center(source._iconPlate);
        await taskbarMove(pointer, x, y);
        button(true);
        await wait(240);
        const threshold = St.Settings.get().drag_threshold * drawer._themeContext.scale_factor;
        await taskbarMove(pointer, x, y + 2 * threshold);
        await until('grid drag starts with the sheet open', () =>
            drawer.isOpen && drawer._gridDrag?.source === source && !!draggable._dragActor);
        return drawer._gridDrag;
    };
    const escape = async () => {
        tap(Clutter.KEY_Escape);
        await until('Escape releases the DND grab and restores the cells', () =>
            drawer.isOpen && !drawer._gridDrag && !draggable._grab && !draggable._dragActor && atRest());
        button(false);
        await paintFrame();
    };
    const gridMatches = order => drawer._gridButtons.length === order.length && drawer._gridButtons.every((cell, index) => {
        const meta = drawer._grid.layout_manager.get_child_meta(drawer._grid, cell);
        return cell.app.get_id() === order[index] && meta.left_attach === index % drawer._columns &&
            meta.top_attach === Math.floor(index / drawer._columns);
    });
    try {
        Main.overview.hide();
        Main.panel.statusArea.quickSettings.menu.close({animate: false});
        settings.set_boolean('taskbar-always-show', true);
        settings.set_string('taskbar-position', 'bottom');
        settings.set_boolean('drawer-show-recent', false);
        desktop.set_boolean('enable-animations', true);
        drawer = await featureReady(ext, 'app-drawer');
        drawer.close(false);
        await taskbarInputReady(check, name);
        await until('Shell animations are enabled', () => St.Settings.get().enable_animations);

        const directory = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/applications`);
        GLib.mkdir_with_parents(directory.get_path(), 0o755);
        const prefix = `andromeda-drawer-reorder-${GLib.uuid_string_random()}`;
        for (let i = 0; i < 44; i++) {
            const file = directory.get_child(`${prefix}-${i}.desktop`);
            GLib.file_set_contents(file.get_path(), `[Desktop Entry]\nType=Application\nName=Drawer reorder fixture ${i}\n` +
                'Exec=true\nIcon=utilities-terminal\n');
            fixtures.push(file);
        }
        const ids = fixtures.map(file => file.get_basename());
        await until('fixture cells are ready', () => !drawer._refreshId && !drawer._gridBuildId &&
            ids.every(id => drawer._appButtons.has(id)), 20000);
        const fixtureIds = new Set(ids);
        const order = [...ids, ...drawer._apps.map(app => app.get_id()).filter(id => !fixtureIds.has(id))];
        const serialize = list => JSON.stringify(list.map(app => ({app})));
        settings.set_string('drawer-layout', serialize(order));
        global.settings.set_strv('favorite-apps', [ids.at(-1)]);
        await until('grid follows the seeded layout', () => gridMatches(order));
        layoutId = settings.connect('changed::drawer-layout', () => writes++);
        const seat = global.stage.context.get_backend().get_default_seat();
        pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        keyboard = bouncerKeyboardDevice();
        await open();

        const firstCells = drawer._gridButtons.slice(0, 4);
        const points = firstCells.map(cell => drawerSlotPoint(cell));
        const pitch = firstCells[0].allocation.x1 - firstCells[1].allocation.x1;
        await begin();
        await until('the sprite reaches 1.2x', () => Math.abs(draggable._dragActor?.scale_x - 1.2) < 0.01);
        let relayouts = 0;
        const grid = drawer._grid;
        const relayoutId = grid.connect('queue-relayout', () => relayouts++);
        try {
            await taskbarMove(pointer, ...points[1]);
            await until('the passed cell translates one pitch', () =>
                Math.abs(firstCells[1].translation_x - pitch) <= 1 && firstCells[1].translation_y === 0 &&
                !firstCells[1].get_transition('translation-x'));
            check(`${name}: preview preserves attachments and avoids relayout`, gridMatches(order) && relayouts === 0,
                {relayouts, pitch});
        } finally {
            grid.disconnect(relayoutId);
        }
        button(false);
        [order[0], order[1]] = [order[1], order[0]];
        await until('drop writes once, updates attachments and clears translations', () =>
            writes === 1 && read() === serialize(order) && gridMatches(order) && atRest() && !draggable._grab);

        const drag = await begin();
        for (const index of [1, 2, 3]) {
            const [x, y] = points[index];
            pointer.notify_absolute_motion(now(), x, y);
            if (!await poll(() => drag.pendingSlot === index, 95, 5))
                throw new Error(`pointer missed slot ${index} during the sweep`);
            check(`${name}: sweeping over slot ${index} leaves the source gap`, drag.openSlot === 0 && atRest());
        }
        await until('only the final slot opens after the sweep', () => drag.openSlot === 3);
        await escape();
        check(`${name}: Escape keeps the saved order`, writes === 1 && gridMatches(order) && read() === serialize(order));

        const quickDrag = await begin();
        // Queue motion and release together so the 120 ms preview dwell cannot elapse.
        pointer.notify_absolute_motion(now(), ...points[2]);
        button(false);
        order.splice(2, 0, order.shift());
        await until('release within 120 ms commits a slot before its preview opens', () =>
            quickDrag.openSlot === quickDrag.from && writes === 2 && read() === serialize(order) &&
            gridMatches(order) && atRest() && !draggable._grab);

        const taskbar = ext.stateObj._features.get('taskbar');
        for (const edge of ['bottom', 'left']) {
            settings.set_string('taskbar-position', edge);
            global.settings.set_strv('favorite-apps', [ids.at(-1)]);
            const pinTarget = () => {
                const bar = taskbar.getBarActor(drawer._monitorIndex);
                return bar?._edgeName === edge ? bar.buttons.get(ids.at(-1)) : null;
            };
            await until(`${edge} taskbar pin fixture is visible`, () => pinTarget()?.mapped);
            if (!drawer.isOpen)
                await open();
            await paintFrame();
            await until(`${edge} taskbar pin fixture is mapped after opening`, () => pinTarget()?.mapped);
            const pinPoint = center(pinTarget());
            await begin();
            await taskbarMove(pointer, ...pinPoint);
            await until(`leaving the sheet closes it and exposes the ${edge} taskbar target`, () =>
                !drawer.isOpen && !drawer._gridDrag && atRest() &&
                taskbar.getBarActor(drawer._monitorIndex)?._dropPositionIndex != null);
            button(false);
            await until(`${edge} taskbar drop pins the dragged app`, () =>
                global.settings.get_strv('favorite-apps').includes(order[0]) && !draggable._grab);
            check(`${name}: pinning on the ${edge} taskbar leaves the drawer order unchanged`,
                writes === 2 && read() === serialize(order));
            await until('closing animation finishes', () => !drawer.isAnimating && !drawer._actor.visible);
        }
        await open();

        const adjustment = drawer._scroll.vadjustment;
        const view = allocatedBounds(drawer._scroll);
        const bottom = Math.floor(view.bottom - 10 * drawer._themeContext.scale_factor);
        const [scrollX] = center(drawer._gridButtons[2]);
        const scrollDrag = await begin();
        await taskbarMove(pointer, scrollX, bottom);
        await until('stationary pointer near the bottom auto-scrolls', () =>
            adjustment.value > adjustment.lower + 40 * drawer._themeContext.scale_factor && !!scrollDrag.scrollClock);
        await escape();
        const stopped = adjustment.value;
        await wait(150);
        check(`${name}: cancellation stops the scroll clock`, adjustment.value === stopped && !scrollDrag.scrollClock);

        adjustment.value = adjustment.lower;
        const focused = drawer._gridButtons[0];
        focused.grab_key_focus();
        key(Clutter.KEY_Control_L, true);
        tap(drawer._grid.get_text_direction() === Clutter.TextDirection.RTL ? Clutter.KEY_Left : Clutter.KEY_Right);
        key(Clutter.KEY_Control_L, false);
        [order[0], order[1]] = [order[1], order[0]];
        await until('Ctrl+arrow moves the focused app and retains focus', () =>
            writes === 3 && read() === serialize(order) && gridMatches(order) && global.stage.key_focus === focused);

        const disableDrag = await begin();
        await taskbarMove(pointer, scrollX, bottom);
        await until('disable fixture has a live scroll clock', () => !!disableDrag.scrollClock);
        const offset = shellLogOffset();
        restoreFeatures = disableFeatures(ext, ['app-drawer']);
        await until('disable releases both grabs, visual, clock and timer', () => !ext.stateObj._features.has('app-drawer') &&
            !drawer._grab && !drawer._gridDragMonitor && !drawer._gridDrag && !draggable._grab && !draggable._dragActor &&
            !draggable._updateHoverId && !disableDrag.dwellId && !disableDrag.scrollClock);
        button(false);
        await paintFrame();
        const errors = shellErrorsSince(offset, /JS ERROR|CRITICAL/);
        check(`${name}: disable logs no JS ERROR or CRITICAL`, !errors.length, errors);
    } finally {
        await restoreFeatures?.().catch(error => check('features come back after the step', false, [String(error)]));
        if (pressed) {
            tap(Clutter.KEY_Escape);
            button(false);
            await poll(() => !draggable?._grab, 3000);
        }
        if (drawer?.isOpen)
            drawer.close(false);
        if (layoutId)
            settings.disconnect(layoutId);
        pointer?.run_dispose();
        favorites ? global.settings.set_value('favorite-apps', favorites) : global.settings.reset('favorite-apps');
        for (const file of fixtures)
            file.delete(null);
        if (fixtures.length)
            await poll(() => fixtures.every(file => !system.lookup_app(file.get_basename())), 12000, 50);
        for (const [setting, value] of saved)
            value ? settings.set_value(setting, value) : settings.reset(setting);
        animations ? desktop.set_value('enable-animations', animations) : desktop.reset('enable-animations');
        await featureReady(ext);
        await restoreScale?.();
    }
}

async function drawerFolder(ext, check) {
    const name = 'drawerFolder';
    const isolated = GLib.getenv('GSETTINGS_BACKEND') === 'keyfile';
    check(`${name}: isolated settings backend`, isolated);
    if (!isolated)
        return;
    const settings = ext.stateObj._settings;
    let restoreFeatures;
    const saved = new Map(['taskbar-always-show', 'taskbar-position',
        'drawer-show-recent', 'drawer-layout', 'drawer-layout-custom', 'app-icon-circles', 'app-icon-shape']
        .map(key => [key, settings.get_user_value(key)]));
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const animations = desktop.get_user_value('enable-animations');
    const system = Shell.AppSystem.get_default();
    const restoreScale = await probeScale(check);
    const {parseLayout, removeFromFolder, serializeLayout} = await import(`file://${ext.path}/lib/drawerLayout.js`);
    const fixtures = [];
    let drawer, pointer, keyboard, draggable, layoutId, writes = 0, pressed = false;
    const now = () => GLib.get_monotonic_time();
    const until = async (label, predicate, timeout = 5000) => {
        const passed = await poll(predicate, timeout, 10);
        check(`${name}: ${label}`, passed);
        if (!passed)
            throw new Error(label);
    };
    const read = () => parseLayout(settings.get_string('drawer-layout'));
    const group = () => read().find(entry => entry.folder);
    const cell = () => drawer._folderButtons.get(group()?.folder);
    const view = () => drawer._folderView;
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const gridIdle = () => !drawer._refreshId && !drawer._refreshPending && !drawer._gridBuildId &&
        !drawer._layoutId && !drawer._moveFocusId && !drawer._dragSource;
    const allocated = actor => actor?.mapped && actor.has_allocation();
    const bounds = async actor => {
        if (!await poll(() => allocated(actor), 5000, 10))
            throw new Error(`${name}: pointer target did not get an allocation`);
        await paintFrame();
        return allocatedBounds(actor);
    };
    const center = async actor => {
        const {x, y, width, height} = await bounds(actor);
        return [x + width / 2, y + height / 2];
    };
    const button = (down, which = Clutter.BUTTON_PRIMARY) => {
        pointer.notify_button(now(), which, down ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
        if (which === Clutter.BUTTON_PRIMARY)
            pressed = down;
    };
    const click = async (actor, which) => {
        await taskbarMove(pointer, ...await center(actor));
        button(true, which);
        button(false, which);
    };
    const key = (symbol, down) => keyboard.notify_keyval(now(), symbol,
        down ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
    const tap = symbol => {
        key(symbol, true);
        key(symbol, false);
    };
    const ctrlShiftRight = () => {
        key(Clutter.KEY_Control_L, true);
        key(Clutter.KEY_Shift_L, true);
        tap(Clutter.KEY_Right);
        key(Clutter.KEY_Shift_L, false);
        key(Clutter.KEY_Control_L, false);
    };
    const open = async (edge = 'bottom') => {
        const taskbar = await featureReady(ext, 'taskbar');
        await until(`${edge} taskbar is ready`, () => {
            const bar = taskbar.getBarActor(Main.layoutManager.primaryIndex);
            return !taskbar._rebuildLater && !taskbar._rebuilding && bar?._edgeName === edge &&
                bar._alwaysShow && paintsActor(bar) && bar.has_allocation();
        });
        // An edge rebuild closes any open drawer before replacing its bars.
        await paintFrame();
        drawer.open();
        await until('drawer ready', () => drawer.isOpen && !drawer.isAnimating && gridIdle());
        await paintFrame();
    };
    const begin = async source => {
        draggable = source._draggable;
        const [x, y] = await center(source._iconPlate);
        await taskbarMove(pointer, x, y);
        button(true);
        await wait(240);
        await taskbarMove(pointer, x, y + 2 * St.Settings.get().drag_threshold * drawer._themeContext.scale_factor);
        await until('drawer keeps its drag source', () => drawer.isOpen && drawer._gridDrag?.source === source && draggable._dragActor);
    };
    const openPanel = async actor => {
        await click(actor);
        await until('folder panel opens and dims the grid', () => view()?.panel.opacity === 255 &&
            drawer._browse.opacity === 102 && !drawer._closingFolder);
    };
    const rename = async (value, finish) => {
        const {entry} = view();
        if (!view().editing)
            await click(entry);
        await until('rename enables editing with key focus', () => entry.clutter_text.editable && entry.clutter_text.has_key_focus());
        const inputFocus = Main.inputMethod.currentFocus;
        check(`${name}: folder name takes input-method focus`, inputFocus !== null);
        entry.text = value;
        finish();
        await until('rename leaves the entry noneditable', () => !entry.clutter_text.editable);
        const nextKeyFocus = global.stage.get_key_focus();
        const nextInputFocus = Main.inputMethod.currentFocus;
        check(`${name}: folder rename releases input-method focus`, nextInputFocus === null ||
            nextInputFocus !== inputFocus && nextKeyFocus instanceof Clutter.Text &&
            nextKeyFocus !== entry.clutter_text && nextKeyFocus.has_key_focus() && nextKeyFocus.editable);
    };
    const offset = shellLogOffset();
    try {
        Main.overview.hide();
        Main.panel.statusArea.quickSettings.menu.close({animate: false});
        settings.set_boolean('taskbar-always-show', true);
        settings.set_string('taskbar-position', 'bottom');
        settings.set_boolean('drawer-show-recent', false);
        settings.set_boolean('app-icon-circles', true);
        settings.set_string('app-icon-shape', 'square');
        desktop.set_boolean('enable-animations', true);
        drawer = await featureReady(ext, 'app-drawer');
        await taskbarInputReady(check, name);
        await until('Shell animations enabled', () => St.Settings.get().enable_animations);

        const directory = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/applications`);
        GLib.mkdir_with_parents(directory.get_path(), 0o755);
        const prefix = `andromeda-folder-probe-${GLib.uuid_string_random()}`;
        const extra = Array.from({length: 40}, (_, i) => `Extra-${i}`);
        for (const label of ['Zeta', 'Beta', 'Alpha', 'Gamma', 'Delta', 'Epsilon', 'Eta', 'Theta', ...extra]) {
            const file = directory.get_child(`${prefix}-${label}.desktop`);
            GLib.file_set_contents(file.get_path(), `[Desktop Entry]\nType=Application\nName=Drawer folder fixture ${label}\n` +
                'Exec=true\nIcon=utilities-terminal\n');
            fixtures.push(file);
        }
        const ids = fixtures.map(file => file.get_basename());
        const [zeta, beta, alpha] = ids;
        await until('fixture cells are ready', () => ids.every(id => drawer._appButtons.has(id)), 20000);
        const fixtureIds = new Set(ids);
        const seed = serializeLayout([...ids, ...drawer._apps.map(app => app.get_id()).filter(id => !fixtureIds.has(id))]
            .map(app => ({app})));
        settings.set_string('drawer-layout', seed);
        await until('grid follows the fixture order', () => gridIdle() && drawer._gridButtons[0]?.app?.get_id() === zeta);
        layoutId = settings.connect('changed::drawer-layout', () => writes++);
        const seat = global.stage.context.get_backend().get_default_seat();
        pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        keyboard = bouncerKeyboardDevice();
        await open();

        const betaCell = drawer._appButtons.get(beta);
        await begin(drawer._appButtons.get(zeta));
        let acceptStart;
        const acceptId = betaCell._iconWell.connect('child-added', (_well, child) => { acceptStart = child.scale_x; });
        try {
            await taskbarMove(pointer, ...await center(betaCell._iconPlate));
        } finally {
            betaCell._iconWell.disconnect(acceptId);
        }
        await until('app center accepts a folder immediately', () => drawer._gridDrag?.folderTarget?.button === betaCell &&
            !drawer._gridDrag.dwellId);
        check(`${name}: the accept background starts at the app icon size`, Math.abs(acceptStart - 44 / 48) < 0.01);
        await until('accept background reaches 1.27x the app icon size', () =>
            Math.abs(drawer._gridDrag?.folderTarget?.background.scale_x - 1.27 * 44 / 48) < 0.01);
        button(false);
        await until('drop creates a two-icon Unnamed folder at the target slot', () => !draggable._grab &&
            writes === 1 && same(group()?.apps, [beta, zeta]) && group().name === '' && drawer._gridButtons[0] === cell() &&
            cell()?._iconPlate.get_n_children() === 2 && cell().accessible_name === 'Folder: Unnamed');
        check(`${name}: the folder plate follows app-icon-shape`, cell()._iconPlate._shape === 'square');
        await paintFrame();
        await begin(drawer._appButtons.get(alpha));
        await taskbarMove(pointer, ...await center(cell()._iconPlate));
        await until('folder center accepts a third app', () => drawer._gridDrag?.folderTarget?.button === cell());
        button(false);
        await until('drop extends the same folder and adds its third preview icon', () => !draggable._grab &&
            writes === 2 && same(group()?.apps, [beta, zeta, alpha]) && cell()._iconPlate.get_n_children() === 3);
        await paintFrame();

        await click(cell(), Clutter.BUTTON_SECONDARY);
        await until('folder context menu offers Rename', () => cell()._menu?.isOpen &&
            !cell()._menu._boxPointer._muteInput.enabled && cell()._menu._getMenuItems()[0].label.text === 'Rename');
        await paintFrame();
        await click(cell()._menu._getMenuItems()[0]);
        await until('Rename opens the panel with the name focused', () => view()?.editing);
        await rename('  000   Folder  ', () => tap(Clutter.KEY_Return));
        check(`${name}: Enter saves normalized whitespace`, group().name === '000 Folder');
        await rename('000' + 'x'.repeat(32), () => {
            check(`${name}: the editable entry caps input at 28 characters`, Array.from(view().entry.text).length === 28);
            view().buttons[0].grab_key_focus();
        });
        check(`${name}: focus loss saves at the 28-character cap`, Array.from(group().name).length === 28);
        await until('rename leaves the scroller dimmed with the browse grid', () =>
            !drawer._fastScroller._syncId && drawer._fastScroller.opacity === drawer._browse.opacity);
        const capped = group().name;
        await rename('discard this', () => tap(Clutter.KEY_Escape));
        check(`${name}: Escape discards an edit and keeps the folder open`, !!view() && group().name === capped);
        await rename('   ', () => tap(Clutter.KEY_Return));
        check(`${name}: an empty name shows Unnamed`, group().name === '' &&
            view().entry.hint_text === 'Unnamed' && cell().accessible_name === 'Folder: Unnamed');
        await rename('000 Folder', () => tap(Clutter.KEY_Return));
        await click(drawer._entry);
        await until('outside click closes just the folder and restores the grid', () =>
            drawer.isOpen && !view() && !drawer._closingFolder && drawer._browse.opacity === 255);

        cell().grab_key_focus();
        tap(Clutter.KEY_space);
        await until('Space opens the focused folder', () => view()?.panel.opacity === 255);
        checkQuietFocus(check, `${name}: folder panel`, view()?.panel);
        const [first, second] = view().buttons;
        await begin(first);
        await taskbarMove(pointer, ...await center(second._iconPlate));
        button(false);
        await until('drag inside the panel reorders its members', () => !draggable._grab &&
            same(group()?.apps, [zeta, beta, alpha]) && view()?.buttons[0] === second);
        tap(Clutter.KEY_Escape);
        await until('Escape closes the folder and restores focus', () => !view() && global.stage.key_focus === cell());
        const sortedFolderId = group().folder;
        drawer._sortGridByName();
        await until('Name, A to Z sorts the members and offers Undo', () =>
            drawer._sortUndo && same(group()?.apps, [alpha, beta, zeta]) && same(cell()._folderEntry.apps, group().apps) &&
            same(parseLayout(settings.get_string('drawer-layout-custom')).find(entry => entry.folder === sortedFolderId)?.apps,
                [zeta, beta, alpha]));
        cell().grab_key_focus();
        tap(Clutter.KEY_Return);
        await until('Enter opens the focused folder', () => view()?.panel.opacity === 255);
        await rename('000 Renamed', () => tap(Clutter.KEY_Return));
        check(`${name}: rename dismisses Sort Undo`, !drawer._sortUndo && group().name === '000 Renamed');
        tap(Clutter.KEY_Escape);
        await until('folder close completes', () => !view() && !drawer._closingFolder);

        drawer._entry.grab_key_focus();
        drawer._entry.set_text('Drawer folder fixture Beta');
        await until('search finds the foldered app as a flat result', () =>
            drawer._resultButtons.some(result => result.app?.get_id() === beta && !result.folderId));
        drawer._entry.set_text('');
        await until('clearing search returns to the grid', () => drawer._grid.visible && drawer._grid.opacity === 255);
        drawer._scroll.vadjustment.value = 0;
        let survivorSlot;
        for (const id of [alpha, beta]) {
            await paintFrame();
            await openPanel(cell());
            const original = read();
            const folderId = group().folder;
            const index = drawer._columns - 1; // Outer column, outside the centered panel.
            const expected = removeFromFolder(original, folderId, id, index);
            survivorSlot = expected.findIndex(entry => entry.app === zeta);
            await begin(view().buttons.find(member => member.app.get_id() === id));
            const cellBounds = await bounds(drawer._gridButtons[index]);
            await taskbarMove(pointer, ...drawerSlotPoint(drawer._gridButtons[index], cellBounds));
            await until('leaving the panel hands off to the main grid drag', () =>
                !view() && drawer._gridDrag?.grid === drawer._grid && drawer._gridDrag.folderId === folderId);
            button(false);
            await until('grid drop extracts the app at the release slot', () => !draggable._grab &&
                same(read(), expected) && drawer._gridButtons[index]?.app?.get_id() === id);
        }
        await until('the remaining app dissolves into the folder slot', () => !group() && !drawer._folderButtons.size &&
            drawer._gridButtons[survivorSlot]?.app?.get_id() === zeta && !drawer._closingFolder &&
            drawer._gridButtons[survivorSlot]._iconPlate.scale_x === 1);

        const fullRows = parseLayout(seed);
        const memberCount = 2 + (fullRows.length - 1) % drawer._columns;
        const members = fullRows.splice(0, memberCount).map(entry => entry.app);
        const folderId = 'folder-1';
        fullRows.unshift({folder: folderId, name: '', apps: members});
        settings.set_string('drawer-layout', serializeLayout(fullRows));
        await until('append fixture fills the last grid row', () => gridIdle() &&
            drawer._gridButtons.length === fullRows.length && drawer._gridButtons[0] === cell() && allocated(cell()));
        const adjustment = drawer._scroll.vadjustment;
        adjustment.value = adjustment.lower;
        await paintFrame();
        const originalUpper = adjustment.upper;
        await openPanel(cell());
        await begin(view().buttons[0]);
        const outsidePanel = drawer._gridButtons[drawer._columns - 1];
        await taskbarMove(pointer, ...await center(outsidePanel._iconPlate));
        await until('extracting from a full grid adds a scrollable row with an append target', () =>
            drawer._gridDrag?.appendSlot?.mapped && drawer._gridDrag.boxes[fullRows.length] && adjustment.upper > originalUpper);
        const {appendSlot} = drawer._gridDrag;
        let appendDestroyed = false;
        appendSlot.connect('destroy', () => { appendDestroyed = true; });
        adjustment.value = adjustment.upper - adjustment.page_size;
        const {x, width, bottom} = await bounds(appendSlot);
        await taskbarMove(pointer, x + width / 2, bottom - 3 * drawer._themeContext.scale_factor);
        await until('the new row accepts an append drop', () =>
            drawer._gridDrag?.target?.kind === 'slot' && drawer._gridDrag.target.index === fullRows.length);
        button(false);
        const appended = removeFromFolder(fullRows, folderId, members[0], fullRows.length);
        await until('dropping in the new row appends the app and removes the temporary target', () =>
            !draggable._grab && appendDestroyed && same(read(), appended) &&
            drawer._gridButtons.at(-1)?.app?.get_id() === members[0]);

        settings.set_string('drawer-layout', seed);
        adjustment.value = adjustment.lower;
        const gridDirection = drawer._grid.get_text_direction();
        drawer._grid.set_text_direction(Clutter.TextDirection.LTR);
        await until('keyboard fixture is back in the first slot', () => gridIdle() && allocated(drawer._gridButtons[0]) &&
            drawer._gridButtons[0].app?.get_id() === zeta && drawer._gridButtons[1]?.app?.get_id() === beta);
        await paintFrame();
        drawer._gridButtons[0].grab_key_focus();
        ctrlShiftRight();
        await until('Ctrl+Shift+Right creates and opens a new folder', () =>
            same(group()?.apps, [beta, zeta]) && view()?.id === group().folder && view().panel.opacity === 255);
        view().buttons[1].grab_key_focus();
        ctrlShiftRight();
        await until('Ctrl+Shift+Right inside extracts the focused app next to the folder', () =>
            !group() && drawer._gridButtons[0]?.app?.get_id() === beta && drawer._gridButtons[1]?.app?.get_id() === zeta);
        drawer._grid.set_text_direction(gridDirection);
        await paintFrame();
        settings.set_string('drawer-layout', serializeLayout([{folder: 'folder-1', name: '', apps: [beta, zeta]},
            ...parseLayout(seed).slice(2)]));
        await until('folder exists for teardown', () => gridIdle() && !drawer._closingFolder && allocated(cell()));
        await openPanel(cell());
        let panelDestroyed = false;
        view().panel.connect('destroy', () => { panelDestroyed = true; });
        restoreFeatures = disableFeatures(ext, ['app-drawer']);
        await until('disabling with a folder open destroys its panel and releases the grab', () =>
            !ext.stateObj._features.has('app-drawer') && panelDestroyed && !view() && !drawer._closingFolder && !drawer._grab);

        settings.set_string('taskbar-position', 'left');
        await restoreFeatures();
        restoreFeatures = null;
        drawer = await featureReady(ext, 'app-drawer');
        await open('left');
        await until('side drawer has the folder drag target', () => cell()?.mapped && drawer._appButtons.get(alpha)?.mapped);
        await begin(drawer._appButtons.get(alpha));
        await taskbarMove(pointer, ...await center(cell()._iconPlate));
        await until('drag has a live folder accept background', () => drawer._gridDrag?.folderTarget?.button === cell());
        let feedbackDestroyed = false;
        drawer._gridDrag.folderTarget.background.connect('destroy', () => { feedbackDestroyed = true; });
        restoreFeatures = disableFeatures(ext, ['app-drawer']);
        await until('disabling during folder accept clears feedback and both grabs', () =>
            !ext.stateObj._features.has('app-drawer') && feedbackDestroyed && !drawer._gridDrag &&
            !drawer._grab && !draggable._grab && !draggable._dragActor);
        button(false);
        await paintFrame();
        const errors = shellErrorsSince(offset, /JS ERROR|CRITICAL/);
        check(`${name}: folder interaction and teardown log no JS ERROR or CRITICAL`, !errors.length, errors);
    } finally {
        await restoreFeatures?.().catch(error => check('features come back after the step', false, [String(error)]));
        if (pressed) {
            tap(Clutter.KEY_Escape);
            button(false);
            await poll(() => !draggable?._grab, 3000);
        }
        if (drawer?.isOpen)
            drawer.close(false);
        if (layoutId)
            settings.disconnect(layoutId);
        pointer?.run_dispose();
        for (const file of fixtures)
            file.delete(null);
        if (fixtures.length)
            await poll(() => fixtures.every(file => !system.lookup_app(file.get_basename())), 12000, 50);
        for (const [setting, value] of saved)
            value ? settings.set_value(setting, value) : settings.reset(setting);
        animations ? desktop.set_value('enable-animations', animations) : desktop.reset('enable-animations');
        await featureReady(ext);
        await restoreScale?.();
    }
}

export {
    appDrawer,
    drawerAlwaysOn,
    drawerBlocksAppGrid,
    drawerDeskSwitch,
    drawerDictionary,
    drawerDragReorder,
    drawerFilletsUndimmed,
    drawerFolder,
    drawerMemory,
    drawerOpenTrace,
    drawerRecentRow,
    drawerSortByName,
    drawerWheelScroll,
    drawerWindows,
    stockAppGrid,
    styleWarmup,
};

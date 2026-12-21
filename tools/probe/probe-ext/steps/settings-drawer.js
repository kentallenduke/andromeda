import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {QuickToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    bouncerKeyboardDevice,
    featureReady,
    log,
    mode,
    motionPreferenceSettled,
    paintFrame,
    poll,
    probeDesktop,
    probeScale,
    shot,
    tapBouncerKey,
    wait,
    windowMotionDone,
} from '../common.js';

// Spec 65: exercise the installed tile and the real, separate preferences process.
async function settingsDrawer(ext, check) {
    const {isLightShell, wantsLightClass} = await import(`file://${ext.path}/lib/shellStyle.js`);
    check('settings-drawer: isolated settings backend', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    const settings = ext.stateObj._settings;
    const saved = new Map(['taskbar-always-show',
        'desktop-icons-enabled', 'prefs-initial-page', 'screen-corners-enabled', 'app-icon-circles',
        'themed-icons', 'dark-theme-override', 'dark-theme-override-until',
        'dark-theme-power-saver-restore', 'taskbar-position', 'dynamic-color-enabled',
        'dynamic-color-contrast'].map(key => [key, settings.get_user_value(key)]));
    const interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const savedColorScheme = interfaceSettings.get_user_value('color-scheme');
    const system = Shell.AppSystem.get_default();
    const settingsId = 'org.gnome.Andromeda.Settings.desktop';
    const extensionsId = 'org.gnome.Shell.Extensions.desktop';
    const rowKey = 'andromeda-settings:rounded-screen-corners';
    const until = async (name, predicate, detail = null, timeout = 6000) => {
        const passed = await poll(predicate, timeout, 50);
        check(`settings-drawer: ${name}`, passed, detail?.());
        return passed;
    };
    let drawer = null, taskbar = null, prefsWindow = null;
    let pointer = null, restoreScale = null, prefsCalls = 0, prefsDestination = null;
    const openPreferences = ext.stateObj.openPreferences;
    let unmanagedId = 0, unmanaged = false;
    let existingWindows = null, prefsStarted = 0;
    const buttonFor = id => taskbar?._bars[Main.layoutManager.primaryIndex]?.buttons.get(id);
    const taskbarDetails = () => taskbar._bars.map(bar => ({monitor: bar.monitorIndex,
        buttons: [...bar.buttons].map(([id, button]) => ({id, state: button._runningState}))}));
    const findPrefs = () => {
        if (prefsWindow)
            return true;
        prefsWindow = global.display.list_all_windows().find(window => !existingWindows.has(window) &&
            window.get_gtk_application_id() === 'org.gnome.Andromeda.Settings');
        if (!prefsWindow)
            return false;
        unmanagedId = prefsWindow.connect('unmanaged', () => {
            unmanaged = true;
            prefsWindow.disconnect(unmanagedId);
            unmanagedId = 0;
        });
        return true;
    };
    const closePrefs = async () => {
        // A check may fail just after activation, before the separate process maps its window.
        if (!prefsWindow && prefsStarted) {
            const remaining = Math.max(0, 30000 - (GLib.get_monotonic_time() - prefsStarted) / 1000);
            await poll(findPrefs, remaining, 50);
        }
        if (!prefsWindow || unmanaged)
            return true;
        prefsWindow.delete(global.display.get_current_time_roundtrip());
        return poll(() => unmanaged, 10000, 50);
    };
    const resultsSettled = () => !drawer.isAnimating && !drawer._refreshId && !drawer._refreshPending &&
        !drawer._gridBuildId && !drawer._searchTimeoutId && !drawer._searchPaintId &&
        !drawer._searchIdleId && !drawer._resultsRenderId && !drawer._layoutId;
    const openDrawer = async () => {
        // Restoring taskbar-position queues a rebuild that closes the old drawer.
        // Wait before open(), which otherwise returns early while it is still open,
        // and resolve the launcher only after its old taskbar has been destroyed.
        if (!await until('taskbar rebuild settles before opening drawer', () => !taskbar._rebuildLater))
            return false;
        drawer.open(taskbar._bars[Main.layoutManager.primaryIndex].launcher);
        return until('drawer opens and settles', () => drawer.isOpen && !taskbar._rebuildLater &&
            resultsSettled() && drawer._actor.mapped);
    };
    const search = async (query, id) => {
        drawer._entry.grab_key_focus();
        drawer._entry.set_text(query);
        if (!await until(`${query} search settles`, () => resultsSettled() &&
            drawer._resultRows.has(`andromeda-settings:${id}`), () => ({rows: [...drawer._resultRows.keys()]})))
            return null;
        await paintFrame();
        return drawer._resultRows.get(`andromeda-settings:${id}`);
    };
    const click = async actor => {
        const currentActor = typeof actor === 'function' ? actor : null;
        if (currentActor)
            actor = currentActor();
        let rowEntry = actor && [...drawer._resultRows].find(([, row]) => row === actor || row.contains(actor));
        const field = rowEntry && ['_drawerSwitchButton', '_drawerChoiceButton']
            .find(name => rowEntry[1][name] === actor);
        const rowKey = rowEntry?.[0];
        const monitor = Main.layoutManager.primaryMonitor;
        pointer.notify_absolute_motion(GLib.get_monotonic_time(),
            Math.round(monitor.x + monitor.width / 2), monitor.y + 2);
        await paintFrame();
        let target;
        let previous = '';
        if (!await until('pointer reaches input target', () => {
            // Resolve replacements from late provider replies, then scroll the
            // allocated control into view before moving the real pointer sprite.
            if (currentActor) {
                const current = currentActor();
                const entry = current && [...drawer._resultRows].find(([, row]) => row === current || row.contains(current));
                // A rebuilt row leaves the callback's actor stale (unmapped, in no row): fall
                // back to the live row under the original key instead of polling a dead actor.
                if (entry || !rowKey) {
                    actor = current;
                    rowEntry = entry;
                } else {
                    rowEntry = drawer._resultRows.has(rowKey) ? [rowKey, drawer._resultRows.get(rowKey)] : null;
                    actor = rowEntry ? (field ? rowEntry[1][field] : rowEntry[1]) : null;
                }
            }
            const row = rowEntry ? drawer._resultRows.get(rowEntry[0]) : null;
            if (rowEntry) {
                if (!row)
                    return false;
                if (!currentActor)
                    actor = field ? row[field] : row;
            }
            if (!actor)
                return false;
            target = actor;
            while (target && !target.reactive)
                target = target.get_parent();
            if (!actor.mapped || !actor.has_allocation() || !resultsSettled() ||
                drawer._menuButton?._menu?._boxPointer._muteInput.enabled)
                return false;
            const bounds = actor.get_transformed_extents();
            // Clutter returns a Graphene.Rect, not a Clutter.ActorBox.
            const [x, y, width, height] = [bounds.get_x(), bounds.get_y(), bounds.get_width(), bounds.get_height()];
            if (row) {
                const viewport = drawer._scroll.get_transformed_extents();
                const adjustment = drawer._scroll.vadjustment;
                const top = viewport.get_y(), bottom = top + viewport.get_height();
                const delta = y < top ? y - top : y + height > bottom ? y + height - bottom : 0;
                if (delta) {
                    adjustment.value = Math.clamp(adjustment.value + delta, adjustment.lower,
                        Math.max(adjustment.lower, adjustment.upper - adjustment.page_size));
                    previous = '';
                    return false;
                }
            }
            const cx = Math.round(x + width / 2), cy = Math.round(y + height / 2);
            if (![cx, cy, width, height].every(Number.isFinite) || width <= 0 || height <= 0)
                return false;
            const place = JSON.stringify([x, y, width, height]);
            const stable = place === previous;
            previous = place;
            const [px, py] = global.get_pointer();
            if (!stable || Math.abs(px - cx) > 1 || Math.abs(py - cy) > 1) {
                pointer.notify_absolute_motion(GLib.get_monotonic_time(), cx, cy);
                return false;
            }
            const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, cx, cy);
            return !!picked?.has_pointer && !!target?.contains(picked);
        }, () => ({pointer: global.get_pointer(), target: String(target), actor: String(actor),
            open: drawer.isOpen, drawerMapped: drawer._actor.mapped, resultsMapped: drawer._results.mapped,
            mapped: actor?.mapped, position: actor?.get_transformed_position(), size: actor?.get_transformed_size(),
            rows: [...drawer._resultRows.keys()]})))
            throw new Error('settings-drawer: abort click without pointer focus');
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        try {
            await paintFrame();
        } finally {
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        }
        await paintFrame();
    };
    try {
        restoreScale = await probeScale(check, mode === 'shots' ? 1.667 : Number(GLib.getenv('PROBE_SCALE') || 1));
        settings.set_boolean('taskbar-always-show', true);
        await featureReady(ext, 'taskbar');
        await featureReady(ext, 'app-drawer');
        settings.set_boolean('desktop-icons-enabled', true);
        settings.set_string('prefs-initial-page', '');
        drawer = ext.stateObj._features.get('app-drawer');
        taskbar = ext.stateObj._features.get('taskbar');
        const desktop = ext.stateObj._features.get('desktop');
        check('settings-drawer: drawer, taskbar and desktop available', !!drawer && !!taskbar && !!desktop);
        if (!drawer || !taskbar || !desktop)
            return;
        pointer = global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        ext.stateObj.openPreferences = function (...args) {
            prefsCalls++;
            prefsDestination = settings.get_string('prefs-initial-page');
            return openPreferences.apply(this, args);
        };
        await probeDesktop(ext, check, 'settings-drawer');

        // The drawer writes asynchronously; GAppInfoMonitor can take over 5 s to notify AppSystem.
        if (!await until('desktop entry installed', () => !!system.lookup_app(settingsId), null, 15000))
            return;
        const {appIcon} = await import(`file://${ext.path}/lib/appIconOverrides.js`);
        const {SETTINGS_ICON_PATH} = await import(`file://${ext.path}/lib/appColorIcons.js`);
        const iconFile = Gio.File.new_for_path(GLib.get_user_data_dir()).resolve_relative_path(SETTINGS_ICON_PATH);
        const isSettingsIcon = icon => icon instanceof Gio.FileIcon && icon.get_file().equal(iconFile);
        check('settings-drawer: Andromeda Settings uses the stable FileIcon',
            isSettingsIcon(appIcon(system.lookup_app(settingsId))));
        const gnomeSettings = system.lookup_app('org.gnome.Settings.desktop');
        if (gnomeSettings)
            check('settings-drawer: GNOME Settings keeps its stock icon', !isSettingsIcon(appIcon(gnomeSettings)) &&
                appIcon(gnomeSettings, {fallback: false}) === null);
        else
            log('settings-drawer: GNOME Settings keeps its stock icon: SKIP org.gnome.Settings.desktop not installed');

        await desktop.ready;
        const homeItem = desktop._store.items.find(item => item.type === 'app' && item.app === settingsId);
        check('settings-drawer: home screen seeds Andromeda Settings', !!homeItem);
        check('settings-drawer: home screen has no GNOME Settings app item',
            !desktop._store.items.some(item => item.type === 'app' && item.app === 'org.gnome.Settings.desktop'));
        await until('home screen resolves the Settings icon actor', () =>
            !!desktop._actors.get(homeItem)?._content.get_first_child());
        check('settings-drawer: Andromeda Settings is not pinned',
            !global.settings.get_strv('favorite-apps').includes(settingsId));

        if (!await openDrawer())
            return;
        drawer._entry.grab_key_focus();
        drawer._entry.set_text('corners');
        if (!await until('corners search returns the Andromeda row', () => !drawer._searchTimeoutId &&
            !drawer._searchTimeline && !drawer._searchIdleId && !drawer._resultsRenderId && drawer._resultRows.has(rowKey),
        () => ({rows: [...drawer._resultRows.keys()]})))
            return;
        check('settings-drawer: corners result names Andromeda and Appearance',
            drawer._resultRows.get(rowKey).accessible_name.includes('Andromeda · Appearance'));
        const corners = drawer._resultRows.get(rowKey);
        const initialCorners = settings.get_boolean('screen-corners-enabled');
        check('settings-drawer: corners has a stock switch matching its key',
            corners._drawerSwitch instanceof PopupMenu.Switch && corners._drawerSwitch.state === initialCorners);
        if (!corners._drawerSwitch)
            return;
        existingWindows = new Set(global.display.list_all_windows());
        corners.grab_key_focus();
        await paintFrame();
        await click(corners._drawerSwitchButton);
        await until('real pointer click flips corners and the live switch', () =>
            settings.get_boolean('screen-corners-enabled') === !initialCorners &&
            corners._drawerSwitch.state === !initialCorners);
        check('settings-drawer: switch click keeps the drawer open without opening preferences',
            drawer.isOpen && prefsCalls === 0 && settings.get_string('prefs-initial-page') === '' &&
            global.display.list_all_windows().every(window => existingWindows.has(window) ||
                window.get_gtk_application_id() !== 'org.gnome.Andromeda.Settings'));
        corners.grab_key_focus();
        await tapBouncerKey(Clutter.KEY_space);
        check('settings-drawer: Space toggles back and retains row focus and query',
            settings.get_boolean('screen-corners-enabled') === initialCorners &&
            corners._drawerSwitch.state === initialCorners && global.stage.key_focus === corners &&
            drawer._entry.get_text() === 'corners' && drawer.isOpen && prefsCalls === 0);
        corners.grab_key_focus();
        await paintFrame();
        const keyboard = bouncerKeyboardDevice();
        let cornersChanges = 0;
        const cornersChangedId = settings.connect('changed::screen-corners-enabled', () => cornersChanges++);
        try {
            keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_space, Clutter.KeyState.PRESSED);
            try {
                await wait(700);
            } finally {
                keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_space, Clutter.KeyState.RELEASED);
            }
            await wait(100);
            const settled = await poll(() => !drawer._refreshId && !drawer._gridBuildId && !drawer._searchTimeoutId &&
                !drawer._searchTimeline && !drawer._searchIdleId && !drawer._resultsRenderId, 2000, 50);
            await paintFrame();
            check('settings-drawer: holding Space for 700 ms flips corners exactly once',
                settled && cornersChanges === 1 && settings.get_boolean('screen-corners-enabled') === !initialCorners &&
                corners._drawerSwitch.state === !initialCorners && global.stage.key_focus === corners &&
                drawer._entry.get_text() === 'corners' && drawer.isOpen && prefsCalls === 0,
            {changes: cornersChanges, state: settings.get_boolean('screen-corners-enabled')});
        } finally {
            settings.disconnect(cornersChangedId);
            settings.set_boolean('screen-corners-enabled', initialCorners);
        }
        settings.set_boolean('screen-corners-enabled', !initialCorners);
        await until('external key change updates the existing switch', () =>
            corners._drawerSwitch.state === !initialCorners && drawer._resultRows.get(rowKey) === corners);
        check('settings-drawer: switch and focused row expose toggle and checked semantics',
            corners.accessible_role === Atk.Role.TOGGLE_BUTTON &&
            corners._drawerSwitchButton.accessible_role === Atk.Role.TOGGLE_BUTTON &&
            corners.get_accessible().ref_state_set().contains_state(Atk.StateType.CHECKED) === !initialCorners &&
            corners._drawerSwitchButton.get_accessible().ref_state_set().contains_state(Atk.StateType.CHECKED) === !initialCorners);
        settings.set_boolean('screen-corners-enabled', initialCorners);

        const dark = await search('dark theme', 'dark-theme');
        if (!dark?._drawerSwitch)
            return;
        interfaceSettings.set_string('color-scheme', 'default');
        await until('foreign key change updates Dark theme', () => !dark._drawerSwitch.state);
        // The scheme change restyles the Shell and refreshes the drawer; a click while that
        // refresh re-renders the results is lost, so let it finish first.
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
        await until('Dark theme initial refresh settles', resultsSettled);
        await paintFrame();
        const darkEvents = [];
        const darkEventsId = dark._drawerSwitchButton.connect('event', (_actor, event) => {
            if (event.type() !== Clutter.EventType.MOTION)
                darkEvents.push(event.type());
            return Clutter.EVENT_PROPAGATE;
        });
        const [darkX, darkY] = dark._drawerSwitchButton.get_transformed_position();
        const [darkW, darkH] = dark._drawerSwitchButton.get_transformed_size();
        const darkPicked = String(global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE,
            Math.round(darkX + darkW / 2), Math.round(darkY + darkH / 2)));
        await click(dark._drawerSwitchButton);
        dark._drawerSwitchButton.disconnect(darkEventsId);
        if (interfaceSettings.get_string('color-scheme') !== 'prefer-dark')
            log(`settings-drawer: dark click miss ${JSON.stringify({darkEvents, darkPicked, generation: drawer._generation,
                same: drawer._resultRows.get('andromeda-settings:dark-theme') === dark,
            mapped: dark.mapped, reactive: dark._drawerSwitchButton.reactive})}`);
        await until('Dark theme switch writes prefer-dark', () =>
            interfaceSettings.get_string('color-scheme') === 'prefer-dark' && dark._drawerSwitch.state);
        // The theme switch restyles the whole Shell and may refresh the drawer; let both settle
        // before the key press.
        await poll(() => !drawer._refreshId && !drawer._gridBuildId && !drawer._searchTimeoutId &&
            !drawer._searchIdleId && !drawer._resultsRenderId, 2000, 50);
        await paintFrame();
        dark.grab_key_focus();
        await tapBouncerKey(Clutter.KEY_space);
        await until('Dark theme Space writes default', () =>
            interfaceSettings.get_string('color-scheme') === 'default' && !dark._drawerSwitch.state,
        () => ({scheme: interfaceSettings.get_string('color-scheme'), state: dark._drawerSwitch.state,
            focus: String(global.stage.key_focus), same: drawer._resultRows.get('andromeda-settings:dark-theme') === dark,
            mapped: dark.mapped, open: drawer.isOpen}));
        // A scheme change need not reload providers (generation). Wait for the
        // palette and any queued drawer work, then check the retained row below.
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
        await motionPreferenceSettled(ext);
        await until('Dark theme refresh after Space settles', resultsSettled);
        await paintFrame();
        check('settings-drawer: Dark theme retains row focus and query after refresh',
            global.stage.key_focus === dark && drawer._resultRows.get('andromeda-settings:dark-theme') === dark &&
            drawer._entry.get_text() === 'dark theme' && drawer.isOpen && prefsCalls === 0);
        const secondDarkGeneration = drawer._generation;
        await tapBouncerKey(Clutter.KEY_space);
        // A theme flip may or may not refresh the drawer; only require that any refresh has settled.
        await until('second Dark theme Space writes prefer-dark and settles', () =>
            interfaceSettings.get_string('color-scheme') === 'prefer-dark' && dark._drawerSwitch.state &&
            resultsSettled(), () => ({scheme: interfaceSettings.get_string('color-scheme'),
            state: dark._drawerSwitch.state, generation: [secondDarkGeneration, drawer._generation]}));
        check('settings-drawer: second Dark theme Space retains row focus and query',
            global.stage.key_focus === dark && drawer._entry.get_text() === 'dark theme' &&
            drawer.isOpen && prefsCalls === 0);

        settings.set_boolean('app-icon-circles', false);
        settings.set_boolean('themed-icons', true);
        const themed = await search('themed icons', 'themed-icons');
        if (!themed?._drawerSwitch)
            return;
        check('settings-drawer: themed switch is insensitive but retains its on state without circles',
            !themed._drawerSwitchButton.reactive && themed._drawerSwitch.state);
        themed.grab_key_focus();
        await tapBouncerKey(Clutter.KEY_space);
        check('settings-drawer: Space on an insensitive switch preserves its key and the drawer',
            settings.get_boolean('themed-icons') && drawer.isOpen && prefsCalls === 0);
        settings.set_boolean('app-icon-circles', true);
        await until('requires changes enable the existing switch live', () => themed._drawerSwitchButton.reactive);
        await tapBouncerKey(Clutter.KEY_space);
        check('settings-drawer: themed switch toggles after its requirement turns on',
            !settings.get_boolean('themed-icons') && !themed._drawerSwitch.state);
        const login = await search('login screen', 'show-on-login-screen');
        check('settings-drawer: key-null login-screen result has no switch', !!login && !login._drawerSwitch);

        let position = await search('taskbar position', 'taskbar-position');
        if (!position?._drawerChoiceButton)
            return;
        check('settings-drawer: taskbar position pill exposes combo-box semantics and natural label width',
            position._drawerChoiceButton.accessible_role === Atk.Role.COMBO_BOX &&
            position._drawerChoiceButton.accessible_name === 'Taskbar position' &&
            position._drawerChoiceButton.accessible_description === position._drawerChoiceLabel.text &&
            position._drawerChoiceLabel.width >= position._drawerChoiceLabel.get_preferred_width(-1)[1]);
        await click(position._drawerChoiceButton);
        if (!await until('taskbar position pill opens its popup', () =>
            position._menu?.isOpen && position._menu.actor.mapped && position._menuShowing && drawer._menuButton === position))
            return;
        const nextPosition = settings.get_string('taskbar-position') === 'left' ? 'bottom' : 'left';
        const nextLabel = nextPosition === 'left' ? 'Left' : 'Bottom';
        const positionItem = position._menu._getMenuItems().find(item => item.label.text === nextLabel);
        await click(positionItem);
        // Spec 65 Rev 2 accepts closing the drawer when its taskbar anchor moves.
        await until('taskbar position menu writes the key and closes the drawer', () =>
            settings.get_string('taskbar-position') === nextPosition && !drawer.isOpen &&
            !drawer.isAnimating && !drawer._menuButton);
        check('settings-drawer: taskbar position choice opens no preferences', prefsCalls === 0);
        if (!await openDrawer())
            return;
        position = await search('taskbar position', 'taskbar-position');
        if (!position?._drawerChoiceButton)
            return;
        check('settings-drawer: taskbar position pill retains the chosen value', position._drawerChoiceLabel.text === nextLabel);
        position.grab_key_focus();
        await tapBouncerKey(Clutter.KEY_space);
        await until('Space focuses the current taskbar position item', () =>
            position._menu?.isOpen && global.stage.key_focus ===
                position._menu._getMenuItems().find(item => item.label.text === nextLabel));
        await tapBouncerKey(Clutter.KEY_Escape);
        await until('Escape closes only the choice menu and returns to the row', () =>
            !position._menuShowing && !drawer._menuButton && drawer.isOpen && global.stage.key_focus === position);

        settings.set_boolean('dynamic-color-enabled', false);
        settings.set_string('dynamic-color-contrast', 'high');
        const contrast = await search('contrast', 'color-contrast');
        if (!contrast?._drawerChoiceButton)
            return;
        check('settings-drawer: contrast is insensitive with wallpaper colors off and retains its value',
            !contrast._drawerChoiceButton.reactive && contrast._drawerChoiceLabel.text === 'High');
        contrast.grab_key_focus();
        await tapBouncerKey(Clutter.KEY_space);
        check('settings-drawer: Space on insensitive contrast leaves the menu closed and key unchanged',
            !contrast._menu?.isOpen && settings.get_string('dynamic-color-contrast') === 'high' &&
            drawer.isOpen && prefsCalls === 0);
        settings.set_boolean('dynamic-color-enabled', true);
        await until('contrast follows its wallpaper colors requirement live', () => contrast._drawerChoiceButton.reactive);
        for (const key of ['taskbar-position', 'dynamic-color-enabled', 'dynamic-color-contrast']) {
            const value = saved.get(key);
            if (value) settings.set_value(key, value);
            else settings.reset(key);
        }
        if (!await openDrawer())
            return;

        await settingsDrawerSystemToggles(ext, drawer, check, click, until, () => prefsCalls);

        interfaceSettings.set_string('color-scheme', 'prefer-dark');
        const focusedCorners = await search('corners', 'rounded-screen-corners');
        if (!focusedCorners)
            return;
        focusedCorners.grab_key_focus();
        await wait(250);
        // Results can still be sliding or reflowing after a search settles; wait for two equal frames.
        for (let i = 0, lastPlace = ''; i < 60; i++) {
            await paintFrame();
            const place = JSON.stringify([focusedCorners.get_transformed_position(), focusedCorners.get_transformed_size(),
                focusedCorners._drawerSwitchButton.get_transformed_position()]);
            if (place === lastPlace)
                break;
            lastPlace = place;
        }
        const [switchX, switchY] = focusedCorners._drawerSwitchButton.get_transformed_position();
        const [switchWidth, switchHeight] = focusedCorners._drawerSwitchButton.get_transformed_size();
        const text = focusedCorners.child.get_child_at_index(1);
        const [textX] = text.get_transformed_position();
        const [textWidth] = text.get_transformed_size();
        const [rowX, rowY] = focusedCorners.get_transformed_position();
        const [rowWidth, rowHeight] = focusedCorners.get_transformed_size();
        const rtl = focusedCorners.get_text_direction() === Clutter.TextDirection.RTL;
        check('settings-drawer: text ends before the centered trailing switch',
            (rtl ? switchX + switchWidth <= textX : textX + textWidth <= switchX) &&
            switchX >= rowX && switchX + switchWidth <= rowX + rowWidth &&
            Math.abs(switchY + switchHeight / 2 - rowY - rowHeight / 2) <= 1,
        {textX, textWidth, switchX, switchY, switchWidth, switchHeight, rowX, rowY, rowWidth, rowHeight, rtl});
        check('settings-drawer: all switch interactions keep preferences closed', prefsCalls === 0 && drawer.isOpen);
        if (mode === 'shots') {
            check('settings-drawer: switch screenshot uses scale 1.667 with the row focused',
                !!restoreScale && Math.abs(restoreScale.scale - 1.667) < 0.01 && global.stage.key_focus === focusedCorners);
            await until('switch screenshot uses dark shell style', () =>
                !isLightShell() && drawer._panel.has_style_class_name('andromeda-drawer-light') === wantsLightClass());
            await shot('settings-drawer-search', drawer._panel);
            await shot('settings-drawer-switches', drawer._panel);
        }

        existingWindows = new Set(global.display.list_all_windows());
        prefsStarted = GLib.get_monotonic_time();
        // Record what reaches the row, so an intermittent missed click explains itself.
        const textClick = [];
        const gesture = focusedCorners.get_actions()[0];
        let heldThroughRefresh = false;
        const textClickIds = [[focusedCorners, focusedCorners.connect('event', (_actor, event) => {
            if (event.type() !== Clutter.EventType.MOTION)
                textClick.push(`event ${event.type()}`);
            return Clutter.EVENT_PROPAGATE;
        })], [focusedCorners, focusedCorners.connect('clicked', (_button, which) => textClick.push(`clicked ${which}`))],
        [focusedCorners, focusedCorners.connect('notify::pressed', () => {
            if (focusedCorners.pressed) {
                // A late provider reply can arrive between the real press and release.
                drawer._renderResults();
                heldThroughRefresh = drawer._resultsPending && focusedCorners.mapped && focusedCorners.pressed;
            }
        })],
        [gesture, gesture.connect('notify::state', () => textClick.push(`gesture ${gesture.state}`))]];
        textClick.push(`start gesture ${gesture.state} pressed ${focusedCorners.pressed}`);
        try {
            await click(() => drawer._resultRows.get(rowKey)?.child.get_child_at_index(1).get_first_child());
            // A stage paint after release can precede gesture recognition.
            await poll(() => prefsCalls > 0, 1000, 20);
        } finally {
            for (const [object, id] of textClickIds)
                object.disconnect(id);
        }
        check('settings-drawer: result stays pressed through a search refresh', heldThroughRefresh, textClick);
        check('settings-drawer: real pointer click on result text opens preferences', prefsCalls === 1, textClick);
        check('settings-drawer: result requests the Appearance row',
            prefsDestination === 'appearance/rounded-screen-corners');
        await until('activating the result closes the drawer', () => !drawer.isOpen && !drawer.isAnimating &&
            !drawer._actor.visible);
        if (!await until('preferences window belongs to Andromeda Settings', findPrefs, null, 30000))
            return;
        // window-created precedes the first Wayland buffer. Closing there can
        // discard the pending activation before Mutter can focus the window.
        const app = system.lookup_app(settingsId);
        const tracker = Shell.WindowTracker.get_default();
        await until('Shell tracks the mapped, focused Settings window as running', () =>
            prefsWindow.mapped && global.display.focus_window === prefsWindow &&
            tracker.get_window_app(prefsWindow) === app && app.state === Shell.AppState.RUNNING,
        () => ({mapped: prefsWindow.mapped, focused: global.display.focus_window === prefsWindow,
            tracked: tracker.get_window_app(prefsWindow)?.get_id(), state: app.state}));
        const titleMatches = await poll(() => prefsWindow.get_title() === 'Andromeda Settings', 6000, 50);
        log(`settings-drawer: preferences title=${JSON.stringify(prefsWindow.get_title())}`);
        check('settings-drawer: preferences title is Andromeda Settings', titleMatches);
        await until('preferences consumes prefs-initial-page', () => settings.get_string('prefs-initial-page') === '',
            () => ({value: settings.get_string('prefs-initial-page')}));
        await until('taskbar groups the running window under Andromeda Settings', () => {
            const button = buttonFor(settingsId);
            return button?._runningState === 'running' && button._indicator.visible && button._windows.has(prefsWindow);
        }, taskbarDetails);
        await until('taskbar has no Extensions button', () => taskbar._bars.every(bar => !bar.buttons.has(extensionsId)),
            taskbarDetails);
        if (mode === 'shots') {
            await until('preferences window motion settles', () => windowMotionDone(prefsWindow));
            await until('taskbar is visible beside preferences', () => {
                const bar = taskbar._bars[Main.layoutManager.primaryIndex];
                return bar.mapped && bar.opacity === 255 && bar.translation_x === 0 && bar.translation_y === 0;
            });
            await paintFrame();
            await shot('settings-drawer-taskbar', global.stage, 0);
        }
        check('settings-drawer: preferences window becomes unmanaged', await closePrefs());
        await until('Settings stops after close', () => app.state === Shell.AppState.STOPPED);
        await until('unpinned Settings button disappears', () => taskbar._bars.every(bar => !bar.buttons.has(settingsId)),
            taskbarDetails);
    } finally {
        ext.stateObj._features.get('app-drawer')?.close(false);
        Main.overview.hide();
        let closed = false;
        try {
            closed = await closePrefs();
        } finally {
            ext.stateObj.openPreferences = openPreferences;
            if (pointer) {
                pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
                await wait(50);
                pointer.run_dispose();
            }
            if (unmanagedId)
                prefsWindow.disconnect(unmanagedId);
            if (savedColorScheme) interfaceSettings.set_value('color-scheme', savedColorScheme);
            else interfaceSettings.reset('color-scheme');
            // Manual theme changes also record a schedule override; restore it after that signal.
            await paintFrame();
            for (const [key, value] of saved) {
                if (value) settings.set_value(key, value);
                else settings.reset(key);
            }
            await featureReady(ext);
            await paintFrame();
            await restoreScale?.();
        }
        check('settings-drawer: cleanup closes preferences', closed);
    }
}

async function settingsIconTint(ext, check) {
    const settings = ext.stateObj._settings;
    const saved = new Map(['taskbar-always-show',
        'dynamic-color-enabled', 'dynamic-color-apps', 'dynamic-color-style', 'dynamic-color-apps-style']
        .map(key => [key, settings.get_user_value(key)]));
    const {default: GioUnix} = await import('gi://GioUnix');
    const {ABOUT_ICON_PATH, SETTINGS_ICON_PATH} = await import(`file://${ext.path}/lib/appColorIcons.js`);
    const {ABOUT_COMPUTER_DESKTOP_ID} = await import(`file://${ext.path}/lib/settingsDesktopEntry.js`);
    const data = Gio.File.new_for_path(GLib.get_user_data_dir());
    const aboutEntry = data.resolve_relative_path(`applications/${ABOUT_COMPUTER_DESKTOP_ID}`);
    const read = source => new TextDecoder().decode(source.load_contents(null)[1]);
    const feature = () => ext.stateObj._features.get('dynamic-color');
    const disable = async () => {
        const current = feature();
        settings.set_boolean('dynamic-color-enabled', false);
        // Teardown stays on the color write queue through the stock icon theme restore.
        await current?.whenIdle();
    };
    const sample = async (texture, [svgX, svgY]) => {
        const stream = Gio.MemoryOutputStream.new_resizable();
        try {
            const pixbuf = await Shell.Screenshot.composite_to_stream(texture, 0, 0,
                texture.get_width(), texture.get_height(), 1, null, 0, 0, 1, stream);
            const x = Math.floor(pixbuf.width * svgX / 108);
            const y = Math.floor(pixbuf.height * svgY / 108);
            const offset = y * pixbuf.rowstride + x * pixbuf.n_channels;
            return [...pixbuf.get_pixels().slice(offset, offset + 3)].join(',');
        } finally {
            stream.close(null);
        }
    };
    const sampleIcon = async ({getIcon, file, point}, matches = () => true) => {
        const deadline = GLib.get_monotonic_time() + 3000000;
        let pixel = null;
        do {
            await paintFrame();
            const icon = getIcon();
            if (!icon?.mapped)
                continue;
            const image = icon.get_first_child();
            const texture = image?.mapped && image.content?.get_texture?.();
            const gicon = icon.gicon;
            if (!texture || !(gicon instanceof Gio.FileIcon) || !gicon.get_file().equal(file))
                continue;
            pixel = await sample(texture, point);
            if (matches(pixel))
                break;
        } while (GLib.get_monotonic_time() < deadline);
        return pixel;
    };
    // Search providers started by the drawer search share the probe's keyfile and can write a stale copy of it
    // back over the keys set below, which turns dynamic color off again.
    const searchSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.search-providers'});
    const savedExternal = searchSettings.get_user_value('disable-external');
    let drawer, aboutIcon;
    try {
        searchSettings.set_boolean('disable-external', true);
        await disable();
        settings.set_boolean('taskbar-always-show', true);
        const taskbar = await featureReady(ext, 'taskbar');
        drawer = await featureReady(ext, 'app-drawer');
        const launcher = () => taskbar._bars[Main.layoutManager.primaryIndex]?.launcher;
        const launcherReady = await poll(() => !taskbar._rebuildLater && launcher()?.mapped, 6000, 50);
        check('settings icon tint: the drawer launcher is mapped', launcherReady);
        if (!launcherReady)
            return;
        drawer.open(launcher());
        drawer._entry.grab_key_focus();
        drawer._entry.set_text('corners');
        const settingsIcon = () => drawer._resultRows.get('andromeda-settings:rounded-screen-corners')
            ?.get_child()?.get_first_child()?.get_child();
        const entryReady = await poll(() => aboutEntry.query_exists(null), 6000, 50);
        check('settings icon tint: the About desktop entry is installed', entryReady);
        if (!entryReady)
            return;
        // About is hidden from the drawer. Load the installed entry's GIcon into a Shell texture.
        const aboutInfo = GioUnix.DesktopAppInfo.new_from_filename(aboutEntry.get_path());
        check('settings icon tint: About has a desktop entry icon', !!aboutInfo?.get_icon());
        if (!aboutInfo?.get_icon())
            return;
        aboutIcon = new St.Icon({gicon: aboutInfo.get_icon(), icon_size: 48, x: 24, y: 72});
        Main.uiGroup.add_child(aboutIcon);
        const icons = [
            ['Settings drawer result', SETTINGS_ICON_PATH, settingsIcon, [50, 39]],
            ['About desktop entry', ABOUT_ICON_PATH, () => aboutIcon, [54, 40]],
        ].map(([label, path, getIcon, point]) => {
            const file = data.resolve_relative_path(path);
            const stock = read(Gio.File.new_for_path(`${ext.path}/icons/${file.get_basename()}`));
            // Spec 19 Rev 17: both icons stay stock with dynamic color on.
            return {label, getIcon, file, stock, point, tinted: false};
        });
        const hexColors = text => text.match(/(?<![\w-])#[\da-f]{6}(?![\w-])/gi)?.map(color => color.toLowerCase()) ?? [];
        // Each sampled point is a flat stock color, so the file on disk gives the pixel its texture must show.
        // A texture that is only different from the last one can still be one apply behind.
        const filePixel = ({file, stock, stockPixel}) => {
            const hex = `#${stockPixel.split(',').map(value => Number(value).toString(16).padStart(2, '0')).join('')}`;
            const color = hexColors(read(file))[hexColors(stock).indexOf(hex)];
            return color ? [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16)).join(',') : null;
        };
        await Promise.all(icons.map(async entry => {
            const {label, file, stock} = entry;
            entry.stockPixel = await sampleIcon(entry);
            check(`settings icon tint: ${label} shows the stock texture from its stable file`,
                entry.stockPixel !== null && read(file) === stock, {stockPixel: entry.stockPixel});
        }));
        if (icons.some(({stockPixel}) => stockPixel === null))
            return;
        settings.set_boolean('dynamic-color-apps', true);
        settings.set_string('dynamic-color-style', 'custom');
        settings.set_boolean('dynamic-color-enabled', true);
        const current = await featureReady(ext, 'dynamic-color');
        const settled = async () => {
            await current.whenIdle();
            if (!await poll(() => !current._appReload && !current._appReloadPending, 3000, 16))
                throw new Error('Timed out waiting for the icon theme reload');
        };
        await settled();
        const apply = async (style, seed) => {
            settings.set_string('dynamic-color-apps-style', style);
            current._seed = seed;
            current._queueApply();
            await settled();
            await Promise.all(icons.map(async entry => {
                const {label, file, stock, stockPixel, tinted, previousSvg = stock, previousPixel = stockPixel} = entry;
                const svg = read(file);
                const expectedPixel = tinted ? filePixel(entry) : stockPixel;
                const pixel = await sampleIcon(entry, value => value === expectedPixel);
                const expectedChange = tinted ? svg !== previousSvg && pixel !== previousPixel : svg === stock;
                check(`settings icon tint: ${label} ${tinted ? 'follows' : 'stays stock with'} ${style}`,
                    expectedChange && pixel !== null && pixel === expectedPixel, {previousPixel, expectedPixel, pixel});
                entry.previousSvg = svg;
                entry.previousPixel = pixel;
            }));
        };
        await apply('standard', 0xff327f0e);
        await apply('vivid', 0xffa54313);
        // The same seed keeps the Shell's colors, so no restyle reloads the icon here.
        await apply('neutral', 0xffa54313);
        await disable();
        await Promise.all(icons.map(async entry => {
            const {label, file, stock, stockPixel} = entry;
            check(`settings icon tint: disabling dynamic color restores the bundled ${label} SVG bytes`, read(file) === stock);
            const restoredPixel = await sampleIcon(entry, pixel => pixel === stockPixel);
            check(`settings icon tint: disabling dynamic color shows the stock ${label} texture`,
                restoredPixel === stockPixel, {stockPixel, restoredPixel});
        }));
    } finally {
        aboutIcon?.destroy();
        drawer?.close(false);
        for (const [key, value] of saved) {
            if (value) settings.set_value(key, value);
            else settings.reset(key);
        }
        if (savedExternal) searchSettings.set_value('disable-external', savedExternal);
        else searchSettings.reset('disable-external');
        await featureReady(ext);
        const current = feature();
        current?._extract();
        await current?.whenIdle();
    }
}

async function settingsDrawerSystemToggles(ext, drawer, check, click, until, prefsCalls) {
    const qs = Main.panel.statusArea.quickSettings;
    const editor = ext.stateObj._features.get('quick-settings')?._edit;
    check('settings-drawer: system tiles share the lazy watcher and native visibility helper',
        !!drawer._tileWatch && !!editor?.isNativelyVisible);
    if (!drawer._tileWatch || !editor)
        return;
    // Exercise real St signals and input without changing radios or notification settings.
    const Bluetooth = GObject.registerClass({GTypeName: 'AndromedaProbeSettingsBluetooth'},
        class BluetoothToggle extends QuickToggle {});
    const Quiet = GObject.registerClass({GTypeName: 'AndromedaProbeSettingsQuiet'},
        class DoNotDisturbToggle extends QuickToggle {});
    const Awake = GObject.registerClass({GTypeName: 'AndromedaProbeSettingsAwake'},
        class KeepDisplayOnToggle extends QuickToggle {});
    const fixtures = [new Bluetooth({title: 'Bluetooth', subtitle: 'Probe headphones',
        icon_name: 'bluetooth-active-symbolic'}),
    new Quiet({title: 'Do Not Disturb', icon_name: 'notifications-disabled-symbolic', toggle_mode: true}),
    new Awake({title: 'Keep display on', icon_name: 'display-brightness-symbolic'})];
    const ids = ['bluetooth', 'dnd', 'keep-display-on'];
    const liveFixtures = new Set(fixtures);
    for (const actor of fixtures)
        actor.connectObject('destroy', () => liveFixtures.delete(actor), drawer._actor);
    const source = drawer._tileWatch.source;
    const stock = [...source.tiles].filter(([, id]) => ids.includes(id)).map(([actor]) => actor);
    const savedLayout = ext.stateObj._settings.get_user_value('qs-tiles');
    const savedOpen = drawer._openQuickSetting;
    const initialPrefs = prefsCalls();
    let launchedPanel = null;
    const search = async (query, id) => {
        drawer._entry.grab_key_focus();
        drawer._entry.set_text(query);
        const key = `quick-settings:${id}`;
        if (!await until(`${query} system search settles`, () => drawer.isOpen && drawer._resultRows.get(key)?.mapped &&
            !drawer._searchTimeoutId && !drawer._searchTimeline && !drawer._searchIdleId && !drawer._resultsRenderId,
        () => ({open: drawer.isOpen, drawerMapped: drawer._actor.mapped,
            rowMapped: drawer._resultRows.get(key)?.mapped, rows: [...drawer._resultRows.keys()]})))
            return null;
        await paintFrame();
        return drawer._resultRows.get(key);
    };
    const reopen = async () => {
        drawer.open(ext.stateObj._features.get('taskbar')._bars[Main.layoutManager.primaryIndex].launcher);
        await until('system activation drawer reopens', () => drawer.isOpen && !drawer.isAnimating);
    };
    try {
        for (const actor of stock) source.remove(actor);
        for (const actor of fixtures) {
            actor._probeClicks = [];
            actor.connectObject('clicked', (_actor, button) => {
                actor._probeClicks.push(button);
                if (!actor.toggle_mode)
                    actor.checked = !actor.checked;
            }, drawer._actor);
            qs.menu.addItem(actor);
        }
        await until('fake tiles reach the watcher and native visibility records', () =>
            fixtures.every(actor => source.tiles.has(actor) && editor._records.has(actor)));
        check('settings-drawer: fake tile constructor names resolve to stable ids',
            fixtures.every((actor, i) => source.tiles.get(actor) === ids[i]));
        editor.remove('bluetooth');
        await until('removed QS tile stays searchable through native availability', () =>
            !fixtures[0].visible && editor.isNativelyVisible(fixtures[0]));
        let bluetooth = await search('bluetooth', 'bluetooth');
        if (!bluetooth?._drawerSwitch)
            return;
        check('settings-drawer: system title, subtitle, switch and accessible role',
            bluetooth.accessible_name === 'Bluetooth, Quick Settings · Probe headphones' &&
            !bluetooth._drawerSwitch.state && bluetooth.accessible_role === Atk.Role.TOGGLE_BUTTON &&
            bluetooth._drawerSwitchButton.accessible_role === Atk.Role.TOGGLE_BUTTON);
        await click(() => drawer._resultRows.get('quick-settings:bluetooth')?._drawerSwitchButton);
        bluetooth = drawer._resultRows.get('quick-settings:bluetooth');
        await until('Bluetooth pointer switch runs the native clicked handler', () =>
            fixtures[0].checked && bluetooth._drawerSwitch.state);
        bluetooth.grab_key_focus();
        await tapBouncerKey(Clutter.KEY_space);
        check('settings-drawer: Bluetooth Space flips back without replacing the row',
            !fixtures[0].checked && !bluetooth._drawerSwitch.state &&
            drawer._resultRows.get('quick-settings:bluetooth') === bluetooth && global.stage.key_focus === bluetooth &&
            fixtures[0]._probeClicks.join() === '0,0' && drawer.isOpen && prefsCalls() === initialPrefs);
        fixtures[0].checked = true;
        await until('external tile change updates switch and CHECKED accessibility', () =>
            bluetooth._drawerSwitch.state &&
            bluetooth._drawerSwitchButton.get_accessible().ref_state_set().contains_state(Atk.StateType.CHECKED));
        fixtures[0].reactive = false;
        await until('system switch follows native sensitivity', () => !bluetooth._drawerSwitchButton.reactive);
        await tapBouncerKey(Clutter.KEY_space);
        check('settings-drawer: insensitive system switch ignores Space', fixtures[0]._probeClicks.length === 2);
        fixtures[0].reactive = true;
        fixtures[0].subtitle = 'Probe speaker';
        await until('tile subtitle refreshes the result on idle', () =>
            drawer._resultRows.get('quick-settings:bluetooth')?.accessible_name ===
                'Bluetooth, Quick Settings · Probe speaker');
        bluetooth = drawer._resultRows.get('quick-settings:bluetooth');
        const icon = bluetooth.child.get_first_child().child;
        fixtures[0].gicon = new Gio.ThemedIcon({name: 'bluetooth-disabled-symbolic'});
        await until('system result follows the native gicon', () => icon.gicon?.equal(fixtures[0].gicon));
        fixtures[0].gicon = null;
        fixtures[0].icon_name = 'bluetooth-active-symbolic';
        await until('system result follows icon-name after gicon clears', () => icon.icon_name === fixtures[0].icon_name);
        // A native service disappearance updates record.visible before the drawer's idle.
        fixtures[0].visible = true;
        fixtures[0].visible = false;
        await until('natively unavailable system tile disappears', () =>
            !editor.isNativelyVisible(fixtures[0]) && !drawer._resultRows.has('quick-settings:bluetooth'));
        fixtures[0].visible = true;
        bluetooth = await search('headphones', 'bluetooth');
        if (!bluetooth)
            return;
        const providerId = 'org.gnome.Settings.desktop';
        const previousProvider = drawer._providerResults.get(providerId);
        const metas = [{id: 'bluetooth', name: 'bLuEtOoTh'}];
        drawer._providerResults.set(providerId, {metas, index: drawer._indexSettingsMetas(metas)});
        drawer._terms = ['bluetooth'];
        const matched = drawer._matchSettings();
        check('settings-drawer: system panel result dedupes the native provider and caps at three',
            matched.length <= 3 && matched[0]?.quickSetting?.id === 'bluetooth' &&
            !matched.some(meta => !meta.quickSetting && meta.id === 'bluetooth'));
        if (previousProvider) drawer._providerResults.set(providerId, previousProvider);
        else drawer._providerResults.delete(providerId);

        let quiet = await search('do not disturb', 'dnd');
        if (!quiet?._drawerSwitch)
            return;
        await click(() => drawer._resultRows.get('quick-settings:dnd')?._drawerSwitchButton);
        quiet = drawer._resultRows.get('quick-settings:dnd');
        await until('Do Not Disturb pointer switch flips the toggle-mode tile', () =>
            fixtures[1].checked && quiet._drawerSwitch.state);
        quiet.grab_key_focus();
        await tapBouncerKey(Clutter.KEY_space);
        check('settings-drawer: Do Not Disturb pointer and Space flip both ways',
            fixtures[1]._probeClicks.join() === '0,0' && !fixtures[1].checked && !quiet._drawerSwitch.state &&
            quiet.accessible_name === 'Do Not Disturb, Quick Settings' && drawer.isOpen && prefsCalls() === initialPrefs);
        if (mode === 'shots')
            await shot('settings-drawer-system-toggles', drawer._panel);
        drawer._openQuickSetting = panel => { launchedPanel = panel; };
        await tapBouncerKey(Clutter.KEY_Return);
        check('settings-drawer: Enter on system row closes drawer and selects its panel',
            !drawer.isOpen && launchedPanel === 'notifications' && prefsCalls() === initialPrefs);
        await until('system row activation closes the drawer', () => !drawer.isAnimating);
        await reopen();
        const awake = await search('caffeine', 'keep-display-on');
        if (!awake)
            return;
        drawer._openQuickSetting = savedOpen;
        awake._drawerActivate();
        await until('panel-less system result opens Quick Settings and closes the drawer', () =>
            !drawer.isOpen && qs.menu.isOpen);
        qs.menu.close();
        await until('Quick Settings fallback finishes unmapping', () => !qs.menu._boxPointer.visible);
        await reopen();
        await search('bluetooth', 'bluetooth');
        fixtures[0].destroy();
        await until('destroyed system actor removes its row on idle', () =>
            !source.tiles.has(fixtures[0]) && !drawer._resultRows.has('quick-settings:bluetooth'));
    } finally {
        drawer._openQuickSetting = savedOpen;
        for (const actor of liveFixtures) actor.destroy();
        for (const actor of stock) source.add(actor);
        // Flush the edit first so restoring an unset key also resets its in-memory layout.
        editor._flush();
        if (savedLayout) ext.stateObj._settings.set_value('qs-tiles', savedLayout);
        else ext.stateObj._settings.reset('qs-tiles');
        await paintFrame();
        if (!drawer.isOpen) await reopen();
    }
}

export {settingsDrawer, settingsIconTint};

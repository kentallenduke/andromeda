import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {QuickSlider} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    ProbeVolumeSlider,
    disableFeatures,
    featureReady,
    paintFrame,
    poll,
    qsPointerDevice,
    shot,
    tapBouncerKey,
    wait,
} from '../common.js';

async function qsQuickNote(ext, check) {
    const feature = ext.stateObj._features.get('quick-settings');
    if (Main.sessionMode.currentMode !== 'user') {
        check('quick-note: hidden outside user mode', !feature?._quickNote);
        return;
    }
    const qs = Main.panel.statusArea.quickSettings.menu;
    const settings = ext.stateObj.getSettings();
    const desktop = ext.stateObj._features.get('desktop');
    const {desktopStore} = await import(`file://${ext.path}/lib/desktopStore.js`);
    const {widgetDefinition} = await import(`file://${ext.path}/lib/desktopWidgets.js`);
    const store = await desktopStore().load();
    const saved = {items: store.items, hidden: store.quickNote, first: store._noteItem,
        layout: settings.get_string('qs-tiles'), widgets: settings.get_boolean('desktop-widgets-enabled')};
    const note = feature._quickNote;
    const read = () => JSON.parse(new TextDecoder().decode(store.file.load_contents(null)[1]));
    const open = async () => {
        qs.open({animate: false});
        // Let QS establish its grab before simulating activation. This also
        // crosses the desktop editor's deferred focus-out on the reopen path.
        await paintFrame();
        if (!qs.isOpen || !qs.actor.mapped)
            throw new Error('Quick note fixture could not open Quick Settings');
        note.tile.emit('clicked', 1);
        const focused = () => {
            const text = note.editor.entry.clutter_text;
            return !qs.isOpen && !qs.actor.mapped && !note.tile.menu && note._open &&
                note._card.mapped && note._card.opacity === 255 && text.has_key_focus() && text.editable;
        };
        check('quick-note: floating card replaces QS and focuses input', await poll(focused, 1000),
            {qsOpen: qs.isOpen, qsMapped: qs.actor.mapped, open: note._open, mapped: note._card.mapped,
                opacity: note._card.opacity, focus: String(global.stage.get_key_focus()),
                editable: note.editor.entry.clutter_text.editable});
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryMonitor.index);
        const rtl = note.tile.get_text_direction() === Clutter.TextDirection.RTL;
        check('quick-note: primary work area top corner', note._bounds.y === area.y + 16 * scale &&
            (rtl ? note._bounds.x === area.x + 16 * scale
                : note._bounds.x + note._bounds.width === area.x + area.width - 16 * scale));
        const sameInk = (a, b) => ['red', 'green', 'blue', 'alpha'].every(channel => a[channel] === b[channel]);
        check('quick-note: desktop note surface and ink', sameInk(
            note.editor.entry.get_theme_node().get_foreground_color(), note.editor.get_theme_node().get_foreground_color()) &&
            note.editor.get_theme_node().get_background_color().alpha === 255);
    };
    try {
        qs.close({animate: false});
        settings.set_string('qs-tiles', '');
        settings.set_boolean('desktop-widgets-enabled', true);
        await wait(250);
        check('quick-note: action tile present by default', !!note?.tile.visible && !note.tile.toggleMode &&
            !note.tile.checked && feature._edit._layout.order.some(e => e.id === 'quick-note'));
        check('quick-note: correct symbolic file', note.tile.gicon instanceof Gio.FileIcon &&
            note.tile.gicon.get_file().get_basename() === 'andromeda-quick-note-symbolic.svg');
        qs.open({animate: false});
        feature._edit.enter();
        await wait(650);
        const utilities = feature._edit._available.get_children().find(section =>
            section.get_first_child().get_children().some(child => child.text === 'Utilities'));
        check('quick-note: Utilities catalog and current preview', !!feature._edit._previews.get('quick-note') &&
            !!utilities?.get_children()[1].get_children().find(button => button.accessible_name === 'Add Quick note'));
        feature._edit.leave(false);
        note.close(false);
        qs.close({animate: false});
        await wait(250);

        // Exercise the actual add path, with no pre-existing Notes widget.
        store.items = [];
        store.changed();
        desktop._queueRender();
        await wait(150);
        await open();
        note.editor.entry.text = 'Shared quick note ✨\nSecond line';
        check('quick-note: one shared debounce', store.noteText() === note.editor.entry.text && !!store._timeout);
        note.close(false);
        qs.close({animate: false});
        await wait(300);
        check('quick-note: close flushes hidden UTF-8 text', read().quickNote === 'Shared quick note ✨\nSecond line');
        await open();
        check('quick-note: close/reopen retains text', note.editor.entry.text === 'Shared quick note ✨\nSecond line');
        await shot('qs-quick-note', note._card);
        note.close(false);
        qs.close({animate: false});
        await wait(250);
        check('quick-note: add Notes widget', desktop.addWidget(widgetDefinition('note')));
        await wait(650);
        const item = store.items.find(value => value.kind === 'note');
        const widget = desktop._actors.get(item)?._content;
        check('quick-note: next desktop widget adopts hidden text', widget?.entry.text === 'Shared quick note ✨\nSecond line');
        await open();
        note.editor.entry.text = 'Typed in Quick note\nShared immediately';
        check('quick-note: floating edits appear in desktop widget live', widget.entry.text === note.editor.entry.text);
        const entry = note.editor.entry;
        entry.clutter_text.cursor_position = 3;
        entry.clutter_text.selection_bound = 3;
        widget.entry.text = 'Desktop edit while Quick note has focus';
        check('quick-note: remote edit retains card editor and focus, rebases cursor', note.editor.entry === entry &&
            entry.clutter_text.has_key_focus() &&
            // Clutter's -1 cursor is the end of the text.
            [-1, [...entry.text].length].includes(entry.clutter_text.cursor_position) &&
            entry.text === widget.entry.text && note.tile.subtitle === widget.entry.text,
            JSON.stringify({same: note.editor.entry === entry, focus: entry.clutter_text.has_key_focus(),
                cursor: entry.clutter_text.cursor_position, length: [...entry.text].length, text: entry.text,
                widget: widget.entry.text, subtitle: note.tile.subtitle}));
        note.close(false);
        qs.close({animate: false});
        await wait(250);
        widget.beginEditing();
        widget.entry.text = 'Typed in desktop\nSecond line';
        widget.endEditing();
        check('quick-note: desktop edits update subtitle', note.tile.subtitle === 'Typed in desktop');
        await open();
        check('quick-note: desktop edits update floating editor', entry.text === widget.entry.text);
        entry.text = '';
        note.close(false);
        await wait(250);
        check('quick-note: card dismissal flushes empty text', read().items.find(value => value.kind === 'note').config.text === '' &&
            note.tile.subtitle === 'Take a note…' && !entry.clutter_text.editable);
        await open();
        entry.text = 'Escape flush';
        await tapBouncerKey(Clutter.KEY_Escape);
        await wait(650);
        check('quick-note: Escape ends editing and flushes', !note._open &&
            read().items.find(value => value.kind === 'note').config.text === 'Escape flush');
        note.close(false);
        qs.close({animate: false});
        await wait(200);
        await desktop.remove(item);
        await wait(350);
        check('quick-note: last widget removal retains shared text', store.quickNote === 'Escape flush');
        desktop.disable();
        await open();
        entry.text = 'Saved without desktop UI';
        note.close(false);
        qs.close({animate: false});
        await wait(200);
        check('quick-note: saves while desktop feature is disabled', read().quickNote === 'Saved without desktop UI');
        desktop.enable();
        await desktop.ready;
    } finally {
        feature._edit.leave(false);
        note.close(false);
        qs.close({animate: false});
        await wait(250);
        if (desktop._enabled)
            desktop.disable();
        store.items = saved.items;
        store.quickNote = saved.hidden;
        store._noteItem = saved.first;
        store.changed();
        store.flush();
        settings.set_boolean('desktop-widgets-enabled', saved.widgets);
        settings.set_string('qs-tiles', saved.layout);
        desktop.enable();
        await desktop.ready;
    }
    let destroyed = false;
    note._card.connect('destroy', () => { destroyed = true; });
    // The shared store can also lose observers from other views during QS
    // teardown. Verify the subtitle and NotesWidget release their own watches.
    const editor = note.editor;
    const releaseSubtitle = note._unwatchNote, releaseEditor = editor._unwatch;
    const released = {subtitle: 0, editor: 0};
    note._unwatchNote = () => {
        released.subtitle++;
        releaseSubtitle();
    };
    editor._unwatch = () => {
        released.editor++;
        releaseEditor();
    };
    const observers = store._noteListeners.size;
    try {
        settings.set_boolean('quick-settings-enabled', false);
        await featureReady(ext);
        check('quick-note: disable destroys floating card and disconnects store observers',
            destroyed && released.subtitle === 1 && released.editor === 1 &&
            store._noteListeners.size <= observers - 2,
            {destroyed, released, before: observers, after: store._noteListeners.size});
    } finally {
        if (!destroyed) {
            note._unwatchNote = releaseSubtitle;
            editor._unwatch = releaseEditor;
        }
        settings.set_boolean('quick-settings-enabled', true);
        await featureReady(ext, 'quick-settings');
        await wait(250);
    }
}

async function qsContrast(ext, check) {
    if (Main.sessionMode.currentMode !== 'user')
        return;
    const feature = ext.stateObj._features.get('quick-settings');
    const settings = ext.stateObj.getSettings();
    const saved = settings.get_string('qs-tiles');
    const qs = Main.panel.statusArea.quickSettings.menu;
    try {
        qs.open({animate: false});
        feature._edit.add('high-contrast');
        if (feature._edit._layout.order.find(entry => entry.id === 'high-contrast')?.size === 'small')
            feature._edit.resize('high-contrast');
        await wait(250);
        const tile = feature._edit._owned.get('high-contrast');
        const info = St.IconTheme.new().lookup_by_gicon(tile.gicon, 24, St.IconLookupFlags.FORCE_SIZE);
        const path = info?.get_filename();
        check('contrast: tile icon resolves to real symbolic file', path?.endsWith('/andromeda-eye-contrast-symbolic.svg') &&
            Gio.File.new_for_path(path).query_exists(null));
        const image = GdkPixbuf.Pixbuf.new_from_file_at_scale(path, 24, 24, true);
        const bytes = image.get_pixels();
        const channels = image.n_channels;
        check('contrast: glyph has painted and empty pixels', channels === 4 &&
            bytes.some((value, i) => i % channels === 3 && value > 0) &&
            bytes.some((value, i) => i % channels === 3 && value === 0));
        await wait(500);
        await shot('qs-high-contrast-tile', qs._boxPointer);
    } finally {
        qs.close({animate: false});
        settings.set_string('qs-tiles', saved);
        await wait(250);
    }
}

async function panelMenuClicks(ext, check) {
    let restoreFeatures;
    const savedPointer = global.get_pointer().slice(0, 2);
    const qs = Main.panel.statusArea.quickSettings.menu;
    const manager = Main.panel.menuManager;
    const baseline = Main.modalCount;
    const activities = Main.panel.statusArea.activities;
    let dummyOpened = 0;
    const dummySignal = activities?.menu.connect('open-state-changed', (_menu, open) => {
        if (open)
            dummyOpened++;
    });
    const fixture = new PanelMenu.Button(0, 'Probe indicator');
    fixture.add_child(new St.Icon({icon_name: 'starred-symbolic', style_class: 'system-status-icon'}));
    fixture.menu.addMenuItem(new PopupMenu.PopupMenuItem('Probe item'));
    Main.panel.addToStatusArea('andromeda-probe-click-menu', fixture);
    const bell = ext.stateObj._features.get('notifications')?._panel;
    const date = bell ?? Main.panel.statusArea.dateMenu;
    const destination = date?.visible && date.reactive ? date : fixture;
    const pointer = qsPointerDevice();
    const actorInfo = actor => actor ? {type: actor.constructor.name, name: actor.name,
        label: actor.accessible_name, mapped: actor.mapped, reactive: actor.reactive} : null;
    const detail = () => ({qs: qs.isOpen, destination: destination.menu.isOpen, fixture: fixture.menu.isOpen,
        active: actorInfo(manager.activeMenu?.sourceActor), focus: actorInfo(global.stage.get_key_focus()),
        pointer: global.get_pointer().slice(0, 2),
        picked: actorInfo(global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...global.get_pointer().slice(0, 2))),
        destinationActor: actorInfo(destination), activities: !!activities?.menu.isOpen, dummyOpened,
        overview: Main.overview.visible, overviewAnimating: Main.overview.animationInProgress,
        modal: Main.modalCount, baseline,
        managers: [...ext.stateObj._features.get('pressed-pill')._managers.keys()].map(m => ({
            active: actorInfo(m.activeMenu?.sourceActor), grab: !!m._grab}))});
    const move = async actor => {
        const [x, y] = actor.get_transformed_position();
        const [w, h] = actor.get_transformed_size();
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x + w / 2, y + h / 2);
        await wait(150);
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x + w / 2, y + h / 2);
        await wait(150);
    };
    const click = async () => {
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await wait(30);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await wait(650);
    };
    try {
        restoreFeatures = disableFeatures(ext, ['taskbar', 'desk-label']);
        await featureReady(ext);
        qs.open({animate: false});
        await wait(250);
        await move(destination);
        check('panel menus: hover leaves QS open and tray closed', qs.isOpen && !destination.menu.isOpen, detail());
        await click();
        check('panel menus: one click switches QS to tray', !qs.isOpen && destination.menu.isOpen, detail());
        if (destination !== fixture) {
            await move(fixture);
            check('panel menus: third-party hover leaves tray open', destination.menu.isOpen && !fixture.menu.isOpen, detail());
            await click();
            check('panel menus: one click opens third-party indicator', fixture.menu.isOpen && !destination.menu.isOpen, detail());
        }
        fixture.menu.close({animate: false});
        qs.open({animate: false});
        await wait(250);
        // The status group starts on the left in RTL, so its neighbor is to the right.
        const rtl = Main.panel.get_text_direction() === Clutter.TextDirection.RTL;
        qs.actor.grab_key_focus();
        await tapBouncerKey(rtl ? Clutter.KEY_Right : Clutter.KEY_Left);
        await wait(650);
        const neighbor = manager.activeMenu;
        check(`panel menus: ${rtl ? 'Right' : 'Left'} switches to the neighboring source`, !!neighbor?.isOpen && neighbor !== qs, detail());
        // Opening from a key event navigates into the first child, whose Right
        // binding may expand a notification. Test panel navigation from the same
        // menu-surface focus used above for Left.
        neighbor?.actor.grab_key_focus();
        await tapBouncerKey(rtl ? Clutter.KEY_Left : Clutter.KEY_Right);
        await wait(650);
        check(`panel menus: ${rtl ? 'Left' : 'Right'} switches back to QS`, manager.activeMenu === qs && qs.isOpen, detail());
        if (activities?.visible && Main.sessionMode.hasOverview) {
            // Keep a failed keyboard assertion from changing the hover test's precondition.
            qs.open({animate: false});
            await wait(250);
            await move(activities);
            check('panel menus: Activities hover does not acquire a dummy grab', qs.isOpen &&
                !activities.menu.isOpen && !dummyOpened, detail());
            await click();
            check('panel menus: Activities click opens overview without dummy grab', !qs.isOpen &&
                Main.overview.visible && !dummyOpened && !(manager.activeMenu instanceof PopupMenu.PopupDummyMenu), detail());
            Main.overview.hide();
            // The overview releases its grab and restores its previous focus at
            // the end of the hide. Finish that handoff before opening QS again.
            const overviewClosed = await poll(() => !Main.overview.visible && !Main.overview.animationInProgress &&
                Main.modalCount === baseline && activities.mapped, 4000, 20);
            if (overviewClosed)
                qs.open({animate: false});
            const qsReady = overviewClosed && await poll(() => qs.isOpen && qs.actor.mapped &&
                manager.activeMenu === qs && !!manager._grab, 4000, 20);
            if (qsReady) {
                activities.grab_key_focus();
                await poll(() => !qs.isOpen && !manager.activeMenu && !manager._grab, 4000, 20);
                await paintFrame();
            }
            check('panel menus: Activities keyboard focus never opens a dummy grab', qsReady && !qs.isOpen &&
                !manager.activeMenu && !manager._grab && Main.modalCount === baseline &&
                global.stage.get_key_focus() === activities && !activities.menu.isOpen && !dummyOpened,
            {...detail(), overviewClosed, qsReady});
        }
        // Existing and dynamically registered extra top-bar managers are guarded too.
        const pill = ext.stateObj._features.get('pressed-pill');
        check('panel menus: all registered managers suppress hover', [...pill._managers.keys()].every(m =>
            m._checkHoveredMenu !== Object.getPrototypeOf(m)._checkHoveredMenu), detail());
    } finally {
        manager.activeMenu?.close({animate: false});
        Main.overview.hide();
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), ...savedPointer);
        await wait(650);
        const finalDetail = detail();
        if (dummySignal)
            activities.menu.disconnect(dummySignal);
        fixture.destroy();
        await restoreFeatures?.().catch(error => check('features come back after the step', false, [String(error)]));
        await featureReady(ext);
        check('panel menus: grabs released', Main.modalCount === baseline && !manager.activeMenu, finalDetail);
    }
}

async function qsSliderDrags(ext, check) {
    const feature = ext.stateObj._features.get('quick-settings');
    const qs = Main.panel.statusArea.quickSettings.menu;
    const savedPointer = global.get_pointer().slice(0, 2);
    const pointer = qsPointerDevice();
    const move = async (x, y) => {
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await wait(35);
        await paintFrame();
    };
    const button = state => pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
    const drag = async (slider, fill, thumb, late, label) => {
        const [x, y] = slider.get_transformed_position();
        const [width, height] = slider.get_transformed_size();
        await move(x + width * 0.2, y + height / 2);
        button(Clutter.ButtonState.PRESSED);
        await wait(60);
        check(`${label}: press jump eases once`, !!fill.get_transition('progress'));
        for (let step = 1; step <= 10; step++) {
            const px = x + width * (0.2 + step * 0.05);
            await move(px, y + height / 2);
            const [tx] = thumb.get_transformed_position();
            const [tw] = thumb.get_transformed_size();
            const [fx] = fill.get_transformed_position();
            const [fw] = fill.get_transformed_size();
            const gap = 6 * St.ThemeContext.get_for_stage(global.stage).scale_factor;
            check(`${label}: motion ${step} tracks pointer within 1px`, Math.abs(tx + tw / 2 - px) <= 1 &&
                Math.abs(fx + fw + gap - tx) <= 1 && !fill.get_transition('progress'), {px, thumb: tx + tw / 2});
            const value = slider.value;
            late(0.1 + step * 0.01);
            await paintFrame();
            const [after] = thumb.get_transformed_position();
            check(`${label}: late echo ${step} cannot move thumb`, slider.value === value && Math.abs(after - tx) <= 1);
        }
        const writes = slider._probeWriterCount?.();
        button(Clutter.ButtonState.RELEASED);
        await wait(400);
        check(`${label}: release applies latest backend value`, Math.abs(slider.value - 0.2) < 0.001);
        check(`${label}: release does not write backend value back`, slider._probeWriterCount?.() === writes);
    };
    try {
        for (const kind of ['brightness', 'volume']) {
            // Native QuickSlider and the real feature path, without a backlight or audio device.
            const SliderClass = kind === 'volume' ? ProbeVolumeSlider : QuickSlider;
            const item = new SliderClass({iconName: kind === 'volume' ? 'audio-volume-high-symbolic' : 'display-brightness-symbolic'});
            item.slider.value = 0.05;
            item.slider.accessible_name = `Probe ${kind}`;
            let writes = 0;
            const writer = item.slider.connect('notify::value', () => {
                if (kind !== 'brightness' || !item.slider._blockBrightnessAdjust)
                    writes++;
            });
            if (kind === 'volume')
                item._sliderChangedId = writer;
            item.slider._probeWriterCount = () => writes;
            qs.addItem(item, 2);
            try {
                qs.open({animate: false});
                await wait(500);
                const saved = feature._sliders.get(item);
                const layout = saved.overlay.layout_manager;
                await drag(item.slider, layout._fill, layout._thumb, value => {
                    if (kind === 'brightness') {
                        item.slider._blockBrightnessAdjust = true;
                        item.slider.value = value;
                        item.slider._blockBrightnessAdjust = false;
                    } else {
                        item.slider.value = value;
                    }
                }, `QS ${kind}`);
                qs.close({animate: false});
                await wait(250);
                // OSD owns another Slider but writes to the same native target. Stub only
                // the target lookup, then restore stock fields before leaving this fixture.
                const indicator = Main.panel.statusArea.quickSettings;
                const key = kind === 'volume' ? '_volumeOutput' : '_brightness';
                const original = indicator[key];
                indicator[key] = {quickSettingsItems: [item]};
                try {
                    const osds = ext.stateObj._features.get('osd');
                    osds.hideAll();
                    osds._windows[0]._clearContent();
                    const icon = new Gio.ThemedIcon({name: kind === 'volume'
                        ? 'audio-volume-high-symbolic' : 'display-brightness-symbolic'});
                    osds._windows[0].show(icon, null, 0.05, 1);
                    const osd = osds._windows[0];
                    check(`OSD ${kind}: native target enables interaction`, osd.slider.reactive,
                        {type: item.constructor.name, visible: item.visible, stream: !!item.stream});
                    osd.slider._probeWriterCount = () => writes;
                    await wait(500);
                    const overlay = osd.fill.get_parent();
                    await drag(osd.slider, osd.fill, overlay.layout_manager._thumb,
                        value => {
                            item.slider.value = value;
                            if (kind === 'volume')
                                item.emit('stream-updated');
                            osd.show(icon, null, value, 1);
                        }, `OSD ${kind}`);
                    if (kind === 'volume')
                        check('OSD volume: release restores stream drag state and notifies once',
                            !item._inDrag && item._volumeNotifications === 1,
                            {inDrag: item._inDrag, notifications: item._volumeNotifications});
                    osds.hideAll();
                } finally {
                    indicator[key] = original;
                }
            } finally {
                button(Clutter.ButtonState.RELEASED);
                qs.close({animate: false});
                await wait(200);
                item.destroy();
            }
        }
    } finally {
        button(Clutter.ButtonState.RELEASED);
        qs.close({animate: false});
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), ...savedPointer);
        await wait(100);
    }
}

export {panelMenuClicks, qsContrast, qsQuickNote, qsSliderDrags};

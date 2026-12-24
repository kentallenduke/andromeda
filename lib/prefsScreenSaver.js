import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import {BATTERY_CHOICES, DELAY_CHOICES, LOCK_DELAY_CHOICES, PLUGGED_IN_CHOICES, SCENE_GROUPS,
    batterySubtitle, choiceIndex, customTimeLabel, downloadStatus, folderLabel, isPhotoScene, screenOffSummary} from './prefsScreenSaverModel.js';
import {SaverPicture, ScreenSaverPreview, setSceneStill} from './prefsScreenSaverPreview.js';
import {startsAlone} from './screenSaver/policy.js';
import {needsPictures} from './screenSaver/sceneFiles.js';

const PREFIX = 'screen-saver-';
const RUN_TIME_SUBTITLE = 'How long the screen saver runs first';
let style;

function ensureStyle() {
    if (style)
        return;
    style = new Gtk.CssProvider();
    style.load_from_string(`
        list.andromeda-saver-list { background: none; box-shadow: none; }
        row.andromeda-saver-plain { padding: 0; min-height: 0; background: none; }
        row.andromeda-saver-folder { background: var(--card-bg-color); border-radius: 12px; }
        .andromeda-saver-preview { background: black; border-radius: 12px; }
        .andromeda-saver-preview button { min-height: 34px; padding: 0 16px; border-radius: 17px; color: white; background: rgba(20, 18, 28, .62); }
        .andromeda-saver-preview button:hover { background: rgba(20, 18, 28, .8); }
        .andromeda-saver-clock, .andromeda-saver-weather, .andromeda-saver-song {
            color: white; text-shadow: 0 1px 3px #000, 0 0 8px #000;
        }
        .andromeda-saver-clock { font-size: 1.5rem; font-variant-numeric: tabular-nums; }
        .andromeda-saver-weather { font-size: .65rem; }
        .andromeda-saver-song { font-size: .85rem; }
        .andromeda-saver-art { background: var(--card-bg-color); border-radius: 9px; }
        picture.andromeda-saver-art:disabled { opacity: .45; }
        checkbutton.andromeda-saver-tile > radio, checkbutton.andromeda-saver-tile > check {
            min-width: 0; min-height: 0; margin: 0; padding: 0; border: none;
            box-shadow: none; background: none; -gtk-icon-source: none; -gtk-icon-size: 0;
        }
        checkbutton.andromeda-saver-tile { padding: 0; border-spacing: 0; }
        flowboxchild.andromeda-saver-cell { padding: 0; }
        checkbutton.andromeda-saver-tile label { font-size: .9rem; }
        checkbutton.andromeda-saver-tile:checked overlay.andromeda-saver-art {
            outline: 3px solid var(--accent-bg-color); outline-offset: 2px;
        }
        checkbutton.andromeda-saver-tile:checked label { font-weight: bold; }
        .andromeda-saver-check { color: #222226; background: white; border-radius: 999px; padding: 3px; }
    `);
    Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), style, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
}

function plainRow(name, title, child = null) {
    const row = new Adw.PreferencesRow({name, title, child, activatable: false});
    row.add_css_class('andromeda-saver-plain');
    return row;
}

function unbox(row) {
    const list = row.get_parent();
    list.remove_css_class('boxed-list');
    list.add_css_class('andromeda-saver-list');
    list.show_separators = false;
}

function caption(text) {
    const label = new Gtk.Label({label: text, xalign: 0, wrap: true, margin_start: 2, margin_top: 4});
    label.add_css_class('dim-label');
    label.add_css_class('caption');
    return label;
}

function combo(name, title, subtitle, choices) {
    return new Adw.ComboRow({name: `${PREFIX}${name}`, title, subtitle,
        model: Gtk.StringList.new(choices.map(([, label]) => label))});
}

function idleRow(group) {
    const title = 'Not in use for';
    const label = new Gtk.Label({label: title, wrap: true, xalign: 0});
    group.update_property([Gtk.AccessibleProperty.LABEL], [title]);
    const line = new Adw.WrapBox({child_spacing: 12, line_spacing: 8,
        justify: Adw.JustifyMode.SPREAD, justify_last_line: true,
        margin_top: 8, margin_bottom: 8, margin_start: 12, margin_end: 12});
    line.append(label);
    line.append(group);
    return new Adw.PreferencesRow({name: `${PREFIX}delay`, title, child: line, activatable: false});
}

function pictureTiles(settings) {
    const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 12, margin_bottom: 14,
        accessible_role: Gtk.AccessibleRole.RADIO_GROUP});
    box.update_property([Gtk.AccessibleProperty.LABEL], ['Picture']);
    const tiles = [];
    const arrowStep = new Map([[Gdk.KEY_Left, -1], [Gdk.KEY_Up, -1], [Gdk.KEY_Right, 1], [Gdk.KEY_Down, 1]]);
    for (const [group, scenes] of SCENE_GROUPS) {
        const label = caption(group);
        label.add_css_class('heading');
        box.append(label);
        const grid = new Gtk.FlowBox({selection_mode: Gtk.SelectionMode.NONE, min_children_per_line: 2,
            max_children_per_line: 4, homogeneous: true, column_spacing: 10, row_spacing: 12, focusable: false,
            accessible_role: Gtk.AccessibleRole.PRESENTATION});
        box.append(grid);
        for (const [scene, title] of scenes) {
            const picture = new SaverPicture({aspectHeight: 10, naturalWidth: 122});
            const art = new Gtk.Overlay({child: picture});
            art.add_css_class('andromeda-saver-art');
            // Round the image itself as well as the fallback background.
            picture.add_css_class('andromeda-saver-art');
            const check = new Gtk.Image({icon_name: 'object-select-symbolic', pixel_size: 12,
                halign: Gtk.Align.END, valign: Gtk.Align.END, margin_end: 6, margin_bottom: 6,
                accessible_role: Gtk.AccessibleRole.PRESENTATION});
            check.add_css_class('andromeda-saver-check');
            art.add_overlay(check);

            const content = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 7, hexpand: true});
            content.append(art);
            content.append(new Gtk.Label({label: title, wrap: true, wrap_mode: Pango.WrapMode.WORD_CHAR,
                justify: Gtk.Justification.CENTER, accessible_role: Gtk.AccessibleRole.PRESENTATION}));
            const button = new Gtk.CheckButton({child: content, width_request: 102, valign: Gtk.Align.START,
                accessible_role: Gtk.AccessibleRole.RADIO});
            button.add_css_class('andromeda-saver-tile');
            button.update_property([Gtk.AccessibleProperty.LABEL], [title]);
            if (tiles.length)
                button.set_group(tiles[0].button);
            const index = tiles.length;
            tiles.push({scene, button, picture, check});
            grid.append(new Gtk.FlowBoxChild({child: button, focusable: false, css_classes: ['andromeda-saver-cell'],
                accessible_role: Gtk.AccessibleRole.PRESENTATION}));
            button.connect('toggled', () => {
                if (button.active && settings.get_string(`${PREFIX}scene`) !== scene) {
                    settings.set_string(`${PREFIX}scene`, scene);
                    if (needsPictures(scene))
                        settings.set_boolean(`${PREFIX}download-requested`, true);
                    button.grab_focus();
                }
            });
            const keys = new Gtk.EventControllerKey({propagation_phase: Gtk.PropagationPhase.CAPTURE});
            keys.connect('key-pressed', (_controller, key) => {
                let step = arrowStep.get(key);
                if (!step)
                    return Gdk.EVENT_PROPAGATE;
                if (button.get_direction() === Gtk.TextDirection.RTL && (key === Gdk.KEY_Left || key === Gdk.KEY_Right))
                    step = -step;
                const next = tiles[(index + step + tiles.length) % tiles.length].button;
                next.active = true;
                return Gdk.EVENT_STOP;
            });
            button.add_controller(keys);
        }
    }
    return {row: plainRow(`${PREFIX}scene`, 'Picture', box), tiles};
}

export function createScreenSaverPage(settings, pages) {
    ensureStyle();
    const page = new Adw.PreferencesPage({name: 'screen-saver', title: 'Screen Saver', icon_name: 'weather-clear-night-symbolic'});
    const signals = [];
    const onChange = (names, sync) => {
        for (const name of names)
            signals.push(settings.connect(`changed::${PREFIX}${name}`, sync));
        sync();
    };
    const bindChoice = (name, choices, row, property) => {
        const key = `${PREFIX}${name}`;
        const model = property === 'selected' ? row.model : null;
        let syncing = false;
        onChange([name], () => {
            const value = settings.get_int(key);
            const selected = choiceIndex(choices, value);
            syncing = true;
            if (selected < 0 && model) {
                // ComboRow always selects an item. Keep an existing custom time until a listed option is chosen.
                model.splice(choices.length, model.get_n_items() - choices.length, [customTimeLabel(value, name === 'lock-screen-delay')]);
                row.selected = choices.length;
            } else {
                row[property] = selected < 0 ? Gtk.INVALID_LIST_POSITION : selected;
                if (model && model.get_n_items() > choices.length)
                    model.remove(choices.length);
            }
            syncing = false;
        });
        row.connect(`notify::${property}`, () => {
            const choice = choices[row[property]];
            if (!syncing && choice && choice[0] !== settings.get_int(key))
                settings.set_int(key, choice[0]);
        });
    };
    const previewRow = plainRow(`${PREFIX}preview`, 'Preview');
    const preview = new ScreenSaverPreview(previewRow, settings, pages.path);
    page.add(pages._group('', [previewRow]));
    unbox(previewRow);

    const enabled = pages._switch(settings, `${PREFIX}enabled`, 'Screen saver',
        'Show a moving picture when you’re not using your computer');
    // Pressing the switch asks for the pictures, so they may come over a metered connection too.
    enabled.connect('notify::active', () => {
        if (enabled.active && needsPictures(settings.get_string(`${PREFIX}scene`)))
            settings.set_boolean(`${PREFIX}download-requested`, true);
    });
    const never = new Adw.ActionRow({name: 'screen-saver-never', use_markup: false,
        title: 'The screen saver doesn’t start by itself because Screen Blank is set to Never in GNOME Settings'});
    const startAnyway = new Gtk.Button({label: 'Start anyway', valign: Gtk.Align.CENTER});
    startAnyway.connect('clicked', () => settings.set_boolean('screen-saver-enabled', true));
    never.add_suffix(startAnyway);
    never.activatable_widget = startAnyway;
    const statusRow = new Adw.ActionRow({name: `${PREFIX}retry`, use_markup: false, visible: false});
    const retry = new Gtk.Button({label: 'Try again', valign: Gtk.Align.CENTER});
    retry.connect('clicked', () => settings.set_boolean(`${PREFIX}download-requested`, true));
    statusRow.add_suffix(retry);
    statusRow.activatable_widget = retry;
    page.add(pages._group('', [enabled, never, statusRow]));
    onChange(['enabled', 'download', 'scene'], () => {
        const status = downloadStatus(settings.get_string(`${PREFIX}download`));
        statusRow.visible = !!status && needsPictures(settings.get_string(`${PREFIX}scene`));
        statusRow.sensitive = settings.get_boolean(`${PREFIX}enabled`);
        if (status) {
            statusRow.title = status.text;
            retry.visible = status.retry;
        }
    });

    const idle = new Adw.ToggleGroup({can_shrink: true});
    for (const [, label] of DELAY_CHOICES)
        idle.add(new Adw.Toggle({label}));
    const lockDelay = combo('lock-screen-delay', 'From the lock screen', 'After you lock the computer yourself', LOCK_DELAY_CHOICES);
    const lock = pages._switch(settings, `${PREFIX}lock`, 'Lock after 5 seconds',
        'Ask for your password when you come back later than that');
    const start = pages._group('When to start', [idleRow(idle), lockDelay, lock], 'Waits while a video plays or an app keeps the screen on');
    start.add(caption('With this off, the computer locks when the screen turns off.'));
    page.add(start);
    bindChoice('delay', DELAY_CHOICES, idle, 'active');
    bindChoice('lock-screen-delay', LOCK_DELAY_CHOICES, lockDelay, 'selected');

    const pluggedIn = combo('plugged-in-time', 'Plugged in', RUN_TIME_SUBTITLE, PLUGGED_IN_CHOICES);
    const battery = combo('battery-time', 'On battery', '', BATTERY_CHOICES);
    const power = pages._group('When to turn off the screen', [pluggedIn, battery]);
    const summary = caption('');
    const session = new Gio.Settings({schema_id: 'org.gnome.desktop.session'});
    const updateNever = () => {
        never.visible = !startsAlone(session.get_uint('idle-delay'), settings.get_user_value('screen-saver-enabled'));
        summary.visible = !never.visible;
    };
    const idleId = session.connect('changed::idle-delay', updateNever);
    onChange(['enabled'], updateNever);
    power.add(summary);
    page.add(power);
    bindChoice('plugged-in-time', PLUGGED_IN_CHOICES, pluggedIn, 'selected');
    bindChoice('battery-time', BATTERY_CHOICES, battery, 'selected');
    onChange(['delay', 'plugged-in-time', 'battery-time'], () => {
        const minutes = settings.get_int(`${PREFIX}battery-time`);
        battery.subtitle = batterySubtitle(minutes);
        const text = screenOffSummary(settings.get_int(`${PREFIX}delay`), settings.get_int(`${PREFIX}plugged-in-time`), minutes);
        if (summary.label !== text) {
            summary.label = text;
            if (summary.get_mapped())
                summary.announce(text, Gtk.AccessibleAnnouncementPriority.LOW);
        }
    });

    const {row: pictureRow, tiles} = pictureTiles(settings);
    const folder = new Adw.ActionRow({name: `${PREFIX}photo-folder`, title: 'Photo folder', use_markup: false,
        subtitle_lines: 2, visible: false});
    folder.add_css_class('andromeda-saver-folder');
    folder.add_prefix(new Gtk.Image({icon_name: 'folder-symbolic'}));
    const choose = new Gtk.Button({label: 'Choose…', valign: Gtk.Align.CENTER});
    folder.add_suffix(choose);
    folder.activatable_widget = choose;
    const picture = pages._group('Picture', [pictureRow, folder]);
    page.add(picture);
    unbox(pictureRow);

    const folderKey = `${PREFIX}photo-folder`;
    const home = GLib.get_home_dir();
    const picturesDir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) ?? `${home}/Pictures`;
    const selectedFolder = () => {
        const uri = settings.get_string(folderKey);
        return uri ? Gio.File.new_for_uri(uri) : Gio.File.new_for_path(picturesDir);
    };
    let folderCheck = null;
    const updateFolder = () => {
        folderCheck?.cancel();
        if (!folder.visible || !page.get_mapped())
            return;
        const file = selectedFolder();
        const path = file.get_path();
        folder.subtitle = folderLabel(path ?? file.get_parse_name(), home);
        if (!path)
            return;
        const request = new Gio.Cancellable();
        folderCheck = request;
        file.query_info_async('standard::type', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, request, (_, result) => {
            if (request.is_cancelled())
                return;
            folderCheck = null;
            let exists = false;
            try {
                exists = file.query_info_finish(result).get_file_type() === Gio.FileType.DIRECTORY;
            } catch {
                // The configured folder may have been moved or unmounted.
            }
            folder.subtitle = folderLabel(path, home, !exists);
        });
    };
    onChange(['scene'], () => {
        const scene = settings.get_string(`${PREFIX}scene`);
        for (const tile of tiles) {
            const selected = tile.scene === scene;
            tile.button.active = tile.button.focusable = tile.check.visible = selected;
        }
        folder.visible = isPhotoScene(scene);
        updateFolder();
    });
    onChange(['photo-folder'], updateFolder);
    let chooser = null;
    choose.connect('clicked', () => {
        if (chooser)
            return;
        chooser = new Gio.Cancellable();
        const request = chooser;
        const dialog = new Gtk.FileDialog({title: 'Photo folder', modal: true});
        const initial = selectedFolder();
        if (initial.is_native())
            dialog.initial_folder = initial;
        dialog.select_folder(page.get_root(), request, (_, result) => {
            chooser = null;
            if (request.is_cancelled())
                return;
            try {
                const file = dialog.select_folder_finish(result);
                settings.set_string(folderKey, file.get_uri());
            } catch {
                // Dismissing the chooser keeps the saved folder.
            }
        });
    });

    const onTop = pages._group('Show on top', [pages._switch(settings, `${PREFIX}clock`, 'Clock'),
        pages._switch(settings, `${PREFIX}weather`, 'Weather'), pages._switch(settings, `${PREFIX}song`, 'Song that’s playing')]);
    page.add(onTop);
    for (const group of [start, power, picture, onTop])
        enabled.bind_property('active', group, 'sensitive', GObject.BindingFlags.SYNC_CREATE);

    let loaded = false;
    const mapId = page.connect('map', () => {
        if (!loaded) {
            for (const {scene, picture} of tiles)
                setSceneStill(picture, pages.path, scene);
            loaded = true;
        }
        updateFolder();
    });
    const unmapId = page.connect('unmap', () => {
        chooser?.cancel();
        folderCheck?.cancel();
    });
    return {page, destroy() {
        preview.destroy();
        page.disconnect(mapId);
        page.disconnect(unmapId);
        session.disconnect(idleId);
        chooser?.cancel();
        folderCheck?.cancel();
        signals.forEach(id => settings.disconnect(id));
    }};
}

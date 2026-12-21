import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Repeat with MONITOR=2560x1600 PROBE_SCALE=1|1.6666667|2 and PROBE_TEXT_SCALE=1|1.25.
export async function glintActionsProbe(ext, check, {featureReady, paintFrame, poll, probeDesktop, probeScale, shot, wait}) {
    const {desktopStore} = await import(`file://${ext.path}/lib/desktopStore.js`);
    const {formatDateField} = await import(`file://${ext.path}/lib/glintEvent.js`);
    const {recognizeWords} = await import(`file://${ext.path}/lib/ocr.js`);
    const {glintNoteText} = await import(`file://${ext.path}/lib/glintActions.js`);
    const settings = ext.stateObj._settings;
    const keys = ['magic-pointer-enabled', 'magic-pointer-setup-done', 'magic-pointer-vision-device',
        'magic-pointer-assistant', 'glint-actions', 'local-model-ready', 'local-model-server'];
    const saved = keys.map(key => [key, settings.get_user_value(key)]);
    const dir = GLib.dir_make_tmp('andromeda-glint-actions-XXXXXX');
    const report = `${dir}/fixture.json`;
    const noteFile = `${dir}/desktop.json`;
    const store = desktopStore(noteFile);
    const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
    const textScale = Number(GLib.getenv('PROBE_TEXT_SCALE') || 1);
    const [savedX, savedY] = global.get_pointer();
    const seat = global.stage.context.get_backend().get_default_seat();
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const now = () => GLib.get_monotonic_time();
    const tap = key => {
        keyboard.notify_keyval(now(), key, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), key, Clutter.KeyState.RELEASED);
    };
    const move = (x, y) => pointer.notify_absolute_motion(now(), Math.round(x), Math.round(y));
    const clipboard = St.Clipboard.get_default();
    const clipboardText = () => new Promise(resolve => clipboard.get_text(St.ClipboardType.CLIPBOARD, (_clip, text) => resolve(text)));
    const until = async (name, predicate) => {
        const passed = await poll(predicate, 5000, 5);
        check(`glint actions: ${name}`, passed);
        if (!passed)
            throw new Error(`Glint actions prerequisite failed: ${name}`);
    };
    const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
    const undo = notice => walk(notice).find(actor => actor instanceof St.Button && actor.label === 'Undo').emit('clicked', 1);
    let restoreScale, glint, overlay, child, originalWriter, oldStore, previousClipboard;
    const events = [];
    try {
        await probeDesktop(ext, check, 'glint actions');
        if (scale !== 1)
            restoreScale = await probeScale(check, scale, false, Number.isInteger(scale) ? 2 : null);
        const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        check('glint actions: requested display and text scale active',
            (scale === 1 || Math.abs(restoreScale?.scale - scale) < 0.01) &&
            Math.abs(iface.get_double('text-scaling-factor') - textScale) < 0.01);
        tap(Clutter.KEY_Shift_L); // Establish the virtual keyboard's keymap.
        previousClipboard = await clipboardText();

        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        try {
            const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
            if (display)
                launcher.setenv('WAYLAND_DISPLAY', display, true);
            launcher.setenv('GDK_BACKEND', 'wayland', true);
            launcher.unsetenv('DISPLAY');
            child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/magic-pointer-window.js`, report, 'glint-actions']);
        } finally {
            launcher.close();
        }
        const windowFor = () => global.display.list_all_windows().find(w => w.get_pid() === Number(child.get_identifier()));
        await until('fixture visible', () => windowFor()?.get_compositor_private()?.mapped &&
            Gio.File.new_for_path(report).query_exists(null));
        const window = windowFor();
        window.activate(global.get_current_time());
        await until('fixture focused and painted', () => global.display.focus_window === window &&
            window.get_compositor_private().opacity === 255 && !window.get_compositor_private().get_transition('opacity'));
        await paintFrame();

        settings.set_boolean('magic-pointer-enabled', true);
        settings.set_boolean('magic-pointer-setup-done', true);
        settings.set_string('magic-pointer-vision-device', 'off');
        settings.set_string('magic-pointer-assistant', 'gemini');
        settings.set_boolean('glint-actions', true);
        settings.set_boolean('local-model-ready', false);
        glint = await featureReady(ext, 'magic-pointer');
        originalWriter = glint._writeCalendarEvent;
        glint._writeCalendarEvent = async event => {
            events.push(event);
            return {calendar: 'Fixture', remove: () => events.splice(events.indexOf(event), 1)};
        };
        oldStore = glint._actionStore;
        glint._actionStore = store;
        await store.load();
        const quickNote = store.createNote();
        store.updateNote(quickNote.id, {text: 'Existing Quick note'});
        overlay = glint._overlay;
        const monitor = Main.layoutManager.primaryMonitor;
        const uiScale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const frame = window.get_frame_rect();
        const [, data] = GLib.file_get_contents(report);
        const fixture = JSON.parse(new TextDecoder().decode(data));
        const rect = name => {
            const {x, y, width, height} = fixture[name];
            const pad = 8 * uiScale;
            return {x: frame.x + Math.round(x * uiScale) - pad, y: frame.y + Math.round(y * uiScale) - pad,
                width: Math.round(width * uiScale) + 2 * pad, height: Math.round(height * uiScale) + 2 * pad};
        };
        const anchor = {x: monitor.x + 64 * uiScale, y: monitor.y + monitor.height - 48 * uiScale};
        move(anchor.x, anchor.y);
        await paintFrame();
        const open = async () => {
            check('glint actions: overlay opens', await glint.openForTips());
            await until('capture ready', () => !!overlay._capture && !!overlay._glintActions);
            check('glint actions: Tesseract available', !!overlay._glintActions._tesseract);
        };
        const select = name => overlay._select(rect(name), false, anchor, true);
        const chips = () => overlay._chips.get_children();
        const equalChipHeights = () => {
            const heights = chips().map(chip => chip.allocation.get_height());
            return heights[0] > 0 && heights.every(height => height === heights[0]);
        };
        const names = () => chips().map(chip => chip.accessible_name).join('|');
        const activate = name => {
            const actor = chips().find(chip => chip.accessible_name === name);
            if (!actor)
                throw new Error(`Missing action ${name}`);
            actor.emit('clicked', 1);
        };
        const recognize = async name => {
            const region = rect(name);
            const crop = overlay._cropRect(region);
            const pixbuf = overlay._capture.new_subpixbuf(crop.x, crop.y, crop.width, crop.height);
            return recognizeWords(pixbuf, region, new Gio.Cancellable());
        };

        await open();
        const eventText = await recognize('event');
        const tableText = await recognize('table');
        check('glint actions: OCR reads the fixture image', /Launch review/i.test(eventText.text) && tableText.words.length >= 6);
        overlay._glintActions._recognizeWords = async () => ({...eventText, text: `${eventText.text} - 11:00 AM`});
        const selectedAt = now();
        await select('event');
        await until('on-time actions above two question chips', () =>
            names() === 'Add to calendar|Save to note|What is this?|Explain this');
        check('glint actions: OCR settled before the reveal deadline', now() - selectedAt < 450000);
        await paintFrame();
        check('glint actions: action and question chips have equal allocated heights', equalChipHeights());
        if (GLib.getenv('PROBE_MODE') === 'shots') {
            await until('prompt and chips have faded in', () => overlay._prompt.opacity === 255 &&
                chips().every(chip => chip.opacity === 255));
            await paintFrame();
            await shot(`glint-actions-chips-s${scale}-text${textScale}`, overlay._prompt, 16 * uiScale);
        }

        activate('Add to calendar');
        check('glint actions: opening the form does not write', events.length === 0);
        const actions = overlay._glintActions;
        const titleFocused = () => global.stage.get_key_focus() === actions._fields.title.clutter_text &&
            global.stage.get_grab_actor() === overlay._root;
        await until('form title has focus under the overlay grab', () => actions.form?.mapped && titleFocused());
        await paintFrame();
        const form = actions.form;
        const [fx, fy] = form.get_transformed_position();
        const [fw, fh] = form.get_transformed_size();
        const work = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        check('glint actions: form fits the work area and keeps the selection', Math.abs(fw - 340 * uiScale) <= 1 &&
            fx >= work.x && fy >= work.y && fx + fw <= work.x + work.width && fy + fh <= work.y + work.height &&
            !overlay._card.visible && !overlay._chips.visible && overlay._selectionRings.length === 1);
        const endsRow = actions._fields.end.get_parent();
        check('glint actions: Ends sits on its own row above Notes', endsRow.get_parent() === actions._fieldsBox &&
            endsRow.get_next_sibling() === actions._notesRow);
        const enabledAddFill = actions._add.get_theme_node().get_background_color().to_string();
        const enabledEntryFill = actions._fields.date.get_theme_node().get_background_color().to_string();
        if (GLib.getenv('PROBE_MODE') === 'shots') {
            await until('form has faded in', () => form.opacity === 255 && !form.get_transition('opacity'));
            await paintFrame();
            await shot(`glint-actions-calendar-s${scale}-text${textScale}`, form, 16 * uiScale);
        }
        tap(Clutter.KEY_x);
        await until('real typing replaces the selected title', () => actions._fields.title.get_text() === 'x');
        Main.inputMethod.set_preedit_text('é', 1, 1, Clutter.PreeditResetMode.COMMIT);
        await until('the form entry receives IM preedit', () => actions._fields.title.get_text() === 'x' &&
            actions._fields.title.clutter_text.get_layout().get_text() === 'xé');
        tap(Clutter.KEY_Tab);
        await until('Tab focuses the Date entry', () => actions._fields.date.clutter_text.has_key_focus());
        actions._fields.date.set_text('not a date');
        check('glint actions: invalid date disables Add', !actions._add.reactive &&
            actions._fields.date.has_style_pseudo_class('invalid') && actions._add.has_style_pseudo_class('insensitive') &&
            actions._add.get_theme_node().get_background_color().to_string() !== enabledAddFill);
        tap(Clutter.KEY_Escape);
        await until('Escape restores the prompt and its focus', () => !actions.form && overlay._card.visible &&
            overlay._entry.clutter_text.has_key_focus());
        overlay._entry.set_text('Keep this draft');
        activate('Add to calendar');
        await until('reopening resets the form and focuses Title', titleFocused);
        tap(Clutter.KEY_Escape);
        await until('cancel preserves the prompt draft', () => !actions.form && overlay._entry.get_text() === 'Keep this draft');
        activate('Add to calendar');
        await until('calendar form can submit', () => titleFocused() && actions._add.reactive);
        const {date, start, end} = actions._fields;
        const nextYear = actions._formToday.year + 1;
        date.grab_key_focus();
        date.set_text(`December 1, ${nextYear}`);
        start.grab_key_focus();
        check('glint actions: blurring Date shows its resolved year',
            date.get_text() === formatDateField({year: nextYear, month: 12, day: 1}, actions._formToday));
        start.set_text('9:40 am');
        end.grab_key_focus();
        end.set_text('11 am');
        date.grab_key_focus();
        check('glint actions: blurring Starts and Ends formats the times',
            start.get_text() === (actions._use24h ? '09:40' : '9:40 AM') &&
            end.get_text() === (actions._use24h ? '11:00' : '11:00 AM'));
        date.set_text(`December 31, ${nextYear}`);
        tap(Clutter.KEY_Return);
        await until('Enter in Date previews another year before adding', () => actions.form && events.length === 0 &&
            date.get_text() === formatDateField({year: nextYear, month: 12, day: 31}, actions._formToday));
        tap(Clutter.KEY_Return);
        await until('second Enter adds through the fake calendar after Glint closes', () =>
            !overlay._root && events.length === 1 && !!glint._actionSnackbar?.mapped);
        check('glint actions: event fields match the confirmed entries', events[0].date.year === nextYear &&
            events[0].date.month === 12 && events[0].date.day === 31 && events[0].start?.hour === 9 &&
            events[0].start?.minute === 40 && events[0].end?.hour === 11);
        undo(glint._actionSnackbar);
        check('glint actions: Undo removes the event', events.length === 0);

        await open();
        overlay._glintActions._recognizeWords = async () => eventText;
        await select('event');
        await until('note chip available', () => names().includes('Save to note'));
        activate('Save to note');
        await until('note saved in the probe store', () => !overlay._root && store.notes.notes.length === 2 &&
            glint._actionSnackbar?.get_first_child().text === 'Saved to a note');
        const newNote = store.notes.notes.find(note => note.id !== quickNote.id);
        check('glint actions: note keeps confidently recognized text and preserves Quick note', store.notes.text(newNote.id) === glintNoteText(eventText.words) &&
            /Launch review on December 31, 2030 at 9:40 AM/i.test(store.notes.text(newNote.id)) &&
            store.noteId() === quickNote.id && store.noteText() === 'Existing Quick note',
            JSON.stringify({saved: store.notes.text(newNote.id), raw: eventText.text,
                low: eventText.words.filter(word => word.conf < 50).map(word => `${word.text}:${Math.round(word.conf)}`)}));
        undo(glint._actionSnackbar);
        check('glint actions: Undo deletes only the new note', store.notes.notes.length === 1 && !store.notes.get(newNote.id));

        await open();
        let deliver, cancellation;
        const delayOcr = (_pixbuf, _rect, cancellable) => new Promise(resolve => {
            cancellation = cancellable;
            deliver = resolve;
        });
        overlay._glintActions._recognizeWords = delayOcr;
        await select('table');
        await until('two questions reveal while OCR is pending', () => chips().length === 3 &&
            chips().slice(0, 2).every(chip => chip.reactive) && !chips()[2].reactive && chips()[2].opacity === 0);
        await wait(180);
        const questions = chips().slice(0, 2);
        const initial = questions.map(chip => chip.get_transformed_position());
        deliver(tableText);
        await until('late actions append below two question chips', () =>
            names() === 'What is this?|Explain this|Copy as spreadsheet|Save to note');
        await paintFrame();
        check('glint actions: late reveal leaves existing chips in place', questions.every((chip, index) =>
            chips()[index] === chip && chip.get_transformed_position().every((value, axis) => Math.abs(value - initial[index][axis]) <= 1)));
        check('glint actions: late action chips match question heights', equalChipHeights());
        activate('Copy as spreadsheet');
        await until('spreadsheet clipboard snackbar', () => !overlay._root &&
            glint._actionSnackbar?.get_first_child().text === 'Table copied: 3 rows');
        check('glint actions: TSV written to the clipboard', /^Item\tQty\nApples\t12\nPears\t18$/i.test(await clipboardText()));

        await open();
        overlay._glintActions._recognizeWords = delayOcr;
        await select('event');
        overlay._thumbnails.get_first_child().get_last_child().emit('clicked', 1);
        check('glint actions: removing the selection cancels OCR', cancellation.is_cancelled());
        deliver(eventText);
        await paintFrame();
        check('glint actions: removed selection gets no chips', !chips().length);
        await select('event');
        glint._setActive(false);
        check('glint actions: closing cancels OCR and releases the modal grab', cancellation.is_cancelled() &&
            !overlay._glintActions && !overlay._root && !overlay._grab);
        deliver(eventText);
        await paintFrame();
        check('glint actions: late OCR cannot reopen Glint', !overlay._root);

        await open();
        settings.set_string('local-model-server', '');
        settings.set_boolean('local-model-ready', true);
        const loadingActions = overlay._glintActions;
        loadingActions._recognizeWords = async () => ({text: 'Quarterly sales total twelve',
            words: ['Quarterly', 'sales', 'total', 'twelve'].map((text, index) =>
                ({text, x: index * 30, y: 0, width: 25, height: 10, block: 1, par: 1, line: '1.1.1', conf: 95}))});
        await select('event');
        loadingActions.refresh(true);
        await until('questions reveal while a category is pending', () => chips().length === 3 &&
            chips().slice(0, 2).every(chip => chip.reactive) && !chips()[2].reactive);
        loadingActions.categoryReady(overlay._selections[0], 'data');
        await until('late data category offers a spreadsheet', () =>
            names() === 'What is this?|Explain this|Copy as spreadsheet|Save to note');

        loadingActions._recognizeWords = async () => ({text: 'Starts at 9:40', words: []});
        const request = new Gio.Cancellable();
        let cleaned = false;
        loadingActions._ask = (_state, _messages, _images, _limit, _complete, cleanup) => {
            loadingActions._request = {cancellable: request, timeout: 0, cleanup: () => {
                cleanup();
                cleaned = true;
            }};
        };
        loadingActions.refresh();
        await until('calendar action is available with a model', () => names().includes('Add to calendar'));
        activate('Add to calendar');
        await paintFrame();
        check('glint actions: entries and Add look insensitive while the model works',
            loadingActions._loading && loadingActions._add.has_style_pseudo_class('insensitive') &&
            loadingActions._add.get_theme_node().get_background_color().to_string() !== enabledAddFill &&
            Object.values(loadingActions._fields).every(entry => !entry.reactive && !entry.can_focus &&
                entry.has_style_pseudo_class('insensitive') &&
                entry.get_theme_node().get_background_color().to_string() !== enabledEntryFill &&
                entry.get_accessible().ref_state_set().contains_state(Atk.StateType.HORIZONTAL)));
        tap(Clutter.KEY_Escape);
        await until('closing the form while loading cancels the model request', () => !loadingActions.form &&
            request.is_cancelled() && cleaned && overlay._entry.clutter_text.has_key_focus());
    } finally {
        if (glint?._enabled) {
            glint._setActive(false);
            glint._actionSnackbar?.destroy();
            glint._writeCalendarEvent = originalWriter;
            glint._actionStore = oldStore;
        }
        if (previousClipboard !== undefined)
            clipboard.set_text(St.ClipboardType.CLIPBOARD, previousClipboard ?? '');
        if (child) {
            child.force_exit();
            await new Promise(resolve => child.wait_async(null, (source, result) => {
                source.wait_finish(result);
                resolve();
            }));
        }
        store.flush();
        await poll(() => !store._write, 5000, 10);
        GLib.unlink(report);
        GLib.unlink(noteFile);
        GLib.rmdir(dir);
        for (const [key, value] of saved) {
            if (value)
                settings.set_value(key, value);
            else
                settings.reset(key);
        }
        await restoreScale?.();
        move(savedX, savedY);
    }
}

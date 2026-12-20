import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// PROBE_MODE=shots PROBE_STEPS=glintDictation
// Repeat with MONITOR=2560x1600 PROBE_SCALE=1|1.6666667|2 and PROBE_TEXT_SCALE=1|1.25.
export async function glintDictationProbe(ext, check, {featureReady, paintFrame, poll, probeDesktop, probeScale, shot, wait}) {
    const settings = ext.stateObj._settings;
    const values = ['magic-pointer-enabled', 'magic-pointer-setup-done', 'magic-pointer-vision-device',
        'rambler-enabled', 'rambler-shortcut', 'rambler-ready-notified'];
    const saved = values.map(key => [key, settings.get_value(key)]);
    const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
    const textScale = Number(GLib.getenv('PROBE_TEXT_SCALE') || 1);
    const fake = GLib.getenv('ANDROMEDA_RAMBLER_FAKE');
    const [savedX, savedY] = global.get_pointer();
    const seat = global.stage.context.get_backend().get_default_seat();
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const now = () => GLib.get_monotonic_time();
    const pressed = new Set();
    const key = (symbol, down) => {
        if (down)
            pressed.add(symbol);
        else
            pressed.delete(symbol);
        keyboard.notify_keyval(now(), symbol, down ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
    };
    const chord = down => {
        key(down ? Clutter.KEY_Super_L : Clutter.KEY_d, down);
        key(down ? Clutter.KEY_d : Clutter.KEY_Super_L, down);
    };
    const tapChord = async (symbol = Clutter.KEY_d) => {
        key(Clutter.KEY_Super_L, true);
        await wait(80);
        key(symbol, true);
        await wait(80);
        key(symbol, false);
        key(Clutter.KEY_Super_L, false);
    };
    const tap = symbol => {
        key(symbol, true);
        key(symbol, false);
    };
    const move = (x, y) => pointer.notify_absolute_motion(now(), Math.round(x), Math.round(y));
    const aim = async (x, y) => {
        move(x, y);
        await paintFrame();
        move(x, y);
        await paintFrame();
    };
    let buttonDown = false;
    const button = down => {
        buttonDown = down;
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, down ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
    };
    const click = async (x, y) => {
        await aim(x, y);
        button(true);
        button(false);
    };
    const until = async (name, predicate) => {
        const passed = await poll(predicate, 5000, 5);
        check(`glint dictation: ${name}`, passed);
        if (!passed) {
            const focus = global.stage.get_key_focus();
            log(`probe: glint dictation state: pill=${rambler?._pill.visible} title="${rambler?._pill.titleLabel.text}" ` +
                `phase=${rambler?._session.phase} field=${!!rambler?._field} ownField=${!!overlay?._dictationField} ` +
                `mode=${Main.actionMode} modals=${Main.modalCount} grab=${global.stage.get_grab_actor()} focus=${focus} ` +
                `allowed=${Main.wm._allowedKeybindings?.['rambler-shortcut']}`);
            throw new Error(`Glint dictation prerequisite failed: ${name}`);
        }
    };
    let restoreScale, glint, overlay, rambler, mixer, menu, repeatObserver;
    let requests = 0;
    try {
        check('glint dictation: fake transcript is configured', !!fake);
        await probeDesktop(ext, check, 'glint dictation');
        if (scale !== 1)
            restoreScale = await probeScale(check, scale, false, Number.isInteger(scale) ? 2 : null);
        const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        check('glint dictation: requested display and text scale active',
            (scale === 1 || Math.abs(restoreScale?.scale - scale) < 0.01) &&
            Math.abs(iface.get_double('text-scaling-factor') - textScale) < 0.01);

        // A new virtual keyboard's first key only registers its keymap; a shortcut sent first is missed.
        tap(Clutter.KEY_Shift_L);
        settings.set_boolean('rambler-ready-notified', true);
        settings.set_strv('rambler-shortcut', ['<Super>d']);
        settings.set_boolean('rambler-enabled', true);
        rambler = await featureReady(ext, 'rambler');
        mixer = rambler._mixer;
        rambler._mixer = {get_default_source: () => ({is_muted: false})};
        await until('fake helper ready', () => rambler._modelStatus[0] === 'ready');

        const monitor = Main.layoutManager.primaryMonitor;
        const uiScale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const x = monitor.x + 80 * uiScale, y = monitor.y + 120 * uiScale;
        await aim(x, y);
        settings.set_boolean('magic-pointer-setup-done', true);
        settings.set_string('magic-pointer-vision-device', 'off');
        settings.set_boolean('magic-pointer-enabled', true);
        glint = await featureReady(ext, 'magic-pointer');
        check('glint dictation: Glint opens', await glint.openForTips());
        // Opening Glint can stall the first frames, and keys sent then can arrive together.
        await wait(600);
        await paintFrame();
        overlay = glint._overlay;
        const pill = rambler._pill;
        const glintModal = () => global.stage.get_grab_actor() === overlay._root &&
            Main.actionMode === Shell.ActionMode.POPUP && Main.modalCount === 1;
        overlay._webRequest = () => {
            requests++;
            throw new Error('Unexpected Glint submission');
        };
        await tapChord();
        await until('Super+D without selection shows the hint and keeps Glint modal', () =>
            pill.visible && pill.titleLabel.text === 'Select something first' && glintModal());

        button(true);
        await aim(x + 130 * uiScale, y + 80 * uiScale);
        button(false);
        await until('drag selection opens the prompt', () => overlay._micButton?.mapped &&
            overlay._micButton.has_allocation() && overlay._entryScroll.has_allocation() && overlay._prompt.opacity === 255);
        const mic = overlay._micButton;
        const field = mic.get_parent();
        const text = overlay._entry.clutter_text;
        const entryFocused = () => global.stage.get_key_focus() === text && glintModal();
        const [mx, my] = mic.get_transformed_position();
        const [mw, mh] = mic.get_transformed_size();
        const [fx, fy] = field.get_transformed_position();
        const [fw, fh] = field.get_transformed_size();
        check('glint dictation: 36 px mic fits between a 120 px entry and Send',
            mw === 36 * uiScale && mh === 36 * uiScale && overlay._entryScroll.width >= 120 * uiScale &&
            mic.get_previous_sibling() === overlay._entryScroll && mic.get_next_sibling().accessible_name === 'Send' &&
            mx >= fx && my >= fy && mx + mw <= fx + fw && my + mh <= fy + fh);
        const aimActor = async actor => {
            await paintFrame();
            const [left, top] = actor.get_transformed_position();
            const [width, height] = actor.get_transformed_size();
            await aim(left + width / 2, top + height / 2);
        };
        const clickMic = async () => {
            await aimActor(mic);
            button(true);
            button(false);
        };
        const listening = () => pill.visible && pill.has_style_pseudo_class('live') &&
            global.stage.get_grab_actor() === pill && Main.modalCount === 2 && mic.checked &&
            mic.accessible_name === 'Stop dictating';
        const writing = () => pill.visible && pill.titleLabel.text === 'Writing…' && entryFocused() &&
            !mic.checked && mic.accessible_name === 'Dictate';
        const openQuestion = value => overlay._entry.get_text() === value && entryFocused() && requests === 0;
        const finished = value => openQuestion(value) && !pill.visible && rambler._session.phase === 'idle';
        const joined = fake.replace(/^\p{L}/u, letter => letter.toLowerCase());

        overlay._entry.set_text('😀 Start tail');
        text.set_selection(7, 7);
        Main.inputMethod.set_preedit_text(' typed', 6, 6, Clutter.PreeditResetMode.COMMIT);
        await until('preedit is visible and still uncommitted', () => text.get_layout().get_text() === '😀 Start typed tail' &&
            overlay._entry.get_text() === '😀 Start tail');
        chord(true);
        await until('Super+D starts listening above Glint', listening);
        await wait(350);
        if (GLib.getenv('PROBE_MODE') === 'shots')
            await shot(`glint-dictation-recording-s${scale}-text${textScale}`, overlay._prompt, 32 * uiScale);
        chord(false);
        await until('releasing Super+D restores entry focus while writing', writing);
        await until('preedit and transcript appear once without sending', () => finished(`😀 Start typed ${joined} tail`));
        check('glint dictation: caret follows the inserted characters', text.cursor_position === 14 + [...joined].length);
        tap(Clutter.KEY_x);
        await until('typing continues at the caret after dictating', () =>
            overlay._entry.get_text() === `😀 Start typed ${joined}x tail`);

        menu = Main.panel.statusArea.quickSettings.menu;
        await tapChord(Clutter.KEY_s);
        const quickSettingsHasGrab = () => menu.isOpen && global.stage.get_grab_actor() === menu.actor &&
            Main.actionMode === Shell.ActionMode.POPUP && Main.modalCount === 2;
        await until('Super+S opens Quick Settings above Glint in POPUP mode', quickSettingsHasGrab);
        chord(true);
        await wait(350);
        check('glint dictation: Super+D through Quick Settings leaves the mic off', quickSettingsHasGrab() &&
            !pill.visible && !mic.checked && rambler._session.phase === 'idle');
        chord(false);
        menu.close({animate: false});
        await until('closing Quick Settings restores Glint entry focus', entryFocused);

        let repeatedKey = null, repeats = 0;
        repeatObserver = Clutter.Event.add_filter(null, event => {
            if (event.type() === Clutter.EventType.KEY_PRESS && event.get_key_symbol() === repeatedKey &&
                (event.get_flags() & Clutter.EventFlags.FLAG_REPEATED))
                repeats++;
            return Clutter.EVENT_PROPAGATE;
        });
        for (const [symbol, name] of [[Clutter.KEY_space, 'Space'], [Clutter.KEY_Return, 'Enter']]) {
            overlay._entry.set_text('😀 Replace this!');
            text.set_selection(14, 2);
            await clickMic();
            await until(`clicking the mic starts toggle recording before ${name}`, listening);
            await wait(350);
            repeatedKey = symbol;
            repeats = 0;
            key(symbol, true);
            await until(`held ${name} repeats and leaves just the dictated text in Glint`, () =>
                repeats >= 2 && finished(`😀 ${joined}!`));
            key(symbol, false);
            await paintFrame();
        }
        overlay._send = () => { requests++; };
        tap(Clutter.KEY_Return);
        await until('a fresh Enter after release sends the question once', () => requests === 1);
        delete overlay._send;
        requests = 0;

        await clickMic();
        await until('mic is listening before Escape', listening);
        repeatedKey = Clutter.KEY_Escape;
        repeats = 0;
        key(Clutter.KEY_Escape, true);
        await until('Escape cancels only dictation and releases the pill grab', () => finished(`😀 ${joined}!`));
        await until('holding Escape after that leaves Glint open', () => repeats >= 2 && finished(`😀 ${joined}!`));
        key(Clutter.KEY_Escape, false);
        Clutter.Event.remove_filter(repeatObserver);
        repeatObserver = null;
        await paintFrame();

        await clickMic();
        await until('mic is listening before an outside click', listening);
        await click(x, y);
        await until('an outside click cancels only dictation', () => finished(`😀 ${joined}!`) && overlay._prompt.visible);

        for (const [add, name] of [[true, 'Add selection'], [false, 'a new drag']]) {
            const previous = overlay._selections[0];
            const count = overlay._selections.length;
            overlay._entry.set_text('');
            await clickMic();
            await until(`the mic is listening before ${name}`, listening);
            await wait(350);
            if (add)
                await aimActor(overlay._thumbnails.get_last_child());
            else
                await aim(x, y);
            tap(Clutter.KEY_Return);
            await until(`the transcript is writing before ${name}`, writing);
            const deferred = () => !overlay._prompt.visible && !pill.visible && glintModal() &&
                global.stage.get_key_focus() !== text && global.stage.get_key_focus() !== overlay._entry &&
                overlay._entry.get_text() === '' && requests === 0;
            if (add) {
                button(true);
                button(false);
                await until('the late result waits with the prompt hidden by Add selection', deferred);
                await aim(x, y);
            }
            button(true);
            await aim(x + 110 * uiScale, y + 60 * uiScale);
            if (!add)
                await until('the late result waits with the prompt hidden by a new drag', deferred);
            button(false);
            await until(`the deferred result goes into the reopened prompt after ${name}`, () => finished(fake) &&
                overlay._selections.length === (add ? count + 1 : 1) && (overlay._selections[0] === previous) === add);
        }

        await clickMic();
        await until('mic is listening before clicking it again', listening);
        await wait(350);
        await clickMic();
        await until('the second mic click finishes and restores entry focus', writing);
        glint._setActive(false);
        check('glint dictation: closing while writing drops the pill and both grabs immediately',
            !pill.visible && !rambler._grab && !overlay._root && Main.modalCount === 0);

        menu = Main.panel.statusArea.dateMenu.menu;
        menu.open({animate: false});
        await until('a stock menu claims POPUP mode after Glint', () => menu.isOpen && Main.actionMode === Shell.ActionMode.POPUP);
        chord(true);
        await wait(350);
        chord(false);
        await paintFrame();
        check('glint dictation: Super+D leaves the menu open without showing the pill',
            menu.isOpen && Main.modalCount === 1 && !pill.visible && rambler._session.phase === 'idle');
    } finally {
        if (repeatObserver)
            Clutter.Event.remove_filter(repeatObserver);
        for (const symbol of pressed)
            key(symbol, false);
        if (buttonDown)
            button(false);
        menu?.close({animate: false});
        if (overlay) {
            delete overlay._webRequest;
            delete overlay._send;
        }
        glint?._setActive(false);
        if (rambler)
            rambler._mixer = mixer;
        for (const [keyName, value] of saved)
            settings.set_value(keyName, value);
        await restoreScale?.();
        move(savedX, savedY);
    }
}

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    allocatedBounds,
    bouncerKeyboardDevice,
    checkCompactHighlight,
    featureReady,
    log,
    mode,
    paintFrame,
    poll,
    probeDesktop,
    probeScale,
    shellErrorsSince,
    shellLogOffset,
    shot,
    wait,
    waitForCheck,
    windowMotionDone,
} from '../common.js';

const PASSWORD_TEXT_MIME = 'text/plain;charset=utf-8';
const PASSWORD_MARKER = 'x-kde-passwordManagerHint';
const PASSWORD_FIXTURE_TITLE = 'Andromeda Clipboard Password Fixture';
// GJS cannot override Meta.SelectionSource.read_async because it takes a callback.
// GTK gives Mutter a native Wayland selection source with both MIME types.
const PASSWORD_FIXTURE = `
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

const app = new Gtk.Application({application_id: 'org.probe.ClipboardPassword', flags: Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate', () => {
    const button = new Gtk.Button({label: 'Copy password fixture'});
    const window = new Gtk.ApplicationWindow({application: app, title: '${PASSWORD_FIXTURE_TITLE}', child: button});
    button.connect('clicked', () => {
        const provider = (mime, text) => Gdk.ContentProvider.new_for_bytes(mime,
            new GLib.Bytes(new TextEncoder().encode(text)));
        button.get_clipboard().set_content(Gdk.ContentProvider.new_union([
            provider('${PASSWORD_TEXT_MIME}', ARGV[0]), provider('${PASSWORD_MARKER}', 'secret'),
        ]));
    });
    window.set_focus(button);
    window.present();
});
app.run([]);
`;

async function clipboardPasswords(ext, check) {
    let feature = await featureReady(ext, 'clipboard');
    await feature._pinsLoaded;
    const Feature = feature.constructor;
    const {copyClipboardEntry, copyPrivateText, getClipboardEntries, isClipboardSecret} =
        await import(`file://${ext.path}/features/clipboard.js`);
    const {pressKey} = await import(`file://${ext.path}/lib/insertText.js`);
    const systemClipboard = St.Clipboard.get_default();
    const clipboardType = St.ClipboardType.CLIPBOARD;
    const clipboardText = () => new Promise(resolve =>
        systemClipboard.get_text(clipboardType, (_clipboard, value) => resolve(value)));
    const savedClipboard = await clipboardText();
    const saved = {recent: [...feature._items], pins: [...feature._pins], newest: feature._newestHash};
    const password = 'clipboard-password-fixture';
    const item = feature._text(password);
    const ordinary = feature._text('Ordinary clipboard fixture');
    const popup = feature._popup;
    const content = feature._scrollViews.get(popup);
    const row = () => content.rows.find(view => view.item === item);
    const labelsIn = actor => actor instanceof St.Label ? [actor] : actor.get_children().flatMap(labelsIn);
    const title = () => labelsIn(row().buttons[0]).find(label => label.has_style_class_name('andromeda-clipboard-title')).text;
    const eye = () => row().buttons[2];
    const masked = () => title() === '●●●●●●●●' && !labelsIn(popup.box).some(label => label.text.includes(password));
    const until = (name, predicate) => waitForCheck(`clipboard passwords: ${name}`, predicate, check);
    const keyboard = bouncerKeyboardDevice();
    const pointer = globalThis._probePointer;
    const savedPointer = global.get_pointer().slice(0, 2);
    const move = (x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x), Math.round(y));
    const clickEye = async () => {
        await until('eye has an allocation', () => eye().has_allocation());
        const {x, y, width, height} = allocatedBounds(eye());
        move(x + width / 2, y + height / 2);
        await paintFrame();
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    };
    const offset = shellLogOffset();
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    let restoreScale, fixture, client;
    try {
        await probeDesktop(ext, check, 'clipboard passwords');
        if (requested !== 1)
            restoreScale = await probeScale(check, requested, false, Number.isInteger(requested) ? 2 : null);
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        const anchor = [area.x + area.width / 4, area.y + area.height / 4];
        const open = async () => {
            move(...anchor);
            await paintFrame();
            feature._togglePopup();
            await until('popup opens on the password', () => popup.isOpen && popup.actor.mapped &&
                popup._boxPointer.opacity === 255 && content.selected?.item === item);
        };
        feature._remember(item);
        feature._remember(ordinary);
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        launcher.unsetenv('DISPLAY');
        let stream;
        [fixture, stream] = Gio.File.new_tmp('andromeda-clipboard-probe-XXXXXX');
        try {
            stream.get_output_stream().write_all(new TextEncoder().encode(PASSWORD_FIXTURE), null);
        } finally {
            stream.close(null);
        }
        client = launcher.spawnv(['gjs', '-m', fixture.get_path(), password]);
        await until('GTK clipboard owner is focused', () => global.display.focus_window?.get_title() === PASSWORD_FIXTURE_TITLE);
        await paintFrame();
        pressKey(keyboard, Clutter.KEY_space);
        await until('marked clipboard copy promotes the existing item to newest and sensitive', () =>
            systemClipboard.get_mimetypes(clipboardType).includes(PASSWORD_MARKER) &&
            feature._items[0] === item && item.sensitive && feature._newestHash === item.hash);
        const {pinned, recent} = getClipboardEntries();
        check('clipboard passwords: shared history omits the password', ![...pinned, ...recent].some(entry => entry.hash === item.hash));
        check('clipboard passwords: shared history refuses to copy the password', !copyClipboardEntry({hash: item.hash}));
        check('clipboard passwords: the password is recognized in memory', isClipboardSecret(password));

        await open();
        check('clipboard passwords: the initial row and menu mask the password', masked() &&
            row().buttons[0].accessible_name === 'Password, hidden. Ctrl+V pastes this');
        const labels = labelsIn(row().buttons[0]);
        const detail = labels.find(label => label.text === 'Password');
        const tag = labels.find(label => label.text === 'Ctrl+V');
        check('clipboard passwords: the newest hint shares the detail line', detail && tag && detail.get_parent() === tag.get_parent());
        const actions = () => row().strip.get_last_child().get_children();
        check('clipboard passwords: eye is available without hover and there is no pin',
            !row().actor.hover && !row().pinEnabled && actions().length === 2 &&
            actions()[0] === row().buttons[1] && actions()[1] === eye() &&
            eye().visible && eye().reactive && eye().can_focus && eye().child.icon_name === 'view-reveal-symbolic' &&
            eye().accessible_name === 'Show password');
        await feature._togglePin(item);
        check('clipboard passwords: toggle pin leaves the password in Recent', feature._items.includes(item) &&
            !feature._pins.some(pin => pin.hash === item.hash));

        const openingRow = row();
        await clickEye();
        await until('click reveals the password on the same row', () => row() === openingRow && title() === password &&
            eye().child.icon_name === 'view-conceal-symbolic' && eye().accessible_name === 'Hide password' &&
            row().buttons[0].accessible_name === `${password}. Password. Ctrl+V pastes this`);
        feature._remember(ordinary);
        const [remove, toggle, end] = actions();
        check('clipboard passwords: refresh keeps the revealed row and its numbered shortcut',
            title() === password && content.numbers[1] === row() && remove === row().buttons[1] && toggle === eye() &&
            end?.get_n_children() === 1 && end.get_first_child().has_style_class_name('andromeda-clipboard-number'));
        await clickEye();
        await until('second click masks the password again', masked);

        feature._remember(item);
        row().buttons[0].grab_key_focus();
        const towardEye = popup.actor.get_text_direction() === Clutter.TextDirection.RTL ? Clutter.KEY_Left : Clutter.KEY_Right;
        pressKey(keyboard, towardEye);
        await until('arrow focuses Remove', () => global.stage.key_focus === row().buttons[1]);
        pressKey(keyboard, towardEye);
        await until('arrow reaches the eye', () => global.stage.key_focus === eye());
        pressKey(keyboard, towardEye === Clutter.KEY_Left ? Clutter.KEY_Right : Clutter.KEY_Left);
        await until('arrow returns to Remove', () => global.stage.key_focus === row().buttons[1]);
        pressKey(keyboard, Clutter.KEY_Tab);
        await until('Tab reaches the eye', () => global.stage.key_focus === eye());
        pressKey(keyboard, Clutter.KEY_space);
        await until('Space reveals the password', () => title() === password);
        pressKey(keyboard, Clutter.KEY_Return);
        await until('Enter hides the password', masked);
        pressKey(keyboard, Clutter.KEY_space);
        await until('the password is revealed before close', () => title() === password);
        popup.close({animate: false});
        await until('popup releases its menu grab', () => !popup.actor.visible && Main.modalCount === 0);
        await open();
        check('clipboard passwords: reopening resets the eye and masks the password', masked() &&
            !content.shownSecrets.size && eye().accessible_name === 'Show password');
        popup.close({animate: false});

        const recreate = async () => {
            feature.disable();
            feature = new Feature(ext.stateObj, ext.stateObj.getSettings());
            ext.stateObj._features.set('clipboard', feature);
            feature.enable();
            await feature._pinsLoaded;
        };
        await recreate();
        await until('re-enable reads a marked copy that still owns the clipboard', () =>
            feature._items[0]?.hash === item.hash && feature._items[0].sensitive && feature._newestHash === item.hash);

        feature._copyEntry(item);
        check('clipboard passwords: a plain clipboard copy retains its sensitive history entry', await clipboardText() === password &&
            !systemClipboard.get_mimetypes(clipboardType).includes(PASSWORD_MARKER) && isClipboardSecret(password));
        feature._removeEntry(feature._items.find(entry => entry.hash === item.hash));
        check('clipboard passwords: a copied-back password stays secret after its row is removed', isClipboardSecret(password));
        await recreate();
        check('clipboard passwords: re-enable retains ordinary history, drops secrets, still knows the clipboard is secret',
            feature._items.includes(ordinary) && !feature._items.some(entry => entry.sensitive) &&
            isClipboardSecret(password) && feature._newestHash === null);
        copyPrivateText('');
        await until('a new clipboard owner clears the secret', () => !isClipboardSecret(password));
    } finally {
        feature._popup.close({animate: false});
        copyPrivateText(savedClipboard ?? '');
        client?.force_exit();
        fixture?.delete(null);
        feature._items.splice(0, feature._items.length, ...saved.recent);
        if (feature._pins.some(pin => pin.hash === item.hash)) {
            feature._pins.splice(0, feature._pins.length, ...saved.pins);
            await feature._savePins();
        }
        feature._newestHash = saved.newest;
        feature._refresh();
        try {
            await restoreScale?.();
        } finally {
            move(...savedPointer);
        }
    }
    const errors = shellErrorsSince(offset, /JS ERROR|CRITICAL/);
    check('clipboard passwords: no Shell errors', !errors.length, errors);
}

async function clipboardShare(ext, check) {
    const feature = await featureReady(ext, 'clipboard');
    await feature._pinsLoaded;
    const {setQuickShareEntry} = await import(`file://${ext.path}/lib/quickShareEntry.js`);
    const {clipboardShareDirectory} = await import(`file://${ext.path}/lib/clipboardShare.js`);
    const {pressKey} = await import(`file://${ext.path}/lib/insertText.js`);
    const saved = {recent: [...feature._items], pins: [...feature._pins], newest: feature._newestHash};
    const popup = feature._popup;
    const content = feature._scrollViews.get(popup);
    const link = feature._text('https://example.com/shared');
    const password = {...feature._text('clipboard-share-password'), sensitive: true};
    const pixel = GLib.base64_decode(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==');
    const image = feature._image(new GLib.Bytes(pixel), 'image/png');
    const [fixture, stream] = Gio.File.new_tmp('andromeda clipboard share XXXXXX');
    stream.close(null);
    const file = feature._files(fixture.get_uri(), 'text/uri-list');
    const missing = feature._files('file:///nonexistent/clipboard-share', 'text/uri-list');
    const view = item => content.rows.find(row => row.item === item);
    const until = (name, predicate) => waitForCheck(`clipboard share: ${name}`, predicate, check);
    const keyboard = bouncerKeyboardDevice();
    const pointer = globalThis._probePointer;
    const savedPointer = global.get_pointer().slice(0, 2);
    const move = (x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x), Math.round(y));
    const shares = [];
    let busy = false;
    const offset = shellLogOffset();
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    let restoreScale;
    try {
        await probeDesktop(ext, check, 'clipboard share');
        if (requested !== 1)
            restoreScale = await probeScale(check, requested, false, Number.isInteger(requested) ? 2 : null);
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        feature._pins.splice(0);
        feature._items.splice(0, feature._items.length, link, password, image, file, missing);
        feature._newestHash = link.hash;
        const open = async () => {
            move(area.x + area.width / 4, area.y + area.height / 4);
            await paintFrame();
            feature._togglePopup();
            await until('popup opens', () => popup.isOpen && popup.actor.mapped && popup._boxPointer.opacity === 255);
        };
        const close = async () => {
            popup.close({animate: false});
            await until('popup closes', () => !popup.actor.visible && Main.modalCount === 0);
        };
        const click = async item => {
            await until('row has an allocation', () => view(item).share.has_allocation());
            const row = allocatedBounds(view(item).actor);
            move(row.x + row.width / 3, row.y + row.height / 2);
            await until('hover reveals the button', () => view(item).share.reactive && view(item).share.opacity === 255);
            const {x, y, width, height} = allocatedBounds(view(item).share);
            move(x + width / 2, y + height / 2);
            await paintFrame();
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        };

        setQuickShareEntry(null);
        feature._refresh();
        await open();
        check('clipboard share: no button while Swoop Share is off', content.rows.length === 5 && content.rows.every(row => !row.share));
        await close();

        // A fake entry, so no daemon or nearby device is involved.
        setQuickShareEntry({busy: () => busy, share: (selection, keys) => {
            shares.push({selection, keys, open: popup.isOpen});
            return true;
        }});
        feature._refresh();
        await open();
        check('clipboard share: every row but the password has the button', content.rows.every(row =>
            row.item === password ? !row.share : row.share.accessible_name === 'Send with Swoop Share' && !row.share.reactive));
        feature._focusRow(popup, content, view(link), 0);
        content.keyboardActions = true;
        feature._focusRow(popup, content, view(link), view(link).buttons.indexOf(view(link).pin));
        const available = {busy: () => busy, share: (selection, keys) => {
            shares.push({selection, keys, open: popup.isOpen});
            return true;
        }};
        setQuickShareEntry(null);
        feature._refresh();
        const without = !view(link).share && global.stage.key_focus === view(link).pin;
        setQuickShareEntry(available);
        feature._refresh();
        check('clipboard share: a list update keeps the focus on Pin when the button goes and returns',
            without && view(link).share && global.stage.key_focus === view(link).pin);
        const row = view(link);
        await until('rebuilt rows have an allocation', () => row.share.has_allocation() && row.actor.has_allocation());
        await paintFrame();
        const tile = allocatedBounds(row.actor);
        move(tile.x + tile.width / 3, tile.y + tile.height / 2);
        await until('hover shows the strip', () => row.share.reactive);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const [remove, share, pin] = [row.buttons[1], row.share, row.pin].map(allocatedBounds);
        const strip = allocatedBounds(row.strip);
        const rtl = popup.actor.get_text_direction() === Clutter.TextDirection.RTL;
        const order = rtl ? [pin, share, remove] : [remove, share, pin];
        check('clipboard share: Remove, Swoop Share and Pin sit in order inside the row',
            order[0].right <= order[1].x + 1 && order[1].right <= order[2].x + 1 &&
            Math.abs(share.width - 32 * scale) <= 1 && Math.abs(share.height - 32 * scale) <= 1 &&
            strip.x >= tile.x && strip.right <= tile.right - 2 * scale + 1, {remove, share, pin, tile, strip});
        if (mode === 'shots')
            await shot('clipboard-share', popup._boxPointer);

        await click(link);
        await until('a link is handed over after the menu closes', () => shares.length === 1);
        check('clipboard share: the link goes out by pointer', shares[0].selection.text === link.text &&
            shares[0].selection.isUrl && !shares[0].keys && !shares[0].open, shares[0]);

        await until('menu is released', () => !popup.actor.visible && Main.modalCount === 0);
        await open();
        await click(image);
        await until('an image is handed over', () => shares.length === 2);
        const [path] = shares[1].selection.paths;
        const written = Gio.File.new_for_path(path);
        check('clipboard share: the image goes out as a private PNG file', /\/Copied image [^/]+\.png$/.test(path) &&
            written.get_parent().equal(clipboardShareDirectory()) && shares[1].selection.size === pixel.length &&
            (written.query_info('unix::mode', 0, null).get_attribute_uint32('unix::mode') & 0o777) === 0o600, shares[1]);

        await until('menu is released again', () => !popup.actor.visible && Main.modalCount === 0);
        await open();
        view(file).buttons[0].grab_key_focus();
        const toward = rtl ? Clutter.KEY_Left : Clutter.KEY_Right;
        pressKey(keyboard, toward);
        await until('arrow focuses Remove', () => global.stage.key_focus === view(file).buttons[1]);
        pressKey(keyboard, Clutter.KEY_Tab);
        await until('Tab focuses Swoop Share', () => global.stage.key_focus === view(file).share);
        pressKey(keyboard, Clutter.KEY_Return);
        await until('a file is handed over', () => shares.length === 3);
        check('clipboard share: the file goes out by keyboard', shares[2].keys &&
            shares[2].selection.paths.join() === fixture.get_path(), shares[2]);

        await until('menu is released after the file', () => !popup.actor.visible && Main.modalCount === 0);
        await open();
        await click(missing);
        await wait(300);
        check('clipboard share: a missing file keeps the menu open and sends nothing', popup.isOpen && shares.length === 3);
        busy = true;
        await click(link);
        await until('menu closes when another send is open', () => !popup.isOpen);
        check('clipboard share: another open send refuses this one', shares.length === 3);
    } finally {
        popup.close({animate: false});
        const quickShare = ext.stateObj._features.get('quick-share');
        setQuickShareEntry(quickShare ? {busy: () => quickShare._sendBusy(),
            share: (selection, keys) => quickShare._showSendPanel(selection, keys)} : null);
        fixture.delete(null);
        feature._items.splice(0, feature._items.length, ...saved.recent);
        feature._pins.splice(0, feature._pins.length, ...saved.pins);
        feature._newestHash = saved.newest;
        feature._refresh();
        try {
            await restoreScale?.();
        } finally {
            move(...savedPointer);
        }
    }
    const errors = shellErrorsSince(offset, /JS ERROR|CRITICAL/);
    check('clipboard share: no Shell errors', !errors.length, errors);
}

async function clipboardSuperV(ext, check) {
    const isolated = GLib.getenv('GSETTINGS_BACKEND') === 'keyfile';
    check('clipboard Super+V: isolated settings backend', isolated);
    if (!isolated)
        return;

    const feature = await featureReady(ext, 'clipboard');
    const settings = ext.stateObj._settings;
    const shell = new Gio.Settings({schema_id: 'org.gnome.shell.keybindings'});
    const key = 'toggle-message-tray';
    const taken = () => shell.get_strv(key).join() === '<Super>c,<Super>m' &&
        settings.get_boolean('clipboard-took-super-v') && settings.get_boolean('clipboard-added-super-c');
    const until = (name, predicate) => waitForCheck(`clipboard Super+V: ${name}`, predicate, check);
    const saved = ['clipboard-enabled', 'tips-used'].map(name => [name, settings.get_user_value(name)]);
    const shield = Main.screenShield;
    const keyboard = bouncerKeyboardDevice();
    const {pressKey} = await import(`file://${ext.path}/lib/insertText.js`);
    const offset = shellLogOffset();
    let trayChanges = 0;
    const changed = shell.connect(`changed::${key}`, () => trayChanges++);
    try {
        await probeDesktop(ext, check, 'clipboard Super+V');
        check('clipboard Super+V: enable moves the tray shortcut to Super+C', taken(), shell.get_strv(key));
        // Right after liveLockscreen closes its fixture, Shell can drop the first shortcut press for
        // about a second (no binding fires at all; spec 75 known limit). Only then press again, up to
        // three times; on its own the step needs the first press to work.
        const maxPresses = globalThis._probeLiveLockscreenRan ? 3 : 1;
        let presses = 0;
        do {
            presses++;
            keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
            try {
                pressKey(keyboard, Clutter.KEY_v);
            } finally {
                keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
            }
        } while (!await poll(() => feature._popup.isOpen, 1000) && presses < maxPresses);
        if (presses > 1 && feature._popup.isOpen)
            log(`clipboard Super+V: popup opened on press ${presses}`);
        await until('virtual Super+V opens the clipboard popup', () => feature._popup.isOpen);
        feature._popup.close({animate: false});

        await until('calendar is ready before lock', () => {
            const source = Main.panel.statusArea.dateMenu._eventSource;
            return source && (!('_initialized' in source) || source._initialized);
        });
        const beforeLock = trayChanges;
        shield.lock(false);
        await until('clipboard is disabled while locked', () => shield.locked &&
            Main.sessionMode.currentMode === 'unlock-dialog' && !ext.stateObj._features.has('clipboard'));
        check('clipboard Super+V: lock keeps the tray bindings', taken() && trayChanges === beforeLock);
        shield.deactivate(false);
        await until('session unlocks', () => !shield.locked && Main.sessionMode.currentMode === 'user');
        await featureReady(ext, 'clipboard');
        check('clipboard Super+V: unlock keeps the tray bindings', taken() && trayChanges === beforeLock);

        shell.reset(key);
        await until('resetting the tray shortcut takes Super+V again', taken);

        settings.set_boolean('clipboard-enabled', false);
        await until('turning off clipboard resets the tray to stock', () => !ext.stateObj._features.has('clipboard') &&
            shell.get_user_value(key) === null && shell.get_strv(key).join() === '<Super>v,<Super>m');
        settings.set_boolean('clipboard-enabled', true);
        await featureReady(ext, 'clipboard');
        await until('turning on clipboard takes Super+V again', taken);
    } finally {
        shell.disconnect(changed);
        if (shield.locked) {
            shield.deactivate(false);
            await poll(() => !shield.locked && Main.sessionMode.currentMode === 'user', 5000);
        }
        ext.stateObj._features.get('clipboard')?._popup.close({animate: false});
        for (const [name, value] of saved) {
            if (value)
                settings.set_value(name, value);
            else
                settings.reset(name);
        }
    }
    const errors = shellErrorsSince(offset, /JS ERROR|CRITICAL/);
    check('clipboard Super+V: no Shell errors', !errors.length, errors);
}

async function clipboardClosedRows(ext, check) {
    const feature = await featureReady(ext, 'clipboard');
    const {pressKey} = await import(`file://${ext.path}/lib/insertText.js`);
    const {getShadeReveal} = await import(`file://${ext.path}/lib/shadeReveal.js`);
    const panel = feature._panel.menu;
    const popup = feature._popup;
    const pointer = globalThis._probePointer;
    const savedPointer = global.get_pointer().slice(0, 2);
    const move = (x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x), Math.round(y));
    const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
    await feature._pinsLoaded;
    const saved = [feature._pins, feature._items, feature._newestHash];
    const [pin, ...recent] = ['Design notes', 'Appointment details', 'Train ticket'].map(text => feature._text(text));
    const expected = [pin, ...recent];
    let restoreScale;
    try {
        if (scale !== 1)
            restoreScale = await probeScale(check, scale, false, Number.isInteger(scale) ? 2 : null);
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        move(area.x + area.width / 4, area.y + area.height / 4);
        await paintFrame();
        feature._pins = [pin];
        feature._items = recent;
        feature._newestHash = pin.hash;
        feature._refresh();

        for (const [name, menu, open] of [
            ['top bar', panel, () => panel.open({triggerEvent: null})],
            ['shortcut', popup, () => feature._togglePopup()],
        ]) {
            const content = feature._scrollViews.get(menu);
            const until = (test, predicate) => waitForCheck(`clipboard closed rows: ${name} ${test}`, predicate, check);
            const ready = () => menu.isOpen && menu.actor.mapped && !content.opening &&
                !getShadeReveal(menu)?.running && !menu.actor.get_transition('opacity');
            const sameOrder = () => content.rows.length === expected.length &&
                content.rows.every((row, i) => row.item === expected[i]);
            const empty = () => !menu.actor.visible && !menu.isOpen && !content.list.get_n_children() &&
                !content.rows.length && !content.stops.size && !content.numbers.length &&
                [content.initial, content.selected, content.contextRow, content.reveal].every(row => row === null);
            const focused = () => ready() && global.stage.get_key_focus() === content.rows[0]?.buttons[0];
            open();
            await until('opens with rows in order', () => ready() && sameOrder());
            const openingRows = content.rows;
            menu.close();
            await paintFrame();
            check(`clipboard closed rows: ${name} keeps rows during close`, menu.actor.visible && content.rows === openingRows);
            open();
            await until('reopens during close with rows in order', () => ready() && sameOrder());
            if (menu === panel)
                check('clipboard closed rows: reversing the shade keeps the same actors', content.rows === openingRows);
            menu.close();
            await until('releases rows after animated close', empty);

            if (menu === panel) {
                feature._panel.grab_key_focus();
                pressKey(bouncerKeyboardDevice(), Clutter.KEY_Return);
            } else {
                open();
            }
            await until('keyboard reopen focuses the first row in order', () => focused() && sameOrder());
            const focusedButton = global.stage.get_key_focus();
            menu.close({animate: false});
            await until('releases rows and focus after instant close', () => empty() && global.stage.get_key_focus() !== focusedButton);

            const samples = [];
            for (let i = 0; i < 5; i++) {
                let firstPaint = 0;
                const id = global.stage.connect('after-paint', () => {
                    if (!firstPaint && menu.actor.mapped)
                        firstPaint = GLib.get_monotonic_time();
                });
                try {
                    const start = GLib.get_monotonic_time();
                    open();
                    await until('paints a warm opening', () => firstPaint > 0 && ready());
                    if (firstPaint)
                        samples.push((firstPaint - start) / 1000);
                } finally {
                    global.stage.disconnect(id);
                    menu.close({animate: false});
                }
                await paintFrame();
            }
            samples.sort((a, b) => a - b);
            log(`clipboard closed rows: ${name} warm first-paint ms ${JSON.stringify({median: samples[2], samples})}`);
        }
    } finally {
        panel.close({animate: false});
        popup.close({animate: false});
        [feature._pins, feature._items, feature._newestHash] = saved;
        feature._refresh();
        move(...savedPointer);
        await restoreScale?.();
    }
}

async function clipboard(ext, check) {
    const feature = ext.stateObj._features.get('clipboard');
    if (!feature) {
        log('clipboard: SKIP feature disabled');
        return;
    }
    const {pressKey} = await import(`file://${ext.path}/lib/insertText.js`);
    const {ignoreNextCopy} = await import(`file://${ext.path}/features/clipboard.js`);
    const {isLightShell} = await import(`file://${ext.path}/lib/shellStyle.js`);
    const seat = global.stage.context.get_backend().get_default_seat();
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const savedPointer = global.get_pointer().slice(0, 2);
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const savedScheme = desktop.get_user_value('color-scheme');
    const savedTextScale = desktop.get_user_value('text-scaling-factor');
    const popup = feature._popup;
    const panelMenu = feature._panel.menu;
    const content = feature._scrollViews.get(popup);
    const direction = popup.actor.get_text_direction();
    const systemClipboard = St.Clipboard.get_default();
    const clipboardType = St.ClipboardType.CLIPBOARD;
    const clipboardText = () => new Promise(resolve =>
        systemClipboard.get_text(clipboardType, (_clipboard, value) => resolve(value)));
    const savedClipboard = await clipboardText();
    await feature._pinsLoaded;
    const saved = {recent: feature._items, pins: feature._pins, newest: feature._newestHash, style: popup.actor.style};
    const until = (name, predicate, detail) => waitForCheck(`clipboard: ${name}`, predicate, check, detail);
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const textScale = Number(GLib.getenv('PROBE_TEXT_SCALE') || 1);
    const press = symbol => pressKey(keyboard, symbol);
    const move = (x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x), Math.round(y));
    const opener = () => {
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        move(area.x + area.width / 4, area.y + area.height / 4);
    };
    const close = async () => {
        popup.close({animate: false});
        panelMenu.close({animate: false});
        await until('menu and modal grab released', () =>
            !popup.actor.visible && !panelMenu.actor.visible && Main.modalCount === 0);
    };
    const open = async (name, item) => {
        opener();
        await paintFrame();
        feature._togglePopup();
        await until(name, () => popup.isOpen && popup.actor.mapped && popup._boxPointer.opacity === 255 &&
            (item ? content.selected?.item === item : global.stage.key_focus === content.panel.header));
    };
    const scheme = async light => {
        desktop.set_string('color-scheme', light ? 'default' : 'prefer-dark');
        // The new theme is built in idle time, which can take a while on a busy machine.
        await waitForCheck(`clipboard: ${light ? 'light' : 'dark'} scheme applied`,
            () => isLightShell() === light, check, undefined, 15000);
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
        await paintFrame();
    };
    let restoreScale, child, output;
    try {
        if (requested !== 1)
            restoreScale = await probeScale(check, requested, false, Number.isInteger(requested) ? 2 : null);
        await paintFrame();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        check('clipboard: requested display and text scale active',
            Math.abs(global.display.get_monitor_scale(Main.layoutManager.primaryIndex) - requested) < 0.01 &&
            scale === (Number.isInteger(requested) ? requested : 1) &&
            desktop.get_double('text-scaling-factor') === textScale);
        const button = feature._panel;
        await checkCompactHighlight('clipboard', button, check);
        if (mode === 'shots') {
            button.add_style_pseudo_class('checked');
            await wait(400);
            await shot('clipboard-button', button, 16);
            button.remove_style_pseudo_class('checked');
        }
        await probeDesktop(ext, check, 'clipboard');

        const pin = feature._text('218 Harbor Lane, Suite 4');
        const newest = feature._text('Review notes. ');
        const link = feature._text('https://example.org/guides/window-layouts');
        const third = feature._text('Gate B14');
        const long = feature._text('Remember to bring the notes for tomorrow’s design review. We will go through the updated screens together.');
        const png = GLib.base64_decode('iVBORw0KGgoAAAANSUhEUgAAAKAAAABkAQMAAAA7eKnMAAAABlBMVEUwK1F3cazcRxERAAAAKklEQVR42mNgAALG/3DQwAADo4KjgiQKglijgqOCo4KDT3C0sBoVpJIgAN56xgklDjAQAAAAAElFTkSuQmCC');
        const image = feature._image(new GLib.Bytes(png), 'image/png');
        feature._pins = [pin];
        feature._items = [newest, link, third, image, long];
        feature._newestHash = newest.hash;
        feature._refresh();

        panelMenu.open({triggerEvent: null});
        const panel = feature._scrollViews.get(panelMenu);
        await until('pointer-opened top bar menu has no selected row',
            () => panelMenu.isOpen && global.stage.key_focus === panel.panel.header && !panel.selected);
        press(Clutter.KEY_Down);
        await until('first Down in the top bar menu selects the newest copy',
            () => panel.selected?.item === newest);
        await close();
        button.grab_key_focus();
        press(Clutter.KEY_Return);
        await until('keyboard-opened top bar menu selects the newest copy',
            () => panelMenu.isOpen && panel.selected?.item === newest);
        await close();
        button.grab_key_focus();
        press(Clutter.KEY_Return);
        press(Clutter.KEY_Return);
        await until('pressing Enter twice on the top bar button closes the menu again', () => !panelMenu.isOpen);
        check('clipboard: pressing Enter twice keeps the history', feature._items.length === 5);
        feature._newestHash = newest.hash;
        feature._refresh();
        await close();

        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE});
        launcher.set_environ(global.create_app_launch_context(0, -1).get_environment());
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        const display = global.context.get_wayland_compositor()?.get_wayland_display();
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        child = launcher.spawnv(['zenity', '--entry', '--title=Andromeda clipboard probe', '--text=Clipboard paste target']);
        child.communicate_utf8_async(null, null, (process, response) => {
            try {
                const [, stdout] = process.communicate_utf8_finish(response);
                output = {success: process.get_successful(), stdout};
            } catch (error) {
                output = {error: error.message};
            }
        });
        const pid = Number(child.get_identifier());
        const findEntry = () => global.display.list_all_windows().find(window => window.get_pid() === pid);
        await until('GTK entry mapped', () => {
            const entry = findEntry();
            return entry && windowMotionDone(entry);
        });
        const entry = findEntry();
        Main.activateWindow(entry);
        const caret = () => Main.inputMethod._cursorRect?.x;
        await until('GTK entry focused', () => global.display.focus_window === entry && Main.inputMethod._currentFocus);

        await open('shortcut popup selects the newest copy with a pin present', newest);
        const row = content.selected;
        check('clipboard: opening gives a ring without revealing row buttons',
            row.actor.has_style_pseudo_class('selected') && !row.actor.has_style_pseudo_class('highlighted') &&
            row.buttons.slice(1).every(button => !button.reactive && button.opacity === 0));
        const initialCaret = caret();
        press(Clutter.KEY_Return);
        await until('Enter pastes the newest copy into the GTK entry', () =>
            !popup.isOpen && global.display.focus_window === entry && caret() > initialCaret);
        const secondCaret = caret();

        await open('shortcut popup reopens for number keys', newest);
        press(Clutter.KEY_Down);
        await until('Down selects the next row and reveals its buttons',
            () => content.selected?.item === link && content.selected.buttons.slice(1).every(button => button.reactive));
        await paintFrame();
        const selected = content.selected;
        const tile = allocatedBounds(selected.actor);
        const strip = allocatedBounds(selected.strip);
        check('clipboard: buttons stay inside the 2px focus ring',
            strip.x >= tile.x + 2 * scale - 1 && strip.y >= tile.y + 2 * scale - 1 &&
            strip.right <= tile.right - 2 * scale + 1 && strip.bottom <= tile.bottom - 2 * scale + 1,
            {tile, strip, scale});
        press(direction === Clutter.TextDirection.RTL ? Clutter.KEY_Left : Clutter.KEY_Right);
        await until('horizontal arrow focuses Remove', () => global.stage.key_focus === selected.buttons[1]);
        press(Clutter.KEY_3);
        await until('3 pastes from an action button into the GTK entry', () =>
            !popup.isOpen && global.display.focus_window === entry && caret() > secondCaret);
        press(Clutter.KEY_Return);
        await until('GTK reports the entry text', () => !!output);
        if (output)
            child = null;
        check('clipboard: GTK received the newest and third items',
            output?.success && output.stdout === `${newest.text}${third.text}\n`, output);
        await close();

        feature._items = [newest, link, third, image, long];
        feature._newestHash = newest.hash;
        feature._refresh();
        if (mode === 'shots')
            await scheme(true);
        await open('shortcut popup opens for Delete', newest);
        const header = content.panel.header;
        if (mode === 'shots') {
            await until('image dimensions are available for screenshots',
                () => content.rows.find(row => row.item === image).buttons[0].accessible_name.includes('160 × 100'));
            await shot('clipboard-light', popup._boxPointer);
            await scheme(false);
            await shot('clipboard-dark', popup._boxPointer);
            await scheme(true);
            const target = allocatedBounds(content.selected.actor);
            move(target.x + 20 * scale, target.y + 20 * scale);
            await until('pointer hover reveals actions', () => content.selected.actor.hover);
            await shot('clipboard-hover', popup._boxPointer);
            opener();
        }
        press(Clutter.KEY_Down);
        await until('row before Delete is selected', () => content.selected?.item === link);
        press(Clutter.KEY_Delete);
        await until('Delete keeps the popup open and selects the next row', () =>
            popup.isOpen && content.selected?.item === third && content.selected.buttons[1].reactive &&
            !feature._items.includes(link));
        check('clipboard: list updates retain the header', content.panel.header === header);
        feature._newestHash = pin.hash;
        feature._refresh();
        check('clipboard: Clear is visible with Recent items', content.clear.visible);
        const clearBounds = allocatedBounds(content.clear);
        move(clearBounds.x + clearBounds.width / 2, clearBounds.y + clearBounds.height / 2);
        const {_container: tooltip, _label: tooltipLabel} = feature._tooltip;
        await until('hovering Clear shows its tooltip', () => tooltip.visible && tooltip.opacity === 255 &&
            tooltipLabel.text === content.clear.accessible_name);
        const siblings = tooltip.get_parent().get_children();
        check('clipboard: the tooltip is above the popup', siblings.indexOf(tooltip) > siblings.indexOf(popup.actor));
        if (mode === 'shots')
            await shot('clipboard-tooltip', popup._boxPointer);
        opener();
        await until('leaving Clear hides its tooltip', () => !tooltip.visible);
        content.clear.emit('clicked', Clutter.BUTTON_PRIMARY);
        check('clipboard: Clear hides itself and preserves pins without the Ctrl+V hint',
            !content.clear.visible && popup.isOpen && content.rows.length === 1 &&
            content.selected?.item === pin && !content.rows[0].buttons[0].accessible_name.includes('Ctrl+V'));
        await close();

        feature._pins = [];
        feature._refresh();
        await open('empty popup focuses its header', null);
        check('clipboard: empty tile and no Clear button', !content.rows.length && !content.clear.visible &&
            content.list.get_first_child().has_style_class_name('andromeda-clipboard-empty'));
        if (mode === 'shots')
            await shot('clipboard-empty', popup._boxPointer);
        await close();

        desktop.set_double('text-scaling-factor', 1.5);
        await paintFrame();
        check('clipboard: overflow is tested at Large Text 1.5', desktop.get_double('text-scaling-factor') === 1.5);
        const cap = 360;
        popup.actor.style = `max-height: ${cap}px;`;
        feature._pins = Array.from({length: 15}, (_, index) => feature._text(`Pinned item ${index + 1}`));
        feature._items = [newest, link, third, image, long];
        feature._newestHash = newest.hash;
        feature._refresh();
        await open('many pins keep the newest copy selected', newest);
        const {scrollView} = content;
        const adjustment = scrollView.vadjustment;
        await until('overflow stays capped and scrolls to the newest copy', () =>
            popup.actor.height <= cap * scale + 1 && scrollView.overlay_scrollbars && scrollView.vscrollbar_visible &&
            adjustment.upper > adjustment.page_size + 1 && adjustment.value > 0 && !adjustment.get_transition('value'));
        const bar = scrollView.get_children().find(child => child instanceof St.ScrollBar &&
            child.get_children().some(actor => actor.has_style_class_name('vhandle')));
        const handle = bar.get_children().find(child => child.has_style_class_name('vhandle'));
        for (const rtl of [false, true]) {
            const name = rtl ? 'RTL' : 'LTR';
            popup.actor.set_text_direction(rtl ? Clutter.TextDirection.RTL : Clutter.TextDirection.LTR);
            opener();
            await paintFrame();
            await until(`${name} scrollbar at rest`, () => !bar.has_style_pseudo_class('wide'));
            for (const wide of [false, true]) {
                if (wide) {
                    const thumb = allocatedBounds(handle);
                    move(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2);
                    await until(`${name} scrollbar widens on hover`, () => bar.has_style_pseudo_class('wide'));
                    await paintFrame();
                }
                const bounds = allocatedBounds(bar);
                const rows = content.rows.map(view => allocatedBounds(view.actor));
                const clear = rows.every(row => rtl ? row.x >= bounds.right + 2 * scale - 1
                    : row.right <= bounds.x - 2 * scale + 1);
                check(`clipboard: ${name} ${wide ? 'wide' : 'resting'} scrollbar stays beside the rows`,
                    clear, {bar: bounds, row: rows[0], scale});
            }
            if (mode === 'shots') {
                opener();
                adjustment.value = 0;
                await paintFrame();
                await shot(rtl ? 'clipboard-rtl' : 'clipboard-many-pins', popup._boxPointer);
            }
        }
    } finally {
        child?.force_exit();
        try {
            await close();
        } finally {
            popup.actor.set_text_direction(direction);
            popup.actor.style = saved.style;
            if (savedClipboard !== null)
                ignoreNextCopy(savedClipboard);
            systemClipboard.set_text(clipboardType, savedClipboard ?? '');
            feature._items = saved.recent;
            feature._pins = saved.pins;
            feature._newestHash = saved.newest;
            feature._refresh();
            if (savedScheme)
                desktop.set_value('color-scheme', savedScheme);
            else
                desktop.reset('color-scheme');
            if (savedTextScale)
                desktop.set_value('text-scaling-factor', savedTextScale);
            else
                desktop.reset('text-scaling-factor');
            move(...savedPointer);
            try {
                // Mutter's input thread still holds the queued motion. Disposing the device first crashes the Shell.
                await paintFrame();
                await paintFrame();
                pointer.run_dispose();
                keyboard.run_dispose();
            } finally {
                await restoreScale?.();
            }
        }
    }
}

async function clipboardPins(ext, check) {
    let feature = ext.stateObj._features.get('clipboard');
    if (!feature)
        return;
    await probeDesktop(ext, check, 'clipboard-pins');
    await feature._pinsLoaded;
    const saved = [...feature._pins];
    const history = [...feature._items];
    const newestHash = feature._newestHash;
    const clipboard = St.Clipboard.get_default();
    const clipboardText = () => new Promise(resolve =>
        clipboard.get_text(St.ClipboardType.CLIPBOARD, (_clipboard, text) => resolve(text)));
    const savedClipboard = await clipboardText();
    const {ignoreNextCopy} = await import(`file://${ext.path}/features/clipboard.js`);
    const {pressKey} = await import(`file://${ext.path}/lib/insertText.js`);
    const keyboard = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const until = (name, predicate) => waitForCheck(`clipboard-pins: ${name}`, predicate, check);
    const Feature = feature.constructor;
    const directory = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/andromeda/clipboard`);
    try {
        feature._pins.length = 0;
        feature._items.length = 0;
        const text = feature._text('Persistent clipboard probe');
        const image = feature._image(new GLib.Bytes(GLib.base64_decode(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==')), 'image/png');
        feature._remember(text);
        feature._remember(image);
        text.copiedAt -= 60000;
        const copiedAt = Date.now();
        feature._remember(feature._text(text.text));
        check('clipboard-pins: recopy refreshes retained timestamp', feature._items[0] === text &&
            text.copiedAt >= copiedAt && feature._items.length === 2);
        await feature._togglePin(text);
        await feature._togglePin(image);
        check('clipboard-pins: pins excluded from history limit', feature._items.length === 0);
        const manifest = directory.get_child('pins.json');
        const [, data] = manifest.load_contents(null);
        const pins = JSON.parse(new TextDecoder().decode(data));
        const imageFile = directory.get_child(pins.find(pin => pin.type === 'image').file);
        check('clipboard-pins: private files', [manifest, imageFile].every(file =>
            file.query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null)
                .get_attribute_uint32('unix::mode') % 512 === 0o600));
        feature.disable();
        feature = new Feature(ext.stateObj, ext.stateObj.getSettings());
        ext.stateObj._features.set('clipboard', feature);
        feature.enable();
        await feature._pinsLoaded;
        check('clipboard-pins: reload text and image', feature._pins.length === 2 &&
            feature._pins.some(pin => pin.text === text.text) &&
            feature._pins.some(pin => pin.bytes?.equal(image.bytes)));
        feature._remember(feature._text('Clear only this recent item'));
        const {clear} = feature._scrollViews.get(feature._panel.menu);
        clear.emit('clicked', Clutter.BUTTON_PRIMARY);
        check('clipboard-pins: Clear recent items keeps pins and hides itself',
            feature._items.length === 0 && feature._pins.length === 2 && !clear.visible);
        const loadedImage = feature._pins.find(pin => pin.type === 'image');
        feature._remember(loadedImage);
        feature._togglePopup();
        const popup = feature._popup;
        const content = feature._scrollViews.get(popup);
        await until('the newest copy is selected in Pinned', () => content.selected?.item === loadedImage);
        const towardPin = popup.actor.get_text_direction() === Clutter.TextDirection.RTL ? Clutter.KEY_Left : Clutter.KEY_Right;
        pressKey(keyboard, towardPin);
        await until('arrow focuses Remove', () => global.stage.key_focus === content.selected?.buttons[1]);
        pressKey(keyboard, towardPin);
        if (content.selected.share) {
            await until('arrow focuses Swoop Share', () => global.stage.key_focus === content.selected?.share);
            pressKey(keyboard, towardPin);
        }
        await until('arrow focuses Unpin', () => global.stage.key_focus === content.selected?.pin);
        await feature._togglePin(loadedImage);
        check('clipboard-pins: unpin preserves the selected image and its focused button', popup.isOpen &&
            content.selected?.item === loadedImage && global.stage.key_focus === content.selected.pin &&
            content.selected.pin.accessible_name === 'Pin');
        popup.close({animate: false});
        check('clipboard-pins: unpin deletes image', !imageFile.query_exists(null));
        check('clipboard-pins: unpin returns image to Recent', feature._items[0] === loadedImage &&
            !loadedImage.pinnedAt && feature._pins.length === 1);
        for (let i = 0; i < 5; i++)
            feature._remember(feature._text(`Recent clipboard probe ${i}`));
        const loadedText = feature._pins[0];
        const timestamp = loadedText.copiedAt;
        await feature._togglePin(loadedText);
        check('clipboard-pins: unpin bounds Recent and keeps copy time', feature._items.length === 5 &&
            feature._items[0] === loadedText && loadedText.copiedAt === timestamp && !loadedText.pinnedAt);
        await feature._togglePin(loadedText);
        await feature._togglePin(loadedText, true);
        check('clipboard-pins: remove discards pinned item', !feature._pins.some(pin => pin.hash === text.hash) &&
            !feature._items.some(item => item.hash === text.hash));
    } finally {
        keyboard.run_dispose();
        feature._popup.close({animate: false});
        feature._pins.splice(0, feature._pins.length, ...saved);
        feature._items.splice(0, feature._items.length, ...history);
        feature._newestHash = newestHash;
        await feature._savePins();
        feature._refresh();
        if (savedClipboard !== null) {
            ignoreNextCopy(savedClipboard);
            clipboard.set_text(St.ClipboardType.CLIPBOARD, savedClipboard);
            await clipboardText();
        }
    }
}

export {clipboard, clipboardClosedRows, clipboardPasswords, clipboardPins, clipboardShare, clipboardSuperV};

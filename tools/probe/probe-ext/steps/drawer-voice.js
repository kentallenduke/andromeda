import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {allocatedBounds, bouncerKeyboardDevice, featureReady, mode, motionPreferenceSettled,
    paintFrame, poll, probeDesktop, probeScale, qsPointerDevice, shot, wait} from '../common.js';
import {tapKey} from '../interactionPerf.js';

const now = () => GLib.get_monotonic_time();

async function clickAt(x, y) {
    const pointer = qsPointerDevice();
    for (let i = 0; i < 2; i++) {
        pointer.notify_absolute_motion(now(), Math.round(x), Math.round(y));
        await paintFrame();
    }
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    await paintFrame();
}

async function click(actor) {
    await paintFrame();
    const {x, y, width, height} = allocatedBounds(actor);
    await clickAt(x + width / 2, y + height / 2);
}

async function withDrawer(ext, check, name, run) {
    const fake = GLib.getenv('ANDROMEDA_RAMBLER_FAKE');
    if (!fake || GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('Drawer voice probes require the isolated Dictation fixture');
    const settings = ext.stateObj._settings;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const keys = ['rambler-enabled', 'rambler-shortcut', 'rambler-ready-notified', 'rambler-language', 'rambler-detect-language',
        'drawer-web-suggestions', 'drawer-translate', 'local-model-ready', 'local-model-server', 'local-model-name', 'tips-used',
        'prefs-initial-page', 'prefs-initial-search'];
    const saved = keys.map(key => [settings, key, settings.get_user_value(key)]);
    saved.push([iface, 'color-scheme', iface.get_user_value('color-scheme')]);
    const [x, y] = global.get_pointer();
    const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
    const textScale = Number(GLib.getenv('PROBE_TEXT_SCALE') || 1);
    const until = async (message, predicate) => check(`${name}: ${message}`, await poll(predicate, 5000));
    const keyboard = bouncerKeyboardDevice();
    const drawer = await featureReady(ext, 'app-drawer');
    const focused = () => drawer.isOpen && !drawer._grab.is_revoked() && drawer._entry.clutter_text.has_key_focus();
    let restoreScale;
    try {
        await probeDesktop(ext, check, name);
        if (scale !== 1)
            restoreScale = await probeScale(check, scale, false, Number.isInteger(scale) ? 2 : null);
        check(`${name}: requested display and text scales`, (scale === 1 || Math.abs(restoreScale?.scale - scale) < 0.01) &&
            Math.abs(iface.get_double('text-scaling-factor') - textScale) < 0.01);
        const monitor = Main.layoutManager.primaryMonitor;
        const open = async (keepOverview = false) => {
            drawer.open(null, monitor.index, {keepOverview});
            // The first opening in a fresh shell takes 1 s, and over 5 s while the host is busy.
            check(`${name}: drawer opened with focus`, await poll(() => focused() && !drawer.isAnimating &&
                drawer._micIcon.mapped && drawer._micIcon.has_allocation(), 15000));
        };
        const openIntro = async () => {
            await open();
            await click(drawer._micIcon);
            await until('off mic closes drawer and opens intro on its monitor', () => {
                const intro = drawer._dictationIntro;
                return !drawer.isOpen && !drawer._actor.visible && intro?.mapped && intro.opacity === 255 &&
                    intro._monitorConstraint.index === monitor.index && global.stage.get_grab_actor() === intro;
            });
            return drawer._dictationIntro;
        };
        tapKey(keyboard, Clutter.KEY_Shift_L);
        settings.set_boolean('rambler-enabled', false);
        settings.set_boolean('rambler-ready-notified', true);
        settings.set_strv('rambler-shortcut', ['<Super>d']);
        settings.set_string('rambler-language', 'en');
        settings.set_boolean('rambler-detect-language', false);
        settings.set_boolean('drawer-web-suggestions', false);
        await run({settings, iface, drawer, keyboard, open, openIntro, focused, until, fake, monitor,
            suffix: `s${scale}-text${textScale}`});
    } finally {
        drawer._dictationIntro?.close();
        drawer.close(false);
        Main.overview.hide();
        await poll(() => !drawer._dictationIntro && !Main.overview.visible);
        settings.set_boolean('rambler-enabled', false);
        for (const [owner, key, value] of saved.reverse()) {
            if (value)
                owner.set_value(key, value);
            else
                owner.reset(key);
        }
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
        await motionPreferenceSettled(ext);
        await restoreScale?.();
        qsPointerDevice().notify_absolute_motion(now(), x, y);
    }
}

export async function drawerMic(ext, check) {
    await withDrawer(ext, check, 'drawer mic', async ({drawer, keyboard, settings, until, open, openIntro, focused, fake, suffix}) => {
        settings.set_boolean('rambler-enabled', true);
        const rambler = await featureReady(ext, 'rambler');
        await until('fake speech helper ready', () => rambler._modelStatus[0] === 'ready');
        const mixer = rambler._mixer;
        rambler._mixer = {get_default_source: () => ({is_muted: false})};
        const mic = drawer._micIcon, clear = drawer._clearIcon, entry = drawer._entry;
        const text = entry.clutter_text;
        const key = symbol => tapKey(keyboard, symbol);
        const listening = () => drawer.isOpen && drawer._grab.is_revoked() && rambler._pill.has_style_pseudo_class('live') &&
            global.stage.get_grab_actor() === rambler._pill && mic.checked && mic.accessible_name === 'Stop dictating';
        const slot = button => {
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const icon = allocatedBounds(button), field = allocatedBounds(text);
            return button.child.icon_size === 24 && Math.abs(icon.width - 48 * scale) <= 1 &&
                Math.abs(icon.height - 48 * scale) <= 1 && (field.right <= icon.x + 1 || field.x >= icon.right - 1);
        };
        try {
            await open();
            check('drawer mic: empty field has only the mic, clear of the text', mic.accessible_name === 'Dictate' &&
                !clear.visible && slot(mic) && mic.child.gicon.get_file().get_basename() === 'andromeda-microphone-symbolic.svg');
            key(Clutter.KEY_x);
            await until('typing swaps in only the clear button', () => entry.get_text() === 'x' &&
                !mic.visible && clear.mapped && clear.has_allocation() && slot(clear));
            await click(clear);
            await until('clear restores the mic', () => focused() && mic.mapped && !clear.visible && !entry.get_text());
            await click(mic);
            await until('mic starts a live pill above the open drawer', listening);
            await wait(350);
            check('drawer mic: drawer survives the grab revocation idle', listening());
            if (mode === 'shots')
                await shot(`drawer-mic-listening-${suffix}`, entry);
            key(Clutter.KEY_Escape);
            await until('Esc cancels only the pill and returns focus', () => focused() && !entry.get_text() &&
                !mic.checked && mic.accessible_name === 'Dictate' && rambler._session.phase === 'idle');
            key(Clutter.KEY_Escape);
            await until('second Esc closes drawer and clears field', () => !drawer.isOpen && !rambler._field);

            await open();
            await click(mic);
            await until('mic restarts', listening);
            await wait(350);
            key(Clutter.KEY_Return);
            await until('Writing returns focus to the drawer', () => focused() && rambler._session.phase === 'writing');
            let insertedWithFocus = false;
            const changed = text.connect('text-changed', () => { insertedWithFocus = focused(); });
            try {
                // Like a bar menu, a drawer control can borrow the grab without closing the drawer.
                const grab = Main.pushModal(drawer._panel);
                try {
                    await until('result waits while another modal owns focus', () =>
                        rambler._session.phase === 'inserting' && drawer.isOpen && drawer._grab.is_revoked() &&
                        drawer._panel.has_key_focus() && !entry.get_text());
                } finally {
                    Main.popModal(grab);
                }
                await until('transcript lands with focus and drives the normal search results', () =>
                    insertedWithFocus && focused() && entry.get_text() === fake && drawer._renderedQuery === fake &&
                    drawer._resultRows.get('web-query')?.mapped && clear.visible && !mic.visible);
            } finally {
                text.disconnect(changed);
            }
            drawer.close(false);

            Main.overview.show();
            await until('overview settled', () => Main.overview.visible && !Main.overview.animationInProgress);
            await open(true);
            entry.set_text('😀 Hello old tail');
            text.set_selection(8, 11);
            check('drawer mic: overview action mode and no visible mic', Main.actionMode === Shell.ActionMode.OVERVIEW && !mic.visible);
            keyboard.notify_keyval(now(), Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
            keyboard.notify_keyval(now(), Clutter.KEY_d, Clutter.KeyState.PRESSED);
            try {
                await until('Super+D starts with a nonempty query above overview', listening);
                await wait(350);
            } finally {
                keyboard.notify_keyval(now(), Clutter.KEY_d, Clutter.KeyState.RELEASED);
                keyboard.notify_keyval(now(), Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
            }
            const joined = fake.replace(/^\p{L}/u, letter => letter.toLowerCase());
            await until('shortcut replaces the selection and leaves the caret after the transcript', () =>
                focused() && entry.get_text() === `😀 Hello ${joined} tail` && text.cursor_position === 8 + [...joined].length);
            drawer.close(false);
            check('drawer mic: shortcut returns to normal mode', Main.wm._allowedKeybindings['rambler-shortcut'] === Shell.ActionMode.NORMAL);
            await probeDesktop(ext, check, 'drawer mic');
        } finally {
            rambler._mixer = mixer;
        }
        settings.set_boolean('rambler-enabled', false);
        await openIntro();
        key(Clutter.KEY_Escape);
        await until('Esc dismisses the intro', () => !drawer._dictationIntro && !Main.modalCount);
    });
}

export async function dictationIntro(ext, check) {
    const {RamblerFeature} = await import(`file://${ext.path}/features/rambler.js`);
    const {DICTATION_LANGUAGE_CHOICES} = await import(`file://${ext.path}/lib/ramblerHelper.js`);
    await withDrawer(ext, check, 'dictation intro', async ({settings, iface, drawer, openIntro, until, focused, monitor, suffix}) => {
        const prepare = RamblerFeature.prototype._prepare;
        let attempts = 0;
        RamblerFeature.prototype._prepare = function () {
            attempts++;
            this._helperEvent({event: 'progress', stage: 'engine', value: 0.45});
        };
        const writes = [];
        const signals = ['rambler-enabled', 'rambler-language'].map(key =>
            settings.connect(`changed::${key}`, () => writes.push(key)));
        const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
        const capture = async (intro, step) => {
            for (const scheme of mode === 'shots' ? ['light', 'dark'] : ['current']) {
                if (scheme !== 'current') {
                    iface.set_string('color-scheme', `prefer-${scheme}`);
                    await ext.stateObj._features.get('dynamic-color')?.whenIdle();
                    await motionPreferenceSettled(ext);
                    await until(`card matches ${scheme}`, () => intro._card.has_style_class_name('andromeda-setup-dark') === (scheme === 'dark'));
                }
                await paintFrame();
                await until(`step ${step} allocated`, () => intro._card.has_allocation() && intro._step === step);
                const labels = walk(intro._card).filter(actor => actor instanceof St.Label && actor.mapped);
                check(`dictation intro: step ${step} labels fit and dots follow progress`,
                    labels.every(actor => actor.height >= Math.floor(actor.get_preferred_height(actor.width)[1])) &&
                    intro._dots.get_n_children() === 3 && intro._dots.accessible_name === `Step ${step} of 3`);
                if (mode === 'shots')
                    await shot(`dictation-intro-${step}-${scheme}-${suffix}`, intro._card);
            }
        };
        try {
            settings.set_strv('rambler-shortcut', ['<Control><Alt>k']);
            let intro = await openIntro();
            check('dictation intro: initial focus, custom shortcut, Beta and current language', intro._primary.has_key_focus() &&
                intro._primary.label === 'Turn on' && intro._body.text.includes('Ctrl+Alt+K') && intro._tag.text === 'Beta' &&
                intro._language === 'en');
            const selectSpanish = async () => {
                await click(intro._languageRow);
                await until('language dropdown opens', () => intro._menu.isOpen);
                const items = intro._menu._getMenuItems();
                check('dictation intro: same languages in Settings order',
                    items.map(item => item.label.text).join() === DICTATION_LANGUAGE_CHOICES.map(([, name]) => name).join());
                items.find(item => item.label.text === 'Español').activate(null);
                await until('Spanish selected locally', () => !intro._menu.actor.visible && intro._language === 'es');
            };
            await selectSpanish();
            await click(intro._secondary);
            await until('No thanks closes without writes', () => !drawer._dictationIntro && !writes.length);
            settings.set_strv('rambler-shortcut', []);
            intro = await openIntro();
            check('dictation intro: no shortcut clause when unset', !intro._body.text.includes('hold'));
            await clickAt(monitor.x + 10, monitor.y + 10);
            await until('shade dismisses without writes', () => !drawer._dictationIntro && !writes.length);
            settings.set_strv('rambler-shortcut', ['<Super>d']);
            intro = await openIntro();
            await capture(intro, 1);
            await selectSpanish();
            await click(intro._primary);
            await until('Turn on enables Dictation', () => settings.get_boolean('rambler-enabled'));
            const rambler = await featureReady(ext, 'rambler');
            await until('Turn on commits language before enabling and renders 45%', () =>
                writes.join() === 'rambler-language,rambler-enabled' && settings.get_string('rambler-language') === 'es' &&
                rambler._modelStatus[0] === 'installing' && rambler._modelStatus[1] === 45 &&
                intro._title.text === 'Getting Dictation ready' && intro._meter.progress === 0.45 && intro._progress.text === '45%' &&
                intro._primary.label === 'Next' && !intro._primary.reactive);
            await capture(intro, 2);
            rambler._helperEvent({event: 'progress', stage: 'model', value: 0.5, bytes: 415_000_000, total: 830_000_000});
            check('dictation intro: known sizes show megabytes', intro._meter.progress === 0.5 && intro._progress.text === '415 of 830 MB');
            rambler._helperEvent({event: 'error', code: 'no-network'});
            check('dictation intro: offline error offers retry', intro._title.text === "Couldn't get Dictation ready" &&
                intro._body.text === 'No internet connection.' &&
                intro._primary.label === 'Try again' && intro._primary.reactive);
            await click(intro._primary);
            await until('Try again repeats preparation', () => attempts === 2 && intro._meter.visible && intro._progress.text === '45%');
            rambler._helperEvent({event: 'ready'});
            check('dictation intro: ready title', intro._title.text === 'Try it');
            await capture(intro, 3);
            await click(intro._detectRow);
            await until('step 3 enables detection and keeps Done available', () =>
                settings.get_boolean('rambler-detect-language') && intro._step === 3 && intro._primary.reactive);
            await click(intro._primary);
            await until('Done restores the drawer on the same monitor with focus', () =>
                !drawer._dictationIntro && focused() && drawer._monitorIndex === monitor.index && !drawer._entry.get_text());
            drawer.close(false);
            settings.set_boolean('rambler-enabled', false);
            settings.set_boolean('rambler-ready-notified', false);
            intro = await openIntro();
            await click(intro._primary);
            await until('download starts again', () => intro._step === 2 && intro._meter.visible);
            const background = await featureReady(ext, 'rambler');
            await click(intro._secondary);
            await until('Close leaves Dictation enabled', () => !drawer._dictationIntro && settings.get_boolean('rambler-enabled'));
            background._helperEvent({event: 'ready'});
            check('dictation intro: background completion still posts the ready notice',
                !!background._readySource && settings.get_boolean('rambler-ready-notified') && !drawer.isOpen);
        } finally {
            for (const id of signals)
                settings.disconnect(id);
            RamblerFeature.prototype._prepare = prepare;
        }
    });
}

function labels(actor) {
    return actor instanceof St.Label ? [actor] : actor.get_children().flatMap(labels);
}

async function withTranslation(ext, settings, translate, run) {
    const {DrawerTranslate} = await import(`file://${ext.path}/features/drawerTranslate.js`);
    const original = DrawerTranslate.prototype._translate;
    DrawerTranslate.prototype._translate = translate;
    try {
        settings.set_boolean('drawer-translate', true);
        settings.set_string('local-model-server', '');
        settings.set_string('local-model-name', '');
        settings.set_boolean('local-model-ready', true);
        await run();
    } finally {
        DrawerTranslate.prototype._translate = original;
    }
}

export async function drawerTranslate(ext, check) {
    await withDrawer(ext, check, 'drawer translate', async ({drawer, keyboard, settings, iface, until, open, suffix}) => {
        const clipboard = St.Clipboard.get_default();
        const read = () => new Promise(resolve =>
            clipboard.get_text(St.ClipboardType.CLIPBOARD, (_clipboard, text) => resolve(text)));
        const saved = await read();
        const current = () => drawer._resultRows.get('translate');
        const setup = () => drawer._resultRows.get('translate-setup');
        const has = text => current()?.mapped && labels(current()).some(label => label.text === text);
        const query = 'translate good morning to spanish';
        const type = text => drawer._entry.set_text(text);
        const canRun = drawer._translateCanRunModel;
        const openPreferences = ext.stateObj.openPreferences;
        let installCheck, finishInstallCheck, installChecks = 0;
        let request, finish;
        const model = cancellable => new Promise(resolve => {
            request = cancellable;
            finish = resolve;
        });
        try {
            drawer._translateCanRunModel = true;
            drawer._checkInstalledModelReady = cancellable => new Promise(resolve => {
                installChecks++;
                installCheck = cancellable;
                finishInstallCheck = resolve;
            });
            await withTranslation(ext, settings, model, async () => {
                await open();
                type(query);
                check('drawer translate: pending card comes first', !request && has('Translating…') &&
                    drawer._resultButtons[0] === current());
                const spinner = () => current()?.child.get_first_child().get_last_child();
                await until('pending card spins', () => spinner()?.content instanceof St.SpinnerContent &&
                    spinner().mapped && spinner().opacity === 255 && spinner().width > 0);
                check('drawer translate: pending card offers Google Translate, not Copy',
                    current()?._drawerButtons.length === 2 &&
                    current()._drawerButtons[1].label === 'Open in Google Translate' &&
                    drawer._resultButtons[1] === current()._drawerButtons[1]);
                await until('pending card settled', () => drawer._searchProgress === 0 && !drawer._searchTimeline &&
                    !drawer._searchStarting && drawer._results.visible);
                if (mode === 'shots')
                    await shot(`drawer-translate-pending-${suffix}`, drawer._panel);
                await until('model requested after debounce', () => !!request);
                if (!request)
                    return;
                const pending = current();
                const started = request;
                drawer._queryChanged();
                await paintFrame();
                check('drawer translate: the same query keeps its running translation',
                    current() === pending && request === started && !started.is_cancelled());
                await click(labels(pending).find(label => label.text === 'Translating…'));
                await click(labels(pending).find(label => label.text === 'Copy'));
                check('drawer translate: pending clicks do not queue a copy', !drawer._translate.copyWhenReady);
                drawer._entry.grab_key_focus();
                tapKey(keyboard, Clutter.KEY_Return);
                await until('Enter in the entry queues a copy', () => drawer._translate.copyWhenReady);
                drawer._translate.copyWhenReady = false;
                pending.grab_key_focus();
                tapKey(keyboard, Clutter.KEY_Return);
                await until('Enter on the card queues a copy', () => drawer._translate.copyWhenReady);
                pending._drawerButtons[1].grab_key_focus();
                finish({translation: 'Buenos días', source: 'English'});
                let conditions;
                const translated = await poll(() => {
                    const card = current();
                    const values = card ? labels(card).map(label => label.text) : [];
                    conditions = {
                        mapped: !!card?.mapped, allocated: !!card?.has_allocation(),
                        translation: values.includes('Buenos días'), languages: values.includes('English → Spanish'),
                        original: values.includes('good morning'), copy: values.includes('Copy'),
                        // St.Button.label creates a Clutter.Text child, which labels() skips.
                        open: card?._drawerButtons?.[3]?.label === 'Open in Google Translate',
                        footer: values.includes('Your local model · on this computer'),
                    };
                    return Object.values(conditions).every(Boolean);
                }, 5000);
                check('drawer translate: translated card', translated, conditions);
                if (!translated)
                    return;
                const buttons = current()?._drawerButtons;
                check('drawer translate: card and buttons in keyboard order',
                    buttons?.length === 4 && buttons.every((button, i) => drawer._resultButtons[i] === button));
                check('drawer translate: focus stays on Open when the pending card is replaced', buttons[3].has_key_focus());
                check('drawer translate: pending Enter copied the translation', await read() === 'Buenos días');
                drawer._entry.grab_key_focus();
                if (mode === 'shots')
                    await shot(`drawer-translate-${suffix}`, drawer._panel);
                tapKey(keyboard, Clutter.KEY_Return);
                await until('Enter confirms Copy', () => has('Copied'));
                check('drawer translate: copied only the translation', await read() === 'Buenos días' && drawer.isOpen);
                tapKey(keyboard, Clutter.KEY_Down);
                await until('Down focuses the card', () => current()?.has_key_focus());
                tapKey(keyboard, Clutter.KEY_Down);
                await until('Down focuses Listen', () => current()?._drawerButtons?.[1]?.has_key_focus());
                tapKey(keyboard, Clutter.KEY_Down);
                await until('Down focuses Copy', () => current()?._drawerButtons?.[2]?.has_key_focus());
                drawer._entry.grab_key_focus();
                await paintFrame();
                request = null;
                type('translate a paragraph to spanish');
                await until('paragraph requested', () => !!request);
                const paragraph = 'Buenos días, ¿cómo estás? '.repeat(30).trim();
                finish({translation: paragraph, source: 'English'});
                await until('long headline allocated', () => has(paragraph) && current().has_allocation());
                const headline = current() && labels(current()).find(label => label.text === paragraph);
                const layout = headline?.clutter_text.get_layout();
                check('drawer translate: headline wraps up to six whole lines', layout?.get_line_count() === 6 &&
                    layout.is_ellipsized() && headline.height >= headline.get_preferred_height(headline.width)[1]);
                request = null;
                type('translate a list to spanish');
                await until('list requested', () => !!request);
                const list = 'Uno\nDos\nTres\nCuatro\nCinco\nSeis\nSiete';
                finish({translation: list, source: 'English'});
                await until('ellipsis on the sixth line', () => has('Uno\nDos\nTres\nCuatro\nCinco\nSeis…') &&
                    current().has_allocation());
                current()?._drawerButtons?.[2]?._drawerActivate();
                check('drawer translate: Copy keeps all seven lines', await read() === list);
                request = null;
                type('translate fail');
                await until('failure fixture requested', () => !!request);
                finish(null);
                await until('failure gives browser row without setup', () => drawer._resultSections.has('translate') &&
                    has('Opens Google Translate in your browser') && !setup());
                settings.set_boolean('local-model-ready', false);
                type(query);
                await until('setup is mapped directly after Google in the Translate section', () =>
                    has('Translate “good morning” to Spanish') && setup()?.mapped && setup().has_allocation() &&
                    current().get_next_sibling() === setup() && drawer._resultButtons[0] === current() &&
                    drawer._resultButtons[1] === setup());
                const setupRow = setup();
                const subtitle = labels(setupRow).find(label =>
                    label.text === 'Set up a local model in Settings. What you translate stays on this computer');
                check('drawer translate: setup has a title and no open arrow', setupRow.child.get_n_children() === 2 &&
                    labels(setupRow).some(label => label.text === 'Translate without the browser'));
                const setupBounds = allocatedBounds(setupRow);
                const subtitleBounds = subtitle?.has_allocation() ? allocatedBounds(subtitle) : null;
                check('drawer translate: setup subtitle wraps and fits', subtitle?.clutter_text.line_wrap &&
                    subtitleBounds && subtitleBounds.bottom <= setupBounds.bottom &&
                    !subtitle.clutter_text.get_layout().is_ellipsized() &&
                    subtitle.height >= Math.floor(subtitle.get_preferred_height(subtitle.width)[1]));
                if (mode === 'shots') {
                    const {isLightShell, wantsLightClass} = await import(`file://${ext.path}/lib/shellStyle.js`);
                    for (const scheme of ['light', 'dark']) {
                        iface.set_string('color-scheme', `prefer-${scheme}`);
                        await until(`${scheme} theme ready`, () => isLightShell() === (scheme === 'light') &&
                            drawer._panel.has_style_class_name('andromeda-drawer-light') === wantsLightClass());
                        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
                        await motionPreferenceSettled(ext);
                        await paintFrame();
                        await until('setup row allocated after theme change', () => setup()?.has_allocation());
                        await shot(`drawer-translate-setup-${scheme}-${suffix}`, drawer._panel);
                    }
                }
                type('translate x to mars');
                await until('invalid target removes the setup row', () => !current() && !setup());
                type(query);
                await until('a new translation restores setup without another install check', () =>
                    setup()?.mapped && installChecks === 1);
                let opened = false;
                drawer._translate.open = () => { opened = true; };
                tapKey(keyboard, Clutter.KEY_Return);
                await until('Enter opens the browser and closes the drawer, cancelling the check', () =>
                    opened && !drawer.isOpen && !drawer._actor.visible && installCheck.is_cancelled());
                finishInstallCheck(false);
                await open();
                type(query);
                await until('setup is allocated on reopening', () => setup()?.mapped && setup().has_allocation());
                tapKey(keyboard, Clutter.KEY_Down);
                await until('Down focuses Google Translate first', () => current()?.has_key_focus());
                tapKey(keyboard, Clutter.KEY_Down);
                await until('Down focuses setup next', () => setup()?.has_key_focus());
                let destination;
                ext.stateObj.openPreferences = () => { destination = settings.get_string('prefs-initial-page'); };
                // New rows slide into place while they fade in, so a click before that lands on another row.
                await until('results settled before the click', () => drawer._searchProgress === 0 && !drawer._searchTimeline &&
                    !drawer._searchStarting);
                await click(setup());
                await until('clicking setup closes the drawer and opens the Glint status row', () =>
                    !drawer.isOpen && !drawer._actor.visible && destination === 'glint/glint-local-status');
                finishInstallCheck(false);
                await open();
                request = null;
                type(query);
                await until('the two rows are shown while checking for a finished download', () =>
                    installChecks === 3 && setup()?.mapped && has('Opens Google Translate in your browser'));
                const newQuery = 'translate good night to spanish';
                type(newQuery);
                await until('the new query shows setup while the same check is pending', () =>
                    installChecks === 3 && setup()?.mapped && has('Translate “good night” to Spanish'));
                settings.set_boolean('local-model-ready', true);
                finishInstallCheck(true);
                await until('a finished download replaces both rows for the new query without retyping', () =>
                    drawer._entry.get_text() === newQuery && has('Translating…') && !setup() && !!request);
                finish({translation: 'Buenas noches', source: 'English'});
                await until('the new query is translated with one check this opening', () =>
                    has('Buenas noches') && has('good night') && installChecks === 3);
                request = null;
                type('translate stale');
                await until('stale request started', () => !!request);
                type('translate x to mars');
                finish({translation: 'Late', source: 'English'});
                await paintFrame();
                check('drawer translate: invalid target cancels and drops both items',
                    request.is_cancelled() && !current() && !drawer._resultSections.has('translate') && !setup());
                request = null;
                type("'van' in chi");
                await paintFrame();
                check('drawer translate: half-typed quoted phrase shows no card and skips web suggestions',
                    !current() && drawer._skipWebSuggestions);
                type("'van' in chinese");
                await until('quoted phrase without translate requests a translation', () => !!request);
                check('drawer translate: quoted phrase shows the card', !!current());
                finish({translation: '面包车', source: 'English', reading: 'miànbāochē'});
                await until('reading under the translation', () => has('面包车') && has('miànbāochē') &&
                    current().has_allocation());
                check('drawer translate: finished card stops spinning', !!current() &&
                    !(current().child.get_first_child().get_last_child().content instanceof St.SpinnerContent));
                if (mode === 'shots')
                    await shot(`drawer-translate-reading-${suffix}`, drawer._panel);
                current()?._drawerButtons[2]._drawerActivate();
                check('drawer translate: Copy leaves out the reading', await read() === '面包车');
                request = null;
                type('translate wait to spanish');
                await until('waiting request started', () => !!request);
                let left = false;
                drawer._translate.open = () => { left = true; };
                current()._drawerButtons[1]._drawerActivate();
                await until('browser button works while waiting', () => left && !drawer.isOpen && request.is_cancelled());
                await open();
                request = null;
                type(query);
                await until('last request started', () => !!request);
                drawer.close(false);
                finish(null);
                check('drawer translate: close cancels the request', request.is_cancelled());
            });
        } finally {
            drawer.close(false);
            finishInstallCheck?.(false);
            delete drawer._checkInstalledModelReady;
            drawer._translateCanRunModel = canRun;
            ext.stateObj.openPreferences = openPreferences;
            clipboard.set_text(St.ClipboardType.CLIPBOARD, saved ?? '');
        }
    });
}

export async function drawerMicDetect(ext, check) {
    await withDrawer(ext, check, 'drawer mic detect', async ({drawer, keyboard, settings, until, open, focused, suffix}) => {
        settings.set_boolean('rambler-detect-language', true);
        settings.set_boolean('rambler-enabled', true);
        const rambler = await featureReady(ext, 'rambler');
        await until('fake speech helper ready', () => rambler._modelStatus[0] === 'ready');
        const mixer = rambler._mixer;
        const send = rambler._helper.send;
        const helperEvent = rambler._helperEvent.bind(rambler);
        let result, detect;
        rambler._mixer = {get_default_source: () => ({is_muted: false})};
        rambler._helper.send = (command, id, fields) => {
            if (command === 'start')
                detect = fields?.detect;
            return send(command, id, fields);
        };
        rambler._helperEvent = event => {
            if (event.event === 'result')
                event = {...event, ...result};
            helperEvent(event);
        };
        const current = () => drawer._resultRows.get('translate');
        const dictate = async (text, language) => {
            result = {text, language};
            detect = false;
            await click(drawer._micIcon);
            await until(`listening for ${language} with detection`, () =>
                detect && rambler._pill.has_style_pseudo_class('live'));
            await wait(350);
            tapKey(keyboard, Clutter.KEY_Return);
            await until(`${language} transcript in search`, () =>
                focused() && drawer._entry.get_text() === text && drawer._renderedQuery === text);
        };
        try {
            const model = async () => ({translation: 'Good morning', source: 'Italian'});
            await withTranslation(ext, settings, model, async () => {
                await open();
                await dictate('buenos días', 'es');
                await until('Spanish overrides the model source and targets English', () => {
                    if (!current()?.mapped || !current().has_allocation())
                        return false;
                    const values = labels(current()).map(label => label.text);
                    return drawer._resultButtons[0] === current() && values.includes('Spanish → English') &&
                        values.includes('Good morning') && values.includes('Heard Spanish') && values.includes('buenos días');
                });
                if (mode === 'shots')
                    await shot(`drawer-mic-detect-${suffix}`, drawer._panel);
                tapKey(keyboard, Clutter.KEY_x);
                await until('typing drops the detected language', () => drawer._entry.get_text().endsWith('x') && !current());
                drawer._entry.set_text('');
                await until('ready for another dictation', () => focused() && drawer._micIcon.mapped &&
                    drawer._micIcon.has_allocation() && !drawer._searchTimeline);
                await dictate('good morning', 'en');
                check('drawer mic detect: UI language has no translation', !current() && !drawer._translate);
            });
        } finally {
            delete rambler._helperEvent;
            rambler._helper.send = send;
            rambler._mixer = mixer;
        }
    });
}

const VOICE_FIXTURE = `
import json, signal, sys, time
from pathlib import Path

root, command, pack = Path(sys.argv[1]), sys.argv[2], sys.argv[3]

def emit(event, **fields):
    print(json.dumps(dict(event=event, **fields)), flush=True)

def stop(*args):
    (root / f'stopped-{command}-{pack}').touch()
    sys.exit(0)

signal.signal(signal.SIGTERM, stop)
if command == 'prepare':
    emit('progress', value=0.45)
    gate = root / f'finish-{pack}'
    while not gate.exists():
        time.sleep(0.02)
    gate.unlink()
    fail = root / f'fail-{pack}'
    if fail.exists():
        fail.unlink()
        emit('error', code='no-network')
    else:
        (root / 'engine').mkdir(exist_ok=True)
        (root / pack).mkdir(exist_ok=True)
        emit('ready')
else:
    for line in sys.stdin:
        request = json.loads(line)
        (root / f'spoken-{pack}').write_text(request['text'], encoding='utf-8')
        emit('playing', id=request['id'])
`;

export async function drawerTranslateVoice(ext, check) {
    await withDrawer(ext, check, 'drawer translate voice', async ({drawer, keyboard, settings, until, open, suffix}) => {
        const {TranslationVoice} = await import(`file://${ext.path}/lib/translationVoice.js`);
        const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-probe-voices-XXXXXX'));
        const path = directory.get_path();
        const mark = name => GLib.file_set_contents(directory.get_child(name).get_path(), '');
        const exists = name => directory.get_child(name).query_exists(null);
        const saved = drawer._translationVoice;
        const fixture = new TranslationVoice(path, directory);
        fixture._argv = (command, pack) => ['python3', '-I', '-B', `${path}/andromeda-voice.py`, path, command, pack];
        const translations = {es: 'Buenos días', 'zh-TW': '早安', th: 'สวัสดี'};
        const model = function () {
            return {translation: translations[this.query.target.code], source: 'English'};
        };
        const card = () => drawer._resultRows.get('translate');
        const button = name => card()?._drawerButtons.find(item => item._drawerActionName === name);
        const listen = () => button('listen');
        const action = () => button('voice-action');
        const has = text => card()?.mapped && labels(card()).some(label => label.mapped && label.text === text);
        const snapshot = async name => {
            if (mode === 'shots')
                await shot(`drawer-translate-voice-${name}-${suffix}`, drawer._panel);
        };
        const query = async (language, code) => {
            drawer._entry.set_text(`translate good morning to ${language}`);
            await until(`${language} card is ready`, () => has(translations[code]) && card().has_allocation());
        };
        try {
            GLib.file_set_contents(`${path}/andromeda-voice.py`, VOICE_FIXTURE);
            drawer._translationVoice = fixture;
            await withTranslation(ext, settings, model, async () => {
                await open();
                await query('Spanish', 'es');
                await click(listen());
                await until('first offer shows 146 MB and focuses Download', () =>
                    has('Listening needs a voice for Spanish, about 146 MB. It stays on this computer.') &&
                    action()?.label === 'Download' && action().has_key_focus());
                await snapshot('offer');
                tapKey(keyboard, Clutter.KEY_Return);
                await until('download progress and Cancel', () => has('Downloading the voice… 45%') &&
                    action()?.label === 'Cancel');
                await snapshot('progress');
                mark('finish-supertonic');
                await until('ready closes the row and plays the translation', () =>
                    listen()?.checked && listen().accessible_name === 'Stop' && !action() && exists('spoken-supertonic'));
                const [, spoken] = directory.get_child('spoken-supertonic').load_contents(null);
                check('drawer translate voice: only the translation reaches playback',
                    new TextDecoder().decode(spoken) === 'Buenos días');
                const speaker = listen().child.get_first_child();
                const colors = [speaker.get_theme_node().get_foreground_color(), listen().get_theme_node().get_background_color()]
                    .map(color => color.to_string());
                check('drawer translate voice: the speaker icon stands out while playing',
                    speaker.mapped && speaker.opacity === 255 && colors[0] !== colors[1], {colors, mapped: speaker.mapped});
                // The icon reloads in its new color after the button turns on.
                await poll(() => false, 400);
                await snapshot('playing');
                listen().grab_key_focus();
                tapKey(keyboard, Clutter.KEY_space);
                await until('Space stops playback and leaves the drawer open', () => drawer.isOpen &&
                    !listen()?.checked && listen()?.accessible_name === 'Listen' && exists('stopped-speak-supertonic'));

                await query('Thai', 'th');
                check('drawer translate voice: Thai has no Listen action', !listen() && card()._drawerButtons.length === 3);

                await query('Traditional Chinese', 'zh-TW');
                await click(listen());
                await until('Traditional Chinese shares a 147 MB pack', () =>
                    has('Listening needs a voice for Chinese, about 147 MB. It stays on this computer.'));
                mark('fail-kokoro');
                mark('finish-kokoro');
                await click(action());
                await until('download failure offers Try again', () =>
                    has("Couldn't download the voice. Check your connection and try again.") &&
                    action()?.label === 'Try again');
                await snapshot('error');
                await click(action());
                await until('Try again restarts the download', () => has('Downloading the voice… 45%'));

                await query('Spanish', 'es');
                listen().grab_key_focus();
                tapKey(keyboard, Clutter.KEY_Return);
                await until('Enter listens while a different pack downloads', () => listen()?.checked);
                directory.get_child('stopped-speak-supertonic').delete(null);
                drawer.close(false);
                await until('closing the drawer stops playback and leaves prepare running', () =>
                    exists('stopped-speak-supertonic') && !exists('stopped-prepare-kokoro') && fixture.progress('kokoro') === 0.45);
                mark('finish-kokoro');
                await until('prepare finishes while the drawer is closed', () =>
                    fixture.installed('kokoro') && fixture.progress('kokoro') === null && !exists('spoken-kokoro'));
            });
        } finally {
            drawer.close(false);
            fixture.destroy();
            await Promise.all(Object.values(fixture._exiting));
            drawer._translationVoice = saved;
            const files = directory.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
            for (let file; (file = files.next_file(null)); )
                directory.get_child(file.get_name()).delete(null);
            files.close(null);
            directory.delete(null);
        }
    });
}

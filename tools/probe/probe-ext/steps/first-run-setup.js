import Atk from 'gi://Atk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    expectedTopBarHeights,
    featureReady,
    paintFrame,
    readShellLogSince,
    shellLogOffset,
    shot,
    wait,
    waitForCheck,
} from '../common.js';

// PROBE_MODE=setup runs only against the throwaway keyfile and fake helper.
async function setupProbe(ext, check) {
    check('setup: isolated settings and dry run', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile' &&
        GLib.getenv('ANDROMEDA_SETUP_DRY_RUN') === '1');
    const until = (name, predicate, timeout = 5000) =>
        waitForCheck(`setup: ${name}`, predicate, check, () => ({}), timeout);
    const extension = ext.stateObj;
    const settings = extension.getSettings();
    const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
    const stock = {quickSettings: Main.panel.statusArea.quickSettings,
        prepareStartup: Main.layoutManager._prepareStartupAnimation};
    const inactive = () => !extension._runtimeEnabled && !extension._greeterCover &&
        !extension._features?.size && !extension._loadedFeatureModules?.size && !extension._desktopStartup &&
        !Main.layoutManager.uiGroup.has_style_class_name('andromeda-runtime');
    const assertInactive = () => {
        check('setup: no taskbar, QS, dynamic color or runtime starts', inactive());
        check('setup: stock actors and startup method unchanged', Main.panel.statusArea.quickSettings === stock.quickSettings &&
            Main.layoutManager._prepareStartupAnimation === stock.prepareStartup);
    };
    const teardown = () => {
        const gate = extension._setupGate;
        extension.disable();
        check('setup: disable clears actors, sources, notification and operation',
            !extension._setupGate && !extension._compatibilityIdle && !extension._compatibilitySource &&
            !gate?._dialog && !gate?._panel && !gate?._source && !gate?._notificationIdle &&
            !gate?._openTimeout && !gate?._operation &&
            !walk(global.stage).some(actor => actor.has_style_class_name?.('andromeda-setup-panel-pill') ||
                actor.has_style_class_name?.('andromeda-setup-dialog')));
    };
    const blocked = extension._compatibility?.blocked ?? {};
    if (!extension._compatibility || Object.values(blocked).some(Boolean)) {
        assertInactive();
        await until('turned-off notification', () => !!extension._compatibilitySource);
        const notification = extension._compatibilitySource.notifications[0];
        check('setup: hard requirements explain why setup is unavailable', notification.title === 'Andromeda is turned off' &&
            (!blocked.gnome || notification.body.includes('GNOME 50 or 51')) &&
            (!blocked.packages || notification.body.includes('packages')) &&
            (!blocked.displayManager || notification.body.includes('GDM')));
        teardown();
        await extension.enable();
        check('setup: turned-off notification appears only once per shell run',
            !extension._compatibilitySource && !extension._compatibilityIdle && inactive());
        extension.disable();
        return;
    }
    await until('pill and notification', () => !!extension._setupGate?._panel && !!extension._setupGate?._source);
    assertInactive();
    let gate = extension._setupGate;
    check('setup: initial pill has no right-click menu', gate._panel.accessible_name === 'Set up Andromeda' &&
        !gate._panel.resetMenu);
    check('setup: first notification text', gate._source.notifications[0].title === 'Finish setting up Andromeda');
    await paintFrame();
    {
        // Spec 29 Rev 18: the pill is as tall as the bar's other highlights at every text scale.
        const pill = gate._panel.get_first_child();
        // The initial setup gate leaves the stock-size panel in place until it starts the runtime.
        const {highlight, scale, bar} = expectedTopBarHeights();
        check('setup: pill follows the top bar highlight height', Math.abs(pill.height - highlight) <= scale &&
            Math.abs(Main.panel.height - bar) <= scale,
        {height: pill.height, highlight, bar: Main.panel.height, expectedBar: bar}, true);
    }
    Main.overview.hide();
    await until('stock overview closes', () => !Main.overview.visible && !Main.overview.animationInProgress);
    const open = async () => {
        gate._queueDialog();
        await until('dialog opens', () => !!gate._dialog?.mapped);
        return gate._dialog;
    };
    const click = async (dialog, text, page) => {
        if (dialog._page === 'dictation' && text === 'Turn on')
            throw new Error('The setup probe must leave Dictation off');
        const button = walk(dialog.dialogLayout).find(actor => actor instanceof St.Button &&
            (actor.label === text || actor.accessible_name === text));
        check(`setup: ${dialog._page} offers ${text}`, !!button && button.reactive);
        button.emit('clicked', 1);
        if (page)
            await until(`reaches ${page}`, () => dialog._page === page);
    };
    const lock = async (name, beforeLock = () => {}) => {
        // A rapid second lock must wait for the new stock calendar proxy.
        await until(`${name}: calendar ready before lock`, () => {
            const source = Main.panel.statusArea.dateMenu?._eventSource;
            return source && (!('_initialized' in source) || source._initialized);
        });
        beforeLock();
        Main.screenShield.lock(false);
        await until(`${name}: locked`, () => Main.screenShield.locked &&
            Main.sessionMode.currentMode === 'unlock-dialog');
        check(`setup: ${name}: pill hidden, dialog and pending work gone`, !gate._panel.visible &&
            !gate._dialog && !gate._openTimeout && !gate._operation);
        gate._queueDialog();
        await wait(75);
        check(`setup: ${name}: notification and pill callbacks cannot open while locked`,
            !gate._dialog && !gate._openTimeout);
        assertInactive();
    };
    const unlock = async name => {
        Main.screenShield.deactivate(false);
        await until(`${name}: unlock restores pill`, () => !Main.screenShield.locked &&
            Main.sessionMode.currentMode === 'user' && gate._panel?.visible);
        check(`setup: ${name}: unlock does not repeat notification or reopen dialog`,
            !gate._source && !gate._notificationIdle && !gate._dialog);
    };
    let dialog = await open();
    const welcome = dialog;
    await lock('open welcome');
    check('setup: locking destroys the open setup dialog', welcome._destroyed);
    await unlock('open welcome');
    await lock('queued open', () => gate._queueDialog());
    teardown();
    await extension.enable();
    check('setup: enable while locked keeps the stock screen', !extension._setupGate && inactive());
    Main.screenShield.deactivate(false);
    await until('enable while locked shows pill on unlock', () => Main.sessionMode.currentMode === 'user' &&
        !Main.screenShield.locked && extension._setupGate?._panel?.visible);
    gate = extension._setupGate;
    check('setup: enable on unlock does not notify again', !gate._source && !gate._notificationIdle);
    dialog = await open();
    await dialog._checksPending;
    const dots = () => walk(dialog.contentLayout).find(actor => actor.has_style_class_name?.('andromeda-setup-dots'));
    const welcomeDots = dots();
    check('setup: Welcome has accessible progress dots', welcomeDots?.accessible_name ===
        `Step 1 of ${dialog._dotPages.length}` && welcomeDots.get_n_children() === dialog._dotPages.length);
    await paintFrame();
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const workArea = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
    const {x1, x2, y1, y2} = dialog._card.allocation;
    check('setup: card leaves room on every side of the work area',
        x2 - x1 <= workArea.width - 96 * scale && y2 - y1 <= workArea.height - 96 * scale);
    const illustration = dialog._illustration;
    check('setup: illustration follows available width', illustration.mapped === (workArea.width >= 816 * scale) &&
        (!illustration.mapped || illustration.allocation.x2 - illustration.allocation.x1 === 290 * scale));
    await click(dialog, 'Accessibility');
    check('setup: Accessibility opens in the setup modal', !!dialog._sheet &&
        walk(dialog._sheet).filter(actor => actor instanceof St.Button).length === 4);
    await click(dialog, 'Done');
    check('setup: Done closes Accessibility without leaving Welcome', !dialog._sheet && dialog._page === 'welcome');
    const checkShown = dialog._checkRows().some(row => row.state !== 'ok');
    await click(dialog, 'Get started');
    await until('Get started leaves Welcome', () => dialog._page !== 'welcome');
    check('setup: Check only appears for a caution', (dialog._page === 'check') === checkShown);
    if (checkShown) {
        check('setup: packaged installs hide satisfied requirements', walk(dialog.contentLayout).some(actor =>
            actor.text === 'Required packages') === (!dialog._packaged || dialog._checks.blocked.packages));
        await click(dialog, 'Continue anyway');
    }
    const flow = dialog._flow();
    check('setup: choice order follows capability checks', flow.slice(1).filter(page => page !== 'check').join(',') ===
        [...(dialog._choiceAvailable('glint') ? ['glint'] : []),
            ...(dialog._checks.phone.available ? ['quickShare', 'phone'] : []), 'webSuggestions',
            ...(dialog._checks.dictationAvailable ? ['dictation'] : []), 'look', 'ready'].join(','));
    for (const page of dialog._dotPages.slice(1, -1)) {
        check(`setup: ${page} has one page and keeps the same dot count`, dialog._page === page &&
            dots()?.get_n_children() === dialog._dotPages.length);
        const focus = global.stage.key_focus;
        const defaultOff = ['webSuggestions', 'dictation'].includes(page);
        check(`setup: ${page} focuses its default`, focus?.label === (defaultOff ? 'No thanks' : 'Turn on'));
        if (page === 'quickShare') {
            check('setup: Quick Share starts hidden', dialog._choices.quickShareVisibility === 'hidden');
            await click(dialog, 'Everyone nearby');
        }
        if (page === 'dictation') {
            await until('Dictation page settles', () => dialog._body.opacity === 255);
            await paintFrame();
            const actors = walk(dialog._body);
            const icon = actors.find(actor => actor.has_style_class_name?.('andromeda-setup-feature-icon'))?.get_child();
            check('setup: Dictation icon uses a bundled file', icon instanceof St.Icon && icon.mapped &&
                icon.gicon instanceof Gio.FileIcon && icon.gicon.get_file().query_exists(null));
            const labels = actors.filter(actor => actor instanceof St.Label);
            const tag = labels.find(actor => actor.has_style_class_name('andromeda-setup-beta'));
            const note = labels.find(actor => actor.has_style_class_name('andromeda-setup-note'));
            check('setup: Dictation Experimental pill fits beside the icon', tag?.text === 'Experimental' &&
                tag.mapped && tag.width >= Math.floor(tag.get_preferred_width(-1)[1]));
            check('setup: Dictation note wraps without clipping', note?.mapped && note.clutter_text.line_wrap &&
                note.height >= Math.floor(note.get_preferred_height(note.width)[1]));
            await shot('setup-dictation', dialog._card, 0);
        }
        await click(dialog, ['phone', 'dictation'].includes(page) ? 'No thanks' : 'Turn on', flow[flow.indexOf(page) + 1]);
    }
    check('setup: Look offers Light, Dark and Auto', ['Light', 'Dark', 'Auto'].every(name =>
        walk(dialog.contentLayout).some(actor => actor instanceof St.Button && actor.accessible_name === name)));
    check('setup: Auto is the default look', dialog._choices.look === 'auto');
    const surfaceTile = name => walk(dialog._body).find(actor => actor instanceof St.Button && actor.accessible_name === name);
    const isChecked = actor => actor.get_accessible().ref_state_set().contains_state(Atk.StateType.CHECKED);
    check('setup: Solid is the default surface', isChecked(surfaceTile('Solid')) && !isChecked(surfaceTile('Frosted glass')) &&
        !settings.get_boolean('frosted-glass-enabled'));
    await paintFrame();
    const lookScroll = walk(dialog.contentLayout).find(actor => actor instanceof St.ScrollView);
    // Large Text and small screens may scroll.
    check('setup: Look fits without scrolling', dialog._desktopSettings.get_double('text-scaling-factor') > 1 ||
        workArea.height < 700 * scale || lookScroll.vadjustment.upper <= lookScroll.vadjustment.page_size + 0.5,
        {upper: lookScroll.vadjustment.upper, page: lookScroll.vadjustment.page_size});
    const [solidTile, glassTile] = ['Solid', 'Frosted glass'].map(surfaceTile);
    check('setup: surface tiles share the width', Math.abs(solidTile.width - glassTile.width) <= 1,
        {solid: solidTile.width, glass: glassTile.width});
    check('setup: surface pictures load', [...dialog._surfacePreviews.values()].every(preview =>
        preview.get_theme_node().get_background_image()?.query_exists(null)));
    await shot('setup-look-surfaces', dialog._card, 0);
    await click(dialog, 'Frosted glass');
    check('setup: Frosted glass turns on at once', settings.get_boolean('frosted-glass-enabled') && isChecked(glassTile));
    await click(dialog, 'Solid');
    check('setup: Solid turns Frosted glass off again', !settings.get_boolean('frosted-glass-enabled') && isChecked(solidTile));
    await click(dialog, 'Next', 'ready');
    check('setup: Ready lists core features and choice values', ['Andromeda desktop', 'Sounds and cursors',
        'Web suggestions', 'On', 'Auto · Solid'].every(name => walk(dialog.contentLayout).some(actor => actor.text === name)));
    check('setup: Ready shows Dictation off when available', walk(dialog._body).some(actor =>
        actor.accessible_name === 'Dictation. Off') === dialog._checks.dictationAvailable);
    // St.Label and its ClutterText both carry the text; count labels only.
    const passwordNotes = walk(dialog._body).filter(actor => actor instanceof St.Label).map(actor => actor.text)
        .filter(text => text?.startsWith("You'll enter your password once"));
    check('setup: Ready announces one password and names the grant when requested',
        passwordNotes.length === Number(dialog._needsPassword()) &&
        passwordNotes.some(text => text.includes('grant Swoop Share Wi-Fi Direct access')) === dialog._wifiDirectStep(),
    {passwordNotes, needsPassword: dialog._needsPassword(), wifiDirectStep: dialog._wifiDirectStep(),
        wifiDirect: dialog._wifiDirect(), admin: dialog._adminStatus ?? null, adminPending: !!dialog._adminPending,
    });
    await click(dialog, 'Back', 'look');
    await click(dialog, 'Next', 'ready');
    await click(dialog, 'Later');
    await until('Later closes dialog', () => !gate._dialog);
    const savedChoices = JSON.parse(settings.get_string('setup-choices'));
    check('setup: Later saves Ready and the selected choices', settings.get_string('setup-stage') === 'ready' &&
        savedChoices.webSuggestions && !savedChoices.phone && !savedChoices.phoneFiles && savedChoices.dictation === false &&
        savedChoices.quickShareVisibility === (flow.includes('quickShare') ? 'everyone' : 'hidden') &&
        gate._panel.accessible_name === 'Finish setup');
    assertInactive();
    dialog = await open();
    await dialog._checksPending;
    check('setup: ready resumes Ready with choices', dialog._page === 'ready' && dialog._choices.webSuggestions);
    const locked = ['drawer-web-suggestions', 'setup-choices', 'setup-stage'];
    const writable = gate.settings.is_writable;
    const choices = {...dialog._choices};
    const capabilities = {...dialog._checks};
    const beforeLocked = locked.map(key => settings.get_value(key).deep_unpack());
    const lockedOffset = shellLogOffset();
    try {
        gate.settings.is_writable = key => !locked.includes(key) && writable.call(gate.settings, key);
        dialog._checks.loginAvailable = true;
        dialog._checks.bootAvailable = true;
        dialog._showPage('ready');
        await click(dialog, 'Turn on Andromeda', 'failed');
        const output = readShellLogSince(lockedOffset);
        check('setup: locked keys show Andromeda failure before helper work or authentication',
            dialog._failure.what === 'Andromeda' && locked.every(key => dialog._failure.message.includes(key)) &&
            dialog._auth === 'new' && !gate._operation && !output.includes('Andromeda setup: would run') &&
            locked.every((key, index) => settings.get_value(key).deep_unpack() === beforeLocked[index]));
    } finally {
        gate.settings.is_writable = writable;
        dialog._choices = choices;
        dialog._checks = capabilities;
    }
    await click(dialog, 'Try again', 'ready');
    let interrupted;
    await lock('fake Applying', () => {
        gate.restart(dialog);
        interrupted = gate._operation;
        check('setup: fake Applying starts before lock', dialog._page === 'applying' && interrupted?.dryRun);
    });
    check('setup: locking cancels the fake step and its sources without writing choices',
        interrupted.cancellable.is_cancelled() && !interrupted.timeline && !interrupted.waits.size &&
        settings.get_string('setup-stage') === 'ready' && !settings.get_boolean('drawer-web-suggestions'));
    await unlock('fake Applying');
    dialog = await open();
    const fail = GLib.getenv('ANDROMEDA_SETUP_DRY_RUN_FAIL');
    if (fail) {
        // Only the fake runner sees these capabilities and package ids.
        dialog._checks.loginAvailable = true;
        dialog._pendingPackages = () => ['tesseract', 'sshfs'];
        dialog._checks.bootAvailable = true;
        dialog._showPage('ready');
        check('setup: Ready lists the available core features', walk(dialog._body).some(actor =>
            actor.text === 'Boot animation'));
    }
    const expected = ['themes', 'andromeda'];
    if (dialog._wifiDirectStep())
        expected.push('wifi-direct');
    if (dialog._loginScreen())
        expected.push('login');
    const packages = dialog._pendingPackages();
    if (packages.length)
        expected.push('packages');
    if (dialog._bootAnimation())
        expected.push('plymouth');
    if (dialog._flatpakChromiumPending())
        expected.push('flatpak-chromium');
    const observed = new Set();
    const counts = new Set();
    const owner = {};
    const modalCount = Main.modalCount;
    let applyingSize;
    let runtimeUnderCard = false;
    let applyingSizeStable = true;
    global.stage.connectObject('after-paint', () => {
        const operation = gate._operation;
        if (operation?.started && dialog._page === 'applying') {
            observed.add(operation.step.name);
            counts.add(dialog._stepCount.text);
            const {x1, y1, x2, y2} = dialog._card.allocation;
            const size = `${x2 - x1}x${y2 - y1}`;
            if (extension._runtimeEnabled) {
                runtimeUnderCard ||= dialog.mapped && Main.modalCount === modalCount && modalCount > 0;
                applyingSizeStable &&= applyingSize === size;
            } else {
                applyingSize = size;
            }
        }
    }, owner);
    const offset = shellLogOffset();
    try {
        await click(dialog, 'Turn on Andromeda', 'applying');
        await until('Done opens after the runtime starts', () => dialog._page === 'done', 45000);
    } finally {
        global.stage.disconnectObject(owner);
    }
    await extension.featureReady();
    check('setup: runtime starts while Applying remains modal and the card keeps its size',
        runtimeUnderCard && applyingSizeStable && dialog.mapped && Main.modalCount === modalCount);
    check('setup: meter reports every selected step and n of N', expected.every(name => observed.has(name)) &&
        [...counts].every(text => /^\d+ of \d+$/.test(text) && text.endsWith(` of ${expected.length}`)));
    check('setup: dry run selects Andromeda OS sounds',
        new Gio.Settings({schema_id: 'org.gnome.desktop.sound'}).get_string('theme-name') === 'andromeda-os');
    const saved = JSON.parse(settings.get_string('setup-choices'));
    check('setup: finished writes choice settings and removes pill', settings.get_string('setup-stage') === 'finished' &&
        saved.webSuggestions && !saved.phone && settings.get_boolean('drawer-web-suggestions') &&
        !settings.get_boolean('phone-enabled') && !settings.get_boolean('phone-files-enabled') &&
        saved.dictation === false && !settings.get_boolean('rambler-enabled') &&
        !gate._panel && !gate._operation && !gate._source);
    const output = readShellLogSince(offset);
    check('setup: simulated helper and choice writes are logged without a reboot or Shell criticals',
        !output.includes('would reboot') && !output.includes('CRITICAL') &&
        output.includes('would set phone-enabled=false') &&
        (expected.filter(name => name !== 'flatpak-chromium').length === 2 || output.includes(' setup --')) &&
        (!packages.length || output.includes(`--packages=${packages.join(',')}`)) &&
        (!expected.includes('flatpak-chromium') ||
            output.includes('would run flatpak install --user -y --noninteractive flathub org.chromium.Chromium')));
    if (fail === 'login') {
        const rows = walk(dialog._body);
        check('setup: login failure appears on Done with Try again while Plymouth still completes',
            rows.some(actor => actor.text === "The login screen wasn't set up") &&
            rows.some(actor => actor.label === 'Try again') && dialog._result.installed.has('plymouth'));
    }
    const actions = dialog._footer.get_children().filter(actor => actor instanceof St.Button);
    const [later, restart] = actions;
    check('setup: Later is available and Restart now has focus while the runtime is active',
        actions.length === 2 && later.label === 'Later' && restart.label === 'Restart now' &&
        global.stage.key_focus === restart &&
        extension._features.has('taskbar') && extension._setupGate === gate);
    await click(dialog, 'Restart now');
    await until('Restart now closes and destroys the gate in a dry run', () => !extension._setupGate && !gate._dialog);
    check('setup: a dry-run restart is logged and returns to the running desktop', Main.modalCount < modalCount &&
        readShellLogSince(offset).includes('Andromeda setup: dry run, would reboot') &&
        extension._features.has('taskbar') && extension._runtimeEnabled);
    teardown();
    if ((GLib.getenv('ANDROMEDA_PRETEND') ?? '').split(',').includes('ubuntu')) {
        await extension.enable();
        await featureReady(ext);
        check('setup: Ubuntu finished respects Glint browser availability', extension._features.has('taskbar') &&
            extension._features.has('quick-settings') && extension._features.has('dynamic-color') &&
            extension._features.has('magic-pointer') ===
                (extension._compatibility.magicAvailable && settings.get_boolean('magic-pointer-enabled')));
        extension.disable();
        return;
    }
    // A state key and no stage migrate an existing installation on enable.
    settings.reset('setup-stage');
    settings.set_boolean('magic-pointer-setup-done', true);
    await extension.enable();
    await featureReady(ext);
    check('setup: existing install migrates and starts features', settings.get_string('setup-stage') === 'finished' &&
        extension._features.has('taskbar') && extension._features.has('quick-settings') &&
        extension._features.has('dynamic-color'));
    settings.set_boolean('setup-rerun-requested', true);
    await until('preferences action opens a rerun', () => !!extension._setupRerunGate?._dialog?.mapped);
    const rerun = extension._setupRerunGate;
    const scheme = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).get_string('color-scheme');
    const look = settings.get_string('dark-theme-schedule') === 'none'
        ? scheme === 'prefer-dark' ? 'dark' : 'light' : 'auto';
    check('setup: rerun consumes the request and loads the current choices',
        !settings.get_boolean('setup-rerun-requested') && settings.get_string('setup-stage') === 'finished' &&
        !rerun._panel && rerun._dialog._rerun && rerun._dialog._page === 'welcome' &&
        rerun._dialog._choices.webSuggestions && !rerun._dialog._choices.phone && rerun._dialog._choices.look === look);
    const rerunDialog = rerun._dialog;
    rerunDialog._adminStatus = {installed: true, gdmConfigured: true, plymouth: {active: true},
        wifiDirect: {granted: true}};
    rerunDialog._pendingPackages = () => [];
    rerunDialog._flatpakChromiumPending = () => false;
    rerunDialog._showPage('ready');
    await click(rerunDialog, 'Save changes', 'done');
    check('setup: rerun says choices are saved and offers no restart',
        walk(rerunDialog._body).some(actor => actor.text === 'Your changes are saved.') &&
        !walk(rerunDialog._footer).some(actor => actor.label === 'Restart now'));
    await click(rerunDialog, 'Done');
    await until('rerun Done closes the gate', () => !extension._setupRerunGate && !rerun._dialog);
    extension.disable();
    // Explicit new always wins over old feature state. Disable during Applying
    // must cancel the timeline and all pending fake-step sources.
    settings.set_string('setup-stage', 'new');
    await extension.enable();
    await until('setup re-enabled', () => !!extension._setupGate);
    gate = extension._setupGate;
    dialog = await open();
    dialog._showPage('ready');
    gate.restart(dialog);
    await until('Applying before disable', () => dialog._page === 'applying');
    teardown();
    settings.set_string('setup-stage', 'finished');
}

export {setupProbe};

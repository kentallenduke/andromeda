import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import {MessageType} from 'resource:///org/gnome/shell/gdm/userVerifier.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    GreeterProbeUser,
    altFocusCycle,
    bouncerPolish,
    captureCurtainGeometry,
    checkCurtainSizing,
    curtainBlackAlpha,
    curtainTypography,
    driver,
    log,
    loginA11yPanel,
    mode,
    motionTime,
    out,
    paintFrame,
    poll,
    prepareTimedWindow,
    probeScale,
    sameSheetRgb,
    shot,
    stubGreeterUserLookup,
    tapBouncerKey,
    wait,
} from '../common.js';

async function greeterAvatarProbe(ext, check, login, user) {
    const dialog = login.dialog;
    const list = dialog._userList;
    const {createGreeterCover} = await import(`file://${ext.path}/lib/greeterCover.js`);
    for (const requested of [1, 1.6666667]) {
        const restore = await probeScale(check, requested);
        if (!restore)
            continue;
        let cover;
        const layout = Main.layoutManager;
        const starting = layout._startingUp;
        const system = layout._systemBackground;
        const background = new St.Widget();
        background.add_accessible_state(Atk.StateType.HORIZONTAL);
        global.stage.insert_child_below(background, layout.uiGroup);
        try {
            const phase = name => (driver._greeterPhase = `single user scale ${restore.scale}: ${name}`);
            phase('curtain');
            login.showCurtain(false);
            await paintFrame();
            phase('raise');
            login.raiseCurtain();
            await wait(700);
            check(`gdm: one user raises directly to password at scale ${restore.scale}`,
                login.page === 'bouncer' && dialog._user === user && !login._grid.mapped);
            login.backButton.emit('clicked', 1);
            await wait(700);
            check('gdm: one-user Back reaches the curtain', login.page === 'curtain');
            // Expose a single grid item solely to exercise the cover readiness regression.
            phase('cover fixture');
            login._progress.value = 1;
            login._openGrid(list.getItemFromUserName(user.get_user_name()));
            login.sync();
            await paintFrame();
            check('gdm: cover fixture shows its one allocated item', login._grid.mapped);
            phase('late item');
            list.removeUser(user);
            list.addUser(user);
            const item = list.getItemFromUserName(user.get_user_name());
            check('gdm: late item dressed before stock focus/first allocation', login._items.has(item));
            await paintFrame();
            layout._startingUp = true;
            layout._systemBackground = background;
            cover = createGreeterCover(ext.stateObj);
            const ready = cover._dialogReady.bind(cover);
            let allow = false;
            cover._dialogReady = () => allow && ready();
            await cover.ready;
            const readyStarted = GLib.get_monotonic_time();
            const dialogReady = await poll(ready, 1000, 20);
            const waitedMs = Math.round((GLib.get_monotonic_time() - readyStarted) / 1000);
            log(`gdm: single-user dialog ready after ${waitedMs} ms`);
            check('gdm: allocated centered single-user dialog is ready', dialogReady, {waitedMs});
            const enabled = login._feature._enabled;
            login._feature._enabled = false;
            check('gdm: disabled login feature blocks cover readiness', !ready());
            login._feature._enabled = enabled;
            const dressed = login._items.get(item);
            login._items.delete(item);
            check('gdm: undressed list item blocks cover readiness', !ready());
            login._items.set(item, dressed);
            const allocated = login._allocated;
            login._allocated = false;
            check('gdm: unallocated dialog blocks cover readiness', !ready());
            login._allocated = allocated;
            const translation = item.translation_x;
            item.translation_x = 6;
            check('gdm: off-center list item blocks cover readiness', !ready());
            item.translation_x = translation;
            global.stage.set_child_above_sibling(background, null);
            await paintFrame();
            check('gdm: cover restores the top position after stock restacking',
                global.stage.get_last_child() === cover.actor && cover.actor.opacity === 255 && !cover.actor.reactive);
            allow = true;
            global.stage.queue_redraw();
            check('gdm: cover fades only after a ready paint', await poll(() => cover._fading, 1000));
            const transition = cover.actor?.get_transition('opacity');
            check('gdm: cover uses 150ms M3 acceleration', !!transition && transition.duration === motionTime(150) &&
                transition.progress_mode === Clutter.AnimationMode.CUBIC_BEZIER);
            check('gdm: ready cover is destroyed after its fade', await poll(() => !cover.actor, 1000));
            const settings = St.Settings.get();
            settings.inhibit_animations();
            try {
                cover = createGreeterCover(ext.stateObj);
                await cover.ready;
                check('gdm: animations off removes the ready cover instantly',
                    await poll(() => !cover.actor, 1000));
            } finally {
                settings.uninhibit_animations();
            }
            phase('keyboard after cover');
            item.grab_key_focus();
            await tapBouncerKey(Clutter.KEY_Alt_L);
            check('gdm: keyboard reaches Other user after cover removal', dialog._notListedButton.has_key_focus());
            phase('password');
            item.emit('activate');
            await wait(700);
            phase('back');
            login.backButton.emit('clicked', 1);
            await wait(700);
            check(`gdm: single-user users/password/Back cycle at scale ${restore.scale}`,
                login.page === 'curtain' && !login._grid.mapped);
        } finally {
            cover?.destroy();
            layout._startingUp = starting;
            layout._systemBackground = system;
            background.destroy();
            await restore();
        }
    }
    driver._greeterPhase = 'two users';
    check('gdm: per-frame avatar watcher reports zero startup/transition violations',
        driver._greeterViolations.length === 0, driver._greeterViolations);
}

async function greeterBlurProbe(ext, check, feature, dialog) {
    const {greeterDirectory, NEUTRAL_GREETER_PALETTE} = await import(`file://${ext.path}/lib/greeterTheme.js`);
    const directory = greeterDirectory();
    if (![GLib.getenv('ANDROMEDA_PROBE_GREETER_DIR'), GLib.getenv('ANDROMEDA_PROBE_GREETER_LIVE_DIR')].includes(directory))
        throw new Error('greeter blur fixture must stay in the isolated probe directories');
    const dir = Gio.File.new_for_path(directory);
    const existed = dir.query_exists(null);
    if (!existed)
        dir.make_directory_with_parents(null);
    const file = dir.get_child('palette.json');
    const original = file.query_exists(null) ? new TextDecoder().decode(file.load_contents(null)[1]) : null;
    const data = original ? JSON.parse(original) : {version: 1, ...NEUTRAL_GREETER_PALETTE};
    const cache = ext.stateObj._wallpaperBlur;
    try {
        feature.disable();
        GLib.file_set_contents(file.get_path(), JSON.stringify({...data, blur: false}));
        feature.enable();
        const login = feature._dialogs.get(dialog);
        login._powerSaver._callback(false);
        check('gdm: blur false is read at dialog startup with an opaque card', login.theme.blur === false &&
            login._card.get_theme_node().get_background_color().alpha === 255);
        login.raiseCurtain();
        await wait(700);
        const clients = [login._scrim, login._card];
        const effects = clients.map(actor => actor.get_effect('chromeos-blur'));
        const noBlur = () => clients.every(actor => (actor.get_effect('chromeos-blur')?.opacity ?? 0) === 0);
        check('gdm: exported blur false suppresses full-screen and card bouncers', noBlur());
        check('gdm: blur false preparations settle', await poll(() => !cache.stats.pending && !cache.stats.sources, 6000));
        const prepared = cache.stats.preparations;
        login._powerSaver._callback(true);
        login._powerSaver._callback(false);
        await wait(100);
        check('gdm: leaving power saver respects exported blur false', noBlur());
        login.startSession('probe-blur-off');
        await wait(300);
        check('gdm: sign-in fade cannot restore disabled blur', noBlur());
        login.restoreSession();
        check('gdm: blur false retains effects with no reblurs', noBlur() &&
            clients.every((actor, i) => actor.get_effect('chromeos-blur') === effects[i]) &&
            cache.stats.preparations === prepared);
    } finally {
        feature.disable();
        if (original !== null)
            GLib.file_set_contents(file.get_path(), original);
        else
            file.delete(null);
        if (!existed)
            dir.delete(null);
        feature.enable();
    }
    return feature._dialogs.get(dialog);
}

async function loginA11yMenu(page, login, check) {
    const button = login.dialog._a11yMenuButton;
    const menu = button._menu;
    const qs = Main.panel.statusArea.quickSettings.menu;
    qs.close({animate: false});
    button.emit('clicked', 1);
    await wait(350);
    const [, menuY] = menu._boxPointer.get_transformed_position();
    const [menuWidth, menuHeight] = menu._boxPointer.get_transformed_size();
    const [menuX] = menu._boxPointer.get_transformed_position();
    const [, panelY] = Main.panel.get_transformed_position();
    const [, panelHeight] = Main.panel.get_transformed_size();
    const monitor = Main.layoutManager.findMonitorForActor(button);
    check(`gdm ${page}: clicking accessibility opens its stock menu below the bar inside the monitor`,
        menu.isOpen && menu._boxPointer._arrowSide === St.Side.TOP && menu._arrowAlignment === 1 &&
        menuY >= panelY + panelHeight && menuX >= monitor.x && menuX + menuWidth <= monitor.x + monitor.width &&
        menuY + menuHeight <= monitor.y + monitor.height,
    {menuX, menuY, menuWidth, menuHeight, barBottom: panelY + panelHeight, monitor});
    qs.open();
    await wait(350);
    check(`gdm ${page}: opening Quick Settings closes accessibility`, qs.isOpen && !menu.isOpen &&
        Main.panel.menuManager.activeMenu === qs);
    Main.panel.menuManager._changeMenu(menu);
    await wait(350);
    check(`gdm ${page}: panel menu switching closes Quick Settings`, menu.isOpen && !qs.isOpen &&
        Main.panel.menuManager.activeMenu === menu);
    menu.close({animate: false});
    await paintFrame();
}

async function gdm(ext, check) {
    const cache = ext.stateObj._wallpaperBlur;
    const feature = ext.stateObj._features.get('login-screen');
    check('gdm: feature enabled only in greeter', !!feature && !ext.stateObj._features.has('lock-screen'),
        {login: !!feature, lock: ext.stateObj._features.has('lock-screen'), mode: Main.sessionMode.currentMode});
    const dialog = Main.screenShield._dialog;
    let login = feature._dialogs.get(dialog);
    check('gdm: stock dialog dressed', !!login && dialog.has_style_class_name('andromeda-login'),
        {login: !!login, styleClass: dialog.style_class});
    const list = dialog._userList;
    const prompt = dialog._authPrompt;
    const session = dialog._authMenuButton;
    const originalBegin = prompt.begin;
    const begins = [];
    const originalNeedsUsername = prompt._userVerifier.needsUsername;
    const originalGreeter = dialog._greeter;
    const originalUsers = [...list._items.values()].map(item => item.user);
    const originalDisable = dialog._disableUserList;
    const originalLoaded = dialog._userListLoaded;
    const users = ['Alex', 'Sam'].map(name => new GreeterProbeUser(name));
    const bounds = actor => {
        const [x, y] = actor.get_transformed_position();
        const [w, h] = actor.get_transformed_size();
        return {x, y, w, h};
    };
    const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const near = (a, b) => Math.abs(a - b) <= 2 * s;
    const shots = mode === 'shots';
    const stockLayout = dialog._userSelectionBox.layout_manager;
    const stockSelectionAlign = {...login._selectionAlign};
    const stockSelectionChildren = dialog._userSelectionBox.get_children().filter(actor => actor !== login._selection);
    stockSelectionChildren.splice(login._otherIndex, 0, dialog._notListedButton);
    const stockSessionIndex = login._sessionIndex;
    const stockSessionChild = login._sessionChild;
    const stockA11y = login._a11ySaved;
    const stockNext = {...prompt._chromeosSubmit.next};
    const stockUpdateSensitivity = Object.getPrototypeOf(prompt).updateSensitivity;
    // Only stub the PAM boundary. Selection, username prompt, submit, cancel, menus,
    // messages, entry switching and stock user widgets still run through GNOME's code.
    prompt.begin = function ({hold, userName} = {}) {
        begins.push(userName);
        this.verificationStatus = 1;
        this.updateEntry(true);
        this.setQuestion('Password');
        this.emit('prompted');
        hold?.release();
    };
    prompt._userVerifier.needsUsername = () => true;
    let selectedSession;
    dialog._greeter = {call_select_session(id) { selectedSession = id; return Promise.resolve(); }};
    const restoreUserLookup = stubGreeterUserLookup(dialog);
    try {
        // Stock's user-added/user-changed handlers re-add the real AccountsService users when
        // their signals arrive late (slow under load), which shifted the row off center.
        // Only probe users may join until the finally below restores the stock list.
        list.addUser = function (user) {
            if (user instanceof GreeterProbeUser)
                Object.getPrototypeOf(this).addUser.call(this, user);
        };
        dialog._userListLoaded = true;
        for (const user of originalUsers)
            list.removeUser(user);
        dialog._disableUserList = false;
        list.addUser(users[0]);
        await greeterAvatarProbe(ext, check, login, users[0]);
        list.addUser(users[1]);
        login.showCurtain(false);
        await wait(700);
        check('gdm: opens on curtain without auth/list/weather/media', login.page === 'curtain' &&
            !prompt.visible && !dialog._userSelectionBox.visible && login._curtain.large.opacity === 255 &&
            login._curtain.date.get_parent().get_n_children() === 1);
        loginA11yPanel('curtain', login, check);
        await loginA11yMenu('curtain', login, check);
        const geometry = await captureCurtainGeometry(ext, login._curtain);
        checkCurtainSizing(login._curtain, check, 'gdm');
        GLib.file_set_contents(`${out}/gdm-clock-geometry.json`, JSON.stringify(geometry));
        // Pass a user probe's lock-clock-geometry.json to compare the two actual allocations.
        const referencePath = GLib.getenv('ANDROMEDA_PROBE_LOCK_GEOMETRY');
        if (referencePath) {
            const [, bytes] = Gio.File.new_for_path(referencePath).load_contents(null);
            const reference = JSON.parse(new TextDecoder().decode(bytes));
            check('gdm: clock geometry matches user-mode lock probe',
                JSON.stringify(geometry) === JSON.stringify(reference),
                {geometry, reference, typography: curtainTypography(login._curtain)});
        } else {
            log('gdm: cross-session clock comparison needs ANDROMEDA_PROBE_LOCK_GEOMETRY (lock-clock-geometry.json)');
        }
        if (shots)
            await shot('gdm-curtain', Main.layoutManager.uiGroup, 0);
        check('gdm: prepared wallpaper ready behind sharp curtain', await poll(() =>
            login._scrim.get_effect('chromeos-blur')?._samples.some(({entry}) => !!entry.texture), 6000));
        // greeterAvatarProbe's scale restore returns before monitors-changed has re-prepared the
        // wallpaper; wait for that late preparation to finish and stay quiet.
        const preparationsSettled = () => {
            let settledAt = -1;
            return poll(() => {
                const {preparations, pending, sources} = cache.stats;
                const quiet = preparations === settledAt && !pending && !sources;
                settledAt = preparations;
                return quiet;
            }, 6000, 300);
        };
        check('gdm: wallpaper preparations settle after the scale restore', await preparationsSettled(), cache.stats);
        const beginsBeforeGrid = begins.length;
        dialog.grab_key_focus();
        await tapBouncerKey(Clutter.KEY_Alt_L);
        await wait(700);
        check('gdm: curtain Alt raises to users and focuses the first stock item', login.page === 'users' &&
            list.getItemFromUserName('alex').has_key_focus() && !prompt.visible);
        check('gdm: grid shows over blur before any authentication', dialog._userSelectionBox.visible &&
            begins.length === beginsBeforeGrid &&
            (login._scrim.get_effect('chromeos-blur')?.opacity ?? 0) === (login._card._geometry || login._noBlur ? 0 : 1));
        const a = list.getItemFromUserName('alex');
        const b = list.getItemFromUserName('sam');
        const av = bounds(a._userWidget._avatar);
        const bv = bounds(b._userWidget._avatar);
        const screen = bounds(dialog);
        check('gdm: 190px avatars and 48px gap', near(av.w, 190 * s) && near(av.h, 190 * s) &&
            near(bv.x - av.x - av.w, 48 * s), {av, bv});
        check('gdm: user block centered on the monitor',
            near((av.x + bv.x + bv.w) / 2, screen.x + screen.w / 2) &&
            near(login._gridBounds.y + login._gridBounds.height / 2, screen.h / 2), {av, bv, screen});
        check('gdm: fallback avatar has initial', a._userWidget._avatar.child?.text === 'A',
            {text: a._userWidget._avatar.child?.text ?? null});
        const other = bounds(dialog._notListedButton);
        check('gdm: Other user centered at bottom48',
            near(other.x + other.w / 2, screen.x + screen.w / 2) &&
            near(screen.y + screen.h - other.y - other.h, 48 * s) && near(other.h, 52 * s), {other, screen});
        loginA11yPanel('users', login, check);
        await altFocusCycle('gdm users', [...list._box.get_children(), dialog._notListedButton]
            .filter(actor => actor.mapped && actor.reactive && actor.can_focus), check);
        a.grab_key_focus();
        await wait(300);
        const ring = login._items.get(a)?.ring;
        const ringNode = ring?.mapped ? ring.get_theme_node() : null;
        const border = ringNode?.get_border_color(St.Side.TOP);
        const primary = login.theme.palette.primary;
        const focused = a.has_key_focus();
        check('gdm: keyboard focus shows primary ring',
            focused && ring?.opacity === 255 && ringNode?.get_border_width(St.Side.TOP) === 3 * s &&
            border?.alpha === 255 && sameSheetRgb(border, primary),
            {focused, mapped: ring?.mapped, opacity: ring?.opacity, primary,
                color: border && [border.red, border.green, border.blue, border.alpha]});
        const {readGreeterTheme} = await import(`file://${ext.path}/lib/greeterTheme.js`);
        const fallback = readGreeterTheme(`${out}/missing-greeter-assets`);
        check('gdm: missing assets use neutral fallback', !fallback.exported && !fallback.wallpaper,
            {exported: fallback.exported, wallpaper: fallback.wallpaper?.get_path() ?? null});
        const fixture = GLib.getenv('ANDROMEDA_PROBE_GREETER_DIR')?.endsWith('greeter-fixture') ||
            Gio.File.new_for_path(`${GLib.getenv('ANDROMEDA_PROBE_GREETER_LIVE_DIR')}/palette.json`).query_exists(null);
        check('gdm: selected palette source', login.theme.exported === !!fixture && !!login.theme.wallpaper === !!fixture,
            {fixture: !!fixture, exported: login.theme.exported, wallpaper: login.theme.wallpaper?.get_path() ?? null});
        if (shots) {
            await shot('gdm-users', Main.layoutManager.uiGroup, 0);
            await shot(fixture ? 'gdm-palette-exported' : 'gdm-palette-fallback', global.stage);
        }
        await tapBouncerKey(Clutter.KEY_Escape);
        await wait(700);
        check('gdm: user-list Escape fades back to curtain', login.page === 'curtain' &&
            !dialog._userSelectionBox.visible && !login._returningUsers && login._progress.value === 0);
        login.showUsers();
        await wait(400);
        await loginA11yMenu('users', login, check);
        const clonesBefore = Main.layoutManager.uiGroup.get_children().filter(actor => actor instanceof Clutter.Clone).length;
        b.emit('activate');
        check('gdm: choosing a user keeps both pages before the avatar glide',
            Main.layoutManager.uiGroup.get_children().filter(actor => actor instanceof Clutter.Clone).length === clonesBefore &&
            dialog._userSelectionBox.visible && prompt.visible);
        await wait(700);
        check('gdm: selecting second user returns to their bouncer', login.page === 'bouncer' &&
            dialog._user === users[1] && prompt._userWell.child._user === users[1]);
        check('gdm: selection uses shared password bouncer', prompt.visible && !!prompt._chromeosShapes &&
            prompt._chromeosTitle?.text === 'Enter password' && !dialog._userSelectionBox.visible,
            {promptVisible: prompt.visible, shapes: !!prompt._chromeosShapes, title: prompt._chromeosTitle?.text,
                selectionVisible: dialog._userSelectionBox.visible});
        loginA11yPanel('password', login, check);
        await loginA11yMenu('password', login, check);
        const field = bounds(prompt._entry);
        const entryNode = prompt._entry.get_theme_node();
        check('gdm: password pill is 300 by 56', near(field.w, 300 * s) && near(field.h, 56 * s),
            {field, passwordEntry: prompt._entry === prompt._passwordEntry, row: bounds(prompt._mainBox),
                entryArea: bounds(prompt._entryArea), border: [St.Side.TOP, St.Side.RIGHT, St.Side.BOTTOM, St.Side.LEFT]
                    .map(side => entryNode.get_border_width(side))});
        const sectionName = session.sectionOrder[1];
        session.clearItems({sectionName});
        session.addItem({sectionName, id: 'probe-wayland', name: 'Probe Wayland'});
        session.addItem({sectionName, id: 'probe-classic', name: 'Probe Classic'});
        session.setActiveItem({sectionName, id: 'probe-wayland'});
        await wait(300);
        check('gdm: Session below password field', session.visible &&
            bounds(session).y >= bounds(prompt._entryArea).y + bounds(prompt._entryArea).h &&
            login._sessionLabel.text === 'Session: Probe Wayland',
            {visible: session.visible, session: bounds(session), entryArea: bounds(prompt._entryArea),
                label: login._sessionLabel.text});
        await bouncerPolish('gdm bouncer', dialog, prompt, login.backButton, null, [session], login.theme.palette, check);
        session.emit('clicked', 1);
        await wait(300);
        check('gdm: Session opens stock menu', session._menu.isOpen,
            {isOpen: session._menu.isOpen, reactive: session.reactive, items: session.getItems().length});
        session.setActiveItem({sectionName, id: 'probe-classic'});
        await wait(300);
        check('gdm: stock session selection updates label', selectedSession === 'probe-classic' &&
            login._sessionLabel.text === 'Session: Probe Classic', {selectedSession, label: login._sessionLabel.text});
        check('gdm: password step uses shared backdrop policy',
            (login._scrim.get_effect('chromeos-blur')?.opacity ?? 0) === (login._card._geometry ? 0 : 1),
            {blur: login._scrim.get_effect('chromeos-blur')?.opacity === 1, promptVisible: prompt.visible,
                powerSaving: !!login._powerSaving});
        // bouncerPolish's scale round trip can prepare a transitional geometry during
        // monitors-changed; take the typing/fade baselines only after it has settled.
        check('gdm: wallpaper preparations settle before password typing', await preparationsSettled(), cache.stats);
        const prepared = cache.stats.preparations;
        const invalidated = cache.stats.invalidations;
        const reblurs = () => cache.stats.preparations - prepared -
            (cache.stats.invalidations - invalidated) * cache.stats.entries;
        prompt._entry.grab_key_focus();
        prompt._entry.text = 'shapes';
        prompt.setMessage('Incorrect password. Try again.', MessageType.ERROR);
        await wait(600);
        check('gdm: password typing and curtain fade do zero captures or reblurs',
            cache.stats.captures === 0 && reblurs() <= 0, {reblurs: reblurs(), prepared, invalidated, ...cache.stats});
        check('gdm: stock auth message remains visible', prompt._message.opacity === 255,
            {opacity: prompt._message.opacity, visible: prompt._message.visible, text: prompt._message.text});
        if (shots)
            await shot('gdm-password', Main.layoutManager.uiGroup, 0);
        let submitted = 0;
        const next = prompt.connect('next', () => submitted++);
        const completePendingCallback = prompt._completePendingCallback;
        // Hold the fake PAM boundary while exercising submit and failure.
        prompt._completePendingCallback = () => {};
        try {
            login.signInButton.emit('clicked', 1);
            await wait(250);
            prompt._onVerificationFailed({serviceName: 'probe-password', canRetry: false});
            prompt.setMessage('Incorrect password. Try again.', MessageType.ERROR);
            await wait(250);
        } finally {
            prompt._completePendingCallback = completePendingCallback;
            prompt.disconnect(next);
        }
        check('gdm: footer uses stock next', submitted === 1,
            {submitted, reactive: prompt._nextButton.reactive, nextReactive: prompt._nextButton.reactive});
        // Complete the stubbed attempt before invoking the stock cancel path.
        prompt.verificationStatus = 1;
        prompt._preemptiveAnswer = null;
        login.backButton.emit('clicked', 1);
        await wait(700);
        check('gdm: Back returns to the grid and focuses the selected user', login.page === 'users' &&
            dialog._userSelectionBox.visible && !prompt.visible && b.has_key_focus());
        dialog._notListedButton.emit('clicked', 1);
        await wait(700);
        check('gdm: Other user uses stock username prompt', prompt.visible && prompt._entry === prompt._textEntry &&
            prompt._chromeosTitle?.text === 'Enter username',
            {promptVisible: prompt.visible, textEntry: prompt._entry === prompt._textEntry, title: prompt._chromeosTitle?.text});
        check('gdm: Other user from switcher enters bouncer with Back and Next', login.page === 'bouncer' &&
            login.backButton.visible && login.signInButton.visible && !dialog._userSelectionBox.visible,
            {page: login.page, back: login.backButton.visible, signIn: login.signInButton.visible});
        const otherName = prompt._userWell.child._label;
        const usernameAvatar = bounds(prompt._userWell.child._avatar);
        check('gdm: username step has a generic avatar and no name control', login._otherUser &&
            prompt._userWell.child._avatar.child instanceof St.Bin && otherName.opacity === 0 &&
            !otherName.reactive);
        loginA11yPanel('username', login, check);
        if (shots)
            await shot('gdm-username', Main.layoutManager.uiGroup, 0);
        prompt._entry.grab_key_focus();
        prompt._entry.text = 'probe-other';
        login.signInButton.emit('clicked', 1);
        await wait(300);
        check('gdm: password after Other user keeps bouncer controls and Session', login.page === 'bouncer' &&
            prompt._entry === prompt._passwordEntry && login.backButton.visible && login.signInButton.visible && session.visible,
            {page: login.page, password: prompt._entry === prompt._passwordEntry, back: login.backButton.visible, signIn: login.signInButton.visible, session: session.visible,
                status: prompt.verificationStatus, nextReactive: prompt._nextButton.reactive, text: prompt._entry.text, question: prompt._chromeosTitle?.text});
        const passwordAvatar = bounds(prompt._userWell.child._avatar);
        check('gdm: Other user password shows the typed name without moving the avatar',
            otherName.text === 'probe-other' && otherName.opacity === 255 && !otherName.reactive &&
            near(usernameAvatar.x, passwordAvatar.x) && near(usernameAvatar.y, passwordAvatar.y));
        // A prompt can also arrive directly from the switcher or the curtain.
        login.showUsers();
        await wait(300);
        prompt.begin();
        await wait(300);
        check('gdm: prompt from switcher enters bouncer without a curtain animation', login.page === 'bouncer' &&
            login.backButton.visible && login.signInButton.visible && session.visible &&
            !dialog._userSelectionBox.visible && login._progress.value === 1 && !login._progress.get_transition('value'));
        login.showCurtain(false);
        prompt.begin();
        await wait(700);
        check('gdm: prompt from curtain raises it into bouncer', login.page === 'bouncer' &&
            login._progress.value === 1 && login.backButton.visible && login.signInButton.visible && session.visible);
        prompt._entry.grab_key_focus();
        await tapBouncerKey(Clutter.KEY_Escape);
        await wait(700);
        check('gdm: Escape returns from an authentication prompt to the grid', login.page === 'users' && !prompt.visible);
        await tapBouncerKey(Clutter.KEY_Escape);
        await wait(700);
        check('gdm: Escape from the grid returns to curtain', login.page === 'curtain' && login._progress.value === 0);
        // disable-user-list follows the same curtain, then stock username path.
        dialog._disableUserList = true;
        login.raiseCurtain();
        await wait(700);
        check('gdm: disabled user list raises to username', prompt.visible && prompt._entry === prompt._textEntry);
        login.backButton.emit('clicked', 1);
        await wait(700);
        dialog._disableUserList = false;
        for (const user of users)
            list.removeUser(user);
        login.raiseCurtain();
        await wait(700);
        check('gdm: no users raises to stock username prompt', prompt.visible && prompt._entry === prompt._textEntry);
        login.backButton.emit('clicked', 1);
        await wait(700);
        for (const user of users)
            list.addUser(user);
        login.showUsers();
        await wait(300);
        list.getItemFromUserName('alex').emit('activate');
        await wait(700);
        session.clearItems({sectionName});
        session.addItem({sectionName, id: 'probe-wayland', name: 'Probe Wayland'});
        session.addItem({sectionName, id: 'probe-classic', name: 'Probe Classic'});
        session.setActiveItem({sectionName, id: 'probe-wayland'});
        await wait(300);
        session.emit('clicked', 1);
        await wait(300);
        session._menu.close({animate: false});
        const calls = [];
        let unblurredShot = null;
        const opacityFrames = [];
        const children = new Map(Main.layoutManager.uiGroup.get_children().map(actor => [actor, actor.opacity]));
        const recordFrame = () => opacityFrames.push([...children].every(([actor, opacity]) => actor.opacity === opacity));
        const paint = global.stage.connect('after-paint', recordFrame);
        dialog._greeter.call_start_session_when_ready = (service, ready, cancellable) => {
            calls.push({service, ready, cancellable, sigma: login._scrim.get_effect('chromeos-blur')?.sigma ?? 0,
                blurOpacity: login._scrim.get_effect('chromeos-blur')?.opacity ?? 0,
                dim: curtainBlackAlpha(login._scrim),
                wallpaper: login._background.opacity});
            // This boundary runs after the final plain-wallpaper paint, at the instant
            // the real greeter would be asked to switch sessions.
            if (shots && service === 'probe-password')
                unblurredShot = shot('gdm-signin-unblurred', Main.layoutManager.uiGroup, 0);
            return unblurredShot ?? Promise.resolve();
        };
        try {
            prompt._onVerificationComplete();
            check('gdm: success leaves the password content for the 150 ms fade',
                prompt._mainBox.opacity === 255 && !prompt._mainBox.get_transition('opacity'));
            dialog._startSession('probe-password');
            dialog._startSession('probe-password');
            check('gdm: sign-in leaves accessibility to the panel fade',
                !login._signInActors.has(dialog._a11yMenuButton) && dialog._a11yMenuButton.opacity === 255);
            await wait(1500);
            check('gdm: sign-in unblurs and undims before exactly one session call', calls.length === 1 &&
                calls[0].service === 'probe-password' && calls[0].ready && calls[0].cancellable === null &&
                calls[0].sigma === 30 && calls[0].blurOpacity === 0 && calls[0].dim === 0 && calls[0].wallpaper === 255, calls);
            check('gdm: sign-in crossfade does zero reblurs', reblurs() <= 0,
                {reblurs: reblurs(), prepared, invalidated, ...cache.stats});
            check('gdm: uiGroup children keep opacity throughout sign-in',
                opacityFrames.length > 0 && opacityFrames.every(Boolean), opacityFrames);
            await unblurredShot;
        } finally {
            global.stage.disconnect(paint);
            dialog._loginScreenSessionActivated();
        }
        await wait(700);
        check('gdm: reactivated greeter restores curtain and opacity', login.page === 'curtain' &&
            login._curtain.large.opacity === 255 && Main.panel.opacity === 255 && dialog.opacity === 255 &&
            (login._scrim.get_effect('chromeos-blur')?.opacity ?? 0) === 0 &&
            Math.abs(curtainBlackAlpha(login._scrim) - (login.theme.palette.light ? 0.24 : 0.32)) <= 1 / 255);
        login.raiseCurtain();
        await wait(700);
        list.getItemFromUserName('alex').emit('activate');
        await wait(400);
        const interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        const savedAnimations = interfaceSettings.get_user_value('enable-animations');
        try {
            interfaceSettings.set_boolean('enable-animations', false);
            await wait(100);
            const before = calls.length;
            dialog._startSession('probe-reduced-motion');
            await wait(100);
            check('gdm: reduced motion jumps to plain wallpaper without gray', calls.length === before + 1 &&
                calls.at(-1).sigma === 30 && calls.at(-1).blurOpacity === 0 && calls.at(-1).dim === 0 && calls.at(-1).wallpaper === 255);
        } finally {
            dialog._loginScreenSessionActivated();
            if (savedAnimations)
                interfaceSettings.set_value('enable-animations', savedAnimations);
            else
                interfaceSettings.reset('enable-animations');
        }
        login.raiseCurtain();
        await wait(700);
        list.getItemFromUserName('alex').emit('activate');
        await wait(400);
        const beforeCancelled = calls.length;
        dialog._startSession('probe-cancelled');
        await wait(50);
        dialog._loginScreenSessionActivated();
        await wait(800);
        check('gdm: reactivation cancels an in-flight sign-in and restores the panel',
            calls.length === beforeCancelled && !login._signInTimeline && !login._sessionPaintId && Main.panel.opacity === 255);
        login.raiseCurtain();
        await wait(700);
        list.getItemFromUserName('alex').emit('activate');
        await wait(400);
        session.clearItems({sectionName});
        session.addItem({sectionName, id: 'probe-wayland', name: 'Probe Wayland'});
        session.addItem({sectionName, id: 'probe-classic', name: 'Probe Classic'});
        session.setActiveItem({sectionName, id: 'probe-wayland'});
        await wait(300);
        session.emit('clicked', 1);
        await wait(300);
        check('gdm: disable begins with password and menu open', prompt.visible && session._menu.isOpen,
            {promptVisible: prompt.visible, menuOpen: session._menu.isOpen});
        // Exercise an override retained by stock's bind() after disable.
        const lateQuestion = prompt.setQuestion.bind(prompt);
        const lateStartSession = dialog._startSession.bind(dialog);
        const {debugGetSignalTrackers} = await import('resource:///org/gnome/shell/misc/signalTracker.js');
        const swipes = [login._swipe, login._gridSwipe].map(swipe => {
            const touchpad = swipe._touchpadGesture;
            const touchpadIds = [...debugGetSignalTrackers().get(dialog)._map.get(touchpad).ownerSignals];
            return {swipe, touchpad, touchpadIds, pan: swipe._panGesture};
        });
        const scrollIds = [login._swipeScrollId, login._gridSwipeScrollId];
        const actionCount = dialog.get_actions().length;
        check('gdm: curtain and paging swipes have touchpad, pan and scroll input',
            scrollIds.every(id => GObject.signal_handler_is_connected(dialog, id)) &&
            !!login._swipe._scrollGesture && !!login._gridSwipe._scrollGesture &&
            swipes.every(({touchpadIds, pan}) => touchpadIds.length > 0 &&
                touchpadIds.every(id => GObject.signal_handler_is_connected(dialog, id)) && dialog.get_actions().includes(pan)));
        // Disabling an in-flight swipe must not run our end callback or leave an ease.
        login._swipe.confirmSwipe(400, [0, 1], 1, 0);
        feature.disable();
        check('gdm: disable releases every wallpaper consumer', cache.stats.consumers === 0 &&
            cache.stats.entries === 0 && cache.stats.references === 0 && cache.stats.pending === 0, cache.stats);
        const swipesDetached = () => scrollIds.every(id => !GObject.signal_handler_is_connected(dialog, id)) &&
            swipes.every(({swipe, touchpad, touchpadIds, pan}) => !swipe.enabled &&
                touchpadIds.every(id => !GObject.signal_handler_is_connected(dialog, id)) &&
                !debugGetSignalTrackers().get(dialog)?._map.has(touchpad) &&
                !debugGetSignalTrackers().get(global.stage)?._map.has(touchpad) && !dialog.get_actions().includes(pan) &&
                ['begin', 'update', 'end'].every(signalId => !GObject.signal_handler_find(swipe, {signalId})));
        check('gdm: disable removes both swipe trackers and all of their input', swipesDetached() &&
            !login._progress.get_transition('value') && !login._swipe && !login._gridSwipe);
        for (const {swipe} of swipes) {
            swipe.emit('begin', 0);
            swipe.emit('update', 0.5);
            swipe.emit('end', 0, 0);
        }
        const selection = dialog._userSelectionBox;
        const restored = {
            dialogStyle: !dialog.has_style_class_name('andromeda-login'),
            selectionLayout: selection.layout_manager === stockLayout,
            selectionXAlign: selection.x_align === stockSelectionAlign.x_align,
            selectionYAlign: selection.y_align === stockSelectionAlign.y_align,
            selectionChildren: selection.get_n_children() === stockSelectionChildren.length &&
                stockSelectionChildren.every((actor, i) => selection.get_child_at_index(i) === actor),
            selectionContainerRemoved: !login._selection && !login._grid,
            sessionParent: session.get_parent() === dialog._bottomButtonGroup,
            sessionIndex: dialog._bottomButtonGroup.get_children().indexOf(session) === stockSessionIndex,
            sessionChild: session.child === stockSessionChild,
            bouncerRemoved: !prompt._chromeosTitle && !prompt._chromeosShapes,
            listOrientation: list._box.orientation === Clutter.Orientation.VERTICAL,
            sessionMenuClosed: !session._menu.isOpen,
            nextButtonVisible: prompt._nextButton.visible === stockNext.visible,
            nextButtonParent: prompt._nextButton.get_parent() === prompt._defaultButtonWell,
            nextButtonFocus: prompt._nextButton.can_focus === stockNext.can_focus,
            nextButtonStyle: prompt._nextButton.style === stockNext.style,
            nextButtonMethod: prompt.updateSensitivity === stockUpdateSensitivity,
            a11yParent: dialog._a11yMenuButton.get_parent() === stockA11y.parent,
            a11yIndex: stockA11y.parent.get_children().indexOf(dialog._a11yMenuButton) === stockA11y.index,
            a11yStyle: dialog._a11yMenuButton.style === stockA11y.style &&
                dialog._a11yMenuButton.style_class === stockA11y.styleClass &&
                dialog._a11yMenuButton.child.style_class === stockA11y.iconClass,
            a11yAlign: dialog._a11yMenuButton.y_align === stockA11y.yAlign &&
                dialog._a11yMenuButton.y_expand === stockA11y.yExpand,
            a11yMenu: !dialog._a11yMenuButton._menu.isOpen &&
                dialog._a11yMenuButton._menu.actor.style_class === stockA11y.menuClass &&
                dialog._a11yMenuButton._menu._arrowSide === stockA11y.arrowSide &&
                dialog._a11yMenuButton._menu._boxPointer._arrowSide === stockA11y.pointerSide &&
                dialog._a11yMenuButton._menu._boxPointer._userArrowSide === stockA11y.userArrowSide &&
                dialog._a11yMenuButton._menu._arrowAlignment === stockA11y.arrowAlignment &&
                dialog._a11yMenuButton._menu._boxPointer._sourceAlignment === stockA11y.sourceAlignment,
            a11yManager: !Main.panel.menuManager._menus.includes(dialog._a11yMenuButton._menu) &&
                dialog._a11yMenuButton._manager._menus[stockA11y.managerIndex] === dialog._a11yMenuButton._menu,
            a11ySignalsRemoved: !debugGetSignalTrackers().get(dialog._a11yMenuButton)?._map.has(login),
            altFilterRemoved: !login._focus._filter && !login._pageIdle && !login._pagePaint,
        };
        check('gdm: disable restores stock dialog and control parents', Object.values(restored).every(Boolean), restored);
        lateQuestion('Probe restored');
        check('gdm: retained override falls back to stock', prompt._entry.hint_text === 'Probe restored',
            {hint: prompt._entry.hint_text, title: !!prompt._chromeosTitle});
        dialog._greeter.call_start_session_when_ready = (service, ready, cancellable) => {
            calls.push({service, ready, cancellable});
            return Promise.resolve();
        };
        const beforeFallback = calls.length;
        lateStartSession('probe-disabled-feature');
        await wait(700);
        check('gdm: retained start-session override falls back to stock',
            calls.length === beforeFallback + 1 && calls.at(-1).service === 'probe-disabled-feature' && dialog.opacity === 0);
        dialog._loginScreenSessionActivated();
        await wait(700);
        feature.enable();
        const redressed = await poll(() => {
            login = feature._dialogs.get(dialog);
            return login?._dressed && !login._syncId;
        });
        await paintFrame();
        check('gdm: reenable dresses existing dialog', redressed && dialog.has_style_class_name('andromeda-login'),
            {login: !!login, styleClass: dialog.style_class});
        const dialogSignals = debugGetSignalTrackers().get(dialog)._map;
        const touchpadOwners = [...dialogSignals.keys()].filter(owner => owner instanceof swipes[0].touchpad.constructor);
        const actions = dialog.get_actions();
        check('gdm: reenable installs one curtain swipe and one paging swipe without accumulating old input',
            redressed && swipesDetached() && actions.length === actionCount && touchpadOwners.length === 2 &&
            [login._swipe, login._gridSwipe].every(swipe => touchpadOwners.includes(swipe._touchpadGesture) &&
                actions.includes(swipe._panGesture) && [...dialogSignals.get(swipe._touchpadGesture).ownerSignals]
                    .some(id => GObject.signal_handler_is_connected(dialog, id))) &&
            [login._swipeScrollId, login._gridSwipeScrollId].every(id => GObject.signal_handler_is_connected(dialog, id)));
        login = await greeterBlurProbe(ext, check, feature, dialog);
        login.raiseCurtain();
        const warming = login;
        check('gdm: raise waits for a warm-up paint', !!warming._pageIdle && !warming._progress.get_transition('value'));
        feature.disable();
        await wait(400);
        check('gdm: disable cancels warm-up and Alt input', !warming._pageIdle && !warming._pagePaint &&
            !warming._focus._filter && !warming._progress.get_transition('value') &&
            !prompt.has_style_class_name('andromeda-bouncer'));
        feature.enable();
    } finally {
        restoreUserLookup();
        prompt.begin = originalBegin;
        prompt._userVerifier.needsUsername = originalNeedsUsername;
        dialog._greeter = originalGreeter;
        dialog._disableUserList = originalDisable;
        dialog._userListLoaded = originalLoaded;
        delete list.addUser;
        for (const item of [...list._items.values()])
            list.removeUser(item.user);
        for (const user of originalUsers)
            list.addUser(user);
        session.clearItems({sectionName: session.sectionOrder[1]});
    }
    const assets = Gio.Subprocess.new(['gjs', '-m', `${ext.path}/tools/probe/greeter-assets-test.js`],
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
    const [, assetOutput, assetError] = await new Promise(resolve => assets.communicate_utf8_async(null, null, (source, result) =>
        resolve(source.communicate_utf8_finish(result))));
    check('gdm: installer preserves optional colors, rejects invalid values and accepts legacy exports',
        assets.get_successful(), {stdout: assetOutput, stderr: assetError});
    const qs = Main.panel.statusArea.quickSettings.menu;
    qs.open({animate: false});
    await wait(800);
    log(`gdm: quick-settings opened=${qs.isOpen}`);
    await shot('gdm-qs', qs._boxPointer);
    qs.close({animate: false});
    check('gdm: end-session dialog enabled and dressed', ext.stateObj._features.has('end-session-dialog') &&
        Main.endSessionDialog.dialogLayout._dialog.has_style_class_name('andromeda-end-session'));
    const endDialog = Main.endSessionDialog;
    const endSaved = new Map(['_type', '_secondsLeft', '_totalSecondsToStayOpen',
        '_applications', '_sessions'].map(key => [key, endDialog[key]]));
    try {
        endDialog._type = 0;
        endDialog._secondsLeft = endDialog._totalSecondsToStayOpen = 60;
        endDialog._applications = endDialog._sessions = [];
        endDialog._updateButtons();
        check('gdm: logout dialog opens', endDialog.open());
        endDialog._sync();
        check('gdm: default logout has only the stock updates control',
            Main.sessionMode.currentMode === 'gdm' && !endDialog._andromedaBlocked &&
            endDialog._messageDialogContent.get_children().filter(child => child instanceof St.Button)
                .every(child => child === endDialog._checkBox));
        check('gdm: end-session dialog ready for exit', await poll(() => endDialog.dialogLayout.opacity === 255));
        await gdmSessionExit(ext, check, dialog, endDialog);
    } finally {
        endDialog.close(true);
        await poll(() => !endDialog.visible);
        for (const [key, value] of endSaved)
            endDialog[key] = value;
    }
    check('gdm: per-frame avatar watcher stays clear through all greeter transitions',
        driver._greeterViolations.length === 0, driver._greeterViolations);
}

async function gdmSessionExit(ext, check, dialog, endDialog) {
    const {sessionExit: exit} = await import(`file://${ext.path}/lib/sessionExit.js`);
    await prepareTimedWindow();
    const state = actor => [actor.opacity, actor.scale_x, actor.scale_y, actor.pivot_point.x, actor.pivot_point.y];
    const saved = new Map(dialog.get_children().map(actor => [actor, state(actor)]));
    const backdrops = [...saved.keys()].filter(actor => actor.name === 'andromeda-login-backdrop');
    const parts = [...saved.keys()].filter(actor => actor.mapped && actor.opacity > 0 && !backdrops.includes(actor));
    const unchanged = actor => state(actor).every((value, i) => value === saved.get(actor)[i]);
    const next = dialog.get_next_sibling();
    const impl = endDialog._dbusImpl;
    const descriptor = Object.getOwnPropertyDescriptor(impl, 'emit_signal');
    const checkboxVisible = endDialog._checkBox.visible;
    let confirmed = false;
    impl.emit_signal = signal => {
        if (signal !== 'ConfirmedLogout')
            return;
        confirmed = true;
        const cover = dialog.get_next_sibling();
        check('gdm: exit hand-off has faded sign-in parts and an opaque cover above the dialog',
            parts.length > 0 && parts.every(actor => actor.opacity === 0) && backdrops.every(unchanged) &&
            cover?.name === 'andromeda-wallpaper-cover' && exit._cover._covers.get(dialog) === cover &&
            cover.opacity === 255 && cover.width === global.stage.width && cover.height === global.stage.height);
    };
    try {
        endDialog._checkBox.hide();
        const confirmation = endDialog._confirm('ConfirmedLogout');
        await poll(() => parts.every(actor => actor.opacity > 0 && actor.opacity < saved.get(actor)[0]), 400, 5);
        check('gdm: sign-in parts fade first and the eight backdrop layers stay in place',
            parts.length > 0 && parts.every(actor => actor.opacity > 0 && actor.opacity < saved.get(actor)[0]) &&
            backdrops.length === 8 && backdrops.every(unchanged) && !exit._cover,
        {parts: parts.map(state), backdrops: backdrops.length, cover: !!exit._cover});
        await confirmation;
        check('gdm: exit confirms after the wallpaper fade', confirmed);
    } finally {
        exit.restore();
        endDialog._checkBox.visible = checkboxVisible;
        if (descriptor)
            Object.defineProperty(impl, 'emit_signal', descriptor);
        else
            delete impl.emit_signal;
    }
    check('gdm: exit restore resets sign-in actors and removes the cover',
        [...saved.keys()].every(unchanged) && dialog.get_next_sibling() === next && !exit._cover);
}

export {gdm};

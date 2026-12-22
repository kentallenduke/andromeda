// PROBE_STEPS=agents exercises the Shell with synthetic reports and a GTK window.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {AGENTS_INTERFACE, AGENTS_PATH, processStart} from '../../lib/agentSessions.js';
import {glassFor} from '../../lib/glassRegistration.js';
import {getShadeReveal} from '../../lib/shadeReveal.js';
import {isLightShell} from '../../lib/shellStyle.js';
import {topBarHighlightHeight} from '../../lib/topBarHeight.js';

function call(name, path, iface, method, args) {
    return new Promise((resolve, reject) => {
        Gio.DBus.session.call(name, path, iface, method, args, new GLib.VariantType('()'),
            Gio.DBusCallFlags.NONE, 3000, null, (bus, result) => {
                try {
                    resolve(bus.call_finish(result));
                } catch (error) {
                    reject(error);
                }
            });
    });
}

export async function agentsProbe(ext, check, {paintFrame, poll, shot, spawnTaskbarWindow, shots}) {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('agents requires the isolated settings backend');
    const runtime = ext.stateObj;
    const {_settings: settings, _features: features} = runtime;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const a11y = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const keys = [...['addon-agents', 'agents-chip', 'agents-sound', 'frosted-glass-enabled', 'bar-size', 'dynamic-color-enabled']
        .map(key => [settings, key]), [desktop, 'color-scheme'], [desktop, 'enable-animations'], [a11y, 'reduced-motion']];
    const saved = keys.map(([store, key]) => [store, key, store.get_user_value(key)]);
    const overflow = await runtime.featureReady('panel-overflow');
    const daemon = Main.notificationDaemon._gtkNotificationDaemon;
    const stock = daemon.RemoveNotificationAsync;
    const until = async (name, condition, timeout = 4000) => {
        const result = await poll(condition, timeout, 20);
        check(`agents: ${name}`, !!result);
        if (!result)
            throw new Error(`agents: ${name}`);
    };
    // The pill and the button's highlight are one shape, with the emblem in its middle.
    const chipAligned = async name => {
        const measure = () => {
            const panel = feature._panel;
            const inset = Main.panel.get_theme_node().get_length('-andromeda-highlight-inset');
            const height = topBarHighlightHeight(Main.panel.get_theme_node(), theme.scale_factor);
            const [panelX] = panel.get_transformed_position();
            const [pillX] = feature._pill.get_transformed_position();
            const emblem = feature._chipIcons.claude.get_parent();
            const [emblemX] = emblem.get_transformed_position();
            return {
                left: pillX - panelX - inset, right: panelX + panel.width - inset - pillX - feature._pill.width,
                height: feature._pill.height - height,
                emblem: emblemX + emblem.width / 2 - pillX - feature._pill.width / 2,
            };
        };
        const aligned = await poll(() => !feature._chipLabel.visible && !feature._pill.get_transition('width') &&
            !overflow._arrivalItems.get(feature._panel.container)?.arrival &&
            Object.values(measure()).every(value => Math.abs(value) < 1), 3000, 20);
        check(`agents: ${name} fills its highlight, emblem centered ${JSON.stringify(measure())}`, !!aligned);
    };
    const chipColors = (name, fill, ink) => {
        const hex = ({red, green, blue}) => [red, green, blue].map(part => part.toString(16).padStart(2, '0')).join('');
        const colors = [feature._pill.get_theme_node().get_background_color(),
            feature._chipLabel.get_theme_node().get_foreground_color(),
            feature._chipRing.get_theme_node().get_foreground_color()].map(hex);
        check(`agents: ${name} chip has its service's color`, colors.join() === [fill, ink, ink].join(), colors.join());
    };
    const pid = new Gio.Credentials().get_unix_pid();
    const start = processStart(new TextDecoder().decode(GLib.file_get_contents('/proc/self/stat')[1]));
    const report = (session, event, fields) => call('org.gnome.Shell', AGENTS_PATH, AGENTS_INTERFACE, 'Report',
        new GLib.Variant('(s)', [JSON.stringify({v: 1, agent: 'claude', event, session, cwd: '/tmp/project',
            title: null, background: false, pid, start, ancestors: [], at: 0, ...fields})]));
    const focusTab = tab => call('org.gtk.Notifications', '/org/gtk/Notifications', 'org.gtk.Notifications',
        'RemoveNotification', new GLib.Variant('(ss)', ['org.gnome.Ptyxis', tab]));
    const findWindow = title => global.get_window_actors().find(actor => actor.meta_window.get_title() === title)?.meta_window;
    const title = '✳ Agents terminal fixture';
    const theme = St.ThemeContext.get_for_stage(global.stage);
    const working = () => feature._chipState === 'working' && feature._panel.mapped;
    const pointer = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keyboard = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const press = key => {
        keyboard.notify_keyval(GLib.get_monotonic_time(), key, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(GLib.get_monotonic_time(), key, Clutter.KeyState.RELEASED);
    };
    const movePointer = async actor => {
        const box = actor.get_transformed_extents();
        const [x, y] = [Math.round(box.get_x() + box.get_width() / 2), Math.round(box.get_y() + box.get_height() / 2)];
        await until(`pointer at ${x},${y}`, () => {
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
            const [px, py] = global.get_pointer();
            return Math.abs(px - x) <= 1 && Math.abs(py - y) <= 1;
        });
        await paintFrame();
    };
    const click = async (actor, button = Clutter.BUTTON_PRIMARY) => {
        await movePointer(actor);
        for (const state of [Clutter.ButtonState.PRESSED, Clutter.ButtonState.RELEASED]) {
            pointer.notify_button(GLib.get_monotonic_time(), button, state);
            await paintFrame();
        }
    };
    let feature, client, fixture, windowLookup, menu;
    let activation;
    try {
        check('agents: requested text scale is active',
            desktop.get_double('text-scaling-factor') === Number(GLib.getenv('PROBE_TEXT_SCALE') || 1));
        settings.set_boolean('agents-sound', false);
        settings.set_boolean('agents-chip', true);
        settings.set_boolean('frosted-glass-enabled', false);
        settings.set_boolean('dynamic-color-enabled', true);
        settings.set_boolean('addon-agents', true);
        feature = await runtime.featureReady('agents');
        check('Agents wraps the stock GTK method', daemon.RemoveNotificationAsync !== stock);
        menu = feature._panel.menu;
        await report('terminal', 'SessionStart');
        check('agents: idle session is stored with the chip hidden',
            feature._sessions.items[0]?.state === 'idle' && !feature._panel.visible);

        client = spawnTaskbarWindow(ext, 'org.probe.AgentsTerminal', `--title=${title}`);
        // Mutter stacks a window when it is shown; activating it before that logs a CRITICAL.
        await until('fixture window is shown', () => findWindow(title)?.get_compositor_private()?.mapped);
        const window = findWindow(title);
        const fakeApp = {
            get_id: () => 'org.gnome.Ptyxis.desktop',
            activate_action: async (action, params) => { activation = [action, params.deep_unpack()[0].unpack()]; },
        };
        windowLookup = feature._windowApp;
        feature._windowApp = function (candidate) {
            return candidate === window ? fakeApp : windowLookup.call(this, candidate);
        };
        Main.activateWindow(window);
        await until('fixture terminal has focus', () => global.display.focus_window === window);
        await focusTab('agents-tab-a');
        await until('GTK notification updates the terminal tab', () => feature._focusedTab === 'agents-tab-a');
        await report('terminal', 'UserPromptSubmit', {ancestors: [window.get_pid()]});
        await until('working chip and ring', () => working() && feature._chipRing.visible && feature._pill.has_allocation());
        await chipAligned('icon-only working chip');
        chipColors('working Claude', 'f5c26b', '2a1b00');
        if (shots) {
            await until('working chip has landed', () => !overflow._arrivalItems.get(feature._panel.container)?.arrival);
            await paintFrame();
            await shot('agents-working', feature._panel, 12);
        }

        await focusTab('agents-tab-b');
        await report('terminal', 'PermissionRequest');
        await until('waiting chip with a message', () => feature._chipState === 'waiting' &&
            feature._chipLabel.text === 'Claude needs you');
        chipColors('waiting Claude', 'f5c26b', '2a1b00');
        check('agents: a waiting chip has its speech bubble', feature._chipBubble.visible);
        if (shots) {
            await until('waiting chip has its full width', () => !feature._pill.get_transition('width') &&
                feature._pill.has_allocation());
            await paintFrame();
            await shot('agents-waiting', feature._panel, 12);
        }
        await until('the bubble stays after the words, at full size', () => feature._chipBubble.mapped &&
            !feature._chipLabel.visible && !feature._pill.get_transition('width') && feature._pill.has_allocation() &&
            feature._pill.allocation.get_width() >= feature._chipContent.get_preferred_width(-1)[1] - 1, 8000);
        if (shots) {
            await paintFrame();
            await shot('agents-waiting-icon', feature._panel, 12);
        }
        menu.open();
        const rowFor = (session, agent = 'claude') => [...feature._rows].find(([item]) => item.key === `${agent}:${session}`)?.[1];
        await until('popup opens with the session and its Show action', () => menu.actor.mapped &&
            rowFor('terminal')?.show.mapped);
        check('agents: tab title and desk are displayed', rowFor('terminal').title.text === 'Agents terminal fixture' &&
            rowFor('terminal').status.text === 'Needs you' && rowFor('terminal').place.text.startsWith('Claude Code, '));
        if (shots) {
            await until('waiting popup reveal settles', () => !getShadeReveal(menu)?.running);
            await paintFrame();
            await shot('agents-waiting-popup', menu.actor, 60);
        }
        rowFor('terminal').actor.emit('clicked', 1);
        await until('Show activates the bound tab', () => activation?.join(' ') === 'focus-tab-by-uuid agents-tab-a');
        await until('fixture gets focus again', () => global.display.focus_window === window);
        await focusTab('agents-tab-a');
        await until('the fixture session is on screen', () => feature._onScreen(feature._sessions.items[0]));
        await paintFrame();
        check('agents: going to the tab leaves the bubble', feature._chipState === 'waiting' && feature._panel.mapped);
        const claudeStatus = status => {
            feature._readClaudeStatus = () => JSON.stringify({pid, sessionId: 'terminal', procStart: `${start}`,
                status, statusUpdatedAt: Date.now()});
            feature._claudeMonitor.emit('changed', Gio.File.new_for_path('/tmp'), null, Gio.FileMonitorEvent.CHANGED);
        };
        claudeStatus('waiting');
        check('agents: an open request keeps waiting', feature._sessions.items[0].state === 'waiting');
        claudeStatus('busy');
        await until('an approved request goes back to working', working);
        await report('terminal', 'PermissionRequest');
        await until('a request in the focused tab shows its bubble', () => feature._chipState === 'waiting' &&
            feature._chipBubble.mapped);
        claudeStatus('idle');
        await until('a canceled request takes the chip away', () => !feature._panel.visible);
        delete feature._readClaudeStatus;

        await focusTab('agents-tab-b');
        const childFields = {agent: 'agy', parent: pid, cwd: '/tmp/child-project'};
        await report('child', 'UserPromptSubmit', childFields);
        await until('a Claude child counts as working', working);
        menu.open();
        await until('Claude has one closed group with its Show target', () => rowFor('terminal')?.arrow.mapped);
        const group = rowFor('terminal');
        const child = feature._sessions.items.find(session => session.key === 'agy:child');
        const childRow = group.runRows.get(child);
        check('agents: the child uses its folder and the group keeps Claude’s window and desk',
            feature._rows.size === 1 && group.actionable && !group.runClip.visible && !childRow.ring.mapped &&
            group.status.text === 'Working with Antigravity' && group.place.text.startsWith('Claude Code, ') &&
            childRow.folder.text === 'child-project' && !feature._locations.has(child) && feature._target(child).window === window);
        const codexFields = {agent: 'codex', parent: pid, cwd: '/tmp/codex-project'};
        await report('child-codex', 'UserPromptSubmit', codexFields);
        await until('two runs share one card and chip count', () => group.status.text === 'Working with 2 agents' &&
            group.runRows.size === 2 && feature._panel.accessible_name === 'Agents: 1 working');
        const codex = feature._sessions.items.find(session => session.key === 'codex:child-codex');
        const codexRow = group.runRows.get(codex);
        check('agents: runs are listed oldest first', group.runs.get_child_at_index(0) === childRow.actor &&
            group.runs.get_child_at_index(1) === codexRow.actor);
        const unknownFields = {agent: 'codex', parent: pid + 1, cwd: '/tmp/no-known-claude'};
        await report('unknown-parent', 'UserPromptSubmit', unknownFields);
        await until('an unknown parent still gets a separate card', () =>
            rowFor('unknown-parent', 'codex')?.title.text === 'no-known-claude' && feature._rows.size === 2);
        group.actor.grab_key_focus();
        press(Clutter.KEY_Delete);
        await paintFrame();
        check('agents: a group has no dismiss action', rowFor('terminal') === group && !group.dismiss.visible && !group.committed);
        press(Clutter.KEY_Tab);
        await until('Tab goes to the arrow', () => global.stage.key_focus === group.arrow);
        keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Shift_L, Clutter.KeyState.PRESSED);
        press(Clutter.KEY_Tab);
        keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Shift_L, Clutter.KeyState.RELEASED);
        await until('Shift+Tab goes back to the card', () => global.stage.key_focus === group.actor);

        activation = null;
        const scroll = feature._scroll;
        const adjustment = scroll.vadjustment;
        const hasGutter = () => feature._list.has_style_class_name('andromeda-agents-scrolls');
        const noScrollbar = () => !scroll.vscrollbar_visible && adjustment.upper === adjustment.page_size && !hasGutter();
        const expanded = () => group.runClip.mapped && group.runClip.has_allocation() && !group.runClip.natural_height_set &&
            group.arrowIcon.rotation_angle_z === 180;
        const collapsed = () => !group.runClip.visible && !group.runClip.natural_height_set && group.arrowIcon.rotation_angle_z === 0;
        const cardWidths = () => feature._list.get_children().map(row => row.allocation.get_width());
        const bar = scroll.get_children().find(actor => actor instanceof St.ScrollBar && actor.adjustment === adjustment);
        for (const scheme of ['light', 'dark']) {
            desktop.set_string('color-scheme', `prefer-${scheme}`);
            await until(`group ${scheme} theme applied`, () => isLightShell() === (scheme === 'light'));
            await features.get('dynamic-color')?.whenIdle();
            await until(`closed ${scheme} group allocated`, () => collapsed() && group.arrow.has_allocation() &&
                scroll.has_allocation() && noScrollbar() && !getShadeReveal(menu)?.running);
            const closedHeight = scroll.allocation.get_height();
            const widths = cardWidths();
            check(`agents: ${scheme} arrow is 32 px and closed runs do not spin`,
                Math.abs(group.arrow.width - 32 * theme.scale_factor) <= 1 && !childRow.ring.get_transition('rotation-angle-z'));
            if (shots) {
                await paintFrame();
                await shot(`agents-group-closed-${scheme}`, menu.actor, 60);
            }
            let scrollbarChanges = 0;
            const watcher = {};
            scroll.connectObject('notify::vscrollbar-visible', () => scrollbarChanges++, watcher);
            try {
                await click(group.arrow);
                await until(`click opens ${scheme} group without activating the terminal`, () =>
                    expanded() && scroll.has_allocation() && menu.isOpen && !activation);
                const runsHeight = group.runs.allocation.get_height();
                check(`agents: ${scheme} two cards grow by the runs' height without narrowing or scrolling`,
                    runsHeight > 0 && Math.abs(scroll.allocation.get_height() - closedHeight - runsHeight) <= 1 &&
                    cardWidths().every((width, index) => Math.abs(width - widths[index]) <= 1) && noScrollbar());
                check(`agents: ${scheme} rows keep their scaled height and show their rings`,
                    childRow.actor.height >= 42 * theme.scale_factor - 1 && childRow.ring.mapped &&
                    (!feature._animate() || ext.stateObj.powerSaver.active || !!childRow.ring.get_transition('rotation-angle-z')));
                if (shots) {
                    await paintFrame();
                    await shot(`agents-group-open-${scheme}`, menu.actor, 60);
                }
                group.arrow.grab_key_focus();
                press(Clutter.KEY_space);
                await until(`Space closes ${scheme} group and stops its rings`, () => collapsed() &&
                    !codexRow.ring.get_transition('rotation-angle-z') && scroll.has_allocation() &&
                    Math.abs(scroll.allocation.get_height() - closedHeight) <= 1);
                check(`agents: ${scheme} group opens and closes without showing the scroll bar`, scrollbarChanges === 0);
            } finally {
                scroll.disconnectObject(watcher);
            }
        }
        const menuStyle = menu.box.get_style();
        const contentHeight = menu.box.get_theme_node().adjust_for_height(menu.box.allocation.get_height());
        const shortHeight = Math.floor((contentHeight - scroll.allocation.get_height() / 3) / theme.scale_factor);
        try {
            menu.box.set_style(`max-height: ${shortHeight}px;`);
            await until('a short popup reserves a gutter below the six-card cap', () => scroll.vscrollbar_visible &&
                hasGutter() && bar.has_allocation() && group.actor.has_allocation() &&
                bar.get_transformed_position()[0] >= group.actor.get_transformed_position()[0] + group.actor.width);
        } finally {
            menu.box.set_style(menuStyle);
        }
        await until('restoring the popup height removes the scrollbar and gutter', () => scroll.has_allocation() && noScrollbar());
        const extraCards = Array.from({length: 4}, (_, index) => `group-cap-${index}`);
        for (const session of extraCards)
            await report(session, 'UserPromptSubmit', {agent: 'codex'});
        await until('six closed cards fit without scrolling', () => feature._rows.size === 6 &&
            scroll.has_allocation() && noScrollbar());
        const cap = adjustment.page_size;
        group.arrow.grab_key_focus();
        press(Clutter.KEY_Return);
        await until('Enter opens the last group and scrolls its runs into view', () => expanded() &&
            scroll.vscrollbar_visible && adjustment.upper > cap && Math.abs(adjustment.value + cap - adjustment.upper) <= 1);
        check('agents: the open group keeps the six-card cap and leaves room for the scrollbar',
            Math.abs(adjustment.page_size - cap) <= 1 && hasGutter());
        for (const session of extraCards)
            await report(session, 'SessionEnd', {agent: 'codex'});
        await until('the open group fits with two cards again', () => feature._rows.size === 2 &&
            expanded() && scroll.has_allocation() && noScrollbar());
        await report('unknown-parent', 'SessionEnd', unknownFields);
        await report('terminal', 'Stop', {question: true});
        await until('a question keeps its Show button and takes precedence over the runs', () =>
            group.status.text === 'Asked you a question' && group.show.mapped && group.arrow.mapped && !group.dismiss.visible);
        await report('terminal', 'Interrupt');
        await until('the group works again after the question', () => working() && group.status.text === 'Working with 2 agents');
        await report('child', 'Stop', {...childFields, question: true});
        await paintFrame();
        check('agents: child Stop keeps working without asking or finishing', working() && child.state === 'working');
        await report('child', 'SessionEnd', childFields);
        await until('the first run ends while the same group remains open', () => rowFor('terminal') === group &&
            group.status.text === 'Working with Codex' && group.runRows.size === 1 && group.runRows.get(codex) === codexRow &&
            group.runClip.mapped);
        await report('child-codex', 'SessionEnd', codexFields);
        await until('the last run ends and the arrow returns focus to the card', () => rowFor('terminal') === group &&
            !group.arrow.visible && collapsed() && !group.runRows.size && global.stage.key_focus === group.actor);
        await report('child', 'UserPromptSubmit', childFields);
        await until('a new run restores the remembered open group', () => rowFor('terminal') === group &&
            group.arrow.mapped && expanded());
        group.arrow.emit('clicked', 1);
        menu.close({animate: false});
        await until('closing during the collapse releases the fixed height', collapsed);
        menu.open();
        await until('the popup reopens with the same closed group', () => rowFor('terminal') === group &&
            group.arrow.mapped && collapsed());
        group.actor.emit('clicked', 1);
        await until('the rest of the card opens the parent tab', () => activation?.join(' ') === 'focus-tab-by-uuid agents-tab-a');
        await report('child', 'SessionEnd', childFields);
        await until('the child ends without a check', () =>
            !feature._sessions.items.some(session => session.key === child.key) && !feature._panel.visible);
        await focusTab('agents-tab-a');

        const interrupted = Gio.Subprocess.new(['sleep', '30'], Gio.SubprocessFlags.NONE);
        try {
            const childPid = Number(interrupted.get_identifier());
            const childStart = processStart(new TextDecoder().decode(GLib.file_get_contents(`/proc/${childPid}/stat`)[1]));
            const fields = {...childFields, pid: childPid, start: childStart};
            const present = () => feature._sessions.items.some(session => session.key === 'agy:interrupted');
            await report('interrupted', 'UserPromptSubmit', fields);
            await until('the interrupt fixture is working', () => present() && working());
            await report('interrupted', 'Interrupt', fields);
            interrupted.force_exit();
            await paintFrame();
            check('agents: Interrupt leaves the run working during the grace period', present() && working());
            await until('a dead run leaves after Interrupt', () => !present() && !feature._panel.visible);
        } finally {
            interrupted.force_exit();
        }

        const worktree = GLib.dir_make_tmp('andromeda-agents-worktree-XXXXXX');
        try {
            GLib.file_set_contents(`${worktree}/.git`, 'gitdir: /tmp/agents-worktree-fixture\n');
            await report('terminal', 'Stop', {worktrees: [worktree]});
            await paintFrame();
            check('agents: open worktrees leave the chip hidden', !feature._panel.visible);
            menu.open();
            await until('the card shows the open worktree', () => rowFor('terminal')?.status.text === '1 worktree still open');
            menu.close({animate: false});
            await until('closing the worktree card leaves no chip', () => !menu.isOpen && !menu.actor.mapped && !feature._panel.visible);
        } finally {
            GLib.unlink(`${worktree}/.git`);
            GLib.rmdir(worktree);
        }
        menu.open();
        await until('reopening the popup after worktree removal shows Finished', () => rowFor('terminal')?.status.text === 'Finished');
        menu.close({animate: false});

        await report('late-worktree', 'Stop', {worktrees: [worktree]});
        await until('a late Stop for a removed worktree finishes immediately', () =>
            feature._sessions.items.some(session => session.key === 'claude:late-worktree' &&
                session.state === 'finished' && !session.worktrees.length) && feature._chipState === 'finished');
        await report('late-worktree', 'SessionEnd');

        await report('terminal', 'UserPromptSubmit', {ancestors: [window.get_pid()]});
        await focusTab('agents-tab-b');
        await report('child', 'UserPromptSubmit', childFields);
        await report('terminal', 'Stop');
        await until('Claude Stop keeps the chip working while a run goes on', () => working() &&
            feature._sessions.items.some(session => session.key === 'claude:terminal' &&
                session.state === 'finished' && !session.messageUntil));
        await report('child', 'SessionEnd', childFields);
        await until('finished chip with a message', () => feature._chipState === 'finished' &&
            feature._chipLabel.text === 'Claude finished');
        await until('finished chip keeps its check after the message', () => feature._panel.mapped &&
            feature._chipIcons.check.visible && !feature._chipLabel.visible, 7000);
        await chipAligned('icon-only finished chip');
        check('agents: a finished chip has no bubble', !feature._chipBubble.visible);
        chipColors('finished Claude', 'f5c26b', '2a1b00');
        if (shots) {
            await paintFrame();
            await shot('agents-finished', feature._panel, 12);
        }
        const clickChip = async button => {
            await until('chip has landed', () => feature._panel.mapped && feature._pill.has_allocation() &&
                !overflow._arrivalItems.get(feature._panel.container)?.arrival && !feature._pill.get_transition('width'));
            await paintFrame();
            await click(feature._pill, button);
        };
        await clickChip(Clutter.BUTTON_SECONDARY);
        await until('a right click on the check opens the list', () => menu.isOpen && rowFor('terminal'));
        menu.close({animate: false});
        await until('the check is gone after the list', () => !feature._panel.visible);
        await report('terminal', 'UserPromptSubmit', {ancestors: [window.get_pid()]});
        menu.open();
        await report('terminal', 'Stop');
        await until('a finish under an open list', () => menu.isOpen && feature._chipState === 'finished');
        menu.close({animate: false});
        await until('the finish is gone with the list', () => !feature._panel.visible);
        await report('terminal', 'UserPromptSubmit', {ancestors: [window.get_pid()]});
        await until('working again in the focused tab', working);
        await report('terminal', 'Stop');
        await until('a finish in the focused tab shows its check', () => feature._chipState === 'finished' &&
            feature._panel.mapped && feature._onScreen(feature._sessions.items[0]));
        await focusTab('agents-tab-a');
        await focusTab('agents-tab-b');
        check('agents: going to the tab leaves the check', !feature._sessions.items[0].seen);
        await clickChip(Clutter.BUTTON_PRIMARY);
        await until('a click on the check takes the chip away', () => !feature._panel.visible && !menu.isOpen);
        await report('other', 'UserPromptSubmit', {agent: 'codex'});
        for (let i = 0; i < 7; i++)
            await report(`idle-${i}`, 'SessionStart');
        for (const [scheme, glass] of [['prefer-light', false], ['prefer-dark', false], ['prefer-dark', true]]) {
            desktop.set_string('color-scheme', scheme);
            settings.set_boolean('frosted-glass-enabled', glass);
            await until(`${scheme} applied`, () => isLightShell() === (scheme === 'prefer-light'));
            await features.get('dynamic-color')?.whenIdle();
            if (glass)
                await until('glass renderer starts', () => features.get('frosted-glass')?._renderer);
            menu.open();
            await until(`${scheme} popup allocates six of its rows`, () => menu.box.has_allocation() &&
                feature._rows.size >= 9 && feature._scroll.has_allocation() &&
                feature._scroll.vadjustment.upper > feature._scroll.vadjustment.page_size);
            // St gives the list the visible height; the full length is the adjustment's range.
            const rows = feature._list.get_children();
            const sixth = rows[5].allocation.y2;
            check(`agents: ${scheme} popup shows six rows and scrolls to the rest`,
                Math.abs(feature._scroll.vadjustment.page_size - sixth) <= 1 && rows[6].allocation.y1 >= sixth,
                `page ${feature._scroll.vadjustment.page_size}, upper ${feature._scroll.vadjustment.upper}, sixth row ends ${sixth}`);
            if (!glass) {
                const fill = actor => actor.get_theme_node().get_background_color().to_string();
                const quick = fill(Main.panel.statusArea.quickSettings.menu.box);
                check(`agents: ${scheme} popup has Quick Settings' theme color`, features.has('dynamic-color') &&
                    fill(menu.box) === quick && !/^#(30|c6)\1\1/.test(quick), `${fill(menu.box)}, Quick Settings ${quick}`);
            }
            const edges = [...feature._rows.values()].map(({actor, title, timeLabel}) => {
                const [left] = actor.get_transformed_position();
                const [titleX] = title.get_transformed_position();
                const [timeX] = timeLabel.get_transformed_position();
                return [titleX - left, left + actor.width - timeX - timeLabel.width].map(Math.round).join();
            });
            check(`agents: ${scheme} titles and times line up in every row`, new Set(edges).size === 1, [...new Set(edges)].join(' | '));
            const bar = feature._scroll.get_children().find(child => child instanceof St.ScrollBar &&
                child.adjustment === feature._scroll.vadjustment);
            const barX = bar.get_transformed_position()[0];
            const rowEnd = rows[0].get_transformed_position()[0] + rows[0].width;
            check(`agents: ${scheme} scroll bar stays clear of the rows`, bar.mapped && barX >= rowEnd, `bar ${barX}, rows end ${rowEnd}`);
            const [, rowHeight] = rowFor('terminal').actor.get_preferred_height(-1);
            const submenuWidth = menu.box.allocation.get_width();
            check('agents: popup contents fit at the selected scale and text size',
                Math.abs(submenuWidth - 388 * theme.scale_factor) <= 1 &&
                rowFor('terminal').actor.allocation.get_height() >= rowHeight - 1);
            if (glass)
                await until('glass surface registered on the popup', () => glassFor(menu._boxPointer) &&
                    menu.box.has_style_class_name('andromeda-glass'));
            if (shots) {
                await until(`${scheme} popup reveal settles`, () => !getShadeReveal(menu)?.running);
                await paintFrame();
                await shot(`agents-${glass ? 'glass' : scheme}`, menu.actor, 60);
            }
            menu.close({animate: false});
        }
        menu.open();
        // The fixture sessions share this process, so only the chosen one gets a status of its own.
        await report('background', 'Stop', {background: true});
        await until('background session keeps its state without a status', () =>
            rowFor('background')?.status.text === 'Working in the background');
        feature._readClaudeStatus = () => JSON.stringify({pid, sessionId: 'background', procStart: `${start}`,
            status: 'shell', statusUpdatedAt: 1});
        feature._prune();
        feature._sync();
        check('agents: a running shell keeps the background state', rowFor('background').status.text === 'Working in the background');
        feature._readClaudeStatus = () => JSON.stringify({pid, sessionId: 'background', procStart: `${start}`,
            status: 'idle', statusUpdatedAt: 1});
        feature._prune();
        feature._sync();
        check('agents: an idle status ends a stuck background state', rowFor('background').status.text === 'Finished');
        delete feature._readClaudeStatus;
        check('agents: a finish is announced while another session works', feature._chipState === 'finished' &&
            feature._chipLabel.visible);
        await until('the ring comes back after the words', () => feature._chipState === 'working', 7000);

        const card = rowFor('background');
        feature._scroll.vadjustment.value = 0;
        await until('first cards are in view', () => card.actor.has_allocation() && !getShadeReveal(menu)?.running);
        const heightBefore = card.actor.height;
        check('agents: dismiss button is hidden at rest', !card.dismiss.visible);
        const center = actor => {
            const box = actor.get_transformed_extents();
            return [Math.round(box.get_x() + box.get_width() / 2), Math.round(box.get_y() + box.get_height() / 2)];
        };
        await movePointer(card.actor);
        await until('hovering a card shows its dismiss button', () => card.dismiss.mapped && card.dismiss.has_allocation());
        await paintFrame();
        const rowBox = card.actor.get_transformed_extents();
        const dismissBox = card.dismiss.get_transformed_extents();
        const inset = 4 * theme.scale_factor;
        check('agents: dismiss button sits in the corner and leaves the card its size',
            Math.abs(dismissBox.get_y() - rowBox.get_y() - inset) <= 1 && card.actor.height === heightBefore &&
            Math.abs(rowBox.get_x() + rowBox.get_width() - dismissBox.get_x() - dismissBox.get_width() - inset) <= 1,
            JSON.stringify([center(card.actor), center(card.dismiss), heightBefore, card.actor.height]));
        if (shots)
            await shot('agents-dismiss', menu.actor, 60);
        const untouched = activation;
        desktop.set_boolean('enable-animations', true);
        a11y.set_string('reduced-motion', 'no-preference');
        await until('animations are on for the dismiss motion', () => St.Settings.get().enable_animations &&
            St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE);
        await movePointer(card.dismiss);
        await until('pointer is on the dismiss button', () => card.dismiss.hover);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await paintFrame();
        const leaving = card.actor;
        const slotBefore = leaving.height;
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        {
            // Rev 11: the tray's fly-out toward the end edge, then the slot closes.
            const rtl = leaving.get_text_direction() === Clutter.TextDirection.RTL;
            const present = () => rowFor('background')?.actor === leaving;
            await until('the dismissed card flies out toward the end edge', () => present() &&
                (rtl ? leaving.translation_x < 0 : leaving.translation_x > 0) && leaving.opacity < 255);
            await until('the dismissed card closes its slot before it leaves', () => present() &&
                leaving.opacity === 0 && leaving.height < slotBefore);
        }
        await until('a click dismisses only that card', () => !rowFor('background') && !!rowFor('terminal'));
        check('agents: dismissing keeps the popup open and activates nothing', menu.isOpen && activation === untouched &&
            feature._sessions.items.some(session => session.key === 'claude:background'));
        await report('background', 'UserPromptSubmit');
        await until('a new prompt brings the card back', () => !!rowFor('background'));
        feature._scroll.vadjustment.value = 0;
        await until('the working card is laid out', () => rowFor('background').actor.has_allocation());
        await movePointer(rowFor('background').actor);
        await until('pointer is on the working card', () => rowFor('background').actor.hover);
        check('agents: a working card has no dismiss button on hover', !rowFor('background').dismiss.visible);
        rowFor('background').actor.grab_key_focus();
        check('agents: a working card has no dismiss button on focus', !rowFor('background').dismiss.visible);
        press(Clutter.KEY_Delete);
        await paintFrame();
        check('agents: Delete leaves a working card alone', !!rowFor('background') &&
            global.stage.key_focus === rowFor('background').actor);
        await report('background', 'Stop');
        await until('the dismiss button appears when the work finishes', () => rowFor('background').dismiss.mapped);
        press(Clutter.KEY_Tab);
        await until('the finished card gives its dismiss button the focus', () =>
            global.stage.key_focus === rowFor('background').dismiss);
        await report('background', 'UserPromptSubmit');
        await until('new work hides the dismiss button and focuses its card', () => !rowFor('background').dismiss.visible &&
            global.stage.key_focus === rowFor('background').actor);
        await report('background', 'SessionEnd');
        rowFor('terminal').actor.grab_key_focus();
        await until('keyboard focus shows the dismiss button', () => rowFor('terminal').dismiss.mapped);
        // St doesn't focus a button inside a focusable card by itself.
        press(Clutter.KEY_Tab);
        await until('Tab goes from the card to its dismiss button', () => global.stage.key_focus === rowFor('terminal').dismiss);
        feature._sync();
        check('agents: an update leaves the focus on the dismiss button',
            global.stage.key_focus === rowFor('terminal').dismiss);
        press(Clutter.KEY_Tab);
        const cards = feature._focusableRows();
        const nextCard = cards[cards.indexOf(rowFor('terminal').actor) + 1];
        await until('Tab goes on from the dismiss button to the next card', () => global.stage.key_focus === nextCard);
        rowFor('terminal').actor.grab_key_focus();
        press(Clutter.KEY_Delete);
        await until('Delete dismisses the card and focuses the next one', () => !rowFor('terminal') &&
            global.stage.key_focus === nextCard);
        // Rev 11: closing the popup during the motion still takes the card away, with the popup closed.
        await report('late', 'Stop');
        await until('a finished card to dismiss', () => rowFor('late')?.actor.mapped);
        const late = rowFor('late');
        late.dismiss.emit('clicked', 0);
        await paintFrame();
        menu.close({animate: false});
        await until('closing the popup during the motion still dismisses the card', () => !rowFor('late') &&
            late.committed && feature._sessions.items.find(session => session.key === 'claude:late')?.dismissed === true);
        await report('late', 'SessionEnd');
        menu.open();
        await until('the popup reopens after the motion', () => menu.isOpen && feature._list.mapped);
        await report('cleared', 'Stop');
        await until('Clear finished is available', () => feature._clear.mapped);
        feature._clear.emit('clicked', 1);
        check('agents: Clear finished removes finished rows', !rowFor('cleared') &&
            feature._sessions.items.every(session => session.state !== 'finished'));
        menu.close({animate: false});
        await until('working takes over after clearing', working);
        chipColors('working Codex', 'ffffff', '1f1f1f');
        // The bar picks its ink from the wallpaper and windows, so both inks are set by hand here.
        const lightBar = Main.panel.has_style_class_name('chromeos-status-bar-light');
        const setLightBar = light => Main.panel[light ? 'add_style_class_name' : 'remove_style_class_name']('chromeos-status-bar-light');
        for (const light of [true, false]) {
            setLightBar(light);
            check(`agents: white chip ${light ? 'has an edge on a light bar' : 'has no edge on a dark bar'}`,
                !!feature._pill.get_theme_node().get_box_shadow() === light);
            if (shots) {
                await paintFrame();
                await shot(`agents-codex-${light ? 'light' : 'dark'}`, feature._panel, 12);
            }
        }
        await report('agy-question', 'Stop', {agent: 'agy', question: true});
        await until('Antigravity question uses its name and tint', () => feature._chipLabel.text === 'Antigravity needs you' &&
            feature._pill.has_style_class_name('andromeda-agents-tint-agy') && feature._chipIcons.agy.visible);
        for (const light of [true, false]) {
            setLightBar(light);
            chipColors(`Antigravity on a ${light ? 'light' : 'dark'} bar`, '8ab4f8', '06214d');
        }
        setLightBar(lightBar);
        await report('agy-question', 'SessionEnd', {agent: 'agy'});
        await until('working takes over after the Antigravity session ends', working);

        settings.set_string('bar-size', 'compact');
        await until('chip fits the compact top bar', () => Main.panel.has_style_class_name('andromeda-compact') &&
            feature._pill.has_allocation() && feature._pill.height <= feature._panel.height);
        await chipAligned('compact working chip');
        fixture = new PanelMenu.Button(0.5, 'Agents overflow fixture');
        fixture.add_child(new St.Label({text: 'Agents overflow fixture', width: Main.panel.width * 3}));
        // Items overflow from the clock side, so a filler before the chip would only hide itself.
        Main.panel.addToStatusArea('andromeda-agents-overflow-fixture', fixture,
            Main.panel._rightBox.get_children().indexOf(feature._panel.container) + 1, 'right');
        await until('working chip moves into overflow', () => overflow._hidden.includes(feature._panel.container));
        overflow._dots.menu.open({animate: false});
        overflow._key(feature._panel.container, {get_key_symbol: () => Clutter.KEY_Return});
        await until('overflow opens the Agents popup with keyboard focus', () => menu.isOpen &&
            menu.actor.contains(global.stage.key_focus));
        menu.close({animate: false});
        fixture.destroy();
        fixture = null;
        await until('chip returns to the top bar', () => !overflow._hidden.includes(feature._panel.container));

        Main.activateWindow(window);
        await until('fixture focused before closing test', () => global.display.focus_window === window);
        await report('ended', 'UserPromptSubmit', {ancestors: [window.get_pid()]});
        menu.open();
        await until('session about to end has a live action', () => rowFor('ended')?.actionable);
        const ended = feature._sessions.items.find(session => session.key === 'claude:ended');
        const previousAction = activation;
        await report('ended', 'SessionEnd');
        feature._show(ended);
        check('agents: an ended session cannot activate its old target', menu.isOpen && activation === previousAction);
        menu.close({animate: false});
        Main.activateWindow(window);
        await until('fixture refocused before closing', () => global.display.focus_window === window);
        await report('close', 'UserPromptSubmit', {ancestors: [window.get_pid()]});
        menu.open();
        await until('live window is actionable', () => rowFor('close')?.actionable);
        window.delete(global.get_current_time());
        await until('window closes without dropping its live session', () => !findWindow(title) &&
            rowFor('close') && !rowFor('close').actionable);
        await report('close', 'SessionEnd');
        await until('ended session disappears while open', () => !rowFor('close'));
        menu.close({animate: false});

        settings.set_boolean('agents-chip', false);
        await until('chip preference destroys the UI and stops its timers', () => !feature._panel &&
            !feature._pruneId && !feature._messageId);
        await report('off', 'PermissionRequest', {agent: 'codex'});
        check('agents: reports still arrive with the chip preference off',
            feature._sessions.items.some(session => session.key === 'codex:off'));
        settings.set_boolean('addon-agents', false);
        await until('turning Agents off restores the stock GTK method', () => !features.has('agents') &&
            daemon.RemoveNotificationAsync === stock);
        let unexported = false;
        try {
            await report('off', 'SessionStart');
        } catch (error) {
            unexported = error.matches(Gio.DBusError, Gio.DBusError.UNKNOWN_METHOD);
        }
        check('agents: Report is unexported', unexported);
        settings.set_boolean('agents-chip', true);
        settings.set_boolean('addon-agents', true);
        const restarted = await runtime.featureReady('agents');
        check('agents: re-enabling starts empty', restarted !== feature && !restarted._sessions.items.length);
        await report('new', 'UserPromptSubmit');
        await until('Agents accepts reports again', () => restarted._chipState === 'working');
    } finally {
        features.get('agents')?._panel?.menu.close({animate: false});
        if (features.get('agents') === feature && windowLookup)
            feature._windowApp = windowLookup;
        overflow._dots.menu.close({animate: false});
        fixture?.destroy();
        client?.force_exit();
        // Drop any synthetic sessions before restoring a user's saved choice.
        settings.set_boolean('addon-agents', false);
        for (const [store, key, value] of saved) {
            if (value)
                store.set_value(key, value);
            else
                store.reset(key);
        }
        await features.get('dynamic-color')?.whenIdle();
    }
}

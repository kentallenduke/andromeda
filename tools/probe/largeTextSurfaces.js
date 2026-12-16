import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import NM from 'gi://NM';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {AuthPrompt, AuthPromptStatus} from 'resource:///org/gnome/shell/gdm/authPrompt.js';
import * as Dialog from 'resource:///org/gnome/shell/ui/dialog.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {ModalDialog, State as ModalState} from 'resource:///org/gnome/shell/ui/modalDialog.js';
import {UnlockDialog} from 'resource:///org/gnome/shell/ui/unlockDialog.js';

import {LabelMarquee} from '../../lib/labelMarquee.js';

function* descendants(actor) {
    yield actor;
    for (const child of actor.get_children())
        yield* descendants(child);
}

function bounds(actor) {
    const rect = actor.get_transformed_extents();
    const x = rect.get_x(), y = rect.get_y();
    return [x, y, x + rect.get_width(), y + rect.get_height()];
}

function transformedBox(actor, x, y, width, height) {
    const corners = [[x, y], [x + width, y], [x, y + height], [x + width, y + height]]
        .map(([x, y]) => actor.apply_transform_to_point(new Graphene.Point3D({x, y, z: 0})));
    const xs = corners.map(point => point.x);
    const ys = corners.map(point => point.y);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function intersect([x1, y1, x2, y2], [left, top, right, bottom]) {
    return [Math.max(x1, left), Math.max(y1, top), Math.min(x2, right), Math.min(y2, bottom)];
}

function hasArea([left, top, right, bottom]) {
    return right > left && bottom > top;
}

function extendsPast([x1, y1, x2, y2], [left, top, right, bottom], verticalOnly = false) {
    return y1 < top - 1 || y2 > bottom + 1 || (!verticalOnly && (x1 < left - 1 || x2 > right + 1));
}

function* clips(actor) {
    if (actor.clip_to_allocation)
        yield bounds(actor);
    if (actor.has_clip)
        yield transformedBox(actor, ...actor.get_clip());
    if (actor instanceof St.ScrollView) {
        const [width, height] = actor.allocation.get_size();
        const content = actor.get_theme_node().get_content_box(new Clutter.ActorBox({
            x1: 0, y1: 0, x2: width, y2: height,
        }));
        yield transformedBox(actor, content.x1, content.y1, content.get_width(), content.get_height());
    }
}

function inspectLabels(root) {
    const surface = bounds(root);
    const labels = [...descendants(root)].filter(actor => actor instanceof St.Label &&
        actor.mapped && actor.get_paint_opacity() > 0 && actor.text);
    const failures = [];
    let marquees = 0, fadedMarquees = 0;
    for (const label of labels) {
        const text = label.clutter_text;
        if (!text.has_allocation()) {
            failures.push({text: label.text, reason: 'text has no allocation'});
            continue;
        }
        const scale = text.get_resource_scale();
        const [ink, logical] = text.get_layout().get_pixel_extents();
        const width = logical.width / scale;
        const parent = label.get_parent();
        let fade = false;
        if (parent instanceof LabelMarquee) {
            // The label gets the full line width. The marquee clips and fades it at the slot edge.
            fade = parent._fade.enabled;
            const marquee = bounds(parent);
            const allocatedWidth = parent.allocation.get_width();
            marquees++;
            fadedMarquees += Number(fade);
            if (extendsPast(marquee, surface) || (!fade && width > allocatedWidth + 1))
                failures.push({text: label.text, marquee, fade, logicalWidth: width, allocatedWidth});
        }
        const [offsetX, offsetY] = text.get_layout_offsets();
        const box = transformedBox(text, (offsetX + ink.x) / scale, (offsetY + ink.y) / scale,
            ink.width / scale, ink.height / scale);
        const allocation = bounds(text);
        let visibleInk = box;
        let clip = [-Infinity, -Infinity, Infinity, Infinity];
        let insideSurface = true;
        for (let actor = text; actor; actor = actor.get_parent()) {
            insideSurface &&= actor !== root;
            for (const limit of clips(actor)) {
                clip = intersect(clip, limit);
                // Scroll views and translating strips keep offscreen rows mapped.
                // A clip on the surface itself must still expose ink overflow.
                if (insideSurface)
                    visibleInk = intersect(visibleInk, limit);
            }
        }
        const outside = hasArea(visibleInk) && extendsPast(visibleInk, surface, fade);
        // On each edge, count ink that spills out of the text allocation and
        // is removed by a clip. Clipping an allocated row during scroll is expected.
        const [left, top, right, bottom] = allocation;
        const clipped = hasArea(box) && hasArea(intersect(allocation, clip)) && extendsPast(box, [
            Math.min(left, clip[0]), Math.min(top, clip[1]),
            Math.max(right, clip[2]), Math.max(bottom, clip[3]),
        ], fade);
        const [allocatedWidth, allocatedHeight] = text.allocation.get_size();
        const ellipsize = text.ellipsize !== Pango.EllipsizeMode.NONE;
        if (outside || clipped || (!fade && !ellipsize && width > allocatedWidth + 1))
            failures.push({text: label.text, outside, clipped, ink: box, visibleInk,
                logicalWidth: width, allocation, size: [allocatedWidth, allocatedHeight], ellipsize});
    }
    return {labels: labels.length, marquees, fadedMarquees, failures, surface};
}

function spawnClient(argv) {
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
    if (display)
        launcher.setenv('WAYLAND_DISPLAY', display, true);
    launcher.setenv('GDK_BACKEND', 'wayland', true);
    launcher.unsetenv('DISPLAY');
    return launcher.spawnv(argv);
}

function stopClient(child) {
    child.force_exit();
    return new Promise((resolve, reject) => child.wait_async(null, (process, result) => {
        try {
            resolve(process.wait_finish(result));
        } catch (error) {
            reject(error);
        }
    }));
}

export async function largeTextSurfaces(ext, check, api) {
    const {log, poll, wait, paintFrame, probeDesktop, probeScale, featureReady, deskCountFixture, media} = api;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const factor = iface.get_double('text-scaling-factor');
    if (factor === 1 || Main.sessionMode.currentMode !== 'user') {
        log(`largeTextSurfaces: SKIP ${factor === 1 ? 'text-scaling-factor=1' : 'requires user session'}`);
        return;
    }
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('largeTextSurfaces requires the isolated probe settings backend');

    const settings = ext.stateObj._settings;
    const feature = name => ext.stateObj._features.get(name);
    const prefix = 'largeTextSurfaces';
    const skip = (name, reason) => log(`${prefix}: ${name} SKIP ${reason}`);
    const desktopAtRest = () => !Main.overview.visible && !Main.overview.animationInProgress &&
        Main.modalCount === 0 && Main.actionMode === Shell.ActionMode.NORMAL && !global.stage.get_grab_actor();
    const grabState = before => ({before, after: Main.modalCount, actionMode: Main.actionMode,
        grab: global.stage.get_grab_actor()?.toString(), overview: Main.overview.visible,
        overviewAnimating: Main.overview.animationInProgress});
    const runSurface = async (name, run) => {
        if (!await poll(desktopAtRest, 3000, 20)) {
            check(`${prefix}: ${name} starts from the desktop`, false, grabState(0));
            return;
        }
        const before = Main.modalCount;
        try {
            await run();
        } catch (error) {
            check(`${prefix}: ${name} completes`, false, `${error}\n${error.stack}`);
        } finally {
            const settled = await poll(desktopAtRest, 3000, 20);
            check(`${prefix}: ${name} releases its grab`, settled, grabState(before));
        }
    };
    const saved = new Map();
    const set = (key, value) => {
        if (!saved.has(key))
            saved.set(key, settings.get_user_value(key));
        settings.set_boolean(key, value);
    };
    const until = async (name, predicate, timeout = 5000) => {
        const ok = await poll(predicate, timeout, 20);
        check(`${prefix}: ${name}`, ok);
        return ok;
    };
    const checkLabels = (name, root) => {
        const result = inspectLabels(root);
        check(`${prefix}: ${name} labels fit`, result.labels > 0 && !result.failures.length, result, result.marquees > 0);
    };
    const checkTitle = (name, label, maxLines = 1) => {
        const layout = label?.mapped && label.has_allocation() ? label.clutter_text.get_layout() : null;
        const lines = layout?.get_line_count();
        check(`${prefix}: ${name} title fits without ellipsis`,
            !!layout && !layout.is_ellipsized() && lines <= maxLines,
            {title: label?.text, lines, ellipsized: layout?.is_ellipsized()});
    };
    const inspect = async (name, root) => {
        const ready = () => root?.mapped && root.has_allocation();
        if (!await until(`${name} mapped`, ready))
            return;
        // Async content (search results) may relayout for a few frames. A layout
        // that never settles is a relayout loop: report what keeps needing allocation.
        let frames = 0;
        do {
            await paintFrame();
            frames++;
        } while (!ready() && frames < 10);
        if (ready()) {
            checkLabels(name, root);
            return;
        }
        const pending = [...descendants(root)].filter(actor => actor.mapped && !actor.has_allocation())
            .slice(0, 8).map(actor => `${actor.constructor.name}.${actor.style_class ?? ''}`);
        check(`${prefix}: ${name} allocated after paint`, false, {frames, pending});
    };
    const withMenu = async (name, menu, run = () => inspect(name, menu.box), open = () => menu.open()) => {
        if (!menu) {
            skip(name, 'menu unavailable');
            return;
        }
        try {
            open();
            await wait(800);
            check(`${prefix}: ${name} opens`, menu.isOpen);
            if (menu.isOpen)
                await run();
        } finally {
            menu.close({animate: false});
            await until(`${name} closed`, () => !menu.isOpen && !menu.actor.mapped, 3000);
        }
    };
    const withDialog = (name, create) => runSurface(name, async () => {
        const dialog = await create();
        let destroyed = false;
        dialog.connect('destroy', () => { destroyed = true; });
        try {
            const opened = dialog.open();
            check(`${prefix}: ${name} opens`, opened);
            if (opened && await until(`${name} shown`, () => !destroyed && dialog.state === ModalState.OPENED))
                await inspect(name, dialog.dialogLayout._dialog);
        } finally {
            if (!destroyed) {
                try {
                    dialog.close();
                    await poll(() => destroyed, 3000, 20);
                } finally {
                    if (!destroyed)
                        dialog.destroy();
                }
            }
        }
    });
    const source = (title = 'Design review') => new MessageTray.Source({title, icon_name: 'mail-unread-symbolic'});
    const addNotice = (owner, acknowledged, title = 'Updated designs for the next review') => {
        const notice = new MessageTray.Notification({source: owner,
            title, body: 'Please read the notes before the next team meeting.',
            acknowledged, urgency: acknowledged ? MessageTray.Urgency.LOW : MessageTray.Urgency.NORMAL});
        owner.addNotification(notice);
        return notice;
    };
    const savedPointer = global.get_pointer().slice(0, 2);
    const seat = global.stage.context.get_backend().get_default_seat();
    let pointer, keyboard;
    const move = (x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
    const pointerAt = (x, y) => global.get_pointer().slice(0, 2)
        .every((position, i) => Math.abs(position - [x, y][i]) < 1);
    const alt = down => keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Alt_L,
        down ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
    const altHeld = () => global.get_pointer()[2] & Clutter.ModifierType.MOD1_MASK;
    const withAlt = async (name, run) => {
        try {
            alt(true);
            if (await until(`${name} Alt held`, altHeld))
                await run();
        } finally {
            alt(false);
            await until(`${name} Alt released`, () => !altHeld());
        }
    };
    let child, restoreScale, modal;
    try {
        restoreScale = await probeScale(check);
        pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
        check(`${prefix}: requested monitor scale`, !!restoreScale && Math.abs(restoreScale.scale - requested) < 0.01,
            {requested, applied: restoreScale?.scale});
        set('taskbar-always-show', true);
        set('app-drawer-enabled', true);
        set('drawer-web-suggestions-asked', true);
        set('system-tray-enabled', true);
        await featureReady(ext, 'app-drawer');
        const monitor = Main.layoutManager.primaryMonitor;
        const center = [monitor.x + Math.round(monitor.width / 2), monitor.y + Math.round(monitor.height / 2)];
        move(...center);
        await until('pointer parked on the desktop', () => pointerAt(...center));
        await paintFrame();
        await probeDesktop(ext, check, prefix);
        modal = Main.modalCount;
        const qs = Main.panel.statusArea.quickSettings.menu;
        await runSurface('top bar', () => inspect('top bar', Main.panel));
        await runSurface('quick settings', () => withMenu('quick settings', qs, async () => {
            await inspect('quick settings', qs.box);
            const titles = [...descendants(qs.box)].filter(actor => actor instanceof St.Label &&
                actor.mapped && actor.has_style_class_name('quick-toggle-title') && actor.text);
            if (factor === 1.5) {
                for (const name of ['Dark theme', 'Keep awake'])
                    checkTitle(`QS ${name}`, titles.find(label => label.text === name), 2);
            }
            const [title] = titles;
            if (title) {
                // The same 14px font at text scale 1, measured at this monitor's UI scale.
                const control = new St.Label({style: 'font-size: 14px;', opacity: 0});
                Main.uiGroup.add_child(control);
                try {
                    control.ensure_style();
                    const size = title.get_theme_node().get_font().get_size();
                    const base = control.get_theme_node().get_font().get_size();
                    check(`${prefix}: QS tile title follows text scale`,
                        Math.abs(size - factor * base) <= Pango.SCALE, {size, base, factor});
                } finally {
                    control.destroy();
                }
            } else {
                check(`${prefix}: QS tile title follows text scale`, false);
            }
            const qsFeature = feature('quick-settings');
            const details = [...(qsFeature?._tiles.keys() ?? [])].find(tile =>
                tile.mapped && tile.menuEnabled && tile.menu?.box &&
                ['NMWirelessToggle', 'BluetoothToggle'].includes(tile.constructor.name));
            if (details) {
                try {
                    details.menu.open();
                    await wait(450);
                    await inspect('quick settings details', details.menu.box);
                } finally {
                    details.menu.close({animate: false});
                    await until('quick settings details closed', () => !details.menu.actor.mapped, 3000);
                }
            } else {
                skip('quick settings details', 'no Wi-Fi or Bluetooth details page in the headless session');
            }
        }));

        const status = Main.panel.statusArea;
        await runSurface('calendar', () => withMenu('calendar', status.dateMenu.menu));
        await runSurface('desk menu', async () => {
            set('desks-enabled', true);
            const desk = await featureReady(ext, 'desk-label');
            const fixture = deskCountFixture(Math.max(2, global.workspace_manager.n_workspaces));
            try {
                await fixture.apply();
                const index = Main.layoutManager.primaryIndex;
                const findPill = () => feature('taskbar')?.getBarActor(index)?.deskPill;
                if (await until('primary desk pill ready', () =>
                    findPill()?.shown && findPill().mapped && findPill().has_allocation() && !findPill().sliding)) {
                    await withMenu('desk menu', desk._panel.menu, undefined, () => desk.openMenuFrom(findPill(), index));
                }
            } finally {
                await fixture.restore();
            }
        });
        Main.layoutManager.setDummyCursorGeometry(monitor.x + monitor.width / 3, monitor.y + monitor.height / 3, 0, 0);
        await runSurface('desktop menu', () => withMenu('desktop menu', Main.layoutManager._backgroundGroup.get_children()
            .find(actor => actor.visible && actor._backgroundMenu)?._backgroundMenu));

        await runSurface('notifications', async () => {
            const notificationFeature = feature('notifications');
            if (!notificationFeature) {
                skip('notifications', 'feature unavailable');
                return;
            }
            const owner = source('Design review notifications');
            try {
                Main.messageTray.add(owner);
                const notice = addNotice(owner, false, 'Large Text check');
                if (await until('notification banner shown', () => Main.messageTray._banner?.notification === notice &&
                    Main.messageTray._banner.mapped && Main.messageTray._notificationState === MessageTray.State.SHOWN)) {
                    const banner = Main.messageTray._banner;
                    await inspect('notification banner', banner);
                    if (factor === 1.5)
                        checkTitle('notification banner', banner.titleLabel);
                }
                const menu = notificationFeature._panel.menu;
                await withMenu('notifications', menu, async () => {
                    await inspect('notifications', menu.box);
                    if (factor === 1.5) {
                        const row = [...descendants(menu.box)].find(actor => actor.mapped && actor.notification === notice);
                        checkTitle('notification row', row?.titleLabel);
                    }
                });
            } finally {
                owner.destroy(MessageTray.NotificationDestroyedReason.EXPIRED);
                await poll(() => Main.messageTray._banner?.notification?.source !== owner, 3000, 20);
            }
        });

        await runSurface('drawer', async () => {
            const drawer = feature('app-drawer');
            if (!drawer) {
                skip('drawer', 'feature unavailable');
                return;
            }
            try {
                drawer.open();
                if (await until('drawer shown', () => drawer.isOpen && drawer._openProgress === 1 && !drawer._gridBuildId)) {
                    await inspect('drawer', drawer._panel);
                    if (factor === 1.5) {
                        const caption = [...descendants(drawer._panel)].find(actor => actor instanceof St.Label &&
                            actor.mapped && actor.get_paint_opacity() &&
                            actor.has_style_class_name('andromeda-drawer-app-label') &&
                            !extendsPast(bounds(actor), bounds(drawer._panel)));
                        check(`${prefix}: drawer caption fixture is visible`, !!caption);
                        if (caption) {
                            const original = caption.text;
                            try {
                                caption.text = 'متصفح الويب';
                                await paintFrame();
                                checkLabels('drawer Arabic caption', caption);
                            } finally {
                                caption.text = original;
                            }
                        }
                    }
                    drawer._entry.set_text('settings');
                    if (await until('drawer results shown', () => drawer._results.mapped &&
                        drawer._resultChildren(drawer._results).length > 0))
                        await inspect('drawer search', drawer._panel);
                }
            } finally {
                drawer.close(false);
                await until('drawer closed', () => !drawer.isOpen && !drawer._panel.mapped, 3000);
            }
        });

        const taskbar = feature('taskbar');
        await runSurface('taskbar preview', async () => {
            if (!taskbar) {
                skip('taskbar preview', 'feature unavailable');
                return;
            }
            child = spawnClient(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, 'org.gnome.AndromedaLargeTextSurfaces']);
            let window;
            const pid = Number(child.get_identifier());
            if (await until('taskbar client mapped', () => {
                window = global.display.list_all_windows().find(window => window.get_pid() === pid);
                return window?.get_compositor_private()?.mapped;
            }, 8000)) {
                let button;
                if (await until('taskbar button mapped', () => {
                    const app = Shell.WindowTracker.get_default().get_window_app(window);
                    button = taskbar._bars.flatMap(bar => [...bar.buttons.values()])
                        .find(button => button.mapped && button.app === app);
                    return !!button;
                })) {
                    const originalName = button.accessible_name;
                    // The preview names the app by appName (custom names, spec 74) before accessible_name.
                    const originalAppName = button._appName;
                    const longName = 'Remote Desktop Viewer for Engineering';
                    button.accessible_name = longName;
                    button._appName = longName;
                    try {
                        await paintFrame();
                        const [x, y, x2, y2] = bounds(button);
                        move((x + x2) / 2, (y + y2) / 2);
                        const previews = taskbar._previews;
                        if (await until('taskbar hover preview shown', () => previews.button === button &&
                            previews.mapped && previews.opacity === 255 && previews.scale_x === 1)) {
                            await inspect('taskbar preview', previews);
                            if (factor > 1) {
                                const label = previews._nameLabel;
                                const available = label.get_parent().allocation.get_width();
                                const allocated = label.clutter_text.allocation.get_width();
                                const natural = label.clutter_text.get_preferred_width(-1)[1];
                                const ellipsized = label.clutter_text.get_layout().is_ellipsized();
                                check(`${prefix}: long app name ellipsizes within its preview`,
                                    label.text === longName && natural > available && allocated <= available + 1 && ellipsized,
                                    {name: label.text, natural, available, allocated, ellipsized});
                            }
                        }
                    } finally {
                        button.accessible_name = originalName;
                        button._appName = originalAppName;
                        move(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
                        taskbar.hideTooltip();
                        taskbar._previews.dismiss();
                    }
                }
            }
        });

        await runSurface('quick switch', async () => {
            const quickSwitch = feature('quick-switch');
            if (!quickSwitch) {
                skip('quick switch', 'feature unavailable');
                return;
            }
            await withAlt('quick switch', async () => {
                try {
                    quickSwitch._handler(global.display, global.display.focus_window, null, {
                        is_reversed: () => false, get_mask: () => Clutter.ModifierType.MOD1_MASK,
                    });
                    if (await until('quick switch shown', () => quickSwitch._panel?.mapped && !quickSwitch._timeline))
                        await inspect('quick switch', quickSwitch._panel);
                } finally {
                    quickSwitch.close(false);
                }
            });
        });

        await runSurface('desk switcher', async () => {
            const manager = global.workspace_manager;
            if (!feature('desk-switcher') || manager.n_workspaces < 2) {
                skip('desk switcher', 'requires the feature and at least two workspaces');
                return;
            }
            await withAlt('desk switcher', async () => {
                const active = manager.get_active_workspace();
                const index = active.index() === 0 ? 1 : 0;
                try {
                    Main.wm._showWorkspaceSwitcher(global.display, null, null, {
                        get_name: () => `switch-to-workspace-${index + 1}`,
                    });
                    const popup = Main.wm._workspaceSwitcherPopup;
                    // The outer actor has only the natural size of its children at
                    // the origin. Each monitor's _list is the visible sheet.
                    const sheets = popup?.get_children().map(monitor => monitor._list)
                        .filter(list => list?.has_style_class_name('andromeda-desk-switcher')) ?? [];
                    const settled = () => popup && Main.wm._workspaceSwitcherPopup === popup &&
                        popup.mapped && popup.opacity === 255 && !popup.get_transition('opacity') &&
                        sheets.length > 0 && sheets.every(sheet => sheet.mapped && sheet.has_allocation());
                    if (!await until('desk switcher shown and settled', settled, 1500))
                        return;
                    await paintFrame();
                    if (!settled()) {
                        check(`${prefix}: desk switcher available after paint`, false);
                        return;
                    }
                    for (const [i, sheet] of sheets.entries()) {
                        const name = sheets.length === 1 ? 'desk switcher' : `desk switcher sheet ${i + 1}`;
                        checkLabels(name, sheet);
                    }
                } finally {
                    Main.wm._workspaceSwitcherPopup?.destroy();
                    active.activate(global.get_current_time());
                    await until('desk switcher closed', () => !Main.wm._workspaceSwitcherPopup &&
                        !Main.wm._switchInProgress && !Main.wm._workspaceAnimation._switchData);
                }
            });
        });

        await runSurface('tote', async () => {
            const tote = feature('tote');
            if (!tote) {
                skip('tote', 'feature unavailable');
                return;
            }
            const {_pinned: pinned, _recent: recent, _records: records} = tote;
            try {
                const name = 'Quarterly design review and planning notes.pdf';
                const uri = Gio.File.new_for_path(`${GLib.get_home_dir()}/Downloads/${name}`).get_uri();
                tote._records = new Map(records);
                tote._records.set(uri, {name, mime: 'application/pdf',
                    icon: new Gio.ThemedIcon({name: 'text-x-generic-symbolic'})});
                tote._pinned = [uri];
                tote._recent = [{uri, type: 'download', added: tote._now()}];
                tote._refresh();
                await withMenu('tote', tote._panel.menu);
            } finally {
                Object.assign(tote, {_pinned: pinned, _recent: recent, _records: records});
                tote._refresh();
            }
        });

        await runSurface('clipboard', async () => {
            const clipboard = feature('clipboard');
            if (!clipboard) {
                skip('clipboard', 'feature unavailable');
                return;
            }
            await clipboard._pinsLoaded;
            const items = clipboard._items;
            const popup = clipboard._popup;
            try {
                clipboard._items = ['A long copied paragraph that wraps onto more than two lines at Large Text. '.repeat(3),
                    'https://example.org/design-review', 'Remember to send the slides'].map(text => clipboard._text(text));
                clipboard._refresh();
                clipboard._togglePopup();
                await wait(500);
                await inspect('clipboard', popup.box);
            } finally {
                try {
                    popup.close({animate: false});
                    await until('clipboard closed', () => !popup.isOpen && !popup.actor.mapped, 3000);
                } finally {
                    clipboard._items = items;
                    clipboard._refresh();
                }
            }
        });

        await runSurface('tray menu', async () => {
            const tray = await featureReady(ext, 'system-tray');
            if (!tray) {
                skip('tray menu', 'system tray unavailable');
                return;
            }
            if (!await until('tray watcher owns the bus name', () => tray._watcher._owns))
                return;
            const sample = Gio.Subprocess.new(['gjs', '-m', `${ext.path}/tools/tray-samples.js`, '--only', 'Telegram'],
                Gio.SubprocessFlags.NONE);
            const menu = tray._panel.menu;
            try {
                let record;
                if (!await until('tray fixture registered and visible', () => {
                    record = [...tray._items.values()].find(({item}) => item.properties.Id === 'Telegram');
                    return record?.button.get_parent() === tray._grid && tray._panel.mapped;
                }))
                    return;
                record.button.emit('clicked', 3);
                if (await until('tray menu populated', () => menu.isOpen && tray._menuItem === record.item &&
                    tray._appMenu?._rows?.has(9)))
                    await inspect('tray menu', menu.box);
            } finally {
                try {
                    menu.close({animate: false});
                    await until('tray menu closed', () => !menu.isOpen && !menu.actor.mapped, 3000);
                } finally {
                    await stopClient(sample);
                }
            }
        });

        await runSurface('Wi-Fi dialog', async () => {
            const wifi = feature('wifi-dialog');
            if (!wifi) {
                skip('Wi-Fi dialog', 'feature unavailable');
                return;
            }
            try {
                wifi.openNetwork({name: 'A long wireless network name for the design team', secure: true,
                    _connections: [], _securityType: NM.UtilsSecurityType.WPA2_PSK, _accessPoints: []});
                if (await poll(() => wifi._dialog?.state === ModalState.OPENED, 3000, 20))
                    await inspect('Wi-Fi dialog', wifi._dialog.dialogLayout._dialog);
                else
                    skip('Wi-Fi dialog', 'the password prompt did not map and settle in the headless session');
            } finally {
                if (wifi._pending) {
                    GLib.source_remove(wifi._pending);
                    wifi._pending = 0;
                }
                if (wifi._dialog) {
                    try {
                        wifi._dialog.close();
                        await poll(() => !wifi._dialog, 3000, 20);
                    } finally {
                        wifi._dialog?.destroy();
                    }
                }
            }
        });

        await runSurface('Quick Share send panel', async () => {
            const {QuickSharePanel} = await import(`file://${ext.path}/features/quickSharePanel.js`);
            const device = {path: '/probe/phone', name: 'The design team’s test phone',
                icon: 'phone-symbolic', typeLabel: 'Phone'};
            const service = {
                state: {connected: true, discovering: false}, devices: [device],
                connectObject() {}, disconnectObject() {}, async startDiscovery() { return true; }, stopDiscovery() {},
            };
            const gicon = Gio.icon_new_for_string(`${ext.path}/icons/andromeda-quick-share-symbolic.svg`);
            const selection = {paths: ['/tmp/Design review notes.txt'], size: 1024};
            const panel = new QuickSharePanel(service, selection, gicon,
                {gicon: Gio.ThemedIcon.new('text-x-generic-symbolic'), count: 1}, () => {});
            panel.attach();
            try {
                panel.start();
                // Mapping precedes the popup's held first paint and fade. Inspect
                // its text at the final opacity and scale.
                if (await until('Quick Share recipient shown', () => panel._deviceRows.get(device.path)?.mapped &&
                    panel.actor.get_paint_opacity() === 255 && panel.actor.scale_x === 1 && panel.actor.scale_y === 1))
                    await inspect('Quick Share send panel', panel.actor);
            } finally {
                panel.destroy();
            }
        });
        await withDialog('Andromeda dialog', () => {
            const dialog = new ModalDialog();
            dialog.contentLayout.add_child(new Dialog.MessageDialogContent({title: 'Andromeda dialog',
                description: 'This description wraps when the text is larger.'}));
            dialog.setButtons([{label: 'Close', action: () => dialog.close()}]);
            return dialog;
        });

        await runSurface('Glint setup', async () => {
            const {MagicPointerSetup} = await import(`file://${ext.path}/features/magicPointerSetup.js`);
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const glint = new MagicPointerSetup(settings, monitor, scale, () => {});
            try {
                glint.open(Main.uiGroup);
                await wait(250);
                await inspect('Glint setup', glint.actor);
            } finally {
                glint.close();
            }
        });

        await runSurface('Phone Link', async () => {
            const bar = taskbar?._bars.find(bar => bar.monitorIndex === Main.layoutManager.primaryIndex);
            const anchor = bar?.phone.mapped ? bar.phone : [...(bar?.buttons.values() ?? [])].find(button => button.mapped);
            if (!anchor) {
                skip('Phone Link', 'no mapped taskbar anchor in the headless session');
                return;
            }
            const {PhonePanel} = await import(`file://${ext.path}/features/phone/panel.js`);
            const phone = new PhonePanel({view: {state: 'discover', paired: [], discovered: []},
                status: {checks: {soft: []}}, computerName: 'Andromeda large text test computer',
                close: () => phone.close(false)});
            try {
                phone.open(anchor);
                await wait(250);
                await inspect('Phone Link', phone.actor);
            } finally {
                phone.destroy();
            }
        });

        await runSurface('end-session dialog', async () => {
            const end = Main.endSessionDialog;
            if (!end || !feature('end-session-dialog')) {
                skip('end-session dialog', 'dialog or feature unavailable');
                return;
            }
            const fields = ['_type', '_secondsLeft', '_totalSecondsToStayOpen', '_applications', '_sessions'];
            const state = fields.map(key => [key, end[key]]);
            const {visible, checked} = end._checkBox;
            try {
                Object.assign(end, {_type: 0, _secondsLeft: 60, _totalSecondsToStayOpen: 60,
                    _applications: [], _sessions: []});
                end._checkBox.hide();
                end._checkBox.checked = false;
                end._updateButtons();
                if (end.open()) {
                    end._sync();
                    if (await until('end-session dialog shown', () => end.state === ModalState.OPENED))
                        await inspect('end-session dialog', end.dialogLayout._dialog);
                } else {
                    skip('end-session dialog', 'the dialog could not open in the headless session');
                }
            } finally {
                try {
                    end.close(true);
                    await until('end-session dialog closed', () => !end.mapped, 3000);
                } finally {
                    end._stopTimer();
                    Object.assign(end, Object.fromEntries(state));
                    end._checkBox.set({visible, checked});
                }
            }
        });

        await runSurface('media', async () => {
            if (!feature('quick-settings')?._pill) {
                skip('media', 'media chip unavailable');
                return;
            }
            await media(async pill => {
                await inspect('media chip', pill.button);
                await withMenu('media card', pill.button.menu);
            });
        });

        await runSurface('lock screen and bouncer', async () => {
            if (!feature('lock-screen')) {
                skip('lock screen and bouncer', 'feature unavailable');
                return;
            }
            const owner = source();
            const begin = AuthPrompt.prototype.begin;
            let lock;
            try {
                AuthPrompt.prototype.begin = function () {
                    this.verificationStatus = AuthPromptStatus.VERIFYING;
                    this.updateEntry(true);
                    this.setQuestion('Password');
                };
                Object.defineProperties(owner.policy, {
                    showInLockScreen: {get: () => true}, detailsInLockScreen: {get: () => true},
                });
                addNotice(owner, false);
                lock = new UnlockDialog(Main.uiGroup);
                lock.add_constraint(new Clutter.BindConstraint({source: Main.uiGroup,
                    coordinate: Clutter.BindCoordinate.ALL}));
                if (lock.open()) {
                    lock._notificationsBox._sourceAdded(null, owner, true);
                    lock._notificationsBox._updateVisibility();
                    await wait(400);
                    await inspect('lock curtain', lock);
                    await inspect('lock notifications', lock._notificationsBox);
                    lock._showPrompt();
                    if (await until('bouncer shown', () => lock._promptBox.mapped && lock._adjustment.value === 1))
                        await inspect('bouncer', lock._promptBox);
                } else {
                    skip('lock screen and bouncer', 'the unlock dialog could not open in the headless session');
                }
            } finally {
                try {
                    if (lock) {
                        lock.popModal();
                        global.stage.set_key_focus(null);
                        lock.clear_constraints();
                        lock.hide();
                        try {
                            await paintFrame();
                        } finally {
                            lock.destroy();
                        }
                    }
                } finally {
                    AuthPrompt.prototype.begin = begin;
                    owner.destroy(MessageTray.NotificationDestroyedReason.EXPIRED);
                }
            }
        });
    } finally {
        try {
            if (child) {
                const pid = Number(child.get_identifier());
                await stopClient(child);
                await poll(() => !global.display.list_all_windows().some(window => window.get_pid() === pid), 4000, 20);
            }
        } finally {
            if (modal !== undefined && !desktopAtRest())
                check(`${prefix}: surface grabs released before restoring display`, false, grabState(modal));
            for (const [key, value] of saved) {
                if (value)
                    settings.set_value(key, value);
                else
                    settings.reset(key);
            }
            await restoreScale?.();
            await paintFrame();
            if (pointer) {
                move(...savedPointer);
                await poll(() => pointerAt(...savedPointer), 1000, 20);
                await paintFrame();
            }
            await probeDesktop(ext, check, `${prefix} cleanup`);
            if (modal !== undefined)
                check(`${prefix}: modal grabs released`, desktopAtRest(), grabState(modal));
        }
    }
}

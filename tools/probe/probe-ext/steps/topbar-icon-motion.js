import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {shellErrorLines} from '../shellLog.js';
import {
    featureReady,
    mode,
    motionPreferenceSettled,
    paintFrame,
    poll,
    probeScale,
    readShellLogSince,
    shellLogOffset,
    shot,
    stageViewWarningsSince,
    wait,
} from '../common.js';

function topBarStageViewWarning(paths) {
    const panelPaths = paths.filter(path => path.includes('/panel/') || path.endsWith('/panel'));
    return panelPaths.some(path => !path.endsWith('/St_Icon/Clutter_Actor') &&
        !panelPaths.some(other => other.startsWith(`${path}/`)));
}

async function topBarIconMotion(ext, check) {
    const settings = ext.stateObj.getSettings();
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const a11y = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const keys = [[settings, 'status-icons-enabled'], [desktop, 'enable-animations'], [a11y, 'reduced-motion']];
    const saved = keys.map(([store, key]) => store.get_user_value(key));
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const layoutMode = Number.isInteger(requested) && requested > 1 ? 2 : null;
    const st = St.Settings.get();
    const saveShots = mode === 'shots';
    const {panel, layoutManager} = Main;
    const qs = panel.statusArea.quickSettings;
    const menu = qs.menu;
    const night = qs._nightLight;
    const nightTile = night.quickSettingsItems[0];
    // The D-Bus proxy's properties are non-configurable: swap in a stand-in for the step.
    const nightProxy = night._proxy;
    const initialNight = nightTile.checked;
    const nightOn = on => {
        nightTile.checked = on;
        night._proxy.NightLightActive = on;
        night._sync();
    };
    const bellSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    const savedBanners = bellSettings.get_user_value('show-banners');
    const dnd = enabled => bellSettings.set_boolean('show-banners', !enabled);
    const restoreSetting = (store, key, value) => value ? store.set_value(key, value) : store.reset(key);
    const must = async (label, predicate, timeout = 2500) => {
        const passed = await poll(predicate, timeout);
        check(`top-bar icon motion: ${label}`, passed);
        if (!passed)
            throw new Error(`topBarIconMotion: ${label}`);
    };
    const animate = async enabled => {
        desktop.set_boolean('enable-animations', enabled);
        await must(`animations ${enabled ? 'on' : 'off'}`, () => st.enable_animations === enabled &&
            st.reducedMotion !== St.ReducedMotion.REDUCE);
    };
    const settleLayout = async () => {
        await paintFrame();
        await paintFrame();
    };
    const rect = actor => {
        const {x1, y1, x2, y2} = actor.allocation;
        return [x1, y1, x2, y2];
    };
    const descendants = actor => [actor, ...actor.get_children().flatMap(descendants)];
    const paintedX = actor => {
        let x = 0;
        for (; actor; actor = actor.get_parent())
            x += actor.allocation.x1 + actor.translation_x;
        return x;
    };
    const layout = () => JSON.stringify([rect(qs.container), ...descendants(qs._indicators)
        .filter(actor => actor.mapped && (actor instanceof St.Icon || actor instanceof St.Label))
        .map(actor => [paintedX(actor), rect(actor), actor.get_style()])]);
    const width = () => qs.container.allocation.get_width();
    let host, status, keep, keepActive, keepEnd, source, restoreScale, disabled = false;
    const film = async (label, view) => {
        if (!saveShots)
            return;
        for (const [i, progress] of [0, 0.22, 0.58].entries()) {
            if (await poll(() => view.frame && view.frame.t >= progress * view.frame.ms, 1200))
                await shot(`topbar-icon-motion-${label}-${i}`, panel, 0);
        }
    };
    const file = icon => icon.gicon?.get_file?.().get_basename();
    try {
        settings.set_boolean('status-icons-enabled', true);
        restoreScale = await probeScale(check, requested, false, layoutMode);
        await motionPreferenceSettled(ext);
        a11y.set_string('reduced-motion', 'no-preference');
        host = await featureReady(ext, 'qs-icon-motion');
        status = await featureReady(ext, 'status-icons');
        keep = await featureReady(ext, 'keep-display-on');
        keepActive = keep._session.active;
        keepEnd = keep._session.endTime;
        const bell = await featureReady(ext, 'notifications');
        const scale = global.display.get_monitor_scale(layoutManager.primaryIndex);
        check('top-bar icon motion: requested scale active', Math.abs(scale - requested) < 0.01 &&
            St.ThemeContext.get_for_stage(global.stage).scale_factor === (layoutMode ? requested : 1));
        const rfkill = qs._rfkill;
        const airplane = rfkill._rfkillToggle;
        const hiddenIcons = [night._indicator, rfkill._indicator];
        const stats = [night._indicator, keep._icon, bell._icon, rfkill._indicator];
        const bindingsReady = () => host._topBarReady && stats.every(icon => host._topBarRecords.has(icon));
        await must('host bindings and spec 98 ready', () => bindingsReady() && status._arrivalsReady &&
            status._rsvg && !layoutManager._startingUp);
        const setKeep = on => {
            // Use the real feature sync without asking the headless session to inhibit sleep.
            keep._session.active = on;
            keep._session.endTime = 0;
            keep._sync();
        };
        night._proxy = Object.create(nightProxy, {NightLightActive: {writable: true, value: false}});
        menu.close({animate: false});
        await animate(false);
        nightOn(false);
        setKeep(false);
        dnd(false);
        await settleLayout();
        const offset = shellLogOffset();
        check('top-bar icon motion: airplane mode is off', !(airplane.visible && airplane.checked));
        const indicatorsHidden = () => hiddenIcons.every(icon => !icon.visible &&
            host._topBarRecords.get(icon)?.view.wrapper?.visible === false);
        const initiallyHidden = indicatorsHidden();
        const initialWidth = width();
        let showedHiddenIcon = false;
        const signals = hiddenIcons.map(icon => icon.connect('notify::visible', () => {
            showedHiddenIcon ||= icon.visible;
        }));
        let stockWidth;
        try {
            disabled = true;
            host.disable();
            await settleLayout();
            stockWidth = width();
            host.enable();
            disabled = false;
            await must('host bindings ready after re-enable', bindingsReady);
            await settleLayout();
        } finally {
            hiddenIcons.forEach((icon, i) => icon.disconnect(signals[i]));
        }
        check('top-bar icon motion: off indicators and their wrappers are hidden after both enables',
            initiallyHidden && indicatorsHidden());
        check('top-bar icon motion: off indicators never show during disable and re-enable', !showedHiddenIcon);
        check('top-bar icon motion: hidden wrappers preserve the pill width',
            initialWidth === stockWidth && width() === stockWidth, {initialWidth, stockWidth, reenabledWidth: width()});
        const [nightRecord, keepRecord, bellRecord] = stats.map(icon => host._topBarRecords.get(icon));
        const {view: bellView} = bellRecord;
        bellView.captureFrames = true;
        const bellTextureHidden = () => bell._icon.get_children().every(child => child.opacity === 0);
        const dotSample = (to, start, end, matches) => {
            const {paintedFrame: frame, definition} = bellView;
            return frame?.to === to && frame.t >= start && frame.t < end && bellTextureHidden() &&
                matches(2.5 * definition.dotScale(frame));
        };
        const shrinkingDot = () => dotSample('on', 50, 175, radius => radius > 0 && radius < 2.5);
        const beforeDotGrowth = () => dotSample('off', 1, 220, radius => radius === 0);
        await animate(true);
        await settleLayout();

        const network = qs._network;
        const {_primaryIndicator: networkIcon, _primaryIndicatorBinding: networkBinding, _wiredToggle: wired} = network;
        await must('shared network indicator is bound', () => host._topBarRecords.has(networkIcon));
        const networkRecord = host._topBarRecords.get(networkIcon);
        const networkView = networkRecord.view;
        const savedSource = networkBinding.source;
        const savedIcon = networkRecord.owned && networkIcon.gicon?.equal(networkRecord.owned)
            ? networkRecord.stock : networkIcon.gicon;
        const savedVisible = networkIcon.visible;
        const savedChecked = wired.checked;
        try {
            networkBinding.source = null;
            networkIcon.icon_name = 'network-offline-symbolic';
            networkIcon.visible = true;
            await settleLayout();
            await must('network slot is visible before plug-in', () => networkIcon.mapped &&
                networkIcon.get_paint_opacity() === 255);
            wired.checked = true;
            networkBinding.source = wired;
            networkIcon.icon_name = 'network-wired-acquiring-symbolic';
            await must('Wired plays from off in the shared slot', () => networkView.frame?.fromVariant === 'off' &&
                networkView.frame.to === 'on' && networkView.frame.ms === 560 &&
                file(networkIcon) === 'andromeda-wired-on-symbolic.svg');
            networkIcon.icon_name = 'network-wired-symbolic';
            await must('Wired keeps its drawing and owned rest icon after a stock write', () => networkView.frame &&
                file(networkIcon) === 'andromeda-wired-on-symbolic.svg');
            networkBinding.source = null;
            networkIcon.icon_name = 'network-offline-symbolic';
            await must('unplug cuts the Wired drawing in the same slot', () => !networkView.frame &&
                host._topBarRecords.get(networkIcon) === networkRecord && networkIcon.icon_name === 'network-offline-symbolic');
        } finally {
            wired.checked = savedChecked;
            networkBinding.source = savedSource;
            networkIcon.gicon = savedIcon;
            networkIcon.visible = savedVisible;
            await settleLayout();
        }

        source = new MessageTray.Source({title: 'Top bar motion probe', iconName: 'mail-unread-symbolic'});
        Main.messageTray.add(source);
        source.addNotification(new MessageTray.Notification({source, title: 'Unseen', acknowledged: true}));
        await must('unseen notification rings the bell', () => bell._chip._swingTimeline &&
            bell._chip.icon.get_paint_opacity() > 0 && file(bell._icon) === 'bell-dot-symbolic.svg');
        const contentSize = icon => {
            const box = icon.get_theme_node().get_content_box(icon.allocation);
            return Math.min(box.get_width(), box.get_height());
        };
        const chipSize = contentSize(bell._chip.icon);
        const restingSize = contentSize(bell._icon);
        check(`top bar icon motion: the ring chip's bell matches the resting bell's size`,
            chipSize > 0 && restingSize > 0 && Math.abs(chipSize - restingSize) <= 1, {chipSize, restingSize});
        const textScale = desktop.get_double('text-scaling-factor');
        if (textScale > 1) {
            const baseSize = 16 * St.ThemeContext.get_for_stage(global.stage).scale_factor;
            check('top bar icon motion: the resting and ring bells grow with Large Text',
                restingSize > baseSize && chipSize > baseSize, {textScale, baseSize, restingSize, chipSize});
        }
        dnd(true);
        await must('DND on plays from bell-dot and stops the ring', () => bellView.frame?.fromVariant === 'off-dot' &&
            bellView.frame.to === 'on' && !bell._chip._swingTimeline && bell._chip._state === 'idle' && bellTextureHidden());
        await Promise.all([must('DND on paints a shrinking dot around 100 ms', shrinkingDot), film('bell-on', bellView)]);
        await must('DND on hands back to bell-off', () => !bellView.frame && file(bell._icon) === 'bell-off-symbolic.svg');
        dnd(false);
        await must('DND off plays with the dot texture hidden', () => bellView.frame?.from === 'on' &&
            bellView.frame.toVariant === 'off-dot' && bellTextureHidden());
        await Promise.all([must('DND off paints a zero radius before 220 ms', beforeDotGrowth), film('bell-off', bellView)]);
        await must('DND off hands back to bell-dot', () => !bellView.frame && file(bell._icon) === 'bell-dot-symbolic.svg');

        const arrivalOf = icon => [...status._arrivals.values()].find(record => record.actors.includes(icon));
        const leaveOf = record => [...status._leaves.values()].find(leave => leave.motion && leave.motion === record.leave);
        for (const [name, record, set] of [['night-light', nightRecord, nightOn], ['keep-awake', keepRecord, setKeep]]) {
            const {icon, view} = record;
            const before = width();
            const initialLayout = layout();
            const samples = [];
            const sample = global.stage.connect('after-paint', () => {
                if (view.frame && view.area)
                    samples.push({alpha: view.area.opacity, width: width()});
            });
            try {
                set(true);
                await must(`${name} claims the arrival and starts its on drawing`, () =>
                    arrivalOf(icon)?.fadeIcon && view.frame?.from === 'off' && view.frame.to === 'on');
                if (name === 'night-light')
                    await film('night-light-on', view);
                await must(`${name} hands back to its static icon`, () => !view.frame && !arrivalOf(icon));
            } finally {
                global.stage.disconnect(sample);
            }
            await settleLayout();
            const expanded = width();
            const animatedLayout = layout();
            check(`top-bar icon motion: ${name} starts at zero opacity and opens from the old width`,
                samples[0]?.alpha === 0 && samples[0]?.width === before && expanded > before &&
                samples.some(({alpha}) => alpha > 0 && alpha < 255) &&
                samples.some(({alpha}) => alpha === 255), {before, expanded, samples});
            if (saveShots && name === 'night-light')
                await shot('topbar-icon-motion-night-light-on-rest', panel, 0);

            set(false);
            await must(`${name} off draws in a held slot`, () => {
                const leave = leaveOf(record);
                return leave?.motion.holding && leave.motion.area?.opacity === 255 && !leave.timeline &&
                    width() === expanded;
            });
            const leave = leaveOf(record);
            if (saveShots && name === 'night-light') {
                await shot('topbar-icon-motion-night-light-off-held-0', panel, 0);
                await wait(145);
                if (leave.motion.holding)
                    await shot('topbar-icon-motion-night-light-off-held-1', panel, 0);
            }
            await must(`${name} runs the normal leave after the off drawing`,
                () => leave.timeline?.is_playing() && !leave.motion.holding);
            await must(`${name} copy fades while the slot closes`,
                () => leave.motion.area && leave.motion.area.opacity < 255 && width() < expanded);
            await must(`${name} removes the fade copy and the held slot`, () => !leaveOf(record) && !record.leave);
            await settleLayout();
            const departed = layout();

            await animate(false);
            set(true);
            await settleLayout();
            check(`top-bar icon motion: ${name} arrival equals static layout`, layout() === animatedLayout && !view.frame);
            set(false);
            await settleLayout();
            check(`top-bar icon motion: ${name} leave equals static layout`,
                layout() === departed && departed === initialLayout && !record.leave);
            await animate(true);
        }

        menu.open({animate: false});
        await must('Quick Settings is open', () => menu.isOpen && menu._boxPointer.mapped);
        await settleLayout();
        dnd(true);
        await must('DND on starts from bell-dot with Quick Settings open', () =>
            bellView.frame?.fromVariant === 'off-dot' && bellView.frame.to === 'on' && bellTextureHidden());
        await must('DND on paints a shrinking dot with Quick Settings open', shrinkingDot);
        await must('DND on hands back to bell-off with Quick Settings open', () =>
            menu.isOpen && !bellView.frame && file(bell._icon) === 'bell-off-symbolic.svg');
        dnd(false);
        await must('DND off starts toward bell-dot with Quick Settings open', () =>
            bellView.frame?.from === 'on' && bellView.frame.toVariant === 'off-dot' && bellTextureHidden());
        await must('DND off paints a zero radius before 220 ms with Quick Settings open', beforeDotGrowth);
        await must('DND off hands back to bell-dot with Quick Settings open', () =>
            menu.isOpen && !bellView.frame && file(bell._icon) === 'bell-dot-symbolic.svg');
        nightOn(true);
        setKeep(true);
        dnd(true);
        await must('the bell, Night Light and Keep awake animate with Quick Settings open', () =>
            menu.isOpen && bellView.frame?.to === 'on' && nightRecord.view.frame?.to === 'on' &&
            keepRecord.view.frame?.to === 'on' && arrivalOf(night._indicator)?.fadeIcon &&
            arrivalOf(keepRecord.icon)?.fadeIcon);
        menu.close({animate: false});
        await must('Quick Settings has closed', () => !menu.isOpen && !menu._boxPointer.mapped);
        await paintFrame();
        check('top-bar icon motion: closing Quick Settings preserves the running drawings',
            bellView.timeline?.is_playing() && nightRecord.view.timeline?.is_playing() &&
            keepRecord.view.timeline?.is_playing());
        await must('the open-menu motions finish', () => !bellView.frame && !nightRecord.view.frame &&
            !keepRecord.view.frame && !arrivalOf(night._indicator) && !arrivalOf(keepRecord.icon));
        nightOn(false);
        await must('Night Light off is held before disable', () => leaveOf(nightRecord)?.motion.holding);
        setKeep(false);
        await must('Keep awake off is held before disable', () => leaveOf(keepRecord)?.motion.holding);
        dnd(false);
        await must('the bell overlay and both leave copies are live before disable',
            () => bellView.frame && nightRecord.leave?.area && keepRecord.leave?.area);
        const copies = [nightRecord.leave.area, keepRecord.leave.area];
        const views = [...host._topBarRecords.values()].map(({view}) => view.wrapper);
        disabled = true;
        host.disable();
        await settleLayout();
        const panelTree = descendants(panel);
        check('top-bar icon motion: disable removes wrappers, claims and uiGroup copies',
            !bellView.timeline && views.every(wrapper => !panelTree.includes(wrapper)) &&
            copies.every(copy => !layoutManager.uiGroup.get_children().includes(copy)) &&
            ![...status._arrivals.values()].some(arrival => arrival.fadeIcon) &&
            ![...status._leaves.values()].some(leave => leave.motion) &&
            night._indicator.get_parent() === night && keep._icon.get_parent() === keep._indicator &&
            bell._icon.get_parent() === bell._panel);
        const errors = shellErrorLines(readShellLogSince(offset), /JS ERROR|CRITICAL/);
        const warnings = stageViewWarningsSince(offset, topBarStageViewWarning);
        check('top-bar icon motion: no Shell errors or panel stage-view warnings',
            !errors.length && !warnings.length, {errors, warnings});
    } finally {
        source?.destroy();
        menu.close({animate: false});
        desktop.set_boolean('enable-animations', false);
        night._proxy = nightProxy;
        nightTile.checked = initialNight;
        night._sync();
        if (keep && keepActive !== undefined) {
            keep._session.active = keepActive;
            keep._session.endTime = keepEnd;
            keep._session.resume();
        }
        restoreSetting(bellSettings, 'show-banners', savedBanners);
        if (disabled)
            host.enable();
        await restoreScale?.();
        for (const [i, [store, key]] of keys.entries())
            restoreSetting(store, key, saved[i]);
    }
}

export {topBarIconMotion};

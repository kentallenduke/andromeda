import Gio from 'gi://Gio';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {expectedTopBarHeights} from './topBarHeights.js';

// Uses only the probe's isolated settings profile; never the user's dconf.
export async function focusProbe(ext, check, {paintFrame, poll, shot, mode, wait}) {
    if (Main.sessionMode.currentMode !== 'user')
        return;
    const focus = await ext.stateObj.featureReady('focus');
    const qs = await ext.stateObj.featureReady('quick-settings');
    const settings = ext.stateObj._settings;
    const notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    const keys = ['focus-duration', 'focus-dnd', 'focus-pinned', 'focus-used', 'focus-end-time', 'focus-dnd-owned',
        'focus-pomodoro', 'focus-phase', 'focus-round', 'focus-phase-duration'];
    const saved = keys.map(key => settings.get_value(key));
    const banners = notifications.get_boolean('show-banners');
    const clock = focus.now;
    // Popups fade in: shoot only after the open transition settles, or the shot shows the desktop.
    const settled = async (name, actor) => {
        const painted = await poll(() => actor.mapped && actor.get_paint_opacity() === 255);
        check(`Focus: ${name} popup painted before its shot`, painted);
        if (!painted)
            return;
        await wait(600);
        await paintFrame();
        await paintFrame();
        await shot(name, actor, 8);
    };
    try {
        focus.finish();
        check('Focus: idle has no countdown source', !focus._sources.has('tick'));
        const menu = Main.panel.statusArea.quickSettings.menu;
        menu.open();
        check('Focus: registered detail page', await poll(() => qs._details._pages.has(focus._tile)));
        check('Focus: shade ready for detail input', await poll(() => menu.isOpen && menu.actor.mapped &&
            menu.actor.has_allocation() && !qs._details._isRevealing() && !qs._details._panelClosing));
        focus._tile.menu.open();
        check('Focus: page content and pin toggle allocated', await poll(() => {
            const pages = [...focus._views].filter(view => view._fromQS);
            const page = pages[0];
            return pages.length === 1 && focus._tile.menu.box.contains(page) &&
                focus._tile.menu.isOpen && qs._details._active?.item === focus._tile && page.mapped &&
                page._pinRow.has_allocation() && page._pinRow.height > 0 && page._entry.height > 0;
        }), {open: focus._tile.menu.isOpen, active: qs._details._active?.item === focus._tile,
            pages: [...focus._views].filter(view => view._fromQS).map(page => ({
                current: focus._tile.menu.box.contains(page), mapped: page.mapped,
                pinAllocated: page._pinRow.has_allocation(), pinHeight: page._pinRow.height,
                entryHeight: page._entry.height}))});
        const pageActor = focus._tile.menu.actor;
        const overlay = menu._overlay;
        check('Focus: QS page starts at the top of the overlay and fits it', await poll(() =>
            pageActor.mapped && pageActor.has_allocation() && !qs._details.transitioning &&
            pageActor.allocation.y1 === 0 && Math.abs(overlay.height - pageActor.height) <= 1),
            {pageY: pageActor.allocation.y1, overlayHeight: overlay.height, pageHeight: pageActor.height});
        if (mode === 'shots') {
            await settled('focus-quick-settings', [...focus._views].find(view => view._fromQS));
            menu.close({animate: false});
            focus.setPinned(true);
            focus._panel.menu.open();
            await settled('focus-popup', focus._panel.menu.actor);
            focus._panel.menu.close({animate: false});
        }
        focus.setPinned(false);
        check('Focus: pin hides inactive chip', !focus._panel.visible);
        notifications.set_boolean('show-banners', true);
        focus.editDnd(true);
        focus.start(true);
        check('Focus: start owns DND and closes shade', await poll(() => settings.get_boolean('focus-dnd-owned') &&
            !notifications.get_boolean('show-banners') && !Main.panel.statusArea.quickSettings.menu.isOpen));
        check('Focus: bell follows DND immediately', ext.stateObj._features.get('notifications')._icon.gicon.to_string().includes('bell-off'));
        await paintFrame();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const textScale = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).get_double('text-scaling-factor');
        const iconHeight = focus._icon.allocation.get_height();
        const button = focus._panel, ring = focus._ring;
        const node = button.get_theme_node();
        const paddingBox = [node.get_border_width(St.Side.LEFT), node.get_border_width(St.Side.TOP),
            button.allocation.get_width() - node.get_border_width(St.Side.RIGHT),
            button.allocation.get_height() - node.get_border_width(St.Side.BOTTOM)];
        const content = ring.get_parent().allocation;
        const {x1, y1, x2, y2} = ring.allocation;
        const ringBox = [x1 + content.x1, y1 + content.y1, x2 + content.x1, y2 + content.y1];
        const ringMatchesBubble = ringBox.every((edge, i) => Math.abs(edge - paddingBox[i]) <= 1);
        const ringInsideButton = button.get_transformed_extents().contains_rect(ring.get_transformed_extents());
        check('Focus: chip icon and ring follow the text scale', focus._icon.mapped && ring.mapped &&
            Math.abs(iconHeight - Math.round(16 * textScale * scale)) <= 1 &&
            ringMatchesBubble && ringInsideButton, {iconHeight, ringBox, paddingBox, ringInsideButton, scale, textScale});
        const bar = expectedTopBarHeights(settings);
        const pill = bar.compact
            ? Math.max(28 * scale, bar.highlight, Math.round(focus._icon.width + 8 * scale)) : Math.round(bar.highlight * 4 / 3 / scale) * scale;
        check('Focus: the chip is as wide as the other one-icon pills', Math.abs(paddingBox[2] - paddingBox[0] - pill) <= scale,
            {paddingBox, pill});
        if (mode === 'shots') await shot('focus-chip', focus._panel, 8);
        focus._panel.menu.open();
        await paintFrame();
        check('Focus: running bubble text is allocated', focus._bubble._countdown.height > 0);
        if (mode === 'shots') await settled('focus-running', focus._panel.menu.actor);
        focus._panel.menu.close({animate: false});
        const ended = focus.model.endTime;
        focus.now = focus.model.clock = () => ended;
        focus._tick();
        check('Focus: ending popup opens', await poll(() => focus._panel.menu.isOpen));
        await paintFrame();
        if (mode === 'shots') await settled('focus-ending', focus._panel.menu.actor);
        focus.extend();
        check('Focus: ending extension returns to active', focus.model.state === 'active');
        focus.finish();
        check('Focus: finish restores DND', notifications.get_boolean('show-banners') && !settings.get_boolean('focus-dnd-owned'));
        if (mode === 'shots') {
            focus._panel.menu.close({animate: false});
            await poll(() => !focus._panel.menu.actor.visible);
            focus.now = focus.model.clock = clock;
            focus.setPomodoro(true);
            focus.start();
            const roundEnd = focus.model.endTime;
            focus.now = focus.model.clock = () => roundEnd;
            focus._tick();
            if (await poll(() => focus._panel.menu.isOpen && focus.transition))
                await settled('focus-transition', focus._panel.menu.actor);
            else
                log('shot: focus-transition SKIP popup did not open');
            focus._panel.menu.close({animate: false});
            focus.finish();
        }
        const {focusWidgetProbe} = await import(`file://${ext.path}/tools/probe/focusWidget.js`);
        await focusWidgetProbe(ext, check, {paintFrame, poll, shot, mode, wait});
    } finally {
        focus.now = focus.model.clock = clock;
        focus.finish();
        keys.forEach((key, i) => settings.set_value(key, saved[i]));
        notifications.set_boolean('show-banners', banners);
        focus.model.resume(settings.get_int64('focus-end-time'), settings.get_int('focus-duration'), {
            ...focus._cycleOptions(), phase: settings.get_string('focus-phase'),
            round: settings.get_int('focus-round'), phaseDuration: settings.get_int('focus-phase-duration')});
        focus._tick();
        Main.panel.statusArea.quickSettings.menu.close({animate: false});
    }
}

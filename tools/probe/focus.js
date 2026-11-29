import Gio from 'gi://Gio';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Uses only the probe's isolated settings profile; never the user's dconf.
export async function focusProbe(ext, check, {paintFrame, poll, shot, mode}) {
    if (Main.sessionMode.currentMode !== 'user')
        return;
    const focus = await ext.stateObj.featureReady('focus');
    const qs = await ext.stateObj.featureReady('quick-settings');
    const settings = ext.stateObj._settings;
    const notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    const keys = ['focus-duration', 'focus-dnd', 'focus-pinned', 'focus-used', 'focus-end-time', 'focus-dnd-owned'];
    const saved = keys.map(key => settings.get_value(key));
    const banners = notifications.get_boolean('show-banners');
    const clock = focus.now;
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
        if (mode === 'shots') await shot('focus-quick-settings', Main.panel.statusArea.quickSettings.menu.actor, 8);
        focus.setPinned(false);
        check('Focus: pin hides inactive chip', !focus._panel.visible);
        notifications.set_boolean('show-banners', true);
        focus.editDnd(true);
        focus.start(true);
        check('Focus: start owns DND and closes shade', await poll(() => settings.get_boolean('focus-dnd-owned') &&
            !notifications.get_boolean('show-banners') && !Main.panel.statusArea.quickSettings.menu.isOpen));
        check('Focus: bell follows DND immediately', ext.stateObj._features.get('notifications')._icon.gicon.to_string().includes('bell-off'));
        focus._panel.menu.open();
        await paintFrame();
        check('Focus: running bubble text is allocated', focus._bubble._countdown.height > 0);
        if (mode === 'shots') await shot('focus-running', focus._panel.menu.actor, 8);
        focus._panel.menu.close({animate: false});
        const ended = focus.model.endTime;
        focus.now = focus.model.clock = () => ended;
        focus._tick();
        check('Focus: ending popup opens', await poll(() => focus._panel.menu.isOpen));
        await paintFrame();
        if (mode === 'shots') await shot('focus-ending', focus._panel.menu.actor, 8);
        focus.extend();
        check('Focus: ending extension returns to active', focus.model.state === 'active');
        focus.finish();
        check('Focus: finish restores DND', notifications.get_boolean('show-banners') && !settings.get_boolean('focus-dnd-owned'));
    } finally {
        focus.now = focus.model.clock = clock;
        focus.finish();
        keys.forEach((key, i) => settings.set_value(key, saved[i]));
        notifications.set_boolean('show-banners', banners);
        focus.model.resume(settings.get_int64('focus-end-time'), settings.get_int('focus-duration'));
        focus._tick();
        Main.panel.statusArea.quickSettings.menu.close({animate: false});
    }
}

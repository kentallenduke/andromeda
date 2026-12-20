import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {notificationRect, paintFrame, poll} from '../common.js';

async function checkSessionBannerEdge(check) {
    const tray = Main.messageTray;
    const session = Main.sessionMode;
    const hasNotifications = session.hasNotifications;
    const mode = session.currentMode;
    const source = new MessageTray.Source({title: 'Banner placement probe', iconName: 'mail-unread-symbolic'});
    Object.defineProperty(source.policy, 'showBanners', {value: true});
    const notification = new MessageTray.Notification({source, title: 'Banner placement probe', forFeedback: true});
    try {
        // Stock suppresses banners in unlock-dialog. Allow the fixture through
        // the normal tray path without changing the lock screen's policy.
        session.hasNotifications = true;
        tray.add(source);
        source.addNotification(notification);
        const shown = await poll(() => tray._notificationState === MessageTray.State.SHOWN &&
            tray._banner?.notification === notification && tray._banner.mapped, 3000);
        check(`${mode}: test banner is shown`, shown);
        if (!shown)
            return;
        await paintFrame();
        const bannerRect = notificationRect(tray._banner);
        const layout = Main.layoutManager;
        const area = layout.panelBox.visible ? layout.getWorkAreaForMonitor(layout.primaryIndex) : layout.primaryMonitor;
        const rtl = tray._bannerBin.text_direction === Clutter.TextDirection.RTL;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const expectedEdge = rtl ? area.x + 24 * scale : area.x + area.width - 24 * scale;
        const actualEdge = rtl ? bannerRect.x : bannerRect.right;
        check(`${mode}: banner sits 24 px from the ${rtl ? 'left' : 'right'} edge of the tray's area`,
            tray.bannerAlignment === Clutter.ActorAlign.END && Math.abs(actualEdge - expectedEdge) <= 1,
            {bannerRect, area, expectedEdge, scale, alignment: tray.bannerAlignment});
    } finally {
        session.hasNotifications = hasNotifications;
        source.destroy();
    }
}

export {checkSessionBannerEdge};

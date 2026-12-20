import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export const AXB35_POWER_UUID = 'axb35-power@kentallenduke.github.io';

// ChromeOS status area order, from right to left after Quick Settings.
// Stock indicators keep their relative order when Andromeda's buttons are gone.
const ORDER = ['notifications', 'magic-pointer', 'clipboard', 'axb35-power', 'system-tray',
    'keyboard', 'a11y', 'dwellClick', 'tote', 'agents', 'focus', 'media', 'screenSharing', 'screenRecording',
    'agent-control'];
const STOCK = ['keyboard', 'a11y', 'dwellClick', 'screenSharing', 'screenRecording'];

export function placeInStatusArea(button, role) {
    const container = button.container;
    const box = Main.panel._rightBox;
    if (container.get_parent() !== box)
        return;
    const firstPlacement = container._chromeosPanelRole !== role;
    container._chromeosPanelRole = role;
    const {statusArea} = Main.panel;
    const items = new Map(box.get_children().filter(child => child._chromeosPanelRole)
        .map(child => [child._chromeosPanelRole, child]));
    for (const name of STOCK) {
        const child = statusArea[name]?.container;
        if (child?.get_parent() === box)
            items.set(name, child);
    }

    // Stock re-appends its indicators on session mode changes. Repair the ranked order
    // outward from Quick Settings, leaving transient chips and other unranked children alone.
    const quickSettings = statusArea.quickSettings?.container;
    let anchor = quickSettings?.get_parent() === box ? quickSettings : null;
    for (const name of ORDER) {
        const item = items.get(name);
        if (!item)
            continue;
        const children = box.get_children();
        if (!anchor) {
            if (children.at(-1) !== item)
                box.set_child_above_sibling(item, null);
        } else if ((item === container && firstPlacement) || children.indexOf(item) > children.indexOf(anchor)) {
            box.set_child_below_sibling(item, anchor);
        }
        anchor = item;
    }
}

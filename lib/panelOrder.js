import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export const AXB35_POWER_UUID = 'axb35-power@kentallenduke.github.io';

// The status area, from right to left after Quick Settings: notifications, Focus, Glint,
// clipboard, AXB35 Power, system tray, Stash (tote) and media. Each feature places its button
// when it's added, so the order holds whichever features turn on first.
const ORDER = ['notifications', 'focus', 'magic-pointer', 'clipboard', 'axb35-power', 'system-tray', 'tote', 'media'];

export function placeInStatusArea(button, role) {
    const container = button.container;
    const box = Main.panel._rightBox;
    if (container.get_parent() !== box)
        return;
    container._chromeosPanelRole = role;
    const rank = ORDER.indexOf(role);
    const quickSettings = Main.panel.statusArea.quickSettings?.container;
    // Left of Quick Settings and of every item ranked to its right.
    const anchor = box.get_children().find(child => child !== container &&
        (child === quickSettings ||
            (child._chromeosPanelRole && ORDER.indexOf(child._chromeosPanelRole) < rank)));
    if (anchor)
        box.set_child_below_sibling(container, anchor);
    else
        box.set_child_above_sibling(container, null);
}

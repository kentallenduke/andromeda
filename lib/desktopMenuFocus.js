import Clutter from 'gi://Clutter';

const NAVIGATION_KEYS = [Clutter.KEY_Up, Clutter.KEY_Down, Clutter.KEY_Tab, Clutter.KEY_ISO_Left_Tab,
    Clutter.KEY_Home, Clutter.KEY_End, Clutter.KEY_KP_Up, Clutter.KEY_KP_Down,
    Clutter.KEY_KP_Home, Clutter.KEY_KP_End];

export function setDesktopMenuRowShape(row, first, last) {
    for (const [edge, enabled] of [['first', first], ['last', last]])
        row[enabled ? 'add_style_class_name' : 'remove_style_class_name'](`andromeda-desktop-rev2-${edge}`);
}

// PopupBaseMenuItem takes focus on hover too. Only keyboard navigation draws a ring.
export function trackDesktopMenuFocus(menu, owner = menu.actor) {
    menu.actor.connectObject('captured-event', (_actor, event) => {
        if (!menu.isOpen)
            return Clutter.EVENT_PROPAGATE;
        if (event.type() === Clutter.EventType.KEY_PRESS && NAVIGATION_KEYS.includes(event.get_key_symbol()))
            menu.actor.add_style_class_name('andromeda-desktop-keyfocus');
        else if ([Clutter.EventType.MOTION, Clutter.EventType.BUTTON_PRESS, Clutter.EventType.TOUCH_BEGIN]
            .includes(event.type()))
            menu.actor.remove_style_class_name('andromeda-desktop-keyfocus');
        return Clutter.EVENT_PROPAGATE;
    }, owner);
    menu.connectObject('open-state-changed', (_menu, open) => {
        if (open)
            menu.actor.remove_style_class_name('andromeda-desktop-keyfocus');
    }, owner);
}

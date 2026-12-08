import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {NotificationMessage} from 'resource:///org/gnome/shell/ui/messageList.js';

import {holdStable, stable} from './a11y.js';

let actionHook = null;
const overflowAreas = new WeakMap();

// Keep the wrappers independent so any of the features can be toggled first.
export function wrapNotificationAddAction(create) {
    const prototype = NotificationMessage.prototype;
    if (!actionHook) {
        const original = prototype._addAction;
        const hook = {original, add: original, wrappers: new Set()};
        hook.dispatch = function (action) {
            return hook.add.call(this, action);
        };
        prototype._addAction = hook.dispatch;
        actionHook = hook;
    }
    const hook = actionHook;
    const rebuild = () => {
        hook.add = [...hook.wrappers].reduce((add, wrap) => wrap(add), hook.original);
    };
    hook.wrappers.add(create);
    rebuild();
    return () => {
        if (!hook.wrappers.delete(create))
            return;
        rebuild();
        if (!hook.wrappers.size) {
            if (prototype._addAction === hook.dispatch)
                prototype._addAction = hook.original;
            actionHook = null;
        }
    };
}

export function removeEmptyNotificationButtonRow(message) {
    const row = message._buttonBox;
    if (!row || overflowAreas.has(message) || row.get_n_children())
        return;

    const releaseBin = holdStable(message._actionBin);
    global.focus_manager.remove_group(row);
    message._buttonBox = null;
    message.setActionArea(null);
    row.destroy();
    releaseBin();
}

export function addOverflowButton(message, action, {position}) {
    const stockRow = message._buttonBox;
    let area = overflowAreas.get(message);
    if (!area) {
        const releaseBin = holdStable(message._actionBin);
        const releaseRow = holdStable(stockRow);
        const stack = stable(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true}));
        area = {stack, count: 0, afterCopyRow: null, releaseBin, releaseRow};
        overflowAreas.set(message, area);
        message._actionBin.set_child(null);
        stack.add_child(stockRow);
        message.setActionArea(stack);
    }

    const row = stable(new St.BoxLayout({
        style_class: 'notification-buttons-bin', x_align: Clutter.ActorAlign.END,
    }));
    let button = message._actions.get(action);
    if (button) {
        stockRow.remove_child(button);
    } else {
        button = new St.Button({style_class: 'notification-button', label: action.label});
        button.connect('clicked', () => action.activate());
        message._actions.set(action, button);
    }
    row.add_child(button);
    if (position === 'after-copy') {
        area.afterCopyRow = row;
        area.stack.insert_child_below(row, stockRow);
    } else if (position === 'start') {
        area.stack.insert_child_below(row, area.afterCopyRow ?? stockRow);
    } else {
        area.stack.add_child(row);
    }
    area.count++;
    global.focus_manager.add_group(row);
    message.notification.connectObject('action-removed', (_notification, removed) => {
        if (removed !== action)
            return;
        if (area.afterCopyRow === row)
            area.afterCopyRow = null;
        global.focus_manager.remove_group(row);
        if (--area.count === 0) {
            // Release the holds while both actors are alive: an empty stock row is destroyed below.
            area.releaseRow();
            area.releaseBin();
            area.stack.remove_child(stockRow);
            overflowAreas.delete(message);
            if (stockRow.get_n_children())
                message.setActionArea(stockRow);
            else
                removeEmptyNotificationButtonRow(message);
            area.stack.destroy();
        } else {
            row.destroy();
        }
    }, row);
    return button;
}

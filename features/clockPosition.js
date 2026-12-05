import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {createClockView, fullDateText} from '../lib/clockFormat.js';
import {addTopBarTooltip, removeTopBarTooltip} from '../lib/topBarTooltips.js';

// Moves the date and time to the far left of the top bar and gives it the ChromeOS
// format. Also runs on the lock and login screens, where the panel lays itself out
// again on every session mode change.
export class ClockPositionFeature {
    constructor(_extension, settings) {
        this._settings = settings;
    }

    enable() {
        this._dateMenu = Main.panel.statusArea.dateMenu;
        this._container = this._dateMenu.container;
        this._parent = this._container.get_parent();
        this._index = this._parent.get_children().indexOf(this._container);
        this._containerInput = {reactive: this._container.reactive, track_hover: this._container.track_hover};
        addTopBarTooltip(this._container, fullDateText, {wrap: true});
        // Keep the clock pill close to the adjacent workspace indicator.
        this._dateMenu.add_style_class_name('chromeos-clock-left');
        Main.panel.statusArea.activities?.add_style_class_name('chromeos-clock-left-activities');
        this._buildClock();
        // Panel connects first, so this runs after it has put the clock back.
        Main.sessionMode.connectObject('updated', () => this._place(), this);
        this._place();
    }

    _place() {
        this._container.get_parent()?.remove_child(this._container);
        Main.panel._leftBox.insert_child_at_index(this._container, 0);
        // The lock screen has no panel clock of its own; show ours there too, like ChromeOS,
        // but without the calendar menu, which would show events and notifications.
        this._container.visible = true;
        const restricted = Main.sessionMode.isLocked || Main.sessionMode.isGreeter;
        this._dateMenu.reactive = this._dateMenu.can_focus = !restricted;
        // The bin can hover on the lock and login screens while the calendar
        // button inside it stays insensitive.
        this._container.set(restricted ? {reactive: true, track_hover: true} : this._containerInput);
    }

    _buildClock() {
        const display = this._dateMenu._clockDisplay;
        const {box, time} = createClockView(this._settings, this._dateMenu);
        this._clockBox = box;
        display.get_parent().insert_child_above(box, display);
        display.hide();
        this._dateMenu.label_actor = time;
    }

    disable() {
        Main.sessionMode.disconnectObject(this);
        removeTopBarTooltip(this._container);
        this._container.set(this._containerInput);
        this._dateMenu.reactive = this._dateMenu.can_focus = true;
        this._dateMenu._clockDisplay.show();
        this._dateMenu.label_actor = this._dateMenu._clockDisplay;
        this._clockBox.destroy();
        this._dateMenu.remove_style_class_name('chromeos-clock-left');
        Main.panel.statusArea.activities?.remove_style_class_name('chromeos-clock-left-activities');
        this._container.get_parent()?.remove_child(this._container);
        this._parent.insert_child_at_index(this._container,
            Math.min(this._index, this._parent.get_n_children()));
        // Match the stock layout for the current mode (the lock screen has no clock).
        const {left, center, right} = Main.sessionMode.panel;
        this._container.visible = [...left, ...center, ...right].includes('dateMenu');
        for (const field of Object.keys(this))
            this[field] = null;
    }
}

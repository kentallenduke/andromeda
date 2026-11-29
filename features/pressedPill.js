import Clutter from 'gi://Clutter';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

import {watchPanelMenuManagers} from '../lib/panelMenus.js';

// ChromeOS marks the shelf button whose bubble is open by filling its pill and inverting its
// icon. The look itself lives in stylesheet.css under .chromeos-pressed-pill.
export class PressedPillFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._enabled = true;
        this._managers = new Map();
        this._watchManager(Main.panel.menuManager, true);
        this._unwatchManagers = watchPanelMenuManagers((manager, added) => this._watchManager(manager, added));
        // A modal grab dispatches inside the popup subtree, bypassing the stage's
        // captured-event signal. Filters run before that dispatch (also over clients).
        this._eventFilter = Clutter.Event.add_filter(null, event => this._switchOnPress(event));
        Main.panel.add_style_class_name('chromeos-pressed-pill');

        // Stock panel hover switching can leave Activities' dummy menu holding a grab.
        // Release it when toggling the overview so workspace swipes keep working.
        const closeDummyMenu = () => {
            const menu = Main.panel.menuManager.activeMenu;
            if (menu instanceof PopupMenu.PopupDummyMenu && menu.isOpen)
                menu.close();
        };
        Main.overview.connectObject('showing', closeDummyMenu,
            'hiding', closeDummyMenu, this);
    }

    _watchManager(manager, added) {
        if (!added) {
            this._managers.get(manager)?.clear();
            this._managers.delete(manager);
            return;
        }
        if (this._managers.has(manager))
            return;
        const injections = new InjectionManager();
        const feature = this;
        // Shell 51's MotionController uses an arrow callback that looks this
        // method up at dispatch. Keep normal _changeMenu calls stock for key focus.
        const method = typeof manager._checkHoveredMenu === 'function'
            ? '_checkHoveredMenu' : '_onMenuSourceEnter';
        injections.overrideMethod(manager, method, original => function (...args) {
            if (!feature._enabled || !feature._managers.has(manager))
                return original.apply(this, args);
            return Clutter.EVENT_PROPAGATE;
        });
        injections.overrideMethod(manager, '_changeMenu', original => function (menu, ...args) {
            if (!feature._enabled || !feature._managers.has(manager) || !(menu instanceof PopupMenu.PopupDummyMenu))
                return original.call(this, menu, ...args);
            // Keyboard focus can also reach Activities (or another action-only
            // button). Leave focus on its source without ever opening a dummy grab.
            for (const current of feature._managers.keys())
                current.activeMenu?.close({animate: false});
            menu.sourceActor.grab_key_focus();
        });
        this._managers.set(manager, injections);
    }

    _switchOnPress(event) {
        if (!this._enabled)
            return Clutter.EVENT_PROPAGATE;
        const press = event.type() === Clutter.EventType.TOUCH_BEGIN ||
            event.type() === Clutter.EventType.BUTTON_PRESS && event.get_button() === Clutter.BUTTON_PRIMARY;
        if (!press || global.stage.get_grab_actor() === Main.screenshotUI)
            return Clutter.EVENT_PROPAGATE;
        const active = [...this._managers.keys()].filter(manager => manager.activeMenu?.isOpen);
        if (!active.length)
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = event.get_coords();
        // The modal grab's event actor can be the open popup. Pick the real
        // source under the press so one click can switch to a different button.
        let actor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
        if (actor === Main.panel) {
            const pixelShift = this._extension._features.get('burn-in-shift');
            actor = pixelShift?.cornerButtonAt(x, y) ?? actor;
        }
        if (!actor || !Main.panel.contains(actor))
            return Clutter.EVENT_PROPAGATE;
        for (const manager of this._managers.keys()) {
            const menu = manager._findMenuForSource(actor);
            if (!menu)
                continue;
            if (menu === manager.activeMenu || !menu.sourceActor.reactive)
                return Clutter.EVENT_PROPAGATE;
            // Compound panel buttons route the original press themselves (for
            // example, a desk arrow switches without opening its name menu).
            if (menu.sourceActor._andromedaPanelPress) {
                for (const current of active)
                    current.activeMenu?.close({animate: false});
                return menu.sourceActor._andromedaPanelPress(event);
            }
            // Toggle Activities directly: opening its dummy menu would acquire
            // a stray POPUP grab, and the old grab can swallow its own click.
            if (menu instanceof PopupMenu.PopupDummyMenu) {
                for (const current of active)
                    current.activeMenu?.close({animate: false});
                if (menu === Main.panel.statusArea.activities?.menu) {
                    if (Main.overview.shouldToggleByCornerOrButton())
                        Main.overview.toggle();
                    return Clutter.EVENT_STOP;
                }
                // Other action-only sources, such as Glint, handle the original
                // press themselves after the old grab has been released.
                return Clutter.EVENT_PROPAGATE;
            }
            for (const current of active) {
                if (current !== manager)
                    current.activeMenu?.close({animate: false});
            }
            manager._changeMenu(menu);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    disable() {
        this._enabled = false;
        Clutter.Event.remove_filter(this._eventFilter);
        this._eventFilter = null;
        this._unwatchManagers();
        for (const injections of this._managers.values())
            injections.clear();
        this._managers.clear();
        Main.overview.disconnectObject(this);
        Main.panel.remove_style_class_name('chromeos-pressed-pill');
    }
}

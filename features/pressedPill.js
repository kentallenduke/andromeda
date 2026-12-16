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
        // stock: ui/popupMenu.js PopupMenuManager
        injections.overrideMethod(manager, '_checkHoveredMenu', original => function (...args) {
            if (!feature._enabled || !feature._managers.has(manager))
                return original.apply(this, args);
            return Clutter.EVENT_PROPAGATE;
        });
        // stock: ui/popupMenu.js PopupMenuManager
        injections.overrideMethod(manager, '_changeMenu', original => function (menu, ...args) {
            if (!feature._enabled || !feature._managers.has(manager))
                return original.call(this, menu, ...args);
            if (!(menu instanceof PopupMenu.PopupDummyMenu))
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
        const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
        const pixelShift = picked === Main.panel && event.type() === Clutter.EventType.BUTTON_PRESS
            ? this._extension._features.get('burn-in-shift') : null;
        const target = pixelShift?.edgeTargetAt(x, y);
        const actor = target?.actor ?? picked;
        const coords = target ? [target.x, target.y] : null;
        if (!actor || !Main.panel.contains(actor))
            return Clutter.EVENT_PROPAGATE;
        for (const manager of this._managers.keys()) {
            const menu = manager._findMenuForSource(actor);
            if (!menu)
                continue;
            const source = menu.sourceActor;
            const isActive = menu === manager.activeMenu;
            if ((isActive && !coords) || !source.reactive || (coords && !source.mapped))
                return Clutter.EVENT_PROPAGATE;
            // Compound panel buttons route the original press themselves (for
            // example, a desk arrow switches without opening its name menu).
            if (source._andromedaPanelPress) {
                for (const current of active) {
                    if (!isActive || current.activeMenu !== menu)
                        current.activeMenu?.close({animate: false});
                }
                return source._andromedaPanelPress(event, coords);
            }
            const button = coords && pixelShift.findInnerButton(actor, source);
            if (button || menu instanceof PopupMenu.PopupDummyMenu) {
                for (const current of active)
                    current.activeMenu?.close({animate: false});
                if (button) {
                    button.emit('clicked', Clutter.BUTTON_PRIMARY);
                    return Clutter.EVENT_STOP;
                }
                // Toggle Activities directly to avoid acquiring a dummy POPUP grab.
                if (menu === Main.panel.statusArea.activities?.menu) {
                    if (Main.overview.shouldToggleByCornerOrButton())
                        Main.overview.toggle();
                    return Clutter.EVENT_STOP;
                }
                // A mapped edge press still needs to reach the action's source.
                return coords ? source.emit('button-press-event', event) : Clutter.EVENT_PROPAGATE;
            }
            if (isActive)
                return Clutter.EVENT_PROPAGATE;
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

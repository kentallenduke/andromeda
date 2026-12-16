import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isUserSession} from './sessionMode.js';
// Use stock's BEFORE_REDRAW queue even when the actor is hidden.
export function queueMappedDeferredWork(actor, workId) {
    if (!actor || !workId)
        return;
    const mapped = Object.getOwnPropertyDescriptor(actor, 'mapped');
    Object.defineProperty(actor, 'mapped', {value: true, configurable: true});
    try {
        Main.queueDeferredWork(workId);
    } finally {
        if (mapped)
            Object.defineProperty(actor, 'mapped', mapped);
        else
            delete actor.mapped;
    }
}

// Leave LayoutManager._doStartupAnimation's finally block in charge of completion,
// cover/system-background destruction and the single startup-complete emission.
export class DesktopStartup {
    constructor() {
        this._enabled = false;
    }

    enable() {
        const layout = Main.layoutManager;
        if (!layout._startingUp || !isUserSession(Main.sessionMode))
            return;
        this._enabled = true;
        this._injections = new InjectionManager();
        this._methods = [];
        const startup = this;
        const controls = Main.overview._overview.controls;
        const dash = controls.dash;
        const appDisplay = controls._appDisplay;
        queueMappedDeferredWork(dash?._box, dash?._workId);
        queueMappedDeferredWork(appDisplay, appDisplay?._redisplayWorkId);
        const normalize = () => {
            if (!startup._enabled)
                return;
            // An already-entered stock prepare may resume after enable's imports.
            // These transform/opacity notifications never change actor allocations.
            if (layout.uiGroup.scale_x !== 1)
                layout.uiGroup.scale_x = 1;
            if (layout.uiGroup.scale_y !== 1)
                layout.uiGroup.scale_y = 1;
            if (layout.uiGroup.opacity !== 255)
                layout.uiGroup.opacity = 255;
        };
        layout.uiGroup.connectObject('notify::scale-x', normalize,
            'notify::scale-y', normalize, 'notify::opacity', normalize, this);
        // stock: ui/layout.js LayoutManager
        this._patch(layout, '_prepareStartupAnimation', original => async function (...args) {
            if (!startup._enabled)
                return original.apply(this, args);
            await this._ensurePrimaryMonitor();
            if (!startup._enabled)
                return original.apply(this, args);
            // Stock completion only destroys this token. Keep it hidden and detached:
            // an unsized input cover must never enter the stage between layout passes.
            this._coverPane = new Clutter.Actor({name: 'andromeda-startup-completion',
                visible: false, width: global.screen_width, height: global.screen_height});
            this._updateRegions();
            this.keyboardBox.hide();
            await this._updateBackgrounds();
            if (startup._enabled)
                startup._finishFrame();
            this.emit('startup-prepared');
        });
        // stock: ui/layout.js LayoutManager
        this._patch(layout, '_startupAnimationSession', original => async function (...args) {
            if (!startup._enabled)
                return original.apply(this, args);
            startup._finishFrame();
        });
        // stock: ui/layout.js LayoutManager
        this._patch(layout, '_showSecondaryBackgrounds', original => function (...args) {
            if (!startup._enabled)
                return original.apply(this, args);
            for (const manager of this._bgManagers) {
                manager.backgroundActor.remove_transition('opacity');
                manager.backgroundActor.set({visible: true, opacity: 255});
            }
        });
        // stock: ui/overviewControls.js ControlsManager
        this._patch(controls, 'runStartupAnimation', original => async function (...args) {
            if (!startup._enabled)
                return original.apply(this, args);
            startup._finishFrame();
        });
        // After _finishFrame releases ensureAllocation(), stock reads the hidden search
        // bin's transformed position (NaN while unallocated) for its fall-in offset.
        // stock: gi://St Bin
        this._patch(controls._searchEntryBin, 'get_transformed_position', original => function (...args) {
            const position = original.apply(this, args);
            return startup._enabled && position.some(value => !Number.isFinite(value))
                ? [0, Main.layoutManager.primaryMonitor?.y ?? 0] : position;
        });
        // A late enable can land inside ControlsManager.runStartupAnimation's await
        // ensureAllocation(). Its remaining eases must resolve without animating too.
        for (const [actor, method] of [[layout.uiGroup, 'easeAsync'], [controls, 'easeAsync'],
            [controls._searchEntryBin, 'easeAsync'], [controls.dash, 'easeAsync']]) {
            // stock: gi://Clutter Actor
            this._patch(actor, method, original => function (params) {
                return original.call(this, startup._enabled ? {...params, duration: 0, delay: 0} : params);
            });
        }
        layout.connectObject('startup-complete', () => {
            this._finishFrame();
            this.disable();
        }, this);
        this._finishFrame();
    }

    _patch(target, name, create) {
        this._methods.push([target, name, Object.getOwnPropertyDescriptor(target, name)]);
        this._injections.overrideMethod(target, name, create);
    }

    _finishFrame() {
        const {uiGroup} = Main.layoutManager;
        const controls = Main.overview._overview.controls;
        // Removing an easeAsync transition rejects its promise; stock catches it or
        // uses allSettled. No second startup coroutine or completion call is needed.
        for (const actor of [uiGroup, controls, controls._searchEntryBin, controls.dash])
            actor.remove_all_transitions();
        controls._stateAdjustment.remove_transition('value');
        uiGroup.set({scale_x: 1, scale_y: 1, opacity: 255});
        controls.set({opacity: 255});
        controls._searchEntryBin.translation_y = controls.dash.translation_y = 0;
        const settings = St.Settings.get();
        settings.inhibit_animations();
        try {
            Main.overview.hide();
        } finally {
            settings.uninhibit_animations();
        }
        // A late enable can land inside ControlsManager.runStartupAnimation's
        // `await ensureAllocation()`. The hidden overview is never allocated again,
        // so that promise (and stock startup completion) would wait forever.
        const layout = controls.layout_manager;
        for (const resolve of layout._postAllocationCallbacks?.splice(0) ?? [])
            resolve();
        Main.panel.style = null;
    }

    disable() {
        this._enabled = false;
        Main.layoutManager.disconnectObject(this);
        Main.layoutManager.uiGroup.disconnectObject(this);
        this._injections?.clear();
        for (const [target, name, descriptor] of this._methods ?? []) {
            if (descriptor)
                Object.defineProperty(target, name, descriptor);
            else
                delete target[name];
        }
        this._methods = [];
    }
}

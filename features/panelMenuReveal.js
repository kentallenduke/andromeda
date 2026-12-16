import St from '../lib/st.js';

import {PopupAnimation} from 'resource:///org/gnome/shell/ui/boxpointer.js';
import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {PowerSaverWatch} from '../lib/powerSaver.js';
import {ShadeReveal, getShadeReveal, setPullProvider, withPopupAnimation} from '../lib/shadeReveal.js';
import {ShadowPreparation} from '../lib/shadowPreparation.js';
import {POPUP_SHADOW, retainShadowCache} from '../lib/softShadow.js';
import {hasMenuSource, isForeignMenu} from '../lib/menuOwner.js';

export class PanelMenuRevealFeature {
    constructor() {
        this._shadowPreparations = [];
    }

    enable() {
        this._enabled = true;
        this._releaseShadowCache = retainShadowCache();
        // Quick Settings and the date menu have different CSS corner radii.
        for (const radius of [36, 28])
            this._shadowPreparations.push(new ShadowPreparation(POPUP_SHADOW[0].blur, radius));
        this._reveals = new Map();
        this._failed = new WeakSet();
        this._settings = St.Settings.get();
        this._settings.connectObject('notify::enable-animations', () => this._checkMotion(),
            'notify::reduced-motion', () => this._checkMotion(), this);
        this._power = new PowerSaverWatch(() => this._checkMotion());
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._themeContext.connectObject('notify::scale-factor', () => this._settle(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this._settle(), this);
        this._hooks = [];
        for (const method of ['open', 'close', 'emit']) {
            const prototype = PopupMenu.PopupMenu.prototype;
            const descriptor = Object.getOwnPropertyDescriptor(prototype, method);
            const original = prototype[method];
            const feature = this;
            const wrapped = function (...args) {
                // Stock and extensions bind methods. A retained wrapper must
                // delegate even when another extension has since patched over it.
                if (!feature._enabled || getShadeReveal(this)?._callingOriginal)
                    return original.apply(this, args);
                if (method === 'emit') {
                    // A foreign open() may replace rather than call super.open().
                    // Its public state signal also catches stock methods bound
                    // before enable. Never duplicate that extension's open call.
                    let reveal = getShadeReveal(this);
                    const opening = args[0] === 'open-state-changed' && args[1];
                    const discovering = opening && !reveal;
                    if (discovering)
                        reveal = feature._prepare(this, true).reveal;
                    const external = opening && reveal && (discovering || reveal.running || reveal.progress === 0) &&
                        feature._hasPanelSource(this);
                    if (external)
                        reveal.target = 1;
                    const result = original.apply(this, args);
                    if (external && reveal.target === 1)
                        reveal.observeOpen();
                    return result;
                }
                return feature._dispatch(this, method, args, original);
            };
            this._hooks.push({prototype, method, descriptor, wrapped});
            prototype[method] = wrapped;
        }
        // Already-open menus keep their settled appearance. Their first close
        // takes the same lazy path; no actor tree or menu-manager polling needed.
        setPullProvider(menu => this._prepare(menu).reveal ?? null);
    }

    _motion() {
        return this._enabled && this._settings.enable_animations &&
            this._settings.reducedMotion !== St.ReducedMotion.REDUCE &&
            !this._power.active && adjustAnimationTime(300) > 0;
    }

    _prepare(menu, observing = false) {
        let reveal = getShadeReveal(menu);
        try {
            // A menu destroyed after its source (taskbar menus wait for a
            // paint) closes once more; its disposed source can't be touched.
            if (!(menu instanceof PopupMenu.PopupMenu) || !this._hasPanelSource(menu) || this._failed.has(menu))
                return {};
            if (reveal && !reveal.matches(menu)) {
                reveal.destroy();
                reveal = null;
            }
            if (!reveal && !observing && !this._motion())
                return {animation: PopupAnimation.NONE};
            const pointer = menu._boxPointer;
            if (!(menu.box instanceof St.Widget) || !menu.actor || !pointer?.bin ||
                !menu.actor.contains(menu.box))
                return {};
            // BoxPointer paints its border/background separately from bin.
            // Preserve the entire pointer's fade when that surface is painted.
            if (!this._compatible(menu)) {
                reveal?.destroy();
                return {animation: PopupAnimation.FADE};
            }
            if (!reveal) {
                reveal = new ShadeReveal(menu, () => this._motion(), failed => {
                    this._reveals.delete(menu);
                    if (failed)
                        this._failed.add(menu);
                }, () => this._enabled && this._compatible(menu), isForeignMenu(menu));
                this._reveals.set(menu, reveal);
                reveal.enable();
            }
            return {reveal};
        } catch (error) {
            reveal?.destroy(false, true);
            this._failed.add(menu);
            logError(error);
            return {};
        }
    }

    _dispatch(menu, method, args, original) {
        const {reveal, animation} = this._prepare(menu);
        if (!reveal)
            return original.apply(menu, withPopupAnimation(args, animation));
        // Pass THIS invocation's original, rather than reentering an extension's
        // own override that called super.open(). Future calls use instance hooks.
        return reveal.dispatch(method, args, original);
    }

    _hasPanelSource(menu) {
        const {dateMenu, quickSettings} = Main.panel.statusArea ?? {};
        return hasMenuSource(menu) &&
            (Main.panel.contains(menu.sourceActor) || menu === dateMenu?.menu ||
                menu === quickSettings?.menu);
    }

    _compatible(menu) {
        if (!this._hasPanelSource(menu))
            return false;
        const node = menu._boxPointer.get_theme_node();
        const [background, color] = node.lookup_color('-arrow-background-color', false);
        // A nonzero rise alone doesn't paint an arrow (stock themes use it as
        // spacing). _drawBorder only paints a fill or a nonzero-width stroke.
        return node.get_length('-arrow-border-width') === 0 && !(background && color.alpha > 0);
    }

    _checkMotion() {
        for (const reveal of this._reveals.values())
            reveal.checkMotion();
    }

    _settle() {
        // Monitor/scale signals may run during layout. Finish in the controller's idle.
        for (const reveal of this._reveals.values()) {
            if (reveal.running)
                reveal._defer(() => reveal._finish(reveal.target));
        }
    }

    disable() {
        this._enabled = false;
        setPullProvider(null);
        for (const {prototype, method, descriptor, wrapped} of this._hooks ?? []) {
            if (prototype[method] !== wrapped)
                continue;
            if (descriptor)
                Object.defineProperty(prototype, method, descriptor);
            else
                delete prototype[method];
        }
        for (const reveal of [...(this._reveals?.values() ?? [])])
            reveal.destroy();
        this._reveals?.clear();
        for (const preparation of this._shadowPreparations)
            preparation.destroy();
        this._shadowPreparations.length = 0;
        this._releaseShadowCache?.();
        this._releaseShadowCache = null;
        this._hooks = [];
        this._settings?.disconnectObject(this);
        this._themeContext?.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._power?.destroy();
        this._power = null;
    }
}

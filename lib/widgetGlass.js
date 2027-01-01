import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as darkGlass from './darkGlass.js';
import {isLightShell} from './shellStyle.js';
import {glassFor, registerGlassProvider, unregisterGlassProvider} from './glassRegistration.js';
import {WallpaperGlass} from './wallpaperGlass.js';

const KEY = 'widget-glass-enabled';
const ON_GLASS = 'andromeda-widget-on-glass';
// Widgets that draw their card themselves, and its corner radius. Clocks, weather, photos and toys have a shape or a
// picture of their own instead of a card, and stay as they are.
const DRAWN_CARDS = {
    'andromeda-widget-battery': 28, 'andromeda-widget-calendar-view': 28,
    'andromeda-widget-disk-space': 32, 'andromeda-widget-system-monitor': 32, 'andromeda-widget-network-monitor': 32,
};
const CARD = /^andromeda-(widget|widget-local|widget-surface|declarative|declarative-fill-\w+)$/;

const classesOf = actor => (actor.get_style_class_name() ?? '').split(/\s+/);

// The style of the plate that replaces a widget's card, or null for a widget without one.
function plateStyle(content) {
    const classes = classesOf(content);
    const drawn = classes.find(name => name in DRAWN_CARDS);
    if (drawn)
        return {classes: 'andromeda-widget andromeda-widget-local', style: `margin: 0; padding: 0; border-radius: ${DRAWN_CARDS[drawn]}px;`};
    if (classes.includes('andromeda-widget-photos') ||
        !classes.includes('andromeda-widget-local') && !classes.includes('andromeda-widget-surface'))
        return null;
    return {classes: classes.filter(name => CARD.test(name)).join(' '), style: 'margin: 0; padding: 0;'};
}

// Desktop widgets on glass (spec 136 Rev 22). `widgets` returns the desktop's widget actors.
export class WidgetGlass {
    constructor(settings, group, widgets, changed) {
        this._settings = settings;
        this._widgets = widgets;
        this._changed = changed;
        this._monitorIndex = -1;
        this.darkGlass = false;
        this._active = false;
        this._plates = new Map();
        this._provider = null;
        this._wallpaper = new WallpaperGlass({surfaces: true});
        group.add_child(this._wallpaper);
        settings.connectObject(`changed::${KEY}`, () => this._syncEnabled(), this);
        this._syncEnabled();
    }

    setMonitor(monitor) {
        this._wallpaper.setMonitor(monitor);
        this._monitorIndex = monitor.index;
        this._syncTone();
    }

    _syncTone() {
        const dark = this._active && darkGlass.isDark(this._monitorIndex);
        this._wallpaper.dark = !isLightShell() || dark;
        if (dark === this.darkGlass)
            return;
        this.darkGlass = dark;
        for (const actor of this._plates.keys())
            this._syncClass(actor, dark);
        this._changed();
    }

    _syncClass(actor, dark) {
        const name = darkGlass.DARK_GLASS_CLASS;
        if (actor.has_style_class_name(name) !== dark)
            actor[dark ? 'add_style_class_name' : 'remove_style_class_name'](name);
    }

    _syncEnabled() {
        const enabled = this._settings.get_boolean(KEY);
        if (enabled === !!this._provider)
            return;
        if (enabled) {
            this._provider = registerGlassProvider(update => {
                update(this._wallpaper, () => this._wallpaper.config(active => {
                    this._active = active;
                    if (active)
                        darkGlass.subscribe(this, this._settings, () => this._syncTone());
                    else
                        darkGlass.unsubscribe(this);
                    this._syncAll();
                    if (!active)
                        this._syncTone();
                }));
            });
        } else {
            const provider = this._provider;
            this._provider = null;
            unregisterGlassProvider(provider);
        }
        // With glass already running, the wallpaper was attached before the provider was known here.
        this._syncAll();
    }

    _syncAll() {
        for (const actor of this._widgets())
            this.sync(actor);
    }

    // Call it for a new widget once it is on the stage. A note pinned above windows has more than the wallpaper behind it.
    sync(actor, pinned = !!actor._pinnedChrome) {
        const update = this._provider?.update;
        const colored = update && actor.item.kind === 'note' && actor._content.style;
        const wanted = update && !pinned && !colored && glassFor(this._wallpaper) && plateStyle(actor._content);
        const plate = this._plates.get(actor);
        if (!wanted) {
            plate?.get_parent().destroy();
            return;
        }
        if (plate)
            return;
        const {classes, style} = wanted;
        const next = new St.Widget({style_class: classes, style, x_expand: true, y_expand: true});
        // Between the hover ring and the widget, in a box so that the rules for the widget itself don't match it.
        const box = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
        box.add_child(next);
        actor._glassPlate = box; // The item allocates its children itself.
        actor.insert_child_below(box, actor._content);
        actor.add_style_class_name(ON_GLASS);
        this._plates.set(actor, next);
        this._syncClass(actor, this.darkGlass);
        // A widget from a provider can change the color of its card.
        actor._content.connectObject('notify::style-class', () => {
            next.style_class = [plateStyle(actor._content)?.classes ?? classes,
                ...classesOf(next).filter(name => name === 'andromeda-glass')].join(' ');
        }, next);
        next.connect('destroy', () => {
            this._plates.delete(actor);
            actor._glassPlate = null;
            actor._content?.disconnectObject(next);
            this._syncClass(actor, false);
            actor.remove_style_class_name(ON_GLASS);
        });
        update(next, () => ({sources: [{actor: next}], text: actor._content, backdrop: () => glassFor(this._wallpaper)?.picture ?? null}));
    }

    destroy() {
        this._settings.disconnectObject(this);
        const provider = this._provider;
        this._provider = null;
        if (provider)
            unregisterGlassProvider(provider);
        for (const plate of [...this._plates.values()])
            plate.get_parent().destroy();
        this._wallpaper.destroy();
    }
}

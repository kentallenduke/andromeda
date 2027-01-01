import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import St from '../../lib/st.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isDisposed} from '../../lib/a11y.js';
import {glassFor, registerGlassProvider, unregisterGlassProvider} from '../../lib/glassRegistration.js';
import {pickerChrome, pickerPlacement, pickerRing} from '../../lib/screenCapture.js';

const scale = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;

function plain(params) {
    const actor = new St.Widget({layout_manager: new Clutter.FixedLayout(), ...params});
    actor.add_accessible_state(Atk.StateType.HORIZONTAL);
    return actor;
}

// The names, the glass and the selection around stock's window previews in Window mode. The whole screen behind them is
// always frosted: Liquid glass is clear enough to read through, so only the frame around the selected window bends.
export class WindowPicker {
    constructor(ui) {
        this._ui = ui;
        this._monitors = new Map();
        this._glass = registerGlassProvider(update => {
            for (const [selector, {frame}] of this._monitors)
                this._registerGlass(update, selector, frame);
        });
    }

    _registerGlass(update, selector, frame) {
        update(selector, () => ({sources: [{actor: selector, edge: false}], frosted: true,
            clip: () => ({x1: 0, y1: 0, x2: selector.width, y2: selector.height})}));
        update(frame, () => ({sources: [{actor: frame}]}));
    }

    _monitor(selector) {
        let monitor = this._monitors.get(selector);
        if (monitor)
            return monitor;
        const layer = plain({x_expand: true, y_expand: true});
        // Glass on the frosted backdrop has nothing to bend, so the frame looks at the sharp screen again.
        const peek = new Clutter.Actor({layout_manager: new Clutter.FixedLayout(), clip_to_allocation: true, visible: false});
        const screen = new Clutter.Clone({source: this._ui._stageScreenshot});
        peek.add_child(screen);
        const frame = plain({style_class: 'andromeda-capture-window-frame', visible: false});
        layer.add_child(peek);
        layer.add_child(frame);
        selector.insert_child_at_index(layer, 0);
        monitor = {layer, peek, screen, frame, names: new Map()};
        this._monitors.set(selector, monitor);
        selector.connectObject('destroy', () => this._monitors.delete(selector), this);
        if (this._glass.update)
            this._registerGlass(this._glass.update, selector, frame);
        return monitor;
    }

    // Runs right after stock made the previews and before their first layout, which reserves room for the names.
    prepare(sources) {
        const s = scale();
        for (const [selector, actors] of sources) {
            const {layer, names} = this._monitor(selector);
            for (const [index, win] of selector.windows().entries()) {
                const {metaWindow} = actors[index];
                const title = metaWindow.title?.trim() || Shell.WindowTracker.get_default().get_window_app(metaWindow)?.get_name() || '';
                const name = new St.Label({style_class: 'andromeda-capture-window-name', text: title, visible: false});
                layer.add_child(name);
                name.ensure_style();
                const chrome = pickerChrome(name.get_preferred_height(-1)[1], s);
                win.chromeHeights = () => [chrome.top, chrome.bottom];
                win.chromeWidths = () => [chrome.side, chrome.side];
                win.accessible_name ||= title;
                names.set(win, {name, square: metaWindow.is_maximized() || metaWindow.is_fullscreen()});
                win.connectObject('destroy', () => {
                    names.delete(win);
                    if (!isDisposed(name))
                        name.destroy();
                }, this);
            }
        }
    }

    sync(selected) {
        const s = scale();
        const liquid = Main.uiGroup.has_style_class_name('andromeda-liquid');
        for (const [selector, {peek, screen, frame, names}] of this._monitors) {
            const framed = liquid && !!glassFor(frame);
            const origin = selector._container.allocation;
            // The mask softens the outermost pixels, where the sharp screen would show as a line along the monitor's sides.
            glassFor(selector)?.setReveal(selector, {x: -s, y: -s, width: selector.width + 2 * s,
                height: selector.height + 2 * s, radius: 0, opacity: 1});
            let place = null;
            for (const [win, {name, square}] of names) {
                const box = win.allocation;
                name.visible = win.visible && origin.is_initialized() && box.is_initialized();
                if (!name.visible)
                    continue;
                const rect = {x: origin.x1 + box.x1, y: origin.y1 + box.y1, width: box.get_width(), height: box.get_height()};
                const next = pickerPlacement(rect, {width: name.clutter_text.get_preferred_width(-1)[1],
                    height: name.get_preferred_height(-1)[1]}, s);
                name.set_position(next.name.x, next.name.y);
                name.set_width(next.name.width);
                if (win === selected)
                    place = next;
                const style = pickerRing({selected: win === selected, framed, square,
                    preview: rect.width / win.boundingBox.width});
                const border = win.child._border;
                if (border.style !== style)
                    border.set_style(style);
            }
            peek.visible = frame.visible = framed && !!place;
            if (!frame.visible)
                continue;
            frame.set_position(place.frame.x, place.frame.y);
            frame.set_size(place.frame.width, place.frame.height);
            peek.set_position(place.peek.x, place.peek.y);
            peek.set_size(place.peek.width, place.peek.height);
            const {x, y} = Main.layoutManager.monitors[selector._monitorIndex];
            screen.set_position(-x - place.peek.x, -y - place.peek.y);
            screen.set_size(global.stage.width, global.stage.height);
        }
    }

    destroy() {
        unregisterGlassProvider(this._glass);
        for (const [selector, {layer, names}] of this._monitors) {
            for (const win of names.keys()) {
                win.disconnectObject(this);
                delete win.chromeHeights;
                delete win.chromeWidths;
                win.child._border.set_style(null);
            }
            selector.disconnectObject(this);
            layer.destroy();
        }
        this._monitors.clear();
    }
}

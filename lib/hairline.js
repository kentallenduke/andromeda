import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// A 1 px separator at a fractional scale (1.667 here) covers 1.67 device rows, so it is drawn
// soft across two of them. This replaces the actor's paint with a single device-pixel line in
// its theme background color, on the device row nearest its center, with snapped ends.
const DeviceHairline = GObject.registerClass(
class DeviceHairline extends Clutter.Effect {
    vfunc_paint_node(node, _paintContext, _flags) {
        const actor = this.get_actor();
        const color = actor.get_theme_node().get_background_color();
        const [width, height] = actor.get_size();
        const [x, y] = actor.get_transformed_position();
        const [tw, th] = actor.get_transformed_size();
        // Device pixels count from the monitor's corner, at its own (fractional) scale.
        // Not get_resource_scale(): that rounds 1.667 up to 2.
        const monitor = Main.layoutManager.monitors.find(m => x >= m.x && x < m.x + m.width &&
            y >= m.y && y < m.y + m.height);
        const scale = monitor ? global.display.get_monitor_scale(monitor.index) : 1;
        if (!monitor || !color.alpha || width <= 0 || height <= 0 || tw <= 0 || th <= 0 ||
            !Number.isFinite(x + y + scale) || scale <= 0)
            return;
        const sx = tw / width, sy = th / height;
        const row = Math.round((y + th / 2 - monitor.y) * scale - 0.5);
        const left = Math.round((x - monitor.x) * scale);
        const right = Math.round((x + tw - monitor.x) * scale);
        const localX = device => (device / scale + monitor.x - x) / sx;
        const localY = device => (device / scale + monitor.y - y) / sy;
        const paint = new Cogl.Color({red: color.red, green: color.green, blue: color.blue,
            alpha: Math.round(color.alpha * actor.get_paint_opacity() / 255)});
        const line = Clutter.ColorNode.new(paint);
        line.add_rectangle(new Clutter.ActorBox({x1: localX(left), y1: localY(row),
            x2: localX(right), y2: localY(row + 1)}));
        node.add_child(line);
    }
});

const NAME = 'andromeda-device-hairline';

export function addDeviceHairline(actor) {
    if (!actor.get_effect(NAME))
        actor.add_effect_with_name(NAME, new DeviceHairline());
}

export function removeDeviceHairline(actor) {
    actor.remove_effect_by_name(NAME);
}

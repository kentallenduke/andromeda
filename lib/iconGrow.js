import GLib from 'gi://GLib';
import St from 'gi://St';

import {easeActor, EMPHASIZED_DECELERATE} from './motion.js';

const GROWN_SCALE = 1.1;
const PRESS = [1 / 3, 0, 2 / 3, 1 / 3];
const RELEASE = [1 / 3, 2 / 3, 2 / 3, 1];

export function addIconGrow(item, getIcon) {
    const settings = St.Settings.get();
    const owner = {};
    let icon, iconAlive = false;
    let hovered = false;
    let endScale = 1;
    let held = false;
    let suspended = false;
    let unmapId = 0;

    const stopMotion = () => {
        icon.remove_transition('scale-x');
        icon.remove_transition('scale-y');
    };
    const finish = () => {
        stopMotion();
        icon.set_scale(endScale, endScale);
    };
    const detach = () => {
        if (iconAlive) {
            stopMotion();
            icon.disconnectObject(owner);
            iconAlive = false;
        }
    };
    const bindIcon = () => {
        const nextIcon = getIcon();
        if (nextIcon === icon)
            return false;
        detach();
        icon = nextIcon;
        iconAlive = true;
        icon.set_pivot_point(0.5, 0.5);
        icon.connectObject('notify::mapped', queueUnmap, 'destroy', detach, owner);
        endScale = 1;
        return true;
    };
    const sync = () => {
        const replaced = bindIcon();
        if (unmapId || !iconAlive || suspended)
            return;
        const mapped = item.mapped && icon.mapped;
        const hover = mapped && item.has_style_pseudo_class('hover');
        const active = mapped && item.has_style_pseudo_class('active');
        const hoverMotion = hover || hovered;
        hovered = hover;
        const scale = !held && (hover || active) ? GROWN_SCALE : 1;
        if (!replaced && scale === endScale)
            return;
        endScale = scale;
        if (replaced || !mapped || !settings.enable_animations)
            finish();
        else
            easeActor(icon, {scale_x: scale, scale_y: scale, duration: hoverMotion ? 300 : 200},
                hoverMotion ? EMPHASIZED_DECELERATE : active ? PRESS : RELEASE);
    };
    const queueUnmap = actor => {
        if (actor.mapped || unmapId || !iconAlive || suspended)
            return;
        hovered = false;
        if (endScale === 1 && icon.scale_x === 1 && icon.scale_y === 1 &&
            !icon.get_transition('scale-x') && !icon.get_transition('scale-y'))
            return;
        // Reset the scale outside the unmap dispatch.
        unmapId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            unmapId = 0;
            if (iconAlive && !suspended) {
                endScale = 1;
                finish();
            }
            sync();
            return GLib.SOURCE_REMOVE;
        });
    };

    item.connectObject('notify::pseudo-class', () => {
        if (item.mapped && (getIcon() !== icon || iconAlive && icon.mapped))
            sync();
    }, 'notify::mapped', queueUnmap, 'destroy', () => {
        if (unmapId)
            GLib.source_remove(unmapId);
        item.disconnectObject(owner);
        settings.disconnectObject(owner);
        detach();
    }, owner);
    settings.connectObject('notify::enable-animations', () => {
        if (!settings.enable_animations && item.mapped && iconAlive && icon.mapped && !unmapId && !suspended)
            finish();
    }, owner);
    sync();

    return {
        sync,
        setHeld(value) {
            held = value;
            if (held) {
                bindIcon();
                const scale = icon.scale_x;
                endScale = 1;
                finish();
                return scale;
            }
            sync();
        },
        setSuspended(value) {
            suspended = value;
            if (suspended) {
                stopMotion();
                endScale = 1;
            } else {
                sync();
            }
        },
    };
}

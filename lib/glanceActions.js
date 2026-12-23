import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {stable} from './a11y.js';
import {BOARDING_PASS_MIME} from './glancePasses.js';
import {DesktopSnackbar} from '../features/desktopSnackbar.js';
import {openUri} from './widgets/localWidget.js';
import {singleLineText} from './widgets/text.js';

let snackbar = null;

export function glanceFocusRing(styleClass, fraction) {
    const ring = stable(new St.DrawingArea({style_class: styleClass,
        x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
    ring.connectObject('style-changed', () => ring.queue_repaint(), 'repaint', () => {
        const [width, height] = ring.get_surface_size();
        const diameter = Math.min(width, height);
        if (diameter <= 0)
            return;
        const cr = ring.get_context();
        const color = ring.get_theme_node().get_foreground_color();
        const stroke = diameter / 8;
        const x = width / 2, y = height / 2, radius = (diameter - stroke) / 2;
        const red = color.red / 255, green = color.green / 255, blue = color.blue / 255, alpha = color.alpha / 255;
        cr.setLineWidth(stroke);
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setSourceRGBA(red, green, blue, alpha * 0.28);
        cr.arc(x, y, radius, 0, 2 * Math.PI);
        cr.stroke();
        cr.setSourceRGBA(red, green, blue, alpha);
        cr.arc(x, y, radius, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * fraction());
        cr.stroke();
        cr.$dispose();
    }, ring);
    return ring;
}

export function openGlanceAction(action) {
    if (!action || Main.sessionMode.isLocked || Main.sessionMode.isGreeter)
        return;
    if (action.label === 'Map') {
        const query = encodeURIComponent(action.target);
        openUri(Gio.AppInfo.get_default_for_uri_scheme('maps') ? `maps:q=${query}`
            : `https://www.openstreetmap.org/search?query=${query}`);
    } else if (action.label === 'Pass') {
        const app = Gio.AppInfo.get_default_for_type(BOARDING_PASS_MIME, false);
        try {
            app?.launch([Gio.File.new_for_uri(action.target)], global.create_app_launch_context(0, -1));
        } catch (error) {
            Main.notify('Could not open boarding pass', error.message);
        }
    } else {
        openUri(action.target);
    }
}

export function dismissGlance(source, anchor, parent = null) {
    const {state, calendarTitle, calendarFullTitle} = source.current;
    const undo = source.dismiss(state);
    if (!undo)
        return;
    const area = parent ? null : Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.findIndexForActor(anchor));
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    snackbar?.destroy();
    const bar = new DesktopSnackbar(`${singleLineText(calendarFullTitle ?? calendarTitle)} hidden`, () => source.undo(undo), null,
        {trackFullscreen: true, dismissOutside: !parent, wrap: !parent});
    snackbar = bar;
    bar.connect('destroy', () => {
        Main.sessionMode.disconnectObject(bar);
        if (snackbar === bar)
            snackbar = null;
    });
    Main.sessionMode.connectObject('updated', () => {
        if (Main.sessionMode.isLocked || Main.sessionMode.isGreeter)
            bar.destroy();
    }, bar);
    source.connectObject('destroy', () => bar.destroy(), bar);
    bar.open(area, scale, parent);
    return bar;
}

// Buttons sit beside the main button so their clicks never activate it.
export function glanceControls(container, styleClass, activate, dismiss, active = true) {
    const actionButton = stable(new St.Button({style_class: `chromeos-glance-join ${styleClass}`, label: 'Join',
        reactive: active, can_focus: active, y_align: Clutter.ActorAlign.CENTER}));
    actionButton.child.ellipsize = Pango.EllipsizeMode.NONE;
    actionButton.connectObject('clicked', activate, actionButton);
    actionButton.hide();
    const close = stable(new St.Button({style_class: 'chromeos-glance-close', opacity: 0,
        child: stable(new St.Icon({icon_name: 'window-close-symbolic'})),
        y_align: Clutter.ActorAlign.CENTER}));
    close.connectObject('clicked', dismiss, close);
    close.hide();

    // Keep sibling styles stable as the action and close buttons come and go.
    const slot = stable(new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER}));
    slot.add_child(close);
    slot.add_child(actionButton);
    const syncClose = () => {
        const focus = global.stage.get_key_focus();
        const shown = close.visible && (container.hover || focus && container.contains(focus));
        close.opacity = shown ? 255 : 0;
        const reactive = !!shown && active;
        if (close.reactive !== reactive) {
            close.reactive = reactive;
            close.queue_relayout();
        }
    };
    container.reactive = active;
    container.track_hover = active;
    container.connectObject('notify::hover', syncClose, 'notify::mapped', () => {
        global.stage.disconnectObject(container);
        if (container.mapped) {
            global.stage.connectObject('notify::key-focus', syncClose, container);
            syncClose();
        }
    }, container);
    return {slot, actionButton, close, sync({action, state, calendarTitle, calendarFullTitle}) {
        const title = singleLineText(calendarFullTitle ?? calendarTitle).trim();
        if (action) {
            if (actionButton.label !== action.label)
                actionButton.label = action.label;
            const name = action.label === 'Join' ? `Join ${title}`
                : action.label === 'Pass' ? `Open boarding pass for ${title}` : `Show ${action.target} on a map`;
            if (actionButton.accessible_name !== name)
                actionButton.accessible_name = name;
        }
        actionButton.visible = !!action;
        const canDismiss = active && !!state && state.kind !== 'focus';
        const name = canDismiss ? `Hide ${title}` : '';
        if (close.accessible_name !== name)
            close.accessible_name = name;
        close.visible = close.can_focus = canDismiss;
        syncClose();
    }};
}

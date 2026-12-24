import Cairo from 'cairo';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

const control = Gio.File.new_for_path(ARGV[0]);
const app = new Gtk.Application({application_id: 'org.gnome.AndromedaWindowCornersProbe',
    flags: Gio.ApplicationFlags.NON_UNIQUE});
const windows = new Map();
let animate = -1;
let tick = 0;
let phase = 0;
let lastCommand = '';
let menu = null;

function open(id, kind = '') {
    const title = kind === 'pip' ? 'Picture in picture' : `Window corners probe ${id}`;
    const shadow = kind === 'tight-shadow' || kind === 'wide-shadow';
    const window = new Gtk.ApplicationWindow({application: app, title,
        decorated: shadow, default_width: 360, default_height: 240});
    const area = new Gtk.DrawingArea();
    if (kind)
        window.add_css_class('corner-probe-fixture');
    if (shadow) {
        window.set_titlebar(new Gtk.Box({visible: false}));
        window.add_css_class(kind);
    }
    const radius = Number(kind) || 0;
    const translucent = kind === 'translucent';
    area.set_draw_func((_area, cr, width, height) => {
        if (radius) {
            cr.arc(width - radius, radius, radius, -Math.PI / 2, 0);
            cr.arc(width - radius, height - radius, radius, 0, Math.PI / 2);
            cr.arc(radius, height - radius, radius, Math.PI / 2, Math.PI);
            cr.arc(radius, radius, radius, Math.PI, Math.PI * 1.5);
            cr.closePath();
            cr.clip();
        }
        if (translucent)
            cr.pushGroup();
        if (String(animate) === id) {
            if (phase % 2)
                cr.setSourceRGB(0.05, 0.8, 0.2);
            else
                cr.setSourceRGB(0.05, 0.2, 0.85);
        } else {
            cr.setSourceRGB(0.85, 0.17, 0.12);
        }
        cr.paint();
        if (kind === 'text') {
            cr.setSourceRGB(1, 1, 1);
            cr.selectFontFace('Monospace', Cairo.FontSlant.NORMAL, Cairo.FontWeight.NORMAL);
            cr.setFontSize(12);
            for (let y = 32; y < height - 20; y += 16) {
                cr.moveTo(24, y);
                cr.showText('Window preview 0123456789 ABCdef '.repeat(Math.ceil(width / 200)));
            }
            return;
        }
        cr.setSourceRGB(0.98, 0.98, 0.98);
        cr.rectangle(width / 2 - 106, height / 2 - 21, 212, 42);
        cr.fill();
        cr.setSourceRGB(0.03, 0.03, 0.03);
        cr.selectFontFace('Sans', Cairo.FontSlant.NORMAL, Cairo.FontWeight.BOLD);
        cr.setFontSize(22);
        const label = `Window corners ${id}`;
        const extents = cr.textExtents(label);
        cr.moveTo((width - extents.width) / 2 - extents.xBearing, (height - extents.height) / 2 - extents.yBearing);
        cr.showText(label);
        if (translucent) {
            cr.popGroupToSource();
            cr.paintWithAlpha(0.6);
        }
    });
    if (id === 'look') {
        const overlay = new Gtk.Overlay({child: area});
        const label = new Gtk.Label({label: 'Probe menu', width_request: 160, height_request: 120});
        const popover = new Gtk.Popover({has_arrow: false, child: label});
        menu = new Gtk.MenuButton({popover, halign: Gtk.Align.CENTER, valign: Gtk.Align.CENTER, opacity: 0});
        overlay.add_overlay(menu);
        window.set_child(overlay);
    } else {
        window.set_child(area);
    }
    windows.set(id, window);
    window.connect('close-request', () => {
        windows.delete(id);
        return false;
    });
    if (id === 'maximized')
        window.maximize();
    window.present();
}

function updateAnimation(next) {
    if (next === animate)
        return;
    if (tick) {
        const area = windows.get(String(animate)).get_child();
        area.remove_tick_callback(tick);
        area.queue_draw();
        tick = 0;
    }
    animate = next;
    if (animate >= 0) {
        const area = windows.get(String(animate)).get_child();
        tick = area.add_tick_callback(() => {
            phase++;
            area.queue_draw();
            return true;
        });
    }
}

app.connect('activate', () => {
    const [, initial] = control.load_contents(null);
    const mode = new TextDecoder().decode(initial);
    if (mode === 'look') {
        const css = new Gtk.CssProvider();
        css.load_from_string(`
            window.corner-probe-fixture { background: transparent; box-shadow: none; border-radius: 0; }
            window.corner-probe-fixture.tight-shadow { box-shadow: 0 0 0 4px rgba(0, 0, 0, 0.32); }
            window.corner-probe-fixture.tight-shadow:backdrop { box-shadow: 0 0 0 4px rgba(0, 0, 0, 0.20); }
            window.corner-probe-fixture.wide-shadow { box-shadow: 0 0 28px 22px rgba(0, 0, 0, 0.42); }
            window.corner-probe-fixture.wide-shadow:backdrop { box-shadow: 0 0 28px 22px rgba(0, 0, 0, 0.28); }
        `);
        Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), css, Gtk.STYLE_PROVIDER_PRIORITY_USER + 1);
        open('look', 'square');
    } else if (mode === 'preview') {
        open('maximized', 'text');
    } else {
        for (let i = 0; i < 9; i++)
            open(String(i));
    }
    const monitor = control.get_parent().monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
    monitor.set_rate_limit(0);
    app.connect('shutdown', () => monitor.cancel());
    const update = () => {
        const [ok, bytes] = control.load_contents(null);
        if (!ok)
            return;
        const command = new TextDecoder().decode(bytes);
        if (command === lastCommand)
            return;
        lastCommand = command;
        const [verb, id, kind] = command.split(' ');
        switch (verb) {
        case 'look':
        case 'preview':
            break;
        case 'open':
            open(id, kind);
            break;
        case 'close':
            windows.get(id).close();
            break;
        case 'popover':
            if (id === 'show') {
                menu.opacity = 1;
                menu.popup();
            } else {
                menu.popdown();
                menu.opacity = 0;
            }
            break;
        default:
            updateAnimation(Number(verb));
        }
    };
    monitor.connect('changed', (_monitor, file, other) => {
        if (file.equal(control) || other?.equal(control))
            update();
    });
    update();
});
app.run([]);

#!/usr/bin/env -S gjs -m
import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

import {createUninstallProgress} from '../lib/uninstallProgress.js';

const [option, directory] = ARGV;
if (ARGV.length && (ARGV.length !== 2 || option !== '--out' || !directory)) {
    printerr('Usage: uninstall-progress-shot.js [--out DIR]');
    System.exit(2);
}
const out = directory ? GLib.canonicalize_filename(directory, null) : null;
if (out && GLib.mkdir_with_parents(out, 0o755) !== 0)
    throw new Error(`Could not create ${out}`);

const stages = [
    [0.02, 'Checking the system…'],
    [0.12, 'Restoring the login screen and boot animation…'],
    [0.6, 'Restoring your settings…'],
    [1, 'Done'],
];
const samples = [
    ['light', Adw.ColorScheme.FORCE_LIGHT],
    ['dark', Adw.ColorScheme.FORCE_DARK],
].flatMap(([name, scheme]) => stages.map(([fraction, label]) => ({name, scheme, fraction, label})));

function snapshot(window, paintable) {
    const width = window.get_width();
    const height = window.get_height();
    const frame = new Gtk.Snapshot();
    paintable.snapshot(frame, width, height);
    const node = frame.to_node();
    if (!node)
        throw new Error('The window did not render');
    return window.get_renderer().render_texture(node, new Graphene.Rect().init(0, 0, width, height));
}

const app = new Adw.Application({application_id: 'org.gnome.Andromeda.UninstallProgressShot',
    flags: Gio.ApplicationFlags.NON_UNIQUE});
let window, dialog, paintable;
let timerId = 0;
let status = 1;
const activateId = app.connect('activate', () => {
    try {
        window = new Adw.ApplicationWindow({application: app, title: 'Andromeda', default_width: 640, default_height: 520});
        const progress = createUninstallProgress();
        dialog = progress.dialog;
        paintable = Gtk.WidgetPaintable.new(window);
        const style = Adw.StyleManager.get_default();
        let index = 0;
        const show = () => {
            const {scheme, fraction, label} = samples[index];
            style.color_scheme = scheme;
            progress.setProgress(fraction, label);
        };
        show();
        window.present();
        dialog.present(window);
        // Wait for layout and the meter's 500 ms amplitude transition before each capture.
        timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 700, () => {
            try {
                const {name, fraction} = samples[index];
                const texture = snapshot(window, paintable);
                if (out) {
                    const path = GLib.build_filenamev([out, `progress-${name}-${Math.round(fraction * 100)}.png`]);
                    if (!texture.save_to_png(path))
                        throw new Error(`Could not save ${path}`);
                    print(`PASS ${path} (${texture.get_width()} × ${texture.get_height()})`);
                }
                if (++index < samples.length) {
                    show();
                    return GLib.SOURCE_CONTINUE;
                }
                status = 0;
                print('PASS Uninstall progress in light and dark');
            } catch (error) {
                printerr(`FAIL ${error.message}`);
            }
            timerId = 0;
            app.quit();
            return GLib.SOURCE_REMOVE;
        });
    } catch (error) {
        printerr(`FAIL ${error.message}`);
        app.quit();
    }
});

try {
    app.run([]);
} finally {
    app.disconnect(activateId);
    if (timerId)
        GLib.Source.remove(timerId);
    paintable?.set_widget(null);
    if (dialog?.get_mapped())
        dialog.force_close();
    window?.destroy();
}
System.exit(status);

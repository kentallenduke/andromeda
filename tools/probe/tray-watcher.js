#!/usr/bin/gjs -m
// A separate process owning the watcher verifies coexistence with another tray host.
import GLib from 'gi://GLib';
import {StatusNotifierWatcher} from '../../lib/statusNotifier.js';

const loop = new GLib.MainLoop(null, false);
const watcher = new StatusNotifierWatcher(() => {}, () => {});
watcher.enable();
const sources = [2, 15].map(signal => GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal, () => {
    loop.quit();
    return GLib.SOURCE_CONTINUE;
}));
try {
    loop.run();
} finally {
    sources.forEach(id => GLib.Source.remove(id));
    watcher.destroy();
}

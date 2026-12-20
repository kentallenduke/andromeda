import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

import {RAMBLER_BUS_NAME, RamblerStatusProxy} from './ramblerHelper.js';

export function createSpeechStatusRow(settings, {key, path, ready, alwaysVisible = false}) {
    const row = new Adw.ActionRow({visible: alwaysVisible});
    const retry = new Gtk.Button({label: 'Retry', visible: false, valign: Gtk.Align.CENTER});
    row.add_suffix(retry);
    let readyLabel;
    if (alwaysVisible) {
        row.title = 'Speech recognition';
        readyLabel = new Gtk.Label({label: 'Ready', visible: false, valign: Gtk.Align.CENTER});
        readyLabel.add_css_class('dim-label');
        row.add_suffix(readyLabel);
    }
    let cancellable, proxy, proxySignal;
    const update = ([state, progress] = ['installing', 0]) => {
        const isReady = state === 'ready';
        ready?.(isReady);
        const status = isReady ? 'Your voice stays on this computer' : {
            installing: 'Installing speech engine…',
            needed: `Download about ${progress} MB to use Dictation. Your voice stays on this computer`,
            downloading: `Downloading speech model ${progress}%`,
            'engine-install-failed': "Couldn't install the speech engine.",
            'engine-start-failed': "Couldn't start the speech engine.",
            'download-failed': "Couldn't download the speech model.",
            'no-network': 'No internet connection.',
        }[state] ?? 'Installing speech engine…';
        row.visible = alwaysVisible || !isReady;
        if (alwaysVisible) {
            row.subtitle = status;
            readyLabel.visible = isReady;
        } else if (!isReady) {
            row.title = status;
        }
        retry.label = state === 'needed' ? 'Download' : 'Retry';
        retry.visible = !!proxy && (state === 'needed' || ['engine-install-failed', 'engine-start-failed', 'download-failed', 'no-network'].includes(state));
    };
    const stop = () => {
        cancellable?.cancel();
        if (proxySignal)
            proxy.disconnect(proxySignal);
        cancellable = proxy = null;
        proxySignal = 0;
    };
    const sync = () => {
        stop();
        if (!settings.get_boolean(key)) {
            if (alwaysVisible) {
                update();
            } else {
                ready?.(false);
                row.visible = false;
            }
            return;
        }
        update();
        const request = new Gio.Cancellable();
        cancellable = request;
        new RamblerStatusProxy(Gio.DBus.session, RAMBLER_BUS_NAME, path, (object, error) => {
            if (request.is_cancelled())
                return;
            if (error) {
                update(['engine-install-failed', 0]);
                return;
            }
            proxy = object;
            const refresh = () => update(proxy.get_cached_property('ModelStatus')?.deep_unpack());
            proxySignal = proxy.connect('g-properties-changed', refresh);
            refresh();
        }, request);
    };
    const retrySignal = retry.connect('clicked', () => {
        if (!proxy)
            return;
        update();
        const request = cancellable;
        proxy.RetryRemote((_result, error) => {
            if (error && !request.is_cancelled())
                update(['engine-install-failed', 0]);
        }, request);
    });
    const stateSignal = settings.connect(`changed::${key}`, sync);
    sync();
    return {
        row,
        destroy() {
            settings.disconnect(stateSignal);
            retry.disconnect(retrySignal);
            stop();
        },
    };
}

import GLib from 'gi://GLib';
import NM from 'gi://NM';
import St from 'gi://St';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {log, shot, wait} from '../common.js';

// Motion mode uses real buttons and a connection stub confined to this instance.
async function motion(qs, find, ext) {
    const details = ext.stateObj._features.get('quick-settings')._details;
    const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
    const back = actor => walk(actor).find(a => a instanceof St.Button && a.accessible_name === 'Back');
    const originalWifi = details._activeWifi;
    const ownedWifi = Object.hasOwn(details, '_activeWifi');
    const settings = St.Settings.get();
    const factor = settings.slow_down_factor;
    const connection = NM.SimpleConnection.new();
    const wireless = new NM.SettingWireless();
    wireless.ssid = new GLib.Bytes(new TextEncoder().encode('Probe'));
    connection.add_setting(wireless);
    const security = new NM.SettingWirelessSecurity();
    security.key_mgmt = 'wpa-psk';
    connection.add_setting(security);
    connection.get_secrets_async = (_setting, cancellable, callback) => {
        wait(50).then(() => {
            if (!cancellable.is_cancelled())
                callback(connection, null);
        });
    };
    connection.get_secrets_finish = () => new GLib.Variant('a{sa{sv}}', {
        '802-11-wireless-security': {psk: new GLib.Variant('s', 'probe-password')},
    });
    details._activeWifi = () => connection;
    const click = button => {
        if (!button)
            throw new Error('motion: expected button missing');
        button.emit('clicked', 1);
    };
    const scenario = async (name, type, share, closePanel, film = false) => {
        log(`motion: ${name}${film ? ' film' : ''}`);
        const item = find(qs._grid, type);
        if (!item || !details._pages.has(item)) {
            log(`motion: ${name} SKIP ${type} unavailable in headless session`);
            return;
        }
        const page = details._pages.get(item);
        const visible = item.visible;
        let fakeApp = null;
        if (type === 'BackgroundAppsToggle' && !item._appsSection?._getMenuItems().length) {
            if (!item._appsSection) {
                log(`motion: ${name} SKIP no background-apps section`);
                return;
            }
            fakeApp = new PopupMenu.PopupMenuItem('Probe background app', {reactive: false});
            item._appsSection.addMenuItem(fakeApp);
        }
        const opener = type === 'BackgroundAppsToggle'
            ? find(qs._grid, 'ActiveAppsToggle')
            : item._menuButton;
        if (!opener) {
            fakeApp?.destroy();
            log(`motion: ${name} SKIP no page button`);
            return;
        }
        let capture = null;
        let captureError = null;
        let capturing = false;
        let index = 0;
        const transition = async action => {
            action();
            await wait(film ? 5600 : 900);
        };
        try {
            qs.open();
            await wait(film ? 1800 : 700);
            if (film) {
                capturing = true;
                capture = (async () => {
                    while (capturing) {
                        const started = GLib.get_monotonic_time();
                        await shot(`film-${name}-${String(index++).padStart(3, '0')}`, qs._boxPointer);
                        await wait(Math.max(1, 150 - (GLib.get_monotonic_time() - started) / 1000));
                    }
                })().catch(error => { captureError = error; });
            }
            await transition(() => click(opener));
            if (!item.menu.isOpen)
                throw new Error(`motion: ${name} page did not open`);
            if (share) {
                page.footer.show();
                await transition(() => click(page.footer));
                if (!page.share)
                    throw new Error(`motion: ${name} share view did not open`);
                await transition(() => closePanel ? qs.close() : click(back(page.share.view)));
            } else {
                await transition(() => click(back(page.menu.box)));
            }
        } finally {
            capturing = false;
            if (capture)
                await capture;
            qs.close({animate: false});
            await wait(1300);
            fakeApp?.destroy();
            item.visible = visible;
        }
        if (captureError)
            throw captureError;
    };
    try {
        settings.slow_down_factor = 1;
        for (const [name, type, share, close] of [
            ['active-apps-open-close', 'BackgroundAppsToggle', false, false],
            ['wifi-page-open-close', 'NMWirelessToggle', false, false],
            ['wifi-share-open-back', 'NMWirelessToggle', true, false],
            ['wifi-share-close-panel', 'NMWirelessToggle', true, true],
        ])
            await scenario(name, type, share, close);
        settings.slow_down_factor = 10;
        await scenario('active-apps-open-close', 'BackgroundAppsToggle', false, false, true);
        await scenario('wifi-share-open-back', 'NMWirelessToggle', true, false, true);
    } finally {
        settings.slow_down_factor = factor;
        if (ownedWifi)
            details._activeWifi = originalWifi;
        else
            delete details._activeWifi;
        qs.close({animate: false});
        await wait(1500);
    }
}

export {motion};

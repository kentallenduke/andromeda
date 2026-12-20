import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {featureReady, probeDesktop} from '../common.js';

async function tips(ext, check) {
    await featureReady(ext, 'tips');
    const clipboard = await featureReady(ext, 'clipboard');
    const {TIPS_INTERFACE, TIPS_PATH} = await import(`file://${ext.path}/lib/tipsSession.js`);
    const call = (iface, method, args, replyType) => new Promise((resolve, reject) => {
        Gio.DBus.session.call('org.gnome.Shell', TIPS_PATH, iface, method,
            args, new GLib.VariantType(replyType), Gio.DBusCallFlags.NONE, 3000, null,
            (connection, result) => {
                try {
                    resolve(connection.call_finish(result).deep_unpack());
                } catch (error) {
                    reject(error);
                }
            });
    });
    const tryIt = async action => (await call(TIPS_INTERFACE, 'TryIt', new GLib.Variant('(s)', [action]), '(b)'))[0];
    const settings = ext.stateObj._settings;
    const savedUsage = settings.get_user_value('tips-used');
    try {
        await probeDesktop(ext, check, 'tips');
        const [xml] = await call('org.freedesktop.DBus.Introspectable', 'Introspect', null, '(s)');
        const iface = Gio.DBusNodeInfo.new_for_xml(xml).lookup_interface(TIPS_INTERFACE);
        check('tips: the app can discover TryIt and OpenPrefs', !!(iface?.lookup_method('TryIt') && iface.lookup_method('OpenPrefs')));
        settings.set_strv('tips-used', settings.get_strv('tips-used').filter(id => id !== 'clipboard'));
        check('tips: D-Bus is exported and rejects unknown actions', (await tryIt('unknown')) === false);
        check('tips: TryIt opens Clipboard history', await tryIt('clipboard') && clipboard._popup.isOpen);
        check('tips: Clipboard history was marked used', settings.get_strv('tips-used').includes('clipboard'));
        check('tips: a second TryIt leaves Clipboard history open', await tryIt('clipboard') && clipboard._popup.isOpen);
    } finally {
        clipboard._popup.close({animate: false});
        if (savedUsage)
            settings.set_value('tips-used', savedUsage);
        else
            settings.reset('tips-used');
    }
}

export {tips};

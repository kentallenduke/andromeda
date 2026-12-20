import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

async function driveHealth(ext, check) {
    const {DriveHealthFeature} = await import(`file://${ext.path}/features/driveHealth.js`);
    const feature = new DriveHealthFeature({});
    const drive = 'org.freedesktop.UDisks2.Drive';
    const properties = values => ({get_cached_property: name => values[name] ?? null});
    const interfaces = new Map([
        [drive, properties({Model: new GLib.Variant('s', 'Probe drive')})],
        [`${drive}.Ata`, properties(Object.fromEntries(['SmartSupported', 'SmartEnabled', 'SmartFailing']
            .map(name => [name, new GLib.Variant('b', true)])))],
    ]);
    const object = {get_object_path: () => '/org/freedesktop/UDisks2/drives/probe',
        get_interface: name => interfaces.get(name)};
    let owner;
    feature._createManager = async () => ({get_objects: () => [object],
        connectObject: (...args) => { owner = args.at(-1); },
        disconnectObject: target => { if (owner === target) owner = null; }});
    let source;
    try {
        await feature.enable();
        source = feature._source;
        const notification = source?.notifications[0];
        check('drive health: one failing-drive notification', owner === feature &&
            Main.messageTray.getSources().includes(source) && source?.notifications.length === 1 &&
            notification.title === 'Drive may be failing' && notification.urgency === MessageTray.Urgency.CRITICAL &&
            notification.body === 'Back up the files on Probe drive soon. It reports a health problem.');
    } finally {
        feature.disable();
    }
    check('drive health: disable disconnects and removes the source', owner === null &&
        !feature._cancellable && !Main.messageTray.getSources().includes(source));
}

export {driveHealth};

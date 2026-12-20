import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {disconnectStockBluetoothIndicator, poll, wait} from '../common.js';
import {qsDetailsTeardown, quickSettingsNightLight} from './qs-details.js';

// This mode ends by destroying stock QS, so no other feature steps may follow.
async function quickSettingsTeardown(ext, check) {
    await quickSettingsNightLight(ext, check);
    await qsDetailsTeardown(ext, check);
    const feature = ext.stateObj._features.get('quick-settings');
    const panel = Main.panel.statusArea.quickSettings;
    const brightness = panel._brightness.quickSettingsItems[0];
    const toggle = panel._nightLight.quickSettingsItems[0];
    brightness.show();
    check('qs-teardown: stock destroy starts paired', await poll(() => !toggle.get_parent(), 2000, 20));
    let gridDestroyed = false;
    let menuDestroyed = false;
    let toggleDestroyed = false;
    let added = 0;
    feature._grid.connect('destroy', () => (gridDestroyed = true));
    feature._grid.connect('child-added', () => added++);
    feature._menu.actor.connect('destroy', () => (menuDestroyed = true));
    toggle.connect('destroy', () => (toggleDestroyed = true));
    const qs = Main.panel.statusArea.quickSettings;
    disconnectStockBluetoothIndicator(qs);
    // Shutdown disables the extension, but Quick Settings and the tiles in it are gone by then. Every other feature still has to stop.
    for (const name of ['quick-settings', 'ddc-brightness', 'keep-display-on', 'focus'])
        ext.stateObj._features.delete(name);
    qs.destroy();
    // Only inspect saved JS state here; all the stock actors are disposed.
    check('qs-teardown: stock grid and menu destroyed', gridDestroyed && menuDestroyed);
    check('qs-teardown: stock destroy disposes orphan without adding children',
        toggleDestroyed && !feature._nightLight && feature._gridDestroying && added === 0);
    await wait(300);
    check('qs-teardown: shell survived stock destroy', true);
}

export {quickSettingsTeardown};

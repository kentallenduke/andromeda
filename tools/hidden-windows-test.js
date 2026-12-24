// No display, Shell or D-Bus. Run with gjs -m tools/hidden-windows-test.js
import {isHelperWindow} from '../lib/hiddenWindows.js';

function check(expected, id, wmClass, title = '') {
    const window = {
        get_gtk_application_id: () => id,
        get_wm_class: () => wmClass,
        get_title: () => title,
    };
    if (isHelperWindow(window) !== expected)
        throw new Error(`Unexpected helper status for ${id}, ${wmClass}, ${title}`);
}

check(true, 'org.gnome.shell.extensions.andromeda.totedrag', null);
check(true, null, 'org.gnome.shell.extensions.andromeda.DesktopDrop');
check(true, null, 'gjs', 'Andromeda Stash drag surface');
check(true, null, 'gjs', 'Andromeda desktop drop target');
check(false, null, 'gjs', 'Andromeda');
check(false, null, 'OtherApp', 'Andromeda Stash drag surface');
check(false, 'org.gnome.shell.extensions.andromeda.totedrag.extra', null);
print('hidden-windows: drag helpers PASS');

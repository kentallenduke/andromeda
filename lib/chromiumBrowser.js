import Gio from 'gi://Gio';

import {findInstalledChromium, nativeExecutable, webkitUsable} from './compatibility.js';

const IDS = /^(google-chrome(?:-stable)?|chromium(?:-browser)?|brave(?:-browser|-origin)?(?:-stable|-beta|-nightly)?|microsoft-edge(?:-stable)?|vivaldi(?:-stable)?|com\.google\.Chrome|com\.brave\.(?:Browser|Origin)|org\.chromium\.Chromium|com\.microsoft\.Edge|com\.vivaldi\.Vivaldi)\.desktop$/i;

export function findChromiumBrowser() {
    const app = Gio.AppInfo.get_default_for_uri_scheme('https');
    if (app && IDS.test(app.get_id() ?? '') &&
        !/(?:^|[\s/])(flatpak|snap)(?:[\s/]|$)/.test(app.get_commandline() ?? '')) {
        const executable = nativeExecutable(app.get_executable());
        if (executable)
            return {executable, name: app.get_name()};
    }
    return findInstalledChromium();
}

export function magicPointerEngine(choice) {
    if (choice === 'auto' || choice === 'chromium') {
        const browser = findChromiumBrowser();
        if (browser)
            return {engine: 'chromium', name: browser.name};
    }
    if ((choice === 'auto' || choice === 'webkit') && webkitUsable())
        return {engine: 'webkit'};
    return null;
}

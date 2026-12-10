import Gio from 'gi://Gio';

import {findFlatpakChromium, findInstalledChromium, FLATPAK_BROWSERS, nativeExecutable, parsePretend, webkitUsable} from './compatibility.js';

const IDS = /^(google-chrome(?:-stable)?|chromium(?:-browser)?|brave(?:-browser|-origin)?(?:-stable|-beta|-nightly)?|microsoft-edge(?:-stable)?|vivaldi(?:-stable)?|com\.brave\.Origin)\.desktop$/i;
const FLATPAK_COMMAND = /^(?:(?:\S*\/)?env\s+(?:\w+=\S+\s+)*)?(?:"(?:[^"]*\/)?flatpak"|(?:\S*\/)?flatpak)(?:\s|$)/;

export function findChromiumBrowser() {
    const pretend = parsePretend();
    if (pretend.noChromium)
        return null;
    const app = Gio.AppInfo.get_default_for_uri_scheme('https');
    const id = app?.get_id();
    if (id) {
        const command = app.get_commandline() ?? '';
        if (FLATPAK_COMMAND.test(command)) {
            if (id.endsWith('.desktop')) {
                const flatpak = findFlatpakChromium({appId: id.slice(0, -'.desktop'.length)});
                if (flatpak)
                    return flatpak;
            }
        } else if ((IDS.test(id) || FLATPAK_BROWSERS.some(([appId]) => id.toLowerCase() === `${appId.toLowerCase()}.desktop`)) &&
            !/(?:^|[\s/])snap(?:[\s/]|$)/.test(command)) {
            const executable = nativeExecutable(app.get_executable());
            if (executable)
                return {executable, name: app.get_name()};
        }
    }
    return findInstalledChromium(pretend);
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

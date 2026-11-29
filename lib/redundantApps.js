import {GSCONNECT_UUIDS} from './phoneConflict.js';

const APP_GROUPS = [
    {group: 'packet', name: 'Packet', ids: ['io.github.nozwock.Packet.desktop']},
    {group: 'localsend', name: 'LocalSend',
        ids: ['org.localsend.localsend_app.desktop', 'localsend_app.desktop', 'localsend.desktop']},
    {group: 'kdeconnect', name: 'KDE Connect',
        ids: ['org.kde.kdeconnect.app.desktop', 'org.kde.kdeconnect-settings.desktop',
            'org.kde.kdeconnect.daemon.desktop']},
];

const EXTENSIONS_APP_IDS = ['com.mattjakeman.ExtensionManager.desktop', 'org.gnome.Extensions.desktop'];
const SWOOP_BODY = 'Swoop Share is built into Andromeda and already sends and receives files with nearby phones and computers.';

export function findRedundantApps(lookupApp, lookupExtension, uninstalledState) {
    const installed = APP_GROUPS.flatMap(({group, ids}) => {
        const appId = ids.find(lookupApp);
        return appId ? [{group, appId}] : [];
    });
    if (lookupExtension && GSCONNECT_UUIDS.some(uuid => {
        const extension = lookupExtension(uuid);
        return extension && extension.state !== uninstalledState;
    }))
        installed.push({group: 'gsconnect'});
    return installed;
}

export function findExtensionsApp(lookupApp) {
    return EXTENSIONS_APP_IDS.find(lookupApp);
}

export function notificationText(group, {quickShare, phone}, appName) {
    const gsconnect = group === 'gsconnect';
    const phoneApp = group === 'kdeconnect' || gsconnect;
    const app = APP_GROUPS.find(item => item.group === group);
    if (!(app || gsconnect) || !(quickShare || (phoneApp && phone)))
        return null;

    const name = gsconnect ? 'GSConnect' : appName || app.name;
    const suffix = group === 'kdeconnect' ? ' on this computer' : '';
    const title = `You don't need ${name}${suffix}`;
    const body = phoneApp && phone
        ? `${quickShare ? 'Phone Link and Swoop Share are' : 'Phone Link is'} built into Andromeda. ` +
            'Keep KDE Connect on your phone for Phone Link.'
        : SWOOP_BODY;
    return {title, body};
}

export function nextNotified(notified, installedGroups, shownGroups, checkedExtensions = false) {
    const installed = new Set(installedGroups);
    const next = notified.filter(group => installed.has(group) || (group === 'gsconnect' && !checkedExtensions));
    for (const group of shownGroups) {
        if (installed.has(group) && !next.includes(group))
            next.push(group);
    }
    return next.length === notified.length && next.every((group, i) => group === notified[i]) ? notified : next;
}

export const GSCONNECT_BUS_NAME = 'org.gnome.Shell.Extensions.GSConnect';
export const KDE_CONNECT_BUS_NAME = 'org.kde.kdeconnect';
export const PHONE_CONFLICT_NAMES = [GSCONNECT_BUS_NAME, KDE_CONNECT_BUS_NAME];
export const GSCONNECT_UUIDS = ['gsconnect@andrew.zaech.com', 'gsconnect@andyholmes.github.io'];

export function hasEnabledGSConnect(enabledExtensions) {
    return GSCONNECT_UUIDS.some(uuid => enabledExtensions.includes(uuid));
}

export function phoneConflict(owners, enabledExtensions) {
    if (owners[GSCONNECT_BUS_NAME] || hasEnabledGSConnect(enabledExtensions))
        return {name: 'GSConnect', busName: GSCONNECT_BUS_NAME};
    if (owners[KDE_CONNECT_BUS_NAME])
        return {name: 'KDE Connect', busName: KDE_CONNECT_BUS_NAME};
    return null;
}

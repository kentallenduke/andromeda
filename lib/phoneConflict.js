export const PHONE_CONFLICT_NAMES = ['org.gnome.Shell.Extensions.GSConnect', 'org.kde.kdeconnect'];
export const GSCONNECT_UUIDS = ['gsconnect@andrew.zaech.com', 'gsconnect@andyholmes.github.io'];

export function phoneConflict(owners, enabledExtensions) {
    if (owners[PHONE_CONFLICT_NAMES[0]] || GSCONNECT_UUIDS.some(uuid => enabledExtensions.includes(uuid)))
        return {name: 'GSConnect', busName: PHONE_CONFLICT_NAMES[0]};
    if (owners[PHONE_CONFLICT_NAMES[1]])
        return {name: 'KDE Connect', busName: PHONE_CONFLICT_NAMES[1]};
    return null;
}

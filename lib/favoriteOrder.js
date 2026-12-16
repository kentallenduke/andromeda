import GLib from 'gi://GLib';

export function placeFavorite(raw, visible, id, position) {
    if (position >= 0 && visible[position] === id)
        return raw;

    const remaining = raw.filter(pin => pin !== id);
    const visiblePins = visible.filter(pin => pin !== id && remaining.includes(pin));
    const next = position < 0 ? undefined : visiblePins[position];
    const last = visiblePins.at(-1);
    const index = next ? remaining.indexOf(next) : last ? remaining.indexOf(last) + 1 : remaining.length;
    remaining.splice(index, 0, id);
    return remaining.every((pin, i) => pin === raw[i]) && remaining.length === raw.length ? raw : remaining;
}

export function restoreFavorite(raw, beforeRemoval, id) {
    if (raw.includes(id))
        return raw;

    const oldIndex = beforeRemoval.indexOf(id);
    const next = beforeRemoval.slice(oldIndex + 1).find(pin => raw.includes(pin));
    const previous = beforeRemoval.slice(0, oldIndex).findLast(pin => raw.includes(pin));
    // Stay between both neighbors, also when they traded sides in the meantime.
    const swapped = next && previous && raw.indexOf(next) < raw.indexOf(previous);
    const index = next ? raw.indexOf(next) + (swapped ? 1 : 0) : previous ? raw.indexOf(previous) + 1 : raw.length;
    return [...raw.slice(0, index), id, ...raw.slice(index)];
}

export function withoutFavorite(raw, id) {
    return raw.includes(id) ? raw.filter(pin => pin !== id) : raw;
}

// Stock AppFavorites writes only the pins it can show, which drops those of an app that is missing for now or hidden by
// parental controls. `position` counts the pins that show: -1 adds at the end, null unpins.
export function saveFavorite(settings, favorites, app, position) {
    const key = 'favorite-apps';
    if (!settings.is_writable(key))
        return;

    const id = app.get_id();
    const raw = settings.get_strv(key);
    const removing = position === null;
    const next = removing ? withoutFavorite(raw, id)
        : placeFavorite(raw, favorites.getFavorites().map(pin => pin.get_id()), id, position);
    if (next === raw || !settings.set_strv(key, next))
        return;
    if (!removing && raw.includes(id))
        return;

    const title = removing ? GLib.dgettext('gnome-shell', '%s Unpinned From Dash')
        : GLib.dgettext('gnome-shell', '%s Pinned to Dash');
    // stock: ui/appFavorites.js AppFavorites
    favorites._showNotification(title.replace('%s', () => app.get_name()), null, () => {
        const current = settings.get_strv(key);
        const undone = removing ? restoreFavorite(current, raw, id) : withoutFavorite(current, id);
        if (undone !== current && settings.is_writable(key))
            settings.set_strv(key, undone);
    });
}

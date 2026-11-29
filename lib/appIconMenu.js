import Gio from 'gi://Gio';

export function appMenuIcon(name) {
    return new Gio.FileIcon({file: Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
        .get_child('icons').get_child(`andromeda-${name}-symbolic.svg`)});
}

export const APP_MENU_EDGE_MARGIN = 8;

// Side names describe the arrow edge, as in St.Side: TOP opens below its source.
// Stock owns cross-axis alignment; callers retain it when applying a shifted axis.
export function appIconMenuPosition(source, size, area, side, margin = APP_MENU_EDGE_MARGIN, gap = 0) {
    const clamp = (value, start, end, length) => Math.max(start, Math.min(value, end - length));
    const left = area.x + margin, top = area.y + margin;
    const right = area.x + area.width - margin, bottom = area.y + area.height - margin;
    const vertical = side === 'top' || side === 'bottom';
    const forward = side === 'top' || side === 'left';
    const start = vertical ? source.y : source.x;
    const end = start + (vertical ? source.height : source.width);
    const length = vertical ? size.height : size.width;
    const low = vertical ? top : left, high = vertical ? bottom : right;
    const fitLow = vertical ? area.y : area.x;
    const fitHigh = fitLow + (vertical ? area.height : area.width);
    const positions = [end + gap, start - gap - length];
    const preferred = forward ? 0 : 1;
    // Preserve fitting stock placement; apply the edge inset only to the fallback.
    const fits = value => value >= fitLow && value + length <= fitHigh;
    const chosen = fits(positions[preferred]) ? preferred : fits(positions[1 - preferred]) ? 1 - preferred : preferred;
    const shifted = !positions.some(fits);
    const axis = shifted ? clamp(positions[chosen], low, high, length) : positions[chosen];
    const x = vertical ? clamp(source.x + source.width / 2 - size.width / 2, left, right, size.width) : axis;
    const y = vertical ? axis : clamp(source.y + source.height / 2 - size.height / 2, top, bottom, size.height);
    return {x, y, shifted, side: vertical ? (chosen === 0 ? 'top' : 'bottom') : (chosen === 0 ? 'left' : 'right')};
}

export const FILES_USER_DIRECTORIES = [
    {id: 'downloads', label: 'Downloads', icon: 'folder-download-symbolic', directory: 'DIRECTORY_DOWNLOAD'},
    {id: 'documents', label: 'Documents', icon: 'folder-documents-symbolic', directory: 'DIRECTORY_DOCUMENTS'},
];

// Inputs are cached async directory answers; constructing a Gio.File does no I/O.
export function filesMenuPlaces(home, specialDirs = {}, exists = {}) {
    const homeFile = Gio.File.new_for_path(home);
    return [
        {id: 'starred', label: 'Favorites', icon: 'starred-symbolic', uri: 'starred:///'},
        {id: 'computer', label: 'Computer', icon: 'computer-symbolic', uri: 'computer:///'},
        {id: 'home', label: 'Home', icon: 'user-home-symbolic', uri: homeFile.get_uri()},
        ...FILES_USER_DIRECTORIES.filter(({id}) => specialDirs[id] && exists[id] &&
            !Gio.File.new_for_path(specialDirs[id]).equal(homeFile))
            .map(row => ({...row, uri: Gio.File.new_for_path(specialDirs[row.id]).get_uri()})),
    ];
}

export function filesMenuTrash(itemCount = 0) {
    return {id: 'trash', label: 'Trash', icon: itemCount > 0 ? 'user-trash-full-symbolic' : 'user-trash-symbolic',
        uri: 'trash:///', emptyButton: itemCount > 0};
}

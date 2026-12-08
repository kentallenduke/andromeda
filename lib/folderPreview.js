export const FOLDER_ICON_SIZE = 48;
export const FOLDER_ICON_STYLE = 'andromeda-desktop-folder-icon';
// LauncherDelegate.replaceFolderWithFinalItem → createFirstItemAnimation(true).
export const FOLDER_DISSOLVE_DURATION = 200;

export function folderPreview(count, rtl = false) {
    const n = Math.min(count, 4);
    // ClippedFolderIconLayoutRule's .51/.44 scales and 1.2 radius, inside
    // a 40 dp preview area on the 48 dp circle. Three items keep the 2 × 2 grid.
    const size = 40 * (n <= 3 ? 0.51 : 0.44);
    const offset = n === 2 ? 12 : 12 * 1.12 / Math.SQRT2;
    const center = FOLDER_ICON_SIZE / 2;
    const step = rtl ? -offset : offset;
    return Array.from({length: n}, (_, i) => ({size,
        x: center - size / 2 + (n === 1 ? 0 : (i % 2 ? step : -step)),
        y: center - size / 2 + (n <= 2 ? 0 : (i < 2 ? -offset : offset))}));
}

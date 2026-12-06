import GLib from 'gi://GLib';

const loaded = new WeakSet();
const failed = new WeakSet();
let reportedFailure = false;

export function ensureClockFonts(extensionPath, fontMap) {
    if (loaded.has(fontMap))
        return true;
    if (failed.has(fontMap))
        return false;

    try {
        for (const name of ['Caveat-VF.ttf', 'Fredoka-VF.ttf']) {
            const path = GLib.build_filenamev([extensionPath, 'fonts', name]);
            if (!fontMap?.add_font_file?.(path))
                throw new Error(`Pango could not load ${name}`);
        }
        // A font map can't unregister a file, so the fonts stay loaded until logout.
        loaded.add(fontMap);
        return true;
    } catch (error) {
        if (fontMap)
            failed.add(fontMap);
        if (!reportedFailure) {
            reportedFailure = true;
            console.warn(`andromeda lock clock: ${error.message}; using Adwaita Sans`);
        }
        return false;
    }
}

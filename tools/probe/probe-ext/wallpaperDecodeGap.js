import GLib from 'gi://GLib';
import System from 'system';

export function startDecodeHeartbeat() {
    let last = GLib.get_monotonic_time();
    let worstStart = last, worstEnd = last;
    const sample = () => {
        const now = GLib.get_monotonic_time();
        if (now - last > worstEnd - worstStart) {
            worstStart = last;
            worstEnd = now;
        }
        last = now;
    };
    const heartbeat = GLib.timeout_add(GLib.PRIORITY_HIGH, 5, () => {
        sample();
        return GLib.SOURCE_CONTINUE;
    });
    return report => {
        // Include the gap between the last tick and completion.
        sample();
        GLib.source_remove(heartbeat);
        report?.(worstStart, worstEnd);
        return (worstEnd - worstStart) / 1000;
    };
}

export async function measureMainLoopGap(operation, report) {
    const stop = startDecodeHeartbeat();
    let worstGapMs;
    try {
        await operation();
    } finally {
        worstGapMs = stop(report);
    }
    return worstGapMs;
}

export async function wallpaperDecodeGap(ext, check) {
    const {clearWallpaperCache, loadWallpaper} = await import(`file://${ext.path}/lib/wallpaper.js`);
    // Use runprobe.sh's WebP fixture in every session mode.
    const uri = 'file:///usr/share/backgrounds/fedora-workstation/petals_light.webp';
    clearWallpaperCache();
    // Collect earlier steps' garbage first: in a full lane a major GC (56-66 ms) otherwise lands
    // inside this window and is measured as decode time (5-7 ms after a collection).
    System.gc();
    const worstGapMs = await measureMainLoopGap(() => loadWallpaper(uri));
    check('wallpaper-blur: decode heartbeat gap under 50 ms', worstGapMs < 50, {worstGapMs}, true);
}

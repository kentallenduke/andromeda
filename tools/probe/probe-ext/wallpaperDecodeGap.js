import GLib from 'gi://GLib';

export function startDecodeHeartbeat() {
    let last = GLib.get_monotonic_time();
    let worstGapMs = 0;
    const sample = () => {
        const now = GLib.get_monotonic_time();
        worstGapMs = Math.max(worstGapMs, (now - last) / 1000);
        last = now;
    };
    const heartbeat = GLib.timeout_add(GLib.PRIORITY_HIGH, 5, () => {
        sample();
        return GLib.SOURCE_CONTINUE;
    });
    return () => {
        // Include the gap between the last tick and completion.
        sample();
        GLib.source_remove(heartbeat);
        return worstGapMs;
    };
}

export async function measureMainLoopGap(operation) {
    const stop = startDecodeHeartbeat();
    let worstGapMs;
    try {
        await operation();
    } finally {
        worstGapMs = stop();
    }
    return worstGapMs;
}

export async function wallpaperDecodeGap(ext, check) {
    const {clearWallpaperCache, loadWallpaper} = await import(`file://${ext.path}/lib/wallpaper.js`);
    // Use runprobe.sh's WebP fixture in every session mode.
    const uri = 'file:///usr/share/backgrounds/fedora-workstation/petals_light.webp';
    clearWallpaperCache();
    const worstGapMs = await measureMainLoopGap(() => loadWallpaper(uri));
    check('wallpaper-blur: decode heartbeat gap under 50 ms', worstGapMs < 50, {worstGapMs}, true);
}

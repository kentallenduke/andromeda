// gjs -m tools/setup-illustrations-render.js <output-directory>
import Cairo from 'cairo';
import GLib from 'gi://GLib';

import {DURATIONS, ILLUSTRATIONS, SIZE} from '../setup/illustrations.js';

if (ARGV.length !== 1)
    throw new Error('Usage: gjs -m tools/setup-illustrations-render.js <output-directory>');

for (const scale of [1, 2]) {
    for (const dark of [false, true]) {
        const dir = GLib.build_filenamev([ARGV[0], `scale-${scale}-${dark ? 'dark' : 'light'}`]);
        if (GLib.mkdir_with_parents(dir, 0o755) !== 0)
            throw new Error(`Could not create ${dir}`);
        for (const [page, draw] of Object.entries(ILLUSTRATIONS)) {
            const duration = DURATIONS[page] ?? DURATIONS.quickShare;
            for (const ms of [null, ...[0.2, 0.4, 0.75].map(f => Math.round(f * duration))]) {
                const size = Math.round(SIZE * scale);
                const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, size, size);
                const cr = new Cairo.Context(surface);
                try {
                    draw(cr, size, size, ms === null ? null : ms / 1000, {dark});
                    surface.writeToPNG(GLib.build_filenamev([dir, `${page}-${ms === null ? 'still' : `${ms}ms`}.png`]));
                } finally {
                    cr.$dispose();
                }
            }
        }
        print(dir);
    }
}

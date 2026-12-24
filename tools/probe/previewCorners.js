import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {HEIGHT, WIDTH, readback, windowCornersFixture} from './windowCornersFixture.js';

// Read the view at device resolution, including the first and last pixel centers
// inside the allocation. A logical screenshot can resample those pixels.
function previewPixels(view, actor, read) {
    const fb = view.get_framebuffer(), {layout, scale} = view;
    const box = actor.get_transformed_extents();
    const edge = (position, origin) => Math.ceil((position - origin) * scale - 0.5);
    const x = edge(box.origin.x, layout.x), y = edge(box.origin.y, layout.y);
    const width = edge(box.origin.x + box.get_width(), layout.x) - x;
    const height = edge(box.origin.y + box.get_height(), layout.y) - y;
    if (x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > fb.get_width() || y + height > fb.get_height())
        throw new Error('Preview is outside the primary view');
    const pixels = new Uint8Array(width * height * 4);
    for (let row = 0; row < height; row += HEIGHT) {
        for (let col = 0; col < width; col += WIDTH) {
            const left = Math.min(x + col, fb.get_width() - WIDTH);
            const top = Math.min(y + row, fb.get_height() - HEIGHT);
            const block = read(fb, left, top);
            const bytes = Math.min(WIDTH, width - col) * 4;
            for (let i = 0; i < Math.min(HEIGHT, height - row); i++) {
                const start = ((y + row + i - top) * WIDTH + x + col - left) * 4;
                pixels.set(block.subarray(start, start + bytes), ((row + i) * width + col) * 4);
            }
        }
    }
    return {x, y, width, height, scale, pixels};
}

function compare(check, name, on, off, backdrop, bottomOnly, radius, offscreen) {
    const {width, height} = on;
    const sameBox = [off, backdrop].every(box => ['x', 'y', 'width', 'height'].every(key => box[key] === on[key]));
    if (!sameBox)
        throw new Error(`Preview moved during ${name}`);
    const pixel = (image, x, y) => [...image.pixels.subarray((y * width + x) * 4, (y * width + x + 1) * 4)];
    const corners = [];
    // Where the arc crosses the corner's diagonal, with a pixel to spare on each side.
    const arc = radius * (1 - Math.SQRT1_2);
    const outside = Math.max(1, Math.floor(arc - 0.854) - 1), inside = Math.ceil(arc - 0.146) + 1;
    for (const y of bottomOnly ? [height - 1] : [0, height - 1]) {
        for (const x of [0, width - 1]) {
            const at = (image, inset) => pixel(image, Math.abs(x - inset), Math.abs(y - inset));
            const same = (a, b) => a.every((v, i) => v === b[i]);
            const distance = (a, b) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0);
            // The offscreen clip resamples the window, so its pixels are only close.
            const isWindow = (color, window, backdrop) => offscreen ?
                distance(color, window) * 4 < distance(color, backdrop) : same(color, window) && !same(color, backdrop);
            // One pixel in: at a fractional scale the window can end just short of the last row.
            const tip = at(on, 1), square = at(off, 1), behind = at(backdrop, 1);
            const diagonal = [outside, inside].map(inset => [on, off, backdrop].map(image => at(image, inset)));
            corners.push({x, y, tip, square, behind, radius, outside, inside, diagonal, ok: same(tip, behind) && !same(tip, square) &&
                same(at(on, outside), at(backdrop, outside)) && !same(at(on, outside), at(off, outside)) &&
                isWindow(at(on, inside), at(off, inside), at(backdrop, inside))});
        }
    }
    check(`previewCorners: ${name} corners`, corners.every(corner => corner.ok), corners, true, {fatal: false});

    if (offscreen)
        return;
    // The copy tiles extend to the arc centers. Allow for their snapped edges.
    const inset = Math.ceil(radius) + 2;
    let changed = 0, count = 0;
    for (let y = 0; y < height; y++) {
        const ends = y >= height - inset || (!bottomOnly && y < inset);
        for (let x = ends ? inset : 0; x < width - (ends ? inset : 0); x++) {
            const i = (y * width + x) * 4;
            if (on.pixels[i] !== off.pixels[i] || on.pixels[i + 1] !== off.pixels[i + 1] ||
                on.pixels[i + 2] !== off.pixels[i + 2] || on.pixels[i + 3] !== off.pixels[i + 3])
                changed++;
            count++;
        }
    }
    check(`previewCorners: ${name} interior`, count > 0 && !changed, {width, height, count, changed}, true, {fatal: false});
}

export async function previewCornersProbe(ext, check, helpers) {
    const {featureReady, paintFrame, shellLogOffset, shellErrorsSince} = helpers;
    if (!['keyfile', 'memory'].includes(GLib.getenv('GSETTINGS_BACKEND')))
        throw new Error('previewCorners requires isolated settings');
    const {PreviewCornersEffect, stats} = await import(`file://${ext.path}/lib/windowCorners.js`);
    const {glassFor} = await import(`file://${ext.path}/lib/glassRegistration.js`);
    const {dir, launch, command, until, activate, toggle, overview, cleanup} = windowCornersFixture(ext, helpers);
    const {_settings: settings, _features: features} = ext.stateObj;
    const glassKey = 'frosted-glass-enabled';
    const saved = ['desks-enabled', 'taskbar-always-show', glassKey].map(key => [key, settings.get_user_value(key)]);
    const monitor = Main.layoutManager.primaryMonitor;
    const workspace = global.workspace_manager.get_active_workspace();
    const fixture = id => global.get_window_actors().find(actor => actor.mapped &&
        actor.meta_window.title === `Window corners probe ${id}`)?.meta_window;
    let read, floatingEffect;

    async function capture(actor) {
        let pixels, error;
        const id = global.stage.connect('after-paint', (_stage, view) => {
            if (view.layout.x !== monitor.x || view.layout.y !== monitor.y)
                return;
            try {
                pixels = previewPixels(view, actor, read);
            } catch (caught) {
                error = caught;
            }
        });
        try {
            await paintFrame();
            await until('primary view readback', () => pixels || error);
            if (error)
                throw error;
            return pixels;
        } finally {
            global.stage.disconnect(id);
        }
    }

    async function measure(name, actor, effectName, logicalRadius, {bottomOnly = false, offscreen = false, ring = null} = {}) {
        const clip = actor.get_effect(effectName);
        if (clip instanceof PreviewCornersEffect === offscreen || !clip.enabled)
            throw new Error(`Missing enabled preview corners on ${name}`);
        const opacity = actor.opacity, ringOpacity = ring?.opacity;
        const corners = features.get('window-corners');
        try {
            // The feature turns its effect back on whenever it checks its windows.
            corners._syncEffect = () => {};
            // A hover or active ring lies over the corners.
            if (ring)
                ring.opacity = 0;
            // A floating window can already have rounded tips of its own in the
            // overview. Isolate the host there. Elsewhere the enabled host must
            // suppress the window effect, even inside the glass flatten.
            if (bottomOnly)
                floatingEffect.enabled = false;
            const on = await capture(actor);
            const radius = logicalRadius * St.ThemeContext.get_for_stage(global.stage).scale_factor * on.scale;
            floatingEffect.enabled = false;
            clip.enabled = false;
            const off = await capture(actor);
            // Sample the actual backdrop at the tip, including gradients and shadows.
            actor.opacity = 0;
            const backdrop = await capture(actor);
            compare(check, name, on, off, backdrop, bottomOnly, radius, offscreen);
        } finally {
            delete corners._syncEffect;
            actor.opacity = opacity;
            clip.enabled = true;
            if (ring)
                ring.opacity = ringOpacity;
            floatingEffect.enabled = true;
        }
    }

    async function quickSwitch(windows, glass) {
        const feature = features.get('quick-switch');
        feature._modifierReleased = () => false;
        try {
            feature._handler(global.display, null, null,
                {is_reversed: () => false, get_mask: () => Clutter.ModifierType.MOD1_MASK});
            await until('Quick Switch at rest', () => feature._panel?.mapped && !feature._timeline &&
                feature._cards.every(card => card.preview.has_allocation()));
            if (glass) {
                await until('Quick Switch glass flatten', () => feature._panel.get_effect('andromeda-glass-flatten') &&
                    glassFor(feature._panel)?._sources.every(source => source.filled));
            }
            for (const window of windows) {
                const {preview} = feature._cards.find(card => card.window === window);
                await measure(`Quick Switch${glass ? ' with glass' : ''} ${window.title}`, preview,
                    'andromeda-quick-switch-clip', 16, {offscreen: glass});
            }
        } finally {
            feature.close(false);
            delete feature._modifierReleased;
        }
    }

    try {
        settings.set_boolean('desks-enabled', true);
        settings.set_boolean('taskbar-always-show', true);
        settings.set_boolean(glassKey, false);
        for (const name of ['desks', 'taskbar', 'quick-switch'])
            await featureReady(ext, name);
        await until('glass off', () => !features.has('frosted-glass'));
        read = await readback(ext, dir);
        launch('preview');
        await until('maximized text window', () => fixture('maximized')?.is_maximized());
        command('open floating text');
        await until('floating text window', () => fixture('floating'));
        const windows = [fixture('maximized'), fixture('floating')];
        const floating = windows[1];
        activate(floating);
        await toggle(true, [floating]);
        floatingEffect = floating.get_compositor_private().get_effect('andromeda-window-corners');
        const start = shellLogOffset(), foreign = stats.foreign;
        const desks = features.get('desks');
        await overview(true);
        try {
            const preview = window => [...desks._windows._previews.keys()].find(item => item.metaWindow === window && item.mapped);
            const thumb = () => [...desks._overview._thumbnailClips].find(actor => actor.metaWorkspace === workspace &&
                actor.monitorIndex === monitor.index && actor.mapped);
            const windowClip = 'andromeda-desks-window-clip', thumbClip = 'andromeda-desks-thumbnail-clip';
            await until('overview clips at rest', () => desks._overview._clipsAtRest() && !desks._overview._clipLater &&
                thumb()?.get_effect(thumbClip)?.enabled && windows.every(window =>
                    preview(window)?.window_container.get_effect(windowClip)?.enabled));
            await paintFrame();
            for (const window of windows)
                await measure(`overview ${window.title}`, preview(window).window_container, windowClip, 10,
                    {bottomOnly: true, ring: desks._windows._previews.get(preview(window)).ring});
            await measure('desk thumbnail', thumb(), thumbClip, 8, {ring: desks._overview._controls._thumbnailsBox._indicator});
        } finally {
            await overview(false);
        }

        const taskbar = features.get('taskbar'), previews = taskbar._previews;
        const app = Shell.WindowTracker.get_default().get_window_app(floating);
        let button;
        await until('taskbar button', () => {
            const bar = taskbar._bars.find(item => item.monitorIndex === monitor.index);
            button = bar && [...bar._allButtons()].find(item => item.app === app && item.mapped);
            return button;
        });
        try {
            previews.showFor(button, windows, () => windows, {pinned: true});
            await until('taskbar previews at rest', () => previews.opacity === 255 && previews.scale_x === 1 &&
                previews.translation_x === 0 && previews.translation_y === 0);
            const clones = actor => (actor instanceof Clutter.Clone ? [actor] : []).concat(actor.get_children().flatMap(clones));
            const holder = window => clones(previews).find(clone => clone.source === window.get_compositor_private())?.get_parent();
            // A late window change can still rebuild the cards once. Hold off any after that.
            let held = [], since = 0;
            await until('taskbar cards to stay', () => {
                const next = windows.map(holder);
                if (next.some((actor, i) => !actor || actor !== held[i])) {
                    held = next;
                    since = GLib.get_monotonic_time();
                }
                return GLib.get_monotonic_time() - since > 500000;
            });
            previews._startSync = () => {};
            previews._cancelSync();
            for (const window of windows) {
                await measure(`taskbar ${window.title}`, holder(window), 'andromeda-taskbar-window-clip', 12);
            }
        } finally {
            delete previews._startSync;
            previews.dismiss();
        }
        await quickSwitch(windows, false);
        settings.set_boolean(glassKey, true);
        await featureReady(ext, 'frosted-glass');
        await quickSwitch(windows, true);
        const warnings = shellErrorsSince(start, /window corners|CRITICAL|JS ERROR/);
        check('previewCorners: no paint warnings', !warnings.length && stats.foreign === foreign,
            {warnings, foreign: stats.foreign - foreign});
    } finally {
        try {
            await cleanup();
        } finally {
            for (const [key, value] of saved) {
                if (value)
                    settings.set_value(key, value);
                else
                    settings.reset(key);
            }
        }
    }
}

import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Quick Settings keeps its frosted glass on every frame while it turns into the edit page and back (spec 136 Rev 6).
export async function panelGlassProbe(ext, check, {featureReady, poll, probeDesktop, probeScale, wait}) {
    const {GLASS_CLASS, glassFor} = await import(`file://${ext.path}/lib/glassRegistration.js`);
    const {_settings: settings, _features: features} = ext.stateObj;
    const key = 'frosted-glass-enabled';
    const saved = settings.get_user_value(key);
    const motion = St.Settings.get();
    const factor = motion.slow_down_factor;
    const {menu} = Main.panel.statusArea.quickSettings;
    const host = menu._boxPointer;
    const state = () => {
        const effect = glassFor(host);
        return {effect: !!effect, failed: effect?._failed, box: menu.box.allocation.get_size(),
            views: [...effect?._views.values() ?? []].map(view => [view.valid, view.areaKey, view.requests])};
    };
    const glassy = () => {
        const effect = glassFor(host);
        return menu.isOpen && host.mapped && effect?._last?.valid && effect._sources[0].filled && menu.box.has_style_class_name(GLASS_CLASS);
    };
    const until = async (name, predicate) => {
        const ok = await poll(predicate, 8000, 10);
        check(`panel glass: ${name}`, ok, ok ? undefined : state());
        if (!ok)
            throw new Error(`Panel glass did not reach ${name}`);
    };
    let restoreScale;
    try {
        await probeDesktop(ext, check, 'panel glass');
        restoreScale = await probeScale(check);
        const edit = (await featureReady(ext, 'quick-settings'))._edit;
        settings.set_boolean(key, true);
        await until('switch on', () => !!features.get('frosted-glass')?._renderer);
        menu.open({animate: false});
        await until('Quick Settings is glass', glassy);
        await wait(300);

        motion.slow_down_factor = factor * 3; // Enough frames for the check on a busy machine too.
        for (const [name, run, done] of [['opening the edit page', () => edit.enter(), () => edit.editing],
            ['leaving the edit page', () => edit.leave(), () => !edit.editing]]) {
            const effect = glassFor(host);
            const draw = effect._draw;
            const paint = effect._paintGlass;
            const heights = new Set();
            let frames = 0, solidFrames = 0;
            effect._draw = function (context, item, geometry, view, direct) {
                if (direct) {
                    frames++;
                    heights.add(Math.round(geometry.local.height));
                    if (!view)
                        solidFrames++;
                }
                return draw.call(this, context, item, geometry, view, direct);
            };
            // The panel's own fill is back, so nothing is drawn behind it.
            effect._paintGlass = function (...args) {
                paint.apply(this, args);
                if (!this._sources[0].filled)
                    solidFrames++;
            };
            run();
            const started = await poll(() => edit._crossfading, 8000, 5);
            const finished = started && await poll(() => done() && !edit._crossfading, 15000, 10);
            await wait(200);
            delete effect._draw;
            delete effect._paintGlass;
            check(`panel glass: ${name} keeps the glass on every frame`,
                finished && frames >= 5 && heights.size >= 5 && solidFrames === 0 && glassy(),
                {started, finished, frames, heights: [heights.size, Math.min(...heights), Math.max(...heights)], solidFrames, ...state()});
        }
    } finally {
        motion.slow_down_factor = factor;
        menu.close({animate: false});
        if (saved)
            settings.set_value(key, saved);
        else
            settings.reset(key);
        await restoreScale?.();
    }
}

import Gio from 'gi://Gio';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Only the OSDs can capture over a fullscreen window (spec 136 Rev 35).
export async function osdFullscreenProbe(ext, check, {featureReady, pixelAt, poll, probeDesktop, probeScale,
    shot, shots, spawnTaskbarWindow, traceUnredirect, wait, windowMotionDone}) {
    const {glassFor} = await import(`file://${ext.path}/lib/glassRegistration.js`);
    const {glassStats} = await import(`file://${ext.path}/lib/glass.js`);
    const {_settings: settings, _features: features} = ext.stateObj;
    const key = 'frosted-glass-enabled';
    const saved = [key, 'liquid-glass-enabled', 'liquid-glass-strength', 'osd-enabled'].map(name => [name, settings.get_user_value(name)]);
    const clients = [];
    const manager = Main.osdWindowManager;
    let restoreScale, monitor, osd, trace;
    const until = async (name, predicate, timeout = 5000) => {
        const ok = await poll(predicate, timeout, 10);
        check(`OSD fullscreen: ${name}`, ok);
        if (!ok)
            throw new Error(`OSD fullscreen did not reach ${name}`);
    };
    const open = async color => {
        const client = spawnTaskbarWindow(ext, 'org.probe.OsdFullscreen', `--background=${color}`);
        clients.push(client);
        let window;
        await until(`${color} window opened`, () => {
            window = global.display.list_all_windows().find(item => item.get_pid() === Number(client.get_identifier()));
            return window && windowMotionDone(window);
        }, 15000);
        window.make_fullscreen();
        return window;
    };
    const activate = async window => {
        window.activate(global.get_current_time());
        await until('fullscreen window settled', () => window.fullscreen && monitor.inFullscreen &&
            global.display.focus_window === window && windowMotionDone(window));
    };
    const show = async (style, kind, name, label, level) => {
        manager.showAll(new Gio.ThemedIcon({name}), label, level, 1);
        const {actor} = osd;
        await until(`${style} ${kind} OSD has glass`, () => {
            const effect = glassFor(actor);
            return osd.kind === kind && actor.mapped && actor.opacity === 255 && actor.has_allocation() &&
                effect?._last?.valid && effect._sources[0].filled && actor.has_style_class_name('andromeda-glass');
        });
    };
    const hide = async () => {
        manager.hideAll();
        await until('OSD hidden and unredirect released', () => !osd.actor.mapped && osd.unredirect === false);
    };
    try {
        await probeDesktop(ext, check, 'OSD fullscreen');
        restoreScale = await probeScale(check);
        monitor = Main.layoutManager.primaryMonitor;
        osd = (await featureReady(ext, 'osd'))._windows[monitor.index];
        settings.set_boolean('liquid-glass-enabled', false);
        settings.set_int('liquid-glass-strength', 50);
        settings.set_boolean(key, true);
        await until('switch on', () => !!features.get('frosted-glass')?._renderer);
        const renderer = features.get('frosted-glass')._renderer;
        const red = await open('#c02020');
        let blue;
        for (const style of ['frosted', 'liquid']) {
            const liquid = style === 'liquid';
            settings.set_boolean('liquid-glass-enabled', liquid);
            await until(`${style} selected`, () => renderer.liquid === (liquid ? 0.5 : null));
            await activate(red);
            await show(style, 'volume', 'audio-volume-high-symbolic', null, 0.5);
            check(`OSD fullscreen: ${style} still blocks other surfaces`, !renderer.viewAllowed(glassFor(osd.actor)._last.layout));
            // The 40 px slider leaves 8 px above it on the 56 px pill. Sample midway through that strip.
            const [x, y] = osd.actor.get_transformed_position();
            const [width, height] = osd.actor.get_transformed_size();
            const point = [Math.round(x + width / 2), Math.round(y + height / 14)];
            const aboveRed = await pixelAt(...point);
            await until(`${style} speaker icon faded in`, () => osd.glyph.mapped && osd.glyph.get_paint_opacity() === 255);
            if (shots)
                await shot(`osd-fullscreen-${style}`, global.stage, 0);
            await hide();

            if (!blue)
                blue = await open('#2020c0');
            await activate(blue);
            await show(style, 'volume', 'audio-volume-high-symbolic', null, 0.5);
            const aboveBlue = await pixelAt(...point);
            check(`OSD fullscreen: ${style} volume shows the window through it`,
                Math.abs(aboveRed[0] - aboveBlue[0]) > 8 || Math.abs(aboveRed[2] - aboveBlue[2]) > 8,
                {point, aboveRed, aboveBlue});
            await hide();
            await show(style, 'brightness', 'display-brightness-symbolic', null, 0.5);
            await hide();
            await show(style, 'generic', 'airplane-mode-symbolic', 'Airplane mode', null);
            await hide();
            const {captures} = glassStats;
            await wait(500);
            check(`OSD fullscreen: ${style} stops capturing after hide`, glassStats.captures === captures,
                {captures, after: glassStats.captures});
        }

        // Turning the OSDs off while one shows takes its glass and its hold away too.
        trace = traceUnredirect();
        const holds = trace.holdCount();
        await show('liquid', 'volume', 'audio-volume-high-symbolic', null, 0.5);
        // The fade's own hold ends just after the OSD is opaque.
        await until('a shown OSD holds unredirect once', () => trace.holdCount() === holds + 1);
        const {actor} = osd;
        const effect = glassFor(actor);
        const hosts = features.get('frosted-glass')._hosts;
        settings.set_boolean('osd-enabled', false);
        osd = null;
        await until('OSDs off while one shows', () => !features.has('osd'));
        check('OSD fullscreen: turning OSDs off releases the glass and the hold', trace.holdCount() === holds &&
            !hosts.has(actor) && !effect.get_actor(), {before: holds, after: trace.holdCount(), host: hosts.has(actor)});
        const {captures} = glassStats;
        await wait(500);
        check('OSD fullscreen: nothing captures with the OSDs off', glassStats.captures === captures,
            {captures, after: glassStats.captures});
    } finally {
        trace?.restore();
        if (osd)
            features.get('osd')._windows.forEach(window => window.hide(true));
        for (const client of clients) {
            client.force_exit();
            await new Promise(resolve => client.wait_async(null, () => resolve()));
        }
        for (const [name, value] of saved) {
            if (value)
                settings.set_value(name, value);
            else
                settings.reset(name);
        }
        await restoreScale?.();
    }
}

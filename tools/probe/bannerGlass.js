import Gio from 'gi://Gio';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

// A banner that grows and shrinks keeps its frosted glass on every frame (spec 136 Rev 5).
export async function bannerGlassProbe(ext, check, {featureReady, poll, probeDesktop, probeScale, shot, shots, wait}) {
    const {GLASS_CLASS, glassFor} = await import(`file://${ext.path}/lib/glassRegistration.js`);
    const {stable, destroyFromStockParent} = await import(`file://${ext.path}/lib/a11y.js`);
    const {_settings: settings, _features: features} = ext.stateObj;
    const key = 'frosted-glass-enabled';
    const saved = settings.get_user_value(key);
    const motion = St.Settings.get();
    const factor = motion.slow_down_factor;
    const until = async (name, predicate, detail = () => undefined) => {
        const ok = await poll(predicate, 5000, 10);
        check(`banner glass: ${name}`, ok, ok ? undefined : detail());
        if (!ok)
            throw new Error(`Banner glass did not reach ${name}`);
    };
    const bin = Main.messageTray._bannerBin;
    const state = () => {
        const effect = glassFor(bin);
        return {effect: !!effect, failed: effect?._failed, banner: Main.messageTray._banner?.allocation.get_size(),
            views: [...effect?._views.values() ?? []].map(view => [view.valid, view.areaKey, view.requests]),
            filled: effect?._sources.map(source => source.filled)};
    };
    const glassy = banner => {
        const effect = glassFor(bin);
        return banner.mapped && effect?._last?.valid && effect._sources[0].filled && banner.has_style_class_name(GLASS_CLASS);
    };
    let restoreScale, backdrop = null, source = null;
    try {
        await probeDesktop(ext, check, 'banner glass');
        restoreScale = await probeScale(check);
        await featureReady(ext, 'notifications');
        const monitor = Main.layoutManager.primaryMonitor;
        backdrop = stable(new St.Widget({x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height,
            style: 'background-gradient-direction: horizontal; background-gradient-start: #d2512f; background-gradient-end: #2a6fd6;'}));
        Main.layoutManager.uiGroup.insert_child_above(backdrop, global.window_group);
        settings.set_boolean(key, true);
        await until('switch on', () => !!features.get('frosted-glass')?._renderer);

        source = new MessageTray.Source({title: 'Phone', iconName: 'phone-symbolic'});
        Main.messageTray.add(source);
        const notification = new MessageTray.Notification({source, title: 'Morgan', gicon: new Gio.ThemedIcon({name: 'phone-symbolic'}),
            body: 'The trail is open again, so we could start at nine and be back for lunch. '.repeat(6),
            resident: true, urgency: MessageTray.Urgency.CRITICAL});
        notification.addAction('Reply', () => {});
        notification.addAction('Mark as read', () => {});
        source.addNotification(notification);
        await until('banner shown', () => Main.messageTray._banner?.notification === notification &&
            Main.messageTray._notificationState === MessageTray.State.SHOWN);
        const banner = Main.messageTray._banner;
        banner.unexpand(false);
        await until('collapsed banner is glass', () => !banner.expanded && glassy(banner), state);
        await wait(300);

        motion.slow_down_factor = factor * 5; // Enough frames for the check on a busy machine too.
        const moving = () => banner._bodyBin.get_transition('@layout.expansion') || banner._actionBin.get_transition('scale-y');
        for (const [name, run] of [['expanding', () => banner.expand(true)], ['collapsing', () => banner.unexpand(true)],
            ['expanding again', () => banner.expand(true)]]) {
            const effect = glassFor(bin);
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
            // The banner's own fill is back, so nothing is drawn behind it.
            effect._paintGlass = function (...args) {
                paint.apply(this, args);
                if (!this._sources[0].filled)
                    solidFrames++;
            };
            const {chain} = effect._last;
            run();
            const started = !!moving();
            await poll(() => !moving(), 8000, 10);
            await wait(200);
            delete effect._draw;
            delete effect._paintGlass;
            check(`banner glass: ${name} keeps the glass on every frame`,
                started && frames >= 5 && heights.size >= 5 && solidFrames === 0 && glassFor(bin) === effect && glassy(banner),
                {started, frames, heights: heights.size, solidFrames, ...state()});
            check(`banner glass: ${name} keeps its textures`, effect._last?.chain === chain, state());
            if (shots)
                await shot(`banner-glass-${name.replaceAll(' ', '-')}`, banner, 56);
        }
    } finally {
        motion.slow_down_factor = factor;
        source?.destroy();
        await poll(() => !Main.messageTray._banner, 3000, 10);
        if (backdrop)
            destroyFromStockParent(backdrop);
        if (saved)
            settings.set_value(key, saved);
        else
            settings.reset(key);
        await restoreScale?.();
    }
}

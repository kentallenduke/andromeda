// PROBE_MODE=phone-panel-motion: open the Phone Link panel with a pointer click on the
// pill, then click off it, logging panel, bar and pill rects on every painted frame.
// Use MONITOR=2560x1600 and PROBE_SCALE=1.6666667 to advertise all three scales.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export async function phonePanelMotionProbe(ext, check, {paintFrame, poll, probeScale, log, wait}) {
    const extension = ext.stateObj;
    const settings = extension._settings;
    const saved = ['phone-enabled', 'taskbar-always-show', 'taskbar-position']
        .map(key => [key, settings.get_user_value(key)]);
    settings.set_boolean('phone-enabled', true);
    settings.set_boolean('taskbar-always-show', true);
    settings.set_string('taskbar-position', 'bottom');
    const [{PhonePanel}, {PhonePairing}] = await Promise.all([
        import(`file://${extension.path}/features/phone/panel.js`),
        import(`file://${extension.path}/lib/phoneState.js`),
    ]);
    await poll(() => extension._features.get('phone')?._panel, 10000);
    const original = extension._features.get('phone');
    const running = {state: 'running', checks: {available: true, missing: [], soft: []}, conflict: null, error: null};
    const pixel = {id: 'probe-pixel', name: 'Pixel 9', paired: true, connected: true,
        actions: {ring: true, mount: true}, battery: {charging: true, level: 72},
        connectivityReport: null, type: 'phone', mounted: false, mountUri: null};
    let devices = [{...pixel}];
    const fixture = new original.constructor(extension);
    fixture._enabled = true;
    fixture._settings = settings;
    fixture._pairing = new PhonePairing();
    fixture._service = {status: running, recheck() {}, restart() {}};
    fixture.devices = {get list() { return devices; }, refresh() {}, setFilesEnabled() {}};
    fixture._panel = new PhonePanel(fixture);
    extension._features.set('phone', fixture);
    const taskbar = () => extension._features.get('taskbar');
    const bar = () => taskbar()?._bars.find(item => item.monitorIndex === Main.layoutManager.primaryIndex);
    const uiScale = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const click = async (x, y) => {
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await wait(60);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await wait(30);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    };
    const rect = actor => {
        const r = actor.get_transformed_extents();
        return `${r.get_x().toFixed(1)},${r.get_y().toFixed(1)} ${r.get_width().toFixed(1)}x${r.get_height().toFixed(1)}`;
    };
    const barGap = (b, panel) => {
        const resting = taskbar().getBarRect(b.monitorIndex);
        const bounds = panel.get_transformed_extents();
        if (b._edgeName === 'left')
            return bounds.get_x() - (resting.x + resting.width);
        if (b._edgeName === 'right')
            return resting.x - (bounds.get_x() + bounds.get_width());
        return resting.y - (bounds.get_y() + bounds.get_height());
    };
    let overlaps = 0;
    const record = async (label, ms, settled = () => true) => {
        const t0 = GLib.get_monotonic_time();
        const panel = fixture._panel.actor;
        const id = global.stage.connect('after-paint', () => {
            const b = bar();
            const t = ((GLib.get_monotonic_time() - t0) / 1000).toFixed(0);
            const gap = panel.mapped ? barGap(b, panel) : NaN;
            const overlap = panel.mapped && gap < 8 * uiScale() - 1;
            if (overlap)
                overlaps++;
            log(`motion ${label} t=${t} panel vis=${panel.visible} op=${panel.opacity} rect=${rect(panel)} ` +
                `alloc=${panel.allocation.y1.toFixed(1)}..${panel.allocation.y2.toFixed(1)} ty=${panel.translation_y.toFixed(1)} ` +
                `sc=${panel.scale_y.toFixed(3)} bar=${rect(b)} bty=${b.translation_y.toFixed(1)} pill=${rect(b.phone)} ` +
                `checked=${b.phone.checked} gap=${gap.toFixed(1)}${overlap ? ' OVERLAP' : ''}`);
        });
        const until = t0 + ms * 1000;
        try {
            await poll(() => {
                if (GLib.get_monotonic_time() >= until && settled())
                    return true;
                global.stage.queue_redraw();
                return false;
            }, ms + 2000, 4);
        } finally {
            global.stage.disconnect(id);
        }
    };
    try {
        for (const scale of [1, 1.6666667, 2]) {
            const restoreScale = await probeScale(check, scale, false, scale === 2 ? 2 : null);
            try {
                // Let dynamic color's scale change and greeter export finish before measuring.
                await extension._features.get('dynamic-color')?.whenIdle();
                await paintFrame();
                check(`phone-panel-motion ${scale}: requested monitor and UI scale applied`, await poll(() =>
                    Math.abs(global.display.get_monitor_scale(Main.layoutManager.primaryIndex) - scale) < 0.01 &&
                    uiScale() === (scale === 2 ? 2 : 1), 2000));
                for (const [edge, variant] of [['bottom', 'steady'], ['bottom', 'update'], ['left', 'steady'], ['right', 'steady']]) {
                    const name = `phone-panel-motion ${scale} ${edge} ${variant}`;
                    settings.set_string('taskbar-position', edge);
                    const ready = await poll(() => bar()?._edgeName === edge && bar().phone?.mapped &&
                        bar().phone.has_allocation() && !taskbar()._rebuilding && !taskbar()._rebuildLater, 5000);
                    if (!ready)
                        throw new Error(`${name}: taskbar phone pill did not settle`);
                    devices = [{...pixel}];
                    fixture._service.status = variant === 'update' ? {...running, state: 'starting'} : running;
                    fixture._changed();
                    await wait(100);
                    await paintFrame();
                    overlaps = 0;
                    const bounds = bar().phone.get_transformed_extents();
                    const center = [bounds.get_x() + bounds.get_width() / 2, bounds.get_y() + bounds.get_height() / 2];
                    const panel = fixture._panel.actor;
                    const openSettled = () => fixture.panelOpen && panel.mapped && panel.opacity === 255 &&
                        panel.scale_x === 1 && panel.scale_y === 1;
                    const recording = record(`${name} open`, 400, openSettled);
                    await click(...center);
                    if (variant === 'update') {
                        // The real service answers recheck()/refresh() a few ms later.
                        await wait(20);
                        fixture._service.status = running;
                        fixture._changed();
                    }
                    await recording;
                    check(`${name}: open ends at full opacity and scale 1`, openSettled());
                    const gap = barGap(bar(), panel);
                    check(`${name}: the settled panel clears the resting bar by 8 dp`,
                        openSettled() && Math.abs(gap - 8 * uiScale()) <= 1, {gap, scale: uiScale()});
                    const monitor = Main.layoutManager.primaryMonitor;
                    const closing = record(`${name} close`, 400);
                    await click(monitor.x + (edge === 'left' ? monitor.width - 80 : 80), monitor.y + 120);
                    await closing;
                    check(`${name}: the moving panel stays at least 8 dp from the resting bar`, overlaps === 0, `${overlaps} frames`);
                    check(`${name}: closed`, await poll(() => !fixture.panelOpen && !panel.visible, 3000));
                }
            } finally {
                fixture.close(false);
                await restoreScale?.();
            }
        }
    } finally {
        fixture._cancelUi();
        fixture._panel.destroy();
        extension._features.set('phone', original);
        original._syncPills();
        for (const [key, value] of saved) {
            if (value)
                settings.set_value(key, value);
            else
                settings.reset(key);
        }
        pointer.run_dispose?.();
    }
}

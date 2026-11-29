// PROBE_MODE=phone-panel-motion: open the Phone Link panel with a pointer click on the
// pill, then click off it, logging panel, bar and pill rects on every painted frame.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export async function phonePanelMotionProbe(ext, check, {paintFrame, poll, probeScale, log, wait}) {
    const extension = ext.stateObj;
    const settings = extension._settings;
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
    const bar = () => extension._features.get('taskbar')?._bars.find(item => item.monitorIndex === Main.layoutManager.primaryIndex);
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
    let overlaps = 0;
    const record = async (label, ms, settled = () => true) => {
        const t0 = GLib.get_monotonic_time();
        const panel = fixture._panel.actor;
        const id = global.stage.connect('after-paint', () => {
            const b = bar();
            const t = ((GLib.get_monotonic_time() - t0) / 1000).toFixed(0);
            const r = panel.get_transformed_extents();
            const overlap = panel.visible && r.get_y() + r.get_height() > b.get_transformed_extents().get_y() - 11.5;
            if (overlap)
                overlaps++;
            log(`motion ${label} t=${t} panel vis=${panel.visible} op=${panel.opacity} rect=${rect(panel)} ` +
                `alloc=${panel.allocation.y1.toFixed(1)}..${panel.allocation.y2.toFixed(1)} ty=${panel.translation_y.toFixed(1)} ` +
                `sc=${panel.scale_y.toFixed(3)} bar=${rect(b)} bty=${b.translation_y.toFixed(1)} pill=${rect(b.phone)} ` +
                `checked=${b.phone.checked}${overlap ? ' OVERLAP' : ''}`);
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
    for (const scale of [1, 1.667, 2]) {
        const restoreScale = await probeScale(check, scale);
        try {
            // Let the scale change's dynamic color apply and greeter export finish before measuring.
            await ext.stateObj._features.get('dynamic-color')?.whenIdle();
            await paintFrame();
            await poll(() => bar()?.phone?.mapped && bar().phone.width > 0, 5000);
            await paintFrame();
            await wait(500);
            for (const variant of ['steady', 'update']) {
                devices = [{...pixel}];
                fixture._service.status = variant === 'update' ? {...running, state: 'starting'} : running;
                fixture._changed();
                await wait(100);
                overlaps = 0;
                const [px, py] = bar().phone.get_transformed_position();
                const center = [px + bar().phone.width / 2, py + bar().phone.height / 2];
                const panel = fixture._panel.actor;
                const openSettled = () => fixture.panelOpen && panel.opacity === 255 &&
                    panel.scale_x === 1 && panel.scale_y === 1;
                const recording = record(`${scale} ${variant} open`, 400, openSettled);
                await click(...center);
                if (variant === 'update') {
                    // The real service answers recheck()/refresh() a few ms later.
                    await wait(20);
                    fixture._service.status = running;
                    fixture._changed();
                }
                await recording;
                check(`phone-panel-motion ${scale} ${variant}: open ends at full opacity and scale 1`, openSettled());
                check(`phone-panel-motion ${scale} ${variant}: open`, fixture.panelOpen);
                check(`phone-panel-motion ${scale} ${variant}: panel keeps its 12px gap above the bar on every frame`,
                    overlaps === 0, `${overlaps} frames`);
                const monitor = Main.layoutManager.primaryMonitor;
                const closing = record(`${scale} ${variant} close`, 400);
                await click(monitor.x + 80, monitor.y + 200);
                await closing;
                check(`phone-panel-motion ${scale} ${variant}: closed`,
                    await poll(() => !fixture.panelOpen && !fixture._panel.actor.visible, 3000));
            }
        } finally {
            await restoreScale?.();
        }
    }
    fixture._panel.destroy();
    extension._features.set('phone', original);
    pointer.run_dispose?.();
}

import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {featureReady, log, magicPointerUntil, probeScale, shot, wait} from '../common.js';

// PROBE_MODE=mp-diag: Glint open timing and real virtual-pointer clicks through setup.
async function magicPointerDiag(ext, check) {
    await probeScale(check);
    await wait(1500);
    const settings = ext.stateObj._settings;
    settings.set_boolean('magic-pointer-setup-done', false);
    settings.set_boolean('magic-pointer-enabled', true);
    await featureReady(ext, 'magic-pointer');
    await wait(300);
    const feature = ext.stateObj._features.get('magic-pointer');
    const overlay = feature._overlay;
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const now = () => GLib.get_monotonic_time();
    const motion = async (x, y) => {
        pointer.notify_absolute_motion(now(), x, y);
        await wait(120);
    };
    await motion(global.stage.width / 2, global.stage.height / 2);
    await motion(global.stage.width / 2, global.stage.height / 2);
    {
        // Control: a plain modal root with a button, clicked by the same virtual pointer.
        const testRoot = new St.Widget({reactive: true, x: 0, y: 0, width: global.stage.width, height: global.stage.height});
        const testButton = new St.Button({label: 'probe', reactive: true, x: 200, y: 200, width: 160, height: 60,
            style: 'background-color: red;'});
        testRoot.add_child(testButton);
        Main.layoutManager.uiGroup.add_child(testRoot);
        const seen = [];
        testRoot.connect('captured-event', (_a, event) => {
            seen.push(event.type());
            return Clutter.EVENT_PROPAGATE;
        });
        let clicked = 0;
        testButton.connect('clicked', () => clicked++);
        const grab = Main.pushModal(testRoot);
        await wait(300);
        await motion(280, 230);
        await motion(280, 230);
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await wait(90);
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await wait(400);
        log(`mp-diag: control modal clicked=${clicked} events=${JSON.stringify(seen)}`);
        Main.popModal(grab);
        testRoot.destroy();
        await wait(200);
    }
    const bar = ext.stateObj._features.get('taskbar')?._bars?.[0];
    if (bar && !GLib.getenv('MPDIAG_RUNS')) {
        const barActor = bar.actor ?? bar;
        await shot('taskbar-idle', barActor, 0);
        const [lx, ly] = bar.launcher.get_transformed_position();
        await motion(lx + bar.launcher.width / 2, ly + bar.launcher.height / 2);
        await motion(lx + bar.launcher.width / 2, ly + bar.launcher.height / 2);
        await shot('taskbar-launcher-hover', barActor, 0);
        bar.launcher.emit('clicked', 1);
        await wait(900);
        await shot('taskbar-drawer-open', global.stage, 0);
        bar.launcher.emit('clicked', 1);
        await wait(900);
        await motion(global.stage.width / 2, global.stage.height / 2);
    }
    const runs = Number(GLib.getenv('MPDIAG_RUNS') || 3);
    for (let run = 0; run < runs; run++) {
        const t0 = now();
        const ms = () => Math.round((now() - t0) / 1000);
        const marks = {};
        const shot = Shell.Screenshot.prototype.screenshot_stage_to_content;
        Shell.Screenshot.prototype.screenshot_stage_to_content = function (...args) {
            marks.shotStart = ms();
            return shot.apply(this, args).then(value => {
                marks.shotEnd = ms();
                return value;
            });
        };
        const composite = Shell.Screenshot.composite_to_stream;
        Shell.Screenshot.composite_to_stream = function (...args) {
            marks.pngStart = ms();
            return composite.apply(this, args).then(value => {
                marks.pngEnd = ms();
                return value;
            });
        };
        const build = overlay._build;
        overlay._build = function (...args) {
            marks.buildStart = ms();
            const result = build.apply(this, args);
            marks.buildEnd = ms();
            return result;
        };
        let gap = 0, last = now();
        const tick = GLib.timeout_add(GLib.PRIORITY_HIGH, 10, () => {
            gap = Math.max(gap, (now() - last) / 1000);
            last = now();
            return GLib.SOURCE_CONTINUE;
        });
        const paint = global.stage.connect('after-paint', () => {
            if (marks.painted === undefined && overlay._root?.mapped && overlay._root.opacity > 0 && overlay._grab)
                marks.painted = ms();
        });
        try {
            feature.toggle();
            await magicPointerUntil(check, `mp-diag: run ${run} grab`, () => !!overlay._grab);
            marks.grabObserved = ms();
            await magicPointerUntil(check, `mp-diag: run ${run} painted`, () => marks.painted !== undefined);
            await wait(1500);
        } finally {
            GLib.source_remove(tick);
            global.stage.disconnect(paint);
            Shell.Screenshot.prototype.screenshot_stage_to_content = shot;
            Shell.Screenshot.composite_to_stream = composite;
            overlay._build = build;
        }
        log(`mp-diag: run ${run} timing ${JSON.stringify(marks)} maxMainLoopGap=${Math.round(gap)}ms ` +
            `monitor=${JSON.stringify(overlay._monitor)} scale=${overlay._scale} stage=${global.stage.width}x${global.stage.height}`);
        if (run < runs - 1) {
            overlay._setupFlow?.close();
            await wait(800);
            if (feature._active)
                feature.toggle();
            await wait(800);
        }
    }
    const setup = overlay._setupFlow;
    check('mp-diag: setup open', !!setup && setup._step === 0);
    const events = [];
    overlay._root.connect('captured-event', (_actor, event) => {
        const type = event.type();
        if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.BUTTON_RELEASE) {
            const source = event.get_source?.();
            const actor = global.stage.get_event_actor(event);
            events.push(`${type === Clutter.EventType.BUTTON_PRESS ? 'press' : 'release'} source=${source?.constructor?.name}:${source?.get_style_class_name?.()} eventActor=${actor?.constructor?.name}:${actor?.get_style_class_name?.()}:${actor?.label ?? ''}`);
        }
        return Clutter.EVENT_PROPAGATE;
    });
    const allEvents = [];
    overlay._root.connect('captured-event', (_actor, event) => {
        allEvents.push(`root:${event.type()}`);
        return Clutter.EVENT_PROPAGATE;
    });
    log(`mp-diag: grab=${global.stage.get_grab_actor?.()?.constructor?.name}:${global.stage.get_grab_actor?.()?.accessible_name} ` +
        `rootIsGrab=${global.stage.get_grab_actor?.() === overlay._root} modal=${Main.modalCount} actionMode=${Main.actionMode} ` +
        `keyFocus=${global.stage.key_focus?.constructor?.name} grabRevoked=${overlay._grab?.is_revoked?.()}`);
    const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
    const click = async (find, name) => {
        const actor = walk(overlay._setupFlow?.actor ?? overlay._root).find(find);
        if (!actor) {
            log(`mp-diag: click ${name}: NOT FOUND (step ${overlay._setupFlow?._step})`);
            return;
        }
        const [ax, ay] = actor.get_transformed_position();
        const [w, h] = actor.get_transformed_size();
        const x = ax + w / 2, y = ay + h / 2;
        await motion(x, y);
        await motion(x, y);
        const hit = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
        events.length = 0;
        const own = [];
        const ownId = actor.connect('captured-event', (_a, event) => {
            own.push(event.type());
            return Clutter.EVENT_PROPAGATE;
        });
        const targetName = actor.constructor.name, targetReactive = actor.reactive;
        const hitIsTarget = hit === actor || actor.contains(hit);
        const hitDescription = `${hit?.constructor?.name}:${hit?.get_style_class_name?.()}:${hit?.label ?? ''}`;
        let destroyed = false;
        actor.connect('destroy', () => destroyed = true);
        log(`mp-diag: before ${name} allEvents=${JSON.stringify(allEvents.splice(0))} pointer=${global.get_pointer().slice(0, 2)}`);
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await wait(90);
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await wait(400);
        if (!destroyed)
            actor.disconnect(ownId);
        log(`mp-diag: ${name} own=${JSON.stringify(own)} root=${JSON.stringify(allEvents.splice(0))} grab=${global.stage.get_grab_actor?.()?.constructor?.name}`);
        log(`mp-diag: click ${name} at ${Math.round(x)},${Math.round(y)} target=${targetName} reactive=${targetReactive} ` +
            `hit=${hitDescription} hitIsTarget=${hitIsTarget} ` +
            `-> step=${overlay._setupFlow?._step} provider=${overlay._setupFlow?._provider?.id} open=${!!overlay._root} events=${JSON.stringify(events)}`);
    };
    await click(a => a.label === 'Turn on', 'Turn on');
    check('mp-diag: real click Turn on reaches step 1', overlay._setupFlow?._step === 1);
    await wait(500);
    await click(a => a.accessible_role === Atk.Role.RADIO_BUTTON && !a.has_style_pseudo_class('checked'), 'other provider');
    check('mp-diag: no credential entry', walk(overlay._setupFlow.actor).every(a => !(a instanceof St.Entry)));
    await click(a => a.label === 'Next', 'Next');
    await wait(500);
    check('mp-diag: real click Next reaches step 2', overlay._setupFlow?._step === 2);
    await click(a => a.label === 'Skip', 'Skip');
    check('mp-diag: real click Skip reaches step 3', overlay._setupFlow?._step === 3);
    await click(a => a.label === 'Allow', 'Allow');
    check('mp-diag: real click Allow reaches step 4', overlay._setupFlow?._step === 4);
    await click(a => a.label === 'Done', 'Done');
    check('mp-diag: real click Done finishes', !overlay._setupFlow && settings.get_boolean('magic-pointer-setup-done'));
    if (feature._active)
        feature.toggle();
    await wait(300);
    pointer.run_dispose?.();
}

export {magicPointerDiag};

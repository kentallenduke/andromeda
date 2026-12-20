import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {allocatedBounds, featureReady, log, paintFrame, poll, shot, taskbarMove, wait} from '../common.js';

// PROBE_MODE=tooltip: films the taskbar app name label opening, sliding to a neighbor and hiding.
async function tooltipProbe(ext, check) {
    Main.overview.hide();
    await wait(1200);
    const feature = ext.stateObj._features.get('taskbar');
    const bar = feature._bars[0];
    const buttons = [...bar.buttons.values()].filter(button => button.mapped && !button.app.get_windows().length);
    check('tooltip: two windowless app buttons', buttons.length >= 2, {count: buttons.length});
    if (buttons.length < 2)
        return;
    const tooltip = feature._tooltip;
    const label = feature._tooltipLabel;
    const textBox = feature._tooltipTextBox;
    const layers = [feature._tooltipTextA, feature._tooltipTextB];
    const transitions = ['x', 'y', 'width', 'height', 'opacity', 'scale-x', 'scale-y', 'translation-x', 'translation-y'];
    const morphSettled = button => tooltip.visible && tooltip.opacity === 255 && [tooltip, label, ...layers].every(actor =>
        transitions.every(name => !actor.get_transition(name))) && !textBox.visible &&
        label.clutter_text.opacity === 255 && label.text === button.appName &&
        (bar._side || tooltip.x === feature._tooltipLeft);
    const frames = async (name, count = 6) => {
        for (let i = 0; i < count; i++) {
            log(`tooltip: ${name}-${i} visible=${tooltip.visible} opacity=${tooltip.opacity} scale=${tooltip.scale_x.toFixed(3)} ` +
                `tx=${tooltip.translation_x.toFixed(1)} ty=${tooltip.translation_y.toFixed(1)} x=${tooltip.x} ` +
                `width=${tooltip.width} pillWidth=${label.width} textOpacity=${layers[0].opacity},${layers[1].opacity}`);
            await shot(`tooltip-${name}-${i}`, bar, 120);
        }
    };
    const [a, b, c] = buttons;
    a.hover = true;
    feature.queueTooltip(a);
    await wait(310);
    await frames('open');
    // The sampled frames can end a tick before the ease does (scale 0.9999 logs as 1.000).
    await poll(() => !tooltip.get_transition('scale-x') && !tooltip.get_transition('opacity'), 1000);
    check('tooltip: label shown for the first app', tooltip.visible && tooltip.opacity === 255 && tooltip.scale_x === 1);
    a.hover = false;
    feature.queueTooltipHide(a);
    b.hover = true;
    feature.queueTooltip(b);
    await wait(40);
    check('tooltip: morph running', (tooltip.get_transition('x') || tooltip.get_transition('width')) &&
        label.clutter_text.opacity === 0 && textBox.visible && layers.some(layer => layer.text === b.appName));
    await frames('slide');
    await poll(() => morphSettled(b));
    check('tooltip: label slid to the second app', tooltip.visible && tooltip.translation_x === 0 && tooltip.opacity === 255);
    check('tooltip: morph settled', morphSettled(b));
    b.hover = false;
    feature.queueTooltipHide(b);
    await frames('hide', 4);
    await wait(300);
    check('tooltip: label hidden after leaving', !tooltip.visible);
    if (c) {
        a.hover = true;
        feature.queueTooltip(a);
        await poll(() => tooltip.visible && tooltip.opacity === 255 && tooltip.scale_x === 1 &&
            !tooltip.get_transition('scale-x') && !tooltip.get_transition('opacity'));
        a.hover = false;
        feature.queueTooltipHide(a);
        b.hover = true;
        feature.queueTooltip(b);
        // The 50 ms count from the second app's morph start, so the third app retargets a running morph.
        const morphStarted = await poll(() => !!feature._tooltipMorphIncoming &&
            layers.some(layer => layer.text === b.appName));
        await wait(50);
        check('tooltip: retarget starts during a running morph', morphStarted && !!feature._tooltipMorphIncoming,
            {started: morphStarted, running: !!feature._tooltipMorphIncoming});
        b.hover = false;
        feature.queueTooltipHide(b);
        c.hover = true;
        feature.queueTooltip(c);
        // Every painted frame of the retarget shows a name: a text layer, or the settled pill's own text.
        const blanks = [];
        let samples = 0;
        const sampleStart = GLib.get_monotonic_time();
        const sampleId = global.stage.connect('after-paint', () => {
            samples++;
            const settled = !textBox.visible && label.clutter_text.opacity === 255;
            if (!settled && Math.max(layers[0].opacity, layers[1].opacity) <= 0)
                blanks.push(Math.round((GLib.get_monotonic_time() - sampleStart) / 1000));
        });
        try {
            const opacityBefore = Math.max(layers[0].opacity, layers[1].opacity);
            await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_LOW, () => {
                resolve();
                return GLib.SOURCE_REMOVE;
            }));
            const opacityAfter = Math.max(layers[0].opacity, layers[1].opacity);
            check('tooltip: retarget keeps the visible name', opacityBefore - opacityAfter <= 40,
                {before: opacityBefore, after: opacityAfter});
            await poll(() => GLib.get_monotonic_time() - sampleStart >= 300 * 1000, 1000);
        } finally {
            global.stage.disconnect(sampleId);
        }
        check('tooltip: retarget never blanks the name', samples > 0 && !blanks.length, {samples, blankAtMs: blanks});
        await wait(200);
        check('tooltip: retarget settles on the third app', morphSettled(c));
        c.hover = false;
        feature.hideTooltip(c);
    }

    const savedPointer = global.get_pointer().slice(0, 2);
    const pointer = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    let drawer;
    try {
        drawer = await featureReady(ext, 'app-drawer');
        const launcher = bar.launcher;
        await paintFrame();
        const {x, y, width, height} = allocatedBounds(launcher);
        const launcherCenter = bar._side ? y + height / 2 : x + width / 2;
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x + width / 2), Math.round(y + height / 2));
        const shown = await poll(() => launcher.hover && tooltip.visible && tooltip.opacity === 255 &&
            tooltip.scale_x === 1 && label.text === 'Launcher', 2000);
        check('tooltip: Launcher label shown on hover', shown);
        if (!shown)
            return;
        // A label still fading from the last app glides over to the Launcher; measure where it lands.
        await poll(() => [tooltip, label, ...layers].every(actor => transitions.every(name => !actor.get_transition(name))) &&
            !textBox.visible, 2000);
        const bounds = allocatedBounds(label);
        const labelCenter = bar._side ? bounds.y + bounds.height / 2 : bounds.x + bounds.width / 2;
        check('tooltip: Launcher label centered along the bar', Math.abs(labelCenter - launcherCenter) <= 1,
            {labelCenter, launcherCenter});
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        const hidden = await poll(() => drawer.isOpen && !tooltip.visible, 2000);
        check('tooltip: launcher click hides the label while the drawer is open', hidden);
    } finally {
        try {
            if (drawer?.isOpen) {
                // The tooltip hides at the start of the reveal. Let the drawer
                // finish opening before closing it.
                check('tooltip: drawer reveal settles before cleanup',
                    await poll(() => !drawer.isAnimating, 4000, 20));
                drawer.close();
                check('tooltip: drawer closes and unmaps after the check',
                    await poll(() => !drawer._actor.mapped && !drawer.isAnimating, 4000, 20));
            }
            await taskbarMove(pointer, ...savedPointer);
        } finally {
            pointer.run_dispose();
            feature.hideTooltip();
            await featureReady(ext);
        }
    }
}

export {tooltipProbe};

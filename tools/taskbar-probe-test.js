// No display, Shell or D-Bus: node tools/taskbar-probe-test.js
/* global require, __dirname */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const source = fs.readFileSync(path.join(__dirname, 'probe/probe-ext/extension.js'), 'utf8');
const between = (text, start, end) => {
    const a = text.indexOf(start), b = text.indexOf(end, a);
    assert(a >= 0 && b > a, start);
    return text.slice(a, b);
};

async function main() {
    const helpers = between(source, 'async function taskbarInputReady(', '// MONITOR=1920x1080 MONITOR2=1920x1080');
    const Main = {sessionMode: {currentMode: 'user'}, modalCount: 0, overview: {visible: false},
        screenShield: {locked: false, _dialog: null, _longLightbox: {visible: false}, _shortLightbox: {visible: false}},
        layoutManager: {monitors: [{x: 0, y: 0, width: 1366, height: 768}]}};
    let pointerPosition = [0, 0], paints = 0, beforePoll = () => {};
    const poll = async (predicate, timeout, interval) => {
        assert(timeout > 0 && timeout <= 6000);
        assert.equal(interval, 20);
        for (let i = 0; i < 8; i++) {
            beforePoll(i);
            if (predicate()) return true;
            await Promise.resolve();
        }
        return false;
    };
    const {taskbarInputReady, taskbarMove, taskbarHover} = new Function('Main', 'global', 'GLib', 'poll', 'paintFrame',
        `${helpers} return {taskbarInputReady, taskbarMove, taskbarHover};`)(Main,
        {stage: {get_grab_actor: () => null}, get_pointer: () => pointerPosition},
        {get_monotonic_time: () => 1}, poll, async () => { paints++; });
    const checks = [];
    const check = (name, passed, details) => checks.push({name, passed, details});
    await taskbarInputReady(check, 'taskbar');
    for (const box of [Main.screenShield._shortLightbox, Main.screenShield._longLightbox]) {
        box.visible = true;
        await assert.rejects(taskbarInputReady(check, 'taskbar'), /blocked desktop input/);
        assert.equal(checks.at(-1).passed, false, 'modalCount zero alone does not prove usable input');
        box.visible = false;
    }

    for (const clockChanges of [false, true]) {
        const clock = {text: '08:12'};
        let handler, time = 0;
        const stage = {
            connect(name, callback) {
                assert.equal(name, 'after-paint');
                handler = callback;
                return 1;
            },
            disconnect(id) {
                assert.equal(id, 1);
                handler = null;
            },
        };
        const sampleIdle = new Function('global', 'GLib', 'wait',
            `${between(source, 'async function taskbarIdleStageSample(', 'async function taskbarMove(')}
            return taskbarIdleStageSample;`)({stage}, {get_monotonic_time: () => time}, async ms => {
            assert.equal(ms, 2000);
            if (clockChanges)
                clock.text = '08:13';
            time = 500000;
            handler();
        });
        assert.deepEqual(await sampleIdle(clock), {idleFrames: 1, frameMs: [500], clockPainted: clockChanges},
            'an unaccounted paint must remain distinguishable from a clock update');
        assert.equal(handler, null);
    }

    let motions = 0;
    const pointer = {notify_absolute_motion(time, x, y) {
        // Model the first motion being lost during virtual device creation.
        if (++motions > 1) pointerPosition = [x, y];
    }};
    await taskbarMove(pointer, 100.7, 90.3);
    assert.deepEqual(pointerPosition, [101, 90]);
    assert.equal(motions, 2);
    assert.equal(paints, 1);
    await assert.rejects(taskbarMove(pointer, NaN, 0), /non-finite/);
    assert.equal(motions, 2, 'invalid coordinates never reach Mutter');
    await assert.rejects(taskbarMove({notify_absolute_motion() {}}, 500, 400), /did not arrive/);

    // A neighbor's tooltip (Calendar probe) must never satisfy the target's
    // wait, even if it is fully opaque. Also require ownership, actual hover,
    // and both motion axes to settle, for bottom and side bars at all scales.
    const popup = () => ({visible: false, opacity: 255, scale_x: 1, scale_y: 1, translation_x: 0, translation_y: 0});
    for (const edge of ['bottom', 'left', 'right']) {
        for (const scale of [1, 1.6666667, 2]) {
            for (const fault of [null, 'label', 'owner', 'hover', 'motion', 'preview', 'live-preview', 'overflow']) {
                const previews = ['preview', 'live-preview'].includes(fault);
                const passes = [null, 'live-preview', 'overflow'].includes(fault);
                const button = {_bar: {monitorIndex: 0}, mapped: true, hover: true, width: 48 * scale, height: 48 * scale,
                    has_allocation: () => true, get_transformed_position: () => [60 * scale, 60 * scale],
                    get_transition: () => null, app: fault === 'overflow' ? null : {get_name: () => 'Taskbar probe 2'}};
                const expectedLabel = button.app?.get_name() ?? 'More apps';
                const feature = {_tooltip: popup(), _previews: {...popup(), _nameLabel: null},
                    _tooltipLabel: {text: 'Calendar probe'}, _tooltipButton: {}, hideTooltip() {
                        this._tooltip.visible = this._previews.visible = false;
                    }};
                let moves = 0, observedStale = false;
                const move = async (x, y) => {
                    pointerPosition = [x, y];
                    if (++moves === 1) {
                        button.hover = false;
                    } else {
                        button.hover = true;
                        feature._tooltip.visible = true;
                    }
                };
                beforePoll = i => {
                    if (moves < 2) return;
                    if (i === 0) {
                        observedStale = true;
                        return;
                    }
                    button.hover = fault !== 'hover';
                    feature._tooltipLabel.text = fault === 'label' ? 'Calendar probe' : expectedLabel;
                    feature._tooltipButton = fault === 'owner' ? {} : button;
                    feature._tooltip.translation_x = fault === 'motion' && edge !== 'bottom' ? 4 : 0;
                    feature._tooltip.translation_y = fault === 'motion' && edge === 'bottom' ? 4 : 0;
                    if (previews) {
                        feature._tooltip.visible = false;
                        feature._previews.visible = true;
                        feature._previews.button = button;
                        if (fault === 'live-preview') feature._previews._nameLabel = {text: expectedLabel};
                        // Absent rows used to lead to the _nameLabel.text throw.
                    }
                };
                const result = taskbarHover(feature, button, move, check, `taskbarPosition: ${edge} tooltip`, previews);
                if (!passes) await assert.rejects(result, /failed hover prerequisite/);
                else await result;
                assert(observedStale);
                assert.equal(checks.at(-1).passed, passes, `${edge}, ${scale}, ${fault}`);
                assert.equal(moves, 2, 'leave before entering the target');
            }
        }
    }

    // Rev 13 nests the thumbnail under a title stack. Find its card, then the
    // sibling close overlay, without depending on thumbnail ancestor depth.
    const closeSource = between(source, '        const closeThumbnail =', "        check('taskbar: preview close button is 24px'");
    const close = {width: 24, height: 24};
    const clone = {}, wrongCard = {contains: () => false};
    const card = {contains: child => child === clone, get_last_child: () => ({get_first_child: () => close})};
    assert.equal(new Function('previewCards', 'extraClone', `${closeSource} return closeThumbnail;`)(
        () => [wrongCard, card], clone), close);

    // An absent stopped signal used to subtract zero from a system-uptime
    // timestamp. Keep incomplete/cancelled samples failing, with a null duration.
    const timing = between(source, '            const {firstFrame, active, frameMs, maxGap} = minimizeMotionTiming(',
        '            check(`taskbar: ${name} frame bottom-center target');
    const minimizeMotionTiming = new Function(`${between(source, 'function minimizeMotionTiming(',
        'function desksPreviewInMotion(')} return minimizeMotionTiming;`)();
    const frames = Array.from({length: 15}, (_, i) => ({ms: 5 + 20 * i}));
    const sample = new Function('frames', 'terminalFrame', 'minimizeMotionTiming', 'started', 'stopped', 'finished', 'check',
        `const name = 'fixture', expectedDuration = 300; ${timing}`);
    for (const [stopped, finished, passes] of [[null, false, false], [90000300000, false, false],
        [90000300000, true, true]]) {
        let result;
        sample(frames, {ms: 305, t: 1}, minimizeMotionTiming, 90000000000, stopped, finished,
            (_name, passed, detail) => { result = {passed, detail}; });
        assert.equal(result.passed, passes);
        assert.equal(result.detail.measured, stopped === null ? null : 300);
        assert.equal(result.detail.active, 300);
    }
    sample(frames, null, minimizeMotionTiming, 90000000000, 90000300000, true, (_name, passed, detail) => {
        assert(!passed && detail.active === null, 'a stopped signal without a terminal tick is not a duration sample');
    });
    const gridRestoreInTime = new Function(`${between(source, 'function gridRestoreInTime(',
        'async function gridRestoreTiming(')} return gridRestoreInTime;`)();
    const beforeClose = {panelOpen: true, panelMapped: true, pageOpen: true, pageActive: true,
        collapsed: true, gridMapped: true, gridOpacity: 0};
    assert(gridRestoreInTime({beforeClose, restoredMs: 810.53, frameMs: 1000 / 60, worstFrameGapMs: 211.171}));
    assert(!gridRestoreInTime({beforeClose, restoredMs: 830, frameMs: 1000 / 60, worstFrameGapMs: 211.171}),
        'a long stall cannot enlarge the allowed frame tolerance');
    assert(!gridRestoreInTime({beforeClose, restoredMs: null, frameMs: 1000 / 60}));

    // The restoration check can see GNOME's dash background sizer warning.
    // Keep unnamed actors, other types, and runtime or shader warnings fatal.
    const taskbar = between(source, 'async function taskbar(ext, check)', 'async function deskLabel(');
    const shellLog = fs.readFileSync(path.join(__dirname, 'probe/probe-ext/shellLog.js'), 'utf8');
    const taskbarErrors = new Function('readShellLogSince', `
        ${shellLog.replace(/^export /gm, '')}
        ${between(source, 'function shellErrorsMatching(', 'function actorChain(')}
        ${between(taskbar, '    const errors =', '    const errorOffset =')}
        return errors;`);
    const allocationWarning = actor => `Clutter-WARNING **: Can't update stage views actor ${actor} is on because it needs an allocation.`;
    const stock = allocationWarning('probe-taskbar-stock-dash-sizer [ClutterActor]');
    const unnamed = allocationWarning('unnamed [ClutterActor]');
    const errors = [unnamed,
        allocationWarning('probe-taskbar-stock-dash-sizer [StWidget]'), 'JS ERROR: exception',
        'GLib-CRITICAL **: invalid actor', 'Over 50 separate programs'];
    const collect = lines => taskbarErrors(offset => {
        assert.equal(offset, 123);
        return lines.join('\n');
    })(123);
    const allocationDiagnostic = paths => `probe: allocation diagnostic: ${JSON.stringify(paths)}`;
    const iconLeaves = ['/stage/taskbar/St_Icon/Clutter_Actor', '/stage/panel/St_Icon/Clutter_Actor'];
    assert.deepEqual(collect([allocationDiagnostic(iconLeaves), unnamed]), [], 'St.Icon texture swaps are accepted');
    assert.deepEqual(collect([allocationDiagnostic([...iconLeaves, '/stage/overlay/Clutter_Actor']), unnamed]),
        [unnamed], 'another plain unallocated leaf keeps the warning');
    const critical = '(gnome-shell:123): GNOME Shell-CRITICAL **: 06:05:54.173: ';
    const ibus = critical + 'Gio.DBusError: GDBus.Error:org.freedesktop.DBus.Error.Failed: Set global engine failed: Operation was cancelled';
    const software = critical + 'Error: Wrong number of result metas returned by search provider org.gnome.Software.desktop: expected 2 but got 0';
    const otherProvider = software.replace('org.gnome.Software.desktop', 'org.gnome.Nautilus.desktop');
    const extensionFrame = '  updateSearch@file:///extensions/andromeda@kent/features/appDrawer.js:10:4';
    assert.deepEqual(collect([stock, ibus, '', '(No stack trace)', '', software, '', 'Stack trace:',
        '  _doSearch@resource:///org/gnome/shell/ui/search.js:749:25', '',
        otherProvider, ...errors]), [otherProvider, ...errors]);
    assert.deepEqual(collect([software, '', 'Stack trace:', extensionFrame, '', ibus, '', extensionFrame]),
        [software, ibus], 'a matching message with an Andromeda frame is still an error');

    // Inserting a pin gap re-centers the row after the drag's first motion.
    // Keep aiming before the live target, including on a second drawer drag.
    const dragSource = {width: 48, height: 48, get_transformed_position: () => [20, 100],
        _dragging: true, _draggable: {_grab: true, _dragActor: {}}};
    let targetX = 100, position;
    const target = {width: 48, height: 48, _slotAnimating: false,
        get_transformed_position: () => [targetX, 700], get_transition: () => null};
    const drag = new Function('pointer', 'move', 'wait', 'poll', 'paintFrame', 'until', 'now', 'Clutter',
        `${between(source, '    const dragBefore =', '    try {\n        // Share one device')} return dragBefore;`)(
        {notify_absolute_motion(_time, x, y) { position = [x, y]; }, notify_button(_time, _button, state) {
            if (state === 0) {
                dragSource._dragging = false;
                dragSource._draggable = {};
            }
        }}, async (x, y) => { position = [x, y]; }, async () => { targetX = 200; },
        async predicate => predicate(), async () => {}, async (_name, predicate) => assert(predicate()),
        () => 1, {BUTTON_PRIMARY: 1, ButtonState: {PRESSED: 1, RELEASED: 0}});
    await drag(dragSource, target, () => assert.deepEqual(position, [212, 724],
        'release follows the moved target instead of its pre-drag coordinate'));

    const appDropSourceReady = new Function(`${between(source, 'function desktopAppDropSourceReady(',
        'async function desktopAppDrop(')} return desktopAppDropSourceReady;`)();
    const muteInput = {enabled: true};
    const overflowMenu = {isOpen: true, _boxPointer: {_muteInput: muteInput}};
    const plate = {mapped: true, has_allocation: () => true,
        get_transformed_position: () => [996, 689], get_transformed_size: () => [40, 40]};
    const app = {getDragActorSource: () => plate};
    assert(!appDropSourceReady(app, overflowMenu), 'a mapped and pickable plate can still have its press muted');
    assert(appDropSourceReady(app, null), 'a shelf or drawer source has no overflow input gate');
    muteInput.enabled = false;
    assert(appDropSourceReady(app, overflowMenu), 'the same plate is ready once BoxPointer unmutes');
    overflowMenu.isOpen = false;
    assert(!appDropSourceReady(app, overflowMenu), 'a closing menu cannot start the drag');
    overflowMenu.isOpen = true;
    plate.get_transformed_size = () => [0, 40];
    assert(!appDropSourceReady(app, overflowMenu), 'unmuting still requires visible bounds');
    console.log('Desktop app drop probe: overflow presses wait for BoxPointer to unmute PASS');
    console.log('Taskbar probe: late lock fade, blocked input, pointer delivery, owned hover labels and preview teardown PASS');
}
main().catch(error => { throw error; });

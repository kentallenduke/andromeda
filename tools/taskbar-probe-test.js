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
    const helpers = between(source, 'async function taskbarInputReady(', 'function checkSideTaskbarLayout(');
    const Main = {sessionMode: {currentMode: 'user'}, modalCount: 0, overview: {visible: false},
        screenShield: {locked: false, _dialog: null, _longLightbox: {visible: false}, _shortLightbox: {visible: false}},
        layoutManager: {primaryIndex: 0, monitors: [{x: 0, y: 0, width: 1366, height: 768}]}};
    let pointerPosition = [0, 0], paints = 0, beforePoll = () => {};
    let grab = null, capture = null;
    const stage = {
        get_grab_actor: () => grab,
        connect(name, handler) {
            assert.equal(name, 'captured-event');
            assert.equal(capture, null);
            capture = handler;
            return 1;
        },
        disconnect(id) {
            assert.equal(id, 1);
            capture = null;
        },
    };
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
    const {taskbarInputReady, taskbarMove, taskbarHover} = new Function('Main', 'global', 'GLib', 'poll', 'paintFrame', 'driver',
        `${helpers} return {taskbarInputReady, taskbarMove, taskbarHover};`)(Main,
        {stage, get_pointer: () => pointerPosition}, {get_monotonic_time: () => 1}, poll, async () => { paints++; },
        {_stageGrabs: ['AppDrawerFeature._prepareOpen']});
    const checks = [];
    const check = (name, passed, details) => checks.push({name, passed, details});
    await taskbarInputReady(check, 'taskbar');
    for (const box of [Main.screenShield._shortLightbox, Main.screenShield._longLightbox]) {
        box.visible = true;
        await assert.rejects(taskbarInputReady(check, 'taskbar'), /blocked desktop input/);
        assert.equal(checks.at(-1).passed, false, 'modalCount zero alone does not prove usable input');
        box.visible = false;
    }

    {
        const {taskbarPressTarget, readyTaskbarPressTarget, aimTaskbarPress, dispatchTaskbarButton} =
            new Function('Main', 'global', 'Clutter', 'GLib', 'poll', 'allocatedBounds', 'taskbarMove', 'wait',
                `${between(source, 'function taskbarPressTarget(', 'async function taskbarPressSquish(')}
                return {taskbarPressTarget, readyTaskbarPressTarget, aimTaskbarPress, dispatchTaskbarButton};`)(
                Main, {stage}, {BUTTON_PRIMARY: 1, EVENT_PROPAGATE: false},
                {get_monotonic_time: () => time}, poll, button => button.bounds, move,
                async ms => { time += ms * 1000; });
        let time = 0, disposed = false;
        const positions = [];
        const button = x => ({mapped: true, reactive: true, has_allocation: () => true,
            child: {mapped: true, has_allocation: () => true}, bounds: {x, y: 0, width: 10, height: 10}});
        const old = button(0), replacement = button(10);
        const bar = {_edgeName: 'bottom', _alwaysShow: true, _hidden: false, launcher: old};
        const feature = {_rebuildLater: 1, getBarActor: () => bar};
        const target = () => readyTaskbarPressTarget(feature, 'bottom', 'fixture.desktop', 'launcher');
        assert.equal(target(), null, 'the old bar can already match the requested edge while rebuild is pending');
        feature._rebuildLater = 0;
        assert.equal(target().button, old);
        const oldChild = old.child;
        Object.defineProperty(old, 'child', {get() {
            assert(!disposed, 'the disposed launcher must never be read');
            return oldChild;
        }});
        async function move(_pointer, x, y) {
            positions.push([x, y]);
            bar.launcher = replacement;
            disposed = true;
        }
        const aimed = await aimTaskbarPress({}, target, 'launcher');
        assert.deepEqual(positions, [[5, 5], [15, 5]], 'aim again if moving paints a replacement');
        assert.equal(aimed.target, replacement.child);
        const live = button(20);
        bar.launcher = live;
        assert.equal(taskbarPressTarget(feature, 'bottom', 'fixture.desktop', 'launcher').target, live.child,
            'a sample looks up the current button independently of the actor it aimed at');

        const sendEvent = (type, number) => capture(stage, {type: () => type, get_button: () => number});
        const release = dispatchTaskbarButton(2, () => {
            beforePoll = i => {
                if (i === 0)
                    sendEvent(2, 3);
                else if (i === 1)
                    sendEvent(1, 1);
                else if (i === 2) {
                    sendEvent(2, 1);
                    grab = stage;
                }
            };
        });
        assert(await release, 'only the dispatched primary release completes the wait');
        assert.equal(capture, null);
        beforePoll = () => {};
        await assert.rejects(taskbarInputReady(check, 'launcher'), /blocked desktop input/);
        assert.deepEqual(checks.at(-1).details.stageGrabs, ['AppDrawerFeature._prepareOpen']);
        beforePoll = i => {
            if (i === 1)
                grab = null;
        };
        await taskbarInputReady(check, 'launcher');
        assert.equal(checks.at(-1).passed, true);
        beforePoll = () => {};
    }

    for (const litMs of [34, 302, null]) {
        let time = 1000;
        const watchGlow = new Function('GLib', `${between(source, 'function watchTaskbarGlow(',
            'async function taskbarDots(')} return watchTaskbarGlow;`)({get_monotonic_time: () => time * 1000});
        const signals = new Map();
        const glow = {visible: false, opacity: 0,
            connect(name, callback) { signals.set(name, callback); return name; },
            disconnect(name) { assert(signals.delete(name)); }};
        const dot = {visible: true, get_transition: name => name === 'scale-x'};
        const arrival = watchGlow(dot, glow);
        time = 1016;
        glow.visible = true;
        signals.get('notify::visible')();
        if (litMs !== null) {
            time = 1000 + litMs;
            glow.opacity = 3;
            signals.get('notify::opacity')();
            time = 1250 + litMs;
            glow.opacity = 255;
            signals.get('notify::opacity')();
        }
        time = 2275;
        glow.opacity = 0;
        glow.visible = false;
        signals.get('notify::visible')();
        time = 2550;
        assert.deepEqual(arrival.timing, {shownMs: 16, litMs, hiddenMs: 1275, startedTogether: true},
            'timestamp the first opacity change and hide even when the probe wakes after both deadlines');
        assert.equal(arrival.age(), 1550);
        arrival.disconnect();
        assert.equal(signals.size, 0);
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

    {
        const emitter = () => {
            const handlers = new Map();
            return {handlers, connectObject(...args) {
                for (let i = 0; i < args.length - 1; i += 2)
                    handlers.set(args[i], args[i + 1]);
            }, disconnectObject() {
                handlers.clear();
            }};
        };
        let detailed = true, time = 0;
        const traces = [];
        const theme = emitter();
        const stage = {...emitter(), name: 'stage', mapped: true};
        const group = {...emitter(), name: 'uiGroup', mapped: true, get_parent: () => stage};
        const bar = {...emitter(), name: 'taskbar', mapped: true, get_parent: () => group,
            get_children: () => [], get_transition: property => property === 'opacity'};
        const menu = {...emitter(), style_class: 'popup-menu background-menu', mapped: false, get_parent: () => group};
        stage.get_children = () => [group];
        group.get_children = () => [bar, menu];
        const tracePaints = new Function('global', 'Main', 'GObject', 'St', 'GLib', 'log',
            `${between(source, 'async function traceTaskbarIdlePaints(', 'async function taskbarIdleStageSample(')}
            return traceTaskbarIdlePaints;`)({stage}, {layoutManager: {uiGroup: group}}, {Object},
            {Widget: class {}, ThemeContext: {get_for_stage: () => theme}},
            {get_monotonic_time: () => time, getenv: () => detailed ? '1' : null},
            line => traces.push(JSON.parse(line.slice(line.indexOf('{')))));
        await tracePaints(async markSample => {
            time = 1500000;
            markSample();
            bar.handlers.get('notify')(bar, {name: 'opacity'});
            theme.handlers.get('changed')();
            time += 16000;
            stage.handlers.get('paint-view')(stage, null, {get_extents: () => ({x: 0, y: 904, width: 1536, height: 56})});
            return {idleFrames: 1};
        }, () => true);
        assert.deepEqual(traces.pop(), {samples: [1500], frames: [{ms: 1516, clip: [0, 904, 1536, 56],
            changes: ['uiGroup/taskbar opacity transition', 'St.ThemeContext changed']}]});

        detailed = false;
        const passed = ({idleFrames}) => idleFrames === 0;
        const result = await tracePaints(async markSample => {
            time += 1500000;
            markSample();
            assert(!bar.handlers.has('notify') && !theme.handlers.size, 'the default trace only watches top-level relayouts');
            menu.handlers.get('queue-relayout')();
            time += 16000;
            stage.handlers.get('paint-view')(stage, null, null);
            return {idleFrames: 1};
        }, passed);
        assert.deepEqual(result, {idleFrames: 1});
        assert.deepEqual(traces.pop(), {samples: [1500], frames: [{ms: 1516, clip: null,
            changes: ['uiGroup/popup-menu background-menu relayout']}]}, 'a failure logs hidden popup relayouts without the env var');
        await tracePaints(async () => ({idleFrames: 0}), passed);
        assert.equal(traces.length, 0, 'a successful default sample stays quiet');
        assert([stage, group, bar, menu, theme].every(actor => actor.handlers.size === 0));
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
    console.log('Taskbar probe: live press targets, release dispatch, grab cleanup, pointer delivery and preview teardown PASS');
}
main().catch(error => { throw error; });

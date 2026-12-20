// Setup defers pixel readback and vision until Done. No display, bus, models or downloads.
import Cairo from 'cairo';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';

import {ASSISTANTS, WEB_ASSISTANTS, assistantIcon, paletteRGB} from '../lib/assistants.js';
import {cubicBezier} from '../lib/easing.js';
import {visionRowSubtitle} from '../lib/magicPointerVision.js';

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
const moduleBody = path => read(path).replace(/^import .*;\n/gm, '').replace(/^export /gm, '');

{
    const stage = {key_focus: null};
    const Clutter = {EventType: {KEY_PRESS: 'key', BUTTON_PRESS: 'button'},
        ModifierType: {SHIFT_MASK: 1}, KEY_Tab: 'Tab', KEY_ISO_Left_Tab: 'ISO_Left_Tab',
        EVENT_STOP: true, EVENT_PROPAGATE: false};
    const TAB_FORWARD = 'forward', TAB_BACKWARD = 'backward';
    class Widget {
        keyboard = false;
        restyles = 0;
        vfunc_key_focus_in() { this.restyles++; }
        has_style_class_name() { return this.keyboard; }
        add_style_class_name() { this.keyboard = true; this.restyles++; }
        remove_style_class_name() { this.keyboard = false; this.restyles++; }
    }
    const {MagicPointerSetup, SetupCard} = new Function('Clutter', 'St', 'GObject', 'global', 'moduleUrl',
        moduleBody('features/magicPointerSetup.js').replaceAll('import.meta.url', 'moduleUrl') +
        '\nreturn {MagicPointerSetup, SetupCard};')(Clutter, {BoxLayout: Widget, DirectionType: {TAB_FORWARD, TAB_BACKWARD}},
        {registerClass: cls => cls}, {stage}, import.meta.url);
    const setup = new MagicPointerSetup();
    const card = setup.actor = new SetupCard();
    const first = new Widget();
    const second = new Widget();
    const focus = actor => {
        if (stage.key_focus === actor)
            return;
        stage.key_focus = actor;
        setup._syncKeyboardFocus();
    };
    let target = first, navigation;
    setup._content = {
        contains: actor => [first, second].includes(actor),
        navigate_focus: (...args) => { navigation = args; focus(target); },
    };
    setup._keyboard = false;
    const key = (symbol, state = 0) => setup._captureEvent({type: () => Clutter.EventType.KEY_PRESS,
        get_key_symbol: () => symbol, get_state: () => state});
    const click = () => setup._captureEvent({type: () => Clutter.EventType.BUTTON_PRESS});

    card.vfunc_key_focus_in();
    focus(card);
    assert(key('Tab') === Clutter.EVENT_STOP && navigation[0] === card && navigation[1] === TAB_FORWARD && navigation[2] &&
        first.keyboard && first.restyles === 1 && !second.keyboard && card.restyles === 0,
    'first Tab moves focus and restyles only the focused control');
    assert(key('Right') === Clutter.EVENT_PROPAGATE && first.restyles === 1,
        'more keys propagate without changing the focus ring');
    target = second;
    assert(key('Tab', Clutter.ModifierType.SHIFT_MASK) === Clutter.EVENT_STOP &&
        navigation[0] === first && navigation[1] === TAB_BACKWARD && second.keyboard,
    'Shift+Tab moves the ring to the previous control');
    assert(click() === Clutter.EVENT_PROPAGATE && !second.keyboard, 'a pointer press hides the current ring');
    assert(key('Tab') === Clutter.EVENT_STOP && second.keyboard, 'Tab can show the ring while focus stays on the same control');
    click();
    focus(first);
    assert(!first.keyboard, 'pointer focus clears a previously used keyboard class');
    assert(key('Right') === Clutter.EVENT_PROPAGATE && first.keyboard, 'a key restores the ring on an already focused control');
    focus(card);
    assert(key('ISO_Left_Tab') === Clutter.EVENT_STOP && navigation[1] === TAB_BACKWARD && second.keyboard &&
        card.restyles === 0, 'reverse navigation still works after returning focus to the card');
    print('Glint setup keyboard focus PASS');
}

{
    class Widget {
        constructor(props) { Object.assign(this, props); this.children = []; }
        add_child(child) { this.children.push(child); }
        add_accessible_state() {}
        remove_accessible_state() {}
        add_style_class_name() {}
        remove_style_class_name() {}
        add_style_pseudo_class() {}
        remove_style_pseudo_class() {}
        connect(_signal, callback) { this.click = callback; }
    }
    let discovered;
    const Setup = new Function('Gio', 'St', 'Atk', 'Clutter', 'Main', 'GObject', 'moduleUrl',
        'ASSISTANTS', 'WEB_ASSISTANTS', 'assistantIcon', 'isUserSession', 'checkLocalModels', 'stableTree', 'magicPointerEngine',
        moduleBody('features/magicPointerSetup.js').replaceAll('import.meta.url', 'moduleUrl') +
        '\nreturn MagicPointerSetup;')(Gio, {Widget, BoxLayout: Widget, Icon: Widget, Label: Widget, Button: Widget},
        {StateType: {}, Role: {}}, {Orientation: {}, ActorAlign: {}, BinLayout: Widget},
        {sessionMode: {}}, {registerClass: cls => cls}, import.meta.url, ASSISTANTS, WEB_ASSISTANTS,
        assistantIcon, () => true, () => new Promise(resolve => { discovered = resolve; }), () => {}, () => ({engine: 'chromium'}));
    for (const provider of [ASSISTANTS.at(-1), WEB_ASSISTANTS[0]]) {
        const setup = new Setup({});
        setup._provider = provider;
        setup._content = new Widget();
        setup._providers(() => {});
        const [rows] = setup._content.children;
        rows.children[0].click();
        discovered({models: [{id: 'test'}]});
        await Promise.resolve();
        assert(rows.children.filter(button => button.accessible_name === 'Local model').length === 1,
            'discovery adds exactly one Local model row after the user selects a web assistant');
    }
    print('Glint setup Local model discovery and selection race PASS');

    for (const [provider, saved, nextStep] of [[ASSISTANTS[0], 'gemini', 2], [ASSISTANTS[1], 'gemini', 2],
        [ASSISTANTS.at(-1), 'gemini', 3]]) {
        const writes = [];
        const values = {'magic-pointer-assistant': saved, 'magic-pointer-web-engine': 'auto'};
        const setup = new Setup({
            get_string: key => {
                assert(Object.hasOwn(values, key), `Setup reads an active key: ${key}`);
                return values[key];
            },
            set_string: (key, value) => writes.push([key, value]),
        });
        let next, step;
        Object.assign(setup, {
            _provider: provider, actor: {grab_key_focus() {}}, _content: {destroy_all_children() {}, add_child() {}},
            _scroll: {vadjustment: {}}, _stopWatching() {}, _label: text => ({text}), _gap() {}, _providers() {},
            _localPrivacy: () => '',
            _actions: actions => { next = actions.find(([label]) => label === 'Next')[1]; },
        });
        setup._screen(1);
        setup._screen = value => { step = value; };
        next();
        assert(step === nextStep && (saved === provider.id ? !writes.length :
            writes.length === 1 && writes[0].join() === `magic-pointer-assistant,${provider.id}`),
        `Choosing ${provider.id} advances and writes the Glint key only if changed`);
    }
    print('Glint setup saves its own assistant choice PASS');
}

let now = 1000;
const {SETUP_SCENES, tryDotTarget, setupSceneStyle, drawSetupScene, SetupIllustration} = new Function(
    'Cairo', 'Pango', 'PangoCairo', 'paletteRGB', 'cubicBezier', 'GObject', 'St', 'GLib',
    moduleBody('lib/setupIllustration.js') +
        '\nreturn {SETUP_SCENES, tryDotTarget, setupSceneStyle, drawSetupScene, SetupIllustration};')(
    Cairo, Pango, PangoCairo, paletteRGB, cubicBezier, {registerClass: cls => cls},
    {Widget: class {}, Settings: {get: () => ({enable_animations: true})}}, {get_monotonic_time: () => now * 1000});
assert(Object.keys(SETUP_SCENES).join(',') === 'pointer,wiggle,try' &&
    SETUP_SCENES.pointer.frames === 216 && SETUP_SCENES.wiggle.frames === 140 && SETUP_SCENES.try.frames === null,
    'setup uses the two board loops and a live trial');
assert(SETUP_SCENES.pointer.rest === 94 && SETUP_SCENES.wiggle.rest === 118 && SETUP_SCENES.try.rest === 0,
    'setup uses the approved rest frames');

const sceneColors = Object.fromEntries(['surface', 'onSurface', 'surfaceContainerHighest', 'onSurfaceVariant',
    'outlineVariant', 'primary', 'onPrimary', 'secondaryContainer', 'onSecondaryContainer'].map(role => [role, [0.5, 0.5, 0.5]]));
const font = Pango.FontDescription.from_string('Sans');
const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 348, 216);
const cr = new Cairo.Context(surface);
try {
    for (const [scene, frames] of [['pointer', [20, 50, 94, 170]], ['wiggle', [24, 44, 118]]]) {
        const style = setupSceneStyle(scene, sceneColors, ASSISTANTS[0], false, font);
        for (const frame of frames)
            drawSetupScene(cr, scene, frame, style);
    }
} finally {
    cr.$dispose();
}

for (const scale of [1, 5 / 3, 2]) {
    const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, Math.round(348 * scale), Math.round(216 * scale));
    const cr = new Cairo.Context(surface);
    cr.scale(scale, scale);
    const groups = [];
    const checked = new Proxy(cr, {get(target, name) {
        if (name === 'pushGroup') {
            return () => {
                const [x1, y1, x2, y2] = target.clipExtents();
                groups.push([x2 - x1, y2 - y1]);
                target.pushGroup();
            };
        }
        return target[name].bind(target);
    }});
    try {
        const style = setupSceneStyle('try', sceneColors, ASSISTANTS[0], false, font);
        const live = {turns: 6, stroke: 64, pips: [0, 0, 0, 0, 0, 0], hitAge: Infinity, idleAge: 2000};
        drawSetupScene(checked, 'try', 170, style, live);
        assert(groups.length === 1 && groups[0][0] < 348 / 2 && groups[0][1] < 216 / 4,
            'the widest translucent ghost composites only its travel area');
        live.hitAge = 240;
        live.pips = [1, 1, 0.8, 0.65, 0, 0];
        drawSetupScene(checked, 'try', 240, style, live);
        assert(groups.length === 1, 'the hit animation skips the hidden ghost group');
    } finally {
        cr.$dispose();
    }
}

class EventEmitter {
    emit() {}
}
const WiggleDetector = new Function('EventEmitter',
    moduleBody('lib/wiggleDetector.js') + '\nreturn WiggleDetector;')(EventEmitter);
for (const [level, [turns, ms, mouse, touchpad]] of [[6, 150, 64, 48], [5, 175, 48, 36],
    [4, 200, 32, 24], [3, 250, 24, 18]].entries()) {
    for (const isTouchpad of [false, true]) {
        const detector = new WiggleDetector(level);
        const device = isTouchpad ? 'touchpad' : 'mouse';
        assert(detector.chain === 0 && detector.turns === turns && detector.strokeMs === ms &&
            detector.lastSampleTime === null && detector.mouseStroke === mouse,
        `level ${level}: initial progress uses the mouse table`);
        assert(tryDotTarget(detector, 0, null) === 0, 'no samples leave the dots empty');
        const stride = isTouchpad ? touchpad : mouse;
        for (let i = 0; i <= turns; i++)
            detector.feed(i % 2 * stride, 0, i * 25, isTouchpad);
        const last = turns * 25;
        assert(detector.chain === turns - 1 && detector.turns === turns && detector.strokeMs === ms &&
            detector.lastSampleTime === last && detector.mouseStroke === mouse,
        `level ${level}: progress follows valid ${device} samples`);
        assert(tryDotTarget(detector, last + ms + 119, null) === turns - 1, 'fresh samples show the chain');
        assert(tryDotTarget(detector, last + ms + 120, null) === 0, 'the chain expires at strokeMs plus 120ms');
        assert(tryDotTarget(detector, last + 1499, last) === turns, 'a hit fills all dots even with stale samples');
        assert(tryDotTarget(detector, last + 1500, last) === 0, 'the hit expires after 1500ms');
        assert(tryDotTarget(detector, last + 10, last - 1490) === turns - 1, 'an expired hit yields to the live chain');
        detector.setSensitivity((level + 1) % 4);
        assert(detector.chain === 0 && detector.turns === ((level + 1) % 4 === 0 ? 6 : turns - 1) &&
            detector.lastSampleTime === last, 'a level change resets the chain and updates the dot count');
    }
}
const trial = new SetupIllustration();
const detector = new WiggleDetector(0);
let repaints = 0;
trial._area = {queue_repaint: () => repaints++};
trial._tryFrame = {pips: [0, 0, 0, 0, 0, 0]};
trial.setDetector(detector);
assert(trial._tryFrame.idleAge === 1800, 'the ghost begins fading in at the start of the trial');
now += 16;
trial._advanceTryFrame(16);
assert(trial._tryFrame.idleAge === 1816, 'the first frame shows the idle ghost before any sample');
detector.feed(0, 0, now, false);
trial._advanceTryFrame(16);
assert(trial._tryFrame.idleAge === 0, 'a pointer sample hides the idle ghost');
now += 1800;
trial._advanceTryFrame(16);
assert(trial._tryFrame.idleAge === 1800, 'the ghost begins fading back in 1800ms after the last sample');

trial._paused = true;
const pausedPips = [1, 0.5, 0, 0, 0, 0];
trial._tryFrame.pips = [...pausedPips];
const pausedPaints = repaints;
detector.setSensitivity(3);
trial.setDetector(detector);
assert(trial._tryFrame.turns === 3 && trial._tryFrame.stroke === 24 && repaints === pausedPaints + 1 &&
    trial._tryFrame.pips.every((v, i) => v === pausedPips[i]), 'paused sensitivity changes repaint and preserve dot fills');
print('Glint banners: scene timings, detector progress, idle ghost and paused sensitivity PASS');

const missingOpenVINO = {ready: false, reason: 'OpenVINO not installed: No module named openvino'};
const detectedCpu = {ready: true, device: 'CPU', detected: true};
const savedGpu = {requested: 'auto', python: '', hello: {ready: true, device: 'GPU'}};
const savedMissing = {...savedGpu, hello: missingOpenVINO};
const savedTimeout = {...savedGpu, hello: {ready: false, reason: 'Vision startup timed out'}};
const savedFallback = {requested: 'npu', hello: {ready: true, device: 'GPU', fallback: true,
    reason: 'NPU not available'}};
for (const [saved, fresh, requested, python, expected] of [
    [savedGpu, detectedCpu, 'off', '', 'On-device vision is off'],
    [savedGpu, missingOpenVINO, 'auto', '', 'OpenVINO not installed'],
    [savedFallback, detectedCpu, 'npu', '', 'NPU not available. Using GPU'],
    [savedMissing, detectedCpu, 'auto', '', 'Detected CPU'],
    [savedTimeout, detectedCpu, 'auto', '', 'Vision startup timed out'],
    [null, detectedCpu, 'auto', '', 'Detected CPU'],
    [savedGpu, detectedCpu, 'cpu', '', 'Detected CPU'],
    [savedGpu, detectedCpu, 'auto', '/custom/python', 'Detected CPU'],
    [savedGpu, null, 'auto', '', 'Using GPU'],
    [savedMissing, null, 'auto', '', 'OpenVINO not installed'],
    [savedGpu, null, 'cpu', '', 'Applies the next time Glint opens'],
    [savedGpu, null, 'auto', '/custom/python', 'Applies the next time Glint opens'],
    [null, null, 'auto', '', 'For debugging. Auto tries NPU, then GPU, then CPU'],
]) {
    const actual = visionRowSubtitle(saved, fresh, requested, python);
    assert(actual === expected, `Vision processor subtitle: expected ${expected}, got ${actual}`);
}
for (const hello of [{ready: 0}, {ready: false, reason: 17}, {ready: false, device: 17},
    {ready: false, fallback: 1}, {ready: false, detected: 1}]) {
    const invalidSaved = {...savedGpu, hello};
    assert(visionRowSubtitle(savedGpu, hello, 'auto', '') === 'Using GPU',
        `Invalid fresh hello falls back to saved status: ${JSON.stringify(hello)}`);
    assert(visionRowSubtitle(invalidSaved, detectedCpu, 'auto', '') === 'Detected CPU',
        `Invalid saved hello leaves the fresh status visible: ${JSON.stringify(hello)}`);
    assert(visionRowSubtitle(invalidSaved, null, 'cpu', '') === 'For debugging. Auto tries NPU, then GPU, then CPU',
        `Invalid saved hello is treated as absent: ${JSON.stringify(hello)}`);
}
print('Glint Vision processor subtitle precedence PASS');

const overlaySource = read('features/magicPointerOverlay.js');
const windowsSource = moduleBody('features/assistantWindows.js');
const closeHelperStreams = new Function('GLib', `${windowsSource}\nreturn closeHelperStreams;`)(GLib);
const statusSource = read('lib/magicPointerVision.js');
const scratch = GLib.dir_make_tmp('mp-setup-XXXXXX');
const forbidden = new Set(['make_directory', 'make_directory_with_parents', 'set_attribute_uint32',
    'replace_contents', 'load_contents', 'query_info', 'query_exists', 'delete']);
let syncCalls = 0;
const wrapFile = file => new Proxy(file, {get(target, key) {
    if (forbidden.has(key)) {
        return () => {
            syncCalls++;
            throw new Error(`Synchronous file operation: ${key}`);
        };
    }
    if (key === 'get_parent' || key === 'get_child')
        return (...args) => wrapFile(target[key](...args));
    const value = target[key];
    return typeof value === 'function' ? value.bind(target) : value;
}});
const gio = Object.create(Gio, {File: {value: {new_for_path: path => wrapFile(Gio.File.new_for_path(path))}}});
const glib = Object.create(GLib, {get_user_runtime_dir: {value: () => scratch}});
const {saveVisionStatus, prepareVisionDirectory} = new Function('Gio', 'GLib',
    statusSource.replace(/^import .*;\n/gm, '').replaceAll('export ', '') +
    '\nreturn {saveVisionStatus, prepareVisionDirectory};')(gio, glib);
const values = {'magic-pointer-vision-python': '', 'magic-pointer-vision-device': 'auto'};
const settings = {get_string: key => values[key], get_boolean: () => true, connectObject() {}};
const file = Gio.File.new_for_path(`${scratch}/andromeda/vision-status.json`);
try {
    const cancel = new Gio.Cancellable();
    const first = saveVisionStatus(settings, {ready: false, reason: 'first'}, cancel);
    values['magic-pointer-vision-device'] = 'gpu';
    const second = saveVisionStatus(settings, {ready: true, device: 'GPU'}, cancel);
    values['magic-pointer-vision-device'] = 'off';
    assert(!file.query_exists(null), 'status reporting returns before starting filesystem work');
    await Promise.all([first, second]);
    const status = JSON.parse(new TextDecoder().decode(file.load_contents(null)[1]));
    assert(status.hello.ready && status.hello.device === 'GPU' && status.requested === 'gpu',
        'async status writes keep arrival order and the settings at each call');
    assert(file.get_parent().query_info('unix::mode', 0, null).get_attribute_uint32('unix::mode') % 512 === 0o700 &&
        file.query_info('unix::mode', 0, null).get_attribute_uint32('unix::mode') % 512 === 0o600,
    'async directory and status file retain private permissions');
    cancel.cancel();
    await saveVisionStatus(settings, {ready: false, reason: 'canceled'}, cancel);
    assert(new TextDecoder().decode(file.load_contents(null)[1]).includes('"device":"GPU"'),
        'disable cancels queued status writes');
    let canceled = false;
    try {
        await prepareVisionDirectory(cancel);
    } catch (error) {
        canceled = error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED);
    }
    assert(canceled && syncCalls === 0, 'directory preparation is cancellable and never falls back to sync I/O');
} finally {
    if (file.query_exists(null)) file.delete(null);
    if (file.get_parent().query_exists(null)) file.get_parent().delete(null);
    Gio.File.new_for_path(scratch).delete(null);
}

let setupClosed, setupStep, spawns = 0, encodes = 0, directoryReads = 0, readbacks = 0;
values['magic-pointer-vision-device'] = 'auto';
let prepareDirectory = async () => { directoryReads++; throw new Error('unexpected directory preparation'); };
class Setup {
    constructor(_settings, _monitor, _scale, onClose) { setupClosed = onClose; }
    prepare() { this.actor = {}; }
    show(step) {
        assert(overlay._root.opacity === 0, 'the overlay is transparent while the initial screen is built');
        setupStep = step;
        return true;
    }
}
const texture = {get_width: () => 2560, get_height: () => 1600};
const pixbuf = {width: 2560, height: 1600};
const content = {get_texture: () => texture};
const shell = {ActionMode: {POPUP: 1}, Screenshot: class {
    async screenshot_stage_to_content() { return [content, 1]; }
    static async composite_to_stream() { readbacks++; return pixbuf; }
}};
let paint;
const stage = {
    connect(signal, callback) { assert(signal === 'after-paint', 'readback waits for a frame'); paint = callback; return 1; },
    disconnect() { paint = null; },
};
const monitor = {x: 0, y: 0, width: 2560, height: 1600};
const shellGlobal = {stage, get_pointer: () => [0, 0], get_window_actors: () => [],
    workspace_manager: {get_active_workspace: () => ({})}};
const main = {layoutManager: {monitors: [monitor]}, pushModal: () => ({is_revoked: () => false})};
const st = {ThemeContext: {get_for_stage: () => ({scale_factor: 1, connectObject() {}})}};
const Overlay = new Function('Gio', 'GLib', 'Shell', 'global', 'Main', 'St', 'easeActor', 'STANDARD_DECELERATE',
    'MagicPointerSetup', 'GlintActions', 'visionCommand', 'saveVisionStatus', 'prepareVisionDirectory', 'registerGlassProvider',
    'unregisterGlassProvider', 'closeHelperStreams',
    overlaySource.slice(overlaySource.indexOf('function contains(')).replace('export class ', 'return class '))(
    Gio, GLib, shell, shellGlobal, main, st, () => {}, [], Setup, class GlintActions { visionStopped() {} destroy() {} }, () => ['fixture-python'],
    () => { throw new Error('unexpected status write'); }, cancel => prepareDirectory(cancel), () => ({update: null}), () => {},
    closeHelperStreams);
const overlay = new Overlay({}, settings);
overlay._root = {mapped: true, opacity: 0, grab_key_focus() {}};
overlay._monitor = monitor;
overlay._scale = 1;
overlay._serial = 1;
overlay._selections = [];
overlay._syncScrim = overlay._startPointerTracking = overlay._hoverAt = () => {};
overlay._hover = {hide() {}};
overlay._hint = {hide() {}, show() {}};
overlay._stopVision = () => {};
overlay._spawnVisionHelper = () => { spawns++; throw new Error('setup started a process'); };
overlay._prepareSetup(content, 1);
assert(setupStep === undefined && overlay._root.opacity === 0, 'preparing the containers leaves the screen hidden');
overlay._setupResume = 3;
assert(overlay._showSetup() && setupStep === 3 && overlay._root.opacity === 255,
    'the overlay becomes visible with the saved setup screen');
overlay._cancellable = new Gio.Cancellable();
assert(!paint && !overlay._capturePromise && !readbacks && !spawns && !directoryReads,
    'setup opening starts no pixel, process or file work');
// A helper retained from an earlier activation can send its hello during setup too.
const helper = overlay._visionHelper = {ready: true};
await overlay._encodeVision(helper);
assert(!directoryReads && !overlay._visionCaptureId, 'a warm helper cannot encode setup pixels');
overlay._visionCommand = JSON.stringify(['fixture-python']);
const encode = overlay._encodeVision;
overlay._encodeVision = () => encodes++;
setupClosed(true, false);
assert(!overlay._setupFlow && paint && !readbacks && !encodes,
    'finishing setup queues readback and waits for the handoff frame');
paint();
assert(!readbacks && !encodes, 'readback starts outside the paint callback');
assert(await overlay._capturePromise === pixbuf && readbacks === 1 && encodes === 1,
    'finishing setup reads the existing capture once and resumes vision');
overlay._encodeVision = encode;

// Closing while asynchronous directory creation is outstanding cannot attach a
// file or fail a helper that the next activation might already have reused.
overlay._capturePromise = Promise.resolve(pixbuf);
overlay._visionFailed = () => { throw new Error('stale directory completion failed a retained helper'); };
for (const fail of [false, true]) {
    let completeDirectory;
    prepareDirectory = () => new Promise((resolve, reject) => {
        completeDirectory = () => fail ? reject(new Error('canceled directory creation'))
            : resolve({get_child() { throw new Error('closed overlay created a capture file'); }});
    });
    overlay._root = {};
    const encoding = overlay._encodeVision(helper);
    await Promise.resolve();
    assert(completeDirectory, 'encoding awaits asynchronous directory preparation');
    overlay._root = null;
    overlay._serial++;
    completeDirectory();
    await encoding;
    assert(!overlay._visionFile && !spawns, 'close during preparation leaves no capture or process work');
}

// The status writer belongs to the feature lifetime, even though helpers survive close.
const statusCancel = overlay._visionStatusCancellable = new Gio.Cancellable();
overlay.close = overlay._stopVision = () => {};
overlay.destroy();
assert(statusCancel.is_cancelled() && !overlay._visionStatusCancellable,
    'feature teardown cancels status I/O independently of the retained helper');
print('Magic Pointer setup: no vision process/file work after setup paint; async ordered private status I/O, resume and cancellation PASS');

for (const [hello, expectedSpawns] of [[missingOpenVINO, 1], [savedTimeout.hello, 0]]) {
    const retry = new Overlay({}, settings);
    retry._visionCommand = JSON.stringify(['fixture-python']);
    retry._saveVisionStatus = retry._updateHover = () => {};
    const input = {
        read_line_async(_priority, _cancel, callback) { callback(this, null); },
        read_line_finish_utf8() { return [JSON.stringify(hello)]; },
        close_async() {},
    };
    retry._visionHelper = {input, cancellable: new Gio.Cancellable(), exited: true};
    retry._readVision(retry._visionHelper);
    assert(retry._visionUnavailable && !retry._visionHelper, 'a failed hello stops vision');

    let attempts = 0;
    retry._spawnVisionHelper = () => { attempts++; throw new Error('fixture launch failed'); };
    retry._build = () => { retry._root = {mapped: true, grab_key_focus() {}}; };
    retry._startEnergy = retry._startPointerTracking = retry._hoverAt = () => {};
    assert(await retry.open() && paint, 'reopening Glint queues a new capture');
    paint();
    await retry._capturePromise;
    assert(attempts === expectedSpawns, `Unexpected number of Glint retries after ${hello.reason}`);
}
print('Glint retries missing OpenVINO on open and keeps other failures latched PASS');

// Authentication/message ownership without a display or session bus.
// gjs -m tools/lock-fingerprint-test.js
import Gio from 'gi://Gio';
import {LottieAnimation, animationFile} from '../lib/lottie.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.get_child('lib/bouncerFingerprint.js').load_contents(null)[1]);
let checks = 0;
function assert(value, message) {
    if (!value)
        throw new Error(message);
    checks++;
}

class Actor {
    constructor(props = {}) {
        this.signals = [];
        this.children = [];
        this.classes = new Set();
        this.visible = true;
        this.opacity = 255;
        Object.assign(this, props);
    }
    get_stage() { return this.detached ? null : {}; }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.signals.push({name: args[i], callback: args[i + 1], owner});
    }
    disconnectObject(owner) { this.signals = this.signals.filter(signal => signal.owner !== owner); }
    emit(name, ...args) {
        for (const signal of [...this.signals].filter(signal => signal.name === name))
            signal.callback(this, ...args);
    }
    has_style_class_name(name) { return this.classes.has(name); }
    remove_all_transitions() {}
    remove_transition() {}
    easeAsync(params) {
        if (this.dead)
            throw new Error('Wiggle touched a disposed label');
        if (params.mode === 'out')
            wiggles++;
        this.translation_x = params.translation_x;
        return Promise.resolve();
    }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    add_child(child) { this.children.push(child); }
    insert_child_below(child) { this.children.push(child); }
    destroy() { this.emit('destroy'); this.signals = []; this.dead = true; }
}

const MessageType = {NONE: 0, HINT: 1, INFO: 2, ERROR: 3};
const FingerprintReaderType = {NONE: 0, PRESS: 1, SWIPE: 2};
const manager = new Actor({readerType: 1});
Object.defineProperty(manager, 'readerFound', {get: () => manager.readerType !== 0});
const timers = new Map();
const idles = new Map();
let timerId = 0, wiggles = 0, completes = 0, stockFailures = 0, fades = 0, finishes = 0;
const runIdle = () => {
    const [id, callback] = idles.entries().next().value;
    idles.delete(id);
    callback();
};
const animations = new Map(['fingerprint_to_error', 'error_to_fingerprint', 'fingerprint_to_unlock'].map(name =>
    [name, new LottieAnimation(new TextDecoder().decode(animationFile(name).load_contents(null)[1]))]));
const motion = {animated: true, factor: 1};
class LottieActor extends Actor {
    get animated() { return motion.animated; }
    queue_repaint() {}
    showFrame(animation, frame) { this.stop(); this.animation = animation; this.frame = frame; }
    play(animation, complete, cap = Infinity) {
        this.showFrame(animation, animation.data.ip);
        this.duration = Math.min(Math.round(animation.duration) * motion.factor, cap);
        this.complete = complete;
        if (!this.animated)
            this.finish();
    }
    finish() {
        const complete = this.complete;
        this.stop();
        this.frame = this.animation.data.op;
        complete?.();
    }
    stop() { this.complete = null; }
}
const BouncerFingerprint = new Function('Clutter', 'GLib', 'St', 'Role', 'AuthPromptStatus',
    'getFingerprintManager', 'FingerprintReaderType', 'FINGERPRINT_AUTHENTICATION_KEY', 'MessageType',
    'wiggle', 'global', 'destroyFromStockParent', 'stable', 'animationFile', 'loadAnimation', 'LottieActor', 'motionTime', 'adjustAnimationTime',
    `${source.slice(source.indexOf('export class')).replace('export class', 'class')}\nreturn BouncerFingerprint;`)(
    {BinLayout: class {}, ActorAlign: {CENTER: 1}, AnimationMode: {EASE_OUT_QUAD: 'out', LINEAR: 'linear', EASE_IN_QUAD: 'in'}},
    {PRIORITY_DEFAULT: 0, PRIORITY_DEFAULT_IDLE: 1, SOURCE_REMOVE: false,
        timeout_add(_priority, ms, callback) { timers.set(++timerId, {ms, callback}); return timerId; },
        idle_add(_priority, callback) { idles.set(++timerId, callback); return timerId; },
        source_remove(id) { timers.delete(id); idles.delete(id); }},
    {Widget: Actor, Settings: {get: () => ({enable_animations: true})},
        ThemeContext: {get_for_stage: () => ({scale_factor: 1})}}, {FINGERPRINT: 'fingerprint'}, {VERIFICATION_FAILED: 2},
    () => manager, FingerprintReaderType, 'enable-fingerprint-authentication', MessageType,
    async actor => {
        for (const mode of ['out', 'linear', 'in'])
            await actor.easeAsync({mode, translation_x: 0});
    }, {stage: {}}, actor => actor?.destroy(), actor => actor, name => name,
    name => Promise.resolve(animations.get(name)), LottieActor, Math.round, ms => ms * motion.factor);

const settings = new Actor({enabled: true, get_boolean() { return this.enabled; }});
const fingerprintMechanism = {role: 'fingerprint', serviceName: 'gdm-fingerprint'};
const service = new Actor({_enabledMechanisms: [fingerprintMechanism],
    _onVerificationComplete() { completes++; prompt.stopSpinning(); }});
const verifier = {_authServices: [service], _settings: settings};
const message = new Actor({text: '', opacity: 0, style: null});
const prompt = new Actor({_userVerifier: verifier, _message: message,
    _entryArea: new Actor(), _inputWell: new Actor(), _passwordEntry: {text: 'typed-password'},
    _queryingService: 'gdm-password', stopSpinning() {},
    setMessage(text, type) {
        message.text = text;
        message.opacity = text ? 255 : 0;
        if (type === MessageType.ERROR)
            message.classes.add('login-dialog-message-warning');
        else
            message.classes.delete('login-dialog-message-warning');
    },
    _onShowMessage(args) {
        this.setMessage(args.message, args.type);
        this.emit('prompted');
        if (args.shouldWiggle)
            wiggles++;
        args.showMessageResolver?.(Promise.resolve());
    },
    _fadeOutMessage() { fades++; message.opacity = 0; message.emit('notify::opacity'); },
    _onVerificationFailed() { stockFailures++; this._entry.text = ''; },
    finish(callback) { finishes++; callback(); },
});
prompt._entry = prompt._passwordEntry;
prompt._chromeosInk = {text: '#ffffff', variant: '#dddddd', error: '#ffb4ab'};
const originals = new Map(['setMessage', '_onShowMessage', '_fadeOutMessage', '_onVerificationFailed', 'finish']
    .map(name => [name, prompt[name]]));
const state = new BouncerFingerprint(prompt, {onSurface: '#ffffff'});
state.enable();
const loaded = async () => { for (let i = 0; i < 3; i++) await Promise.resolve(); };
await loaded();
const glyph = state._fingerprint;
assert(state._icons.visible && glyph.animation === animations.get('fingerprint_to_error') && glyph.frame === 0 &&
    message.text === 'Touch the fingerprint sensor', 'reader and mechanism show the idle cue immediately');
assert(glyph.colours.onPrimary === '#ffffff' && message.style === 'color: #dddddd;', 'dark palette roles');
assert(glyph.colours.primary.fl === '#00000000' && glyph.colours.primary.st === '#ffffff',
    'primary disc is transparent and primary strokes use fingerprint ink');
{
    prompt.detached = true;
    const style = message.style, text = message.text;
    state._error = true;
    state._render();
    state.sync();
    state._restoreMessage();
    assert(message.style === style && message.text === text,
        'off-stage prompt updates never restyle the message or call stock setMessage');
    prompt.detached = false;
    state._error = false;
    state._fail();
    glyph.finish();
    assert(state._errorTimeout, 'error recovery is pending before unmap');
    prompt.mapped = false;
    prompt.emit('notify::mapped');
    assert(!state._errorTimeout && !glyph.complete && !state._wiggleToken,
        'unmap cancels feedback timers and animation continuations');
    assert(!state._error, 'unmap mid-error drops the error state');
    message.style = 'color: #123456;';
    prompt.mapped = true;
    prompt.emit('notify::mapped');
    prompt.emit('notify::mapped');
    assert(idles.size === 1 && message.style === 'color: #123456;',
        'map notifications must coalesce and leave the stock message alone');
    prompt.mapped = false;
    prompt.emit('notify::mapped');
    runIdle();
    assert(message.style === 'color: #123456;' && !state._mapIdle,
        'the queued sync must skip a prompt that has unmapped');
    prompt.mapped = true;
    prompt.emit('notify::mapped');
    runIdle();
    assert(!state._error && glyph.animation === animations.get('fingerprint_to_error') &&
        glyph.frame === animations.get('fingerprint_to_error').data.ip && message.style === 'color: #dddddd;',
        'the deferred remap refreshes the message and returns the glyph to its idle frame');
    state._reset();
}
const send = async (serviceName, text, type) => {
    verifier.currentMessage = {serviceName};
    let resolved;
    prompt._onShowMessage({message: text, type, shouldWiggle: type === MessageType.ERROR,
        showMessageResolver: promise => (resolved = promise)});
    await resolved;
    verifier.currentMessage = null;
};
await send('gdm-fingerprint', 'untranslated fingerprint info', MessageType.HINT);
prompt._fadeOutMessage();
assert(!fades && message.opacity === 255, 'typing does not fade the persistent fingerprint hint');
await send('gdm-fingerprint', 'Failed to match fingerprint', MessageType.ERROR);
assert(message.text === 'Fingerprint not recognized' && wiggles === 1 && timers.size === 0 &&
    glyph.animation === animations.get('fingerprint_to_error') && glyph.complete,
    'one scan produces one error, wiggle and fingerprint-to-error morph');
assert(message.style === 'color: #ffb4ab;' && glyph.colours.red200 === '#ffb4ab', 'scan error palette');
glyph.finish();
assert(glyph.frame === 21 && timers.size === 1, 'hold begins after the error morph finishes');
assert([...timers.values()][0].ms === 1500, 'recovery uses the 1500 ms source duration');
prompt._onVerificationFailed({serviceName: 'gdm-fingerprint', canRetry: true});
assert(prompt._entry.text === 'typed-password' && !stockFailures, 'fingerprint conversation failure preserves typed password');
await send('gdm-password', 'Incorrect password', MessageType.ERROR);
await send('gdm-fingerprint', '(or place finger on reader)', MessageType.HINT);
assert(message.text === 'Incorrect password', 'a fingerprint hint cannot overwrite a visible password error');
const recover = [...timers.values()][0].callback;
timers.clear();
recover();
assert(glyph.animation === animations.get('error_to_fingerprint') && glyph.complete && state._error,
    'after the hold, error morphs back before the hint returns');
glyph.finish();
assert(message.text === 'Incorrect password' && glyph.colours.onPrimary === '#ffffff',
    'scan recovery restores the glyph while preserving the password error');
prompt._fadeOutMessage();
assert(fades === 1 && message.text === 'Touch the fingerprint sensor' && message.opacity === 255,
    'the stock password-message fade returns to the idle line');
manager.readerType = FingerprintReaderType.SWIPE;
manager.emit('reader-type-changed');
assert(message.text === 'Swipe your finger across the sensor', 'swipe readers have the swipe instruction');
prompt._chromeosInk = {text: '#1f1f1f', variant: '#44474a', error: '#ba1a1a'};
state.sync();
assert(glyph.colours.onPrimary === '#1f1f1f' && message.style === 'color: #44474a;', 'light page roles refresh');
await send('gdm-fingerprint', 'bad scan', MessageType.ERROR);
assert(message.style === 'color: #ba1a1a;' && glyph.colours.red200 === '#ba1a1a', 'light error roles');
service._onVerificationComplete('gdm-password');
assert(completes === 1 && !state._success, 'password success does not animate the fingerprint');
service._onVerificationComplete('gdm-fingerprint');
assert(completes === 1 && glyph.animation === animations.get('fingerprint_to_unlock') && glyph.duration === 517 &&
    timers.size === 1 && [...timers.values()][0].ms === 517, 'success morph holds stock completion with a 517 ms watchdog');
let unlocked = false;
prompt.finish(() => { unlocked = true; });
assert(!finishes && !unlocked, 'logind unlock also waits before clearing the verifier');
service._onVerificationComplete('gdm-fingerprint');
glyph.finish();
assert(completes === 2 && !state._completion && timers.size === 0 && glyph.frame === 31,
    'success releases stock exactly once after painting the open lock');
assert(finishes === 1 && unlocked, 'morph completion resumes the real stock finish/unlock path');

state._reset();
service._onVerificationComplete('gdm-fingerprint');
const watchdog = [...timers.values()][0].callback;
timers.clear();
watchdog();
assert(completes === 3 && !state._completion && !glyph.complete && glyph.frame === 31,
    'watchdog finishes the frame and releases stock when the clock stalls');
state._reset();
motion.animated = false;
service._onVerificationComplete('gdm-fingerprint');
assert(completes === 4 && timers.size === 0 && glyph.frame === 31, 'motion off never delays verification');
state._reset();
await send('gdm-fingerprint', 'bad scan with motion off', MessageType.ERROR);
assert(glyph.frame === 21 && timers.size === 1, 'motion off jumps to exclamation then holds');
const reducedRecovery = [...timers.values()][0].callback;
timers.clear();
reducedRecovery();
assert(!state._error && glyph.frame === 25 && message.text === 'Swipe your finger across the sensor',
    'motion off recovery jumps to fingerprint');
motion.animated = true;
for (const reason of ['reader', 'setting', 'mechanism', 'entry']) {
    manager.readerType = reason === 'reader' ? 0 : 1;
    settings.enabled = reason !== 'setting';
    service._enabledMechanisms = reason === 'mechanism' ? [] : [fingerprintMechanism];
    prompt._entry = reason === 'entry' ? {} : prompt._passwordEntry;
    state.sync();
    assert(!state._icons.visible && timers.size === 0, `${reason} absence removes the glyph with no reserved row`);
}
prompt._entry = prompt._passwordEntry;
state.sync();
await send('gdm-fingerprint', 'bad scan during disable', MessageType.ERROR);
const retained = prompt._onShowMessage;
const retainedSuccess = service._onVerificationComplete;
const icons = state._icons;
prompt.emit('notify::mapped');
assert(idles.size === 1, 'remap schedules a sync before live teardown');
state.disable();
assert(!idles.size && !state._mapIdle && timers.size === 0 && icons.dead &&
    message.text === 'bad scan during disable' && message.style === null,
    'disable cancels feedback, removes actors, and restores raw stock message/style');
assert([...originals].every(([name, original]) => prompt[name] === original), 'all prompt method descriptors restored');
assert([prompt, prompt._entryArea, message, settings, manager, service].every(actor => actor.signals.length === 0),
    'all owned signals disconnected');
retained.call(prompt, {message: 'after disable', type: MessageType.INFO});
retainedSuccess.call(service, 'gdm-fingerprint');
assert(message.text === 'after disable' && completes === 5, 'retained wrappers fall back after disable');
state.enable();
await loaded();
service._onVerificationComplete('gdm-fingerprint');
const footer = new Actor();
let spinnerStops = 0;
prompt.stopSpinning = () => {
    assert(!footer.dead, 'held fingerprint success must stop spinning before the footer is disposed');
    spinnerStops++;
};
// Run the actual lock teardown around prompt undressing with a held success.
const lockSource = new TextDecoder().decode(root.get_child('features/lockScreen.js').load_contents(null)[1]);
const teardownStart = lockSource.indexOf('        const dialog = this.dialog;', lockSource.indexOf('    destroy(restore = true)'));
const teardown = lockSource.slice(teardownStart, lockSource.indexOf('        dialog._notificationsBox.translation_y = 0;', teardownStart));
const lock = {dialog: {_adjustment: new Actor(), _clock: {_hint: new Actor()},
    _promptBox: {get_children: () => [prompt]}},
    _scrim: new Actor(), _veil: new Actor(), _mainBox: {}, _stockLayout: {},
    large: new Actor(), lockIcon: new Actor(), charging: new Actor(), backButton: new Actor(),
    signInButton: footer, _card: new Actor(), undressPrompt() { state.disable(); }};
new Function('AuthPrompt', teardown).call(lock, Actor);
assert(spinnerStops === 1 && footer.dead, 'lock disable releases held success before destroying the shared footer');
prompt.stopSpinning = () => {};
assert(completes === 6 && timers.size === 0, 'disable releases an already authenticated user and cancels the watchdog');
state.enable();
await loaded();
for (const factor of [0.25, 0.5, 1, 2]) {
    motion.factor = factor;
    state._reset();
    const before = completes;
    service._onVerificationComplete('gdm-fingerprint');
    const duration = Math.min(517 * factor, 600);
    assert(state._fingerprint.duration === duration && [...timers.values()][0].ms === duration && completes === before,
        `success/${factor}: animation and watchdog share adjusted duration within the 600 ms cap`);
    const scaledWatchdog = [...timers.values()][0].callback;
    timers.clear();
    scaledWatchdog();
    assert(completes === before + 1 && !state._completion && state._fingerprint.frame === 31,
        'adjusted watchdog paints the end frame and releases stock exactly once');
}
motion.factor = 1;
const beforeDestroy = completes;
service._onVerificationComplete('gdm-fingerprint');
// A stopped native transition settles its promise after disable. Stock's
// multi-leg wiggle would then start its next leg on the disposed label.
const pendingWiggle = send('gdm-fingerprint', 'bad scan during destroy', MessageType.ERROR);
// AuthPrompt destroys the verifier (including its settings reference) before its
// own later destroy handlers; children must not be accessed by our teardown.
verifier._settings = null;
prompt.emit('notify::mapped');
assert(idles.size === 1, 'remap schedules a sync before destruction');
state.disable(false);
message.dead = true;
await pendingWiggle;
assert(!state._wiggleToken, 'destroy invalidates pending wiggle continuations');
assert(!idles.size && !state._mapIdle && timers.size === 0 && manager.signals.length === 0 && settings.signals.length === 0,
    'destroy cleanup survives the stock verifier clearing its settings');
assert(completes === beforeDestroy && !state._completion, 'destroy never calls back into a disposed verifier');

{
    const methods = lockSource.slice(lockSource.indexOf('    dressPrompt(prompt) {'),
        lockSource.indexOf('    cancelPromptPaint() {'));
    const lockPrompt = new Function('St', 'Clutter', 'stable', 'dressBouncerPrompt',
        'undressBouncerPrompt', 'bindBouncerActions', 'hideCancelButton', `return class {${methods}};`)(
        {Widget: Actor, BoxLayout: Actor, Button: class extends Actor { connect() {} }, Label: Actor, Icon: Actor},
        {Orientation: {VERTICAL: 1}, ActorAlign: {CENTER: 1}}, actor => actor,
        (prompt, {palette}) => {
            prompt._chromeosTitle = {};
            prompt._chromeosFingerprint = new BouncerFingerprint(prompt, palette);
            prompt._chromeosFingerprint.enable();
        }, prompt => {
            prompt._chromeosFingerprint.disable();
            delete prompt._chromeosMessageStyle;
        }, () => {}, () => {});
    const stockStyle = 'font-weight: bold;';
    const label = new Actor({text: '', opacity: 0, style: stockStyle});
    const entry = new Actor();
    const inputWell = new Actor({insert_child_above() {}});
    const dressed = new Actor({_userVerifier: {_authServices: [service], _settings: settings},
        _message: label, _entry: entry, _passwordEntry: entry, _textEntry: new Actor(),
        _entryArea: new Actor(), _inputWell: inputWell, _userWell: new Actor(),
        connect() {}, disconnect() {}, remove_style_class_name() {},
        setMessage(text) { label.text = text; label.opacity = text ? 255 : 0; }});
    const palette = {onSurface: '#ffffff', onSurfaceVariant: '#eeeeee', error: '#ffb4ab'};
    const context = Object.assign(new lockPrompt(), {dialog: {_otherUserButton: new Actor()}, _palette: palette,
        _settings: {connect() {}, disconnect() {}, get_boolean: () => false},
        _syncPromptInk(prompt) {
            assert(label.style === 'color: #eeeeee;', 'an active reader can restyle the message during attachment');
            prompt._chromeosInk = {sheet: true};
            label.style = 'color: #333333;';
        }});
    context.dressPrompt(dressed);
    assert(dressed._chromeosMessageStyle === stockStyle, 'the lock must capture the style before fingerprint attaches');
    context.undressPrompt(dressed);
    assert(label.style === stockStyle && !dressed._chromeosFingerprint._enabled,
        'undressing the sheet restores stock after fingerprint teardown');
}
print(`Lock fingerprint: ${checks} checks PASS`);

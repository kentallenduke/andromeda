import Gio from 'gi://Gio';
import GLib from 'gi://GLib';


import {DEFAULT_LANGUAGE_SUBTITLE, DICTATION_LANGUAGES, DICTATION_LANGUAGE_CHOICES,
    dictationLanguageSubtitle, helperOptions, modelStatus} from '../lib/ramblerHelper.js';
import {SpeechService} from '../lib/speechService.js';
import {IM_FOCUS_TIMEOUT, INPUT_TIMEOUT, RamblerSession, TAP_TIME, prepareDictation, waitForInputFocus} from '../lib/ramblerSession.js';

const check = (passed, name) => {
    if (!passed)
        throw new Error(name);
};

class Clock {
    time = 0;
    timers = new Set();
    now = () => this.time;
    after = (ms, callback) => {
        const timer = {time: this.time + ms, callback};
        this.timers.add(timer);
        return () => this.timers.delete(timer);
    };

    async advance(ms) {
        const end = this.time + ms;
        for (;;) {
            const next = [...this.timers].sort((a, b) => a.time - b.time)[0];
            if (!next || next.time > end)
                break;
            this.time = next.time;
            this.timers.delete(next);
            next.callback();
            await Promise.resolve();
        }
        this.time = end;
        await Promise.resolve();
    }
}

function ramblerSource() {
    return `${plain('features/speechFeature.js')}
${plain('features/rambler.js')}`;
}

function fixture(Session = RamblerSession) {
    const clock = new Clock();
    const context = {window: {}, keycode: 40, mask: 64, shortcut: 'Super+D', hadImFocus: true};
    const state = {mods: context.mask, focused: context.window, im: true, grabbed: false,
        visible: false, unredirect: 0, fade: 0, language: 'en'};
    const commands = [], requests = [], delivered = [];
    const show = (title, options) => {
        if (!state.visible)
            state.unredirect++;
        state.visible = true;
        state.title = title;
        state.options = options;
    };
    const session = new Session({
        clock,
        helper: {
            send(command, id, fields) {
                commands.push(command);
                requests.push({command, id, ...fields});
                return true;
            },
            restart: () => commands.push('restart'),
            kill: () => commands.push('kill'),
        },
        pill: {
            listening: toggle => {
                state.toggleSubtitle = toggle;
                show('Listening');
            },
            grab: () => {
                check(commands.at(-1) === 'start' && state.visible, 'send start and show before taking modal');
                state.grabbed = !state.rejectGrab;
                return state.grabbed;
            },
            ungrab: () => { state.grabbed = false; },
            writing: () => {
                check(commands.at(-1) === 'stop' && !state.grabbed, 'stop and pop modal before writing');
                show('Writing…');
            },
            live: () => { state.live = true; },
            level: value => { state.level = value; },
            message: show,
            hide: (fade = 0) => {
                if (state.visible)
                    state.unredirect--;
                state.visible = false;
                state.fade = fade;
            },
        },
        target: {
            modifiers: () => state.mods,
            isFocused: target => state.focused === target.window,
            async insert(text, target, onInserted, inputDeadline) {
                state.inserting = true;
                const canInsert = () => state.inserting && state.focused === target.window;
                const focused = await waitForInputFocus({now: clock.now, inputDeadline,
                    delay: ms => new Promise(resolve => {
                        const cancel = clock.after(ms, () => {
                            state.cancelDelay = null;
                            resolve(true);
                        });
                        state.cancelDelay = () => {
                            cancel();
                            resolve(false);
                        };
                    }), canInsert, hasFocus: () => state.im});
                if (!focused || !canInsert() || !state.im)
                    return false;
                delivered.push(['commit', text]);
                onInserted();
                return true;
            },
            cancelInsert() {
                state.inserting = false;
                state.cancelDelay?.();
                state.cancelDelay = null;
            },
            copy: text => delivered.push(['copy', text]),
            language: () => state.language,
        },
    });
    const press = message => session.press(context, message);
    const toggle = () => session.press({...context, toggle: true, mask: 0, keycode: null});
    const keyUp = () => session.keyReleased(context.keycode);
    const superUp = () => {
        state.mods = 0;
        session.modifiersChanged();
    };
    const result = async (text = 'Meet tomorrow.', fields = {}) => {
        const id = requests.findLast(({command}) => command === 'start')?.id;
        session.event({event: 'result', raw: 'ignored', text, id, ...fields});
        await clock.advance(0);
        await clock.advance(0);
    };
    return {clock, context, state, session, commands, requests, delivered, press, toggle, keyUp, superUp, result};
}

{
    const f = fixture();
    f.press();
    await f.clock.advance(299);
    f.keyUp();
    check(f.commands.join() === 'start,cancel' && !f.state.grabbed &&
        f.state.title === 'Hold Super+D and speak', 'tap cancels capture and shows the shortcut hint');
    await f.result();
    check(!f.delivered.length, 'tap inserts nothing even if a late result arrives');
    await f.clock.advance(2500);
    check(!f.state.visible && f.state.fade === 100 && f.state.unredirect === 0, 'hint expires and releases unredirect');
}

{
    const f = fixture();
    let taps = 0;
    f.session.target.tapped = () => {
        check(f.session.phase === 'idle' && !f.state.grabbed && !f.state.visible && !f.state.fade &&
            f.commands.join() === 'start,cancel', 'the tap hook runs after capture, grab and pill are cleared');
        taps++;
    };
    f.press();
    await f.clock.advance(299);
    f.keyUp();
    f.superUp();
    await f.result();
    check(taps === 1 && !f.delivered.length && !f.clock.timers.size, 'the tap hook replaces the hint once');
}

for (const first of ['D', 'Super']) {
    const f = fixture();
    f.press();
    check(!f.state.live, 'pill starts quiet');
    f.session.event({event: 'listening', id: 1});
    f.session.event({event: 'level', value: 0.6, id: 1});
    check(f.state.live && f.state.level === 0.6, 'listening confirmation activates the level meter');
    await f.clock.advance(600);
    f.session.keyReleased(41);
    check(f.state.grabbed, 'unrelated key release keeps recording');
    (first === 'D' ? f.keyUp : f.superUp)();
    check(f.commands.join() === 'start,stop' && !f.state.grabbed &&
        f.state.title === 'Writing…', `${first} first stops and restores focus`);
    f.superUp();
    f.keyUp();
    await f.result();
    check(f.commands.join() === 'start,stop' && f.delivered.length === 1 &&
        f.delivered[0][0] === 'commit' && f.state.fade === 150 && !f.state.visible,
    `${first} first inserts exactly once and fades`);
}

{
    const f = fixture();
    f.toggle();
    check(f.state.toggleSubtitle === true && f.state.grabbed, 'toggle starts listening with the toggle subtitle flag');
    await f.clock.advance(299);
    f.session.finish();
    check(f.commands.join() === 'start' && f.state.title === 'Listening' && f.state.grabbed,
        'a short toggle finish keeps listening and shows no tap hint');
    await f.clock.advance(1);
    f.keyUp();
    f.superUp();
    check(f.commands.join() === 'start' && f.state.grabbed, 'key release and modifier change leave the toggle listening');
    f.session.finish();
    check(f.commands.join() === 'start,stop' && f.state.title === 'Writing…' && !f.state.grabbed,
        'finish at 300 ms stops listening and pops the modal');
    await f.result();
    check(f.delivered[0]?.join() === 'commit,Meet tomorrow.' && !f.state.visible, 'finished toggle writes and fades');
}

{
    const f = fixture();
    f.press();
    await f.clock.advance(300);
    f.session.finish();
    check(f.state.toggleSubtitle === false && f.commands.join() === 'start' && f.state.grabbed,
        'finish has no effect on a hold');
    f.keyUp();
}

{
    const f = fixture();
    f.toggle();
    await f.clock.advance(29999);
    check(f.state.grabbed, 'toggle is active before 30 seconds');
    await f.clock.advance(1);
    check(f.commands.join() === 'start,stop' && f.state.title === 'Writing…' && !f.state.grabbed,
        '30-second cap finishes a toggle');
    await f.result();
    check(f.delivered[0]?.[0] === 'commit', 'toggle finished by the cap writes');
}

for (const method of ['cancel', 'disable']) {
    const f = fixture();
    f.toggle();
    f.session[method]();
    await f.result();
    const commands = method === 'disable' ? 'start,cancel,kill' : 'start,cancel';
    check(f.commands.join() === commands && !f.state.grabbed && !f.state.visible &&
        !f.state.unredirect && !f.delivered.length && !f.clock.timers.size,
    `${method === 'cancel' ? 'Escape' : 'disable'} cancels the toggle and pops the modal`);
}

{
    const f = fixture();
    f.state.mods = 0;
    f.press();
    check(f.commands.join() === 'start,cancel' && !f.state.grabbed &&
        f.state.title === 'Hold Super+D and speak', 'post-grab check catches a modifier released before the grab');
}

for (const cancellation of ['Escape', 'pointer press', 'revoked grab', 'failed grab']) {
    const f = fixture();
    f.state.rejectGrab = cancellation === 'failed grab';
    f.press();
    await f.clock.advance(600);
    if (!f.state.rejectGrab)
        f.session.cancel();
    await f.result();
    check(f.commands.join() === 'start,cancel' && !f.state.grabbed && !f.state.visible &&
        !f.state.unredirect && !f.delivered.length, `${cancellation} discards capture and hides immediately`);
}

{
    const f = fixture();
    f.press();
    await f.clock.advance(29999);
    check(f.state.grabbed, 'hold is active before 30 seconds');
    await f.clock.advance(1);
    check(f.commands.join() === 'start,stop' && !f.state.grabbed && f.state.title === 'Writing…',
        '30-second cap releases immediately');
    await f.clock.advance(9999);
    check(f.state.title === 'Writing…', 'result timeout starts at release');
    await f.clock.advance(1);
    check(f.commands.at(-1) === 'restart' && f.state.title === "Dictation didn't work. Try again.",
        '10-second result timeout shows an error and respawns the helper');
}

{
    const f = fixture();
    f.press();
    await f.clock.advance(600);
    f.keyUp();
    f.state.focused = {};
    await f.result();
    check(f.delivered[0]?.[0] === 'copy' && f.state.title === 'Copied. Press Ctrl+V to paste.',
        'a changed window only gets a clipboard copy');
}

for (const release of [true, false]) {
    const f = fixture();
    f.press();
    await f.clock.advance(600);
    f.keyUp();
    await f.result();
    await f.clock.advance(release ? 120 : 1999);
    check(!f.delivered.length, 'physical modifier holds insertion');
    if (release)
        f.superUp();
    await f.clock.advance(release ? 16 : 1);
    await f.clock.advance(0);
    check(f.delivered[0]?.[0] === (release ? 'commit' : 'copy'),
        'delivery waits for shortcut modifiers and copies at the two-second limit');
}

for (const returnTime of [190, null]) {
    const f = fixture();
    f.press();
    await f.clock.advance(600);
    f.superUp();
    f.state.im = false;
    await f.result();
    if (returnTime !== null) {
        f.clock.after(returnTime, () => { f.state.im = true; });
        await f.clock.advance(206);
    } else {
        await f.clock.advance(299);
        check(!f.delivered.length, 'allows up to 300 ms for IM focus');
        await f.clock.advance(1);
    }
    await f.clock.advance(0);
    check(f.delivered[0]?.[0] === (returnTime !== null ? 'commit' : 'copy'),
        'late IM focus commits, and missing IM focus copies at 300 ms');
}

for (const terminal of [false, true]) {
    const f = fixture();
    f.context.hadImFocus = false;
    f.context.terminal = terminal;
    f.session.target.insert = () => { throw new Error('no IM at press must skip insertion'); };
    f.press();
    await f.clock.advance(600);
    f.keyUp();
    await f.result();
    check(f.state.mods === f.context.mask && f.delivered[0]?.join() === 'copy,Meet tomorrow.',
        'absent IM at press copies immediately while modifiers are held');
    check(f.state.title === (terminal ? 'Copied. Press Ctrl+Shift+V to paste.' : 'Copied. Press Ctrl+V to paste.'),
        'the copy hint uses the paste shortcut for the target');
}

for (const [options, expected] of [
    [{terminal: true}, 'One Two Three Four'],
    [{beforeCaret: 'We prefer'}, ' one\r\nTwo\nThree\rFour'],
    [{beforeCaret: 'We prefer '}, 'one\r\nTwo\nThree\rFour'],
    [{beforeCaret: '('}, 'one\r\nTwo\nThree\rFour'],
    [{beforeCaret: 'Done.'}, ' One\r\nTwo\nThree\rFour'],
    [{beforeCaret: 'Done! '}, 'One\r\nTwo\nThree\rFour'],
    [{beforeCaret: 'Done?\n'}, 'One\r\nTwo\nThree\rFour'],
    [{beforeCaret: ''}, 'One\r\nTwo\nThree\rFour'],
    [{beforeCaret: 'Wir sehen', language: 'de'}, ' One\r\nTwo\nThree\rFour'],
    [{beforeCaret: 'Wir sehen ', language: 'de'}, 'One\r\nTwo\nThree\rFour'],
    [{beforeCaret: '(', language: 'de'}, 'One\r\nTwo\nThree\rFour'],
    [{beforeCaret: 'Fertig.', language: 'de'}, ' One\r\nTwo\nThree\rFour'],
    [{beforeCaret: 'Nous voyons', language: 'fr'}, ' one\r\nTwo\nThree\rFour'],
    [{beforeCaret: 'Vemos', language: 'es'}, ' one\r\nTwo\nThree\rFour'],
    [{beforeCaret: '你好', language: 'zh-hans'}, 'One\r\nTwo\nThree\rFour'],
    [{beforeCaret: 'Linux', language: 'zh-hant'}, 'One\r\nTwo\nThree\rFour'],
    [{beforeCaret: '', language: 'ja'}, 'One\r\nTwo\nThree\rFour'],
    [{beforeCaret: 'Hello', language: 'ja'}, 'One\r\nTwo\nThree\rFour'],
])
    check(prepareDictation('One\r\nTwo\nThree\rFour', options) === expected, 'terminal and surrounding-text rules');
check(prepareDictation('Überraschung', {beforeCaret: 'Eine', language: 'de'}) === ' Überraschung',
    'German keeps leading uppercase umlauts mid-sentence');
check(prepareDictation('Árbol', {beforeCaret: 'Un', language: 'es'}) === ' árbol',
    'non-German languages keep lowercasing accented letters mid-sentence');
for (const language of ['ja', 'zh-hans', 'zh-hant']) {
    for (const beforeCaret of ['你好', 'Linux', '']) {
        check(prepareDictation('Wi-Fi', {beforeCaret, language}) === 'Wi-Fi',
            `${language} adds no space and never lowercases after ${JSON.stringify(beforeCaret)}`);
    }
}

for (const [language, expected] of [['en', ' haus.'], ['de', ' Haus.'], ['fr', ' haus.'],
    ['ja', 'Haus.'], ['zh-hans', 'Haus.'], ['zh-hant', 'Haus.']]) {
    const f = fixture();
    f.context.beforeCaret = 'Wir sehen';
    f.state.language = language;
    f.press();
    await f.clock.advance(600);
    f.superUp();
    await f.result('Haus.');
    check(f.delivered[0]?.join() === `commit,${expected}`,
        `session reads target.language() on result (${language})`);
}

for (const message of ['Microphone access is off', 'Microphone is muted', 'No microphone found']) {
    const f = fixture();
    f.press(message);
    check(!f.commands.length && !f.state.grabbed && f.state.title === message,
        `${message} before starting capture`);
}

{
    const f = fixture();
    f.press();
    await f.clock.advance(600);
    f.superUp();
    await f.result('');
    check(!f.delivered.length && f.state.title === "Didn't catch that", 'empty result shows the audio-gate message');
}

for (const phase of ['holding', 'writing', 'inserting']) {
    const f = fixture();
    f.press();
    if (phase !== 'holding') {
        await f.clock.advance(600);
        f.superUp();
    }
    if (phase === 'inserting') {
        f.state.im = false;
        await f.result();
    }
    check(f.session.phase === phase, `disable fixture reaches ${phase}`);
    f.session.disable();
    await f.result();
    await f.clock.advance(30000);
    check(f.commands.at(-1) === 'kill' && !f.state.grabbed && !f.state.unredirect &&
        !f.state.visible && !f.delivered.length && !f.clock.timers.size, `disable during ${phase} cleans up all work`);
}

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
const plain = path => source(path).replace(/^import[^;]+;\n/gmu, '').replace(/^export /gmu, '');

function dictationOverlay(clutter, stage) {
    const build = new Function('Clutter', 'global', 'dictationAvailable', 'cubicBezier', 'STANDARD_DECELERATE',
        'STANDARD_ACCELERATE', 'registerGlassProvider', `${plain('features/magicPointerOverlay.js')}\nreturn MagicPointerOverlay;`);
    const Overlay = build(clutter, {stage, get_pointer: () => [0, 0]}, () => true, () => {}, [], [],
        () => ({update: null}));
    const overlay = new Overlay({}, {connectObject() {}});
    overlay._root = {};
    overlay._monitor = {index: 2};
    overlay._prepareDictation();
    return overlay;
}

function insertionFixture(clock) {
    const window = {get_wm_class: () => 'test'};
    const state = {mods: 0, text: 'original text', reads: 0};
    const pasted = [], staged = [];
    const clipboard = {
        get_text(_type, callback) {
            state.reads++;
            callback(clipboard, state.text);
        },
        set_text(_type, value) {
            state.text = value;
            staged.push(value);
        },
    };
    const masks = {SUPER_MASK: 1, MOD4_MASK: 2, MOD1_MASK: 4, CONTROL_MASK: 8, SHIFT_MASK: 16};
    const clutter = {ModifierType: masks, InputDeviceType: {}, KeyState: {PRESSED: 1, RELEASED: 0}, KEY_v: 118};
    const keyboard = {notify_keyval(_time, key, event) {
        if (key === clutter.KEY_v && event === clutter.KeyState.PRESSED)
            pasted.push(state.text);
    }};
    const stage = {context: {get_backend: () => ({get_default_seat: () => ({
        create_virtual_device: () => keyboard,
    })})}};
    const display = {focus_window: window};
    const main = {modalCount: 0, inputMethod: {currentFocus: null, commit() { state.committed = true; }}};
    const glib = {get_monotonic_time: () => clock.now() * 1000, timeout_add: (_priority, ms, fn) =>
        clock.after(ms, fn), source_remove: cancel => cancel()};
    const st = {ClipboardType: {}, Clipboard: {get_default: () => clipboard}};
    const buildInsert = new Function('Clutter', 'Gio', 'GLib', 'St', 'Main', 'global', 'ignoreNextCopy', 'INPUT_TIMEOUT',
        'IM_FOCUS_TIMEOUT', 'waitForInputFocus', `${plain('lib/insertText.js')}\nreturn insertText;`);
    const insert = buildInsert(clutter, Gio, glib, st, main, {display, stage,
        get_pointer: () => [0, 0, state.mods]}, () => {}, INPUT_TIMEOUT, IM_FOCUS_TIMEOUT, waitForInputFocus);
    return {window, state, display, stage, main, masks, pasted, staged, insert};
}

async function advanceInsertion(clock, duration) {
    const end = clock.now() + duration;
    for (;;) {
        for (let i = 0; i < 12; i++)
            await clock.advance(0);
        if (clock.now() >= end)
            break;
        await clock.advance(Math.min(16, end - clock.now()));
    }
}

const regressions = {
    async messageOptions() {
        const f = fixture();
        const options = {subtitle: 'A second line', actions: [{label: 'Stop', run() {}, primary: true}]};
        f.session._message('Persistent message', options, null);
        await f.clock.advance(6000);
        check(f.state.visible && f.state.options === options && !f.state.grabbed && !f.clock.timers.size,
            'a persistent action message forwards options without holding a grab or scheduling a hide');
        f.press();
        check(f.session.phase === 'holding' && f.state.title === 'Listening', 'holding replaces the action message');

        f.session._message('Custom timeout', options, 6000);
        check(f.commands.slice(-2).join() === 'start,cancel' && !f.state.grabbed && f.session.phase === 'idle',
            'showing a message over a hold cancels the helper before releasing the grab');
        await f.clock.advance(5999);
        check(f.state.visible, 'custom timeout keeps the message for the full duration');
        await f.clock.advance(1);
        check(!f.state.visible && f.state.fade === 100, 'custom timeout uses the existing message fade');
        f.session._message('Default timeout');
        await f.clock.advance(2499);
        check(f.state.visible, 'default message duration stays at 2.5 s');
        await f.clock.advance(1);
        check(!f.state.visible && f.state.fade === 100, 'default message uses the same fade');
    },
    async deliverAndName() {
        const f = fixture(class extends RamblerSession {
            constructor(options) { super({...options, name: 'Speech'}); }
        });
        const received = [];
        f.session.target.deliver = (text, timing) => {
            check(f.session.phase === 'idle' && f.session._context === null && !f.clock.timers.size &&
                !f.state.grabbed, 'reset capture, target and result timeout before invoking deliver');
            received.push({text, timing});
        };
        f.press();
        await f.clock.advance(600);
        f.superUp();
        await f.result('  Open Files. ', {audio_ms: 600, engine_ms: 100, device: 'CPU'});
        await f.result('Stale');
        check(received.length === 1 && received[0].text === '  Open Files. ' &&
            received[0].timing.audio_ms === 600 && received[0].timing.engine_ms === 100 &&
            received[0].timing.device === 'CPU' && received[0].timing.released === 600 && !f.delivered.length,
        'only deliver receives the unmodified transcript and timings');
        f.state.mods = 64;
        f.press();
        await f.clock.advance(600);
        f.superUp();
        await f.result('');
        check(received.length === 2 && received[1].text === '' && !f.delivered.length,
            'the deliver target handles an empty result instead of inserting or copying');

        f.state.mods = 64;
        f.press();
        f.session.event({event: 'error', id: 3, code: 'downloading', progress: 0.4});
        check(f.state.title === 'Speech is still downloading (40%)', 'use the configured name in download progress');
        f.press();
        f.session.helperFailed();
        check(f.state.title === "Speech didn't work. Try again.", 'use the configured name in failures');
        f.session.disable();
        check(!f.clock.timers.size && f.state.unredirect === 0, 'disable releases the message timer and unredirect');
    },
    async fieldFinishKey() {
        const clutter = {EventType: {KEY_PRESS: 1, KEY_RELEASE: 2}, EventFlags: {FLAG_REPEATED: 1},
            KEY_Escape: 0xff1b, EVENT_STOP: true, EVENT_PROPAGATE: false};
        for (const [symbol, keycode] of [[0xff0d, 36], [0x20, 65]]) {
            const f = fixture();
            const overlay = dictationOverlay(clutter);
            overlay._focusEntry = overlay._movePointer = () => {};
            const press = (flags = 0, code = keycode) => overlay._event({
                type: () => clutter.EventType.KEY_PRESS, get_key_code: () => code,
                get_key_symbol: () => symbol, get_flags: () => flags,
            });
            const release = () => overlay._event({type: () => clutter.EventType.KEY_RELEASE, get_key_code: () => keycode});
            f.session.press({...f.context, field: overlay._dictationField, toggle: true, mask: 0});
            f.session.finish(keycode);
            check(f.state.grabbed && !press(1), 'a press before the minimum hold time does not arm suppression');
            await f.clock.advance(310);
            const ungrab = f.session.pill.ungrab;
            f.session.pill.ungrab = () => {
                check(press(1), 'the repeat is already suppressed when the pill pops its grab');
                ungrab();
            };
            f.session.finish(keycode);
            check(!f.state.grabbed && press(1) && !press(1, keycode + 1) && release() && !press() && !release(),
                'only the finishing key is suppressed through its release, then it works again');
            overlay._dictationField.suppressKey(keycode);
            check(!press() && !release(), 'a fresh press works if another grab received the finishing release');
        }
    },
    async fieldDelivery() {
        for (const toggle of [false, true]) {
            const f = fixture();
            const recording = [], inserted = [];
            for (const method of ['isFocused', 'insert', 'cancelInsert', 'copy'])
                f.session.target[method] = () => { throw new Error(`Field delivery called target.${method}`); };
            const field = {
                ready: () => true,
                beforeCaret: () => {
                    check(!f.state.grabbed, 'sample the field after the pill has released its grab');
                    return '😀 Word';
                },
                recording: active => recording.push(active),
                insert: text => inserted.push(text),
            };
            f.session.press({...f.context, field, toggle, mask: toggle ? 0 : f.context.mask});
            check(recording.join() === 'true' && f.state.grabbed, 'field capture checks the button and owns the grab');
            if (toggle) {
                f.session.finish();
                check(f.session.phase === 'holding', 'field toggle keeps the minimum tap time');
            }
            await f.clock.advance(310);
            if (toggle)
                f.session.finish();
            else
                f.keyUp();
            check(recording.join() === 'true,false' && !f.state.grabbed && f.session.phase === 'writing',
                'field recording ends when the pill pops, before the result');
            f.session.target.modifiers = () => { throw new Error('Field result checked modifiers'); };
            await f.result('Meet tomorrow.');
            check(inserted.join() === ' meet tomorrow.' && !f.delivered.length && f.session.phase === 'idle' &&
                !f.state.visible && f.state.fade === 150, 'field uses the joining rules and delivers directly');
        }
    },
    async fieldCaretChangedWhileWriting() {
        const f = fixture();
        let beforeCaret = 'Old text';
        const carets = [], inserted = [];
        const field = {
            ready: () => true,
            beforeCaret() {
                carets.push(beforeCaret);
                return beforeCaret;
            },
            recording() {},
            insert: text => inserted.push(text),
        };
        f.session.press({...f.context, field});
        await f.clock.advance(310);
        f.keyUp();
        beforeCaret = 'New sentence. ';
        await f.result();
        check(carets.join() === beforeCaret && inserted.join() === 'Meet tomorrow.',
            'field delivery uses the caret from writing time for capitalization and spacing');
    },
    async fieldUsesTheLanguageRules() {
        for (const [language, before, said, expected] of [['de', 'Siehe', 'Haus am See', ' Haus am See'],
            ['ja', '今日は', '雨です。', '雨です。'], ['en', 'See', 'House', ' house']]) {
            const f = fixture();
            f.state.language = language;
            const inserted = [];
            const field = {ready: () => true, beforeCaret: () => before, recording() {}, insert: text => inserted.push(text)};
            f.session.press({...f.context, field});
            await f.clock.advance(310);
            f.keyUp();
            await f.result(said);
            check(inserted.join() === expected, `a field follows the joining rules for ${language}`);
        }
    },
    async fieldDetectionIsPerCapture() {
        const f = fixture();
        let ready = true;
        const inserted = [];
        const field = {ready: () => ready, beforeCaret: () => 'Siehe', recording() {},
            insert: (text, language) => inserted.push([text, language])};
        for (const detect of [true, false]) {
            f.session.press({...f.context, field, detect});
            check(f.requests.at(-1).detect === (detect || undefined), 'only detection adds a flag to start');
            await f.clock.advance(310);
            f.keyUp();
            ready = false;
            await f.result('Haus', {language: 'de'});
            ready = true;
            check(f.session.fieldReady(field), 'queued field result resumes');
        }
        check(JSON.stringify(inserted) === JSON.stringify([[' Haus', 'de'], [' haus', null]]),
            'detected language survives deferral and controls joining for just that capture');
    },
    async fieldDetectionDownload() {
        for (const toggle of [true, false]) {
            const f = fixture();
            const inserted = [];
            const field = {ready: () => true, beforeCaret: () => '', insert: text => inserted.push(text),
                recording: active => { f.state.recording = active; }};
            f.session.press({...f.context, field, detect: true, toggle, mask: toggle ? 0 : f.context.mask});
            const {id, detect} = f.requests[0];
            check(detect, 'both the drawer mic and shortcut request detection');
            f.session.event({event: 'error', id, code: 'downloading', stage: 'model', progress: 0.43});
            check(f.state.visible && f.state.title === 'Dictation is still downloading (43%)' &&
                f.session.phase === 'idle' && !f.state.grabbed && !f.state.recording && !f.state.live,
            'turbo progress leaves the drawer in control with its mic off');
            await f.result('Wrong transcript.');
            check(!inserted.length && !f.delivered.length, 'a blocked request cannot deliver text');
            f.session.dropField(field);
            check(!f.state.visible && !f.clock.timers.size, 'closing the drawer clears the download message');
            f.press();
            check(f.session.phase === 'holding' && !f.requests.at(-1).detect, 'ordinary Dictation can still start');
            f.session.cancel();
        }
    },
    async fieldResultWhileHidden() {
        for (const drop of [false, true]) {
            const f = fixture();
            let ready = true, beforeCaret = 'Old text';
            const carets = [], inserted = [];
            const field = {
                ready: () => ready,
                beforeCaret() {
                    carets.push(beforeCaret);
                    return beforeCaret;
                },
                recording() {},
                insert: text => inserted.push(text),
            };
            f.session.press({...f.context, field});
            await f.clock.advance(310);
            f.keyUp();
            ready = false;
            await f.result();
            await f.clock.advance(11000);
            check(!f.session.fieldReady(field) && !carets.length && !inserted.length && !f.state.visible &&
                !f.clock.timers.size, 'the result stays queued while the prompt is hidden without touching the field');
            if (drop)
                f.session.dropField(field);
            ready = true;
            beforeCaret = '(';
            check(!f.session.fieldReady({}) && f.session.fieldReady(field) === !drop && !f.session.fieldReady(field) &&
                inserted.join() === (drop ? '' : 'meet tomorrow.') && carets.length === Number(!drop) &&
                f.session.phase === 'idle' && !f.delivered.length,
            'readiness delivers once with the current caret, and dropping the field discards the queued result');
        }
    },
    async fieldDrop() {
        for (const phase of ['holding', 'writing', 'inserting']) {
            const f = fixture();
            const recording = [];
            let insertions = 0;
            const field = {
                ready: () => true,
                beforeCaret: () => '',
                recording: active => recording.push(active),
                insert: () => {
                    insertions++;
                    check(phase === 'inserting', 'a dropped field must not receive a late result');
                    f.session.dropField(field);
                },
            };
            f.session.press({...f.context, field});
            f.session.dropField({});
            check(f.session.phase === 'holding', 'clearing another field leaves capture running');
            await f.clock.advance(310);
            if (phase !== 'holding')
                f.keyUp();
            if (phase === 'inserting')
                await f.result();
            else
                f.session.dropField(field);
            check(f.commands.join() === (phase === 'holding' ? 'start,cancel' : 'start,stop,cancel') &&
                recording.join() === 'true,false' && !f.state.grabbed && !f.state.visible && f.state.fade === 0,
            `drop during ${phase} cancels and hides immediately`);
            await f.result();
            check(insertions === Number(phase === 'inserting') && !f.delivered.length &&
                f.session.phase === 'idle' && !f.clock.timers.size, 'ignore the late field result');
        }
    },
    fieldRegistration() {
        const modes = [], calls = [];
        const main = {wm: {allowKeybinding(name, mode) { modes.push([name, mode]); }}};
        const shell = {ActionMode: {NORMAL: 1, POPUP: 2}};
        const clutter = {ModifierType: {}, keysym_to_unicode: symbol => symbol};
        let grabActor = {};
        const overlay = dictationOverlay(clutter, {get_grab_actor: () => grabActor});
        const build = new Function('St', 'GObject', 'Clutter', 'Main', 'Shell', 'markUsed',
            `${ramblerSource()}\nreturn {setDictationField, clearDictationField, startFieldDictation,
                activate(settings) { return activeRambler = new RamblerFeature({}, settings); }};`);
        const {setDictationField, clearDictationField, startFieldDictation, activate} =
            build({Widget: class {}, Label: class {}}, {registerClass: actor => actor}, clutter, main, shell, () => calls.push('used'));
        const field = overlay._dictationField;
        setDictationField(field);
        clearDictationField(field);
        startFieldDictation();
        check(!modes.length && !calls.length, 'field APIs are harmless while disabled');
        const feature = activate({get_strv: () => ['<Super>d']});
        const f = fixture();
        feature._session = f.session;
        feature._helper = f.session.helper;
        feature._microphoneMessage = () => { throw new Error('Unready field checked the microphone'); };
        setDictationField(field);
        setDictationField(field);
        clearDictationField({});
        const event = {get_key_code: () => 40, get_key_symbol: () => 100};
        const binding = {get_mask: () => 64, get_modifiers: () => 0};
        feature._press(event, binding);
        check(!calls.length && !f.state.visible, 'the field shortcut does nothing under another stage grab');
        grabActor = overlay._root;
        feature._press(event, binding);
        check(calls.join() === 'used' && f.state.title === 'Select something first',
            'the field shortcut works when Glint owns the stage grab');
        startFieldDictation();
        check(modes.length === 1 && modes[0].join() === 'rambler-shortcut,3' && calls.join() === 'used,used' &&
            feature._monitor === 2 && f.state.title === 'Select something first' && !f.commands.length,
        'only the registered field widens the binding, and an unready field shows the selection hint');
        clearDictationField(field);
        check(modes.length === 2 && modes[1].join() === 'rambler-shortcut,1' && !f.state.visible,
            'clearing the field restores the shortcut mode and hides its hint');
    },
    async staleCaptureEvents() {
        const f = fixture();
        f.press();
        f.session.cancel();
        f.press();
        f.session.event({event: 'listening', id: 1});
        f.session.event({event: 'level', id: 1, value: 0.7});
        f.session.event({event: 'error', id: 1, code: 'no-mic'});
        f.session.event({event: 'error', code: 'download-failed'});
        check(f.session.phase === 'holding' && !f.state.live && f.state.level === undefined,
            'stale and untagged events leave the new hold alone');
        await f.clock.advance(600);
        f.superUp();
        f.session.event({event: 'result', id: 1, text: 'Stale transcript.'});
        check(f.session.phase === 'writing' && !f.delivered.length, 'stale result leaves writing alone');
        f.session.event({event: 'error', id: 2, code: 'no-mic'});
        check(f.session.phase === 'idle' && f.requests.map(({command, id}) => `${command}:${id}`).join() ===
            'start:1,cancel:1,start:2,stop:2,cancel:2', 'current capture error cancels before resetting');
    },
    async liveWordsAndDone() {
        const dictation = fixture();
        dictation.toggle();
        dictation.session.event({event: 'done', id: 1});
        check(JSON.stringify(dictation.requests) === '[{"command":"start","id":1}]' &&
            dictation.session.phase === 'holding', 'Dictation sends plain start and ignores endpoint events');
        dictation.session.cancel();

        const f = fixture();
        const words = [];
        f.session.pill.words = text => words.push(text);
        f.press();
        f.session.event({event: 'words', id: 1, text: 'One'});
        f.session.event({event: 'done', id: 1});
        check(f.requests[0].words && f.requests[0].finish === false &&
            f.session.phase === 'holding' && words.join() === 'One', 'held capture shows words and waits for release');
        await f.clock.advance(350);
        f.keyUp();
        f.session.event({event: 'words', id: 1, text: 'Late'});
        f.session.dismiss();
        f.toggle();
        f.session.event({event: 'words', id: 1, text: 'Stale'});
        f.session.event({event: 'done', id: 1});
        check(f.session.phase === 'holding' && f.requests.at(-1).finish === true &&
            f.requests.at(-1).words, 'Toggle capture asks for words and endpoint, dropping the old id');
        f.session.event({event: 'words', id: 2, text: 'Two'});
        f.session.event({event: 'done', id: 2});
        f.session.event({event: 'done', id: 2});
        check(f.session.phase === 'writing' && !f.state.grabbed && words.join() === 'One,Two' &&
            f.requests.filter(({command, id}) => command === 'stop' && id === 2).length === 1,
        'done sends once and releases the grab');
    },
    async manualFinishWithWords() {
        const f = fixture();
        f.session.pill.words = () => {};
        f.toggle();
        await f.clock.advance(TAP_TIME - 1);
        f.session.finish(36);
        check(f.session.phase === 'holding' && f.commands.join() === 'start',
            'a second Enter before the tap time keeps the microphone pill listening');
        await f.clock.advance(1);
        f.session.finish(36);
        check(f.session.phase === 'writing' && f.commands.join() === 'start,stop',
            'Enter finishes the microphone pill after the tap time');
        f.session.dismiss();
        f.toggle();
        f.session.finish(null, 0);
        check(f.session.phase === 'writing' && f.commands.at(-1) === 'stop',
            'an explicit zero hold finishes immediately');
    },
    async journalTiming() {
        const calls = [];
        const buildSession = new Function('console', `${plain('lib/ramblerSession.js')}\nreturn RamblerSession;`);
        const Session = buildSession(new Proxy({}, {get: (_object, method) =>
            (...args) => calls.push([method, ...args])}));
        const timing = {audio_ms: 4200, engine_ms: 612, device: 'NPU', raw: 'Private raw transcript.'};
        const transcript = 'Private cleaned transcript.';
        for (const copy of [false, true]) {
            const f = fixture(Session);
            f.press();
            await f.clock.advance(4200);
            f.superUp();
            if (copy)
                f.state.focused = {};
            await f.clock.advance(655);
            await f.result(transcript, timing);
            await f.result(transcript, timing);
            const delivery = copy ? 'copied' : 'release→text 655 ms';
            check(calls.length === 1 && calls[0][0] === 'log' && calls[0].length === 2 &&
                calls[0][1] === `Andromeda dictation: audio 4.2 s, engine 612 ms (NPU), ${delivery}`,
            'a successful delivery logs exactly one timing line');
            const output = JSON.stringify(calls.splice(0));
            check(!output.includes(transcript) && !output.includes(timing.raw),
                'raw and cleaned transcript text stay out of all console methods');
        }
        for (const outcome of ['empty', 'bad-device', 'copy-error', 'commit-error']) {
            const f = fixture(Session);
            const fail = () => { throw new Error(transcript); };
            if (outcome === 'copy-error') {
                f.context.hadImFocus = false;
                f.session.target.copy = fail;
            } else if (outcome === 'commit-error') {
                f.session.target.insert = fail;
            }
            f.press();
            await f.clock.advance(600);
            f.superUp();
            await f.result(outcome === 'empty' ? '' : transcript,
                outcome === 'bad-device' ? {...timing, device: transcript} : timing);
            check(!calls.length, `${outcome} leaves console output empty`);
        }
    },
    probeEntryTiming() {
        const expected = 'Meet tomorrow.';
        const entry = {text: '', connect: (_name, handler) => { entry.changed = handler; }, grab_focus() {}};
        const window = {get_focus: () => entry, set_child() {}, present() {},
            connect: (_name, handler) => { window.report = handler; }};
        const gtk = {Align: {}, Entry: class { constructor() { return entry; } },
            ApplicationWindow: class { constructor() { return window; } },
            Application: class { connect(_name, activate) { this.activate = activate; } run() { this.activate(); } }};
        let time = 300000, report;
        const glib = {getenv: () => expected, get_monotonic_time: () => time,
            file_set_contents: (_path, json) => { report = JSON.parse(json); }};
        new Function('Gio', 'GLib', 'Gtk', 'System', plain('tools/probe/dictation-entry.js'))(
            {ApplicationFlags: {}}, glib, gtk, {programArgs: ['report.json']});
        entry.text = 'Meet';
        entry.changed();
        check(!report.matchedAt, 'partial text does not stop the probe clock');
        time += 100000;
        entry.text = expected;
        entry.changed();
        time += 35000;
        window.report();
        check(report.matches && report.matchedAt === 400000,
            'the probe records when changed carries the complete text, independently of later reports');
    },
    async defaultPaste() {
        const clock = new Clock();
        const f = insertionFixture(clock);
        f.state.mods = f.masks.MOD4_MASK;
        const delivery = f.insert('text', {window: f.window});
        await advanceInsertion(clock, 16);
        check(f.state.text === 'text' && f.pasted.join() === 'text' && f.state.reads === 1,
            'default paste keeps its staging and key dispatch path');
        await advanceInsertion(clock, 500);
        check(await delivery && f.state.text === 'original text' && f.state.reads === 2,
            'default paste restores its previous text');
    },
    async guardedInsertion() {
        const clock = new Clock();
        const f = insertionFixture(clock);
        let safe = true;
        const canDeliver = () => safe;
        const paste = f.insert('text', {window: f.window, canDeliver});
        await advanceInsertion(clock, 0);
        check(f.state.text === 'text' && !f.pasted.length, 'clipboard is staged before the key');
        safe = false;
        await advanceInsertion(clock, 16);
        check(!await paste && !f.pasted.length && f.state.text === 'original text',
            'a late refusal suppresses the paste key and restores the clipboard');
        safe = true;
        f.main.inputMethod.currentFocus = {};
        f.state.mods = f.masks.CONTROL_MASK;
        const commit = f.insert('text', {window: f.window, waitForImFocus: true, waitForSafeInput: true, canDeliver});
        await advanceInsertion(clock, 16);
        safe = false;
        f.state.mods = 0;
        await advanceInsertion(clock, 16);
        check(!await commit && !f.state.committed && !f.pasted.length,
            'a late refusal suppresses the input-method commit');
    },
    async closedShellEntryFocus() {
        const clock = fixture().clock;
        const f = insertionFixture(clock);
        class ShellFocus { static $gtype = {name: 'ClutterTextInputFocus'}; }
        f.main.inputMethod.currentFocus = new ShellFocus();
        const paste = f.insert('😀', {window: f.window, waitForImFocus: true});
        await advanceInsertion(clock, 1000);
        check(await paste && !f.state.committed && f.pasted.join() === '😀',
            "a closed Shell entry's focus is never committed to; the text is pasted");
        const commit = f.insert('😀', {window: f.window, waitForImFocus: true});
        await advanceInsertion(clock, 48);
        f.main.inputMethod.currentFocus = {};
        await advanceInsertion(clock, 16);
        check(await commit && f.state.committed && f.pasted.length === 1, 'a client that takes over in time gets the commit');
        f.main.inputMethod.currentFocus = new ShellFocus();
        const popup = f.insert('😀', {window: f.window, waitForImFocus: true});
        await advanceInsertion(clock, 100);
        f.main.modalCount = 1;
        await advanceInsertion(clock, 500);
        check(!await popup && f.pasted.length === 1, 'a popup opened during the wait never gets the paste key');
        f.main.modalCount = 0;
        const moved = f.insert('😀', {window: f.window, waitForImFocus: true});
        await advanceInsertion(clock, 100);
        f.display.focus_window = {};
        await advanceInsertion(clock, 32);
        f.display.focus_window = f.window;
        await advanceInsertion(clock, 500);
        check(!await moved && f.pasted.length === 1, 'a window switch during the wait drops the insertion');
        f.state.committed = false;
        const reopened = f.insert('😀', {window: f.window, waitForImFocus: true});
        await advanceInsertion(clock, 100);
        // The reopened popup's entry has key focus while the app window stays focused.
        f.stage.key_focus = {};
        f.main.modalCount = 1;
        await advanceInsertion(clock, 500);
        check(!await reopened && !f.state.committed && f.pasted.length === 1,
            'a popup reopened during the wait never gets the commit in its own entry');
    },
    async sharedInsertionDeadline() {
        const session = fixture();
        const f = insertionFixture(session.clock);
        session.session.target.insert = (text, _context, onInserted, inputDeadline) => f.insert(text,
            {window: f.window, pasteFallback: false, waitForImFocus: true, waitForSafeInput: true, onInserted, inputDeadline});
        f.main.inputMethod.currentFocus = {};
        f.state.mods = f.masks.MOD1_MASK;
        session.press();
        await session.clock.advance(600);
        session.keyUp();
        await session.result('transcript');
        await advanceInsertion(session.clock, 1000);
        session.superUp();
        await advanceInsertion(session.clock, 900);
        f.main.inputMethod.currentFocus = null;
        f.state.mods = 0;
        await advanceInsertion(session.clock, 100);
        check(!f.state.committed && !f.state.reads && !f.staged.length && !f.pasted.length &&
            session.delivered[0]?.join() === 'copy,transcript' &&
            session.state.title === 'Copied. Press Ctrl+V to paste.',
        'losing IM focus during the safety wait falls back within the original 2 s deadline');
    },
    async transientImFocusLoss() {
        const session = fixture();
        const f = insertionFixture(session.clock);
        session.session.target.insert = (text, _context, onInserted, inputDeadline) => f.insert(text,
            {window: f.window, pasteFallback: false, waitForImFocus: true, waitForSafeInput: true, onInserted, inputDeadline});
        session.press();
        await session.clock.advance(600);
        session.superUp();
        f.main.inputMethod.currentFocus = {};
        f.main.modalCount = 1;
        session.clock.after(80, () => { f.main.inputMethod.currentFocus = null; });
        session.clock.after(96, () => { f.main.modalCount = 0; });
        session.clock.after(112, () => { f.main.inputMethod.currentFocus = {}; });
        await session.result('transcript');
        await advanceInsertion(session.clock, 96);
        check(!f.state.committed && !session.delivered.length, 'waits when the modal closes before IM focus returns');
        await advanceInsertion(session.clock, 16);
        check(f.state.committed && !session.delivered.length && session.session.phase === 'idle',
            'returning IM focus commits without copying');
    },
    async lateUnsafeInsertion() {
        for (const unsafe of ['Super', 'Alt', 'Ctrl', 'Shift', 'modal', 'focus']) {
            for (const clears of [false, true]) {
                const clock = new Clock();
                const {window, display, state, main, masks, pasted, staged, insert} = insertionFixture(clock);
                const changeSafety = value => {
                    if (unsafe === 'modal')
                        main.modalCount = Number(value);
                    else if (unsafe === 'focus')
                        display.focus_window = value ? {} : window;
                    else
                        state.mods = value ? masks[{Super: 'MOD4_MASK', Alt: 'MOD1_MASK',
                            Ctrl: 'CONTROL_MASK', Shift: 'SHIFT_MASK'}[unsafe]] : 0;
                };
                const delivery = insert('transcript', {window, pasteFallback: false,
                    waitForSafeInput: true, waitForImFocus: true});
                clock.after(16, () => {
                    changeSafety(true);
                    main.inputMethod.currentFocus = {};
                });
                await advanceInsertion(clock, 48);
                check(!state.committed, `commit waits when ${unsafe} changes before delivery`);
                if (clears)
                    changeSafety(false);
                await advanceInsertion(clock, clears ? 16 : 1952);
                check(await delivery === clears && Boolean(state.committed) === clears,
                    `commits only if ${unsafe} clears before the deadline`);
                check(!state.reads && !staged.length && !pasted.length, 'IM-only insertion leaves the clipboard untouched');
            }
        }
    },
    async imOnlyTimeoutAndCancellation() {
        for (const cancel of [false, true]) {
            const clock = new Clock();
            const {window, state, pasted, staged, insert} = insertionFixture(clock);
            const cancellable = new Gio.Cancellable();
            const delivery = insert('transcript', {window, pasteFallback: false,
                waitForImFocus: true, waitForSafeInput: true, cancellable});
            if (cancel) {
                await advanceInsertion(clock, 32);
                cancellable.cancel();
                await advanceInsertion(clock, 0);
            } else {
                await advanceInsertion(clock, 300);
            }
            check(!await delivery && !state.committed && !state.reads && !staged.length && !pasted.length,
                'IM-only insertion returns false without touching the clipboard on timeout or cancellation');
        }
    },
    engineStatus() {
        class Widget {
            constructor(properties) { this.children = []; this.suffixes = []; this.handlers = new Map(); Object.assign(this, properties); }
            append(child) { this.children.push(child); }
            add_suffix(child) { this.suffixes.push(child); this.retry = child; }
            connect(signal, callback) { this.click = callback; this.handlers.set(signal, callback); return 1; }
            emit(signal) { this.handlers.get(signal)?.(); }
        }
        const retryCalls = [], sent = [], bindings = [], onLanguageChanged = [];
        let status, enabled = true, language = 'en', onEnabledChanged;
        const Proxy = class {
            constructor(_bus, _name, _path, callback) { callback(this); }
            get_cached_property() { return {deep_unpack: () => status}; }
            connect(_signal, refresh) { this.refresh = refresh; return 1; }
            disconnect() {}
            RetryRemote() {
                retryCalls.push(status[0]);
                feature._prepare();
            }
        };
        const Adw = {ActionRow: Widget, ComboRow: Widget};
        const Gtk = {Box: Widget, Button: Widget, Image: Widget, Label: Widget, Switch: Widget,
            StringList: {new: items => items},
            Align: {CENTER: 'center'}, Orientation: {HORIZONTAL: 'horizontal'}};
        const fakeGio = {Cancellable: Gio.Cancellable, DBus: {}, SettingsBindFlags: {DEFAULT: 0, GET: 1}};
        const createSpeechStatusRow = new Function('Adw', 'Gio', 'Gtk', 'RAMBLER_BUS_NAME', 'RamblerStatusProxy',
            `${plain('lib/speechStatusRow.js')}\nreturn createSpeechStatusRow;`)(
            Adw, fakeGio, Gtk, 'org.gnome.Shell', Proxy);
        const buildPrefs = new Function('Adw', 'Gtk', 'Gio', 'DICTATION_LANGUAGE_CHOICES', 'dictationLanguageSubtitle',
            'createSpeechStatusRow', 'RAMBLER_OBJECT_PATH',
            `${plain('prefsPages.js')}\nreturn PreferencesPages;`);
        const Prefs = buildPrefs(Adw, Gtk, fakeGio,
            DICTATION_LANGUAGE_CHOICES, current => dictationLanguageSubtitle(current, ['en_US.UTF-8', 'C']),
            createSpeechStatusRow, '/org/gnome/Shell/Extensions/Andromeda/Dictation');
        const prefs = new Prefs({});
        const buildFeature = new Function('St', 'GObject', 'Clutter', 'GLib', 'modelStatus', 'console',
            `${ramblerSource()}\nreturn RamblerFeature;`);
        const Feature = buildFeature({Widget: class {}, Label: class {}}, {registerClass: actor => actor}, {}, GLib, modelStatus, {warn() {}});
        const settings = {
            get_boolean: () => enabled,
            get_string: key => {
                check(key === 'rambler-language', 'read the dictation language');
                return language;
            },
            set_string: (key, value) => {
                check(key === 'rambler-language', 'write the dictation language');
                language = value;
                for (const cb of onLanguageChanged)
                    cb();
            },
            bind: (key, widget, prop, flags) => {
                widget.boundKey = key;
                widget.boundProp = prop;
                bindings.push({key, widget, prop, flags});
            },
            connect: (signal, callback) => {
                if (signal === 'changed::rambler-enabled')
                    onEnabledChanged = callback;
                if (signal === 'changed::rambler-language')
                    onLanguageChanged.push(callback);
                return 1;
            },
            disconnect() {},
        };
        const feature = new Feature({}, settings);
        feature._session = {event() {}};
        feature._helper = {send(command) { sent.push(command); return true; }};
        prefs._switch = (_settings, key, title) => ({key, title});
        prefs._shortcut = () => ({title: 'Dictation shortcut'});
        prefs._group = (title, rows, description) => ({title, description, rows, enabledRow: rows[0], languageRow: rows[1], row: rows.at(-1)});
        for (const [event, title] of [
            [{event: 'progress', stage: 'engine', value: 0.25}, 'Installing speech engine…'],
            [{event: 'progress', stage: 'model', value: 0.43}, 'Downloading speech model 43%'],
        ]) {
            status = modelStatus(event);
            const {enabledRow, row} = prefs._createDictationGroup(settings);
            const [ready] = enabledRow.suffixes;
            check(row.visible && row.title === title && !row.retry.visible && !ready.visible,
                `${title} is shown in the status row without Retry or Ready badge`);
        }
        status = modelStatus({event: 'ready'});
        const {rows, enabledRow, languageRow, row: readyStatus} = prefs._createDictationGroup(settings);
        const [readyBadge, toggle] = enabledRow.suffixes;
        const [readyIcon, readyLabel] = readyBadge.children;
        check(rows.length === 5 && rows[1] === languageRow && rows[2].key === 'rambler-detect-language' &&
            bindings.some(b => b.widget === rows[2] && b.key === 'rambler-enabled' && b.prop === 'sensitive' && b.flags === 1) &&
            rows[3].title === 'Dictation shortcut' &&
            languageRow.title === 'Language' &&
            languageRow.subtitle === 'Languages other than English download a larger model (about 830 MB)' &&
            languageRow.model.join() === 'English,Deutsch,Español,Français,Italiano,Nederlands,Português,日本語,简体中文,繁體中文' &&
            languageRow.selected === 0 &&
            bindings.some(b => b.widget === languageRow && b.key === 'rambler-enabled' && b.prop === 'sensitive' && b.flags === 1),
        'Language ComboRow sits between switch and shortcut, lists the ten languages, and binds sensitivity');
        languageRow.selected = 1;
        languageRow.emit('notify::selected');
        check(language === 'de', 'selecting Deutsch writes rambler-language');
        languageRow.selected = 9;
        languageRow.emit('notify::selected');
        check(language === 'zh-hant', 'selecting 繁體中文 writes rambler-language');
        language = 'pt';
        for (const cb of onLanguageChanged)
            cb();
        check(languageRow.selected === 6, 'external rambler-language change updates Language selection');
        check(enabledRow.title === 'Use Dictation' &&
            enabledRow.subtitle === 'Hold the shortcut to speak into the focused field' &&
            enabledRow.activatable_widget === toggle && toggle.boundKey === 'rambler-enabled' &&
            readyBadge.orientation === 'horizontal' && readyBadge.spacing === 6 && readyBadge.valign === 'center' &&
            readyBadge.visible && readyIcon.icon_name === 'object-select-symbolic' && readyIcon.pixel_size === 16 &&
            readyIcon.css_classes.join() === 'success' && readyLabel.label === 'Ready' &&
            readyLabel.css_classes.join() === 'caption,dim-label' && !readyStatus.visible && !readyStatus.retry.visible,
        'ready state hides the status row and shows the Ready checkmark badge before the switch');
        enabled = false;
        onEnabledChanged();
        check(!readyBadge.visible && !readyStatus.visible, 'turning Dictation off hides both the Ready badge and status row');
        enabled = true;
        for (const [code, title] of [['engine-install-failed', "Couldn't install the speech engine."],
            ['engine-start-failed', "Couldn't start the speech engine."],
            ['download-failed', "Couldn't download the speech model."], ['no-network', 'No internet connection.']]) {
            status = modelStatus({event: 'error', code});
            check(status?.[0] === code, `${code} must map to its own status`);
            feature._modelStatus = ['installing', 0];
            feature._preparePending = true;
            feature._helperEvent({event: 'error', code, id: 1});
            check(feature._preparePending && feature._modelStatus[0] === 'installing',
                'capture errors leave the pending setup alone');
            feature._helperEvent({event: 'error', code});
            check(!feature._preparePending && feature._modelStatus[0] === code,
                `${code} clears the pending setup`);
            const group = prefs._createDictationGroup(settings);
            check(group.title === 'Dictation' &&
                group.description === 'Beta. Speech is turned into text on this device.',
            'Dictation is labeled Beta');
            check(group.row.visible && group.row.title === title && group.row.retry.visible &&
                !group.enabledRow.suffixes[0].visible, `${code} must show its status and Retry`);
            group.row.retry.click();
        }
        check(retryCalls.join() === 'engine-install-failed,engine-start-failed,download-failed,no-network' &&
            sent.join() === 'prepare,prepare,prepare,prepare', 'Retry sends prepare for every setup error');
    },
    shortcutLabelAndReadyNotice() {
        const sources = [];
        let notified = false, shortcuts = [];
        const settings = {
            get_strv(key) {
                check(key === 'rambler-shortcut', 'read the dictation shortcut');
                return shortcuts;
            },
            get_boolean(key) {
                check(key === 'rambler-ready-notified', 'read the notice state');
                return notified;
            },
            set_boolean(key, value) {
                check(key === 'rambler-ready-notified' && value && !notified, 'persist the first ready notice');
                notified = value;
            },
            disconnectObject() {},
        };
        const main = {messageTray: {add: source => sources.push(source)}, layoutManager: {disconnectObject() {}}};
        class Source {
            constructor(properties) {
                check(notified, 'persist the notice state before showing it');
                Object.assign(this, properties);
            }
            connectObject(_signal, callback) { this.onDestroy = callback; }
            disconnectObject() { this.onDestroy = null; }
            addNotification(notification) {
                check(notification._andromedaSilent === true, 'suppress the default sound before adding the notice');
                this.notification = notification;
            }
            destroy() { this.destroyed = true; this.onDestroy?.(); }
        }
        const tray = {Source, Notification: class { constructor(properties) { Object.assign(this, properties); } },
            Urgency: {NORMAL: 1}};
        const build = new Function('St', 'GObject', 'Clutter', 'Main', 'MessageTray',
            `${ramblerSource()}\nreturn {dictationShortcutLabel, activate(settings) {
                return activeRambler = new RamblerFeature({}, settings);
            }};`);
        const {activate, dictationShortcutLabel} = build({Widget: class {}, Label: class {}}, {registerClass: actor => actor},
            {}, main, tray);
        const feature = activate(settings);
        for (const [accelerators, expected] of [
            [['<Super>d'], 'Super+D'],
            [['<Control><Shift>space'], 'Ctrl+Shift+Space'],
            [['<Super><Shift>F23'], 'Super+Shift+F23'],
            [['<Super>Above_Tab'], 'Super+Above_Tab'],
            [['<Shift><Alt><Primary><Super>f23'], 'Super+Ctrl+Alt+Shift+F23'],
            [['<sHfT><MOD1><CtL><mOd4>XF86AudioMute'], 'Super+Ctrl+Alt+Shift+XF86AudioMute'],
            [['<cTrL>0x1a'], 'Ctrl+0x1a'],
            [[], ''],
            [['garbage<', '<Super>d'], ''],
            [['<Hyper>d'], ''],
        ]) {
            shortcuts = accelerators;
            check(dictationShortcutLabel() === expected, `formats the first shortcut in ${JSON.stringify(accelerators)}`);
        }

        shortcuts = ['<Super>d'];
        feature._setStatus(['downloading', 90]);
        check(!notified && !sources.length, 'no ready notice while downloading');
        feature._setStatus(['ready', 100]);
        const source = sources[0], notice = source.notification;
        check(sources.length === 1 && source.title === 'Dictation' && source.iconName === 'audio-input-microphone-symbolic' &&
            notice.source === source && notice.title === 'Dictation is ready' && notice.body === 'Hold Super+D and speak.' &&
            notice.isTransient === false && notice.urgency === tray.Urgency.NORMAL && !Object.hasOwn(notice, 'sound'),
        'show one normal, persistent ready notice on first ready');
        feature._setStatus(['ready', 100]);
        feature.disable();
        check(sources.length === 1 && source.destroyed, 'repeated ready is silent and disable destroys the source');
        const reenabled = activate(settings);
        reenabled._setStatus(['ready', 100]);
        check(sources.length === 1, 'already true notice state suppresses the notice across enables');
        reenabled.disable();

        notified = false;
        shortcuts = [];
        const withoutShortcut = activate(settings);
        withoutShortcut._setStatus(['ready', 100]);
        check(sources[1].notification.body === 'Pick Dictate in Drop-in and speak.', 'ready notice describes Drop-in when the shortcut is empty');
        sources[1].destroy();
        check(withoutShortcut._readySource === null, 'a dismissed source clears the feature reference');
        withoutShortcut.disable();
    },
    accessiblePillContainers() {
        class Widget {
            _init() { this.children = []; this.protected = false; this.clutter_text = {}; }
            constructor(properties) { this._init(); Object.assign(this, properties); }
            set_pivot_point() {}
            set_x_align() {}
            set_y_align() {}
            add_accessible_state() { this.protected = true; }
            add_child(child) { (this.children ??= []).push({child, protected: this.protected}); }
        }
        const atk = {StateType: {HORIZONTAL: 1}, Role: {}};
        const st = {Widget, BoxLayout: Widget, Icon: Widget, Label: Widget};
        const clutter = {ActorAlign: {}, OffscreenRedirect: {}, Orientation: {}, BinLayout: class {}};
        const pillSource = plain('features/speechFeature.js');
        const buildPill = new Function('Atk', 'St', 'Clutter', 'GLib', 'GObject', 'Spinner', 'Pango',
            `${plain('lib/a11y.js')}\n${pillSource}\nreturn new SpeechPill();`);
        const pill = buildPill(atk, st, clutter, {}, {registerClass: actor => actor}, Widget, {EllipsizeMode: {}});
        const checkChildren = actor => {
            for (const {child, protected: stable} of actor.children) {
                check(stable, `${actor.style_class ?? 'pill'} keeps an accessible state before adding children`);
                checkChildren(child);
            }
        };
        checkChildren(pill.meter);
        checkChildren(pill);
    },
    helperLanguageAndLimits() {
        check(DICTATION_LANGUAGES.join() === 'en,de,es,fr,it,nl,pt,ja,zh-hans,zh-hant', 'supported dictation languages match spec');
        for (const [current, locales, expected] of [
            ['en', ['de_DE.UTF-8', 'de', 'C'], 'Your system is in Deutsch, which needs a larger model (about 830 MB)'],
            ['en', ['pt_PT', 'pt', 'C'], 'Your system is in Português, which needs a larger model (about 830 MB)'],
            ['en', ['zh_HK', 'zh', 'C'], 'Your system is in 繁體中文, which needs a larger model (about 830 MB)'],
            ['en', ['zh_TW.UTF-8', 'zh', 'C'], 'Your system is in 繁體中文, which needs a larger model (about 830 MB)'],
            ['en', ['zh_MO', 'zh', 'C'], 'Your system is in 繁體中文, which needs a larger model (about 830 MB)'],
            ['en', ['zh_Hant_TW', 'zh', 'C'], 'Your system is in 繁體中文, which needs a larger model (about 830 MB)'],
            ['en', ['zh_CN', 'zh', 'C'], 'Your system is in 简体中文, which needs a larger model (about 830 MB)'],
            ['en', ['ja_JP.UTF-8', 'ja', 'C'], 'Your system is in 日本語, which needs a larger model (about 830 MB)'],
            ['en', ['en_US', 'en', 'C'], DEFAULT_LANGUAGE_SUBTITLE],
            ['en', ['C'], DEFAULT_LANGUAGE_SUBTITLE],
            ['en', ['sv_SE', 'sv', 'C'], DEFAULT_LANGUAGE_SUBTITLE],
            ['de', ['de_DE.UTF-8', 'de', 'C'], DEFAULT_LANGUAGE_SUBTITLE],
            ['zh-hant', ['zh_HK', 'zh', 'C'], DEFAULT_LANGUAGE_SUBTITLE],
            ['zh-hans', ['zh_CN', 'zh', 'C'], DEFAULT_LANGUAGE_SUBTITLE],
        ]) {
            check(dictationLanguageSubtitle(current, locales) === expected,
                `language subtitle for current=${current}, locales=${JSON.stringify(locales)}`);
        }
        check(JSON.stringify(helperOptions('en')) === JSON.stringify({language: 'en', memoryHigh: '900M', memoryMax: '1600M', stopSeconds: 330}),
            'English helper reserves 400M for playback');
        check(JSON.stringify(helperOptions('xx')) === JSON.stringify({language: 'en', memoryHigh: '900M', memoryMax: '1600M', stopSeconds: 330}),
            'unknown language falls back to English options');
        const mixed = {code: 'en', prepareTurbo: true, usingTurbo: true};
        check(JSON.stringify(helperOptions(mixed)) === JSON.stringify({language: 'en', memoryHigh: '2200M', memoryMax: '3000M', stopSeconds: 90}),
            'English plus automatic detection reserves turbo memory and follows the turbo idle stop');
        mixed.usingTurbo = false;
        check(helperOptions(mixed).stopSeconds === 330, 'switching back to English restores its idle delay');
        for (const code of ['de', 'es', 'fr', 'it', 'nl', 'pt', 'ja', 'zh-hans', 'zh-hant']) {
            check(JSON.stringify(helperOptions(code)) === JSON.stringify({language: code, memoryHigh: '2200M', memoryMax: '3000M', stopSeconds: 90}),
                `${code} uses Turbo 2200M/3000M limits`);
        }

        const spawns = [];
        const gio = {
            SubprocessFlags: {STDIN_PIPE: 1, STDOUT_PIPE: 2, STDERR_SILENCE: 4},
            Cancellable: class { cancel() {} },
            DataInputStream: class { read_line_async() {} },
            DBusProxy: {makeProxyWrapper: () => class {}},
            SubprocessLauncher: class {
                setenv() {}
                spawnv(command) {
                    spawns.at(-1).spawned = command;
                    return {get_stdout_pipe: () => ({}), get_stdin_pipe: () => ({}), send_signal() {}, wait_async() {}};
                }
                close() {}
            },
        };
        const glib = {getenv: () => null, uuid_string_random: () => 'unit-id'};
        const buildHelper = new Function('Gio', 'GLib', 'scopedCommand',
            `${plain('lib/ramblerHelper.js')}\nreturn RamblerHelper;`);
        const Helper = buildHelper(gio, glib, (command, options) => {
            spawns.push({command, options});
            return command;
        });
        for (const [language, memoryHigh, memoryMax] of [['en', '900M', '1600M'], ['de', '2200M', '3000M'], ['pt', '2200M', '3000M']]) {
            const helper = new Helper('/ext', () => {}, () => {}, language);
            helper._spawn();
            const last = spawns.at(-1);
            check(last.command.slice(-3).join(' ') === `/ext/andromeda-rambler.py --language ${language}` &&
                last.options.memoryHigh === memoryHigh && last.options.memoryMax === memoryMax,
            `RamblerHelper passes --language ${language} and ${memoryHigh}/${memoryMax} scope limits`);
            helper.kill();
        }
    },
    async languageChangeDuringSetupHoldingAndWriting() {
        const clock = new Clock();
        const state = {language: 'en', notified: false, mods: 64, grab: 0, unredirect: 0, visible: false,
            messages: [], notices: 0, committed: []};
        const handlers = new Map();
        const helperEvents = [];
        let helperInstance;
        class FakeHelper {
            constructor(path, onEvent, onFailure, language) {
                Object.assign(this, {path, onEvent, onFailure, language});
                helperInstance = this;
                helperEvents.push(['create', language]);
            }
            send(cmd, id) {
                helperEvents.push(['send', this.language, cmd, id]);
                return true;
            }
            kill() { helperEvents.push(['kill', this.language]); }
            restart() { helperEvents.push(['restart', this.language]); }
        }
        class Widget {
            _init() { this.visible = false; this.reactive = false; this.clutter_text = {}; }
            constructor(properties) { this._init(); Object.assign(this, properties); }
            set_pivot_point() {}
            set_x_align() {}
            set_y_align() {}
            add_child() {}
            add_action() {}
            add_accessible_state() {}
            connectObject() {}
            disconnectObject() {}
            remove_all_transitions() {}
            remove_style_pseudo_class() {}
            add_style_pseudo_class() {}
            set_scale() {}
            show() { this.visible = true; state.visible = true; }
            hide() { this.visible = false; state.visible = false; }
            queue_relayout() { state.teardown = ['queue']; }
            get_allocation_box() { state.teardown.push('drain'); }
            destroy() { state.teardown?.push('destroy'); }
        }
        const settings = {
            get_string: key => key === 'rambler-language' ? state.language : '',
            get_strv: () => ['<Super>d'],
            get_boolean: key => key === 'rambler-ready-notified' ? state.notified : false,
            set_boolean: (key, value) => { if (key === 'rambler-ready-notified') state.notified = value; },
            connectObject(...args) {
                for (let i = 0; i < args.length - 1; i += 2)
                    handlers.set(args[i], args[i + 1]);
            },
            disconnectObject() { handlers.clear(); },
        };
        const focusWindow = {get_monitor: () => 0};
        const main = {
            uiGroup: {add_child() {}, set_child_above_sibling() {}},
            layoutManager: {connectObject() {}, disconnectObject() {}, monitors: [{}], primaryMonitor: {}},
            wm: {addKeybinding() {}, removeKeybinding() {}},
            pushModal: () => {
                state.grab++;
                return {is_revoked: () => false, connectObject() {}, disconnectObject() {}};
            },
            popModal: () => { state.grab--; },
            messageTray: {add: () => { state.notices++; }},
            inputMethod: {currentFocus: {}, getSurroundingText: () => ['Wir sehen', 9],
                connectObject() {}, disconnectObject() {}},
            sessionMode: {connectObject() {}, disconnectObject() {}},
        };
        const tray = {
            Source: class {
                constructor(props) { Object.assign(this, props); }
                connectObject() {}
                disconnectObject() {}
                addNotification() {}
                destroy() {}
            },
            Notification: class { constructor(props) { Object.assign(this, props); } },
            Urgency: {NORMAL: 1},
        };
        const glib = {
            PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false,
            get_monotonic_time: () => clock.now() * 1000,
            timeout_add: (_p, ms, fn) => clock.after(ms, fn),
            source_remove: cancel => cancel(),
            Variant: class {},
        };
        const gio = {
            Settings: class { get_boolean() { return false; } connectObject() {} disconnectObject() {} },
            Cancellable: class { cancel() {} },
        };
        const globalObj = {
            stage: {},
            display: {focus_window: focusWindow, get_current_monitor: () => 0, connectObject() {}, disconnectObject() {}},
            get_pointer: () => [0, 0, state.mods],
            compositor: {
                disable_unredirect: () => { state.unredirect++; },
                enable_unredirect: () => { state.unredirect--; },
                get_laters: () => ({add: () => 1, remove() {}}),
            },
        };
        const build = new Function('Atk', 'Clutter', 'Gio', 'GLib', 'GObject', 'Meta', 'Pango', 'Shell', 'St', 'Spinner',
            'Main', 'MessageTray', 'getMixerControl', 'copyPrivateText', 'bottomOsdPosition', 'stable',
            'hasImFocus', 'insertText', 'isTerminal', 'easeActor', 'STANDARD_ACCELERATE', 'STANDARD_DECELERATE',
            'exportRamblerStatus', 'modelStatus', 'openSpeechPort', 'RamblerSession', 'markUsed', 'global', 'console',
            'openAudioDuck', `${ramblerSource()}\nreturn RamblerFeature;`);
        const service = new SpeechService(FakeHelper);
        const Feature = build(
            {Role: {}, StateType: {HORIZONTAL: 1}},
            {ActorAlign: {}, OffscreenRedirect: {}, Orientation: {}, BinLayout: class {}, KeyController: class { connectObject() {} disconnectObject() {} },
                EventType: {}, EventFlags: {}, EVENT_STOP: true, EVENT_PROPAGATE: false},
            gio, glib, {registerClass: actor => actor},
            {KeyBindingFlags: {IGNORE_AUTOREPEAT: 0}, LaterType: {BEFORE_REDRAW: 0}},
            {EllipsizeMode: {}},
            {ActionMode: {NORMAL: 0, NONE: 0}},
            {Widget, BoxLayout: Widget, Icon: Widget, Label: Widget,
                Settings: {get: () => ({enable_animations: false})},
                ThemeContext: {get_for_stage: () => ({scale_factor: 1, connectObject() {}, disconnectObject() {}})}},
            class { set_x_align() {} set_y_align() {} play() {} stop() {} },
            main, tray, () => ({get_default_source: () => ({is_muted: false})}),
            text => state.committed.push(['copy', text]), () => [0, 0], widget => widget,
            () => true,
            async (text, {onInserted}) => { state.committed.push(['commit', text]); onInserted(); return true; },
            () => false, () => {}, {}, {},
            () => ({emit_property_changed() {}, unexport() {}}),
            modelStatus, options => service.openPort(options), RamblerSession, () => {}, globalObj, {warn() {}},
            () => ({duck() {}, release() {}, disable() {}}));
        const feature = new Feature({path: '/ext'}, settings);
        feature.enable();
        check(helperInstance.language === 'en' && feature._preparePending === true &&
            helperEvents.map(e => e.slice(0, 3).join(':')).join() === 'create:en,send:en:prepare',
        'enable creates the helper with the configured language and runs prepare');
        // Switching language while initial setup is still pending gets past _preparePending.
        state.language = 'de';
        handlers.get('changed::rambler-language')();
        check(helperInstance.language === 'de' && feature._preparePending === true &&
            helperEvents.slice(-3).map(e => e.slice(0, 3).join(':')).join() === 'kill:en,create:de,send:de:prepare',
        'language change during pending setup kills old helper and runs setup again');

        // Ready notice fires once only, even after switching language and reaching ready again.
        feature._helperEvent({event: 'ready'});
        check(state.notices === 1 && !feature._preparePending, 'ready notice fires once');
        state.language = 'fr';
        handlers.get('changed::rambler-language')();
        feature._helperEvent({event: 'ready'});
        check(state.notices === 1 && helperInstance.language === 'fr', 'ready notice does not repeat after language change');

        // Language change during holding drops dictation silently, ungrabs, stops helper, and runs setup again.
        feature._session.press({window: focusWindow, beforeCaret: 'Wir sehen', hadImFocus: true,
            terminal: false, mask: 64, keycode: 40, shortcut: 'Super+D'}, null);
        check(feature._session.phase === 'holding' && state.grab === 1 && state.visible && state.unredirect === 1,
            'session enters holding');
        state.language = 'de';
        handlers.get('changed::rambler-language')();
        check(feature._session.phase === 'idle' && state.grab === 0 && !state.visible && state.unredirect === 0 &&
            helperInstance.language === 'de' && feature._preparePending === true &&
            helperEvents.slice(-4).map(e => e.slice(0, 3).join(':')).join() === 'send:fr:cancel,kill:fr,create:de,send:de:prepare',
        'language change during holding drops dictation silently and restarts setup');
        feature._helperEvent({event: 'ready'});

        // Language change during writing drops dictation silently, stops helper, and runs setup again.
        feature._session.press({window: focusWindow, beforeCaret: 'Wir sehen', hadImFocus: true,
            terminal: false, mask: 64, keycode: 40, shortcut: 'Super+D'}, null);
        await clock.advance(600);
        feature._session.keyReleased(40);
        check(feature._session.phase === 'writing' && state.visible && state.unredirect === 1, 'session enters writing');
        state.language = 'es';
        handlers.get('changed::rambler-language')();
        check(feature._session.phase === 'idle' && !state.visible && state.unredirect === 0 && !clock.timers.size &&
            helperInstance.language === 'es' && feature._preparePending === true &&
            helperEvents.slice(-4).map(e => e.slice(0, 3).join(':')).join() === 'send:de:cancel,kill:de,create:es,send:es:prepare',
        'language change during writing drops dictation silently and restarts setup');
        feature._helperEvent({event: 'ready'});

        // Dictation in German uses target.language() to preserve mid-sentence capitalization.
        state.language = 'de';
        handlers.get('changed::rambler-language')();
        feature._helperEvent({event: 'ready'});
        feature._session.press({window: focusWindow, beforeCaret: 'Wir sehen', hadImFocus: true,
            terminal: false, mask: 64, keycode: 40, shortcut: 'Super+D'}, null);
        await clock.advance(600);
        state.mods = 0;
        feature._session.keyReleased(40);
        const startId = helperEvents.findLast(e => e[0] === 'send' && e[2] === 'start')[3];
        helperInstance.onEvent({event: 'result', id: startId, raw: 'Haus.', text: 'Haus.', audio_ms: 600, engine_ms: 100, device: 'CPU'});
        await clock.advance(0);
        await clock.advance(0);
        check(state.committed.at(-1)?.join() === 'commit, Haus.', 'German dictation preserves mid-sentence capital via target.language()');

        feature.disable();
        check(state.teardown.join() === 'queue,drain,destroy', 'the pill is laid out before it leaves the stage');
    },
};

for (const [name, run] of Object.entries(regressions)) {
    if (!ARGV.length || ARGV.includes(name))
        await run();
}

print('Dictation session tests passed');

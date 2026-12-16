import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {modelStatus} from '../lib/ramblerHelper.js';
import {IM_FOCUS_TIMEOUT, INPUT_TIMEOUT, RamblerSession, prepareDictation, waitForInputFocus} from '../lib/ramblerSession.js';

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

function fixture(Session = RamblerSession) {
    const clock = new Clock();
    const context = {window: {}, keycode: 40, mask: 64, shortcut: 'Super+D', hadImFocus: true};
    const state = {mods: context.mask, focused: context.window, im: true, grabbed: false,
        visible: false, unredirect: 0, fade: 0};
    const commands = [], requests = [], delivered = [];
    const show = title => {
        if (!state.visible)
            state.unredirect++;
        state.visible = true;
        state.title = title;
    };
    const session = new Session({
        clock,
        helper: {
            send(command, id) {
                commands.push(command);
                requests.push({command, id});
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
])
    check(prepareDictation('One\r\nTwo\nThree\rFour', options) === expected, 'terminal and surrounding-text rules');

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
            constructor(properties) { this.children = []; this.suffixes = []; Object.assign(this, properties); }
            append(child) { this.children.push(child); }
            add_suffix(child) { this.suffixes.push(child); this.retry = child; }
            connect(_signal, callback) { this.click = callback; }
        }
        const retryCalls = [], sent = [];
        let status, enabled = true, onEnabledChanged;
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
        const buildPrefs = new Function('Adw', 'Gtk', 'Gio', 'RamblerStatusProxy', 'RAMBLER_BUS_NAME', 'RAMBLER_OBJECT_PATH',
            `${plain('prefsPages.js')}\nreturn PreferencesPages;`);
        const Prefs = buildPrefs({ActionRow: Widget},
            {Box: Widget, Button: Widget, Image: Widget, Label: Widget, Switch: Widget,
                Align: {CENTER: 'center'}, Orientation: {HORIZONTAL: 'horizontal'}},
            {Cancellable: Gio.Cancellable, DBus: {}, SettingsBindFlags: {DEFAULT: 0}}, Proxy);
        const prefs = new Prefs({});
        const buildFeature = new Function('St', 'GObject', 'Clutter', 'GLib', 'modelStatus', 'console',
            `${plain('features/rambler.js')}\nreturn RamblerFeature;`);
        const Feature = buildFeature({Widget: class {}}, {registerClass: actor => actor}, {}, GLib, modelStatus, {warn() {}});
        const settings = {
            get_boolean: () => enabled,
            bind: (key, widget, prop) => { widget.boundKey = key; widget.boundProp = prop; },
            connect: (_signal, callback) => { onEnabledChanged = callback; return 1; },
            disconnect() {},
        };
        const feature = new Feature({}, settings);
        feature._session = {event() {}};
        feature._helper = {send(command) { sent.push(command); return true; }};
        prefs._switch = prefs._shortcut = () => ({});
        prefs._group = (title, rows, description) => ({title, description, enabledRow: rows[0], row: rows.at(-1)});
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
        const {enabledRow, row: readyStatus} = prefs._createDictationGroup(settings);
        const [readyBadge, toggle] = enabledRow.suffixes;
        const [readyIcon, readyLabel] = readyBadge.children;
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
                group.description === 'Experimental. Speech is turned into text on this device.',
            'Dictation is labeled Experimental');
            check(group.row.visible && group.row.title === title && group.row.retry.visible &&
                !group.enabledRow.suffixes[0].visible, `${code} must show its status and Retry`);
            group.row.retry.click();
        }
        check(retryCalls.join() === 'engine-install-failed,download-failed,no-network' &&
            sent.join() === 'prepare,prepare,prepare', 'Retry sends prepare for every setup error');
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
            `${plain('features/rambler.js')}\nreturn {dictationShortcutLabel, activate(settings) {
                return activeRambler = new RamblerFeature({}, settings);
            }};`);
        const {activate, dictationShortcutLabel} = build({Widget: class {}}, {registerClass: actor => actor},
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
            _init() { this.children = []; this.protected = false; }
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
        const pillSource = plain('features/rambler.js');
        const buildPill = new Function('Atk', 'St', 'Clutter', 'GLib', 'GObject', 'Spinner',
            `${plain('lib/a11y.js')}\n${pillSource}\nreturn new DictationPill();`);
        const pill = buildPill(atk, st, clutter, {}, {registerClass: actor => actor}, Widget);
        const checkChildren = actor => {
            for (const {child, protected: stable} of actor.children) {
                check(stable, `${actor.style_class ?? 'pill'} keeps an accessible state before adding children`);
                checkChildren(child);
            }
        };
        checkChildren(pill.meter);
        checkChildren(pill);
    },
};

for (const [name, run] of Object.entries(regressions)) {
    if (!ARGV.length || ARGV.includes(name))
        await run();
}

print('Dictation session tests passed');

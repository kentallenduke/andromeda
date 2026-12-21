export const TAP_TIME = 300;
const HOLD_LIMIT = 30000;
const RESULT_TIMEOUT = 10000;
export const INPUT_TIMEOUT = 2000;
export const IM_FOCUS_TIMEOUT = 300;
export const MESSAGE_TIME = 2500;
const INPUT_POLL = 16;
const CJK_LANGUAGES = new Set(['ja', 'zh-hans', 'zh-hant']);

export function prepareDictation(text, {terminal, beforeCaret, language}) {
    if (terminal)
        text = text.replace(/\r\n|[\n\r\u0085\u2028\u2029]/gu, ' ');
    if (!beforeCaret || CJK_LANGUAGES.has(language))
        return text;
    const end = beforeCaret.trimEnd();
    if (language !== 'de' && end && !/[.!?\n\r][^\S\n\r]*$/u.test(beforeCaret))
        text = text.replace(/^\p{L}/u, letter => letter.toLowerCase());
    return /[\s<\p{Ps}]$/u.test(beforeCaret) ? text : ` ${text}`;
}

export async function waitForInputFocus({now, delay, canInsert, hasFocus, inputDeadline}) {
    const deadline = Math.min(now() + IM_FOCUS_TIMEOUT, inputDeadline ?? Infinity);
    while (canInsert()) {
        const timeLeft = deadline - now();
        if (timeLeft <= 0)
            break;
        if (hasFocus())
            return true;
        if (!await delay(Math.min(INPUT_POLL, timeLeft)))
            break;
    }
    return false;
}

// Clock, helper, pill and insertion are ports so the hold can run without Shell.
export class RamblerSession {
    constructor({clock, helper, pill, target, name = 'Dictation'}) {
        Object.assign(this, {clock, helper, pill, target, name});
        this._phase = 'idle';
        this._timer = null;
        this._context = null;
        this._fieldResult = null;
        this._pillField = null;
        this._nextId = 0;
        this._id = null;
    }

    get isToggle() {
        return this._context?.toggle === true;
    }

    get phase() {
        return this._phase;
    }

    set phase(phase) {
        if (this._phase !== phase) {
            this._phase = phase;
            this.target.phaseChanged?.(phase);
        }
    }

    get field() {
        return this._context?.field;
    }

    press(context, microphoneMessage) {
        if (this.phase !== 'idle')
            return;
        this._clearTimer();
        this._pillField = context.field;
        if (microphoneMessage) {
            this._fail(microphoneMessage);
            return;
        }

        this._context = context;
        this._id = ++this._nextId;
        this._pressed = this.clock.now();
        this.phase = 'holding';
        context.field?.recording(true);
        const fields = this.pill.words ? {words: true, finish: this.isToggle}
            : context.detect ? {detect: true} : undefined;
        const sent = this.helper.send('start', this._id, fields);
        if (!sent) {
            this._fail();
            return;
        }
        this.pill.listening(this.isToggle);
        if (!this.pill.grab()) {
            this.cancel();
            return;
        }
        if (this.phase !== 'holding')
            return;
        this._arm(Math.max(0, HOLD_LIMIT - (this.clock.now() - this._pressed)), () => this._release());
        this.modifiersChanged();
    }

    keyReleased(keycode) {
        if (this.phase === 'holding' && this._context.keycode === keycode)
            this._release();
    }

    modifiersChanged() {
        if (this.phase === 'holding' && this._context.mask && !this._modifiersDown())
            this._release();
    }

    finish(keycode = null, minHold = TAP_TIME) {
        if (this.phase !== 'holding' || !this.isToggle || this.clock.now() - this._pressed < minHold)
            return;
        if (keycode !== null)
            this.field?.suppressKey(keycode);
        this._release();
    }

    _modifiersDown() {
        return (this.target.modifiers() & this._context.mask) !== 0;
    }

    _release() {
        this._clearTimer();
        this._released = this.clock.now();
        const tap = !this.isToggle && this._released - (this._context.pressedAt ?? this._pressed) < TAP_TIME;
        const sent = this.helper.send(tap ? 'cancel' : 'stop', this._id);
        this.phase = !tap && sent ? 'writing' : 'idle';
        this._stopListening();
        if (tap) {
            if (this.target.tapped) {
                this._reset();
                this.pill.hide();
                this.target.tapped();
            } else {
                this._message(`Hold ${this._context.shortcut} and speak`);
            }
        } else if (sent) {
            this.pill.writing();
            this._arm(RESULT_TIMEOUT, () => {
                this._fail();
                this.helper.restart();
            });
        } else {
            this._fail();
        }
    }

    event(event) {
        if (this._id === null || event.id !== this._id)
            return;
        switch (event.event) {
        case 'listening':
            if (this.phase === 'holding')
                this.pill.live();
            break;
        case 'level':
            if (this.phase === 'holding' && Number.isFinite(event.value))
                this.pill.level(event.value);
            break;
        case 'words':
            if (this.phase === 'holding' && typeof event.text === 'string' && event.text)
                this.pill.words?.(event.text);
            break;
        case 'done':
            if (this.pill.words && this.phase === 'holding' && this.isToggle)
                this._release();
            break;
        case 'result':
            if (this.phase === 'writing')
                this._result(event);
            break;
        case 'error':
            const download = Math.round(100 * Math.max(0, Math.min(1, event.progress ?? 0)));
            this._fail(event.code === 'no-mic' ? 'No microphone found'
                : event.code === 'downloading' ? (event.stage === 'engine' ? 'Installing speech engine…'
                    : `${this.name} is still downloading (${download}%)`) : undefined);
            break;
        }
    }

    helperFailed() {
        if (this.phase === 'holding' || this.phase === 'writing')
            this._fail();
    }

    _result({text, language, audio_ms, engine_ms, device}) {
        this._clearTimer();
        const timing = {audio_ms, engine_ms, device};
        if (this.target.deliver) {
            timing.released = this._released;
            this._reset();
            this.target.deliver(typeof text === 'string' ? text : '', timing);
            return;
        }
        if (typeof text !== 'string' || !text.trim()) {
            this.phase = 'idle';
            this._message("Didn't catch that");
            return;
        }
        const context = this._context;
        this.phase = 'inserting';
        if (context.field) {
            this._fieldResult = {text, timing, detected: context.detect ? language : null};
            if (!this.fieldReady(context.field))
                this.pill.hide(150);
            return;
        }
        const transcript = prepareDictation(text, {...context, language: this.target.language()});
        const deadline = this.clock.now() + INPUT_TIMEOUT;
        const deliver = () => {
            if (!context.hadImFocus || !this.target.isFocused(context)) {
                this._copy(transcript, timing);
            } else if (!this._modifiersDown() && this.clock.now() < deadline) {
                this._insert(transcript, context, deadline, timing);
            } else {
                const timeLeft = deadline - this.clock.now();
                if (timeLeft > 0)
                    this._arm(Math.min(INPUT_POLL, timeLeft), deliver);
                else
                    this._copy(transcript, timing);
            }
        };
        deliver();
    }

    fieldReady(field) {
        if (!this._fieldResult || this.field !== field || !field.ready())
            return false;
        const {text, timing, detected} = this._fieldResult;
        this._fieldResult = null;
        const id = this._id;
        try {
            field.insert(prepareDictation(text, {...this._context, language: detected || this.target.language(),
                beforeCaret: field.beforeCaret()}), detected);
        } catch {
            if (this._id === id)
                this._fail();
            return true;
        }
        if (this._id === id) {
            this._logTiming(timing, `release→text ${Math.round(this.clock.now() - this._released)} ms`);
            this._reset();
            this.pill.hide(150);
        }
        return true;
    }

    async _insert(text, context, deadline, timing) {
        const id = this._id;
        let inserted;
        try {
            inserted = await this.target.insert(text, context, () => {
                if (this._id === id) {
                    const elapsed = Math.round(this.clock.now() - this._released);
                    this._logTiming(timing, `release→text ${elapsed} ms`);
                }
            }, deadline);
        } catch {
            if (this._id === id)
                this._fail();
            return;
        }
        if (this._id !== id)
            return;
        if (!inserted) {
            this._copy(text, timing);
            return;
        }
        this._reset();
        this.pill.hide(150);
    }

    _copy(text, timing) {
        try {
            this.target.copy(text);
        } catch {
            this._fail();
            return;
        }
        this._logTiming(timing, 'copied');
        this._message(this._context.terminal ? 'Copied. Press Ctrl+Shift+V to paste.' : 'Copied. Press Ctrl+V to paste.');
    }

    _logTiming({audio_ms, engine_ms, device}, delivery) {
        if (!Number.isFinite(audio_ms) || audio_ms < 0 || !Number.isFinite(engine_ms) || engine_ms < 0 ||
            (device !== 'CPU' && device !== 'NPU'))
            return;
        console.log(`Andromeda dictation: audio ${(audio_ms / 1000).toFixed(1)} s, engine ${Math.round(engine_ms)} ms (${device}), ${delivery}`);
    }

    _fail(message = `${this.name} didn't work. Try again.`) {
        if (this.target.failed) {
            this._cancelCapture();
            this._reset();
            this.target.failed(message);
        } else {
            this._message(message);
        }
    }

    _message(message, options = {}, ms = MESSAGE_TIME, expire = () => this.pill.hide(100)) {
        this._cancelCapture();
        this._reset();
        this.pill.message(message, options);
        if (ms !== null)
            this._arm(ms, expire);
    }

    cancel() {
        if (this.phase !== 'holding')
            return;
        this.helper.send('cancel', this._id);
        this._reset();
        this.pill.hide();
    }

    dropField(field) {
        if (field !== this._pillField)
            return;
        if (this.field === field)
            this.helper.send('cancel', this._id);
        this._reset();
        this._pillField = null;
        this.pill.hide();
    }

    dismiss(duration) {
        this._cancelCapture();
        this._reset();
        this.pill.hide(duration);
    }

    disable() {
        this.dismiss();
        this.helper.kill();
    }

    _cancelCapture() {
        if (this.phase === 'holding' || this.phase === 'writing')
            this.helper.send('cancel', this._id);
    }

    _reset() {
        this._clearTimer();
        if (this.phase === 'holding')
            this._stopListening();
        if (this.phase === 'inserting' && !this.field)
            this.target.cancelInsert();
        this.phase = 'idle';
        this._context = null;
        this._fieldResult = null;
        this._id = null;
    }

    _stopListening() {
        this.pill.ungrab();
        this.field?.recording(false);
    }

    _arm(ms, callback) {
        this._clearTimer();
        this._timer = this.clock.after(ms, () => {
            this._timer = null;
            callback();
        });
    }

    _clearTimer() {
        this._timer?.();
        this._timer = null;
    }
}

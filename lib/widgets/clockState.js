// Epoch milliseconds retain elapsed time across actor replacement and shell restarts.
// Actors own scheduling; these models also accept a fake clock for deterministic tests.
const finite = (value, fallback = 0) => Number.isFinite(value) && value >= 0 ? value : fallback;

// Keypad entry keeps the literal digits until commit, so 90 seconds can be
// normalised without changing what the user is still typing.
export class TimeDigits {
    constructor(limit = 6) { this.limit = limit; this.digits = ''; }
    key(key) {
        if (key === 'Backspace')
            this.digits = this.digits.slice(0, -1);
        else if (/^[0-9]$/u.test(key) && this.digits.length < this.limit)
            this.digits += key;
    }

    get fields() { return this.digits.padStart(this.limit, '0').match(/../gu).map(Number); }
    get timerText() { return this.fields.map((n, i) => `${`${n}`.padStart(2, '0')}${['h', 'm', 's'][i]}`).join(' '); }
    get alarmText() { return this.fields.map(n => `${n}`.padStart(2, '0')).join(':'); }
    duration(previous) {
        const [hours, minutes, seconds] = this.fields;
        return Math.min(359999000, (hours * 3600 + minutes * 60 + seconds) * 1000) || previous;
    }

    alarm(twelveHour = false, pm = false) {
        if (!this.digits)
            return null;
        let [hour, minute] = this.fields;
        if (minute > 59 || hour > (twelveHour ? 12 : 23) || twelveHour && hour < 1)
            return null;
        if (twelveHour)
            hour = hour % 12 + (pm ? 12 : 0);
        return {hour, minute};
    }
}
export class StopwatchState {
    constructor(saved = {}, now = () => Date.now()) {
        saved ??= {};
        this.now = now;
        this.elapsed = finite(saved.elapsed);
        this.startedAt = Number.isFinite(saved.startedAt) && saved.startedAt >= 0 ? saved.startedAt : null;
        this.laps = Array.isArray(saved.laps) ? saved.laps.filter(v => Number.isFinite(v) && v >= 0).slice(-100) : [];
    }

    get running() { return this.startedAt !== null; }
    value() { return this.elapsed + (this.running ? Math.max(0, this.now() - this.startedAt) : 0); }
    toggle() {
        if (this.running) {
            this.elapsed = this.value();
            this.startedAt = null;
        } else {
            this.startedAt = this.now();
        }
    }

    lap() {
        if (this.running && this.laps.length < 100)
            this.laps.push(this.value());
    }

    reset() { this.elapsed = 0; this.startedAt = null; this.laps = []; }
    snapshot() { return {elapsed: this.elapsed, startedAt: this.startedAt, laps: [...this.laps]}; }
}

export class TimerState {
    constructor(saved = {}, now = () => Date.now()) {
        saved ??= {};
        this.now = now;
        this.duration = Math.max(1000, Math.min(359999000, finite(saved.duration, 300000)));
        this.remaining = Math.min(this.duration, finite(saved.remaining, this.duration));
        this.deadline = Number.isFinite(saved.deadline) && saved.deadline >= 0 ? saved.deadline : null;
        this.finished = !!saved.finished;
        this.paused = !!saved.paused;
    }

    get running() { return this.deadline !== null; }
    get setup() { return !this.running && !this.finished && !this.paused && this.remaining === this.duration; }
    value() { return this.running ? Math.max(0, this.deadline - this.now()) : this.remaining; }
    setDuration(duration) {
        this.duration = Math.max(1000, Math.min(359999000, finite(duration, this.duration)));
        this.reset();
    }

    toggle() {
        if (this.running) {
            this.remaining = this.value();
            this.deadline = null;
            this.paused = true;
        } else {
            if (this.finished || !this.remaining)
                this.reset();
            this.deadline = this.now() + this.remaining;
            this.paused = false;
        }
    }

    addMinute() {
        const duration = Math.min(359999000, this.duration + 60000);
        const added = duration - this.duration;
        this.duration = duration;
        if (this.running)
            this.deadline += added;
        else
            this.remaining = Math.min(duration, this.remaining + added);
    }

    reset() { this.remaining = this.duration; this.deadline = null; this.finished = this.paused = false; }
    finish() {
        if (!this.running || this.value() > 0)
            return false;
        this.remaining = 0;
        this.deadline = null;
        this.finished = true;
        return true;
    }

    snapshot() { return {duration: this.duration, remaining: this.remaining, deadline: this.deadline, finished: this.finished, paused: this.paused}; }
}

export function elapsedText(milliseconds, countdown = false) {
    const seconds = Math.max(0, (countdown ? Math.ceil : Math.floor)(milliseconds / 1000));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor(seconds / 60) % 60;
    const pad = value => `${value}`.padStart(2, '0');
    return `${hours ? `${pad(hours)}:` : ''}${pad(minutes)}:${pad(seconds % 60)}`;
}

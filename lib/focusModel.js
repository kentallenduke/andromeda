// Realtime values are microseconds, including the persisted deadline. No Shell or GI
// dependencies: the clock, settings and wakeups are supplied by the feature/tests.
export const SECOND = 1000000;
export const MINUTE = 60 * SECOND;
export const ENDING_TIME = 9 * SECOND;
export const TRANSITION_TIME = 6 * SECOND;

export function clampDuration(value) {
    const number = Number(value);
    return Math.max(1, Math.min(300, Math.round(Number.isFinite(number) ? number : 25)));
}

export function stepDuration(value, up) {
    const minutes = clampDuration(value);
    const step = up ? (minutes < 5 ? 1 : minutes < 60 ? 5 : 15)
        : (minutes <= 5 ? 1 : minutes <= 60 ? 5 : 15);
    return clampDuration(up ? (Math.floor(minutes / step) + 1) * step
        : (Math.ceil(minutes / step) - 1) * step);
}

export function clampBreak(value) {
    return Math.max(1, Math.min(60, Math.round(Number(value) || 1)));
}

export function stepBreak(value, up) {
    const minutes = clampBreak(value);
    const step = (up ? minutes < 5 : minutes <= 5) ? 1 : 5;
    return clampBreak(up ? (Math.floor(minutes / step) + 1) * step
        : (Math.ceil(minutes / step) - 1) * step);
}

export function phaseLabel({phase, round, rounds}) {
    return phase === 'focus' ? `Focus · Round ${round} of ${rounds}`
        : phase === 'long' ? 'Long break' : 'Short break';
}

export function pomodoroNextText({phase, round, rounds, shortBreak, longBreak}) {
    if (phase === 'focus')
        return `Then a ${round === rounds ? longBreak : shortBreak} min break`;
    return `Then round ${round % rounds + 1} of ${rounds}`;
}

export function transitionStrings(model) {
    return {title: model.phase === 'focus' ? 'Back to focus' : 'Time for a break',
        body: `Round ${model.round} of ${model.rounds} · ${model.duration} min ${model.phase === 'focus' ? 'focus' : 'break'}`};
}

export function durationText(minutes, spoken = false) {
    const hours = Math.floor(minutes / 60), rest = minutes % 60;
    const minute = n => spoken ? `${n} minute${n === 1 ? '' : 's'}` : `${n} min`;
    if (!hours)
        return minute(rest);
    const hour = spoken ? `${hours} hour${hours === 1 ? '' : 's'}` : `${hours} hr`;
    return rest ? `${hour}, ${minute(rest)}` : hour;
}

export function remainingText(microseconds, spoken = false) {
    const seconds = Math.max(0, Math.ceil(microseconds / SECOND));
    return seconds < 60 ? (spoken ? `${seconds} second${seconds === 1 ? '' : 's'}` : `${seconds} sec`)
        : durationText(Math.ceil(seconds / 60), spoken);
}

export function digitalTime(microseconds) {
    const seconds = Math.max(0, Math.ceil(microseconds / SECOND));
    const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds / 60) % 60;
    const pad = n => String(n).padStart(2, '0');
    return hours ? `${hours}:${pad(minutes)}:${pad(seconds % 60)}` : `${minutes}:${pad(seconds % 60)}`;
}

export function focusStrings(state, used, duration, remaining, cycle = {}) {
    if (!used && state === 'inactive')
        return {subtitle: null, icon: 'Show Focus settings', label: 'Show Focus settings', chip: 'Focus'};
    const on = state !== 'inactive';
    if (on && cycle.pomodoro) {
        const phase = phaseLabel(cycle).replace(' · Round', ', round');
        const spoken = `${phase}. ${remainingText(remaining, true)} left`;
        return {subtitle: `${cycle.phase === 'focus' ? `Round ${cycle.round}` : 'Break'} · ${remainingText(remaining)} left`,
            icon: `Finish Focus. ${spoken}.`, label: `Show Focus settings. ${spoken}.`,
            chip: `${phase}, ${remainingText(remaining, true)} left`};
    }
    const short = on ? `${remainingText(remaining)} left` : durationText(duration);
    const spoken = on ? `${remainingText(remaining, true)} left` : `Timer set to ${durationText(duration, true)}`;
    return {subtitle: short,
        icon: on ? `Finish Focus. ${spoken}.` : `Start Focus. ${spoken}.`,
        label: `Show Focus settings. ${on ? 'Focus is on, ' : ''}${spoken}.`,
        chip: on ? `Focus is on, ${spoken}` : 'Focus'};
}

export function focusVisible(mode, pinned, state) {
    return mode === 'user' && (pinned || state !== 'inactive');
}

export function focusAction(used, state) {
    return !used && state === 'inactive' ? 'settings' : state === 'inactive' ? 'start' : 'finish';
}

// Exactly one wakeup: frequent only for a visible countdown or the last minute.
// Otherwise wake where the rounded-up minute label changes (also at the deadline).
export function timerSchedule(state, remaining, visible) {
    if (state !== 'active' || remaining <= 0)
        return null;
    if (visible || remaining <= MINUTE)
        return {seconds: 1};
    return {milliseconds: Math.max(1, Math.ceil((remaining % MINUTE || MINUTE) / 1000))};
}

export class FocusModel {
    constructor(clock) {
        this.clock = clock;
        this.state = 'inactive';
        this.duration = 25;
        this.endTime = 0;
        this._configure(25);
    }

    _configure(duration, {pomodoro = false, shortBreak = 5, longBreak = 15, rounds = 4,
        phase = 'focus', round = 1, phaseDuration = 0} = {}) {
        this.focusDuration = clampDuration(duration);
        this.pomodoro = pomodoro;
        this.shortBreak = clampBreak(shortBreak);
        this.longBreak = clampBreak(longBreak);
        this.rounds = Math.max(1, Math.trunc(rounds) || 4);
        this.phase = pomodoro && ['short', 'long'].includes(phase) ? phase : 'focus';
        this.round = Math.max(1, Math.min(this.rounds, Math.trunc(round) || 1));
        this.duration = this.pomodoro && phaseDuration > 0 ? clampDuration(phaseDuration) : this._phaseDuration();
        this.transitions = 0;
    }

    _phaseDuration() {
        return this.phase === 'focus' ? this.focusDuration : this.phase === 'long' ? this.longBreak : this.shortBreak;
    }

    resume(endTime, duration, options) {
        this._configure(duration, options);
        this.endTime = Math.max(0, Number(endTime));
        const remaining = this.endTime - this.clock();
        this.state = !this.endTime ? 'inactive' : this.pomodoro || remaining > 0 ? 'active'
            : remaining > -ENDING_TIME ? 'ending' : 'inactive';
        if (this.state === 'inactive')
            this.finish();
        else if (this.pomodoro)
            this.update();
        return this.state;
    }

    start(duration, options) {
        this._configure(duration, {...options, phase: 'focus', round: 1, phaseDuration: 0});
        this.endTime = this.clock() + this.duration * MINUTE;
        this.state = 'active';
    }

    update() {
        this.transitions = 0;
        const now = this.clock();
        while (this.state === 'active' && now >= this.endTime) {
            if (!this.pomodoro) {
                this.state = 'ending';
                break;
            }
            this._advance(this.endTime);
            // Skip whole cycles after a long sleep without iterating for days.
            if (this.phase === 'focus' && this.round === 1) {
                const cycle = (this.rounds * this.focusDuration + (this.rounds - 1) * this.shortBreak + this.longBreak) * MINUTE;
                const cycles = Math.max(0, Math.floor((now - this.endTime) / cycle));
                this.endTime += cycles * cycle;
                this.transitions += cycles * this.rounds * 2;
            }
        }
        return this.state;
    }

    _advance(start) {
        if (this.phase === 'focus') {
            this.phase = this.round === this.rounds ? 'long' : 'short';
        } else {
            this.round = this.round % this.rounds + 1;
            this.phase = 'focus';
        }
        this.duration = this._phaseDuration();
        this.endTime = start + this.duration * MINUTE;
        this.transitions++;
    }

    skip() {
        if (!this.pomodoro || this.state !== 'active')
            return false;
        this.transitions = 0;
        this._advance(this.clock());
        return true;
    }

    extend() {
        if (this.state === 'inactive' || this.duration >= 300)
            return false;
        const extra = Math.min(10, 300 - this.duration);
        this.endTime = (this.state === 'ending' ? this.clock() : this.endTime) + extra * MINUTE;
        this.duration += extra;
        this.state = 'active';
        return true;
    }

    finish() {
        this.state = 'inactive';
        this.endTime = 0;
        this.phase = 'focus';
        this.round = 1;
        this.transitions = 0;
    }

    get remaining() { return this.state === 'active' ? Math.max(0, this.endTime - this.clock()) : 0; }
    get elapsed() { return this.state === 'inactive' ? 0 : Math.max(0, this.duration * MINUTE - this.remaining); }
    get progress() { return Math.min(1, this.elapsed / (this.duration * MINUTE)); }
}

export class FocusDnd {
    constructor(settings, notifications) {
        this.settings = settings;
        this.notifications = notifications;
    }

    acquire(enabled) {
        if (enabled && this.notifications.get_boolean('show-banners')) {
            this.settings.set_boolean('focus-dnd-owned', true);
            this.notifications.set_boolean('show-banners', false);
        }
    }

    changed() {
        if (this.notifications.get_boolean('show-banners'))
            this.settings.set_boolean('focus-dnd-owned', false);
    }

    release() {
        if (this.settings.get_boolean('focus-dnd-owned')) {
            this.settings.set_boolean('focus-dnd-owned', false);
            this.notifications.set_boolean('show-banners', true);
        }
    }
}

// Shell 51 already admits CRITICAL. Clocks uses HIGH for alarms; gsd-power's
// desktop-entry is gnome-power-panel, including its NORMAL battery warnings.
export function focusAllowsSource(source) {
    const id = (source._appId ?? source.app?.get_id() ?? '').replace(/\.desktop$/, '');
    return ['gnome-power-panel', 'org.gnome.SettingsDaemon.Power', 'gsd-power', 'org.gnome.clocks'].includes(id);
}

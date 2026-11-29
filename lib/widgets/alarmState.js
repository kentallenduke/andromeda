import GLib from 'gi://GLib';

const ALARM_REPEATS = ['once', 'daily', 'weekdays'];
const valid = (value, max, fallback) => Number.isInteger(value) && value >= 0 && value <= max ? value : fallback;
export const localDate = (instant, zone) => GLib.DateTime.new_from_unix_utc(Math.floor(instant / 1000)).to_timezone(zone);

// Work in local calendar days, never 24-hour offsets. GLib moves nonexistent
// spring-forward times to the first valid instant after the gap (02:30 → 03:00).
export function nextAlarmRing(alarm, instant, zone) {
    if (!alarm.enabled)
        return null;
    if (alarm.snoozeUntil > 0)
        return alarm.snoozeUntil;
    if (alarm.ringing && alarm.repeat === 'once')
        return null;
    const today = localDate(instant, zone);
    for (let offset = 0; offset <= 7; offset++) {
        const day = today.add_days(offset);
        if (alarm.repeat === 'weekdays' && day.get_day_of_week() > 5)
            continue;
        const ring = GLib.DateTime.new(zone, day.get_year(), day.get_month(), day.get_day_of_month(),
            alarm.hour, alarm.minute, 0).to_unix() * 1000;
        if (ring > instant)
            return ring;
    }
    return null;
}

export class AlarmState {
    constructor(saved = {}, now = () => GLib.DateTime.new_now_local().to_unix() * 1000,
        timezone = () => GLib.TimeZone.new_local(), pending = null) {
        saved ??= {};
        this.now = now;
        this.timezone = timezone;
        this.hour = valid(saved.hour, 23, 7);
        this.minute = valid(saved.minute, 59, 0);
        this.enabled = saved.enabled === true;
        this.repeat = ALARM_REPEATS.includes(saved.repeat) ? saved.repeat : 'once';
        this.snoozeUntil = Number.isFinite(saved.snoozeUntil) && saved.snoozeUntil > 0 ? saved.snoozeUntil : 0;
        this.deadline = this.enabled && Number.isFinite(pending) && pending > 0 ? pending : this.next();
        this.missed = null;
        this.ringing = false;
    }

    next() { return nextAlarmRing(this, this.now(), this.timezone()); }
    recompute() { this.deadline = this.next(); }
    setTime(hour, minute) {
        this.ringing = false;
        this.hour = hour;
        this.minute = minute;
        this.enabled = true;
        this.snoozeUntil = 0;
        this.missed = null;
        this.recompute();
    }

    toggle() {
        this.ringing = false;
        this.enabled = !this.enabled;
        this.snoozeUntil = 0;
        this.missed = null;
        this.recompute();
    }

    cycleRepeat() {
        this.repeat = ALARM_REPEATS[(ALARM_REPEATS.indexOf(this.repeat) + 1) % ALARM_REPEATS.length];
        this.recompute();
    }

    check() {
        if (!this.enabled || this.deadline === null || this.deadline > this.now())
            return null;
        const due = this.deadline;
        this.snoozeUntil = 0;
        this.missed = this.now() - due > 60000 ? due : null;
        this.ringing = this.missed === null;
        if (this.repeat === 'once' && this.missed !== null)
            this.enabled = false;
        this.recompute();
        return this.missed === null ? 'ring' : 'missed';
    }

    stop() {
        if (!this.ringing)
            return;
        this.ringing = false;
        if (this.repeat === 'once')
            this.enabled = false;
        this.recompute();
    }

    snooze() {
        this.ringing = false;
        this.enabled = true;
        this.snoozeUntil = this.now() + 600000;
        this.missed = null;
        this.recompute();
    }

    snapshot() {
        return {hour: this.hour, minute: this.minute, enabled: this.enabled, repeat: this.repeat, snoozeUntil: this.snoozeUntil};
    }
}

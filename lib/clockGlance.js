import GLib from 'gi://GLib';

import {nextAlarmRing} from './widgets/alarmState.js';

const MINUTE = 60_000;
const repeatNames = new Map([['once', 'Once'], ['daily', 'Daily'], ['weekdays', 'Weekdays']]);

export function glanceTimers(clocks, now, active) {
    const timers = [];
    for (const item of clocks) {
        const state = item.kind === 'clock-timer' ? item.config?.state : null;
        if (!state || state.paused || state.finished || !Number.isFinite(state.deadline))
            continue;
        const {deadline} = state;
        if (active(deadline - 5 * MINUTE, deadline))
            timers.push({kind: 'timer', deadline, minutes: Math.ceil((deadline - now) / MINUTE)});
    }
    return timers.sort((a, b) => a.deadline - b.deadline);
}

export function glanceAlarms(clocks, now, active, noteEdge) {
    const alarms = [];
    let zone;
    for (const item of clocks) {
        const alarm = item.kind === 'clock-alarm' ? item.config?.alarm : null;
        if (!alarm?.enabled || !Number.isInteger(alarm.hour) || alarm.hour < 0 || alarm.hour > 23 ||
            !Number.isInteger(alarm.minute) || alarm.minute < 0 || alarm.minute > 59)
            continue;
        zone ??= GLib.TimeZone.new_local();
        const ring = nextAlarmRing(alarm, +now, zone);
        if (!(ring > now))
            continue;
        const date = new Date(ring);
        if (date.getHours() >= 12)
            continue;
        const [year, month, day] = [date.getFullYear(), date.getMonth(), date.getDate()];
        const midnight = +new Date(year, month, day);
        if (active(+new Date(year, month, day - 1, 18), ring)) {
            noteEdge?.(midnight);
            alarms.push({kind: 'alarm', ring, today: now >= midnight, repeat: repeatNames.get(alarm.repeat) ?? 'Once'});
        }
    }
    return alarms.sort((a, b) => a.ring - b.ring);
}

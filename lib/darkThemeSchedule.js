import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {loadSlideshow, isTimeOfDay, nextChange as nextSlideChange, slideAt} from './wallpaperSlides.js';
import {sunEvents} from './widgets/skyModel.js';

export function wallpaperScheduleFile(background) {
    const uri = background.get_string('picture-uri');
    if (!uri || uri !== background.get_string('picture-uri-dark'))
        return null;
    const file = Gio.File.new_for_uri(uri);
    return file.get_basename()?.endsWith('.xml') ? file : null;
}

export async function loadWallpaperSchedule(file, cancellable) {
    try {
        const show = await loadSlideshow(file, cancellable);
        return isTimeOfDay(show) ? show : null;
    } catch {
        return null;
    }
}

// Epoch milliseconds, like skyModel. Calendar arithmetic must retain the zone:
// adding 24 hours would select the wrong day across a daylight-saving change.
function localTime(now, timezone) {
    return GLib.DateTime.new_from_unix_utc(Math.floor(now / 1000)).to_timezone(timezone);
}

function atMinute(day, minutes, timezone) {
    return GLib.DateTime.new(timezone, day.get_year(), day.get_month(), day.get_day_of_month(),
        Math.floor(minutes / 60), minutes % 60, 0).to_unix() * 1000;
}

function solarDay(now, location) {
    const {latitude, longitude, timezone} = location;
    const day = localTime(now, timezone);
    return sunEvents(day.get_year(), day.get_month(), day.get_day_of_month(), latitude, longitude,
        atMinute(day, 720, timezone));
}

function clockChange(day, timezone) {
    let before = atMinute(day, 0, timezone) / 1000;
    let after = atMinute(day.add_days(1), 0, timezone) / 1000;
    const offset = time => localTime(time * 1000, timezone).get_utc_offset();
    const initial = offset(before);
    if (initial === offset(after - 1)) return null;
    while (after - before > 1) {
        const middle = Math.floor((before + after) / 2);
        if (offset(middle) === initial) before = middle;
        else after = middle;
    }
    return after * 1000;
}

export function desiredDark(now, {schedule, start, end, wallpaper = null, location = null,
    timezone = GLib.TimeZone.new_local()}) {
    if (schedule === 'none') return null;
    if (wallpaper) return slideAt(wallpaper, now / 1000).dark;
    if (schedule === 'sunset' && location) {
        const sun = solarDay(now, location);
        if (sun.polar) return sun.polar === 'night';
        return (sun.sunrise === null || now < sun.sunrise) ||
            (sun.sunset !== null && now >= sun.sunset);
    }
    const day = localTime(now, timezone);
    const minute = day.get_hour() * 60 + day.get_minute();
    return start < end ? minute >= start && minute < end
        : start > end && (minute >= start || minute < end);
}

export function nextChange(now, options) {
    if (options.schedule === 'none') return null;
    if (options.wallpaper) {
        const change = nextSlideChange(options.wallpaper, now / 1000, 'dark');
        return change === null ? null : change * 1000;
    }
    const solar = options.schedule === 'sunset' && options.location;
    if (!solar && options.start === options.end) return null;
    const timezone = solar ? solar.timezone : options.timezone ?? GLib.TimeZone.new_local();
    const today = localTime(now, timezone);
    // A polar season can have no events for months. Find the actual next state
    // change instead of waking every midnight or expiring an override each day.
    for (let offset = 0; offset <= (solar ? 370 : 2); offset++) {
        const day = today.add_days(offset);
        const midnight = atMinute(day, 0, timezone);
        let candidates;
        if (solar) {
            const sun = solarDay(atMinute(day, 720, timezone), solar);
            candidates = [midnight, sun.sunrise, sun.sunset];
        } else {
            candidates = [options.start, options.end].flatMap(minute => {
                const time = atMinute(day, minute, timezone);
                // Both occurrences of an ambiguous local time at the autumn
                // clock change, including zones whose jump isn't one hour.
                const offsets = [day.add_days(-1), day, day.add_days(1)]
                    .map(date => date.get_utc_offset() / 1000);
                return [time, ...offsets.map(offset => time +
                    localTime(time, timezone).get_utc_offset() / 1000 - offset)];
            });
            candidates.push(clockChange(day, timezone));
        }
        const next = candidates.filter(time => time !== null && time > now &&
            desiredDark(time - 1, options) !== desiredDark(time + 1, options)).sort((a, b) => a - b)[0];
        if (next !== undefined) return next;
    }
    return null;
}

export function formatMinute(minutes, format) {
    return GLib.DateTime.new_local(2000, 1, 1, Math.floor(minutes / 60), minutes % 60, 0).format(format);
}

export function scheduleSubtitle(schedule, dark, start, end, format, summary = false) {
    if (schedule === 'none') return null;
    const time = schedule === 'sunset' ? (dark ? 'sunrise' : 'sunset')
        : formatMinute(dark ? end : start, format);
    return subtitle(dark, time, summary);
}

// Unix seconds when the wallpaper next turns the displayed state on or off.
export function wallpaperChange(show, now, dark) {
    const seconds = now / 1000;
    let change = nextSlideChange(show, seconds, 'dark');
    // A manual override can already match the state at the first boundary.
    // Show the next time that actually turns the displayed state on or off.
    if (change !== null && dark !== slideAt(show, seconds).dark)
        change = nextSlideChange(show, change + Math.max(1, Math.abs(change)) * Number.EPSILON, 'dark');
    return change;
}

export function changeSubtitle(change, dark, format, summary = false) {
    if (change === null) return null;
    const time = GLib.DateTime.new_from_unix_local(Math.floor(change))?.format(format);
    return time ? subtitle(dark, time, summary) : null;
}

export function wallpaperSubtitle(show, now, dark, format, summary = false) {
    return changeSubtitle(wallpaperChange(show, now, dark), dark, format, summary);
}

function subtitle(dark, time, summary) {
    if (summary) return `Will turn ${dark ? 'off' : 'on'} automatically at ${time}`;
    return `${dark ? 'Until' : 'On at'} ${time}`;
}

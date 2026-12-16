// Calendar-day arithmetic deliberately ignores the length of a local day (DST).
export function countdown(event, now, landing = false) {
    if (!event || event.end <= now)
        return null;
    if (event.date <= now && !landing)
        return {number: 'Now', unit: ''};
    if (!landing) {
        const day = date => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
        const days = day(event.date) - day(now);
        if (days > 0)
            return {number: String(days), unit: days === 1 ? 'day' : 'days'};
    }
    // Minutes round up like At a Glance (spec 121): an event at 4:56 seen at 4:46:20 is 10 min away on the clock.
    const exact = ((landing ? event.end : event.date) - now) / 60000;
    const minutes = Math.max(1, Math.ceil(exact));
    if (minutes >= 60) {
        const hours = Math.max(1, Math.floor(exact / 60));
        return {number: String(hours), unit: hours === 1 ? 'hr' : 'hrs'};
    }
    return {number: String(minutes), unit: 'min'};
}

// GNOME 51's CalendarEvent has no allDay flag: an EDS all-day event arrives as
// local midnight to a later local midnight.
const midnight = date => !date.getHours() && !date.getMinutes() && !date.getSeconds() && !date.getMilliseconds();
export function isAllDay(event) {
    return !!event && (event.allDay === true || event.end > event.date && midnight(event.date) && midnight(event.end));
}

export function timedEvent(event) {
    return !isAllDay(event) && event.end - event.date <= 86_400_000;
}

// An all-day event already under way yields to a timed event still ahead today,
// so a birthday never hides the meeting in an hour. Events are sorted by start.
export function upNextEvent(events, now) {
    const first = events[0] ?? null;
    if (!isAllDay(first) || first.date > now)
        return first;
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    return events.find(event => !isAllDay(event) && event.end > now && event.date < tomorrow) ?? first;
}

export function nextTask(notes) {
    for (const note of [...notes].sort((a, b) => b.updated - a.updated)) {
        const item = note.checklist?.find(entry => !entry.checked && entry.text.trim());
        if (item)
            return {noteId: note.id, text: item.text};
    }
    return null;
}

// Work in unscaled dp. Drop the second file first, then the entire Recent group.
// Keep a legible badge while making room for the default card's Recent rows.
export function upNextLayout(width, height, fileCount = 2, actionCount = 3, eventHeight = 36, recentLine = 18) {
    const inset = 12, gap = 6, pill = 44, action = 56;
    const inner = Math.max(0, width - 2 * inset);
    const core = 2 * inset + 32 + 8 + 8 + eventHeight + gap + pill + 8 + action;
    let files = Math.min(2, fileCount);
    const recentHeight = () => files ? recentLine + gap + files * (pill + gap) : 0;
    // Allow the badge to shrink to 120dp before dropping Recent rows. This
    // keeps both pills on 4x5, then drops the second and first in that order.
    const desiredBadge = Math.max(120, width * 0.37);
    while (files && core + 120 + recentHeight() > height)
        files--;
    const badgeSize = Math.max(0, Math.min(desiredBadge, height - core - recentHeight()));
    const box = (x, y, w, h) => ({x, y, width: w, height: h});
    const header = box(inset, inset, inner, 32);
    const actionsY = height - inset - action;
    // Keep 8dp clear of the fixed header/actions, sharing any extra height
    // equally above and below the middle block without stretching its gaps.
    let y = inset + 32 + 8 + Math.max(0, height - core - badgeSize - recentHeight()) / 2;
    const badge = box((width - badgeSize) / 2, y, badgeSize, badgeSize);
    y += badgeSize + 8;
    const event = box(inset, y, inner, eventHeight);
    y += eventHeight + gap;
    const task = box(inset, y, inner, pill);
    y += pill + gap;
    const recent = box(inset, y, inner, files ? recentLine : 0);
    if (files) y += recentLine + gap;
    const rows = Array.from({length: files}, () => {
        const row = box(inset, y, inner, pill);
        y += pill + gap;
        return row;
    });
    const actionsWidth = actionCount * action + Math.max(0, actionCount - 1) * 16;
    const actions = Array.from({length: actionCount}, (_, i) =>
        box((width - actionsWidth) / 2 + i * (action + 16), actionsY, action, action));
    return {header, badge, event, task, recent, rows, actions};
}

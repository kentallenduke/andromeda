// Local civil dates: adding a day must survive the 23/25-hour DST boundaries.
export const dayStart = date => new Date(date.getFullYear(), date.getMonth(), date.getDate());
export const addDays = (date, count) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + count);
export const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
export const eventsOnDay = (events, date) => events.filter(event => event.date < addDays(date, 1) && event.end > date)
    .sort((a, b) => Number(!!b.allDay) - Number(!!a.allDay) || a.date - b.date);

export function monthCells(date, weekStart = 0) {
    const month = new Date(date.getFullYear(), date.getMonth(), 1);
    const begin = addDays(month, -(month.getDay() - weekStart + 7) % 7);
    return Array.from({length: 42}, (_, i) => addDays(begin, i));
}

export function monthLayout(width, height) {
    const x = 12, y = 80, cellWidth = (width - 24) / 7, cellHeight = Math.max(0, (height - y - 12) / 6);
    return {x, y, cellWidth, cellHeight};
}

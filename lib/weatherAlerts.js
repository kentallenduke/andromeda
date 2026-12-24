const HINTS = new Map([
    ['Tornado Warning', 'take shelter now'],
    ['Extreme Wind Warning', 'take shelter now'],
    ['Flash Flood Warning', 'move to higher ground'],
    ['Tsunami Warning', 'move away from the coast'],
    ['Severe Thunderstorm Warning', 'go indoors'],
    ['Coastal Flood Warning', 'roads may flood'],
    ['Flood Warning', "don't drive through water"],
    ['Coastal Flood Advisory', 'minor flooding'],
    ['Dense Fog Advisory', 'drive slowly'],
    ['Red Flag Warning', 'fires can spread fast'],
    ['Winter Storm Warning', 'travel may be difficult'],
    ['Blizzard Warning', 'avoid travel'],
    ['Ice Storm Warning', 'avoid travel'],
    ['Snow Squall Warning', 'delay travel'],
    ['High Wind Warning', 'the power may go out'],
    ['Hurricane Warning', 'follow local orders'],
    ['Storm Surge Warning', 'follow local orders'],
    ['Extreme Heat Warning', 'stay cool, drink water'],
    ['Extreme Cold Warning', 'limit time outside'],
    ['Freeze Warning', 'protect plants'],
]);

const DANGER = new Set(['Tornado Warning', 'Flash Flood Warning', 'Extreme Wind Warning', 'Tsunami Warning']);

function levelOf(event, {severity, urgency}) {
    if (event.endsWith(' Warning'))
        return DANGER.has(event) || severity === 'Extreme' && urgency === 'Immediate' ? 'danger' : 'warning';
    return event.endsWith(' Watch') || event.endsWith(' Advisory') ? 'notice' : '';
}

function alertId(event, vtec) {
    if (Array.isArray(vtec)) {
        for (const value of vtec) {
            if (typeof value !== 'string')
                continue;
            const match = /(?:^|\.)([A-Z]{4}\.[A-Z]{2}\.[A-Z]\.\d{4})(?:\.|$)/u.exec(value);
            if (match)
                return match[1];
        }
    }
    return event;
}

function line(value) {
    return value.replace(/(\w)-\n(?=\w)/gu, '$1-').replace(/[\s\p{Cc}]+/gu, ' ').trim();
}

function paragraph(value, what = false) {
    if (typeof value !== 'string')
        return '';
    const text = value.replace(/\r\n?|[\u2028\u2029]/gu, '\n').trim();
    const bullet = what && /^\s*\*\s*WHAT\s*\.{3}\s*/imu.exec(text);
    let part;
    if (bullet) {
        part = text.slice(bullet.index + bullet[0].length).split(/\s+\*\s*/u, 1)[0];
    } else {
        const parts = text.split(/\n[ \t]*\n/u);
        // Tornado, thunderstorm and flash flood warnings open with a product code and the area;
        // what is happening starts with its time.
        part = what && parts.find(value => /^\s*(?:\*\s*)?At \d{1,4} [AP]M\b/u.test(value))?.replace(/^\s*\*\s*/u, '') ||
            parts.find(value => !/^\s*[A-Z]{3}[A-Z\d]{2,3}\s*$/u.test(value)) || '';
    }
    const clean = line(part).replace(/^\.+\s*/u, '');
    const letters = [...clean];
    if (letters.length <= 260)
        return clean;
    const prefix = letters.slice(0, 261).join('');
    const sentence = /^.*[.!?](?=\s)/u.exec(prefix);
    if (sentence)
        return sentence[0];
    const words = letters.slice(0, 259).join('');
    const space = letters[259] === ' ' ? words.length : words.lastIndexOf(' ');
    const clipped = space > 0 ? words.slice(0, space) : words;
    return `${clipped}…`;
}

// The first value that is a time.
function timestamp(...values) {
    return values.map(value => typeof value === 'string' ? Date.parse(value) : NaN).find(Number.isFinite) ?? NaN;
}

// A malformed envelope is a failed check. An empty graph is a successful all-clear.
export function parseWeatherAlerts(json, now) {
    const graph = json?.['@graph'];
    if (!Array.isArray(graph))
        return null;
    const alerts = new Map();
    for (const item of graph) {
        if (item?.status !== 'Actual' || !['Alert', 'Update'].includes(item.messageType) ||
            item.urgency === 'Past' || typeof item.event !== 'string')
            continue;
        const name = line(item.event);
        const level = levelOf(name, item);
        const end = timestamp(item.ends, item.expires);
        if (!level || !(end > now))
            continue;
        const event = [...name].slice(0, 60).join('');
        const start = timestamp(item.onset, item.effective);
        const alert = {id: alertId(event, item.parameters?.VTEC), event, level, end,
            start: Number.isFinite(start) ? start : +now, hint: HINTS.get(name) ?? '',
            what: paragraph(item.description, true), todo: paragraph(item.instruction)};
        const previous = alerts.get(name);
        if (previous) {
            alert.start = Math.min(alert.start, previous.start);
            alert.end = Math.max(alert.end, previous.end);
            if (previous.level === 'danger' || previous.level === level && previous.id < alert.id) {
                previous.start = alert.start;
                previous.end = alert.end;
                continue;
            }
        }
        alerts.set(name, alert);
    }
    return [...alerts.values()];
}

export function rememberAlerts(alerts, previous, now) {
    const byId = new Map(previous.map(alert => [alert.id, alert]));
    return alerts.map(alert => {
        const old = byId.get(alert.id);
        if (old && old.level === alert.level && old.end > now)
            return {...alert, seen: old.seen, begins: old.begins};
        return {...alert, seen: +now, begins: alert.start};
    });
}

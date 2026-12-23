import {boardingClock} from './boardingTime.js';
import {icalEventProperties} from './icalEvent.js';
import {meetingLinkFromProperties} from './meetingLink.js';

const ROOM = /^(?:room|floor|building|suite|conference|desk)\b/iu;
const STREET_NUMBER = /(?:^|\s)(?:\d+[a-z]?\s+\p{L}|\p{L}[\p{L}.'’-]*\s+\d+[a-z]?(?![\p{L}\d]))/iu;

function boardingNotes(notes) {
    let time = null;
    for (const [, value] of notes.matchAll(/\b(?:boarding|boards)(?:\s+at)?[ \t:]+(\d{1,2}:\d{2}(?:[ \t]*[ap]m)?)\b/giu)) {
        time = boardingClock(value);
        if (time)
            break;
    }
    const gate = /\bgate[ \t:]+([a-z]|[a-z]*\d[a-z\d-]{0,10})\b/iu.exec(notes)?.[1] ?? '';
    const seat = /\bseat[ \t:]+(\d[a-z\d-]{0,11})\b/iu.exec(notes)?.[1] ?? '';
    return time || gate || seat ? {time, gate, seat} : null;
}

export function eventDetails(ical) {
    const properties = [...icalEventProperties(ical)];
    const location = properties.find(([name]) => name === 'LOCATION')?.[1] ?? '';
    const firstLine = location.split('\n', 1)[0].trim();
    const url = /^<?(?:(?:[a-z][a-z\d+.-]*:\/\/|geo:|mailto:|tel:|www\.)[^\s<>]+)>?$/iu.test(firstLine);
    const place = url ? '' : [...firstLine].slice(0, 60).join('');
    const parts = place.split(',').map(part => part.trim());
    const address = parts.some((part, i) => part && !ROOM.test(part) && (i > 0 || STREET_NUMBER.test(part)));
    const notes = properties.filter(([name]) => name === 'DESCRIPTION').map(([, value]) => value).join('\n');
    return {place, address, link: meetingLinkFromProperties(properties), boarding: boardingNotes(notes)};
}

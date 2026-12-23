import {eventDetails} from '../lib/eventDetails.js';

let checks = 0;
function equal(actual, expected, description) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${description}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    checks++;
}

const event = (...fields) => ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', ...fields, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
const meet = 'https://meet.google.com/abc-defg-hij';
for (const [location, place, address, fullLocation] of [
    ['', '', false],
    ['214 Oak St', '214 Oak St', true],
    ['Hauptstr. 12', 'Hauptstr. 12', true],
    ['12B Érable', '12B Érable', true],
    ['City Hall\\, Springfield', 'City Hall, Springfield', true],
    ['Room 4B\\, Building 2', 'Room 4B, Building 2', false],
    ['Office\\, Conference room', 'Office, Conference room', false],
    ['Floor 7', 'Floor 7', false],
    ['Suite 5\\, 214 Oak St', 'Suite 5, 214 Oak St', true],
    ['  Room 4\\n214 Oak St  ', 'Room 4', true, 'Room 4, 214 Oak St'],
    ['Dentist\\n214 Oak St\\nSpringfield', 'Dentist', true, 'Dentist, 214 Oak St, Springfield'],
    ['Room 4B\\nBuilding 2', 'Room 4B', false, 'Room 4B, Building 2'],
    ['Office\\nUnit 4B', 'Office', false, 'Office, Unit 4B'],
    ['Office\\, Apartment 4', 'Office, Apartment 4', false],
    ['Unit 4B\\n350 5th Ave', 'Unit 4B', true, 'Unit 4B, 350 5th Ave'],
    ['41-12 28th Avenue', '41-12 28th Avenue', true],
    ['Weekly sync\\nRoom 4B', 'Weekly sync', false, 'Weekly sync, Room 4B'],
    ['Oak Lodge\\nMain hall', 'Oak Lodge', false, 'Oak Lodge, Main hall'],
    ['Oak Lodge\\nMain hall\\, Springfield', 'Oak Lodge', true, 'Oak Lodge, Main hall, Springfield'],
    ['https://example.com/map\\n214 Oak St', '', false, ''],
    ['Room 4\\; east wing', 'Room 4; east wing', false],
    ['Room 4\\\\east', 'Room 4\\east', false],
    [meet, '', false],
    ['<https://example.com/map>', '', false],
    ['http://example.com/room', '', false],
    ['geo:42.36,-71.06', '', false],
    ['www.example.com/room', '', false],
    ['Online via https://example.com/room', 'Online via https://example.com/room', false],
    ['🛰'.repeat(64), '🛰'.repeat(60), false],
]) {
    equal(eventDetails(event(`LOCATION:${location}`)), {
        place, location: fullLocation ?? (place ? location.replace(/\\([,;\\])/gu, '$1') : ''),
        address, link: location === meet ? meet : null, boarding: null,
    }, `location ${location}`);
}

equal(eventDetails(event(
    'LOCATION;LABEL="Please use: side entrance":214 Oak\r\n\t St\\, Springfield',
    `DESCRIPTION:Join ${meet}\\nBoarding 5:35 PM\\nGate B12\\nSeat 14C`,
    'BEGIN:VALARM', 'LOCATION:Alarm room', 'DESCRIPTION:Boards at 14:30', 'END:VALARM',
)), {
    place: '214 Oak St, Springfield', location: '214 Oak St, Springfield', address: true, link: meet,
    boarding: {time: '17:35', gate: 'B12', seat: '14C'},
}, 'shared parser unfolds and unescapes each event property and skips nested components');

for (const [notes, expected] of [
    ['Boards at 17:35, Gate B12, Seat 14C', {time: '17:35', gate: 'B12', seat: '14C'}],
    ['Boarding 12:05 AM; boarding 7:20 PM; Gate B12; Gate D10; Seat 14C; Seat 22D',
        {time: '00:05', gate: 'B12', seat: '14C'}],
    ['Boarding 12:05 PM', {time: '12:05', gate: '', seat: ''}],
    ['Boarding time unknown; gate closes at 9', null],
    ['Boarding 25:10; boards at 8:05', {time: '08:05', gate: '', seat: ''}],
    ['Boarding 13:15 PM', null],
    ['Gate A; Seat 2F', {time: null, gate: 'A', seat: '2F'}],
])
    equal(eventDetails(event(`DESCRIPTION:${notes}`)).boarding, expected, `notes ${notes}`);

const longLocation = `22 Oak Street, ${'🛰'.repeat(220)}`;
equal(eventDetails(event(`LOCATION:${longLocation}`)).location, [...longLocation].slice(0, 200).join(''),
    'Map gets the full address within the 200-character limit');
equal(eventDetails(''), {place: '', location: '', address: false, link: null, boarding: null}, 'empty calendar data');
print(`event-details-test: ${checks} checks passed`);

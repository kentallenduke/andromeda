import {flightInfo} from '../lib/flightEvent.js';

const departure = new Date(2026, 11, 11, 13);
const arrival = new Date(2026, 11, 11, 17);
let checks = 0;

function check(summary, expected, extra = {}) {
    const result = flightInfo({date: departure, end: arrival, summary, ...extra});
    if (JSON.stringify(result) !== JSON.stringify(expected))
        throw new Error(`${JSON.stringify(summary)}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(result)}`);
    checks++;
}

for (const [summary, city, number] of [
    ['Flight to Denver (UA 1234)', 'Denver', 'UA 1234'],
    ['Flight to Denver (UA1234)', 'Denver', 'UA 1234'],
    ['Flight to New York (B6 12)', 'New York', 'B6 12'],
    ['Flight to Mumbai (9W 5A)', 'Mumbai', '9W 5A'],
    ['flight to Denver (UA 1B)', 'Denver', 'UA 1B'],
    ['Flight to Washington (Dulles) (UA 1234)', 'Washington (Dulles)', 'UA 1234'],
    ['  Flight to Denver (UA 1234)  ', 'Denver', 'UA 1234'],
])
    check(summary, {city, number});

for (const summary of ['Flight to Denver (UA)', 'Flight to Denver (12 34)', 'Flight to Denver (UA 12345)',
    'Flight to Denver', 'Train to Denver (UA 1234)', 'Flight to Denver (UA 1234) delayed',
    'Flight to Denver (UA 12AB)', 'Flight to   (UA 1234)', 'Flight to Denver (KA 1234)',
    'Flight to Denver (ua 1234)', null, ''])
    check(summary, null);

const summary = 'Flight to Denver (UA 1234)';
check(summary, null, {allDay: true});
check(summary, null, {date: new Date(2026, 11, 11), end: new Date(2026, 11, 12)});
check(summary, null, {end: new Date(+departure + 86_400_001)});
check(summary, {city: 'Denver', number: 'UA 1234'}, {end: new Date(+departure + 86_400_000)});
print(`flight-event-test: ${checks} checks passed`);

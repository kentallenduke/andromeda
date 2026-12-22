// Run without a display or session bus: gjs -m tools/drawer-places-test.js
import GWeather from 'gi://GWeather';
import {findPlace} from '../lib/drawerPlaces.js';

let checks = 0;
function equal(actual, expected, label) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    checks++;
}

function ok(condition, label) {
    if (!condition)
        throw new Error(`${label}: expected truthy`);
    checks++;
}

// Short, invalid, and unknown inputs.
for (const input of ['', ' ', 'a', 'the a', '.', 'xyzzy', 'paris xyzzy', null, undefined])
    equal(findPlace(input), null, `null for ${JSON.stringify(input)}`);

// Zone abbreviations (location null, region '', name uppercase, sure true).
for (const [abbr, expectedZone] of [
    ['utc', 'UTC'],
    ['gmt', 'UTC'],
    ['et', 'America/New_York'],
    ['est', 'America/New_York'],
    ['edt', 'America/New_York'],
    ['ct', 'America/Chicago'],
    ['cst', 'America/Chicago'],
    ['cdt', 'America/Chicago'],
    ['mt', 'America/Denver'],
    ['mst', 'America/Denver'],
    ['mdt', 'America/Denver'],
    ['pt', 'America/Los_Angeles'],
    ['pst', 'America/Los_Angeles'],
    ['pdt', 'America/Los_Angeles'],
    ['bst', 'Europe/London'],
    ['cet', 'Europe/Paris'],
    ['cest', 'Europe/Paris'],
    ['ist', 'Asia/Kolkata'],
    ['jst', 'Asia/Tokyo'],
    ['P.S.T.', 'America/Los_Angeles'],
]) {
    const place = findPlace(abbr);
    equal(place, {
        name: abbr.replaceAll('.', '').toUpperCase(),
        region: '',
        zone: expectedZone,
        location: null,
        sure: true,
    }, `zone abbr ${abbr}`);
}

// Required real-list cities and disambiguation.
const tokyo = findPlace('tokyo');
equal(tokyo?.name, 'Tokyo', 'tokyo name');
equal(tokyo?.region, 'Japan', 'tokyo region');
equal(tokyo?.zone, 'Asia/Tokyo', 'tokyo zone');
equal(tokyo?.sure, true, 'tokyo sure');
ok(tokyo?.location instanceof GWeather.Location, 'tokyo location');

const paris = findPlace('paris');
equal(paris?.name, 'Paris', 'paris name');
equal(paris?.region, 'France', 'paris region');
equal(paris?.zone, 'Europe/Paris', 'paris zone');
equal(paris?.sure, true, 'paris sure');

const parisTexas = findPlace('paris texas');
equal(parisTexas?.name, 'Paris', 'paris texas name');
equal(parisTexas?.region, 'Texas, United States', 'paris texas region');
equal(parisTexas?.zone, 'America/Chicago', 'paris texas zone');
equal(parisTexas?.sure, true, 'paris texas sure');

const parisFrance = findPlace('paris france');
equal(parisFrance?.zone, 'Europe/Paris', 'paris france zone');
equal(parisFrance?.sure, true, 'paris france sure');

const parisUs = findPlace('paris us');
equal(parisUs?.region.endsWith('United States'), true, 'paris us region');
equal(parisUs?.sure, true, 'paris us sure');

const parisUsa = findPlace('paris usa');
equal(parisUsa?.region.endsWith('United States'), true, 'paris usa region');
equal(parisUsa?.sure, true, 'paris usa sure');

// London must resolve to Europe/London even though London, Kiribati comes first in GWeather.
const london = findPlace('london');
equal(london?.name, 'London', 'london name');
equal(london?.region, 'United Kingdom', 'london region');
equal(london?.zone, 'Europe/London', 'london zone');
equal(london?.sure, true, 'london sure');

const londonCanada = findPlace('london canada');
equal(londonCanada?.name, 'London', 'london canada name');
equal(londonCanada?.region, 'Ontario, Canada', 'london canada region');
equal(londonCanada?.zone, 'America/Toronto', 'london canada zone');
equal(londonCanada?.sure, true, 'london canada sure');

const londonUk = findPlace('london uk');
equal(londonUk?.zone, 'Europe/London', 'london uk zone');
equal(londonUk?.sure, true, 'london uk sure');

const newYork = findPlace('new york');
equal(newYork?.name, 'New York', 'new york name');
equal(newYork?.region, 'New York, United States', 'new york region');
equal(newYork?.zone, 'America/New_York', 'new york zone');
equal(newYork?.sure, true, 'new york sure');

const nyc = findPlace('nyc');
equal(nyc?.name, 'New York', 'nyc name');
equal(nyc?.zone, 'America/New_York', 'nyc zone');
equal(nyc?.sure, true, 'nyc sure');

const portland = findPlace('portland');
equal(portland?.name, 'Portland', 'portland name');
equal(portland?.region, 'Oregon, United States', 'portland region');
equal(portland?.zone, 'America/Los_Angeles', 'portland zone');
equal(portland?.sure, true, 'portland sure');

const portlandMaine = findPlace('portland maine');
equal(portlandMaine?.name, 'Portland', 'portland maine name');
equal(portlandMaine?.region, 'Maine, United States', 'portland maine region');
equal(portlandMaine?.zone, 'America/New_York', 'portland maine zone');
equal(portlandMaine?.sure, true, 'portland maine sure');

const sydney = findPlace('sydney');
equal(sydney?.name, 'Sydney', 'sydney name');
equal(sydney?.region, 'New South Wales, Australia', 'sydney region');
equal(sydney?.zone, 'Australia/Sydney', 'sydney zone');
equal(sydney?.sure, true, 'sydney sure');

const birmingham = findPlace('birmingham');
equal(birmingham?.name, 'Birmingham', 'birmingham name');
equal(birmingham?.region, 'United Kingdom', 'birmingham region');
equal(birmingham?.zone, 'Europe/London', 'birmingham zone');
equal(birmingham?.sure, true, 'birmingham sure');

const cambridge = findPlace('cambridge');
equal(cambridge?.region, 'United Kingdom', 'cambridge region');
equal(cambridge?.zone, 'Europe/London', 'cambridge zone');

const sanJose = findPlace('san jose');
equal(sanJose?.region, 'California, United States', 'san jose region');
equal(sanJose?.zone, 'America/Los_Angeles', 'san jose zone');

// Diacritic and punctuation folding.
const saoAscii = findPlace('sao paulo');
const saoAccent = findPlace('São Paulo');
equal(saoAscii?.zone, 'America/Sao_Paulo', 'sao paulo zone');
equal(saoAscii?.sure, true, 'sao paulo sure');
equal(saoAccent?.zone, 'America/Sao_Paulo', 'São Paulo zone');
equal(saoAccent?.name, saoAscii?.name, 'São Paulo matches sao paulo');

// Aliases.
for (const [alias, expectedZone] of [
    ['new york city', 'America/New_York'],
    ['la', 'America/Los_Angeles'],
    ['sf', 'America/Los_Angeles'],
    ['dc', 'America/New_York'],
    ['washington dc', 'America/New_York'],
    ['Washington, D.C.', 'America/New_York'],
    ['vegas', 'America/Los_Angeles'],
    ['philly', 'America/New_York'],
    ['rio', 'America/Sao_Paulo'],
    ['bombay', 'Asia/Kolkata'],
    ['saigon', 'Asia/Ho_Chi_Minh'],
    ['peking', 'Asia/Shanghai'],
]) {
    const place = findPlace(alias);
    equal(place?.zone, expectedZone, `alias ${alias} zone`);
    equal(place?.sure, true, `alias ${alias} sure`);
    ok(place?.location instanceof GWeather.Location, `alias ${alias} location`);
}

// Non-sure cities (words that should not trigger bare "<place> time" / "<place> weather").
for (const word of ['reading', 'nice', 'bath']) {
    const place = findPlace(word);
    if (place)
        equal(place.sure, false, `${word} is not sure`);
}

// Country-code tie-breaker when no zone match or hardcoded default applies.
const alexUs = findPlace('alexandria', 'US');
const alexEg = findPlace('alexandria', 'EG');
equal(alexUs?.region.endsWith('United States'), true, 'alexandria US');
equal(alexEg?.region, 'Egypt', 'alexandria EG');
equal(alexUs?.sure, true, 'alexandria US sure');
equal(alexEg?.sure, true, 'alexandria EG sure');

equal(findPlace('delhi', 'US').region, 'India', 'Delhi is the one in India');
equal(findPlace('manchester', 'US').region, 'United Kingdom', 'Manchester default');
for (const name of ['beijing', 'raleigh', 'new delhi'])
    equal(findPlace(name, 'US').sure, true, `${name} is sure`);
for (const name of ['nice', 'reading', 'mobile', 'cork'])
    equal(findPlace(name, 'US').sure, false, `${name} is an everyday word`);
equal(findPlace('cork ireland', 'US').sure, true, 'a qualified everyday word is sure');

// Single-timezone country resolution vs multi-timezone countries.
const japan = findPlace('japan');
equal(japan?.name, 'Tokyo', 'japan -> Tokyo');
equal(japan?.zone, 'Asia/Tokyo', 'japan zone');
equal(japan?.sure, true, 'japan sure');

const theUk = findPlace('the uk');
equal(theUk?.name, 'London', 'the uk -> London');
equal(theUk?.zone, 'Europe/London', 'the uk zone');

equal(findPlace('united states'), null, 'united states multi-zone null');
equal(findPlace('canada'), null, 'canada multi-zone null');
equal(findPlace('australia'), null, 'australia multi-zone null');

equal(findPlace('india').name, 'Kolkata', 'a country names its zone city');

print(`Drawer places: ${checks} checks passed`);

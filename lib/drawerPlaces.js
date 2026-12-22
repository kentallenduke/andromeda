import GWeather from 'gi://GWeather';

const ZONE_ABBREVIATIONS = Object.freeze({
    utc: 'UTC',
    gmt: 'UTC',
    et: 'America/New_York',
    est: 'America/New_York',
    edt: 'America/New_York',
    ct: 'America/Chicago',
    cst: 'America/Chicago',
    cdt: 'America/Chicago',
    mt: 'America/Denver',
    mst: 'America/Denver',
    mdt: 'America/Denver',
    pt: 'America/Los_Angeles',
    pst: 'America/Los_Angeles',
    pdt: 'America/Los_Angeles',
    bst: 'Europe/London',
    cet: 'Europe/Paris',
    cest: 'Europe/Paris',
    ist: 'Asia/Kolkata',
    jst: 'Asia/Tokyo',
});

const ALIASES = Object.freeze({
    nyc: {city: 'new york'},
    'new york city': {city: 'new york'},
    la: {city: 'los angeles'},
    sf: {city: 'san francisco'},
    dc: {city: 'washington', zone: 'America/New_York'},
    'washington dc': {city: 'washington', zone: 'America/New_York'},
    vegas: {city: 'las vegas'},
    philly: {city: 'philadelphia'},
    rio: {city: 'rio de janeiro'},
    bombay: {city: 'mumbai'},
    saigon: {city: 'ho chi minh city'},
    peking: {city: 'beijing'},
    delhi: {city: 'new delhi'},
});

const STATE_REGION_COUNTRIES = new Set(['US', 'CA', 'AU']);

const DEFAULT_CITIES = Object.freeze({
    portland: entry => entry.stateKey === 'oregon',
    birmingham: entry => entry.countryCode === 'GB',
    cambridge: entry => entry.countryCode === 'GB',
    manchester: entry => entry.countryCode === 'GB',
    'san jose': entry => entry.stateKey === 'california',
});

// Cities that are also everyday words: "nice weather" and "reading time" aren't about a place.
const EVERYDAY_WORDS = new Set([
    'alliance', 'alpine', 'aspen', 'aurora', 'baker', 'bamboo', 'bar', 'bath', 'best', 'bishop', 'boulder', 'butler',
    'cascade', 'chamberlain', 'clarion', 'cocoa', 'concord', 'cook', 'cork', 'corona', 'coronation', 'defiance',
    'delta', 'dole', 'eagle', 'evergreen', 'faith', 'flint', 'flora', 'garland', 'garrison', 'golden', 'grove',
    'hickory', 'homer', 'homestead', 'hook', 'hope', 'hull', 'imperial', 'independence', 'jasper', 'junction',
    'leader', 'liberal', 'male', 'manta', 'marathon', 'marshall', 'mascara', 'mason', 'mercury', 'meridian',
    'metropolis', 'mobile', 'moron', 'nan', 'nice', 'oral', 'orange', 'page', 'papa', 'paragon', 'parent', 'perm',
    'placer', 'platinum', 'price', 'reading', 'resolute', 'rifle', 'riverside', 'rota', 'saga', 'sale', 'salmon',
    'salon', 'sandwich', 'siren', 'snag', 'split', 'stampede', 'sterling', 'superior', 'temple', 'terrace',
    'tomahawk', 'trim', 'valentine', 'valley', 'van', 'vernal', 'warren', 'waterloo', 'westerly', 'wheeling', 'wick',
    'willow', 'winder', 'wink', 'wise',
]);

let cachedIndex = null;

function fold(text) {
    return text
        .normalize('NFKD')
        .replace(/\p{Mn}/gu, '')
        .toLowerCase()
        .replaceAll('.', '')
        .replace(/[-,]/g, ' ')
        .trim()
        .replace(/\s+/g, ' ');
}

function stripLeadingThe(text) {
    return text.startsWith('the ') ? text.slice(4) : text;
}

function buildIndex() {
    const byName = new Map();
    const byCountry = new Map();

    const addCity = (node, countryLoc, adm1Loc, countryCities) => {
        const zone = node.get_timezone_str() || null;
        if (!zone)
            return;
        const name = node.get_city_name() || node.get_name();
        if (!name)
            return;
        // Questions are in English, whatever language the names show in.
        const nameKey = stripLeadingThe(fold(node.get_english_name() || name));
        if (!nameKey)
            return;

        const countryName = countryLoc ? countryLoc.get_name() : '';
        const countryCode = ((countryLoc ? countryLoc.get_country() : node.get_country()) || '').toUpperCase();
        const stateName = adm1Loc ? adm1Loc.get_name() : '';
        const region = STATE_REGION_COUNTRIES.has(countryCode) && stateName && countryName
            ? `${stateName}, ${countryName}`
            : countryName;

        const zoneCity = stripLeadingThe(fold(zone.split('/').at(-1).replaceAll('_', ' ')));
        const entry = {
            name,
            region,
            zone,
            location: node,
            nameKey,
            stateKey: adm1Loc ? fold(adm1Loc.get_english_name() || stateName) : '',
            countryKey: countryLoc ? stripLeadingThe(fold(countryLoc.get_english_name() || countryName)) : '',
            countryCode,
            zoneMatch: zoneCity === nameKey,
            isPacific: zone.startsWith('Pacific/'),
        };

        let list = byName.get(nameKey);
        if (!list) {
            list = [];
            byName.set(nameKey, list);
        }
        list.push(entry);
        if (countryCities)
            countryCities.push(entry);
    };

    const visit = (node, countryLoc, adm1Loc, countryCities) => {
        const level = node.get_level();
        if (level === GWeather.LocationLevel.CITY) {
            addCity(node, countryLoc, adm1Loc, countryCities);
            return;
        }
        if (level === GWeather.LocationLevel.COUNTRY) {
            const cities = [];
            for (let child = node.next_child(null); child; child = node.next_child(child))
                visit(child, node, null, cities);
            if (!cities.length)
                return;
            const zones = new Set(cities.map(c => c.zone));
            if (zones.size !== 1)
                return;
            const zoneMatches = cities.filter(c => c.zoneMatch);
            if (zoneMatches.length === 1) {
                const countryKey = stripLeadingThe(fold(node.get_english_name() || node.get_name()));
                if (countryKey)
                    byCountry.set(countryKey, zoneMatches[0]);
                if ((node.get_country() || '').toUpperCase() === 'GB')
                    byCountry.set('uk', zoneMatches[0]);
            }
            return;
        }
        const nextAdm1 = level === GWeather.LocationLevel.ADM1 ? node : adm1Loc;
        for (let child = node.next_child(null); child; child = node.next_child(child))
            visit(child, countryLoc, nextAdm1, countryCities);
    };

    visit(GWeather.Location.get_world(), null, null, null);
    return {byName, byCountry};
}

function getIndex() {
    if (!cachedIndex)
        cachedIndex = buildIndex();
    return cachedIndex;
}

function toResult(entry, sure) {
    return {
        name: entry.name,
        region: entry.region,
        zone: entry.zone,
        location: entry.location,
        sure,
    };
}

function pickCandidate(candidates, nameKey, cc) {
    const zoneMatches = candidates.filter(c => c.zoneMatch);
    if (zoneMatches.length) {
        const nonPacific = zoneMatches.filter(c => !c.isPacific);
        const pool = nonPacific.length ? nonPacific : zoneMatches;
        const picked = (cc ? pool.find(c => c.countryCode === cc) : null) || pool[0];
        return picked;
    }
    if (Object.hasOwn(DEFAULT_CITIES, nameKey)) {
        const picked = candidates.find(DEFAULT_CITIES[nameKey]);
        if (picked)
            return picked;
    }
    if (cc) {
        const picked = candidates.find(c => c.countryCode === cc);
        if (picked)
            return picked;
    }
    return candidates[0];
}

function matchesQualifier(entry, qualifier) {
    if (qualifier === entry.countryKey)
        return true;
    if (entry.stateKey && qualifier === entry.stateKey)
        return true;
    if ((qualifier === 'usa' || qualifier === 'us') && entry.countryCode === 'US')
        return true;
    if (qualifier === 'uk' && entry.countryCode === 'GB')
        return true;
    if (entry.stateKey) {
        if (qualifier === `${entry.stateKey} ${entry.countryKey}`)
            return true;
        if (entry.countryCode === 'US' && (qualifier === `${entry.stateKey} usa` || qualifier === `${entry.stateKey} us`))
            return true;
    }
    return false;
}

export function findPlace(text, countryCode = null) {
    if (typeof text !== 'string')
        return null;
    const query = stripLeadingThe(fold(text));
    if (query.length < 2)
        return null;

    if (Object.hasOwn(ZONE_ABBREVIATIONS, query)) {
        return {
            name: query.toUpperCase(),
            region: '',
            zone: ZONE_ABBREVIATIONS[query],
            location: null,
            sure: true,
        };
    }

    const cc = typeof countryCode === 'string' && countryCode.trim() ? countryCode.trim().toUpperCase() : null;
    const {byName, byCountry} = getIndex();

    if (Object.hasOwn(ALIASES, query)) {
        const alias = ALIASES[query];
        let candidates = byName.get(alias.city);
        if (!candidates)
            return null;
        if (alias.zone)
            candidates = candidates.filter(c => c.zone === alias.zone);
        if (!candidates.length)
            return null;
        const entry = pickCandidate(candidates, alias.city, cc);
        return toResult(entry, true);
    }

    const direct = byName.get(query);
    if (direct) {
        const entry = pickCandidate(direct, query, cc);
        return toResult(entry, entry.zoneMatch || !EVERYDAY_WORDS.has(query));
    }

    const words = query.split(' ');
    if (words.length >= 2) {
        for (let i = words.length - 1; i >= 1; i--) {
            const cityPart = words.slice(0, i).join(' ');
            const qualPart = words.slice(i).join(' ');
            const candidates = byName.get(cityPart);
            if (!candidates)
                continue;
            const matched = candidates.filter(c => matchesQualifier(c, qualPart));
            if (matched.length) {
                const entry = pickCandidate(matched, cityPart, cc);
                return toResult(entry, true);
            }
        }
    }

    const countryMatch = byCountry.get(query);
    if (countryMatch)
        return toResult(countryMatch, true);

    return null;
}

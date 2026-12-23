import {accelerators, MUTTER} from '../lib/shortcutCatalog.js';
import {GLINT_SHAKE_STEP, isTipVisible, TIPS} from '../lib/tipsCatalog.js';
import {RELEASES} from '../lib/whatsNew.js';

export const STARTER_TIPS = TIPS.slice(0, 4);
export const FEATURE_KEYS = new Set(TIPS.flatMap(tip => tip.featureKey ?? []));
export const NEWEST_RELEASE = RELEASES[0];

export function matchesSearch(query, ...fields) {
    const needle = query.trim().toLowerCase();
    return fields.some(field => field.toLowerCase().includes(needle));
}

export function visibleTips(settings, query = '') {
    return TIPS.filter(tip => isTipVisible(tip, settings) && matchesSearch(query, tip.title, tip.summary, tip.body));
}

export function releaseShortName(version) {
    return version.replace(/^\d+(?:\.\d+)*\s+/, '');
}

export function releaseHistoryText(releases, isUpdate, newestVersion = NEWEST_RELEASE.version) {
    const nightly = newestVersion.startsWith('nightly-');
    return {
        title: isUpdate ? 'Also in this update' : nightly ? 'Earlier versions' : 'Earlier updates',
        rows: releases.map(({version, date, items}) => ({
            title: nightly ? version : date || version,
            subtitle: nightly ? date : '',
            items,
        })),
    };
}

// Nightly names carry the date as MMDDYYYY, so compare them year first. A second one that day ends in -1.
function compareVersions(a, b) {
    const [left, right] = [a, b].map(version => version.replace(/^nightly-(\d{4})(\d{4})(?=-\d+$|$)/, 'nightly-$2$1'));
    return left.localeCompare(right, 'en', {numeric: true});
}

export function shouldMarkReleaseSeen(seenVersion) {
    return compareVersions(seenVersion, NEWEST_RELEASE.version) < 0;
}

function hasStringFields(value, required, optional) {
    return value && typeof value === 'object' && !Array.isArray(value) && typeof value[required] === 'string' &&
        optional.every(key => !Object.hasOwn(value, key) || typeof value[key] === 'string');
}

export function updateReleases(json, installedVersion = NEWEST_RELEASE.version, installedReleases = RELEASES) {
    if (json?.schema !== 1 || typeof json.target !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(json.target) ||
        !Array.isArray(json.releases))
        return null;

    const installedItems = installedReleases.filter(({version}) => version === installedVersion).flatMap(({items}) => items);
    const releases = [];
    for (const release of json.releases.slice(0, 20)) {
        if (!hasStringFields(release, 'version', ['date']) || !Array.isArray(release.items) || !release.items.length)
            return null;
        const items = release.items.slice(0, 30);
        if (!items.every(item => hasStringFields(item, 'title', ['subtitle', 'icon', 'tip'])))
            return null;
        const sameVersion = release.version === installedVersion;
        if (!sameVersion && compareVersions(release.version, installedVersion) <= 0)
            continue;
        const newItems = sameVersion ? items.filter(({title, subtitle}) =>
            !installedItems.some(item => item.title === title && item.subtitle === subtitle)) : items;
        if (newItems.length)
            releases.push({...release, items: newItems});
    }
    return releases.length ? releases.sort((a, b) => compareVersions(b.version, a.version)) : null;
}

export function isNewTip(tip, seenVersion) {
    return tip.newIn === NEWEST_RELEASE.version && shouldMarkReleaseSeen(seenVersion);
}

export function pagerNeighbors(tips, id) {
    const index = tips.findIndex(tip => tip.id === id);
    if (index < 0 || tips.length < 2)
        return {};
    return {previous: tips.at(index - 1), next: tips[(index + 1) % tips.length]};
}

export function tipDetail(tip, settings) {
    const experimental = tip.id === 'dictation' && !settings.get_boolean('rambler-enabled');
    const travelOff = tip.id === 'time-to-leave' && !settings.get_boolean('glance-travel');
    const shake = tip.id === 'glint' && settings.get_boolean('cursor-shake-enabled');
    return {
        experimental,
        off: experimental || travelOff,
        body: experimental ? `${tip.body} It's in Beta and off until you turn it on in Settings.`
            : travelOff ? `${tip.body} It's off until you turn it on, because it sends the address and your rounded location to online services.` : tip.body,
        settingsLabel: experimental || travelOff ? 'Turn on in Settings' : tip.settingsLabel ?? `${tip.title} settings`,
        steps: shake ? [{...tip.steps[0], text: GLINT_SHAKE_STEP}, ...tip.steps.slice(1)] : tip.steps,
    };
}

export function shortcutSubtitle(row, settings) {
    return !row.subtitleKey || settings.get_boolean(row.subtitleKey) ? row.subtitle : '';
}

export function formatAccelerator(row, readValue) {
    const values = accelerators(readValue(row.key));
    if (row.rangeKeys) {
        const last = accelerators(readValue(row.rangeKeys.at(-1)))[0];
        return values.length && last ? `${values[0]}...${last}` : '';
    }
    if (row.schema === MUTTER && row.key === 'overlay-key' && values.some(value => /^Super(?:_[LR])?$/.test(value)))
        return '<Super>';
    return values.join(' ');
}

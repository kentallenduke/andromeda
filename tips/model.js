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

export function shouldMarkReleaseSeen(seenVersion) {
    return seenVersion.localeCompare(NEWEST_RELEASE.version, 'en', {numeric: true}) < 0;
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
    const shake = tip.id === 'glint' && settings.get_boolean('cursor-shake-enabled');
    return {
        experimental,
        body: experimental ? `${tip.body} It's Experimental and off until you turn it on in Settings.` : tip.body,
        settingsLabel: experimental ? 'Turn on in Settings' : `${tip.title} settings`,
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

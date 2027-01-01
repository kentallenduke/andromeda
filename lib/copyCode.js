const SITE_LINE = /^(?:[a-z][a-z0-9+.-]*:\/\/\S+|(?:(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(?:\p{L}{2,}|xn--[a-z0-9-]+)|localhost|(?:[0-9]{1,3}\.){3}[0-9]{1,3}|\[[0-9a-f:]+\])(?::[0-9]+)?(?:[/?#]\S*)?)$/iu;
const ENTITIES = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'"};
const TEXT_LIMIT = 4096;
const CODE_WORD = /(?<![\p{L}\p{N}\p{M}_])(?:(?<promo>(?:promo|discount|coupon|gift\s+card|referral)\s+code(?:s|d)?)|code(?:s|d)?|passcode|verification|verify|otp|one[- ]time|2fa|two-factor|two-step|2-step|pin|security\s+code|login|log\s+in|sign[- ]in|authentication|authenticate|confirmation|confirm)(?![\p{L}\p{N}\p{M}_])/giu;
const CANDIDATE = /(?<![^\s\p{P}]|-)(?:(?:FB|WA|G)-(?<prefixed>[0-9]+)|(?<grouped>[0-9]{3,4}(?:[ -][0-9]{3,4}){1,2})|(?<digits>[0-9]{4,8})|(?<mixed>[A-Z0-9]{6,10})|(?<lowercase>(?=[A-Z0-9]{0,9}[a-z])[A-Za-z0-9]{6,10}))(?![^\s\p{P}]|-)/gu;
const QUOTE_PAIRS = {'"': '"', "'": "'", '“': '”', '‘': '’'};
const COPY_LABEL = /^copy(?:\s+(?:the\s+)?(?:one[- ]time password|passcode|pin|(?:(?:verification|security|login|sign[- ]in|authentication|confirmation|one[- ]time|otp)\s+)?code|otp))?(?:\s+(.+))?$/i;
const MASKED_ACCOUNT = /^X{2,}\d+$/i;
const MONTH_OR_DAY = /^(?:January|February|March|April|May|June|July|August|September|October|November|December|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)$/i;
const REFERENCE = /^(?:order|tracking|invoice|ref|reference|ticket|case|flight|seat|room|account|ext|extension|zip)$/i;
// US companies text from a number this long. It's the sender, never the code.
const SHORT_CODE = /^\s*[0-9]{5,6}\s*$/;
const BEFORE_MONEY = /(?:[$€£¥₹]|\b(?:USD|EUR|INR|GBP|Rs\.?))\s*$/i;
const AFTER_QUANTITY = /^\s*(?:[$€£¥₹%]|(?:USD|EUR|INR|GBP|Rs|GB|MB|KB|TB|km|mi|kg|lb|min|hrs|hours|days|am|pm)\b)/i;
const STREET = /^[ \t]+(?:[\p{L}]+[ \t]*)?(?:St|Ave|Rd|Blvd|Dr|Ln|Way)\b/iu;

export function notificationText(title, body) {
    return `${title ?? ''}\n${body ?? ''}`
        .replace(/<\/?[a-z][a-z0-9:-]*(?:\s(?:[^'"<>]|"[^"]*"|'[^']*')*)?\/?>/giu, '')
        .replace(/&(#(?:x[\da-f]+|\d+)|amp|lt|gt|quot|apos);/giu, (entity, name) => {
            name = name.toLowerCase();
            if (name[0] !== '#')
                return ENTITIES[name];
            const value = name[1] === 'x' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
            return value > 0 && value <= 0x10FFFF && !(value >= 0xD800 && value <= 0xDFFF)
                ? String.fromCodePoint(value) : entity;
        })
        .split(/\r\n?|\n/u)
        .filter(line => !SITE_LINE.test(line.trim()))
        .join('\n');
}

function range(match) {
    return {text: match[0], start: match.index, end: match.index + match[0].length};
}

function wordsBetween(words, a, b) {
    const left = a.end <= b.start ? a : b;
    const right = left === a ? b : a;
    return words.filter(word => word.start >= left.end && word.end <= right.start).length;
}

function afterIntroducer(text, start, keyword) {
    if (!keyword)
        return false;
    const gap = text.slice(keyword.end, start);
    return /^(?:code|security\s+code|passcode|pin)$/i.test(keyword.text) && /^\s+is\s*:?\s*$/i.test(gap) ||
        /^(?:code|security\s+code|pin)$/i.test(keyword.text) && /^\s*:\s*$/.test(gap);
}

// Every value that looks like a code. More than one means that no single one can be offered.
function codeValues(title, body) {
    const cleaned = notificationText(title, body);
    const truncated = cleaned.length > TEXT_LIMIT;
    let text = cleaned.slice(0, TEXT_LIMIT).normalize('NFKC').replace(/[\p{Cf}\u034F]/gu, '');
    // Android SMS Retriever messages carry an app signature after the text.
    if (text.includes('<#>') || text.includes('[#]')) {
        text = text.replace(/<#>|\[#\]/g, ' ');
        if (!truncated)
            text = text.replace(/\s[A-Za-z0-9+/]{11}\s*$/, '');
    }
    const keywords = [];
    const promos = [];
    for (const match of text.matchAll(CODE_WORD))
        (match.groups.promo ? promos : keywords).push(range(match));
    if (!keywords.length)
        return [];
    const words = [...text.matchAll(/[\p{L}\p{N}\p{M}_]+/gu)].map(range);
    const longNumbers = [...text.matchAll(/(?<![\p{L}\p{N}])(?:[0-9]+|\([0-9]+\))(?:(?:[ \t-]+|(?<=\)))[0-9]+|[ \t-]*\([0-9]+\))+(?![\p{L}\p{N}])/gu)]
        .map(range).filter(number => number.text.replace(/\D/g, '').length > 10);
    const candidates = [];
    for (const match of text.matchAll(CANDIDATE)) {
        const candidate = range(match);
        const {start, end} = candidate;
        if (truncated && end === text.length)
            continue;
        const {prefixed, grouped, digits, mixed, lowercase} = match.groups;
        const value = prefixed ?? grouped?.replace(/[ -]/g, '') ?? digits ?? mixed ?? lowercase;
        if (MASKED_ACCOUNT.test(value) || grouped && value.length > 10 || mixed && !/[A-Z]/.test(mixed) ||
            (mixed || lowercase) && !/[0-9].*[0-9]/.test(value))
            continue;

        const before = text.slice(0, start);
        const after = text.slice(end);
        if (/(?:[0-9][/:.,]|\+\s*)$/.test(before) || /^[/:.,][0-9]/.test(after) ||
            longNumbers.some(number => start < number.end && number.start < end) ||
            BEFORE_MONEY.test(before) || AFTER_QUANTITY.test(after) || STREET.test(after))
            continue;

        const previous = words.filter(word => word.end <= start).slice(-4);
        const next = words.filter(word => word.start >= end).slice(0, 2);
        const previousKeyword = keywords.findLast(keyword => keyword.end <= start);
        const closeQuote = QUOTE_PAIRS[text[start - 1]];
        const quoted = closeQuote && text[end] === closeQuote;
        const contextStart = quoted ? start - 1 : start;
        const contextEnd = quoted ? end + 1 : end;
        const beforeIsYourOrThe = /^\s+is\s+(?:your|the)\b/i.test(text.slice(contextEnd));
        const preferred = afterIntroducer(text, contextStart, previousKeyword) || beforeIsYourOrThe;
        if (lowercase && !preferred)
            continue;
        const nextKeyword = keywords.find(keyword => keyword.start >= end);
        if (promos.some(promo => promo.end <= contextStart && /^(?:[\s:]|\bis\b)*$/i.test(text.slice(promo.end, contextStart))) ||
            beforeIsYourOrThe && promos.some(promo => promo.start >= contextEnd && (!nextKeyword || promo.start < nextKeyword.start)))
            continue;
        const distance = Math.min(previousKeyword ? wordsBetween(words, candidate, previousKeyword) : Infinity,
            nextKeyword ? wordsBetween(words, candidate, nextKeyword) : Infinity);
        // Apple Account is the product name in Apple's "Account code" wording.
        const reference = word => REFERENCE.test(word.text) &&
            !(word.text.toLowerCase() === 'account' && /\bApple[ \t]+$/i.test(before.slice(0, word.start)) &&
                /^[ \t]+code\b/i.test(before.slice(word.end)));
        if ([...previous.slice(-2), ...next].some(word => MONTH_OR_DAY.test(word.text)) ||
            (/^(?:19|20)[0-9]{2}$/.test(value) && distance > 5) ||
            previous.slice(-3).some(reference) ||
            /\b(?:ending|ends)\s+in\b[^0-9]*$/i.test(before.slice(previous[0]?.start ?? 0)))
            continue;

        // Count # as a reference marker. A directly attached duplicate (as
        // used by Apple) is harmless when the same value stands on its own.
        const marked = before.slice(previous.at(-3)?.end ?? 0).includes('#');
        candidates.push({...candidate, value, distance, marked, tagged: before.endsWith('#'), preferred});
    }

    const unmarked = new Set(candidates.filter(candidate => !candidate.marked).map(candidate => candidate.value));
    const eligible = candidates.filter(candidate => !candidate.marked || candidate.tagged && unmarked.has(candidate.value));
    const explicit = new Set(eligible.filter(candidate => candidate.preferred).map(candidate => candidate.value));
    if (explicit.size)
        return [...explicit];

    // Values presented as a list share its code words, even when the
    // introducer is closest to the first item ("codes 123456 and 234567").
    const scores = new Map();
    for (let first = 0; first < eligible.length;) {
        let last = first;
        let distance = eligible[first].distance;
        while (last + 1 < eligible.length &&
            /^(?:\s*,\s*(?:(?:and|or)\s+)?|\s+(?:and|or)\s+)$/i.test(text.slice(eligible[last].end, eligible[last + 1].start))) {
            last++;
            distance = Math.min(distance, eligible[last].distance);
        }
        for (; first <= last; first++) {
            const {value} = eligible[first];
            scores.set(value, Math.min(distance, scores.get(value) ?? Infinity));
        }
    }
    const best = Math.min(...scores.values());
    return [...scores].filter(([, distance]) => distance === best).map(([value]) => value);
}

export function findCode(title, body) {
    const values = codeValues(SHORT_CODE.test(title ?? '') ? '' : title, body);
    return values.length === 1 ? values[0] : null;
}

// Also true when there are several, or when the title could be a sender's number, so that text with codes can be left out of a history.
export function hasCode(title, body) {
    return codeValues(title, body).length > 0;
}

// What a phone's own Copy button should copy here: the code in its label, or the one in the text.
export function phoneCopyCode(label, code) {
    const copy = COPY_LABEL.exec(label.trim());
    if (!copy)
        return null;
    let value = copy[1];
    if (!value)
        return code;
    if (QUOTE_PAIRS[value[0]] === value.at(-1))
        value = value.slice(1, -1).trim();
    value = value.replace(/^(?:FB|WA|G)-(?=[0-9])/, '');
    if (/^\d{3,4}(?:[ -]\d{3,4}){1,2}$/.test(value)) {
        value = value.replace(/[ -]/g, '');
        // A longer one is a phone number, unless the text has it as its code.
        return value.length <= 8 || value === code ? value : null;
    }
    if (/^\d{4,8}$/.test(value))
        return value;
    if (/^[A-Z0-9]{6,10}$/.test(value) && /[A-Z]/.test(value) && /\d.*\d/.test(value) && !MASKED_ACCOUNT.test(value))
        return value;
    return null;
}

// A code that shows up again within ten minutes, as in a reminder or from a second app, isn't copied by itself twice.
export class RecentCodes {
    constructor(seconds = 600) {
        this._seconds = seconds;
        this._times = new Map();
    }

    // False when the code was added recently.
    add(code, now) {
        for (const [old, time] of this._times) {
            if (now - time >= this._seconds)
                this._times.delete(old);
        }
        if (this._times.has(code))
            return false;
        this._times.set(code, now);
        return true;
    }
}

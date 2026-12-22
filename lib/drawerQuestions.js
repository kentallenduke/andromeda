const WEATHER_REJECT_TIME_RE = /\b(?:tomorrow|yesterday|this week|next week|this weekend|next weekend|weekend|weekly|monthly|this month|next month|\d+\s*-?\s*days?|next few days|tonight|later|(?:this|next|on|in the) (?:morning|afternoon|evening|night)|(?:(?:on|this|next) )?(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/i;
const WEATHER_TRAILING_NOW_RE = /\s+(?:right now|today|now)$/i;
const WEATHER_REJECT_PLACE_RE = /^(?:app|apps|widget|widgets|settings|in|for|at|to|is|like)$/i;
const WEATHER_BARE_STOP_RE = /^(?:the|a|an|my|your|this|that)$/i;

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F-\u009F]/;
const WIKI_PREFIX_RE = /^(?:wiki|wikipedia)\s+(.+)$/i;
const WIKI_SUFFIX_RE = /^(.+?)\s+(?:wiki|wikipedia)$/i;
const WHO_RE = /^(?:who is|who['’]s|whos|who was|who are|who were)\s+(.+)$/i;
const WHAT_RE = /^(?:what is|what['’]s|whats|what are|what was|what were|tell me about)\s+(.+)$/i;
const LEADING_ARTICLE_RE = /^(?:a|an|the)\s+/i;
const PERSONAL_START_RE = /^(?:my|your|this|that|it|he|she|they|we|i|you|there)(?![\p{L}\p{M}\p{Nd}])/iu;
const BARE_REQUEST_RE = /^(?:how|why|when|where|which|what|who|whose|can|could|should|would|will|do|does|did|is|are|was|were|define|translate|search|find|open)(?![\p{L}\p{M}\p{Nd}])/iu;
const CLOCK_START_RE = /^\d{1,2} ?[ap]\.?m(?![\p{L}\p{M}\p{Nd}])/iu;
const DICTIONARY_CUE_RE = /^(?:definition of|meaning of|dictionary) | (?:meaning|definition|define)$/i;

const INVALID_TITLE_RE = /[|#<>[\]{}]/;
const MINOR_WORDS = new Set([
    'a', 'an', 'and', 'at', 'by', 'da', 'de', 'del', 'der', 'di',
    'for', 'in', 'la', 'le', 'of', 'on', 'or', 'the', 'to', 'van', 'von',
]);

const ABBREVIATIONS = new Set([
    'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'mt', 'rev',
    'gen', 'col', 'lt', 'capt', 'sgt', 'gov', 'sen', 'rep', 'pres',
    'no', 'vol', 'vs', 'etc', 'eg', 'ie', 'ca', 'fl',
]);

const HTTPS_URL_RE = /^https:\/\/([a-z0-9.-]+)(?::\d+)?(?:[/?#]|$)/i;
const MAX_SUMMARY_LENGTH = 300;

function collapseSpaces(text) {
    return text.trim().replace(/\s+/g, ' ');
}

export function weatherQuestion(query) {
    if (typeof query !== 'string')
        return null;
    const stripped = collapseSpaces(query).replace(/[.?!]+$/, '').trim();
    if (!stripped || WEATHER_REJECT_TIME_RE.test(stripped))
        return null;

    const cleaned = stripped.replace(WEATHER_TRAILING_NOW_RE, '').trim();
    if (!cleaned)
        return null;

    if (/^(?:weather|forecast|weather forecast)$/i.test(cleaned))
        return {place: '', bare: false};

    const questionOwn = /^(?:what['’]?s|what is|how['’]?s|how is)\s+the\s+weather(?:\s+like)?$/i;
    if (questionOwn.test(cleaned))
        return {place: '', bare: false};

    const questionPlace = /^(?:what['’]?s|what is|how['’]?s|how is)\s+the\s+weather(?:\s+like)?\s+(?:in|for|at)\s+(.+)$/i.exec(cleaned);
    if (questionPlace) {
        const place = questionPlace[1].trim();
        return place ? {place, bare: false} : null;
    }

    const prepPlace = /^(?:weather forecast|weather|forecast|temperature)\s+(?:in|for|at)\s+(.+)$/i.exec(cleaned);
    if (prepPlace) {
        const place = prepPlace[1].trim();
        return place ? {place, bare: false} : null;
    }

    const weatherPlace = /^weather\s+(.+)$/i.exec(cleaned);
    if (weatherPlace) {
        const place = weatherPlace[1].trim();
        if (!place || WEATHER_REJECT_PLACE_RE.test(place))
            return null;
        return {place, bare: false};
    }

    const bareMatch = /^(.+?)\s+(?:weather forecast|weather|forecast)$/i.exec(cleaned);
    if (bareMatch) {
        const place = bareMatch[1].trim();
        if (!place || WEATHER_BARE_STOP_RE.test(place))
            return null;
        return {place, bare: true};
    }

    return null;
}

export function wikipediaQuestion(query) {
    if (typeof query !== 'string' || CONTROL_CHAR_RE.test(query))
        return null;
    const cleaned = collapseSpaces(query)
        .replace(/[?!]+$/, '')
        .replace(/(?<![A-Za-z]\.[A-Za-z])\.+$/, '')
        .trim();
    if (!cleaned)
        return null;

    let cue = null;
    let topic = null;

    let match = WIKI_PREFIX_RE.exec(cleaned);
    if (match) {
        cue = 'wiki';
        topic = match[1];
    } else if ((match = WHO_RE.exec(cleaned))) {
        cue = 'who';
        topic = match[1];
    } else if ((match = WHAT_RE.exec(cleaned))) {
        cue = 'what';
        topic = match[1].replace(LEADING_ARTICLE_RE, '');
    } else if ((match = WIKI_SUFFIX_RE.exec(cleaned))) {
        cue = 'wiki';
        topic = match[1];
    } else {
        return null;
    }

    topic = topic.trim();
    if (topic.length < 2 || topic.length > 80)
        return null;
    if (topic.split(' ').length > 8)
        return null;
    if (!/\p{L}/u.test(topic))
        return null;
    if (cue !== 'wiki' && PERSONAL_START_RE.test(topic))
        return null;

    return {topic, cue};
}

export function bareTopic(query) {
    if (typeof query !== 'string')
        return null;
    const topic = collapseSpaces(query).replace(/[.?!]+$/, '').trimEnd();
    if (!/^[\p{L}\p{M}\p{Nd} .,'’&-]{3,60}$/u.test(topic) ||
        PERSONAL_START_RE.test(topic) || BARE_REQUEST_RE.test(topic) || DICTIONARY_CUE_RE.test(topic) ||
        CLOCK_START_RE.test(topic) || wikipediaQuestion(topic))
        return null;

    const words = topic.split(' ');
    if (words.length > 6 || !words.some(word => /\p{L}[^\p{L}]*\p{L}/u.test(word)))
        return null;
    if (words.length === 1 && !/^(?:\p{L}\p{M}*)+(?:['’-](?:\p{L}\p{M}*)+)*$/u.test(topic))
        return null;
    if (words.some(word => /\p{Nd}/u.test(word) && Array.from(word).length > 4))
        return null;
    return topic;
}

function capitalizeWord(word) {
    if (!word)
        return word;
    const [first, ...rest] = Array.from(word);
    return first.toUpperCase() + rest.join('');
}

export function titleVariants(topic) {
    if (typeof topic !== 'string')
        return [];
    const clean = collapseSpaces(topic);
    if (!clean || INVALID_TITLE_RE.test(clean))
        return [];

    const words = clean.split(' ');
    const allCap = words.map(capitalizeWord).join(' ');
    const titleCase = words.map((word, index) => {
        const lower = word.toLowerCase();
        if (index > 0 && MINOR_WORDS.has(lower))
            return lower;
        return capitalizeWord(word);
    }).join(' ');

    return [...new Set([clean, allCap, titleCase])];
}

function parseHttpsHost(raw) {
    if (typeof raw !== 'string' || !raw || /[\s\u0000-\u001F\u007F]/.test(raw))
        return null;
    const match = HTTPS_URL_RE.exec(raw);
    if (!match)
        return null;
    const host = match[1].toLowerCase();
    if (host.startsWith('.') || host.endsWith('.') || host.includes('..'))
        return null;
    return host;
}

function isWikimediaHost(host) {
    return host === 'wikimedia.org' || (host.endsWith('.wikimedia.org') && host.length > '.wikimedia.org'.length);
}

function isWikipediaHost(host) {
    return host.endsWith('.wikipedia.org') && host.length > '.wikipedia.org'.length;
}

function isAbbreviationAt(text, dotIndex) {
    let start = dotIndex - 1;
    while (start >= 0 && /[A-Za-z.]/.test(text[start]))
        start--;
    const token = text.slice(start + 1, dotIndex).replaceAll('.', '').toLowerCase();
    if (!token)
        return false;
    // "U.S." and "J. R. R.": a dot inside, or one letter.
    return token.length === 1 || text.slice(start + 1, dotIndex).includes('.') || ABBREVIATIONS.has(token);
}

function splitSentences(text) {
    const sentences = [];
    const boundaryRe = /([.!?])["'”’)\]]*(?:\s+|$)/g;
    let start = 0;
    let match;
    while ((match = boundaryRe.exec(text)) !== null) {
        const punct = match[1];
        const end = match.index + match[0].trimEnd().length;
        const atEnd = match.index + match[0].length >= text.length;
        if (punct === '.' && !atEnd && isAbbreviationAt(text, match.index))
            continue;
        const sentence = text.slice(start, end).trim();
        if (sentence)
            sentences.push(sentence);
        start = match.index + match[0].length;
    }
    const tail = text.slice(start).trim();
    if (tail)
        sentences.push(tail);
    return sentences;
}

function summarizeText(extract) {
    const clean = collapseSpaces(extract);
    if (clean.length <= MAX_SUMMARY_LENGTH)
        return clean;

    const sentences = splitSentences(clean);
    const first = sentences[0];
    if (first.length > MAX_SUMMARY_LENGTH) {
        const limit = MAX_SUMMARY_LENGTH - 1;
        const cut = first.lastIndexOf(' ', limit);
        const head = cut > 0 ? first.slice(0, cut).trimEnd() : first.slice(0, limit);
        return `${head}\u2026`;
    }

    let out = first;
    for (let i = 1; i < sentences.length; i++) {
        const candidate = `${out} ${sentences[i]}`;
        if (candidate.length > MAX_SUMMARY_LENGTH)
            break;
        out = candidate;
    }
    return out;
}

export function summaryAnswer(reply) {
    if (!reply || typeof reply !== 'object' || reply.type !== 'standard')
        return null;
    if (typeof reply.title !== 'string' || !reply.title.trim())
        return null;
    if (typeof reply.extract !== 'string' || !reply.extract.trim())
        return null;

    const pageUrl = reply.content_urls?.desktop?.page;
    const pageHost = parseHttpsHost(pageUrl);
    if (!pageHost || !isWikipediaHost(pageHost))
        return null;

    const thumbUrl = reply.thumbnail?.source;
    const thumbHost = parseHttpsHost(thumbUrl);
    const thumbnail = thumbHost && isWikimediaHost(thumbHost) ? thumbUrl : null;

    const description = typeof reply.description === 'string' ? reply.description.trim() : '';

    return {
        title: reply.title.trim(),
        description,
        text: summarizeText(reply.extract),
        thumbnail,
        url: pageUrl,
    };
}

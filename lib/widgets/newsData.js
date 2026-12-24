export const NEWS_TOPICS = [
    ['top', 'Top stories'], ['WORLD', 'World'], ['BUSINESS', 'Business'], ['TECHNOLOGY', 'Technology'],
    ['SCIENCE', 'Science'], ['SPORTS', 'Sports'], ['HEALTH', 'Health'], ['local', 'Local'],
];
const topicNames = new Map(NEWS_TOPICS);
const MAX_ITEMS = 32;
const MAX_FIELD = 4096;
const UNSAFE_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u206f]/gu;
const ENTITIES = new Map(Object.entries({
    amp: '&', lt: '<', gt: '>', apos: "'", quot: '"', nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ',
    lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', hellip: '…',
    bull: '•', middot: '·', laquo: '«', raquo: '»', copy: '©', reg: '®', trade: '™',
    euro: '€', pound: '£', yen: '¥', cent: '¢', deg: '°', times: '×', divide: '÷',
}));

function entities(text) {
    return text.replace(/&(#x[\da-fA-F]{1,8}|#\d{1,10}|[A-Za-z][A-Za-z\d]{0,31});/g, (match, value) => {
        if (value[0] !== '#')
            return ENTITIES.get(value) ?? match;
        const hex = value[1] === 'x';
        const number = Number.parseInt(value.slice(hex ? 2 : 1), hex ? 16 : 10);
        return number && number <= 0x10ffff && !(number >= 0xd800 && number <= 0xdfff)
            ? String.fromCodePoint(number) : '';
    });
}

function plain(text) {
    return text.replace(/<[^<>]*>/g, '').replace(UNSAFE_TEXT, '').replace(/\s+/gu, ' ').trim();
}

export function newsConfig(config = {}) {
    const topics = Array.isArray(config.topics) ? [...new Set(config.topics.filter(topic => topicNames.has(topic)))] : [];
    if (!topics.length)
        topics.push('top');
    return {own: config.own === true, topics, topic: topics.includes(config.topic) ? config.topic : topics[0],
        place: typeof config.place === 'string' ? plain(config.place.slice(0, 160)) : '',
        address: typeof config.address === 'string' ? config.address.slice(0, MAX_FIELD).trim() : ''};
}

export function googleNewsAddress(topic, place, locales) {
    if (!topicNames.has(topic) || topic === 'local' && !place)
        return '';
    if (topic === 'local' && (place === '.' || place === '..'))
        return '';
    let language = 'en', region = 'US', script = '';
    for (const locale of locales) {
        const match = /^([a-z]{2,3})(?:[-_]([a-z]{4}))?[-_]([a-z]{2})(?=[.@]|$)/i.exec(locale);
        if (!match)
            continue;
        language = match[1].toLowerCase();
        region = match[3].toUpperCase();
        script = match[2] ? `-${match[2][0].toUpperCase()}${match[2].slice(1).toLowerCase()}` : '';
        break;
    }
    const path = topic === 'top' ? '' : topic === 'local' ? `/headlines/section/geo/${encodeURIComponent(place.toWellFormed())}`
        : `/headlines/section/topic/${topic}`;
    return `https://news.google.com/rss${path}?hl=${language}${script}-${region}&gl=${region}&ceid=${region}:${language}`;
}

export function newsView({w, h}) {
    const list = h >= 3 && w * h >= 8;
    const compact = !list && w < 4;
    return {compact, chips: w >= 4 && h >= 4, list, limit: list ? 10 : compact ? 1 : 2};
}

export function relativeAge(date, now) {
    if (!Number.isFinite(date))
        return '';
    const minutes = Math.max(0, Math.floor((now - date) / 60_000));
    if (!minutes) return 'Just now';
    if (minutes < 60) return `${minutes} min ago`;
    if (minutes < 1440) return `${Math.floor(minutes / 60)} hr ago`;
    return `${Math.floor(minutes / 1440)} d ago`;
}

export function fittingNewsRows(heights, available, gap) {
    let count = 0;
    for (const height of heights) {
        if (height > available)
            break;
        count++;
        available -= height + gap;
    }
    return count;
}

// Only scan forward. In particular, an unterminated tag or quoted attribute
// never triggers another scan of the same suffix.
function tagEnd(xml, start) {
    let quote = '';
    for (let i = start; i < xml.length; i++) {
        const char = xml[i];
        if (char === '<')
            return i;
        if (quote) {
            if (char === quote)
                quote = '';
        } else if (char === '"' || char === "'") {
            quote = char;
        } else if (char === '>') {
            return i;
        }
    }
    return xml.length;
}

function attributes(tag, start) {
    const tokens = tag.slice(start).match(/"[^"]*"|'[^']*'|[^\s="'/]+|=/g) ?? [];
    const attrs = new Map();
    for (let i = 0; i + 2 < tokens.length; i++) {
        const [name, equals, value] = [tokens[i], tokens[i + 1], tokens[i + 2]];
        if (equals === '=' && (value[0] === '"' || value[0] === "'")) {
            attrs.set(name.toLowerCase(), entities(value.slice(1, -1).slice(0, MAX_FIELD)));
            i += 2;
        }
    }
    return attrs;
}

export function decodeNewsFeed(bytes) {
    const [a, b, c, d] = bytes;
    let encoding = 'utf-8';
    if (a === 0xff && b === 0xfe || a === 0x3c && b === 0 && c === 0x3f && d === 0)
        encoding = 'utf-16le';
    else if (a === 0xfe && b === 0xff || a === 0 && b === 0x3c && c === 0 && d === 0x3f)
        encoding = 'utf-16be';
    else {
        const prolog = new TextDecoder().decode(bytes.subarray(0, 256));
        const declaration = /^<\?xml[ \t\r\n][^?]*\?>/i.exec(prolog);
        const declared = declaration && /\bencoding\s*=\s*(['"])([a-z][a-z\d._-]*)\1/i.exec(declaration[0]);
        if (declared)
            encoding = declared[2];
    }
    return new TextDecoder(encoding, {fatal: true}).decode(bytes).replace(/^\ufeff/u, '');
}

// This is a feed reader, not a general XML reader. It retains bounded fields
// from known paths and never processes a DTD or expands a custom entity.
export function parseNewsFeed(xml, address, resolveLink) {
    if (xml.length > 1024 * 1024)
        return null;
    const stack = [], items = [], links = new Set();
    const feed = {};
    let kind = '', rootPrefix = '', record = null;
    const addText = text => {
        const capture = stack.at(-1)?.capture;
        if (capture && capture.text.length < MAX_FIELD)
            capture.text += entities(text.slice(0, MAX_FIELD - capture.text.length));
    };
    const close = () => {
        const frame = stack.pop();
        const {capture} = frame;
        if (capture && capture !== stack.at(-1)?.capture) {
            const value = capture.html ? entities(capture.text) : capture.text;
            if (capture.key === 'link')
                capture.target.link = resolveLink(value.trim(), frame.base);
            else
                capture.target[capture.key] = plain(value);
        }
        if (!frame.item)
            return;
        if (record.title && record.link && !links.has(record.link)) {
            links.add(record.link);
            items.push(record);
        }
        record = null;
    };

    for (let i = 0; i < xml.length && items.length < MAX_ITEMS;) {
        const start = xml.indexOf('<', i);
        if (start === -1)
            break;
        if (start > i)
            addText(xml.slice(i, start));
        const comment = xml.startsWith('<!--', start);
        const cdata = xml.startsWith('<![CDATA[', start);
        const instruction = xml.startsWith('<?', start);
        if (comment || cdata || instruction) {
            const prefix = cdata ? 9 : comment ? 4 : 2;
            const end = xml.indexOf(cdata ? ']]>' : comment ? '-->' : '?>', start + prefix);
            if (end === -1)
                break;
            if (cdata)
                addText(xml.slice(start + prefix, end));
            i = end + (instruction ? 2 : 3);
            continue;
        }
        if (xml.startsWith('<!', start))
            break;
        const end = tagEnd(xml, start + 1);
        if (xml[end] !== '>') {
            i = end;
            continue;
        }
        i = end + 1;
        const tag = xml.slice(start + 1, end);
        const match = /^(\/?)([a-z_][\w.:-]*)/i.exec(tag);
        if (!match)
            continue;
        const qualified = match[2].toLowerCase();
        const prefixEnd = qualified.lastIndexOf(':') + 1;
        const prefix = qualified.slice(0, prefixEnd);
        const name = qualified.slice(prefixEnd);
        const parent = stack.at(-1);
        if (match[1]) {
            if (parent?.qualified === qualified)
                close();
            if (!stack.length && kind)
                break;
            continue;
        }
        if (!parent) {
            if (name !== 'rss' && name !== 'feed')
                return null;
            kind = name;
            rootPrefix = prefix;
        }
        if (stack.length >= 64)
            break;
        const atom = kind === 'feed';
        const native = prefix === rootPrefix;
        const channel = native && kind === 'rss' && name === 'channel' && stack.length === 1;
        const item = native && (atom ? name === 'entry' && stack.length === 1 : name === 'item' && parent?.channel);
        const frame = {qualified, name, channel, item, capture: parent?.capture, base: parent ? parent.base : address};
        const direct = parent?.item || parent?.channel || atom && stack.length === 1;
        const attrs = !parent || channel || item || direct ? attributes(tag, match[0].length) : null;
        if (attrs?.has('xml:base'))
            frame.base = resolveLink(attrs.get('xml:base'), frame.base);
        if (item)
            record = {};
        const person = native && atom && (name === 'author' || name === 'source') && direct;
        if (person)
            frame.person = true;
        const target = record ?? feed;
        if (!frame.capture && (native || qualified === 'dc:date')) {
            let key = '';
            if (direct && name === 'title')
                key = 'title';
            else if (!atom && direct && record && name === 'source')
                key = 'publisher';
            else if (parent?.person && parent.name === 'source' && name === 'title')
                key = 'publisher';
            else if (parent?.person && parent.name === 'author' && name === 'name')
                key = 'author';
            else if (parent?.item && ['pubdate', 'published', 'updated', 'date'].includes(name))
                key = name;
            else if (parent?.item && name === 'link') {
                if (!atom)
                    key = 'link';
                else if (!record.link && (attrs.get('rel') ?? 'alternate') === 'alternate' && attrs.get('href'))
                    record.link = resolveLink(attrs.get('href'), frame.base);
            }
            if (key)
                frame.capture = {key, target, text: '', html: attrs?.get('type') === 'html'};
        }
        stack.push(frame);
        if (tag.endsWith('/'))
            close();
    }
    if (!kind)
        return null;
    return items.map(({title, link, publisher, author, pubdate, published, updated, date}) => {
        const suffix = publisher && ` - ${publisher}`;
        if (suffix && title.length > suffix.length && title.endsWith(suffix))
            title = title.slice(0, -suffix.length);
        const time = Date.parse(pubdate || published || updated || date || '');
        return {title: title.slice(0, 500).toWellFormed(),
            publisher: (publisher || feed.title || author || feed.author || '').slice(0, 160).toWellFormed(), link,
            date: Number.isFinite(time) ? time : null};
    });
}

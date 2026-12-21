// Translate queries in drawer search (spec 155 B): parsing, the Google Translate fallback URL and the
// local model request. No Shell imports, so it runs in plain gjs tests.
import GLib from 'gi://GLib';

const MAX_TEXT = 500;
const MAX_ANSWER = 2000;

// [code, English name, other names...]; Google Translate's codes.
export const TRANSLATE_LANGUAGES = [
    ['ar', 'Arabic'], ['bn', 'Bengali'], ['zh-CN', 'Chinese', 'Simplified Chinese', '中文'],
    ['zh-TW', 'Traditional Chinese'], ['cs', 'Czech'], ['da', 'Danish'], ['nl', 'Dutch', 'Nederlands'],
    ['en', 'English'], ['fi', 'Finnish'], ['fr', 'French', 'Français', 'Francais'], ['de', 'German', 'Deutsch'],
    ['el', 'Greek'], ['iw', 'Hebrew'], ['hi', 'Hindi'], ['hu', 'Hungarian'], ['id', 'Indonesian'],
    ['it', 'Italian', 'Italiano'], ['ja', 'Japanese', '日本語'], ['ko', 'Korean'], ['no', 'Norwegian'],
    ['fa', 'Persian'], ['pl', 'Polish'], ['pt', 'Portuguese', 'Português', 'Portugues'], ['ro', 'Romanian'],
    ['ru', 'Russian'], ['es', 'Spanish', 'Español', 'Espanol'], ['sv', 'Swedish'], ['th', 'Thai'], ['tr', 'Turkish'],
    ['uk', 'Ukrainian'], ['vi', 'Vietnamese'],
];

const BY_NAME = new Map(TRANSLATE_LANGUAGES.flatMap(([code, name, ...others]) =>
    [name, ...others].map(other => [other.toLowerCase(), {code, name}])));
const BY_CODE = new Map(TRANSLATE_LANGUAGES.map(([code, name]) => [code, {code, name}]));
// Locale and Dictation codes that differ from Google's.
const LOCALE_CODES = {he: 'iw', nb: 'no', nn: 'no', 'zh-hans': 'zh-CN', 'zh-hant': 'zh-TW'};
// Languages whose translation also shows how to read it in Latin letters.
const READING_CODES = new Set(['ar', 'bn', 'zh-CN', 'zh-TW', 'el', 'iw', 'hi', 'ja', 'ko', 'fa', 'ru', 'th', 'uk']);
const QUOTES = [['"', '"'], ['“', '”'], ["'", "'"]];

export function findLanguage(name) {
    return BY_NAME.get(name.trim().replace(/[?.!]+$/u, '').trim().toLowerCase()) ?? null;
}

export function languageForCode(code) {
    return BY_CODE.get(code) ?? null;
}

function unquote(text) {
    for (const [open, close] of QUOTES) {
        if (text.length > 1 && text.startsWith(open) && text.endsWith(close))
            return text.slice(open.length, -close.length).trim();
    }
    return text;
}

function result(text, target) {
    text = unquote(text.trim());
    if (!text || [...text].length > MAX_TEXT || !target)
        return null;
    return {text, target};
}

// "'van' in chinese" without "translate": only quoted text followed by a listed language, so "made in japan" stays a search.
function quotedTranslateQuery(query) {
    const quotes = QUOTES.find(([open]) => query.startsWith(open));
    const closing = quotes ? query.lastIndexOf(quotes[1]) : -1;
    if (closing < 1)
        return null;
    const split = /^ (?:in|to|into) ([^ ].*)$/iu.exec(query.slice(closing + quotes[1].length));
    return split ? result(query.slice(0, closing + quotes[1].length), findLanguage(split[1])) : null;
}

export function parseTranslateQuery(query, {fallbackTarget = languageForCode('en')} = {}) {
    const normalized = query.trim().replace(/\s+/gu, ' ');
    const match = /^translate (.+)$/iu.exec(normalized);
    if (!match)
        return quotedTranslateQuery(normalized);
    const rest = match[1];
    // "translate to spanish" names no text.
    if (/^(?:to|into|in) /iu.test(rest) && findLanguage(rest.replace(/^(?:to|into|in) /iu, '')))
        return null;
    // Only the last separator outside a quoted phrase can introduce a target.
    const quotes = QUOTES.find(([open]) => rest.startsWith(open));
    const closing = quotes ? rest.lastIndexOf(quotes[1]) : -1;
    const split = /^(.+) (?:to|into) ([^ ].*)$/iu.exec(rest);
    if (split && split[1].length > closing && findLanguage(split[2]))
        return result(split[1], findLanguage(split[2]));
    // "in" names a target only when a language follows ("translate van in chinese", not "translate I live in Paris").
    const inSplit = /^(.+) in ([^ ].*)$/iu.exec(rest);
    if (inSplit && inSplit[1].length > closing && findLanguage(inSplit[2]))
        return result(inSplit[1], findLanguage(inSplit[2]));
    if (split && split[1].length > closing)
        return null;
    return result(rest, fallbackTarget);
}

export function uiTranslateTarget(languageNames = GLib.get_language_names()) {
    for (const locale of languageNames) {
        const [base, region = ''] = locale.split(/[.@]/u)[0].split('_');
        const lower = base.toLowerCase();
        if (lower === 'zh')
            return languageForCode(['TW', 'HK', 'MO'].includes(region.toUpperCase()) ? 'zh-TW' : 'zh-CN');
        const language = languageForCode(LOCALE_CODES[lower] ?? lower);
        if (language)
            return language;
    }
    return languageForCode('en');
}

export function dictatedTranslation(text, code, target = uiTranslateTarget()) {
    const source = languageForCode(LOCALE_CODES[code] ?? code);
    text = text.trim();
    if (!source || source.code === target.code || !text || [...text].length > MAX_TEXT)
        return null;
    return {text, source, target};
}

export function googleTranslateUrl(text, target, source = 'auto') {
    return `https://translate.google.com/?sl=${source}&tl=${target}&text=${encodeURIComponent(text)}&op=translate`;
}

export function translateRequest(text, target) {
    const reading = READING_CODES.has(target.code);
    return {
        system: `Translate the user's text into ${target.name}. Reply with JSON only: ` +
            '{"translation": the translation, "source": the English name of the text\'s language' +
            (reading ? ', "reading": the whole translation written in Latin letters the way it is pronounced, with ' +
                'standard romanization (for example pinyin with tone marks or Hepburn romaji)' : '') + '}. ' +
            'Keep names, numbers and formatting. Never add notes.',
        input: text,
        schema: {
            type: 'object',
            properties: {translation: {type: 'string'}, source: {type: 'string'},
                ...(reading ? {reading: {type: 'string'}} : {})},
            required: ['translation', 'source', ...(reading ? ['reading'] : [])],
            additionalProperties: false,
        },
    };
}

export function cleanTranslation(answer) {
    if (!answer || typeof answer.translation !== 'string')
        return null;
    const translation = unquote(answer.translation.trim());
    if (!translation || [...translation].length > MAX_ANSWER)
        return null;
    const source = typeof answer.source === 'string' ? findLanguage(answer.source) : null;
    let reading = typeof answer.reading === 'string' ? unquote(answer.reading.trim()) : '';
    // A missing or useless reading never costs the user the translation.
    const letters = reading.match(/\p{L}/gu) ?? [];
    const latin = letter => /\p{Script=Latin}/u.test(letter);
    if (!letters.some(latin) || letters.some(letter => !latin(letter) && !/\p{Lm}/u.test(letter)) ||
        reading === translation || [...reading].length > MAX_ANSWER)
        reading = null;
    return {translation, source, reading};
}

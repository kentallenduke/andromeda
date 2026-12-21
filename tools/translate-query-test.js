// Run without a display or session bus: gjs -m tools/translate-query-test.js
import {cleanTranslation, dictatedTranslation, findLanguage, googleTranslateUrl, parseTranslateQuery, translateRequest,
    uiTranslateTarget} from '../lib/translateQuery.js';

let checks = 0;
function equal(actual, expected, label) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    checks++;
}

const es = {code: 'es', name: 'Spanish'};
const en = {code: 'en', name: 'English'};
const fr = {code: 'fr', name: 'French'};

for (const [query, expected] of [
    ['translate good morning to spanish', {text: 'good morning', target: es}],
    ['  Translate   good   morning   INTO   Spanish? ', {text: 'good morning', target: es}],
    ['translate how to cook rice to french', {text: 'how to cook rice', target: fr}],
    ['translate "where is the station" to Español', {text: 'where is the station', target: es}],
    ['translate "go to school"', {text: 'go to school', target: en}],
    ['translate “come into the room”', {text: 'come into the room', target: en}],
    ['translate "go to school" to french', {text: 'go to school', target: fr}],
    ["translate 'go to school' into mars", null],
    ['translate “buenos días”', {text: 'buenos días', target: en}],
    ["translate 'hola'", {text: 'hola', target: en}],
    ['translate bonjour to traditional chinese', {text: 'bonjour', target: {code: 'zh-TW', name: 'Traditional Chinese'}}],
    ['translate hello to 日本語', {text: 'hello', target: {code: 'ja', name: 'Japanese'}}],
    ['translate buenos días', {text: 'buenos días', target: en}],
    ['translate x to mars', null],
    ['translate van in chinese', {text: 'van', target: {code: 'zh-CN', name: 'Chinese'}}],
    ['translate good morning in Spanish?', {text: 'good morning', target: es}],
    ['translate I live in Paris', {text: 'I live in Paris', target: en}],
    ['translate the book to read in french', {text: 'the book to read', target: fr}],
    ['translate milk in coffee to french', {text: 'milk in coffee', target: fr}],
    ['translate "stay in school" in french', {text: 'stay in school', target: fr}],
    ['translate "stay in school"', {text: 'stay in school', target: en}],
    ['translate in spanish', null],
    ["'van' in chinese", {text: 'van', target: {code: 'zh-CN', name: 'Chinese'}}],
    ['"good morning" to Spanish', {text: 'good morning', target: es}],
    ['“stay in school” in French?', {text: 'stay in school', target: fr}],
    ["'van' in mars", null],
    ["'van'", null],
    ['van in chinese', null],
    ['made in japan', null],
    ["'' in chinese", null],
    ['translate', null],
    ['translate ', null],
    ['translate to spanish', null],
    ['translate into french', null],
    ['translate ""', null],
    ['what is translate', null],
    ['translation of hello', null],
    [`translate ${'a'.repeat(501)}`, null],
])
    equal(parseTranslateQuery(query), expected, `parse ${query.slice(0, 40)}`);

equal(parseTranslateQuery(`translate ${'é'.repeat(500)}`)?.text.length, 500, 'parse 500 characters');
equal(parseTranslateQuery('translate hola', {fallbackTarget: fr}), {text: 'hola', target: fr}, 'fallback target');
equal(parseTranslateQuery("translate 'go to school'", {fallbackTarget: fr}), {text: 'go to school', target: fr},
    'quoted phrase with fallback target');

equal(findLanguage('Spanish.'), es, 'find with punctuation');
equal(findLanguage('klingon'), null, 'find unknown');

equal(uiTranslateTarget(['de_DE.UTF-8', 'de_DE', 'de', 'C']), {code: 'de', name: 'German'}, 'ui german');
equal(uiTranslateTarget(['zh_TW.UTF-8', 'zh_TW', 'zh', 'C']), {code: 'zh-TW', name: 'Traditional Chinese'}, 'ui zh-TW');
equal(uiTranslateTarget(['zh_CN.UTF-8', 'zh', 'C']), {code: 'zh-CN', name: 'Chinese'}, 'ui zh-CN');
equal(uiTranslateTarget(['he_IL.UTF-8', 'he', 'C']), {code: 'iw', name: 'Hebrew'}, 'ui hebrew');
equal(uiTranslateTarget(['nb_NO.UTF-8', 'nb', 'C']), {code: 'no', name: 'Norwegian'}, 'ui norwegian');
equal(uiTranslateTarget(['eo', 'C']), en, 'ui unknown falls back to English');
equal(uiTranslateTarget(['C']), en, 'ui C');

equal(dictatedTranslation(' buenos días ', 'es', en), {text: 'buenos días', source: es, target: en}, 'heard Spanish');
equal(dictatedTranslation('hello', 'en', en), null, 'same language');
equal(dictatedTranslation('goeie', 'af', en), null, 'unsupported language');
equal(dictatedTranslation('你好', 'zh-hans', en).source.code, 'zh-CN', 'simplified Chinese dictation code');
equal(dictatedTranslation('你好', 'zh-hant', en).source.code, 'zh-TW', 'traditional Chinese dictation code');
equal(dictatedTranslation('שלום', 'he', en).source.code, 'iw', 'Hebrew Whisper code');
equal(dictatedTranslation('x'.repeat(501), 'es', en), null, 'dictated text too long');

equal(googleTranslateUrl('good morning & more', 'es'),
    'https://translate.google.com/?sl=auto&tl=es&text=good%20morning%20%26%20more&op=translate', 'url');
equal(googleTranslateUrl('hola', 'en', 'es'), 'https://translate.google.com/?sl=es&tl=en&text=hola&op=translate', 'url source');

const request = translateRequest('good morning', es);
equal(request.input, 'good morning', 'request input');
equal(request.system.startsWith("Translate the user's text into Spanish."), true, 'request system');
equal(request.schema.required, ['translation', 'source'], 'request schema');
equal(request.system.includes('reading'), false, 'no reading for a Latin-script language');
const chinese = translateRequest('van', findLanguage('Chinese'));
equal(chinese.schema.required, ['translation', 'source', 'reading'], 'reading required for Chinese');
equal(chinese.schema.properties.reading, {type: 'string'}, 'reading schema');
equal(chinese.system.includes('"reading": the whole translation written in Latin letters'), true, 'reading instruction');

equal(cleanTranslation({translation: ' "Buenos días" ', source: 'English'}), {translation: 'Buenos días', source: en, reading: null}, 'clean');
equal(cleanTranslation({translation: 'Hola', source: 'Martian'}), {translation: 'Hola', source: null, reading: null},
    'clean unknown source');
equal(cleanTranslation({translation: '面包车', source: 'English', reading: ' miàn bāo chē '}),
    {translation: '面包车', source: en, reading: 'miàn bāo chē'}, 'clean reading');
equal(cleanTranslation({translation: 'العربية', reading: 'ʾal-ʿarabi\u0304yah 2.'})?.reading,
    'ʾal-ʿarabi\u0304yah 2.', 'reading accepts modifier letters, combining marks, digits and punctuation');
for (const reading of ['面包车', '面包车 (miànbāochē)', 'miàn бāo', 'ʾʿ 2.', '', 7, 'x'.repeat(2001)]) {
    equal(cleanTranslation({translation: '面包车', source: 'English', reading}),
        {translation: '面包车', source: en, reading: null}, 'useless reading keeps the translation');
}
equal(cleanTranslation({translation: '  ', source: 'English'}), null, 'clean empty');
equal(cleanTranslation({translation: 'x'.repeat(2001), source: 'English'}), null, 'clean too long');
equal(cleanTranslation({source: 'English'}), null, 'clean missing');
equal(cleanTranslation(null), null, 'clean null');

print(`translate-query: ${checks} checks passed`);

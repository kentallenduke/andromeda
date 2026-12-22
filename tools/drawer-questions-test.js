// Run without a display or session bus: gjs -m tools/drawer-questions-test.js
import {bareTopic, summaryAnswer, titleVariants, weatherQuestion, wikipediaQuestion} from '../lib/drawerQuestions.js';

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

// weatherQuestion: own location forms.
for (const query of [
    'weather',
    'forecast',
    'weather forecast',
    'weather today',
    'weather now',
    'weather right now?',
    'forecast today!',
    "what's the weather?",
    'what is the weather',
    "what's the weather like?",
    "how's the weather",
    'how is the weather like today.',
    'WEATHER',
])
    equal(weatherQuestion(query), {place: '', bare: false}, `own weather: ${query}`);

// weatherQuestion: named places (bare: false).
for (const [query, expectedPlace] of [
    ['weather in tokyo', 'tokyo'],
    ['weather for Paris', 'Paris'],
    ['weather at New York', 'New York'],
    ['forecast in London', 'London'],
    ['temperature in Berlin?', 'Berlin'],
    ['temperature at Sydney today', 'Sydney'],
    ['weather Seattle', 'Seattle'],
    ['weather paris texas right now', 'paris texas'],
    ["what's the weather in tokyo?", 'tokyo'],
    ['what is the weather like in Paris today?', 'Paris'],
    ["how's the weather in London now!", 'London'],
    ['how is the weather like in Rome', 'Rome'],
])
    equal(weatherQuestion(query), {place: expectedPlace, bare: false}, `named weather: ${query}`);

// weatherQuestion: bare forms (bare: true).
for (const [query, expectedPlace] of [
    ['tokyo weather', 'tokyo'],
    ['paris forecast', 'paris'],
    ['nice weather', 'nice'],
    ['new york weather today?', 'new york'],
    ['london forecast right now', 'london'],
])
    equal(weatherQuestion(query), {place: expectedPlace, bare: true}, `bare weather: ${query}`);

// weatherQuestion: nulls.
for (const query of [
    'weather tomorrow',
    'tokyo weather tomorrow',
    'weather this week',
    'forecast next week',
    'weather this weekend',
    'weekly forecast',
    '7 day forecast',
    'weather yesterday',
    'weather app',
    'weather widget',
    'weather settings',
    'weather in',
    'temperature',
    'the weather',
    'hello world',
    '', '   ', null, undefined,
])
    equal(weatherQuestion(query), null, `weather null: ${JSON.stringify(query)}`);

// wikipediaQuestion: who, wiki, what forms.
for (const [query, expected] of [
    ['who is Ada Lovelace?', {topic: 'Ada Lovelace', cue: 'who'}],
    ["who's Alan Turing", {topic: 'Alan Turing', cue: 'who'}],
    ['whos Marie Curie', {topic: 'Marie Curie', cue: 'who'}],
    ['who was Nikola Tesla?', {topic: 'Nikola Tesla', cue: 'who'}],
    ['who are the Beatles?', {topic: 'the Beatles', cue: 'who'}],
    ['who were the Wright brothers', {topic: 'the Wright brothers', cue: 'who'}],
    ['wiki photosynthesis', {topic: 'photosynthesis', cue: 'wiki'}],
    ['wikipedia Linux', {topic: 'Linux', cue: 'wiki'}],
    ['Ada Lovelace wiki', {topic: 'Ada Lovelace', cue: 'wiki'}],
    ['Python wikipedia', {topic: 'Python', cue: 'wiki'}],
    ['what is photosynthesis?', {topic: 'photosynthesis', cue: 'what'}],
    ["what's gravity", {topic: 'gravity', cue: 'what'}],
    ['whats DNA!', {topic: 'DNA', cue: 'what'}],
    ['what are quarks?', {topic: 'quarks', cue: 'what'}],
    ['what was the Renaissance?', {topic: 'Renaissance', cue: 'what'}],
    ['what were the Crusades', {topic: 'Crusades', cue: 'what'}],
    ['tell me about Mars.', {topic: 'Mars', cue: 'what'}],
    // Leading a/an/the dropped for what only (one only).
    ['what is a black hole?', {topic: 'black hole', cue: 'what'}],
    ['what is an atom?', {topic: 'atom', cue: 'what'}],
    ['what is the sun?', {topic: 'sun', cue: 'what'}],
    ['what is the the sun', {topic: 'the sun', cue: 'what'}],
    ['who is a legend', {topic: 'a legend', cue: 'who'}],
    ['wiki the beatles', {topic: 'the beatles', cue: 'wiki'}],
    // Words starting with pronoun prefix letters (not whole words) still allowed.
    ['what is Italy?', {topic: 'Italy', cue: 'what'}],
    ['what is IPv6?', {topic: 'IPv6', cue: 'what'}],
    ['what is mythology?', {topic: 'mythology', cue: 'what'}],
    ['what is helium?', {topic: 'helium', cue: 'what'}],
    // Personal starters allowed for wiki cue.
    ['wiki it', {topic: 'it', cue: 'wiki'}],
    ['my neighbor totoro wiki', {topic: 'my neighbor totoro', cue: 'wiki'}],
    // Boundary lengths: 2 chars, 80 chars, 8 words.
    ['what is AI', {topic: 'AI', cue: 'what'}],
    [`what is ${'a'.repeat(80)}`, {topic: 'a'.repeat(80), cue: 'what'}],
    ['what is one two three four five six seven eight',
        {topic: 'one two three four five six seven eight', cue: 'what'}],
])
    equal(wikipediaQuestion(query), expected, `wikipediaQuestion: ${query}`);

// wikipediaQuestion: nulls.
for (const query of [
    'Ada Lovelace',
    'wiki',
    'wikipedia',
    'what is a',
    'what is x',
    `what is ${'a'.repeat(81)}`,
    'what is one two three four five six seven eight nine',
    'what is 12345',
    'what is ???',
    'what is foo\nbar',
    'what is foo\tbar',
    'what is foo\x00bar',
    'what is foo\x7fbar',
    'what is my ip',
    'what is your name',
    'what is this',
    'what is that',
    'what is it',
    'who is he',
    'who is she',
    'who are they',
    'who are we',
    'what is i',
    'who are you',
    'what is there',
    '', '   ', null, undefined,
])
    equal(wikipediaQuestion(query), null, `wikipedia null: ${JSON.stringify(query)}`);

for (const topic of ['george washington', 'new york', 'einstein', 'apollo 11', 'world war 2',
    'the beatles', 'St. Louis', 'jay-z', 'f16 fighter', 'Sinéad O’Connor', 'Barnes & Noble'])
    equal(bareTopic(topic), topic, `bare topic: ${topic}`);
for (const topic of ['Iğdır', 'Itá', 'Hélène Boucher'])
    equal(bareTopic(topic), topic, `an accent doesn't end a word: ${topic}`);
equal(bareTopic('  St.   Louis?!  '), 'St. Louis', 'bare topic collapses spaces and drops trailing punctuation');
for (const query of ['hunter2', '555 1234', 'foo@bar.com', '/etc/passwd', 'https://x.org', 'my notes',
    'how to cook', 'define cat', 'cat meaning', 'definition of cat', 'who is ada', 'ada wiki', 'ab',
    'one two three four five six seven', 'fighter 12345', '-einstein', '3pm xyzzy', '3 pm paris', "it's raining", 'a b 16', 'x'.repeat(61)])
    equal(bareTopic(query), null, `bare topic rejected: ${query}`);

// titleVariants.
equal(titleVariants('lord of the rings'), [
    'lord of the rings',
    'Lord Of The Rings',
    'Lord of the Rings',
], 'lord of the rings variants');

equal(titleVariants('the lord of the rings'), [
    'the lord of the rings',
    'The Lord Of The Rings',
    'The Lord of the Rings',
], 'leading minor word capitalized');

equal(titleVariants('leonardo da vinci'), [
    'leonardo da vinci',
    'Leonardo Da Vinci',
    'Leonardo da Vinci',
], 'da minor word');

equal(titleVariants('ludwig van beethoven'), [
    'ludwig van beethoven',
    'Ludwig Van Beethoven',
    'Ludwig van Beethoven',
], 'van minor word');

equal(titleVariants('otto von bismarck'), [
    'otto von bismarck',
    'Otto Von Bismarck',
    'Otto von Bismarck',
], 'von minor word');

equal(titleVariants('Ada Lovelace'), ['Ada Lovelace'], 'already capitalized deduplicated');
equal(titleVariants('ada lovelace'), ['ada lovelace', 'Ada Lovelace'], '2 unique variants');
equal(titleVariants('iPhone'), ['iPhone', 'IPhone'], 'letters after first stay as typed');
equal(titleVariants('macOS and iOS'), ['macOS and iOS', 'MacOS And IOS', 'MacOS and IOS'], 'mixed case preserved');

// All minor words lowercase when not first.
for (const minor of ['a', 'an', 'and', 'at', 'by', 'da', 'de', 'del', 'der', 'di',
    'for', 'in', 'la', 'le', 'of', 'on', 'or', 'the', 'to', 'van', 'von']) {
    const variants = titleVariants(`foo ${minor} bar`);
    equal(variants, [`foo ${minor} bar`, `Foo ${minor[0].toUpperCase()}${minor.slice(1)} Bar`, `Foo ${minor} Bar`],
        `minor word ${minor}`);
}

// Forbidden title characters return [].
for (const bad of ['a|b', 'a#b', 'a<b', 'a>b', 'a[b', 'a]b', 'a{b', 'a}b', '', '   ', null])
    equal(titleVariants(bad), [], `titleVariants bad: ${JSON.stringify(bad)}`);

// summaryAnswer: valid standard summary.
const baseReply = {
    type: 'standard',
    title: 'Ada Lovelace',
    description: 'English mathematician and writer',
    extract: 'Augusta Ada King, Countess of Lovelace was an English mathematician. She worked on Babbage\'s Analytical Engine.',
    thumbnail: {source: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a4/Ada.jpg/320px-Ada.jpg'},
    content_urls: {desktop: {page: 'https://en.wikipedia.org/wiki/Ada_Lovelace'}},
};

equal(summaryAnswer(baseReply), {
    title: 'Ada Lovelace',
    description: 'English mathematician and writer',
    text: baseReply.extract,
    thumbnail: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a4/Ada.jpg/320px-Ada.jpg',
    url: 'https://en.wikipedia.org/wiki/Ada_Lovelace',
}, 'standard summaryAnswer');

// Missing description -> ''.
equal(summaryAnswer({...baseReply, description: undefined})?.description, '', 'missing description -> empty string');

// Thumbnail host validation: wikimedia.org and *.wikimedia.org allowed; others -> null (answer still returned).
equal(summaryAnswer({...baseReply, thumbnail: {source: 'https://wikimedia.org/a.png'}})?.thumbnail,
    'https://wikimedia.org/a.png', 'exact wikimedia.org thumbnail');
for (const badThumb of [
    'http://upload.wikimedia.org/a.jpg',
    'https://evilwikimedia.org/a.jpg',
    'https://upload.wikimedia.org.evil.com/a.jpg',
    'https://en.wikipedia.org/a.jpg',
    'https://upload.wikimedia.org@evil.com/a.jpg',
    'https://.wikimedia.org/a.jpg',
    null,
    undefined,
]) {
    const answer = summaryAnswer({...baseReply, thumbnail: badThumb ? {source: badThumb} : badThumb});
    ok(answer !== null, `answer survives bad thumb ${badThumb}`);
    equal(answer?.thumbnail, null, `bad thumb becomes null: ${badThumb}`);
}

// URL host validation: must be https and end in .wikipedia.org; otherwise whole answer is null.
for (const badUrl of [
    'http://en.wikipedia.org/wiki/Ada',
    'https://wikipedia.org/wiki/Ada',
    'https://notwikipedia.org/wiki/Ada',
    'https://en.wikipedia.org.evil.com/wiki/Ada',
    'https://en.wikipedia.org@evil.com/wiki/Ada',
    'https://.wikipedia.org/wiki/Ada',
    'javascript:alert(1)',
    '',
    null,
    undefined,
]) {
    equal(summaryAnswer({...baseReply, content_urls: {desktop: {page: badUrl}}}), null,
        `bad url rejects whole answer: ${badUrl}`);
}

// Non-standard type or missing title/extract -> null.
for (const badReply of [
    null,
    undefined,
    'string',
    {...baseReply, type: 'disambiguation'},
    {...baseReply, type: 'no-extract'},
    {...baseReply, title: ''},
    {...baseReply, title: '   '},
    {...baseReply, title: 42},
    {...baseReply, extract: ''},
    {...baseReply, extract: '   '},
    {...baseReply, content_urls: null},
])
    equal(summaryAnswer(badReply), null, 'invalid reply returns null');

// Text sentence packing up to 300 chars.
const s1 = 'First sentence is one hundred characters long when padded nicely with some extra ordinary words now.';
const s2 = 'Second sentence adds another hundred characters so both sentences fit well below the limit right now.';
const s3 = 'Third sentence pushes the combined total comfortably past three hundred characters so it must be omitted from the final summary text.';
const packed = summaryAnswer({...baseReply, extract: `${s1} ${s2} ${s3}`});
equal(packed?.text, `${s1} ${s2}`, 'packs whole sentences up to 300 chars');
ok(packed.text.length <= 300, 'packed text <= 300');

// Longer first sentence cut at word boundary with ellipsis.
const longFirst = `${'word '.repeat(70)}end.`;
const cutFirst = summaryAnswer({...baseReply, extract: longFirst});
ok(cutFirst.text.endsWith('\u2026'), 'long first sentence ends with ellipsis');
ok(cutFirst.text.length <= 300, 'long first sentence <= 300');
ok(!cutFirst.text.slice(0, -1).endsWith(' '), 'no trailing space before ellipsis');
ok(cutFirst.text.slice(0, -1).endsWith('word'), 'cut at whole word boundary');

// Abbreviations like Dr. do not prematurely end the first sentence.
const withAbbrev = `Dr. Smith studied physics for many years in Zurich. ${'Extra details about later work. '.repeat(12)}`;
const abbrevResult = summaryAnswer({...baseReply, extract: withAbbrev});
ok(abbrevResult.text.startsWith('Dr. Smith studied physics for many years in Zurich.'), 'Dr. kept inside first sentence');
ok(abbrevResult.text.length <= 300, 'abbrev summary <= 300');

for (const query of ['weather tonight', 'weather in paris on monday', 'weather in paris this evening', 'forecast for friday'])
    equal(weatherQuestion(query), null, `null for ${query}`);
const navy = summaryAnswer({...baseReply, extract: `The U.S. Navy ${'has many ships and '.repeat(20)}sails. More.`});
ok(navy.text.length > 250 && navy.text.endsWith('\u2026'), 'U.S. does not end a sentence');

print(`Drawer questions: ${checks} checks passed`);

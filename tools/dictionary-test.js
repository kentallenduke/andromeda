// Run without a display or session bus: gjs -m tools/dictionary-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {candidateKeys, Dictionary, normalizeKey, parseDictionaryQuery} from '../lib/dictionary.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const data = root.resolve_relative_path('data/dictionary/oewn-2025.bin').get_path();
const normalization = root.resolve_relative_path('tools/data/dictionary-normalization.json').get_path();

let checks = 0;
function equal(actual, expected, label) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    checks++;
}

for (const [original, expected] of JSON.parse(new TextDecoder().decode(GLib.file_get_contents(normalization)[1])))
    equal(normalizeKey(original), expected, `normalize ${original}`);

for (const [query, term] of [
    ['what is ad-hoc', 'ad-hoc'], ["What's an API?", 'API'], ['WHAT’S  THE  API ?!', 'API'],
    ['define knock-down-and-drag-out', 'knock-down-and-drag-out'],
    ['define one-two three-four five-six seven-eight', 'one-two three-four five-six seven-eight'],
    ['what is black-and-tan', 'black-and-tan'],
    ['define running', 'running'], ['serendipity meaning', 'serendipity'], ['serendipity meaning.', 'serendipity'],
    ['what does ephemeral mean', 'ephemeral'], ['what do the geese mean', 'geese'],
    ['definition of a U.S. patent', 'U.S. patent'], ['define U.S.?', 'U.S.'], ['meaning of serendipity', 'serendipity'],
    ['dictionary crème de la crème', 'crème de la crème'], ['what are geese?', 'geese'],
    ['whats 42', '42'], ['ephemeral define', 'ephemeral'], ['ephemeral definition', 'ephemeral'],
]) {
    equal(parseDictionaryQuery(query), {term, explicit: true}, query);
}
for (const [query, term] of [
    ['serendipity', 'serendipity'], ['serendipity.', 'serendipity'], ['ad-hoc', 'ad-hoc'], ['o’clock', 'o’clock'],
]) {
    equal(parseDictionaryQuery(query), {term, explicit: false}, query);
}
for (const query of ['open terminal', 'define a five word long term example', 'define one-two three four five six',
    `define ${'x'.repeat(41)}`, 'define hi/there', 'define what_is_this', 'a', 'x1', '-word', '']) {
    equal(parseDictionaryQuery(query), null, query);
}

equal(candidateKeys('geese'), ['geese'], 'irregular form first');
equal(candidateKeys('running'), ['running', 'runne', 'runn'], 'verb endings');
equal(candidateKeys('boxes'), ['boxes', 'boxe', 'box'], 'plural endings and deduplication');
equal(candidateKeys('happier'), ['happier', 'happi', 'happie'], 'adjective endings');
equal(candidateKeys('as'), ['as'], 'no short stems');
equal(candidateKeys('U.S.').slice(0, 2), ['u.s.', 'u.s'], 'dotted spelling before undotted fallback');
equal(candidateKeys('running.'), ['running.', 'running', 'runne', 'runn'], 'sentence period still permits suffix rules');

const adHoc = {
    word: 'ad hoc',
    ipa: 'ˌæd ˈhɒk',
    parts: [
        {pos: 'a', total: 2, senses: [
            {definition: 'often improvised or impromptu', example: 'an ad hoc committee meeting'},
            {definition: 'for or concerned with one specific purpose',
                example: 'a coordinated policy instead of ad hoc decisions'},
        ]},
        {pos: 'r', total: 1, senses: [
            {definition: 'for one specific case', example: 'they were appointed ad hoc'},
        ]},
    ],
};

const dictionary = new Dictionary(data);
let start = GLib.get_monotonic_time();
const coldResult = await dictionary.lookup('ad hoc');
const cold = GLib.get_monotonic_time() - start;
start = GLib.get_monotonic_time();
const warmResult = await dictionary.lookup('ad hoc');
const warm = GLib.get_monotonic_time() - start;
equal(coldResult, adHoc, 'ad hoc senses in release order');
equal(warmResult, adHoc, 'cached ad hoc');
print(`Dictionary lookup: cold ${(cold / 1000).toFixed(3)} ms, warm ${(warm / 1000).toFixed(3)} ms`);

equal(await dictionary.lookup('Ad-Hoc'), adHoc, 'hyphenated title case');
equal(await dictionary.lookup('ad_hoc'), adHoc, 'underscore normalization');
const adjective = await dictionary.lookup(parseDictionaryQuery('what is black-and-tan').term);
equal([adjective?.word, adjective?.parts[0].pos], ['black-and-tan', 'a'], 'hyphenated adjective wins over the noun');
equal((await dictionary.lookup('BLACK-AND-TAN'))?.word, 'black-and-tan', 'case-insensitive punctuation match');
equal((await dictionary.lookup('Black and Tan'))?.word, 'Black and Tan', 'the exact noun still matches');
equal((await dictionary.lookup(parseDictionaryQuery('define Black and Tan.').term))?.word, 'Black and Tan',
    'an undotted fallback still prefers the exact written form');
equal((await dictionary.lookup(parseDictionaryQuery('define U.S.?').term))?.word, 'U.S.', 'dotted headword lookup');
const [geese, ran, serendipity] = await Promise.all(
    ['geese', 'ran', 'serendipity'].map(term => dictionary.lookup(term)));
equal(geese?.word, 'goose', 'geese redirect');
equal(ran?.word, 'run', 'ran redirect');
equal(serendipity?.ipa, 'ˌsɛ.ɹən.ˈdɪ.pɪ.ti', 'serendipity IPA');
equal((await dictionary.lookup('run'))?.parts.map(({pos, total, senses}) => [pos, total, senses.length]),
    [['v', 41, 3], ['n', 16, 3]], 'run part order, totals and sense cap');
equal(await dictionary.lookup('qwzxv'), null, 'unknown term');

const cancelled = new Gio.Cancellable();
dictionary.trim();
const inFlight = dictionary.lookup('ad hoc', cancelled);
cancelled.cancel();
equal(await inFlight, null, 'cancel in-flight lookup');
equal(await dictionary.lookup('ad hoc'), adHoc, 'lookup after cancellation and trim');
dictionary.trim();
const onDestroy = dictionary.lookup('serendipity');
dictionary.destroy();
equal(await onDestroy, null, 'destroy cancels pending reads');
equal(await dictionary.lookup('ad hoc'), null, 'lookup after destroy');

const [corrupt, stream] = Gio.File.new_tmp('andromeda-dictionary-XXXXXX.bin');
const warnings = [];
GLib.log_set_writer_func((level, fields) => {
    if (level & (GLib.LogLevelFlags.LEVEL_WARNING | GLib.LogLevelFlags.LEVEL_CRITICAL)) {
        const message = new TextDecoder().decode(fields.MESSAGE);
        if (message.startsWith('Drawer dictionary unavailable:'))
            warnings.push(message);
        else
            printerr(message);
    }
    return GLib.LogWriterOutput.HANDLED;
});
try {
    stream.close(null);
    const bytes = GLib.file_get_contents(data)[1];
    const indexSize = new DataView(bytes.buffer, bytes.byteOffset).getUint32(8, true);
    const {chunks} = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + indexSize)));
    const [, offset] = chunks.findLast(([key]) => key <= 'ad hoc');
    bytes[offset] = 0; // Break the gzip magic in the selected member.
    GLib.file_set_contents(corrupt.get_path(), bytes);
    const broken = new Dictionary(corrupt.get_path());
    equal(await broken.lookup('ad hoc', cancelled), null, 'cancel before reading a corrupt file');
    equal(warnings.length, 0, 'cancellation is silent');
    equal(await broken.lookup('ad hoc'), null, 'corrupt dictionary returns no definition');
    equal(await broken.lookup('geese'), null, 'a corrupt dictionary stays disabled');
    equal(warnings.length, 1, 'a corrupt file warns once');

    const validPart = ['n', 1, [['a definition', '']]];
    const invalidParts = [[null, 1, [['missing pos', '']]], ['constructor', 1, [['unknown pos', '']]], ['v', 0, []]];
    const fixture = new Dictionary(data);
    let entry = {w: 'fixture', p: [...invalidParts, validPart]};
    fixture._entry = async () => entry;
    equal((await fixture.lookup('fixture'))?.parts, [{pos: 'n', total: 1, senses: [{definition: 'a definition', example: ''}]}],
        'invalid parts are dropped when a valid sense remains');
    entry = [{w: 'fixture word', p: [validPart]}, {w: 'Fixture Word', p: [validPart]}];
    equal((await fixture.lookup('Fixture Word'))?.word, 'Fixture Word', 'exact casing wins over the lowercase variant');
    equal((await fixture.lookup('FIXTURE WORD'))?.word, 'fixture word', 'lowercase variant wins a case-insensitive tie');
    entry = [{w: 'Fixture word', p: [validPart]}, {w: 'fixture-word', p: [validPart]}];
    equal((await fixture.lookup('fixture_word'))?.word, 'Fixture word', 'normalized spelling wins before lowercase fallback');
    equal((await fixture.lookup('fixture'))?.word, 'fixture-word', 'fallback prefers a lowercase headword');
    entry = {w: 'fixture', p: invalidParts};
    equal(await fixture.lookup('fixture'), null, 'an entry without valid parts returns no definition');
    entry = {w: 'fixture', p: [validPart]};
    equal(await fixture.lookup('fixture'), null, 'a dictionary with an invalid entry stays disabled');
    equal(warnings.length, 2, 'an entry without valid parts warns once');
} finally {
    corrupt.delete(null);
}

print(`Dictionary: ${checks} checks passed`);

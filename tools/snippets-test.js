// Run without Shell or a display: gjs -m tools/snippets-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {firstSnippetLine, loadSnippets, MAX_SNIPPETS, parseSnippets, saveSnippets, searchSnippets,
    SNIPPET_NAME_LIMIT, SNIPPET_TEXT_LIMIT, updateSnippet} from '../lib/snippets.js';

let checks = 0;
function assert(condition, message) {
    if (!condition)
        throw new Error(message);
    checks++;
}

async function rejects(callback, message) {
    try {
        await callback();
    } catch {
        checks++;
        return;
    }
    throw new Error(message);
}

const json = snippets => JSON.stringify({schema: 1, snippets});
const original = {id: 'one', name: 'Reply', text: '   \n Thanks for reaching out!\nRegards,\nA.'};
assert(firstSnippetLine(original.text) === 'Thanks for reaching out!', 'use the first nonempty line');
assert(JSON.stringify(parseSnippets(json([original]))) === JSON.stringify([original]), 'round-trip keeps all text');
for (const bad of ['{', 'null', '{"schema":2,"snippets":[]}', '{"schema":1,"snippets":null}',
    json([original, original]), json([{...original, text: ' \n '}]), json([{...original, name: 'two\nlines'}]),
    json([{...original, text: 'a\0b'}]), json([{...original, name: '\uD800'}]),
    json([{...original, text: 'x'.repeat(SNIPPET_TEXT_LIMIT + 1)}])])
    await rejects(() => parseSnippets(bad), 'reject an invalid file in full');

const unicode = '😀'.repeat(SNIPPET_NAME_LIMIT + 1);
const [fallback] = updateSnippet([], null, ' ', `  \r\n  ${unicode}\nLast line`);
assert(!!fallback.id && fallback.name === '😀'.repeat(SNIPPET_NAME_LIMIT) &&
    fallback.text.startsWith('  \r\n  '), 'default name is truncated at a Unicode character boundary');
const body = '😀'.repeat(SNIPPET_TEXT_LIMIT);
assert(updateSnippet([], null, 'Emoji', body)[0].text === body, 'allow 4,000 Unicode characters');
await rejects(() => updateSnippet([], null, 'Long', body + 'a'), 'enforce the body limit');
await rejects(() => updateSnippet([], null, unicode, 'Body'), 'enforce the name limit');
await rejects(() => updateSnippet([], null, '', '\t\n'), 'reject blank text');
const full = Array.from({length: MAX_SNIPPETS}, (_, index) => ({...original, id: String(index)}));
assert(parseSnippets(json(full)).length === MAX_SNIPPETS, 'allow exactly 100 snippets');
await rejects(() => parseSnippets(json([...full, original])), 'reject a file above 100 items');
await rejects(() => updateSnippet(full, null, 'New', 'Body'), 'reject creating snippet 101');
const edited = updateSnippet(full, '45', '  New\nname  ', 'Body');
assert(edited.length === MAX_SNIPPETS && edited[0].id === '45' && edited[0].name === 'New name' &&
    edited[1] === full[0] && full[45].name === original.name, 'editing moves the row to the front without mutating the old list');

const search = [
    {id: 'body-new', name: 'Greeting', text: 'A résumé goes here'},
    {id: 'prefix', name: 'Résumé details', text: 'More information'},
    {id: 'contains', name: 'My résumé', text: 'Other information'},
    {id: 'exact-new', name: 'Résumé', text: 'New text'},
    {id: 'exact-old', name: 'Résumé', text: 'Old text'},
    {id: 'body-old', name: 'Introduction', text: 'Send your résumé'},
    {id: 'excluded', name: 'Address', text: 'Street and ZIP code'},
];
assert(searchSnippets(search, ' RESUME ').map(item => item.id).join() ===
    'exact-new,exact-old,prefix,contains,body-new,body-old', 'name matches outrank body matches and ties keep edit order');
assert(searchSnippets(search, '') === search && !searchSnippets(search, 'missing').length,
    'empty queries keep the source order and unmatched queries return no rows');

const tmp = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-snippets-XXXXXX'));
const folder = tmp.get_child('andromeda');
const file = folder.get_child('snippets.json');
const blocked = tmp.get_child('blocked');
const cancellable = new Gio.Cancellable();
try {
    assert((await loadSnippets(file, cancellable)).length === 0, 'missing file loads as an empty list');
    await saveSnippets(file, [original], cancellable);
    const mode = () => file.query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null)
        .get_attribute_uint32('unix::mode') & 0o777;
    assert(mode() === 0o600, 'new file is private');
    file.set_attribute_uint32('unix::mode', 0o644, Gio.FileQueryInfoFlags.NONE, null);
    await saveSnippets(file, edited, cancellable);
    assert(mode() === 0o600 && json(await loadSnippets(file, cancellable)) === json(edited),
        'atomic replacement leaves a private file with the new order');
    GLib.file_set_contents(file.get_path(), '{invalid');
    await rejects(() => loadSnippets(file, cancellable), 'report an unreadable file to the caller');
    assert(new TextDecoder().decode(file.load_contents(null)[1]) === '{invalid',
        'a failed read keeps the bad file unchanged');
    GLib.file_set_contents(blocked.get_path(), 'file');
    await rejects(() => saveSnippets(blocked.get_child('snippets.json'), [original], cancellable),
        'report a save failure for a path with a non-directory parent');
    await saveSnippets(file, [original], cancellable);
    cancellable.cancel();
    await rejects(() => saveSnippets(file, [], cancellable), 'cancelled writes reject');
    assert(json(await loadSnippets(file, null)) === json([original]), 'cancelled write keeps the previous file');
} finally {
    for (const entry of [blocked, file, folder, tmp]) {
        if (entry.query_exists(null))
            entry.delete(null);
    }
}
print(`PASS: ${checks} snippets checks for parsing, limits, ranking and private async storage`);

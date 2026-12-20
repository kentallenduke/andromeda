// Run without a display or session bus: gjs -m tools/quick-insert-test.js
import {fold, searchWords, startsWords} from '../lib/quickInsertSources.js';

let checks = 0;
function assert(condition, message) {
    if (!condition)
        throw new Error(message);
    checks++;
}

for (const [query, words] of [['report 2026', 'report 2026'], ['main.js', 'main js'], ['foo_bar', 'foo_bar'], ['CAFÉ', 'cafe'],
    ['a" } ; DROP', 'a drop'], ['*?', '']])
    assert(searchWords(fold(query)).join(' ') === words, `file search words for ${query}`);
for (const [query, name, found] of [['q rep', 'Q4 report.pdf', true], ['q rep', 'Liquidity report.pdf', false],
    ['main.js', 'main.js', true], ['foo_bar', 'foo_bar.txt', true], ['private', '_private.txt', true], ['cafe', 'Café.txt', true]])
    assert(startsWords(fold(name), searchWords(fold(query))) === found, `file search: ${query} and ${name}`);
print(`${checks} assertions passed (no display / D-Bus).`);

// Run without a display or session bus: gjs -m tools/quick-insert-test.js
import {fold, searchWords, startsWords} from '../lib/quickInsertSources.js';
import {steadyHeight, steadyTop} from '../lib/rect.js';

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

const sheetArea = {x: 0, y: 32, width: 1512, height: 900};
function layout(placement, height) {
    const total = Math.ceil(steadyHeight(placement, 1, height));
    const top = steadyTop(placement, 1, total, 560);
    return [top, total];
}

const above = {area: sheetArea, y: 900};
assert(layout(above, 330).join() === '562,330' && above.above, 'short sheet opens 8 px above the pointer');
assert(layout(above, 560).join() === '332,560', 'taller list grows up with the same bottom');
assert(layout(above, 330).join() === '332,560', 'short list keeps the taller sheet');
assert(steadyTop(above, 1, 700, 700) === 192, 'editor grows past the planned height');
assert(layout(above, 330).join() === '192,700', 'list after the editor fills down to the pointer');

const middle = {area: sheetArea, y: 500};
assert(layout(middle, 330).join() === '162,330' && middle.above, 'short list fits above when the tallest fits neither side');
assert(layout(middle, 560).join() === '48,560', 'tall list clamps to the top margin');
assert(layout({area: sheetArea, y: 930}, 330).join() === '586,330', 'bottom stays inside the work area margin');

const below = {area: sheetArea, y: 100};
assert(layout(below, 330).join() === '108,330' && !below.above, 'short sheet opens below the pointer');
assert(layout(below, 560).join() === '108,560' && layout(below, 330).join() === '108,330',
    'below the pointer the height follows the list');
const tall = {area: sheetArea, y: 300};
assert(steadyTop(tall, 1, 330, 560) === 308 && steadyTop(tall, 1, 700, 700) === 216 && steadyTop(tall, 1, 330, 560) === 216,
    'a sheet taller than planned moves up to fit, then stays');

const fractional = {area: sheetArea, y: 900};
for (let i = 0; i < 5; i++)
    assert(layout(fractional, 330.25).join() === '561,331', 'rounding up the height once keeps the top steady');
print(`${checks} assertions passed (no display / D-Bus).`);

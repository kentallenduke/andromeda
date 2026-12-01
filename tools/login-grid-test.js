// Run with: gjs -m tools/login-grid-test.js
import {loginBackTarget, loginGridColumns, loginGridGeometry, loginGridKeyTarget, loginGridSlideOffset,
    loginPages, loginRepack} from '../lib/loginGrid.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

for (const scale of [1, 2]) {
    for (const [width, expected] of [[500, 3], [761, 3], [762, 4], [800, 4], [913, 4], [914, 5], [1536, 5]])
        assert(loginGridColumns(width * scale, scale) === expected, `columns at width ${width} and scale ${scale}`);
}

const items14 = Array.from({length: 14}, (_, i) => i);
for (const [columns, sizes] of [[5, [10, 4]], [4, [8, 6]], [3, [6, 6, 2]]]) {
    const pages = loginPages(items14, columns);
    assert(pages.map(page => page.length).join() === sizes.join(), `page sizes with ${columns} columns`);
    assert(pages.flat().join() === items14.join(), 'page order must match stock');
    for (const anchor of [0, 8, 12]) {
        const repacked = loginRepack(items14, columns, 1, anchor);
        assert(repacked.page === Math.floor(anchor / (2 * columns)) && repacked.pages[repacked.page].includes(anchor),
            `anchor ${anchor} stays on the selected page with ${columns} columns`);
    }
    assert(loginRepack(items14, columns, 3, -1).page === pages.length - 1, 'clamp the old page when the anchor is gone');
}

for (const rtl of [false, true]) {
    const direction = rtl ? -1 : 1;
    for (const [from, to, step] of [[0, 1, 1], [2, 1, -1], [0, 2, 0], [3, 0, 0], [1, 1, 0]]) {
        assert(loginGridSlideOffset(from, to, 570, rtl) === step * 570 * direction,
            `page ${from} to ${to} in RTL=${rtl} slides only when adjacent`);
    }
}

for (const [count, expected] of [[0, []], [1, [1]], [3, [3]], [9, [9]], [14, [10, 4]], [21, [10, 10, 1]]]) {
    const items = Array.from({length: count}, (_, i) => i);
    const pages = loginPages(items, 5);
    assert(pages.map(page => page.length).join() === expected.join(), `page sizes for ${count}`);
    assert(pages.flat().join() === items.join(), 'page order must match stock');
    for (const scale of [1, 2]) {
        for (const textScale of [1, 1.5, 2]) {
            for (const rtl of [false, true]) {
                for (const logicalWidth of [700, 800, 1027]) {
                    const width = logicalWidth * scale, height = 671 * scale;
                    const columns = loginGridColumns(width, scale);
                    const many = items.length >= 4;
                    for (const page of loginPages(items, columns)) {
                        const avatar = (many ? 120 : 190) * scale;
                        const heights = page.map((_, i) => avatar + Math.round((24 + i % 2) * scale * textScale));
                        const {bounds, slots} = loginGridGeometry(heights, width, height, scale, many, rtl, columns);
                        const extras = page.map((_, i) => i % columns === 0 ? 8 * scale : 0);
                        const withIndicator = loginGridGeometry(heights, width, height, scale, many, rtl, columns, extras);
                        assert(JSON.stringify(withIndicator.bounds) === JSON.stringify(bounds), 'indicator leaves block bounds unchanged');
                        assert(withIndicator.slots.every((slot, i) => slot.x === slots[i].x && slot.y === slots[i].y &&
                            slot.width === slots[i].width && slot.height === slots[i].height + extras[i]),
                        'indicator extends only its own slot');
                        assert(Math.abs(bounds.y + bounds.height / 2 - height / 2) <= 0.5, 'block center at each scale');
                        const rows = [...new Set(slots.map(slot => slot.y))];
                        assert(rows.length === Math.ceil(page.length / columns), 'row count follows the column count');
                        const first = slots.filter(slot => slot.y === rows[0]);
                        if (rows.length === 2)
                            assert(rows[1] + 5 * scale - rows[0] - Math.max(...first.map(slot => slot.height)) === 32 * scale, 'row gap');
                        assert(rows[0] === bounds.y - 5 * scale, 'center the face rather than the focus ring');
                        for (const y of rows) {
                            const row = slots.filter(slot => slot.y === y);
                            const left = rtl ? row.at(-1) : row[0], right = rtl ? row[0] : row.at(-1);
                            assert(Math.abs((left.x + right.x + right.width) / 2 - width / 2) <= 0.5, 'each row centers');
                            for (const [i, slot] of row.entries()) {
                                assert(slot.width === avatar + 10 * scale, 'slot contains face plus focus ring');
                                if (i)
                                    assert(Math.abs(slot.x - row[i - 1].x) - avatar === (many ? 32 : 48) * scale, 'face gap');
                            }
                        }
                    }
                }
            }
        }
    }
}

for (const [count, columns, moves] of [
    [1, 5, [[0, 0, 'left', null], [0, 0, 'right', null], [0, 0, 'down', null]]],
    [3, 5, [[0, 0, 'right', [0, 1]], [0, 2, 'right', null], [0, 1, 'up', null]]],
    [4, 3, [[0, 2, 'right', [0, 3]], [0, 0, 'down', [0, 3]], [0, 1, 'down', null]]],
    [6, 5, [[0, 4, 'right', [0, 5]], [0, 5, 'left', [0, 4]], [0, 1, 'down', null], [0, 5, 'up', [0, 0]]]],
    [10, 5, [[0, 9, 'right', null], [0, 0, 'left', null], [0, 4, 'down', [0, 9]], [0, 9, 'down', null]]],
    [14, 5, [[0, 4, 'right', [0, 5]], [0, 5, 'left', [0, 4]], [0, 9, 'right', [1, 0]],
        [1, 0, 'left', [0, 9]], [1, 3, 'right', null], [1, 0, 'up', null], [1, 0, 'down', null]]],
    [14, 4, [[0, 3, 'right', [0, 4]], [0, 3, 'down', [0, 7]], [0, 7, 'right', [1, 0]], [1, 2, 'down', null]]],
]) {
    const pages = loginPages(items14.slice(0, count), columns);
    for (const [page, index, direction, expected] of moves) {
        for (const rtl of [false, true]) {
            const key = rtl && direction === 'left' ? 'right' : rtl && direction === 'right' ? 'left' : direction;
            const actual = loginGridKeyTarget(pages, page, index, columns, key, rtl);
            assert(actual?.join() === expected?.join(), `${count} users at ${page},${index}: ${key} in RTL=${rtl}`);
        }
    }
}

for (const [page, several, selected, expected] of [
    ['curtain', true, false, null],
    ['users', true, false, 'curtain'],
    ['bouncer', true, true, 'reverse'], // Listed account still in the grid
    ['bouncer', true, false, 'users'], // Either Other user step, or selected account removed
    ['bouncer', false, true, 'curtain'], // One listed account
    ['bouncer', false, false, 'curtain'], // Disabled or empty list
])
    assert(loginBackTarget(page, several, selected) === expected, `Back from ${page}, several=${several}, selected=${selected}`);

print('Login grid: width, page splits, centering, gaps, scales, slides, keyboard targets in LTR/RTL, and Back targets PASS');

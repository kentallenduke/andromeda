// Run with: gjs -m tools/login-grid-test.js
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';

import {loginBackTarget, loginGridColumns, loginGridFitsWide, loginGridGeometry, loginGridKeyTarget, loginGridMetrics,
    loginGridSlideOffset, loginGridSwipeOffset, loginGridSwipePoints, loginPages, loginRepack, loginSharedRows,
    PAGE_ARROW_SIZE} from '../lib/loginGrid.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

assert(!loginGridFitsWide({width: 1920, height: 1080}, 2), '1920x1080 at scale 2 uses the compact grid');
assert(loginGridFitsWide({width: 2560, height: 1440}, 1), '2560x1440 at scale 1 uses the wide grid');
assert(!loginGridFitsWide({width: 3200, height: 1799}, 2), 'wide grid requires enough height at scale 2');
assert(!loginGridFitsWide({width: 3199, height: 1800}, 2), 'wide grid requires enough width at scale 2');
assert(loginGridFitsWide({width: 3200, height: 1800}, 2), 'wide grid accepts both thresholds at scale 2');

for (const scale of [1, 2]) {
    for (const [width, expected] of [[500, 3], [761, 3], [762, 4], [800, 4], [913, 4], [914, 5], [1536, 5]])
        assert(loginGridColumns(width * scale, scale, false) === expected, `sheet columns at width ${width} and scale ${scale}`);
    for (const width of [800, 1600, 2560])
        assert(loginGridColumns(width * scale, scale, true) === 5, `wide columns at width ${width} and scale ${scale}`);
}

const modes = [
    {wide: false, widths: [700, 800, 1027], small: [200, 38], many: [130, 22], rowGap: 32, arrowGap: 24, dotsGap: 24, dotSpacing: 8},
    {wide: true, widths: [1600, 2560], small: [280, 40], many: [200, 40], rowGap: 48, arrowGap: 40, dotsGap: 40, dotSpacing: 12},
];
for (const {wide, small, many, rowGap, arrowGap, dotsGap, dotSpacing} of modes) {
    for (const [isMany, [slot, gap]] of [[false, small], [true, many]]) {
        const expected = {slot, gap, rowGap, arrowGap, arrowMargin: 24, dotsGap, dotSpacing};
        const metrics = loginGridMetrics(isMany, wide);
        assert(Object.entries(expected).every(([key, value]) => metrics[key] === value),
            `grid metrics for many=${isMany}, wide=${wide}`);
    }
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
    const width = 570;
    assert(Math.round(loginGridSwipeOffset(1, 1.6, width, rtl)) === -342 * direction,
        `a forward swipe follows the drag in RTL=${rtl}`);
    assert(loginGridSwipeOffset(1, 0.75, width, rtl) === 142.5 * direction,
        `a backward swipe follows the drag in RTL=${rtl}`);
    assert(loginGridSwipeOffset(1, 1, width, rtl) === 0, `a cancelled swipe returns to its origin in RTL=${rtl}`);
}

const swipePages = loginPages(Array.from({length: 32}, (_, i) => i), 5);
assert(loginGridSwipePoints(swipePages, 0).join() === '0,1', 'the first page cannot swipe backward');
assert(loginGridSwipePoints(swipePages, 1).join() === '0,1,2', 'a swipe can only reach the immediate neighbors');
assert(loginGridSwipePoints(swipePages, 3).join() === '2,3', 'the last page cannot swipe forward');
assert(loginGridSwipePoints([[0], []], 0).join() === '0', 'an emptied page is not a swipe target');

for (const [count, expected] of [[0, []], [1, [1]], [3, [3]], [9, [9]], [14, [10, 4]], [21, [10, 10, 1]]]) {
    const items = Array.from({length: count}, (_, i) => i);
    const pages = loginPages(items, 5);
    assert(pages.map(page => page.length).join() === expected.join(), `page sizes for ${count}`);
    assert(pages.flat().join() === items.join(), 'page order must match stock');
    for (const mode of modes) {
        for (const scale of [1, 2])
            for (const textScale of [1, 1.5, 2])
                for (const rtl of [false, true])
                    for (const logicalWidth of mode.widths)
                        for (const page of loginPages(items, loginGridColumns(logicalWidth * scale, scale, mode.wide)))
                            checkGeometry(page, count, logicalWidth, scale, textScale, rtl, mode);
    }
}

function checkGeometry(page, count, logicalWidth, scale, textScale, rtl, mode) {
    const many = count >= 4;
    const metrics = loginGridMetrics(many, mode.wide);
    const [slotWidth, gap] = many ? mode.many : mode.small;
    const width = logicalWidth * scale, height = (mode.wide ? 901 : 671) * scale;
    const columns = loginGridColumns(width, scale, mode.wide);
    const avatar = many ? 120 : 190;
    const heights = page.map((_, i) => avatar * scale + Math.round((i === 0 ? 48 : 24) * scale * textScale));
    const {bounds, slots} = loginGridGeometry(heights, width, height, scale, metrics, rtl, columns);
    const extras = page.map((_, i) => i % columns === 0 ? 8 * scale : 0);
    const withIndicator = loginGridGeometry(heights, width, height, scale, metrics, rtl, columns, extras);
    assert(JSON.stringify(withIndicator.bounds) === JSON.stringify(bounds), 'indicator leaves block bounds unchanged');
    assert(withIndicator.slots.every((slot, i) => slot.x === slots[i].x && slot.y === slots[i].y &&
        slot.width === slots[i].width && slot.height === slots[i].height + extras[i]),
    'indicator extends only its own slot');
    assert(Math.abs(bounds.y + bounds.height / 2 - height / 2) <= 0.5 &&
        Math.abs(bounds.x + bounds.width / 2 - width / 2) <= 0.5, 'block center at each scale');
    const rows = [...new Set(slots.map(slot => slot.y))];
    assert(rows.length === Math.ceil(page.length / columns), 'row count follows the column count');
    if (rows.length === 2) {
        const first = slots.filter(slot => slot.y === rows[0]);
        assert(rows[1] + 5 * scale - rows[0] - Math.max(...first.map(slot => slot.height)) === mode.rowGap * scale, 'row gap');
    }
    assert(rows[0] === bounds.y - 5 * scale, 'center the face rather than the focus ring');
    for (const y of rows) {
        const row = slots.filter(slot => slot.y === y);
        const left = rtl ? row.at(-1) : row[0], right = rtl ? row[0] : row.at(-1);
        assert(Math.abs((left.x + right.x + right.width) / 2 - width / 2) <= 0.5, 'each row centers');
        for (const [i, slot] of row.entries()) {
            assert(slot.width === slotWidth * scale, 'slot width follows the layout mode');
            if (i) {
                const step = (slot.x - row[i - 1].x) * (rtl ? -1 : 1);
                assert(step - avatar * scale === (slotWidth + gap - avatar) * scale, 'face gap and reading order');
            }
        }
    }
}

for (const {wide} of modes) {
    const metrics = loginGridMetrics(true, wide);
    for (const scale of [1, 2]) {
        for (const rtl of [false, true]) {
            const columns = 5;
            const width = 1601 * scale, height = 901 * scale;
            const pages = [
                [165, 152, 152, 152, 152, 152, 152, 152, 152, 152],
                [146, 146, 146, 146, 146, 146, 146, 193, 146, 146],
                [175, 150, 150],
            ].map(page => page.map(h => h * scale));
            const sharedRows = loginSharedRows(pages, columns);
            const sharedHeight = (175 + 193 + metrics.rowGap - 10) * scale;
            const sharedWidth = (columns * metrics.slot + (columns - 1) * metrics.gap) * scale;
            const top = Math.round((height - sharedHeight) / 2);
            const expectedArrowY = Math.round(top + (sharedHeight - PAGE_ARROW_SIZE * scale) / 2);
            const expectedDotsY = top + sharedHeight + metrics.dotsGap * scale;
            for (const [i, page] of pages.entries()) {
                const extras = page.map((_, j) => j === 0 ? 8 * scale : 0);
                const {bounds, slots} = loginGridGeometry(page, width, height, scale, metrics, rtl, columns,
                    extras, sharedRows);
                assert(bounds.width === sharedWidth && bounds.height === sharedHeight &&
                    bounds.x === Math.round((width - sharedWidth) / 2), 'the shared block uses the widest and tallest rows');
                assert(Math.round(bounds.y + (bounds.height - PAGE_ARROW_SIZE * scale) / 2) === expectedArrowY &&
                    bounds.y + bounds.height + metrics.dotsGap * scale === expectedDotsY,
                'arrows and dots stay at the same y on every page');
                if (i < 2) {
                    assert(slots[0].y === top - 5 * scale && slots[columns].y === top + (175 + metrics.rowGap - 10) * scale,
                        'both full pages use the shared row tops');
                } else {
                    const rowTop = slots[0].y + 5 * scale;
                    const rowBottom = slots[0].y + Math.max(...page);
                    assert(Math.abs((rowTop + rowBottom) / 2 - (top + sharedHeight / 2)) <= 0.5,
                        'the short page centers in the shared block');
                    const left = rtl ? slots.at(-1) : slots[0], right = rtl ? slots[0] : slots.at(-1);
                    assert(Math.abs((left.x + right.x + right.width) / 2 - width / 2) <= 0.5,
                        'the short row centers horizontally on its own');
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

// Use the real Pango height calculation without loading St or starting Shell.
const layoutFile = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
    .resolve_relative_path('lib/textLayout.js');
const layoutSource = new TextDecoder().decode(layoutFile.load_contents(null)[1]);
const heightSource = layoutSource.split('export function wholeLineHeight')[1].split('export const TextRow')[0];
const wholeLineHeight = new Function('Pango', `return function wholeLineHeight${heightSource}`)(Pango);
const name = 'ኃይለ ሥላሴ ተፈሪ መኮንን ወልደ ሚካኤል';
const context = PangoCairo.FontMap.get_default().create_context();
const font = Pango.FontDescription.from_string('Adwaita Sans');
font.set_absolute_size(15 * 96 / 72 * 1.5 * Pango.SCALE);
const width = 130;
for (const scale of [1, 2]) {
    const createLayout = text => {
        const layout = Pango.Layout.new(context);
        layout.set_text(text, -1);
        return layout;
    };
    const label = {text: name, get_theme_node: () => ({get_font: () => font}),
        clutter_text: {get_resource_scale: () => scale, create_pango_layout: createLayout}};
    const height = wholeLineHeight(label, width, Infinity, 2, Pango.WrapMode.WORD_CHAR, Pango.EllipsizeMode.END);
    assert(wholeLineHeight(label, width, height, 2, Pango.WrapMode.WORD_CHAR, Pango.EllipsizeMode.END) === height,
        'the preferred height fits the allocation budget');

    // ClutterText uses the allocated size in render pixels for wrap + ellipsis.
    const painted = createLayout(name);
    const attrs = new Pango.AttrList();
    attrs.insert(Pango.attr_scale_new(scale));
    painted.set_attributes(attrs);
    painted.set_font_description(font);
    painted.set_wrap(Pango.WrapMode.WORD_CHAR);
    painted.set_ellipsize(Pango.EllipsizeMode.END);
    painted.set_width(Math.round(width * scale) * Pango.SCALE);
    painted.set_height(Math.round(height * scale) * Pango.SCALE);
    assert(painted.get_line_count() === 2 && painted.is_ellipsized(),
        `Ethiopic name paints two lines at ${width} px, text scale 1.5 and resource scale ${scale} (height ${height})`);
    const [ink, logical] = painted.get_extents();
    assert(Math.max(ink.y + ink.height, logical.y + logical.height) <= painted.get_height(),
        'both lines fit inside the allocated height');
}

print('Login grid: geometry, paging, navigation, Back targets and tall-script wrapping PASS');

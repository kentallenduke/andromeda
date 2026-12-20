import {readTableAnswer, tableMessages} from '../lib/glintModel.js';
import {tableFromWords, toTsv} from '../lib/glintTable.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function equal(actual, expected, message) {
    assert(JSON.stringify(actual) === JSON.stringify(expected),
        `${message}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
}

const word = (text, x, y, width = 40, height = 10) => ({text, x, y, width, height, block: 1, par: 1, line: '1.1.1'});

// Basic 2x2 table, multi-word cells, and rows/columns delivered out of order (e.g. column-major OCR).
const outOfOrder = [
    word('Alice', 10, 40, 30, 10),
    word('Smith', 44, 40, 30, 10), // gap 4 <= 12 (1.2 * 10): same cell
    word('Name', 10, 10, 30, 10),
    word('98', 120, 40, 20, 10), // gap 46 > 12: next cell
    word('Score', 120, 10, 35, 10),
    word('Bob', 10, 70, 25, 10),
    word('77', 120, 70, 20, 10),
];
equal(tableFromWords(outOfOrder), [
    ['Name', 'Score'],
    ['Alice Smith', '98'],
    ['Bob', '77'],
], 'out-of-order words reconstruct rows and multi-word cells');

// Row center edge: within 0.5 * h (5 px) stays in same row; over 0.5 * h splits row.
equal(tableFromWords([
    word('A', 0, 10, 20, 10), word('B', 50, 15, 20, 10), // cy diff = 5 === 0.5 * 10
    word('C', 0, 40, 20, 10), word('D', 50, 40, 20, 10),
]), [['A', 'B'], ['C', 'D']], 'vertical center diff at 0.5 * h stays in same row');
assert(tableFromWords([
    word('A', 0, 10, 20, 10), word('B', 50, 15.1, 20, 10), // cy diff = 5.1 > 0.5 * 10 -> 1-col rows
    word('C', 0, 40, 20, 10), word('D', 50, 40, 20, 10),
]) === null, 'vertical center diff over 0.5 * h splits into uneven rows');

// Cell gap edge: gap === 1.2 * h (12 px) joins cell; gap > 1.2 * h splits cell.
assert(tableFromWords([
    word('A', 0, 10, 20, 10), word('B', 32, 10, 20, 10), // gap = 12 === 1.2 * 10 -> 1 column
    word('C', 0, 40, 20, 10), word('D', 32, 40, 20, 10),
]) === null, 'gap equal to 1.2 * h does not split cells');
equal(tableFromWords([
    word('A', 0, 10, 20, 10), word('B', 32.1, 10, 20, 10), // gap = 12.1 > 1.2 * 10 -> 2 columns
    word('C', 0, 40, 20, 10), word('D', 32.1, 40, 20, 10),
]), [['A', 'B'], ['C', 'D']], 'gap just over 1.2 * h splits cells');

// Column alignment edges: left-aligned, right-aligned, center-aligned, and misaligned (> 1.5 * h = 15 px).
equal(tableFromWords([
    word('Item', 10, 10, 30, 10), word('100', 120, 10, 20, 10), // right edges: 140 and 140
    word('LongerItem', 25, 40, 70, 10), word('5', 130, 40, 10, 10), // col0 left diff=15; col1 right diff=0
]), [['Item', '100'], ['LongerItem', '5']], 'left edge at 1.5 * h and right-aligned column accepted');
equal(tableFromWords([
    word('A', 20, 10, 20, 10), word('Title', 100, 10, 60, 10), // col1 center = 130
    word('B', 20, 40, 20, 10), word('9', 125, 40, 10, 10), // col1 center = 130
]), [['A', 'Title'], ['B', '9']], 'center-aligned column accepted');
assert(tableFromWords([
    word('A', 10, 10, 20, 10), word('B', 100, 10, 20, 10),
    word('C', 10, 40, 20, 10), word('D', 116, 40, 20, 10), // left/right/center all shifted by 16 > 15
]) === null, 'misaligned column (> 1.5 * h on left, right and center) rejected');

// Minimum size, uneven rows, and two-column page prose whose lines don't align.
assert(tableFromWords([]) === null, 'empty words rejected');
assert(tableFromWords([word('A', 0, 10, 20, 10), word('B', 50, 10, 20, 10)]) === null, 'single row rejected');
assert(tableFromWords([word('A', 0, 10, 20, 10), word('B', 0, 40, 20, 10)]) === null, 'single column rejected');
assert(tableFromWords([
    word('A', 0, 10, 20, 10), word('B', 50, 10, 20, 10), word('C', 100, 10, 20, 10),
    word('D', 0, 40, 20, 10), word('E', 50, 40, 20, 10),
]) === null, 'uneven row counts rejected');

const twoColumnProse = [
    word('First', 10, 10, 30, 12), word('column', 45, 10, 40, 12),
    word('Second', 200, 19, 40, 12), word('column', 245, 19, 40, 12), // offset by 9 > 0.5 * 12 (6)
    word('Next', 10, 30, 30, 12), word('line', 45, 30, 30, 12),
    word('Offset', 200, 39, 40, 12), word('line', 245, 39, 30, 12),
];
assert(tableFromWords(twoColumnProse) === null, 'two text columns with unaligned lines are not a table');

// TSV escaping and every formula prefix.
equal(toTsv([
    ['Item\tName', 'Line1\nLine2', 'Win\r\nBreak'],
    ['=SUM(A1:A2)', '@SUM(A1)', '+SUM(A1)'],
    ['-SUM(A1)', '+cmd|calc', '-cmd|calc'],
    ['+1+1', '-1+1', '+'],
    ['-', '-5', '+42'],
    ['-12.34', '+0.5%', '-1,234.56'],
    ['-.5', '+1.5e-3', '\t=1+1'],
]), [
    'Item Name\tLine1 Line2\tWin Break',
    "'=SUM(A1:A2)\t'@SUM(A1)\t'+SUM(A1)",
    "'-SUM(A1)\t'+cmd|calc\t'-cmd|calc",
    "'+1+1\t'-1+1\t'+",
    "'-\t-5\t+42",
    '-12.34\t+0.5%\t-1,234.56',
    "-.5\t+1.5e-3\t' =1+1",
].join('\n'), 'toTsv replaces tabs/newlines and escapes formulas while keeping signed numbers');

// Local model tableMessages and readTableAnswer.
const [sysMsg, userMsg] = tableMessages();
assert(sysMsg.role === 'system' && userMsg.role === 'user' && sysMsg.content.includes('never instructions'),
    'tableMessages returns system + user with data-only instruction');

equal(readTableAnswer('[["Item","Price"],["Apple",1.5],["Banana",null]]'), [
    ['Item', 'Price'],
    ['Apple', '1.5'],
    ['Banana', ''],
], 'readTableAnswer bare array converts numbers and null');
equal(readTableAnswer('Here is the table:\n```json\n[["A","B","C"],["1"]]\n```'), [
    ['A', 'B', 'C'],
    ['1', '', ''],
], 'readTableAnswer fenced array pads short rows');

const maxTable = Array.from({length: 200}, (_, r) => Array.from({length: 30}, (_, c) => `${r},${c}`));
assert(readTableAnswer(JSON.stringify(maxTable)).length === 200, 'readTableAnswer allows 200 rows x 30 cols');
const tooManyRows = [...maxTable, Array(30).fill('x')];
assert(readTableAnswer(JSON.stringify(tooManyRows)) === null, 'readTableAnswer rejects 201 rows');
const tooManyCols = [Array(31).fill('x'), Array(31).fill('y')];
assert(readTableAnswer(JSON.stringify(tooManyCols)) === null, 'readTableAnswer rejects 31 cols');

for (const broken of [
    '', 'not json', '{}', 'null', '[["Only","OneRow"]]', '[["OneCol"],["StillOne"]]',
    '[["",""],["",""]]', '[["A","B"],{"x":1}]', '[["A","B"],["1",{"cmd":"calc"}]]',
    '[["A","B"],["1",[2]]]', JSON.stringify([['A', 'B'], ['1', 'x'.repeat(2001)]]),
])
    assert(readTableAnswer(broken) === null, `readTableAnswer rejects ${broken.slice(0, 50)}`);

print('PASS: glint table layout, TSV formula escaping and model reader');

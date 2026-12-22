// Run without a display or session bus: gjs -m tools/drawer-calculator-test.js
import {calculate, formatNumber, spokenMath, UNITS} from '../lib/drawerCalculator.js';

let checks = 0;
function equal(actual, expected, label) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    checks++;
}

function approx(actual, expected, label, tolerance = 1e-9) {
    if (typeof actual !== 'number' || Math.abs(actual - expected) > tolerance)
        throw new Error(`${label}: expected ~${expected}, got ${actual}`);
    checks++;
}

// UNITS export structure and order.
equal(Object.keys(UNITS), ['length', 'weight', 'volume', 'temperature', 'speed', 'data', 'time'], 'quantity order');
equal(UNITS.length.map(u => u.id), ['m', 'cm', 'mm', 'km', 'in', 'ft', 'yd', 'mi'], 'length unit order');
equal(UNITS.weight.map(u => u.id), ['kg', 'g', 'lb', 'oz', 'st'], 'weight unit order');
equal(UNITS.volume.map(u => u.id), ['l', 'ml', 'gal', 'qt', 'cup', 'floz'], 'volume unit order');
equal(UNITS.temperature.map(u => u.id), ['c', 'f', 'k'], 'temperature unit order');
equal(UNITS.speed.map(u => u.id), ['kmh', 'mph', 'ms', 'kn'], 'speed unit order');
equal(UNITS.data.map(u => u.id), ['B', 'kB', 'MB', 'GB', 'TB', 'bit'], 'data unit order');
equal(UNITS.time.map(u => u.id), ['s', 'min', 'h', 'day', 'week'], 'time unit order');

// Spec examples.
equal(calculate('15% of 240'), {kind: 'math', expression: '15% of 240', value: 36, text: '36'}, '15% of 240');
equal(calculate('2^10'), {kind: 'math', expression: '2^10', value: 1024, text: '1,024'}, '2^10');

const oneThird = calculate('1/3');
equal(oneThird.kind, 'math', '1/3 kind');
equal(oneThird.expression, '1÷3', '1/3 expression');
approx(oneThird.value, 1 / 3, '1/3 value');
equal(oneThird.text, '0.3333333333', '1/3 text');

const fiveFeet = calculate('5 ft in cm');
equal(fiveFeet.kind, 'units', '5 ft in cm kind');
equal(fiveFeet.amount, 5, '5 ft in cm amount');
equal(fiveFeet.from, {id: 'ft', symbol: 'ft', name: 'foot'}, '5 ft in cm from');
equal(fiveFeet.to, {id: 'cm', symbol: 'cm', name: 'centimeter'}, '5 ft in cm to');
approx(fiveFeet.value, 152.4, '5 ft in cm value');
equal(fiveFeet.text, '152.4 cm', '5 ft in cm text');
equal(fiveFeet.others, ['1.524 m', '60 in', '1.667 yd'], '5 ft in cm others in table order');

const hundredF = calculate('100 f to c');
equal(hundredF.kind, 'units', '100 f to c kind');
equal(hundredF.amount, 100, '100 f to c amount');
equal(hundredF.from, {id: 'f', symbol: '°F', name: 'fahrenheit'}, '100 f to c from');
equal(hundredF.to, {id: 'c', symbol: '°C', name: 'celsius'}, '100 f to c to');
approx(hundredF.value, 340 / 9, '100 f to c value');
equal(hundredF.text, '37.7778 °C', '100 f to c text');
equal(hundredF.others, ['310.928 K'], '100 f to c others');

const dataSpec = calculate('1.5 GB in MB');
equal(dataSpec.kind, 'units', '1.5 GB in MB kind');
equal(dataSpec.amount, 1.5, '1.5 GB in MB amount');
equal(dataSpec.from, {id: 'GB', symbol: 'GB', name: 'gigabyte'}, '1.5 GB in MB from');
equal(dataSpec.to, {id: 'MB', symbol: 'MB', name: 'megabyte'}, '1.5 GB in MB to');
equal(dataSpec.value, 1500, '1.5 GB in MB value');
equal(dataSpec.text, '1,500 MB', '1.5 GB in MB text');

// Required nulls and invalid inputs.
for (const query of [
    '2026', '3.14', '-5', '−5', '(-5)', 'pi', 'e', '=2026',
    '12/21/2026', '2026/12/21', '1.2.3', '2026-12-21', '555-123-4567', '1-800-555-1234',
    '0x10', '1/0', '0/0', 'sqrt(-1)', 'ln(0)', '10^1000',
    '(1/0)^0', '()^0', 'sqrt(-1)^0', '(10^1000)^0',
    '2026−12−21', '555−123−4567',
    `${'('.repeat(101)}1+1${')'.repeat(101)}`,
    `${'('.repeat(1000)}1+1${')'.repeat(1000)}`,
    '5 kg in m', 'hello', 'sqrt(', 'sqrt()', '2 +', '(2 + 3', '2 + 3)',
    '1,23 + 1', '1,2345 + 1', '15 of 240', '15% of', 'of 240',
    '5 ft in', '', '   ', null, undefined,
])
    equal(calculate(query), null, `null for ${JSON.stringify(query)}`);

// Precedence, brackets, symbols, x, percentages, functions, constants, thousands, leading =.
for (const [query, expectedValue, expectedText, expectedExpr] of [
    ['2+3*4', 14, '14', '2+3×4'],
    ['-2^2', -4, '−4', '−2^2'],
    ['(-2)^2', 4, '4', '(−2)^2'],
    ['2^3^2', 512, '512', '2^3^2'],
    ['2^-3', 0.125, '0.125', '2^−3'],
    ['(2 + 3) * 4', 20, '20', '(2 + 3) × 4'],
    ['((1+2)*(3+4))', 21, '21', '((1+2)×(3+4))'],
    ['6 × 7', 42, '42', '6 × 7'],
    ['15 ÷ 3', 5, '5', '15 ÷ 3'],
    ['10 − 3', 7, '7', '10 − 3'],
    ['3 x 4', 12, '12', '3 × 4'],
    ['3 X 4', 12, '12', '3 × 4'],
    ['3x4', 12, '12', '3×4'],
    ['2 x -3', -6, '−6', '2 × −3'],
    ['50% x 4', 2, '2', '50% × 4'],
    [`${'('.repeat(100)}1+1${')'.repeat(100)}`, 2, '2', `${'('.repeat(100)}1+1${')'.repeat(100)}`],
    ['200 + 10%', 220, '220', '200 + 10%'],
    ['200 - 10%', 180, '180', '200 − 10%'],
    ['50%', 0.5, '0.5', '50%'],
    ['15% OF 240', 36, '36', '15% OF 240'],
    ['sqrt(16)', 4, '4', 'sqrt(16)'],
    ['SQRT(16)', 4, '4', 'SQRT(16)'],
    ['sin(pi/2)', 1, '1', 'sin(pi÷2)'],
    ['cos(0)', 1, '1', 'cos(0)'],
    ['tan(0)', 0, '0', 'tan(0)'],
    ['log(1000)', 3, '3', 'log(1000)'],
    ['ln(e)', 1, '1', 'ln(e)'],
    ['abs(-3)', 3, '3', 'abs(−3)'],
    ['round(2.5)', 3, '3', 'round(2.5)'],
    ['1,234 + 1', 1235, '1,235', '1,234 + 1'],
    ['.5 + .5', 1, '1', '.5 + .5'],
    ['1e3 + 1', 1001, '1,001', '1e3 + 1'],
    ['=2+2', 4, '4', '2+2'],
    ['=  10  -  3  ', 7, '7', '10 − 3'],
    ['10 - 3 - 2', 5, '5', '10 − 3 − 2'],
    ['10-3', 7, '7', '10−3'],
]) {
    const result = calculate(query);
    equal(result?.kind, 'math', `${query} kind`);
    approx(result?.value, expectedValue, `${query} value`);
    equal(result?.text, expectedText, `${query} text`);
    equal(result?.expression, expectedExpr, `${query} expression`);
}

const twoPi = calculate('2 * π');
approx(twoPi?.value, 2 * Math.PI, '2 * π value');
equal(twoPi?.text, '6.283185307', '2 * π text');

const twoUpperPi = calculate('2 * Π');
approx(twoUpperPi?.value, 2 * Math.PI, '2 * Π value');
equal(twoUpperPi?.text, '6.283185307', '2 * Π text');
equal(twoUpperPi?.expression, '2 × Π', '2 * Π expression');

// Default target for every quantity.
for (const [query, targetId, expectedText] of [
    ['3.048 m', 'ft', '10 ft'],
    ['304.8 cm', 'ft', '10 ft'],
    ['10 ft', 'm', '3.048 m'],
    ['10 kg', 'lb', '22.0462 lb'],
    ['10 lb', 'kg', '4.5359 kg'],
    ['3.785411784 l', 'gal', '1 gal'],
    ['1 gal', 'l', '3.7854 l'],
    ['0 °C', 'f', '32 °F'],
    ['32 °F', 'c', '0 °C'],
    ['300 K', 'c', '26.85 °C'],
    ['160.9344 km/h', 'mph', '100 mph'],
    ['100 mph', 'kmh', '160.9344 km/h'],
    ['10 m/s', 'mph', '22.3694 mph'],
    ['10 kn', 'kmh', '18.52 km/h'],
    ['1500 MB', 'GB', '1.5 GB'],
    ['500 MB', 'kB', '500,000 kB'],
    ['2 TB', 'GB', '2,000 GB'],
    ['8 b', 'B', '1 B'],
    ['4 b', 'B', '0.5 B'],
    ['120 s', 'min', '2 min'],
    ['30 s', 'min', '0.5 min'],
    ['90 min', 'h', '1.5 h'],
    ['30 min', 's', '1,800 s'],
    ['48 h', 'day', '2 d'],
    ['14 d', 'week', '2 wk'],
    ['2 weeks', 'day', '14 d'],
]) {
    const result = calculate(query);
    equal(result?.kind, 'units', `${query} kind`);
    equal(result?.to.id, targetId, `${query} default target`);
    equal(result?.text, expectedText, `${query} text`);
}

// Plural, case, spelling, symbol variants, mb = MB, °C/C/celsius, 5' and 12".
for (const [query, expectedText] of [
    ['5 feet in centimeters', '152.4 cm'],
    ['2 METRES to INCHES', '78.7402 in'],
    ['10 Pounds as Kilograms', '4.5359 kg'],
    ['16 ounces to pound', '1 lb'],
    ['2 stones in pounds', '28 lb'],
    ['1 cup in ml', '236.5882 ml'],
    ['4 quarts to gallons', '1 gal'],
    ['8 fluid ounces in cups', '1 cup'],
    ['500 mL in L', '0.5 l'],
    ['100 KPH in MPH', '62.1371 mph'],
    ['1 KB in bytes', '1,000 B'],
    ['1 MB in kB', '1,000 kB'],
    ['1.5 gb in mb', '1,500 MB'],
    ['1 Mb in kb', '1,000 kB'],
    ['10 mb in kb', '10,000 kB'],
    ['1 B in b', '8 b'],
    ['8 bits in B', '1 B'],
    ['1,500 MB in GB', '1.5 GB'],
    ['100 °C to °F', '212 °F'],
    ['100 C to F', '212 °F'],
    ['100 celsius to fahrenheit', '212 °F'],
    ['100°C', '212 °F'],
    ['-40 c to f', '−40 °F'],
    ["5'", '1.524 m'],
    ['12"', '0.3048 m'],
    ["5' in cm", '152.4 cm'],
    ['12" to ft', '1 ft'],
    ['12 in in cm', '30.48 cm'],
    ['5 ft in in', '60 in'],
    ['1 mm in km', '0.000001 km'],
    ['1.5 GB in TB', '0.0015 TB'],
    ['1 mm in mi', '6.214e-7 mi'],
]) {
    const result = calculate(query);
    equal(result?.kind, 'units', `${query} kind`);
    equal(result?.text, expectedText, `${query} text`);
}

const hugeData = calculate('1e300 TB in GB');
equal(hugeData?.kind, 'units', '1e300 TB in GB kind');
equal(hugeData?.value, 1e303, '1e300 TB in GB value');
equal(hugeData?.text, '1e303 GB', '1e300 TB in GB text');
equal(hugeData?.others, ['1e306 MB'], '1e300 TB in GB omits non-finite others');

const hugeTemp = calculate('1e308 c in k');
equal(hugeTemp?.kind, 'units', '1e308 c in k kind');
equal(hugeTemp?.text, '1e308 K', '1e308 c in k text');
equal(hugeTemp?.others, [], '1e308 c in k omits non-finite °F');

// formatNumber formatting rules.
for (const [value, expected] of [
    [0, '0'],
    [-0, '0'],
    [36, '36'],
    [-42, '−42'],
    [1024, '1,024'],
    [-1234.5, '−1,234.5'],
    [1.5000, '1.5'],
    [0.1 + 0.2, '0.3'],
    [1 / 3, '0.3333333333'],
    [1e-6, '0.000001'],
    [9.9999999999e-7, '1e-6'],
    [9.99e-7, '9.99e-7'],
    [1.5e-7, '1.5e-7'],
    [-1.5e-7, '−1.5e-7'],
    [1e14, '100,000,000,000,000'],
    [999999999999999, '1,000,000,000,000,000'],
    [1e15, '1e15'],
    [1.5e15, '1.5e15'],
    [-2.5e16, '−2.5e16'],
    [NaN, ''],
    [Infinity, ''],
])
    equal(formatNumber(value), expected, `formatNumber(${value})`);

// Spec 159 Section A: spoken math, leading cues, trailing punctuation, trailing =.
for (const [query, expectedExpr, expectedValue, expectedText] of [
    ['6 plus 3', '6 + 3', 9, '9'],
    ['what is 6 plus 3?', '6 + 3', 9, '9'],
    ["what's six minus three!", '6 − 3', 3, '3'],
    ['whats seven times eight.', '7 × 8', 56, '56'],
    ['how much is 12 multiplied by 4,', '12 × 4', 48, '48'],
    ['calculate twenty divided by four', '20 ÷ 4', 5, '5'],
    ['fifteen over three', '15 ÷ 3', 5, '5'],
    ['2 to the power of 10', '2^10', 1024, '1,024'],
    ['five squared', '5^2', 25, '25'],
    ['two cubed', '2^3', 8, '8'],
    ['three squared plus four squared', '3^2 + 4^2', 25, '25'],
    ['fifty percent', '50%', 0.5, '0.5'],
    ['twenty per cent', '20%', 0.2, '0.2'],
    ['15 percent of 240', '15% of 240', 36, '36'],
    ['fifteen per cent of two hundred and forty', '15% of 240', 36, '36'],
    ['200 plus 10 percent', '200 + 10%', 220, '220'],
    ['200 minus 10 percent', '200 − 10%', 180, '180'],
    ['square root of 16', 'sqrt(16)', 4, '4'],
    ['the square root of one hundred and forty-four', 'sqrt(144)', 12, '12'],
    ['what is the square root of 25?', 'sqrt(25)', 5, '5'],
    ['two times square root of 9', '2 × sqrt(9)', 6, '6'],
    ['three point one four times two', '3.14 × 2', 6.28, '6.28'],
    ['zero point zero five plus 1', '0.05 + 1', 1.05, '1.05'],
    ['three point twenty five plus one', '3.25 + 1', 4.25, '4.25'],
    ['one hundred and twenty-five plus five', '125 + 5', 130, '130'],
    ['a hundred plus fifty', '100 + 50', 150, '150'],
    ['a thousand divided by four', '1000 ÷ 4', 250, '250'],
    ['a million minus one', '1000000 − 1', 999999, '999,999'],
    ['a billion over ten', '1000000000 ÷ 10', 100000000, '100,000,000'],
    ['a hundred thousand plus one', '100000 + 1', 100001, '100,001'],
    ['two million three hundred thousand plus one', '2300000 + 1', 2300001, '2,300,001'],
    ['negative five plus three', '−5 + 3', -2, '−2'],
    ['minus five plus three', '−5 + 3', -2, '−2'],
    ['ten minus negative three', '10 − −3', 13, '13'],
    ['6 plus three', '6 + 3', 9, '9'],
    ['2 million times 3', '2000000 × 3', 6000000, '6,000,000'],
    ['1.5 million plus 500 thousand', '1500000 + 500000', 2000000, '2,000,000'],
    ['one point five million times two', '1500000 × 2', 3000000, '3,000,000'],
    ['WHAT IS SIX PLUS THREE?', '6 + 3', 9, '9'],
    ['nineteen plus zero', '19 + 0', 19, '19'],
]) {
    equal(spokenMath(query), expectedExpr, `spokenMath(${JSON.stringify(query)})`);
    const result = calculate(query);
    equal(result?.kind, 'math', `calculate(${JSON.stringify(query)}) kind`);
    equal(result?.expression, expectedExpr, `calculate(${JSON.stringify(query)}) expression`);
    approx(result?.value, expectedValue, `calculate(${JSON.stringify(query)}) value`);
    equal(result?.text, expectedText, `calculate(${JSON.stringify(query)}) text`);
}

// Symbol math with leading cue, trailing punctuation, trailing =.
for (const [query, expectedExpr, expectedValue, expectedText] of [
    ['what is 6 + 3', '6 + 3', 9, '9'],
    ['6 + 3 =', '6 + 3', 9, '9'],
    ['what is 6 + 3?', '6 + 3', 9, '9'],
    ["what's 6 + 3 =?", '6 + 3', 9, '9'],
    ['calculate 2^10.', '2^10', 1024, '1,024'],
    ['how much is 15% of 240?', '15% of 240', 36, '36'],
]) {
    const result = calculate(query);
    equal(result?.kind, 'math', `${query} kind`);
    equal(result?.expression, expectedExpr, `${query} expression`);
    approx(result?.value, expectedValue, `${query} value`);
    equal(result?.text, expectedText, `${query} text`);
}

// Units with leading cues and trailing punctuation.
for (const [query, expectedText] of [
    ['what is 5 feet in cm?', '152.4 cm'],
    ['5 feet to centimeters.', '152.4 cm'],
    ["what's 100 f to c!", '37.7778 °C'],
    ['whats 10 kg in lb,', '22.0462 lb'],
    ['how much is 1.5 GB in MB?', '1,500 MB'],
    ['calculate 100 mph in km/h.', '160.9344 km/h'],
]) {
    const result = calculate(query);
    equal(result?.kind, 'units', `${query} kind`);
    equal(result?.text, expectedText, `${query} text`);
}

// Spec 159 Section A required nulls.
for (const query of [
    'six', 'twenty one', 'one hundred', 'negative five', 'minus five',
    'one', 'two factor', 'times', 'over', 'the one plus', 'one plus',
    'seven eleven', 'what is love', 'google plus',
    'what is what is 6 plus 3', 'point five', 'three point',
    'one and two', 'one thousand two thousand', 'a five plus one',
    'hundred plus one', '15 of 240', 'square root of',
    'what is 12/21/2026?', 'what is 2026?', '2026 =',
]) {
    equal(spokenMath(query), null, `spokenMath null for ${JSON.stringify(query)}`);
    equal(calculate(query), null, `calculate null for ${JSON.stringify(query)}`);
}

equal(calculate('two squared to the power of three').value, 64, 'a square is the base of the next power');
equal(calculate('two squared cubed').value, 64, 'postfix powers apply in order');
equal(calculate('two to the power of three to the power of two').value, 512, 'spoken powers stay right associative');

print(`Drawer calculator: ${checks} checks passed`);

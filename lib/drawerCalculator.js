const MINUS = '\u2212';
const MAX_DEPTH = 100;

const NUMBER_RE = /^(?:\d{1,3}(?:,\d{3})+(?![\d,])|\d+(?![\d,]))(?:\.\d+)?(?:[eE][+\-\u2212]?\d+)?|^\.\d+(?:[eE][+\-\u2212]?\d+)?/;
const DATE_SLASH_RE = /^(?:\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}\/\d{1,2}\/\d{1,2})$/;
const MULTI_DASH_RE = /^\d+(?:-\d+){2,}$/;
const HEX_RE = /^0[xX][0-9a-fA-F]+$/;

const FUNCTIONS = {
    sqrt: Math.sqrt,
    sin: Math.sin,
    cos: Math.cos,
    tan: Math.tan,
    log: Math.log10,
    ln: Math.log,
    abs: Math.abs,
    round: Math.round,
};

const CONSTANTS = {
    pi: Math.PI,
    'π': Math.PI,
    e: Math.E,
};

// Unit table in display order; factors convert each unit to its quantity's base unit.
export const UNITS = Object.freeze({
    length: Object.freeze([
        {id: 'm', symbol: 'm', name: 'meter', system: 'metric', factor: 1,
            aliases: ['m', 'meter', 'meters', 'metre', 'metres']},
        {id: 'cm', symbol: 'cm', name: 'centimeter', system: 'metric', factor: 0.01,
            aliases: ['cm', 'centimeter', 'centimeters', 'centimetre', 'centimetres']},
        {id: 'mm', symbol: 'mm', name: 'millimeter', system: 'metric', factor: 0.001,
            aliases: ['mm', 'millimeter', 'millimeters', 'millimetre', 'millimetres']},
        {id: 'km', symbol: 'km', name: 'kilometer', system: 'metric', factor: 1000,
            aliases: ['km', 'kilometer', 'kilometers', 'kilometre', 'kilometres']},
        {id: 'in', symbol: 'in', name: 'inch', system: 'imperial', factor: 0.0254,
            aliases: ['in', 'inch', 'inches', '"', '″', '”']},
        {id: 'ft', symbol: 'ft', name: 'foot', system: 'imperial', factor: 0.3048,
            aliases: ['ft', 'foot', 'feet', "'", '′', '’']},
        {id: 'yd', symbol: 'yd', name: 'yard', system: 'imperial', factor: 0.9144,
            aliases: ['yd', 'yds', 'yard', 'yards']},
        {id: 'mi', symbol: 'mi', name: 'mile', system: 'imperial', factor: 1609.344,
            aliases: ['mi', 'mile', 'miles']},
    ]),
    weight: Object.freeze([
        {id: 'kg', symbol: 'kg', name: 'kilogram', system: 'metric', factor: 1,
            aliases: ['kg', 'kgs', 'kilogram', 'kilograms', 'kilo', 'kilos']},
        {id: 'g', symbol: 'g', name: 'gram', system: 'metric', factor: 0.001,
            aliases: ['g', 'gm', 'gms', 'gram', 'grams', 'gramme', 'grammes']},
        {id: 'lb', symbol: 'lb', name: 'pound', system: 'imperial', factor: 0.45359237,
            aliases: ['lb', 'lbs', 'pound', 'pounds']},
        {id: 'oz', symbol: 'oz', name: 'ounce', system: 'imperial', factor: 0.028349523125,
            aliases: ['oz', 'ozs', 'ounce', 'ounces']},
        {id: 'st', symbol: 'st', name: 'stone', system: 'imperial', factor: 6.35029318,
            aliases: ['st', 'stone', 'stones']},
    ]),
    volume: Object.freeze([
        {id: 'l', symbol: 'l', name: 'liter', system: 'metric', factor: 1,
            aliases: ['l', 'liter', 'liters', 'litre', 'litres']},
        {id: 'ml', symbol: 'ml', name: 'milliliter', system: 'metric', factor: 0.001,
            aliases: ['ml', 'milliliter', 'milliliters', 'millilitre', 'millilitres']},
        {id: 'gal', symbol: 'gal', name: 'gallon', system: 'imperial', factor: 3.785411784,
            aliases: ['gal', 'gals', 'gallon', 'gallons']},
        {id: 'qt', symbol: 'qt', name: 'quart', system: 'imperial', factor: 0.946352946,
            aliases: ['qt', 'qts', 'quart', 'quarts']},
        {id: 'cup', symbol: 'cup', name: 'cup', system: 'imperial', factor: 0.2365882365,
            aliases: ['cup', 'cups']},
        {id: 'floz', symbol: 'fl oz', name: 'fluid ounce', system: 'imperial', factor: 0.0295735295625,
            aliases: ['fl oz', 'floz', 'fl. oz', 'fl. oz.', 'fluid ounce', 'fluid ounces']},
    ]),
    temperature: Object.freeze([
        {id: 'c', symbol: '°C', name: 'celsius',
            toBase: v => v, fromBase: v => v,
            aliases: ['°c', 'c', 'deg c', 'degc', 'celsius', 'centigrade']},
        {id: 'f', symbol: '°F', name: 'fahrenheit',
            toBase: v => (v - 32) * 5 / 9, fromBase: v => v * 9 / 5 + 32,
            aliases: ['°f', 'f', 'deg f', 'degf', 'fahrenheit']},
        {id: 'k', symbol: 'K', name: 'kelvin',
            toBase: v => v - 273.15, fromBase: v => v + 273.15,
            aliases: ['k', '°k', 'kelvin', 'kelvins']},
    ]),
    speed: Object.freeze([
        {id: 'kmh', symbol: 'km/h', name: 'kilometer per hour', system: 'metric', factor: 1 / 3.6,
            aliases: ['km/h', 'kmh', 'kph', 'km/hr',
                'kilometer per hour', 'kilometers per hour', 'kilometre per hour', 'kilometres per hour']},
        {id: 'mph', symbol: 'mph', name: 'mile per hour', system: 'imperial', factor: 0.44704,
            aliases: ['mph', 'mi/h', 'mi/hr', 'mile per hour', 'miles per hour']},
        {id: 'ms', symbol: 'm/s', name: 'meter per second', system: 'metric', factor: 1,
            aliases: ['m/s', 'mps', 'meter per second', 'meters per second', 'metre per second', 'metres per second']},
        {id: 'kn', symbol: 'kn', name: 'knot', system: 'imperial', factor: 1852 / 3600,
            aliases: ['kn', 'kt', 'kts', 'knot', 'knots']},
    ]),
    data: Object.freeze([
        {id: 'B', symbol: 'B', name: 'byte', factor: 1,
            exactAliases: ['B'], aliases: ['byte', 'bytes']},
        {id: 'kB', symbol: 'kB', name: 'kilobyte', factor: 1e3,
            aliases: ['kB', 'kilobyte', 'kilobytes']},
        {id: 'MB', symbol: 'MB', name: 'megabyte', factor: 1e6,
            aliases: ['MB', 'megabyte', 'megabytes']},
        {id: 'GB', symbol: 'GB', name: 'gigabyte', factor: 1e9,
            aliases: ['GB', 'gigabyte', 'gigabytes']},
        {id: 'TB', symbol: 'TB', name: 'terabyte', factor: 1e12,
            aliases: ['TB', 'terabyte', 'terabytes']},
        {id: 'bit', symbol: 'b', name: 'bit', factor: 0.125,
            exactAliases: ['b'], aliases: ['bit', 'bits']},
    ]),
    time: Object.freeze([
        {id: 's', symbol: 's', name: 'second', factor: 1,
            aliases: ['s', 'sec', 'secs', 'second', 'seconds']},
        {id: 'min', symbol: 'min', name: 'minute', factor: 60,
            aliases: ['min', 'mins', 'minute', 'minutes']},
        {id: 'h', symbol: 'h', name: 'hour', factor: 3600,
            aliases: ['h', 'hr', 'hrs', 'hour', 'hours']},
        {id: 'day', symbol: 'd', name: 'day', factor: 86400,
            aliases: ['d', 'day', 'days']},
        {id: 'week', symbol: 'wk', name: 'week', factor: 604800,
            aliases: ['wk', 'wks', 'week', 'weeks']},
    ]),
});

const EXACT_UNIT_MAP = new Map();
const LOWER_UNIT_MAP = new Map();
const QUANTITY_BY_ID = new Map();

for (const [quantity, units] of Object.entries(UNITS)) {
    for (const unit of units) {
        const entry = {quantity, unit};
        QUANTITY_BY_ID.set(`${quantity}:${unit.id}`, unit);
        if (unit.exactAliases) {
            for (const alias of unit.exactAliases)
                EXACT_UNIT_MAP.set(alias, entry);
        }
        for (const alias of unit.aliases)
            LOWER_UNIT_MAP.set(alias.toLowerCase(), entry);
    }
}

function collapseSpaces(text) {
    return text.trim().replace(/\s+/g, ' ');
}

function normalizeZero(value) {
    return value === 0 ? 0 : value;
}

export function formatNumber(value) {
    if (typeof value !== 'number' || !Number.isFinite(value))
        return '';
    if (value === 0)
        return '0';

    const sign = value < 0 ? MINUS : '';
    const abs = Math.abs(value);
    const [mantissa, expStr] = abs.toExponential(9).split('e');
    const exp = Number(expStr);

    if (abs < 1e-6 || abs >= 1e15) {
        const trimmed = mantissa.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
        return `${sign}${trimmed}e${exp}`;
    }

    const digits = mantissa.replace('.', '');
    let intPart;
    let fracPart;
    if (exp >= 0) {
        if (exp + 1 >= digits.length) {
            intPart = digits + '0'.repeat(exp + 1 - digits.length);
            fracPart = '';
        } else {
            intPart = digits.slice(0, exp + 1);
            fracPart = digits.slice(exp + 1).replace(/0+$/, '');
        }
    } else {
        intPart = '0';
        fracPart = ('0'.repeat(-exp - 1) + digits).replace(/0+$/, '');
    }

    const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return `${sign}${grouped}${fracPart ? `.${fracPart}` : ''}`;
}

function formatUnitValue(value, maxDecimals) {
    if (!Number.isFinite(value))
        return '';
    if (value === 0)
        return '0';
    const abs = Math.abs(value);
    if (abs >= 0.01 && abs < 1e10)
        return formatNumber(Number(value.toFixed(maxDecimals)));
    if (abs < 0.01)
        return formatNumber(Number(value.toPrecision(4)));
    return formatNumber(value);
}

function publicUnit(unit) {
    return {id: unit.id, symbol: unit.symbol, name: unit.name};
}

function lookupUnit(text) {
    const cleaned = collapseSpaces(text);
    if (!cleaned)
        return null;
    return EXACT_UNIT_MAP.get(cleaned) ?? LOWER_UNIT_MAP.get(cleaned.toLowerCase()) ?? null;
}

function convertValue(amount, from, to) {
    if (from.id === to.id)
        return normalizeZero(amount);
    if (from.toBase)
        return normalizeZero(to.fromBase(from.toBase(amount)));
    return normalizeZero(amount * (from.factor / to.factor));
}

function stepTarget(amount, from, units) {
    const ordered = [...units].sort((a, b) => a.factor - b.factor);
    const index = ordered.indexOf(from);
    const larger = ordered[index + 1];
    const smaller = ordered[index - 1];
    if (larger) {
        const largerValue = convertValue(amount, from, larger);
        if (Number.isFinite(largerValue) && Math.abs(largerValue) >= 1)
            return larger;
    }
    return smaller ?? larger;
}

function defaultTarget(quantity, amount, from) {
    const units = UNITS[quantity];
    if (quantity === 'length')
        return QUANTITY_BY_ID.get(from.system === 'metric' ? 'length:ft' : 'length:m');
    if (quantity === 'weight')
        return QUANTITY_BY_ID.get(from.system === 'metric' ? 'weight:lb' : 'weight:kg');
    if (quantity === 'volume')
        return QUANTITY_BY_ID.get(from.system === 'metric' ? 'volume:gal' : 'volume:l');
    if (quantity === 'temperature')
        return QUANTITY_BY_ID.get(from.id === 'c' ? 'temperature:f' : 'temperature:c');
    if (quantity === 'speed')
        return QUANTITY_BY_ID.get(from.system === 'metric' ? 'speed:mph' : 'speed:kmh');
    if (quantity === 'data' || quantity === 'time')
        return stepTarget(amount, from, units);
    return units.find(unit => unit.id !== from.id);
}

function humanDistance(value) {
    const abs = Math.abs(value);
    if (abs === 0)
        return Infinity;
    if (abs >= 1 && abs < 1000)
        return 0;
    return abs >= 1000 ? Math.log10(abs / 1000) : Math.log10(1 / abs);
}

function selectOthers(quantity, amount, from, to) {
    const candidates = [];
    for (const unit of UNITS[quantity]) {
        if (unit.id === from.id || unit.id === to.id)
            continue;
        const value = convertValue(amount, from, unit);
        if (Number.isFinite(value))
            candidates.push({unit, value, index: candidates.length});
    }
    if (!candidates.length)
        return [];

    let picked;
    if (quantity === 'temperature' || candidates.length <= 3 || amount === 0) {
        picked = candidates.slice(0, 3);
    } else {
        const ranked = candidates.map(item => ({...item, distance: humanDistance(item.value)}));
        ranked.sort((a, b) => a.distance - b.distance || a.index - b.index);
        picked = ranked.slice(0, 3).sort((a, b) => a.index - b.index);
    }

    return picked.map(({unit, value}) => `${formatUnitValue(value, 3)} ${unit.symbol}`);
}

function parseLeadingNumber(text) {
    let offset = 0;
    let sign = 1;
    if (text[0] === '+' || text[0] === '-' || text[0] === MINUS) {
        if (text[0] !== '+')
            sign = -1;
        offset = 1;
    }
    const rest = text.slice(offset);
    const match = NUMBER_RE.exec(rest);
    if (!match)
        return null;
    const raw = match[0];
    const end = offset + raw.length;
    if (text[end] === '.' || text[end] === ',')
        return null;
    const value = sign * Number(raw.replace(/,/g, '').replace(MINUS, '-'));
    if (!Number.isFinite(value))
        return null;
    return {value: normalizeZero(value), rest: text.slice(end)};
}

function tryUnits(text) {
    const parsed = parseLeadingNumber(text);
    if (!parsed)
        return null;
    const remainder = parsed.rest.trim();
    if (!remainder)
        return null;

    let fromEntry;
    let toEntry = null;
    const explicit = /^(.+?)\s+(?:in|to|as)\s+(.+)$/i.exec(remainder);
    if (explicit) {
        fromEntry = lookupUnit(explicit[1]);
        toEntry = lookupUnit(explicit[2]);
        if (!fromEntry || !toEntry || fromEntry.quantity !== toEntry.quantity)
            return null;
    } else {
        fromEntry = lookupUnit(remainder);
        if (!fromEntry)
            return null;
    }

    const {quantity, unit: from} = fromEntry;
    const to = toEntry ? toEntry.unit : defaultTarget(quantity, parsed.value, from);
    const value = convertValue(parsed.value, from, to);
    if (!Number.isFinite(value))
        return null;

    return {
        kind: 'units',
        amount: parsed.value,
        from: publicUnit(from),
        to: publicUnit(to),
        value,
        text: `${formatUnitValue(value, 4)} ${to.symbol}`,
        others: selectOthers(quantity, parsed.value, from, to),
    };
}

function isRejectedMath(text) {
    const ascii = text.replace(/\u2212/g, '-');
    return DATE_SLASH_RE.test(ascii) || MULTI_DASH_RE.test(ascii) || HEX_RE.test(ascii);
}

function formatExpression(text, xPositions) {
    let out = text;
    if (xPositions.size) {
        const chars = Array.from(out);
        for (const index of xPositions)
            chars[index] = '×';
        out = chars.join('');
    }
    return out.replace(/\*/g, '×').replace(/\//g, '÷').replace(/-/g, MINUS);
}

function tokenize(text) {
    const tokens = [];
    const xPositions = new Set();
    let i = 0;
    while (i < text.length) {
        const ch = text[i];
        if (/\s/.test(ch)) {
            i++;
            continue;
        }
        if ((ch >= '0' && ch <= '9') || ch === '.') {
            const match = NUMBER_RE.exec(text.slice(i));
            if (!match)
                return null;
            const end = i + match[0].length;
            if (text[end] === '.' || text[end] === ',')
                return null;
            const value = Number(match[0].replace(/,/g, '').replace(MINUS, '-'));
            if (!Number.isFinite(value))
                return null;
            tokens.push({type: 'num', value});
            i = end;
            continue;
        }
        if (ch === '+' || ch === '-' || ch === MINUS) {
            tokens.push({type: 'op', value: ch === '+' ? '+' : '-'});
            i++;
            continue;
        }
        if (ch === '*' || ch === '×') {
            tokens.push({type: 'op', value: '*'});
            i++;
            continue;
        }
        if (ch === '/' || ch === '÷') {
            tokens.push({type: 'op', value: '/'});
            i++;
            continue;
        }
        if (ch === '^') {
            tokens.push({type: 'op', value: '^'});
            i++;
            continue;
        }
        if (ch === '%') {
            tokens.push({type: 'pct'});
            i++;
            continue;
        }
        if (ch === '(') {
            tokens.push({type: 'lparen'});
            i++;
            continue;
        }
        if (ch === ')') {
            tokens.push({type: 'rparen'});
            i++;
            continue;
        }
        if (ch === 'π' || ch === 'Π') {
            tokens.push({type: 'id', value: 'π'});
            i++;
            continue;
        }
        if (/[a-zA-Z]/.test(ch)) {
            let end = i + 1;
            while (end < text.length && /[a-zA-Z]/.test(text[end]))
                end++;
            const word = text.slice(i, end).toLowerCase();
            if (word === 'of')
                tokens.push({type: 'of'});
            else if (word === 'x')
                tokens.push({type: 'x', start: i});
            else
                tokens.push({type: 'id', value: word});
            i = end;
            continue;
        }
        return null;
    }

    // Resolve 'x' as multiplication only when between numeric/grouped operands.
    for (let j = 0; j < tokens.length; j++) {
        if (tokens[j].type !== 'x')
            continue;
        const prev = tokens[j - 1];
        const next = tokens[j + 1];
        const leftOk = prev && (prev.type === 'num' || prev.type === 'rparen' || prev.type === 'pct');
        const rightOk = next && (next.type === 'num' || next.type === 'lparen' ||
            (next.type === 'op' && (next.value === '-' || next.value === '+')));
        if (!leftOk || !rightOk)
            return null;
        xPositions.add(tokens[j].start);
        tokens[j] = {type: 'op', value: '*'};
    }

    return {tokens, xPositions};
}

function parseMath(tokens) {
    let pos = 0;
    let depth = 0;
    let hasAction = false;
    let failed = false;

    const peek = () => tokens[pos];
    const consume = () => tokens[pos++];
    const fail = () => {
        failed = true;
        return NaN;
    };

    function parsePrimary() {
        if (failed)
            return NaN;
        const token = peek();
        if (!token)
            return fail();
        if (token.type === 'num') {
            consume();
            return token.value;
        }
        if (token.type === 'id') {
            consume();
            if (Object.hasOwn(CONSTANTS, token.value))
                return CONSTANTS[token.value];
            if (Object.hasOwn(FUNCTIONS, token.value) && peek()?.type === 'lparen') {
                if (++depth > MAX_DEPTH)
                    return fail();
                consume();
                const arg = parseAdd();
                depth--;
                if (failed || peek()?.type !== 'rparen')
                    return fail();
                consume();
                hasAction = true;
                const value = FUNCTIONS[token.value](arg);
                return Number.isFinite(value) ? value : fail();
            }
            return fail();
        }
        if (token.type === 'lparen') {
            if (++depth > MAX_DEPTH)
                return fail();
            consume();
            const value = parseAdd();
            depth--;
            if (failed || peek()?.type !== 'rparen')
                return fail();
            consume();
            return value;
        }
        return fail();
    }

    function parsePower() {
        const base = parsePrimary();
        if (failed)
            return NaN;
        if (peek()?.type === 'op' && peek().value === '^') {
            if (++depth > MAX_DEPTH)
                return fail();
            consume();
            hasAction = true;
            const exponent = parseUnary();
            depth--;
            if (failed)
                return NaN;
            const value = base ** exponent;
            return Number.isFinite(value) ? value : fail();
        }
        return base;
    }

    function parseUnary() {
        let negative = false;
        while (peek()?.type === 'op' && (peek().value === '-' || peek().value === '+')) {
            if (consume().value === '-')
                negative = !negative;
        }
        const operand = parsePower();
        if (failed)
            return NaN;
        return negative ? -operand : operand;
    }

    function parsePercent() {
        let value = parseUnary();
        if (failed)
            return {value: NaN, isPercent: false};
        let isPercent = false;
        while (peek()?.type === 'pct') {
            consume();
            hasAction = true;
            value /= 100;
            isPercent = true;
        }
        return {value, isPercent};
    }

    function parseMul() {
        let left = parsePercent();
        while (!failed) {
            const token = peek();
            if (left.isPercent && token?.type === 'of') {
                consume();
                hasAction = true;
                const right = parsePercent();
                if (failed)
                    return {value: NaN, isPercent: false};
                const value = left.value * right.value;
                if (!Number.isFinite(value))
                    return {value: fail(), isPercent: false};
                left = {value, isPercent: false};
                continue;
            }
            if (token?.type === 'op' && (token.value === '*' || token.value === '/')) {
                consume();
                hasAction = true;
                const right = parsePercent();
                if (failed || (token.value === '/' && right.value === 0))
                    return {value: fail(), isPercent: false};
                const value = token.value === '*' ? left.value * right.value : left.value / right.value;
                if (!Number.isFinite(value))
                    return {value: fail(), isPercent: false};
                left = {value, isPercent: false};
                continue;
            }
            break;
        }
        return left;
    }

    function parseAdd() {
        let left = parseMul();
        while (!failed && peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
            const op = consume().value;
            hasAction = true;
            const right = parseMul();
            if (failed)
                return NaN;
            const value = right.isPercent
                ? left.value * (op === '+' ? 1 + right.value : 1 - right.value)
                : (op === '+' ? left.value + right.value : left.value - right.value);
            if (!Number.isFinite(value))
                return fail();
            left = {value, isPercent: false};
        }
        return left.value;
    }

    const value = parseAdd();
    if (failed || pos !== tokens.length || !hasAction || !Number.isFinite(value))
        return null;
    return normalizeZero(value);
}

function tryMath(text) {
    const body = text.startsWith('=') ? collapseSpaces(text.slice(1)) : text;
    if (!body || isRejectedMath(body))
        return null;
    const tokenized = tokenize(body);
    if (!tokenized || !tokenized.tokens.length)
        return null;
    const value = parseMath(tokenized.tokens);
    if (value === null)
        return null;
    return {
        kind: 'math',
        expression: formatExpression(body, tokenized.xPositions),
        value,
        text: formatNumber(value),
    };
}

const SPOKEN_CUE_RE = /^(?:what is|what['’]s|whats|how much is|calculate)\s+/i;
const TRAILING_PUNCT_RE = /\s*[.?!,]+$/;
const TRAILING_EQUALS_RE = /\s*=$/;

const ONES = Object.freeze({
    one: 1, two: 2, three: 3, four: 4, five: 5,
    six: 6, seven: 7, eight: 8, nine: 9,
});
const TEENS = Object.freeze({
    ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14,
    fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
});
const TENS = Object.freeze({
    twenty: 20, thirty: 30, forty: 40, fifty: 50,
    sixty: 60, seventy: 70, eighty: 80, ninety: 90,
});
const LARGE_SCALES = Object.freeze({
    thousand: {value: 1e3, zeros: 3},
    million: {value: 1e6, zeros: 6},
    billion: {value: 1e9, zeros: 9},
});
const DIGIT_WORDS = Object.freeze({zero: '0', ...Object.fromEntries(Object.entries(ONES).map(([k, v]) => [k, String(v)]))});

function stripCue(text, allowTrailingEquals) {
    let out = collapseSpaces(text).replace(TRAILING_PUNCT_RE, '').trim();
    if (allowTrailingEquals)
        out = out.replace(TRAILING_EQUALS_RE, '').trim();
    const cue = SPOKEN_CUE_RE.exec(out);
    if (cue)
        out = out.slice(cue[0].length).trim();
    return out;
}

function shiftDecimal(decimalStr, places) {
    const dot = decimalStr.indexOf('.');
    const intPart = dot < 0 ? decimalStr : decimalStr.slice(0, dot);
    const fracPart = dot < 0 ? '' : decimalStr.slice(dot + 1);
    if (places >= fracPart.length) {
        const whole = `${intPart}${fracPart}${'0'.repeat(places - fracPart.length)}`;
        return whole.replace(/^0+(?=\d)/, '') || '0';
    }
    const newInt = `${intPart}${fracPart.slice(0, places)}`.replace(/^0+(?=\d)/, '') || '0';
    const newFrac = fracPart.slice(places).replace(/0+$/, '');
    return newFrac ? `${newInt}.${newFrac}` : newInt;
}

function tokenizeSpoken(text) {
    const tokens = [];
    let i = 0;
    while (i < text.length) {
        const ch = text[i];
        if (/\s/.test(ch)) {
            i++;
            continue;
        }
        if ((ch >= '0' && ch <= '9') || ch === '.') {
            const match = NUMBER_RE.exec(text.slice(i));
            if (!match)
                return null;
            const end = i + match[0].length;
            if (text[end] === '.' || text[end] === ',')
                return null;
            const raw = match[0].replace(/,/g, '').replace(MINUS, '-');
            const value = Number(raw);
            if (!Number.isFinite(value))
                return null;
            const isInt = /^\d+$/.test(raw);
            tokens.push({kind: 'digits', raw, value, isInt, hasDecimal: raw.includes('.'), hasComma: match[0].includes(',')});
            i = end;
            continue;
        }
        if (/[a-zA-Z]/.test(ch)) {
            let end = i + 1;
            while (end < text.length && /[a-zA-Z]/.test(text[end]))
                end++;
            tokens.push({kind: 'word', value: text.slice(i, end).toLowerCase()});
            // Hyphen directly between words joins compound number words such as twenty-five.
            i = text[end] === '-' && end + 1 < text.length && /[a-zA-Z]/.test(text[end + 1]) ? end + 1 : end;
            continue;
        }
        if (ch === '+' || ch === '-' || ch === MINUS) {
            tokens.push({kind: 'sym', value: ch === '+' ? '+' : '-'});
            i++;
            continue;
        }
        if (ch === '*' || ch === '×') {
            tokens.push({kind: 'sym', value: '*'});
            i++;
            continue;
        }
        if (ch === '/' || ch === '÷') {
            tokens.push({kind: 'sym', value: '/'});
            i++;
            continue;
        }
        if (ch === '^' || ch === '%' || ch === '(' || ch === ')') {
            tokens.push({kind: 'sym', value: ch});
            i++;
            continue;
        }
        return null;
    }
    return tokens;
}

export function spokenMath(query) {
    if (typeof query !== 'string')
        return null;
    const body = stripCue(query, true);
    if (!body || isRejectedMath(body))
        return null;
    const tokens = tokenizeSpoken(body);
    if (!tokens || !tokens.length)
        return null;

    let pos = 0;
    let depth = 0;
    let hasOperator = false;

    const peek = (offset = 0) => tokens[pos + offset];
    const isWord = (word, offset = 0) => peek(offset)?.kind === 'word' && peek(offset).value === word;
    const isSym = (sym, offset = 0) => peek(offset)?.kind === 'sym' && peek(offset).value === sym;

    function parseUnder100() {
        const token = peek();
        if (!token)
            return null;
        if (token.kind === 'digits' && token.isInt && !token.hasComma && token.value > 0 && token.value < 100) {
            pos++;
            return token.value;
        }
        if (token.kind !== 'word')
            return null;
        if (Object.hasOwn(ONES, token.value)) {
            pos++;
            return ONES[token.value];
        }
        if (Object.hasOwn(TEENS, token.value)) {
            pos++;
            return TEENS[token.value];
        }
        if (Object.hasOwn(TENS, token.value)) {
            pos++;
            let value = TENS[token.value];
            const next = peek();
            if (next?.kind === 'word' && Object.hasOwn(ONES, next.value)) {
                pos++;
                value += ONES[next.value];
            }
            return value;
        }
        return null;
    }

    function parseFraction() {
        const first = peek();
        if (!first)
            return null;
        // Single digit words or digits can chain ("one four", "zero five", "0 5").
        if ((first.kind === 'word' && Object.hasOwn(DIGIT_WORDS, first.value)) ||
            (first.kind === 'digits' && first.isInt && !first.hasComma && first.raw.length === 1)) {
            let digits = '';
            while (pos < tokens.length) {
                const token = peek();
                if (token.kind === 'word' && Object.hasOwn(DIGIT_WORDS, token.value)) {
                    digits += DIGIT_WORDS[token.value];
                    pos++;
                } else if (token.kind === 'digits' && token.isInt && !token.hasComma && token.raw.length === 1) {
                    digits += token.raw;
                    pos++;
                } else {
                    break;
                }
            }
            return digits;
        }
        if (first.kind === 'digits' && first.isInt && !first.hasComma) {
            pos++;
            return first.raw;
        }
        if (first.kind === 'word' && (Object.hasOwn(TEENS, first.value) || Object.hasOwn(TENS, first.value)))
            return String(parseUnder100());
        return null;
    }

    function parseNumberAtom() {
        const start = pos;
        if (isWord('zero')) {
            pos++;
            if (isWord('point')) {
                pos++;
                const frac = parseFraction();
                if (!frac) {
                    pos = start;
                    return null;
                }
                const decimal = `0.${frac}`;
                const scaleToken = peek();
                if (scaleToken?.kind === 'word' && Object.hasOwn(LARGE_SCALES, scaleToken.value)) {
                    pos++;
                    return shiftDecimal(decimal, LARGE_SCALES[scaleToken.value].zeros);
                }
                return decimal;
            }
            return '0';
        }

        let total = 0;
        let maxScale = Infinity;
        let consumedAny = false;
        let sawLargeScale = false;
        let sawDecimal = false;
        let exactDecimal = null;

        while (pos < tokens.length && maxScale > 1) {
            const groupStart = pos;
            if (consumedAny && isWord('and'))
                pos++;

            let groupVal = null;
            let requireLargeScale = false;
            let decimalGroup = null;
            const token = peek();

            if (!token) {
                pos = groupStart;
                break;
            }

            if (!consumedAny && token.kind === 'word' && token.value === 'a') {
                const next = peek(1);
                if (next?.kind === 'word' && next.value === 'hundred') {
                    pos += 2;
                    groupVal = 100;
                    const afterHundred = pos;
                    if (isWord('and'))
                        pos++;
                    const sub = parseUnder100();
                    if (sub !== null)
                        groupVal += sub;
                    else
                        pos = afterHundred;
                } else if (next?.kind === 'word' && Object.hasOwn(LARGE_SCALES, next.value)) {
                    pos++;
                    groupVal = 1;
                    requireLargeScale = true;
                } else {
                    pos = groupStart;
                    break;
                }
            } else if (token.kind === 'digits') {
                if (token.hasDecimal || /[eE]/.test(token.raw)) {
                    if (consumedAny) {
                        pos = groupStart;
                        break;
                    }
                    pos++;
                    decimalGroup = token.raw;
                } else {
                    if (consumedAny && (token.hasComma || token.value <= 0 || token.value >= 1000)) {
                        pos = groupStart;
                        break;
                    }
                    pos++;
                    groupVal = token.value;
                    if (!token.hasComma && token.value > 0 && token.value < 100 && isWord('hundred')) {
                        pos++;
                        groupVal *= 100;
                        const afterHundred = pos;
                        if (isWord('and'))
                            pos++;
                        const sub = parseUnder100();
                        if (sub !== null)
                            groupVal += sub;
                        else
                            pos = afterHundred;
                    }
                }
            } else {
                const sub = parseUnder100();
                if (sub === null) {
                    pos = groupStart;
                    break;
                }
                groupVal = sub;
                if (isWord('hundred')) {
                    pos++;
                    groupVal *= 100;
                    const afterHundred = pos;
                    if (isWord('and'))
                        pos++;
                    const rem = parseUnder100();
                    if (rem !== null)
                        groupVal += rem;
                    else
                        pos = afterHundred;
                }
            }

            const scaleToken = peek();
            const scale = scaleToken?.kind === 'word' && Object.hasOwn(LARGE_SCALES, scaleToken.value)
                ? LARGE_SCALES[scaleToken.value] : null;

            if (decimalGroup !== null) {
                if (scale && !/[eE]/.test(decimalGroup)) {
                    pos++;
                    exactDecimal = shiftDecimal(decimalGroup, scale.zeros);
                    sawLargeScale = true;
                } else {
                    exactDecimal = decimalGroup;
                    sawDecimal = true;
                }
                consumedAny = true;
                break;
            }

            if (scale && scale.value < maxScale) {
                pos++;
                total += groupVal * scale.value;
                maxScale = scale.value;
                sawLargeScale = true;
                consumedAny = true;
            } else if (requireLargeScale) {
                pos = groupStart;
                break;
            } else {
                total += groupVal;
                maxScale = 1;
                consumedAny = true;
            }
        }

        if (!consumedAny) {
            pos = start;
            return null;
        }

        if (exactDecimal !== null) {
            if (!sawDecimal && !sawLargeScale && isWord('point'))
                return null;
            return exactDecimal;
        }

        if (isWord('point')) {
            pos++;
            const frac = parseFraction();
            if (!frac) {
                pos = start;
                return null;
            }
            const decimal = `${total}.${frac}`;
            if (!sawLargeScale) {
                const scaleToken = peek();
                if (scaleToken?.kind === 'word' && Object.hasOwn(LARGE_SCALES, scaleToken.value)) {
                    pos++;
                    return shiftDecimal(decimal, LARGE_SCALES[scaleToken.value].zeros);
                }
            }
            return decimal;
        }

        return String(total);
    }

    function parseTerm() {
        let sign = '';
        if (isWord('negative') || isWord('minus') || isSym('-')) {
            pos++;
            sign = MINUS;
        }

        let primary;
        if (isWord('square') && isWord('root', 1) && isWord('of', 2)) {
            pos += 3;
            let argSign = '';
            if (isWord('negative') || isWord('minus') || isSym('-')) {
                pos++;
                argSign = MINUS;
            }
            const arg = parseNumberAtom();
            if (arg === null)
                return null;
            hasOperator = true;
            primary = `sqrt(${argSign}${arg})`;
        } else if (isWord('the') && isWord('square', 1) && isWord('root', 2) && isWord('of', 3)) {
            pos += 4;
            let argSign = '';
            if (isWord('negative') || isWord('minus') || isSym('-')) {
                pos++;
                argSign = MINUS;
            }
            const arg = parseNumberAtom();
            if (arg === null)
                return null;
            hasOperator = true;
            primary = `sqrt(${argSign}${arg})`;
        } else if (isSym('(')) {
            if (++depth > MAX_DEPTH)
                return null;
            pos++;
            const inner = parseExpr();
            depth--;
            if (inner === null || !isSym(')'))
                return null;
            pos++;
            primary = `(${inner})`;
        } else {
            primary = parseNumberAtom();
            if (primary === null)
                return null;
        }

        let out = `${sign}${primary}`;
        let isPercent = false;
        let powered = false;
        while (pos < tokens.length) {
            if (isWord('squared')) {
                pos++;
                hasOperator = true;
                out = powered ? `(${out})^2` : `${out}^2`;
                powered = true;
                isPercent = false;
            } else if (isWord('cubed')) {
                pos++;
                hasOperator = true;
                out = powered ? `(${out})^3` : `${out}^3`;
                powered = true;
                isPercent = false;
            } else if (isWord('percent') || isSym('%')) {
                pos++;
                hasOperator = true;
                out += '%';
                isPercent = true;
            } else if (isWord('per') && isWord('cent', 1)) {
                pos += 2;
                hasOperator = true;
                out += '%';
                isPercent = true;
            } else {
                break;
            }
        }
        // "two squared to the power of three" is (2^2)^3, not 2^(2^3).
        if (powered && (isSym('^') || isWord('to') && isWord('the', 1) && isWord('power', 2)))
            out = `(${out})`;
        return {text: out, isPercent};
    }

    function parseBinaryOp(allowOf) {
        if (isWord('plus') || isSym('+')) {
            pos++;
            return ' + ';
        }
        if (isWord('minus') || isSym('-')) {
            pos++;
            return ` ${MINUS} `;
        }
        if (isWord('times') || isSym('*')) {
            pos++;
            return ' × ';
        }
        if (isWord('multiplied') && isWord('by', 1)) {
            pos += 2;
            return ' × ';
        }
        if (isWord('divided') && isWord('by', 1)) {
            pos += 2;
            return ' ÷ ';
        }
        if (isWord('over') || isSym('/')) {
            pos++;
            return ' ÷ ';
        }
        if (isWord('to') && isWord('the', 1) && isWord('power', 2) && isWord('of', 3)) {
            pos += 4;
            return '^';
        }
        if (isSym('^')) {
            pos++;
            return '^';
        }
        if (allowOf && isWord('of')) {
            pos++;
            return ' of ';
        }
        return null;
    }

    function parseExpr() {
        const first = parseTerm();
        if (!first)
            return null;
        let out = first.text;
        let prevPercent = first.isPercent;
        while (pos < tokens.length) {
            const op = parseBinaryOp(prevPercent);
            if (!op)
                break;
            hasOperator = true;
            const next = parseTerm();
            if (!next)
                return null;
            out += `${op}${next.text}`;
            prevPercent = next.isPercent;
        }
        return out;
    }

    const result = parseExpr();
    if (result === null || pos !== tokens.length || !hasOperator)
        return null;
    return result;
}

export function calculate(query) {
    if (typeof query !== 'string')
        return null;
    const trimmed = collapseSpaces(query);
    if (!trimmed)
        return null;
    const direct = tryUnits(trimmed) ?? tryMath(trimmed);
    if (direct)
        return direct;

    const unitBody = stripCue(trimmed, false);
    if (unitBody && unitBody !== trimmed) {
        const unitResult = tryUnits(unitBody);
        if (unitResult)
            return unitResult;
    }
    const mathBody = stripCue(trimmed, true);
    if (mathBody && mathBody !== trimmed) {
        const mathResult = tryMath(mathBody);
        if (mathResult)
            return mathResult;
    }

    const spoken = spokenMath(trimmed);
    return spoken ? tryMath(spoken) : null;
}

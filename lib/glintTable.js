const ROW_CENTER_RATIO = 0.5;
const CELL_GAP_RATIO = 1.2;
const COLUMN_ALIGN_RATIO = 1.5;
const EPS = 1e-9;

const SIGNED_NUMBER_RE = /^[+-](?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][+-]?\d+)?%?$|^[+-]\.\d+(?:[eE][+-]?\d+)?%?$/;

function median(values) {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function spread(values) {
    let min = Infinity;
    let max = -Infinity;
    for (const value of values) {
        if (value < min)
            min = value;
        if (value > max)
            max = value;
    }
    return max - min;
}

export function tableFromWords(words) {
    if (!Array.isArray(words) || words.length < 4)
        return null;
    const valid = [];
    for (const word of words) {
        if (!word || typeof word.text !== 'string')
            continue;
        const text = word.text.trim();
        if (!text || ![word.x, word.y, word.width, word.height].every(Number.isFinite) ||
            word.width <= 0 || word.height <= 0)
            continue;
        valid.push({text, x: word.x, y: word.y, width: word.width, height: word.height, cy: word.y + word.height / 2});
    }
    if (valid.length < 4)
        return null;

    const h = median(valid.map(word => word.height));
    const rowLimit = h * ROW_CENTER_RATIO + EPS;
    const gapLimit = h * CELL_GAP_RATIO + EPS;
    const alignLimit = h * COLUMN_ALIGN_RATIO + EPS;

    valid.sort((a, b) => a.cy - b.cy || a.x - b.x);
    const rawRows = [];
    for (const word of valid) {
        const lastRow = rawRows[rawRows.length - 1];
        if (lastRow && word.cy - lastRow[0].cy <= rowLimit)
            lastRow.push(word);
        else
            rawRows.push([word]);
    }
    if (rawRows.length < 2)
        return null;

    const rows = [];
    for (const rawRow of rawRows) {
        rawRow.sort((a, b) => a.x - b.x || a.y - b.y);
        const cells = [];
        let parts = [rawRow[0].text];
        let left = rawRow[0].x;
        let right = rawRow[0].x + rawRow[0].width;
        for (let i = 1; i < rawRow.length; i++) {
            const word = rawRow[i];
            if (word.x - right > gapLimit) {
                cells.push({text: parts.join(' '), left, right, center: (left + right) / 2});
                parts = [word.text];
                left = word.x;
                right = word.x + word.width;
            } else {
                parts.push(word.text);
                right = Math.max(right, word.x + word.width);
            }
        }
        cells.push({text: parts.join(' '), left, right, center: (left + right) / 2});
        rows.push(cells);
    }

    const columns = rows[0].length;
    if (columns < 2 || rows.some(row => row.length !== columns))
        return null;

    for (let col = 0; col < columns; col++) {
        const lefts = rows.map(row => row[col].left);
        const rights = rows.map(row => row[col].right);
        const centers = rows.map(row => row[col].center);
        if (spread(lefts) > alignLimit && spread(rights) > alignLimit && spread(centers) > alignLimit)
            return null;
    }

    return rows.map(row => row.map(cell => cell.text));
}

function escapeCell(cell) {
    const cleaned = String(cell).replace(/\r\n|[\t\r\n]/g, ' ');
    const lead = cleaned.trimStart();
    if (!lead)
        return cleaned;
    const first = lead[0];
    if (first === '=' || first === '@')
        return `'${cleaned}`;
    if ((first === '+' || first === '-') && !SIGNED_NUMBER_RE.test(lead))
        return `'${cleaned}`;
    return cleaned;
}

export function toTsv(rows) {
    return rows.map(row => row.map(escapeCell).join('\t')).join('\n');
}

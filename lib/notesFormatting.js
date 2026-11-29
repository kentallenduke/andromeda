// Model offsets are Unicode characters. Only the renderer converts them to UTF-8.
const NOTE_STYLES = ['bold', 'italic', 'underline', 'h1', 'h2'];
export const chars = text => [...text];
export const length = text => chars(text).length;

export function normalizeSpans(spans, size) {
    const result = [];
    for (const style of NOTE_STYLES) {
        const ranges = (Array.isArray(spans) ? spans : []).filter(span => span?.style === style &&
            Number.isInteger(span.start) && Number.isInteger(span.end))
            .map(span => ({style, start: Math.max(0, span.start), end: Math.min(size, span.end)}))
            .filter(span => span.end > span.start).sort((a, b) => a.start - b.start);
        for (const span of ranges) {
            const last = result.at(-1);
            if (last?.style === style && last.end >= span.start)
                last.end = Math.max(last.end, span.end);
            else
                result.push(span);
        }
    }
    return result;
}

export function textChange(before, after) {
    const a = chars(before), b = chars(after);
    let start = 0, tail = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    while (tail < a.length - start && tail < b.length - start && a[a.length - tail - 1] === b[b.length - tail - 1]) tail++;
    return {start, end: a.length - tail, insert: b.slice(start, b.length - tail).join('')};
}

export function movePosition(position, {start, end, insert}) {
    if (position < start) return position;
    if (position <= end) return start + length(insert);
    return position + length(insert) - (end - start);
}

export function stylesAt(spans, position) {
    return NOTE_STYLES.filter(style => spans.some(span => span.style === style &&
        span.start < position && span.end >= position));
}

export function replaceRange(state, start, end, insert, styles = null) {
    const value = chars(state.text), size = length(insert), delta = size - (end - start);
    const spans = [];
    for (const span of state.spans ?? []) {
        if (span.start < start)
            spans.push({...span, end: Math.min(start, span.end)});
        if (span.end > end)
            spans.push({...span, start: Math.max(end, span.start) + delta, end: span.end + delta});
    }
    for (const style of styles ?? stylesAt(state.spans ?? [], start + (end > start ? 1 : 0)))
        spans.push({style, start, end: start + size});
    const text = [...value.slice(0, start), ...chars(insert), ...value.slice(end)].join('');
    return {text, spans: normalizeSpans(spans, length(text)), cursor: start + size};
}

export function changeText(state, text, styles = null) {
    const {start, end, insert} = textChange(state.text, text);
    return replaceRange(state, start, end, insert, styles);
}

export function checklistItemState(note, index) {
    const item = note.checklist[index];
    const start = note.checklist.slice(0, index).reduce((offset, row) => offset + length(row.text) + 3, 2);
    const size = length(item.text);
    return {text: item.text, spans: (note.spans ?? []).filter(span => span.end > start && span.start < start + size)
        .map(span => ({...span, start: Math.max(0, span.start - start), end: Math.min(size, span.end - start)}))};
}

// Item identity keeps formatting attached through edits, duplicates and removal.
// The persisted spans still address the plain Quick note mirror, including boxes.
export function checklistPatch(note, checklist, editedId = null, state = null) {
    let offset = 2;
    const spans = checklist.flatMap(item => {
        const index = note.checklist.findIndex(row => row.id === item.id);
        const before = index < 0 ? {text: '', spans: []} : checklistItemState(note, index);
        const next = item.id === editedId && state ? state : changeText(before, item.text);
        const result = next.spans.map(span => ({...span, start: span.start + offset, end: span.end + offset}));
        offset += length(item.text) + 3;
        return result;
    });
    return {checklist, spans};
}

export function lineRange(text, start, end = start) {
    const value = chars(text);
    let first = Math.min(start, end), last = Math.max(start, end);
    while (first > 0 && value[first - 1] !== '\n') first--;
    if (last > Math.min(start, end) && value[last - 1] === '\n') last--;
    while (last < value.length && value[last] !== '\n') last++;
    return [first, last];
}

export function formatRange(state, start, end, style) {
    if (['h1', 'h2', 'normal'].includes(style))
        [start, end] = lineRange(state.text, start, end);
    const old = normalizeSpans(state.spans, length(state.text));
    const covered = old.some(span => span.style === style && span.start <= start && span.end >= end);
    const remove = span => style === 'clear' || ['h1', 'h2', 'normal'].includes(style)
        ? style === 'clear' || ['h1', 'h2'].includes(span.style) : span.style === style;
    const spans = [];
    for (const span of old) {
        if (!remove(span) || span.end <= start || span.start >= end) {
            spans.push(span);
            continue;
        }
        if (span.start < start) spans.push({...span, end: start});
        if (span.end > end) spans.push({...span, start: end});
    }
    if (NOTE_STYLES.includes(style) && (!covered || ['h1', 'h2'].includes(style)))
        spans.push({start, end, style});
    return {...state, spans: normalizeSpans(spans, length(state.text))};
}

export function toggleBullets(state, start, end = start) {
    const [first, last] = lineRange(state.text, start, end);
    const lines = chars(state.text).slice(first, last).join('').split('\n');
    const remove = lines.every(line => line.startsWith('• '));
    let offset = first, cursor = start, bound = end;
    const edits = lines.map(line => {
        const at = offset;
        offset += length(line) + 1;
        return {start: at, end: at + (remove ? 2 : 0), insert: remove ? '' : line.startsWith('• ') ? '' : '• '};
    });
    for (const edit of edits.reverse()) {
        state = replaceRange(state, edit.start, edit.end, edit.insert);
        cursor = movePosition(cursor, edit); bound = movePosition(bound, edit);
    }
    return {...state, cursor, bound};
}

export function noteKeyEdit(state, start, end, key) {
    if (start > end) [start, end] = [end, start];
    const [first, last] = lineRange(state.text, start);
    const line = chars(state.text).slice(first, last).join('');
    const prefix = /^(• |[☐☑] )/u.exec(line)?.[0];
    if (key === 'Backspace') {
        if (prefix && start === end && start === first + 2)
            return replaceRange(state, first, first + 2, '');
        return null;
    }
    if (prefix && start === end && line === prefix)
        return replaceRange(state, first, first + 2, '');
    return replaceRange(state, start, end, `\n${prefix ? prefix === '• ' ? prefix : '☐ ' : ''}`, []);
}

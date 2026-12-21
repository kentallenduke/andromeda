import {mightBeEvent, parseEvent} from './glintEvent.js';
import {tableFromWords} from './glintTable.js';
import {assembleOcrText} from './screenCapture.js';

export function planGlintChips({visible, reserve, ocr, recognized, visionPending, category}, model, today, options) {
    if (visible && !reserve)
        return null;

    let actions = [];
    if (ocr) {
        actions = null;
    } else if (recognized) {
        const {text, words} = recognized;
        const table = tableFromWords(words);
        const canAskForTable = model && words.length >= 4;
        // Wait only if the category can change the actions we show.
        if (!table && canAskForTable && visionPending) {
            actions = null;
        } else {
            if (table || canAskForTable && category === 'data')
                actions.push({kind: 'table', table});
            const event = parseEvent(text, today, options);
            if (event || model && mightBeEvent(text))
                actions.push({kind: 'event', event});
            if (actions.length < 2 && confidentText(words))
                actions.push({kind: 'note'});
        }
    }

    if (visible && !actions)
        return null;
    return {actions: actions ?? [], reserve: actions === null, keepTop: visible};
}

const letters = text => text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;

// Tesseract reads round icons as short words such as "ry)" or "(8)", with low confidence (spec 139 Rev 2026-12-20).
// Tesseract can also score a correctly read word low ("9:40" at 15), so only short words at a line's ends are dropped.
export function glintNoteText(words) {
    const byLine = Map.groupBy(words, word => word.line);
    const kept = words.filter(word => {
        const line = byLine.get(word.line);
        return word.conf >= 50 || letters(word.text) > 2 || word !== line[0] && word !== line.at(-1);
    });
    const lines = Map.groupBy(kept, word => word.line);
    const text = assembleOcrText(kept.filter(word => {
        const line = lines.get(word.line);
        return line.some(entry => letters(entry.text) > 2) ||
            line.reduce((sum, entry) => sum + entry.conf, 0) / line.length >= 80;
    }));
    return [...text].slice(0, 20_000).join('');
}

function confidentText(words) {
    const weight = words.reduce((sum, word) => sum + letters(word.text), 0);
    return weight > 0 && words.reduce((sum, word) => sum + letters(word.text) * word.conf, 0) / weight >= 60 &&
        letters(glintNoteText(words)) >= 3;
}

export function storedFieldBounds(field, fieldsBox) {
    let {y1, y2} = field.allocation;
    for (let parent = field.get_parent(); parent !== fieldsBox; parent = parent.get_parent()) {
        const offset = parent.allocation.y1;
        y1 += offset;
        y2 += offset;
    }
    return Number.isFinite(y1) && Number.isFinite(y2) ? [Math.floor(y1), Math.ceil(y2)] : null;
}

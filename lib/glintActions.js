import {mightBeEvent, parseEvent} from './glintEvent.js';
import {tableFromWords} from './glintTable.js';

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
            if (actions.length < 2 && text.match(/[\p{L}\p{N}]/gu)?.length >= 3)
                actions.push({kind: 'note'});
        }
    }

    if (visible && !actions)
        return null;
    return {actions: actions ?? [], reserve: actions === null, keepTop: visible};
}

export function glintNoteText(text) {
    return [...text].slice(0, 20_000).join('');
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

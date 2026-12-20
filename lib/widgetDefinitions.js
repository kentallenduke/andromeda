import {missingWidget} from './widgets/declarativeModel.js';

export const NOTE_WIDGETS = [
    ['note', 'Single note', 'Pin a note or checklist', [4, 3], [1, 1]],
    ['note-collection', 'Note collection', 'Your local notes and capture actions', [4, 3], [2, 2]],
    ['note-capture', 'Quick capture', 'New note, checklist, paste and find', [4, 1], [2, 1]],
].map(([kind, title, description, spans, minSpans]) => ({kind, app: 'Notes', icon: 'andromeda-note-category-symbolic',
    fallbackIcon: 'andromeda-note-category-symbolic', title, description, spans, minSpans, maxSpans: [8, 8],
    keepAspect: false}));

// Quick Note can open the shared desktop store before the desktop loads.
const earlyWidgets = NOTE_WIDGETS;
let listWidgets = () => earlyWidgets;
let createMissingWidget;

export function registerWidgetDefinitions(list, createMissing) {
    listWidgets = list;
    createMissingWidget = createMissing;
}

export function widgetDefinition(kind) {
    const definition = listWidgets().find(widget => widget.kind === kind);
    if (definition)
        return definition;
    if (typeof kind !== 'string')
        return null;
    const missing = missingWidget(kind);
    if (createMissingWidget)
        missing.create = context => createMissingWidget(context, missing);
    return missing;
}

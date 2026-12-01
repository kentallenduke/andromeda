import {missingWidget} from './widgets/declarativeModel.js';

export const NOTE_WIDGETS = [
    ['note', 'Single note', 'Pin a note or checklist', [4, 3], [1, 1]],
    ['note-collection', 'Note collection', 'Your local notes and capture actions', [4, 3], [2, 2]],
    ['note-capture', 'Quick capture', 'New note, checklist, paste and find', [4, 1], [2, 1]],
].map(([kind, title, description, spans, minSpans]) => ({kind, app: 'Notes', icon: 'andromeda-note-category-symbolic',
    fallbackIcon: 'andromeda-note-category-symbolic', title, description, spans, minSpans, maxSpans: [8, 8],
    keepAspect: false}));

export const CAT_WIDGET = {
    kind: 'sleepy-cat', app: 'Toys', icon: 'applications-games-symbolic', fallbackIcon: 'applications-games-symbolic',
    title: 'Sleepy cat', description: 'A cat that naps on your desktop', spans: [2, 2], minSpans: [1, 1], maxSpans: [2, 2],
    keepAspect: true, maxCopies: 1,
};

// Quick Note can open the shared desktop store before the desktop loads. Its
// initial lookup still supplies the cat's copy limit when restoring the layout.
const earlyWidgets = [...NOTE_WIDGETS, CAT_WIDGET];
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

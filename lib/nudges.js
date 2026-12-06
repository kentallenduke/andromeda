import {accelerators, ANDROMEDA, MUTTER_KEYS, WM_KEYS} from './shortcutCatalog.js';

const MAX_SHOWS = 3;
const COPY_WINDOW_MS = 10 * 60 * 1000;

const CONTENT = {
    clipboard: {
        icon: 'andromeda-paste-symbolic',
        title: 'Paste something from earlier',
        body: ([{prefix, key}]) => `Press ${prefix}${key} to see everything you copied, right at the pointer.`,
        buttonLabel: 'Show me',
        shortcuts: [[ANDROMEDA, 'clipboard-shortcut']],
    },
    desks: {
        icon: 'desk-switcher-symbolic',
        title: 'Give each task its own desk',
        body: ([previous, next]) => `Add a desk for each task. ${shortcutPair(previous, next, 'and')} move between desks.`,
        buttonLabel: 'Add a desk',
        shortcuts: [[ANDROMEDA, 'desks-switch-previous'], [ANDROMEDA, 'desks-switch-next']],
    },
    'keyboard-quarters': {
        icon: 'andromeda-tile-top-left-symbolic',
        title: 'Snap without dragging',
        body: ([left, right, up, down]) =>
            `${shortcutPair(left, right, 'or')} fills half the screen. Then ${shortcutPair(up, down, 'or')} makes it a quarter.`,
        buttonLabel: 'Learn more',
        shortcuts: [[MUTTER_KEYS, 'toggle-tiled-left'], [MUTTER_KEYS, 'toggle-tiled-right'],
            [WM_KEYS, 'maximize'], [WM_KEYS, 'unmaximize']],
    },
};

const MODIFIERS = new Map([
    ['control', 'Ctrl'], ['ctrl', 'Ctrl'], ['primary', 'Ctrl'], ['alt', 'Alt'], ['mod1', 'Alt'],
    ['shift', 'Shift'], ['super', 'Super'], ['mod4', 'Super'], ['hyper', 'Hyper'], ['meta', 'Meta'],
]);
const MODIFIER_ORDER = ['Ctrl', 'Alt', 'Shift', 'Super', 'Hyper', 'Meta'];
const KEYS = new Map([
    ['Left', '←'], ['Right', '→'], ['Up', '↑'], ['Down', '↓'], ['bracketleft', '['], ['bracketright', ']'],
]);

function shortcutParts(accelerator) {
    const mods = Array.from(accelerator.matchAll(/<([^>]+)>/g), ([, name]) =>
        MODIFIERS.get(name.toLowerCase()) ?? name);
    const prefix = [...MODIFIER_ORDER.filter(name => mods.includes(name)),
        ...mods.filter(name => !MODIFIER_ORDER.includes(name))].map(name => `${name}+`).join('');
    const key = accelerator.replace(/<[^>]+>/g, '');
    return {prefix, key: KEYS.get(key) ?? (key.length === 1 ? key.toUpperCase() : key.replaceAll('_', ' '))};
}

function shortcutPair(first, second, conjunction) {
    const {prefix, key} = second;
    return `${first.prefix}${first.key} ${conjunction} ${first.prefix === prefix ? '' : prefix}${key}`;
}

export function nudgeContent(id, readShortcuts) {
    if (!Object.hasOwn(CONTENT, id))
        return null;
    const {shortcuts, body, ...content} = CONTENT[id];
    const active = shortcuts.map(([schema, key]) => accelerators(readShortcuts(schema, key))[0]);
    if (active.some(shortcut => !shortcut))
        return null;
    return {...content, body: body(active.map(shortcutParts))};
}

export function localNudgeDay(now = new Date()) {
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${now.getFullYear()}-${month}-${day}`;
}

export function parseNudgeState(json) {
    let data;
    try {
        data = JSON.parse(json);
    } catch {
        return {};
    }
    const state = {};
    for (const id of Object.keys(CONTENT)) {
        const shown = data?.[id]?.shown;
        if (Number.isSafeInteger(shown) && shown >= 0)
            state[id] = {shown};
    }
    if (typeof data?.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.day))
        state.day = data.day;
    return state;
}

export function serializeNudgeShown(state, id, day) {
    return JSON.stringify({...state, [id]: {shown: (state[id]?.shown ?? 0) + 1}, day});
}

export function nudgeBlocker(id, state, day, {enabled, used, sessionMode, fullscreen, dnd, modal, overview, shortcutSet}) {
    if (!enabled || sessionMode !== 'user' || fullscreen || dnd || !shortcutSet || used.includes(id) ||
        (state[id]?.shown ?? 0) >= MAX_SHOWS || state.day === day)
        return 'ineligible';
    // The overview holds its own modal grab, so wait for its hidden signal first.
    if (overview)
        return 'overview';
    return modal ? 'modal' : null;
}

export function deskNudgeTriggered(deskCount, windowCount) {
    return deskCount === 1 && windowCount >= 8;
}

export class NudgeTriggers {
    constructor() {
        this._copies = [];
        this._dragTiles = 0;
    }

    clipboardCopy(nowMs) {
        this._copies = [...this._copies.filter(time => nowMs - time <= COPY_WINDOW_MS), nowMs].slice(-3);
        return this._copies.length === 3;
    }

    dragTile() {
        this._dragTiles = Math.min(3, this._dragTiles + 1);
        return this._dragTiles === 3;
    }

    shown(id) {
        if (id === 'clipboard')
            this._copies = [];
        if (id === 'keyboard-quarters')
            this._dragTiles = 0;
    }
}

import {nudgePosition} from './nudgePosition.js';

const EDITOR = /^(emacs|gvim|neovide)$/iu;
// The exact targets read by St.Clipboard.get_text in st-clipboard.c.
const TEXT_MIMETYPES = new Set(['text/plain;charset=utf-8', 'UTF8_STRING', 'text/plain', 'STRING']);
export const EMPTY_PASTE_PLACEMENT = {side: 'below', gap: 8, align: 'start', offset: -20, flip: true};

export function hasOnlyTextMimetypes(mimetypes) {
    return mimetypes.every(mime => TEXT_MIMETYPES.has(mime));
}

export function isBlankClipboard(mimetypes, text) {
    return mimetypes.length === 0 || (text === '' && hasOnlyTextMimetypes(mimetypes));
}

export function shouldArmEmptyPaste({enabled, sessionMode, clipboardEmpty, windowFocused,
    fullscreen, shellFocused, textFocused, terminalPurpose, terminalWindow, wmClass}) {
    return enabled && sessionMode === 'user' && clipboardEmpty && windowFocused &&
        !fullscreen && !shellFocused && textFocused && !terminalPurpose &&
        !terminalWindow && !EDITOR.test(wmClass ?? '');
}

function containsPoint(rect, x, y) {
    return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
}

export function emptyPasteAnchor(caret, [x, y], frame) {
    if (caret)
        return caret;
    if (containsPoint(frame, x, y))
        return {x, y, height: 0};
    return {x: frame.x + frame.width / 2, y: frame.y + frame.height / 2, height: 0};
}

export function emptyPasteMonitor(monitors, anchor, fallback) {
    return monitors.find(monitor => containsPoint(monitor, anchor.x, anchor.y)) ?? fallback;
}

export function emptyPastePosition({x: anchorX, y: anchorY, height: anchorHeight}, width, height, area, scale) {
    const rect = {x: anchorX, y: anchorY, width: 0, height: anchorHeight};
    const {x, y, side} = nudgePosition(rect, {width, height}, area, scale, EMPTY_PASTE_PLACEMENT);
    return {x, y, above: side === 'above'};
}

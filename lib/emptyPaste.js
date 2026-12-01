const EDITOR = /^(emacs|gvim|neovide)$/iu;
// The exact targets read by St.Clipboard.get_text in st-clipboard.c.
const TEXT_MIMETYPES = new Set(['text/plain;charset=utf-8', 'UTF8_STRING', 'text/plain', 'STRING']);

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

export function emptyPastePosition(anchor, width, height, area, scale) {
    const gap = 8 * scale;
    const below = anchor.y + anchor.height + gap;
    const bottom = area.y + area.height - gap;
    const above = below + height > bottom;
    const x = anchor.x - 20 * scale;
    const y = above ? anchor.y - gap - height : below;
    return {
        x: Math.round(Math.max(area.x + gap, Math.min(x, area.x + area.width - gap - width))),
        y: Math.round(Math.max(area.y + gap, Math.min(y, bottom - height))),
        above,
    };
}

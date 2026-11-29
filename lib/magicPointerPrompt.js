export function sanitizePromptText(text) {
    return text.replace(/[\t\r\n\v\f\u0085\u2028\u2029]+/g, ' ');
}

export function promptHeightCap(lineHeight) {
    return Math.ceil(5 * lineHeight);
}

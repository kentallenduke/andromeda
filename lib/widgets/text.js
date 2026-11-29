export function singleLineText(value) {
    // Keep spacing within a line. Replace whitespace runs that contain a line break.
    return value.replace(/[\s\u0085]+/gu,
        whitespace => /[\r\n\v\f\u0085\u2028\u2029]/u.test(whitespace) ? ' ' : whitespace);
}

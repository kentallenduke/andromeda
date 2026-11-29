import {RESTORE_FILE, appWindowRadius, gtk3WindowCss, gtk4WindowCss, restoreGlyphSvg} from '../lib/appWindowShape.js';

function assert(value, message) {
    if (!value)
        throw new Error(message);
}

function rules(css, toolkit) {
    const source = css.replace(/\/\*[\s\S]*?\*\//g, '').trim();
    const rule = /([^{}]+)\{([^{}]+)\}\s*/gy;
    const result = [];
    let end = 0;
    for (const match of source.matchAll(rule)) {
        const [, selector, body] = match;
        result.push([selector.split(',').map(part => part.trim()), body.trim()]);
        end = match.index + match[0].length;
    }
    assert(end === source.length && result.length, `${toolkit} CSS has balanced braces`);
    return result;
}

const gtk4 = gtk4WindowCss();
const gtk4Rules = rules(gtk4, 'GTK 4');
const rounded = gtk4Rules.filter(([, body]) => body.includes('--window-radius: 16px'));
assert(rounded.length === 1 && rounded[0][0].join() === 'window.csd' && !gtk4.includes(':root'),
    'GTK 4 sets the rounded radius only on window.csd');
const square = gtk4Rules.filter(([, body]) => body === '--window-radius: 0px;');
assert(square.length === 1 && square[0][0].join() === [
    'window.csd.maximized', 'window.csd.fullscreen', 'window.csd.tiled', 'window.csd.tiled-top',
    'window.csd.tiled-left', 'window.csd.tiled-right', 'window.csd.tiled-bottom', 'window.solid-csd',
].join(), 'GTK 4 includes all seven square states and solid CSD');
assert(gtk4Rules.some(([selectors, body]) =>
    selectors.includes('windowcontrols') && body.includes('border-spacing: 3px;')),
    'GTK 4 window controls use 3 px spacing');
assert(gtk4Rules.some(([selectors, body]) =>
    selectors.includes('windowcontrols > button') && body.includes('padding: 0 1px;')) &&
    !gtk4Rules.some(([selectors, body]) => selectors.some(selector => selector.includes('windowcontrols > button')) &&
        /padding:\s*0\s+(?:2|8)px\b/.test(body)), 'GTK 4 window buttons use 1 px side padding');
assert(gtk4Rules.some(([selectors, body]) =>
    selectors.includes('headerbar > windowhandle > box') && body.includes('padding: 5px 7px;')) &&
    gtk4Rules.some(([selectors, body]) =>
        selectors.includes('headerbar.default-decoration > windowhandle > box') && body.includes('padding: 5px 4px;')),
    'GTK 4 header boxes use 7 px side padding and default decorations use 4 px');
const defaultButton = 'headerbar.default-decoration windowcontrols > button';
const defaultImage = `${defaultButton} > image`;
const sharedImageIndex = gtk4Rules.findIndex(([selectors]) =>
    selectors.includes('windowcontrols > button > image') && selectors.includes(defaultImage));
assert(sharedImageIndex >= 0 && gtk4Rules[sharedImageIndex][1].includes('min-width: 20px;') &&
    gtk4Rules[sharedImageIndex][1].includes('min-height: 20px;'),
    'GTK 4 shared window button images use 20 px minimum dimensions');
assert(sharedImageIndex >= 0 && gtk4Rules.some(([selectors, body], index) =>
    index > sharedImageIndex && selectors.includes(defaultButton) &&
    body.includes('min-width: 28px;') && body.includes('min-height: 32px;') && body.includes('padding: 0 1px;')) &&
    gtk4Rules.some(([selectors, body], index) =>
        index > sharedImageIndex && selectors.includes(defaultImage) && body.includes('padding: 4px;')),
    'GTK 4 default-decoration button and image overrides follow the shared image rule');
assert(gtk4Rules.some(([selectors, body]) =>
    selectors.includes('.background.chromium windowcontrols > button') &&
    body.includes('padding: 0;') && body.includes('background: none;')),
    'GTK 4 Chromium window buttons have zero padding and a transparent background');
assert(gtk4Rules.some(([selectors, body], index) =>
    index > sharedImageIndex && selectors.includes('.background.chromium windowcontrols > button > image') &&
    body.includes('min-width: 0;') && body.includes('min-height: 0;') && body.includes('padding: 8px;')),
    'GTK 4 Chromium window button images override the shared rule with zero minimum dimensions and 8 px padding');
const chromiumHeader = gtk4Rules.filter(([selectors]) => selectors.includes('.background.chromium headerbar.titlebar'));
assert(chromiumHeader.length === 1, 'GTK 4 has one Chromium titlebar rule');
const [, chromiumHeaderBody] = chromiumHeader[0];
assert(chromiumHeaderBody.includes('padding-left: 7px;') && chromiumHeaderBody.includes('padding-right: 7px;') &&
    !/(?:^|;\s*)padding(?:-top|-bottom)?\s*:/.test(chromiumHeaderBody),
    'GTK 4 Chromium titlebar uses 7 px side padding only');

const gtk3 = gtk3WindowCss();
const gtk3Rules = rules(gtk3, 'GTK 3');
assert(!/var\(|color-mix|--/.test(gtk3), 'GTK 3 does not use CSS variables or color-mix');
assert(!gtk3.includes('chromium'), 'GTK 3 has no Chromium rules');
assert(gtk3Rules.some(([selectors, body]) =>
    selectors.includes('button.titlebutton:not(.appmenu)') && body.includes('margin: 5px 0 4px 0;')) &&
    !gtk3Rules.some(([selectors, body]) => selectors.some(selector => selector.includes('button.titlebutton') &&
        ((selector.includes(':first-child') && body.includes('margin-left:')) ||
            (selector.includes(':last-child') && body.includes('margin-right:'))))),
    'GTK 3 title buttons use zero side margins, including at the edges');
const decorations = gtk3Rules.flatMap(([selectors]) => selectors).filter(selector => /(^|\s)decoration$/.test(selector));
assert(decorations.join() === [
    'window.csd:not(.popup) > decoration', 'window.csd.maximized > decoration',
    'window.csd.fullscreen > decoration', 'window.csd.tiled > decoration', 'window.csd.tiled-top > decoration',
    'window.csd.tiled-right > decoration', 'window.csd.tiled-bottom > decoration', 'window.csd.tiled-left > decoration',
    'window.solid-csd > decoration',
].join(), 'GTK 3 scopes decoration rules to CSD windows');
const headerCorners = gtk3Rules.slice(2, 9);
assert(headerCorners.map(([selectors]) => selectors.length).join() === '14,2,14,4,2,4,64',
    'GTK 3 preserves the seven Adwaita header corner selector lists');
for (const [, body] of headerCorners)
    assert(/^(?:border-(?:top-(?:left|right)-)?radius: (?:16px|15px|0); ?)+$/.test(body),
        `GTK 3 uses mapped header corner radii: ${body}`);

const svg = restoreGlyphSvg();
const [, ...drawingTags] = svg.match(/<[a-z][^>]*>/gi) ?? [];
assert(drawingTags.length === 2 && drawingTags.every(tag => /^<path\s/.test(tag) && /\sfill=/.test(tag)) &&
    !/\bstroke\b/.test(svg), 'restore glyph uses only filled paths');
assert(RESTORE_FILE === 'andromeda-window-restore-symbolic.svg', 'restore glyph uses the symbolic filename');
const recoloredGlyph = `-gtk-recolor(url("${RESTORE_FILE}"))`;
for (const [toolkit, css] of [['GTK 4', gtk4], ['GTK 3', gtk3]])
    assert(css.includes(recoloredGlyph) && !css.replaceAll(recoloredGlyph, '').includes(RESTORE_FILE),
        `${toolkit} references the restore glyph only through -gtk-recolor()`);
const chromiumRestoreButton = '.background.chromium.maximized windowcontrols > button.maximize';
const gtk4RestoreSelectors = gtk4Rules.filter(([, body]) => body.includes(RESTORE_FILE)).flatMap(([selectors]) => selectors);
assert(gtk4RestoreSelectors.join() === [
    'window.maximized windowcontrols > button.maximize > image', chromiumRestoreButton,
].join(), 'GTK 4 scopes the restore glyph to maximized window images and Chromium buttons');
const gtk4RestoreIndex = gtk4Rules.findIndex(([selectors]) => selectors.includes(gtk4RestoreSelectors[0]));
assert(gtk4RestoreIndex >= 0 && gtk4Rules.some(([selectors, body], index) =>
    index > gtk4RestoreIndex &&
    selectors.includes(`${chromiumRestoreButton} > image`) &&
    /(?:^|;\s*)color: transparent;/.test(body) && body.includes('background-image: none;')),
    'GTK 4 clears the maximized Chromium restore image after the general restore rule');
assert(gtk4Rules.some(([selectors, body]) =>
    selectors.includes(`${chromiumRestoreButton}:hover`) &&
    body.includes('background-color: color-mix(in srgb, currentColor 8%, transparent);')),
    'GTK 4 uses an 8% hover background on the Chromium restore button');
assert(gtk4Rules.some(([selectors, body]) =>
    selectors.includes(`${chromiumRestoreButton}:active`) &&
    body.includes('background-color: color-mix(in srgb, currentColor 16%, transparent);')),
    'GTK 4 uses a 16% active background on the Chromium restore button');
const gtk3RestoreSelectors = gtk3Rules.filter(([, body]) =>
    body.includes(RESTORE_FILE) || body.includes('-gtk-icon-transform: scale(0);')).flatMap(([selectors]) => selectors);
assert(gtk3RestoreSelectors.join() === [
    '.maximized button.titlebutton.maximize > image', '.maximized button.titlebutton.maximize',
].join(), 'GTK 3 scopes both restore rules to maximized windows');

const keys = ['dynamic-color-enabled', 'dynamic-color-apps', 'app-window-shape'];
for (const off of [null, ...keys]) {
    const settings = {get_boolean: key => keys.includes(key) && key !== off};
    assert(appWindowRadius(settings) === (off ? 15 : 16), `app window radius with ${off ?? 'no key'} off`);
}
print('app window shape: PASS (GTK 4 and GTK 3 CSS, restore glyph, window radii)');

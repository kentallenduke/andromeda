import {RESTORE_FILE, appWindowRadius, gtk3WindowCss, gtk4WindowCss, restoreGlyphSvg} from '../lib/appWindowShape.js';

function assert(value, message) {
    if (!value)
        throw new Error(message);
}

function rules(css, toolkit) {
    const source = css.replace(/\/\*[\s\S]*?\*\//g, '').trim();
    const rule = /([^{}]+)\{((?:[^{}]|\{[^{}]*\})+)\}\s*/gy;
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

function setsShadowOrOutline([, body]) {
    return /(?:^|;)\s*(?:outline|box-shadow)\s*:/i.test(body);
}

function assertShadowPair(shadowRules, selectors, rings, label, outline = '') {
    assert(shadowRules.length === 2, `${label} has exactly two window shadow rules`);
    const [focusedRing, backdropRing] = rings;
    const bodies = [
        `${outline}box-shadow: 0 0 0 1px ${focusedRing}, 0 0 24px rgba(0, 0, 0, 0.098), ` +
            '0 16px 24px rgba(0, 0, 0, 0.2), 0 0 12px transparent, 0 6px 12px transparent;',
        `box-shadow: 0 0 0 1px ${backdropRing}, 0 0 24px transparent, 0 16px 24px transparent, ` +
            '0 0 12px rgba(0, 0, 0, 0.039), 0 6px 12px rgba(0, 0, 0, 0.122);',
    ];
    for (const [index, [ruleSelectors, body]] of shadowRules.entries()) {
        assert(ruleSelectors.join() === selectors[index], `${label} shadow selector matches ${selectors[index]}`);
        assert(body.replace(/\s+/g, ' ') === bodies[index], `${label} declarations match for ${selectors[index]}`);
    }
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
const chromiumButton = '.background.chromium windowcontrols > button';
const chromiumResetIndex = gtk4Rules.findIndex(([selectors, body]) =>
    selectors.includes(chromiumButton) && body.includes('background: none;'));
assert(chromiumResetIndex >= 0 && gtk4Rules[chromiumResetIndex][1].includes('padding: 0;'),
    'GTK 4 Chromium window buttons have zero padding and a transparent background');
assert(gtk4Rules.some(([selectors, body], index) =>
    index > sharedImageIndex && selectors.includes(`${chromiumButton} > image`) &&
    body.includes('min-width: 0;') && body.includes('min-height: 0;') && body.includes('padding: 8px;') &&
    /(?:^|;\s*)color: transparent;/.test(body) && body.includes('background-image: none;')),
    'GTK 4 Chromium images override the shared rule, preserve the 32 px button and hide the stock glyph');
assert(gtk4Rules.some(([selectors, body], index) =>
    index > chromiumResetIndex && selectors.includes(chromiumButton) &&
    body.includes('border-radius: 9999px;') && body.includes('background-size: 20px 20px;')),
    'GTK 4 sizes Chromium glyphs to 20 px and rounds the buttons after the background reset');
for (const button of ['minimize', 'maximize', 'close']) {
    const iconRules = gtk4Rules.filter(([selectors]) => selectors.includes(`${chromiumButton}.${button}`));
    assert(iconRules.length === 1 &&
        iconRules[0][1].includes(`background-image: -gtk-icontheme("window-${button}-symbolic");`),
        `GTK 4 has one Chromium ${button} rule using the icon theme glyph`);
}
assert(gtk4Rules.some(([selectors, body]) =>
    selectors.includes(`${chromiumButton}:hover`) &&
    body.includes('background-color: color-mix(in srgb, currentColor 8%, transparent);')),
    'GTK 4 uses an 8% hover background on Chromium buttons');
assert(gtk4Rules.some(([selectors, body]) =>
    selectors.includes(`${chromiumButton}:active`) &&
    body.includes('background-color: color-mix(in srgb, currentColor 16%, transparent);')),
    'GTK 4 uses a 16% active background on Chromium buttons');
const contrastMedia = '@media (prefers-contrast: more)';
const highContrast = gtk4Rules.filter(([selectors, body]) =>
    selectors.includes(contrastMedia) && body.includes(chromiumButton));
assert(highContrast.length === 1, 'GTK 4 has one Chromium High Contrast media block');
assert(rules(highContrast[0][1], 'GTK 4 High Contrast').some(([selectors, body]) =>
    selectors.includes(chromiumButton) &&
    body.includes('box-shadow: inset 0 0 0 1px color-mix(in srgb, currentColor 50%, transparent);')),
    'GTK 4 High Contrast outlines Chromium buttons with a 50% currentColor mix');
const chromiumShadowResetIndex = gtk4Rules.findIndex(([selectors, body]) =>
    selectors.includes(chromiumButton) && body.includes('box-shadow: none;'));
assert(chromiumShadowResetIndex >= 0 && gtk4Rules.indexOf(highContrast[0]) > chromiumShadowResetIndex,
    'GTK 4 High Contrast follows the Chromium box-shadow reset');
assert(!gtk4Rules.some(([selectors]) => selectors.some(selector =>
    selector.startsWith('.background.chromium.maximized ') && /:(?:hover|active)\b/.test(selector))),
    'GTK 4 has no maximized-only Chromium hover or active rules');
const chromiumHeader = gtk4Rules.filter(([selectors]) => selectors.includes('.background.chromium headerbar.titlebar'));
assert(chromiumHeader.length === 1, 'GTK 4 has one Chromium titlebar rule');
const [, chromiumHeaderBody] = chromiumHeader[0];
assert(chromiumHeaderBody.includes('padding-left: 7px;') && chromiumHeaderBody.includes('padding-right: 7px;') &&
    !/(?:^|;\s*)padding(?:-top|-bottom)?\s*:/.test(chromiumHeaderBody),
    'GTK 4 Chromium titlebar uses 7 px side padding only');

const exclusions = ':not(.tiled):not(.tiled-top):not(.tiled-left):not(.tiled-right):not(.tiled-bottom)' +
    ':not(.maximized):not(.fullscreen):not(.solid-csd)';
const gtk4Window = `window.csd${exclusions}`;
const gtk4ShadowSelectors = [gtk4Window, `${gtk4Window}:backdrop`];
const lightRings = ['rgba(189, 193, 198, 0.302)', 'rgba(189, 193, 198, 0.196)'];
const darkRings = ['rgba(154, 160, 166, 0.341)', 'rgba(154, 160, 166, 0.2)'];
const contrastRings = ['rgba(0, 0, 0, 0.8)', 'rgba(0, 0, 0, 0.8)'];
const gtk4ShadowGroups = gtk4Rules.flatMap(rule => {
    const [selectors, body] = rule;
    const selector = selectors.join();
    if (/^@media\b/.test(selector)) {
        const shadows = rules(body, `GTK 4 ${selector}`).filter(setsShadowOrOutline);
        return shadows.length ? [[selector, shadows]] : [];
    }
    return setsShadowOrOutline(rule) ? [['', [rule]]] : [];
});
assert(gtk4ShadowGroups.map(([media]) => media).join() === [
    '', contrastMedia, '', '', '@media (prefers-color-scheme: dark)', contrastMedia,
].join(), 'GTK 4 has the expected top-level and media groups for shadows and outlines, in order');
const [[chromiumReset], chromiumContrast, [lightFocused], [lightBackdrop], darkShadows, contrastShadows] =
    gtk4ShadowGroups.map(([, shadows]) => shadows);
assert(chromiumReset[0].join() === chromiumButton && chromiumContrast.length === 1 &&
    chromiumContrast[0][0].join() === chromiumButton, 'GTK 4 exempts exactly the two Chromium button rules');
assertShadowPair([lightFocused, lightBackdrop], gtk4ShadowSelectors, lightRings, 'GTK 4 light', 'outline: none; ');
assertShadowPair(darkShadows, gtk4ShadowSelectors, darkRings, 'GTK 4 dark');
assertShadowPair(contrastShadows, gtk4ShadowSelectors, contrastRings, 'GTK 4 high contrast');

const gtk3 = gtk3WindowCss(false);
const gtk3Rules = rules(gtk3, 'GTK 3');
const gtk3Dark = gtk3WindowCss(true);
const gtk3Window = `window.csd:not(.popup)${exclusions}`;
const gtk3ShadowSelectors = [`${gtk3Window} > decoration`, `${gtk3Window}:backdrop > decoration`];
const gtk3ButtonShadowSelectors = [
    'button.titlebutton:not(.appmenu), .default-decoration.titlebar:not(headerbar) button.titlebutton, ' +
        'headerbar.default-decoration button.titlebutton',
    'button.titlebutton:hover:not(.appmenu), button.titlebutton:backdrop:hover:not(.appmenu)',
    'button.titlebutton:active:not(.appmenu), button.titlebutton:hover:active:not(.appmenu)',
];
const recoloredGlyph = `-gtk-recolor(url("${RESTORE_FILE}"))`;
const gtk3RestoreButton = '.maximized button.titlebutton.maximize';
const gtk3RestoreButtonSelectors = [
    gtk3RestoreButton, `${gtk3RestoreButton}:hover`, `${gtk3RestoreButton}:active`, `${gtk3RestoreButton}:backdrop`,
];
const gtk3ChromiumButton = `${chromiumButton}.titlebutton`;
const gtk3ChromiumRestoreButton = '.background.chromium.maximized windowcontrols > button.titlebutton.maximize';
const glyphPlacement = 'background-size: 20px 20px; background-position: center; background-repeat: no-repeat;';
const restoreBackground = `background-image: ${recoloredGlyph};`;
const gtk3ChromiumRules = [
    [`${gtk3ChromiumButton} > image`, 'color: transparent;'],
    [gtk3ChromiumButton, glyphPlacement],
    ...['minimize', 'maximize', 'close'].map(button => [
        `${gtk3ChromiumButton}.${button}`, `background-image: -gtk-icontheme("window-${button}-symbolic");`,
    ]),
    [gtk3ChromiumRestoreButton, restoreBackground],
];
for (const [css, cssRules, rings, label] of [
    [gtk3, gtk3Rules, lightRings, 'GTK 3 light'],
    [gtk3Dark, rules(gtk3Dark, 'GTK 3 dark'), darkRings, 'GTK 3 dark'],
]) {
    assert(!/var\(|color-mix|--/.test(css), `${label} does not use CSS variables or color-mix`);
    assert(!cssRules.some(([selectors]) => selectors.includes('decoration')), `${label} has no bare decoration rule`);
    const shadows = cssRules.filter(setsShadowOrOutline);
    assert(gtk3ButtonShadowSelectors.every((selectors, index) => shadows[index]?.[0].join(', ') === selectors),
        `${label} exempts exactly the three title-button rules`);
    const windowShadows = shadows.slice(gtk3ButtonShadowSelectors.length);
    assertShadowPair(windowShadows, gtk3ShadowSelectors, rings, label);

    const activeIndex = cssRules.findIndex(([selectors]) =>
        selectors.includes('button.titlebutton:hover:active:not(.appmenu)'));
    const restoreIndex = cssRules.findIndex(([selectors]) => selectors.includes(gtk3RestoreButton));
    assert(activeIndex >= 0 && restoreIndex > activeIndex,
        `${label} puts the restore rule after the pressed title-button rule`);
    const [restoreSelectors, restoreBody] = cssRules[restoreIndex];
    assert(restoreSelectors.join() === gtk3RestoreButtonSelectors.join() &&
        restoreBody.replace(/\s+/g, ' ') === `${restoreBackground} ${glyphPlacement}`,
        `${label} keeps the restore glyph in all four maximized button states`);

    const chromiumRules = cssRules.filter(([selectors]) => selectors.some(selector => selector.includes('.chromium')));
    assert(chromiumRules.length === gtk3ChromiumRules.length &&
        cssRules.indexOf(windowShadows[0]) > restoreIndex + chromiumRules.length,
        `${label} has exactly six Chromium rules before the window shadows`);
    assert(!chromiumRules.some(rule => setsShadowOrOutline(rule) || /color-mix\s*\(/i.test(rule[1])),
        `${label} Chromium rules use no shadows, outlines or color-mix`);
    for (const [index, [selector, body]] of gtk3ChromiumRules.entries()) {
        const rule = chromiumRules[index];
        assert(rule === cssRules[restoreIndex + index + 1] && rule[0].join() === selector &&
            rule[1].replace(/\s+/g, ' ') === body,
            `${label} Chromium rule follows the restore rule in order with the expected declarations: ${selector}`);
    }

    const restoreGlyphSelectors = cssRules.filter(([, body]) =>
        body.includes(RESTORE_FILE) || body.includes('-gtk-icon-transform: scale(0);')).flatMap(([selectors]) => selectors);
    assert(restoreGlyphSelectors.join() === [
        `${gtk3RestoreButton} > image`, ...gtk3RestoreButtonSelectors, gtk3ChromiumRestoreButton,
    ].join(), `${label} scopes the restore rules to maximized windows`);
}
assert(gtk3Rules.some(([selectors, body]) =>
    selectors.includes('button.titlebutton:not(.appmenu)') && body.includes('margin: 5px 0 4px 0;')) &&
    !gtk3Rules.some(([selectors, body]) => selectors.some(selector => selector.includes('button.titlebutton') &&
        ((selector.includes(':first-child') && body.includes('margin-left:')) ||
            (selector.includes(':last-child') && body.includes('margin-right:'))))),
    'GTK 3 title buttons use zero side margins, including at the edges');
const decorations = gtk3Rules.filter(([, body]) => body.startsWith('border-radius:'))
    .flatMap(([selectors]) => selectors).filter(selector => /(^|\s)decoration$/.test(selector));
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
for (const [toolkit, css] of [['GTK 4', gtk4], ['GTK 3', gtk3], ['GTK 3 dark', gtk3Dark]]) {
    assert(css.includes(recoloredGlyph) && !css.replaceAll(recoloredGlyph, '').includes(RESTORE_FILE),
        `${toolkit} references the restore glyph only through -gtk-recolor()`);
    assert(!/-gtk-icon-size\s*:\s*0(?:px)?\s*;/.test(css), `${toolkit} has no zero-sized icons`);
}
const chromiumRestoreButton = '.background.chromium.maximized windowcontrols > button.maximize';
const gtk4RestoreSelectors = gtk4Rules.filter(([, body]) => body.includes(RESTORE_FILE)).flatMap(([selectors]) => selectors);
assert(gtk4RestoreSelectors.join() === [
    'window.maximized windowcontrols > button.maximize > image', chromiumRestoreButton,
].join(), 'GTK 4 scopes the restore glyph to maximized window images and Chromium buttons');
const gtk4RestoreIndex = gtk4Rules.findIndex(([selectors]) => selectors.includes(gtk4RestoreSelectors[0]));
assert(gtk4RestoreIndex >= 0 && gtk4Rules[gtk4RestoreIndex][1].includes('-gtk-icon-size: 20px;') &&
    gtk4Rules[gtk4RestoreIndex][1].includes('-gtk-icon-filter: opacity(0);'),
    'GTK 4 hides only the theme restore glyph while keeping its 20 px icon size');
assert(gtk4RestoreIndex >= 0 && gtk4Rules.some(([selectors, body], index) =>
    index > gtk4RestoreIndex &&
    selectors.includes(`${chromiumRestoreButton} > image`) &&
    /(?:^|;\s*)color: transparent;/.test(body) && body.includes('background-image: none;')),
    'GTK 4 clears the maximized Chromium restore image after the general restore rule');
assert(!gtk4.includes('16px 16px'), 'GTK 4 has no 16 px background glyph sizes');

const keys = ['dynamic-color-enabled', 'dynamic-color-apps', 'app-window-shape'];
for (const off of [null, ...keys]) {
    const settings = {get_boolean: key => keys.includes(key) && key !== off};
    assert(appWindowRadius(settings) === (off ? 15 : 16), `app window radius with ${off ?? 'no key'} off`);
}
print('app window shape: PASS (GTK 4 and GTK 3 CSS, shadows, restore glyph, window radii)');

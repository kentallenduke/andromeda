import {RESTORE_FILE, WINDOW_GLYPH_FILES, appWindowRadius, gtk3WindowCss, gtk4WindowCss, restoreGlyphSvg,
    windowGlyphSvg} from '../lib/appWindowShape.js';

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

function ruleBody(cssRules, selector, property) {
    return cssRules.find(([selectors, body]) => selectors.includes(selector) && body.includes(property))?.[1] ?? '';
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

const glyphButtons = ['close', 'minimize', 'maximize'];
const glyphFile = name => `andromeda-window-${name}-symbolic.svg`;
const recolor = file => `-gtk-recolor(url("${file}"))`;
const glyphBackground = name => `background-image: ${recolor(glyphFile(name))};`;
const glyphPosition = 'background-position: center; background-repeat: no-repeat;';
const gtk4 = gtk4WindowCss();
const gtk4Rules = rules(gtk4, 'GTK 4');
const chromiumHeaderSelector = '.background.chromium headerbar.titlebar';
const rounded = gtk4Rules.filter(([, body]) => body.includes('--window-radius: 16px'));
assert(rounded.length === 1 && rounded[0][0].join() === 'window.csd' && !gtk4.includes(':root'),
    'GTK 4 sets the rounded radius only on window.csd');
const square = gtk4Rules.filter(([, body]) => body === '--window-radius: 0px;');
assert(square.length === 1 && square[0][0].join() === [
    'window.csd.maximized', 'window.csd.fullscreen', 'window.csd.tiled', 'window.csd.tiled-top',
    'window.csd.tiled-left', 'window.csd.tiled-right', 'window.csd.tiled-bottom', 'window.solid-csd',
].join(), 'GTK 4 includes all seven square states and solid CSD');
for (const [header, horizontal] of [['headerbar', 7], ['headerbar.default-decoration', 4]]) {
    assert(ruleBody(gtk4Rules, header, 'min-height:') === 'min-height: 36px;' &&
        ruleBody(gtk4Rules, `${header} > windowhandle > box`, 'padding:') === `padding: 3px ${horizontal}px;`,
    `GTK 4 ${header} uses a 36 px header with 3 px vertical and ${horizontal} px horizontal padding`);
}
const gtk4NativeHeader = 'window:not(.chromium) headerbar';
const stackedBars = 'window:not(.chromium) toolbarview > .top-bar .collapse-spacing';
assert(ruleBody(gtk4Rules, `${stackedBars} headerbar`, 'margin-top:') === 'margin-top: -3px; margin-bottom: -3px;' &&
    ['tabbar tabbox', 'tabbar .start-action', 'tabbar .end-action', 'searchbar > revealer > box',
        'actionbar > revealer > box', '.toolbar'].every(bar =>
        ruleBody(gtk4Rules, `${stackedBars} ${bar}`, 'padding-top:') === 'padding-top: 6px;') &&
    ruleBody(gtk4Rules, `${stackedBars} banner > revealer > widget`, 'margin-top:') === 'margin-top: 3px;',
'GTK 4 keeps the header height in a toolbar view with several top bars and the gap above the next bar');
assert(ruleBody(gtk4Rules, gtk4NativeHeader, 'padding-top:') ===
    'padding-top: 0; padding-bottom: 0; border-top-width: 0; border-bottom-width: 0;',
    'GTK 4 native headerbars keep the vertical inset entirely on the inner box');
const gtk4HeaderBox = `${gtk4NativeHeader} > windowhandle > box`;
for (const [box, child, edge] of [
    ['start:dir(ltr)', 'first', 'left'], ['end:dir(ltr)', 'last', 'right'],
    ['start:dir(rtl)', 'first', 'right'], ['end:dir(rtl)', 'last', 'left'],
]) {
    // GtkHeaderBar and AdwHeaderBar (one more wrapper widget) share the rule.
    const selectors = ['', ' > widget'].map(wrapper => `${gtk4HeaderBox}${wrapper} > box.${box} > button.text-button:${child}-child`);
    const insets = gtk4Rules.filter(([list]) => list.includes(selectors[0]));
    assert(insets.length === 1 && insets[0][0].length === 2 && selectors.every(selector => insets[0][0].includes(selector)) &&
        insets[0][1] === `margin-${edge}: 5px;`,
        `GTK 4 adds a 5 px outer margin to ${box}'s ${child} text button`);
}
const headerStep = ':not(popover):not(windowcontrols)';
const gtk4HeaderChild = (child, depth) => `${gtk4HeaderBox}${` > ${headerStep}`.repeat(depth)} > ${child}`;
const verticalMarginReset = 'margin-top: 0; margin-bottom: 0;';
const verticalBorderReset = 'border-top-width: 0; border-bottom-width: 0;';
const headerHeights = [
    ['button', '20px'], ['entry', '30px'], ['spinbutton', '30px'],
    ['toggle-group > toggle', 'calc(30px - var(---group-padding) * 2)'], ['viewswitcher.wide', '30px'],
];
for (const depth of [0, 1, 2, 3, 4, 5, 6, 7, 8]) {
    for (const child of ['entry', 'spinbutton', 'button', 'menubutton', 'switch']) {
        assert(ruleBody(gtk4Rules, gtk4HeaderChild(child, depth), 'margin-top:') === verticalMarginReset,
            `GTK 4 clears the theme's vertical header margins on ${child} ${depth} levels below the header box`);
    }
    for (const child of ['entry', 'spinbutton']) {
        assert(ruleBody(gtk4Rules, gtk4HeaderChild(child, depth), 'border-top-width:') === verticalBorderReset,
            `GTK 4 clears the vertical border of ${child} ${depth} levels below the header box`);
    }
    for (const [child, height] of headerHeights) {
        assert(ruleBody(gtk4Rules, gtk4HeaderChild(child, depth), 'min-height:') === `min-height: ${height};`,
            `GTK 4 sizes header ${child} through ${depth} containers`);
    }
}
for (const side of ['box.start', 'box.end', 'widget > box.start', 'widget > box.end']) {
    assert(ruleBody(gtk4Rules, `${gtk4HeaderBox} > ${side} > separator:not(.sidebar)`, 'margin-top:') === verticalMarginReset,
        `GTK 4 clears the theme's vertical margins on separators packed in ${side}`);
}
const gtk4HeaderResets = gtk4Rules.filter(([selectors, body]) =>
    (body === verticalMarginReset || body === verticalBorderReset) && !selectors.some(selector => selector.includes(' windowcontrols')));
assert(gtk4HeaderResets.length === 2 && gtk4HeaderResets.every(([selectors]) => selectors.every(selector => {
    const steps = selector.split(' > ');
    return steps.slice(0, 3).join(' > ') === gtk4HeaderBox && steps.slice(1).every(step => !/\s|^popover|^contents/.test(step)) &&
        (steps.at(-1) === 'separator:not(.sidebar)' ? steps.length <= 6 : steps.slice(3, -1).every(step =>
            step === headerStep));
})), 'GTK 4 header margin and border resets use child steps only and never pass through a popover');
for (const [child] of headerHeights) {
    const sizingRules = gtk4Rules.filter(([selectors, body]) =>
        body.includes('min-height:') && selectors.some(selector => selector.endsWith(` ${child}`) &&
            selector.includes('headerbar') && !selector.includes(' windowcontrols')));
    assert(sizingRules.every(([selectors]) => selectors.every(selector => {
        const target = headerHeights.find(([name]) => selector.endsWith(` > ${name}`))?.[0];
        if (!target)
            return false;
        const path = selector.slice(0, -target.length - 3);
        return path === gtk4HeaderBox || path.startsWith(`${gtk4HeaderBox} > `) &&
            path.slice(gtk4HeaderBox.length + 3).split(' > ').every(step => step === headerStep);
    })), `GTK 4 leaves theme heights on popover ${child} nodes in a headerbar`);
}
const contrastMedia = '@media (prefers-contrast: more)';
const gtk4Dividers = gtk4Rules.filter(([selectors, body]) => selectors.includes(contrastMedia) && body.includes('border-image'));
assert(gtk4Dividers.length === 1, 'GTK 4 has one High Contrast title-bar divider block');
const gtk4DividerRules = rules(gtk4Dividers[0][1], 'GTK 4 High Contrast divider');
assert(gtk4DividerRules.length === 2 && gtk4DividerRules.every(([, body]) => !/box-shadow|border(?:-bottom)?-width|margin|padding/.test(body)) &&
    ruleBody(gtk4DividerRules, gtk4NativeHeader, 'border-image:').replace(/\s+/g, ' ') ===
        'border-image: image(hsl(from color-mix(in srgb, @borders, @wm_borders_edge 0%) h s calc(l - 10))) 0 0 1 0 / 0 0 1px 0;' &&
    ruleBody(gtk4DividerRules, `${gtk4NativeHeader}:backdrop`, 'border-image-source:').replace(/\s+/g, ' ') ===
        'border-image-source: image(color-mix(in srgb, color-mix(in srgb, @borders, @theme_text_color 35%), @wm_borders_edge 0%));' &&
    gtk4Rules.indexOf(gtk4Dividers[0]) > gtk4Rules.findIndex(([selectors, body]) =>
        selectors.includes(gtk4NativeHeader) && body.includes('border-bottom-width: 0;')),
'GTK 4 High Contrast draws the built-in theme divider as a border image that takes no layout space and leaves libadwaita shadows alone');
for (const [border, ink, backdrop] of [[[135, 123, 110], 0, 253], [[104, 104, 104], 255, 48]]) {
    const luminance = rgb => rgb.reduce((value, channel, index) => {
        const srgb = channel / 255;
        return value + [0.2126, 0.7152, 0.0722][index] *
            (srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4);
    }, 0);
    const [low, high] = [luminance(border.map(channel => channel * 0.65 + ink * 0.35)),
        luminance(Array(3).fill(backdrop))].sort((a, b) => a - b);
    assert((high + 0.05) / (low + 0.05) >= 3, 'GTK 4 High Contrast makes the backdrop divider at least 3:1 against the stock header');
}
const chromiumButton = '.background.chromium windowcontrols > button';
const chromiumResetIndex = gtk4Rules.findIndex(([selectors, body]) =>
    selectors.includes(chromiumButton) && body.includes('background: none;'));
assert(chromiumResetIndex >= 0 && gtk4Rules[chromiumResetIndex][1].includes('padding: 0;'),
    'GTK 4 Chromium window buttons have zero padding and a transparent background');
assert(gtk4Rules.some(([selectors, body], index) =>
    index > chromiumResetIndex && selectors.includes(chromiumButton) &&
    body.includes('border-radius: 9999px;') && body.includes('background-size: 12px 12px;')),
    'GTK 4 sizes Chromium glyphs to 12 px and rounds the buttons after the background reset');
for (const button of glyphButtons) {
    const iconRules = gtk4Rules.filter(([selectors]) => selectors.includes(`${chromiumButton}.${button}`));
    assert(iconRules.length === 1 && iconRules[0][1] === glyphBackground(button),
        `GTK 4 has one Chromium ${button} rule using the rounded glyph`);
    assert(gtk4Rules.some(([selectors, body]) =>
        selectors.includes(`window:not(.chromium) windowcontrols > button.${button} > image`) && body === glyphBackground(button)),
    `GTK 4 puts the rounded ${button} glyph on native images only`);
}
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
const tallGtk4Headers = gtk4Rules.filter(([, body]) => body.includes('min-height: 42px;'));
assert(tallGtk4Headers.length === 1 && tallGtk4Headers[0][0].join() === chromiumHeaderSelector &&
    ruleBody(gtk4Rules, '.background.chromium headerbar > windowhandle > box', 'padding-top:') ===
        'padding-top: 5px; padding-bottom: 5px;',
    'GTK 4 reserves the 42 px header and 5 px vertical padding for Chromium');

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
    'button.titlebutton:hover:not(.appmenu), button.titlebutton:backdrop:hover:not(.appmenu), ' +
        'button.titlebutton:active:not(.appmenu), button.titlebutton:hover:active:not(.appmenu)',
];
const gtk3RestoreButton = 'window.maximized:not(.chromium) button.titlebutton.maximize';
const gtk3ChromiumButton = `${chromiumButton}.titlebutton`;
const gtk3ChromiumRestoreButton = '.background.chromium.maximized windowcontrols > button.titlebutton.maximize';
const glyphPlacement = `background-size: 12px 12px; ${glyphPosition}`;
const gtk3ChromiumGlyphRules = [
    [`${gtk3ChromiumButton} > image`, 'color: transparent; padding: 0; margin: -2px;'],
    [gtk3ChromiumButton, `${glyphPlacement} padding: 4px; background-origin: content-box; background-color: alpha(currentColor, 0.12);`],
    ...['minimize', 'maximize', 'close'].map(button => [
        `${gtk3ChromiumButton}.${button}`, glyphBackground(button),
    ]),
    [gtk3ChromiumRestoreButton, glyphBackground('restore')],
];
for (const [css, cssRules, rings, label] of [
    [gtk3, gtk3Rules, lightRings, 'GTK 3 light'],
    [gtk3Dark, rules(gtk3Dark, 'GTK 3 dark'), darkRings, 'GTK 3 dark'],
]) {
    for (const selector of ['.titlebar:not(headerbar)', 'headerbar', '.default-decoration.titlebar:not(headerbar)',
        'headerbar.default-decoration']) {
        assert(ruleBody(cssRules, selector, 'min-height:') === 'min-height: 35px; padding: 0 8px;',
            `${label} uses a 35 px header before its bottom border`);
    }
    for (const selector of ['headerbar entry', 'headerbar spinbutton', 'headerbar separator:not(.sidebar)', 'headerbar button']) {
        assert(ruleBody(cssRules, selector, 'margin-top:') === 'margin-top: 3px; margin-bottom: 2px;' &&
            ruleBody(cssRules, `.background.chromium ${selector}`, 'margin-top:') === 'margin-top: 5px; margin-bottom: 4px;',
        `${label} centers ${selector} in the native and Chromium headers`);
    }
    assert(ruleBody(cssRules, 'button.titlebutton:not(.appmenu)', 'margin:').includes('margin: 3px 0 2px 0;') &&
        ruleBody(cssRules, chromiumHeaderSelector, 'min-height:') === 'min-height: 41px;' &&
        ruleBody(cssRules, '.background.chromium button.titlebutton:not(.appmenu)', 'margin:') === 'margin: 5px 0 4px 0;',
    `${label} centers native title buttons and preserves Chromium's header height and title-button margins`);
    assert(!/var\(|color-mix|--/.test(css), `${label} does not use CSS variables or color-mix`);
    assert(!cssRules.some(([selectors]) => selectors.includes('decoration')), `${label} has no bare decoration rule`);
    const shadows = cssRules.filter(setsShadowOrOutline);
    assert(gtk3ButtonShadowSelectors.every((selectors, index) => shadows[index]?.[0].join(', ') === selectors),
        `${label} exempts exactly the two title-button rules`);
    const windowShadows = shadows.slice(gtk3ButtonShadowSelectors.length);
    assertShadowPair(windowShadows, gtk3ShadowSelectors, rings, label);

    const activeIndex = cssRules.findIndex(([selectors]) =>
        selectors.includes('button.titlebutton:hover:active:not(.appmenu)'));
    const restoreIndex = cssRules.findIndex(([selectors]) => selectors.includes(gtk3RestoreButton));
    assert(activeIndex >= 0 && restoreIndex > activeIndex,
        `${label} puts the restore rule after the pressed title-button rule`);
    const [restoreSelectors, restoreBody] = cssRules[restoreIndex];
    assert(restoreSelectors.join() === gtk3RestoreButton && restoreBody === glyphBackground('restore') &&
        !cssRules.some(([selectors, body]) => selectors.some(selector => /^button\.titlebutton:(hover|active|backdrop)\b/.test(selector)) &&
            body.includes('background-image: none;')), `${label} keeps glyphs in every title button state`);

    const chromiumRules = cssRules.slice(restoreIndex + 1)
        .filter(([selectors]) => selectors.some(selector => selector.startsWith('.background.chromium')));
    assert(chromiumRules.length === gtk3ChromiumGlyphRules.length + 5 &&
        cssRules.indexOf(windowShadows[0]) > cssRules.indexOf(chromiumRules.at(-1)),
        `${label} has the Chromium glyph, header padding and state rules before the window shadows`);
    assert(!chromiumRules.some(rule => setsShadowOrOutline(rule) || /color-mix\s*\(/i.test(rule[1])),
        `${label} Chromium rules use no shadows, outlines or color-mix`);
    for (const [index, [selector, body]] of gtk3ChromiumGlyphRules.entries()) {
        const rule = chromiumRules[index];
        assert(rule === cssRules[cssRules.indexOf(chromiumRules[0]) + index] && cssRules.indexOf(rule) > restoreIndex &&
            rule[0].join() === selector &&
            rule[1].replace(/\s+/g, ' ') === body,
            `${label} Chromium rule follows the restore rule in order with the expected declarations: ${selector}`);
    }

    const restoreGlyphSelectors = cssRules.filter(([, body]) => body.includes(RESTORE_FILE)).flatMap(([selectors]) => selectors);
    assert(restoreGlyphSelectors.join() === [
        gtk3RestoreButton, gtk3ChromiumRestoreButton,
    ].join(), `${label} scopes the restore rules to maximized windows`);
    for (const button of glyphButtons) {
        const selector = `window:not(.chromium) button.titlebutton.${button}`;
        assert(cssRules.some(([selectors, body]) => selectors.includes(`${selector} > image`) &&
            body === '-gtk-icon-transform: scale(0);') &&
            cssRules.some(([selectors, body]) => selectors.includes(selector) && body === glyphBackground(button)) &&
            cssRules.some(([selectors, body]) => selectors.includes(selector) && body === glyphPlacement),
        `${label} hides the theme ${button} glyph and draws the rounded glyph at 12 px`);
    }
}
assert(gtk3Rules.some(([selectors, body]) =>
    selectors.includes('button.titlebutton:not(.appmenu)') && body.includes('margin: 3px 0 2px 0;')),
    'GTK 3 resets title button side margins before applying the outside insets');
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

assert(WINDOW_GLYPH_FILES.join() === [...glyphButtons, 'restore'].map(glyphFile).join() &&
    windowGlyphSvg(RESTORE_FILE) === restoreGlyphSvg(), 'the file list includes the four glyphs');
for (const [index, name] of WINDOW_GLYPH_FILES.entries()) {
    const svg = windowGlyphSvg(name);
    const [root, ...drawingTags] = svg.match(/<[a-z][^>]*>/gi) ?? [];
    assert(root.includes('width="16" height="16" viewBox="0 0 16 16"') && drawingTags.length === [2, 1, 1, 2][index] &&
        drawingTags.every(tag => /^<path\s/.test(tag) && tag.includes('fill="#2e3436"')) &&
        !/\bstroke\b/.test(svg), `${name} uses only filled symbolic paths on a 16 px grid`);
}
assert(RESTORE_FILE === 'andromeda-window-restore-symbolic.svg', 'restore glyph uses the symbolic filename');
const toolkitStyles = [
    ['GTK 4', gtk4WindowCss, gtk4, 7],
    ['GTK 3', options => gtk3WindowCss(false, options), gtk3, 8],
    ['GTK 3 dark', options => gtk3WindowCss(true, options), gtk3Dark, 8],
];
for (const [toolkit, generate, defaultCss, padding] of toolkitStyles) {
    const header = (left, right) =>
        `${chromiumHeaderSelector} { padding-left: ${left}px; padding-right: ${right}px; }`;
    const defaultHeader = header(padding, padding + 10);
    assert(defaultCss.includes(defaultHeader), `${toolkit} Chromium defaults to buttons on the right`);
    for (const [side, leftButtons, rightButtons] of [
        ['left', true, false], ['right', false, true], ['split', true, true], ['empty', false, false],
    ]) {
        const css = generate({leftButtons, rightButtons});
        const expected = header(padding + (leftButtons ? 10 : 0), padding + (rightButtons ? 10 : 0));
        assert(css.includes(expected) && css === defaultCss.replace(defaultHeader, expected),
            `${toolkit} adds 10 px to Chromium header padding on each side with buttons for the ${side} layout`);
        const look = `${toolkit} ${side}`;
        for (const file of WINDOW_GLYPH_FILES) {
            assert(css.includes(recolor(file)) && !css.replaceAll(recolor(file), '').includes(file),
                `${look} references ${file} only through -gtk-recolor()`);
        }
        assert(!/-gtk-icon-size\s*:\s*0(?:px)?\s*;/.test(css), `${look} has no zero-sized icons`);
        assert([...css.matchAll(/background-size: ([^;]+);/g)].every(([, size]) => size === '12px 12px'),
            `${look} sizes every background glyph to 12 px`);
    }
}
const chromiumRestoreButton = '.background.chromium.maximized windowcontrols > button.maximize';
const gtk4RestoreSelectors = gtk4Rules.filter(([, body]) => body.includes(RESTORE_FILE)).flatMap(([selectors]) => selectors);
assert(gtk4RestoreSelectors.join() === [
    'window.maximized:not(.chromium) windowcontrols > button.maximize > image', chromiumRestoreButton,
].join(), 'GTK 4 scopes the restore glyph to maximized window images and Chromium buttons');
const gtk4RestoreIndex = gtk4Rules.findIndex(([selectors]) => selectors.includes(gtk4RestoreSelectors[0]));
assert(gtk4RestoreIndex >= 0 &&
    gtk4Rules.some(([selectors, body], index) => index < gtk4RestoreIndex &&
        glyphButtons.every(button => selectors.includes(`window:not(.chromium) windowcontrols > button.${button} > image`)) &&
        body.includes('-gtk-icon-filter: opacity(0);') && body.includes(glyphPosition)) &&
    gtk4Rules[gtk4RestoreIndex][1] === glyphBackground('restore'),
    'GTK 4 restore inherits the icon filter and glyph placement');
assert(gtk4RestoreIndex >= 0 && gtk4Rules.some(([selectors, body], index) =>
    index > gtk4RestoreIndex &&
    selectors.includes(`${chromiumButton} > image`) &&
    body.includes('min-width: 0;') && body.includes('min-height: 0;') && body.includes('padding: 2px;') &&
    /(?:^|;\s*)color: transparent;/.test(body) && body.includes('background-image: none;')),
    'GTK 4 Chromium images stay transparent for every window state and add 2 px padding');

const gtk4Native = 'window:not(.chromium) windowcontrols';
const gtk4Default = 'window:not(.chromium) headerbar.default-decoration windowcontrols';
const horizontalReset = 'margin-left: 0; margin-right: 0;';
const controlsSize = 'min-width: 20px; min-height: 20px; padding: 0; margin: 0;';
for (const [group, image] of [
    [gtk4Native, `${gtk4Native}:not(.empty) > button > image`],
    [gtk4Default, `${gtk4Default} > button > image`],
]) {
    const button = `${group} > button`;
    const buttonSize = ruleBody(gtk4Rules, button, 'min-width');
    const imageSize = ruleBody(gtk4Rules, image, 'background-size');
    assert(buttonSize === controlsSize &&
        ['-gtk-icon-size: 12px;', 'min-width: 12px;', 'min-height: 12px;', 'padding: 4px;', 'border-radius: 9999px;',
            'background-size: 12px 12px;', 'currentColor 12%'].every(value => imageSize.includes(value)) &&
        ruleBody(gtk4Rules, gtk4RestoreSelectors[0], 'background-size') === imageSize,
    `GTK 4 ${group} uses a 12 px glyph, including restore, in a 20 px circle`);
    for (const [state, fill, closeFill] of [
        ['hover', 20, 'color-mix(in srgb, var(--destructive-color) 20%, transparent)'],
        ['active', 28, 'color-mix(in srgb, var(--destructive-color) 36%, transparent)'],
    ]) {
        const fillRule = ruleBody(gtk4Rules, `${button}:${state} > image`, 'background-color');
        const restore = `window.maximized:not(.chromium) windowcontrols > button.maximize:${state} > image`;
        const closeFillRule = ruleBody(gtk4Rules, `${button}.close:${state} > image`, 'background-color');
        assert(fillRule === `background-color: color-mix(in srgb, currentColor ${fill}%, transparent);` &&
            ruleBody(gtk4Rules, restore, 'background-color') === fillRule &&
            closeFillRule === `background-color: ${closeFill}; color: var(--destructive-color);` &&
            gtk4.indexOf(fillRule) > gtk4.indexOf(imageSize) && gtk4.indexOf(closeFillRule) > gtk4.indexOf(fillRule),
        `GTK 4 ${group} uses the ${state} fill for regular and restore buttons and the destructive fill for Close`);
    }
}
const groupSize = ruleBody(gtk4Rules, gtk4Native, 'border-spacing');
assert(groupSize === `border-spacing: 6px; ${horizontalReset}` &&
    !gtk4Rules.some(([selectors]) => selectors.some(selector => /windowcontrols.* \+ /.test(selector))),
'GTK 4 provides the same 6 px gap for icons and circles through the group spacing');
assert(ruleBody(gtk4Rules, `${gtk4Native} > image.icon`, 'margin-top:') === verticalMarginReset &&
    ruleBody(gtk4Rules, `${gtk4Native} > image.icon:not(:only-child)`, 'margin-left:') === horizontalReset &&
    !gtk4Rules.some(([selectors, body]) => /margin-(left|right):/.test(body) &&
        selectors.some(selector => selector.includes('windowcontrols') && selector.endsWith('> image.icon'))),
'GTK 4 clears the side margins of mixed-group icons and leaves them in place on icon-only groups');
for (const [side, direction, edge, app, edgeChild, appChild] of [
    ['start', 'ltr', 'left', 'right', 'first', 'last'], ['end', 'ltr', 'right', 'left', 'last', 'first'],
    ['start', 'rtl', 'right', 'left', 'first', 'last'], ['end', 'rtl', 'left', 'right', 'last', 'first'],
]) {
    const group = `${gtk4Native}.${side}`;
    const edgeMargin = `margin-${edge}:`;
    const appMargin = `margin-${app}:`;
    for (const [type, lone] of [['button', ''], ['image.icon', ':not(:only-child)']]) {
        const edgeRule = ruleBody(gtk4Rules, `${group}:dir(${direction}) > ${type}:${edgeChild}-child${lone}`, edgeMargin);
        const appRule = ruleBody(gtk4Rules, `${group}:dir(${direction}) > ${type}:${appChild}-child${lone}`, appMargin);
        assert(edgeRule === `${edgeMargin} 10px;` && appRule === `${appMargin} var(--andromeda-window-button-app-margin, 8px);` &&
            gtk4.indexOf(controlsSize) < gtk4.indexOf(edgeRule) && gtk4.indexOf(controlsSize) < gtk4.indexOf(appRule),
        `GTK 4 puts the ${side} margins on the first and last controls in ${direction}, including a mixed group's icon`);
    }
}
for (const [group, margin] of [[gtk4Native, 4], [gtk4Default, 0]]) {
    for (const end of [':first-child:nth-last-child(-n+2)', ':last-child:nth-child(-n+2)']) {
        assert(ruleBody(gtk4Rules, `${group} > ${end}`, '--andromeda-window-button-app-margin:') ===
            `--andromeda-window-button-app-margin: ${margin}px;`,
        `GTK 4 gives a button and icon the same app-facing margin as a lone button in ${group}`);
    }
}

const gtk3CircleRules = gtk3Rules.filter(([selectors]) => selectors.some(selector => /\.(left|right)\b/.test(selector)));
assert(gtk3CircleRules.every(([selectors]) => selectors.every(selector =>
    /^window:not\(\.chromium\) (?:headerbar|\.titlebar:not\(headerbar\))(?:\.default-decoration)? box\.(?:left|right)(?: > |$)/.test(selector))),
'GTK 3 circle rules match native physical side groups in either direction');
for (const header of ['headerbar', '.titlebar:not(headerbar)']) {
    for (const [side, edge, app, edgeChild, appChild, count] of [
        ['.left', 'left', 'right', 'first', 'last', 'nth-child'],
        ['.right', 'right', 'left', 'last', 'first', 'nth-last-child'],
    ]) {
        const group = `window:not(.chromium) ${header} box${side}`;
        const defaultGroup = `window:not(.chromium) ${header}.default-decoration box${side}`;
        const button = `${group} > button.titlebutton`;
        const icon = `${group} > image.titlebutton.icon`;
        assert(ruleBody(gtk3CircleRules, group, 'margin-left') === horizontalReset &&
            ruleBody(gtk3CircleRules, icon, 'margin:') === 'margin: 0;' &&
            ruleBody(gtk3CircleRules, `${icon}:${edgeChild}-child:not(:only-child)`, `margin-${edge}`) === `margin-${edge}: 10px;` &&
            ruleBody(gtk3CircleRules, `${group} > .titlebutton:${appChild}-child:not(:only-child)`, `margin-${app}`) ===
                `margin-${app}: 8px;`,
        `GTK 3 ${header} ${side} uses outer margins on mixed groups and keeps icon-only groups at their stock size`);
        for (const control of [
            'button.titlebutton:only-child', `.titlebutton:${appChild}-child:${count}(2)`,
            `separator.titlebutton:${appChild}-child:${count}(3)`,
        ]) {
            for (const [scope, margin] of [[group, '4px'], [defaultGroup, '0']]) {
                // A lone button also matches the base app margin. The compact rule that follows wins.
                const inset = gtk3CircleRules.filter(([selectors, body]) =>
                    selectors.includes(`${scope} > ${control}`) && body.includes(`margin-${app}:`)).at(-1)?.[1];
                assert(inset === `margin-${app}: ${margin};`,
                    `GTK 3 uses the compact app inset for a lone circle or a circle plus icon in ${scope}`);
            }
        }
        const resting = ruleBody(gtk3CircleRules, `${button}:not(.appmenu)`, 'background-size');
        assert(['padding: 2px;', 'margin-top: 8px;', 'margin-bottom: 7px;', 'background-size: 12px 12px;',
            'background-color: alpha(currentColor, 0.12);'].every(value => resting.includes(value)) &&
            ruleBody(gtk3Rules, gtk3RestoreButton, 'background-image') === glyphBackground('restore'),
        `GTK 3 ${header} ${side} paints a 12 px glyph in a 20 px circle, including restore`);
        for (const [state, fill, closeFill] of [['hover', '0.20', 'alpha(@destructive_color, 0.20)'],
            ['active', '0.28', 'alpha(@destructive_color, 0.36)']]) {
            assert(ruleBody(gtk3CircleRules, `${button}:${state}:not(.appmenu)`, 'background-color') ===
                `background-color: alpha(currentColor, ${fill});` &&
                ruleBody(gtk3CircleRules, `${button}.close:${state}`, 'background-color') ===
                `background-color: ${closeFill}; color: @destructive_color;`,
            `GTK 3 ${header} ${side} sets the ${state} and destructive fills`);
        }
    }
}

for (const [toolkit, cssRules, button, resting, hover, active, closeHover, closeActive, closeColor] of [
    ['GTK 4', gtk4Rules, chromiumButton, 'currentColor 12%', 'currentColor 20%', 'currentColor 28%',
        'color-mix(in srgb, var(--destructive-color) 20%, transparent)',
        'color-mix(in srgb, var(--destructive-color) 36%, transparent)', 'var(--destructive-color)'],
    ['GTK 3', gtk3Rules, gtk3ChromiumButton, 'alpha(currentColor, 0.12)', 'alpha(currentColor, 0.20)',
        'alpha(currentColor, 0.28)', 'alpha(@destructive_color, 0.20)', 'alpha(@destructive_color, 0.36)', '@destructive_color'],
]) {
    const chromiumRules = cssRules.filter(([selectors]) => selectors.some(selector => selector.startsWith('.background.chromium')));
    const circle = ruleBody(chromiumRules, button, 'background-size:');
    assert(circle.includes('background-size: 12px 12px;') && circle.includes(resting) &&
        ruleBody(chromiumRules, `${button}:hover`, 'background-color').includes(hover) &&
        ruleBody(chromiumRules, `${button}:active`, 'background-color').includes(active) &&
        ruleBody(chromiumRules, `${button}.close:hover`, 'background-color') === `background-color: ${closeHover}; color: ${closeColor};` &&
        ruleBody(chromiumRules, `${button}.close:active`, 'background-color') === `background-color: ${closeActive}; color: ${closeColor};` &&
        !chromiumRules.some(([selectors]) => selectors.some(selector => /\.(start|end|left|right)\b/.test(selector))),
    `${toolkit} Chromium draws and fills the button for either side`);
}

const keys = ['dynamic-color-enabled', 'dynamic-color-apps', 'app-window-shape'];
for (const off of [null, ...keys]) {
    const settings = {get_boolean: key => keys.includes(key) && key !== off};
    assert(appWindowRadius(settings) === (off ? 15 : 16), `app window radius with ${off ?? 'no key'} off`);
}
print('app window shape: PASS (GTK 4 and GTK 3 captions, glyphs, button layouts, shadows, window radii)');

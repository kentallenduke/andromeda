import {meanLuma} from '../lib/wallpaperLuma.js';
import {scopeSelector, colorDeclarations} from '../lib/darkGlassRules.js';

function equal(actual, expected) {
    if (typeof actual === 'number' && Math.abs(actual - expected) < 1e-9)
        return;
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
}

const black = [0, 0, 0], white = [255, 255, 255];
equal(meanLuma(black, 1, 1, 3, 3, black), 0);
equal(meanLuma(white, 1, 1, 3, 3, black), 255);
equal(meanLuma([105, 105, 105], 1, 1, 3, 3, black) < 105, false);
equal(meanLuma([...black, ...white], 2, 1, 6, 3, black), 127.5);
equal(meanLuma([...black, 255, ...white], 1, 2, 4, 3, black), 127.5);
equal(meanLuma([...white, 0, ...black, 255], 2, 1, 8, 4, black), 0);
equal(meanLuma([...black, 0, ...black, 0], 2, 1, 8, 4, white), 255);
equal(meanLuma([255, 0, 0], 1, 1, 3, 3, black), 255 * 0.2126);
equal(meanLuma([0, 255, 0], 1, 1, 3, 3, black), 255 * 0.7152);

const scope = '.andromeda-dark-glass';
equal(scopeSelector('stage'), scope);
equal(scopeSelector('StEntry:focus'), `${scope} StEntry:focus`);
equal(scopeSelector('.slider:hover'), `${scope} .slider:hover`);
equal(scopeSelector('.andromeda-liquid .andromeda-taskbar.andromeda-taskbar-compact .andromeda-taskbar-launcher:hover'),
    `.andromeda-liquid .andromeda-taskbar${scope}.andromeda-taskbar-compact .andromeda-taskbar-launcher:hover`);
equal(scopeSelector('.andromeda-desktop-item-widget.andromeda-widget-on-glass > .andromeda-widget'),
    `.andromeda-desktop-item-widget.andromeda-widget-on-glass${scope} > .andromeda-widget`);
equal(scopeSelector('.andromeda-runtime.andromeda-liquid .andromeda-widget-mixer-slider .chromeos-qs-slider-fill'),
    `.andromeda-runtime.andromeda-liquid ${scope} .andromeda-widget-mixer-slider .chromeos-qs-slider-fill`);
for (const part of ['andromeda-taskbar-phone-silent', 'andromeda-icon-plate', 'andromeda-themed-icon-glyph',
    'andromeda-focus-dial', 'chromeos-glance-join:hover', 'andromeda-widget-local-action:active']) {
    equal(scopeSelector(`.${part}`), `${scope} .${part}`);
}
for (const part of ['andromeda-taskbar-menu', 'andromeda-taskbar-overflow-menu', 'andromeda-taskbar-previews',
    'andromeda-taskbar-tooltip', 'andromeda-widget-picker-card', 'andromeda-widget-stocks-dialog',
    'andromeda-widget-preview', 'andromeda-launch-card', 'andromeda-desktop-label', 'andromeda-drawer-app',
    'andromeda-taskbar-light .andromeda-taskbar-surface', 'andromeda-widget-light .andromeda-widget']) {
    equal(scopeSelector(`.${part}`), null);
}

const colors = {
    color: 'inherit', 'background-color': 'transparent !important', 'background-gradient-start': '#222',
    'background-gradient-end': '#333', 'background-gradient-direction': 'vertical', 'border-top-color': '#555',
    'box-shadow': 'inset 0 0 0 1px white', '-widget-primary': '#888', '-andromeda-plate-color': 'white',
    '-overflow-ring-color': 'black', '-glow-color': 'red', '-focus-track': 'blue',
};
equal(Object.fromEntries(colorDeclarations(Object.entries({...colors, width: '1px', 'border-width': '2px',
    'border-radius': '8px', 'font-size': '12pt', '-andromeda-row-min-height': '40px', 'icon-size': '18px'}))), colors);
equal(colorDeclarations([['border', '1px solid rgba(0, 0, 0, 0.5) !important']]),
    [['border-color', 'rgba(0, 0, 0, 0.5) !important']]);
print('Dark glass tests passed');

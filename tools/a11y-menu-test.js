import {a11yRowStyles, stockA11yRowIndices} from '../lib/a11yMenuModel.js';

function equal(actual, expected, title) {
    if (actual !== expected)
        throw new Error(`${title}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const icons = [
    ['file', 'andromeda-contrast-symbolic.svg'],
    ['file', 'andromeda-zoom-symbolic.svg'],
    ['file', 'andromeda-large-text-symbolic.svg'],
    ['name', 'accessibility-screen-reader-symbolic'],
    ['file', 'andromeda-keyboard-symbolic.svg'],
    ['name', 'accessibility-visual-alerts-symbolic'],
    ['name', 'accessibility-sticky-keys-symbolic'],
    ['name', 'accessibility-slow-keys-symbolic'],
    ['name', 'accessibility-bounce-keys-symbolic'],
    ['name', 'accessibility-mouse-keys-symbolic'],
];
const stockSwitches = icons.map(() => true);
const switches = [true, ...stockSwitches, false, false, true];
equal(stockA11yRowIndices(switches, 11).join(), '1,2,3,4,5,6,7,8,9,10',
    'third-party switches before and after the stock rows are skipped');

for (const count of [10, 11]) {
    const styles = a11yRowStyles(count);
    equal(styles.length, 10, `styled rows out of ${count}`);
    for (const [index, [kind, icon]] of icons.entries()) {
        const style = styles[index];
        equal(Object.keys(style.icon).join(), kind, `row ${index} icon source`);
        equal(style.icon[kind], icon, `row ${index} icon`);
        const corner = index === 0 ? 'andromeda-a11y-first' : index === 9 ? 'andromeda-a11y-last' : '';
        equal(style.cornerClass, corner, `row ${index} corners out of ${count}`);
    }
}
equal(a11yRowStyles(0).length, 0, 'empty list has no styles');
equal(a11yRowStyles(1)[0].cornerClass, 'andromeda-a11y-only', 'single row corners');
equal(a11yRowStyles(2)[1].cornerClass, 'andromeda-a11y-last', 'last row follows list length');

print('a11y-menu: ok');

export const DARK_GLASS_CLASS = 'andromeda-dark-glass';

const ROOT = /\.(?:andromeda-taskbar|andromeda-widget-on-glass)(?![\w-])/;
const ITEM = /\.andromeda-desktop-item(?:-widget)?(?![\w-])/;
const GROUP = /^(?:\.andromeda-(?:liquid|runtime|shell))+(?=\s)/;
const PART = /\.(?:andromeda-(?:taskbar|widget|declarative|icon-plate|themed-icon|desktop-item|desktop-widget-surface|desktop-focus-ring|focus-(?:dial|check|minutes|unit|filled|tonal))|chromeos-(?:glance|qs-slider))(?!\w)/;
const STOCK = /^(?:StEntry|StScrollBar|\.slider|\.icon-button|\.toggle-switch)(?![\w-])/;
const OUTSIDE = /menu|dialog|tooltip|preview|picker|launch-card|window-card|window-close|window-title|window-focus(?!ed)|desktop-folder|quick-slider|quick-settings|#panel|andromeda-qs-note|andromeda-drawer/;
const PICKER = /widget-(?:face-|app-|search|install-|featured-icon|create|unavailable|close)/;
const VARIANT = /\.andromeda-(?:desktop-light|taskbar-light|widget-light|themed-icons-light|menus-light|static-)/;

export function scopeSelector(selector) {
    const scope = `.${DARK_GLASS_CLASS}`;
    if (selector === 'stage')
        return scope;
    const group = GROUP.exec(selector);
    const target = group ? selector.slice(group[0].length).trimStart() : selector;
    if ((!PART.test(target) && !STOCK.test(target)) || OUTSIDE.test(target) || PICKER.test(target) ||
        VARIANT.test(target) || target.includes(scope))
        return null;
    if (ROOT.test(selector))
        return selector.replace(ROOT, root => root + scope);
    // The desktop item itself carries the widget's class.
    if (ITEM.test(selector))
        return selector.replace(ITEM, root => root + scope);
    return group ? `${group[0]} ${scope}${selector.slice(group[0].length)}` : `${scope} ${selector}`;
}

const COLOR = /^(?:color|[\w-]+-color|background-gradient-(?:start|end|direction)|box-shadow|-widget-[\w-]+|-focus-(?:accent|track|fill))$/;

export function colorDeclarations(declarations) {
    const colors = [];
    for (const [property, value] of declarations) {
        if (COLOR.test(property) && !/-(?:size|width|height|radius|offset)$/.test(property)) {
            colors.push([property, value]);
        } else if (property === 'border' || /^border-(?:top|bottom|left|right)$/.test(property)) {
            const match = /^\S+ solid (.+)$/.exec(value);
            if (match)
                colors.push([`${property}-color`, match[1]]);
        }
    }
    return colors;
}

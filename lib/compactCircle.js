import {roundTopBarHeight} from './topBarHeight.js';

const COMPACT = 'chromeos-compact-button';

export function compactButtonMinWidth(node, scale, compact) {
    const highlight = roundTopBarHeight(node.get_length('-andromeda-highlight-height'), scale);
    const borders = 2 * node.get_length('-andromeda-highlight-inset');
    const minimum = node.get_min_height() - borders;
    // Compact paints a 28dp pill that can widen with the highlight at larger text sizes.
    if (compact)
        return Math.max(28 * scale, highlight) + borders;
    if (highlight <= 0)
        return 0;
    // Spec 06 Rev 2026-12-17: a pill a third wider than it is tall, 32 x 24 at the default text size.
    return roundTopBarHeight(Math.max(minimum, highlight) * 4 / 3, scale) + borders;
}

export function addCompactButton(button, panel, theme) {
    button.add_style_class_name(COMPACT);
    if (button.has_style_class_name('axb35-power-indicator') || button.has_style_class_name('andromeda-focus-chip'))
        return null;

    // ButtonBox ignores CSS min-width. Its St.Bin wrapper honors it in both
    // width requests, while letting wider contents keep their natural width.
    const {container} = button;
    const originalStyle = container.get_style();
    const prefix = originalStyle ? `${originalStyle.replace(/;\s*$/, '')}; ` : '';
    const owner = {};
    let minWidth = 0;
    let released = false;
    const setMinWidth = width => {
        if (width === minWidth)
            return;
        minWidth = width;
        container.set_style(width ? `${prefix}min-width: ${width}px;` : originalStyle);
    };
    const sync = () => {
        if (!button.has_style_class_name(COMPACT)) {
            setMinWidth(0);
            return;
        }
        const scale = theme.scale_factor;
        const compact = panel.has_style_class_name('andromeda-compact');
        setMinWidth(compactButtonMinWidth(panel.get_theme_node(), scale, compact) / scale);
    };
    const disconnect = () => {
        released = true;
        panel.disconnectObject(owner);
        button.disconnectObject(owner);
    };
    button.connectObject('style-changed', sync, 'notify::style-class', sync, 'destroy', disconnect, owner);
    // Hidden buttons also need the new width before overflow measures them.
    panel.connectObject('style-changed', sync, owner);
    sync();
    return () => {
        if (!released) {
            disconnect();
            setMinWidth(0);
        }
    };
}

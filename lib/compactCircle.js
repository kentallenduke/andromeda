import {roundTopBarHeight} from './topBarHeight.js';

const COMPACT = 'chromeos-compact-button';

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
        const height = panel.get_theme_node().get_length('-andromeda-highlight-height');
        const logicalHeight = roundTopBarHeight(height, scale) / scale;
        // Existing widths fit at the default text size. At other sizes reserve
        // the painted width plus both side borders.
        const needsWidth = logicalHeight > 0 && logicalHeight !== 24;
        setMinWidth(needsWidth ? Math.max(24, logicalHeight) + 12 : 0);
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

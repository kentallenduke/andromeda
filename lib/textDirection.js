import Pango from 'gi://Pango';

const LEFT = 'andromeda-text-align-left';
const RIGHT = 'andromeda-text-align-right';

export function textIsRtl(text, rtl) {
    const direction = Pango.find_base_dir(text, -1);
    if (direction === Pango.Direction.NEUTRAL)
        return rtl;
    return direction === Pango.Direction.RTL;
}

export function textAlignmentClass(text, rtl) {
    return textIsRtl(text, rtl) ? RIGHT : LEFT;
}

export function syncTextAlignment(label, rtl, text = label.text) {
    const cssClass = textAlignmentClass(text, rtl);
    if (!label.has_style_class_name(cssClass)) {
        label.remove_style_class_name(cssClass === RIGHT ? LEFT : RIGHT);
        label.add_style_class_name(cssClass);
    }
    return cssClass === RIGHT;
}

export function clearTextAlignment(label) {
    label.remove_style_class_name(LEFT);
    label.remove_style_class_name(RIGHT);
}

import Pango from 'gi://Pango';

// Pango indices are UTF-8 bytes; model and Clutter cursor indices are characters.
export function noteAttributes(text, spans = []) {
    const attrs = new Pango.AttrList();
    const offsets = [0];
    const encoder = new TextEncoder();
    for (const character of text)
        offsets.push(offsets.at(-1) + encoder.encode(character).length);
    for (const {start, end, style} of spans) {
        const styles = {
            bold: () => [Pango.attr_weight_new(Pango.Weight.BOLD)],
            italic: () => [Pango.attr_style_new(Pango.Style.ITALIC)],
            underline: () => [Pango.attr_underline_new(Pango.Underline.SINGLE)],
            h1: () => [Pango.attr_scale_new(1.5), Pango.attr_weight_new(Pango.Weight.BOLD)],
            h2: () => [Pango.attr_scale_new(1.25), Pango.attr_weight_new(Pango.Weight.BOLD)],
        };
        const first = offsets[start], last = offsets[Math.min(end, offsets.length - 1)];
        if (first === undefined || last === undefined || last <= first)
            continue;
        for (const attr of styles[style]?.() ?? []) {
            attr.start_index = first; attr.end_index = last;
            attrs.insert(attr);
        }
    }
    return attrs;
}

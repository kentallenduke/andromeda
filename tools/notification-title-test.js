// Real Pango, no display, Shell, D-Bus or settings: gjs -m tools/notification-title-test.js
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';
import {cubicBezierEase} from '../lib/squiggle.js';
import {syncTextAlignment, textAlignmentClass} from '../lib/textDirection.js';

let checks = 0;
const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
    checks++;
};
for (const rtl of [false, true]) {
    for (const [text, direction] of [['English שלום', 'left'], ['123 שלום English', 'right'],
        ['😀 العربية English', 'right'], ['(12) English שלום', 'left'], ['123 😀', rtl ? 'right' : 'left'],
        ['', rtl ? 'right' : 'left']]) {
        assert(textAlignmentClass(text, rtl) === `andromeda-text-align-${direction}`,
            `${JSON.stringify(text)} follows the first strong character or falls back to the session`);
    }
}
const alignmentClasses = new Set(['message-body']);
const directionLabel = {text: 'English', has_style_class_name: name => alignmentClasses.has(name),
    add_style_class_name: name => alignmentClasses.add(name), remove_style_class_name: name => alignmentClasses.delete(name)};
syncTextAlignment(directionLabel, true);
assert(alignmentClasses.has('andromeda-text-align-left'), 'English overrides the RTL session');
directionLabel.text = 'עברית';
syncTextAlignment(directionLabel, true);
assert(alignmentClasses.has('andromeda-text-align-right') && !alignmentClasses.has('andromeda-text-align-left') &&
    alignmentClasses.has('message-body'), 'updating text replaces the previous alignment class');
class Box {
    constructor(x1, x2) { Object.assign(this, {x1, x2, y1: 7, y2: 23}); }
    copy() { return Object.assign(new Box(), this); }
}
class BoxLayout {
    vfunc_get_preferred_height(container) {
        const height = Math.max(...container.get_children().filter(child => child.visible)
            .map(child => child.get_preferred_height(-1)[1]));
        return [height, height];
    }

    vfunc_allocate(container, box) {
        if (container.original) {
            container.meta.allocation = container.original.copy();
            return;
        }
        const rtl = container.get_text_direction() === 1;
        let edge = rtl ? box.x2 : box.x1;
        for (const child of container.get_children().filter(child => child.visible)) {
            const width = child.get_preferred_width(-1)[1];
            const x = rtl ? edge - width : edge;
            child.allocate(new ActorBox({x1: x, x2: x + width, y1: box.y1, y2: box.y2}));
            edge += rtl ? -width : width;
        }
    }
}
class ActorBox {
    constructor(edges) { Object.assign(this, edges); }
    copy() { return new ActorBox(this); }
    get_width() { return this.x2 - this.x1; }
    get_height() { return this.y2 - this.y1; }
}
const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
    .resolve_relative_path('lib/notificationTitle.js');
const source = new TextDecoder().decode(file.load_contents(null)[1])
    .replace(/^import.*;\n/gm, '').replace('export const NotificationTitleLayout =', 'return');
let largeText = false;
const TitleLayout = new Function('Clutter', 'GObject', 'Pango', 'largeTextEnabled', source)(
    {ActorBox, BoxLayout, TextDirection: {RTL: 1}}, {registerClass: klass => klass}, Pango, () => largeText);
const renderer = new TextDecoder().decode(file.get_parent().get_parent()
    .resolve_relative_path('lib/notificationCardContent.js').load_contents(null)[1]);
const fileTile = new TextDecoder().decode(file.get_parent().get_parent()
    .resolve_relative_path('lib/quickShareFileTile.js').load_contents(null)[1]);
function rendererClass(name, dependencies, source = renderer) {
    const start = source.indexOf(`const ${name} = GObject.registerClass(`);
    const end = source.indexOf('\n});', start) + 4;
    assert(start >= 0 && end > start, `find renderer class ${name}`);
    return new Function(...Object.keys(dependencies), 'GObject', `${source.slice(start, end)}\nreturn ${name};`)(
        ...Object.values(dependencies), {registerClass: klass => klass});
}
const context = PangoCairo.FontMap.get_default().create_context();
let ellipsized = 0;
for (const scale of [1, 5 / 3, 2]) {
    for (const rtl of [false, true]) {
        context.set_base_dir(rtl ? Pango.Direction.RTL : Pango.Direction.LTR);
        for (const width of [90, 94, 100, 105, 200]) {
            const layout = Pango.Layout.new(context);
            const font = Pango.FontDescription.from_string('Adwaita Sans Bold');
            font.set_absolute_size(14 * scale * Pango.SCALE);
            layout.set_font_description(font);
            layout.set_auto_dir(false);
            layout.set_text(rtl ? 'عنوان إشعار طويل للاختبار' : 'A photo to remember', -1);
            layout.set_ellipsize(Pango.EllipsizeMode.END);
            layout.set_width(Math.round(width * scale * Pango.SCALE));
            const [ink, logical] = layout.get_pixel_extents();
            const original = new Box(rtl ? -120 : logical.width / scale,
                rtl ? 0 : logical.width / scale + 120);
            const meta = {visible: true, allocate(box) { this.allocation = box; }};
            const title = {visible: true, clutter_text: {get_layout: () => layout, get_resource_scale: () => scale}};
            const container = {meta, original, get_children: () => [title, meta], get_text_direction: () => rtl ? 1 : 0};
            const manager = new TitleLayout();
            const box = new ActorBox({x1: 0, x2: width + 120, y1: 7, y2: 23});
            manager.vfunc_allocate(container, box);
            const slack = layout.is_ellipsized() ? Math.max(0, rtl ? ink.x - logical.x
                : logical.x + logical.width - ink.x - ink.width) / scale : 0;
            const shift = meta.allocation.x1 - original.x1;
            assert(Math.abs(shift - (rtl ? slack : -slack)) < 1e-6, 'metadata follows ellipsis ink at each scale/direction');
            assert(Math.abs(meta.allocation.x2 - meta.allocation.x1 - 120) < 1e-6 && meta.allocation.y1 === 7 && meta.allocation.y2 === 23,
                'metadata keeps its width, baseline and height');
            manager.vfunc_allocate(container, box);
            assert(Math.abs(meta.allocation.x1 - original.x1 - shift) < 1e-6, 'repeated layout does not accumulate a shift');
            if (layout.is_ellipsized() && slack > 1)
                ellipsized++;
            meta.visible = false;
            manager.vfunc_allocate(container, box);
            assert(meta.allocation.x1 === original.x1, 'hidden metadata keeps the normal allocation');
        }
    }
}
assert(ellipsized > 0, 'real Pango fixtures reproduce unused space after the ellipsis');

for (const rtl of [false, true]) {
    const label = width => ({visible: true, get_preferred_width: () => [1, width],
        clutter_text: {get_layout: () => ({is_ellipsized: () => false})},
        allocate(box) { this.allocation = box; }});
    const title = label(80), meta = label(40);
    const container = {get_children: () => [title, meta], get_text_direction: () => rtl ? 0 : 1};
    const manager = new TitleLayout(() => 1, () => rtl);
    manager.vfunc_allocate(container, new ActorBox({x1: 4, x2: 204, y1: 7, y2: 34}));
    assert(rtl ? title.allocation.x2 === 204 && title.allocation.x1 === meta.allocation.x2
        : title.allocation.x1 === 4 && title.allocation.x2 === meta.allocation.x1,
    'inline metadata follows the title when it reads opposite to the container');
    assert(title.allocation.get_width() === 80 && meta.allocation.get_width() === 40,
        'mirroring mixed-direction labels preserves BoxLayout widths');
}

largeText = true;
for (const rtl of [false, true]) {
    const label = width => ({
        visible: true, clutter_text: {line_wrap: false}, get_preferred_width: () => [1, width],
        allocate(box) { this.allocation = box; },
    });
    const title = label(154);
    const meta = label(120);
    const container = {get_children: () => [title, meta], get_text_direction: () => rtl ? 1 : 0};
    const manager = new TitleLayout();
    for (const [width, titleWidth, metaWidth] of [[300, 154, 120], [200, 154, 46], [140, 140, 0]]) {
        manager.vfunc_allocate(container, new ActorBox({x1: 4, x2: width + 4, y1: 7, y2: 34}));
        assert(title.allocation.get_width() === titleWidth, 'title gets its natural width first');
        assert(meta.allocation.get_width() === metaWidth, 'metadata uses only the remaining width');
        assert(rtl ? title.allocation.x1 === meta.allocation.x2 : title.allocation.x2 === meta.allocation.x1,
            'metadata follows the title in either direction');
    }
}

for (const [themeScale, scale] of [[1, 1], [1, 5 / 3], [2, 2]]) {
    for (const textScale of [1, 1.25]) {
        largeText = textScale > 1;
        const units = Pango.SCALE * scale;
        for (const rtl of [false, true]) {
            context.set_base_dir(rtl ? Pango.Direction.RTL : Pango.Direction.LTR);
            const makeLabel = (text, size, padding = 0, maxWidth = Infinity) => {
                const layout = Pango.Layout.new(context);
                const font = Pango.FontDescription.from_string('Adwaita Sans');
                font.set_absolute_size(size * themeScale * textScale * units);
                layout.set_font_description(font);
                layout.set_text(text, -1);
                layout.set_alignment(rtl ? Pango.Alignment.RIGHT : Pango.Alignment.LEFT);
                const measure = width => {
                    const copy = layout.copy();
                    copy.set_wrap(Pango.WrapMode.WORD_CHAR);
                    copy.set_width(width < 0 ? -1 : Math.round(width * units));
                    return copy;
                };
                const textWidth = Math.ceil(layout.get_size()[0] / units);
                return {
                    visible: true, text, measure,
                    get_preferred_width: () => [1 + padding, Math.min(maxWidth, textWidth) + padding],
                    get_preferred_height: width => {
                        const height = Math.ceil(measure(width).get_size()[1] / units);
                        return [height, height];
                    },
                    get_theme_node: () => ({
                        adjust_for_width: width => Math.max(0, width - padding),
                        adjust_preferred_height: (min, nat) => [min, nat],
                        get_content_box: box => new ActorBox({...box, x2: box.x2 - padding}),
                    }),
                    clutter_text: {line_wrap: false, get_resource_scale: () => scale,
                        get_preferred_width: () => [1, textWidth], get_layout: () => {
                            const stale = measure(40 * themeScale);
                            stale.set_ellipsize(Pango.EllipsizeMode.END);
                            stale.set_height(-1);
                            return stale;
                        }},
                    allocate(box) { this.allocation = box; },
                    set_clip(x, y, width, height) { this.clip = {x, y, width, height}; },
                    remove_clip() { this.clip = null; },
                    get has_clip() { return Boolean(this.clip); },
                };
            };
            const short = makeLabel(rtl ? 'صورة' : 'Photo', 14);
            const long = makeLabel(rtl ? 'وصل إشعار جديد من التطبيق على هاتفك' : 'A new notification arrived from the app on your phone', 14);
            const separator = rtl ? '\u200f· ' : '\u200e · ';
            const dotIndex = rtl ? 3 : 4;
            const padding = rtl ? 3 * themeScale : 0;
            const metaText = `${separator}${rtl ? 'تطبيق · الآن' : 'יומן · now'}`;
            const meta = makeLabel(metaText, 12, padding);
            const assertDropped = (label, width, x) => {
                const {allocation, clip} = label;
                assert(clip, 'dropped metadata has a clip for its separator');
                const left = allocation.x1 + clip.x;
                const right = left + clip.width;
                const edge = rtl ? x + width : x;
                assert((rtl ? right : left) === edge && right <= x + width && left >= x &&
                    Number.isInteger(allocation.x1) && Number.isInteger(allocation.x2),
                'the clipped metadata lines up with the row start in whole pixels');

                const layout = label.measure(allocation.get_width() - padding);
                layout.set_ellipsize(Pango.EllipsizeMode.END);
                const prefixRtl = layout.get_direction(0) === Pango.Direction.RTL;
                const dot = layout.index_to_pos(dotIndex);
                const dotEdge = allocation.x1 + (dot.x + dot.width) / units;
                assert(prefixRtl ? dotEdge >= right : dotEdge <= left, 'the joining dot is outside the clip');
                const space = layout.index_to_pos(dotIndex + 2);
                const [, logical] = layout.get_extents();
                const start = prefixRtl === rtl ? space.x + space.width : rtl ? logical.x + logical.width : logical.x;
                assert(Math.abs(allocation.x1 + start / units - edge) < 1,
                    'the remaining Pango text starts at the row edge within logical-pixel rounding');
                return layout;
            };
            let title = short;
            const container = {get_children: () => [title, meta], get_text_direction: () => Number(rtl)};
            let expansion = 0;
            const manager = new TitleLayout(() => expansion);
            const allocate = (width, height) => manager.vfunc_allocate(container,
                new ActorBox({x1: 8, x2: 8 + width, y1: 7, y2: 7 + height}));
            const [, metaWidth] = meta.get_preferred_width(-1);
            const shortWidth = short.get_preferred_width(-1)[1] + metaWidth;
            const oneLine = manager.vfunc_get_preferred_height(container, shortWidth)[1];
            allocate(shortWidth, oneLine);
            if (!rtl) {
                const layout = meta.measure(metaWidth);
                const space = layout.index_to_pos(dotIndex - 1);
                const dot = layout.index_to_pos(dotIndex);
                assert(meta.allocation.x1 === short.allocation.x2 && dot.x === space.width && dot.width > 0,
                    'the separator stays next to the English title when the source name is Hebrew');
            }
            const collapsed = JSON.stringify([short.allocation, meta.allocation]);
            short.clutter_text.line_wrap = true;
            expansion = 1;
            allocate(shortWidth, oneLine);
            assert(JSON.stringify([short.allocation, meta.allocation]) === collapsed &&
                manager.vfunc_get_preferred_height(container, shortWidth)[1] === oneLine,
            'expanding a title that fits beside the meta preserves both boxes and height');

            title = long;
            title.clutter_text.line_wrap = true;
            const start = metaWidth + Math.round(18 * themeScale * textScale);
            const end = title.get_preferred_width(-1)[1];
            const fixtures = new Map();
            for (let width = start; width < end && fixtures.size < 2; width++) {
                const layout = title.measure(width);
                const count = layout.get_line_count();
                if (count !== 2)
                    continue;
                const [, last] = layout.get_line_readonly(count - 1).get_extents();
                const advance = last.width / units;
                const inline = advance + metaWidth + 2 < width;
                if (inline || advance + metaWidth > width + 2)
                    fixtures.set(inline, {width, advance});
            }
            assert(fixtures.size === 2, 'fixtures cover both flowing and separate meta with two title lines');
            for (const inline of [false, true]) {
                const {width, advance} = fixtures.get(inline);
                const titleHeight = title.get_preferred_height(width)[1];
                const metaHeight = meta.get_preferred_height(-1)[1];
                const full = titleHeight + (inline ? 0 : metaHeight);
                for (expansion of [0, 0.5, 1]) {
                    const expected = Math.round(oneLine + (full - oneLine) * expansion);
                    const [minimum, natural] = manager.vfunc_get_preferred_height(container, width);
                    assert(minimum === expected && natural === expected,
                        `preferred height follows expansion ${expansion} before allocation at width ${width}`);
                    allocate(width, natural);
                    assert(title.allocation.get_width() === width && title.allocation.get_height() === titleHeight,
                        'the title has its full wrapping allocation while the container reveals it');
                    const offset = rtl ? 8 + width - meta.allocation.x2 : meta.allocation.x1 - 8;
                    assert(meta.allocation.get_width() === metaWidth && meta.text === metaText &&
                        meta.allocation.y1 === 7 + (inline ? titleHeight - metaHeight : titleHeight),
                    'meta keeps its text, natural width and vertical placement');
                    if (inline)
                        assert(Math.abs(offset - advance) < 1 && !meta.has_clip,
                            'inline meta follows the last title line with the separator restored');
                    else
                        assertDropped(meta, width, 8);
                }
            }
            const droppedWidth = fixtures.get(false).width;
            allocate(droppedWidth, manager.vfunc_get_preferred_height(container, droppedWidth)[1]);
            title.clutter_text.line_wrap = false;
            allocate(droppedWidth, oneLine);
            assert(!meta.has_clip, 'collapsing clears the dropped meta clip');
            title.clutter_text.line_wrap = true;
            allocate(droppedWidth, manager.vfunc_get_preferred_height(container, droppedWidth)[1]);
            const {width} = fixtures.get(true);
            meta.visible = false;
            assert(manager.vfunc_get_preferred_height(container, width)[1] === title.get_preferred_height(width)[1],
                'a grouped row with hidden meta still wraps its title');
            allocate(width, title.get_preferred_height(width)[1]);
            assert(!meta.has_clip, 'hiding meta clears its clip');

            const wideMeta = makeLabel(`${separator}${rtl ? 'The photos app on my phone · now' : 'تطبيق الصور على هاتفك · الآن'}`,
                12, padding, 40 * themeScale);
            title = short;
            const wideContainer = {...container, get_children: () => [title, wideMeta]};
            const intrinsic = wideMeta.clutter_text.get_preferred_width(-1)[1] + padding;
            for (const rowWidth of [intrinsic + shortWidth, intrinsic - 1, Math.floor(intrinsic * 0.75)]) {
                const height = manager.vfunc_get_preferred_height(wideContainer, rowWidth)[1];
                manager.vfunc_allocate(wideContainer, new ActorBox({x1: 0, x2: rowWidth, y1: 0, y2: height}));
                if (rowWidth > intrinsic)
                    assert(wideMeta.allocation.get_width() === intrinsic && !wideMeta.has_clip,
                        'expanded inline meta can exceed the collapsed CSS cap');
                else
                    assert(assertDropped(wideMeta, rowWidth, 0).is_ellipsized() === (rowWidth < intrinsic - 1),
                        'dropped meta ellipsizes only if the text after the separator exceeds the row');
            }
        }
    }
}
const CopyLayout = rendererClass('NotificationCardCopyLayout', {Clutter: {ActorBox, LayoutManager: class {}}, Pango,
    cardScale: () => currentScale});
const PairLayout = rendererClass('NotificationCardPairLayout', {
    Clutter: {ActorBox, TextDirection: {RTL: 1}, LayoutManager: class {}},
});
const ThumbnailLayout = rendererClass('ThumbnailLayout', {Clutter: {ActorBox, BinLayout: class {}}}, fileTile);
let currentScale;
const IconLayout = rendererClass('NotificationIconLayout', {cardScale: () => currentScale,
    Clutter: {ActorBox, TextDirection: {RTL: 1}, BinLayout: class {}}});
context.set_base_dir(Pango.Direction.LTR);
for (const [themeScale, resourceScale] of [[1, 1], [1, 5 / 3], [2, 2]]) {
    currentScale = themeScale;
    for (const textScale of [1, 1.25]) {
        const pixel = resourceScale * Pango.SCALE;
        const label = (text, size, wrap = false) => {
            const layout = Pango.Layout.new(context);
            const font = Pango.FontDescription.from_string('Adwaita Sans');
            font.set_absolute_size(size * themeScale * textScale * pixel);
            layout.set_font_description(font);
            layout.set_text(text, -1);
            if (wrap)
                layout.set_wrap(Pango.WrapMode.WORD_CHAR);
            return {visible: true, layout, clutter_text: {
                get_layout: () => layout, get_resource_scale: () => resourceScale,
            }, get_preferred_width() { return [0, layout.get_size()[0] / pixel]; },
            get_preferred_height() { return [0, layout.get_size()[1] / pixel]; },
            allocate_align_fill(box) { this.allocation = box; }};
        };
        const bin = child => ({child, allocate(box) { this.allocation = box; }});
        const title = bin(label('Photo received', 15, true));
        const body = bin(label("From Kent's Pixel 11 Pro · in Downloads", 13, true));
        const copy = new CopyLayout();
        const actors = {get_children: () => [title, body]};
        const width = 204 * themeScale; // Full content width minus the received thumbnail and gap.
        const measure = () => copy.vfunc_get_preferred_height(actors, width)[1];
        const allocate = () => copy.vfunc_allocate(actors, new ActorBox({
            x1: 72 * themeScale, x2: 72 * themeScale + width, y1: 0, y2: measure(),
        }));
        allocate();
        const receivedHeight = measure();
        const terminalTitleHeight = title.allocation.get_height();
        assert(title.allocation.x1 === body.allocation.x1 && title.allocation.x1 === 72 * themeScale &&
            title.allocation.get_width() === width && body.allocation.get_width() === width,
        'title and body both fill the same start-aligned column');
        assert(body.allocation.get_height() > Math.ceil(body.child.get_preferred_height()[1]) &&
            body.allocation.y1 === title.allocation.y2 + 2 * themeScale && body.allocation.y2 === receivedHeight,
        'complete received copy fits in two lines below a one-line title');

        const bodyLayout = body.child.layout;
        bodyLayout.set_width(Math.round(width * pixel));
        bodyLayout.set_height(Math.round(body.allocation.get_height() * pixel));
        bodyLayout.set_ellipsize(Pango.EllipsizeMode.END);
        assert(bodyLayout.get_line_count() === 2 && !bodyLayout.is_ellipsized(), 'both lines retain the Downloads suffix');
        const twoLinesHeight = body.allocation.get_height();
        bodyLayout.set_text("The connection to a phone with a very long display name and several extra words was lost.", -1);
        allocate();
        assert(body.allocation.get_height() === twoLinesHeight, 'a failure body exceeding two lines uses the same cap');

        title.child.layout.set_text('Receiving a photo from a phone with a very very long name', -1);
        bodyLayout.set_text('45%', -1);
        allocate();
        const twoLineTitleHeight = title.allocation.get_height();
        assert(twoLineTitleHeight > terminalTitleHeight && !title.child.layout.is_ellipsized(),
            'the title wraps to two lines without an ellipsis');
        title.child.layout.set_text('Receiving a file', -1);
        allocate();
        assert(title.allocation.get_height() === terminalTitleHeight && measure() < receivedHeight,
            'receiving copy with a short title and body occupies only its natural lines');

        const code = label('Code', 12);
        const pin = label('312845', 18);
        const pinSpacing = new Pango.AttrList();
        pinSpacing.insert(Pango.attr_letter_spacing_new(Math.round(3 * themeScale * pixel)));
        pin.layout.set_attributes(pinSpacing);
        const pillWidth = 32 * themeScale +
            Math.ceil(code.get_preferred_width()[1]) + Math.ceil(pin.get_preferred_width()[1]);
        const pill = {...code, get_preferred_width: () => [0, pillWidth]};
        const hint = label('Matches your phone?', 12);
        const filename = label('PXL_20261118_024148978 · exported-from-my-phone.jpg', 13);
        const size = label(' · 1.7 MB', 13);
        for (const rtl of [false, true]) {
            const pair = (layout, children, gap, width) => layout.vfunc_allocate({
                get_children: () => children, get_text_direction: () => Number(rtl),
                get_theme_node: () => ({lookup_length: () => gap ? [true, gap] : [false]}),
            }, new ActorBox({x1: 72, x2: 72 + width, y1: 0, y2: 36 * themeScale}));
            pair(new PairLayout(), [pill, hint], 8 * themeScale, pillWidth + 38 * themeScale);
            assert(pill.allocation.get_width() === pillWidth && hint.allocation.get_width() === 30 * themeScale,
                'the chip keeps the natural width of the full PIN and only the hint shrinks');
            pair(new PairLayout(), [pill, hint], 8 * themeScale, pillWidth);
            assert(pill.allocation.get_width() === pillWidth && hint.allocation.get_width() === 0,
                'the hint disappears if the chip fills the row');
            const sizeWidth = Math.ceil(size.get_preferred_width()[1]);
            pair(new PairLayout(true), [filename, size], 0, 220 * themeScale);
            assert(size.allocation.get_width() === sizeWidth &&
                filename.allocation.get_width() + sizeWidth === 220 * themeScale &&
                (rtl ? filename.allocation.x1 === size.allocation.x2 : filename.allocation.x2 === size.allocation.x1),
            'the filename alone shrinks and the size stays adjacent and fully visible');
            const shortName = label('photo.jpg', 13);
            pair(new PairLayout(true), [shortName, size], 0, 220 * themeScale);
            assert(shortName.allocation.get_width() === Math.ceil(shortName.get_preferred_width()[1]) &&
                (rtl ? shortName.allocation.x1 === size.allocation.x2 : shortName.allocation.x2 === size.allocation.x1),
            'a short filename and size stay together at their natural widths');
        }
    }
    const icon = {visible: true, has_style_class_name: () => false, allocate_align_fill() {}};
    const badge = {visible: true, has_style_class_name: () => true, get_preferred_width: () => [0, 20 * themeScale],
        get_preferred_height: () => [0, 20 * themeScale], allocate(box) { this.allocation = box; }};
    new IconLayout().vfunc_allocate({get_children: () => [icon, {...icon, visible: false}, badge], get_text_direction: () => 0},
        new ActorBox({x1: 0, x2: 40 * themeScale, y1: 0, y2: 40 * themeScale}));
    assert(badge.allocation.x1 === 24 * themeScale && badge.allocation.y1 === 24 * themeScale,
        'badge begins at card position (40, 40) for a circle at (16, 16)');

    const side = 72 * themeScale;
    const glyph = {allocate_align_fill() {}};
    const image = {content: {get_texture: () => ({get_width: () => 20, get_height: () => 40})},
        allocate(box) { this.allocation = box; }};
    const thumbnail = new ThumbnailLayout();
    thumbnail.vfunc_allocate({get_children: () => [glyph, image]}, new ActorBox({x1: 0, y1: 0, x2: side, y2: side}));
    assert(image.allocation.get_width() === side && image.allocation.get_height() === 2 * side &&
        image.allocation.y1 === -side / 2, 'portrait thumbnail covers the square with a centered crop');
}

class CardActor {
    constructor(props = {}) {
        Object.assign(this, props);
        this.visible = true;
        this.clutter_text = {};
        this.children = [];
    }
    add_child(child) { this.children.push(child); child.parent = this; }
    hide() { this.visible = false; }
    destroy() { this.parent.children.splice(this.parent.children.indexOf(this), 1); }
    setProgress(progress) { this.progress = progress; }
    get_resource_scale() { return 1; }
}
const contentSource = renderer.slice(renderer.indexOf('export class NotificationCardContent'),
    renderer.indexOf('export function styleNotificationCardAction')).replace('export class', 'return class');
const CardContent = new Function('St', 'Pango', 'Clutter', 'stable', 'holdStable', 'NotificationCardPairLayout',
    'NotificationCardProgress', 'NotificationCardCopyLayout', 'cardScale', contentSource)(
    {Label: CardActor, Widget: CardActor, BoxLayout: CardActor, Bin: CardActor}, Pango,
    {ActorAlign: {START: 0, CENTER: 1}, Orientation: {VERTICAL: 1}},
    actor => actor, actor => {
        actor.stable = true;
        return () => { actor.stable = false; };
    }, PairLayout, CardActor, CopyLayout, () => 1);
const cardBody = new CardActor();
const card = new CardContent(new CardActor(), new CardActor(), cardBody, new CardActor());
card.sync({
    chip: {label: 'Code', value: '312845', hint: 'Matches your phone?'},
    bodyParts: {text: 'PXL_20261118_024148978.jpg', suffix: ' · 1.7 MB'},
});
assert(card.chipValue.text === '312845' && card.chipValue.clutter_text.ellipsize === Pango.EllipsizeMode.NONE &&
    card.chipHint.clutter_text.ellipsize === Pango.EllipsizeMode.END, 'the full PIN is protected and the hint may ellipsize');
assert(card.bodyText.clutter_text.ellipsize === Pango.EllipsizeMode.MIDDLE && card.bodySuffix.text === ' · 1.7 MB' &&
    card.bodySuffix.clutter_text.ellipsize === Pango.EllipsizeMode.NONE && !cardBody.visible && cardBody.stable,
    'the split ask body reserves the size and safely hides the stock body');
card.sync({progress: 0});
assert(card.box.children.length === 2 && card.box.children[1] === card.progressGroup && card.progressBar.progress === 0,
    'the bar occupies its own row without an ask-height wrapper');
assert(cardBody.visible && !cardBody.stable && !card.bodyParts && card.copy.children.length === 2,
    'offer-to-progress restores the stock body and removes the split labels');
const css = new TextDecoder().decode(file.get_parent().get_parent().get_child('stylesheet.css').load_contents(null)[1]);
assert(/\.andromeda-notification-with-actions \.andromeda-notification-text\s*\{\s*padding-bottom:\s*8px;/.test(css) &&
    /\.andromeda-notification-card-content \{ spacing: 12px; \}/.test(css),
    'card rows and the button row are 12px apart, as on the QuickShareCards board');

const timelines = [];
class Signals {
    constructor() { this.signals = new Map(); }
    connect(name, callback) { this.signals.set(name, {callback}); }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.signals.set(args[i], {callback: args[i + 1], owner});
    }
    disconnectObject(owner) {
        for (const [name, signal] of this.signals) {
            if (signal.owner === owner)
                this.signals.delete(name);
        }
    }
    emit(name) { return this.signals.get(name)?.callback(this); }
}
const settings = Object.assign(new Signals(), {enable_animations: true, reducedMotion: 0, slow_down_factor: 1});
class DrawingArea extends Signals {
    _init() { this.mapped = true; this.repaints = 0; }
    set_accessible(accessible) { this.accessible = accessible; }
    queue_repaint() { this.repaints++; }
    setMapped(mapped) { this.mapped = mapped; this.emit('notify::mapped'); }
    get_context() { return {$dispose() {}}; }
    get_surface_size() { return [160, 16]; }
    get_theme_node() { return {get_foreground_color: () => ({red: 0, green: 0, blue: 0})}; }
}
class AccessibleValue extends Signals {
    constructor(actor) { super(); this.actor = actor; this.notifications = []; }
    notify(property) { this.notifications.push([property, this.emit('get-current-value')]); }
}
class Timeline extends Signals {
    constructor(props) { super(); Object.assign(this, props); timelines.push(this); }
    start() { this.playing = true; }
    stop() { this.playing = false; }
    set_actor(actor) { this.actor = actor; }
    get_delta() { return this.delta; }
    frame(delta) {
        this.delta = delta;
        if (this.playing)
            this.emit('new-frame');
    }
}
const st = {DrawingArea, Settings: {get: () => settings}, ThemeContext: {get_for_stage: () => ({scale_factor: 1})},
    GenericAccessible: {new_for_actor: actor => new AccessibleValue(actor)},
    ReducedMotion: {REDUCE: 1}};
const plain = source => source.replace(/^import.*;\n/gm, '').replace(/^export /gm, '');
const motion = new TextDecoder().decode(file.get_parent().get_child('motion.js').load_contents(null)[1]);
const animationElapsed = new Function('St', `${plain(motion)}\nreturn animationElapsed;`)(st);
let drawn;
const Progress = new Function('St', 'Atk', 'Clutter', 'GObject', 'stable', 'animationElapsed', 'cubicBezierEase', 'drawSquiggle', 'global',
    `${plain(renderer)}\nreturn NotificationCardProgress;`)(st, {Role: {PROGRESS_BAR: 1}},
    {ActorAlign: {START: 1}, LayoutManager: class {}, BinLayout: class {}, Timeline}, {registerClass: klass => klass},
    () => {}, animationElapsed, cubicBezierEase, (_cr, options) => { drawn = options; }, {});
const bar = new Progress();
bar._init();
const accessible = bar.accessible;
assert(accessible.actor === bar && accessible.emit('get-minimum-value') === 0 &&
    accessible.emit('get-maximum-value') === 1 && accessible.emit('get-current-value') === 0,
    'the progress actor supplies an accessible value with range 0–1');
bar.setProgress(0.05);
bar.setProgress(0.05);
assert(!timelines.length && bar.repaints === 1, '5% is flat and unchanged progress does not repaint');
bar.setProgress(0.45);
const on = timelines.at(-1);
assert(on.actor === bar && on.repeat_count === -1 && on.playing, 'an amplitude transition starts a repeating frame timeline');
on.frame(250);
assert(bar._amplitude > 0.5 && bar._amplitude < 1, 'the wave eases on with the standard curve');
on.frame(249);
assert(bar._amplitude < 1, 'the ease-in is still active at 499 ms');
on.frame(1);
assert(bar._amplitude === 1 && on.playing && bar._timeline === on, 'the wave keeps scrolling after its 500 ms ease-in');
const phase = bar._phase;
on.frame(1000);
assert(bar._phase === (phase + 0.5) % 1, 'the wave moves half a wavelength per second at full amplitude');
on.frame(500);
assert(bar._phase === (phase + 0.25) % 1, 'decreasing phase scrolls towards the end and wraps below one');
settings.slow_down_factor = 2;
on.frame(1000);
assert(bar._phase === phase, 'the wave speed follows the Shell slowdown factor');
settings.slow_down_factor = 1;
on.frame(4500);
assert(bar._phase === (phase + 0.75) % 1, 'a delta spanning multiple wavelengths wraps within the same phase range');
bar.emit('repaint');
assert(drawn.phase === bar._phase && drawn.phase > 0, 'the repaint draws the current phase');

const stopped = timeline => !timeline.playing && timeline.actor === null && !timeline.signals.size && !bar._timeline;
const frozen = bar._phase;
bar.setMapped(false);
on.frame(500);
assert(stopped(on) && bar._phase === frozen, 'unmapping releases the timeline and freezes the phase');
bar.setMapped(true);
assert(bar._timeline !== on && bar._timeline.playing && bar._phase === frozen, 'remapping restarts at the stored phase');
for (const [property, signal, enabled, disabled] of [
    ['enable_animations', 'notify::enable-animations', true, false],
    ['reducedMotion', 'notify::reduced-motion', 0, st.ReducedMotion.REDUCE],
]) {
    const timeline = bar._timeline;
    settings[property] = disabled;
    settings.emit(signal);
    timeline.frame(500);
    assert(stopped(timeline) && bar._phase === frozen, `${signal} stops the timeline and freezes the wave`);
    bar.setMapped(false);
    bar.setMapped(true);
    assert(!bar._timeline, `${signal} keeps the wave still on remap`);
    settings[property] = enabled;
    settings.emit(signal);
    assert(bar._timeline !== timeline && bar._timeline.playing && bar._phase === frozen, `${signal} resumes at the stored phase`);
}

const off = bar._timeline;
bar.setProgress(0.95);
assert(JSON.stringify(accessible.notifications) === JSON.stringify([
    ['accessible-value', 0.05], ['accessible-value', 0.45], ['accessible-value', 0.95],
]), 'each progress change notifies the accessible after updating its value');
off.frame(250);
assert(bar._timeline === off && bar._amplitude > 0.5, 'the same timeline eases the wave off with emphasized accelerate');
off.frame(249);
assert(off.playing && bar._amplitude > 0, 'the ease-out is still active at 499 ms');
off.frame(1);
const flat = bar._phase;
off.frame(500);
assert(stopped(off) && bar._amplitude === 0 && bar._phase === flat, 'the wave stops after its 500 ms ease-out');
bar.setMapped(false);
bar.setMapped(true);
assert(!bar._timeline, 'a flat bar stays stopped on remap');

bar.setMapped(false);
bar.setProgress(0.5);
assert(!bar._timeline && bar._amplitude === 1 && bar._phase === flat, 'progress updates while hidden settle the amplitude');
bar.setMapped(true);
const final = bar._timeline;
assert(final.playing, 'a wave that becomes active while hidden starts when mapped');
bar.emit('destroy');
assert(stopped(final) && !settings.signals.size, 'destroy detaches the timeline and disconnects the settings');
print(`notification titles and rich cards: ${checks} checks passed (real Pango, three scales, LTR/RTL)`);

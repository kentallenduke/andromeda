import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

function allocateChild(actor, x, y, width, height) {
    actor.allocate(new Clutter.ActorBox({x1: Math.round(x), y1: Math.round(y),
        x2: Math.round(x + width), y2: Math.round(y + height)}));
}

const suppressedOpacity = new Map();

function suppressRowChild(child) {
    if (!suppressedOpacity.has(child)) {
        const destroyId = child.connect('destroy', () => suppressedOpacity.delete(child));
        suppressedOpacity.set(child, {opacity: child.opacity, destroyId});
    }
    if (child.opacity !== 0)
        child.opacity = 0;
}

function allocateRowChild(child, box, offset, width, rtl) {
    const height = box.get_height();
    const childHeight = width > 0 ? Math.min(height, Math.ceil(child.get_preferred_height(width)[1])) : 0;
    if (childHeight >= 1) {
        const suppressed = suppressedOpacity.get(child);
        if (suppressed) {
            const {opacity, destroyId} = suppressed;
            if (child.opacity !== opacity)
                child.opacity = opacity;
            child.disconnect(destroyId);
            suppressedOpacity.delete(child);
        }
        allocateChild(child, rtl ? box.x2 - offset - width : box.x1 + offset,
            box.y1 + (height - childHeight) / 2, width, childHeight);
        return;
    }

    // Clutter can redirect a faded label offscreen. Its framebuffer needs a nonempty allocation.
    suppressRowChild(child);
    const naturalWidth = Math.max(1, Math.ceil(child.get_preferred_width(-1)[1]));
    const naturalHeight = Math.max(1, Math.ceil(child.get_preferred_height(naturalWidth)[1]));
    allocateChild(child, rtl ? box.x1 : box.x2 - naturalWidth,
        box.y1 + (height - naturalHeight) / 2, naturalWidth, naturalHeight);
}

// The calendar reserves Close beside the text. The pill can float it over the
// title when there is no action, leaving more space for the weather and time.
export const GlanceControlsLayout = GObject.registerClass(
class GlanceControlsLayout extends Clutter.LayoutManager {
    _init(reserveClose = false) {
        super._init();
        this._reserveClose = reserveClose;
    }

    _reserve(actor, controls) {
        return this._reserveClose || controls.get_last_child().visible ||
            actor.has_style_class_name('chromeos-glance-boarding');
    }

    vfunc_get_preferred_width(actor, height) {
        const [open, controls] = actor.get_children();
        const [min, natural] = open.get_preferred_width(height);
        if (!this._reserve(actor, controls))
            return [min, natural];
        const [controlsMin, controlsNatural] = controls.get_preferred_width(height);
        return [min + Math.ceil(controlsMin), natural + Math.ceil(controlsNatural)];
    }

    vfunc_get_preferred_height(actor, width) {
        const [open, controls] = actor.get_children();
        const controlWidth = this._controlWidth(controls, width);
        const openWidth = width < 0 || !this._reserve(actor, controls) ? width : width - controlWidth;
        const [, controlsHeight] = controls.get_preferred_height(controlWidth);
        const [, openHeight] = open.get_preferred_height(openWidth);
        const height = Math.ceil(Math.max(openHeight, controlsHeight,
            actor.get_theme_node().get_length('-andromeda-row-min-height')));
        return [height, height];
    }

    _controlWidth(controls, width) {
        const natural = Math.ceil(controls.get_preferred_width(-1)[1]);
        return width < 0 ? natural : Math.min(width, natural);
    }

    vfunc_allocate(actor, box) {
        const [open, controls] = actor.get_children();
        const width = box.get_width(), height = box.get_height();
        const rtl = actor.text_direction === Clutter.TextDirection.RTL;
        const reserved = this._reserve(actor, controls);
        const controlWidth = this._controlWidth(controls, width);
        const openWidth = reserved ? width - controlWidth : width;
        allocateChild(open, box.x1 + (reserved && rtl ? controlWidth : 0), box.y1, openWidth, height);
        const controlHeight = Math.min(height, Math.ceil(controls.get_preferred_height(controlWidth)[1]));
        const y = reserved ? (height - controlHeight) / 2
            : (height - open.get_preferred_height(openWidth)[1]) / 2;
        allocateChild(controls, box.x1 + (rtl ? 0 : width - controlWidth),
            box.y1 + Math.max(0, y), controlWidth, controlHeight);
    }
});

export const GlanceSecondLayout = GObject.registerClass(
class GlanceSecondLayout extends Clutter.LayoutManager {
    _init(titleMinimum = null) {
        super._init();
        this._titleFirst = false;
        this._titleMinimum = titleMinimum;
    }

    setTitleFirst(titleFirst) {
        if (titleFirst !== this._titleFirst) {
            this._titleFirst = titleFirst;
            this.layout_changed();
        }
    }

    _measure(actor) {
        const [icon, title, detail] = actor.get_children();
        const gap = Math.round(actor.get_theme_node().get_length('spacing'));
        return {gap, iconWidth: Math.ceil(icon.get_preferred_width(-1)[1]),
            titleWidth: Math.ceil(title.get_preferred_width(-1)[1]),
            detailWidth: detail.visible ? Math.ceil(detail.get_preferred_width(-1)[1]) : 0};
    }

    vfunc_get_preferred_width(actor) {
        const {gap, iconWidth, titleWidth, detailWidth} = this._measure(actor);
        const lead = iconWidth + gap;
        const trailing = detailWidth ? gap + detailWidth : 0;
        const natural = lead + titleWidth + trailing;
        if (this._titleMinimum === null)
            return [lead, natural];
        const [, title] = actor.get_children();
        if (title.clutter_text.ellipsize === Pango.EllipsizeMode.NONE)
            return [natural, natural];
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        return [lead + Math.min(titleWidth, this._titleMinimum * scale) + trailing, natural];
    }

    vfunc_get_preferred_height(actor) {
        const height = Math.ceil(Math.max(actor.get_theme_node().get_length('-andromeda-row-min-height'),
            ...actor.get_children().filter(child => child.visible).map(child => child.get_preferred_height(-1)[1])));
        return [height, height];
    }

    vfunc_allocate(actor, box) {
        const {gap, iconWidth, titleWidth, detailWidth} = this._measure(actor);
        const available = Math.max(0, Math.floor(box.get_width()) - iconWidth - gap);
        const needed = (this._titleFirst ? titleWidth : 0) + gap + detailWidth;
        const detail = available >= needed ? detailWidth : 0;
        const title = available - (detail ? gap + detail : 0);
        const rtl = actor.text_direction === Clutter.TextDirection.RTL;
        let x = 0;
        for (const [i, child] of actor.get_children().entries()) {
            if (!child.visible)
                continue;
            const width = [iconWidth, title, detail][i];
            allocateRowChild(child, box, x, width, rtl);
            x += width + gap;
        }
    }
});

export const GlanceFooterLayout = GObject.registerClass(
class GlanceFooterLayout extends Clutter.LayoutManager {
    _init() {
        super._init();
        this._available = [false, true, true, false];
        this._roles = new Map();
        this._visibilityIdle = 0;
    }

    setAvailable(second, weather, next) {
        if (second === this._available[0] && weather === this._available[2] && next === this._available[3])
            return;
        this._available = [second, true, weather, next];
        this.layout_changed();
    }

    _measure(actor) {
        const children = actor.get_children();
        const items = children.filter((_, i) => i % 2 === 0);
        const gap = Math.round(actor.get_theme_node().get_length('spacing'));
        const dot = Math.ceil(children[1].get_preferred_width(-1)[1]);
        const widths = items.map((item, i) => this._available[i] ? item.get_preferred_width(-1).map(Math.ceil) : [0, 0]);
        return {children, widths, gap, dot};
    }

    vfunc_get_preferred_width(actor) {
        const {widths, gap, dot} = this._measure(actor);
        const natural = widths.filter(([, width]) => width > 0)
            .reduce((sum, [, width], i) => sum + width + (i ? gap * 2 + dot : 0), 0);
        return [0, natural];
    }

    vfunc_get_preferred_height(actor) {
        const height = Math.ceil(Math.max(0, ...actor.get_children().map((child, i) =>
            this._available[Math.ceil(i / 2)] ? child.get_preferred_height(-1)[1] : 0)));
        return [height, height];
    }

    clearState() {
        if (this._visibilityIdle)
            GLib.source_remove(this._visibilityIdle);
        this._visibilityIdle = 0;
        this._shown = null;
        this._roles.clear();
    }

    vfunc_allocate(actor, box) {
        const {children, widths, gap, dot} = this._measure(actor);
        const rtl = actor.text_direction === Clutter.TextDirection.RTL;
        const selected = [0, 0, 0, 0];
        let remaining = Math.floor(box.get_width()), hasItem = false;
        // Choose by priority, then place the survivors in reading order.
        for (const i of [0, 3, 1, 2]) {
            const [minimum, natural] = widths[i];
            const available = remaining - (hasItem ? gap * 2 + dot : 0);
            // Keep an oversized forecast alone at its natural width inside the footer's clip.
            if (i === 0 && !this._available[2] && natural > available) {
                selected[i] = natural;
                break;
            }
            const width = i === 0 || i === 3 ? Math.min(natural, available) : natural;
            if (width > 0 && width >= minimum && width <= available) {
                selected[i] = width;
                remaining = available - width;
                hasItem = true;
            }
        }

        const shown = new Map();
        let x = 0;
        for (const [i, width] of selected.entries()) {
            if (!width)
                continue;
            if (x) {
                x += gap;
                shown.set(children[i * 2 - 1], [x, dot]);
                x += dot + gap;
            }
            shown.set(children[i * 2], [x, width]);
            x += width;
        }
        for (const child of children) {
            if (!child.visible)
                continue;
            const position = shown.get(child);
            if (position) {
                allocateRowChild(child, box, ...position, rtl);
            } else {
                // Keep a nonempty box outside the footer's paint and pick clip until unmap.
                suppressRowChild(child);
                const width = Math.max(1, Math.ceil(child.get_preferred_width(-1)[1]));
                const height = Math.max(1, Math.ceil(child.get_preferred_height(width)[1]));
                allocateChild(child, Math.ceil(actor.allocation.get_width()), box.y1, width, height);
            }
        }

        this._shown = shown;
        if (!this._visibilityIdle && children.some(child => child.visible !== shown.has(child))) {
            this._visibilityIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                this._visibilityIdle = 0;
                for (const child of children) {
                    const visible = this._shown.has(child);
                    if (child.visible === visible)
                        continue;
                    if (!this._roles.has(child))
                        this._roles.set(child, child.accessible_role);
                    child.accessible_role = visible ? this._roles.get(child) : Atk.Role.REDUNDANT_OBJECT;
                    child.visible = visible;
                }
                return GLib.SOURCE_REMOVE;
            });
        }
    }
});

export const GlanceBadgeLayout = GObject.registerClass(
class GlanceBadgeLayout extends Clutter.LayoutManager {
    _measure(actor, children) {
        const widths = children.map(child => child.visible ? Math.ceil(child.get_preferred_width(-1)[1]) : 0);
        const iconGap = Math.round(actor.get_theme_node().get_length('spacing'));
        const spaces = children.map((child, i) => {
            if (i === 0 || !widths[i])
                return 0;
            const text = child.clutter_text;
            const scale = text.get_resource_scale();
            const layout = text.create_pango_layout(' ');
            layout.set_font_description(child.get_theme_node().get_font());
            const attrs = new Pango.AttrList();
            attrs.insert(Pango.attr_scale_new(scale));
            layout.set_attributes(attrs);
            return Math.round(layout.get_size()[0] / (Pango.SCALE * scale));
        });
        return {widths, spaces, iconGap};
    }

    _gaps(widths, spaces, iconGap) {
        let previous = -1;
        return widths.map((width, i) => {
            if (!width)
                return 0;
            const gap = previous < 0 ? 0 : previous === 0 ? iconGap : spaces[i];
            previous = i;
            return gap;
        });
    }

    vfunc_get_preferred_width(actor) {
        const {widths, spaces, iconGap} = this._measure(actor, actor.get_children());
        const gaps = this._gaps(widths, spaces, iconGap);
        const natural = widths.reduce((sum, width, i) => sum + width + gaps[i], 0);
        const minimum = widths[0] + widths[3] + (widths[0] && widths[3] ? iconGap : 0);
        return [minimum, natural];
    }

    vfunc_get_preferred_height(actor) {
        const height = Math.max(0, ...actor.get_children().filter(child => child.visible)
            .map(child => Math.ceil(child.get_preferred_height(-1)[1])));
        return [height, height];
    }

    vfunc_allocate(actor, box) {
        const children = actor.get_children();
        const {widths, spaces, iconGap} = this._measure(actor, children);
        const rtl = actor.text_direction === Clutter.TextDirection.RTL;
        const available = Math.floor(box.get_width());
        // The place gives up its entire share before the title loses space.
        for (const index of [2, 1]) {
            const gaps = this._gaps(widths, spaces, iconGap);
            const extent = widths.reduce((sum, width, i) => sum + width + gaps[i], 0);
            widths[index] = Math.max(0, widths[index] - Math.max(0, extent - available));
        }
        const gaps = this._gaps(widths, spaces, iconGap);
        let x = 0;
        for (const [i, child] of children.entries()) {
            if (!child.visible)
                continue;
            const width = widths[i];
            x += gaps[i];
            allocateRowChild(child, box, x, width, rtl);
            x += width;
        }
    }
});


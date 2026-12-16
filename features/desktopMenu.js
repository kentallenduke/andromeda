import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GnomeBG from 'gi://GnomeBG?version=4.0';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from '../lib/st.js';

import {adjustAnimationTime, ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import {BackgroundMenu} from 'resource:///org/gnome/shell/ui/backgroundMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {registerShader} from '../lib/shaderEffect.js';
import {reserveCaptureHeight} from '../lib/glassMath.js';
import {registerGlassProvider, unregisterGlassProvider} from '../lib/glassRegistration.js';
import {isUserSession} from '../lib/sessionMode.js';
import {deferIconScales} from '../lib/deskIcon.js';
import {addSoftShadow, prepareShadowAtlas, removeSoftShadow} from '../lib/softShadow.js';
import {RevealBounds, RevealClip} from '../lib/roundedClip.js';
import {cancelFirstPaint, holdFirstPaint, iconsReady, MenuMotion} from '../lib/menuMotion.js';
import {TrayRowsLayout} from '../lib/menuTray.js';
import {trackDesktopMenuFocus} from '../lib/desktopMenuFocus.js';
import {desktopHost, enumerate, io, isRegularFile, watchDesktop} from '../lib/desktopStore.js';
import {pushRecentWallpaper, readRecentWallpapers, wallpaperEntries, wallpaperVariant} from '../lib/desktopWallpapers.js';
import {SlideshowCache} from '../lib/slideshowCache.js';
import {templateIconName} from '../lib/templateIcon.js';
import {clipboardFiles, desktopMenuItem} from './desktop.js';
import {animationElapsed, motionTime, scaleStiffness} from '../lib/motion.js';

const TASK_MANAGERS = ['org.gnome.SystemMonitor.desktop', 'net.nokyan.Resources.desktop',
    'io.missioncenter.MissionCenter.desktop'];
const CLASSES = ['andromeda-desktop-rev2-row', 'andromeda-desktop-rev2-first',
    'andromeda-desktop-rev2-last', 'andromeda-desktop-rev2-no-icon',
    'andromeda-desktop-rev2-main', 'andromeda-desktop-rev2-separator'];
const unit = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;
// The launcher's 357 dp options popup was too wide for the user and its 216 dp item width
// shrank the wallpaper previews to pills and cut the toggle labels: 296 dp keeps the
// previews' proportions legible and fits the labels (user, 2026-11-10).
const MENU_WIDTH = 296;
const TRAY_ROW_HEIGHT = 46;
// The tray adds 4 dp padding on each side, plus 2/4/4 dp top/side/bottom margins.
const TRAY_WIDTH_INSET = 16;
const TRAY_HEIGHT_INSET = 14;
const HOME_CARD_BOTTOM_PADDING = 6;
const SECTION_VISIBLE_ROWS = 7;
// Material 3 Expressive multi-browse carousel: one large, one medium and one small item, 8 dp
// apart, with 28 dp (extra-large) corners. 144 + 72 + 40 + 2 * 8 = 272 = MENU_WIDTH - 2 * 12.
const CAROUSEL = {large: 144, medium: 72, small: 40, gap: 8, height: 80, radius: 28};

// Popup springs use stiffness 300. Section size and content use damping 1.
function popupSpring(ms, damping, from = 0, to = 1, velocity = 0, stiffness = 300) {
    const omega = Math.sqrt(scaleStiffness(stiffness)), time = ms / 1000;
    const decay = Math.exp(-damping * omega * time);
    const displacement = from - to;
    if (damping === 1) {
        const coefficient = velocity + omega * displacement;
        return [to + (displacement + coefficient * time) * decay,
            (velocity - omega * coefficient * time) * decay];
    }
    const frequency = omega * Math.sqrt(1 - damping * damping);
    const coefficient = (velocity + damping * omega * displacement) / frequency;
    const sin = Math.sin(frequency * time), cos = Math.cos(frequency * time);
    return [to + decay * (displacement * cos + coefficient * sin),
        decay * (velocity * cos - (damping * omega * coefficient + frequency * displacement) * sin)];
}

// Keep the mask's input texture at its largest revealed size until close.
const MenuSectionBounds = GObject.registerClass(
class MenuSectionBounds extends RevealBounds {
    reserve(height) {
        if (height <= (this.height ?? 0))
            return;
        this.height = height;
        this.get_actor().invalidate_paint_volume();
    }

    vfunc_modify_paint_volume(volume) {
        super.vfunc_modify_paint_volume(volume);
        volume.set_height(Math.max(this.get_actor().height, this.height ?? 0));
        return true;
    }
});

// Stock/foreign rows remain in menu.box. Mask its two sections together, leaving
// the separately painted shadows outside this offscreen and the gap transparent.
const MenuSectionClip = registerShader(
class MenuSectionClip extends Clutter.ShaderEffect {
    setSections(width, height, mainBottom, homeTop, scale, inputHeight = height) {
        const sections = [width, height, mainBottom, homeTop, scale, inputHeight];
        const previous = this._sections;
        if (previous?.every((value, i) => value === sections[i]))
            return;
        this._sections = sections;
        if (!previous || previous[0] !== width || previous[5] !== inputHeight) {
            const size = [width, inputHeight].map(value => Math.round(value) + 3);
            const offset = [width, inputHeight].map((value, i) => Math.ceil(value + 0.75) - size[i]);
            this.set_uniform_float('sectionSize', 2, size);
            this.set_uniform_float('sectionOffset', 2, offset);
        }
        this.set_uniform_float('sectionRect', 4, [width, height, mainBottom, homeTop]);
        if (!previous || previous[4] !== scale)
            this.set_uniform_float('sectionRadius', 1, [24 * scale]);
    }

    vfunc_paint(node, context, flags) {
        const actor = this.get_actor();
        if (actor.width > 0 && actor.height > 0) {
            super.vfunc_paint(node, context, flags);
            if (!this._painted) {
                this._painted = true;
                this.traceWork?.('section-shader-first-paint');
            }
        }
    }
}, `uniform sampler2D tex; uniform vec2 sectionSize; uniform vec2 sectionOffset;
                 uniform vec4 sectionRect; uniform float sectionRadius;
                 float roundedSection(vec2 p, vec2 origin, vec2 size) {
                     float radius = min(sectionRadius, min(size.x, size.y) * 0.5);
                     vec2 q = abs(p - origin - size * 0.5) - size * 0.5 + vec2(radius);
                     float d = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - radius;
                     return size.y > 0.0 ? clamp(0.5 - d / max(fwidth(d), 0.000001), 0.0, 1.0) : 0.0;
                 }`, `
                vec2 uv = cogl_tex_coord_in[0].xy;
                vec2 p = uv * sectionSize + sectionOffset;
                float mainCoverage = roundedSection(p, vec2(0.0), vec2(sectionRect.x, sectionRect.z));
                float homeCoverage = roundedSection(p, vec2(0.0, sectionRect.w),
                    vec2(sectionRect.x, sectionRect.y - sectionRect.w));
                cogl_color_out = cogl_color_in * texture2D(tex, uv) * max(mainCoverage, homeCoverage);
            `);

// Resize only the viewport. Its top-aligned rows (or capped scroll view) keep
// one allocation throughout the reveal, including the natural-height handoff.
const SectionReveal = GObject.registerClass(
class SectionReveal extends St.Widget {
    _init(content) {
        super._init({clip_to_allocation: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._content = content;
        this.contentHeight = 0;
        this.add_child(content);
    }

    setContentHeight(height) {
        if (this.contentHeight === height)
            return;
        this.contentHeight = height;
        this.queue_relayout();
    }

    vfunc_get_preferred_width(_height) {
        return this._content.get_preferred_width(this.contentHeight);
    }

    vfunc_get_preferred_height(_width) {
        return [this.contentHeight, this.contentHeight];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        this._content.allocate(new Clutter.ActorBox({x1: 0, y1: 0,
            x2: box.get_width(), y2: this.contentHeight}));
    }
});

const DesktopTrayScroll = GObject.registerClass(
class DesktopTrayScroll extends St.ScrollView {
    _init(box) {
        // Keep PopupMenuBase's row box and give its scrollbar full-height rows.
        box.layout_manager = new TrayRowsLayout();
        super._init({child: box, x_expand: true, reactive: true, overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC});
    }
});

// Clutter 51 only has aspect-fit gravity. Allocate the cached texture to cover
// this rounded viewport, without resizing/restyling from allocation signals.
const WallpaperThumbnail = GObject.registerClass(
class WallpaperThumbnail extends St.Widget {
    _init(texture, scale, coverWidth = 0, traceWork = null) {
        super._init({style_class: 'andromeda-desktop-wallpaper-placeholder',
            x_expand: true, y_expand: true, clip_to_allocation: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._radius = CAROUSEL.radius * scale;
        // Carousel items are masks: the image keeps the large item's cover crop, centered.
        this._coverWidth = coverWidth;
        this._traceWork = traceWork;
        this._image = new St.Widget({visible: false, clip_to_allocation: true});
        this._image.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.add_child(this._image);
        // Cover children can enlarge the offscreen beyond the viewport. Bound
        // its input first, then round the actor rect, not the padded FBO's UVs.
        this._image.add_effect(new RevealBounds());
        this._clip = new RevealClip();
        this._image.add_effect(this._clip);
        this._refresh = 0;
        this.connect('destroy', () => {
            this._gone = true;
            if (this._refresh)
                GLib.source_remove(this._refresh);
            this._refresh = 0;
            this._content?.disconnectObject(this);
            this._content = null;
        });
        if (texture)
            this.setTexture(texture);
    }

    setTexture(texture) {
        this._content?.disconnectObject(this);
        this._content = null;
        if (this._texture) {
            this._texture.disconnectObject(this);
            this._texture.destroy();
        }
        this._texture = texture;
        texture.content_gravity = Clutter.ContentGravity.RESIZE_FILL;
        this._image.add_child(texture);
        texture.connectObject('notify::content', () => this._queueRefresh(), this);
        this._queueRefresh();
    }

    _queueRefresh() {
        if (this._gone)
            return;
        this._painted = false;
        this._traceWork?.('texture-notify');
        this._image.hide();
        if (this._refresh)
            return;
        this._refresh = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._refresh = 0;
            const content = this._texture.content;
            if (content !== this._content) {
                this._content?.disconnectObject(this);
                this._content = content;
                // St 51 ImageContent exposes preferred-size notifications, not
                // a size-change signal. Neither notification is actor allocation.
                content?.connectObject('notify::preferred-width', () => this._queueRefresh(),
                    'notify::preferred-height', () => this._queueRefresh(), this);
            }
            const [valid, width, height] = content?.get_preferred_size() ?? [];
            this._imageSize = valid && width > 0 && height > 0 ? [width, height] : null;
            this._image.visible = !!this._imageSize;
            this._traceWork?.(this._imageSize ? 'texture-refresh-ready' : 'texture-refresh-empty');
            // Rebuild the offscreen input even if the viewport hasn't resized.
            // Updating uniforms alone would reuse the previous cached texture.
            this._image.invalidate_paint_volume();
            if (this._rect)
                this._clip.setRect(...this._rect);
            this._image.queue_redraw();
            this.queue_relayout();
            return GLib.SOURCE_REMOVE;
        });
    }

    vfunc_paint(context) {
        super.vfunc_paint(context);
        if (!this._painted && this._image.visible && this._imageSize && !this._refresh &&
            this._rect?.[2] > 0 && this._rect[3] > 0) {
            this._painted = true;
            this._traceWork?.('thumbnail-first-paint');
        }
    }

    vfunc_get_preferred_width() {
        return [0, 0];
    }

    vfunc_get_preferred_height() {
        return [0, 0];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const [width, height] = box.get_size();
        this._rect = [0, 0, width, height, Math.min(this._radius, width / 2, height / 2), width, height];
        this._clip.setRect(...this._rect);
        this._image.allocate(new Clutter.ActorBox({x1: 0, y1: 0, x2: width, y2: height}));
        if (!this._imageSize)
            return;
        const [imageWidth, imageHeight] = this._imageSize;
        const ratio = Math.max(Math.max(width, this._coverWidth) / imageWidth, height / imageHeight);
        const w = imageWidth * ratio, h = imageHeight * ratio;
        const x = (width - w) / 2, y = (height - h) / 2;
        this._texture.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + w, y2: y + h}));
    }
});

// Clone the rows, not their zero-height clipped section. In Clutter 51 clone
// paint enables paint_unmapped on its source and ignores its ancestors' clip
// and opacity. Allocate each source at the real menu width before cloning it;
// cloning a zero-height section would preserve its own empty clip.
const SectionWarmPaint = GObject.registerClass(
class SectionWarmPaint extends St.Widget {
    _init(rows, width, traceWork) {
        super._init({opacity: 1, reactive: false, can_focus: false});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.set_opacity_override(1);
        this.set_offscreen_redirect(Clutter.OffscreenRedirect.ALWAYS);
        this._rows = rows.map(row => ({row, height: Math.ceil(row.get_preferred_height(width)[1]),
            clone: new Clutter.Clone({source: row})}));
        this._width = width;
        this._height = Math.max(1, ...this._rows.map(item => item.height));
        this._traceWork = traceWork;
        for (const {clone} of this._rows)
            this.add_child(clone);
        this.connect('destroy', () => { this.gone = true; });
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        // Stack all clones at the same origin inside the menu: at alpha 1
        // they are imperceptible, and none is culled off the stage/work area.
        for (const {row, height, clone} of this._rows) {
            const rect = new Clutter.ActorBox({x1: 0, y1: 0, x2: this._width, y2: height});
            row.allocate(rect);
            clone.allocate(rect);
        }
    }

    vfunc_paint(context) {
        super.vfunc_paint(context);
        this.painted = this._rows.every(({row}) => iconsReady(row));
        this._traceWork?.(this.painted ? 'section-rows-paint' : 'section-icons-pending');
    }
});

// Keep every stock/foreign row in menu.box, in its original sibling order.
// Only the box is wrapped: two surfaces allocate behind it without restyling
// from allocation or changing the public _getMenuItems() list.
const MenuSurface = GObject.registerClass(
class MenuSurface extends St.Widget {
    _init(state) {
        super._init();
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._state = state;
        this._contentBounds = new MenuSectionBounds();
        this._contentClip = new MenuSectionClip();
        this._contentClip.traceWork = event => state.traceWork?.(event);
        // Mutter 51 sizes this offscreen in local coordinates, before the
        // BoxPointer transform. Scaling reuses it; the gap still needs its mask.
        state.menu.box.add_effect(this._contentBounds);
        state.menu.box.add_effect(this._contentClip);
        this.main = new St.Widget({style_class: 'andromeda-desktop-menu-section'});
        this.home = new St.Widget({style_class: 'andromeda-desktop-menu-section'});
        // Paint both complete shadows below both opaque fills. Clipping at the
        // facing edges cut a wallpaper-coloured stripe through the entire halo;
        // painting each shadow with its fill would darken the neighboring card.
        this._shadows = [new St.Widget(), new St.Widget()];
        for (const actor of this._shadows) {
            actor.add_accessible_state(Atk.StateType.HORIZONTAL);
            this.add_child(actor);
            addSoftShadow(actor, {radius: 24});
        }
        for (const actor of [this.main, this.home]) {
            actor.add_accessible_state(Atk.StateType.HORIZONTAL);
            this.add_child(actor);
        }
        this.add_child(state.menu.box);
    }

    vfunc_get_preferred_width(height) {
        return [MENU_WIDTH * unit(), MENU_WIDTH * unit()];
    }

    vfunc_get_preferred_height(width) {
        return this._state.menu.box.get_preferred_height(width);
    }

    reserveHeight() {
        const {menu, toggles, templates} = this._state;
        const width = menu.box.allocation.get_width() || MENU_WIDTH * unit();
        const extra = [toggles, templates].reduce((sum, section) => sum +
            Math.max(0, section.actor.contentHeight - (section.actor.visible ? section.actor.get_preferred_height(width)[1] : 0)), 0);
        this._contentBounds.reserve(Math.ceil(menu.box.get_preferred_height(width)[1] + extra));
    }

    resetHeight() {
        this._contentBounds.height = 0;
        this._state.menu.box.invalidate_paint_volume();
    }

    glassBounds(rect) {
        const {anchor, menu} = this._state;
        if (!anchor || !this._contentBounds.height)
            return rect;
        const pointer = menu._boxPointer;
        const area = pointer._workArea;
        const gap = 8 * unit();
        const parent = pointer.get_parent();
        const [topValid, , top] = parent.transform_stage_point(area.x, area.y + gap);
        const [bottomValid, , bottom] = parent.transform_stage_point(area.x, area.y + area.height - gap);
        if (!topValid || !bottomValid)
            return rect;
        // Clamp the reserved box the same way as the real pointer in _reposition().
        const allocated = this.allocation.get_height();
        const fromBottom = anchor.side === St.Side.BOTTOM;
        return reserveCaptureHeight(rect, allocated, this._contentBounds.height, {
            origin: pointer.allocation.y1, padding: pointer.allocation.get_height() - allocated,
            top, bottom, pin: fromBottom ? anchor.bottom : anchor.y, fromBottom,
        });
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const [width, height] = box.get_size();
        this._state.menu.box.allocate(new Clutter.ActorBox({x1: 0, y1: 0, x2: width, y2: height}));
        const rows = this._state.menu.box.get_children().filter(child => child.visible);
        const homeIndex = rows.indexOf(this._state.home?.actor);
        const mainRows = homeIndex < 0 ? rows : rows.slice(0, homeIndex);
        const mainBottom = Math.max(0, ...mainRows.map(child => child.allocation.y2));
        const home = rows[homeIndex]?.allocation;
        const scale = unit();
        for (const [i, actor] of [this.main, this.home].entries()) {
            const y1 = i === 0 ? 0 : home?.y1 ?? height;
            const y2 = i === 0 ? mainBottom : home?.y2 ?? height;
            const rect = new Clutter.ActorBox({x1: 0, y1, x2: width, y2});
            this._shadows[i].allocate(rect);
            actor.allocate(rect);
        }
        this._contentClip.setSections(width, height, mainBottom, home?.y1 ?? height, scale,
            Math.max(height, this._contentBounds.height ?? 0));
        for (const section of [this._state.toggles, this._state.templates])
            section?.warmPaint?.allocate(new Clutter.ActorBox({x1: 0, y1: 0, x2: width, y2: section.warmPaint._height}));
    }
});

// Carousel keylines for slots -1..3 as [x, width] in dp; slots -1 and 3 are zero-width anchors
// just outside the row, so items shrink against its edges as they leave. Once the last three
// wallpapers are in the row, the large keyline moves from slot 0 (focal 0) to slot 1 and then
// slot 2 ([small, medium, large], mirroring the start), so each of them can become large. Each set
// keeps x(k + 1) = x(k) + width(k) + gap, and so does any blend of them: the gaps never change.
function carouselKeylines(focal) {
    const {large, medium, small, gap} = CAROUSEL;
    const states = [[large, medium, small], [small, large, medium], [small, medium, large]];
    const step = Math.min(1, Math.floor(focal)), fraction = focal - step;
    const widths = states[step].map((width, i) => width + (states[step + 1][i] - width) * fraction);
    let x = -gap;
    return [0, ...widths, 0].map(width => {
        const line = [x, width];
        x += width + gap;
        return line;
    });
}

// An item at a fractional position between two keylines interpolates both.
function carouselItem(position, keylines) {
    if (!(position > -1 && position < 3))
        return null;
    const slot = Math.floor(position), fraction = position - slot;
    const [x0, width0] = keylines[slot + 1], [x1, width1] = keylines[slot + 2];
    return [x0 + (x1 - x0) * fraction, width0 + (width1 - width0) * fraction];
}

// Scrolling moves an offset in items: the offset of the large item. Up to the last three the row
// slides; past that the row stays and the large keyline moves. Allocation only reads the boxes.
const WallpaperCarousel = GObject.registerClass(
class WallpaperCarousel extends St.Widget {
    _init(scale) {
        super._init({style_class: 'andromeda-desktop-wallpaper-row', reactive: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._scale = scale;
        this._items = [];
        this._offset = 0;
        this._window = 0;
        this._velocity = 0;
        this._wheel = 0;
        this.connect('scroll-event', (_actor, event) => this._onScroll(event));
        this.connect('key-press-event', (_actor, event) => this._onKey(event));
        this.connect('destroy', () => this._stop());
    }

    addItem(button, badge, load) {
        const item = {button, badge, load};
        const index = this._items.push(item) - 1;
        // Tab focus can land on a partly visible item: bring it into the row.
        button.connectObject('key-focus-in', () => {
            if (!this._keying && (!item.box || item.box[1] < CAROUSEL.small))
                this.scrollTo(index);
        }, this);
        this.add_child(button);
        this._update();
    }

    _max() {
        return Math.max(0, this._items.length - 1);
    }

    jump(index) {
        this._stop();
        this._setOffset(Math.max(0, Math.min(this._max(), index)));
    }

    scrollTo(index) {
        const target = Math.max(0, Math.min(this._max(), index));
        const settings = St.Settings.get();
        const velocity = this._timeline ? this._velocity : 0;
        this._stop();
        if (target === this._offset || !settings.enable_animations ||
            settings.reducedMotion === St.ReducedMotion.REDUCE) {
            this._setOffset(target);
            return;
        }
        // M3 Expressive default spatial spring: stiffness 700, damping ratio 0.9.
        const from = this._offset;
        this._target = target;
        const timeline = this._timeline = new Clutter.Timeline({actor: this, duration: adjustAnimationTime(motionTime(1000))});
        timeline.connect('new-frame', () => {
            const [offset, speed] = popupSpring(timeline.get_elapsed_time(), 0.9, from, target, velocity, 700);
            this._velocity = speed;
            this._setOffset(offset);
            if (Math.abs(offset - target) < 0.001 && Math.abs(speed) < animationElapsed(0.01))
                this._stop(target);
        });
        timeline.connect('completed', () => this._stop(target));
        timeline.start();
    }

    _stop(final) {
        const timeline = this._timeline;
        this._timeline = null;
        this._target = undefined;
        this._velocity = 0;
        timeline?.stop();
        if (final !== undefined)
            this._setOffset(final);
    }

    _setOffset(offset) {
        this._offset = offset;
        this._update();
        this.queue_relayout();
    }

    _update() {
        const last = Math.max(0, this._items.length - 3);
        this._window = Math.min(this._offset, last);
        const keylines = carouselKeylines(Math.max(0, Math.min(2, this._offset - last)));
        this._items.forEach((item, i) => {
            const position = i - this._window;
            item.box = carouselItem(position, keylines);
            // Decode the visible items and one on either side, ahead of a scroll.
            if (!item.loaded && position > -2 && position < 4) {
                item.loaded = true;
                item.load();
            }
            item.button.visible = (item.box?.[1] ?? 0) >= 1 || item.button.has_key_focus();
            if (item.badge)
                item.badge.opacity = Math.round(255 * Math.max(0, Math.min(1, ((item.box?.[1] ?? 0) - 32) / 24)));
        });
    }

    _onKey(event) {
        const symbol = event.get_key_symbol();
        const step = symbol === Clutter.KEY_Right ? 1 : symbol === Clutter.KEY_Left ? -1 : 0;
        const index = this._items.findIndex(item => item.button.has_key_focus());
        const next = this._items[index + step];
        if (!step || index < 0 || !next)
            return Clutter.EVENT_PROPAGATE;
        next.button.show();
        // One retarget per key press keeps the spring's velocity across repeats.
        this._keying = true;
        next.button.grab_key_focus();
        this._keying = false;
        this.scrollTo(index + step);
        return Clutter.EVENT_STOP;
    }

    _onScroll(event) {
        if (!this._max())
            return Clutter.EVENT_PROPAGATE;
        // A wheel notch arrives as a discrete and a smooth event; one is pointer-emulated.
        if (event.get_flags() & Clutter.EventFlags.FLAG_POINTER_EMULATED)
            return Clutter.EVENT_STOP;
        const direction = event.get_scroll_direction();
        const base = Math.round(this._target ?? this._offset);
        if (direction !== Clutter.ScrollDirection.SMOOTH) {
            const forward = direction === Clutter.ScrollDirection.DOWN || direction === Clutter.ScrollDirection.RIGHT;
            this.scrollTo(base + (forward ? 1 : -1));
            return Clutter.EVENT_STOP;
        }
        const [dx, dy] = event.get_scroll_delta();
        const delta = Math.abs(dx) > Math.abs(dy) ? dx : dy;
        const touchpad = event.get_scroll_source() === Clutter.ScrollSource.FINGER ||
            event.get_source_device()?.get_device_type() === Clutter.InputDeviceType.TOUCHPAD_DEVICE;
        if (!touchpad) {
            // A wheel notch is one item; high-resolution wheels add up to one.
            this._wheel += delta;
            const steps = Math.trunc(this._wheel);
            if (steps) {
                this._wheel -= steps;
                this.scrollTo(base + steps);
            }
            return Clutter.EVENT_STOP;
        }
        // Touchpad deltas are ~10 px each: follow the fingers, then settle on an item.
        if (this._timeline)
            this._stop();
        this._setOffset(Math.max(0, Math.min(this._max(),
            this._offset + delta * 10 / (CAROUSEL.large + CAROUSEL.gap))));
        if ((dx === 0 && dy === 0) || event.get_scroll_finish_flags() !== Clutter.ScrollFinishFlags.NONE)
            this.scrollTo(Math.round(this._offset));
        return Clutter.EVENT_STOP;
    }

    vfunc_get_preferred_width(_height) {
        const {large, medium, small, gap} = CAROUSEL;
        const width = (large + medium + small + 2 * gap) * this._scale;
        return this.get_theme_node().adjust_preferred_width(width, width);
    }

    vfunc_get_preferred_height(_width) {
        const height = CAROUSEL.height * this._scale;
        return this.get_theme_node().adjust_preferred_height(height, height);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const content = this.get_theme_node().get_content_box(box);
        const scale = this._scale;
        this._items.forEach((item, i) => {
            if (!item.button.visible)
                return;
            // A focused item outside the keylines waits, zero-width, at the nearer edge.
            const [x, width] = item.box ?? [i < this._window ? -CAROUSEL.gap : MENU_WIDTH - 24 + CAROUSEL.gap, 0];
            const x1 = content.x1 + x * scale;
            item.button.allocate(new Clutter.ActorBox({x1, y1: content.y1,
                x2: x1 + width * scale, y2: content.y1 + CAROUSEL.height * scale}));
        });
    }
});

const ExpandRow = GObject.registerClass(
class ExpandRow extends PopupMenu.PopupMenuItem {
    _init(label, toggle, gicon, chevron) {
        super._init(label);
        this.add_style_class_name('andromeda-desktop-rev2-row');
        this.add_style_class_name('andromeda-desktop-home-row');
        this._toggle = toggle;
        this.label.x_expand = true;
        this.insert_child_below(new St.Bin({style_class: 'andromeda-desktop-rev2-icon',
            child: new St.Icon({gicon, icon_size: 20})}), this.label);
        this.button = new St.Button({style_class: 'andromeda-desktop-expand', can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({gicon: chevron, icon_size: 18})});
        this.button.child.set_pivot_point(0.5, 0.5);
        this.button.connectObject('clicked', () => this.activate(), this);
        this.connectObject('notify::sensitive', () => {
            this.button.reactive = this.button.can_focus = this.sensitive;
        }, this);
        this.add_child(this.button);
        const keys = new Clutter.KeyController();
        keys.connectObject('key-press', () => {
            const [, symbol] = keys.get_key();
            const [, pressed, latched] = keys.get_state();
            if (symbol !== Clutter.KEY_Right || pressed || latched || !this.sensitive)
                return Clutter.EVENT_PROPAGATE;
            this._toggle(true, true);
            return Clutter.EVENT_STOP;
        }, this);
        this.add_action(keys);
    }

    activate(event) {
        if (this.sensitive)
            this._toggle(undefined, event?.type() === Clutter.EventType.KEY_PRESS);
    }
});

const HomeSwitch = GObject.registerClass(
class HomeSwitch extends PopupMenu.PopupSwitchMenuItem {
    _init(label, active, gicon) {
        super._init(label, active);
        this.insert_child_below(new St.Bin({style_class: 'andromeda-desktop-rev2-icon',
            child: new St.Icon({gicon, icon_size: 20})}), this.label);
    }

    activate() {
        this.toggle();
    }
});

function uri(value) {
    if (!value)
        return '';
    return value.startsWith('file:') ? value : Gio.File.new_for_path(value).get_uri();
}

function xmlText(value) {
    return value.trim().replace(/&(?:amp|lt|gt|quot|apos);/g, entity =>
        ({'&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'"})[entity]);
}

function templateLabel(name) {
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(0, dot) : name;
}

async function readTemplates(directory, cancellable) {
    const attributes = 'standard::name,standard::display-name,standard::type,standard::is-hidden,standard::content-type';
    const walk = async (parent, prefix = '', depth = 0) => {
        const entries = [];
        try {
            for (let info of await enumerate(parent, attributes, cancellable)) {
                const name = info.get_name();
                if (name.startsWith('.') || name.endsWith('~') || info.get_is_hidden())
                    continue;
                const file = parent.get_child(name);
                if (info.get_file_type() === Gio.FileType.SYMBOLIC_LINK) {
                    try {
                        info = await io(file, 'query_info_async', 'query_info_finish', attributes,
                            Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable);
                    } catch {
                        continue;
                    }
                    if (info.get_file_type() !== Gio.FileType.REGULAR || info.get_is_hidden())
                        continue;
                }
                const label = info.get_display_name() || name;
                if (info.get_file_type() === Gio.FileType.REGULAR)
                    entries.push({file, label: prefix + templateLabel(label),
                        icon: templateIconName(info.get_content_type() ?? '')});
                else if (info.get_file_type() === Gio.FileType.DIRECTORY && depth < 2)
                    entries.push(...await walk(file, `${prefix}${label}/`, depth + 1));
            }
        } catch {
            // An absent or unreadable Templates directory contributes no entries.
        }
        return entries;
    };
    return (await walk(directory)).sort((a, b) => a.label.localeCompare(b.label)).slice(0, 20);
}

export class DesktopMenuFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
        this._slideshowCache = new SlideshowCache(async (file, cancellable) => {
            const info = await io(file, 'query_info_async', 'query_info_finish',
                'etag::value,standard::size,unix::inode,time::changed,time::changed-usec',
                Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable);
            const etag = info.get_attribute_string('etag::value');
            return etag && `${etag}:${info.get_attribute_as_string('standard::size')}:${info.get_attribute_as_string('unix::inode')}:` +
                `${info.get_attribute_as_string('time::changed')}:${info.get_attribute_as_string('time::changed-usec')}`;
        }, async (file, cancellable) => {
            const slideshow = new GnomeBG.BGSlideShow({file});
            if (!await io(slideshow, 'load_async', 'load_finish', cancellable))
                return null;
            return slideshow.get_num_slides() ? slideshow : null;
        });
    }

    _icon(name) {
        return new Gio.FileIcon({file: Gio.File.new_for_path(`${this._extension.path}/icons/${name}.svg`)});
    }

    enable() {
        this._enabled = true;
        this._menus = new Map();
        this._glass = registerGlassProvider(update => {
            for (const state of this._menus.values())
                this._registerGlass(state, update);
        });
        this._managers = new Set();
        this._pending = 0;
        this._wallpaperPending = 0;
        this._desktopReady = false;
        this._readyHost = null;
        this._wallpapers = [];
        this._thumbnailFiles = new Map();
        this._thumbnailSlides = new Map();
        this._cancellable = new Gio.Cancellable();
        this._background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
        this._currentWallpaper = this._wallpaper();
        this._recentWallpapers = this._readRecentWallpapers();
        this._background.connectObject('changed', (_settings, key) => {
            if (key === 'picture-uri' || key === 'picture-uri-dark') {
                // GNOME rereads a slideshow's file when the wallpaper changes to it.
                this._thumbnailSlides.clear();
                this._queueWallpaperChange();
            } else {
                this._queueAll();
            }
        }, this);
        this._selection = global.display.get_selection();
        this._selection.connectObject('owner-changed', (_selection, type) => {
            if (type === Meta.SelectionType.SELECTION_CLIPBOARD) {
                for (const state of this._menus.values())
                    this._refreshClipboard(state);
            }
        }, this);
        St.Settings.get().connectObject('notify::color-scheme', () => this._queueAll(), this);
        this._theme = St.ThemeContext.get_for_stage(global.stage);
        const themeChanged = () => {
            for (const state of this._menus.values())
                this._invalidateWarm(state);
            this._queueAll();
        };
        this._theme.connectObject('changed', themeChanged, 'notify::scale-factor', themeChanged, this);
        St.TextureCache.get_default().connectObject('icon-theme-changed', () => {
            for (const state of this._menus.values())
                this._invalidateWarm(state);
        }, this);
        this._settings.connectObject('changed::desktop-icons-enabled', () => this._queueAll(),
            'changed::desktop-drives-enabled', () => this._queueAll(),
            'changed::desktop-add-new-apps', () => this._queueAll(),
            'changed::desktop-widgets-enabled', () => this._queueAll(),
            'changed::taskbar-always-show', () => this._queueAll(),
            'changed::desktop-recent-wallpapers', () => {
                this._recentWallpapers = this._readRecentWallpapers();
                this._queueAll();
            }, this);
        this._unwatch = watchDesktop(() => this._queueAll());
        this._group = Main.layoutManager._backgroundGroup;
        this._group.connectObject('child-added', () => this._queueSync(),
            'child-removed', () => this._queueSync(), this);
        Main.layoutManager.connectObject('monitors-changed', () => {
            for (const state of this._menus.values()) {
                this._releaseShadows(state);
                this._invalidateWarm(state);
            }
            this._queueSync();
        }, 'startup-complete', () => this._awaitDesktop(), this);
        Main.sessionMode.connectObject('updated', () => {
            this._queueWarmupSync();
            this._queueAll();
        }, this);
        this._watchWarmup();
        this._syncMenus();
        this._loadWallpapers();
        this._awaitDesktop();
    }

    _queueSync() {
        if (!this._enabled || this._pending)
            return;
        this._pending = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._pending = 0;
            this._syncMenus();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncMenus() {
        const managers = Main.layoutManager._bgManagers;
        for (const manager of this._managers) {
            if (!managers.includes(manager)) {
                manager.disconnectObject(this);
                this._managers.delete(manager);
            }
        }
        for (const manager of managers) {
            if (!this._managers.has(manager)) {
                manager.connectObject('changed', () => this._queueSync(), this);
                this._managers.add(manager);
            }
        }
        for (const actor of this._group.get_children()) {
            const menu = actor._backgroundMenu;
            if (menu instanceof BackgroundMenu && !this._menus.has(menu))
                this._styleMenu(menu, actor);
        }
    }

    _styleMenu(menu, background) {
        menu.close({animate: false});
        const state = {menu, background, children: new Map(), own: [], later: 0, clipboard: false,
            hadClass: menu.actor.has_style_class_name('andromeda-desktop-rev2'),
            hadKeyFocus: menu.actor.has_style_class_name('andromeda-desktop-keyfocus'),
            reposition: menu._boxPointer._reposition,
            hadReposition: Object.hasOwn(menu._boxPointer, '_reposition'),
            updateFlip: menu._boxPointer._updateFlip,
            hadUpdateFlip: Object.hasOwn(menu._boxPointer, '_updateFlip'),
            anchor: null,
            shadow: menu.box.get_effect('andromeda-soft-shadow')};
        this._menus.set(menu, state);
        menu.actor.add_style_class_name('andromeda-desktop-rev2');
        trackDesktopMenuFocus(menu, this);
        const feature = this;
        // stock: ui/boxpointer.js BoxPointer
        menu._boxPointer._reposition = function (box, ...args) {
            const result = state.reposition.call(this, box, ...args);
            if (!feature._enabled || feature._menus.get(menu) !== state)
                return result;
            const [width, height] = box.get_size();
            const area = this._workArea;
            const gap = 8 * unit();
            const parent = this.get_parent();
            const [startValid, left, top] = parent.transform_stage_point(area.x + gap, area.y + gap);
            const [endValid, right, bottom] = parent.transform_stage_point(
                area.x + area.width - gap, area.y + area.height - gap);
            if (startValid && endValid) {
                const anchorY = state.anchor?.side === St.Side.BOTTOM
                    ? state.anchor.bottom - height : state.anchor?.y ?? box.y1;
                box.set_origin(Math.max(left, Math.min(box.x1, right - width)),
                    Math.max(top, Math.min(anchorY, bottom - height)));
            }
            return result;
        };
        // stock: ui/boxpointer.js BoxPointer
        menu._boxPointer._updateFlip = function (box, ...args) {
            if (!feature._enabled || feature._menus.get(menu) !== state)
                return state.updateFlip.call(this, box, ...args);
            if (state.anchor)
                return;
            return state.updateFlip.call(this, box, ...args);
        };
        if (state.shadow)
            removeSoftShadow(menu.box);
        menu._boxPointer.bin.set_child(null);
        state.surface = new MenuSurface(state);
        menu._boxPointer.bin.set_child(state.surface);
        this._installMotion(state);
        if (this._glass.update)
            this._registerGlass(state, this._glass.update);
        menu.box.connectObject('child-added', () => this._queueGroups(state),
            'child-removed', () => this._queueGroups(state),
            'notify::width', () => {
                const width = menu.box.width;
                if ([state.toggles, state.templates].some(owner =>
                    owner.rowsPaintedWidth && owner.rowsPaintedWidth !== width))
                    this._invalidateWarm(state);
            }, this);
        background.connectObject('resource-scale-changed', () => {
            this._releaseShadows(state);
            this._invalidateWarm(state);
        }, state);
        menu.connectObject('menu-closed', () => {
            state.anchor = null;
            state.surface.resetHeight();
            this._cancelSectionWarmup(state);
            // Neither Home settings nor New stays expanded across a close (clicking
            // off, Escape, choosing a row): the next opening starts collapsed.
            for (const section of [state.toggles, state.templates])
                this._resetSection(section);
            this._queueGroups(state);
        },
            'open-state-changed', (_menu, open) => {
                if (open) {
                    for (const section of [state.toggles, state.templates])
                        this._resetSection(section);
                    state.anchor = null;
                    // Refresh slideshow tiles before resetting the carousel to the current wallpaper.
                    this._wallpaperRow(state, true);
                    state.carousel?.jump(0);
                    this._refreshClipboard(state);
                    this._refreshTemplates(state);
                    this._queueGroups(state);
                }
            }, 'destroy', () => {
                state.anchor = null;
                this._releaseShadows(state);
                this._clearWarmWatches(state, true);
                state.background?.disconnectObject(state);
                this._cancelGroups(state);
                this._cancelSectionWarmup(state);
                this._cancelFirstPaint(state, true);
                for (const section of [state.toggles, state.templates]) {
                    this._cancelFirstPaint(section, true);
                    section.expandTimeline?.stop();
                    section.expandTimeline = null;
                }
                this._menus.delete(menu);
                // The children are already disposing; only forget their snapshots.
                state.children.clear();
                menu.disconnectObject(this);
            }, this);
        const wallpaper = menu._settingsActions['gnome-background-panel.desktop'];
        state.releaseIconScales = deferIconScales(menu.box);
        for (const [id, item] of Object.entries(menu._settingsActions)) {
            const saved = this._watchChild(state, item);
            saved.visible = item.visible;
            if (id !== 'gnome-background-panel.desktop') {
                saved.hidden = true;
                item.visible = false;
                continue;
            }
            const icon = item._ornamentIcon;
            saved.stock = {label: item.label.text, icon, gicon: icon.gicon,
                iconName: icon.icon_name, visible: icon.visible,
                hadClass: icon.has_style_class_name('andromeda-desktop-rev2-icon')};
            item.label.text = 'Change wallpaper';
            icon.gicon = this._icon('andromeda-palette-symbolic');
            icon.add_style_class_name('andromeda-desktop-rev2-icon');
            icon.show();
        }
        const add = (label, icon, action, position) => {
            const item = desktopMenuItem(label, null, () => desktopHost()?.run(action));
            item.insert_child_below(new St.Bin({style_class: 'andromeda-desktop-rev2-icon',
                child: new St.Icon({gicon: icon, icon_size: 20})}), item.label);
            menu.addMenuItem(item, position);
            state.own.push(item);
            return item;
        };
        const index = menu._getMenuItems().indexOf(wallpaper);
        state.newRow = new ExpandRow('New', (expanded, focus) => this._expand(state, state.templates, expanded, focus),
            this._icon('andromeda-note-add-symbolic'), this._icon('andromeda-expand-more-symbolic'));
        menu.addMenuItem(state.newRow, index);
        state.templates = new PopupMenu.PopupMenuSection();
        this._initSection(state.templates, state.newRow, true);
        this._addNewActions(state);
        menu.addMenuItem(state.templates, index + 1);
        state.own.push(state.newRow, state.templates);
        state.paste = add('Paste', this._icon('andromeda-paste-symbolic'), () => desktopHost()?.paste(), index + 2);
        state.widgets = add('Browse widgets', this._icon('andromeda-widgets-symbolic'), () => desktopHost()?.openWidgetPicker(), index + 3);
        // Retain the Rev 1 anchor too, but keep it hidden in the Googlebook menu.
        state.task = add('Task manager', new Gio.ThemedIcon({name: 'power-profile-performance-symbolic'}), () => {
            const appSystem = Shell.AppSystem.get_default();
            const app = TASK_MANAGERS.map(id => appSystem.lookup_app(id)).find(Boolean);
            if (app && Main.sessionMode.allowSettings) {
                Main.overview.hide();
                Main.panel.closeQuickSettings();
                app.activate();
            }
        }, menu._getMenuItems().findIndex(item => item instanceof PopupMenu.PopupSeparatorMenuItem) + 1);
        this._watchChild(state, state.task).hidden = true;
        state.task.visible = false;
        state.wallpaperRow = new PopupMenu.PopupMenuSection();
        state.wallpaperRow.actor.add_style_class_name('andromeda-desktop-wallpapers');
        state.wallpaperRow.actor.add_accessible_state(Atk.StateType.HORIZONTAL);
        // Foreign rows inserted at wallpaper + 1 naturally precede the thumbnails.
        const separatorIndex = menu._getMenuItems().findIndex(item => item instanceof PopupMenu.PopupSeparatorMenuItem);
        menu.addMenuItem(state.wallpaperRow, separatorIndex);
        state.own.push(state.wallpaperRow);
        state.home = new PopupMenu.PopupMenuSection();
        state.home.actor.add_style_class_name('andromeda-desktop-home');
        state.home.actor.add_accessible_state(Atk.StateType.HORIZONTAL);
        state.homeRow = new ExpandRow('Home settings', (expanded, focus) => this._expand(state, state.toggles, expanded, focus), this._icon('andromeda-settings-symbolic'),
            this._icon('andromeda-expand-more-symbolic'));
        state.home.addMenuItem(state.homeRow);
        state.toggles = new PopupMenu.PopupMenuSection();
        this._initSection(state.toggles, state.homeRow);
        state.home.addMenuItem(state.toggles);
        state.switches = new Map();
        for (const [key, label, icon] of [['desktop-icons-enabled', 'Desktop icons', 'andromeda-desktop-symbolic'],
            ['desktop-drives-enabled', 'Mounted drives', 'andromeda-drive-symbolic'],
            ['taskbar-always-show', 'Always show Taskbar', 'andromeda-bottom-panel-open-symbolic'],
            ['desktop-widgets-enabled', 'Show widgets', 'andromeda-widgets-symbolic']]) {
            const item = new HomeSwitch(label, this._settings.get_boolean(key), this._icon(icon));
            item.add_style_class_name('andromeda-desktop-rev2-row');
            item.add_style_class_name('andromeda-desktop-tray-row');
            // Long labels wrap to a second line instead of ellipsizing.
            item.label.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR,
                ellipsize: Pango.EllipsizeMode.NONE});
            item.label.x_expand = true;
            item.connectObject('toggled', (_item, value) => {
                if (this._settings.get_boolean(key) !== value)
                    this._settings.set_boolean(key, value);
            }, menu.actor);
            state.toggles.addMenuItem(item);
            state.switches.set(key, item);
        }
        state.more = desktopMenuItem('More home settings', this._icon('andromeda-open-symbolic'), () => {
            menu.close();
            this._settings.set_string('prefs-initial-page', 'home-screen');
            this._extension.openPreferences();
        });
        state.more.add_style_class_name('andromeda-desktop-tray-row');
        state.toggles.addMenuItem(state.more);
        menu.addMenuItem(state.home);
        state.own.push(state.home);
        this._queueGroups(state);
        this._refreshClipboard(state);
        this._refreshTemplates(state);
        this._awaitDesktop();
    }

    _awaitDesktop() {
        if (!this._enabled || !isUserSession(Main.sessionMode) || Main.layoutManager._startingUp)
            return;
        const host = desktopHost();
        if (!host)
            return;
        if (this._readyHost !== host) {
            this._readyHost = host;
            this._desktopReady = false;
            const lifetime = this._cancellable;
            Promise.resolve(host.ready).then(() => {
                if (!this._enabled || this._cancellable !== lifetime || this._readyHost !== host ||
                    !isUserSession(Main.sessionMode))
                    return;
                this._desktopReady = true;
                for (const state of this._menus.values())
                    this._queueShadowWarmup(state);
            });
        } else if (this._desktopReady) {
            for (const state of this._menus.values())
                this._queueShadowWarmup(state);
        }
    }

    _releaseShadows(state) {
        for (const cancel of state.shadowPreparations ?? [])
            cancel();
        state.shadowPreparations = [];
        state.shadowKey = null;
        state.shadowsPending = 0;
    }

    _watchWarmup() {
        this._warmPopups = new Set();
        this._warmWatchOwner = {};
        const watch = actor => {
            if (!actor || this._warmPopups.has(actor))
                return;
            this._warmPopups.add(actor);
            actor.connectObject('notify::visible', () => this._queueWarmupSync(),
                'destroy', () => {
                    this._warmPopups.delete(actor);
                    this._queueWarmupSync();
                }, this._warmWatchOwner);
        };
        global.stage.connectObject('notify::is-grabbed', () => {
            // pushModal grabs before incrementing modalCount. Keep the actor
            // watched after ungrab, until its closing animation hides it.
            watch(global.stage.get_grab_actor());
            this._queueWarmupSync();
        }, this);
        watch(global.stage.get_grab_actor());
        // Also cover a programmatic QS open before its menu manager grabs.
        watch(Main.panel.statusArea.quickSettings?.menu.actor);
        Main.overview.connectObject('showing', () => this._queueWarmupSync(),
            'hidden', () => this._queueWarmupSync(), this);
    }

    _warmupBlocked() {
        return !isUserSession(Main.sessionMode) || Main.sessionMode.isLocked ||
            global.stage.get_grab_actor() || Main.modalCount > 0 ||
            Main.overview.visible || Main.overview.visibleTarget ||
            Main.panel.statusArea.quickSettings?.menu.isOpen ||
            Main.panel.statusArea.quickSettings?.menu.actor.visible ||
            [...this._warmPopups ?? []].some(actor => actor.visible);
    }

    _suspendWarmup() {
        for (const state of this._menus.values()) {
            if (state.shadowsPending || !isUserSession(Main.sessionMode))
                this._releaseShadows(state);
        }
    }

    _queueWarmupSync() {
        if (this._warmSyncIdle)
            GLib.source_remove(this._warmSyncIdle);
        this._warmSyncIdle = 0;
        if (!this._enabled)
            return;
        if (!isUserSession(Main.sessionMode)) {
            this._suspendWarmup();
            return;
        }
        // Run before low-priority atlas jobs and after visibility/grab changes settle.
        this._warmSyncIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._warmSyncIdle = 0;
            for (const actor of this._warmPopups) {
                if (!actor.visible && actor !== global.stage.get_grab_actor() &&
                    actor !== Main.panel.statusArea.quickSettings?.menu.actor) {
                    actor.disconnectObject(this._warmWatchOwner);
                    this._warmPopups.delete(actor);
                }
            }
            if (this._warmupBlocked()) {
                this._suspendWarmup();
            } else {
                for (const state of this._menus.values())
                    this._queueShadowWarmup(state);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _queueShadowWarmup(state) {
        if (!this._enabled || !this._desktopReady || this._menus.get(state.menu) !== state ||
            state.menu.isOpen || state.menu.actor.visible || this._warmupBlocked())
            return;
        const scale = unit(), resourceScale = state.background.get_resource_scale();
        const key = `${scale}:${resourceScale}`;
        if (state.shadowKey === key)
            return;
        this._releaseShadows(state);
        state.shadowKey = key;
        state.shadowsPending = 2;
        // Warm only the atlases while closed. Cloning live rows allocates the
        // hidden menu's content and queues stage frames when the clones are removed.
        // These are the effective POPUP_SHADOW sigma and the two fixed radii,
        // in stage coordinates; resource scale controls only atlas resolution.
        state.shadowPreparations = [24, 28].map(radius => prepareShadowAtlas(
            Math.max(25 * scale, 0.5 / resourceScale), radius * scale, resourceScale, () => {
                if (!this._enabled || this._menus.get(state.menu) !== state || state.shadowKey !== key)
                    return;
                state.shadowsPending--;
            }));
    }

    _invalidateWarm(state, sections = [state.toggles, state.templates]) {
        if (!this._enabled || this._menus.get(state.menu) !== state)
            return;
        for (const section of sections) {
            section.rowsPaintedWidth = null;
            section.warmVersion = (section.warmVersion ?? 0) + 1;
        }
        this._queueGroups(state);
    }

    _clearWarmWatches(state, gone = false) {
        // Popup destruction disposes these sources; their destroy handlers
        // disconnect automatically. Do not call back into disposed actors.
        if (!gone) {
            for (const actor of state.warmWatches ?? [])
                actor.disconnectObject(state.warmWatches);
        }
        state.warmWatches?.clear();
    }

    _syncWarmWatches(state) {
        const watched = state.warmWatches ??= new Set();
        const current = new Set();
        const walk = actor => {
            current.add(actor);
            if (!watched.has(actor)) {
                watched.add(actor);
                const changed = () => {
                    if (!this._enabled || this._menus.get(state.menu) !== state)
                        return;
                    const section = [state.toggles, state.templates].find(candidate =>
                        !candidate.gone && candidate.box.contains(actor));
                    this._invalidateWarm(state, section ? [section] : []);
                };
                const foreignClasses = () => actor instanceof St.Widget
                    ? (actor.get_style_class_name() ?? '').split(/\s+/).filter(name => !CLASSES.includes(name)).sort().join(' ')
                    : '';
                let classes = foreignClasses();
                let paintable = actor.opacity > 0;
                actor.connectObject('child-added', changed, 'child-removed', changed,
                    'notify::content', changed, 'notify::state', changed,
                    'notify::text', changed, 'notify::gicon', changed, 'notify::icon-name', changed,
                    'notify::icon-size', changed, 'notify::style', changed,
                    'notify::opacity', () => {
                        const next = actor.opacity > 0;
                        if (paintable !== next)
                            changed();
                        paintable = next;
                    },
                    'notify::style-class', () => {
                        const next = foreignClasses();
                        if (classes !== next)
                            changed();
                        else
                            this._invalidateWarm(state, []);
                        classes = next;
                    },
                    'destroy', () => { watched.delete(actor); }, watched);
                // Collapsing a section changes its viewport, not its row content.
                if (![state.toggles.actor, state.templates.actor].includes(actor))
                    actor.connectObject('notify::visible', changed, watched);
            }
            for (const child of actor.get_children())
                walk(child);
        };
        walk(state.menu.box);
        for (const actor of watched) {
            if (!current.has(actor)) {
                actor.disconnectObject(watched);
                watched.delete(actor);
            }
        }
    }

    _initSection(section, row, scrollable = false) {
        section.row = row;
        section.box.add_accessible_state(Atk.StateType.HORIZONTAL);
        section.scroll = null;
        if (scrollable)
            section.scroll = new DesktopTrayScroll(section.box);
        // Keep tray padding outside the scroll view's keyboard-focus coordinates.
        const tray = scrollable ? new St.Bin({child: section.scroll}) : section.box;
        tray.add_style_class_name('andromeda-menu-tray');
        const content = scrollable ? tray : new St.Bin({child: tray,
            style_class: 'andromeda-desktop-home-tray-frame'});
        content.add_accessible_state(Atk.StateType.HORIZONTAL);
        section.actor = new SectionReveal(content);
        section.actor._delegate = section;
        section.actor.connect('destroy', () => {
            section.gone = true;
            this._cancelSectionPaint(section);
            this._cancelFirstPaint(section, true);
            section.expandTimeline?.stop();
            section.expandTimeline = null;
        });
        this._resetSection(section);
    }

    _addNewActions(state) {
        for (const [label, icon, action] of [['Folder', 'andromeda-folder-new-symbolic', host => host.newFolder()],
            ['Shortcut to file…', 'andromeda-file-shortcut-symbolic', host => host.addShortcut(false)],
            ['Shortcut to folder…', 'andromeda-folder-shortcut-symbolic', host => host.addShortcut(true)]])
            state.templates.addMenuItem(this._newTrayRow(state, label, icon, action));
    }

    _newTrayRow(state, label, icon, action) {
        const item = desktopMenuItem(label, this._icon(icon), () => {
            state.menu.close();
            const host = desktopHost();
            host?.run(() => action(host));
        });
        item.add_style_class_name('andromeda-desktop-tray-row');
        item.label.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR,
            ellipsize: Pango.EllipsizeMode.NONE});
        item.label.x_expand = true;
        item.connect('key-focus-in', () => ensureActorVisibleInScrollView(state.templates.scroll, item));
        return item;
    }

    _pinMenu(state) {
        if (!state.menu.isOpen || state.anchor)
            return;
        const pointer = state.menu._boxPointer;
        state.anchor = {y: pointer.allocation.y1, bottom: pointer.allocation.y2, side: pointer._arrowSide};
        pointer.set_pivot_point(state.menu._arrowAlignment ?? 0, state.anchor.side === St.Side.BOTTOM ? 1 : 0);
    }

    _resetSection(section) {
        if (section.gone)
            return;
        this._cancelFirstPaint(section);
        this._cancelSectionPaint(section);
        section.expandTimeline?.stop();
        section.expandTimeline = null;
        section.expanded = false;
        section.toggleHeight = section.toggleLevel = 0;
        section.toggleHeightVelocity = section.toggleLevelVelocity = 0;
        section.actor.height = 0;
        section.actor.opacity = 0;
        section.row.button.child.rotation_angle_z = 0;
        section.actor.hide();
    }

    _cancelFirstPaint(owner, gone = false) {
        cancelFirstPaint(owner, gone);
    }

    _holdFirstPaint(owner, actor, start, ready) {
        holdFirstPaint(owner, actor, start, ready);
    }

    _sectionWidth(width) {
        const scale = unit();
        const outer = Number.isFinite(width) && width > 0 ? width : MENU_WIDTH * scale;
        return Math.max(0, outer - TRAY_WIDTH_INSET * scale);
    }

    _sectionHeight(state, section, rows) {
        if (!rows.length)
            return 0;
        const width = this._sectionWidth(state.menu.box.allocation.get_width());
        const page = section.scroll ? rows.slice(0, SECTION_VISIBLE_ROWS) : rows;
        const scale = unit();
        const inset = TRAY_HEIGHT_INSET + (section.scroll ? 0 : HOME_CARD_BOTTOM_PADDING);
        return page.reduce((height, row) => height + Math.max(TRAY_ROW_HEIGHT * scale,
            row.get_preferred_height(width)[1]), inset * scale);
    }

    _cancelSectionWarmup(state) {
        if (state.sectionWarmup)
            GLib.source_remove(state.sectionWarmup);
        state.sectionWarmup = 0;
        for (const section of [state.toggles, state.templates])
            this._cancelSectionPaint(section);
    }

    _cancelSectionPaint(section) {
        if (section.warmPaintId)
            global.stage.disconnect(section.warmPaintId);
        if (section.warmPaintIdle)
            GLib.source_remove(section.warmPaintIdle);
        section.warmPaintId = section.warmPaintIdle = 0;
        const paint = section.warmPaint;
        section.warmPaint = null;
        if (paint && !paint.gone) {
            paint.destroy();
            // Warm clones temporarily allocate every source row at the origin.
            // Restore the real stack before the first moving frame.
            if (!section.gone)
                section.box.queue_relayout();
        }
    }

    _paintSection(state, section) {
        const width = state.menu.box.allocation.get_width() || MENU_WIDTH * unit();
        if (section.rowsPaintedWidth === width || section.warmPaint || section.gone || section.toggleHeight > 0)
            return;
        const rows = section._getMenuItems().filter(row => row.visible);
        if (!rows.length)
            return;
        const style = actor => {
            if (actor instanceof St.Widget)
                actor.ensure_style();
            for (const child of actor.get_children())
                style(child);
        };
        for (const row of rows) {
            style(row);
            row.get_preferred_width(-1);
        }
        const paint = section.warmPaint = new SectionWarmPaint(rows, this._sectionWidth(width), event => state.traceWork?.(event));
        const version = section.warmVersion;
        state.surface.add_child(paint);
        state.surface.queue_relayout();
        section.warmPaintId = global.stage.connect('after-paint', () => {
            const now = GLib.get_monotonic_time();
            paint.deadline ??= now + 150000;
            if (!paint.painted && now < paint.deadline) {
                paint.queue_redraw();
                global.stage.queue_redraw();
                return;
            }
            section.rowsPaintedWidth = paint.painted && section.warmVersion === version ? width : null;
            if (!paint.painted)
                state.traceWork?.('section-warm-cap');
            global.stage.disconnect(section.warmPaintId);
            section.warmPaintId = 0;
            // Destroying clones may unmap their sources: leave the paint stack.
            section.warmPaintIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                section.warmPaintIdle = 0;
                this._cancelSectionPaint(section);
                return GLib.SOURCE_REMOVE;
            });
        });
        global.stage.queue_redraw();
    }

    _queueSectionWarmup(state) {
        if (!this._enabled || this._menus.get(state.menu) !== state || !state.menu.isOpen ||
            state.opening || state.sectionWarmup ||
            [state.toggles, state.templates].some(section => section.expandTimeline))
            return;
        // Measure AND paint hidden rows. Their section's empty clip must never
        // be the viewport used to warm glyphs, icons and switch pipelines.
        state.sectionWarmup = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            state.sectionWarmup = 0;
            for (const section of [state.toggles, state.templates]) {
                if (!section.gone)
                    this._paintSection(state, section);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _expand(state, section, expanded = !section.expanded, focus = false) {
        if (!this._enabled || this._menus.get(state.menu) !== state || !state.menu.isOpen || section.gone)
            return;
        // Any section expansion must call _pinMenu before changing height.
        this._pinMenu(state);
        this._cancelSectionWarmup(state);
        this._cancelFirstPaint(section);
        const retarget = section.expanded === expanded;
        section.expanded = expanded;
        const actor = section.actor;
        // A wrapped label can make its row taller than 46 dp: measure the natural height
        // (outside allocation) at the menu's current width.
        const rows = section._getMenuItems().filter(item => item.visible);
        const fullHeight = Math.round(this._sectionHeight(state, section, rows));
        actor.setContentHeight(fullHeight);
        state.surface.reserveHeight();
        const startHeight = section.expandTimeline || retarget ? section.toggleHeight : section.expanded ? 0 : fullHeight;
        const startLevel = section.toggleLevel ?? 0;
        const startHeightVelocity = section.toggleHeightVelocity ?? 0, startLevelVelocity = section.toggleLevelVelocity ?? 0;
        section.expandTimeline?.stop();
        const targetHeight = section.expanded ? fullHeight : 0;
        const targetLevel = section.expanded ? 1 : 0;
        const apply = (height, level) => {
            section.toggleHeight = height;
            section.toggleLevel = level;
            // Stage coordinates, not CSS dp or the rounded-up resource scale.
            actor.height = Math.max(0, Math.round(height));
            // The section content starts fading in after the first 20% of the opening motion.
            actor.opacity = Math.round(255 * Math.max(0, Math.min(1, (level - 0.2) / 0.8)));
            section.row.button.child.rotation_angle_z = 180 * level;
        };
        const finish = () => {
            this._cancelFirstPaint(section);
            section.expandTimeline?.stop();
            section.expandTimeline = null;
            apply(targetHeight, targetLevel);
            section.toggleHeightVelocity = section.toggleLevelVelocity = 0;
            if (section.expanded)
                actor.height = -1;
            else
                actor.hide();
            this._queueGroups(state);
            this._queueSectionWarmup(state);
        };
        apply(startHeight, startLevel);
        actor.show();
        if (expanded && focus) {
            state.menu.actor.add_style_class_name('andromeda-desktop-keyfocus');
            section._getMenuItems().find(item => item.visible && item.sensitive)?.grab_key_focus();
        }
        const settings = St.Settings.get();
        if (!settings.enable_animations || settings.reducedMotion === St.ReducedMotion.REDUCE) {
            finish();
            return;
        }
        const timeline = section.expandTimeline = new Clutter.Timeline({actor, duration: adjustAnimationTime(motionTime(1000))});
        timeline.connect('new-frame', () => {
            const [height, sizeVelocity] = popupSpring(timeline.get_elapsed_time(), 1,
                startHeight, targetHeight, startHeightVelocity);
            const [level, contentVelocity] = popupSpring(timeline.get_elapsed_time(), 1,
                startLevel, targetLevel, startLevelVelocity);
            section.toggleHeightVelocity = sizeVelocity;
            section.toggleLevelVelocity = contentVelocity;
            apply(height, level);
            // Settle within 0.01 of both targets and below the time-adjusted
            // 0.625 velocity threshold. Retargeting carries velocity forward.
            if (Math.abs(section.toggleHeight - targetHeight) < 0.01 &&
                Math.abs(sizeVelocity) < animationElapsed(0.625) &&
                Math.abs(section.toggleLevel - targetLevel) < 0.01 &&
                Math.abs(contentVelocity) < animationElapsed(0.625))
                finish();
        });
        timeline.connect('completed', finish);
        if (startHeight > 0) {
            timeline.start();
        } else {
            this._paintSection(state, section);
            this._holdFirstPaint(section, actor, () => {
                if (this._enabled && this._menus.get(state.menu) === state && section.expandTimeline === timeline)
                    timeline.start();
            }, () => !section.warmPaint || section.warmPaint.painted);
        }
        this._queueGroups(state);
    }

    _installMotion(state) {
        state.motion = new MenuMotion(state.menu, {
            owner: state,
            enabled: () => this._enabled && this._menus.get(state.menu) === state,
            ready: () => iconsReady(state.menu.box) && !state.thumbnails?.some(({button, thumbnail}) => button.visible &&
                !thumbnail.failed && (!thumbnail._painted || thumbnail._refresh)),
            beforeOpen: () => this._cancelSectionWarmup(state),
            afterOpen: () => this._queueSectionWarmup(state),
            beforeClose: () => {
                this._cancelSectionWarmup(state);
                for (const section of [state.toggles, state.templates]) {
                    this._cancelFirstPaint(section);
                    section.expandTimeline?.stop();
                    section.expandTimeline = null;
                }
            },
        });
    }

    _registerGlass({menu, surface}, update) {
        update(menu._boxPointer, () => ({flatten: true, ink: surface,
            sources: [surface.main, surface.home].map((actor, i) => ({actor, shadow: surface._shadows[i]})),
            captureBounds: rect => surface.glassBounds(rect)}));
    }

    _restoreMotion(state) {
        this._cancelSectionWarmup(state);
        state.motion.destroy();
    }

    async _refreshClipboard(state) {
        const request = state.clipboardRequest = (state.clipboardRequest ?? 0) + 1;
        const files = await clipboardFiles();
        if (!this._enabled || this._menus.get(state.menu) !== state || state.clipboardRequest !== request)
            return;
        state.clipboard = files.length > 0;
        this._queueGroups(state);
    }

    async _refreshTemplates(state) {
        const request = state.templatesRequest = (state.templatesRequest ?? 0) + 1;
        const path = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_TEMPLATES);
        const entries = path && path !== GLib.get_home_dir()
            ? await readTemplates(Gio.File.new_for_path(path), this._cancellable) : [];
        if (!this._enabled || this._menus.get(state.menu) !== state || state.templatesRequest !== request)
            return;
        const section = state.templates, rows = section._getMenuItems().filter(item => item.templateFile);
        if (entries.length === rows.length && rows.every((item, i) =>
            item.templateFile.get_uri() === entries[i].file.get_uri() && item.label.text === entries[i].label &&
            item.templateIcon === entries[i].icon))
            return;
        const focus = global.stage.get_key_focus();
        const refocus = focus && rows.some(item => item.contains(focus));
        this._cancelSectionPaint(section);
        this._invalidateWarm(state, [section]);
        for (const item of rows)
            item.destroy();
        for (const {file, label, icon} of entries) {
            const item = this._newTrayRow(state, label, icon, host => host.newFromTemplate(file));
            item.templateFile = file;
            item.templateIcon = icon;
            section.addMenuItem(item);
        }
        if (refocus)
            state.newRow.grab_key_focus();
        if (section.expanded)
            this._expand(state, section, true);
        this._queueGroups(state);
        this._queueSectionWarmup(state);
    }

    _watchChild(state, child) {
        if (state.children.has(child))
            return state.children.get(child);
        const saved = {classes: child instanceof St.Widget
            ? CLASSES.filter(name => child.has_style_class_name(name)) : []};
        state.children.set(child, saved);
        child.connectObject('notify::visible', () => this._queueGroups(state), 'destroy', () => {
            state.children.delete(child);
            this._queueGroups(state);
        }, saved);
        return saved;
    }

    _queueAll() {
        for (const state of this._menus.values())
            this._queueGroups(state);
        this._awaitDesktop();
    }

    _queueGroups(state) {
        if (!this._enabled || state.later || this._menus.get(state.menu) !== state)
            return;
        state.later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            state.later = 0;
            this._regroup(state);
            this._queueShadowWarmup(state);
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelGroups(state) {
        if (state.later)
            global.compositor.get_laters().remove(state.later);
        state.later = 0;
    }

    _hasIcon(item) {
        const walk = actor => actor.visible && (actor instanceof St.Icon &&
            (actor.gicon || actor.icon_name) && !actor.has_style_class_name('popup-menu-arrow') ||
            actor.get_children().some(walk));
        return item.get_children().some(walk);
    }

    _regroup(state) {
        if (!state.menu.isOpen && state.menu.actor.visible)
            return;
        const icons = this._settings.get_boolean('desktop-icons-enabled');
        const host = desktopHost();
        const templates = state.templates._getMenuItems();
        for (const item of templates) {
            item.visible = icons;
            item.setSensitive(!!host?._ready);
        }
        state.newRow.visible = templates.some(item => item.visible);
        state.newRow.setSensitive(!!host?._ready);
        if (!state.newRow.visible)
            this._resetSection(state.templates);
        state.paste.visible = icons && state.clipboard;
        state.paste.setSensitive(!!host?._ready);
        state.widgets.visible = this._settings.get_boolean('desktop-widgets-enabled');
        state.widgets.setSensitive(!!host?._ready);
        for (const [key, item] of state.switches)
            item.setToggleState(this._settings.get_boolean(key));
        const rows = state.menu.box.get_children();
        for (const [child, saved] of state.children) {
            if (!rows.includes(child)) {
                this._restoreChild(child, saved);
                state.children.delete(child);
            }
        }
        const submenus = new Set(rows.filter(child => child instanceof PopupMenu.PopupSubMenuMenuItem)
            .map(item => item.menu.actor));
        const desired = new Map();
        const shape = (row, first, last) => {
            const names = desired.get(row) ?? CLASSES.filter(name =>
                !name.endsWith('-first') && !name.endsWith('-last') && row.has_style_class_name(name));
            if (first)
                names.push('andromeda-desktop-rev2-first');
            if (last)
                names.push('andromeda-desktop-rev2-last');
            desired.set(row, names);
        };
        let group = [];
        const endGroup = () => {
            group.forEach((row, i) => shape(row, i === 0, i === group.length - 1));
            group = [];
        };
        for (const child of rows) {
            const saved = this._watchChild(state, child);
            if (!(child instanceof St.Widget)) {
                endGroup();
                continue;
            }
            const names = [];
            desired.set(child, names);
            if (saved.hidden)
                child.visible = false;
            if (child instanceof PopupMenu.PopupSeparatorMenuItem) {
                names.push('andromeda-desktop-rev2-separator');
            } else if (submenus.has(child)) {
                continue;
            } else if (child instanceof PopupMenu.PopupBaseMenuItem) {
                names.push('andromeda-desktop-rev2-row', 'andromeda-desktop-rev2-main');
                if (!this._hasIcon(child))
                    names.push('andromeda-desktop-rev2-no-icon');
                if (child.visible)
                    group.push(child);
            } else if (child === state.templates.actor) {
                continue;
            } else if (child === state.wallpaperRow.actor) {
                // The thumbnail row supplies the bottom corners of the main surface.
                if (group.length)
                    shape(group[0], true, false);
                group = [];
            } else if (child.visible) {
                endGroup();
            }
        }
        endGroup();
        shape(state.homeRow, true, !state.toggles.actor.visible);
        for (const [row, names] of desired) {
            // One final assignment preserves foreign classes and never exposes an
            // intermediate row/corner shape to St's synchronous style machinery.
            const current = (row.get_style_class_name() ?? '').split(/\s+/).filter(Boolean);
            if (CLASSES.every(name => current.includes(name) === names.includes(name)))
                continue;
            row.set_style_class_name([...current.filter(name => !CLASSES.includes(name)), ...names].join(' '));
        }
        this._wallpaperRow(state);
        this._syncWarmWatches(state);
    }

    async _loadWallpapers() {
        const cancellable = this._cancellable;
        try {
            const directory = Gio.File.new_for_path('/usr/share/gnome-background-properties');
            const files = (await enumerate(directory, 'standard::name', cancellable))
                .filter(info => info.get_name().endsWith('.xml')).sort((a, b) => a.get_name().localeCompare(b.get_name()));
            const listed = [];
            for (const info of files) {
                const [, bytes] = await io(directory.get_child(info.get_name()), 'load_contents_async', 'load_contents_finish',
                    cancellable);
                const text = new TextDecoder().decode(bytes);
                for (const match of text.matchAll(/<wallpaper\b[^>]*>([\s\S]*?)<\/wallpaper>/g)) {
                    const light = match[1].match(/<filename(?:\s[^>]*)?>([\s\S]*?)<\/filename>/)?.[1];
                    const dark = match[1].match(/<filename-dark(?:\s[^>]*)?>([\s\S]*?)<\/filename-dark>/)?.[1];
                    if (!light)
                        continue;
                    const lightUri = uri(xmlText(light));
                    const darkUri = dark === undefined ? lightUri : uri(xmlText(dark));
                    if (lightUri && darkUri)
                        listed.push({light: lightUri, dark: darkUri});
                }
            }
            // A list can name files that aren't installed, and a path can sit on a stalled mount:
            // ask without blocking Shell, and drop only the entries that aren't regular files.
            const present = await Promise.all(listed.map(async ({light, dark}) =>
                await isRegularFile(Gio.File.new_for_uri(light), cancellable) &&
                (dark === light || await isRegularFile(Gio.File.new_for_uri(dark), cancellable))));
            const wallpapers = listed.filter((_entry, index) => present[index]);
            if (this._enabled && !cancellable.is_cancelled()) {
                this._wallpapers = wallpapers;
                this._queueAll();
            }
        } catch (error) {
            if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.warn(`andromeda desktop wallpapers: ${error.message}`);
        }
    }

    _thumbnailSlidePath(slideshow) {
        // During a fade the current image is the incoming one (spec 81).
        const [, , fixed, from, to] = slideshow.get_current_slide(CAROUSEL.large, CAROUSEL.large * 3 / 4);
        return fixed ? from : to;
    }

    async _thumbnailFile(value, slides) {
        const cancellable = this._cancellable;
        let file = Gio.File.new_for_uri(value);
        if (file.get_basename()?.endsWith('.xml')) {
            if (!this._thumbnailSlides.has(value))
                this._thumbnailSlides.set(value, this._slideshowCache.load(value, file, cancellable));
            const slideshow = await this._thumbnailSlides.get(value);
            if (!slideshow || cancellable.is_cancelled())
                return null;
            const path = this._thumbnailSlidePath(slideshow);
            slides.push({slideshow, path});
            if (!path)
                return null;
            file = Gio.File.new_for_path(path);
        }
        const key = file.get_uri();
        if (!this._thumbnailFiles.has(key)) {
            this._thumbnailFiles.set(key, (async () => {
                try {
                    const info = await io(file, 'query_info_async', 'query_info_finish',
                        'thumbnail::path,thumbnail::is-valid', Gio.FileQueryInfoFlags.NONE,
                        GLib.PRIORITY_DEFAULT, cancellable);
                    const thumbnail = info.get_attribute_boolean('thumbnail::is-valid')
                        ? info.get_attribute_byte_string('thumbnail::path') : null;
                    // A 128 px "normal" thumbnail is narrower than the 144 dp large item.
                    if (thumbnail && GLib.path_get_basename(GLib.path_get_dirname(thumbnail)) !== 'normal')
                        return Gio.File.new_for_path(thumbnail);
                } catch (error) {
                    if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        throw error;
                    // Backends without thumbnail metadata still load in TextureCache's worker.
                }
                return file;
            })());
        }
        return this._thumbnailFiles.get(key);
    }

    _wallpaper() {
        return {light: this._background.get_string('picture-uri'),
            dark: this._background.get_string('picture-uri-dark')};
    }

    _readRecentWallpapers() {
        return readRecentWallpapers(this._settings.get_strv('desktop-recent-wallpapers'),
            value => Gio.File.new_for_uri(value).query_exists(null),
            St.Settings.get().color_scheme === St.SystemColorScheme.PREFER_DARK);
    }

    _queueWallpaperChange() {
        if (!this._enabled || this._wallpaperPending)
            return;
        // Settings updates both variants together; remember the previous pair once.
        this._wallpaperPending = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._wallpaperPending = 0;
            this._rememberWallpaper();
            return GLib.SOURCE_REMOVE;
        });
    }

    _rememberWallpaper() {
        const current = this._wallpaper();
        // Prune once for paired settings signals, keeping current and recently requested slideshows.
        this._slideshowCache.prune(current.light, current.dark);
        if (current.light === this._currentWallpaper.light && current.dark === this._currentWallpaper.dark)
            return;
        this._recentWallpapers = pushRecentWallpaper(this._recentWallpapers, this._currentWallpaper,
            St.Settings.get().color_scheme === St.SystemColorScheme.PREFER_DARK);
        this._currentWallpaper = current;
        this._settings.set_strv('desktop-recent-wallpapers', this._recentWallpapers.map(entry => JSON.stringify(entry)));
        this._queueAll();
    }

    _wallpaperRow(state, opening = false) {
        const current = this._wallpaper();
        // Follow the desktop background (stock background.js), not the Shell's style variant:
        // a "default" color scheme shows picture-uri under a dark Shell.
        const dark = St.Settings.get().color_scheme === St.SystemColorScheme.PREFER_DARK;
        const variant = entry => wallpaperVariant(entry, dark);
        // The stock list can arrive while the menu is open. Rebuilding then would destroy the item
        // that holds keyboard focus, so an opening keeps the list it started with; the close applies the new one.
        if (opening || !state.menu.isOpen)
            state.wallpapers = this._wallpapers;
        const entries = wallpaperEntries(current, this._recentWallpapers, state.wallpapers, dark);
        const scale = unit();
        const resourceScale = state.background.peek_stage_views()[0]?.get_scale() ?? state.background.get_resource_scale();
        const key = JSON.stringify([dark, scale, resourceScale, entries, this._recentWallpapers]);
        if (state.wallpaperKey === key && (!opening ||
            !state.wallpaperSlides.some(({slideshow, path}) => this._thumbnailSlidePath(slideshow) !== path)))
            return;
        state.wallpaperKey = key;
        const slides = state.wallpaperSlides = [];
        const generation = state.wallpaperGeneration = (state.wallpaperGeneration ?? 0) + 1;
        state.wallpaperRow.box.destroy_all_children();
        state.thumbnails = [];
        const row = new WallpaperCarousel(scale);
        state.carousel = row;
        const cancellable = new Gio.Cancellable();
        row.connect('destroy', () => {
            cancellable.cancel();
            if (state.carousel === row)
                state.carousel = null;
        });
        entries.forEach((entry, i) => {
            const button = new St.Button({style_class: 'andromeda-desktop-wallpaper', can_focus: true,
                accessible_name: i === 0 ? 'Current wallpaper' : `Wallpaper ${i + 1}`});
            const stack = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
            stack.add_accessible_state(Atk.StateType.HORIZONTAL);
            const thumbnail = new WallpaperThumbnail(null, scale, CAROUSEL.large * scale,
                event => state.traceWork?.(`thumbnail-${i}:${event}`));
            state.thumbnails.push({button, thumbnail});
            stack.add_child(thumbnail);
            let alive = true;
            stack.connect('destroy', () => { alive = false; });
            const load = () => {
                if (!variant(entry)) {
                    thumbnail.failed = true;
                    return;
                }
                this._thumbnailFile(variant(entry), slides).then(file => {
                    if (!alive || cancellable.is_cancelled() || !this._enabled || this._menus.get(state.menu) !== state ||
                        state.wallpaperGeneration !== generation)
                        return;
                    if (!file) {
                        thumbnail.failed = true;
                        return;
                    }
                    // St 51 stretches a decode bounded in both dimensions to exactly that box, so
                    // bound the width only: the aspect is kept and the thumbnail cover-crops it.
                    // One logical size keeps TextureCache's file/size/scale key stable across items.
                    // Its GTask owns decoding; destroying a pending texture is safe.
                    const texture = St.TextureCache.get_default().load_file_async(file,
                        CAROUSEL.large, -1, 1, resourceScale);
                    thumbnail.setTexture(texture);
                    state.traceWork?.(`thumbnail-${i}:texture-request`);
                }).catch(error => {
                    if (alive)
                        thumbnail.failed = true;
                    if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.warn(`andromeda wallpaper thumbnail: ${error.message}`);
                });
            };
            let check = null;
            if (i === 0) {
                check = new St.Bin({style_class: 'andromeda-desktop-wallpaper-check',
                    x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START,
                    child: new St.Icon({icon_name: 'object-select-symbolic', icon_size: 16})});
                stack.add_child(check);
            }
            const ring = new St.Widget({style_class: 'andromeda-desktop-wallpaper-ring',
                x_expand: true, y_expand: true});
            ring.add_accessible_state(Atk.StateType.HORIZONTAL);
            stack.add_child(ring);
            button.child = stack;
            button.connectObject('clicked', () => {
                this._background.delay();
                this._background.set_string('picture-uri', entry.light);
                this._background.set_string('picture-uri-dark', entry.dark || entry.light);
                this._background.apply();
                state.menu.close();
            }, state.menu.actor);
            row.addItem(button, check, load);
        });
        state.wallpaperRow.box.add_child(row);
    }

    _restoreChild(child, saved) {
        child.disconnectObject(saved);
        if (child instanceof St.Widget) {
            for (const name of CLASSES) {
                child.remove_style_class_name(name);
                if (saved.classes.includes(name))
                    child.add_style_class_name(name);
            }
        }
        if (saved.visible !== undefined)
            child.visible = saved.visible;
        if (saved.stock) {
            const stock = saved.stock;
            child.label.text = stock.label;
            if (stock.gicon)
                stock.icon.gicon = stock.gicon;
            else
                stock.icon.icon_name = stock.iconName;
            stock.icon.visible = stock.visible;
            if (stock.icon instanceof St.Widget && !stock.hadClass)
                stock.icon.remove_style_class_name('andromeda-desktop-rev2-icon');
        }
    }

    disable() {
        this._enabled = false;
        this._desktopReady = false;
        this._readyHost = null;
        const cleanup = action => {
            try {
                action();
            } catch (error) {
                console.warn(`andromeda desktop menu cleanup: ${error.message}`);
            }
        };
        cleanup(() => unregisterGlassProvider(this._glass));
        cleanup(() => this._unwatch?.());
        cleanup(() => this._cancellable?.cancel());
        this._thumbnailFiles.clear();
        this._thumbnailSlides.clear();
        this._slideshowCache.clear();
        if (this._warmSyncIdle)
            cleanup(() => GLib.source_remove(this._warmSyncIdle));
        this._warmSyncIdle = 0;
        for (const actor of this._warmPopups ?? [])
            cleanup(() => actor.disconnectObject(this._warmWatchOwner));
        this._warmPopups?.clear();
        for (const object of [this._group, Main.layoutManager, Main.sessionMode, this._background,
            this._settings, this._theme, this._selection, St.Settings.get(), St.TextureCache.get_default(),
            global.stage, Main.overview])
            cleanup(() => object?.disconnectObject(this));
        for (const manager of this._managers ?? [])
            cleanup(() => manager.disconnectObject(this));
        this._managers?.clear();
        if (this._pending)
            cleanup(() => GLib.source_remove(this._pending));
        this._pending = 0;
        if (this._wallpaperPending)
            cleanup(() => GLib.source_remove(this._wallpaperPending));
        this._wallpaperPending = 0;
        for (const state of this._menus?.values() ?? []) {
            const {menu} = state;
            state.anchor = null;
            cleanup(() => state.releaseIconScales?.());
            cleanup(() => this._releaseShadows(state));
            cleanup(() => this._clearWarmWatches(state));
            cleanup(() => state.background?.disconnectObject(state));
            cleanup(() => this._cancelGroups(state));
            cleanup(() => this._cancelSectionWarmup(state));
            for (const section of [state.toggles, state.templates]) {
                cleanup(() => this._cancelFirstPaint(section));
                cleanup(() => { section.expandTimeline?.stop(); section.expandTimeline = null; });
            }
            if (state.motion)
                cleanup(() => this._restoreMotion(state));
            cleanup(() => menu.close({animate: false}));
            cleanup(() => {
                if (state.hadReposition)
                    menu._boxPointer._reposition = state.reposition;
                else
                    delete menu._boxPointer._reposition;
            });
            cleanup(() => {
                if (state.hadUpdateFlip)
                    menu._boxPointer._updateFlip = state.updateFlip;
                else
                    delete menu._boxPointer._updateFlip;
            });
            cleanup(() => menu.actor.disconnectObject(this));
            cleanup(() => {
                menu.actor[state.hadKeyFocus ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-desktop-keyfocus');
            });
            cleanup(() => menu.box.disconnectObject(this));
            cleanup(() => menu.disconnectObject(this));
            for (const section of [state.toggles, state.templates]) {
                cleanup(() => section.actor.remove_all_transitions());
                cleanup(() => section.row.button.child.remove_all_transitions());
            }
            for (const [child, saved] of state.children)
                cleanup(() => this._restoreChild(child, saved));
            state.children.clear();
            for (const item of state.own)
                cleanup(() => item.destroy());
            if (state.surface._contentClip) {
                cleanup(() => menu.box.remove_effect(state.surface._contentClip));
                cleanup(() => menu.box.remove_effect(state.surface._contentBounds));
            }
            cleanup(() => state.surface.remove_child(menu.box));
            cleanup(() => menu._boxPointer.bin.set_child(menu.box));
            cleanup(() => {
                if (menu.box.get_parent() !== state.surface)
                    state.surface.destroy();
            });
            if (state.shadow)
                cleanup(() => menu.box.add_effect_with_name('andromeda-soft-shadow', state.shadow));
            if (!state.hadClass)
                cleanup(() => menu.actor.remove_style_class_name('andromeda-desktop-rev2'));
        }
        this._menus?.clear();
        this._group = null;
    }
}

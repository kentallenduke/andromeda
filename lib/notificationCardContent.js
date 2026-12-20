import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from './st.js';

import {holdStable, stable} from './a11y.js';
import {animationElapsed} from './motion.js';
import {createQuickShareFileTile, quickShareTileIcon} from './quickShareFileTile.js';
import {cubicBezierEase, drawSquiggle} from './squiggle.js';

const cardScale = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;
const WAVE_SPEED = 0.5; // Wavelengths per second.
const AMPLITUDE_DURATION = 500;

const NotificationCardPairLayout = GObject.registerClass(
class NotificationCardPairLayout extends Clutter.LayoutManager {
    constructor(keepEnd = false) {
        super();
        this._keepEnd = keepEnd;
    }

    _widths(container) {
        const [first = 0, second = 0] = container.get_children().map(child =>
            child.visible ? Math.ceil(child.get_preferred_width(-1)[1]) : 0);
        const [hasGap, gap] = container.get_theme_node().lookup_length('spacing', false);
        return [first, second, hasGap && first && second ? Math.round(gap) : 0];
    }

    vfunc_get_preferred_width(container) {
        const [first, second, gap] = this._widths(container);
        return [this._keepEnd ? second : first, first + gap + second];
    }

    vfunc_get_preferred_height(container) {
        const height = Math.max(0, ...container.get_children().map(child =>
            child.visible ? Math.ceil(child.get_preferred_height(-1)[1]) : 0));
        return [height, height];
    }

    vfunc_allocate(container, box) {
        let [first, second, gap] = this._widths(container);
        const available = Math.max(0, box.get_width() - (this._keepEnd ? second : first) - gap);
        if (this._keepEnd)
            first = Math.min(first, available);
        else
            second = Math.min(second, available);
        if (!first || !second)
            gap = 0;

        const rtl = container.get_text_direction() === Clutter.TextDirection.RTL;
        const children = container.get_children();
        let offset = 0;
        for (const [index, width] of [first, second].entries()) {
            const x = rtl ? box.x2 - offset - width : box.x1 + offset;
            if (children[index]?.visible) {
                children[index].allocate_align_fill(new Clutter.ActorBox({x1: x, y1: box.y1,
                    x2: x + width, y2: box.y2}), 0, 0.5, true, false);
            }
            offset += width + gap;
        }
    }
});

const NotificationCardCopyLayout = GObject.registerClass(
class NotificationCardCopyLayout extends Clutter.LayoutManager {
    constructor(expandingBody) {
        super();
        this._expandingBody = expandingBody;
    }

    _textHeight(label, width) {
        const text = label.clutter_text;
        const scale = text.get_resource_scale();
        const layout = text.get_layout().copy();
        // Measure the first two natural lines independently of the last allocation.
        layout.set_ellipsize(Pango.EllipsizeMode.NONE);
        layout.set_height(-1);
        layout.set_width(width < 0 ? -1 : Math.round(width * scale * Pango.SCALE));
        const lines = layout.get_iter();
        const [top, first] = lines.get_line_yrange();
        const last = lines.next_line() ? lines.get_line_yrange()[1] : first;
        return Math.ceil((last - top) / (scale * Pango.SCALE));
    }

    _bodyHeight(body, parts, width) {
        if (parts || this._expandingBody)
            return (parts ?? body).get_preferred_height(width)[1];
        return this._textHeight(body.child, width);
    }

    vfunc_get_preferred_width(container, forHeight) {
        const [title, body, parts] = container.get_children();
        const [titleMin, titleNat] = title.get_preferred_width(forHeight);
        const [bodyMin, bodyNat] = (parts ?? body).get_preferred_width(forHeight);
        return [Math.max(titleMin, bodyMin), Math.max(titleNat, bodyNat)];
    }

    vfunc_get_preferred_height(container, width) {
        const [title, body, parts] = container.get_children();
        const height = this._textHeight(title.child, width) + Math.round(2 * cardScale()) +
            this._bodyHeight(body, parts, width);
        return [height, height];
    }

    vfunc_allocate(container, box) {
        const [title, body, parts] = container.get_children();
        const width = box.get_width();
        const titleBottom = box.y1 + Math.min(this._textHeight(title.child, width), box.get_height());
        title.allocate(new Clutter.ActorBox({x1: box.x1, y1: box.y1, x2: box.x2, y2: titleBottom}));
        // 2px between title and body, as on the QuickShareCards board.
        const y = Math.min(box.y2, titleBottom + Math.round(2 * cardScale()));
        const bodyHeight = this._bodyHeight(body, parts, width);
        (parts ?? body).allocate(new Clutter.ActorBox({x1: box.x1, y1: y, x2: box.x2,
            y2: Math.min(box.y2, y + bodyHeight)}));
    }
});

export const NotificationIconLayout = GObject.registerClass(
class NotificationIconLayout extends Clutter.BinLayout {
    vfunc_allocate(container, box) {
        const children = container.get_children();
        const badge = children.find(child => child.has_style_class_name('andromeda-notification-error-badge'));
        for (const icon of children) {
            if (icon !== badge && icon.visible)
                icon.allocate_align_fill(box, 0.5, 0.5, false, false);
        }
        if (!badge?.visible)
            return;
        const width = Math.ceil(badge.get_preferred_width(-1)[1]);
        const height = Math.ceil(badge.get_preferred_height(-1)[1]);
        const offset = Math.round(4 * cardScale());
        const rtl = container.get_text_direction() === Clutter.TextDirection.RTL;
        const x = rtl ? box.x1 - offset : box.x2 + offset - width;
        const y = box.y2 + offset - height;
        badge.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + width, y2: y + height}));
    }
});

export function notificationIconCircle(child = null) {
    // BinLayout centers a child that doesn't expand, whatever its alignment.
    return stable(new St.Bin({style_class: 'andromeda-notification-icon', child, x_expand: true, y_expand: true,
        x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.START}));
}

export const NotificationCardProgress = GObject.registerClass(
class NotificationCardProgress extends St.DrawingArea {
    _init(accessibleName = null) {
        super._init({accessible_role: Atk.Role.PROGRESS_BAR, accessible_name: accessibleName, style_class: 'andromeda-notification-progress', x_expand: true,
            y_align: Clutter.ActorAlign.START});
        this._progress = 0;
        this._phase = 0;
        this._amplitude = this._target = 0;
        this._amplitudeTransition = null;
        this._timeline = null;
        this._accessible = St.GenericAccessible.new_for_actor(this);
        this.set_accessible(this._accessible);
        stable(this);
        this._accessible.connectObject('get-current-value', () => this._progress,
            'get-minimum-value', () => 0, 'get-maximum-value', () => 1, this);
        this.connect('repaint', () => this._repaint());
        const settings = St.Settings.get();
        const syncAnimation = () => this._syncAnimation();
        this.connect('notify::mapped', syncAnimation);
        settings.connectObject('notify::enable-animations', syncAnimation,
            'notify::reduced-motion', syncAnimation, this);
        this.connect('destroy', () => {
            settings.disconnectObject(this);
            this._stop();
        });
    }

    setProgress(progress) {
        if (progress === this._progress)
            return;
        this._progress = progress;
        this._accessible.notify('accessible-value');
        this.queue_repaint();
        const target = Number(progress >= 0.1 && progress <= 0.9);
        if (this._target === target)
            return;
        this._target = target;
        this._amplitudeTransition = this._amplitude === target ? null : {from: this._amplitude, elapsed: 0};
        this._syncAnimation();
    }

    _syncAnimation() {
        const settings = St.Settings.get();
        if (!this.mapped || !settings.enable_animations || settings.reducedMotion === St.ReducedMotion.REDUCE) {
            this._stop();
            this._amplitudeTransition = null;
            if (this._amplitude !== this._target) {
                this._amplitude = this._target;
                this.queue_repaint();
            }
        } else if (!this._amplitudeTransition && this._amplitude === 0) {
            this._stop();
        } else if (!this._timeline) {
            this._timeline = new Clutter.Timeline({actor: this, duration: 1000, repeat_count: -1});
            this._timeline.connectObject('new-frame', timeline => {
                this._advanceAnimation(timeline.get_delta());
            }, this);
            this._timeline.start();
        }
    }

    _advanceAnimation(delta) {
        const amplitude = this._amplitude;
        const phase = this._phase;
        const transition = this._amplitudeTransition;
        if (transition) {
            transition.elapsed = Math.min(AMPLITUDE_DURATION, transition.elapsed + delta);
            const t = transition.elapsed / AMPLITUDE_DURATION;
            const eased = this._target
                ? cubicBezierEase(0.2, 0, 0, 1, t)
                : cubicBezierEase(0.3, 0, 0.8, 0.15, t);
            this._amplitude = transition.from + (this._target - transition.from) * eased;
            if (t === 1)
                this._amplitudeTransition = null;
        }
        if (this._amplitude !== 0) {
            // Decreasing phase moves the wave towards the end.
            const step = (WAVE_SPEED * animationElapsed(delta) / 1000) % 1;
            this._phase = (this._phase + 1 - step) % 1;
        }
        if (this._amplitude !== amplitude || this._phase !== phase)
            this.queue_repaint();
        if (!this._amplitudeTransition && this._amplitude === 0)
            this._stop();
    }

    _stop() {
        if (!this._timeline)
            return;
        this._timeline.disconnectObject(this);
        this._timeline.stop();
        this._timeline.set_actor(null);
        this._timeline = null;
    }

    _repaint() {
        const cr = this.get_context();
        try {
            const [width, height] = this.get_surface_size();
            const {red, green, blue} = this.get_theme_node().get_foreground_color();
            drawSquiggle(cr, {width, height, scale: cardScale(), progress: this._progress,
                amplitude: this._amplitude, phase: this._phase, accent: {red: red / 255, green: green / 255, blue: blue / 255}});
        } finally {
            cr.$dispose();
        }
    }
});

export class NotificationCardContent {
    constructor(meta, title, body, icons, {expandingBody = false, progressName = null} = {}) {
        this._body = body;
        this.bodyVisible = body.visible;
        this._icons = icons;
        this._progressName = progressName;
        this.box = stable(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            style_class: 'andromeda-notification-card-content'}));
        this.headlines = stable(new St.BoxLayout({style_class: 'andromeda-notification-headlines'}));
        // The file tile sits beside the source line, title and body (board QuickShareCards).
        const column = stable(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            style_class: 'andromeda-notification-card-column', x_expand: true, y_align: Clutter.ActorAlign.START}));
        column.add_child(meta);
        const copy = this.copy = stable(new St.Widget({layout_manager: new NotificationCardCopyLayout(expandingBody),
            x_expand: true, y_align: Clutter.ActorAlign.START}));
        copy.add_child(stable(new St.Bin({child: title, clip_to_allocation: true, x_expand: true})));
        copy.add_child(body);
        column.add_child(copy);
        this.headlines.add_child(column);
        this.box.add_child(this.headlines);
    }

    sync(content) {
        const {chip, progress, progressText, tile, badge, bodyParts} = content;
        this._syncBody(bodyParts);
        if (chip) {
            if (!this.chipRow) {
                const pill = stable(new St.BoxLayout({style_class: 'andromeda-notification-code-chip',
                    y_align: Clutter.ActorAlign.CENTER}));
                this.chipLabel = new St.Label({style_class: 'andromeda-notification-code-label', y_align: Clutter.ActorAlign.CENTER});
                this.chipValue = new St.Label({style_class: 'andromeda-notification-code-value', y_align: Clutter.ActorAlign.CENTER});
                for (const label of [this.chipLabel, this.chipValue])
                    label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
                pill.add_child(this.chipLabel);
                pill.add_child(this.chipValue);
                this.chipHint = stable(new St.Label({style_class: 'andromeda-notification-code-hint', clip_to_allocation: true}));
                this.chipHint.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                this.chipRow = stable(new St.Widget({style_class: 'andromeda-notification-code-row',
                    layout_manager: new NotificationCardPairLayout(), x_expand: true}));
                this.chipRow.add_child(pill);
                this.chipRow.add_child(this.chipHint);
                this.box.add_child(this.chipRow);
            }
            this.chipLabel.text = chip.label;
            this.chipValue.text = chip.value;
            this.chipHint.text = chip.hint ?? '';
            this.chipHint.visible = Boolean(chip.hint);
        } else if (this.chipRow) {
            this.chipRow.destroy();
            this.chipRow = this.chipLabel = this.chipValue = this.chipHint = null;
        }
        if (progress != null) {
            if (!this.progressBar) {
                this.progressGroup = stable(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL}));
                this.progressBar = new NotificationCardProgress(this._progressName);
                this.progressGroup.add_child(this.progressBar);
                this.box.add_child(this.progressGroup);
            }
            if (progressText && !this.progressLabel) {
                this.progressLabel = new St.Label({style_class: 'message-body andromeda-notification-progress-label'});
                this.progressLabel.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR,
                    ellipsize: Pango.EllipsizeMode.NONE});
                this.progressGroup.add_child(this.progressLabel);
            }
            if (this.progressLabel)
                this.progressLabel.text = progressText ?? '';
            this.progressBar.setProgress(progress);
        } else if (this.progressBar) {
            this.progressGroup.destroy();
            this.progressGroup = this.progressBar = this.progressLabel = null;
        }
        this._syncTile(tile);
        if (badge === 'error') {
            if (!this.badge) {
                this.badge = new St.Label({style_class: 'andromeda-notification-badge andromeda-notification-error-badge',
                    text: '!', accessible_name: 'Error'});
                this._icons.add_child(this.badge);
            }
        } else if (this.badge) {
            this.badge.destroy();
            this.badge = null;
        }
    }

    _syncBody(parts) {
        if (!parts) {
            if (this.bodyParts) {
                this.bodyParts.destroy();
                this.bodyParts = this.bodyText = this.bodySuffix = null;
                this._body.visible = this.bodyVisible;
                this.releaseBody();
                this.releaseBody = null;
            }
            return;
        }
        if (!this.bodyParts) {
            this.bodyParts = stable(new St.Widget({layout_manager: new NotificationCardPairLayout(true)}));
            this.bodyText = new St.Label({style_class: 'message-body', clip_to_allocation: true});
            this.bodyText.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
            this.bodySuffix = new St.Label({style_class: 'message-body'});
            this.bodySuffix.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            this.bodyParts.add_child(this.bodyText);
            this.bodyParts.add_child(this.bodySuffix);
            this.copy.add_child(this.bodyParts);
            this.releaseBody = holdStable(this._body);
            this._body.hide();
        }
        this.bodyText.text = parts.text.replace(/[\r\n]/g, ' ');
        this.bodySuffix.text = parts.suffix;
    }

    _syncTile(tile) {
        const scale = cardScale();
        const resourceScale = this.box.get_resource_scale();
        if (typeof tile?.gicon === 'string')
            tile = {...tile, gicon: quickShareTileIcon(tile.gicon)};
        const previous = this.tileInfo;
        if (tile && previous && previous.thumbnail === tile.thumbnail && previous.count === tile.count &&
            previous.gicon.equal(tile.gicon) && (!tile.thumbnail || previous.scale === scale && previous.resourceScale === resourceScale))
            return;
        this.tileActor?.destroy();
        this.tileInfo = this.tileActor = null;
        if (!tile)
            return;
        this.tileInfo = {...tile, scale, resourceScale};
        const actor = this.tileActor = createQuickShareFileTile(tile, scale, resourceScale);
        this.headlines.add_child(actor);
    }
}

export function styleNotificationCardAction(button, primary, accessibleName) {
    if (accessibleName)
        button.accessible_name = accessibleName;
    if (primary)
        button.add_style_class_name('andromeda-notification-primary');
    else
        button.remove_style_class_name('andromeda-notification-primary');
}

export function notificationDismissButton(accessibleName, visible = true) {
    return new St.Button({style_class: 'andromeda-notification-dismiss',
        accessible_name: accessibleName, reactive: true, can_focus: true, visible,
        x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START,
        child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 16})});
}

export function watchNotificationDismissButton(surface, button, touch = false, allowed = () => true) {
    let tapped = false;
    const sync = () => {
        const focus = global.stage.get_key_focus();
        const visible = allowed() && (tapped || surface.hover || !!focus && surface.contains(focus));
        if (button.visible !== visible) {
            button.visible = visible;
            // Re-pick after adding a reactive child underneath a still pointer.
            surface.queue_relayout();
        }
    };
    surface.connectObject('notify::hover', () => {
        tapped = false;
        sync();
    }, button);
    global.stage.connectObject('notify::key-focus', sync, button);
    if (touch) {
        surface.connectObject('captured-event', (_actor, event) => {
            if (event.type() === Clutter.EventType.TOUCH_END) {
                tapped = true;
                sync();
            }
            return Clutter.EVENT_PROPAGATE;
        }, 'notify::mapped', () => {
            if (!surface.mapped && tapped) {
                tapped = false;
                sync();
            }
        }, button);
    }
    sync();
    return sync;
}

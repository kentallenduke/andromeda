import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';

import {stable} from '../lib/a11y.js';
import {ITEM_TRAVEL, answerCardFade, answerCardWidth, answerCarouselGeometry, answerCarouselHeight, answerCarouselTravel,
    projectPosition, rubberBandPosition, scrollVelocity, touchReleaseTarget} from '../lib/carouselMotion.js';
import {settleChildStyles} from '../lib/childStyles.js';
import {setTimelineBezier} from '../lib/easing.js';
import {motionTime, STANDARD, STANDARD_DECELERATE} from '../lib/motion.js';
import {animationsEnabled} from '../lib/titlePan.js';
import {DRAG_THRESHOLD, TouchSwipe} from '../lib/touchSwipe.js';

function rect(x, width, height) {
    return new Clutter.ActorBox({x1: x, y1: 0, x2: x + width, y2: height});
}

const AnswerSliver = GObject.registerClass(
class AnswerSliver extends St.Widget {
    // The background is rounded and the contents are clipped to the box. Contents only pass the
    // corners while they fade, so no shader clip, whose texture would be remade on every frame.
    _init(card, glyph, name, wire, select) {
        super._init({style_class: 'andromeda-drawer-result andromeda-drawer-answer-mask', clip_to_allocation: true});
        stable(this);
        const mark = stable(new St.Bin({
            style_class: 'andromeda-drawer-result-icon andromeda-drawer-symbolic-icon',
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
            accessible_role: Atk.Role.REDUNDANT_OBJECT, child: glyph,
        }));
        this._markSlot = stable(new St.Bin({child: mark, accessible_role: Atk.Role.REDUNDANT_OBJECT}));
        this.edge = stable(new St.Button({style_class: 'andromeda-drawer-answer-edge',
            accessible_name: name, reactive: true, can_focus: true, track_hover: true}));
        wire(this.edge, select, false);
        this.add_child(this._markSlot);
        this.add_child(this.edge);
        this.setCard(card);
    }

    setCard(card) {
        this.card = stable(card);
        this.add_child(card);
        this.set_child_below_sibling(card, this._markSlot);
    }

    setSelected(selected, focusCard = false) {
        // The outgoing card stays visible under the edge button until setFade() has faded it out.
        if (selected)
            this.card.show();
        for (const button of this.card._drawerButtons)
            button.can_focus = selected;
        if (focusCard)
            this.card.grab_key_focus();
        this.edge.can_focus = !selected;
        this.edge.visible = !selected;
    }

    setFade(selected, position, index) {
        const [content, mark] = answerCardFade(position, index);
        this.card.opacity = content;
        this.card.visible = selected || content > 0;
        this._markSlot.opacity = mark;
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const maskWidth = box.get_width();
        const {contentX, contentWidth} = this._contentGeometry;
        const [, height] = this.card.get_preferred_height(contentWidth);
        this.card.allocate(rect(contentX, contentWidth, Math.round(height)));
        const mask = rect(0, maskWidth, box.get_height());
        this._markSlot.allocate(mask);
        if (this.edge.visible)
            this.edge.allocate(mask);
    }
});

export const DrawerAnswerCarousel = GObject.registerClass(
class DrawerAnswerCarousel extends St.Widget {
    _init(definition, wikipedia, wikiMark, wire, onSelect, onChange) {
        super._init({style_class: 'andromeda-drawer-answer-carousel', x_expand: true, reactive: true,
            request_mode: Clutter.RequestMode.HEIGHT_FOR_WIDTH, clip_to_allocation: true,
            accessible_name: 'Definition and Wikipedia'});
        stable(this);
        this._selected = this._position = 0;
        this._width = 0;
        this._timeline = this._heightTimeline = null;
        this._heightFrom = null;
        this._heightProgress = 1;
        this._loading = true;
        this._scroll = null;
        this._drag = this._touchSwipe = null;
        this._scrollTimeout = 0;
        this._wheelDelta = this._wheelTime = 0;
        this._used = false;
        this._stopped = false;
        this._onSelect = onSelect;
        this._onChange = (render, focus) => onChange(this, render, focus);
        this._items = [
            new AnswerSliver(definition, new St.Icon({icon_name: 'accessories-dictionary-symbolic', icon_size: 24,
                accessible_role: Atk.Role.REDUNDANT_OBJECT}), 'Show definition', wire, () => this.select(0)),
            new AnswerSliver(wikipedia, wikiMark, 'Show Wikipedia article', wire, () => this.select(1)),
        ];
        for (const item of this._items)
            this.add_child(item);
        // Clicks, Space and Enter from the search field all copy through here.
        for (const button of definition._drawerButtons) {
            const activate = button._drawerActivate;
            button._drawerActivate = () => {
                this._used = true;
                activate();
            };
        }
        this._items[0].setSelected(true);
        this._items[1].setSelected(false);
        this._syncPosition();
        St.Settings.get().connectObject('notify::enable-animations', () => this._syncAnimations(),
            'notify::reduced-motion', () => this._syncAnimations(), this);
        this.connect('destroy', () => this.stop());
    }

    get selectedIndex() {
        return this._selected;
    }

    get choseWikipedia() {
        return this._selected === 1 && this._used;
    }

    get rtl() {
        return this.get_text_direction() === Clutter.TextDirection.RTL;
    }

    get scrolling() {
        return this._scroll !== null;
    }

    get _drawerButtons() {
        return [...this._items[this._selected].card._drawerButtons, this._items[1 - this._selected].edge];
    }

    _drawerActivate() {
        if (!this._stopped)
            this._items[this._selected].card._drawerActivate();
    }

    moveFocus(key, focus) {
        const forward = this.rtl ? Clutter.KEY_Left : Clutter.KEY_Right;
        const back = this.rtl ? Clutter.KEY_Right : Clutter.KEY_Left;
        const ownButtons = this._items[this._selected].card._drawerButtons;
        if (this._selected === 0 && key === forward &&
            (focus === ownButtons.at(-1) || focus === this._items[1].edge)) {
            this.select(1);
            return true;
        }
        if (this._selected === 1 && key === back) {
            this.select(0);
            return true;
        }
        return false;
    }

    select(index) {
        if (this._stopped || this._drag)
            return;
        this._used = true;
        if (index === this._selected)
            return;
        this._cancelScroll();
        this._slideTo(index, motionTime(300), STANDARD);
    }

    showWikipediaAutomatically() {
        const focus = global.stage.key_focus;
        if (this._used || this._stopped || this._selected === 1 || focus && this.contains(focus))
            return;
        this._slideTo(1, motionTime(300), STANDARD);
    }

    setWikipediaCard(card, loading) {
        const item = this._items[1];
        if (item.card === card)
            return;
        const previous = item.card;
        const focus = global.stage.key_focus;
        const transfer = focus && previous.contains(focus);
        const from = this._width ? this._heights(this._width)[1] : null;
        this._loading = loading;
        settleChildStyles(card);
        item.setCard(card);
        item.setSelected(this._selected === 1);
        this._syncPosition();
        if (transfer)
            card.grab_key_focus();
        previous.destroy();
        this._stopTimeline('_heightTimeline');
        this._heightFrom = from;
        this._heightProgress = from === null ? 1 : 0;
        if (!this._loading && this._selected === 1 && from !== null && animationsEnabled() && this.mapped) {
            this._animate('_heightTimeline', motionTime(200), STANDARD, progress => {
                this._heightProgress = progress;
                this._resize();
            }, () => this._finishHeight());
        } else {
            this._finishHeight();
        }
    }

    _heights(width) {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const contentWidth = width < 0 ? -1 : answerCardWidth(width, scale);
        const heights = this._items.map(({card}) => card.get_preferred_height(contentWidth)[1]);
        if (this._loading)
            heights[1] = heights[0];
        else if (this._heightFrom !== null)
            heights[1] = this._heightFrom + (heights[1] - this._heightFrom) * this._heightProgress;
        return heights;
    }

    vfunc_get_preferred_width() {
        return [0, 0];
    }

    vfunc_get_preferred_height(width) {
        // ScrollView sizes its scroll range from the row's minimum height.
        const height = answerCarouselHeight(this._heights(width), this._position);
        return [height, height];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const width = this._width = box.get_width();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const {cards, contentWidth} = answerCarouselGeometry(width, scale, this._position, this.rtl);
        this._items.forEach((item, i) => {
            const state = cards[i];
            item._contentGeometry = {contentX: state.contentX, contentWidth};
            item.allocate(rect(state.x, state.maskWidth, box.get_height()));
        });
    }

    _resize() {
        this.queue_relayout();
        if (!this._stopped)
            this._onChange(false);
    }

    _syncPosition() {
        this._items.forEach((item, i) => item.setFade(i === this._selected, this._position, i));
        this._resize();
    }

    _slideTo(index, duration, curve) {
        this._stopTimeline('_timeline');
        const from = this._position;
        const animate = from !== index && this.mapped && animationsEnabled();
        if (this._selected !== index) {
            const focus = global.stage.key_focus;
            const transfer = focus && this.contains(focus);
            this._selected = index;
            const selected = this._items[index];
            selected.setSelected(true, transfer);
            this._items[1 - index].setSelected(false);
            this._onSelect(index);
            this._onChange(true, transfer ? selected.card : null);
        }
        if (animate) {
            this._syncPosition();
            this._animate('_timeline', duration, curve, progress => {
                this._position = from + (index - from) * progress;
                this._syncPosition();
            }, () => this._finishSlide());
        } else {
            this._finishSlide();
        }
    }

    _animate(name, duration, curve, frame, finish) {
        const timeline = this[name] = new Clutter.Timeline({actor: this, duration: adjustAnimationTime(duration),
            progress_mode: Clutter.AnimationMode.CUBIC_BEZIER});
        setTimelineBezier(timeline, ...curve);
        timeline.connectObject('new-frame', () => frame(timeline.get_progress()), 'completed', finish, this);
        timeline.start();
    }

    _stopTimeline(name) {
        const timeline = this[name];
        if (!timeline)
            return;
        this[name] = null;
        timeline.disconnectObject(this);
        timeline.stop();
        timeline.set_actor(null);
    }

    _finishSlide() {
        this._stopTimeline('_timeline');
        this._position = this._selected;
        this._syncPosition();
    }

    _finishHeight() {
        this._stopTimeline('_heightTimeline');
        this._heightFrom = null;
        this._resize();
    }

    _syncAnimations() {
        if (animationsEnabled())
            return;
        if (this._timeline)
            this._finishSlide();
        if (this._heightTimeline)
            this._finishHeight();
    }

    enableTouch(scrollPan, canTouch) {
        if (this._stopped || this._touchSwipe)
            return;
        this._touchSwipe = new TouchSwipe(this, {
            prepare: event => canTouch() ? {axis: 'x', direction: 1, pullDown: true,
                startX: event.get_coords()[0], competitors: [scrollPan]} : null,
            canBegin: canTouch,
            // The first update can be far past the threshold: only the threshold itself is lost.
            begin: ({startX}, event) => this.beginDrag(Math.clamp(event.get_coords()[0] - startX, -DRAG_THRESHOLD, DRAG_THRESHOLD)),
            canContinue: canTouch,
            update: (_context, distance) => this.updateDrag(distance),
            end: (_context, velocity, cancelled) => this.endDrag(velocity, cancelled),
        });
        this._touchSwipe.enable();
    }

    _rawPosition() {
        const end = Math.clamp(this._position, 0, 1);
        return end + (this._position - end) / 0.3;
    }

    beginDrag(offset) {
        if (this._stopped)
            return false;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const travel = answerCarouselTravel(this._width, scale);
        if (!travel)
            return false;
        this._used = true;
        this._cancelScroll();
        this._stopTimeline('_timeline');
        // Start from the current position, even when catching a moving card.
        this._drag = {offset, start: this._rawPosition(), unitsPerPixel: (this.rtl ? 1 : -1) / travel};
        return true;
    }

    updateDrag(distance) {
        if (!this._drag)
            return;
        const {offset, start, unitsPerPixel} = this._drag;
        this._position = rubberBandPosition(start + (distance - offset) * unitsPerPixel, 2);
        this._syncPosition();
    }

    endDrag(velocity, cancelled) {
        if (!this._drag)
            return;
        const {unitsPerPixel} = this._drag;
        this._drag = null;
        const target = cancelled ? this._selected
            : touchReleaseTarget(this._position, velocity * unitsPerPixel, this._selected);
        this._settleSlide(target);
    }

    handleScroll(event) {
        if (this._stopped)
            return Clutter.EVENT_PROPAGATE;
        if (this._drag)
            return Clutter.EVENT_STOP;
        // Mutter also sends a discrete copy: keep the sideways ones from the results view.
        const scrollDirection = event.get_scroll_direction();
        if (scrollDirection !== Clutter.ScrollDirection.SMOOTH) {
            const sideways = this._scroll ||
                event.get_scroll_source() === Clutter.ScrollSource.WHEEL &&
                    event.get_state() & Clutter.ModifierType.SHIFT_MASK ||
                [Clutter.ScrollDirection.LEFT, Clutter.ScrollDirection.RIGHT].includes(scrollDirection);
            return sideways ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        }
        const [dx, dy] = event.get_scroll_delta();
        const time = event.get_time();
        const flags = event.get_scroll_finish_flags();
        const direction = this.rtl ? -1 : 1;
        if (event.get_scroll_source() === Clutter.ScrollSource.WHEEL) {
            const delta = Math.abs(dx) > Math.abs(dy) ? dx
                : event.get_state() & Clutter.ModifierType.SHIFT_MASK ? dy : 0;
            if (!delta)
                return Clutter.EVENT_PROPAGATE;
            if (time - this._wheelTime > 200)
                this._wheelDelta = 0;
            this._wheelTime = time;
            this._wheelDelta += delta;
            if (Math.abs(this._wheelDelta) >= 1) {
                this.select(Math.clamp(this._selected + Math.sign(this._wheelDelta) * direction, 0, 1));
                this._wheelDelta = 0;
            }
            return Clutter.EVENT_STOP;
        }
        if (!this._scroll) {
            if (flags || (!dx && !dy))
                return Clutter.EVENT_PROPAGATE;
            // The drawer's own handler takes a vertical gesture and keeps it until it ends.
            if (Math.abs(dx) <= Math.abs(dy))
                return Clutter.EVENT_PROPAGATE;
            this._used = true;
            this._scroll = {start: Math.round(Math.clamp(this._position, 0, 1)), raw: this._rawPosition(),
                samples: [{time, position: this._position}]};
            this._stopTimeline('_timeline');
        }
        const scroll = this._scroll;
        const finished = flags & Clutter.ScrollFinishFlags.HORIZONTAL;
        scroll.raw += direction * dx * 10 / ITEM_TRAVEL;
        this._position = rubberBandPosition(scroll.raw, 2);
        scroll.samples.push({time, position: this._position});
        while (scroll.samples.length > 1 && time - scroll.samples[0].time > 50)
            scroll.samples.shift();
        this._syncPosition();
        if (this._scrollTimeout)
            GLib.source_remove(this._scrollTimeout);
        this._scrollTimeout = 0;
        if (finished || (!dx && !dy && !flags)) {
            this._endScroll();
        } else {
            // Without a finish event, return to the selected card. A manual lookup starts on release.
            this._scrollTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
                this._scrollTimeout = 0;
                this._endScroll(this._selected);
                return GLib.SOURCE_REMOVE;
            });
        }
        return Clutter.EVENT_STOP;
    }

    _endScroll(target = null) {
        const {samples, start} = this._scroll;
        this._cancelScroll();
        const position = samples.at(-1).position;
        target ??= projectPosition(position, scrollVelocity(samples), start, 2);
        this._settleSlide(target);
    }

    _settleSlide(target) {
        const duration = Math.min(300, motionTime(150 + 150 * Math.abs(target - this._position)));
        this._slideTo(target, duration, STANDARD_DECELERATE);
    }

    _cancelScroll() {
        if (this._scrollTimeout)
            GLib.source_remove(this._scrollTimeout);
        this._scrollTimeout = 0;
        this._scroll = null;
    }

    stop() {
        if (this._stopped)
            return;
        this._stopped = true;
        this._drag = null;
        this._touchSwipe?.disable();
        this._touchSwipe = null;
        this._cancelScroll();
        this._stopTimeline('_timeline');
        this._stopTimeline('_heightTimeline');
        St.Settings.get().disconnectObject(this);
        for (const {card} of this._items)
            card._cancelCopyTimeout?.();
    }
});

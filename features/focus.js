import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from '../lib/st.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {isUserSession, normalizeSessionMode} from '../lib/sessionMode.js';
import {FocusModel, FocusDnd, clampDuration, clampBreak, focusAction, focusStrings, focusVisible,
    remainingText, durationText, transitionStrings, timerSchedule, ENDING_TIME, TRANSITION_TIME} from '../lib/focusModel.js';
import {FocusPanel, FocusProgress, FocusToggle} from './focus/panel.js';
import {stable} from '../lib/a11y.js';
import {addCompactButton} from '../lib/compactCircle.js';
import {addSoftShadow} from '../lib/softShadow.js';
import {motionTime} from '../lib/motion.js';
import {placeInStatusArea} from '../lib/panelOrder.js';
import {configureShadeReveal} from '../lib/shadeReveal.js';
import {themeSound} from '../lib/soundTheme.js';
import {focusAvailability} from '../lib/focusAvailability.js';
import {cancelQuickSettingsOpen, openQuickSettings} from '../lib/quickSettingsOpen.js';

const ENDING_TITLES = ['Great job! 🎉', 'You did it! 🌟', "You're on a roll! 🎉",
    'Way to go! ⚡', 'Keep it up! 🎈', 'Done and done! ☑️'];

const FocusChipLayout = GObject.registerClass(
class FocusChipLayout extends Clutter.LayoutManager {
    vfunc_get_preferred_width(container) {
        const [, , width, height] = container.get_last_child().get_preferred_size();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const size = Math.round(Math.max(width, height) + 8 * scale);
        return [size, size];
    }

    vfunc_get_preferred_height(container) {
        return this.vfunc_get_preferred_width(container);
    }

    vfunc_allocate(container) {
        const [ring, icon] = container.get_children();
        const button = container.get_parent();
        const node = button.get_theme_node();
        const {x1, y1} = container.allocation;
        // The button's highlight sits inside its transparent borders.
        const left = Math.round(node.get_border_width(St.Side.LEFT) - x1);
        const top = Math.round(node.get_border_width(St.Side.TOP) - y1);
        const right = Math.round(button.allocation.get_width() - node.get_border_width(St.Side.RIGHT) - x1);
        const bottom = Math.round(button.allocation.get_height() - node.get_border_width(St.Side.BOTTOM) - y1);
        if (ring.visible)
            ring.allocate(new Clutter.ActorBox({x1: left, y1: top, x2: right, y2: bottom}));

        const [, , naturalWidth, naturalHeight] = icon.get_preferred_size();
        const width = Math.round(naturalWidth), height = Math.round(naturalHeight);
        const x = Math.round((left + right - width) / 2);
        const y = Math.round((top + bottom - height) / 2);
        icon.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + width, y2: y + height}));
    }
});

export class FocusFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._enabled = true;
        this._popupClosing = false;
        this._sources = new Map();
        this._views = new Set();
        this.now = () => GLib.get_real_time();
        this._notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._soundSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.sound'});
        this._soundSettings.connectObject('changed::event-sounds', () => {
            if (!this._soundSettings.get_boolean('event-sounds'))
                this._silenceChime();
        }, this);
        this._dnd = new FocusDnd(this._settings, this._notifications);
        this.model = new FocusModel(this.now);
        this.draftDuration = clampDuration(this._settings.get_int('focus-duration'));
        this.draftDnd = this._settings.get_boolean('focus-dnd');
        this.transition = false;
        const icon = name => new Gio.FileIcon({file: Gio.File.new_for_path(`${this._extension.path}/icons/${name}-symbolic.svg`)});
        this.icon = icon('andromeda-focus');
        this.bellOffIcon = icon('bell-off');
        this.pomodoroIcon = icon('andromeda-pomodoro');
        this.pinIcon = icon('andromeda-pin');
        this._panel = new PanelMenu.Button(0.5, 'Focus');
        this._panel.add_style_class_name('andromeda-focus-chip');
        addCompactButton(this._panel, Main.panel, St.ThemeContext.get_for_stage(global.stage));
        const content = stable(new St.Widget({layout_manager: new FocusChipLayout(),
            style_class: 'andromeda-focus-chip-content',
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
        this._ring = new FocusProgress();
        content.add_child(this._ring);
        this._icon = new St.Icon({gicon: this.icon,
            style_class: 'system-status-icon andromeda-focus-chip-icon'});
        content.add_child(this._icon);
        this._panel.add_child(content);
        const name = `${this._extension.uuid}-focus`;
        Main.panel.addToStatusArea(name, this._panel);
        this._positionChip();
        Main.panel._rightBox.connectObject('child-added', () => this._queueSession(), this);
        this._popupItem = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        stable(this._popupItem);
        this._popupItem.add_style_class_name('andromeda-focus-popup-item');
        this._popupBox = stable(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true}));
        this._popupItem.add_child(this._popupBox);
        this._panel.menu.addMenuItem(this._popupItem);
        this._page = null;
        this._bubble = null;
        this._panel.menu.box.add_style_class_name('andromeda-focus-popup');
        addSoftShadow(this._panel.menu.box);
        // The reveal keeps isOpen true until its reverse animation finishes.
        this._shadeReveal = configureShadeReveal(this._panel.menu, {beforeReveal: opening => {
            if (opening)
                this._ensurePopupPanels();
            else
                this._popupClosing = true;
        }});
        this._panel.menu.actor.connectObject('notify::visible', actor => {
            if (!actor.visible && this._popupClosing) {
                this._once('popup-view', 0, () => {
                    this._popupClosing = false;
                    this._changed();
                }, true);
            }
        }, this);
        this._panel.menu.connectObject('open-state-changed', (_menu, open) => {
            if (open) {
                if (this._popupClosing) {
                    this._cancel('popup-view');
                    this._popupClosing = false;
                    this._syncPopupVisibility();
                }
                // Stock keyboard navigation runs after this signal, before the reveal hook.
                this._ensurePopupPanels();
                const panel = this.model.state === 'inactive' ? this._page : this._bubble;
                panel.sync();
            } else {
                this._popupClosing ||= this._panel.menu.actor.visible;
            }
            this.viewVisibilityChanged();
            if (!open && this.transition) {
                this._cancelTransition();
                this._once('transition-view', 0, () => this._changed(), true);
            }
            if (!open && this.model.state === 'ending' && isUserSession(Main.sessionMode) &&
                !this._hidingForLock && this._enabled)
                this.finish();
        }, this);
        this._settings.connectObject('changed::focus-pinned', () => this._changed(),
            'changed::focus-duration', () => this._readDraft(),
            'changed::focus-dnd', () => this._readDraft(),
            'changed::focus-pomodoro', () => this._changed(),
            'changed::focus-short-break', () => this._changed(),
            'changed::focus-long-break', () => this._changed(),
            'changed::focus-rounds', () => this._changed(), this);
        this._notifications.connectObject('changed::show-banners', () => this._dnd.changed(), this);
        this._interface.connectObject('changed::clock-format', () => this._changed(), this);
        Main.sessionMode.connectObject('updated', () => this._queueSession(), this);
        this._animationSettings = St.Settings.get();
        this._animationSettings.connectObject('notify::enable-animations', () => this._settlePulse(),
            'notify::reduced-motion', () => this._settlePulse(), this);
        // Monotonic GLib timeouts do not count suspend. Recheck the realtime
        // deadline on wake, as well as on lock/unlock and every scheduled tick.
        this._sleepSubscription = Gio.DBus.system.signal_subscribe('org.freedesktop.login1',
            'org.freedesktop.login1.Manager', 'PrepareForSleep', '/org/freedesktop/login1', null,
            Gio.DBusSignalFlags.NONE, (_bus, _sender, _path, _iface, _signal, args) => {
                if (!args.deep_unpack()[0])
                    this._tick();
            });
        this.model.resume(this._settings.get_int64('focus-end-time'), this.draftDuration, {
            ...this._cycleOptions(), phase: this._settings.get_string('focus-phase'),
            round: this._settings.get_int('focus-round'), phaseDuration: this._settings.get_int('focus-phase-duration')});
        // A user override made while the Shell was stopped also relinquishes DND.
        this._dnd.changed();
        if (this.model.state === 'inactive') {
            this._dnd.release();
            this._persist();
        } else if (this.model.state === 'ending') {
            this._beginEnding();
        } else if (this.model.pomodoro) {
            if (this.model.transitions)
                this._beginTransition();
            else if (this.model.phase !== 'focus')
                this._dnd.release();
        }
        this._syncSession();
        this._changed();
        focusAvailability.emit('changed', this._extension);
    }

    get enabled() { return this._enabled; }
    get pinned() { return this._settings.get_boolean('focus-pinned'); }
    get pomodoro() { return this._settings.get_boolean('focus-pomodoro'); }
    get shortBreak() { return this._settings.get_int('focus-short-break'); }
    get longBreak() { return this._settings.get_int('focus-long-break'); }
    get rounds() { return this._settings.get_int('focus-rounds'); }

    _cycleOptions() {
        return {pomodoro: this.pomodoro, shortBreak: this.shortBreak, longBreak: this.longBreak, rounds: this.rounds};
    }

    setPomodoro(enabled) {
        if (this.model.state === 'inactive')
            this._settings.set_boolean('focus-pomodoro', enabled);
    }

    editBreak(long, minutes) {
        if (this.model.state === 'inactive')
            this._settings.set_int(long ? 'focus-long-break' : 'focus-short-break', clampBreak(minutes));
    }

    _readDraft() {
        if (this.model.state !== 'inactive')
            return;
        this.draftDuration = clampDuration(this._settings.get_int('focus-duration'));
        this.draftDnd = this._settings.get_boolean('focus-dnd');
        this._changed();
    }

    editDuration(duration) {
        this.draftDuration = clampDuration(duration);
        this._changed();
    }

    editDnd(enabled) {
        this.draftDnd = enabled;
        this._changed();
    }

    setPinned(pinned) { this._settings.set_boolean('focus-pinned', pinned); }

    clockTime(time) {
        const date = GLib.DateTime.new_from_unix_local(Math.floor(time / 1000000));
        const format = this._interface.get_string('clock-format') === '12h' ? '%l:%M %p' : '%H:%M';
        return date.format(format).trim();
    }

    until(time) { return `Until ${this.clockTime(time)}`; }

    openSettings() {
        if (!this._enabled || !isUserSession(Main.sessionMode))
            return;
        if (this._panel.visible && this._panel.mapped) {
            this._panel.menu.open();
        } else if (this._tile) {
            const tile = this._tile;
            openQuickSettings(this, this._extension, () => {
                if (this._tile === tile)
                    tile.menu.open();
            });
        }
    }

    toggle(tile) {
        const action = focusAction(this._settings.get_boolean('focus-used'), this.model.state);
        if (action === 'settings')
            tile.menu.open();
        else if (action === 'start')
            this.start(true, true);
        else
            this.finish();
    }

    start(fromQS = false, saved = false, minutes = null) {
        if (!this._enabled || this.model.state !== 'inactive')
            return;
        if (saved) {
            this.draftDuration = clampDuration(this._settings.get_int('focus-duration'));
            this.draftDnd = this._settings.get_boolean('focus-dnd');
        }
        this.model.start(minutes === null ? this.draftDuration : clampDuration(minutes), this._cycleOptions());
        if (minutes === null) {
            this._settings.set_int('focus-duration', this.draftDuration);
            this._settings.set_boolean('focus-dnd', this.draftDnd);
        }
        this._settings.set_boolean('focus-used', true);
        this._persist();
        this._dnd.acquire(this.draftDnd);
        this._changed();
        if (fromQS)
            Main.panel.statusArea.quickSettings.menu.close();
    }

    extend() {
        this._tick();
        const ending = this.model.state === 'ending';
        if (!this.model.extend())
            return;
        this._cancelEnding();
        if (!this.model.pomodoro)
            this._settings.set_int('focus-duration', this.model.duration);
        this._persist();
        if (ending)
            this._dnd.acquire(this._settings.get_boolean('focus-dnd'));
        this._changed();
        this._announce(`10 minutes added. ${remainingText(this.model.remaining, true)} left.`);
    }

    finish() {
        if (!this._enabled)
            return;
        this._cancelEnding();
        this.model.finish();
        this._persist();
        this._dnd.release();
        this.draftDuration = this._settings.get_int('focus-duration');
        this.draftDnd = this._settings.get_boolean('focus-dnd');
        this._closePopup();
        this._changed();
    }

    _closePopup() {
        this._popupClosing ||= this._panel.menu.actor.visible;
        this._panel.menu.close();
    }

    skip() {
        this._tick();
        if (!this.model.skip())
            return;
        this._beginTransition();
        this._changed();
    }

    _persist() {
        this._settings.set_string('focus-phase', this.model.phase);
        this._settings.set_int('focus-round', this.model.round);
        this._settings.set_int('focus-phase-duration', this.model.state === 'inactive' ? 0 : this.model.duration);
        this._settings.set_int64('focus-end-time', this.model.endTime);
    }

    addView(view) { this._views.add(view); }
    removeView(view) {
        this._views.delete(view);
        if (this._enabled)
            this.viewVisibilityChanged();
    }

    viewVisibilityChanged() {
        if (this._enabled)
            this._schedule();
    }

    syncMappedView(view) {
        if (view.mapped && (!this._popupClosing || view !== this._page && view !== this._bubble))
            view.sync();
    }

    _ensurePopupPanels() {
        if (this._page)
            return;
        this._page = new FocusPanel(this, {title: true});
        this._bubble = new FocusPanel(this, {compact: true});
        this._syncPopupVisibility();
        this._popupBox.add_child(this._page);
        this._popupBox.add_child(this._bubble);
    }

    _syncPopupVisibility() {
        if (this._page && !this._popupClosing) {
            this._page.visible = this.model.state === 'inactive';
            this._bubble.visible = this.model.state !== 'inactive';
        }
    }

    _changed() {
        if (!this._enabled)
            return;
        const model = this.model;
        const strings = focusStrings(model.state, this._settings.get_boolean('focus-used'),
            this._settings.get_int('focus-duration'), model.remaining, model);
        this._panel.visible = focusVisible(normalizeSessionMode(Main.sessionMode), this.pinned, model.state);
        this._panel.accessible_name = model.state === 'ending' ? this.endingTitle : strings.chip;
        this._ring.visible = model.state !== 'inactive';
        this._ring.update(model.progress, model.pomodoro && model.phase !== 'focus');
        this._syncPopupVisibility();
        this._tile?.sync(strings, model.state !== 'inactive');
        for (const view of this._views)
            this.syncMappedView(view);
        this._schedule();
    }

    _tick() {
        if (!this._enabled)
            return;
        const previous = this.model.state;
        this.model.update();
        if (previous === 'active' && this.model.state === 'ending')
            this._beginEnding();
        else if (this.model.transitions)
            this._beginTransition();
        if (this.model.state === 'ending' && this.now() >= this.model.endTime + ENDING_TIME) {
            this._cancel('release');
            this._dnd.release();
        }
        this._changed();
    }

    _schedule() {
        this._cancel('tick');
        const {state, remaining} = this.model;
        if (state === 'active' && remaining <= 0) {
            this._once('tick', 1, () => this._tick());
            return;
        }
        const visible = [...this._views].some(view => view.countdownVisible());
        const plan = timerSchedule(state, remaining, visible);
        if (!plan)
            return;
        const callback = () => {
            this._sources.delete('tick');
            this._tick();
            return GLib.SOURCE_REMOVE;
        };
        const id = plan.seconds ? GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, plan.seconds, callback)
            : GLib.timeout_add(GLib.PRIORITY_DEFAULT, plan.milliseconds, callback);
        this._sources.set('tick', id);
    }

    _once(name, milliseconds, callback, idle = false) {
        this._cancel(name);
        const run = () => {
            this._sources.delete(name);
            if (this._enabled)
                callback();
            return GLib.SOURCE_REMOVE;
        };
        this._sources.set(name, idle ? GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, run)
            : GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(1, milliseconds), run));
    }

    _cancel(name) {
        if (this._sources.has(name))
            GLib.source_remove(this._sources.get(name));
        this._sources.delete(name);
    }

    _beginEnding() {
        this._cancel('tick');
        this.endingTitle = ENDING_TITLES[Math.floor(Math.random() * ENDING_TITLES.length)];
        this._announcedEnding = false;
        this._chime();
        this._once('release', (this.model.endTime + ENDING_TIME - this.now()) / 1000, () => this._dnd.release());
        this._queueEndingPopup();
    }

    _chime() {
        this._sound?.cancel();
        this._once('sound', 200, () => {
            if (!isUserSession(Main.sessionMode) ||
                !this._soundSettings.get_boolean('event-sounds'))
                return;
            this._sound = new Gio.Cancellable();
            global.display.get_sound_player().play_from_theme(themeSound('outcome-success', 'complete'),
                'Focus complete', this._sound);
        });
    }

    _silenceChime() {
        this._cancel('sound');
        this._sound?.cancel();
        this._sound = null;
    }

    _beginTransition() {
        this._cancelEnding();
        // Even several missed phases release the previous round's ownership.
        this._dnd.release();
        if (this.model.phase === 'focus')
            this._dnd.acquire(this._settings.get_boolean('focus-dnd'));
        this._persist();
        this.transition = true;
        this._chime();
        this._queueTransitionPopup();
    }

    _queueTransitionPopup() {
        if (!isUserSession(Main.sessionMode) || this._sources.has('transition-close'))
            return;
        this._once('transition-popup', 0, () => {
            if (!this.transition || !isUserSession(Main.sessionMode))
                return;
            Main.panel.statusArea.quickSettings.menu.close({animate: false});
            this._panel.menu.open();
            const {title, body} = transitionStrings(this.model);
            this._announce(`${title}. ${body}.`);
            this._pulse();
            this._once('transition-close', TRANSITION_TIME / 1000, () => this._closePopup());
        }, true);
    }

    _cancelTransition() {
        this.transition = false;
        for (const name of ['transition-popup', 'transition-close', 'transition-view'])
            this._cancel(name);
    }

    _queueEndingPopup() {
        if (!isUserSession(Main.sessionMode) || this._panel.menu.isOpen && this._announcedEnding)
            return;
        this._once('ending-popup', 0, () => {
            if (this.model.state !== 'ending' || !isUserSession(Main.sessionMode))
                return;
            Main.panel.statusArea.quickSettings.menu.close({animate: false});
            this._ensurePopupPanels();
            this._panel.menu.open();
            if (!this._announcedEnding) {
                this._announcedEnding = true;
                this._announce(`${this.endingTitle} You've just focused for ${durationText(this.model.duration, true)}. ` +
                    'Open Quick settings to focus again.');
                this._pulse();
            }
        }, true);
    }

    _announce(text) { this._panel.get_accessible().emit('announcement', text); }

    _pulse() {
        this._stopPulse();
        if (!this._motion())
            return;
        this._pulseTimeline = new Clutter.Timeline({actor: this._ring, duration: motionTime(1200), repeat_count: 2});
        this._pulseCycles = 0;
        this._pulseFrame = this._pulseTimeline.connect('new-frame', () => {
            this._ring.opacity = Math.round(255 - 100 * (1 - Math.cos(this._pulseTimeline.get_progress() * Math.PI * 2)) / 2);
        });
        this._pulseCompleted = this._pulseTimeline.connect('completed', () => {
            this._ring.opacity = 255;
            if (++this._pulseCycles === 3)
                this._stopPulse();
        });
        this._pulseTimeline.start();
    }

    _motion() {
        return this._animationSettings.enable_animations && this._animationSettings.reducedMotion !== St.ReducedMotion.REDUCE;
    }
    _settlePulse() { if (!this._motion()) this._stopPulse(); }
    _stopPulse() {
        if (this._pulseTimeline) {
            this._pulseTimeline.stop();
            this._pulseTimeline.disconnect(this._pulseFrame);
            this._pulseTimeline.disconnect(this._pulseCompleted);
        }
        this._pulseTimeline = null;
        this._ring.opacity = 255;
    }

    _cancelEnding() {
        this._cancelTransition();
        for (const name of ['sound', 'release', 'ending-popup'])
            this._cancel(name);
        this._sound?.cancel();
        this._sound = null;
        this._stopPulse();
    }

    _positionChip() {
        placeInStatusArea(this._panel, 'focus');
    }

    _queueSession() { this._once('session', 0, () => this._syncSession(), true); }

    _syncSession() {
        this._positionChip();
        const user = isUserSession(Main.sessionMode);
        if (!user) {
            this._hidingForLock = true;
            this._panel.menu.close({animate: false});
            this._hidingForLock = false;
            // The menu is parented to QS's overlay, not to the tile. Retiring
            // only the tile leaks the page across every lock/unlock cycle.
            this._tile?.menu.destroy();
            this._tile?.destroy();
            this._tile = null;
            this._stopPulse();
        } else if (!this._tile) {
            this._tile = new FocusToggle(this);
            const menu = this._tile.menu;
            const isEmpty = menu.isEmpty;
            let page = null;
            // Both QS open paths check isEmpty before measuring the opening height.
            menu.isEmpty = () => {
                if (!this._enabled || this._tile?.menu !== menu)
                    return isEmpty.call(menu);
                if (!page) {
                    const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
                    stable(item);
                    item.add_style_class_name('andromeda-focus-popup-item');
                    page = new FocusPanel(this, {fromQS: true});
                    item.add_child(page);
                    menu.addMenuItem(item);
                }
                page.sync();
                return isEmpty.call(menu);
            };
            menu.actor.connect('destroy', () => { menu.isEmpty = isEmpty; });
            Main.panel.statusArea.quickSettings.menu.addItem(this._tile);
        }
        this._tick();
        if (user && this.model.state === 'ending')
            this._queueEndingPopup();
        else if (user && this.transition)
            this._queueTransitionPopup();
    }

    disable() {
        this._enabled = false;
        cancelQuickSettingsOpen(this);
        focusAvailability.emit('changed', this._extension);
        for (const name of [...this._sources.keys()])
            this._cancel(name);
        this._cancelEnding();
        Gio.DBus.system.signal_unsubscribe(this._sleepSubscription);
        for (const object of [this._settings, this._notifications, this._interface, this._soundSettings,
            Main.sessionMode, Main.panel._rightBox, this._animationSettings])
            object.disconnectObject(this);
        this._panel.menu.disconnectObject(this);
        this._panel.menu.actor.disconnectObject(this);
        this._shadeReveal.destroy();
        this._popupClosing = false;
        this._tile?.menu.destroy();
        this._tile?.destroy();
        this._tile = null;
        this._panel.destroy();
        this._page = this._bubble = null;
        this._views.clear();
        // A Shell restart keeps the deadline and ownership. Actually turning the
        // extension off releases DND immediately and retires the saved session.
        if (this._extension.disablingExtension) {
            this.model.finish();
            this._persist();
            this._dnd.release();
        }
    }
}

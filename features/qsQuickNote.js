import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from '../lib/st.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {QuickToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';

import {isUserSession} from '../lib/sessionMode.js';
import {isLightShell, wantsLightClass, connectShellStyle, disconnectShellStyle} from '../lib/shellStyle.js';
import {followInk} from '../lib/widgets/note.js';
import {NotesWidget} from '../lib/widgets/noteViews.js';
import {desktopStore} from '../lib/desktopStore.js';
import {widgetDefinition} from '../lib/widgetDefinitions.js';
import {noteSurface} from '../lib/noteColors.js';
import {noteAttributes} from '../lib/notesRender.js';
import {quickNotePlacement} from '../lib/quickNotePlacement.js';
import {addSoftShadow} from '../lib/softShadow.js';
import {easeActor, EMPHASIZED_DECELERATE, STANDARD_ACCELERATE} from '../lib/motion.js';

const QuickNoteToggle = GObject.registerClass(
class QuickNoteToggle extends QuickToggle {});

export class QSQuickNote {
    constructor(menu, extension) {
        this._menu = menu;
        this._extension = extension;
    }

    enable() {
        this._alive = true;
        this._store = desktopStore(undefined, {lookupApp: id => Shell.AppSystem.get_default().lookup_app(id), lookupWidget: widgetDefinition});
        this._theme = St.ThemeContext.get_for_stage(global.stage);
        const tile = this.tile = new QuickNoteToggle({title: 'Quick note',
            subtitle: 'Take a note…', gicon: new Gio.FileIcon({file: Gio.File.new_for_path(
                `${this._extension.path}/icons/andromeda-quick-note-symbolic.svg`)}), toggle_mode: false});
        tile.add_style_class_name('andromeda-qs-quick-note');
        tile._subtitle.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        tile._subtitle.connect_after('style-changed', () => {
            if (!this._alive || this._subtitleIdle)
                return;
            this._subtitleIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                this._subtitleIdle = 0;
                this._subtitleAttributes();
                return GLib.SOURCE_REMOVE;
            });
        });
        // A set attribute list drops St's ink, so the label paints ClutterText's own (black) colour.
        followInk(tile._subtitle);
        const card = this._card = new St.Bin({visible: false, reactive: true, can_focus: true,
            style_class: 'andromeda-qs-note', accessible_name: 'Quick note'});
        card.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.editor = new NotesWidget({kind: 'note', quickNote: true, noteStore: this._store, onEscape: () => this.close()});
        this.editor.add_style_class_name('andromeda-qs-note-editor');
        this.editor.entry.reactive = this.editor.entry.can_focus = false;
        card.set_child(this.editor);
        addSoftShadow(card, {radius: 28});
        Main.layoutManager.addTopChrome(card);
        global.focus_manager.add_group(card);
        tile.connectObject('clicked', () => this._toggle(), 'destroy', () => this._cleanup(), this);
        connectShellStyle(() => this._appearance(), this);
        St.Settings.get().connectObject('notify::enable-animations', () => this._settleMotion(),
            'notify::reduced-motion', () => this._settleMotion(), this);
        Main.sessionMode.connectObject('updated', () => {
            if (!isUserSession(Main.sessionMode))
                this.close(false);
        }, this);
        Main.layoutManager.connectObject('monitors-changed', () => this._place(), this);
        global.display.connectObject('workareas-changed', () => this._place(),
            'in-fullscreen-changed', () => this._place(), this);
        this._theme.connectObject('notify::scale-factor', () => this._place(), this);
        this._menu.addItem(tile, 2);
        this._unwatchNote = this._store.watchNotes(() => this._subtitle(this._store.noteText()));
        this._appearance();
        this._store.load().then(() => {
            if (!this._alive)
                return;
            this._loaded = true;
            this.editor.setText(this._store.noteText());
            this._subtitle(this._store.noteText());
            this.editor.entry.reactive = this.editor.entry.can_focus = !this.editor.locked;
            if (this._open)
                this._focus();
        }).catch(error => console.error(`andromeda quick note: ${error.message}`));
    }

    _subtitle(text) {
        const subtitle = text.split(/\r?\n/, 1)[0] || 'Take a note…';
        if (this.tile.subtitle !== subtitle)
            this.tile.subtitle = subtitle;
        this.tile._subtitle.set_style(noteSurface(
            this._store.notes.get(this._store.noteId())?.color, isLightShell()));
        this._subtitleAttributes();
    }

    _subtitleAttributes() {
        if (!this._alive) return;
        const note = this._store.notes.get(this._store.noteId());
        const text = this.tile._subtitle.clutter_text;
        const attrs = noteAttributes(this.tile.subtitle, note?.spans);
        if (!text.attributes?.equal(attrs))
            text.set_attributes(attrs);
    }

    _appearance() {
        if (wantsLightClass())
            this._card.add_style_class_name('andromeda-widget-light');
        else
            this._card.remove_style_class_name('andromeda-widget-light');
        this._subtitle(this._store.noteText());
    }

    _toggle() {
        if (this._open || this._openId) {
            this._menu.close({animate: false});
            this.close();
            return;
        }
        const {layoutManager} = Main;
        const {sourceActor} = this._menu;
        const monitor = (sourceActor && layoutManager.findMonitorForActor(sourceActor)) || layoutManager.primaryMonitor;
        this._menu.close({animate: false});
        // Release QS's grab and cross its unmap before focusing our non-modal editor.
        this._openId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._openId = 0;
            if (this._alive && isUserSession(Main.sessionMode))
                this._show(monitor);
            return GLib.SOURCE_REMOVE;
        });
    }

    _place() {
        if (!this._open && !this._card.visible)
            return;
        const {layoutManager} = Main;
        const monitor = this._targetMonitor;
        if (!monitor || !layoutManager.monitors.includes(monitor) || monitor.inFullscreen) {
            if (this._open)
                this.close(false);
            else {
                this._card.remove_all_transitions();
                this._hide();
            }
            return;
        }
        if (!this._open)
            return;
        const rtl = this.tile.get_text_direction() === Clutter.TextDirection.RTL;
        this._bounds = quickNotePlacement(layoutManager.getWorkAreaForMonitor(monitor.index),
            this._theme.scale_factor, rtl);
        const {x, y, width, height} = this._bounds;
        this._card.set_position(x, y);
        this._card.set_size(width, height);
        this._card.set_pivot_point(rtl ? 0 : 1, 0);
    }

    _show(monitor) {
        this._targetMonitor = monitor;
        this._open = true;
        this._place();
        if (!this._open)
            return;
        const card = this._card;
        card.remove_all_transitions();
        card.set({opacity: 0, scale_x: 0.94, scale_y: 0.94});
        card.show();
        this._focusInterrupted = false;
        // A null-stage filter sees client presses too, before picking. Let every
        // outside press reach its target, even when that target is a Wayland window.
        this._filter = Clutter.Event.add_filter(null, event => {
            if (event.type() === Clutter.EventType.KEY_PRESS) {
                if (event.get_key_symbol() === Clutter.KEY_Escape) {
                    this.close();
                    return Clutter.EVENT_STOP;
                }
                this._interruptFocus();
            }
            if ([Clutter.EventType.BUTTON_PRESS, Clutter.EventType.TOUCH_BEGIN].includes(event.type())) {
                this._interruptFocus();
                const actor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...event.get_coords());
                if (!actor || !card.contains(actor) && !this.tile.contains(actor))
                    this.close();
            }
            return Clutter.EVENT_PROPAGATE;
        });
        easeActor(card, {opacity: 255, scale_x: 1, scale_y: 1,
            duration: this._duration(200)}, EMPHASIZED_DECELERATE);
        this._focus();
    }

    _duration(ms) {
        const settings = St.Settings.get();
        return settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE ? ms : 0;
    }

    _settleMotion() {
        if (this._duration(1))
            return;
        this._card.remove_all_transitions();
        if (this._open)
            this._card.set({opacity: 255, scale_x: 1, scale_y: 1});
        else
            this._hide();
    }

    _focus() {
        if (this._focusInterrupted)
            return;
        this._focusDeadline = GLib.get_monotonic_time() + 250_000;
        if (this._focusId)
            return;
        const stage = global.stage;
        const previous = stage.get_key_focus();
        let assigned = !!previous && this._card.contains(previous);
        // Modal release and a window unmapping can both restore Wayland focus
        // after the card maps. Finish the handoff during the opening transition.
        this._focusId = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, 16, () => {
            const card = this._card;
            const focus = stage.get_key_focus();
            if (assigned && focus && !card.contains(focus)) {
                this._focusInterrupted = true;
            } else if (card.mapped && !this._menu.actor.mapped && !stage.get_grab_actor()) {
                const entry = this.editor.entry;
                if (this._loaded && entry.can_focus) {
                    if (!entry.clutter_text.has_key_focus())
                        this.editor.beginEditing();
                } else if (!focus || !card.contains(focus)) {
                    card.grab_key_focus();
                }
                const current = stage.get_key_focus();
                assigned ||= !!current && card.contains(current);
            }
            if (!this._focusInterrupted && GLib.get_monotonic_time() < this._focusDeadline)
                return GLib.SOURCE_CONTINUE;
            this._focusId = 0;
            return GLib.SOURCE_REMOVE;
        });
    }

    _interruptFocus() {
        this._focusInterrupted = true;
        this._cancelFocus();
    }

    _cancelFocus() {
        if (this._focusId)
            GLib.source_remove(this._focusId);
        this._focusId = 0;
    }

    close(animate = true) {
        if (this._openId)
            GLib.source_remove(this._openId);
        this._openId = 0;
        this._cancelFocus();
        if (this._filter !== undefined && this._filter !== null)
            Clutter.Event.remove_filter(this._filter);
        this._filter = null;
        this._open = false;
        this.editor.endEditing();
        const card = this._card;
        const focus = global.stage.get_key_focus();
        if (focus && card.contains(focus))
            global.stage.set_key_focus(null);
        this._store.flush();
        card.remove_all_transitions();
        if (animate && card.visible) {
            easeActor(card, {opacity: 0, scale_x: 0.94, scale_y: 0.94,
                duration: this._duration(100), onComplete: () => this._hide()}, STANDARD_ACCELERATE);
        } else {
            this._hide();
        }
    }

    _hide() {
        this._card.hide();
        this._targetMonitor = null;
    }

    _cleanup() {
        if (!this._alive)
            return;
        this._alive = false;
        if (this._subtitleIdle)
            GLib.source_remove(this._subtitleIdle);
        this._subtitleIdle = 0;
        this.close(false);
        this._unwatchNote?.();
        this._unwatchNote = null;
        disconnectShellStyle(this);
        St.Settings.get().disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        global.display.disconnectObject(this);
        this._theme.disconnectObject(this);
        global.focus_manager.remove_group(this._card);
        this._card.destroy();
        this._card = this.editor = null;
    }

    destroy() {
        if (!this._alive)
            return;
        this._cleanup();
        this.tile.destroy();
    }
}

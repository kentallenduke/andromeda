import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {subtractBar, taskbarEdge} from '../lib/taskbarGeometry.js';
import {addSoftShadow, removeSoftShadow} from '../lib/softShadow.js';
import {destroyFromStockParent, stable, stableTree} from '../lib/a11y.js';
import {EnergyEffect} from '../lib/energyEffect.js';
import {editWhileFocused} from '../lib/entryFocus.js';
import {ENERGY_EXIT_MS, ENERGY_FIRST_DELAY_MS} from '../lib/energyState.js';
import {cubicBezier} from '../lib/easing.js';
import {scopedCommand} from '../lib/helperScope.js';
import {WebWindowPlacement} from '../lib/webWindowPlacement.js';
import {handoffFailureReason} from '../lib/handoffScript.js';
import {captureClone, PointerDrawing, pointerEase, PromptScrollView, PromptTextBuffer} from '../lib/magicPointerWidgets.js';
import {promptHeightCap} from '../lib/magicPointerPrompt.js';
import {ASSISTANTS, WEB_ASSISTANTS, paletteRGB} from '../lib/assistants.js';
import {chipLabels} from '../lib/magicPointerChips.js';
import {prepareVisionDirectory, saveVisionStatus, visionCommand} from '../lib/magicPointerVision.js';
import {MagicPointerSetup} from './magicPointerSetup.js';
import {AnimationClock, easeActor, STANDARD_DECELERATE, motionTime, STANDARD_ACCELERATE} from '../lib/motion.js';
import {motionTimeline, stopMotionTimeline} from '../lib/motionTimeline.js';
import {isHiddenPlayerWindow} from '../lib/hiddenWindows.js';
import {LOCAL_APPLICATION_ID, LOCAL_IMAGE_LIMIT, removeSelections, selectionFile} from '../lib/localModelHandoff.js';
import {isUserSession} from '../lib/sessionMode.js';
import {topBarRect} from '../lib/topBars.js';

const fadeIn = cubicBezier(...STANDARD_DECELERATE);
const fadeOut = cubicBezier(...STANDARD_ACCELERATE);
const burstEase = cubicBezier(0.2, 0, 0, 1);
const PREFIX = 'andromeda-magic';
const MAX_SELECTIONS = 10;
const ENERGY_OUTSET = 80;
const SPARKLE_ANGLE = -180;
const SPARKLE_LAND_DELAY = 33;
const SPARKLE_GLOW_FADE = 400;

function contains(rect, x, y) {
    return rect && x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height;
}

function paddedRect(rect, pad) {
    const x = Math.round(rect.x) - pad, y = Math.round(rect.y) - pad;
    return {x, y, width: Math.round(rect.x + rect.width) + pad - x,
        height: Math.round(rect.y + rect.height) + pad - y};
}

export class MagicPointerOverlay {
    constructor(extension, settings, panel, onClose, buttonEnergy, onActivate, onIcon) {
        this._extension = extension;
        this._settings = settings;
        this._panel = panel;
        this._onClose = onClose;
        this._buttonEnergy = buttonEnergy;
        this._onActivate = onActivate;
        this._onIcon = onIcon;
        this._serial = this._queryId = 0;
        this._webHandoff = 0;
        this._webHelper = this._localHelper = null;
        this._chipKey = 0;
        this._classifications = new Map();
        this._actorsBySelection = new Map();
    }

    async open() {
        this._finishExit();
        const serial = ++this._serial;
        const [x, y] = global.get_pointer();
        const monitor = Main.layoutManager.monitors.find(m => contains(m, x, y));
        if (!monitor || monitor.inFullscreen)
            return false;
        this._monitor = {...monitor};
        this._scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._shellPid = new Gio.Credentials().get_unix_pid();
        this._cancellable = new Gio.Cancellable();
        try {
            // Nothing belonging to the overlay exists until the capture has completed.
            const [content, scale] = await new Shell.Screenshot().screenshot_stage_to_content();
            if (serial !== this._serial)
                return false;
            if (Main.layoutManager.monitors[monitor.index]?.inFullscreen) {
                this._cancellable.cancel();
                this._cancellable = null;
                return false;
            }
            if (this._visionMissing) {
                this._visionMissing = false;
                this._visionUnavailable = false;
            }
            const needsSetup = !this._settings.get_boolean('magic-pointer-setup-done');
            if (!needsSetup)
                this._queueCapture(content, scale);
            const workspace = global.workspace_manager.get_active_workspace();
            // DESKTOP windows (the desktop's transparent drop helper, spec 31) are the desktop
            // itself, not a window to hover: over empty desktop the hover follows elements.
            this._windows = global.get_window_actors().map(actor => actor.meta_window)
                .filter(window => window && !isHiddenPlayerWindow(window) && !window.minimized && window.showing_on_its_workspace() &&
                    window.located_on_workspace(workspace) && window.get_window_type() !== Meta.WindowType.DESKTOP)
                .map(window => {
                    const {x: wx, y: wy, width: ww, height: wh} = window.get_frame_rect();
                    return {window, frame: {x: wx, y: wy, width: ww, height: wh}};
                }).reverse();
            this._selections = this._draft?.selections ?? [];
            this._anchor = this._draft?.anchor ?? {x, y};
            this._selectionDim = this._draft?.dim ?? false;
            this._build(content, scale, needsSetup);
            this._settings.connectObject('changed::magic-pointer-assistant', () => this._syncAssistant(), this);
            this._startEnergy();
            this._grab = Main.pushModal(this._root, {actionMode: Shell.ActionMode.POPUP});
            if (this._grab.is_revoked()) {
                this.close(false);
                return false;
            }
            this._root.grab_key_focus();
            this._startPointerTracking();
            // The panel circle's clone keeps the size it opened with; a display or text scale change closes Glint.
            St.ThemeContext.get_for_stage(global.stage).connectObject('notify::scale-factor', () => this.close(), this);
            this._interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
            this._textScaleId = this._interfaceSettings.connect('changed::text-scaling-factor', () => this.close());
            for (const key of ['device', 'python']) {
                this._settings.connectObject(`changed::magic-pointer-vision-${key}`, () => {
                    this._stopVision();
                    this._visionUnavailable = false;
                    this._visionMissing = false;
                    this._updateHover();
                    this._beginVision();
                }, this);
            }
            if (!needsSetup)
                easeActor(this._scrim, {opacity: 255, duration: 100}, STANDARD_DECELERATE);
            if (needsSetup) {
                this._prepareSetup(content, scale);
                await new Promise(resolve => {
                    this._resolveSetup = resolve;
                    // Let St apply first/last-child styles to the empty containers
                    // before they have a screenful of descendants to restyle.
                    this._setupIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE + 1, () => {
                        this._setupIdle = 0;
                        this._resolveSetup = null;
                        resolve();
                        return GLib.SOURCE_REMOVE;
                    });
                });
                if (serial !== this._serial || !this._showSetup())
                    return false;
            } else if (this._draft)
                this._refreshPrompt(this._draft.text);
            else
                this._hoverAt(...global.get_pointer());
            this._draft = null;
            return true;
        } catch (error) {
            if (serial === this._serial) {
                console.warn(`Glint capture: ${error.message}`);
                this.close(false);
            }
            return false;
        }
    }

    _queueCapture(content, scale) {
        const serial = this._serial;
        const cancellable = this._cancellable;
        this._capturePromise = new Promise(resolve => {
            this._resolveCapture = resolve;
            this._capturePaint = global.stage.connect('after-paint', () => {
                if (!this._root?.mapped)
                    return;
                global.stage.disconnect(this._capturePaint);
                this._capturePaint = 0;
                // Readback and PNG encoding must start outside the overlay's first paint.
                this._captureIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    this._captureIdle = 0;
                    this._readCapture(content, scale, serial, cancellable, resolve);
                    return GLib.SOURCE_REMOVE;
                });
            });
        });
    }

    async _readCapture(content, scale, serial, cancellable, resolve) {
        if (cancellable.is_cancelled())
            return;
        const output = Gio.MemoryOutputStream.new_resizable();
        try {
            const {x, y, width, height} = this._monitor;
            const texture = content.get_texture();
            const sx = Math.round(x * scale);
            const sy = Math.round(y * scale);
            const sw = Math.min(Math.round(width * scale), texture.get_width() - sx);
            const sh = Math.min(Math.round(height * scale), texture.get_height() - sy);
            // The compositor returns the pixbuf too; never decode the PNG again.
            const pixbuf = await Shell.Screenshot.composite_to_stream(
                texture, sx, sy, sw, sh, scale, null, 0, 0, 1, output);
            output.close(null);
            if (cancellable.is_cancelled() || this._serial !== serial)
                return;
            this._capture = pixbuf;
            this._visionBytes = output.steal_as_bytes();
            this._resolveCapture = null;
            resolve(pixbuf);
            this._beginVision();
        } catch (error) {
            if (!cancellable.is_cancelled() && this._serial === serial) {
                console.warn(`Glint pixels: ${error.message}`);
                this.close();
            }
        } finally {
            // Shell's composite API has no cancellable; an in-flight encode can only
            // finish and release its stream after close, without touching overlay state.
            if (!output.is_closed())
                output.close(null);
        }
    }

    _image(pixbuf, width, height, radius = 0) {
        if (radius) {
            const size = Math.min(pixbuf.width, pixbuf.height);
            pixbuf = pixbuf.new_subpixbuf((pixbuf.width - size) >> 1, (pixbuf.height - size) >> 1, size, size)
                .scale_simple(width, height, GdkPixbuf.InterpType.BILINEAR).add_alpha(false, 0, 0, 0);
        }
        const pixels = pixbuf.get_pixels();
        if (radius) {
            const stride = pixbuf.rowstride;
            for (let y = 0; y < radius; y++) {
                for (let x = 0; x < radius; x++) {
                    const alpha = Math.max(0, Math.min(1,
                        radius + 0.5 - Math.hypot(radius - x - 0.5, radius - y - 0.5)));
                    for (const [px, py] of [[x, y], [width - 1 - x, y],
                        [x, height - 1 - y], [width - 1 - x, height - 1 - y]])
                        pixels[py * stride + px * 4 + 3] *= alpha;
                }
            }
        }
        const content = St.ImageContent.new_with_preferred_size(width, height);
        content.set_data(global.stage.context.get_backend().get_cogl_context(), pixels,
            pixbuf.has_alpha ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888,
            pixbuf.width, pixbuf.height, pixbuf.rowstride);
        return stable(new St.Widget({content, width, height}));
    }

    _button(icon, name, action, styleClass = `${PREFIX}-button`) {
        const button = new St.Button({style_class: styleClass, accessible_name: name,
            can_focus: true, y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({icon_name: icon, icon_size: 20})});
        button.connect('clicked', action);
        return button;
    }

    _questionEntry() {
        const entry = new St.Entry({x_expand: true, y_expand: true, min_width: 0,
            can_focus: true, style_class: `${PREFIX}-entry`});
        const text = entry.clutter_text;
        editWhileFocused(entry, this);
        text.set({single_line_mode: false, line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR,
            ellipsize: Pango.EllipsizeMode.NONE, activatable: true, buffer: new PromptTextBuffer()});
        const disableHyphens = () => {
            const attrs = text.get_attributes()?.copy() ?? new Pango.AttrList();
            attrs.change(Pango.attr_insert_hyphens_new(false));
            text.set_attributes(attrs);
        };
        disableHyphens();
        text.connectObject('activate', () => this._send(),
            'key-press-event', (_text, event) => this._promptKeyPress(text, event),
            'text-changed', () => this._queuePromptLayout(),
            'cursor-changed', () => this._queuePromptCursor(), this);
        // St replaces the text attributes on restyle, including when focus changes.
        entry.connectObject('style-changed', () => {
            disableHyphens();
            this._queuePromptLayout();
        }, GObject.ConnectFlags.AFTER, this);
        return entry;
    }

    _promptKeyPress(text, event) {
        const key = event.get_key_symbol();
        const state = event.get_state();
        const shift = state & Clutter.ModifierType.SHIFT_MASK;
        if (shift && [Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_ISO_Enter].includes(key)) {
            text.activate();
            return Clutter.EVENT_STOP;
        }
        const home = key === Clutter.KEY_Home || key === Clutter.KEY_KP_Home;
        const end = key === Clutter.KEY_End || key === Clutter.KEY_KP_End;
        if ((home || end) && state & Clutter.ModifierType.CONTROL_MASK) {
            const position = home ? 0 : -1;
            text.set_selection(position, shift ? text.selection_bound : position);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _build(content, captureScale, needsSetup = false) {
        const {width, height, x, y} = this._monitor;
        this._energyClock = new AnimationClock(GLib.get_monotonic_time() / 1000);
        this._firstAoiStarted = null;
        this._captureScale = captureScale;
        this._root = stable(new St.Widget({x, y, width, height, reactive: true, can_focus: true, clip_to_allocation: true,
            opacity: needsSetup ? 0 : 255, accessible_name: 'Glint selection'}));
        this._root.set_cursor_type(Clutter.CursorType.DEFAULT);
        Main.layoutManager.uiGroup.add_child(this._root);
        const texture = content.get_texture();
        // Offset the full-stage texture and clip at the monitor. Keep its native
        // pixel density, including fractional scales, instead of uploading a pixbuf.
        this._background = stable(new St.Widget({content, x: -x, y: -y,
            width: texture.get_width() / captureScale, height: texture.get_height() / captureScale}));
        this._root.add_child(this._background);
        this._scrim = stable(new St.Widget({width, height, opacity: 0, style_class: `${PREFIX}-scrim`}));
        this._root.add_child(this._scrim);
        // Keep the live panel pill above the frozen capture, at its original position.
        const circle = this._buttonEnergy?.get_actor();
        if (circle) {
            const [cx, cy] = circle.get_transformed_position();
            this._root.add_child(new Clutter.Clone({source: circle, x: cx - x, y: cy - y,
                width: circle.width, height: circle.height}));
        }
        this._energy = new Set();
        this._provider = ASSISTANTS.find(provider => provider.id === this._settings.get_string('magic-pointer-assistant')) ?? ASSISTANTS[0];
        this._desktopRect = this._desktopAoi();
        const area = this._desktopRect;
        const inset = 6 * this._scale;
        const ax = area.x - x, ay = area.y - y;
        const depth = Math.min(64 * this._scale, area.width / 2, area.height / 2);
        // Disjoint quads share the work-area AOI SDF; neither bar is crossed.
        this._edges = [
            [ax, ay, area.width, depth], [ax, ay + area.height - depth, area.width, depth],
            [ax, ay + depth, depth, Math.max(0, area.height - 2 * depth)],
            [ax + area.width - depth, ay + depth, depth, Math.max(0, area.height - 2 * depth)],
        ].map(([sx, sy, sw, sh]) => {
            const actor = stable(new St.Widget({x: sx, y: sy, width: sw, height: sh}));
            this._root.add_child(actor);
            this._addEnergy(actor, {x: ax + inset - sx, y: ay + inset - sy,
                width: area.width - 2 * inset, height: area.height - 2 * inset, radius: 12});
            return actor;
        });
        this._selectionCutouts = stable(new St.Widget({width, height}));
        this._root.add_child(this._selectionCutouts);
        this._hover = stable(new St.Widget({visible: false}));
        this._root.add_child(this._hover);
        const cutout = captureClone(this._background, content, captureScale, this._scale);
        this._cutout = cutout.actor;
        this._cutoutEffect = cutout.effect;
        this._hover.add_child(this._cutout);
        const outset = ENERGY_OUTSET * this._scale;
        this._hoverLight = stable(new St.Widget({x: -outset, y: -outset}));
        this._hover.add_child(this._hoverLight);
        this._hoverEnergy = this._addEnergy(this._hoverLight, {kind: 'hover', x: outset, y: outset,
            width: 0, height: 0, radius: 12, depth: 64, band: true});
        this._selectionHairlines = stable(new St.Widget({width, height}));
        this._root.add_child(this._selectionHairlines);
        this._hint = stable(new St.Widget({style_class: `${PREFIX}-hint-slot`, visible: !needsSetup,
            layout_manager: new Clutter.BinLayout()}));
        this._hintSurface = stable(new St.Widget({style_class: `${PREFIX}-hint`, x_expand: true, y_expand: true}));
        this._hintContent = stable(new St.BoxLayout({style_class: `${PREFIX}-hint`,
            style: 'background-color: transparent;', x_expand: true, y_expand: true}));
        this._hint.add_child(this._hintSurface);
        this._hint.add_child(this._hintContent);
        this._hintText = stable(new St.Label({y_align: Clutter.ActorAlign.CENTER}));
        this._hintText.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._hintContent.add_child(this._hintText);
        this._root.add_child(this._hint);
        // Paint the energy over the existing fill and below the text.
        this._hintEnergy = this._addEnergy(this._hintSurface, {kind: 'chip', radius: 18});
        this._root.connect('captured-event', (_root, event) => this._event(event));
        const root = this._root;
        const monitor = this._monitor.index;
        global.display.connectObject('in-fullscreen-changed', () => {
            if (!Main.layoutManager.monitors[monitor]?.inFullscreen)
                return;
            if (this._exitRoot === root)
                this._finishExit();
            else if (this._root === root && !this._tearingDown)
                this.close(true, false);
        }, root);
        // A monitor change can move another (fullscreen) monitor under this overlay's old area,
        // and the index above may no longer name it: end without animation.
        Main.layoutManager.connectObject('monitors-changed', () => {
            if (this._exitRoot === root)
                this._finishExit();
            else if (this._root === root && !this._tearingDown)
                this.close(true, false);
        }, root);
        this._syncAssistant();
        this._buildSparkle();
    }

    _buildSparkle() {
        try {
            this._cursorSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
            const file = Gio.File.new_for_path(`${this._extension.path}/icons/magic-pointer-sparkle.svg`);
            this._sparkle = new St.Icon({gicon: new Gio.FileIcon({file}), reactive: false, visible: false});
            const sparkle = stable(this._sparkle);
            sparkle.set_pivot_point(0.5, 0.5);
            const syncSize = () => {
                this._cursorUnit = this._cursorSettings.get_int('cursor-size') / 32;
                sparkle.icon_size = Math.round(16 * this._cursorUnit);
            };
            syncSize();
            this._root.add_child(sparkle);
            this._cursorSettings.connectObject('changed::cursor-size', () => {
                syncSize();
                this._sizeSparkleEffects();
                this._sparkleGlow?.queue_repaint();
                this._movePointer(...global.get_pointer());
            }, this);
            this._sparkleEntrancePending = true;
        } catch (error) {
            logError(error, 'Glint sparkle');
            this._cursorSettings?.disconnectObject(this);
            this._sparkle?.destroy();
            this._sparkle = this._cursorSettings = this._cursorUnit = null;
            return;
        }
        this._buildSparkleGlow();
    }

    _buildSparkleGlow() {
        try {
            const glow = this._sparkleGlow = new St.DrawingArea({reactive: false, visible: false});
            stable(glow);
            this._sizeSparkleEffects();
            glow.connectObject('repaint', actor => {
                const [width] = actor.get_surface_size();
                const center = width / 2;
                const radius = 59 * this._cursorUnit * this._scale;
                const rgb = paletteRGB(this._provider)[1];
                const cr = actor.get_context();
                try {
                    const gradient = new Cairo.RadialGradient(center, center, 0, center, center, radius);
                    gradient.addColorStopRGBA(0, ...rgb, 0.42);
                    gradient.addColorStopRGBA(1, ...rgb, 0);
                    cr.setSource(gradient);
                    cr.paint();
                } finally {
                    cr.$dispose();
                }
            }, this);
            this._root.insert_child_below(glow, this._hint);
        } catch (error) {
            logError(error, 'Glint sparkle glow');
            this._sparkleGlow?.disconnectObject(this);
            this._sparkleGlow?.destroy();
            this._sparkleGlow = null;
        }
    }

    _startSparkleBurst() {
        try {
            const burst = this._sparkleBurst = new St.DrawingArea({reactive: false, opacity: 0});
            stable(burst);
            this._sizeSparkleEffects();
            let progress = 0;
            burst.connectObject('repaint', actor => {
                const [width] = actor.get_surface_size();
                const center = width / 2;
                const radius = (8 + 42 * progress) * this._cursorUnit * this._scale;
                const start = center - radius;
                const end = center + radius;
                const colors = paletteRGB(this._provider);
                const cr = actor.get_context();
                try {
                    const gradient = new Cairo.LinearGradient(start, start, end, end);
                    gradient.addColorStopRGB(0, ...colors[2]);
                    gradient.addColorStopRGB(0.5, ...colors[1]);
                    gradient.addColorStopRGB(1, ...colors[0]);
                    cr.setSource(gradient);
                    cr.setLineWidth(2 * this._scale);
                    cr.arc(center, center, radius, 0, 2 * Math.PI);
                    cr.stroke();
                } finally {
                    cr.$dispose();
                }
            }, this);
            // The glow is immediately below the hint, so insert between them.
            this._root.insert_child_below(burst, this._hint);
            this._sparkleBurstTimeline = motionTimeline(this._root, {duration: 667, delay: SPARKLE_LAND_DELAY,
                update: value => {
                    progress = burstEase(value);
                    burst.opacity = Math.round(255 * 0.7 * (1 - progress));
                    burst.queue_repaint();
                },
                complete: () => this._destroySparkleBurst()}, this);
            this._sparkleBurstTimeline.start();
        } catch (error) {
            logError(error, 'Glint sparkle burst');
            this._destroySparkleBurst();
        }
    }

    _destroySparkleBurst() {
        const timeline = this._sparkleBurstTimeline;
        const burst = this._sparkleBurst;
        this._sparkleBurstTimeline = this._sparkleBurst = null;
        try {
            stopMotionTimeline(timeline, this);
        } finally {
            burst?.disconnectObject(this);
            burst?.remove_all_transitions();
            burst?.destroy();
        }
    }

    _sizeSparkleEffects() {
        const unit = this._cursorUnit * this._scale;
        const glowSize = Math.round(2 * 59 * unit);
        const burstSize = Math.round(2 * 50 * unit + 4 * this._scale);
        this._sparkleGlow?.set_size(glowSize, glowSize);
        this._sparkleBurst?.set_size(burstSize, burstSize);
    }

    _raiseSparkle() {
        if (this._sparkle)
            this._root.set_child_above_sibling(this._sparkle, null);
    }

    _startPointerTracking() {
        if (!this._tracker) {
            this._tracker = global.backend.get_cursor_tracker();
            const move = () => this._movePointer(...global.get_pointer());
            this._tracker.connectObject('position-invalidated', move, 'visibility-changed', move, this);
        }
        this._movePointer(...global.get_pointer());
    }

    _movePointer(x, y) {
        if (!this._root || this._tearingDown)
            return;
        if (this._fan?.visible)
            this._fan.set_position(x - this._monitor.x + 16 * this._scale, y - this._monitor.y + 26 * this._scale);
        const sparkle = this._sparkle;
        const setup = this._setup;
        if (!sparkle || !this._tracker || this._root.opacity === 0)
            return;
        const entering = this._sparkleEntrancePending;
        // Decide once the card covering the pointer, if any, has its opening geometry.
        if (entering && (this._draft || this._promptLayoutLater || (setup && !setup.has_allocation())))
            return;
        this._sparkleEntrancePending = false;
        const started = entering ? this._energyElapsed() : null;
        if (entering)
            this._sparkleGlowBreathStart = started + motionTime(SPARKLE_LAND_DELAY) + motionTime(SPARKLE_GLOW_FADE);
        const visible = contains(this._monitor, x, y) && this._tracker.get_pointer_visible() &&
            (this._drag || (!this._over(this._prompt, null, x, y) &&
                (!setup || setup.has_allocation() && !this._over(setup, null, x, y))));
        if (visible) {
            const unit = this._cursorUnit * this._scale;
            const left = Math.round(x - this._monitor.x) + Math.round(9 * unit);
            const top = Math.round(y - this._monitor.y) - Math.round(4.5 * unit);
            sparkle.set_position(left, top);
            if (!sparkle.visible) {
                const animate = St.Settings.get().enable_animations;
                sparkle.opacity = animate && !entering ? 0 : 255;
                sparkle.show();
                if (animate && entering) {
                    sparkle.set_scale(0.05, 0.05);
                    sparkle.ease({scale_x: 1, scale_y: 1, duration: motionTime(333), mode: Clutter.AnimationMode.EASE_OUT_BACK});
                    sparkle.ease({rotation_angle_z: SPARKLE_ANGLE, duration: motionTime(567), mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
                    this._startSparkleBurst();
                } else if (animate) {
                    sparkle.ease({opacity: 255, duration: motionTime(100), mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
                }
                this._syncSparkleGlow(started);
            }
            const halfIcon = sparkle.icon_size * this._scale / 2;
            for (const actor of [this._sparkleGlow, this._sparkleBurst]) {
                if (actor) {
                    actor.set_position(Math.round(left + halfIcon - actor.width / 2),
                        Math.round(top + halfIcon - actor.height / 2));
                }
            }
        } else if (sparkle.visible) {
            const angle = sparkle.get_transition('rotation-angle-z') ? SPARKLE_ANGLE : sparkle.rotation_angle_z;
            sparkle.hide();
            this._destroySparkleBurst();
            this._syncSparkleGlow();
            sparkle.remove_all_transitions();
            sparkle.set_scale(1, 1);
            sparkle.rotation_angle_z = angle;
        }
    }

    _setHintVisible(visible) {
        if (this._hint)
            this._hint.visible = visible;
        this._syncSparkleGlow();
    }

    _syncSparkleGlow(entrance = null) {
        const glow = this._sparkleGlow;
        const visible = !!(this._hint?.visible && this._sparkle?.visible);
        if (!glow || glow.visible === visible)
            return;
        this._sparkleGlowFade = null;
        if (visible) {
            const animated = St.Settings.get().enable_animations;
            if (animated) {
                this._sparkleGlowFade = entrance === null
                    ? {start: this._energyElapsed(), duration: motionTime(150)}
                    : {start: entrance + motionTime(SPARKLE_LAND_DELAY), duration: motionTime(SPARKLE_GLOW_FADE)};
            }
            glow.opacity = animated ? 0 : Math.round(255 * 0.85);
        }
        glow.visible = visible;
    }

    _syncScrim() {
        if (!this._scrim)
            return;
        // Video: first click prompt lifts the scrim; adding, multi-selection and
        // manual rectangles retain it. Cut-out alpha is independent of this fade.
        pointerEase(this._scrim, {opacity: !this._selections.length || this._setupFlow || this._adding || this._selectionDim || this._drag?.moved ? 255 : 0,
            duration: 100});
        this._syncDesktopEnergy();
    }

    _desktopAoi() {
        const monitor = this._monitor;
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        let top = area.y;
        const bottom = area.y + area.height;
        const panel = topBarRect(monitor.index);
        if (panel)
            top = Math.max(top, panel.y + panel.height);
        // Always-show bars reserve struts. Autohide bars do not; use their resting
        // rectangle so the frozen taskbar and its reveal slot stay outside the AOI.
        const bar = this._extension._features.get('taskbar')?.getBarRect(monitor.index);
        const result = subtractBar({x: area.x, y: top, width: area.width, height: Math.max(1, bottom - top)},
            bar, taskbarEdge(this._settings));
        result.height = Math.max(1, result.height);
        return result;
    }

    _syncDesktopEnergy() {
        // Leaving AOI selection mode resets the first-hover delay.
        if (this._setupFlow || (this._selections.length && !this._adding && !this._drag?.moved))
            this._firstAoiStarted = null;
        const visible = !this._hoverItem && !this._drag?.moved && !this._setupFlow &&
            (!this._selections.length || this._adding) && contains(this._desktopRect, this._point?.x, this._point?.y);
        if (visible && !this._desktopEnergyVisible) {
            const now = this._energyElapsed();
            const delay = this._firstAoiStarted === null || now - this._firstAoiStarted < ENERGY_FIRST_DELAY_MS ?
                ENERGY_FIRST_DELAY_MS : 0;
            this._firstAoiStarted ??= now;
            const animated = St.Settings.get().enable_animations;
            for (const edge of this._edges) {
                const state = edge.get_effect('andromeda-energy').state;
                state.enter(now, delay);
                state.sample(now, animated);
            }
        }
        this._desktopEnergyVisible = visible;
        for (const edge of this._edges ?? [])
            edge.visible = visible;
    }

    _addEnergy(actor, geometry, state) {
        const effect = new EnergyEffect(this._provider, {...geometry, scale: this._scale}, state);
        if (!state) {
            effect.state.enter(this._energyElapsed(), geometry.kind ? 0 : ENERGY_FIRST_DELAY_MS);
            effect.state.sample(this._energyElapsed(), St.Settings.get().enable_animations);
        }
        actor.add_effect_with_name('andromeda-energy', effect);
        const energy = this._energy;
        energy.add(effect);
        actor.connect('destroy', () => energy.delete(effect));
        return effect;
    }

    _startEnergy() {
        this._buttonEnergy?.state.enter(0);
        St.Settings.get().connectObject('notify::enable-animations', () => this._syncEnergyAnimation(), this);
        this._syncEnergyAnimation();
    }

    _syncEnergyAnimation() {
        if (!this._root || this._tearingDown)
            return;
        const enabled = St.Settings.get().enable_animations;
        if (enabled) {
            if (!this._energyTimeline) {
                this._energyTimeline = new Clutter.Timeline({actor: this._root, duration: 6000, repeat_count: -1});
                this._energyFrameSignal = this._energyTimeline.connect('new-frame', () => this._energyFrame());
            }
            this._energyTimeline.start();
        } else {
            this._stopEnergyTimeline();
            this._destroySparkleBurst();
            if (this._sparkle) {
                this._sparkle.remove_all_transitions();
                this._sparkle.set_scale(1, 1);
                this._sparkle.rotation_angle_z = 0;
                this._sparkle.opacity = 255;
            }
        }
        this._energyFrame();
    }

    _stopEnergyTimeline() {
        const timeline = this._energyTimeline;
        const signal = this._energyFrameSignal;
        this._energyTimeline = null;
        this._energyFrameSignal = 0;
        try {
            timeline?.stop();
        } finally {
            if (timeline && signal)
                timeline.disconnect(signal);
        }
    }

    _energyFrame() {
        if (this._exitRoot) {
            const now = this._energyElapsed();
            for (const effect of this._exitEffects) {
                const actor = effect.get_actor();
                if (!actor) {
                    this._exitEffects.delete(effect);
                    continue;
                }
                effect.state.sample(now);
                if (actor.mapped)
                    actor.queue_redraw();
            }
            if (now - this._exitStarted >= ENERGY_EXIT_MS)
                this._finishExit();
            return;
        }
        if (!this._root || this._tearingDown)
            return;
        const animated = St.Settings.get().enable_animations;
        const elapsed = this._energyElapsed();
        // Sample the entry and exit brightness on the shared animation timeline.
        for (const effect of this._energy) {
            const actor = effect.get_actor();
            if (!actor) {
                this._energy.delete(effect);
                continue;
            }
            effect.time = animated ? elapsed / 1000 : 0;
            effect.state.sample(elapsed, animated);
            if (actor.mapped)
                actor.queue_redraw();
        }
        // Fade the hint in before the first AOI using the shared prompt's 150ms duration.
        this._hint.opacity = animated ? Math.round(255 * fadeIn(elapsed / motionTime(150))) : 255;
        if (this._sparkleGlow?.visible) {
            const fade = this._sparkleGlowFade;
            const progress = animated && fade ? Math.max(0, Math.min(1, (elapsed - fade.start) / fade.duration)) : 1;
            if (progress === 1)
                this._sparkleGlowFade = null;
            const age = Math.max(0, elapsed - this._sparkleGlowBreathStart);
            const breath = animated ? 0.85 + 0.15 * Math.cos(2 * Math.PI * age / motionTime(2000)) : 0.85;
            this._sparkleGlow.opacity = Math.round(255 * progress * breath);
        }
        if (this._hover.visible) {
            const progress = animated ? (this._hoverAlphaTo > this._hoverAlphaFrom ? fadeIn : fadeOut)(
                (elapsed - this._hoverAlphaStarted - this._hoverAlphaDelay) / motionTime(300)) : 1;
            this._hover.opacity = Math.round(255 * (this._hoverAlphaFrom + (this._hoverAlphaTo - this._hoverAlphaFrom) * progress));
            if (this._hoverAlphaTo === 0 && progress === 1)
                this._hover.hide();
        }
        if (this._buttonEnergy) {
            this._buttonEnergy.time = animated ? elapsed / 1000 : 0;
            this._buttonEnergy.state.sample(elapsed, animated);
            this._buttonEnergy.intensity = 1;
            this._buttonEnergy.get_actor()?.queue_redraw();
        }
    }

    _energyElapsed() {
        return this._energyClock?.advance(GLib.get_monotonic_time() / 1000) ?? 0;
    }

    _finishExit() {
        const root = this._exitRoot;
        this._exitRoot = null;
        if (!root)
            return;
        this._exitEffects = null;
        try {
            this._stopEnergyTimeline();
        } finally {
            try {
                root.remove_all_transitions();
            } finally {
                destroyFromStockParent(root);
            }
        }
    }

    _buildPrompt() {
        if (this._prompt)
            return;
        this._prompt = stable(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, visible: false, style_class: `${PREFIX}-prompt`}));
        this._root.add_child(this._prompt);
        this._raiseSparkle();
        this._card = stable(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: `${PREFIX}-prompt-card`}));
        this._prompt.add_child(this._card);
        addSoftShadow(this._card, {radius: 28});
        const top = stable(new St.BoxLayout({style_class: `${PREFIX}-prompt-top`}));
        this._card.add_child(top);
        const scroll = stable(new St.ScrollView({overlay_scrollbars: true, x_expand: true, hscrollbar_policy: St.PolicyType.EXTERNAL,
            vscrollbar_policy: St.PolicyType.NEVER}));
        this._thumbnails = stable(new St.BoxLayout({style_class: `${PREFIX}-thumbnails`}));
        scroll.set_child(this._thumbnails);
        top.add_child(scroll);
        const controls = stable(new St.BoxLayout({style_class: `${PREFIX}-actions`,
            width: 76 * this._scale, height: 40 * this._scale, y_align: Clutter.ActorAlign.START}));
        controls.add_child(this._button('view-fullscreen-symbolic', 'Collapse and save', () => this._collapse()));
        controls.get_first_child().child.gicon = Gio.icon_new_for_string(`${this._extension.path}/icons/magic-pointer-collapse-symbolic.svg`);
        controls.add_child(this._button('window-close-symbolic', 'Clear and close', () => this.close()));
        top.add_child(controls);
        const field = stable(new St.BoxLayout({style_class: `${PREFIX}-field`}));
        this._entryScroll = stable(new PromptScrollView({style_class: `${PREFIX}-entry-scroll`,
            x_expand: true, min_width: 0, overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.EXTERNAL}));
        const viewport = stable(new St.Viewport({layout_manager: new Clutter.BinLayout()}));
        this._entry = this._questionEntry();
        viewport.add_child(this._entry);
        this._entryScroll.set_child(viewport);
        this._entryScroll.vadjustment.connectObject('changed', () => this._queuePromptCursor(), this);
        field.add_child(this._entryScroll);
        const send = this._button(null, 'Send', () => this._send());
        send.y_align = Clutter.ActorAlign.END;
        send.child.gicon = Gio.icon_new_for_string(`${this._extension.path}/icons/magic-pointer-send-symbolic.svg`);
        field.add_child(send);
        this._card.add_child(field);
        this._chips = stable(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: `${PREFIX}-chips`}));
        this._prompt.add_child(this._chips);
        stableTree(this._prompt);
        this._syncAssistant();
    }

    _syncAssistant() {
        if (!this._root || this._tearingDown)
            return;
        const previous = this._provider;
        this._provider = ASSISTANTS.find(provider => provider.id === this._settings.get_string('magic-pointer-assistant')) ?? ASSISTANTS[0];
        if (this._provider !== previous)
            this._sparkleGlow?.queue_repaint();
        const neutral = this._provider.id === 'claude';
        const light = Main.sessionMode.colorScheme !== 'force-dark' &&
            St.Settings.get().color_scheme !== St.SystemColorScheme.PREFER_DARK;
        if (neutral)
            this._root.add_style_class_name(`${PREFIX}-neutral`);
        else
            this._root.remove_style_class_name(`${PREFIX}-neutral`);
        if (neutral && light)
            this._root.add_style_class_name(`${PREFIX}-neutral-light`);
        else
            this._root.remove_style_class_name(`${PREFIX}-neutral-light`);
        if (this._hintSurface)
            this._hintSurface.style = null;
        this._selectionHairlines.visible = this._provider.id === 'chatgpt';
        for (const effect of this._energy ?? []) {
            const actor = effect.get_actor();
            if (!actor) {
                this._energy.delete(effect);
                continue;
            }
            effect.setProvider(this._provider);
            actor.queue_redraw();
        }
        this._hintText.text = `Point and select to ask ${this._provider.ask ?? this._provider.name}`;
        if (this._entry)
            this._entry.hint_text = `Ask ${this._provider.ask ?? this._provider.name}`;
        if (this._chips && !this._chipWait)
            this._labelChips(this._chipCategory);
    }

    _over(actor, event, x, y) {
        if (!actor?.visible)
            return false;
        if (!event) {
            // Use the card's fixed position even before its next allocation.
            const [positioned, ax, ay] = actor.get_fixed_position();
            if (!positioned)
                return false;
            const width = actor.width;
            const height = actor === this._prompt ? this._card.get_preferred_height(width)[1] : actor.height;
            return contains({x: ax, y: ay, width, height}, x - this._monitor.x, y - this._monitor.y);
        }
        // Clutter 51 events carry no source; ask the stage which actor the event targets.
        const source = global.stage.get_event_actor(event);
        return !!source && actor.contains(source);
    }

    _event(event) {
        if (this._tearingDown || !this._root)
            return Clutter.EVENT_PROPAGATE;
        const type = event.type();
        if (type === Clutter.EventType.KEY_PRESS && event.get_key_symbol() === Clutter.KEY_Escape) {
            if (this._setupFlow)
                this._setupFlow.dismiss();
            else
                this.close();
            return Clutter.EVENT_STOP;
        }
        if ([Clutter.EventType.MOTION, Clutter.EventType.BUTTON_PRESS, Clutter.EventType.BUTTON_RELEASE].includes(type))
            this._movePointer(...event.get_coords());
        if (!this._drag && (this._over(this._setup, event) || this._over(this._prompt, event)))
            return Clutter.EVENT_PROPAGATE;
        if (![Clutter.EventType.MOTION, Clutter.EventType.BUTTON_PRESS, Clutter.EventType.BUTTON_RELEASE].includes(type))
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = event.get_coords();
        if (type === Clutter.EventType.BUTTON_PRESS && event.get_button() === Clutter.BUTTON_PRIMARY) {
            const [px, py] = this._panel.get_transformed_position();
            const [pw, ph] = this._panel.get_transformed_size();
            if (contains({x: px, y: py, width: pw, height: ph}, x, y)) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            if (!this._setup) {
                const add = this._adding || !!(event.get_state() & Clutter.ModifierType.CONTROL_MASK);
                if (add && this._selections.length)
                    this._startAdding();
                if (!add)
                    this._prompt?.hide();
                this._hoverAt(x, y);
                this._drag = {x, y, add};
            }
        } else if (type === Clutter.EventType.MOTION) {
            if (this._drag && Math.hypot(x - this._drag.x, y - this._drag.y) >= 8 * this._scale) {
                if (!this._drag.moved)
                    this._cancelHoverDelay();
                this._drag.moved = true;
                this._selectionDim = true;
                this._setHintVisible(false);
                this._hidePrompt(50);
                this._syncScrim();
                this._movePointer(x, y);
                this._showHover(this._dragRect(x, y), false);
            } else if (!this._drag) {
                this._hoverAt(x, y);
            }
        } else if (type === Clutter.EventType.BUTTON_RELEASE && event.get_button() === Clutter.BUTTON_PRIMARY) {
            if (this._drag) {
                const rect = this._drag.moved ? this._dragRect(x, y) : this._hoverRect ?? this._hoverItem?.frame;
                const add = this._drag.add;
                const dragged = !!this._drag.moved;
                this._drag = null;
                this._movePointer(x, y);
                this._select(rect, add, {x, y}, dragged);
            }
        }
        return Clutter.EVENT_STOP;
    }

    _dragRect(x, y) {
        return {x: Math.min(x, this._drag.x), y: Math.min(y, this._drag.y),
            width: Math.abs(x - this._drag.x), height: Math.abs(y - this._drag.y)};
    }

    _windowAt(x, y) {
        return this._windows.find(item => !isHiddenPlayerWindow(item.window) && contains(item.frame, x, y));
    }

    _hoverAt(x, y) {
        if (!this._root || this._drag || this._setup)
            return;
        // A late query reply passes the last hovered point; the sparkle follows the live pointer.
        this._movePointer(...global.get_pointer());
        this._point = {x, y};
        if (this._prompt?.visible && !this._adding)
            return;
        const margin = 16 * this._scale;
        const [, , hintWidth, hintHeight] = this._hint.get_preferred_size();
        const selected = this._selections.length > 0;
        this._hint.set_position(Math.round(Math.max(margin, Math.min(x - this._monitor.x + (selected ? 20 : 10) * this._scale,
            this._monitor.width - hintWidth - margin))), Math.round(Math.max(margin,
            Math.min(y - this._monitor.y + (selected ? 26 : 16) * this._scale, this._monitor.height - hintHeight - margin))));
        const item = this._windowAt(x, y);
        this._hoverItem = item;
        this._updateHover();
        if (item)
            this._queryElement(item, x, y);
        this._queueVision();
    }

    _updateHover() {
        if (!this._root || !this._point || this._drag || this._setup)
            return;
        this._syncDesktopEnergy();
        const {x, y} = this._point;
        const boxes = [this._hoverItem?.frame,
            this._elementItem === this._hoverItem ? this._elementRect : null, this._visionRect]
            .filter(rect => contains(rect, x, y) && Math.min(rect.width, rect.height) >= 16 * this._scale)
            .sort((a, b) => a.width * a.height - b.width * b.height);
        const rect = boxes[0] ?? null;
        const windowLevel = rect !== null && rect === this._hoverItem?.frame;
        if (windowLevel && this._hoverDelayRect === rect) {
            // The delayed window remains selectable before its highlight appears.
            return;
        }
        this._cancelHoverDelay();
        if (!rect) {
            this._showHover(null);
        } else if (windowLevel) {
            this._showHover(null);
            this._hoverDelayRect = rect;
            this._hoverDelay = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
                this._hoverDelay = 0;
                if (this._drag)
                    return GLib.SOURCE_REMOVE;
                if (this._root && !this._setup && (!this._prompt?.visible || this._adding))
                    this._showHover(rect);
                return GLib.SOURCE_REMOVE;
            });
        } else if (!this._prompt?.visible || this._adding) {
            this._showHover(rect);
        }
    }

    _cancelHoverDelay() {
        if (this._hoverDelay)
            GLib.source_remove(this._hoverDelay);
        this._hoverDelay = 0;
        this._hoverDelayRect = null;
    }

    _showHover(rect, animate = true) {
        if (this._drag?.moved)
            this._syncDesktopEnergy();
        if (!rect || Math.min(rect.width, rect.height) < 16 * this._scale) {
            this._hoverRect = null;
            if (this._hover.visible && this._hoverAlphaTo !== 0) {
                this._hoverAlphaFrom = this._hover.opacity / 255;
                this._hoverAlphaTo = 0;
                this._hoverAlphaStarted = this._energyElapsed();
                this._hoverAlphaDelay = 0;
                if (!St.Settings.get().enable_animations)
                    this._hover.hide();
            }
            return;
        }
        if (this._hover.visible && this._hoverRect &&
            ['x', 'y', 'width', 'height'].every(key => this._hoverRect[key] === rect[key]) &&
            (animate || this._hover.opacity === 255))
            return;
        const previous = this._hoverRect;
        const containsPrevious = previous && rect.x <= previous.x && rect.y <= previous.y &&
            rect.x + rect.width >= previous.x + previous.width && rect.y + rect.height >= previous.y + previous.height;
        this._hoverRect = {...rect};
        this._hover.remove_all_transitions();
        const {x, y, width, height} = paddedRect(rect, 8 * this._scale);
        this._hover.set_position(x - this._monitor.x, y - this._monitor.y);
        this._hover.set_size(width, height);
        this._cutout.set_size(width, height);
        this._cutoutEffect.setRect(x, y, width, height);
        const outset = ENERGY_OUTSET * this._scale;
        this._hoverLight.set_size(width + 2 * outset, height + 2 * outset);
        this._hoverEnergy.geometry.width = width;
        this._hoverEnergy.geometry.height = height;
        // Every hovered AOI is lit; drag highlights start at full brightness.
        this._hoverLight.visible = true;
        const now = this._energyElapsed();
        const delay = this._firstAoiStarted === null || now - this._firstAoiStarted < ENERGY_FIRST_DELAY_MS ?
            ENERGY_FIRST_DELAY_MS : 0;
        this._firstAoiStarted ??= now;
        this._hoverEnergy.state.enter(now, delay, !!this._drag?.moved);
        this._hoverEnergy.state.sample(now, St.Settings.get().enable_animations);
        // A growing AOI waits 300ms before fading back in. Other AOI changes
        // switch immediately after the first fade.
        this._hoverAlphaFrom = animate && (!previous || containsPrevious) ? 0 : 1;
        this._hoverAlphaTo = 1;
        this._hoverAlphaStarted = now;
        this._hoverAlphaDelay = animate && containsPrevious ? motionTime(300) : 0;
        this._hover.opacity = St.Settings.get().enable_animations ? Math.round(255 * this._hoverAlphaFrom) : 255;
        this._hover.show();
        this._syncDesktopEnergy();
    }

    _cropRect(rect) {
        if (!rect || !['x', 'y', 'width', 'height'].every(key => Number.isFinite(rect[key])))
            return null;
        const m = this._monitor;
        const sx = this._capture.width / m.width;
        const sy = this._capture.height / m.height;
        const x = Math.max(0, Math.floor((rect.x - m.x) * sx));
        const y = Math.max(0, Math.floor((rect.y - m.y) * sy));
        const right = Math.min(this._capture.width, Math.ceil((rect.x + rect.width - m.x) * sx));
        const bottom = Math.min(this._capture.height, Math.ceil((rect.y + rect.height - m.y) * sy));
        if (right <= x || bottom <= y)
            return null;
        return {x, y, width: right - x, height: bottom - y};
    }

    async _select(rect, add = false, point = this._point, dragged = false) {
        const serial = this._serial;
        if (!this._root || this._setup)
            return;
        if (!this._capture && !await this._capturePromise)
            return;
        if (serial !== this._serial)
            return;
        if (!this._root || this._setup || (add && this._selections.length >= MAX_SELECTIONS))
            return;
        // Click candidates are already filtered by _updateHover. Check drags before
        // clipping: fractional-scale subtraction can round a valid size below 16dp.
        const tooSmall = dragged && rect && Math.min(rect.width, rect.height) < 16 * this._scale;
        if (rect) {
            const x = Math.max(rect.x, this._monitor.x);
            const y = Math.max(rect.y, this._monitor.y);
            rect = {x, y, width: Math.min(rect.x + rect.width, this._monitor.x + this._monitor.width) - x,
                height: Math.min(rect.y + rect.height, this._monitor.y + this._monitor.height) - y};
        }
        const crop = !tooSmall && this._cropRect(rect);
        if (!crop) {
            this._adding = false;
            this._hideFan();
            if (this._selections.length) {
                this._refreshPrompt();
            } else {
                this._syncScrim();
            }
            return;
        }
        if (!add)
            this._selections = [];
        const pixbuf = this._capture.new_subpixbuf(crop.x, crop.y, crop.width, crop.height);
        const item = {rect: {...rect}, pixbuf, bytes: null, serial: this._serial};
        this._selections.push(item);
        this._anchor = point ? {x: point.x, y: point.y} : {x: rect.x, y: rect.y};
        this._promptAbove = null;
        this._selectionDim = dragged || add || this._selections.length > 1;
        this._adding = false;
        this._cancelHoverDelay();
        this._hideFan();
        this._setHintVisible(false);
        this._hover.hide();
        this._refreshPrompt();
        const output = Gio.MemoryOutputStream.new_resizable();
        pixbuf.save_to_streamv_async(output, 'png', [], [], this._cancellable, (_source, result) => {
            try {
                GdkPixbuf.Pixbuf.save_to_stream_finish(result);
                output.close(null);
                if (this._serial === serial && this._selections.includes(item))
                    item.bytes = output.steal_as_bytes();
            } catch (error) {
                if (this._serial === serial)
                    console.warn(`Glint crop: ${error.message}`);
            } finally {
                if (!output.is_closed())
                    output.close(null);
            }
        });
    }

    _thumbnail(item, index) {
        const scale = this._scale;
        const thumb = stable(new St.Widget({reactive: true, track_hover: true,
            width: 80 * scale, height: 80 * scale, style_class: `${PREFIX}-thumbnail`}));
        thumb.add_child(this._image(item.pixbuf, Math.round(78 * scale), Math.round(78 * scale), Math.round(15 * scale)));
        const remove = this._button('window-close-symbolic', 'Remove selection', () => {
            this._selections = this._selections.filter(selection => selection !== item);
            this._selectionDim = this._selections.length > 1 || this._selectionDim;
            this._refreshPrompt();
        }, `${PREFIX}-remove`);
        remove.child.icon_size = 18;
        remove.set_position(60 * scale, 0);
        remove.opacity = 0;
        thumb.add_child(remove);
        thumb.connect('notify::hover', () => remove.opacity = thumb.hover ? 255 : 0);
        remove.connect('key-focus-in', () => remove.opacity = 255);
        remove.connect('key-focus-out', () => remove.opacity = thumb.hover ? 255 : 0);
        thumb.opacity = 0;
        pointerEase(thumb, {opacity: 255, duration: 150, delay: Math.min(index * 50, 150)});
        return thumb;
    }

    _hidePrompt(duration) {
        if (!this._prompt?.visible || this._promptHiding)
            return;
        this._promptHiding = true;
        this._prompt.remove_all_transitions();
        pointerEase(this._prompt, {opacity: 0, duration, onComplete: () => {
            this._promptHiding = false;
            if (this._adding || this._drag?.moved) {
                this._prompt?.hide();
                this._movePointer(...global.get_pointer());
            }
        }});
    }

    _startAdding() {
        if (this._selections.length >= MAX_SELECTIONS || this._adding)
            return;
        this._sending?.cancel();
        this._sending = null;
        this._adding = true;
        this._hidePrompt(50);
        this._showFan();
        this._syncScrim();
        this._root.grab_key_focus();
    }

    _showFan() {
        this._setHintVisible(false);
        if (!this._fan) {
            this._fan = stable(new St.Widget({width: 72 * this._scale, height: 60 * this._scale}));
            this._root.add_child(this._fan);
            this._raiseSparkle();
        }
        this._fan.remove_all_transitions();
        stableTree(this._fan);
        this._fan.destroy_all_children();
        const items = this._selections.slice(-3).reverse();
        for (let i = items.length - 1; i >= 0; i--) {
            const size = [48, 44, 40][i] * this._scale;
            const radius = [10.5, 9, 8.5][i] * this._scale;
            const thumb = this._image(items[i].pixbuf, Math.round(size), Math.round(size), Math.round(radius));
            thumb.set_pivot_point(0.5, 0.5);
            const offset = items.length === 1 ? 0 : [-16, 0, 16][i];
            thumb.set_position((72 * this._scale - size) / 2 + offset * this._scale, [0, 1, 4][i] * this._scale);
            thumb.rotation_angle_z = items.length === 1 ? 0 : [-8, 0, 8][i];
            this._fan.add_child(thumb);
        }
        this._fan.set_pivot_point(0.5, 0.5);
        this._fan.opacity = 0;
        this._fan.set_scale(0.9, 0.9);
        this._fan.show();
        this._movePointer(...global.get_pointer());
        pointerEase(this._fan, {opacity: 255, scale_x: 1, scale_y: 1, duration: 100});
    }

    _hideFan() {
        const finish = () => {
            if (this._adding)
                return;
            this._fan?.hide();
            if (!this._selections.length && !this._setup)
                this._setHintVisible(true);
        };
        if (this._fan?.visible)
            pointerEase(this._fan, {opacity: 0, scale_x: 0.9, scale_y: 0.9, duration: 100,
                onComplete: finish});
        else
            finish();
    }

    _collapse() {
        this._draft = {selections: [...this._selections], text: this._entry.get_text(),
            anchor: this._anchor, dim: this._selectionDim};
        this.close(true, true, true);
    }

    get _selectionRings() {
        return [...this._actorsBySelection.values()].map(({ring}) => ring);
    }

    _syncSelectionRings() {
        for (const [item, {ring, cutout, hairline}] of this._actorsBySelection) {
            if (!this._selections.includes(item)) {
                ring.destroy();
                cutout.destroy();
                hairline.destroy();
                this._actorsBySelection.delete(item);
            }
        }
        const pad = 8 * this._scale;
        const outset = ENERGY_OUTSET * this._scale;
        const hairlineOutset = 2 * this._scale;
        const radius = 12;
        let below = this._selectionRings.at(-1) ?? this._hover;
        for (const item of this._selections) {
            if (this._actorsBySelection.has(item))
                continue;
            const {x, y, width, height} = paddedRect(item.rect, pad);
            const left = x - this._monitor.x, top = y - this._monitor.y;
            const ring = stable(new St.Widget({x: left, y: top, width, height}));
            const cutout = captureClone(this._background, this._background.content, this._captureScale, this._scale);
            // Opaque cutouts must paint below every confirmed selection light.
            cutout.actor.set_position(left, top);
            cutout.actor.set_size(width, height);
            cutout.effect.setRect(x, y, width, height);
            this._selectionCutouts.add_child(cutout.actor);
            const light = stable(new St.Widget({x: -outset, y: -outset,
                width: width + 2 * outset, height: height + 2 * outset}));
            ring.add_child(light);
            const glow = this._addEnergy(light, {kind: 'selected', x: outset, y: outset, width, height, radius, band: true});
            this._root.insert_child_above(ring, below);
            below = ring;
            // Composite the dark outlines after every glow, including newer selections.
            const hairline = stable(new St.Widget({x: left - hairlineOutset, y: top - hairlineOutset,
                width: width + 2 * hairlineOutset, height: height + 2 * hairlineOutset}));
            this._selectionHairlines.add_child(hairline);
            this._addEnergy(hairline, {x: hairlineOutset, y: hairlineOutset, width, height,
                radius, depth: radius, band: true, hairline: true}, glow.state);
            this._actorsBySelection.set(item, {ring, cutout: cutout.actor, hairline});
        }
    }

    _refreshPrompt(draftText = null) {
        this._cancelChipWait();
        for (const item of this._classifications.keys()) {
            if (!this._selections.includes(item))
                this._classifications.delete(item);
        }
        this._buildPrompt();
        if (draftText !== null) {
            this._entry.set_text(draftText);
            this._entry.clutter_text.set_selection(-1, -1);
        }
        this._setHintVisible(false);
        this._hover.hide();
        stableTree(this._thumbnails);
        this._thumbnails.destroy_all_children();
        for (const [index, item] of this._selections.entries())
            this._thumbnails.add_child(this._thumbnail(item, index));
        const add = new St.Button({accessible_name: 'Add selection', style_class: `${PREFIX}-add-tile`,
            can_focus: this._selections.length < MAX_SELECTIONS, reactive: this._selections.length < MAX_SELECTIONS,
            width: 80 * this._scale, height: 80 * this._scale,
            child: new PointerDrawing('add', 80, this._scale)});
        add.connect('clicked', () => this._startAdding());
        this._thumbnails.add_child(add);
        this._syncSelectionRings();
        stableTree(this._chips);
        this._chips.destroy_all_children();
        const labels = chipLabels(null, this._provider.id, this._selections.length);
        if (this._selections.length) {
            for (const label of labels) {
                const chip = new St.Button({style_class: `${PREFIX}-chip`, accessible_name: label,
                    reactive: false, can_focus: false, x_align: Clutter.ActorAlign.START});
                const row = stable(new St.BoxLayout({style_class: `${PREFIX}-chip-content`}));
                row.add_child(new St.Icon({
                    gicon: Gio.icon_new_for_string(`${this._extension.path}/icons/magic-pointer-chip-symbolic.svg`),
                    icon_size: 20, y_align: Clutter.ActorAlign.CENTER}));
                const text = new St.Label({text: label, y_align: Clutter.ActorAlign.CENTER});
                text.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                row.add_child(text);
                chip.child = row;
                chip.connect('clicked', () => this._send(text.text));
                chip.set_pivot_point(0, 0.5);
                chip.set_scale(0.25, 0.25);
                chip.opacity = 0;
                this._chips.add_child(chip);
            }
        }
        if (this._selections.length) {
            const item = this._selections.length === 1 ? this._selections[0] : null;
            this._chipWait = {item};
            if (item && item.category !== undefined) {
                this._revealChips(item.category);
            } else if (!item || item.serial !== this._serial ||
                this._settings.get_string('magic-pointer-vision-device') === 'off' ||
                this._visionUnavailable || !this._visionHelper) {
                this._revealChips();
            } else {
                this._chipTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
                    this._chipTimeout = 0;
                    this._revealChips();
                    return GLib.SOURCE_REMOVE;
                });
                this._classifySelection();
            }
        }
        this._prompt.remove_all_transitions();
        this._promptHiding = false;
        this._prompt.opacity = 0;
        this._prompt.show();
        this._queuePromptLayout();
        pointerEase(this._prompt, {opacity: 255, duration: 150});
        this._syncScrim();
        stableTree(this._prompt);
        this._entry.grab_key_focus();
    }

    _cancelChipWait() {
        if (this._chipTimeout)
            GLib.source_remove(this._chipTimeout);
        this._chipTimeout = 0;
        this._chipWait = null;
    }

    _labelChips(category) {
        const labels = chipLabels(category, this._provider.id, this._selections.length);
        for (const [index, chip] of this._chips.get_children().entries()) {
            chip.child.get_last_child().text = labels[index];
            chip.accessible_name = labels[index];
        }
    }

    _revealChips(category = null) {
        const waiting = this._chipWait;
        this._cancelChipWait();
        if (!waiting || !this._root || this._tearingDown)
            return;
        this._chipCategory = category;
        this._labelChips(category);
        for (const chip of this._chips.get_children()) {
            chip.reactive = chip.can_focus = true;
            pointerEase(chip, {scale_x: 1, scale_y: 1, duration: 150}, true);
            pointerEase(chip, {opacity: 255, duration: 50}, true);
        }
    }

    _classifySelection() {
        const item = this._selections.length === 1 ? this._selections[0] : null;
        // A restored draft's pixels come from an earlier capture than the helper holds.
        if (!this._root || !item || item.serial !== this._visionCaptureId || !this._visionEncoded ||
            !this._visionHelper?.ready || item.category !== undefined ||
            this._classifications.get(item)?.id === this._visionCaptureId)
            return;
        const id = this._visionCaptureId;
        const key = ++this._chipKey;
        this._classifications.set(item, {id, key});
        const {x, y, width, height} = item.rect;
        this._writeVision(this._visionHelper, {op: 'classify', id, key,
            x: x - this._monitor.x, y: y - this._monitor.y, width, height});
    }

    _queuePromptLayout() {
        if (!this._prompt?.visible || this._tearingDown || this._promptLayoutLater)
            return;
        this._promptLayoutLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._promptLayoutLater = 0;
            if (this._prompt?.visible && !this._promptHiding) {
                // Keep the unrounded line height so rounding does not accumulate over five lines.
                const text = this._entry.clutter_text;
                const layout = text.get_layout().copy();
                layout.set_width(-1);
                const [, lineHeight] = layout.get_size();
                this._entryScroll.setHeightCap(promptHeightCap(lineHeight / (Pango.SCALE * text.get_resource_scale())));
                this._positionPrompt();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _queuePromptCursor() {
        if (!this._prompt?.visible || this._tearingDown || this._promptCursorLater)
            return;
        this._promptCursorLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._promptCursorLater = 0;
            if (this._prompt?.visible && !this._promptHiding) {
                const text = this._entry.clutter_text;
                const adjustment = this._entryScroll.vadjustment;
                if (!text.has_allocation() || adjustment.upper <= adjustment.page_size)
                    return GLib.SOURCE_REMOVE;
                // Find the full line around the caret, whose rectangle is inset by Clutter.
                const cursor = text.get_cursor_rect();
                const units = Pango.SCALE * text.get_resource_scale();
                const cursorY = (cursor.get_y() + cursor.get_height() / 2) * units;
                const offset = this._entry.allocation.y1 + text.allocation.y1;
                const lines = text.get_layout().get_iter();
                do {
                    const [top, bottom] = lines.get_line_yrange();
                    if (cursorY < bottom) {
                        adjustment.clamp_page(Math.floor(offset + top / units), Math.ceil(offset + bottom / units));
                        break;
                    }
                } while (lines.next_line());
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _positionPrompt() {
        const scale = this._scale;
        const margin = 16 * scale;
        const width = Math.min(this._monitor.width - margin * 2,
            Math.max(241, Math.min(560, this._selections.length ? 320 + (this._selections.length - 1) * 92 : 241)) * scale);
        this._prompt.width = width;
        const [, preferredHeight] = this._prompt.get_preferred_height(width);
        const height = Math.ceil(preferredHeight);
        const point = this._anchor ?? this._point ?? this._monitor;
        const selected = this._selections.length > 0;
        const dx = (selected ? 20 : 10) * scale, dy = (selected ? 26 : 16) * scale;
        const x = Math.max(margin, Math.min(point.x - this._monitor.x + dx, this._monitor.width - width - margin));
        const below = point.y - this._monitor.y + dy;
        const bottom = this._monitor.height - margin;
        this._promptAbove ??= below + height > bottom;
        const y = this._promptAbove ? below - 2 * dy - height : below;
        this._prompt.set_position(Math.round(x), Math.round(Math.max(margin, Math.min(y, bottom - height))));
        this._movePointer(...global.get_pointer());
    }

    _prepareSetup(content, captureScale) {
        if (this._setup)
            return;
        this._setupFlow = new MagicPointerSetup(this._settings, this._monitor, this._scale, (done, reset) => {
            this._setup = this._setupFlow = null;
            if (done || reset) {
                this._setupResume = null;
                this._setupSource?.destroy();
            }
            if (this._closing)
                return;
            if (!done) {
                this.close();
                return;
            }
            // Setup only paints the texture. Read its pixels when selection
            // becomes available, after the first frame without the setup card.
            this._queueCapture(content, captureScale);
            this._startPointerTracking();
            if (this._selections.length) {
                this._refreshPrompt();
            } else {
                this._setHintVisible(true);
                this._root.grab_key_focus();
                const [x, y] = global.get_pointer();
                this._hoverAt(x, y);
            }
        }, () => this._extension.openPreferences(), provider => this._signInSetup(provider));
        this._syncScrim();
        this._setupFlow.prepare(this._root);
        this._setup = this._setupFlow.actor;
        if (this._sparkle) {
            // Wait for the card allocation before checking whether it covers
            // the pointer. Reading its height here would measure the cold layout.
            this._setup.connectObject('notify::allocation', () => {
                this._sparkleLater ||= global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                    this._sparkleLater = 0;
                    this._movePointer(...global.get_pointer());
                    return GLib.SOURCE_REMOVE;
                });
            }, this);
        }
        this._raiseSparkle();
        this._hover.hide();
        this._setHintVisible(false);
    }

    _showSetup() {
        if (!this._setupFlow.show(this._setupResume ?? 0))
            return false;
        this._root.opacity = 255;
        // The sparkle stayed hidden while the root was invisible.
        this._movePointer(...global.get_pointer());
        return true;
    }

    _signInSetup(provider) {
        if (!provider.webUrl)
            return;
        this._setupResume = 3;
        this._setupSource?.destroy();
        const source = new MessageTray.Source({title: 'Glint', iconName: 'input-mouse-symbolic'});
        this._setupSource = source;
        source.connectObject('destroy', () => {
            if (this._setupSource === source)
                this._setupSource = null;
        }, this);
        Main.messageTray.add(source);
        const notification = new MessageTray.Notification({source,
            title: 'Finish setting up Glint',
            body: `Sign in to ${provider.name} in the new window, then press Super + G.`});
        notification.addAction('Continue setup', () => {
            if (!this._disposed)
                this._onActivate();
        });
        source.addNotification(notification);
        const request = {provider: provider.id, url: provider.webUrl, signIn: true};
        this._launchWeb(request).catch(error => {
            if (!this._disposed)
                this._signInFailed(request, error.message);
        });
    }

    _signInFailed(request, message) {
        const provider = ASSISTANTS.find(assistant => assistant.id === request.provider);
        Main.notifyError('Glint', `Couldn't open ${provider.name}: ${message}`);
    }

    async _send(question = null) {
        if (this._sending || this._setup || !this._selections.length)
            return;
        const text = question ?? (this._entry.get_text().trim() || 'What is selected?');
        const pending = this._sending = new Gio.Cancellable();
        try {
            const request = await this._webRequest(this._provider, text, pending);
            if (pending.is_cancelled()) {
                removeSelections(request.images);
                return;
            }
            this.close();
            await this._launchWeb(request);
        } catch (error) {
            if (!pending.is_cancelled() && this._root) {
                this.close();
                Main.notifyError('Glint', error.message);
            }
        } finally {
            if (this._sending === pending)
                this._sending = null;
        }
    }

    _textRequest(provider, text, images = []) {
        if (provider.id === 'local')
            return {provider: provider.id, text, images};
        return {provider: provider.id, url: provider.webUrl, text, images};
    }

    async _webRequest(provider, text, cancellable) {
        if (!await this._capturePromise || cancellable.is_cancelled())
            throw new Gio.IOErrorEnum({code: Gio.IOErrorEnum.CANCELLED, message: 'Capture canceled'});
        const directory = Gio.File.new_for_path(`${GLib.get_user_runtime_dir()}/andromeda`);
        try {
            directory.make_directory_with_parents(cancellable);
        } catch (error) {
            if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
                throw error;
        }
        directory.set_attribute_uint32('unix::mode', 0o700, Gio.FileQueryInfoFlags.NONE, cancellable);
        const cutoff = GLib.get_real_time() / GLib.USEC_PER_SEC - 10 * 60;
        const entries = directory.enumerate_children('standard::name,time::modified',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, cancellable);
        try {
            let info;
            while ((info = entries.next_file(cancellable))) {
                if (/^magic-pointer-.*\.png$/.test(info.get_name()) &&
                    info.get_attribute_uint64('time::modified') < cutoff)
                    directory.get_child(info.get_name()).delete(cancellable);
            }
        } finally {
            entries.close(null);
        }
        const images = [];
        try {
            const selections = provider.id === 'local' ? this._selections.slice(0, LOCAL_IMAGE_LIMIT) : this._selections;
            for (const item of selections) {
                const file = directory.get_child(`magic-pointer-${GLib.uuid_string_random()}.png`);
                const output = file.create(Gio.FileCreateFlags.PRIVATE, cancellable);
                images.push(file.get_path());
                try {
                    await new Promise((resolve, reject) => item.pixbuf.save_to_streamv_async(
                        output, 'png', [], [], cancellable, (_source, result) => {
                            try {
                                GdkPixbuf.Pixbuf.save_to_stream_finish(result);
                                resolve();
                            } catch (error) {
                                reject(error);
                            }
                        }));
                } finally {
                    output.close(null);
                }
            }
            return this._textRequest(provider, text, images);
        } catch (error) {
            for (const path of images)
                Gio.File.new_for_path(path).delete(null);
            throw error;
        }
    }

    _webWindowRect(monitor = this._monitor, local = false) {
        const area = global.workspace_manager.get_active_workspace().get_work_area_for_monitor(monitor.index);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const margin = 16 * scale;
        const [defaultWidth, defaultHeight] = local ? [420, 560] : [640, 845];
        const ratio = Math.min(scale, area.height * 0.9 / defaultHeight, (area.width - 2 * margin) / defaultWidth);
        const width = Math.round(defaultWidth * ratio), height = Math.round(defaultHeight * ratio);
        return {x: Math.round(area.x + area.width - width - margin),
            y: Math.round(area.y + area.height - height - margin), width, height};
    }

    _spawnWebHelper(engine, url, placement = null, scope = null) {
        const launcher = new Gio.SubprocessLauncher({flags:
            Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE});
        const script = engine === 'webkit' ? 'web' : engine;
        const command = ['gjs', '-m', `${this._extension.path}/magic-pointer-${script}.js`];
        if (engine === 'chromium') {
            const {width, height} = placement ?? this._webWindowRect();
            command.push(url, `--window-size=${width},${height}`);
        }
        try {
            return launcher.spawnv(scopedCommand(command,
                {memoryHigh: '3G', memoryMax: '4G', swapMax: '1G', unit: scope}));
        } finally {
            launcher.close();
        }
    }

    _startWebHelper(engine, url, placement) {
        const slot = engine === 'local' ? '_localHelper' : '_webHelper';
        const current = this[slot];
        if (current?.engine === engine && !current.stopped && !current.exited)
            return current;
        if (current)
            this._stopWebHelper(current);
        const scope = `andromeda-glint-${GLib.uuid_string_random()}.scope`;
        const process = this._spawnWebHelper(engine, url, placement, scope);
        const helper = {process, scope, processPid: Number(process.get_identifier()), engine,
            requests: new Map(), cancellable: new Gio.Cancellable(),
            input: new Gio.DataInputStream({base_stream: process.get_stdout_pipe()}),
            output: process.get_stdin_pipe()};
        this[slot] = helper;
        helper.ready = new Promise(resolve => {
            helper.resolveReady = ready => {
                if (helper.readyTimeout)
                    GLib.source_remove(helper.readyTimeout);
                helper.readyTimeout = 0;
                helper.resolveReady = null;
                resolve(ready);
            };
            helper.readyTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10000, () => {
                helper.readyTimeout = 0;
                helper.resolveReady(false);
                return GLib.SOURCE_REMOVE;
            });
        });
        this._readWebHelper(helper);
        process.wait_async(null, (source, result) => {
            try {
                source.wait_finish(result);
            } catch (error) {
                // disable() terminates the child.
            }
            helper.exited = true;
            // Drain stdout through EOF, including a final failed report.
            this._closeHelperStreams(helper);
        });
        return helper;
    }

    _readWebHelper(helper) {
        const local = helper.engine === 'local';
        helper.reading = true;
        // Drain any selection paths the local window sent just before shutdown.
        helper.input.read_line_async(GLib.PRIORITY_DEFAULT, local ? null : helper.cancellable, (stream, result) => {
            helper.reading = false;
            let eof = false;
            try {
                const [line] = stream.read_line_finish_utf8(result);
                eof = line === null;
                const stopping = helper.stopped || this._disposed;
                if (!eof && stopping && local) {
                    const message = JSON.parse(line);
                    if (message.stage === 'ask-instead')
                        this._askInstead(helper, message);
                } else if (!eof && !stopping) {
                    const message = JSON.parse(line);
                    if (helper.resolveReady) {
                        if (helper.engine === 'chromium' && message.engine === 'chromium' &&
                            Number.isInteger(message.pid) && message.pid > 0) {
                            helper.pid = message.pid;
                            helper.flatpak = Boolean(message.flatpak);
                            helper.available = true;
                            this._chromiumStartFailures = 0;
                            helper.resolveReady(true);
                        } else if (helper.engine === 'local' && message.engine === 'local' ||
                            helper.engine === 'webkit' && message.webkit === true) {
                            helper.available = true;
                            helper.resolveReady(true);
                        } else if (message.engine === null || message.webkit === false) {
                            if (helper.engine === 'chromium') {
                                if (message.reason === 'not-found') {
                                    this._chromiumUnavailable = true;
                                } else if (message.reason === 'start-failed') {
                                    this._chromiumStartFailures = (this._chromiumStartFailures ?? 0) + 1;
                                    if (this._chromiumStartFailures >= 3 && !this._chromiumUnavailable) {
                                        this._chromiumUnavailable = true;
                                        console.warn('Glint: Chromium failed to start three times; using WebKit for this session');
                                    }
                                }
                            }
                            helper.resolveReady(false);
                        }
                    }
                    if (helper.engine === 'local' && message.stage === 'ask-instead') {
                        this._askInstead(helper, message);
                    } else if (helper.engine === 'local' && message.stage === 'settings') {
                        if (isUserSession(Main.sessionMode)) {
                            this._settings.set_string('prefs-initial-page', 'glint');
                            this._extension.openPreferences();
                        }
                    } else if (message.stage === 'icon') {
                        if (helper.engine === 'chromium' && WEB_ASSISTANTS.some(provider => provider.id === message.provider))
                            this._onIcon?.();
                    } else {
                        const pending = helper.requests.get(message.handoff);
                        if (helper.engine === 'chromium') {
                            for (const watch of this._webPlacements?.values() ?? []) {
                                if (watch.helper !== helper)
                                    continue;
                                if (message.stage === 'startup')
                                    watch.startup(message.title);
                                else if (watch.provider === message.provider) {
                                    if (message.stage === 'page' && pending?.request.provider === message.provider)
                                        watch.page(message.title);
                                    else if (message.stage === 'title')
                                        watch.title(message.title);
                                }
                            }
                        }
                        if (message.stage === 'accepted' && pending) {
                            pending.request._acknowledge?.('web-started');
                        } else if (['sent', 'opened', 'cancelled'].includes(message.stage) && pending) {
                            helper.requests.delete(message.handoff);
                            pending.handled = true;
                            pending.request._acknowledge?.(message.stage === 'cancelled' ? 'web-failed' : 'web-started');
                            removeSelections(pending.request.images ?? []);
                        } else if (message.stage === 'failed' && pending) {
                            helper.requests.delete(message.handoff);
                            pending.handled = true;
                            const reason = handoffFailureReason(message.reason);
                            console.warn(`Glint: ${pending.request.provider} hand-off failed: ${reason}`);
                            if (helper.engine === 'chromium' && reason === 'browser-closed' &&
                                !pending.retried) {
                                // Collect only the helper's explicit failures, in report order.
                                // Drain through EOF so all retries share the next helper.
                                helper.retries ??= [];
                                helper.retries.push(pending.request);
                            } else if (pending.request.signIn) {
                                this._signInFailed(pending.request, reason);
                            } else if (helper.engine === 'local') {
                                removeSelections(pending.request.images);
                                Main.notifyError('Glint', "Couldn't open the local model window");
                            } else {
                                pending.request._acknowledge?.('web-failed');
                                this._webAttachmentFailed(message.image);
                                removeSelections(pending.request.images);
                            }
                        }
                    }
                }
            } catch (error) {
                if (!helper.stopped)
                    console.warn(`Glint ${local ? 'local window' : 'website'}: ${error.message}`);
                eof = true;
            }
            if (eof && (this._webHelper === helper || this._localHelper === helper)) {
                const retries = helper.retries?.splice(0) ?? [];
                // A running browser's silent exit is not an attachment failure.
                // Cancellation of an in-flight write must not launch the URI fallback.
                for (const pending of helper.requests.values()) {
                    if (pending.request.signIn && helper.available) {
                        this._signInFailed(pending.request, 'browser-closed');
                        pending.handled = true;
                    } else if (helper.engine === 'chromium' && helper.pid) {
                        pending.handled = true;
                    }
                }
                // Startup can end before readiness. The sender still owns the
                // current selection while choosing another engine.
                const keep = !helper.available && !this._disposed ? helper.requests.values().next().value?.request : null;
                this._stopWebHelper(helper, keep);
                for (const request of retries) {
                    if (this._disposed) {
                        removeSelections(request.images ?? []);
                        request._acknowledge?.('web-failed');
                    } else {
                        this._launchWeb(request, true);
                    }
                }
            }
            if (!eof && (local || !helper.stopped))
                this._readWebHelper(helper);
            if (helper.stopped)
                this._closeHelperStreams(helper);
        });
    }

    _askInstead(helper, {provider: providerId, text, images, id}) {
        let acknowledged = false;
        const acknowledge = stage => {
            if (acknowledged || helper.stopped)
                return;
            acknowledged = true;
            // Serialize this reply with requests to the local window.
            this._webLaunch = this._webLaunch.then(() => {
                if (!helper.stopped)
                    return this._writeWebHelper(helper, {stage, id});
            }).catch(error => console.warn(`Glint local window: ${error.message}`));
        };
        const provider = WEB_ASSISTANTS.find(item => item.id === providerId);
        if (helper.stopped || this._disposed || !Array.isArray(images) || !provider || typeof text !== 'string' ||
            images.length > LOCAL_IMAGE_LIMIT || !isUserSession(Main.sessionMode)) {
            if (Array.isArray(images))
                removeSelections(images);
            acknowledge('web-failed');
            return;
        }
        try {
            for (const path of images)
                selectionFile(path);
        } catch (error) {
            removeSelections(images);
            console.warn(`Glint selection: ${error.message}`);
            acknowledge('web-failed');
            return;
        }
        const request = this._textRequest(provider, text, images);
        request._acknowledge = acknowledge;
        this._launchWeb(request);
    }

    _webAttachmentFailed(image) {
        if (image) {
            try {
                const [ok, bytes] = GLib.file_get_contents(image);
                if (ok)
                    St.Clipboard.get_default().set_content(St.ClipboardType.CLIPBOARD, 'image/png', bytes);
            } catch (error) {
                console.warn(`Glint clipboard: ${error.message}`);
            }
        }
        Main.notify('Glint', "Couldn't attach your selection automatically. It's copied: press Ctrl+V.");
    }

    _launchWeb(request, retried = false) {
        const monitor = this._monitor;
        // A second activation can arrive while the first browser is still starting.
        const launch = (this._webLaunch ?? Promise.resolve()).then(() => {
            if (!retried && !request.placement && !this._disposed)
                request.placement = {monitor: monitor.index, ...this._webWindowRect(monitor, request.provider === 'local')};
            return this._sendWeb(request, retried);
        });
        this._webLaunch = launch.catch(() => {
            removeSelections(request.images ?? []);
            request._acknowledge?.('web-failed');
        });
        return launch;
    }

    _writeWebHelper(helper, message) {
        return new Promise((resolve, reject) => {
            const bytes = new TextEncoder().encode(`${JSON.stringify(message)}\n`);
            helper.writing = true;
            helper.output.write_all_async(bytes, GLib.PRIORITY_DEFAULT, helper.cancellable, (stream, result) => {
                helper.writing = false;
                try {
                    stream.write_all_finish(result);
                    resolve();
                } catch (error) {
                    reject(error);
                } finally {
                    this._closeHelperStreams(helper);
                }
            });
        });
    }

    async _sendWeb(request, retried = false) {
        let attempt = null;
        let helper = null;
        const local = request.provider === 'local';
        try {
            if (local && !isUserSession(Main.sessionMode))
                return;
            if (this._disposed || request._cancelled?.())
                return;
            if (!retried)
                request.handoff = ++this._webHandoff;
            if (!local && !retried && !request.signIn)
                request.clipboardText = await this._readClipboardText();
            if (this._disposed || request._cancelled?.())
                return;
            const choice = this._settings.get_string('magic-pointer-web-engine');
            // In auto, retry Chromium only after the fallback helper has exited.
            const webkit = this._webHelper?.engine === 'webkit' &&
                !this._webHelper.stopped && !this._webHelper.exited;
            let engine = local ? 'local' : choice === 'webkit' || (choice === 'auto' && (this._chromiumUnavailable || webkit))
                ? 'webkit' : 'chromium';
            const provider = ASSISTANTS.find(assistant => assistant.id === request.provider);
            let writing;
            while (true) {
                if (engine === 'webkit' && this._webUnavailable)
                    throw new Error('WebKit is unavailable');
                try {
                    helper = this._startWebHelper(engine, request.url, request.placement);
                    attempt = {request, retried};
                    helper.requests.set(request.handoff, attempt);
                    // Send before yielding for readiness: the initial --app window must
                    // also be created after this hand-off's watch starts.
                    this._watchWebWindow(provider, helper, request.url, request.placement, request._mapped);
                    writing = this._writeWebHelper(helper, request);
                    // A helper that never reads stdin can fill the pipe. Its readiness
                    // timeout must still cancel that write and allow the fallback.
                    writing.catch(() => {});
                    const ready = await helper.ready;
                    if (this._disposed || attempt.handled)
                        return;
                    if (ready && !helper.stopped)
                        break;
                } catch (error) {
                    if (this._disposed || attempt?.handled)
                        return;
                    if (engine !== 'chromium' || choice !== 'auto')
                        throw error;
                }
                if (helper)
                    this._stopWebHelper(helper, request);
                if (this._disposed)
                    return;
                if (engine === 'chromium' && choice === 'auto') {
                    engine = 'webkit';
                } else {
                    if (engine === 'webkit')
                        this._webUnavailable = true;
                    throw new Error(`${engine} is unavailable`);
                }
            }
            await writing;
        } catch (error) {
            if (attempt?.handled)
                return;
            if (helper)
                this._stopWebHelper(helper);
            if (this._disposed || request._cancelled?.())
                return;
            if (request.signIn) {
                this._signInFailed(request, error.message);
                return;
            }
            if (local) {
                console.warn(`Glint local window: ${error.message}`);
                Main.notifyError('Glint', "Couldn't open the local model window");
                return;
            }
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, request.text);
            Main.notify('Glint', 'Paste your selection with Ctrl+V');
            const context = global.create_app_launch_context(global.get_current_time(), -1);
            Gio.AppInfo.launch_default_for_uri_async(request.url, context, null, (_source, result) => {
                try {
                    Gio.AppInfo.launch_default_for_uri_finish(result);
                    request._mapped?.();
                } catch (launchError) {
                    Main.notifyError('Glint', launchError.message);
                }
            });
        } finally {
            if (!attempt?.handled && !helper?.requests.has(request.handoff)) {
                removeSelections(request.images ?? []);
                request._acknowledge?.('web-failed');
            }
        }
    }

    _readClipboardText() {
        return new Promise(resolve => {
            this._clipboardReads ??= new Set();
            let timeout = 0;
            const finish = text => {
                if (!this._clipboardReads.delete(finish))
                    return;
                if (timeout)
                    GLib.source_remove(timeout);
                resolve(typeof text === 'string' ? text : null);
            };
            this._clipboardReads.add(finish);
            timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
                timeout = 0;
                finish(null);
                return GLib.SOURCE_REMOVE;
            });
            try {
                St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_clipboard, text) => finish(text));
            } catch {
                finish(null);
            }
        });
    }

    _watchWebWindow(provider, helper, url = provider.webUrl, placement = null, onMapped = null) {
        // Overlapping sends still wait for the same provider window.
        if (this._webPlacements?.get(provider.id)?.helper === helper) {
            if (onMapped)
                this._webPlacements.get(provider.id).mappedCallbacks.push(onMapped);
            return;
        }
        this._stopWebPlacement(provider.id);
        this._webPlacements ??= new Map();
        const monitor = {index: placement?.monitor ?? this._monitor.index};
        placement ??= this._webWindowRect(monitor, helper.engine === 'local');
        const chromium = helper.engine === 'chromium';
        this._chromiumWindows ??= new Map();
        this._webReservations ??= new Set();
        helper.placementWindows ??= new WeakMap();
        const identify = window => !isHiddenPlayerWindow(window) && window.get_window_type() === Meta.WindowType.NORMAL &&
            !window.get_transient_for() && !this._webReservations.has(window) &&
            ![...this._chromiumWindows.values()].some(entry => entry.window === window) && (chromium
            ? helper.pid && window.get_pid() === helper.pid
            : helper.engine === 'local'
                ? window.get_gtk_application_id() === LOCAL_APPLICATION_ID && window.get_title() === 'Glint'
                : window.get_gtk_application_id() === 'org.gnome.Andromeda.MagicPointer.Web' &&
                    window.get_title() === `${provider.name} — Glint`);
        const existing = chromium ? this._chromiumWindows.get(provider.id)?.window
            : global.display.list_all_windows().find(identify);
        if (existing && !isHiddenPlayerWindow(existing)) {
            existing.unminimize();
            Main.activateWindow(existing);
            onMapped?.();
            return;
        }
        // Gtk.present() remaps a reused hidden window, which gets a new Meta.Window.
        const candidates = new Map();
        // Chromium uses the URL without its scheme until the document has a title.
        const placeholderTitle = (url ?? '').replace(/^https?:\/\//, '');
        const providerTitle = title => title && title !== placeholderTitle ? title : '';
        const watch = {monitor, helper, provider: provider.id, candidates,
            mappedCallbacks: onMapped ? [onMapped] : [],
            laters: new Set(), pageReady: !chromium, creationSerial: 0,
            providerTitle: '', startupTitles: new Set(), fallbackReady: false,
            page: title => {
                watch.providerTitle = providerTitle(title);
                if (!watch.pageReady) {
                    watch.pageReady = true;
                    stopAfter(60);
                    watch.fallback = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3000, () => {
                        watch.fallback = 0;
                        watch.fallbackReady = true;
                        checkCandidates();
                        return GLib.SOURCE_REMOVE;
                    });
                }
                checkCandidates();
            },
            title: title => {
                watch.providerTitle = providerTitle(title);
                checkCandidates();
            },
            startup: title => {
                watch.startupTitles.add(title ?? '');
                checkCandidates();
            }};
        this._webPlacements.set(provider.id, watch);
        const matchesTitle = (title, pageTitle) => title === pageTitle ||
            !!pageTitle && title.startsWith(`${pageTitle} - `);
        const place = (window, fallback = false) => {
            const candidate = candidates.get(window);
            if (!watch.pageReady || !candidate?.mapped || !candidate.early.ready || candidate.placed || !identify(window))
                return;
            if (chromium) {
                const title = window.get_title() ?? '';
                if ([...watch.startupTitles].some(startup => matchesTitle(title, startup)) ||
                    !fallback && (!title || !watch.providerTitle || !matchesTitle(title, watch.providerTitle)))
                    return;
            }
            // Reserve synchronously: other watches see this map/title event too,
            // before the later records the window in the provider map.
            if (watch.selected && watch.selected !== window)
                return;
            watch.selected = window;
            this._webReservations.add(window);
            candidate.placed = true;
            const later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                watch.laters.delete(later);
                // A remapped window can be unmanaged before this later runs; restacking it
                // then fails mutter's stack_position assertion.
                if (this._webPlacements.get(provider.id) !== watch || this._disposed ||
                    watch.selected !== window || !this._webReservations.has(window) || !candidates.has(window) ||
                    isHiddenPlayerWindow(window))
                    return GLib.SOURCE_REMOVE;
                if (chromium) {
                    const signal = window.connect('unmanaged', () => {
                        window.disconnect(signal);
                        this._chromiumWindows.delete(provider.id);
                        this._webReservations.delete(window);
                    });
                    this._chromiumWindows.set(provider.id, {window, signal, helper, placement: fallback ? 'fallback' : 'title'});
                }
                // Geometry was applied independently of page/title readiness.
                Main.activateWindow(window);
                for (const callback of watch.mappedCallbacks)
                    callback();
                this._stopWebPlacement(provider.id);
                return GLib.SOURCE_REMOVE;
            });
            watch.laters.add(later);
        };
        const checkCandidates = () => {
            // CDP attachment, window creation and map events can arrive in any order.
            const newest = [...candidates].sort((a, b) => b[1].created - a[1].created);
            for (const [window] of newest)
                place(window);
            if (chromium && !watch.selected && watch.fallbackReady)
                for (const [window] of newest)
                    place(window, true);
        };
        watch.check = checkCandidates;
        watch.created = global.display.connect('window-created', (_display, window) => {
            if (isHiddenPlayerWindow(window))
                return;
            const candidate = {created: ++watch.creationSerial, mapped: false, placed: false, signals: []};
            candidates.set(window, candidate);
            candidate.early = helper.placementWindows.get(window);
            if (!candidate.early) {
                candidate.early = new WebWindowPlacement(window, helper, monitor, placement, () => {
                    for (const other of this._webPlacements.values())
                        if (other.helper === helper)
                            other.check();
                });
                candidate.ownsEarly = true;
                helper.placementWindows.set(window, candidate.early);
                candidate.early.start();
            }
            for (const name of chromium ? ['notify::title'] : ['notify::gtk-application-id', 'notify::title'])
                candidate.signals.push(window.connect(name, checkCandidates));
            candidate.signals.push(window.connect('unmanaged', () => {
                if (candidate.ownsEarly)
                    candidate.early.stop(true);
                for (const id of candidate.signals)
                    window.disconnect(id);
                candidates.delete(window);
                if (watch.selected === window) {
                    this._webReservations.delete(window);
                    watch.selected = null;
                }
            }));
        });
        watch.map = global.window_manager.connect('map', (_wm, actor) => {
            const window = actor.meta_window;
            const candidate = candidates.get(window);
            if (candidate) {
                candidate.mapped = true;
                candidate.early.map(actor);
                checkCandidates();
            }
        });
        const stopAfter = seconds => {
            if (watch.timeout)
                GLib.source_remove(watch.timeout);
            watch.timeout = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
                watch.timeout = 0;
                this._stopWebPlacement(provider.id);
                return GLib.SOURCE_REMOVE;
            });
        };
        // Allow helper readiness and the full sign-in wait, then a minute to map.
        stopAfter(chromium ? 16 * 60 : 60);
    }

    _stopWebPlacement(provider = null) {
        if (provider === null) {
            for (const id of this._webPlacements?.keys() ?? [])
                this._stopWebPlacement(id);
            return;
        }
        const watch = this._webPlacements?.get(provider);
        this._webPlacements?.delete(provider);
        if (!watch)
            return;
        // A placed Chromium window keeps its reservation until unmanaged.
        if (watch.selected && this._chromiumWindows?.get(provider)?.window !== watch.selected)
            this._webReservations.delete(watch.selected);
        global.display.disconnect(watch.created);
        global.window_manager.disconnect(watch.map);
        if (watch.timeout)
            GLib.source_remove(watch.timeout);
        if (watch.fallback)
            GLib.source_remove(watch.fallback);
        for (const later of watch.laters)
            global.compositor.get_laters().remove(later);
        for (const [window, candidate] of watch.candidates) {
            if (candidate.ownsEarly) {
                const successor = [...this._webPlacements.values()].find(other =>
                    other.helper === watch.helper && other.candidates.get(window)?.early === candidate.early);
                if (successor)
                    successor.candidates.get(window).ownsEarly = true;
                else
                    candidate.early.stop();
            }
            for (const signal of candidate.signals)
                window.disconnect(signal);
        }
    }

    _stopWebHelper(helper = this._webHelper, keep = null) {
        if (!helper || helper.stopped)
            return;
        if (helper === this._localHelper)
            this._localHelper = null;
        else if (helper === this._webHelper)
            this._webHelper = null;
        try {
            helper.stopped = true;
            for (const {request} of helper.requests.values()) {
                if (request !== keep) {
                    removeSelections(request.images ?? []);
                    request._acknowledge?.('web-failed');
                }
            }
            helper.requests.clear();
            for (const request of helper.retries ?? []) {
                removeSelections(request.images ?? []);
                request._acknowledge?.('web-failed');
            }
            helper.retries = [];
            helper.resolveReady?.(false);
            helper.cancellable.cancel();
            // Closing stdin lets the Flatpak helper remove any staged drops.
            if (!helper.exited && !helper.flatpak)
                helper.process.force_exit();
            this._closeHelperStreams(helper);
        } finally {
            for (const [provider, watch] of this._webPlacements ?? []) {
                if (watch.helper === helper)
                    this._stopWebPlacement(provider);
            }
            for (const [provider, entry] of this._chromiumWindows ?? []) {
                if (entry.helper !== helper)
                    continue;
                entry.window.disconnect(entry.signal);
                this._chromiumWindows.delete(provider);
                this._webReservations.delete(entry.window);
            }
        }
    }

    destroy() {
        this._disposed = true;
        this._visionStatusCancellable?.cancel();
        this._visionStatusCancellable = null;
        this._setupResume = null;
        this._setupSource?.destroy();
        for (const finish of this._clipboardReads ?? [])
            finish(null);
        try {
            this.close(false);
        } finally {
            try {
                this._stopWebHelper();
                if (this._localHelper)
                    this._stopWebHelper(this._localHelper);
            } finally {
                this._stopVision();
            }
        }
    }

    _spawnVisionHelper() {
        const launcher = new Gio.SubprocessLauncher({flags:
            Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE});
        try {
            return launcher.spawnv(scopedCommand(visionCommand(this._extension.path, this._settings),
                {memoryMax: '4G', swapMax: '1G'}));
        } finally {
            launcher.close();
        }
    }

    _beginVision() {
        // Setup cannot select anything. Pixel completion must not start a Python
        // helper (or encode its capture) just after the setup panel's first paint.
        if (!this._root || this._disposed || this._setupFlow)
            return;
        if (this._visionIdleTimeout)
            GLib.source_remove(this._visionIdleTimeout);
        this._visionIdleTimeout = 0;
        const command = JSON.stringify(visionCommand(this._extension.path, this._settings));
        if (this._visionCommand !== command) {
            this._stopVision();
            this._visionUnavailable = false;
            this._visionMissing = false;
            this._visionCommand = command;
        }
        if (this._visionUnavailable ||
            this._settings.get_string('magic-pointer-vision-device') === 'off')
            return;
        if (!this._visionHelper) {
            try {
                const process = this._spawnVisionHelper();
                const helper = {process, command, cancellable: new Gio.Cancellable(),
                    input: new Gio.DataInputStream({base_stream: process.get_stdout_pipe()}),
                    output: process.get_stdin_pipe()};
                this._visionHelper = helper;
                this._visionTimeout = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 240, () => {
                    this._visionTimeout = 0;
                    this._visionFailed(helper, 'Vision startup timed out');
                    return GLib.SOURCE_REMOVE;
                });
                this._readVision(helper);
                process.wait_async(null, (source, result) => {
                    try {
                        source.wait_finish(result);
                    } catch (error) {
                        // Teardown terminates the child.
                    }
                    helper.exited = true;
                    // Drain stdout before handling EOF: a failed import can write its
                    // ready=false hello and exit before this wait callback is delivered.
                });
            } catch (error) {
                this._visionUnavailable = true;
                this._saveVisionStatus({ready: false, reason: error.message});
            }
        } else if (this._visionHelper.ready) {
            this._encodeVision(this._visionHelper);
        }
    }

    _saveVisionStatus(hello) {
        if (this._disposed)
            return;
        this._visionStatusCancellable ??= new Gio.Cancellable();
        saveVisionStatus(this._settings, hello, this._visionStatusCancellable);
    }

    _visionFailed(helper, reason) {
        if (this._visionHelper !== helper)
            return;
        this._saveVisionStatus({ready: false, reason});
        this._visionUnavailable = true;
        this._stopVision();
        this._updateHover();
    }

    _readVision(helper) {
        helper.reading = true;
        helper.input.read_line_async(GLib.PRIORITY_DEFAULT, helper.cancellable, (stream, result) => {
            helper.reading = false;
            try {
                const [line] = stream.read_line_finish_utf8(result);
                if (this._visionHelper !== helper)
                    return;
                if (line === null)
                    throw new Error('Vision helper closed');
                const reply = JSON.parse(line);
                if ('ready' in reply) {
                    if (this._visionTimeout)
                        GLib.source_remove(this._visionTimeout);
                    this._visionTimeout = 0;
                    this._saveVisionStatus(reply);
                    if (!reply.ready) {
                        this._visionUnavailable = true;
                        this._visionMissing = reply.reason?.startsWith('OpenVINO not installed') ?? false;
                        this._stopVision();
                        this._updateHover();
                        return;
                    }
                    helper.ready = true;
                    helper.hello = reply;
                    this._encodeVision(helper);
                } else if (reply.op === 'encoded' || reply.op === 'error') {
                    if (reply.id === this._visionCaptureId) {
                        this._deleteVisionCapture();
                        if (this._visionEncodeTimeout)
                            GLib.source_remove(this._visionEncodeTimeout);
                        this._visionEncodeTimeout = 0;
                        if (reply.op === 'error') {
                            this._visionFailed(helper, reply.reason || 'Vision inference failed');
                            return;
                        }
                        this._visionEncoded = reply.op === 'encoded';
                        this._classifySelection();
                        this._queueVision();
                    }
                } else if (reply.op === 'classified' && reply.id === this._visionCaptureId) {
                    for (const [item, query] of this._classifications) {
                        if (query.id !== reply.id || query.key !== reply.key || !this._selections.includes(item))
                            continue;
                        this._classifications.delete(item);
                        item.category = typeof reply.category === 'string' ? reply.category : null;
                        if (this._chipWait?.item === item)
                            this._revealChips(item.category);
                        break;
                    }
                } else if (reply.op === 'segmented' && reply.id === this._visionQuery?.id) {
                    const query = this._visionQuery;
                    this._visionQuery = null;
                    if (this._visionQueryTimeout)
                        GLib.source_remove(this._visionQueryTimeout);
                    this._visionQueryTimeout = 0;
                    // A result is useful only at the newest coalesced pointer position.
                    if (this._root && this._point?.x === query.x && this._point?.y === query.y) {
                        this._visionRect = this._mapVision(reply.rect);
                        this._updateHover();
                    }
                    this._queueVision();
                }
                if (this._visionHelper === helper)
                    this._readVision(helper);
            } catch (error) {
                this._visionFailed(helper, error.message);
            } finally {
                this._closeHelperStreams(helper);
            }
        });
    }

    _writeVision(helper, request) {
        // Clear/encode writes may follow a segment while it is still being processed.
        helper.write = (helper.write ?? Promise.resolve()).then(() => {
            if (this._visionHelper !== helper)
                return;
            return new Promise((resolve, reject) => {
                helper.writing = true;
                helper.output.write_all_async(new TextEncoder().encode(`${JSON.stringify(request)}\n`),
                    GLib.PRIORITY_DEFAULT, helper.cancellable, (stream, result) => {
                        helper.writing = false;
                        try {
                            stream.write_all_finish(result);
                            resolve();
                        } catch (error) {
                            reject(error);
                        } finally {
                            this._closeHelperStreams(helper);
                        }
                    });
            });
        }).catch(error => this._visionFailed(helper, error.message));
    }

    async _encodeVision(helper) {
        if (!this._root || this._setupFlow || this._visionCaptureId === this._serial)
            return;
        const id = this._visionCaptureId = this._serial;
        let file;
        try {
            if (!await this._capturePromise || this._visionHelper !== helper || this._serial !== id || !this._root)
                return;
            const directory = await prepareVisionDirectory(this._cancellable);
            if (this._visionHelper !== helper || this._serial !== id || !this._root || this._setupFlow)
                return;
            file = directory.get_child(`vision-${GLib.uuid_string_random()}.png`);
            this._visionFile = file;
            const scale = this._capture.width / this._monitor.width;
            file.replace_contents_bytes_async(this._visionBytes, null, false, Gio.FileCreateFlags.PRIVATE,
                this._cancellable, (source, result) => {
                    try {
                        source.replace_contents_finish(result);
                        if (this._visionHelper !== helper || this._serial !== id || !this._root) {
                            this._deleteVisionFile(file);
                            return;
                        }
                        this._visionEncodeTimeout = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 30, () => {
                            this._visionEncodeTimeout = 0;
                            this._visionFailed(helper, 'Vision encoding timed out');
                            return GLib.SOURCE_REMOVE;
                        });
                        this._writeVision(helper, {op: 'encode', id, path: file.get_path(), scale});
                    } catch (error) {
                        this._deleteVisionFile(file);
                        if (this._serial === id)
                            this._visionFailed(helper, error.message);
                    }
                });
        } catch (error) {
            if (this._serial === id && this._root)
                this._visionFailed(helper, error.message);
        }
    }

    _deleteVisionFile(file) {
        try {
            file?.delete(null);
        } catch (error) {
            // A canceled async write may not have created the file yet.
        }
    }

    _deleteVisionCapture() {
        this._deleteVisionFile(this._visionFile);
        this._visionFile = null;
    }

    _mapVision(rect) {
        const m = this._monitor;
        if (!rect || !['x', 'y', 'width', 'height'].every(key => Number.isFinite(rect[key])) ||
            rect.width < 16 || rect.height < 16 || rect.width * rect.height > .9 * m.width * m.height ||
            rect.x < 0 || rect.y < 0 || rect.x + rect.width > m.width || rect.y + rect.height > m.height)
            return null;
        return {...rect, x: rect.x + m.x, y: rect.y + m.y};
    }

    _queueVision() {
        if (this._visionLater || this._visionQuery || !this._visionEncoded || !this._point ||
            !this._root || this._drag || this._setup)
            return;
        const key = `${this._point.x}:${this._point.y}`;
        if (this._visionLastPoint === key)
            return;
        this._visionLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._visionLater = 0;
            if (!this._root || !this._point || this._drag || this._setup)
                return GLib.SOURCE_REMOVE;
            const {x, y} = this._point;
            this._visionLastPoint = `${x}:${y}`;
            const helper = this._visionHelper;
            const id = this._visionCaptureId;
            this._visionQuery = {id, x, y};
            this._visionQueryTimeout = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 5, () => {
                this._visionQueryTimeout = 0;
                this._visionFailed(helper, 'Vision decoder timed out');
                return GLib.SOURCE_REMOVE;
            });
            this._writeVision(helper, {op: 'segment', id, x: x - this._monitor.x, y: y - this._monitor.y});
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearVisionCapture() {
        if (this._visionLater)
            global.compositor.get_laters().remove(this._visionLater);
        this._visionLater = 0;
        if (this._visionQueryTimeout)
            GLib.source_remove(this._visionQueryTimeout);
        this._visionQueryTimeout = 0;
        if (this._visionEncodeTimeout)
            GLib.source_remove(this._visionEncodeTimeout);
        this._visionEncodeTimeout = 0;
        this._deleteVisionCapture();
        this._visionEncoded = false;
        this._visionCaptureId = this._visionQuery = this._visionRect = this._visionLastPoint = null;
    }

    _stopVision() {
        this._revealChips();
        this._classifications.clear();
        if (this._visionIdleTimeout)
            GLib.source_remove(this._visionIdleTimeout);
        this._visionIdleTimeout = 0;
        this._clearVisionCapture();
        if (this._visionTimeout)
            GLib.source_remove(this._visionTimeout);
        this._visionTimeout = 0;
        const helper = this._visionHelper;
        if (!helper)
            return;
        this._visionHelper = null;
        helper.stopped = true;
        helper.cancellable.cancel();
        if (!helper.exited)
            helper.process.force_exit();
        this._closeHelperStreams(helper);
    }

    _startHelper() {
        if (this._helper)
            return this._helper;
        try {
            const launcher = new Gio.SubprocessLauncher({flags:
                Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE});
            const process = launcher.spawnv(['gjs', '-m', `${this._extension.path}/magic-pointer-helper.js`]);
            launcher.close();
            const helper = {process, cancellable: new Gio.Cancellable(),
                input: new Gio.DataInputStream({base_stream: process.get_stdout_pipe()}),
                output: process.get_stdin_pipe()};
            this._helper = helper;
            this._readHelper(helper);
            process.wait_async(null, (obj, result) => {
                try {
                    obj.wait_finish(result);
                } catch (error) {
                    // force_exit() after a timeout or closing is expected.
                }
                helper.exited = true;
                if (this._helper === helper)
                    this._stopHelper();
            });
            return helper;
        } catch (error) {
            return null;
        }
    }

    _closeHelperStreams(helper) {
        if (!helper.stopped)
            return;
        for (const [name, busy] of [['input', 'reading'], ['output', 'writing']]) {
            if (helper[busy] || !helper[name] || name === 'input' && helper.flatpak && !helper.exited)
                continue;
            const stream = helper[name];
            helper[name] = null;
            stream.close_async(GLib.PRIORITY_DEFAULT, null, (obj, result) => {
                try {
                    obj.close_finish(result);
                } catch (error) {
                    // The child may have closed its end already.
                }
            });
        }
    }

    _stopHelper() {
        const helper = this._helper;
        if (!helper)
            return;
        this._helper = null;
        helper.stopped = true;
        helper.cancellable.cancel();
        if (!helper.exited)
            helper.process.force_exit();
        if (this._query?.timeoutId)
            GLib.source_remove(this._query.timeoutId);
        this._query = null;
        this._closeHelperStreams(helper);
    }

    _readHelper(helper) {
        helper.reading = true;
        helper.input.read_line_async(GLib.PRIORITY_DEFAULT, helper.cancellable, (stream, result) => {
            helper.reading = false;
            try {
                const [line] = stream.read_line_finish_utf8(result);
                if (this._helper !== helper)
                    return;
                if (line === null) {
                    this._stopHelper();
                    return;
                }
                const reply = JSON.parse(line);
                if (reply?.id === this._query?.id)
                    this._finishQuery(reply);
                if (this._helper === helper)
                    this._readHelper(helper);
            } catch (error) {
                if (this._helper === helper)
                    this._stopHelper();
            } finally {
                this._closeHelperStreams(helper);
            }
        });
    }

    _queryElement(item, x, y) {
        if (this._query || this._helper?.writing || item.window.get_pid() <= 0 ||
            item.window.get_pid() === this._shellPid)
            return;
        const key = `${item.window.get_id()}:${x}:${y}`;
        if (this._lastQueryKey === key)
            return;
        this._lastQueryKey = key;
        const helper = this._startHelper();
        if (!helper)
            return;
        const query = {id: ++this._queryId, item, x, y, timeoutId: 0};
        this._query = query;
        query.timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
            query.timeoutId = 0;
            this._stopHelper();
            return GLib.SOURCE_REMOVE;
        });
        const request = {id: query.id, pid: item.window.get_pid(), title: item.window.get_title() ?? '',
            x: (x - item.frame.x) / this._scale, y: (y - item.frame.y) / this._scale};
        const bytes = new TextEncoder().encode(`${JSON.stringify(request)}\n`);
        helper.writing = true;
        helper.output.write_all_async(bytes, GLib.PRIORITY_DEFAULT, helper.cancellable, (stream, result) => {
            helper.writing = false;
            try {
                stream.write_all_finish(result);
                if (this._helper === helper && !this._query && this._point)
                    this._hoverAt(this._point.x, this._point.y);
            } catch (error) {
                if (this._helper === helper)
                    this._stopHelper();
            } finally {
                this._closeHelperStreams(helper);
            }
        });
    }

    _mapElement(item, rect) {
        const frame = item.frame;
        if (rect && ['x', 'y', 'width', 'height'].every(key => Number.isFinite(rect[key])) &&
            rect.width > 0 && rect.height > 0 && rect.width * this._scale <= frame.width &&
            rect.height * this._scale <= frame.height) {
            const mapped = {x: frame.x + rect.x * this._scale, y: frame.y + rect.y * this._scale,
                width: rect.width * this._scale, height: rect.height * this._scale};
            if (mapped.x >= frame.x && mapped.y >= frame.y &&
                mapped.x + mapped.width <= frame.x + frame.width &&
                mapped.y + mapped.height <= frame.y + frame.height)
                return mapped;
        }
        return null;
    }

    _finishQuery(reply) {
        const query = this._query;
        this._query = null;
        if (query.timeoutId)
            GLib.source_remove(query.timeoutId);
        const mapped = this._mapElement(query.item, reply.rect);
        if (this._root && this._hoverItem === query.item && !this._drag &&
            contains(mapped, this._point.x, this._point.y)) {
            this._elementRect = mapped;
            this._elementItem = query.item;
            this._updateHover();
        }
        if (this._root && this._point)
            this._hoverAt(this._point.x, this._point.y);
    }

    close(notify = true, animate = notify, keepDraft = false) {
        // A failed effect or helper must never strand the full-screen modal surface.
        let clean = true;
        const step = action => {
            try {
                action();
            } catch (error) {
                clean = false;
                logError(error, 'Glint cleanup');
            }
        };
        ++this._serial;
        this._tearingDown = true;
        step(() => this._cancelChipWait());
        this._classifications.clear();
        if (!keepDraft)
            this._draft = null;
        // Drop the cursor override before fading; failures must still release the grab and root.
        step(() => this._root?.set_cursor_type?.(Clutter.CursorType.INHERIT));
        step(() => this._tracker?.disconnectObject(this));
        this._tracker = null;
        step(() => this._cursorSettings?.disconnectObject(this));
        step(() => this._setup?.disconnectObject(this));
        step(() => this._sparkle?.remove_all_transitions());
        step(() => this._destroySparkleBurst());
        step(() => this._sparkleGlow?.disconnectObject(this));
        step(() => this._sparkleGlow?.remove_all_transitions());
        step(() => this._sparkleGlow?.destroy());
        this._sparkleGlow = null;
        step(() => St.ThemeContext.get_for_stage(global.stage).disconnectObject(this));
        if (this._textScaleId)
            step(() => this._interfaceSettings.disconnect(this._textScaleId));
        this._interfaceSettings = this._textScaleId = null;
        step(() => this._cancelHoverDelay());
        step(() => this._hint?.remove_all_transitions());
        for (const later of [this._promptLayoutLater, this._promptCursorLater, this._sparkleLater]) {
            if (later)
                step(() => global.compositor.get_laters().remove(later));
        }
        this._promptLayoutLater = this._promptCursorLater = this._sparkleLater = 0;
        step(() => {
            if (this._buttonEnergy)
                this._buttonEnergy.intensity = 0;
        });
        step(() => this._buttonEnergy?.get_actor()?.queue_redraw());
        step(() => St.Settings.get().disconnectObject(this));
        step(() => this._finishExit());
        this._closing = true;
        if (this._setupIdle)
            step(() => GLib.source_remove(this._setupIdle));
        this._setupIdle = 0;
        this._resolveSetup?.();
        this._resolveSetup = null;
        step(() => this._setupFlow?.close());
        this._closing = false;
        step(() => this._sending?.cancel());
        this._sending = null;
        step(() => this._settings.disconnectObject(this));
        step(() => this._cancellable?.cancel());
        this._cancellable = null;
        step(() => {
            if (this._capturePaint)
                global.stage.disconnect(this._capturePaint);
        });
        step(() => {
            if (this._captureIdle)
                GLib.source_remove(this._captureIdle);
        });
        this._capturePaint = this._captureIdle = 0;
        step(() => this._resolveCapture?.(null));
        this._resolveCapture = this._capturePromise = null;
        step(() => this._clearVisionCapture());
        this._visionBytes = this._elementRect = this._elementItem = null;
        step(() => {
            if (this._visionHelper?.ready)
                this._writeVision(this._visionHelper, {op: 'clear'});
        });
        step(() => {
            if (this._visionIdleTimeout)
                GLib.source_remove(this._visionIdleTimeout);
            this._visionIdleTimeout = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 300, () => {
                this._visionIdleTimeout = 0;
                this._stopVision();
                return GLib.SOURCE_REMOVE;
            });
        });
        step(() => this._stopHelper());
        step(() => {
            if (this._grab)
                Main.popModal(this._grab);
        });
        this._grab = null;
        step(() => this._entry?.clutter_text.disconnectObject(this));
        step(() => this._entry?.disconnectObject(this));
        step(() => this._entryScroll?.vadjustment.disconnectObject(this));
        if (this._root) {
            try {
                if (this._card)
                    removeSoftShadow(this._card);
            } catch (error) {
                clean = false;
                console.warn(`Glint shadow cleanup: ${error.message}`);
            }
            const root = this._root;
            // Stock uiGroup and every hidden descendant must retain a state during removal.
            step(() => stableTree(root));
            let fading = false;
            if (animate && clean && !this._disposed) {
                step(() => {
                    const monitor = Main.layoutManager.monitors[this._monitor.index];
                    if (monitor?.inFullscreen || !St.Settings.get().enable_animations || !this._energyTimeline?.is_playing())
                        return;
                    const rings = this._selectionRings;
                    for (const child of root.get_children()) {
                        if (child === this._prompt) {
                            child.set_pivot_point(0.5, 0.5);
                            pointerEase(child, {opacity: 0, duration: 100, delay: 100});
                            pointerEase(child, {scale_x: 0.9, scale_y: 0.9, duration: 200});
                        } else if (child === this._hover && child.visible) {
                            this._cutout.hide();
                        } else if (child !== this._selectionHairlines && !rings.includes(child) && !this._edges.includes(child)) {
                            child.hide();
                        }
                    }
                    // Non-reactive parents can still have reactive descendants.
                    const stopInput = actor => {
                        actor.reactive = false;
                        if (actor instanceof St.Widget)
                            actor.can_focus = false;
                        actor.get_children().forEach(stopInput);
                    };
                    stopInput(root);
                    this._exitRoot = root;
                    this._exitEffects = this._energy;
                    this._exitStarted = this._energyElapsed();
                    for (const effect of this._exitEffects)
                        effect.state.exit(this._exitStarted);
                    root.connect('destroy', () => {
                        if (this._exitRoot === root) {
                            this._exitRoot = null;
                            this._exitEffects = null;
                            this._stopEnergyTimeline();
                        }
                    });
                    fading = true;
                });
            }
            if (!fading) {
                step(() => this._stopEnergyTimeline());
                step(() => this._exitRoot === root ? this._finishExit() : destroyFromStockParent(root));
            }
        } else {
            step(() => this._stopEnergyTimeline());
        }
        this._root = this._capture = this._windows = this._point = this._hoverItem = this._hoverRect = null;
        this._background = this._selectionCutouts = this._selectionHairlines = this._cutout = this._cutoutEffect = null;
        this._fan = this._chips = null;
        this._sparkle = this._cursorSettings = this._cursorUnit = null;
        this._sparkleGlow = this._sparkleBurst = this._sparkleBurstTimeline = null;
        this._sparkleGlowFade = this._sparkleGlowBreathStart = null;
        this._sparkleEntrancePending = false;
        this._scrim = this._hover = this._hint = this._prompt = this._card = this._entry = null;
        this._entryScroll = this._promptAbove = null;
        this._hintSurface = this._hintContent = null;
        this._energy = this._edges = this._hoverLight = this._hoverEnergy = this._hintEnergy = null;
        this._desktopRect = null;
        this._desktopEnergyVisible = false;
        this._captureScale = null;
        this._thumbnails = null;
        this._setup = this._setupFlow = this._drag = this._lastQueryKey = this._hintText = null;
        this._selections = [];
        this._actorsBySelection.clear();
        this._adding = this._promptHiding = false;
        this._tearingDown = false;
        if (notify)
            step(() => this._onClose());
    }
}

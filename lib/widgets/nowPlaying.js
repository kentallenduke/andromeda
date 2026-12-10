import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {accessible, button, column, iconButton, label} from './localWidget.js';
import {acquireArt, releaseArt, playerApp, formatTime,
    rubberBandPosition, scrollVelocity, projectPosition, mediaAnimationsEnabled, STANDARD_DECELERATE} from '../../features/media.js';
import {loadImage} from './imageLoader.js';
import {ProgressTicker, watchPlayers} from './mediaState.js';
import {watchOnScreen} from './onScreen.js';
import {allocateMeter, widgetScale} from './systemDrawing.js';
import {RevealBounds, RoundedBoxClip} from '../roundedClip.js';
import {setTimelineBezier} from '../easing.js';
import {motionTime} from '../motion.js';
import {appIcon as applicationIcon} from '../appIconOverrides.js';
import {currentApp} from '../appIdentity.js';
import {syncTextAlignment} from '../textDirection.js';
import {dimWhenInsensitive} from '../insensitiveOpacity.js';

const musicApps = ['org.gnome.Music.desktop', 'org.gnome.Rhythmbox3.desktop', 'rhythmbox.desktop', 'org.gnome.Lollypop.desktop',
    'io.bassi.Amberol.desktop'];
const appIcon = player => applicationIcon(currentApp(playerApp(player))) ?? new Gio.ThemedIcon({name: 'application-x-executable-symbolic'});
const appName = player => currentApp(playerApp(player))?.get_name() ?? player?._mprisProxy?.Identity ?? 'Music';
const canPause = player => player?.status === 'Playing'
    ? !!player._playerProxy?.get_cached_property('CanPause')?.unpack() : !!player?.canPlay;

const MediaControls = GObject.registerClass(
class MediaControls extends St.Widget {
    _init(row, compact) {
        super._init();
        accessible(this);
        this._row = row;
        this._compact = compact;
        this.add_child(row);
    }

    vfunc_get_preferred_width() {
        return [0, this._row.get_preferred_width(-1)[1]];
    }

    vfunc_get_preferred_height() {
        return [40 * widgetScale(), 40 * widgetScale()];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const w = box.get_width(), h = box.get_height();
        const width = this._row.get_preferred_width(-1)[1], height = 40 * widgetScale();
        const factor = Math.min(1, w / Math.max(1, width), h / height);
        allocateMeter(this._row, (w - width * factor) / (this._compact ? 1 : 2), (h - height * factor) / 2, width, height);
        this._row.set_scale(factor, factor);
    }
});

const PlayerCover = GObject.registerClass(
class PlayerCover extends St.Widget {
    _init(player) {
        super._init({style_class: 'andromeda-widget-media-cover', clip_to_allocation: true,
            x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.FILL});
        accessible(this);
        this.add_effect(new RevealBounds());
        this.add_effect(new RoundedBoxClip(28 * widgetScale(), {local: true}));
        this._icon = new St.Icon({gicon: appIcon(player), icon_size: 48});
        this.add_child(this._icon);
        const entry = this._artEntry = acquireArt(player?.trackCoverUrl);
        let alive = true;
        const show = art => {
            if (!alive || !art) return;
            this._image = loadImage(Gio.File.new_for_uri(art.upscaled ?? art.uri), 640, Math.ceil(widgetScale()));
            accessible(this._image);
            this.add_child(this._image);
            this.queue_relayout();
        };
        if (entry?.art) show(entry.art);
        else entry?.promise.then(show);
        this.connect('destroy', () => { alive = false; releaseArt(entry); });
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const w = box.get_width(), h = box.get_height();
        allocateMeter(this._icon, 0, 0, w, h);
        if (!this._image) return;
        const iw = this._image.get_preferred_width(-1)[1], ih = this._image.get_preferred_height(-1)[1];
        const scale = iw > 0 && ih > 0 ? Math.max(w / iw, h / ih) : 1;
        const width = iw > 0 ? iw * scale : w, height = ih > 0 ? ih * scale : h;
        allocateMeter(this._image, (w - width) / 2, (h - height) / 2, width, height);
    }
});

const PlayerPage = GObject.registerClass(
class PlayerPage extends St.Widget {
    _init(cover, content, compact, optionalRows) {
        super._init();
        accessible(this);
        this._cover = cover;
        this._content = content;
        this._compact = compact;
        this._optionalRows = optionalRows;
        if (cover) this.add_child(cover);
        this.add_child(content);
        this.connect('destroy', () => {
            if (this._fitIdle) GLib.source_remove(this._fitIdle);
        });
    }

    _fitDetails(width, height) {
        const gap = this._content.layout_manager.spacing;
        const rows = this._content.get_children();
        const heights = new Map(rows.map(row => [row, Math.ceil(row.get_preferred_height(width)[1])]));
        let used = [...heights.values()].reduce((total, value) => total + value, 0) + gap * (rows.length - 1);
        const hidden = new Set();
        // Keep the title, artist and transport controls. Drop the app row
        // after the seek controls when their text no longer fits.
        for (const group of this._optionalRows) {
            if (used <= height) break;
            for (const row of group) {
                hidden.add(row);
                used -= heights.get(row) + gap;
            }
        }
        this._hiddenRows = hidden;
        if (this._fitIdle || rows.every(row => row.visible === !hidden.has(row))) return;
        this._fitIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._fitIdle = 0;
            for (const row of rows) row.visible = !this._hiddenRows.has(row);
            return GLib.SOURCE_REMOVE;
        });
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const w = box.get_width(), h = box.get_height(), s = widgetScale(), inset = 12 * s;
        if (!this._cover) {
            const width = Math.max(0, w - 2 * inset);
            const height = Math.min(Math.max(0, h - 2 * inset), this._content.get_preferred_height(width)[1]);
            allocateMeter(this._content, inset, (h - height) / 2, width, height);
        } else if (this._compact) {
            allocateMeter(this._cover, 0, 0, w, h);
            const height = Math.min(h, Math.max(108 * s, Math.ceil(this._content.get_preferred_height(w)[1])));
            allocateMeter(this._content, 0, h - height, w, height);
        } else {
            const gap = 16 * s;
            // Keep a useful text column even on tall cards.
            const side = Math.max(0, Math.min(h - 2 * inset, (w - 2 * inset - gap) / 2));
            allocateMeter(this._cover, inset, (h - side) / 2, side, side);
            const width = w - side - 2 * inset - gap, height = h - 2 * inset;
            this._fitDetails(width, height);
            allocateMeter(this._content, inset + side + gap, inset, width, height);
        }
    }
});

export const NowPlayingWidget = GObject.registerClass(
class NowPlayingWidget extends St.Widget {
    _init(context = {}) {
        super._init({style_class: 'andromeda-widget andromeda-widget-local andromeda-widget-now-playing',
            x_expand: true, y_expand: true, clip_to_allocation: true, reactive: !context.preview});
        accessible(this);
        this.add_effect(new RevealBounds());
        this.add_effect(new RoundedBoxClip(28 * widgetScale(), {local: true}));
        this._alive = true;
        this._preview = !!context.preview;
        this._spans = context.noteItem ?? {w: 4, h: 2};
        this._scrolling = false;
        this._scrollTimeout = 0;
        this._scrollSamples = [];
        this._position = 0;
        this._wheelDelta = 0;
        this._wheelTime = 0;
        this._ticker = new ProgressTicker(() => this._progress());
        if (this._preview) {
            this._sample = {trackTitle: 'Sample song', trackArtists: ['Sample artist'], status: 'Paused',
                canPlay: true, canGoNext: true, canGoPrevious: true};
        } else {
            this._watch = watchPlayers(() => this._sync());
            Shell.AppSystem.get_default().connectObject('installed-changed', () => this._sync(), this);
            this._gate = watchOnScreen(this, visible => this._syncTicker(visible));
            St.Settings.get().connectObject('notify::enable-animations', () => this._syncAnimations(),
                'notify::reduced-motion', () => this._syncAnimations(), this);
        }
        this.connect('destroy', () => {
            this._alive = false;
            this._cancelScroll();
            this._stopTimeline();
            if (!this._preview) St.Settings.get().disconnectObject(this);
            this._ticker.destroy();
            if (this._layoutIdle) GLib.source_remove(this._layoutIdle);
            this._layoutIdle = 0;
            this._gate?.destroy();
            this._watch?.destroy();
        });
        this._sync();
    }

    containsInput(actor) {
        return !!this._seek?.contains(actor);
    }

    _syncTicker(visible) {
        this._ticker.sync(this._player?.status === 'Playing' && this._spans.w >= 4 && this._control?.length > 0 && this._control?.hasPosition, visible);
    }

    _sync() {
        if (!this._alive) return;
        const source = this._watch?.source;
        if (this._chosen && !source?.controls.has(this._chosen)) this._chosen = null;
        this._player = this._sample ?? this._chosen ?? source?.player;
        this._control = source?.controls.get(this._player);
        this._syncTicker(this._gate?.onScreen);
        const player = this._player;
        this.accessible_name = player ? `Now Playing, ${player.trackTitle} by ${player.trackArtists.join(', ')}, ${player.status.toLowerCase()}`
            : 'Now Playing, Nothing playing';
        const key = JSON.stringify([this._spans.w < 4, player?.trackTitle, player?.trackArtists, player?.trackCoverUrl,
            player?.status, appName(player), appIcon(player).to_string(), canPause(player), player?.canGoNext,
            player?.canGoPrevious, this._control?.length, this._control?.canSeek, this._control?.hasPosition,
            [...(source?.controls.keys() ?? [])].map(p => [p._busName, appName(p), p.trackTitle]), player?._busName]);
        if (key !== this._key) {
            if (!this._switching) this._finishSlide();
            this._key = key;
            this._build();
        }
        this._progress();
    }

    _build() {
        for (const child of this.get_children()) {
            if (child !== this._outgoing) child.destroy();
        }
        this._cover = null;
        this._seek = this._times = this._elapsed = this._length = null;
        this._compact = this._spans.w < 4;
        const player = this._player;
        let appButton, dots;
        this._content = column({style_class: 'andromeda-widget-media-content', x_expand: true,
            x_align: Clutter.ActorAlign.FILL});
        if (!player) {
            this._content.add_style_class_name('andromeda-widget-media-empty');
            this._content.add_child(new St.Icon({icon_name: 'audio-x-generic-symbolic', icon_size: 40}));
            this._content.add_child(label('Nothing playing'));
            const app = musicApps.map(id => Shell.AppSystem.get_default().lookup_app(id)).find(Boolean);
            if (app) this._content.add_child(button('Play music', label('Play music'), () => app.activate(), !this._preview));
            for (const child of this._content.get_children()) {
                child.x_expand = false;
                child.x_align = Clutter.ActorAlign.CENTER;
            }
            this._addPage();
            return;
        }
        const control = this._control;
        const raise = () => this._watch?.source.raise(control);
        this._cover = button(`Open ${appName(player)}`, new PlayerCover(player), raise, !this._preview);
        if (!this._compact) {
            const app = accessible(new St.BoxLayout({style_class: 'andromeda-widget-media-app',
                x_expand: true, x_align: Clutter.ActorAlign.FILL}));
            app.add_child(new St.Icon({gicon: appIcon(player), icon_size: 14, y_align: Clutter.ActorAlign.CENTER}));
            app.add_child(label(appName(player), 'andromeda-widget-local-detail'));
            appButton = button(`Open ${appName(player)}`, app, raise, !this._preview);
            this._content.add_child(appButton);
        }
        const titles = column({x_expand: true, x_align: Clutter.ActorAlign.FILL});
        const title = label(player.trackTitle, 'andromeda-widget-media-title', this._compact ? 1 : 2);
        title.clutter_text.set({line_wrap: !this._compact, ellipsize: Pango.EllipsizeMode.END});
        const artist = label(player.trackArtists.join(', '), 'andromeda-widget-media-artist');
        const rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
        syncTextAlignment(title, rtl);
        syncTextAlignment(artist, rtl);
        titles.add_child(title);
        titles.add_child(artist);
        this._content.add_child(button(`Open ${appName(player)}`, titles, raise, !this._preview));
        const length = this._preview ? 220e6 : this._control?.length;
        if (!this._compact && length > 0 && (this._preview || this._control?.hasPosition)) {
            this._seek = accessible(new Slider(0));
            this._seek.x_expand = true;
            this._seek.x_align = Clutter.ActorAlign.FILL;
            this._seek.add_style_class_name('andromeda-widget-media-progress');
            this._seek.accessible_name = 'Track position';
            this._seek.reactive = this._seek.can_focus = !this._preview && this._control.canSeek;
            const seek = this._seek;
            this._seek.connectObject('notify::value', () => {
                if (!this._syncing) control?.seek(seek.value);
            }, this);
            this._content.add_child(this._seek);
            this._times = accessible(new St.BoxLayout({x_expand: true, x_align: Clutter.ActorAlign.FILL}));
            this._elapsed = label('', 'andromeda-widget-media-time');
            this._length = label('', 'andromeda-widget-media-time');
            this._length.set_style('text-align: right;');
            for (const time of [this._elapsed, this._length]) {
                time.x_expand = true;
                time.x_align = Clutter.ActorAlign.FILL;
                this._times.add_child(time);
            }
            this._content.add_child(this._times);
        }
        const controls = accessible(new St.BoxLayout({style_class: 'andromeda-widget-media-controls',
            x_align: this._compact ? Clutter.ActorAlign.END : Clutter.ActorAlign.CENTER}));
        if (!this._compact) controls.add_child(iconButton('Previous track', 'media-skip-backward-symbolic',
            () => player.previous(), !this._preview && player.canGoPrevious));
        const playing = player.status === 'Playing';
        controls.add_child(iconButton(playing ? 'Pause' : 'Play', playing ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic',
            () => player.playPause(), !this._preview && canPause(player)));
        if (!this._compact) controls.add_child(iconButton('Next track', 'media-skip-forward-symbolic',
            () => player.next(), !this._preview && player.canGoNext));
        // Picker previews are never reactive but show the controls at full strength.
        if (!this._preview) {
            for (const control of controls.get_children())
                dimWhenInsensitive(control, 0.38);
        }
        this._content.add_child(new MediaControls(controls, this._compact));
        if (!this._compact && this._watch?.source.controls.size > 1) {
            dots = accessible(new St.BoxLayout({style_class: 'andromeda-widget-media-dots', x_align: Clutter.ActorAlign.CENTER}));
            for (const candidate of this._watch.source.controls.keys()) {
                const dot = button(`Show ${appName(candidate)}, ${candidate.trackTitle}`, new St.Icon({icon_name: 'media-record-symbolic', icon_size: 8}),
                    () => { this._finishSlide(); this._chosen = candidate; this._sync(); });
                dot.opacity = candidate === player ? 255 : 100;
                dots.add_child(dot);
            }
            this._content.add_child(dots);
        }
        this._content.add_style_class_name(this._compact ? 'andromeda-widget-media-scrim' : 'andromeda-widget-media-details');
        this._addPage([[dots], [this._seek, this._times], [appButton]].filter(group => group[0]));
    }

    _addPage(optionalRows = []) {
        this._page = new PlayerPage(this._cover, this._content, this._compact, optionalRows);
        this.add_child(this._page);
        this.queue_relayout();
    }

    _progress() {
        if (!this._seek) return;
        const position = this._preview ? 72e6 : this._control.position;
        const length = this._preview ? 220e6 : this._control.length;
        this._syncing = true;
        this._seek.value = Math.min(1, position / length);
        this._syncing = false;
        this._elapsed.text = formatTime(position);
        this._length.text = formatTime(length);
    }

    // Capture only scrolls; clicks and seek drags keep their normal targets.
    vfunc_captured_event(event) {
        const players = [...(this._watch?.source.controls.keys() ?? [])];
        if (event.type() !== Clutter.EventType.SCROLL || this._preview || players.length < 2)
            return Clutter.EVENT_PROPAGATE;
        if (event.get_scroll_direction() !== Clutter.ScrollDirection.SMOOTH)
            return Clutter.EVENT_STOP;
        const [dx, dy] = event.get_scroll_delta();
        const time = event.get_time(), flags = event.get_scroll_finish_flags();
        if (event.get_scroll_source() === Clutter.ScrollSource.WHEEL) {
            if (flags) {
                this._wheelDelta = 0;
                return Clutter.EVENT_STOP;
            }
            if (time - this._wheelTime > 200) this._wheelDelta = 0;
            this._wheelTime = time;
            this._wheelDelta += Math.abs(dx) > Math.abs(dy) ? dx : dy;
            if (Math.abs(this._wheelDelta) >= 1) {
                this._finishSlide();
                this._scrollAxis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
                this._position = players.indexOf(this._player);
                this._slideTo(Math.clamp(this._position + Math.sign(this._wheelDelta), 0, players.length - 1));
                this._wheelDelta = 0;
            }
            return Clutter.EVENT_STOP;
        }
        if (!this._scrolling) {
            if (dx === 0 && dy === 0) return Clutter.EVENT_STOP;
            this._finishSlide();
            this._scrolling = true;
            this._scrollAxis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
            this._scrollStart = players.indexOf(this._player);
            this._scrollPosition = this._position = this._scrollStart;
            this._scrollSamples = [{time, position: this._position}];
        }
        const extent = this._pageExtent();
        this._scrollPosition += (this._scrollAxis === 'x' ? dx : dy) * 10 * widgetScale() / extent;
        this._position = rubberBandPosition(this._scrollPosition, players.length);
        this._movePage(this._page, (this._scrollStart - this._position) * extent);
        this._scrollSamples.push({time, position: this._position});
        while (this._scrollSamples.length > 1 && time - this._scrollSamples[0].time > 50)
            this._scrollSamples.shift();
        if (this._scrollTimeout) GLib.source_remove(this._scrollTimeout);
        this._scrollTimeout = 0;
        const finished = flags & (this._scrollAxis === 'x'
            ? Clutter.ScrollFinishFlags.HORIZONTAL : Clutter.ScrollFinishFlags.VERTICAL);
        if (finished) {
            this._endScroll();
        } else {
            this._scrollTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
                this._scrollTimeout = 0;
                this._endScroll();
                return GLib.SOURCE_REMOVE;
            });
        }
        return Clutter.EVENT_STOP;
    }

    _pageExtent() {
        return Math.max(1, this._scrollAxis === 'x' ? this._pageWidth ?? 0 : this._pageHeight ?? 0);
    }

    _movePage(page, offset) {
        page.translation_x = this._scrollAxis === 'x' ? offset : 0;
        page.translation_y = this._scrollAxis === 'y' ? offset : 0;
        page.opacity = Math.round(255 * (1 - 0.6 * Math.min(1, Math.abs(offset) / this._pageExtent())));
    }

    _endScroll() {
        const target = projectPosition(this._position, scrollVelocity(this._scrollSamples),
            this._scrollStart, this._watch.source.controls.size);
        this._cancelScroll();
        this._slideTo(target);
    }

    _slideTo(index) {
        const players = [...this._watch.source.controls.keys()];
        const previous = players.indexOf(this._player);
        // A long gesture can only move one player; pages beyond the edge are already clipped.
        const from = Math.clamp(this._position, previous - 1, previous + 1);
        if (index !== previous) {
            this._outgoing = this._page;
            this._chosen = players[index];
            this._switching = true;
            this._sync();
            this._switching = false;
        }
        if (!this.mapped || !mediaAnimationsEnabled() || from === index) {
            this._finishSlide();
            return;
        }
        const extent = this._pageExtent();
        const paint = position => {
            this._position = position;
            this._movePage(this._page, (index - position) * extent);
            if (this._outgoing) this._movePage(this._outgoing, (previous - position) * extent);
        };
        paint(from);
        const duration = Math.min(300, motionTime(150 + 150 * Math.abs(index - from)));
        this._timeline = new Clutter.Timeline({actor: this, duration: adjustAnimationTime(duration),
            progress_mode: Clutter.AnimationMode.CUBIC_BEZIER});
        setTimelineBezier(this._timeline, ...STANDARD_DECELERATE);
        this._timeline.connectObject('new-frame', timeline => paint(from + (index - from) * timeline.get_progress()),
            'completed', () => this._finishSlide(), this);
        this._timeline.start();
    }

    _cancelScroll() {
        if (this._scrollTimeout) GLib.source_remove(this._scrollTimeout);
        this._scrollTimeout = 0;
        this._scrolling = false;
        this._scrollSamples = [];
    }

    _stopTimeline() {
        if (!this._timeline) return;
        this._timeline.stop();
        this._timeline.disconnectObject(this);
        this._timeline.set_actor(null);
        this._timeline = null;
    }

    _finishSlide() {
        this._cancelScroll();
        this._stopTimeline();
        this._outgoing?.destroy();
        this._outgoing = null;
        this._position = Math.max(0, [...(this._watch?.source.controls.keys() ?? [])].indexOf(this._player));
        if (this._page) this._movePage(this._page, 0);
    }

    _syncAnimations() {
        if (this._timeline && !mediaAnimationsEnabled()) this._finishSlide();
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        this._pageWidth = box.get_width();
        this._pageHeight = box.get_height();
        for (const page of this.get_children()) allocateMeter(page, 0, 0, this._pageWidth, this._pageHeight);
        if (this._compact !== (this._spans.w < 4) && !this._layoutIdle) {
            this._layoutIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._layoutIdle = 0;
                this._sync();
                return GLib.SOURCE_REMOVE;
            });
        }
    }
});

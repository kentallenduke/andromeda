import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import {parseWeatherNow, secondsUntilNextMinute} from './prefsScreenSaverModel.js';
import {scenePath} from './screenSaver/sceneFiles.js';

const DBUS = 'org.freedesktop.DBus';
const DBUS_PATH = '/org/freedesktop/DBus';
const PROPERTIES = `${DBUS}.Properties`;
const MPRIS_NAME = 'org.mpris.MediaPlayer2';
const MPRIS_PREFIX = `${MPRIS_NAME}.`;
const MPRIS_PATH = '/org/mpris/MediaPlayer2';
const MPRIS_PLAYER = `${MPRIS_NAME}.Player`;
const SONG_REFRESH_MS = 100;
const FRAME_TIMEOUT = 4 * GLib.USEC_PER_SEC;
const WINDOW_HIDDEN = Gdk.ToplevelState.MINIMIZED | Gdk.ToplevelState.SUSPENDED;

export const SaverPicture = GObject.registerClass(class SaverPicture extends Gtk.Picture {
    _init({aspectHeight, naturalWidth, ...props}) {
        super._init({can_shrink: true, content_fit: Gtk.ContentFit.COVER,
            accessible_role: Gtk.AccessibleRole.PRESENTATION, overflow: Gtk.Overflow.HIDDEN, ...props});
        this._aspectHeight = aspectHeight;
        this._naturalWidth = naturalWidth;
    }

    vfunc_get_request_mode() {
        return Gtk.SizeRequestMode.HEIGHT_FOR_WIDTH;
    }

    vfunc_measure(orientation, forSize) {
        if (orientation === Gtk.Orientation.HORIZONTAL)
            return [0, this._naturalWidth, -1, -1];
        const height = Math.round((forSize < 0 ? this._naturalWidth : forSize) * this._aspectHeight / 16);
        return [height, height, -1, -1];
    }
});

export function setSceneStill(picture, path, scene) {
    const file = `${path}/data/screen-saver/${scene}.jpg`;
    picture.set_filename(GLib.file_test(file, GLib.FileTest.IS_REGULAR) ? file : null);
}

let gstReady;
function loadGst() {
    return gstReady ??= (async () => {
        try {
            const {default: Gst} = await import('gi://Gst?version=1.0');
            await import('gi://GstApp?version=1.0');
            Gst.init(null);
            return Gst;
        } catch {
            return null;
        }
    })();
}

async function playingSong(bus, cancellable) {
    const call = (name, path, iface, method, args, reply) => new Promise((resolve, reject) => {
        bus.call(name, path, iface, method, args, new GLib.VariantType(reply), Gio.DBusCallFlags.NO_AUTO_START,
            1000, cancellable, (_, result) => {
                try {
                    resolve(bus.call_finish(result).deep_unpack()[0]);
                } catch (error) {
                    reject(error);
                }
            });
    });
    const names = await call(DBUS, DBUS_PATH, DBUS, 'ListNames', null, '(as)');
    if (cancellable.is_cancelled())
        return '';
    const songs = await Promise.all(names.filter(name => name.startsWith(MPRIS_PREFIX)).sort().map(async name => {
        try {
            const properties = await call(name, MPRIS_PATH, PROPERTIES, 'GetAll',
                new GLib.Variant('(s)', [MPRIS_PLAYER]), '(a{sv})');
            if (properties.PlaybackStatus?.unpack() !== 'Playing')
                return '';
            const metadata = properties.Metadata?.deep_unpack();
            const title = metadata?.['xesam:title']?.unpack();
            const artist = metadata?.['xesam:artist']?.deep_unpack()[0];
            return title && artist ? `${title}, ${artist}` : title;
        } catch {
            return '';
        }
    }));
    return songs.find(Boolean) ?? '';
}

export class ScreenSaverPreview {
    constructor(row, settings, path) {
        this._settings = settings;
        this._path = path;
        this._scene = '';
        this._still = null;
        this._pipeline = null;
        this._playback = null;
        this._frameSource = 0;
        this._clockSource = 0;
        this._songWatch = null;
        this._surface = null;
        this._viewport = null;
        this._scrollIds = [];
        this._gtk = Gtk.Settings.get_default();
        this._desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});

        this._picture = new SaverPicture({aspectHeight: 9, naturalWidth: 600});
        const overlay = new Gtk.Overlay({child: this._picture, overflow: Gtk.Overflow.HIDDEN});
        overlay.add_css_class('andromeda-saver-preview');
        const bottom = new Gtk.Box({spacing: 12, valign: Gtk.Align.END,
            margin_start: 12, margin_end: 12, margin_bottom: 12});
        const info = new Gtk.Box({spacing: 7, hexpand: true, can_target: false});
        this._clock = new Gtk.Label({valign: Gtk.Align.END, visible: false});
        this._clock.add_css_class('andromeda-saver-clock');
        info.append(this._clock);

        this._weather = new Gtk.Box({spacing: 3, valign: Gtk.Align.END, visible: false});
        this._weather.add_css_class('andromeda-saver-weather');
        this._weatherIcon = new Gtk.Image({pixel_size: 12, accessible_role: Gtk.AccessibleRole.PRESENTATION});
        this._weatherText = new Gtk.Label({use_markup: false, ellipsize: Pango.EllipsizeMode.END, max_width_chars: 40});
        this._weather.append(this._weatherIcon);
        this._weather.append(this._weatherText);
        info.append(this._weather);
        bottom.append(info);

        this._song = new Gtk.Box({spacing: 4, halign: Gtk.Align.END, valign: Gtk.Align.START,
            margin_start: 12, margin_end: 12, margin_top: 12, can_target: false, visible: false});
        this._song.add_css_class('andromeda-saver-song');
        this._song.append(new Gtk.Image({icon_name: 'audio-x-generic-symbolic'}));
        this._track = new Gtk.Label({ellipsize: Pango.EllipsizeMode.END, max_width_chars: 38});
        this._song.append(this._track);
        overlay.add_overlay(this._song);

        const button = new Gtk.Button({label: 'Preview', valign: Gtk.Align.END});
        button.connect('clicked', () => settings.set_boolean('screen-saver-preview-requested', true));
        // The Shell side runs only while the saver is on.
        settings.bind('screen-saver-enabled', button, 'sensitive', Gio.SettingsBindFlags.GET);
        bottom.append(button);
        overlay.add_overlay(bottom);
        row.set_child(overlay);

        this._row = row;
        this._mapId = row.connect('map', () => this._map());
        this._unmapId = row.connect('unmap', () => this._unmap());
    }

    _map() {
        this._surface = this._row.get_native().get_surface();
        this._viewport = this._row.get_ancestor(Gtk.Viewport.$gtype);
        if (this._viewport)
            this._scrollIds = ['value-changed', 'changed'].map(signal =>
                this._viewport.vadjustment.connect(signal, () => this._sync()));
        this._stateId = this._surface.connect('notify::state', () => this._sync());
        this._animationId = this._gtk.connect('notify::gtk-enable-animations', () => this._sync());
        this._formatId = this._desktop.connect('changed::clock-format', () => {
            if (this._clockSource)
                this._updateClock();
        });
        this._settingsIds = ['scene', 'enabled', 'download', 'clock', 'song', 'weather', 'weather-now'].map(key =>
            this._settings.connect(`changed::screen-saver-${key}`, () => this._sync()));
        this._sync();
    }

    _unmap() {
        this._settingsIds.forEach(id => this._settings.disconnect(id));
        this._desktop.disconnect(this._formatId);
        this._gtk.disconnect(this._animationId);
        for (const id of this._scrollIds)
            this._viewport.vadjustment.disconnect(id);
        this._scrollIds = [];
        this._viewport = null;
        this._surface.disconnect(this._stateId);
        this._surface = null;
        this._stopOverlays();
        this._stopPlayback();
    }

    _sync() {
        const scene = this._settings.get_string('screen-saver-scene');
        if (scene !== this._scene) {
            this._stopPlayback();
            this._scene = scene;
            setSceneStill(this._picture, this._path, scene);
            this._still = this._picture.paintable;
        }
        if ((this._surface.get_state() & WINDOW_HIDDEN) || this._scrolledAway()) {
            this._stopOverlays();
            this._stopPlayback();
            return;
        }
        const showOverlays = scene !== 'overlap';
        if (showOverlays && this._settings.get_boolean('screen-saver-song'))
            this._startSong();
        else
            this._stopSong();
        if (showOverlays && this._settings.get_boolean('screen-saver-clock')) {
            if (!this._clockSource)
                this._updateClock();
        } else {
            this._stopClock();
        }
        this._updateWeather();
        if (this._gtk.gtk_enable_animations && this._settings.get_boolean('screen-saver-enabled'))
            this._startPlayback();
        else
            this._stopPlayback();
    }

    _scrolledAway() {
        if (!this._viewport || !this._row.get_height())
            return false;
        // A scroll adjustment can change before GTK applies the viewport's new child transform.
        const [valid, bounds] = this._row.compute_bounds(this._viewport.get_child());
        const {value, page_size: pageSize} = this._viewport.vadjustment;
        return valid && (bounds.get_y() + bounds.get_height() <= value || bounds.get_y() >= value + pageSize);
    }

    _updateClock() {
        const now = GLib.DateTime.new_now_local();
        const format = this._desktop.get_string('clock-format') === '12h' ? '%-I:%M %p' : '%H:%M';
        this._clock.label = now.format(format);
        this._clock.visible = true;
        if (!this._clockSource) {
            const delay = Math.ceil(secondsUntilNextMinute(now.get_seconds()) * 1000);
            this._clockSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
                this._clockSource = 0;
                this._updateClock();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _stopClock() {
        if (this._clockSource) {
            GLib.Source.remove(this._clockSource);
            this._clockSource = 0;
        }
        this._clock.visible = false;
    }

    _updateWeather() {
        const weather = this._scene !== 'overlap' && this._settings.get_boolean('screen-saver-enabled') &&
            this._settings.get_boolean('screen-saver-weather')
            ? parseWeatherNow(this._settings.get_string('screen-saver-weather-now')) : null;
        this._weather.visible = !!weather;
        if (weather) {
            this._weatherIcon.icon_name = weather.icon;
            this._weatherText.set_text(weather.text);
        }
    }

    _startSong() {
        if (this._songWatch)
            return;
        const watch = {cancellable: new Gio.Cancellable(), bus: null, subscriptions: [], source: 0, reading: false, dirty: false};
        this._songWatch = watch;
        Gio.bus_get(Gio.BusType.SESSION, watch.cancellable, (_, result) => {
            try {
                watch.bus = Gio.bus_get_finish(result);
            } catch {
                // The session bus may be unavailable in the preferences process.
                return;
            }
            if (watch.cancellable.is_cancelled())
                return;

            // Subscribe before reading so changes during the initial read trigger a refresh.
            const bus = watch.bus;
            watch.subscriptions = [
                bus.signal_subscribe(DBUS, DBUS, 'NameOwnerChanged', DBUS_PATH, MPRIS_NAME,
                    Gio.DBusSignalFlags.MATCH_ARG0_NAMESPACE, (_bus, _sender, _path, _iface, _signal, parameters) => {
                        if (parameters.get_child_value(0).get_string()[0].startsWith(MPRIS_PREFIX))
                            this._queueSong(watch);
                    }),
                bus.signal_subscribe(null, PROPERTIES, 'PropertiesChanged', MPRIS_PATH, MPRIS_PLAYER,
                    Gio.DBusSignalFlags.NONE, () => this._queueSong(watch)),
            ];
            void this._updateSong(watch);
        });
    }

    _queueSong(watch) {
        watch.dirty = true;
        if (watch.reading || watch.source)
            return;
        watch.source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SONG_REFRESH_MS, () => {
            watch.source = 0;
            void this._updateSong(watch);
            return GLib.SOURCE_REMOVE;
        });
    }

    async _updateSong(watch) {
        watch.dirty = false;
        watch.reading = true;
        let song = '';
        try {
            song = await playingSong(watch.bus, watch.cancellable);
        } catch {
            // A failed player read leaves the song hidden until the next change.
        }
        if (watch.cancellable.is_cancelled())
            return;
        watch.reading = false;
        this._track.label = song;
        this._song.visible = !!song;
        if (watch.dirty)
            this._queueSong(watch);
    }

    _stopSong() {
        const watch = this._songWatch;
        if (!watch)
            return;
        this._songWatch = null;
        watch.cancellable.cancel();
        if (watch.source)
            GLib.Source.remove(watch.source);
        for (const id of watch.subscriptions)
            watch.bus.signal_unsubscribe(id);
        this._song.visible = false;
    }

    _stopOverlays() {
        this._stopClock();
        this._weather.visible = false;
        this._stopSong();
    }

    async _startPlayback() {
        if (this._playback)
            return;
        // Prism & Ember needs no download, so its clip ships with the extension.
        const file = this._scene === 'prism' ? `${this._path}/data/screen-saver/prism.webm`
            : scenePath(`preview-${this._scene}.webm`);
        if (!GLib.file_test(file, GLib.FileTest.IS_REGULAR))
            return;
        const attempt = {};
        this._playback = attempt;
        const Gst = await loadGst();
        if (!Gst || this._playback !== attempt)
            return;

        try {
            this._gst = Gst;
            this._pipeline = Gst.parse_launch('filesrc name=source ! matroskademux ! vp9dec ! videoconvert ! ' +
                'video/x-raw,format=RGBA ! appsink name=frames sync=true max-buffers=2 drop=true wait-on-eos=false');
            this._pipeline.get_by_name('source').location = file;
            const sink = this._pipeline.get_by_name('frames');
            const bus = this._pipeline.get_bus();
            if (this._pipeline.set_state(Gst.State.PLAYING) === Gst.StateChangeReturn.FAILURE)
                throw new Error('Could not start the preview');

            // Pull without waiting. All JS and GTK calls stay on the UI thread.
            let deadline = GLib.get_monotonic_time() + FRAME_TIMEOUT;
            this._frameSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
                try {
                    const message = bus.pop_filtered(Gst.MessageType.ERROR | Gst.MessageType.EOS);
                    if (message?.type === Gst.MessageType.ERROR)
                        throw new Error('Preview decoding failed');
                    const sample = sink.try_pull_sample(0);
                    if (sample) {
                        this._showSample(sample);
                        deadline = GLib.get_monotonic_time() + FRAME_TIMEOUT;
                    }
                    if (message?.type === Gst.MessageType.EOS &&
                        !this._pipeline.seek_simple(Gst.Format.TIME, Gst.SeekFlags.FLUSH | Gst.SeekFlags.KEY_UNIT, 0))
                        throw new Error('Could not loop the preview');
                    if (GLib.get_monotonic_time() < deadline)
                        return GLib.SOURCE_CONTINUE;
                } catch {
                    // Keep the still on decoder errors.
                }
                this._frameSource = 0;
                this._releasePipeline();
                return GLib.SOURCE_REMOVE;
            });
        } catch {
            this._releasePipeline();
        }
    }

    _showSample(sample) {
        const format = sample.get_caps().get_structure(0);
        const width = format.get_int('width')[1];
        const height = format.get_int('height')[1];
        const stride = width * 4;
        const buffer = sample.get_buffer();
        const bytes = new GLib.Bytes(buffer.extract_dup(0, stride * height));
        this._picture.paintable = Gdk.MemoryTexture.new(width, height, Gdk.MemoryFormat.R8G8B8A8, bytes, stride);
    }

    _releasePipeline() {
        if (this._pipeline) {
            this._pipeline.set_state(this._gst.State.NULL);
            this._pipeline = null;
        }
        this._picture.paintable = this._still;
    }

    _stopPlayback() {
        this._playback = null;
        if (this._frameSource) {
            GLib.Source.remove(this._frameSource);
            this._frameSource = 0;
        }
        this._releasePipeline();
    }

    destroy() {
        if (this._surface)
            this._unmap();
        this._row.disconnect(this._mapId);
        this._row.disconnect(this._unmapId);
    }
}

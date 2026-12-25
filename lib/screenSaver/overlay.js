import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {acquireMediaController, releaseMediaController} from '../../features/media.js';
import {stable} from '../a11y.js';
import {timeFormat, watchClock} from '../widgets/clock.js';
import {overlayInk} from './photoMotion.js';

// Adwaita Sans, as a part of the font size.
const DESCENT = .2412;

class OverlayLabel {
    constructor(styleClass, yAlign, attributes = null) {
        this.actor = new Clutter.Actor({y_align: yAlign, layout_manager: new Clutter.BinLayout()});
        this._wide = new St.Label({style_class: styleClass, accessible_role: Atk.Role.REDUNDANT_OBJECT});
        this._tight = new St.Label({style_class: styleClass});
        for (const label of [this._wide, this._tight]) {
            label.clutter_text.single_line_mode = true;
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            if (attributes)
                label.clutter_text.set_attributes(attributes);
            this.actor.add_child(label);
        }
    }

    set text(text) {
        if (this._tight.text !== text) {
            this._tight.text = text;
            this._wide.text = text;
        }
    }

    setStyle(style, tight, wide) {
        this._tight.set_style(`${style} text-shadow: ${tight};`);
        this._wide.set_style(`${style} text-shadow: ${wide};`);
        this._wide.visible = wide !== 'none';
    }
}

export class SaverOverlay {
    constructor({width, height, settings, data}) {
        this._settings = settings;
        this._data = data;
        this._media = null;
        this._scene = null;
        this._ink = 'normal';
        this._minute = null;
        this._offset = 15;
        this._width = width;
        this.actor = new Clutter.Actor({width, height, layout_manager: new Clutter.BinLayout()});

        const start = Clutter.ActorAlign.START, end = Clutter.ActorAlign.END, center = Clutter.ActorAlign.CENTER;
        this._info = stable(new St.BoxLayout({style_class: 'andromeda-screen-saver-info',
            x_expand: true, y_expand: true, x_align: start, y_align: end, text_direction: Clutter.TextDirection.LTR}));
        const attributes = new Pango.AttrList();
        attributes.insert(Pango.attr_font_features_new('tnum'));
        this._clock = new OverlayLabel('andromeda-screen-saver-clock', end, attributes);
        this._weather = stable(new St.BoxLayout({style_class: 'andromeda-screen-saver-weather', y_align: end}));
        this._weatherIcon = new St.Icon({y_align: center});
        this._temperature = new OverlayLabel('andromeda-screen-saver-temperature', center);
        this._weather.add_child(this._weatherIcon);
        this._weather.add_child(this._temperature.actor);
        this._info.add_child(this._clock.actor);
        this._info.add_child(this._weather);

        this._song = stable(new St.BoxLayout({style_class: 'andromeda-screen-saver-song',
            x_expand: true, y_expand: true, x_align: end, y_align: start, text_direction: Clutter.TextDirection.LTR}));
        this._songIcon = new St.Icon({icon_name: 'audio-x-generic-symbolic', y_align: center});
        this._songText = new OverlayLabel('andromeda-screen-saver-song-text', center);
        this._song.add_child(this._songIcon);
        this._song.add_child(this._songText.actor);
        this.actor.add_child(this._info);
        this.actor.add_child(this._song);

        this._theme = St.ThemeContext.get_for_stage(global.stage);
        this._theme.connectObject('notify::scale-factor', () => this._layout(), this);
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._interface.connectObject('changed::text-scaling-factor', () => this._layout(), this);
        settings.connectObject('changed::screen-saver-clock', () => this._syncInfo(),
            'changed::screen-saver-weather', () => this._syncInfo(),
            'changed::screen-saver-song', () => this._watchSong(), this);
        this._releaseClock = watchClock(this, () => this._syncClock());
        this._layout();
        this._syncClock();
        this._syncInfo();
        this._watchSong();
    }

    _layout() {
        const scale = this._theme.scale_factor;
        const cqw = this._width / scale / 100;
        const px = n => `${Math.round(n * cqw)}px`;
        // The clock's line keeps room for descenders, which digits don't have.
        const descent = 4.1 * DESCENT * this._interface.get_double('text-scaling-factor');
        this._info.set_style(`margin-left: ${px(3.4)}; margin-bottom: ${px(Math.max(0, 3.3 - descent))}; spacing: ${px(1.1)};`);
        this._weather.set_style(`spacing: ${px(.45)};`);
        this._weather.translation_y = Math.round((.3 - Math.min(3.3, descent)) * cqw * scale);
        this._song.set_style(`margin-right: ${px(3.2)}; margin-top: ${px(3)}; spacing: ${px(.6)};`);
        this._styleInk();
        this._move();
    }

    _styleInk() {
        const cqw = this._width / this._theme.scale_factor / 100;
        const px = n => `${Math.round(n * cqw)}px`;
        const label = (size, color) => `font-size: ${(size * cqw * .75).toFixed(2)}pt; color: ${color};`;
        const drift = this._ink === 'drift';
        const infoColor = this._ink === 'clothesline-day' ? '#2a2530' : 'white';
        const songColor = this._ink === 'overlap-day' ? '#332a52' : infoColor;
        const rgb = drift ? '22, 10, 58' : '16, 22, 40';
        const shadow = (y, blur, alpha) => `0 ${px(y)} ${px(blur)} rgba(${rgb}, ${alpha})`;
        // Each label can paint one shadow. Use a tight halo for the glyphs and a wider one behind it.
        const clockTight = drift ? shadow(.12, .7, .85) : shadow(.08, .55, .75);
        const clockWide = drift ? shadow(0, 2.8, .65) : shadow(0, 1.8, .6);
        const smallTight = drift ? shadow(.08, .45, .95) : shadow(.08, .4, .75);
        const smallWide = drift ? shadow(0, 1.55, .8) : shadow(0, 1.6, .6);
        const ink = (color, halo) => color === 'white' ? halo : 'none';
        this._clock.setStyle(label(4.1, infoColor), ink(infoColor, clockTight), ink(infoColor, clockWide));
        this._temperature.setStyle(label(1.5, infoColor), ink(infoColor, smallTight), ink(infoColor, smallWide));
        this._songText.setStyle(`${label(1.45, songColor)} max-width: ${px(88)};`,
            ink(songColor, smallTight), ink(songColor, smallWide));
        this._weatherIcon.set_style(`icon-size: ${px(1.95)}; color: ${infoColor}; icon-shadow: ${ink(infoColor, smallTight)};`);
        this._songIcon.set_style(`icon-size: ${px(1.7)}; color: ${songColor}; icon-shadow: ${ink(songColor, smallTight)};`);
    }

    setScene(id, hour) {
        this._scene = id;
        this.setHour(hour);
        this._syncInfo();
        this._watchSong();
    }

    setHour(hour) {
        const ink = overlayInk(this._scene, hour);
        if (ink !== this._ink) {
            this._ink = ink;
            this._styleInk();
        }
    }

    syncWeather() {
        const weather = this._data.weather;
        if (weather) {
            this._weatherIcon.gicon = weather.icon;
            this._temperature.text = weather.temperature;
        }
        this._syncInfo();
    }

    _syncInfo() {
        const showInfo = !!this._scene && this._scene !== 'overlap';
        const showClock = showInfo && this._settings.get_boolean('screen-saver-clock');
        this._clock.actor.opacity = showClock ? 255 : 0;
        this._weather.visible = showInfo && !!this._data.weather && this._settings.get_boolean('screen-saver-weather');
        this._info.visible = showClock || this._weather.visible;
    }

    _syncClock() {
        const now = GLib.DateTime.new_now_local();
        const time = now.format(timeFormat());
        this._clock.text = time;
        this._data.dateText = now.format('%A, %B %-d');
        const minute = Math.floor(now.to_unix() / 60);
        if (minute !== this._minute) {
            this._minute = minute;
            this._offset = (this._offset + 1) % 16;
            this._move();
        }
    }

    _move() {
        // Each minute moves one side of the overlay around an 8 px square.
        const step = this._offset * 2;
        const x = step < 8 ? step : step < 16 ? 8 : step < 24 ? 24 - step : 0;
        const y = step < 8 ? 0 : step < 16 ? step - 8 : step < 24 ? 8 : 32 - step;
        const scale = this._theme.scale_factor;
        this._info.translation_x = x * scale;
        this._info.translation_y = -y * scale;
        this._song.translation_x = -x * scale;
        this._song.translation_y = y * scale;
    }

    _watchSong() {
        const show = !!this._scene && this._settings.get_boolean('screen-saver-song');
        if (show && !this._media) {
            this._media = acquireMediaController();
            this._media.connectObject('changed', () => this._syncSong(), this);
        } else if (!show && this._media) {
            this._media.disconnectObject(this);
            this._media = null;
            releaseMediaController();
        }
        this._syncSong();
    }

    _syncSong() {
        const source = this._media;
        const player = source?.playing ? source.player : source?.players.find(item => item.status === 'Playing');
        const title = player?.trackTitle?.trim();
        this._song.visible = !!title;
        if (title) {
            const artist = player.trackArtists.join(', ');
            this._songText.text = artist ? `${title}, ${artist}` : title;
        }
    }

    freeze() {
        this._theme.disconnectObject(this);
        this._interface.disconnectObject(this);
        this._settings.disconnectObject(this);
        this._releaseClock?.();
        this._releaseClock = null;
        if (this._media) {
            this._media.disconnectObject(this);
            releaseMediaController();
            this._media = null;
        }
    }

    destroy() {
        this.freeze();
        this.actor.destroy();
    }
}

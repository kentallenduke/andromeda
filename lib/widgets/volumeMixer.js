import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {appVolumeStream, audioDeviceName, streamPort} from '../audioDevice.js';
import {appIcon} from '../appIconOverrides.js';
import {outputDeviceIcon} from '../audioIcons.js';
import {unmuteOnRelease} from '../mutedLevel.js';
import {setSliderMuted, SliderFill, SLIDER_THUMB_HEIGHT} from '../slider.js';
import {accessible, button, label, localCardLayout} from './localWidget.js';
import {singleLineText} from './text.js';
import {allocateMeter, widgetScale} from './systemDrawing.js';

let sharedMixer = null;

export class WidgetMixer {
    constructor() {
        this.users = new Set();
        this.control = Volume.getMixerControl();
        this.settings = new Gio.Settings({schema_id: 'org.gnome.desktop.sound'});
        this.streams = new Set();
        this.control.connectObject('default-sink-changed', () => this.sync(),
            'stream-added', () => this.sync(), 'stream-removed', () => this.sync(),
            'stream-changed', () => this.sync(), 'state-changed', () => this.sync(), this);
        this.settings.connectObject('changed::allow-volume-above-100-percent', () => this.sync(), this);
        Shell.AppSystem.get_default().connectObject('installed-changed', () => this.sync(), this);
        this.sync();
    }

    sync() {
        this.sink = this.control.get_default_sink();
        this.apps = this.control.get_sink_inputs().filter(appVolumeStream);
        const streams = new Set([this.sink, ...this.apps].filter(Boolean));
        for (const stream of this.streams) if (!streams.has(stream)) stream.disconnectObject(this);
        for (const stream of streams) {
            if (this.streams.has(stream)) continue;
            stream.connectObject('notify::volume', () => this.emit(), 'notify::is-muted', () => this.emit(),
                'notify::description', () => this.emit(), 'notify::name', () => this.emit(),
                'notify::port', () => this.emit(), this);
        }
        this.streams = streams;
        this.maximum = this.settings.get_boolean('allow-volume-above-100-percent')
            ? this.control.get_vol_max_amplified() / this.control.get_vol_max_norm() : 1;
        this.emit();
    }

    emit() {
        for (const callback of this.users) callback();
    }

    release(callback) {
        this.users.delete(callback);
        if (this.users.size) return;
        this.control.disconnectObject(this);
        this.settings.disconnectObject(this);
        Shell.AppSystem.get_default().disconnectObject(this);
        for (const stream of this.streams) stream.disconnectObject(this);
        this.streams.clear();
        sharedMixer = null;
    }
}

export function watchMixer(callback) {
    const source = sharedMixer ??= new WidgetMixer();
    source.users.add(callback);
    let alive = true;
    return {source, destroy: () => {
        if (!alive) return;
        alive = false;
        source.release(callback);
    }};
}

// The stock Slider handles input and accessibility; these are the QS split tracks.
const MixerSlider = GObject.registerClass(
class MixerSlider extends St.Widget {
    _init() {
        super._init({style_class: 'chromeos-qs-slider andromeda-widget-mixer-slider', x_expand: true});
        accessible(this);
        this._rest = accessible(new St.Widget({style_class: 'chromeos-qs-slider-rest'}));
        this._fill = accessible(new SliderFill({style_class: 'chromeos-qs-slider-fill'}));
        this._thumb = accessible(new St.Widget({style_class: 'chromeos-qs-slider-thumb'}));
        this.slider = new Slider(0);
        for (const child of [this._rest, this._fill, this._thumb, this.slider]) this.add_child(child);
        this.slider.connectObject('notify::value', () => {
            this._fill.progress = this.slider.value / this.slider.maximum_value;
            this.queue_relayout();
        }, this);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const w = box.get_width(), h = box.get_height(), s = widgetScale();
        const thumb = 3 * s, gap = 6 * s, height = Math.min(h, 32 * s);
        const x = Math.max(0, w - thumb) * this._fill.progress;
        const rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
        const place = (actor, start, end, sh) => allocateMeter(actor, rtl ? w - end : start, (h - sh) / 2, end - start, sh);
        place(this._fill, 0, Math.max(0, x - gap), height);
        place(this._rest, Math.min(w, x + thumb + gap), w, height);
        place(this._thumb, x, Math.min(w, x + thumb), Math.min(h, SLIDER_THUMB_HEIGHT * s));
        allocateMeter(this.slider, 0, 0, w, h);
    }
});

const MixerRow = GObject.registerClass(
class MixerRow extends St.Widget {
    _init(preview, changed) {
        super._init();
        accessible(this);
        this._preview = preview;
        this._nameLabel = label('', 'andromeda-widget-mixer-name');
        this._nameLabel.y_align = Clutter.ActorAlign.CENTER;
        this._icon = new St.Icon({icon_size: 24});
        this._muteIcon = new St.Icon({icon_size: 20});
        this._mute = button('', this._muteIcon, () => {
            if (this._stream) this._stream.change_is_muted(!this._stream.is_muted);
        }, !preview);
        this._track = new MixerSlider();
        this._track.slider.reactive = this._track.slider.can_focus = !preview;
        this._track.slider.connectObject('notify::value', () => {
            if (this._syncing || !this._stream) return;
            this._pressed = false;
            const volume = this._track.slider.value * this._normal;
            const stream = this._stream;
            const changedVolume = stream.set_volume(volume < 1 ? 0 : volume);
            if ((volume < 1) !== stream.is_muted) stream.change_is_muted(volume < 1);
            if (changedVolume) stream.push_volume();
            changed();
        }, 'drag-begin', () => (this._pressed = true), 'drag-end', () => {
            // Only a press that wrote nothing: a late level must not unmute a drag that ended at 0.
            if (this._pressed) unmuteOnRelease(this._stream, this._track.slider);
        }, this);
        for (const child of [this._nameLabel, this._icon, this._mute, this._track]) this.add_child(child);
    }

    update(data, normal, maximum, compact) {
        this._stream = data.stream;
        this._normal = normal;
        this._compact = compact;
        this._nameLabel.text = singleLineText(data.name);
        this._nameLabel.visible = !compact;
        this._icon.gicon = data.icon;
        this._muteIcon.icon_name = data.muted ? 'audio-volume-muted-symbolic' : 'audio-volume-high-symbolic';
        this._mute.visible = !compact;
        this._mute.accessible_name = `${data.muted ? 'Unmute' : 'Mute'} ${data.name}`;
        const slider = this._track.slider;
        slider.accessible_name = `${data.name} volume`;
        slider.reactive = slider.can_focus = !this._preview && !!data.stream;
        this._mute.reactive = this._mute.can_focus = slider.reactive;
        this._syncing = true;
        slider.maximum_value = maximum;
        slider.clearMarks();
        if (maximum > 1) slider.addMark(1);
        slider.value = Math.max(0, Math.min(maximum, data.volume / normal));
        setSliderMuted([this._track._fill, this._track._thumb], !!data.muted);
        this._track._fill.progress = slider.value / maximum;
        this._syncing = false;
        this._track.queue_relayout();
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const w = box.get_width(), h = box.get_height(), s = widgetScale();
        const head = this._compact ? 0 : localCardLayout(w, h, s).head;
        if (!this._compact) {
            allocateMeter(this._nameLabel, 0, 0, w, head);
            allocateMeter(this._mute, w - 32 * s, head, 32 * s, h - head);
        }
        allocateMeter(this._icon, 0, head, 32 * s, h - head);
        allocateMeter(this._track, 40 * s, head, w - (this._compact ? 40 : 80) * s, h - head);
    }
});

export const VolumeMixerWidget = GObject.registerClass(
class VolumeMixerWidget extends St.Widget {
    _init(context = {}) {
        super._init({style_class: 'andromeda-widget andromeda-widget-local andromeda-widget-volume-mixer',
            accessible_name: 'Volume mixer', clip_to_allocation: true, x_expand: true, y_expand: true});
        accessible(this);
        this._alive = true;
        this._preview = !!context.preview;
        this._spans = context.noteItem ?? {w: 4, h: 2};
        this._rows = [];
        this._empty = label('No apps are playing sound', 'andromeda-widget-local-detail');
        this.add_child(this._empty);
        this._more = button('Open Sound', label(''), () => context.openSound?.(), !this._preview);
        this._more.add_style_class_name('andromeda-widget-mixer-more');
        this.add_child(this._more);
        if (!this._preview) this._watch = watchMixer(() => this._sync());
        this.connect('destroy', () => {
            this._alive = false;
            if (this._layoutIdle) GLib.source_remove(this._layoutIdle);
            this._layoutIdle = 0;
            this._watch?.destroy();
        });
        this._sync();
    }

    containsInput(actor) {
        return this._rows.some(row => row._track.contains(actor));
    }

    _sync() {
        if (!this._alive) return;
        const source = this._watch?.source, control = source?.control;
        const sink = source?.sink;
        const themed = name => new Gio.ThemedIcon({name});
        const data = this._preview ? [
            {name: 'Speakers', volume: 0.6, icon: themed('audio-speakers-symbolic')},
            {name: 'Music', volume: 0.8, icon: themed('audio-x-generic-symbolic')},
            {name: 'Web', volume: 0.4, icon: themed('web-browser-symbolic')},
        ] : [{stream: sink, name: sink ? audioDeviceName(sink.get_description(), sink.get_name(), streamPort(sink)) : 'No output device',
            volume: sink?.volume ?? 0, muted: sink?.is_muted,
            icon: themed(outputDeviceIcon(control, sink))}, ...source.apps.map(stream => {
            const id = stream.get_application_id();
            const app = id ? Shell.AppSystem.get_default().lookup_app(id.endsWith('.desktop') ? id : `${id}.desktop`) : null;
            return {stream, name: app?.get_name() ?? stream.get_name() ?? 'Application',
                volume: stream.volume, muted: stream.is_muted,
                icon: appIcon(app) ?? stream.get_gicon() ?? themed('application-x-executable-symbolic')};
        })];
        while (this._rows.length > data.length) this._rows.pop().destroy();
        while (this._rows.length < data.length) {
            const row = new MixerRow(this._preview, () => this._sync());
            this._rows.push(row);
            this.add_child(row);
        }
        this._data = data;
        this._compact = this._spans.w < 4;
        this._rows.forEach((row, i) => row.update(data[i], control?.get_vol_max_norm() ?? 1, source?.maximum ?? 1, this._compact));
        this.accessible_name = `Volume mixer, ${data.map(row => `${row.name} ${row.muted ? 'muted' : `${Math.round(row.volume / (control?.get_vol_max_norm() ?? 1) * 100)} percent`}`).join(', ')}`;
        this._fit();
    }

    _fit() {
        const s = widgetScale(), rowHeight = (this._compact ? 40 : 88) * s;
        const height = Math.max(0, (this._height ?? 176 * s) - (this._compact ? 24 : 12) * s);
        let count = Math.max(1, Math.floor(height / rowHeight));
        if (count < this._rows.length) {
            const moreHeight = this._moreHeight ?? 24 * s;
            count = Math.max(1, Math.floor((height - moreHeight) / rowHeight));
        }
        this._count = Math.min(count, this._rows.length);
        this._rows.forEach((row, i) => { row.visible = i < this._count; });
        const more = this._rows.length - this._count;
        this._more.visible = more > 0;
        this._more.child.text = `+${more}`;
        this._more.accessible_name = `${more} more apps, Open Sound`;
        this._empty.visible = this._data.length === 1;
        this.queue_relayout();
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const w = box.get_width(), h = box.get_height(), s = widgetScale(), inset = 12 * s;
        const rowHeight = (this._compact ? 40 : 88) * s;
        this._rows.slice(0, this._count).forEach((row, i) => allocateMeter(row, inset, (this._compact ? inset : 0) + i * rowHeight, w - 2 * inset, rowHeight));
        if (this._empty.visible) allocateMeter(this._empty, inset, inset + rowHeight + 8 * s, w - 2 * inset, Math.max(0, h - rowHeight - 2 * inset - 8 * s));
        let moreHeight = 24 * s;
        if (this._more.visible) {
            const width = Math.min(Math.max(0, w - 2 * inset),
                Math.max(52 * s, Math.ceil(this._more.get_preferred_width(-1)[1])));
            const bottom = Math.max(0, h - 8 * s);
            moreHeight = Math.min(bottom, Math.max(moreHeight, Math.ceil(this._more.get_preferred_height(width)[1])));
            allocateMeter(this._more, Math.max(0, w - inset) - width, bottom - moreHeight, width, moreHeight);
        }
        if (this._height !== h || this._moreHeight !== moreHeight || this._compact !== (this._spans.w < 4)) {
            this._height = h;
            this._moreHeight = moreHeight;
            this._layoutIdle ||= GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._layoutIdle = 0;
                this._sync();
                return GLib.SOURCE_REMOVE;
            });
        }
    }
});

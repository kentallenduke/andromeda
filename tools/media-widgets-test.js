// gjs -m tools/media-widgets-test.js — real media state and widgets, without Shell.
import GLib from 'gi://GLib';
import Cairo from 'cairo';
import Gio from 'gi://Gio';

import {FakePlayer, playerXml, ROOT_XML} from './fake-mpris.js';

import {appVolumeStream} from '../lib/audioDevice.js';
import {appIcon} from '../lib/appIconOverrides.js';
import {setTimelineBezier} from '../lib/easing.js';
import {syncTextAlignment} from '../lib/textDirection.js';
import {dimWhenInsensitive} from '../lib/insensitiveOpacity.js';
import {environment, read, Signals, settle} from './widget-test-utils.js';
import {keepMutedLevel, unmuteOnRelease} from '../lib/mutedLevel.js';

Math.clamp ??= (value, lower, upper) => Math.max(lower, Math.min(upper, value));
let checks = 0;
function assert(value, message) {
    if (!value) throw new Error(message);
    checks++;
}
const near = (actual, expected, message) => assert(Math.abs(actual - expected) < 1e-6, `${message}: ${actual}`);

{
    // Stock's StreamSlider: a muted stream sends 0 to _changeSlider.
    class StreamSlider {
        constructor(stream) { this.stream = stream; this.slider = {value: 0}; }
        _changeSlider(value) { this.slider.value = value; }
        getLevel() { return this.stream.volume / 100; }
        update() { this._changeSlider(this.stream.is_muted ? 0 : this.getLevel()); }
    }
    const stream = {volume: 45, is_muted: true, change_is_muted(muted) { this.is_muted = muted; }};
    const item = new StreamSlider(stream);
    item.update();
    const restore = keepMutedLevel(item);
    near(item.slider.value, 0.45, 'a slider restyled while muted returns to its level');
    stream.volume = 60; item.update();
    near(item.slider.value, 0.6, 'a volume change while muted moves the level');
    stream.is_muted = false; item.update();
    near(item.slider.value, 0.6, 'unmuting keeps the level');
    stream.is_muted = true; item.update();
    restore();
    assert(item.slider.value === 0 && !Object.hasOwn(item, '_changeSlider'), 'teardown restores stock muted sliders');
    unmuteOnRelease(stream, {value: 0});
    assert(stream.is_muted, 'a release at zero stays muted');
    unmuteOnRelease(stream, {value: 1});
    assert(!stream.is_muted, 'a release above zero unmutes');
}

function mediaEnvironment() {
    const e = environment();
    const pidRequests = [], requests = [], subscriptions = new Map();
    let signalId = 0, mixerCalls = 0;
    const bus = {
        call(name, path, iface, method, params, type, flags, timeout, cancellable, callback) {
            (method === 'GetConnectionUnixProcessID' ? pidRequests : requests).push({name, path, iface, method, params, cancellable,
                reply: value => callback(bus, value)});
        },
        call_finish: value => ({recursiveUnpack: () => value}),
        signal_subscribe(name, iface, signal, path, arg, flags, callback) {
            subscriptions.set(++signalId, {name, callback}); return signalId;
        },
        signal_unsubscribe: id => subscriptions.delete(id),
    };
    const source = new Signals({players: []});
    const settings = new Signals({amplified: false});
    settings.get_boolean = () => settings.amplified;
    const control = new Signals({sink: null, apps: []});
    Object.assign(control, {get_default_sink: () => control.sink, get_sink_inputs: () => control.apps,
        lookup_device_from_stream: () => control.device,
        get_vol_max_norm: () => 100, get_vol_max_amplified: () => 150});
    e.bindings.Gio.File.new_for_uri = Gio.File.new_for_uri;
    Object.assign(e.bindings.Gio, {DBus: {session: bus}, DBusSignalFlags: {NONE: 0}, DBusCallFlags: {NONE: 0},
        Settings: class { constructor() { return settings; } }});
    Object.assign(e.bindings.GLib, {Variant: GLib.Variant, VariantType: GLib.VariantType});
    e.bindings.Main.panel = {statusArea: {dateMenu: {_messageList: {_messageView: {_mediaSource: source}}}}};
    class Actor extends e.Actor {
        _init(props = {}) {
            super._init({translation_x: 0, translation_y: 0, opacity: 255, ...props});
            this._preferredWidth = props.width;
            this._preferredHeight = props.height;
            this.clutter_text = new Signals({ellipsize: 0});
            this.clutter_text.set = props => Object.assign(this.clutter_text, props);
        }
        get_children() { this.alive(); return this.children; }
        contains(actor) { return actor === this || this.children.some(child => child.contains(actor)); }
        add_effect() {}
        add_style_class_name(name) { this.style_class = `${this.style_class ?? ''} ${name}`; }
        has_style_class_name(name) { return (this.style_class ?? '').split(/\s+/).includes(name); }
        remove_style_class_name(name) { this.style_class = (this.style_class ?? '').split(/\s+/).filter(value => value !== name).join(' '); }
        get_text_direction() { return 0; }
        get_preferred_width() {
            return this.vfunc_get_preferred_width?.() ?? [0, this._preferredWidth ??
                (this.text ? this.text.length * 7 : this.icon_size ?? 40) * e.bindings.St.ThemeContext.get_for_stage().scale_factor];
        }
        get_preferred_height() {
            return this.vfunc_get_preferred_height?.() ?? [0, this._preferredHeight ??
                (this.icon_size ?? 16) * e.bindings.St.ThemeContext.get_for_stage().scale_factor];
        }
        set_scale(x, y) { this.scale_x = x; this.scale_y = y; }
    }
    class Slider extends Actor {
        _init(value) { super._init(); this.maximum_value = 1; this.value = value; }
        get value() { return this._value; }
        set value(value) {
            value = Math.max(0, Math.min(this.maximum_value ?? 1, value));
            if (this._value === value) return;
            this._value = value; this.emit('notify::value');
        }
        clearMarks() { this.marks = []; }
        addMark(value) { this.marks.push(value); }
    }
    // Model the expansion contract that St.Bin and BoxLayout use. A Button's
    // nonexpanding child remains at its natural width even in a wide column.
    const scaled = value => value * e.bindings.St.ThemeContext.get_for_stage().scale_factor;
    const allocate = (actor, x, y, w, h) => actor.allocate(new e.clutter.ActorBox({x1: x, y1: y, x2: x + w, y2: y + h}));
    class BinButton extends Actor {
        get_preferred_width() { return this.child.get_preferred_width(-1); }
        get_preferred_height(width) { return this.child.get_preferred_height(width); }
        vfunc_allocate(box) {
            this.set_allocation(box);
            const child = this.child;
            const w = child.x_expand ? this.width : Math.min(this.width, child.get_preferred_width(-1)[1]);
            const h = child.y_expand ? this.height : Math.min(this.height, child.get_preferred_height(w)[1]);
            allocate(child, (this.width - w) / 2, (this.height - h) / 2, w, h);
        }
    }
    class Box extends Actor {
        _init(props) {
            super._init(props);
            this.layout_manager = {spacing: 0};
        }

        get_preferred_width() {
            const widths = this.children.map(child => child.get_preferred_width(-1)[1]);
            return [0, this._column ? Math.max(0, ...widths) : widths.reduce((a, b) => a + b, 0)];
        }
        get_preferred_height(width) {
            const heights = this.children.map(child => child.get_preferred_height(width)[1]);
            return [0, this._column ? heights.reduce((a, b) => a + b, 0) : Math.max(0, ...heights)];
        }
        vfunc_allocate(box) {
            this.set_allocation(box);
            const natural = this.children.map(child => this._column ? child.get_preferred_height(this.width)[1] : child.get_preferred_width(-1)[1]);
            const expanders = this.children.filter(child => child.x_expand).length;
            const extra = Math.max(0, this.width - natural.reduce((a, b) => a + b, 0)) / Math.max(1, expanders);
            let offset = 0;
            this.children.forEach((child, i) => {
                if (this._column) allocate(child, 0, offset, this.width, natural[i]);
                else allocate(child, offset, 0, natural[i] + (child.x_expand ? extra : 0), this.height);
                offset += this._column ? natural[i] : natural[i] + (child.x_expand ? extra : 0);
            });
        }
    }
    const themed = name => ({to_string: () => name});
    e.bindings.Gio.ThemedIcon = class {
        constructor({name}) { this.name = name; }
        to_string() { return this.name; }
    };
    Object.assign(e.bindings.St, {Widget: Actor, BoxLayout: Box, Label: Actor, Icon: Actor, Button: BinButton});
    e.bindings.St.ReducedMotion = {REDUCE: 1};
    Object.assign(e.clutter, {ActorAlign: {CENTER: 1, END: 2, FILL: 3, START: 4}, TextDirection: {RTL: 1}});
    e.clutter.EventType.SCROLL = 8;
    Object.assign(e.clutter, {ScrollDirection: {SMOOTH: 0, DOWN: 1, RIGHT: 2}, ScrollSource: {WHEEL: 0, FINGER: 1},
        ScrollFinishFlags: {HORIZONTAL: 1, VERTICAL: 2}});
    e.clutter.AnimationMode.CUBIC_BEZIER = 2;
    e.clutter.Timeline = class extends e.clutter.Timeline {
        set_actor(actor) { this.actor = actor; }
        set_cubic_bezier_progress(first, last) { this.curve = [first.x, first.y, last.x, last.y]; }
    };
    const audio = e.load('lib/audioIcons.js', 'outputDeviceIcon', {streamPort: stream => stream?.port ?? '',
        St: {...e.bindings.St, IconTheme: {new: () => ({has_icon: name =>
            ['audio-speakers-symbolic', 'audio-headphones-symbolic', 'audio-headset-symbolic', 'audio-card-symbolic',
                'audio-volume-low-symbolic', 'audio-volume-muted-symbolic'].includes(name)})}}});
    const accessible = actor => { actor.add_accessible_state(1); return actor; };
    const label = (text, style_class, maxLines) => new Actor({text, style_class, x_expand: true, maxLines});
    const button = (name, child, action, active = true) => {
        const actor = new BinButton({accessible_name: name, child, reactive: active, can_focus: active, x_expand: true});
        actor.add_child(child);
        actor.connect('clicked', () => { if (active) action(); });
        return actor;
    };
    const appSystem = new Signals({lookup_app: id => installed.get(id)});
    const bindings = {Slider, Shell: {AppSystem: {search: () => [['browser.desktop']], get_default: () => appSystem}},
        accessible, label, button, column: props => new Box({_column: true, ...props}),
        iconButton: (name, icon_name, action, active) => {
            const control = button(name, new Actor({icon_name}), action, active);
            control.get_preferred_width = control.get_preferred_height = () => [0, scaled(40)];
            control.x_expand = false;
            return control;
        },
        widgetScale: () => e.bindings.St.ThemeContext.get_for_stage().scale_factor,
        setTimelineBezier,
        adjustAnimationTime: duration => Math.round(duration * (e.bindings.St.Settings.get().slow_down_factor ?? 1)),
        mediaAnimationsEnabled: e.load('lib/titlePan.js', 'animationsEnabled').animationsEnabled,
        ...e.load('lib/motion.js', 'motionTime, STANDARD_DECELERATE'),
        RevealBounds: class {}, RoundedBoxClip: class {}, loadImage: () => new Actor(),
        localCardLayout: (w, h, scale) => ({inset: Math.min(12 * scale, w / 2, h / 2), head: Math.min(56 * scale, h)}),
        Pango: {EllipsizeMode: {END: 1}},
        Volume: {getMixerControl: () => { mixerCalls++; return control; }},
        appVolumeStream, applicationIcon: appIcon, currentApp: app => app,
        audioDeviceName: name => name, streamPort: () => '', ...audio,
        unmuteOnRelease, setSliderMuted: (actors, muted) => actors.forEach(actor => { actor.muted = muted; }),
        SliderFill: Actor, SLIDER_THUMB_HEIGHT: 40};
    const installed = new Map();
    const drawing = e.load('lib/widgets/systemDrawing.js', 'allocateMeter');
    Object.assign(bindings, drawing);
    const mediaSource = read('features/media.js');
    const excerpt = mediaSource.slice(mediaSource.indexOf('const playerApps ='), mediaSource.indexOf('const PIP_RECHECK_US')) +
        mediaSource.slice(mediaSource.indexOf('export function formatTime'), mediaSource.indexOf('function pipShortcut')) +
        mediaSource.slice(mediaSource.indexOf('export class PlayerControl'), mediaSource.indexOf('let waveSnippet')) +
        mediaSource.slice(mediaSource.indexOf('function rubberBandPosition'), mediaSource.indexOf('const MediaSliver'));
    const artEntries = new Map();
    const acquireArt = url => {
        if (!url) return null;
        let entry = artEntries.get(url);
        if (!entry) {
            entry = {url, users: 0, art: {uri: 'file:///retained/cover.png'}};
            entry.promise = Promise.resolve(entry.art);
            artEntries.set(url, entry);
        }
        entry.users++;
        return entry;
    };
    const releaseArt = entry => { if (entry && !--entry.users) artEntries.delete(entry.url); };
    const args = {...e.bindings, ...bindings, Signals: {EventEmitter: Signals}, acquireArt, releaseArt, syncTextAlignment,
        CHROMIUM: /chrom|brave|vivaldi|edge/i, MPRIS_PATH: '/org/mpris/MediaPlayer2', MPRIS_PLAYER: 'org.mpris.MediaPlayer2.Player',
        pipShortcut: () => null};
    const media = new Function(...Object.keys(args), `${excerpt.replaceAll('export ', '')};
        return {PlayerControl, MediaController, acquireMediaController, releaseMediaController, playerApp, formatTime,
            rubberBandPosition, scrollVelocity, projectPosition};`)(...Object.values(args));
    const state = e.load('lib/widgets/mediaState.js', 'ProgressTicker, watchPlayers', media);
    Object.assign(bindings, media, {acquireArt, releaseArt});
    const gate = e.load('lib/widgets/onScreen.js', 'watchOnScreen');
    const playing = e.load('lib/widgets/nowPlaying.js', 'NowPlayingWidget', {...bindings, ...state, ...gate, syncTextAlignment, dimWhenInsensitive});
    const mixer = e.load('lib/widgets/volumeMixer.js', 'VolumeMixerWidget, WidgetMixer, watchMixer', {...bindings, appIcon});
    function player(name, status = 'Paused') {
        const p = new Signals({status, canPlay: true, canGoNext: true, canGoPrevious: true, _busName: name,
            trackTitle: `${name} song`, trackArtists: ['Artist'], trackCoverUrl: '',
            app: {get_name: () => name, get_icon: () => themed(name), activate: () => { p.activated = true; }},
            _mprisProxy: {Identity: name}, _playerProxy: {Rate: 1,
                Metadata: {'mpris:trackid': new GLib.Variant('o', '/track/one'), 'mpris:length': new GLib.Variant('x', 220e6)},
                get_cached_property: () => ({unpack: () => true})}});
        p.playPause = () => { p.toggled = true; };
        return p;
    }
    function stream(name, props = {}) {
        const s = new Signals({volume: 60, is_muted: false, ...props});
        Object.assign(s, {get_application_id: () => name, get_name: () => name, get_description: () => name,
            get_gicon: () => themed(name), change_is_muted: value => { s.is_muted = value; s.emit('notify::is-muted'); },
            set_volume: value => { s.volume = value; return true; }, push_volume: () => { s.pushes = (s.pushes ?? 0) + 1; }});
        return s;
    }
    return {...e, ...state, ...playing, ...mixer, ...media, artEntries, pidRequests, source, settings, animationSettings: e.settings,
        control, installed, player, stream,
        requests, subscriptions, bus, mixerCalls: () => mixerCalls};
}

function scroll(e, widget, dx, dy, {finish = 0, wheel = false, discrete = false} = {}) {
    return widget.vfunc_captured_event({type: () => e.clutter.EventType.SCROLL,
        get_scroll_direction: () => discrete ? e.clutter.ScrollDirection.DOWN : e.clutter.ScrollDirection.SMOOTH,
        get_scroll_delta: () => [dx, dy], get_time: () => e.bindings.GLib.get_monotonic_time() / 1000,
        get_scroll_finish_flags: () => finish,
        get_scroll_source: () => wheel ? e.clutter.ScrollSource.WHEEL : e.clutter.ScrollSource.FINGER});
}

{
    const app = id => ({get_application_id: () => id});
    assert(appVolumeStream(app('org.gnome.Music')), 'ordinary app streams are included');
    assert(!appVolumeStream({...app('music'), is_event_stream: true}), 'event sounds are excluded');
    assert(!appVolumeStream({...app('music'), is_virtual: true}), 'virtual streams are excluded');
    for (const id of ['org.gnome.Shell', 'org.gnome.Shell.Extensions', 'gnome-shell'])
        assert(!appVolumeStream(app(id)), `${id} streams are excluded`);
    assert(appVolumeStream(app(null)), 'anonymous app streams are retained');
    for (const path of ['features/qsDetails.js', 'lib/widgets/volumeMixer.js'])
        assert(read(path).includes('.filter(appVolumeStream)'), `${path} uses the shared filter`);
}

{
    class InjectionManager {
        constructor() { this.restore = []; }
        overrideMethod(object, name, factory) {
            const original = object[name];
            this.restore.push(() => { object[name] = original; });
            object[name] = factory(original);
        }
        clear() { this.restore.forEach(restore => restore()); }
    }
    const {acquireOutputIcons, outputHeadphoneIcon, outputHeadphoneKind} = environment().load(
        'lib/audioIcons.js', 'acquireOutputIcons, outputHeadphoneIcon, outputHeadphoneKind',
        {InjectionManager, streamPort: stream => stream.port});
    const stock = 'audio-volume-medium-symbolic';
    const headset = 'audio-headset-symbolic';
    const headphones = 'audio-headphones-symbolic';
    let deviceName = headset;
    let devicePort = '';
    let card = null;
    const device = new Signals({get_icon_name: () => deviceName, get_port: () => devicePort});
    const sink = new Signals({volume: 50, is_muted: false, get_card_index: () => 1});
    const output = new Signals({
        _control: new Signals({lookup_device_from_stream: () => device, lookup_card_id: () => card}),
        stream: sink,
        getIcon: () => stock,
        _updateIcon() {},
        showOSD() {
            assert(this.getIcon() === stock, 'showOSD still uses the stock icon');
            assert(outputHeadphoneKind(this) === headset, 'device kind ignores the showOSD guard');
            return outputHeadphoneIcon(this);
        },
    });
    assert(outputHeadphoneIcon(output) === null, 'headset glyph requires an acquired override');
    assert(outputHeadphoneKind(output) === null, 'headphone kind requires an acquired override');
    const release = acquireOutputIcons(output);
    const releaseShared = acquireOutputIcons(output);
    assert(outputHeadphoneIcon(output) === headset, 'acquired override reports the headset device glyph');
    assert(output.getIcon() === headset, 'the shared override supplies the headset glyph');
    assert(output.showOSD() === headset, 'headset glyph ignores the showOSD guard');
    sink.is_muted = true;
    assert(outputHeadphoneKind(output) === headset, 'muted sink keeps its device kind');
    assert(outputHeadphoneIcon(output) === headset && output.getIcon() === headset,
        'muted sink keeps the headset glyph');
    sink.is_muted = false;
    sink.volume = 0;
    assert(outputHeadphoneKind(output) === headset, 'zero volume keeps the device kind');
    assert(outputHeadphoneIcon(output) === headset && output.getIcon() === headset,
        'zero volume keeps the headset glyph');
    sink.volume = 50;
    release();
    assert(output.getIcon() === headset, 'the remaining user keeps the headset override active');
    const boundGetIcon = output.getIcon.bind(output);
    releaseShared();
    assert(output.getIcon() === stock, 'the last release restores the stock glyph');
    assert(boundGetIcon() === stock, 'a getIcon() bound before release falls back to the stock glyph');
    assert(outputHeadphoneIcon(output) === null, 'released override no longer reports a headset glyph');
    assert(outputHeadphoneKind(output) === null, 'released override no longer reports a headphone kind');

    const releaseAgain = acquireOutputIcons(output);
    deviceName = 'audio-speakers-symbolic';
    assert(outputHeadphoneKind(output) === null, 'speakers have no headphone kind');
    assert(outputHeadphoneIcon(output) === null && output.getIcon() === stock,
        'speakers keep the stock glyph');
    devicePort = 'a2dp-output-headphones';
    assert(outputHeadphoneKind(output) === headphones, 'the UI device port identifies headphones');
    devicePort = '';
    sink.port = 'analog-output-lineout';
    card = {get_ports: () => [{port: sink.port, icon_name: headphones}]};
    assert(outputHeadphoneKind(output) === headphones, 'the active card port identifies headphones');
    card = {get_ports: () => [], get_form_factor: () => 'headphone'};
    sink.get_form_factor = () => 'handsfree';
    assert(outputHeadphoneKind(output) === headset, 'the sink form factor takes priority over the card');
    sink.get_form_factor = () => '';
    assert(outputHeadphoneKind(output) === headphones, 'the card form factor identifies headphones');
    output.stream = null;
    assert(outputHeadphoneKind(output) === null, 'an absent sink has no headphone kind');
    assert(outputHeadphoneIcon(output) === null && output.getIcon() === stock,
        'an absent sink keeps the stock glyph');
    releaseAgain();
}

{
    const e = mediaEnvironment();
    const a = e.player('A'), b = e.player('B');
    e.source.players = [a, b];
    const qs = e.acquireMediaController(), widget = new e.NowPlayingWidget();
    assert(widget._watch.source === qs && widget._player === qs.player, 'QS and widget share discovery and automatic player choice');
    b.status = 'Playing'; b.emit('changed');
    assert(widget._player === b && qs.player === b, 'starting another player updates both cards');
    a.status = 'Playing'; a.emit('changed');
    assert(widget._player === a && qs.player === a, 'most recently started playing wins in the shared controller');
    qs.dismiss(a);
    assert(widget._player === b && !qs.controls.has(a), 'QS dismissal removes the player from the widget too');
    a.status = 'Paused'; a.emit('changed'); a.status = 'Playing'; a.emit('changed');
    assert(widget._player === a, 'playing again restores a dismissed player');
    widget.destroy();
    assert(e.source.signals.length > 0, 'QS retains controller after the widget closes');
    e.releaseMediaController();
    assert(!e.source.signals.length && !e.subscriptions.size, 'last shared controller user tears down discovery');
    assert(e.formatTime(72e6) === '1:12', 'widget uses the shared time formatter');
}

{
    const e = mediaEnvironment(), player = e.player('Music', 'Playing');
    let changes = 0;
    const progress = new e.PlayerControl(player);
    progress.connectObject('position-changed', () => changes++, progress);
    assert(e.requests.length === 1 && e.requests[0].method === 'Get', 'Position is read initially');
    e.requests[0].reply([72e6]);
    e.tick(1000);
    near(progress.position, 73e6, 'position extrapolates without D-Bus');
    progress._sync();
    assert(e.requests.length === 1, 'metadata notifications without track/state changes never read Position');
    player._playerProxy.Rate = 2; progress._sync(); e.tick(1000);
    near(progress.position, 75e6, 'rate changes carry position before extrapolating at the new rate');
    player.status = 'Paused'; progress._sync();
    const stale = e.requests.at(-1);
    const seeked = [...e.subscriptions.values()][0];
    seeked.callback(null, null, null, null, null, new GLib.Variant('(x)', [100e6]));
    stale.reply([1e6]);
    e.tick(60000);
    near(progress.position, 100e6, 'Seeked supersedes late Position replies and pause freezes extrapolation');
    progress.seek(0.5);
    assert(e.requests.at(-1).method === 'SetPosition' && e.requests.at(-1).params.deepUnpack().join() === '/track/one,110000000',
        'seek uses current track id and a microsecond position');
    near(progress.position, 110e6, 'local seek feedback updates immediately');
    player._playerProxy.get_cached_property = () => ({unpack: () => false});
    const calls = e.requests.length;
    progress.seek(1);
    assert(e.requests.length === calls, 'CanSeek false suppresses seeking');
    player._playerProxy.Metadata['mpris:trackid'] = new GLib.Variant('o', '/track/two'); progress._sync();
    const cancelled = e.requests.at(-1);
    progress.destroy(); cancelled.reply([200e6]);
    assert(cancelled.cancellable.is_cancelled() && !e.subscriptions.size, 'destroy cancels reads and unsubscribes Seeked');
    assert(changes >= 3, 'position and seek signals notify listeners');
}

{
    const e = mediaEnvironment();
    let ticks = 0;
    const ticker = new e.ProgressTicker(() => ticks++);
    ticker.sync(false, false); ticker.sync(false, true); ticker.sync(true, false);
    assert(!e.timers.size && !ticks, 'paused, hidden and covered states never start a timer');
    ticker.sync(true, true);
    assert(e.timers.size === 1 && ticks === 1 && [...e.timers.values()][0].delay === 1000, 'visible playback starts a one second tick');
    ticker.sync(true, true); e.tick(1000);
    assert(e.timers.size === 1 && ticks === 2 && !e.requests.length, 'one timer extrapolates locally');
    ticker.sync(true, false);
    assert(!e.timers.size, 'covering stops the timer immediately');
    ticker.sync(true, true); ticker.sync(false, true);
    assert(!e.timers.size, 'pause stops the timer immediately');
    ticker.sync(true, true); ticker.destroy();
    assert(!e.timers.size, 'teardown removes the tick');
}

{
    const e = mediaEnvironment();
    const a = new e.NowPlayingWidget({preview: true}), b = new e.VolumeMixerWidget({preview: true});
    e.allocate(a, 368, 176); e.allocate(b, 368, 176); e.tick(0);
    assert(a.accessible_name === 'Now Playing, Sample song by Sample artist, paused', 'preview has sample metadata and accessible name');
    assert(a._elapsed.text === '1:12' && a._length.text === '3:40', 'preview progress is the specified paused sample with separate endpoint labels');
    assert(b._data.map(row => row.name).join() === 'Speakers,Music,Web', 'mixer preview uses three sample rows');
    const previewControls = a._content.children.find(child => child._row)._row.children;
    assert(previewControls.length && previewControls.every(control => !control.reactive && control.opacity === 255),
        'picker preview controls are inert but shown at full strength');
    assert(!e.requests.length && !e.subscriptions.size && !e.source.signals.length && !e.mixerCalls() && !e.timers.size,
        'previews touch no live state and leave no recurring timer');
    a.destroy(); b.destroy();
}

{
    const e = mediaEnvironment();
    const player = e.player('Music', 'Playing'); e.source.players = [player];
    const a = new e.NowPlayingWidget(), b = new e.NowPlayingWidget();
    assert(e.requests.length === 1 && e.subscriptions.size === 1, 'widgets share one position model and Seeked subscription per player');
    assert(!e.timers.size, 'unmapped playing widgets have no timer');
    e.requests[0].reply([72e6]);
    e.allocate(a, 368, 176); e.allocate(b, 176, 176);
    e.mapped(a, true); e.mapped(b, true); await settle(); e.flushIdle();
    assert(e.timers.size === 2, 'each on-screen playing widget ticks');
    e.tick(1000);
    assert(e.requests.length === 1 && a._elapsed.text === '1:13' && a._length.text === '3:40', 'widget progress advances without bus reads');
    const window = new Signals({minimized: false, showing_on_its_workspace: () => true, get_window_type: () => 0,
        get_frame_rect: () => ({x: -10, y: -10, width: 1000, height: 1000})});
    e.workspace.windows = [window]; e.display.emit('restacked'); e.flushIdle();
    assert(!e.timers.size, 'fully covering the real widget gates stops both timers');
    e.workspace.windows = []; e.display.emit('restacked'); e.flushIdle();
    player.status = 'Paused'; player.emit('changed');
    assert(!e.timers.size && e.requests.length === 2, 'pause stops widget timers and reads Position once across widgets');
    a.destroy();
    assert(e.subscriptions.size === 1, 'the other widget retains the shared source');
    b.destroy();
    assert(!e.subscriptions.size && !player.signals.length && !e.source.signals.length && !e.timers.size && !e.idles.size,
        'last widget releases every player, bus subscription, gate and source');
}

{
    const e = mediaEnvironment(), sink = e.stream('Speakers');
    sink.volume = 24;
    sink.get_icon_name = () => 'audio-volume-low-symbolic';
    e.control.device = {get_icon_name: () => 'audio-card', get_port: () => 'analog-output-speaker'};
    const music = e.stream('Music', {volume: 80}), web = e.stream('Web', {volume: 40});
    e.control.sink = sink; e.control.apps = [music, web, e.stream('org.gnome.Shell'), e.stream('events', {is_event_stream: true})];
    let opened = 0;
    const a = new e.VolumeMixerWidget({openSound: () => opened++}), b = new e.VolumeMixerWidget();
    assert(e.mixerCalls() === 1 && a._rows.length === 3, 'mixer widgets share the stock control and apply the common stream filter');
    assert(a._rows[0]._icon.gicon.to_string() === 'audio-card-symbolic' &&
        a._rows[0]._muteIcon.icon_name === 'audio-volume-high-symbolic', '24 percent unmuted output uses the device icon beside a separate mute control');
    for (const volume of [0, 24, 100]) {
        sink.volume = volume;
        for (const muted of [false, true]) {
            sink.is_muted = muted; sink.emit('notify::is-muted');
            assert(a._rows[0]._icon.gicon.to_string() === 'audio-card-symbolic' &&
                a._rows[0]._muteIcon.icon_name === (muted ? 'audio-volume-muted-symbolic' : 'audio-volume-high-symbolic'),
            'volume and mute only change the trailing control, preserving device identity');
        }
    }
    e.control.device = {get_icon_name: () => 'audio-headphones', get_port: () => 'headphones'};
    sink.emit('notify::port');
    assert(a._rows[0]._icon.gicon.to_string() === 'audio-headphones-symbolic', 'a device/port change updates the leading headphone icon even while muted');
    e.control.device = null;
    sink.emit('notify::port');
    assert(a._rows[0]._icon.gicon.to_string() === 'audio-speakers-symbolic', 'a volume glyph from a stream is rejected in favor of the device fallback');
    e.allocate(a, 176, 120); e.tick(0);
    assert(a._rows.filter(row => row.visible).length === 1 && a._more.child.text === '+2', 'rows that do not fit are dropped and counted');
    a._more.emit('clicked'); assert(opened === 1, 'overflow opens the Sound page through widget context');
    music.volume = 95; music.emit('notify::volume');
    near(a._rows[1]._track.slider.value, 0.95, 'Gvc signals update volume');
    a._rows[1]._mute.emit('clicked');
    assert(music.is_muted && a._rows[1]._mute.accessible_name === 'Unmute Music', 'mute action and accessible name follow Gvc');
    near(a._rows[1]._track.slider.value, 0.95, 'a muted stream keeps its level');
    assert(a._rows[1]._track._fill.muted && a._rows[1]._track._thumb.muted, 'a muted track turns gray');
    a._rows[1]._track.slider.emit('drag-begin');
    a._rows[1]._track.slider.emit('drag-end');
    assert(!music.is_muted && music.volume === 95 && !a._rows[1]._track._fill.muted,
        'a press that leaves the value alone unmutes at the same level');
    music.change_is_muted(true);
    a._rows[1]._track.slider.value = 0.8;
    const {slider: musicSlider} = a._rows[1]._track;
    musicSlider.emit('drag-begin');
    musicSlider.value = 0;
    music.volume = 30; music.emit('notify::volume');
    musicSlider.emit('drag-end');
    assert(music.is_muted, 'a late level cannot unmute a drag that ended at zero');
    music.pushes = 0;
    musicSlider.value = 0.8;
    assert(!music.is_muted && music.volume === 80 && music.pushes === 1, 'slider writes and pushes volume, unmuting the stream');
    e.settings.amplified = true; e.settings.emit('changed::allow-volume-above-100-percent');
    assert(a._rows.every(row => row._track.slider.maximum_value === 1.5 && row._track.slider.marks.join() === '1'),
        'allow amplified sound applies the stock maximum and 100 percent mark to every row');
    a._rows[1]._track.slider.value = 1.4;
    assert(music.volume === 140, 'amplified app volume can exceed 100 percent');
    e.settings.amplified = false; e.settings.emit('changed::allow-volume-above-100-percent');
    assert(a._rows[1]._track.slider.maximum_value === 1 && music.volume === 140, 'disabling amplification clamps the view without writing volume');
    e.control.apps = [web]; e.control.emit('stream-removed');
    assert(!music.signals.length && a._rows.length === 2, 'removed streams release signals and rows');
    const replacement = e.stream('Headphones'); e.control.sink = replacement; e.control.emit('default-sink-changed');
    assert(!sink.signals.length && a._rows[0]._nameLabel.text === 'Headphones', 'default sink switches without retaining old output watches');
    e.control.apps = []; e.control.emit('stream-removed');
    assert(a._empty.visible && !web.signals.length, 'no apps shows the empty message and releases app signals');
    a.destroy(); assert(e.control.signals.length > 0, 'one mixer remains subscribed after the first widget is destroyed');
    b.destroy();
    assert(!e.control.signals.length && !replacement.signals.length && !e.settings.signals.length && !e.timers.size,
        'last mixer releases all signals, layout sources and settings without polling');
}

{
    const e = mediaEnvironment();
    const a = e.player('Music', 'Playing'), b = e.player('Web');
    a.canGoPrevious = false;
    e.source.players = [a, b];
    const spans = {w: 4, h: 2};
    const widget = new e.NowPlayingWidget({noteItem: spans});
    e.requests.forEach(request => request.reply([72e6]));
    const controls = () => widget._content.children.find(child => child._row)?._row.children;
    const dots = () => widget._content.children.find(child => child.style_class?.includes('andromeda-widget-media-dots'));
    assert(controls().length === 3 && !controls()[0].reactive && controls()[0].opacity === 97 &&
        controls()[1].opacity === 255,
        'expanded cards have three controls with unavailable previous visibly insensitive');
    controls()[0].reactive = true;
    controls()[0].emit('notify::reactive');
    assert(controls()[0].opacity === 255, 'A re-enabled control returns to full opacity');
    assert(controls()[1].accessible_name === 'Pause', 'playing action is accessible as Pause');
    controls()[1].emit('clicked'); assert(a.toggled, 'play/pause uses the stock player method');
    assert(dots().children.length === 2, 'expanded cards expose one dot per player');
    dots().children[1].emit('clicked');
    assert(widget._player === b && widget._chosen === b, 'a dot selects its player');
    a.status = 'Paused'; a.emit('changed'); a.status = 'Playing'; a.emit('changed');
    assert(widget._player === b, 'manual choice survives another player starting');
    e.source.emit('player-removed', b);
    assert(widget._player === a && !widget._chosen && !dots(), 'closing the chosen player restores automatic selection and removes dots');
    let raised = 0;
    a._mprisProxy.CanRaise = true;
    e.bindings.global.display.list_all_windows = () => [];
    a._mprisProxy.RaiseAsync = () => { raised++; return Promise.resolve(); };
    widget._cover.emit('clicked');
    assert(raised === 1 && !a.activated, 'cover prefers MediaPlayer2.Raise');
    a._mprisProxy.CanRaise = false; widget._cover.emit('clicked');
    assert(a.activated, 'cover falls back to activating the app');
    e.allocate(widget, 368, 272);
    assert(widget._cover.width === 164 && widget._cover.height === 164, 'tall cards keep a square cover while reserving a useful text column');
    e.tick(0);
    spans.w = 2;
    e.allocate(widget, 176, 176); e.tick(0); e.allocate(widget, 176, 176);
    assert(widget._compact && widget._cover.width === 176 && widget._cover.height === 176,
        'compact cards fill the entire card with the cover');
    assert(!widget._seek && controls().length === 1 && controls()[0].accessible_name === 'Pause',
        'compact cards use only play/pause and omit progress');
    assert(widget._content.style_class.includes('media-scrim') && widget._content.children[0].child.children[0].clutter_text.line_wrap === false,
        'compact metadata uses a scrim and a single title line');
    spans.w = 6;
    e.allocate(widget, 560, 272); e.tick(0); e.allocate(widget, 560, 272);
    assert(widget._seek && controls().length === 3 && widget._cover.width === 248,
        'resizing back restores the expanded progress and controls');
    assert(widget.containsInput(widget._seek), 'the desktop host recognizes seeking as widget input');
    widget._seek.value = 0.25;
    assert(e.requests.at(-1).method === 'SetPosition', 'widget slider input seeks through the shared model');
    widget.destroy();
    assert(!e.timers.size && !e.source.signals.length && !a.signals.length && !b.signals.length,
        'resizing, selection and input leave no sources or subscriptions after teardown');
}

// Rev 3: the captured gesture moves a whole page at both card sizes and every scale.
for (const [_monitorScale, scale] of [[1, 1], [1.6666667, 1], [2, 2]]) {
    for (const w of [2, 4]) {
        for (const axis of ['x', 'y']) {
            const e = mediaEnvironment();
            e.setScale(scale);
            const a = e.player('A'), b = e.player('B'); e.source.players = [a, b];
            const widget = new e.NowPlayingWidget({noteItem: {w, h: 2}});
            e.allocate(widget, (96 * w - 16) * scale, 176 * scale);
            e.mapped(widget, true); e.flushIdle();
            const extent = axis === 'x' ? widget.width : widget.height;
            const delta = extent * 0.6 / (10 * scale);
            const page = widget._page;
            const move = amount => scroll(e, widget, axis === 'x' ? amount : 0, axis === 'y' ? amount : 0);
            const finish = axis === 'x' ? e.clutter.ScrollFinishFlags.HORIZONTAL : e.clutter.ScrollFinishFlags.VERTICAL;
            assert(move(delta) === e.clutter.EVENT_STOP, 'smooth scrolling is captured before sliders and buttons');
            assert(widget._cover.parent === page && widget._content.parent === page, 'cover and details/scrim share the moving page');
            near(page[`translation_${axis}`], -0.6 * extent, 'one scroll unit moves the page by 10 scaled pixels');
            near(page[axis === 'x' ? 'translation_y' : 'translation_x'], 0, 'the other axis stays still');
            near(page.opacity, Math.round(255 * 0.64), 'page fades toward 0.4 over one page of travel');
            assert(e.timers.size === 1 && e.timers.get(widget._scrollTimeout).delay === 150, 'gesture has only one 150ms finish timeout');
            assert(widget._player === a, 'the current player stays in place until release');
            e.tick(60);
            scroll(e, widget, 0, 0, {finish});
            assert(widget._player === b && widget._chosen === b && widget._control === widget._watch.source.controls.get(b) &&
                widget.accessible_name.includes('B song'), 'either axis past half a page plus finish selects the next player and its controls/name');
            const dots = widget._content.children.find(child => child.style_class?.includes('media-dots'));
            assert(w === 2 ? !dots : dots.children[1].opacity === 255, 'selection also updates expanded-card dots');
            assert(!e.timers.size && !widget._scrolling && widget._outgoing === page, 'release cancels the timeout and retains the old page for the slide');
            const timeline = widget._timeline;
            assert(timeline.duration >= 150 && timeline.duration <= 300 && timeline.curve.join() === '0,0,0,1',
                'release uses the shared carousel deceleration and 150–300ms duration');
            near(widget._page[`translation_${axis}`], 0.4 * extent, 'new page enters from the opposite edge');
            timeline.progress = 0.5; e.frame(0);
            near(page[`translation_${axis}`], -0.8 * extent, 'old page continues out during the animation');
            near(widget._page[`translation_${axis}`], 0.2 * extent, 'new page slides in at the same pace');
            timeline.emit('completed');
            assert(page.destroyed && !widget._outgoing && !widget._timeline && !timeline.running && timeline.actor === null &&
                !timeline.signals.length, 'completion destroys the old page and detaches its timeline');
            near(widget._page[`translation_${axis}`], 0, 'new page finishes centered');
            near(widget._page.opacity, 255, 'new page finishes opaque');
            move(-delta); e.tick(60); scroll(e, widget, 0, 0, {finish});
            assert(widget._player === a && widget._chosen === a, 'left and up return to the previous player');
            widget.destroy();
            assert(!e.timers.size && !e.subscriptions.size && !e.source.signals.length && !e.animationSettings.signals.length &&
                e.timelines.every(item => !item.running && item.actor === null), 'destroy during a slide releases all motion and media watches');
        }
    }
}

{
    const e = mediaEnvironment();
    const a = e.player('A'), b = e.player('B'); e.source.players = [a, b];
    const widget = new e.NowPlayingWidget();
    e.allocate(widget, 368, 176); e.mapped(widget, true); e.flushIdle();
    const page = widget._page;
    for (const type of [e.clutter.EventType.BUTTON_PRESS, e.clutter.EventType.MOTION])
        assert(widget.vfunc_captured_event({type: () => type}) === e.clutter.EVENT_PROPAGATE, 'clicks and seek drags propagate');
    scroll(e, widget, 2, 0.2);
    near(page.translation_x, -20, 'short swipe follows the fingers');
    scroll(e, widget, 0, 100);
    near(page.translation_x, -20, 'the initial dominant axis stays locked despite later wobble');
    scroll(e, widget, 0, 0, {finish: e.clutter.ScrollFinishFlags.VERTICAL});
    assert(widget._scrolling, 'a finish on the other axis does not release the gesture');
    e.tick(60); scroll(e, widget, 0, 0, {finish: e.clutter.ScrollFinishFlags.HORIZONTAL});
    assert(widget._player === a && !widget._outgoing && !e.timers.size, 'a short swipe snaps back to the same player');
    widget._timeline.emit('completed');
    near(page.translation_x, 0, 'snapback centers the original page');
    scroll(e, widget, -100, 0);
    near(page.translation_x, widget.width * 0.12, 'the first player rubber-bands using carousel resistance');
    near(page.opacity, Math.round(255 * (1 - 0.6 * 0.12)), 'rubber-band fade follows the resisted travel');
    e.tick(150);
    assert(!widget._scrolling && !e.timers.size && widget._player === a, 'a gap releases devices without finish flags');
    widget._timeline.emit('completed');
    scroll(e, widget, 24, 0); e.tick(150);
    assert(widget._player === b && !e.timers.size, 'a long swipe also selects the next player after a 150ms gap');
    widget._timeline.emit('completed');
    scroll(e, widget, 1, 0);
    const timeout = widget._scrollTimeout;
    widget.destroy();
    assert(!e.timers.has(timeout) && !e.timers.size && !e.animationSettings.signals.length,
        'destroy during a gesture removes its pending timeout and animation settings watches');
}

{
    const e = mediaEnvironment();
    const a = e.player('A'), b = e.player('B'); e.source.players = [a, b];
    const widget = new e.NowPlayingWidget();
    e.allocate(widget, 368, 176); e.mapped(widget, true); e.flushIdle();
    for (const [dx, dy, next] of [[0, 1, b], [0, 1, b], [-1, 0, a], [1, 0, b], [0, -1, a]]) {
        assert(scroll(e, widget, dx, dy, {wheel: true}) === e.clutter.EVENT_STOP && widget._player === next &&
            !widget._scrolling && !e.timers.size, 'each wheel notch takes exactly one step, clamping at the ends');
        assert(scroll(e, widget, dx, dy, {wheel: true, discrete: true}) === e.clutter.EVENT_STOP && widget._player === next,
            'the discrete wheel copy is stopped without doubling the step');
    }
    scroll(e, widget, 0.25, 0, {wheel: true});
    assert(widget._player === a, 'fractional wheel motion waits for a full notch');
    scroll(e, widget, 0.75, 0, {wheel: true});
    assert(widget._player === b, 'fractional wheel motion accumulates to one notch');
    widget._timeline.emit('completed');
    const page = widget._page;
    assert(scroll(e, widget, -1, 0, {discrete: true}) === e.clutter.EVENT_STOP && !widget._scrolling && !e.timers.size,
        'the discrete touchpad copy is also stopped');
    e.animationSettings.enable_animations = false;
    scroll(e, widget, -24, 0); e.tick(60);
    scroll(e, widget, 0, 0, {finish: e.clutter.ScrollFinishFlags.HORIZONTAL});
    assert(widget._chosen === a && !widget._timeline && !widget._outgoing && !e.timers.size && page.destroyed &&
        widget._page.translation_x === 0, 'animations off switches immediately on release');
    e.animationSettings.enable_animations = true;
    scroll(e, widget, 1, 0, {wheel: true});
    const timeline = widget._timeline;
    e.animationSettings.reducedMotion = e.bindings.St.ReducedMotion.REDUCE;
    e.animationSettings.emit('notify::reduced-motion');
    assert(!widget._timeline && !widget._outgoing && !timeline.running && timeline.actor === null,
        'enabling reduced motion finishes an active slide without another timer');
    widget.destroy();
}

{
    const e = mediaEnvironment();
    const a = e.player('A'), b = e.player('B'); e.source.players = [a, b];
    const widget = new e.NowPlayingWidget();
    e.allocate(widget, 368, 176);
    scroll(e, widget, 1, 0);
    e.source.emit('player-removed', b);
    assert(!widget._scrolling && !e.timers.size && widget._page.translation_x === 0, 'player removal cancels gesture travel and its timeout');
    for (const discrete of [false, true])
        assert(scroll(e, widget, 24, 0, {discrete}) === e.clutter.EVENT_PROPAGATE && !e.timers.size,
            'one player propagates smooth and discrete scrolling');
    widget.destroy();
    e.source.players = [];
    const empty = new e.NowPlayingWidget();
    assert(scroll(e, empty, 24, 0) === e.clutter.EVENT_PROPAGATE, 'zero players propagate scrolling');
    empty.destroy();
    const preview = new e.NowPlayingWidget({preview: true});
    assert(scroll(e, preview, 24, 0) === e.clutter.EVENT_PROPAGATE && !e.timers.size, 'picker previews propagate scrolling without live motion');
    preview.destroy();
}

{
    const e = mediaEnvironment();
    const a = e.player('A'), b = e.player('B'), c = e.player('C'); e.source.players = [a, b, c];
    const widget = new e.NowPlayingWidget();
    e.allocate(widget, 368, 176);
    e.animationSettings.enable_animations = false;
    scroll(e, widget, 1, 0); e.tick(20); scroll(e, widget, 8, 0);
    assert(widget._position < 0.5, 'a quick flick can release before half a page');
    scroll(e, widget, 0, 0, {finish: e.clutter.ScrollFinishFlags.HORIZONTAL});
    assert(widget._chosen === b, 'the shared velocity projection selects the next player for a quick flick');
    scroll(e, widget, -100, 0); e.tick(60);
    scroll(e, widget, 0, 0, {finish: e.clutter.ScrollFinishFlags.HORIZONTAL});
    assert(widget._chosen === a, 'a long reverse gesture returns to the first player');
    scroll(e, widget, 100, 0); e.tick(60);
    scroll(e, widget, 0, 0, {finish: e.clutter.ScrollFinishFlags.HORIZONTAL});
    assert(widget._chosen === b, 'even travel past several pages selects at most one player away');
    a.status = 'Playing'; a.emit('changed');
    assert(widget._player === b, 'a swipe choice survives a different player starting');
    e.source.emit('player-removed', b);
    assert(widget._player === a && !widget._chosen, 'closing the swipe choice restores automatic player choice');
    widget.destroy();
    assert(!e.timers.size && !e.source.signals.length, 'projected gestures leave no timers or subscriptions');
}

{
    const e = mediaEnvironment();
    const empty = new e.NowPlayingWidget();
    assert(empty.accessible_name === 'Now Playing, Nothing playing' && empty._content.children.length === 2,
        'no players and no music apps shows the empty state without a launch button');
    const centered = widget => {
        for (const [_monitorScale, scale] of [[1, 1], [1.6666667, 1], [2, 2]]) {
            e.setScale(scale);
            for (const [w, h] of [[176, 176], [368, 176], [560, 272]]) {
                widget._content.get_preferred_height = () => [0, widget._content.children.length === 3 ? 100 * scale : 68 * scale];
                e.allocate(widget, w * scale, h * scale);
                near(widget._content.box.y1 + widget._content.box.get_height() / 2, h * scale / 2,
                    'entire empty group is vertically centered at every span and scale');
                near(widget._content.box.x1 + widget._content.box.get_width() / 2, w * scale / 2,
                    'empty group is horizontally centered');
                assert(widget._content.children.every(child => child.x_align === e.clutter.ActorAlign.CENTER && !child.x_expand),
                    'icon, label and optional launch button center within the group');
            }
        }
        e.setScale(1);
    };
    centered(empty);
    empty.destroy();
    const launches = [];
    for (const id of ['io.bassi.Amberol.desktop', 'org.gnome.Rhythmbox3.desktop', 'org.gnome.Music.desktop'])
        e.installed.set(id, {activate: () => launches.push(id)});
    const music = new e.NowPlayingWidget();
    centered(music);
    music._content.children.at(-1).emit('clicked');
    assert(launches.join() === 'org.gnome.Music.desktop', 'Play music launches the first installed app in spec order');
    music.destroy();
    assert(!e.timers.size && !e.requests.length && !e.source.signals.length, 'empty states perform no player reads or polling');
}

{
    const e = mediaEnvironment(), player = e.player('Test player');
    e.source.players = [player];
    const spans = {w: 4, h: 2};
    const widget = new e.NowPlayingWidget({noteItem: spans});
    e.requests[0].reply([72e6]);
    for (const [_monitorScale, scale] of [[1, 1], [1.6666667, 1], [2, 2]]) {
        e.setScale(scale);
        for (const [w, h] of [[4, 2], [6, 3], [4, 4], [8, 4]]) {
            Object.assign(spans, {w, h});
            e.allocate(widget, (w * 96 - 16) * scale, (h * 96 - 16) * scale);
            const cover = widget._cover, content = widget._content;
            const app = content.children[0].child, titles = content.children[1].child;
            near(content.box.x1 - cover.box.x2, 16 * scale, 'expanded text begins exactly 16dp after the cover');
            near(cover.child.width, cover.width, 'cover surface fills its button, including the no-art plate');
            near(app.width, content.width, 'app line fills its text column instead of centering at natural width');
            near(titles.width, content.width, 'title and artist begin at the left of the full text column');
            near(app.box.x1, 0, 'app line starts at the left edge');
            near(titles.box.x1, 0, 'title/artist start at the same left edge');
            near(widget._seek.width, content.width, 'progress spans the full text column');
            near(widget._times.width, content.width, 'elapsed and length span the same column');
            near(widget._elapsed.box.x1, 0, 'elapsed starts below the left endpoint');
            near(widget._length.box.x2, content.width, 'length ends below the right endpoint');
            assert(widget._length.style.includes('text-align: right') && app.children[0].icon_size === 14,
                'length is right-aligned and app icon is 14dp');
            assert(titles.children[0].maxLines === 2 && titles.children[0].clutter_text.line_wrap &&
                titles.children[0].clutter_text.ellipsize === 1 &&
                titles.children[1].has_style_class_name('andromeda-widget-media-artist'), 'title wraps with ellipsis and artist has its 14sp style');
            const controls = content.children.find(child => child._row);
            near(controls._row.box.x1 + controls._row.width * controls._row.scale_x / 2,
                content.width / 2, 'transport buttons are centered under the progress');
        }
    }
    assert(widget._cover.child._icon.gicon.to_string() === 'Test player' && !widget._cover.child._image,
        'an active player without art shows its app icon on the cover plate');
    widget.destroy();
    assert(!e.timers.size && !e.subscriptions.size && !e.source.signals.length, 'expanded geometry introduces no timers or retained subscriptions');
    const css = read('stylesheet.css');
    assert(/\.andromeda-widget-media-title \{[^}]*font-size: 12pt;[^}]*font-weight: 500;/u.test(css) &&
        /\.andromeda-widget-media-artist \{ font-size: 10.5pt;/u.test(css), 'title and artist use the scaled equivalents of 16px and 14px');
    assert(read('features/dynamicColor.js').includes("strong('media-cover'), {'background-color': hex(c.primaryContainer), 'color': hex(c.onPrimaryContainer)}"),
        'no-art plates use primary-container Material roles');
}

{
    const e = mediaEnvironment();
    e.control.sink = e.stream('Speakers');
    e.control.apps = Array.from({length: 6}, (_, i) => e.stream(`App ${i + 1}`));
    const spans = {w: 2, h: 2};
    const widget = new e.VolumeMixerWidget({noteItem: spans});
    e.allocate(widget, 176, 176); e.tick(0); e.allocate(widget, 176, 176);
    assert(widget._rows.every(row => !row._nameLabel.visible && !row._mute.visible), '2×2 rows show only the app/device icon and slider');
    assert(widget._count === 3 && widget._more.child.text === '+4', '2×2 reserves room for its overflow chip');
    assert(widget._more.width === 52 && widget._more.height === 24, 'the overflow chip keeps its baseline size at normal text size');
    widget._more.child._preferredWidth = 74.5;
    widget._more.child._preferredHeight = 34.5;
    e.allocate(widget, 176, 176); e.tick(0); e.allocate(widget, 176, 176);
    assert(widget._more.width === 75 && widget._more.height === 35 && widget._more.box.x2 === 164 && widget._more.box.y2 === 168,
        'the overflow chip grows to whole pixels and keeps its bottom-right anchor');
    assert(widget._count === 2 && widget._more.child.text === '+5' && widget._rows[1].box.y2 <= widget._more.box.y1,
        'a taller overflow chip drops the last row even when the card size stays the same');
    spans.w = 4; spans.h = 4;
    e.allocate(widget, 368, 368); e.tick(0); e.allocate(widget, 368, 368);
    assert(widget._rows.every(row => row._nameLabel.visible && row._mute.visible), 'expanded mixer rows expose app names and mute controls');
    assert(widget._rows[0].box.x1 === 12 && widget._rows[0].box.y1 === 0 && widget._rows[0]._nameLabel.height === 56,
        'named mixer rows have the exact Files/Notes 56dp header and 12dp side inset');
    assert(widget._count === 3 && widget._more.child.text === '+4', 'expanded mixer reserves the full local-card header for each named row');
    e.control.apps = []; e.control.emit('stream-removed');
    assert(widget._empty.visible && widget._empty.text === 'No apps are playing sound', 'empty mixer retains the output row and hint');
    widget.destroy();
    assert(!e.timers.size && !e.control.signals.length && !e.settings.signals.length, 'compact/expanded transitions leave no sources');
}

// Run the real shared snapshot/refcount path with native Gio. Decode/color
// preparation is separate; these tests verify the retained files and cancellation.
{
    const directory = GLib.dir_make_tmp('andromeda-media-art-test-XXXXXX');
    const original = Gio.File.new_for_path(`${directory}/browser.png`);
    const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 16, 16);
    const cr = new Cairo.Context(surface); cr.setSourceRGB(0.2, 0.4, 0.6); cr.paint();
    surface.writeToPNG(original.get_path()); cr.$dispose();
    const png = original.load_bytes(null)[0];
    const source = read('features/media.js'), deletions = [], downloads = [], decoded = [];
    const responses = new Map();
    const limit = 8 * 1024 * 1024;
    let reading;
    const removeArt = file => {
        const promise = new Promise(resolve => file.delete_async(GLib.PRIORITY_DEFAULT, null, (object, result) => {
            try { object.delete_finish(result); } catch { /* Canceled before file creation. */ }
            resolve();
        }));
        deletions.push(promise); return promise;
    };
    const args = {Gio, GLib, preparedArt: new Map(), removeArt, cancelImage: token => token.cancel(),
        prepareArtImage: async entry => { decoded.push(entry.url); return {upscaled: null}; },
        prepareArtScheme: async () => null,
        Soup: {Status: {OK: 200}, MessageFlags: {NO_REDIRECT: 2}, Message: {new(method, url) {
            const response = responses.get(url) ?? {};
            return {method, url, response,
                get_uri: () => GLib.Uri.parse(url, GLib.UriFlags.ENCODED),
                get_status: () => response.status ?? 200,
                get_response_headers: () => ({get_content_length: () => 0, get_one: () => response.location}),
                add_flags(flags) { this.flags = flags; }};
        }},
            Session: class {
                constructor(options) { this.options = options; }
                send_async(message, priority, cancellable, callback) {
                    const download = {message, session: this, bytesRead: 0, closed: false};
                    downloads.push(download);
                    assert(!Object.hasOwn(this.options, 'proxy_resolver') && message.flags === 2,
                        'cover requests use the default proxy resolver and handle redirects themselves');
                    GLib.idle_add(priority, () => {
                        callback(this, {download, cancellable});
                        return GLib.SOURCE_REMOVE;
                    });
                }
                send_finish({download, cancellable}) {
                    cancellable.set_error_if_cancelled();
                    const {response} = download.message;
                    const size = response.size ?? png.get_size();
                    return {
                        read_bytes_async(count, priority, readCancellable, callback) {
                            assert(readCancellable === cancellable, 'body reads reuse the request cancellable');
                            reading?.();
                            GLib.idle_add(priority, () => {
                                const length = Math.min(count, size - download.bytesRead);
                                download.bytesRead += length;
                                callback(this, response.size === undefined && length ? png : new GLib.Bytes(new Uint8Array(length)));
                                return GLib.SOURCE_REMOVE;
                            });
                        },
                        read_bytes_finish(bytes) { cancellable.set_error_if_cancelled(); return bytes; },
                        close_async(_priority, _cancellable, callback) { download.closed = true; callback(this, null); },
                        close_finish() {},
                    };
                }
                abort() { this.aborted = true; }
            }}};
    const code = source.slice(source.indexOf('function artAsync'), source.indexOf('function loadArt')) +
        source.slice(source.indexOf('async function removeArtFiles'), source.indexOf('// Tiny browser')) +
        source.slice(source.indexOf('const ART_BYTE_LIMIT'), source.indexOf('// GNOME only knows'));
    const art = new Function(...Object.keys(args), `${code.replaceAll('export ', '')}; return {acquireArt, releaseArt};`)(...Object.values(args));
    const entry = art.acquireArt(original.get_uri()), other = art.acquireArt(original.get_uri());
    assert(entry === other && entry.users === 2, 'cards share one native-file snapshot and request');
    const prepared = await entry.promise;
    assert(prepared?.uri.startsWith('file://') && prepared.uri !== original.get_uri(), 'art is retained as a native file URI');
    original.delete(null);
    const retained = Gio.File.new_for_uri(prepared.uri);
    const privateDir = retained.get_parent();
    assert((privateDir.query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null)
        .get_attribute_uint32('unix::mode') & 0o777) === 0o700, 'art snapshots have private directories');
    assert(retained.load_bytes(null)[0].equal(png), 'cover survives Chromium deleting its original PNG');
    art.releaseArt(entry);
    assert(retained.query_exists(null), 'a second art user retains the snapshot');
    art.releaseArt(other);
    for (let i = 0; i < 4 && privateDir.query_exists(null); i++) {
        await settle();
        await Promise.all(deletions);
    }
    assert(!retained.query_exists(null) && !privateDir.query_exists(null),
        'last art release removes the retained file and directory');

    const largeFile = Gio.File.new_for_path(`${directory}/oversized.png`);
    const output = largeFile.create(Gio.FileCreateFlags.PRIVATE, null);
    output.truncate(limit + 1, null);
    output.close(null);
    const symlink = Gio.File.new_for_path(`${directory}/linked.png`);
    symlink.make_symbolic_link(largeFile.get_path(), null);
    for (const input of [largeFile.get_uri(), symlink.get_uri(), `file://example.org${largeFile.get_path()}`]) {
        const rejected = art.acquireArt(input);
        assert(await rejected.promise === null && !rejected.sourceFile && !decoded.includes(input),
            'oversized, symlinked or nonlocal files are rejected before decode');
        art.releaseArt(rejected);
    }
    largeFile.delete(null);
    symlink.delete(null);

    const remote = art.acquireArt('https://example.com/browser.png');
    const remoteArt = await remote.promise;
    assert(downloads.length === 1 && downloads[0].message.method === 'GET' &&
        Gio.File.new_for_uri(remoteArt.uri).load_bytes(null)[0].equal(png), 'HTTPS art downloads asynchronously into the same shared native-file path');
    art.releaseArt(remote); await settle(); await Promise.all(deletions);

    const lanUrl = 'http://10.0.0.5/browser.png';
    const lan = art.acquireArt(lanUrl);
    const lanArt = await lan?.promise;
    assert(lanArt && downloads.at(-1).message.url === lanUrl &&
        Gio.File.new_for_uri(lanArt.uri).load_bytes(null)[0].equal(png), 'HTTP art from a private address is accepted');
    art.releaseArt(lan);

    const lanRedirectUrl = 'https://example.com/lan-redirect.png';
    responses.set(lanRedirectUrl, {status: 307, location: lanUrl});
    const lanRedirect = art.acquireArt(lanRedirectUrl);
    assert(await lanRedirect.promise && downloads.at(-2).message.url === lanRedirectUrl && downloads.at(-1).message.url === lanUrl,
        'an HTTPS redirect can lead to HTTP art at a private address');
    art.releaseArt(lanRedirect);

    const redirected = 'https://example.com/redirect.png';
    responses.set(redirected, {status: 302, location: '/exact.png'});
    responses.set('https://example.com/exact.png', {size: limit});
    const exact = art.acquireArt(redirected);
    const exactArt = await exact.promise;
    assert(exactArt && downloads.at(-2).bytesRead === 0 && downloads.at(-1).bytesRead === limit,
        'a relative HTTPS redirect is followed without reading its body and the exact limit is accepted');
    art.releaseArt(exact);

    const over = 'https://example.com/oversized.png';
    const fileRedirect = 'https://example.com/file-redirect.png';
    responses.set(over, {size: limit + 65536});
    responses.set(fileRedirect, {status: 302, location: original.get_uri()});
    for (const url of [over, fileRedirect]) {
        const rejected = art.acquireArt(url);
        assert(await rejected.promise === null && !rejected.sourceFile && !decoded.includes(url),
            'a rejected network source never reaches the decoder or leaves a snapshot');
        art.releaseArt(rejected);
    }
    assert(downloads.at(-1).message.url === fileRedirect && downloads.at(-1).bytesRead === 0,
        'a redirect to a local file is refused before sending or reading its body');
    assert(downloads.find(({message}) => message.url === over).bytesRead === limit + 1,
        'unknown-length overflow stops at the first excess byte');

    const canceled = art.acquireArt('https://example.com/canceled.png');
    await new Promise(resolve => { reading = resolve; });
    art.releaseArt(canceled); await canceled.promise; await settle(); await Promise.all(deletions);
    assert(canceled.cancellable.is_cancelled() && !canceled.sourceFile && !decoded.includes(canceled.url),
        'the last release during a body read cancels I/O and removes the partial snapshot');
    assert(downloads.every(download => download.session.aborted) && downloads.at(-1).closed,
        'all cover sessions and canceled body streams are closed');
    assert(!args.preparedArt.size, 'art cache releases every entry');
    Gio.File.new_for_path(directory).delete(null);
}

for (const browser of ['chromium', 'firefox']) {
    const e = mediaEnvironment();
    let clock = 10e6;
    const fake = new FakePlayer(browser, browser === 'chromium' ? 'file:///tmp/browser-cover.png' : 'https://example.com/cover.png', () => clock);
    assert(!ROOT_XML.includes('DesktopEntry') && !playerXml('firefox').includes('name="Position"') &&
        !playerXml('firefox').includes('name="CanSeek"'), 'browser fake omits DesktopEntry and Firefox Position/CanSeek');
    const exported = Gio.DBusExportedObject.wrapJSObject(playerXml(browser), fake);
    assert(exported && Gio.DBusNodeInfo.new_for_xml(ROOT_XML).interfaces[0].name === 'org.mpris.MediaPlayer2',
        'native GJS accepts the fake player and root interface definitions');
    const metadata = new GLib.Variant('a{sv}', fake.Metadata).deepUnpack();
    assert(metadata['mpris:trackid'].get_type_string() === 'o' && metadata['mpris:length'].get_type_string() === 'x' &&
        metadata['mpris:artUrl'].get_type_string() === 's', 'fake exposes real MPRIS property names and variant types');
    const p = e.player(fake.busName, fake.PlaybackStatus);
    p.app = null;
    p._mprisProxy = {Identity: fake.Identity, CanRaise: false};
    p._playerProxy.Metadata = metadata;
    p._playerProxy.get_cached_property = name => name === 'CanSeek' ?
        (browser === 'firefox' ? null : new GLib.Variant('b', true)) : new GLib.Variant('b', true);
    p.trackTitle = metadata['xesam:title'].unpack();
    p.trackArtists = metadata['xesam:artist'].deepUnpack();
    p.trackCoverUrl = metadata['mpris:artUrl'].unpack();
    const app = {get_name: () => browser === 'chromium' ? 'Chromium' : 'Firefox',
        get_icon: () => ({to_string: () => browser}), get_windows: () => []};
    e.installed.set('browser.desktop', app);
    e.source.players = [p];
    const widget = new e.NowPlayingWidget();
    assert(widget.accessible_name.includes('First light') && !widget._seek, 'unknown Position initially hides progress');
    if (browser === 'chromium') e.requests[0].reply([fake.Position]);
    else e.requests[0].reply([undefined]);
    assert(!!widget._seek === (browser === 'chromium'), 'Firefox without Position hides progress and times');
    const appLine = widget._content.children[0].child;
    assert(appLine.children[1].text === app.get_name() && appLine.children[0].gicon.to_string() === browser,
        'browser name and icon resolve from Identity when DesktopEntry is absent');
    const source = widget._watch.source;
    let raised;
    source.raise = control => { raised = control; };
    widget._cover.emit('clicked');
    assert(raised === source.controls.get(p), 'cover calls shared browser-aware raise with the correct control');
    await settle();
    assert(e.artEntries.get(p.trackCoverUrl).users === 2, 'controller and cover share the retained art entry for file and https URLs');
    if (browser === 'chromium') {
        p._playerProxy.get_cached_property = () => new GLib.Variant('b', false);
        p.emit('changed');
        assert(widget._seek && !widget._seek.reactive && !widget._seek.can_focus, 'non-seekable browser progress is display-only');
        delete p._playerProxy.Metadata['mpris:length']; p.emit('changed');
        e.requests.at(-1).reply([fake.Position]);
        assert(!widget._seek && !widget._times, 'browser with Position but no length hides progress and times');
    }
    p.trackCoverUrl = ''; p.emit('changed');
    e.allocate(widget, 368, 176);
    assert(!widget._cover.child._image && widget._cover.child._icon.gicon.to_string() === browser &&
        widget._cover.child.width === widget._cover.width && widget._cover.child.height === widget._cover.height,
    'a browser without cover art shows its own app icon on a full-size plate');
    clock += 2e6;
    assert(fake.Position === 2e6, 'fake advances Position from real elapsed time without a timer');
    fake.Pause(); clock += 60e6;
    assert(fake.Position === 2e6, 'fake pause freezes its clock');
    fake.Next(); assert(fake.Metadata['mpris:length'].unpack() === 240e6, 'fake Next selects four-minute track');
    fake.Next(); assert(fake.Metadata['mpris:length'].unpack() === 150e6, 'fake third track is two and a half minutes');
    fake.Next(); fake.Previous(); assert(fake.index === 2, 'fake tracks cycle in both directions');
    widget.destroy();
    assert(!e.artEntries.size && !e.subscriptions.size && !e.source.signals.length, 'browser widget releases art and shared controller');
}

print(`media-widgets: ${checks} checks passed`);

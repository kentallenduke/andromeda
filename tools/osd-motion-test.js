// Display-free exercise of the production OSD actors and their motion ownership.
import Gio from 'gi://Gio';

import {ICON_POP, ICON_SHAKE, osdIconMotion} from '../lib/osdIconMotion.js';
import {ICON_MOTIONS} from '../lib/qsIconMotion.js';
import * as sliderMotions from '../lib/sliderIconMotion.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
function load(path, names, bindings) {
    const source = new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
    return new Function(...Object.keys(bindings),
        `${source.replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '')}
         return {${names}};`)(...Object.values(bindings));
}

class Signals {
    _signals = [];

    connect(name, callback) {
        this.connectObject(name, callback, null);
    }

    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this._signals.push({name: args[i], callback: args[i + 1], owner});
    }

    disconnectObject(owner) {
        this._signals = this._signals.filter(s => s.owner !== owner);
    }

    emit(name, ...args) {
        for (const signal of this._signals.filter(s => s.name === name))
            signal.callback(this, ...args);
    }
}

class Actor extends Signals {
    constructor(...args) {
        super();
        this._init(...args);
    }

    _init(props) {
        Object.assign(this, {opacity: 255, visible: true, mapped: true}, props);
        this.children = [];
    }

    add_child(actor) { this.insert_child_at_index(actor, this.children.length); }
    insert_child_at_index(actor, index) {
        actor.parent = this;
        this.children.splice(index, 0, actor);
        this.emit('child-added', actor);
    }
    remove_child(actor) {
        assert(actor.parent === this, 'remove only an owned child');
        this.children.splice(this.children.indexOf(actor), 1);
        actor.parent = null;
    }
    destroy() {
        this.emit('destroy');
        this.destroy_all_children();
        this.parent?.remove_child(this);
    }
    destroy_all_children() { this.children.slice().forEach(child => child.destroy()); }
    get_children() { return this.children.slice(); }
    get_parent() { return this.parent; }
    has_style_class_name(name) { return this.style_class === name; }
    set_pivot_point() {}
    queue_repaint() {}
    hide() { this.visible = false; }
    remove_all_transitions() { this.ease = null; }
    remove_transition(name) {
        if (this.ease && name in this.ease)
            this.ease = null;
    }
}

class Icon extends Actor {
    get icon_name() { return this.gicon?.get_names()[0]; }
    set icon_name(name) {
        this.gicon = themed(name);
        this.emit('notify::icon-name');
    }
}

class Timeline extends Signals {
    constructor(params) { super(); Object.assign(this, params); }
    start() { this.playing = true; }
    stop() { this.playing = false; }
    get_delta() { return 16; }
    get_progress() { return this.progress; }
    set_actor(actor) { this.actor = actor; }
    finish() { this.emit('completed'); }
}

const themed = name => new Gio.ThemedIcon({name});
const settings = Object.assign(new Signals(), {enable_animations: true, reducedMotion: 'normal'});
const theme = {scale_factor: 1};
const motionScale = {factor: 1};
const timers = new Map();
let timerId = 0;
const GLib = {
    PRIORITY_DEFAULT: 0,
    Source: {remove: id => timers.delete(id)},
    timeout_add_once(_priority, ms, callback) {
        const id = ++timerId;
        timers.set(id, {ms, callback});
        return id;
    },
};
function fire(id, duration) {
    assert(timers.get(id)?.ms === duration, `expected a ${duration} ms lead`);
    const {callback} = timers.get(id);
    timers.delete(id);
    callback();
}

const St = {Widget: Actor, Icon, BoxLayout: Actor, DrawingArea: Actor, ReducedMotion: {REDUCE: 'reduce'},
    ThemeContext: {get_for_stage: () => theme}, Settings: {get: () => settings}};
const Main = {uiGroup: new Actor(), layoutManager: {monitors: [{x: 0, y: 0, width: 1200, height: 800}]}};
const shadow = () => {};
const bindings = {Clutter: {Timeline, BinLayout: Actor, ActorAlign: {CENTER: 0}, AnimationMode: {LINEAR: 0}}, Gio, GLib, St,
    GObject: {registerClass: (_info, cls) => cls}, Main, global: {stage: {}},
    loadInterfaceXML: () => '<node><interface name="org.gnome.SettingsDaemon.Power.Keyboard"/></node>',
    stable: actor => actor, holdStable: () => shadow,
    motionTime: Math.round, adjustAnimationTime: ms => ms * motionScale.factor,
    setTimelineBezier: () => {},
    ICON_POP, ICON_SHAKE, ICON_MOTIONS, osdIconMotion, ...sliderMotions};
Object.assign(bindings, load('lib/motionTimeline.js', 'motionTimeline, stopMotionTimeline', bindings));
const {SliderGlyph, SliderGlyphLayout} = load('lib/sliderGlyph.js', 'SliderGlyph, SliderGlyphLayout', bindings);
const {OsdGlyph, osdMotionTime} = load('lib/osdGlyph.js', 'OsdGlyph, osdMotionTime', {...bindings, SliderGlyphLayout});
const {Osd, OsdFeature, startingGlyphState} = load('features/osd.js', 'Osd, OsdFeature, startingGlyphState',
    {...bindings, OsdGlyph, osdMotionTime,
        EMPHASIZED_DECELERATE: [], setSliderMuted: (actors, muted) => actors.forEach(actor => (actor.gray = muted))});

{
    const glyph = new OsdGlyph();
    const plane = themed('airplane-mode-symbolic');
    motionScale.factor = 2;
    glyph.setGicon(plane, {lead: 150});
    assert(glyph.gicon.equal(plane) && !glyph._timeline && glyph._elapsed === 0 && glyph._icon.opacity === 0,
        'a drawn icon opens on the t = 0 frame during the lead');
    fire(glyph._leadId, 300);
    const timeline = glyph._timeline;
    assert(timeline.duration === 2 * glyph._duration, 'drawn motion follows the Shell clock');
    glyph.setGicon(themed('airplane-mode-symbolic'));
    assert(glyph._timeline === timeline, 'repeating a state preserves its running motion');
    timeline.finish();
    glyph.setGicon(plane);
    assert(!glyph._timeline && glyph._elapsed === glyph._duration && glyph._icon.opacity === 0,
        'repeating a settled state keeps the drawn rest frame');
    glyph.setGicon(themed('airplane-mode-disabled-symbolic'));
    assert(glyph._timeline && glyph._elapsed === 0, 'changing a visible state plays immediately');
    motionScale.factor = 1;

    for (const [icon, motion] of [[themed('edit-copy-symbolic'), undefined],
        [themed('media-eject-symbolic'), undefined], [themed('media-playback-start-symbolic'), ICON_SHAKE]]) {
        glyph.setGicon(icon, {motion, lead: 150});
        const lead = glyph._leadId;
        glyph.setGicon(icon, {motion});
        assert(glyph._leadId === lead, 'an event does not restart its lead');
        fire(lead, 150);
        const running = glyph._timeline;
        glyph.setGicon(icon, {motion});
        assert(glyph._timeline === running, 'an event does not restart while playing');
        running.finish();
        glyph.setGicon(icon, {motion});
        assert(glyph._timeline && glyph._timeline !== running, 'a repeated event plays after it settles');
    }

    const fileIcon = new Gio.FileIcon({file: Gio.File.new_for_path('/icon.svg')});
    glyph.setGicon(fileIcon, {lead: 150});
    assert(glyph._icon.gicon.equal(fileIcon) && glyph._icon.scale_x === 0.6 && glyph._icon.opacity === 0,
        'non-themed icons pop with their own texture');
    fire(glyph._leadId, 150);
    glyph._timeline.finish();
    glyph.setGicon(fileIcon);
    assert(!glyph._timeline && glyph._icon.opacity === 255 && glyph._icon.scale_x === 1, 'same popped icon stays at rest');
    glyph.setGicon(fileIcon, {lead: 150});
    settings.reducedMotion = 'reduce';
    settings.emit('notify::reduced-motion');
    assert(!timers.size && glyph._icon.opacity === 255 && glyph._icon.scale_x === 1,
        'reduced motion during the lead exposes the rest frame');
    settings.reducedMotion = 'normal';
    settings.enable_animations = false;
    glyph.setGicon(plane, {lead: 150});
    assert(!timers.size && !glyph._timeline && glyph._elapsed === glyph._duration,
        'disabled animations open directly on the drawn rest frame');
    settings.enable_animations = true;
    glyph.setGicon(plane, {lead: 150});
    glyph.destroy();
    assert(!timers.size, 'destroy cancels a generic glyph lead');
}

for (const [kind, target, last, level, expected] of [
    ['volume', 0, 3, 0, 1], ['volume', 0, undefined, 0.6, 2], ['volume', 0, 0, 1.25, 4],
    ['volume', 3, 0, 0.9, 0], ['volume', 4, undefined, 1.25, 4],
    ['headphones', {level: 0.8, muted: true}, {level: 0.2, muted: true}, 0.8, {level: 0.8, muted: false}],
    ['headphones', {level: 0.6, muted: false}, {level: 0.4, muted: true}, 0.6, {level: 0.4, muted: true}],
    ['headphones', {level: 0.3, muted: false}, undefined, 0.3, {level: 0.3, muted: false}],
    ['microphone', 0, 1, 0, 1], ['microphone', 0, 0, 0, 3], ['microphone', 0, undefined, 0, 3],
    ['microphone', 3, undefined, 1, 0], ['microphone', 3, 2, 1, 2],
    ['brightness', 0.75, 0.1, 0.75, 0.5], ['brightness', 0.25, 0.9, 0.25, 0.5],
    ['brightness', 0.5, undefined, 0.5, 0.5], ['brightness', 0.75, 0.9, 0.75, 0.9],
    ['keyboard', 1, 0, 1, 0], ['keyboard', 0.5, undefined, 0.5, 0.5],
]) {
    assert(JSON.stringify(startingGlyphState(kind, target, last, level)) === JSON.stringify(expected),
        `incorrect starting frame for ${kind} at ${JSON.stringify(target)}`);
}

{
    const osd = new Osd({}, 0);
    const glyph = osd.glyph = new SliderGlyph({kind: 'volume', icon_size: 24});
    glyph.mapped = false;
    Object.assign(osd, {kind: 'volume', _sliderKind: 'volume', contentActive: true,
        slider: {value: 0.6}, fill: {}, thumb: {}});
    glyph.setIconName('audio-volume-muted-symbolic');
    osd._setMuted(true);
    osd._holdGlyph(false);
    assert(glyph._motion._waves.x.v === 0 && !glyph._timeline && !osd.fill.gray,
        'mute lead shows unmuted waves and delays the gray while unmapped');
    glyph.mapped = true;
    const lead = osd._leadId;
    for (const name of ['audio-volume-high-symbolic', 'audio-volume-muted-symbolic']) {
        glyph.setIconName(name);
        osd._setMuted(name.includes('muted'));
        assert(osd._leadId === lead && !glyph._timeline && !osd.fill.gray, 'lead coalesces requests and stream updates');
    }
    fire(lead, 120);
    assert(glyph._timeline && osd.fill.gray, 'mute cross and gray begin together');
    osd.hide(true);
    assert(!glyph._timeline && osd._lastGlyphStates.get('volume') === 0, 'hide stops motion and saves the target');
    glyph.mapped = false;
    glyph.setIconName('audio-volume-high-symbolic');
    osd._holdGlyph(false);
    assert(glyph._motion._waves.x.v === 1, 'unmuting starts at the remembered cross');
    glyph.mapped = true;
    osd._releaseGlyph();
    assert(!timers.size && glyph._timeline, 'drag release of the lead starts motion immediately');
    osd._clearContent();
    assert(!glyph._timeline, 'clearing content stops the glyph');

    const sun = new SliderGlyph({kind: 'brightness', icon_size: 24});
    sun.setLevel(0.5);
    sun.hold(0.25);
    sun.setLevel(0.25);
    sun.release();
    assert(!sun._timeline, 'coalescing back to the held starting state plays nothing');
    sun.destroy();
}

{
    const osd = new Osd({}, 0);
    const monitor = Main.layoutManager.monitors[0];
    const {actor} = osd;
    actor.allocation = {get_width: () => NaN};
    osd._openWidth(monitor, 196, 502, true, 1);
    const entrance = osd._widthTimeline;
    assert(actor.width === 56 && actor.x === 572 && osd._widthTarget === 196 && entrance.delay === 100 &&
        entrance.duration === 350, 'opening starts centered at the circle for the full lead');
    actor.allocation = {get_width: () => 122};
    osd._openWidth(monitor, 196, 502, false, 1);
    assert(osd._widthTimeline === entrance, 'the same width leaves the opening intact');
    osd._openWidth(monitor, 242, 479, false, 1);
    const resized = osd._widthTimeline;
    assert(actor.x === 539 && actor.width === 122 && osd._widthTarget === 242 && !entrance.playing &&
        resized.delay === 0 && resized.duration === 250, 'width retargets from the last visible allocation');
    resized.progress = 0.456;
    resized.emit('new-frame');
    assert(actor.width === 177 && actor.x === 512, 'each frame is centered to a whole pixel');
    resized.finish();
    assert(actor.width === -1 && actor.x === 479 && osd._widthTarget === null, 'completion restores natural width');
    osd._openWidth(monitor, 112, 544, true, 2);
    assert(actor.width === -1 && actor.x === 544, 'a two-scale circle keeps its natural width');
}

{
    const feature = new OsdFeature({}, {});
    feature._powerIcons = new Map();
    const container = new Actor({style_class: 'axb35-power-osd-container', visible: false});
    const card = new Actor({style_class: 'axb35-power-osd'});
    const icon = new Icon({style_class: 'axb35-power-osd-icon', y_align: 'center', opacity: 199});
    const originalTexture = new Actor({opacity: 187});
    icon.add_child(originalTexture);
    container.add_child(card);
    const title = new Actor();
    card.add_child(icon);
    card.add_child(title);
    feature._bindPowerCard(container);
    const view = feature._powerIcons.get(container);
    const {glyph} = view;
    assert(card.children[0] === glyph && card.children[1] === title && glyph.y_align === 'center',
        'power binding keeps the icon at its place beside the text');
    icon.icon_name = 'power-profile-balanced-symbolic';
    assert(!glyph._timeline && !glyph._leadId, 'refresh while hidden keeps the stock icon at rest');
    container.visible = true;
    container.emit('notify::visible');
    assert(icon.opacity === 199 && originalTexture.opacity === 0 && glyph._motion.from === 0 && glyph._motion.to === 1,
        'open from the previous cycle mode and leave the stock background painted');
    fire(glyph._leadId, 120);
    icon.icon_name = 'power-profile-performance-symbolic';
    assert(glyph._timeline && glyph._motion.from === 1 && glyph._motion.to === 2,
        'a visible mode change uses the last target as its starting frame');
    const replacementTexture = new Actor({opacity: 0});
    icon.add_child(replacementTexture);
    // St shows a texture once it has loaded.
    replacementTexture.opacity = 255;
    replacementTexture.emit('notify::opacity');
    assert(replacementTexture.opacity === 0, 'a texture that loads during the motion stays hidden');
    glyph._timeline.finish();
    assert(glyph._area.opacity === 0 && originalTexture.opacity === 187 && replacementTexture.opacity === 255,
        'power restores both stock textures and hides the drawing when it settles');
    container.visible = false;
    container.emit('notify::visible');
    icon.icon_name = 'power-profile-power-saver-symbolic';
    container.visible = true;
    container.emit('notify::visible');
    assert(glyph._motion.from === 2 && glyph._motion.to === 0 && glyph._leadId, 'reopening remembers the last shown mode');
    feature._unbindPowerCard(container);
    assert(!feature._powerIcons.size && !timers.size && card.children[0] === icon && card.children[1] === title &&
        icon.opacity === 199 && originalTexture.opacity === 187 && replacementTexture.opacity === 255,
        'unbinding mid-lead restores the original actors, order and opacities');
    feature._bindPowerCard(container);
    container.destroy();
    assert(!feature._powerIcons.size && !timers.size, 'companion destruction releases the binding and its sources');
}

print('OSD motion: generic play table, starting states, lead and cancellation, interrupted width and AXB35 binding PASS');

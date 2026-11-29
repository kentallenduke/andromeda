// Paint volumes, CPU atlas preparation and cache lifetime, without a Shell or GPU.
// Run: gjs -m tools/soft-shadow-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

let checks = 0;
function assert(value, message) {
    checks++;
    if (!value)
        throw new Error(message);
}
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.resolve_relative_path('lib/softShadow.js').load_contents(null)[1]);
const idles = new Map();
let nextId = 0, now = 0, clockReads = 0, uploads = 0, themeScale = 1;
const idleGLib = {PRIORITY_LOW: 300, SOURCE_REMOVE: false,
    idle_add(priority, callback) {
        assert(priority === 300, 'preparation yields to redraw and popup completion idles');
        idles.set(++nextId, callback); return nextId;
    },
    source_remove(id) { assert(idles.delete(id), 'remove only live idle sources'); },
    get_monotonic_time() { clockReads++; return now += 1000; }};
const Cogl = {PixelFormat: {RGBA_8888: 0}, Texture2D: {
    new_from_data(_ctx, width, height, _format, stride, pixels) {
        uploads++;
        assert(stride === width * 4 && pixels.length === stride * height, 'complete RGBA atlas upload');
        return pixels;
    },
}};
Object.assign(Cogl, {
    Pipeline: {new: () => ({set_layer_texture() {}, set_layer_filters() {}, set_layer_wrap_mode() {},
        add_layer_snippet() {}, get_uniform_location: () => 0, set_uniform_float() {}, set_uniform_1f() {}, set_color() {}})},
    PipelineFilter: {LINEAR: 0}, PipelineWrapMode: {CLAMP_TO_EDGE: 0}, SnippetHook: {TEXTURE_LOOKUP: 0},
    Snippet: {new: () => ({set_replace() {}})}, Color: class { init_from_4f() {} },
});
class Effect {
    get_actor() { return this.actor; }
    vfunc_set_actor(actor) { this.actor = actor; }
}
class OffscreenEffect extends Effect {
    enabledWrites = 0;
    _enabled = true;

    get enabled() { return this._enabled; }
    set enabled(value) {
        this.enabledWrites++;
        this._enabled = value;
    }
}
class Actor {
    effects = new Map();
    signals = new Map();
    _opacity = 255;

    get_effect(name) { return this.effects.get(name); }
    add_effect_with_name(name, effect) {
        this.effects.set(name, effect);
        effect.vfunc_set_actor(this);
    }
    remove_effect_by_name(name) {
        this.effects.get(name)?.vfunc_set_actor(null);
        this.effects.delete(name);
    }
    get opacity() { return this._opacity; }
    set opacity(value) {
        this._opacity = value;
        this.emit('notify::opacity');
    }
    get_parent() { return this.parent ?? null; }
    setParent(parent) {
        const oldParent = this.get_parent();
        this.parent = parent;
        this.emit('parent-set', oldParent);
    }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2) {
            const signal = args[i];
            assert(signal === 'notify::opacity' || signal === 'parent-set', `unsupported actor signal ${signal}`);
            this.signals.set(args[i + 1], {signal, owner});
        }
    }
    disconnectObject(owner) {
        for (const [callback, record] of this.signals) {
            if (record.owner === owner)
                this.signals.delete(callback);
        }
    }
    emit(signal, ...args) {
        for (const [callback, record] of this.signals) {
            if (record.signal === signal)
                callback(this, ...args);
        }
    }
}
class BoxLayout extends Actor {
    vfunc_get_paint_volume(volume) {
        if (!this.paintBounds)
            return false;
        Object.assign(volume, this.paintBounds);
        return true;
    }
}
const bindings = {Clutter: {
    Effect, OffscreenEffect,
    PipelineNode: {new: () => ({add_texture_rectangle() {}})}, ActorNode: class {},
    ActorBox: class { constructor(props) { Object.assign(this, props); } },
}, Cogl, GObject: {registerClass: klass => klass}, GLib: idleGLib,
St: {Widget: class {}, Bin: class {}, BoxLayout, Settings: {get: () => ({high_contrast: false})},
    ThemeContext: {get_for_stage: () => ({scale_factor: themeScale})}},
    global: {stage: {context: {get_backend: () => ({get_cogl_context: () => ({})})}}}};
const shadow = new Function(...Object.keys(bindings),
    source.replace(/^import .*;$/gm, '').replace(/^export /gm, '') +
    '\nreturn {prepareShadowAtlas, retainShadowCache, shadowAtlas, shadowCacheSize, preparing, shadowStats, atlases, SoftShadowEffect, ShadowedBoxLayout, addSoftShadow, removeSoftShadow, BANNER_SHADOW, pins, MAX_ATLASES, MAX_ATLAS_BYTES};')(
    ...Object.values(bindings));

const bannerShadow = {layers: shadow.BANNER_SHADOW, radius: 28, flatten: true};
const boundsName = 'andromeda-soft-shadow-bounds';
const flattenName = 'andromeda-soft-shadow-flatten';
const shadowName = 'andromeda-soft-shadow';
for (const [scale, resourceScale] of [[1, 1], [1, 1.667], [2, 2]]) {
    themeScale = scale;
    const width = 376 * scale, height = 400 * scale;
    const panel = new shadow.ShadowedBoxLayout();
    Object.assign(panel, {width, height, get_resource_scale: () => resourceScale});
    const volume = {
        get_origin() { return {...this.origin}; }, set_origin(origin) { this.origin = origin; },
        get_width() { return this.width; }, set_width(value) { this.width = value; },
        get_height() { return this.height; }, set_height(value) { this.height = value; },
    };
    panel.paintBounds = {origin: {x: 0, y: 0, z: 0}, width, height};
    const boundsAre = (x1, y1, x2, y2) => {
        const {x, y} = volume.origin;
        return x === x1 && y === y1 && x + volume.width === x2 && y + volume.height === y2;
    };
    assert(panel.vfunc_get_paint_volume(volume) && boundsAre(0, 0, width, height),
        'without a shadow the panel keeps its base paint volume');
    shadow.addSoftShadow(panel);
    assert(panel.effects.size === 1, 'callers without flatten attach only the shadow');
    const pad = 100 * scale + 1, offset = 10 * scale;
    assert(panel.vfunc_get_paint_volume(volume) && boundsAre(-pad, offset - pad, width + pad, height + offset + pad),
        `the actor paint volume covers every shadow edge at resource scale ${resourceScale}`);
    panel.paintBounds.width += 2 * pad;
    assert(panel.vfunc_get_paint_volume(volume) &&
        boundsAre(-pad, offset - pad, panel.paintBounds.width, height + offset + pad),
        'the union keeps existing paint bounds that extend past the shadow');
    const effect = panel.get_effect(shadowName);
    effect.vfunc_set_actor(null);
    assert(panel.vfunc_get_paint_volume(volume) && boundsAre(0, 0, panel.paintBounds.width, height),
        'a detached shadow leaves the base paint volume intact');
    panel.paintBounds = null;
    assert(!panel.vfunc_get_paint_volume(volume), 'the parent class can decline to provide a paint volume');

    const banner = Object.assign(new Actor(), {width, height, get_resource_scale: () => resourceScale});
    shadow.addSoftShadow(banner, bannerShadow);
    Object.assign(volume, {origin: {x: 0, y: 0, z: 0}, width, height});
    const bannerPad = 48 * scale + 1, bannerOffset = 8 * scale;
    assert(banner.get_effect(boundsName).vfunc_modify_paint_volume(volume) &&
        boundsAre(-bannerPad, bannerOffset - bannerPad, width + bannerPad, height + bannerOffset + bannerPad),
        `the bounds effect covers all banner shadow edges at resource scale ${resourceScale}`);
    shadow.removeSoftShadow(banner);
}
themeScale = 1;

const banner = new Actor();
const oldParent = new Actor();
const newParent = new Actor();
oldParent.opacity = 150;
banner.setParent(oldParent);
shadow.addSoftShadow(banner, bannerShadow);
const flatten = banner.get_effect(flattenName);
const attached = [...banner.effects.values()];
assert([...banner.effects.keys()].join() === [boundsName, flattenName, shadowName].join(),
    'effects run in bounds, flatten, shadow order');
assert(flatten instanceof OffscreenEffect && flatten.enabled, 'a fading parent enables flatten on attachment');
shadow.addSoftShadow(banner, bannerShadow);
assert(banner.effects.size === attached.length && [...banner.effects.values()].every((effect, i) => effect === attached[i]),
    'styling a banner again preserves its effects and order');
oldParent.opacity = 255;
assert(!flatten.enabled, 'an opaque banner with an opaque parent disables flatten');
banner.opacity = 150;
assert(flatten.enabled, 'fading the banner enables flatten');
const writes = flatten.enabledWrites;
banner.opacity = 100;
oldParent.opacity = 150;
banner.opacity = 255;
assert(flatten.enabled && flatten.enabledWrites === writes,
    'flatten stays enabled without redundant writes while either opacity is below 255');
banner.setParent(newParent);
assert(!flatten.enabled && !oldParent.signals.size, 'reparenting disconnects the old parent and resyncs opacity');
oldParent.opacity = 100;
assert(!flatten.enabled, 'the old parent no longer affects flatten');
newParent.opacity = 150;
assert(flatten.enabled, 'the new parent can enable flatten');
shadow.removeSoftShadow(banner);
assert(!banner.effects.size && attached.every(effect => !effect.get_actor()), 'removal detaches all three effects');
assert(!banner.signals.size && !newParent.signals.size, 'removal disconnects the banner and current parent');

// Keys from popup surfaces (QS, power, tones, menu cards, layout picker),
// Quick Switch, banners, snackbar, taskbar icons and capture surfaces. Keep the
// effects attached even when hidden, as Shell does. Only the reveal effect is
// temporary. This fills the old 16-entry cache without exhausting its byte cap.
const residentKeys = [
    [25, 20], [25, 22], [25, 26], [25, 40], [20, 28],
    [12, 28], [3, 28], [3, 24], [0.9, 20],
    [8, 16], [8, 28], [4, 20],
    // Capture toolbar and shelf actions: 48px content + 16px padding, radius 32.
    [3, 32], [8, 32],
];
const fractionalSurface = {width: 376, height: 400,
    get_resource_scale: () => 1.667, get_paint_opacity: () => 255};
const paintNode = {add_child() {}};
function attach(sigma, radius) {
    const effect = new shadow.SoftShadowEffect({layers: [{blur: sigma * 2}], radius});
    effect.vfunc_set_actor(fractionalSurface);
    effect.vfunc_paint_node(paintNode);
    return effect;
}
const detached = new shadow.SoftShadowEffect();
detached.vfunc_set_actor(fractionalSurface);
detached.vfunc_set_actor(null);
assert(detached.vfunc_modify_paint_volume({}), 'a detached effect leaves the paint volume valid and untouched');
const controlResidents = residentKeys.map(([sigma, radius]) => attach(sigma, radius));
let controlQS = attach(25, 36);
const beforeControlCloses = shadow.shadowStats.preparations;
for (let close = 0; close < 3; close++) {
    controlQS.vfunc_set_actor(null);
    controlQS = attach(25, 36);
}
assert(shadow.shadowStats.preparations === beforeControlCloses,
    'control: the same QS closes without preparation pins never rebuild');
for (const effect of [...controlResidents, controlQS])
    effect.vfunc_set_actor(null);
const warmMenus = [24, 28].map(radius => shadow.prepareShadowAtlas(25, radius, 1.667));
drain();
const residents = residentKeys.map(([sigma, radius]) => attach(sigma, radius));
const workingBytes = [...shadow.atlases.values()].reduce((sum, atlas) => sum + atlas.bytes, 0);
let qsShadow = attach(25, 36);
const qsAtlas = qsShadow._pipelines[0].atlas;
for (const [key, atlas] of shadow.atlases)
    print(`QS working set: ${key} = ${atlas.size}x${atlas.size}, ${atlas.bytes} bytes`);
assert(workingBytes + qsAtlas.bytes === 5168116 && workingBytes + qsAtlas.bytes < shadow.MAX_ATLAS_BYTES,
    'the 17 real keys at 1.667 fit the byte budget (the old count bound was insufficient)');
const beforeCloses = shadow.shadowStats.preparations;
for (let close = 0; close < 3; close++) {
    // Opening/settling removes the old reveal; restoring the grid paints the
    // replacement. Neither action runs idle preparation or generates new keys.
    qsShadow.vfunc_set_actor(null);
    qsShadow = attach(25, 36);
}
const rebuilt = shadow.shadowStats.preparations - beforeCloses;
print(`QS cache reproduction: resident+prepared=${workingBytes} bytes, ` +
    `QS=${qsAtlas.bytes} bytes, close rebuilds=${rebuilt}`);
assert(rebuilt === 0 && qsShadow._pipelines[0].atlas === qsAtlas,
    'QS close reuses the atlas instead of regenerating a private texture at the cache limit');
const beforeColdOpen = shadow.shadowStats.preparations;
const menuEffects = [24, 28].map(radius => attach(25, radius));
assert(shadow.shadowStats.preparations === beforeColdOpen,
    'desktop menu and widget picker first open still hit their prepared atlases');
warmMenus.forEach(cancel => cancel());
assert([...residents, qsShadow, ...menuEffects].every(effect =>
    [...shadow.atlases.values()].includes(effect._pipelines[0].atlas)),
    'canceling all preparations preserves every attached effect\'s atlas');
for (const effect of [...residents, qsShadow, ...menuEffects])
    effect.vfunc_set_actor(null);
assert(!shadow.shadowCacheSize() && !shadow.pins.size, 'the real-key workload releases all cache owners');
function tick() {
    const [id, callback] = idles.entries().next().value;
    idles.delete(id);
    clockReads = 0;
    assert(callback() === false, 'each preparation idle is one-shot');
    assert(clockReads <= 2, 'each integration slice yields at its 1 ms budget');
}
function drain() {
    let slices = 0;
    while (idles.size) {
        assert(++slices < 5000, 'preparation terminates');
        tick();
    }
    return slices;
}
// SHA-256 of the original synchronous algorithm, including fractional scale.
const goldens = [
    [[25, 24, 1], 227, '83c98e407c01137e183d57508d0839f557bd58181dea2fb7a728c282676af88e'],
    [[25, 24, 1.667], 378, '64ae4e5a102129df0eed9adce7466d018999ce5b92ec81dc8e633e88b8b52944'],
    [[25, 28, 1.667], 385, 'c26ca3bfe8cd464933c2173f1f986623515c46cfde271bf890d6cb53f2dd600d'],
    [[0.5, 1, 2], 15, 'b8d8fe8fbf84d49e3487d6fad69a327d1ea909d2464d30f4265e32898ede8c91'],
    [[50, 48, 2], 901, 'b6e40f83b7d223389e386aff3e6f3e113c44d3aedcaa006a29e0e9a815faf6c4'],
];
for (const [key, size, checksum] of goldens) {
    let ready = 0;
    const previousUploads = uploads;
    const cancel = shadow.prepareShadowAtlas(...key, () => ready++);
    assert(uploads === previousUploads && ready === 0, 'request does no synchronous integration or upload');
    assert(drain() > 1 && ready === 1, 'preparation spans multiple slices and notifies once');
    const atlas = shadow.shadowAtlas(...key);
    assert(atlas.size === size && GLib.compute_checksum_for_data(GLib.ChecksumType.SHA256, atlas.texture) === checksum,
        `unchanged pixels for exact atlas key ${key}`);
    assert(uploads === previousUploads + 1, 'first paint hits the prepared atlas without another upload');
    cancel(); cancel();
    assert(!shadow.shadowCacheSize() && !shadow.preparing.size && !idles.size, 'last owner releases cache and sources');
}
let firstReady = 0, secondReady = 0;
const first = shadow.prepareShadowAtlas(25, 24, 1.667, () => firstReady++);
const second = shadow.prepareShadowAtlas(25, 24, 1.667, () => secondReady++);
assert(idles.size === 1 && shadow.preparing.size === 1, 'equal keys coalesce into one job');
tick();
first();
assert(idles.size === 1, 'canceling one subscriber preserves the other subscriber');
drain();
assert(!firstReady && secondReady === 1 && shadow.shadowCacheSize() === 1, 'canceled subscriber is never notified');
let cachedReady = 0;
const cached = shadow.prepareShadowAtlas(25, 24, 1.667, () => cachedReady++);
assert(cachedReady === 1 && !idles.size, 'warm requests use the existing cache without idle work');
second();
assert(shadow.shadowCacheSize() === 1, 'completed cache remains while another caller owns it');
cached();
for (const partial of [false, true]) {
    const cancel = shadow.prepareShadowAtlas(25, 28, 1.667, () => { throw new Error('canceled callback'); });
    if (partial) tick();
    cancel();
    assert(!shadow.preparing.size && !idles.size && !shadow.shadowCacheSize(), 'cancel before/during preparation drops partial buffers');
}
const keep = shadow.retainShadowCache();
let earlyReady = 0;
const early = shadow.prepareShadowAtlas(25, 24, 1.667, () => earlyReady++);
tick();
const previousUploads = uploads;
shadow.shadowAtlas(25, 24, 1.667);
assert(earlyReady === 1 && !idles.size && !shadow.preparing.size && uploads === previousUploads + 1,
    'an early real paint completes the partial job once and removes its queued idle');
early();
const exact = shadow.prepareShadowAtlas(25, 24, 1.67);
drain();
assert(shadow.shadowCacheSize() === 2, 'nearby resource scales use different exact keys');
exact();
const pinned = shadow.prepareShadowAtlas(1, 9, 1);
drain();
const preparedAtlas = shadow.atlases.get('1:9:1');
for (let radius = 0; radius < shadow.MAX_ATLASES + 20; radius++) {
    const cancel = shadow.prepareShadowAtlas(1, radius, 1);
    drain(); cancel();
}
assert(shadow.shadowCacheSize() === shadow.MAX_ATLASES, 'preparation respects the LRU count bound');
assert(!shadow.atlases.has('1:9:1') && preparedAtlas.refs === 0,
    'unused preparation pins participate in LRU instead of starving newer entries');
pinned();
for (const radius of [48, 50, 52]) {
    const cancel = shadow.prepareShadowAtlas(50, radius, 2);
    drain(); cancel();
}
assert([...shadow.atlases.values()].reduce((sum, atlas) => sum + atlas.bytes, 0) <= shadow.MAX_ATLAS_BYTES,
    'preparation respects the byte bound');
keep();
assert(!shadow.shadowCacheSize() && !idles.size && !shadow.preparing.size, 'final release leaves no retained work or textures');
// Paint with two real effects: their pipelines, rather than LRU recency, own
// the texture. One can change geometry or detach while the other still paints.
const surface = {width: 80, height: 80, get_resource_scale: () => 1, get_paint_opacity: () => 255};
const node = {add_child() {}};
const effects = Array.from({length: 2}, () => new shadow.SoftShadowEffect({layers: [{blur: 2}], radius: 4}));
for (const effect of effects) {
    effect.vfunc_set_actor(surface);
    effect.vfunc_paint_node(node);
}
const liveAtlas = shadow.atlases.get('1:4:1');
assert(liveAtlas.refs === 2 && effects.every(effect => effect._pipelines[0].atlas === liveAtlas),
    'two effects share and pin one exact atlas');
const churn = () => {
    for (let radius = 10; radius < shadow.MAX_ATLASES + 20; radius++) {
        const cancel = shadow.prepareShadowAtlas(1, radius, 1);
        drain(); cancel();
    }
};
churn();
assert(shadow.atlases.get('1:4:1') === liveAtlas, 'idle prewarming cannot evict an atlas used by a painting effect');
effects[0]._radius = 6;
effects[0].vfunc_paint_node(node);
assert(liveAtlas.refs === 1 && shadow.atlases.get('1:6:1').refs === 1,
    'geometry changes release only that effect\'s old atlas');
effects[1].vfunc_set_actor(null);
churn();
assert(liveAtlas.refs === 0 && !shadow.atlases.has('1:4:1') && shadow.atlases.has('1:6:1'),
    'detach makes an unused atlas evictable while preserving another effect\'s live entry');
// Preparation pins are soft: an old unused preparation must yield to a newer
// entry, while the attached effect remains protected regardless of recency.
const held = Array.from({length: shadow.MAX_ATLASES - 1}, (_, i) => shadow.prepareShadowAtlas(1, 40 + i, 1));
drain();
const full = new Map(shadow.atlases);
assert(full.size === shadow.MAX_ATLASES, 'live and prepared entries fill the bounded cache');
const overflow = shadow.prepareShadowAtlas(1, 100, 1);
tick();
const overflowAtlas = shadow.shadowAtlas(1, 100, 1);
assert(overflowAtlas === shadow.atlases.get('1:100:1') && !shadow.preparing.size && !idles.size &&
    shadow.shadowCacheSize() === shadow.MAX_ATLASES && !shadow.atlases.has('1:40:1') &&
    shadow.atlases.get('1:6:1').refs === 1,
    'a saturated pinned cache admits a reusable atlas by evicting its oldest unused preparation');
overflow();
held.forEach(cancel => cancel());
effects[0].vfunc_set_actor(null);
assert(!shadow.shadowCacheSize() && !shadow.pins.size && !shadow.preparing.size && !idles.size,
    'final effect detach releases textures, preparation pins and sources');

// Exercise the byte cap independently of the count cap. Two large prepared
// atlases fit with QS and a recent unused popup; a third must evict the oldest
// preparation, never the live QS atlas or the most recently painted popup.
const byteKeep = shadow.retainShadowCache();
const byteQS = attach(25, 36);
const byteLiveAtlas = byteQS._pipelines[0].atlas;
const recentPopup = attach(25, 20);
const recentAtlas = recentPopup._pipelines[0].atlas;
const largePins = [48, 50].map(radius => shadow.prepareShadowAtlas(50, radius, 2));
drain();
recentPopup.vfunc_paint_node(paintNode);
assert([...shadow.atlases.keys()].at(-1) === '25:20:1.667',
    'repainting an existing pipeline refreshes LRU recency');
recentPopup.vfunc_set_actor(null);
const lastLarge = shadow.prepareShadowAtlas(50, 52, 2);
drain();
assert(!shadow.atlases.has('50:48:2') && shadow.atlases.has('50:52:2') &&
    shadow.atlases.get('25:36:1.667') === byteLiveAtlas &&
    shadow.atlases.get('25:20:1.667') === recentAtlas &&
    [...shadow.atlases.values()].reduce((sum, atlas) => sum + atlas.bytes, 0) <= shadow.MAX_ATLAS_BYTES,
    'byte pressure evicts the oldest unused pin and preserves live and recent atlases');
for (const cancel of [...largePins, lastLarge, byteKeep]) {
    cancel(); cancel();
    assert(shadow.atlases.get('25:36:1.667') === byteLiveAtlas && byteLiveAtlas.refs === 1,
        'idempotent cancellation/release never clears an attached effect\'s atlas');
}
byteQS.vfunc_set_actor(null);
assert(!shadow.shadowCacheSize(), 'last byte-pressure effect releases the cache');

// Even when live effects alone exceed the count limit, index every live atlas
// so a second effect can share it. The limit is restored as effects detach.
const allLive = Array.from({length: shadow.MAX_ATLASES + 1}, (_, i) => attach(1, 40 + i));
const excessAtlas = allLive.at(-1)._pipelines[0].atlas;
const beforeShare = shadow.shadowStats.preparations;
const sharedExcess = attach(1, 40 + shadow.MAX_ATLASES);
assert(shadow.shadowCacheSize() === shadow.MAX_ATLASES + 1 && excessAtlas.refs === 2 &&
    sharedExcess._pipelines[0].atlas === excessAtlas && shadow.shadowStats.preparations === beforeShare,
    'all-live overflow stays shareable instead of creating private duplicate textures');
const surplusPreparation = shadow.prepareShadowAtlas(1, 100, 1.667);
drain();
assert(!shadow.atlases.has('1:100:1.667') && shadow.shadowCacheSize() === shadow.MAX_ATLASES + 1 &&
    allLive.every(effect => [...shadow.atlases.values()].includes(effect._pipelines[0].atlas)),
    'unused preparation cannot add to all-live overflow or evict an attached effect');
surplusPreparation();
allLive[0].vfunc_set_actor(null);
assert(shadow.shadowCacheSize() === shadow.MAX_ATLASES &&
    allLive.slice(1).every(effect => [...shadow.atlases.values()].includes(effect._pipelines[0].atlas)),
    'detach trims overflow without evicting any attached effect');
for (const effect of [...allLive.slice(1), sharedExcess])
    effect.vfunc_set_actor(null);
assert(!shadow.shadowCacheSize() && !shadow.pins.size && !shadow.preparing.size && !idles.size,
    'all-live overflow releases all textures and owners');
print(`soft-shadow: ${checks} checks passed`);

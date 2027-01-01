// No display or session bus required: gjs -m tools/performance-test.js
import {probeSource} from './probe-source.mjs';
import {shellStyleBindings} from './shell-style-test-utils.js';
import './motion-test-utils.js';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import {deleteFile, identity, identitySync, io, RELOAD_ICON_THEME, isChromiumWindowClass, reloadIconThemeText,
    parseReloadIconTheme, readReloadIconTheme, writeReloadIconTheme, restoreReloadIconTheme,
    removeReloadIconTheme} from '../lib/appColors.js';
import {tintAdwaitaSvg} from '../lib/adwaitaTint.js';
import {ABOUT_ICON_PATH, setAppColorIconSessionCheck, syncAppColorIcons, SETTINGS_ICON_PATH} from '../lib/appColorIcons.js';
import {ADWAITA_TINT_MARKER} from '../lib/adwaitaTintMarker.js';
import {WINDOW_FILE, WINDOW_GLYPH_FILES, gtk3WindowCss, gtk4WindowCss, windowGlyphSvg} from '../lib/appWindowShape.js';
import {browserTheme, publishBrowserTheme} from '../lib/browserTheme.js';
import {buttonSide} from '../lib/buttonLayout.js';
import {Hct} from '../lib/material-color-utilities/hct/hct.js';
import {SchemeTonalSpot} from '../lib/material-color-utilities/scheme/scheme_tonal_spot.js';
import {fold, QuickInsertSources, rank, recentFiles} from '../lib/quickInsertSources.js';
import {BOUNCER_DIM, curtainDim} from '../lib/lockCurtainDim.js';
import {canPersistReconciledLayout, compareNames, entryId, isSorted, parseLayout, reconcile, renamedApps, resortAfterRename, serializeLayout} from '../lib/drawerLayout.js';
import {gridColumn} from '../lib/gridSlots.js';
import {indexItem, matchIndex} from '../lib/textMatch.js';
import {mergePeripherals, upowerPeripheral} from '../lib/peripheralBattery.js';
import {quickShareAvailable, setQuickShareEntry, shareWithQuickShare} from '../lib/quickShareEntry.js';
import {DownloadRates, DownloadStore, downloadStatus, isDownloadPlaceholder, PARTIAL_DOWNLOAD_SOURCE,
    PartialDownloadTracker, partialDownloadSuffix, publishToteDownloads, registerToteDownloadPublisher,
    setToteDownloadSink} from '../lib/toteDownloads.js';
import {clearableItems, fileVersion, freshRecents, insertPin, insertRecent, MAX_RECENT_AGE, MAX_RECENTS,
    rememberDismissedVersion, THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT} from '../lib/toteShelf.js';
import {resolveWallpaper, wallpaperSlideTimeout} from '../lib/wallpaper.js';
import {watchStockSlideshow, unwatchStockSlideshow, isStockWallpaperUri} from '../lib/wallpaperSlides.js';
import {cancelImage} from '../lib/widgets/imageData.js';
import {withImageFallback} from '../lib/widgets/imagePixbuf.js';
import {shouldDisableCursorShake} from '../lib/cursorShake.js';
import {getAppMotionSettings, repairMotionJournal} from '../lib/motionJournal.js';
import {parseShellManifest, SHELL_SNAPSHOT_VERSION, EVENT_DOT_NAME} from '../lib/dynamicColorManifest.js';
import {isUserSession, normalizeSessionMode} from '../lib/sessionMode.js';
import * as WallpaperPreview from '../lib/wallpaperPreview.js';
import {addonSlot} from '../lib/slots.js';

globalThis.addonSlot = addonSlot; // The sources below run without their imports.

const testFavorites = {getAppFavorites: () => ({connectObject() {}, disconnectObject() {}, getFavorites: () => []})};

// Shell's signalTracker installs these helpers on GObject.Object. Supply the
// same ownership surface here while exercising actual Gio monitor signals.
const signalOwners = new WeakMap();
GObject.Object.prototype.connectObject = function (...args) {
    const owner = args.pop();
    let handlers = signalOwners.get(this);
    if (!handlers) {
        handlers = new Map();
        signalOwners.set(this, handlers);
    }
    if (!handlers.has(owner))
        handlers.set(owner, []);
    for (let i = 0; i < args.length; i += 2)
        handlers.get(owner).push(this.connect(args[i], args[i + 1]));
};
GObject.Object.prototype.disconnectObject = function (owner) {
    const handlers = signalOwners.get(this);
    for (const id of handlers?.get(owner) ?? [])
        this.disconnect(id);
    handlers?.delete(owner);
};

// GLib caches the user data dir on first use, and earlier sections reach that
// first use indirectly (gvfs's file-delete hook looks up its metadata tree), so
// the Drop-in data-dir fixture must be in the environment from the start.
// (gjs itself caches the system data dirs at startup; XDG_DATA_DIRS below only
// reaches child processes.)
const fixture = GLib.dir_make_tmp('andromeda-performance-XXXXXX');
const saved = ['XDG_DATA_HOME', 'XDG_DATA_DIRS'].map(name => [name, GLib.getenv(name)]);
GLib.setenv('XDG_DATA_HOME', fixture, true);

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const assert = (passed, message) => {
    if (!passed)
        throw new Error(message);
};
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
const wait = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));
async function until(predicate, message = 'async fixture timed out') {
    // Without a free inotify instance, GLib polls monitored files every 5 s.
    const deadline = GLib.get_monotonic_time() + 20000000;
    while (!predicate()) {
        assert(GLib.get_monotonic_time() < deadline, message);
        await wait(10);
    }
}

async function colorDeadline(test, step, promise, feature = test.feature) {
    const error = new Error();
    let id;
    const deadline = new Promise((_, reject) => {
        id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20000, () => {
            id = 0;
            const reads = test.requests.filter(request => request.pending);
            const writes = test.writeRequests.filter(request => request.pending);
            const work = {tracked: feature._pendingWork?.size ?? 0,
                apply: feature._applyId || 0, retry: feature._applyRetryId || 0,
                prepare: feature._prepareId || Boolean(feature._prepareCancellable),
                extraction: Boolean(feature._cancellable), slice: feature._shellSlice?.id ?? 0,
                snapshots: feature._snapshotSets.size, prune: Boolean(feature._runtimePruneQueued)};
            const pending = {requests: reads.length, totalRequests: test.requests.length,
                readFiles: reads.map(({file}) => file.get_basename()),
                writeRequests: writes.length, totalWriteRequests: test.writeRequests.length,
                reloadReads: test.reloadIo?.reads.length ?? 0, work};
            error.message = `${step} timed out after 20 s. Pending state: ${JSON.stringify(pending)}`;
            reject(error);
            return GLib.SOURCE_REMOVE;
        });
    });
    try {
        return await Promise.race([promise, deadline]);
    } finally {
        if (id)
            GLib.source_remove(id);
    }
}

// Exercise the real loader with deferred module resolution, including a late
// import from a canceled enable arriving during a new enable.
const extensionSource = read('extension.js');
const registry = [...extensionSource.matchAll(/\['([^']+)', \['([^']+)', '([^']+)'\], \[([^\]]+)\]\]/gu)]
    .map(([, name, path, className, modes]) => ({name, path, className, modes}));
const gdmModuleCount = registry.filter(entry => entry.modes.includes("'gdm'")).length;
const loaderSource = extensionSource.replace(/^import[\s\S]*?;\n/gmu, '')
    // Supply the shared runtime below, keeping Shell's runtime graph out of the fixture.
    .replace(/async function loadRuntime\(\) \{[\s\S]*?(?=const FEATURES)/u,
        'const checks = () => ({blocked: {gnome: false, packages: false, displayManager: false}, magicAvailable: true});\n' +
        'const hardRequirementsMet = () => true;\nconst existingInstall = () => false;\n' +
        `${extensionSource.match(/^function pendingSetupChoices\([\s\S]*?\n\}\n/mu)[0]}` +
        'let retiredCleanupStarted = false;\nlet runtimeError = null;\nlet startupCompatibility = null;\nlet greeterCoverModule = {createGreeterCover};\n' +
        'let runtime = {DesktopStartup, wallpaperBlur, SessionCleanup, sessionExit, ' +
        'PowerSaverWatch, PowerSaverAnimations, LowBatterySaver, hasBattery: () => true, WindowMenuAnchor, UnifiedMenus, ' +
        'batteryModel, clearBlurSurfaces, clearWallpaperCache, ' +
        'PanelEdges: DesktopStartup, TopBarTooltips: DesktopStartup, ' +
        'createGreeterCover, restoreDesksSettings, syncFilesComputer, removeGoogleDrive, removeMira: async () => {}, carryAssistantIntoGlint() {}, ' +
        'setAppColorIconSessionCheck() {}, trackStockSlideshow: () => () => {}, ' +
        'queueStockAppColorIcons: async () => {}, reloadAppColorIcons, IconThemeReload, removeReloadIconTheme};\n')
    .replace('export default class Andromeda', 'return class Andromeda')
    .replace('import(modulePath(path))', 'loadFeature(path)');
function loaderFixture(mode, cover = null, IconThemeReload = null) {
    const requests = [];
    const enabled = [];
    const disabled = [];
    const errors = [];
    const logs = [];
    const featureTimes = new Map([['app-drawer', 5], ['calendar', 8], ['clipboard', 2], ['quick-settings', 6]]);
    let monotonicTime = 0;
    const appLifecycle = [];
    const saverLifecycle = [];
    const filesComputerSyncs = [];
    const driveCleanups = [];
    const motionRepairs = [];
    let motionHeld = false;
    const off = new Set(['debug-motion-trace', 'setup-rerun-requested']);
    const iconReloads = [];
    const themeHandlers = new Map();
    const stSettings = new GObject.Object();
    const St = {Settings: {get: () => stSettings}, Icon: class {}, TextureCache: {get_default: () => ({
        connectObject(name, handler, owner) {
            assert(name === 'icon-theme-changed' && !themeHandlers.has(owner), 'the runtime follows icon theme changes once');
            themeHandlers.set(owner, handler);
        },
        disconnectObject: owner => themeHandlers.delete(owner),
    })}};
    let signal = 0;
    const settingsSignals = new Map();
    const settings = {get_boolean: key => !off.has(key), get_string: () => 'finished', get_user_value: () => null,
        connect(name, callback) {
            settingsSignals.set(++signal, {name, callback});
            return signal;
        },
        disconnect: id => settingsSignals.delete(id)};
    const main = {sessionMode: {currentMode: mode, parentMode: mode === 'ubuntu' ? 'user' : null,
        connectObject(_signal, callback) { this.updated = callback; },
        disconnectObject() { this.updated = null; }},
        layoutManager: {_startingUp: false, disconnectObject() {},
            uiGroup: {add_style_class_name() {}, remove_style_class_name() {}}},
        extensionManager: {lookup: () => ({state: 1, enabled: true})}};
    class Base { getSettings() { return settings; } }
    class Helper { enable() {} disable() {} destroy() {} }
    class Apps {
        constructor(owner) { this.owner = owner; }
        enable() { appLifecycle.push(['enable', this.owner.powerSaver]); }
        disable() {
            assert(this.owner.powerSaver, 'app animations must unsubscribe before the shared watch is destroyed');
            appLifecycle.push(['disable', this.owner.disablingExtension]);
        }
    }
    class LowBatterySaver {
        enable() { saverLifecycle.push(['enable']); }
        disable(clearKey) { saverLifecycle.push(['disable', clearKey]); }
    }
    const sessionExit = {enable() {}, disable() {}};
    const syncFilesComputer = (_path, enabled) => {
        filesComputerSyncs.push(enabled);
        return true;
    };
    const loadFeature = path => new Promise(resolve => requests.push({path, resolve}));
    const environment = new Map();
    const glib = {idle_add: () => 1, source_remove() {}, get_monotonic_time: () => monotonicTime,
        getenv: name => environment.get(name) ?? null, unsetenv: name => environment.delete(name)};
    const ExtensionClass = new Function('isUserSession', 'normalizeSessionMode', 'Gio', 'GLib', 'St', 'Extension', 'Main', 'ExtensionState',
        'clearBlurSurfaces', 'clearWallpaperCache', 'PowerSaverWatch', 'PowerSaverAnimations', 'LowBatterySaver',
        'sessionExit', 'DesktopStartup', 'WindowMenuAnchor', 'UnifiedMenus',
        'SessionCleanup', 'loadFeature', 'logError', 'wallpaperBlur', 'batteryModel', 'createGreeterCover', 'restoreDesksSettings', 'AnimationScale', 'StockSessionFixes', 'UiGroupStop',
        'releaseGreeterSoundTheme', 'soundThemeWrapper', 'syncFilesComputer', 'removeGoogleDrive', 'shouldDisableCursorShake',
        'IconThemeReload', 'removeReloadIconTheme', 'reloadAppColorIcons', 'enableReducedMotionHold', 'disableReducedMotionHold',
        'holdReducedMotion', 'releaseReducedMotion', 'repairMotionJournal',
        'moveRetiredWallpapers', 'console',
        loaderSource)(isUserSession, normalizeSessionMode, Gio, glib, St, Base, main, {DEACTIVATING: 7},
        () => {}, () => {}, Helper, Apps, LowBatterySaver, sessionExit, Helper, Helper, Helper, Helper, loadFeature, error => errors.push(error),
        {enable() {}, disable() {}}, {disable() {
            assert(saverLifecycle.at(-1)?.[0] !== 'enable', 'the low-battery saver releases the model before model teardown');
            disabled.push('battery-model');
        }}, () => cover, () => {},
        class { enable() {} disable() {} }, class { enable() {} disable() {} }, class { enable() {} disable() {} }, () => {},
        {enable() {}, disable() {}, sync() {}}, syncFilesComputer, async () => { driveCleanups.push(mode); },
        shouldDisableCursorShake, IconThemeReload, removeReloadIconTheme,
        (_stage, Icon) => iconReloads.push(Icon === St.Icon), () => {}, () => {},
        () => {
            assert(!motionHeld, 'the previous fallback released reduced motion');
            motionHeld = true;
        }, () => { motionHeld = false; }, owner => {
            assert(motionHeld, 'the fallback repairs with reduced motion held');
            motionRepairs.push(owner === settings);
        }, () => {}, {log: line => logs.push(line)});
    const extension = new ExtensionClass();
    const resolve = request => {
        const entry = registry.find(item => item.path === request.path);
        const module = {[entry.className]: class {
            constructor(owner) { this.owner = owner; }
            enable() {
                if (entry.name === 'dark-theme')
                    assert(this.owner.powerSaver, 'shared Power Saver watch must exist before dark-theme.enable');
                if (entry.name === 'app-drawer')
                    assert(this.owner._features.has('taskbar'), 'taskbar must exist before drawer.enable');
                monotonicTime += (featureTimes.get(entry.name) ?? 1) * 1000;
                enabled.push(entry.name);
                this.enabled = true;
            }
            disable() {
                monotonicTime += (featureTimes.get(entry.name) ?? 1) * 1000;
                disabled.push(entry.name);
            }
            flush() { disabled.push(`${entry.name} flush`); }
        }};
        if (entry.name === 'app-uninstall')
            module.stopAppUninstall = () => {};
        if (entry.name === 'screen-saver')
            module.stopScreenSaverBridge = () => {};
        request.resolve(module);
    };
    return {extension, requests, enabled, disabled, errors, logs, off, resolve, main, appLifecycle, saverLifecycle,
        filesComputerSyncs, driveCleanups, environment,
        iconReloads, themeHandlers, motionRepairs, setBoolean(key, value) {
            if (value)
                off.delete(key);
            else
                off.add(key);
            for (const {name, callback} of settingsSignals.values()) {
                if (name === `changed::${key}`)
                    callback(settings, key);
            }
        }, setMode(mode) {
            main.sessionMode.currentMode = mode;
            main.sessionMode.parentMode = mode === 'ubuntu' ? 'user' : null;
            main.sessionMode.updated();
        }};
}
const gdm = loaderFixture('gdm');
gdm.off.delete('debug-motion-trace');
gdm.environment.set('MALLOC_TRIM_THRESHOLD_', '131072');
gdm.environment.set('MALLOC_MMAP_THRESHOLD_', '131072');
gdm.extension.enable();
assert(gdm.environment.size === 0, 'Enable clears both Andromeda allocator variables');
let quickSettingsReady = false;
const quickSettingsReadyPromise = gdm.extension.featureReady('quick-settings').then(feature => {
    assert(feature.enabled && gdm.extension._features.get('quick-settings') === feature,
        'readiness must return the current feature after enable completes');
    quickSettingsReady = true;
});
const allReady = gdm.extension.featureReady();
await wait(0);
assert(!gdm.errors.length, `GDM runtime initialization failed: ${gdm.errors.map(error => error.message).join(', ')}`);
assert(gdm.extension._panelEdges, 'GDM enables the shared panel edges');
assert(!gdm.appLifecycle.length, 'GDM must never manage the app animation preference');
assert(!gdm.saverLifecycle.length, 'GDM must never manage the low-battery profile');
assert(!gdm.motionRepairs.length, 'GDM leaves the motion journal alone');
assert(!quickSettingsReady, 'readiness must wait for cold imports');
assert(gdm.requests.length === gdmModuleCount && gdm.requests.every(request =>
    registry.find(entry => entry.path === request.path).modes.includes("'gdm'")),
'GDM must request only its feature modules');
for (const request of [...gdm.requests].reverse())
    gdm.resolve(request);
await until(() => !gdm.extension._loadingFeatures.size);
await quickSettingsReadyPromise;
assert(await allReady === gdm.extension._features, 'session readiness must wait for all wanted features');
await gdm.extension.featureReady('magic-pointer').then(() => {
    throw new Error('GDM must reject a user-only readiness request');
}, error => assert(error.message.includes('not enabled'), 'mode rejection must explain the disabled feature'));
assert(!gdm.errors.length && gdm.enabled.join(',') === registry.filter(entry => entry.modes.includes("'gdm'"))
    .map(entry => entry.name).join(','), 'out-of-order imports must preserve feature enable order');
const startupTimings = gdm.extension._lastFeatureTimings;
assert(startupTimings.reason === 'startup' && startupTimings.items.map(item => item.name).join(',') === gdm.enabled.join(',') &&
    gdm.logs.join('\n') === `andromeda: startup enable ${gdmModuleCount + 5} ms: quick-settings 6`,
'cold feature imports produce one startup timing batch and one journal line');
// St.Icon reloads only themed icons on an icon theme change; the runtime reloads the tinted file icons.
globalThis.global ??= {stage: {}};
gdm.themeHandlers.get(gdm.extension)();
assert(gdm.themeHandlers.size === 1 && gdm.iconReloads.length === 1 && gdm.iconReloads[0],
    'an icon theme change reloads the St.Icons that show the tinted app icons');
gdm.main.extensionManager.lookup = () => ({state: 7, enabled: false});
gdm.extension.disable();
assert(!gdm.extension._panelEdges, 'GDM disables the shared panel edges');
assert(!gdm.themeHandlers.size, 'disable stops following icon theme changes');
assert(gdm.enabled.length + 1 === gdm.disabled.length && gdm.disabled.at(-1) === 'battery-model',
    'every loaded GDM feature and the shared battery model must disable');
assert(gdm.extension._lastFeatureTimings.reason === 'shutdown' &&
    gdm.extension._lastFeatureTimings.items.map(item => item.name).join(',') === gdm.disabled.slice(0, -1).join(',') &&
    gdm.logs.at(-1) === `andromeda: shutdown disable ${gdmModuleCount + 5} ms: quick-settings 6`,
'feature teardown times the reverse-order calls');
assert(!gdm.filesComputerSyncs.length, 'GDM must never sync the Files Computer provider');
assert(!gdm.driveCleanups.length, 'GDM leaves the retired Google Drive setup alone');

const cancelled = loaderFixture('user');
cancelled.off.add('magic-pointer-enabled');
cancelled.environment.set('MALLOC_TRIM_THRESHOLD_', '0131072');
cancelled.environment.set('MALLOC_MMAP_THRESHOLD_', '131072');
cancelled.extension.enable();
assert(cancelled.environment.size === 1 && cancelled.environment.get('MALLOC_TRIM_THRESHOLD_') === '0131072',
    'Enable only clears exact Andromeda allocator values');
assert(cancelled.driveCleanups.join() === 'user', 'a user session takes the retired Google Drive setup away once');
assert(cancelled.motionRepairs.join() === 'true', 'a cold user enable hands the journal to the fallback before Theme colors loads');
const cancelledReady = cancelled.extension.featureReady('taskbar').then(() => {
    throw new Error('a canceled enable must not report readiness');
}, error => assert(error.message.includes('disabled'), 'a canceled readiness request must reject'));
assert(!cancelled.requests.some(request => request.path === 'addons/glint/magicPointer.js'), 'disabled keys must not import');
const old = [...cancelled.requests];
cancelled.extension.disable();
assert(!cancelled.environment.has('MALLOC_MMAP_THRESHOLD_'), 'Disable leaves the allocator variable unset');
assert(cancelled.appLifecycle.at(-1)[1] === false, 'temporary disable must expose disablingExtension=false to app animations');
assert(cancelled.saverLifecycle.at(-1).join() === 'disable,false', 'temporary disable must keep the saved low-battery profile');
assert(cancelled.filesComputerSyncs.length === 1 && cancelled.filesComputerSyncs[0] === true,
    'temporary disable must leave the Files Computer provider enabled');
for (const request of old)
    cancelled.resolve(request);
await wait(0);
await cancelledReady;
assert(!cancelled.enabled.length && !cancelled.extension._features,
    'disable during import must leave no features, even after late resolution');
cancelled.extension.enable();
assert(cancelled.extension._features.has('taskbar') && cancelled.extension._features.has('app-drawer'),
    'warm enable must preserve synchronous feature lookup');
assert(cancelled.extension._features.has('dynamic-color') && cancelled.motionRepairs.length === 1,
    'a running Theme colors feature owns the startup repair');
cancelled.setMode('unlock-dialog');
cancelled.setMode('user');
assert(cancelled.motionRepairs.length === 1, 'a running Theme colors feature also owns the unlock repair');
cancelled.extension.disable();
cancelled.off.add('dynamic-color-enabled');
cancelled.extension.enable();
assert(!cancelled.extension._features.has('dynamic-color') && cancelled.motionRepairs.join() === 'true,true',
    'the user startup fallback repairs the journal once with Theme colors off');
cancelled.setMode('unlock-dialog');
assert(cancelled.motionRepairs.length === 2, 'locking with Theme colors off leaves the journal alone');
cancelled.setMode('user');
cancelled.setMode('user');
assert(cancelled.motionRepairs.join() === 'true,true,true',
    'the fallback repairs once on entry to user mode with Theme colors off');
cancelled.extension.disable();
assert(!cancelled.errors.length, 'loader lifecycle must not log errors');

const coldLock = loaderFixture('user');
coldLock.off.delete('debug-motion-trace');
coldLock.off.add('rambler-enabled');
coldLock.off.add('peripheral-battery-enabled');
coldLock.extension.enable();
const colors = coldLock.requests.find(request => request.path === 'dynamicColor.js');
for (const request of coldLock.requests) {
    if (request !== colors)
        coldLock.resolve(request);
}
const loading = coldLock.extension._loadingFeatures;
await until(() => loading.size === 1 && loading.has(colors.path));
assert(coldLock.extension._features.has('phone'), 'Phone Link is enabled before locking');
coldLock.setBoolean('rambler-enabled', true);
const dictation = coldLock.requests.find(request => request.path === 'addons/dictation/rambler.js');
coldLock.setMode('unlock-dialog');
assert(coldLock.extension._featureTimingBatch?.reason === 'lock' && loading.has(dictation.path),
    'a lock-relevant import keeps the lock batch open');
coldLock.resolve(coldLock.requests.find(request => request.path === 'bannerEdge.js'));
coldLock.setBoolean('phone-enabled', false);
coldLock.setBoolean('peripheral-battery-enabled', true);
assert(!coldLock.extension._features.has('phone'), 'the settings signal disables Phone Link while locked');
coldLock.resolve(coldLock.requests.find(request => request.path === 'addons/system-care/peripheralBattery.js'));
await until(() => coldLock.extension._features.has('peripheral-battery'));
coldLock.resolve(colors);
await until(() => !loading.has(colors.path));
const coldLockTimings = coldLock.extension._lastFeatureTimings;
assert(loading.size === 1 && loading.has(dictation.path) && !coldLock.extension._featureTimingBatch &&
    coldLockTimings?.reason === 'lock' && coldLockTimings.items.some(item => item.name === 'dynamic-color') &&
    coldLockTimings.items.every(item => !['phone', 'peripheral-battery'].includes(item.name)),
'the lock batch finishes before the user-only import and excludes warm and cold settings work');
coldLock.resolve(dictation);
await until(() => !loading.size);
assert(coldLock.extension._lastFeatureTimings === coldLockTimings && !coldLock.extension._features.has('rambler'),
    'the late user-only import leaves the completed lock timings and locked registry alone');
coldLock.extension.disable();
assert(!coldLock.errors.length, 'the cold lock and settings changes must not log errors');

const toggled = loaderFixture('user');
toggled.extension.enable();
assert(toggled.filesComputerSyncs.length === 1 && toggled.filesComputerSyncs[0] === true,
    'user-mode enable must sync the Files Computer provider with true');
toggled.setBoolean('calendar-enabled', false);
for (const request of [...toggled.requests].reverse())
    toggled.resolve(request);
await until(() => !toggled.extension._loadingFeatures.size);
assert(!toggled.enabled.includes('calendar'), 'a key switched off while importing must stay off');
assert(toggled.extension._lastFeatureTimings.reason === 'startup' && toggled.extension._lastFeatureTimings.total > 0 &&
    !toggled.logs.length, 'trace off still exposes probe timings without logging');
toggled.setBoolean('calendar-enabled', true);
assert(toggled.extension._features.has('calendar'), 'a completed import must support warm key toggles');
assert(await toggled.extension.featureReady('calendar') === toggled.extension._features.get('calendar'),
    'warm key toggles must expose the new enabled instance');
const restoreBeforeLock = toggled.extension._features.get('session-restore');
const userFeatures = toggled.extension._unlockFeatureNames();
toggled.off.add('banner-edge-enabled');
toggled.off.delete('debug-motion-trace');
toggled.setMode('unlock-dialog');
toggled.resolve(toggled.requests.find(request => request.path === 'bannerEdge.js'));
await toggled.extension.featureReady();
assert(!toggled.extension._features.has('app-drawer') && toggled.extension._features.has('banner-edge'),
    'lock removes user-only features and enables banner placement without a settings key');
assert(toggled.extension._features.get('session-restore') === restoreBeforeLock,
    'locking keeps the session recorder and its watchers alive');
assert(toggled.disabled.lastIndexOf('session-restore flush') > -1 &&
    toggled.disabled.lastIndexOf('session-restore flush') < toggled.disabled.lastIndexOf('app-drawer'),
'locking saves a waiting snapshot before any user-only feature goes away');
const lockTimings = toggled.extension._lastFeatureTimings;
assert(lockTimings.reason === 'lock' &&
    lockTimings.items.map(({name, action}) => `${action} ${name}`).join(',') ===
        [...userFeatures.map(name => `disable ${name}`), 'enable banner-edge'].join(',') &&
    toggled.logs.join('\n') === `andromeda: lock enable/disable ${lockTimings.total} ms: calendar disable 8, app-drawer disable 5`,
'lock times the mode handoff and logs only calls over 2 ms in descending order');
toggled.setMode('user');
assert((await toggled.extension.featureReady('app-drawer')).enabled,
    'readiness after a session pop must return the recreated feature');
assert(toggled.appLifecycle.filter(([event]) => event === 'enable').length === 1 &&
    toggled.extension._powerSaverAnimations, 'app animation ownership must survive lock and unlock without restarting');
assert(toggled.extension._features.get('session-restore') === restoreBeforeLock,
    'unlocking keeps the original session recorder without offering again');
const unlockTimings = toggled.extension._lastFeatureTimings;
toggled.setMode('user');
assert(toggled.extension._lastFeatureTimings === unlockTimings && unlockTimings.reason === 'unlock' &&
    unlockTimings.total === lockTimings.total &&
    unlockTimings.items.map(({name, action}) => `${action} ${name}`).join(',') ===
        ['disable banner-edge', ...userFeatures.map(name => `enable ${name}`)].join(',') && toggled.logs.length === 2 &&
    toggled.logs[1] === `andromeda: unlock enable/disable ${unlockTimings.total} ms: calendar enable 8, app-drawer enable 5`,
'unlock tears down lock banner placement before enabling user features and preserves the timings on a mode update');
// Lock animation can defer the lock sync until after the session has already unlocked.
const drawerBeforeQuickLock = toggled.extension._features.get('app-drawer');
const syncFeatures = toggled.extension._syncFeatures;
let deferredLockSync;
toggled.extension._syncFeatures = function () {
    if (toggled.main.sessionMode.currentMode === 'unlock-dialog') {
        deferredLockSync = () => syncFeatures.call(this);
        return;
    }
    syncFeatures.call(this);
};
toggled.setMode('unlock-dialog');
assert(deferredLockSync && toggled.extension._features.get('app-drawer') === drawerBeforeQuickLock,
    'the lock sync is deferred while user features are still active');
toggled.setMode('user');
const quickUnlockTimings = toggled.extension._lastFeatureTimings;
deferredLockSync();
delete toggled.extension._syncFeatures;
assert(quickUnlockTimings !== unlockTimings && quickUnlockTimings.reason === 'unlock' &&
    quickUnlockTimings.total === 0 && quickUnlockTimings.items.length === 0 &&
    toggled.extension._lastFeatureTimings === quickUnlockTimings &&
    toggled.extension._features.get('app-drawer') === drawerBeforeQuickLock &&
    toggled.logs.slice(2).join('\n') === 'andromeda: lock disable 0 ms\nandromeda: unlock enable 0 ms',
'a superseded lock and its quick unlock each log an empty batch that survives the deferred sync');
// The lock screen's disable completes its unlock run, which pops the session
// mode and re-enters _syncFeatures; that inner sync must not disable it again.
const reentrant = toggled.extension._features.get('app-drawer');
const drawerDisables = () => toggled.disabled.filter(name => name === 'app-drawer').length;
const disablesBefore = drawerDisables();
const disableDrawer = reentrant.disable;
reentrant.disable = function () {
    disableDrawer.call(this);
    toggled.extension._syncFeatures();
};
const wantsFeature = Object.getPrototypeOf(toggled.extension)._wantsFeature;
toggled.extension._wantsFeature = function (name, ...args) {
    return name !== 'app-drawer' && wantsFeature.call(this, name, ...args);
};
toggled.extension._syncFeatures();
assert(drawerDisables() === disablesBefore + 1 &&
    !toggled.extension._features.has('app-drawer'), 'a disable that re-enters the sync must run once');
delete toggled.extension._wantsFeature;
toggled.main.extensionManager.lookup = () => ({state: 7, enabled: false});
toggled.extension.disable();
assert(toggled.appLifecycle.at(-1)[0] === 'disable' && toggled.appLifecycle.at(-1)[1] === true,
    'real extension turn-off must expose disablingExtension=true before app animation restoration');
assert(toggled.saverLifecycle.at(-1).join() === 'disable,true', 'real extension turn-off must clear the saved low-battery profile');
assert(toggled.filesComputerSyncs.length === 2 && toggled.filesComputerSyncs[1] === false,
    'real extension turn-off must sync the Files Computer provider with false');
print('lazy feature loading: PASS (mode, ordering, keys, cancellation, readiness, warm lookup, session pop)');
print('feature timings: PASS (cold startup, lock imports, settings isolation, unlock, deferred lock sync, teardown, trace gating, sorted slow calls)');

const partial = loaderFixture('ubuntu');
partial.extension.enable();
const failure = new Error('feature module missing');
for (const request of partial.requests) {
    if (request.path === 'calendar.js')
        request.resolve(Promise.reject(failure));
    else
        partial.resolve(request);
}
const unavailable = await partial.extension.featureReady().then(() => null, error => error.features);
assert(unavailable?.join(',') === 'calendar' && partial.errors.includes(failure) &&
    partial.extension._features.has('app-drawer'), 'an import failure keeps other features running and reports its ID');
partial.extension.disable();

const ubuntu = loaderFixture('ubuntu');
ubuntu.extension.enable();
for (const request of [...ubuntu.requests].reverse())
    ubuntu.resolve(request);
await ubuntu.extension.featureReady();
assert(ubuntu.extension._features.has('app-drawer'), 'the user feature loads in Ubuntu');
ubuntu.setMode('unlock-dialog');
ubuntu.resolve(ubuntu.requests.find(request => request.path === 'bannerEdge.js'));
await ubuntu.extension.featureReady();
assert(!ubuntu.extension._features.has('app-drawer') && ubuntu.extension._lastFeatureTimings.reason === 'lock',
    'Ubuntu lock removes the user feature and records a lock transition');
ubuntu.setMode('ubuntu');
await ubuntu.extension.featureReady();
assert(ubuntu.extension._features.has('app-drawer') && ubuntu.extension._lastFeatureTimings.reason === 'unlock',
    'Ubuntu unlock restores the user feature and records an unlock transition');
ubuntu.extension.disable();
print('Ubuntu feature loading and lock transitions: PASS');

let present;
const cover = {ready: new Promise(resolve => { present = resolve; }), disable() { present(); }};
const covered = loaderFixture('gdm', cover);
covered.extension.enable();
let coverReady = false;
const coveredReady = covered.extension.featureReady().then(() => { coverReady = true; });
await wait(0);
assert(!coverReady && !covered.requests.length && covered.extension._loadingFeatures.has('greeter-cover'),
    'cover wait must precede the first import and participate in feature readiness');
present();
await until(() => covered.requests.length === gdmModuleCount);
covered.requests.forEach(covered.resolve);
await coveredReady;
assert(coverReady && !covered.extension._firstSync, 'first presented frame must release exactly the initial sync');
covered.extension.disable();
let cancelCover;
const cancelledCover = loaderFixture('gdm', {ready: new Promise(resolve => { cancelCover = resolve; }),
    disable() { cancelCover(); }});
cancelledCover.extension.enable();
const coverCancelled = cancelledCover.extension.featureReady().then(() => false, () => true);
cancelledCover.extension.disable();
assert(await coverCancelled && !cancelledCover.requests.length,
    'disabling during the cover wait must reject readiness and cancel the initial sync');
print('greeter cover loading: PASS (paint gate, first import, readiness and cancellation)');

// Count the transitive modules actually requested by the entry points, and load
// the direct imports to catch missing exports without importing Shell UI code.
function moduleGraph(file, visited = new Set()) {
    const path = file.get_path();
    if (visited.has(path))
        return visited;
    visited.add(path);
    const source = new TextDecoder().decode(file.load_contents(null)[1]);
    for (const [, relative] of source.matchAll(/\b(?:import|export)\s+[^;]*?\bfrom\s+['"]([^'"]+)['"]/gu)) {
        if (relative.startsWith('.'))
            moduleGraph(file.get_parent().resolve_relative_path(relative), visited);
    }
    return visited;
}
const materialPath = '/lib/material-color-utilities/';
const colorFile = root.resolve_relative_path('features/dynamicColor.js');
const colorModules = [...moduleGraph(colorFile)].filter(path => path.includes(materialPath));
assert(colorModules.length === 27 && !colorModules.some(path => path.endsWith('/index.js')),
    `dynamic color must load 27 Material modules through direct imports, got ${colorModules.length}`);
const prefsColorModules = [...moduleGraph(root.resolve_relative_path('prefs.js'))]
    .filter(path => path.includes(materialPath)).map(path => path.split(materialPath)[1]);
assert(prefsColorModules.sort().join() === ['hct/cam16.js', 'hct/hct.js', 'hct/hct_solver.js', 'hct/viewing_conditions.js',
    'utils/color_utils.js', 'utils/math_utils.js', 'utils/string_utils.js'].join(),
'the hue slider loads only HCT and its color utilities in preferences');
for (const [, names, path] of read('features/dynamicColor.js')
    .matchAll(/import \{([^}]+)\} from '([^']*material-color-utilities[^']+)'/gu)) {
    const imported = await import(colorFile.get_parent().resolve_relative_path(path).get_uri());
    for (const name of names.split(',').map(value => value.trim()))
        assert(name in imported, `direct Material import must export ${name}`);
}
print('Material imports: PASS (27 shell modules, exports resolve, preferences load only HCT and color utilities)');

// Pause actual _apply/_applyShell file reads, change inputs, then resolve them.
const colorSource = read('features/dynamicColor.js');
const appColorSource = read('lib/appColors.js');
const shellIconThemeSource = read('lib/shellIconTheme.js').replace(/^import[^;]+;\n/gmu, '').replaceAll('export ', '');
class TestAccentPortal {
    start() { return false; }
    stop() {}
    announcement() { return null; }
}
const iconThemeReloadSource = appColorSource.slice(
    appColorSource.indexOf('export class IconThemeReload'), appColorSource.indexOf('export async function removeReloadIconTheme'));
const colorHelpers = colorSource.slice(colorSource.indexOf('const RUNTIME_DIR'), colorSource.indexOf('let appReachWrites'));
const greeterCssSource = colorSource.slice(colorSource.indexOf('const DESKTOP_ONLY_SELECTOR'),
    colorSource.indexOf('function rule('));
const customSeedSource = colorSource.slice(colorSource.indexOf('export function customSeed'),
    colorSource.indexOf('export function buildScheme')).replace('export ', '');
const colorQueues = colorSource.slice(colorSource.indexOf('let appReachWrites'), colorSource.indexOf('const seedCache'));
const generatorFiles = new Function(colorHelpers.slice(colorHelpers.indexOf('const GENERATOR_FILES'),
    colorHelpers.indexOf('function generatorIdentity')) + '\nreturn GENERATOR_FILES;')();
const generatorModules = moduleGraph(root.resolve_relative_path('lib/widgets/imageDecode.js'), moduleGraph(colorFile));
assert(generatorFiles.map(name => root.resolve_relative_path(name).get_path()).sort().join() ===
    [...generatorModules].sort().join(), 'the generator identity must cover its local modules and the decoder subprocess');
const colorDirectories = [];
const fileText = file => new TextDecoder().decode(file.load_contents(null)[1]);
const filesIn = dir => {
    const children = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
    const names = [];
    try {
        let info;
        while ((info = children.next_file(null)))
            names.push(info.get_name());
    } finally {
        children.close(null);
    }
    return names.sort();
};
const removeTree = file => {
    if (file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) === Gio.FileType.DIRECTORY) {
        for (const name of filesIn(file))
            removeTree(file.get_child(name));
    }
    file.delete(null);
};
function colorFixture(holdWrites = false) {
    const colorWrites = {pending: Promise.resolve()};
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-color-XXXXXX'));
    colorDirectories.push(directory);
    const put = (name, contents) => {
        const file = directory.get_child(name);
        GLib.file_set_contents(file.get_path(), contents);
        return file;
    };
    const wallpaper = put('wallpaper-a', 'light');
    const darkWallpaper = put('wallpaper-dark', 'dark');
    const runtime = directory.resolve_relative_path('run/andromeda');
    runtime.make_directory_with_parents(null);
    const cache = directory.resolve_relative_path('cache/andromeda/dynamic-color');
    const dot = runtime.get_child('calendar-dot-1F1F1F.svg');
    const otherDot = runtime.get_child('calendar-dot-FFFFFF.svg');
    const dependency = root.resolve_relative_path('lib/material-color-utilities/utils/math_utils.js');
    const generatorDependency = put('generator-dependency.js', 'original generator dependency');
    const stockFiles = new Map(['light', 'dark', 'high-contrast'].map(variant =>
        [variant, put(`gnome-shell-${variant}.css`, `${variant}-css`)]));
    const config = {PACKAGE_VERSION: '51.0'};
    const requests = [];
    const writeRequests = [];
    const settingWrites = [];
    const reloadTimers = new Map();
    const reloadIo = {holdRead: false, reads: [], whenStored: () => null};
    const windows = [];
    const appIconRescans = [];
    let nextReloadTimer = -1;
    const writes = new Map();
    const css = new Map();
    const stats = {cssBuilds: 0, themeSwaps: 0, quantizations: 0};
    const values = new Map(Object.entries({'dynamic-color-enabled': true, 'dynamic-color-apps': true,
        'dynamic-color-style': 'standard', 'dynamic-color-contrast': 'standard',
        'dynamic-color-apps-style': undefined, 'dynamic-color-shell-style': undefined,
        'dynamic-color-light-overview': false, 'app-window-shape': false,
        'dynamic-color-source': 'wallpaper', 'dynamic-color-custom-hue': 269,
        'color-scheme': 'default', 'gtk-theme': 'Adwaita', 'icon-theme': 'MoreWaita',
        'picture-uri': wallpaper.get_uri(), 'picture-uri-dark': darkWallpaper.get_uri(),
        'picture-options': undefined, 'primary-color': undefined}));
    function signals(object, accepts = () => true) {
        const handlers = new Map();
        return Object.assign(object, {
            connectObject(...args) {
                const owner = args.pop();
                for (let i = 0; i < args.length; i += 2)
                    assert(accepts(args[i]), `unknown signal ${args[i]}`);
                handlers.set(owner, [...(handlers.get(owner) ?? []), ...args]);
            },
            disconnectObject(owner) { handlers.delete(owner); },
            hasSignalOwner(owner) { return handlers.has(owner); },
            emit(name) {
                assert(accepts(name), `unknown signal ${name}`);
                for (const args of [...handlers.values()]) {
                    for (let i = 0; i < args.length; i += 2) {
                        if (args[i] === name)
                            args[i + 1](this);
                    }
                }
            },
        });
    }
    const settingsDouble = (entries, defaults = new Map()) => {
        const keys = new Set([...entries.keys(), ...defaults.keys()]);
        const get = key => entries.get(key) ?? defaults.get(key);
        const valueOf = value => typeof value === 'string' ? new GLib.Variant('s', value) : {deep_unpack: () => value};
        return signals({is_writable: () => true, get_boolean: get, get_string: get, get_int: get, get_value: key => valueOf(get(key) ?? null),
            get_user_value: key => entries.has(key) ? valueOf(entries.get(key)) : null,
            set_string(key, value) {
                assert(keys.has(key), `unknown setting ${key}`);
                const previous = entries.get(key);
                settingWrites.push([key, value]);
                entries.set(key, value);
                if (value !== previous)
                    this.emit(`changed::${key}`);
                return true;
            },
            set_int(key, value) { return this.set_string(key, value); },
            set_value(key, value) { return this.set_string(key, value.deep_unpack()); },
            reset(key) {
                assert(keys.has(key), `unknown setting ${key}`);
                settingWrites.push([key, null]);
                if (entries.delete(key))
                    this.emit(`changed::${key}`);
            }}, name => name.startsWith('changed::') && keys.has(name.slice('changed::'.length)));
    };
    const settings = settingsDouble(values, new Map([['icon-theme', 'Adwaita'], ['app-reload-motion', '']]));
    const wmPreferences = settingsDouble(new Map([['button-layout', 'appmenu:minimize,maximize,close']]));
    const motionSettings = settingsDouble(new Map([['reduced-motion', 'no-preference']]),
        new Map([['reduced-motion', 'no-preference']]));
    const motionSchema = {get_key: () => ({range_check: value => ['reduce', 'no-preference'].includes(value.deep_unpack())})};
    Object.assign(motionSettings, {settings_schema: motionSchema, is_writable: () => true});
    const login = signals({});
    const system = signals(Object.assign(new GObject.Object(), {
        high_contrast: false, notify(name) { this.emit(`notify::${name}`); },
    }));
    let lightRead = false;
    const themeParses = [];
    const sliceParses = [];
    class Theme {
        constructor(params = {}) {
            Object.assign(this, params);
            this.custom = [];
            if (params.default_stylesheet)
                themeParses.push(params.default_stylesheet);
        }
        get_custom_stylesheets() { return [...this.custom]; }
        load_stylesheet(file) {
            if (fileText(file) === '.truncated { color:')
                throw new Error('injected stylesheet parse failure');
            themeParses.push(file);
            this.custom.push(file);
        }
        unload_stylesheet(file) { this.custom = this.custom.filter(other => !other.equal(file)); }
    }
    const stock = variant => new Theme({default_stylesheet: stockFiles.get(variant)});
    let theme = stock('light');
    const ctx = signals({get_theme: () => theme, set_theme(next) { theme = next; this.emit('changed'); }});
    const main = {sessionMode: signals({currentMode: 'user', colorScheme: 'prefer-dark', stylesheetName: 'gnome-shell.css'},
        name => name === 'updated'),
        getStyleVariant() {
            const {colorScheme} = main.sessionMode;
            if (colorScheme.startsWith('force-'))
                return colorScheme.slice('force-'.length);
            return colorScheme === 'prefer-light' && values.get('color-scheme') !== 'prefer-dark' ? 'light' : 'dark';
        },
        extensionManager: {lookup: () => ({stylesheet: main.ownSheet})},
        layoutManager: signals({uiGroup: {get_children: () => []}}),
        loadTheme: () => ctx.set_theme(stock(main.getStyleVariant()))};
    const testFile = new Proxy(Gio.File, {get(target, name) {
        if (name === 'new_for_uri')
            return uri => stockFiles.get(uri.match(/^resource:\/\/\/org\/gnome\/shell\/theme\/gnome-shell-(light|dark|high-contrast)\.css$/)?.[1]) ??
                Gio.File.new_for_uri(uri);
        return target[name];
    }});
    const deps = {isUserSession, browserTheme, publishBrowserTheme, buttonSide, Gio: new Proxy(Gio, {get(target, name) {
        if (name === 'Settings') {
            return class {
                static sync() {
                    throw new Error('Gio.Settings.sync() blocks Shell until dconf answers');
                }
                constructor({schema_id: schemaId}) {
                    return schemaId === 'org.gnome.desktop.wm.preferences' ? wmPreferences : settings;
                }
            };
        }
        return name === 'File' ? testFile : target[name];
    }}), GLib: new Proxy(GLib, {get(target, name) {
        if (name === 'get_user_runtime_dir')
            return () => runtime.get_parent().get_path();
        if (name === 'get_user_cache_dir')
            return () => directory.get_child('cache').get_path();
        if (name === 'idle_add') {
            return (priority, callback) => target.idle_add(priority, () => {
                const before = themeParses.length;
                const result = callback();
                if (themeParses.length > before)
                    sliceParses.push(themeParses.slice(before));
                return result;
            });
        }
        if (name === 'timeout_add') {
            return (priority, ms, callback) => {
                assert([150, 300, 2000, 5000].includes(ms), 'app reload timers use the 150 ms hold, its 5 s limit or the scheme delays');
                const id = nextReloadTimer--;
                reloadTimers.set(id, {ms, priority, callback});
                return id;
            };
        }
        if (name === 'source_remove')
            return id => reloadTimers.delete(id) || target.source_remove(id);
        return target[name];
    }}), Main: main, Config: config, LoginManager: {getLoginManager: () => login},
        global: {stage: {}, get_window_actors: () => windows.map(wmClass => ({meta_window: {get_wm_class: () => wmClass}}))},
        deleteFile, identity, io, resolveWallpaper, wallpaperSlideTimeout, cancelImage, colorWrites,
        parseShellManifest, SHELL_SNAPSHOT_VERSION, EVENT_DOT_NAME,
        watchStockSlideshow, unwatchStockSlideshow, isStockWallpaperUri,
        holdReducedMotion() {}, releaseReducedMotion() {}, endApplyWaits() {}, expectSettingsAnswer() {},
        getAppMotionSettings: () => motionSettings,
        whenStored: (...args) => reloadIo.whenStored(...args),
        repairMotionJournal: (andromeda, motion) => repairMotionJournal(andromeda, motion ?? motionSettings),
        RELOAD_ICON_THEME, isChromiumWindowClass, writeReloadIconTheme, restoreReloadIconTheme, removeReloadIconTheme,
        async rescanAppIconTheme(fileIconsChanged, canRescan) {
            if (canRescan())
                appIconRescans.push(fileIconsChanged);
        },
        readReloadIconTheme: async () => {
            const theme = await readReloadIconTheme();
            if (reloadIo.holdRead)
                await new Promise(resolve => reloadIo.reads.push(resolve));
            return theme;
        },
        identitySync: file => identitySync(file.equal(dependency) ? generatorDependency : file),
        wallpaperSeed: async file => {
            stats.quantizations++;
            return file.equal(darkWallpaper) ? 2 : 1;
        },
        knownScheme: (style, contrast) => style === 'standard' && contrast === 'standard', GOOGLE_BLUE: 0xff1b6ef3, Hct,
        readGreeterTheme: () => ({shellTheme: main.greeterTheme}),
        LiveGreeterExport: class { disable() {} },
        AccentPortal: TestAccentPortal,
        installAccentPortalFiles: async () => false,
        AppFavorites: testFavorites,
        ...WallpaperPreview,
        St: {Theme, ThemeContext: {get_for_stage: () => ctx}, Settings: {get: () => system}},
        buildScheme(seed, isDark, style, contrast, wallpaper) {
            const marker = JSON.stringify([wallpaper, seed, style, contrast, isDark]);
            return {scheme: {isDark, marker}, roles: {primary: marker, onPrimary: marker}};
        },
        readText: file => {
            // A light build also reads GNOME's dark sheet, right after the light one. It is part of the same request.
            const companion = lightRead && file.get_basename() === 'gnome-shell-dark.css';
            if (companion)
                lightRead = false;
            if (main.autoRead || companion || main.ownSheet?.equal(file))
                return Promise.resolve(fileText(file));
            return new Promise((resolve, reject) => {
                requests.push({file, pending: true, resolve() {
                    if (!this.pending)
                        return;
                    this.pending = false;
                    try {
                        resolve(fileText(file));
                        lightRead = file.get_basename() === 'gnome-shell-light.css';
                    } catch (error) {
                        reject(error);
                    }
                }});
            });
        },
        writeText: async (file, contents) => {
            if (holdWrites) {
                await new Promise(resolve => writeRequests.push({pending: true, resolve() {
                    this.pending = false;
                    resolve();
                }}));
            }
            writes.set(file.get_uri(), contents);
            GLib.file_set_contents(file.get_path(), contents);
        },
        hex: value => value, cssCache: css, dynamicColorStats: stats,
        remember(cache, key, value) { cache.set(key, value); return value; },
        minify: value => value,
        *recolorStylesheet(value, _transform, batchSize) {
            if (batchSize !== Infinity)
                yield;
            return value;
        },
        shellRoleRules(roles, scheme, style, dots) {
            const file = JSON.parse(scheme.marker)[3] === 'dot-change' ? otherDot : dot;
            dots.set(file.get_basename(), '<svg/>');
            return `${roles.primary}:${style}`;
        },
        recolorRules: value => value, extensionRoleRules: roles => roles.primary, dashRule: () => '', liquidRules: () => '',
        *darkGlassRules() {
            yield;
            return '';
        },
    };
    deps.IconThemeReload = new Function('GLib', 'GObject', 'RELOAD_ICON_THEME', 'writeReloadIconTheme', 'restoreReloadIconTheme',
        iconThemeReloadSource.replace('export class', 'return class'))(
        deps.GLib, GObject, RELOAD_ICON_THEME, writeReloadIconTheme, restoreReloadIconTheme);
    const {Feature, isLightShell, generatorIdentity, seedCache} = new Function(...Object.keys(deps),
        shellStyleBindings + 'setDynamicShell(true);\n' +
        colorQueues +
        'const seedCache = new Map();\n' +
        colorHelpers + customSeedSource + greeterCssSource + colorSource.slice(colorSource.indexOf('export class DynamicColorFeature'))
            .replace('export class DynamicColorFeature', 'class DynamicColorFeature') +
        '\nreturn {Feature: DynamicColorFeature, isLightShell, generatorIdentity, seedCache};')(...Object.values(deps));
    const apps = [];
    const extension = {uuid: 'fixture', path: root.get_path(), metadata: {version: 1}, _features: new Map()};
    const newFeature = () => {
        const feature = new Feature(extension, settings);
        Object.assign(feature, {_scheduleApply() {}, _queuePrepare() {}, _setLightOverview() {},
            _exportGreeterPalette: async () => {}, _removeApps: async () => {},
            _applyApps: async (light, dark, inputs) => apps.push({light, dark, inputs}),
            _extractSeed: async (uri) => ({seed: uri === darkWallpaper.get_uri() ? 2 : 1,
                wallpaper: [[uri, identitySync(Gio.File.new_for_uri(uri))]]})});
        return feature;
    };
    const feature = newFeature();
    Object.assign(feature, {_enabled: true, _seed: 1, _wallpaperKey: identitySync(wallpaper),
        _wallpaper: [[wallpaper.get_uri(), identitySync(wallpaper)]],
        _interface: settings, _background: settings, _wmPreferences: wmPreferences, _themeContext: ctx, _stockSheet: theme.default_stylesheet,
        _liveTheme: theme, _liveSheets: theme.get_custom_stylesheets(),
        _generatorIdentity: generatorIdentity(extension)});
    ctx.connectObject('changed', () => feature._onThemeChanged(), feature);
    const runReloadTimer = (ms = 150) => {
        const timers = [...reloadTimers].filter(([, timer]) => timer.ms === ms);
        assert(timers.length === 1, `only one ${ms} ms app reload timer is pending`);
        const [[id, {callback}]] = timers;
        reloadTimers.delete(id);
        assert(callback() === GLib.SOURCE_REMOVE, 'app reload timers run once');
    };
    const resumeReads = () => {
        main.autoRead = true;
        for (const request of requests)
            request.resolve();
    };
    return {feature, newFeature, requests, writeRequests, writes, css, stats, values, settings, themeParses, sliceParses,
        settingWrites, reloadTimers, reloadIo, windows, appIconRescans, runReloadTimer, resumeReads, motionSettings, timerGLib: deps.GLib,
        apps, ctx, stock, stockFiles, config, main, system, signals, extension, put, directory, runtime, cache,
        wallpaper, darkWallpaper, dot, otherDot, isLightShell, seedCache, colorWrites, colorIdle: () => colorWrites.pending, wmPreferences,
        generatorIdentity: () => generatorIdentity(extension)};
}
// Join the write queue like _scheduleApply(). A direct _apply() can write a palette while the previous one's
// runtime prune is still listing the directory, and the prune then deletes the new sheets.
function applyColor(test, feature = test.feature) {
    const applied = test.colorWrites.pending.then(() => feature._apply());
    test.colorWrites.pending = applied.catch(() => {});
    return applied;
}
async function publishColor(test, feature = test.feature) {
    const count = test.requests.length;
    const pending = applyColor(test, feature);
    await until(() => test.requests.length > count, 'publishing color did not request a stylesheet');
    test.requests[count].resolve();
    await colorDeadline(test, 'publish color apply', pending, feature);
}
{
    const test = colorFixture();
    const {feature, wmPreferences, apps, settingWrites} = test;
    await publishColor(test);
    assert(apps.at(-1).inputs.leftButtons === false && !settingWrites.length,
        'the initial apply reads the right layout without writing it');
    wmPreferences.set_string('button-layout', 'close,minimize,maximize,appmenu:');
    await colorDeadline(test, 'apply after the button layout changes', applyColor(test, feature), feature);
    assert(apps.at(-1).inputs.leftButtons === true && settingWrites.length === 1,
        'the next apply picks up the new side without writing the layout');
}
for (const input of ['style', 'contrast', 'wallpaper', 'mode', 'disable']) {
    const test = colorFixture();
    const pending = applyColor(test);
    await until(() => test.requests.length === 1);
    if (input === 'style')
        test.values.set('dynamic-color-style', 'vivid');
    else if (input === 'contrast')
        test.values.set('dynamic-color-contrast', 'high');
    else if (input === 'wallpaper') {
        test.values.set('picture-uri', test.put('wallpaper-b', 'new wallpaper').get_uri());
        test.feature._extract();
    } else if (input === 'mode') {
        test.values.set('color-scheme', 'prefer-dark');
        test.feature._extract();
    } else
        test.feature._enabled = false;
    test.feature._queueApply();
    test.requests[0].resolve();
    await colorDeadline(test, `${input}: discard the stale apply`, pending);
    assert(!test.css.size && !test.writes.size && !test.stats.themeSwaps && !test.apps.length,
        `${input} during CSS reads must discard the old generation before caching, writing or installing`);
    if (input === 'disable')
        continue;
    const current = applyColor(test);
    await until(() => test.requests.length === 2);
    test.requests[1].resolve();
    await colorDeadline(test, `${input}: install the current palette`, current);
    const [key, generated] = [...test.css][0];
    const fields = JSON.parse(key);
    const expected = JSON.stringify(fields.slice(0, 5));
    assert(generated.shell.includes(expected) && test.stats.themeSwaps === 1 && test.apps.length === 1,
        `${input}: the next generation must cache and install colors matching its complete input key`);
    const warm = applyColor(test);
    await colorDeadline(test, `${input}: reuse the warm palette`, warm);
    assert(test.requests.length === 2 && test.stats.cssBuilds === 1 && test.stats.themeSwaps === 1,
        `${input}: a warm apply must retain the corrected palette without another theme swap`);
    const stockReload = test.stock(input === 'mode' ? 'dark' : 'light');
    test.ctx.set_theme(stockReload);
    assert(test.stats.cssBuilds === 1 && test.stats.themeSwaps === 2 &&
        test.ctx.get_theme() === test.feature._installedTheme &&
        test.ctx.get_theme().default_stylesheet.equal(test.feature._installedSet.shell),
    `${input}: a same-variant stock reload restores the installed sheet synchronously`);
}
// The final async write can also lose to a setting signal. Cached bytes still
// describe their original key, but the obsolete generation must not install.
const lateColor = colorFixture(true);
const latePending = applyColor(lateColor);
await until(() => lateColor.requests.length === 1);
lateColor.requests[0].resolve();
await until(() => lateColor.writeRequests.length === 1);
lateColor.values.set('dynamic-color-style', 'neutral');
lateColor.feature._queueApply();
lateColor.writeRequests[0].resolve();
await colorDeadline(lateColor, 'discard an invalidated write', latePending);
assert(!lateColor.stats.themeSwaps && !lateColor.feature._shellKey,
    'a generation invalidated during writes must neither install nor mark its shell key applied');

const staleSlice = colorFixture();
const staleFeature = staleSlice.feature;
let firstSlice = 0;
let resumed = false;
staleFeature._renderShellCss = function* () {
    firstSlice = this._shellSlice.id;
    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
        this._applyGeneration = {};
        return GLib.SOURCE_REMOVE;
    });
    yield;
    resumed = true;
};
await publishColor(staleSlice);
assert(firstSlice && !resumed && !staleFeature._shellSlice && !staleSlice.stats.themeSwaps,
    'a stale session render stops before advancing the generator on the next idle');

const slicedTheme = colorFixture();
const slicedFeature = slicedTheme.feature;
const rawSheet = slicedTheme.main.ownSheet = slicedTheme.put('stylesheet.css', '.extension { padding: 4px; }');
const stockTheme = slicedTheme.ctx.get_theme();
const sidebarSheet = slicedTheme.put('sidebar.css', '.sidebar { color: white; }');
stockTheme.load_stylesheet(rawSheet);
stockTheme.load_stylesheet(sidebarSheet);
await publishColor(slicedTheme);
assert(slicedTheme.sliceParses.length === 4 && slicedTheme.sliceParses.every(sheets => sheets.length === 1) &&
    slicedTheme.stats.themeSwaps === 1, 'the session validates the default and parses each replacement sheet in separate idles');
const compileTheme = slicedFeature._compileSessionTheme;
slicedFeature._compileSessionTheme = function* (...args) {
    const {id} = this._shellSlice;
    GLib.idle_add(GLib.PRIORITY_HIGH_IDLE, () => {
        assert(slicedTheme.ctx.get_theme() === this._installedTheme && slicedTheme.sliceParses.length === 5,
            'the previous theme stays on-stage after the first parse of its replacement');
        this.disable();
        assert(!GLib.MainContext.default().find_source_by_id(id) && !this._shellSlice,
            'disable removes the pending stylesheet idle');
        return GLib.SOURCE_REMOVE;
    });
    return yield* compileTheme.apply(this, args);
};
slicedTheme.values.set('dynamic-color-style', 'vivid');
await publishColor(slicedTheme);
await colorDeadline(slicedTheme, 'finish disable during stylesheet compilation', slicedFeature.whenIdle());
assert(slicedTheme.ctx.get_theme().default_stylesheet.equal(slicedTheme.stockFiles.get('dark')) &&
    slicedTheme.ctx.get_theme().custom.some(file => file.equal(rawSheet)) && slicedTheme.stats.themeSwaps === 2,
    'disable during compilation restores the raw stylesheet and discards the incomplete theme');

const liveSheets = colorFixture();
liveSheets.main.ownSheet = liveSheets.put('stylesheet.css', '.extension { padding: 4px; }');
const previousOnly = liveSheets.put('previous-only.css', 'superseded custom stylesheet');
liveSheets.ctx.get_theme().load_stylesheet(previousOnly);
await publishColor(liveSheets);
await colorDeadline(liveSheets, 'save the live-sheet palette', liveSheets.feature.whenIdle());
liveSheets.values.set('color-scheme', 'prefer-dark');
const incoming = liveSheets.stock('dark');
const incomingApplication = liveSheets.put('application.css', 'incoming application stylesheet');
const disabled = liveSheets.put('disabled.css', 'soon to be disabled');
const enabled = liveSheets.put('enabled.css', 'enabled during generation');
incoming.application_stylesheet = incomingApplication;
incoming.load_stylesheet(disabled);
incoming.load_stylesheet(liveSheets.feature._installedSet.extension);
const missParses = liveSheets.themeParses.length;
const missSwaps = liveSheets.stats.themeSwaps;
liveSheets.ctx.set_theme(incoming);
const fallbackTheme = liveSheets.ctx.get_theme();
assert(fallbackTheme === incoming && liveSheets.themeParses.length === missParses &&
    liveSheets.stats.themeSwaps === missSwaps &&
    liveSheets.feature._installedSet.data.variant === 'light' &&
    fallbackTheme.application_stylesheet.equal(incomingApplication) &&
    fallbackTheme.custom.map(file => file.get_uri()).join() === [disabled, liveSheets.feature._installedSet.extension]
        .map(file => file.get_uri()).join(),
    'a variant cache miss keeps the carried sheet live without a synchronous parse or publication');
const liveWallpaperKey = identitySync(liveSheets.darkWallpaper);
Object.assign(liveSheets.feature, {_seed: 2, _wallpaperKey: liveWallpaperKey,
    _wallpaper: [[liveSheets.darkWallpaper.get_uri(), liveWallpaperKey]]});
const liveApply = applyColor(liveSheets);
await until(() => liveSheets.requests.length === 2);
fallbackTheme.unload_stylesheet(disabled);
fallbackTheme.load_stylesheet(enabled);
liveSheets.ctx.emit('changed');
liveSheets.requests[1].resolve();
await colorDeadline(liveSheets, 'discard an apply with outdated custom sheets', liveApply);
await publishColor(liveSheets);
await colorDeadline(liveSheets, 'save the palette with the current custom sheets', liveSheets.feature.whenIdle());
const liveTheme = liveSheets.ctx.get_theme();
assert(liveTheme !== fallbackTheme && liveSheets.stats.themeSwaps === missSwaps + 1 &&
    liveSheets.feature._installedSet.data.variant === 'dark' &&
    liveTheme.application_stylesheet.equal(incomingApplication) &&
    liveTheme.custom.some(file => file.equal(enabled)) && !liveTheme.custom.some(file => file.equal(disabled)),
    'the requested variant publishes once and keeps changes to the live custom sheets made while it was building');
const removed = liveSheets.put('removed.css', 'loaded after palette install');
liveTheme.load_stylesheet(removed);
removed.delete(null);
liveSheets.main.ownSheet.delete(null);
liveSheets.feature.disable();
await colorDeadline(liveSheets, 'restore stock sheets after disable', liveSheets.feature.whenIdle());
assert(liveSheets.ctx.get_theme() !== liveTheme &&
    liveSheets.ctx.get_theme().default_stylesheet.equal(incoming.default_stylesheet) &&
    liveSheets.ctx.get_theme().custom.length === 1 && liveSheets.ctx.get_theme().custom[0].equal(enabled),
    'disable builds fresh stock and skips unreadable custom and raw sheets');

for (const early of [false, true]) {
    const contrast = colorFixture();
    contrast.ctx.disconnectObject(contrast.feature);
    contrast.system.high_contrast = true;
    const highContrastStock = contrast.stock('high-contrast');
    contrast.ctx.set_theme(highContrastStock);
    const feature = contrast.newFeature();
    feature.enable();
    await colorDeadline(contrast, 'enable in high contrast', feature.whenIdle(), feature);
    delete feature._queuePrepare;
    await colorDeadline(contrast, 'queue the normal variants in high contrast', applyColor(contrast, feature), feature);
    await until(() => contrast.requests.length === 1);
    assert(contrast.ctx.get_theme() === highContrastStock &&
        !contrast.cache.query_exists(null), 'cold preparation leaves high contrast active');
    if (!early) {
        contrast.requests[0].resolve();
        await until(() => contrast.requests.length === 2);
        contrast.requests[1].resolve();
        await colorDeadline(contrast, 'prepare both normal variants in high contrast', feature.whenIdle(), feature);
        for (const variant of ['light', 'dark']) {
            const set = feature._preparedSets.get(variant);
            assert(set?.data.config.highContrast === false && set.shell.query_exists(null) &&
                contrast.cache.get_child(`dynamic-color-${variant}.json`).query_exists(null),
            `high contrast prepares and saves the normal ${variant} theme`);
        }
        assert(contrast.ctx.get_theme() === highContrastStock && contrast.stats.themeSwaps === 0,
            'background preparation never installs a normal theme in high contrast');
    }
    contrast.system.high_contrast = false;
    contrast.ctx.set_theme(contrast.stock('light'));
    if (early) {
        assert(contrast.ctx.get_theme().default_stylesheet.equal(contrast.stockFiles.get('light')) &&
            contrast.isLightShell(), 'a cold exit keeps the incoming stock CSS with static light colors');
        contrast.requests[0].resolve();
        await colorDeadline(contrast, 'cancel preparation on early high-contrast exit', feature.whenIdle(), feature);
        // Let the synthetic color-scheme notification enqueue its apply before
        // manually running the coalesced apply in this fixture.
        await colorDeadline(contrast, 'dispatch the variant notification after high contrast',
            new Promise(resolve => GLib.idle_add(GLib.PRIORITY_LOW, () => {
                resolve();
                return GLib.SOURCE_REMOVE;
            })), feature);
        feature._queuePrepare = () => {};
        await publishColor(contrast, feature);
        await colorDeadline(contrast, 'save the palette after early high-contrast exit', feature.whenIdle(), feature);
    }
    assert(feature._installedSet && contrast.ctx.get_theme().default_stylesheet.equal(feature._installedSet.shell) &&
        feature._installedSet.data.variant === 'light' && contrast.requests.length === 2,
    `leaving cold high contrast ${early ? 'during' : 'after'} preparation installs the normal light theme`);
    feature.disable();
    await colorDeadline(contrast, 'disable after leaving high contrast', feature.whenIdle(), feature);
}

const flip = colorFixture();
flip.main.ownSheet = flip.put('extension.css', 'own stylesheet');
const application = flip.put('application.css', 'application stylesheet');
const custom = flip.put('custom.css', 'custom stylesheet');
const lightStock = flip.ctx.get_theme();
lightStock.application_stylesheet = application;
lightStock.load_stylesheet(custom);
flip.ctx.disconnectObject(flip.feature);
let stockVariant = 'light';
flip.system.connectObject('notify::color-scheme', () => {
    const wanted = flip.main.getStyleVariant();
    if (wanted !== stockVariant) {
        stockVariant = wanted;
        const previous = flip.ctx.get_theme();
        const theme = flip.stock(wanted);
        theme.application_stylesheet = previous.application_stylesheet;
        for (const sheet of previous.get_custom_stylesheets())
            theme.load_stylesheet(sheet);
        flip.ctx.set_theme(theme);
    }
}, flip.main);
flip.feature.enable();
await colorDeadline(flip, 'enable the variant-switch fixture', flip.feature.whenIdle());
// The fixture substitutes an idle for Shell's before-redraw notification.
await colorDeadline(flip, 'dispatch the startup variant notification',
    new Promise(resolve => GLib.idle_add(GLib.PRIORITY_LOW, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    })));
const initial = applyColor(flip);
await until(() => flip.requests.length === 1);
flip.requests[0].resolve();
await colorDeadline(flip, 'install the initial light palette', initial);
await colorDeadline(flip, 'save the initial light palette', flip.feature.whenIdle());
const lightSet = flip.feature._installedSet;
const lightFile = identitySync(lightSet.shell);
const extensionFile = identitySync(lightSet.extension);
flip.values.set('color-scheme', 'prefer-dark');
const darkStock = flip.stock('dark');
darkStock.application_stylesheet = application;
for (const sheet of [custom, lightSet.extension, flip.main.ownSheet])
    darkStock.load_stylesheet(sheet);
flip.ctx.set_theme(darkStock);
assert(flip.ctx.get_theme() === darkStock && flip.isLightShell() &&
    flip.feature._stockSheet === darkStock.default_stylesheet && flip.stats.themeSwaps === 1,
    'a variant cache miss keeps the stock reload and previous style classes even when Main also carries raw CSS');
flip.values.set('color-scheme', 'default');
flip.ctx.set_theme(lightStock);

const parsesBeforePrepare = flip.themeParses.length;
const prepare = flip.feature._prepareShell({
    ...flip.feature._shellInputs(), generation: flip.feature._applyGeneration,
    shellStyle: 'standard', contrast: 'standard', lightOverview: false,
}, false, new Gio.Cancellable());
await until(() => flip.requests.length === 2);
flip.requests[1].resolve();
await colorDeadline(flip, 'prepare the opposite wallpaper palette', prepare);
const darkSet = flip.feature._preparedSets.get('dark');
assert(flip.themeParses.length === parsesBeforePrepare, 'background preparation writes CSS files without compiling a theme');
assert(darkSet.data.wallpaper[0][0] === flip.darkWallpaper.get_uri() &&
    new TextDecoder().decode(darkSet.shell.load_contents(null)[1]).includes(`[${JSON.stringify(identitySync(flip.darkWallpaper))},2,`),
    'preparation uses the opposite wallpaper identity and seed');
assert(!darkSet.shell.equal(lightSet.shell) && !darkSet.extension.equal(lightSet.extension) &&
    identitySync(lightSet.shell) === lightFile && identitySync(lightSet.extension) === extensionFile &&
    darkSet.dots.some(file => file.equal(flip.dot)) && flip.dot.query_exists(null),
    'preparation writes distinct sheets and their assets for immediate reuse');
flip.values.set('color-scheme', 'prefer-dark');
const swaps = flip.stats.themeSwaps;
const parses = flip.themeParses.length;
flip.system.notify('color-scheme');
const reloaded = flip.ctx.get_theme();
assert(flip.themeParses.slice(parses).map(file => file.get_uri()).join() ===
    [darkStock.default_stylesheet, custom, lightSet.extension].map(file => file.get_uri()).join() &&
    reloaded.custom.at(-1).equal(lightSet.extension) && flip.stats.themeSwaps === swaps,
    'Main keeps the previous palette sheet live while Andromeda queues the prepared variant');
flip.feature._wallpaper = darkSet.data.wallpaper;
flip.feature._wallpaperKey = identitySync(flip.darkWallpaper);
flip.feature._seed = 2;
await colorDeadline(flip, 'publish the prepared dark palette', applyColor(flip));
const installed = flip.ctx.get_theme();
assert(flip.themeParses.slice(parses).map(file => file.get_uri()).join() ===
    [darkStock.default_stylesheet, custom, lightSet.extension, darkSet.shell, darkSet.shell, custom, darkSet.extension]
        .map(file => file.get_uri()).join() &&
    flip.feature._stockSheet.equal(darkStock.default_stylesheet) &&
    installed.default_stylesheet.equal(darkSet.shell) && installed.application_stylesheet.equal(application) &&
    installed.custom.map(file => file.get_uri()).join() === [custom, darkSet.extension]
        .map(file => file.get_uri()).join() && !flip.isLightShell() && flip.stats.themeSwaps === swaps + 1,
    'Andromeda validates the prepared default in idles and publishes the requested variant once');
const variantSheet = flip.put('stylesheet-dark.css', 'another extension’s dark stylesheet');
installed.load_stylesheet(variantSheet);
flip.ctx.emit('changed');
assert(flip.main.getStyleVariant() === 'dark', 'GNOME can still select variant-specific extension stylesheets');
installed.unload_stylesheet(variantSheet);
flip.ctx.emit('changed');
await colorDeadline(flip, 'reuse the prepared dark palette', applyColor(flip));
await colorDeadline(flip, 'settle after the prepared dark reload', flip.feature.whenIdle());
assert(flip.requests.length === 2 && flip.ctx.get_theme() === installed && flip.stats.themeSwaps === swaps + 1,
    'the async apply keeps the already installed prepared theme');

delete flip.feature._queuePrepare;
flip.values.set('dynamic-color-contrast', 'high');
const writesBeforeCancel = flip.writes.size;
flip.feature._queuePrepare({
    ...flip.feature._shellInputs(), generation: flip.feature._applyGeneration,
    shellStyle: 'standard', contrast: 'high', lightOverview: false,
});
await until(() => flip.requests.length === 3);
const cancelledPrepare = flip.feature._prepareCancellable;
flip.feature._queueApply();
flip.requests[2].resolve();
await colorDeadline(flip, 'cancel obsolete preparation', flip.feature.whenIdle());
assert(cancelledPrepare.is_cancelled() && flip.writes.size === writesBeforeCancel &&
    flip.ctx.get_theme() === installed, 'input invalidation cancels background preparation before it writes or installs');
flip.values.set('dynamic-color-contrast', 'standard');

flip.system.high_contrast = true;
const highContrast = flip.stock('high-contrast');
highContrast.load_stylesheet(darkSet.extension);
flip.ctx.set_theme(highContrast);
assert(flip.ctx.get_theme().default_stylesheet.equal(highContrast.default_stylesheet) &&
    flip.ctx.get_theme().custom.length === 1 && flip.ctx.get_theme().custom[0].equal(flip.main.ownSheet) &&
    flip.stats.themeSwaps === swaps + 2,
    'high contrast replaces the copied generated overlay with the raw sheet');
flip.system.high_contrast = false;
flip.ctx.set_theme(darkStock);
assert(flip.ctx.get_theme().default_stylesheet.equal(darkSet.shell) && flip.stats.themeSwaps === swaps + 3,
    'leaving high contrast restores the dynamic sheet inside the stock reload');

flip.ctx.disconnectObject(flip.feature);
await colorDeadline(flip, 'save both palettes before disabling', flip.feature.whenIdle());
const manifest = flip.cache.get_child('dynamic-color-dark.json');
const manifestText = fileText(manifest);
const cachedDark = flip.cache.get_child(darkSet.shell.get_basename());
const cachedDot = flip.cache.get_child(flip.dot.get_basename());
assert(flip.cache.get_child('dynamic-color-light.json').query_exists(null) &&
    fileText(cachedDark) === fileText(darkSet.shell) && fileText(cachedDot) === fileText(flip.dot),
    'the persistent cache contains both variants and copies the generated sheets and assets');
const parsesBeforeDisable = flip.themeParses.length;
flip.feature.disable();
assert(flip.ctx.get_theme() !== darkStock && flip.themeParses.length === parsesBeforeDisable + 3 &&
    flip.ctx.get_theme().default_stylesheet.equal(darkStock.default_stylesheet) &&
    flip.ctx.get_theme().custom.map(file => file.get_uri()).join() === [custom, flip.main.ownSheet].map(file => file.get_uri()).join(),
    'disable after a cached high contrast exit parses fresh stock, custom and raw sheets');
await colorDeadline(flip, 'restore stock after cached high contrast', flip.feature.whenIdle());
removeTree(flip.runtime.get_parent());
for (const mode of ['user', 'unlock-dialog']) {
    flip.main.sessionMode.currentMode = mode;
    flip.ctx.set_theme(flip.stock('dark'));
    const warm = flip.newFeature();
    let themeAtExtraction;
    const extract = warm._extract;
    warm._extract = function () {
        themeAtExtraction = flip.ctx.get_theme();
        extract.call(this);
    };
    delete warm._scheduleApply;
    warm.enable();
    assert(themeAtExtraction.default_stylesheet.equal(flip.stockFiles.get('dark')) && !warm._installedTheme,
        `${mode}: startup keeps the stock theme while the disk snapshot is compiled`);
    await colorDeadline(flip, `${mode}: install the cached palette at enable`, warm.whenIdle(), warm);
    assert(flip.ctx.get_theme().default_stylesheet.equal(cachedDark) &&
        flip.ctx.get_theme() === warm._installedTheme && !flip.runtime.query_exists(null),
        `${mode}: sliced startup restores the matching disk snapshot after logout removes the runtime dir`);
    warm.disable();
    assert(flip.ctx.get_theme().default_stylesheet.equal(flip.stockFiles.get('dark')) &&
        flip.ctx.get_theme().custom.length === 1 && flip.ctx.get_theme().custom[0].equal(flip.main.ownSheet),
    `${mode}: disable restores the stock theme with the raw extension sheet`);
    await colorDeadline(flip, `${mode}: disable the cached palette`, warm.whenIdle(), warm);
}

flip.main.sessionMode.currentMode = 'user';
flip.values.set('color-scheme', 'default');
const startupStock = flip.stock('dark');
startupStock.load_stylesheet(custom);
startupStock.load_stylesheet(flip.main.ownSheet);
flip.ctx.set_theme(startupStock);
const warm = flip.newFeature();
const extractSeed = warm._extractSeed;
let finishExtraction;
warm._extractSeed = (...args) => new Promise(resolve => {
    finishExtraction = () => {
        finishExtraction = null;
        resolve(extractSeed(...args));
    };
});
delete warm._scheduleApply;
const startupParses = flip.themeParses.length;
const startupSlices = flip.sliceParses.length;
const startupSwaps = flip.stats.themeSwaps;
const startupNotify = {};
let startupReload;
flip.system.connectObject('notify::color-scheme', () => {
    startupReload = {theme: flip.ctx.get_theme(), parses: flip.themeParses.length, swaps: flip.stats.themeSwaps};
}, startupNotify);
warm.enable();
try {
    await until(() => warm._installedSet);
    assert(startupReload?.theme.default_stylesheet.equal(flip.stockFiles.get('light')) &&
        startupReload.theme.custom.at(-1).equal(flip.main.ownSheet) &&
        startupReload.parses === startupParses + 3 && startupReload.swaps === startupSwaps,
    'the before-redraw reload parses only stock and its carried sheets');
    const published = flip.ctx.get_theme();
    const {shell, extension} = warm._installedSet;
    const replacementParses = flip.sliceParses.slice(startupSlices + 1);
    // The manifest records the validation, so the default sheet is only parsed for the theme itself.
    const expectedParses = [shell, custom, extension];
    assert(warm._seed === null && published === warm._installedTheme &&
        warm._installedSet.data.variant === 'light' && flip.stats.themeSwaps === startupSwaps + 1 &&
        replacementParses.length === expectedParses.length &&
        replacementParses.every((files, i) => files.length === 1 && files[0].equal(expectedParses[i])),
    'the warm startup snapshot compiles in idle slices and publishes before wallpaper extraction');
    finishExtraction();
    await colorDeadline(flip, 'settle the apply during a stock reload', warm.whenIdle(), warm);
    assert(flip.ctx.get_theme() === published && flip.stats.themeSwaps === startupSwaps + 1,
        'extraction completing after the warm reload reuses the published snapshot');
} finally {
    flip.system.disconnectObject(startupNotify);
    finishExtraction?.();
    warm.disable();
    await colorDeadline(flip, 'disable after a stock reload', warm.whenIdle(), warm);
    flip.values.set('color-scheme', 'prefer-dark');
    stockVariant = 'dark';
}

for (const [description, invalidate, restore] of [
    ['stylesheet name', () => { flip.main.sessionMode.stylesheetName = 'different.css'; },
        () => { flip.main.sessionMode.stylesheetName = 'gnome-shell.css'; }],
    ['settings', () => flip.values.set('dynamic-color-contrast', 'high'),
        () => flip.values.set('dynamic-color-contrast', 'standard')],
    ['light overview', () => flip.values.set('dynamic-color-light-overview', true),
        () => flip.values.set('dynamic-color-light-overview', false)],
    ['high contrast', () => { flip.system.high_contrast = true; }, () => { flip.system.high_contrast = false; }],
    ['Shell version', () => { flip.config.PACKAGE_VERSION = '51.1'; }, () => { flip.config.PACKAGE_VERSION = '51.0'; }],
    ['stock stylesheet contents', () => flip.put('gnome-shell-dark.css', 'dark-new'),
        () => flip.put('gnome-shell-dark.css', 'dark-css')],
    ['missing asset', () => cachedDot.delete(null), () => GLib.file_set_contents(cachedDot.get_path(), '<svg/>')],
    ['malformed manifest', () => GLib.file_set_contents(manifest.get_path(), '{'),
        () => GLib.file_set_contents(manifest.get_path(), manifestText)],
    ['foreign variant', () => GLib.file_set_contents(manifest.get_path(),
        fileText(flip.cache.get_child('dynamic-color-light.json'))),
    () => GLib.file_set_contents(manifest.get_path(), manifestText)],
    ['stylesheet identity', () => {
        flip.main.ownSheet = flip.put('other-extension.css', 'other stylesheet');
    }, () => { flip.main.ownSheet = flip.directory.get_child('extension.css'); }],
    ['wallpaper identity', () => flip.put('wallpaper-dark', 'changed on disk'), () => {}],
]) {
    const startupStock = flip.stock('dark');
    flip.ctx.set_theme(startupStock);
    invalidate();
    const cold = flip.newFeature();
    cold._extract = () => {};
    cold.enable();
    assert(flip.ctx.get_theme() === startupStock && cold._installedTheme === null,
        `enable falls back to async with a manifest mismatch in ${description}`);
    cold.disable();
    await colorDeadline(flip, 'disable after testing a stale snapshot', cold.whenIdle(), cold);
    restore();
}

const generator = colorFixture();
await publishColor(generator);
await colorDeadline(generator, 'save the original generator snapshot', generator.feature.whenIdle());
const generatorManifest = generator.cache.get_child('dynamic-color-light.json');
const oldBuild = fileText(generatorManifest);
const oldIdentity = JSON.parse(oldBuild).config.generator;
generator.put('generator-dependency.js', 'updated palette dependency with different bytes');
const newIdentity = generator.generatorIdentity();
assert(newIdentity !== oldIdentity, 'a palette dependency update changes the build identity');
generator.feature._generatorIdentity = newIdentity;
await publishColor(generator);
await colorDeadline(generator, 'save the updated generator snapshot', generator.feature.whenIdle());
assert(generator.stats.cssBuilds === 2 && generator.stats.themeSwaps === 1 &&
    JSON.parse(fileText(generatorManifest)).config.generator === newIdentity,
    'the apply rebuilds CSS after a generator update and keeps the installed theme when the bytes match');
GLib.file_set_contents(generatorManifest.get_path(), oldBuild);
generator.ctx.disconnectObject(generator.feature);
const generatorStock = generator.stock('light');
generator.ctx.set_theme(generatorStock);
const newBuild = generator.newFeature();
newBuild._extract = () => {};
newBuild.enable();
assert(generator.ctx.get_theme() === generatorStock && newBuild._installedSet === null,
    'enable rejects a snapshot from an older generator even though the other inputs still match');
newBuild.disable();
await colorDeadline(generator, 'disable after skipping an older generator snapshot', newBuild.whenIdle(), newBuild);

const seed = colorFixture();
const slideshow = image => `<background><static><duration>60</duration><file>${image.get_path()}</file></static></background>`;
const slides = seed.put('wallpaper.xml', slideshow(seed.wallpaper));
seed.main.ownSheet = seed.put('extension.css', 'own stylesheet');
seed.values.set('picture-uri', slides.get_uri());
delete seed.feature._extractSeed;
seed.feature._extract();
await colorDeadline(seed, 'extract the initial slideshow seed', seed.feature.whenIdle());
await publishColor(seed);
await colorDeadline(seed, 'save the slideshow seed snapshot', seed.feature.whenIdle());
const seedManifest = JSON.parse(fileText(seed.cache.get_child('dynamic-color-light.json')));
assert(seed.stats.quantizations === 1 && seedManifest.seed === 1 &&
    seedManifest.wallpaper.map(([uri]) => uri).join() === [slides.get_uri(), seed.wallpaper.get_uri()].join(),
    'the snapshot saves the quantized seed and both slideshow identities');
seed.feature.disable();
await colorDeadline(seed, 'disable the original slideshow palette', seed.feature.whenIdle());
seed.seedCache.clear();
const warmSeed = seed.newFeature();
delete warmSeed._extractSeed;
warmSeed.enable();
const unresolvedReload = seed.stock('light');
seed.ctx.set_theme(unresolvedReload);
assert(seed.ctx.get_theme().default_stylesheet.equal(unresolvedReload.default_stylesheet) && !warmSeed._installedSet,
    'a bare startup reload waits for the active slideshow image');
await colorDeadline(seed, 'restore the cached slideshow seed', warmSeed.whenIdle(), warmSeed);
const slideshowManifest = seed.cache.get_child('dynamic-color-light.json');
const otherSlide = [seed.darkWallpaper.get_uri(), identitySync(seed.darkWallpaper)];
GLib.file_set_contents(slideshowManifest.get_path(), JSON.stringify({...seedManifest,
    wallpaper: [seedManifest.wallpaper[0], otherSlide]}));
seed.ctx.set_theme(seed.stock('light'));
assert(!warmSeed._installedSet, 'a bare startup reload rejects a snapshot for a different slide with a valid identity');
GLib.file_set_contents(slideshowManifest.get_path(), JSON.stringify(seedManifest));
const startupSwapsWithSlide = seed.stats.themeSwaps;
seed.ctx.set_theme(seed.stock('light'));
assert(warmSeed._installedSet?.snapshot && seed.stats.themeSwaps === startupSwapsWithSlide + 1 &&
    seed.ctx.get_theme().default_stylesheet.equal(warmSeed._installedSet.shell),
'a bare startup reload synchronously restores the snapshot for the resolved slide');
await colorDeadline(seed, 'apply the updated slideshow seed', applyColor(seed, warmSeed), warmSeed);
await colorDeadline(seed, 'save the updated slideshow seed', warmSeed.whenIdle(), warmSeed);
assert(seed.stats.quantizations === 1 && seed.stats.cssBuilds === 1 && warmSeed._seed === 1 &&
    warmSeed._wallpaperMonitors.length === 2,
    'a warm process reuses the snapshot seed and CSS while watching both wallpaper files');
seed.seedCache.clear();
seed.put('wallpaper.xml', `${slideshow(seed.wallpaper)}\n`);
await colorDeadline(seed, 'sample the slideshow without a watcher',
    warmSeed._extractSeed(slides.get_uri(), new Gio.Cancellable()), warmSeed);
assert(seed.stats.quantizations === 1,
    'editing the slideshow preserves the saved seed when it still selects the same image');
await colorDeadline(seed, 'settle the first monitored slideshow extraction', warmSeed.whenIdle(), warmSeed);
seed.put('wallpaper-a', 'updated image in the same slideshow');
await until(() => seed.stats.quantizations > 1);
await colorDeadline(seed, 're-extract after the slideshow file change', warmSeed.whenIdle(), warmSeed);
warmSeed.disable();
await colorDeadline(seed, 'disable slideshow monitoring', warmSeed.whenIdle(), warmSeed);

{
    const slides = colorFixture();
    const {feature, ctx, stats} = slides;
    const xml = slides.put('wallpaper.xml',
        `<background><static><duration>60</duration><file>${slides.wallpaper.get_path()}</file></static>
        <static><duration>60</duration><file>${slides.darkWallpaper.get_path()}</file></static></background>`);
    slides.values.set('picture-uri', xml.get_uri());
    slides.values.set('picture-uri-dark', xml.get_uri());
    const sample = (seed, image) => ({seed, wallpaper: [xml, image].map(file => [file.get_uri(), identitySync(file)])});
    feature._extractSeed = async () => sample(1, slides.wallpaper);
    let finishExtraction;
    try {
        feature._extract();
        await colorDeadline(slides, 'sample the initial slide', feature.whenIdle());
        await publishColor(slides);
        const light = feature._installedSet;
        const prepare = feature._prepareShell(slides.apps.at(-1).inputs, false, new Gio.Cancellable());
        await until(() => slides.requests.length === 2);
        slides.requests[1].resolve();
        await colorDeadline(slides, 'prepare the opposite slideshow variant', prepare);
        await colorDeadline(slides, 'save the prepared slideshow variant', feature.whenIdle());
        const prepared = feature._preparedSets.get('dark');
        assert(prepared.data.wallpaper.at(-1)[0] === slides.wallpaper.get_uri(),
            'the prepared dark palette describes the slide before the change');

        const swaps = stats.themeSwaps;
        slides.values.set('color-scheme', 'prefer-dark');
        feature._extractSeed = () => new Promise(resolve => {
            finishExtraction = () => resolve(sample(2, slides.darkWallpaper));
        });
        feature._extract();
        const carried = slides.stock('dark');
        carried.load_stylesheet(light.extension);
        ctx.set_theme(carried);
        await colorDeadline(slides, 'apply while the new slide is being sampled', applyColor(slides, feature));
        assert(ctx.get_theme() === carried && stats.themeSwaps === swaps,
            'a slideshow toggle keeps the carried theme while the new slide is being sampled');

        finishExtraction();
        await colorDeadline(slides, 'finish sampling the new slide', feature.whenIdle());
        await publishColor(slides);
        await colorDeadline(slides, 'save the active slide palette', feature.whenIdle());
        const installed = feature._installedSet;
        assert(installed.data.wallpaper.at(-1)[0] === slides.darkWallpaper.get_uri() &&
            installed.data.variant === 'dark' && ctx.get_theme().default_stylesheet.equal(installed.shell) &&
            stats.themeSwaps === swaps + 1, 'the toggle publishes only the active slide’s dark palette');

        slides.values.set('dynamic-color-source', 'custom');
        await publishColor(slides);
        await colorDeadline(slides, 'save the custom slideshow palette', feature.whenIdle());
        const manifest = slides.cache.get_child('dynamic-color-dark.json');
        const savedHue = fileText(manifest);
        const hueSwaps = stats.themeSwaps;
        feature._extract();
        slides.values.set('dynamic-color-custom-hue', 140);
        await publishColor(slides);
        const custom = feature._installedSet;
        const hueSeed = Hct.from(140, 48, 50).toInt();
        assert(feature._cancellable && !custom.data.wallpaper && custom.data.seed === hueSeed &&
            slides.apps.at(-1).inputs.seed === hueSeed &&
            ctx.get_theme().default_stylesheet.equal(custom.shell) && stats.themeSwaps === hueSwaps + 1,
        'the custom hue reaches the shell and apps while slideshow extraction is pending');
        assert(fileText(manifest) === savedHue, 'the custom snapshot waits for the active slide');

        finishExtraction();
        await colorDeadline(slides, 'finish sampling the custom palette wallpaper', feature.whenIdle());
        await publishColor(slides);
        await colorDeadline(slides, 'save the custom snapshot with the active slide', feature.whenIdle());
        const savedCustom = JSON.parse(fileText(manifest));
        assert(savedCustom.seed === hueSeed && savedCustom.wallpaper.at(-1)[0] === slides.darkWallpaper.get_uri(),
            'the custom snapshot records the active slide when it becomes available');
    } finally {
        finishExtraction?.();
        slides.requests.at(-1)?.resolve();
        feature.disable();
        await colorDeadline(slides, 'disable the slideshow palette', feature.whenIdle());
        colorDirectories.pop();
        removeTree(slides.directory);
    }
}

{
    const custom = colorFixture();
    custom.ctx.disconnectObject(custom.feature);
    const feature = custom.newFeature();
    let finishExtraction;
    feature._extractSeed = () => new Promise(resolve => { finishExtraction = resolve; });
    const exports = [];
    feature._exportGreeterPalette = async (_dark, _light, inputs) => exports.push(inputs.seed);
    let applies = 0;
    feature._scheduleApply = () => applies++;
    feature.enable();
    await colorDeadline(custom, 'dispatch the startup variant notification during extraction',
        new Promise(resolve => GLib.idle_add(GLib.PRIORITY_LOW, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        })), feature);
    const startupApplies = applies;
    custom.settings.set_string('dynamic-color-source', 'custom');
    custom.settings.set_int('dynamic-color-custom-hue', 140);
    assert(applies === startupApplies + 2 && feature._seed === null,
        'source and hue changes each queue an apply during extraction');
    custom.wmPreferences.set_string('button-layout', 'close,minimize,maximize,appmenu:');
    assert(applies === startupApplies + 3, 'changing the button layout queues an apply');
    await publishColor(custom, feature);
    const wanted = Hct.from(140, 48, 50).toInt();
    const {inputs} = custom.apps.at(-1);
    assert(inputs.leftButtons === true, 'app theming reads the new left layout');
    assert(inputs.seed === wanted && inputs.wallpaperKey.endsWith('|custom:140') &&
        feature._installedSet.data.seed === wanted && exports.at(-1) === wanted,
    'the custom hue reaches the shell, apps and greeter export before wallpaper extraction completes');

    const wallpaperIdentity = identitySync(custom.wallpaper);
    finishExtraction({seed: 1, wallpaper: [[custom.wallpaper.get_uri(), wallpaperIdentity]]});
    await colorDeadline(custom, 'finish wallpaper extraction with a custom hue', feature.whenIdle(), feature);
    await publishColor(custom, feature);
    await colorDeadline(custom, 'save the custom hue with wallpaper metadata', feature.whenIdle(), feature);
    delete feature._extractSeed;
    const prepare = feature._prepareShell(custom.apps.at(-1).inputs, false, new Gio.Cancellable());
    await until(() => custom.requests.length === 3);
    custom.requests[2].resolve();
    await colorDeadline(custom, 'prepare the opposite variant with a custom hue', prepare, feature);
    await colorDeadline(custom, 'save the prepared custom hue', feature.whenIdle(), feature);
    const dark = feature._preparedSets.get('dark');
    assert(dark.data.seed === wanted && fileText(dark.shell).includes(`|custom:140",${wanted},`) &&
        dark.data.wallpaper[0][0] === custom.darkWallpaper.get_uri(),
    'the opposite variant keeps the custom seed and caches it under its own wallpaper identity');

    custom.seedCache.clear();
    const quantizations = custom.stats.quantizations;
    const sampled = await colorDeadline(custom, 'sample wallpaper with a custom snapshot',
        feature._extractSeed(custom.wallpaper.get_uri(), new Gio.Cancellable()), feature);
    assert(sampled.seed === 1 && custom.stats.quantizations === quantizations + 1,
        'wallpaper extraction ignores the saved custom seed');
    custom.settings.set_string('dynamic-color-source', 'wallpaper');
    await publishColor(custom, feature);
    assert(custom.apps.at(-1).inputs.wallpaperKey === wallpaperIdentity &&
        feature._installedSet.data.seed === 1 && exports.at(-1) === 1 && custom.stats.quantizations === quantizations + 1,
    'returning to wallpaper uses the seed already extracted in custom mode');
    feature.disable();
    await colorDeadline(custom, 'disable the custom hue fixture', feature.whenIdle(), feature);
}

const runtime = colorFixture();
const unmanaged = runtime.runtime.get_child('unmanaged.css');
const orphan = runtime.runtime.get_child(`dynamic-color-shell-light-${'a'.repeat(64)}.css`);
GLib.file_set_contents(unmanaged.get_path(), 'not a generated stylesheet');
const originalCopy = Gio.File.prototype.copy_async;
let releaseCopy;
let holdCopy = true;
Gio.File.prototype.copy_async = function (...args) {
    if (holdCopy && this.get_parent().equal(runtime.runtime)) {
        holdCopy = false;
        releaseCopy = () => originalCopy.apply(this, args);
    } else {
        originalCopy.apply(this, args);
    }
};
const filesOf = set => [set.shell, set.extension, ...set.dots];
try {
    await publishColor(runtime);
    await until(() => releaseCopy);
    const superseded = runtime.feature._installedSet;
    runtime.values.set('dynamic-color-contrast', 'dot-change');
    const preparation = runtime.feature._prepareShell({
        ...runtime.feature._shellInputs(), generation: runtime.feature._applyGeneration,
        shellStyle: 'standard', contrast: 'dot-change',
    }, false, new Gio.Cancellable());
    await until(() => runtime.requests.length === 2);
    runtime.requests[1].resolve();
    await colorDeadline(runtime, 'prepare while the snapshot copy is held', preparation);
    const prepared = runtime.feature._preparedSets.get('dark');
    await colorDeadline(runtime, 'prune obsolete runtime files during the copy', runtime.colorIdle());
    GLib.file_set_contents(orphan.get_path(), 'superseded generation');
    await publishColor(runtime);
    await colorDeadline(runtime, 'prune the replaced runtime palette', runtime.colorIdle());
    const installed = runtime.feature._installedSet;
    assert(!installed.shell.equal(superseded.shell) && !orphan.query_exists(null) &&
        [installed, prepared, superseded].flatMap(filesOf).every(file => file.query_exists(null)),
        'runtime pruning keeps the installed and prepared sets and files being copied to a snapshot');
    releaseCopy();
    await colorDeadline(runtime, 'finish the snapshot after releasing the copy', runtime.feature.whenIdle());
    const expected = new Set([unmanaged, ...filesOf(installed), ...filesOf(prepared)].map(file => file.get_basename()));
    assert(filesIn(runtime.runtime).join() === [...expected].sort().join() &&
        !runtime.dot.query_exists(null) && runtime.otherDot.query_exists(null),
        'runtime pruning removes superseded CSS and dots when the snapshot releases them');
} finally {
    Gio.File.prototype.copy_async = originalCopy;
}

const atomic = colorFixture();
await publishColor(atomic);
const atomicManifest = atomic.cache.get_child('dynamic-color-light.json');
assert(!atomicManifest.query_exists(null) && atomic.feature._installedSet.shell.query_exists(null),
    'the live shell installs before its low-priority manifest write');
await colorDeadline(atomic, 'commit the original snapshot', atomic.feature.whenIdle());
const previousManifest = fileText(atomicManifest);
const previousFiles = filesIn(atomic.cache);
for (const name of [`dynamic-color-shell-light-${'a'.repeat(64)}.css`, 'calendar-dot-FFFFFF.svg', '.snapshot-abandoned'])
    GLib.file_set_contents(atomic.cache.get_child(name).get_path(), 'orphan');

const originalMove = Gio.File.prototype.move;
let renameAttempts = 0;
let stagedSnapshot;
let failRename = true;
Gio.File.prototype.move = function (destination, ...args) {
    if (destination.equal(atomicManifest)) {
        renameAttempts++;
        const data = JSON.parse(fileText(this));
        stagedSnapshot = ['shell', 'extension'].map(name => `dynamic-color-${name}-${data.variant}-${data.id}.css`)
            .concat(data.dots, atomicManifest.get_basename()).sort();
        if (failRename)
            throw new Error('injected snapshot rename failure');
        assert(this.get_parent().equal(destination.get_parent()) &&
            fileText(destination) === previousManifest &&
            stagedSnapshot.every(name => atomic.cache.get_child(name).query_exists(null)),
        'the same-directory rename publishes only after all referenced files are ready');
    }
    return originalMove.call(this, destination, ...args);
};
try {
    atomic.values.set('dynamic-color-contrast', 'high');
    await publishColor(atomic);
    await colorDeadline(atomic, 'finish the failed snapshot commit', atomic.feature.whenIdle());
    assert(renameAttempts === 1 && fileText(atomicManifest) === previousManifest &&
        filesIn(atomic.cache).join() === previousFiles.join() && atomic.feature._installedSet.shell.query_exists(null),
    'a failed commit leaves the old snapshot and the live theme intact and prunes orphan files');

    failRename = false;
    await colorDeadline(atomic, 'retry the snapshot commit', applyColor(atomic));
    await colorDeadline(atomic, 'save and prune the replacement snapshot', atomic.feature.whenIdle());
    assert(renameAttempts === 2 && fileText(atomicManifest) !== previousManifest &&
        filesIn(atomic.cache).join() === stagedSnapshot.join() &&
        atomic.feature._installedSet.shell.query_exists(null) && atomic.dot.query_exists(null),
    'a retry replaces the manifest and bounds the cache to its referenced files without deleting live files');
} finally {
    Gio.File.prototype.move = originalMove;
}

atomic.ctx.disconnectObject(atomic.feature);
atomic.ctx.set_theme(atomic.stock('light'));
const cached = atomic.newFeature();
delete cached._scheduleApply;
cached.enable();
await colorDeadline(atomic, 'enable from the committed snapshot', cached.whenIdle(), cached);
const cachedSet = cached._installedSet;
assert(cachedSet?.shell.get_parent().equal(atomic.cache), 'the committed snapshot can be installed from the cache');
const installedManifest = fileText(atomicManifest);
atomicManifest.delete(null);
const prepared = cached._prepareShell({
    ...cached._shellInputs(), generation: cached._applyGeneration,
    shellStyle: 'standard', contrast: 'high',
}, false, new Gio.Cancellable());
await until(() => atomic.requests.length === 3);
atomic.requests.at(-1).resolve();
await colorDeadline(atomic, 'prepare dark after removing the light manifest', prepared, cached);
await colorDeadline(atomic, 'save dark while keeping the installed light files', cached.whenIdle(), cached);
assert(atomic.cache.get_child('dynamic-color-dark.json').query_exists(null) &&
    atomic.ctx.get_theme() === cached._installedTheme &&
    [cachedSet.shell, cachedSet.extension, ...cachedSet.dots].every(file => file.query_exists(null)),
'pruning a new snapshot keeps the cached files installed by this shell even if their manifest disappears');
GLib.file_set_contents(atomicManifest.get_path(), installedManifest);
cached.disable();
await colorDeadline(atomic, 'disable the cached light palette', cached.whenIdle(), cached);

for (const failure of ['hash mismatch', 'undeletable CSS', 'missing default', 'missing extension', 'Beta 9 manifest']) {
    const recovery = colorFixture();
    recovery.main.ownSheet = recovery.put('extension.css', 'own stylesheet');
    const originalDelete = Gio.File.prototype.delete;
    const feature = recovery.newFeature();
    const denyDeletion = failure === 'undeletable CSS';
    try {
        await publishColor(recovery);
        await colorDeadline(recovery, `${failure}: save the original snapshot`, recovery.feature.whenIdle());
        const set = recovery.feature._installedSet;
        const manifest = recovery.cache.get_child('dynamic-color-light.json');
        const shell = fileText(set.shell);
        const extension = fileText(set.extension);
        const data = set.data;
        recovery.feature.disable();
        await colorDeadline(recovery, `${failure}: disable the original palette`, recovery.feature.whenIdle());
        const incoming = denyDeletion ? recovery.ctx.get_theme() : recovery.stock('light');
        const swaps = recovery.stats.themeSwaps;
        const cachedShell = recovery.cache.get_child(set.shell.get_basename());
        const cachedExtension = recovery.cache.get_child(set.extension.get_basename());
        let invalid;
        let deleteAttempts = 0;
        if (denyDeletion) {
            const malformed = '.truncated { color:';
            const id = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, JSON.stringify([shell, malformed]), -1);
            invalid = recovery.cache.get_child(`dynamic-color-extension-light-${id}.css`);
            GLib.file_set_contents(recovery.cache.get_child(`dynamic-color-shell-light-${id}.css`).get_path(), shell);
            GLib.file_set_contents(invalid.get_path(), malformed);
            GLib.file_set_contents(manifest.get_path(), JSON.stringify({...data, id}));
            Gio.File.prototype.delete = function (...args) {
                if (this.equal(invalid)) {
                    deleteAttempts++;
                    throw new GLib.Error(Gio.io_error_quark(), Gio.IOErrorEnum.PERMISSION_DENIED, 'injected deletion failure');
                }
                return originalDelete.call(this, ...args);
            };
        } else if (failure === 'Beta 9 manifest') {
            // Beta 9 wrote version 3 with the pair hash in id and its own generator identity.
            GLib.file_set_contents(manifest.get_path(), JSON.stringify({...data, version: 3,
                config: {...data.config, generator: 'a'.repeat(64)}}));
        } else {
            invalid = failure === 'missing extension' ? cachedShell : cachedExtension;
            GLib.file_set_contents(invalid.get_path(), '');
            if (failure === 'missing default')
                cachedShell.delete(null);
            if (failure === 'missing extension')
                cachedExtension.delete(null);
        }
        delete feature._scheduleApply;
        feature.enable();
        const fallbackSwaps = swaps + Number(!denyDeletion);
        if (!denyDeletion) {
            recovery.ctx.set_theme(incoming);
            assert(recovery.ctx.get_theme() !== incoming && recovery.stats.themeSwaps === fallbackSwaps &&
                recovery.ctx.get_theme().custom.at(-1)?.equal(recovery.main.ownSheet),
            `${failure}: a bare reload synchronously restores raw CSS`);
        }
        const live = recovery.ctx.get_theme();
        await until(() => recovery.requests.length >= 2, `${failure}: the runtime rebuild did not request a stylesheet`);
        assert(recovery.ctx.get_theme() === live && recovery.stats.themeSwaps === fallbackSwaps &&
            (!invalid || invalid.query_exists(null)) && deleteAttempts === Number(denyDeletion),
        `${failure}: a rejected snapshot stays off-stage and queues a runtime rebuild`);
        // A late color-scheme notification can invalidate the apply during its read.
        // Release both the intercepted read and any read by the replacement apply.
        if (failure === 'missing default')
            recovery.system.notify('color-scheme');
        recovery.resumeReads();
        await colorDeadline(recovery, `${failure}: rebuild the rejected snapshot`, feature.whenIdle(), feature);
        const runtime = feature._installedSet;
        assert(runtime.shell.get_parent().equal(recovery.runtime) && recovery.stats.themeSwaps === fallbackSwaps + 1 &&
            recovery.ctx.get_theme().default_stylesheet.equal(runtime.shell),
        `${failure}: the rebuilt runtime palette publishes once`);
        const repaired = JSON.parse(fileText(manifest));
        assert(fileText(cachedShell) === shell && fileText(cachedExtension) === extension &&
            repaired.id === data.id && repaired.config.generator === data.config.generator,
        `${failure}: the runtime rebuild repairs the persistent snapshot pair and manifest`);
    } finally {
        Gio.File.prototype.delete = originalDelete;
        try {
            if (feature._enabled) {
                feature.disable();
                recovery.resumeReads();
                await colorDeadline(recovery, `${failure}: disable the rebuilt palette`, feature.whenIdle(), feature);
            }
        } finally {
            colorDirectories.pop();
            removeTree(recovery.directory);
        }
    }
}

for (const previousAvailable of [true, false]) {
    const recovery = colorFixture();
    const {feature, ctx, stats} = recovery;
    recovery.main.ownSheet = recovery.put('extension.css', 'own stylesheet');
    try {
        await publishColor(recovery);
        const previous = feature._installedSet;
        const prepare = feature._prepareShell(recovery.apps.at(-1).inputs, false, new Gio.Cancellable());
        await until(() => recovery.requests.length === 2);
        recovery.requests[1].resolve();
        await colorDeadline(recovery, `previous palette available=${previousAvailable}: prepare the dark variant`, prepare);
        await colorDeadline(recovery, `previous palette available=${previousAvailable}: save the dark snapshot`, feature.whenIdle());
        const requested = feature._preparedSets.get('dark');
        feature._preparedSets.delete('dark');
        GLib.file_set_contents(recovery.cache.get_child(requested.extension.get_basename()).get_path(), '');
        let lightOverview = true;
        feature._setLightOverview = light => { lightOverview = light; };
        const incoming = recovery.stock('dark');
        if (!previousAvailable) {
            previous.shell.delete(null);
            incoming.load_stylesheet(recovery.main.ownSheet);
        }
        recovery.values.set('color-scheme', 'prefer-dark');
        const swaps = stats.themeSwaps;
        ctx.set_theme(incoming);
        if (previousAvailable) {
            assert(stats.themeSwaps === swaps + 1 && feature._installedSet === previous &&
                ctx.get_theme().default_stylesheet.equal(previous.shell) && ctx.get_theme().custom.at(-1).equal(previous.extension),
            'a bare reload tries the previous usable palette after rejecting the requested snapshot');
        } else {
            assert(ctx.get_theme() === incoming && stats.themeSwaps === swaps && feature._installedSet === null &&
                !recovery.isLightShell() && !lightOverview,
            'a rejected snapshot clears the palette and overview classes when raw CSS is already live');
        }
    } finally {
        try {
            feature.disable();
            recovery.resumeReads();
            await colorDeadline(recovery, `previous palette available=${previousAvailable}: disable after the reload`,
                feature.whenIdle());
        } finally {
            colorDirectories.pop();
            removeTree(recovery.directory);
        }
    }
}

atomic.main.sessionMode.currentMode = 'gdm';
atomic.main.greeterTheme = {seed: 3, light: true, style: 'standard', contrast: 'standard'};
const stockGreeter = atomic.stock('light');
atomic.ctx.set_theme(stockGreeter);
const coveredGreeter = atomic.newFeature();
coveredGreeter.enable();
assert(coveredGreeter.greeterThemePending && atomic.ctx.get_theme() === stockGreeter,
    'GDM ignores the persistent snapshot and retains the cover until the exported theme applies');
coveredGreeter.disable();
await colorDeadline(atomic, 'disable GDM while the cover is in place', coveredGreeter.whenIdle(), coveredGreeter);

const greeter = colorFixture();
greeter.main.sessionMode.currentMode = 'gdm';
greeter.main.autoRead = true;
const ownGreeterSheet = greeter.main.ownSheet = greeter.put('stylesheet.css', 'stage { color: white; }');
greeter.ctx.get_theme().load_stylesheet(ownGreeterSheet);
const device = greeter.main.greeterTheme = {seed: 3, light: false, style: 'standard', contrast: 'standard'};
const violet = {...device, seed: 4, light: true};
const green = {...device, seed: 5};
const dialog = {};
const loginCode = read('addons/login-screen/loginScreen.js');
const scenePrefetch = loginCode.slice(loginCode.indexOf('    get greeterThemePrefetch()'),
    loginCode.indexOf('    get greeterThemeMotion()'));
const loginState = {_enabled: true, page: 'users', greeterShellTheme: null, greeterThemeMotion: false,
    _themePrefetch: [violet, green, {...device, seed: 6}]};
const prefetch = new Function(`return {${scenePrefetch}};`)();
Object.defineProperty(loginState, 'greeterThemePrefetch', Object.getOwnPropertyDescriptor(prefetch, 'greeterThemePrefetch'));
greeter.main.screenShield = {_dialog: dialog};
greeter.extension._features = new Map([['login-screen', {_dialogs: new Map([[dialog, loginState]])}]]);
const menu = {isOpen: false, actor: greeter.signals({mapped: false})};
greeter.main.panel = {statusArea: {quickSettings: {menu}}};
const topChrome = [{mapped: true}];
greeter.main.layoutManager.uiGroup.get_children = () => topChrome;
greeter.ctx.disconnectObject(greeter.feature);
const greeterFeature = greeter.newFeature();
greeterFeature.enable();
await colorDeadline(greeter, 'prepare the device and prefetched greeter palettes', greeterFeature.whenIdle(), greeterFeature);
const greeterTheme = greeter.ctx.get_theme();
assert(greeterFeature._installedSet.data.seed === device.seed && greeterFeature._preparedSets.size === 3 &&
    greeter.stats.cssBuilds === 3, 'GDM prepares the device, preselected and next likely palette once');
assert(greeterTheme.custom.length === 1 && greeterTheme.custom[0].equal(greeterFeature._installedSet.extension) &&
    fileText(greeterTheme.custom[0]).includes('stage{ color: white; }'),
'The generated greeter stylesheet replaces the original custom sheet and retains its rules');
greeter.ctx.set_theme(greeter.stock('light'));
await colorDeadline(greeter, 'restore the greeter palette after a stock reload', greeterFeature.whenIdle(), greeterFeature);
assert(greeter.ctx.get_theme().default_stylesheet.equal(greeterTheme.default_stylesheet) &&
    !greeter.isLightShell() && greeter.stats.themeSwaps === 2,
    'GDM keeps the exported palette on subsequent stock theme changes');
assert(!greeter.cache.query_exists(null) && greeterTheme.default_stylesheet.get_parent().equal(greeter.runtime),
    'GDM only writes its runtime theme');

const updateGreeter = async (theme, motion) => {
    Object.assign(loginState, {greeterShellTheme: theme, greeterThemeMotion: motion});
    greeterFeature.queueGreeterTheme();
    await colorDeadline(greeter, 'update greeter selection and motion', greeterFeature.whenIdle(), greeterFeature);
};
const initialSwaps = greeter.stats.themeSwaps;
const installedDeviceTheme = greeter.ctx.get_theme();
const pageThemes = loginState._themePrefetch;
const violetSet = [...greeterFeature._preparedSets.values()].find(set => set.data.seed === violet.seed);
const greenSet = [...greeterFeature._preparedSets.values()].find(set => set.data.seed === green.seed);
loginState._sceneChange = {scene: {shellTheme: violet}};
loginState._themePrefetch = [];
await updateGreeter(null, true);
assert([...greeterFeature._preparedSets.values()].includes(violetSet) &&
    violetSet.shell.query_exists(null) && greeter.stats.themeSwaps === initialSwaps,
'The incoming stylesheet survives cache pruning when the users page stops prefetching during the glide');
assert(greeterFeature._preparedSets.size === 3 && [...greeterFeature._preparedSets.values()].includes(greenSet),
    'Leaving the user grid keeps other prepared scenes until another scene needs their cache slot');
loginState._sceneChange = null;
loginState._themePrefetch = pageThemes;
await updateGreeter(violet, true);
await updateGreeter(null, true);
await updateGreeter(null, false);
assert(greeter.stats.themeSwaps === initialSwaps, 'A pick followed by Back during motion installs nothing');
menu.isOpen = menu.actor.mapped = true;
await updateGreeter(violet, true);
await updateGreeter(green, false);
menu.isOpen = false;
await updateGreeter(green, false);
assert(greeter.stats.themeSwaps === initialSwaps, 'An open or closing menu keeps the installed palette');
menu.actor.mapped = false;
menu.actor.emit('notify::mapped');
await colorDeadline(greeter, 'apply the greeter palette when the menu unmaps', greeterFeature.whenIdle(), greeterFeature);
assert(greeterFeature._installedSet.data.seed === green.seed && greeter.stats.themeSwaps === initialSwaps + 1 &&
    greeter.stats.cssBuilds === 3, 'Menu unmap installs only the latest prepared palette');
await updateGreeter({...green, light: true}, false);
assert(greeter.stats.themeSwaps === initialSwaps + 1 && greeter.stats.cssBuilds === 3,
    'GDM treats the same installed seed as a no-op');
await updateGreeter(null, false);
assert(greeter.stats.themeSwaps === initialSwaps + 2 && greeterFeature._installedSet.data.seed === device.seed &&
    greeter.ctx.get_theme() === installedDeviceTheme, 'The shared scene restores the already parsed device theme');

greeter.main.autoRead = false;
loginState.greeterShellTheme = {...device, seed: 7};
greeterFeature.queueGreeterTheme();
await until(() => greeter.requests.length === 1);
const beforeMotionBuilds = greeter.stats.cssBuilds;
loginState.greeterThemeMotion = true;
greeterFeature.queueGreeterTheme();
greeter.main.autoRead = true;
greeter.requests[0].resolve();
await colorDeadline(greeter, 'defer the greeter palette when motion starts during a read',
    greeterFeature.whenIdle(), greeterFeature);
assert(greeter.stats.cssBuilds === beforeMotionBuilds && greeter.stats.themeSwaps === initialSwaps + 2,
    'A pick starting during stylesheet I/O defers synchronous CSS generation and keeps the installed theme');

greeter.main.autoRead = false;
await updateGreeter(loginState.greeterShellTheme, true);
assert(greeter.requests.length === 1, 'Cold stylesheet preparation waits for scene motion to settle');
loginState.greeterThemeMotion = false;
greeterFeature.queueGreeterTheme();
await until(() => greeter.requests.length === 2);
loginState.greeterShellTheme = null;
greeterFeature.queueGreeterTheme();
greeter.main.autoRead = true;
greeter.requests[1].resolve();
await colorDeadline(greeter, 'discard a greeter palette read after Back', greeterFeature.whenIdle(), greeterFeature);
assert(greeter.stats.themeSwaps === initialSwaps + 2 && greeterFeature._preparedSets.size === 3 &&
    greeter.stats.cssBuilds === beforeMotionBuilds,
    'A stylesheet read that finishes after Back skips CSS generation and keeps the device palette');

greeter.main.autoRead = false;
loginState._themePrefetch = [violet, {...device, seed: 8}];
greeterFeature.queueGreeterTheme();
await until(() => greeter.requests.length === 3);
loginState._pageSlide = {};
greeterFeature.queueGreeterTheme();
loginState._pageSlide = null;
loginState._themePrefetch = [violet, {...device, seed: 9}];
greeterFeature.queueGreeterTheme();
greeter.main.autoRead = true;
greeter.requests[2].resolve();
await colorDeadline(greeter, 'prepare the latest greeter page after its slide', greeterFeature.whenIdle(), greeterFeature);
assert(greeter.stats.cssBuilds === beforeMotionBuilds + 1 &&
    [...greeterFeature._preparedSets.values()].some(set => set.data.seed === 9),
    'After a completed slide only the new page prefetch renders CSS');

const accentPopup = greeter.signals({mapped: true,
    has_style_class_name: name => name === 'keyboard-subkeys-boxpointer'},
name => ['notify::mapped', 'destroy'].includes(name));
topChrome.push(accentPopup);
await updateGreeter(violet, false);
assert(greeterFeature._installedSet.data.seed === device.seed, 'A mapped keyboard accent popup defers tinting');
accentPopup.mapped = false;
accentPopup.emit('notify::mapped');
await colorDeadline(greeter, 'apply the palette after the accent popup unmaps', greeterFeature.whenIdle(), greeterFeature);
assert(greeterFeature._installedSet.data.seed === violet.seed, 'Unmapping the accent popup retries the tint');
accentPopup.mapped = true;
accentPopup.emit('notify::mapped');
await updateGreeter(null, false);
assert(greeterFeature._installedSet.data.seed === violet.seed, 'A remapped accent popup still defers tinting');
topChrome.pop();
accentPopup.emit('destroy');
await colorDeadline(greeter, 'retry the palette after the accent popup is destroyed', greeterFeature.whenIdle(), greeterFeature);
assert(greeterFeature._installedSet.data.seed === device.seed, 'Destroying the accent popup retries the tint');

const highContrastStock = greeter.stock('high-contrast');
highContrastStock.load_stylesheet(greeterFeature._installedSet.extension);
menu.isOpen = menu.actor.mapped = true;
loginState.greeterThemeMotion = true;
greeter.system.high_contrast = true;
greeter.ctx.set_theme(highContrastStock);
const installedHighContrast = greeter.ctx.get_theme();
assert(installedHighContrast.default_stylesheet.equal(highContrastStock.default_stylesheet) &&
    installedHighContrast.custom.length === 1 && installedHighContrast.custom[0].equal(ownGreeterSheet) &&
    !greeterFeature._installedSet,
    'Entering high contrast immediately removes the copied generated stylesheet during an open menu and login motion');
greeter.system.high_contrast = false;
greeter.ctx.set_theme(greeter.stock('dark'));
await colorDeadline(greeter, 'leave high contrast with an open greeter menu', greeterFeature.whenIdle(), greeterFeature);
assert(!greeterFeature._installedSet, 'Restoring the wallpaper tint still waits for the menu and motion');
menu.isOpen = menu.actor.mapped = false;
await updateGreeter(null, false);
assert(greeterFeature._installedSet.data.seed === device.seed, 'Leaving high contrast restores the shared palette');

const renderGreeter = greeterFeature._renderShellCss;
const cancelDuringRender = async (seed, cancel) => {
    let started = false;
    let resumed = false;
    greeterFeature._renderShellCss = function* (...args) {
        started = true;
        const render = renderGreeter.apply(this, args);
        assert(!render.next().done, 'A cold greeter render yields before generating its complete set');
        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            cancel();
            return GLib.SOURCE_REMOVE;
        });
        yield;
        resumed = true;
        return yield* render;
    };
    const beforeBuilds = greeter.stats.cssBuilds;
    loginState._themePrefetch = [{...device, seed}];
    greeterFeature.queueGreeterTheme();
    await colorDeadline(greeter, `cancel greeter rendering for seed ${seed}`, greeterFeature.whenIdle(), greeterFeature);
    delete greeterFeature._renderShellCss;
    assert(started && !resumed && greeter.stats.cssBuilds === beforeBuilds && !greeterFeature._shellSlice &&
        ![...greeterFeature._preparedSets.values()].some(set => set.data.seed === seed),
    'Canceling an in-progress greeter render removes its idle and never caches an incomplete theme');
};
await cancelDuringRender(10, () => {
    loginState._themePrefetch = [];
    greeterFeature.queueGreeterTheme(true);
});
await cancelDuringRender(11, () => greeterFeature.disable());
assert(!greeterFeature._installedSet && !greeterFeature._preparedSets.size &&
    greeter.ctx.get_theme().default_stylesheet.equal(greeter.stockFiles.get(greeter.main.getStyleVariant())) &&
    greeter.ctx.get_theme().custom.some(file => file.equal(ownGreeterSheet)),
    'Disabling GDM colors restores the stock theme and clears prepared sets');

greeter.system.high_contrast = true;
const greeterStock = greeter.stock('high-contrast');
greeter.ctx.set_theme(greeterStock);
const accessibleGreeter = greeter.newFeature();
accessibleGreeter.enable();
assert(greeter.ctx.get_theme() === greeterStock && !accessibleGreeter.greeterThemePending,
    'GDM high-contrast startup uses the stock sheet and releases the greeter cover gate');
print('dynamic color: PASS (idle rendering and parsing, cancellation, variant reloads, high contrast, warm seeds, runtime pruning, atomic publication, GDM)');

for (const wmClass of ['brave-origin', 'brave-browser', 'brave-abcdef-Default', 'google-chrome',
    'chromium-browser', 'microsoft-edge', 'vivaldi-stable', 'Chrome', 'msedge', 'opera', 'thorium', 'cromite'])
    assert(isChromiumWindowClass(wmClass), `${wmClass} is a Chromium-family window`);
for (const wmClass of ['org.gnome.Nautilus', 'firefox', 'code', 'kitty', 'org.chromium', null])
    assert(!isChromiumWindowClass(wmClass), `${wmClass} does not trigger an icon theme reload`);
const moreWaitaAlias = `[Icon Theme]
Name=Andromeda reload
Comment=Andromeda switches to this for a moment so Chromium rereads GTK colors.
Inherits=MoreWaita,hicolor
Hidden=true
Directories=
`;
assert(reloadIconThemeText('MoreWaita') === moreWaitaAlias &&
    reloadIconThemeText('') === moreWaitaAlias.replace('MoreWaita', 'Adwaita'),
'the alias inherits the current icon theme or Adwaita when empty');
assert(parseReloadIconTheme(moreWaitaAlias) === 'MoreWaita' &&
    parseReloadIconTheme(reloadIconThemeText(RELOAD_ICON_THEME)) === null &&
    parseReloadIconTheme('[Icon Theme]\nInherits=\n') === null && parseReloadIconTheme(null) === null,
'recovery reads a usable Inherits entry');

const reload = colorFixture();
const icons = Gio.File.new_for_path(fixture).get_child('icons');
if (icons.query_exists(null))
    removeTree(icons);
const aliasDir = icons.get_child(RELOAD_ICON_THEME);
const aliasFile = aliasDir.get_child('index.theme');
const motionKey = 'reduced-motion';
const journalKey = 'app-reload-motion';
const motionJournal = (before, temporary) => JSON.stringify({
    before: before === null ? null : new GLib.Variant('s', before).print(true), temporary,
});
const motionFlip = [[motionKey, 'reduce'], [motionKey, 'no-preference']];
const iconFlip = [['icon-theme', RELOAD_ICON_THEME], ['icon-theme', 'MoreWaita']];
const chromiumFlip = [...motionFlip, ...iconFlip];
const expectWrites = (actual, expected, message) => assert(JSON.stringify(actual) === JSON.stringify(expected),
    `${message}. Writes: ${JSON.stringify(actual)}`);
const expectSettingWrites = (expected, message) => expectWrites(reload.settingWrites, expected, message);
const expectReloadWrites = (expected, message) =>
    expectWrites(reload.settingWrites.filter(([key]) => key !== journalKey), expected, message);
const setReloadMode = mode => {
    reload.main.sessionMode.currentMode = mode;
    reload.main.sessionMode.emit('updated');
};

let reloader = reload.newFeature();
reloader.enable();
await colorDeadline(reload, 'prepare the Chromium alias at enable', reloader.whenIdle(), reloader);
const beforeLayoutChange = reloader._applyGeneration;
reload.wmPreferences.emit('changed::button-layout');
assert(beforeLayoutChange !== reloader._applyGeneration, 'the WM layout signal queues a fresh app apply');
assert(icons.query_exists(null) && fileText(aliasFile) === moreWaitaAlias,
    'enable prepares the icons directory and alias for future Flatpak launches');
expectSettingWrites([], 'enable with an ordinary theme and an empty motion journal leaves settings alone');
reload.windows.push('org.gnome.Nautilus', 'firefox');
reloader._reloadRunningApps();
const journalWrite = [journalKey, motionJournal('no-preference', 'reduce')];
expectSettingWrites([journalWrite, motionFlip[0]], 'the journal is written before the GTK flip');
reload.runReloadTimer();
expectSettingWrites([journalWrite, ...motionFlip, [journalKey, null]], 'the GTK timeout restores motion and clears the journal');
assert(!reload.reloadTimers.size, 'ordinary GTK reload schedules no extra timer');

// On a slow disk dconf would merge an early restore with the flip, and open apps would never see it.
for (const end of ['stored', 'timeout', 'disable']) {
    const watch = {stopped: 0};
    reload.reloadIo.whenStored = (settings, stored) => {
        assert(settings === reload.settings && reload.settingWrites.length === 2, `${end}: the wait starts after the flip is written`);
        watch.stored = stored;
        return () => watch.stopped++;
    };
    reload.settingWrites.length = 0;
    reloader._reloadRunningApps();
    expectWrites([...reload.reloadTimers.values()].map(({ms}) => ms), [5000], `${end}: the restore waits for dconf`);
    // The reload waits for its restore as well, so that dconf can't merge it with the next flip.
    const hold = {stopped: 0};
    reload.reloadIo.whenStored = (settings, stored) => {
        expectSettingWrites([journalWrite, ...motionFlip, [journalKey, null]], `${end}: the second wait starts after the restore`);
        hold.stored = stored;
        return () => hold.stopped++;
    };
    expectSettingWrites([journalWrite, motionFlip[0]], `${end}: nothing is restored before the flip is stored`);
    if (end === 'stored') {
        watch.stored();
        expectWrites([...reload.reloadTimers.values()].map(({ms}) => ms), [150], 'a stored flip starts the usual 150 ms');
        reload.runReloadTimer();
    } else if (end === 'timeout') {
        reload.runReloadTimer(5000);
    } else {
        reloader.disable();
    }
    expectSettingWrites([journalWrite, ...motionFlip, [journalKey, null]], `${end}: motion is restored and the journal cleared`);
    assert(watch.stopped === 1, `${end}: the flip's watch is gone`);
    reload.reloadIo.whenStored = () => null;
    if (end !== 'disable') {
        reload.settingWrites.length = 0;
        reloader._reloadRunningApps();
        expectSettingWrites([], `${end}: the next reload waits until dconf has stored the restore`);
        expectWrites([...reload.reloadTimers.values()].map(({ms}) => ms), [5000], `${end}: for 5 s at most`);
        if (end === 'stored')
            hold.stored();
        else
            reload.runReloadTimer(5000);
        expectSettingWrites([journalWrite, motionFlip[0]], `${end}: the next reload starts after that`);
        reload.runReloadTimer();
    }
    assert(hold.stopped === 1 && !reload.reloadTimers.size, `${end}: the restore's watch and the timers are gone`);
    if (end === 'disable') {
        await colorDeadline(reload, 'disable while dconf stores the flip', reloader.whenIdle(), reloader);
        reloader.enable();
        await colorDeadline(reload, 'enable after a disable during a slow flip', reloader.whenIdle(), reloader);
    }
}
reload.settingWrites.length = 0;

for (const end of ['timeout', 'disable']) {
    const key = motionKey;
    for (const [before, edits, duringWrite] of [
        [null, []],
        ['reduce', ['reduce']],
        ['reduce', [null]],
        [null, ['no-preference', 'reduce']],
        ['reduce', [null, 'no-preference']],
        [null, ['no-preference', 'reduce'], true],
    ]) {
        if (before)
            reload.motionSettings.set_string(key, before);
        else
            reload.motionSettings.reset(key);
        const applyEdits = () => {
            for (const edit of edits) {
                if (edit === null)
                    reload.motionSettings.reset(key);
                else
                    reload.motionSettings.set_string(key, edit);
            }
        };
        if (duringWrite) {
            const setString = reload.motionSettings.set_string;
            reload.motionSettings.set_string = function (name, value) {
                this.set_string = setString;
                const flipped = setString.call(this, name, value);
                applyEdits();
                return flipped;
            };
        }
        reload.settingWrites.length = 0;
        reloader._reloadRunningApps();
        assert(reload.motionSettings.hasSignalOwner(reloader), `${end}: the GTK flip watches for later changes`);
        if (!duringWrite)
            applyEdits();
        if (end === 'disable')
            reloader.disable();
        else
            reload.runReloadTimer();
        const temporary = before === 'reduce' ? 'no-preference' : 'reduce';
        const expected = edits.length ? edits : [before];
        const followUp = expected.map(value => [key, value]);
        followUp.splice(1, 0, [journalKey, null]);
        expectSettingWrites([[journalKey, motionJournal(before, temporary)], [key, temporary], ...followUp],
            `${end}: the GTK flip honors edits ${JSON.stringify(edits)} to ${before} and clears the journal`);
        assert((reload.motionSettings.get_user_value(key)?.deep_unpack() ?? null) === expected.at(-1),
            `${end}: the expected user value survives the GTK flip`);
        assert(!reload.motionSettings.hasSignalOwner(reloader), `${end}: the GTK flip disconnects its watcher`);
        if (end === 'disable') {
            reloader.enable();
            await colorDeadline(reload, 'reenable after interrupting the reduced-motion hold', reloader.whenIdle(), reloader);
        }
    }
    reload.motionSettings.set_string(key, 'no-preference');
}

{
    const context = GLib.MainContext.new();
    const queue = (priority, callback) => {
        const source = GLib.idle_source_new();
        source.set_priority(priority);
        source.set_callback(() => {
            callback();
            return GLib.SOURCE_REMOVE;
        });
        source.attach(context);
    };
    reload.settingWrites.length = 0;
    reloader._reloadRunningApps();
    const [{priority}] = reload.reloadTimers.values();
    // The timer is already due when the settings backend queues the two changes.
    queue(priority, reload.runReloadTimer);
    const key = motionKey;
    const settings = reload.motionSettings;
    const {emit} = settings;
    settings.emit = name => queue(GLib.PRIORITY_DEFAULT, () => emit.call(settings, name));
    settings.set_string(key, 'no-preference');
    settings.set_string(key, 'reduce');
    settings.emit = emit;
    while (context.iteration(false)) {
        // Dispatch the ready timer and both notifications.
    }
    expectSettingWrites([journalWrite, [key, 'reduce'], [key, 'no-preference'], [key, 'reduce'], [journalKey, null]],
        'queued settings changes preserve the user value when it matches the temporary value and clear the journal');
    reload.motionSettings.set_string(key, 'no-preference');
}

reload.settingWrites.length = 0;
reloader._reloadRunningApps();
reload.motionSettings.set_string(motionKey, 'no-preference');
reload.motionSettings.set_string(motionKey, 'reduce');
const editedFlip = [journalWrite, motionFlip[0], motionFlip[1], [journalKey, null], motionFlip[0]];
expectSettingWrites(editedFlip, 'the first user edit clears the journal during the flip');
reload.newFeature()._repairAppMotion();
assert(reload.motionSettings.get_user_value(motionKey).deep_unpack() === 'reduce',
    'repair after a crash preserves a user choice that returned to the temporary value');
reload.runReloadTimer();
expectSettingWrites(editedFlip, 'startup repair and the old timer leave the user choice and cleared journal alone');
reload.motionSettings.set_string(motionKey, 'no-preference');

reload.settingWrites.length = 0;
reloader._reloadRunningApps();
setReloadMode('unlock-dialog');
setReloadMode('user');
expectSettingWrites([journalWrite, motionFlip[0]], 'lock and unlock leave this instance’s active motion flip and journal alone');
reload.runReloadTimer();
expectSettingWrites([journalWrite, ...motionFlip, [journalKey, null]], 'the active flip still restores on its own timeout');

let blockedMotionWarnings = 0;
GLib.log_set_writer_func((level, fields) => {
    if ((level & GLib.LogLevelFlags.LEVEL_WARNING) &&
        new TextDecoder().decode(fields.MESSAGE).startsWith('andromeda: could not restore reduced motion'))
        blockedMotionWarnings++;
    return GLib.LogWriterOutput.UNHANDLED;
});
for (const [end, before, restoreMethod] of [['timeout', 'no-preference', 'set_value'], ['disable', null, 'reset']]) {
    const motion = reload.motionSettings;
    if (before === null)
        motion.reset(motionKey);
    reload.settingWrites.length = 0;
    reloader._reloadRunningApps();
    const pending = motionJournal(before, 'reduce');
    const restore = motion[restoreMethod];
    const warningsBefore = blockedMotionWarnings;
    motion[restoreMethod] = () => true;
    try {
        if (end === 'timeout')
            reload.runReloadTimer();
        else
            reloader.disable();
    } finally {
        motion[restoreMethod] = restore;
    }
    assert(motion.get_user_value(motionKey)?.deep_unpack() === 'reduce' && reload.settings.get_string(journalKey) === pending,
        `${end}: an unconfirmed restore leaves the temporary value and its journal`);
    assert(blockedMotionWarnings === warningsBefore + 1, `${end}: a blocked restore reports one warning`);
    assert(!motion.hasSignalOwner(reloader) && !reload.reloadTimers.size, `${end}: a blocked restore cleans up the watcher and timer`);
    if (end === 'timeout') {
        reloader._reloadRunningApps();
        expectSettingWrites([[journalKey, pending], motionFlip[0]], 'a later reload preserves the pending journal');
        reloader._repairAppMotion();
    } else {
        await colorDeadline(reload, 'disable with a pending motion journal', reloader.whenIdle(), reloader);
        reloader.enable();
        await colorDeadline(reload, 'enable and repair the pending motion journal', reloader.whenIdle(), reloader);
    }
    assert((motion.get_user_value(motionKey)?.deep_unpack() ?? null) === before && !reload.settings.get_string(journalKey),
        `${end}: a later repair restores the original preference and clears the journal`);
}

for (const [description, journal, current, restored] of [
    ['an explicit preference', motionJournal('reduce', 'no-preference'), 'no-preference', 'reduce'],
    ['a changed preference', motionJournal('no-preference', 'reduce'), 'no-preference', undefined],
    ['an unset key with the temporary default', motionJournal('reduce', 'no-preference'), null, undefined],
    ['invalid JSON', '{', 'reduce', undefined],
    ['invalid Variant text', JSON.stringify({before: '@i 0', temporary: 'reduce'}), 'reduce', undefined],
    ['a value outside the schema range', motionJournal('invalid', 'reduce'), 'reduce', undefined],
]) {
    reloader.disable();
    await colorDeadline(reload, 'disable before motion journal repair', reloader.whenIdle(), reloader);
    if (current === null)
        reload.motionSettings.reset(motionKey);
    else
        reload.motionSettings.set_string(motionKey, current);
    reload.values.set(journalKey, journal);
    reload.settingWrites.length = 0;
    reloader = reload.newFeature();
    reloader.enable();
    await colorDeadline(reload, `repair the motion journal with ${description}`, reloader.whenIdle(), reloader);
    const writes = restored === undefined ? [] : [[motionKey, restored]];
    expectSettingWrites([...writes, [journalKey, null]], `enable clears the stale journal with ${description}`);
    assert(!reload.reloadTimers.size, 'motion journal repair schedules no flip');
}
reload.motionSettings.set_string(motionKey, 'no-preference');

reload.settingWrites.length = 0;
reload.windows.push('brave-abcdef-Default');
reloader._reloadRunningApps({gtk4Changed: true, iconsChanged: true});
expectReloadWrites(motionFlip.slice(0, 1), 'reduced motion flips first');
reload.runReloadTimer();
expectReloadWrites(motionFlip, 'reduced motion is restored before the icon theme flip');
await colorDeadline(reload, 'select the alias after restoring reduced motion', reloader.whenIdle(), reloader);
expectReloadWrites(chromiumFlip.slice(0, 3), 'the alias is active for the second timer');
assert(fileText(aliasFile) === moreWaitaAlias, 'the alias inherits the actual theme before it is selected');
reload.runReloadTimer();
expectReloadWrites(chromiumFlip, 'a combined GTK and icon update shares one round trip with Chromium');
assert(!reload.reloadTimers.size, 'a combined update leaves no additional timer');
assert(!reload.appIconRescans.length, 'the alias round trip adds no rescan to the icon write’s rescan');

reload.settingWrites.length = 0;
const brave = reload.windows.pop();
reloader._reloadRunningApps({gtk4Changed: false, iconsChanged: true});
reloader._reloadRunningApps({gtk4Changed: false, iconsChanged: true});
reloader._reloadRunningApps();
reload.runReloadTimer();
await colorDeadline(reload, 'select the alias for an icon-only update', reloader.whenIdle(), reloader);
expectReloadWrites(chromiumFlip.slice(0, 3), 'an icon-only apply selects the alias without Chromium');
reload.runReloadTimer();
reload.runReloadTimer();
await colorDeadline(reload, 'select the alias for the coalesced GTK update', reloader.whenIdle(), reloader);
reload.runReloadTimer();
expectReloadWrites([...chromiumFlip, ...chromiumFlip], 'a coalesced GTK request preserves the queued icon refresh');
assert(!reload.reloadTimers.size, 'the coalesced applies add one round trip');

reload.settingWrites.length = 0;
setReloadMode('unlock-dialog');
reloader._reloadRunningApps({gtk4Changed: false, iconsChanged: true});
reloader._reloadRunningApps({gtk4Changed: true, iconsChanged: false});
expectReloadWrites([], 'a locked app reload leaves settings alone');
assert(!reload.reloadTimers.size, 'locked app reload requests leave no timer');
setReloadMode('user');
reload.runReloadTimer();
await colorDeadline(reload, 'select the alias for a reload deferred by lock', reloader.whenIdle(), reloader);
reload.runReloadTimer();
expectReloadWrites(chromiumFlip, 'unlock runs the coalesced app reload with the icon refresh even without Chromium');
assert(!reload.reloadTimers.size, 'unlock runs the locked app requests once');

reload.settingWrites.length = 0;
reloader._reloadRunningApps({gtk4Changed: false, iconsChanged: true});
setReloadMode('unlock-dialog');
reload.runReloadTimer();
await colorDeadline(reload, 'finish an icon refresh interrupted by lock', reloader.whenIdle(), reloader);
expectReloadWrites(motionFlip, 'a lock before the icon refresh defers the round trip');
assert(!reload.reloadTimers.size, 'the locked session leaves no active reload timer');
assert(!reload.appIconRescans.length, 'deferring the alias adds no rescan to the icon write’s rescan');
setReloadMode('user');
await colorDeadline(reload, 'resume the deferred icon refresh on unlock', reloader.whenIdle(), reloader);
reload.runReloadTimer();
expectReloadWrites(chromiumFlip, 'unlock completes the icon refresh without Chromium or another motion flip');

reload.settingWrites.length = 0;
const setMotion = reload.motionSettings.set_string;
reload.motionSettings.set_string = () => {
    expectSettingWrites([journalWrite], 'the journal is written before a denied reduced-motion write');
    return false;
};
reloader._reloadRunningApps({gtk4Changed: false, iconsChanged: true});
assert(!reload.motionSettings.hasSignalOwner(reloader), 'a denied reduced-motion write disconnects its watcher');
reload.motionSettings.set_string = setMotion;
await colorDeadline(reload, 'refresh icons after a denied reduced-motion write', reloader.whenIdle(), reloader);
reload.runReloadTimer();
expectSettingWrites([journalWrite, [journalKey, null], ...iconFlip],
    'a denied reduced-motion write clears the journal and still allows the icon refresh');

reload.settingWrites.length = 0;
const setReloadString = reload.settings.set_string;
const reloadWithoutJournal = changes => {
    reload.settings.set_string = function (key, value) {
        return key !== journalKey && setReloadString.call(this, key, value);
    };
    reloader._reloadRunningApps(changes);
    reload.settings.set_string = setReloadString;
};
reloadWithoutJournal();
expectReloadWrites([], 'a denied journal write prevents an unjournaled motion flip');
assert(!reload.reloadTimers.size && !reload.motionSettings.hasSignalOwner(reloader),
    'a denied journal write leaves no timer or motion watcher');

reload.settingWrites.length = 0;
reloadWithoutJournal({gtk4Changed: false, iconsChanged: true});
await colorDeadline(reload, 'refresh icons after a denied journal write', reloader.whenIdle(), reloader);
reload.runReloadTimer();
expectSettingWrites(iconFlip, 'a denied journal write skips motion and still refreshes icons');
reload.windows.push(brave);

reload.settingWrites.length = 0;
reloadWithoutJournal({gtk4Changed: true, iconsChanged: false});
await colorDeadline(reload, 'select the Chromium alias after a denied journal write', reloader.whenIdle(), reloader);
expectSettingWrites([iconFlip[0]], 'a GTK4-only update without a journal still selects the alias for Chromium');
reload.runReloadTimer();
expectSettingWrites(iconFlip, 'the Chromium round trip without a journal leaves reduced motion untouched');

reload.settingWrites.length = 0;
reload.settings.set_string = function (key, value) {
    return key !== 'icon-theme' && setReloadString.call(this, key, value);
};
reloader._reloadRunningApps({gtk4Changed: false, iconsChanged: true});
reload.runReloadTimer();
await colorDeadline(reload, 'complete the reload after a denied alias selection', reloader.whenIdle(), reloader);
reload.settings.set_string = setReloadString;
expectReloadWrites(motionFlip, 'a denied icon theme write still completes the app reload');
assert(!reload.appIconRescans.length && !reload.reloadTimers.size && !reloader._appReload,
    'a denied alias write clears the reload without a duplicate rescan');

const aliasIdentity = identitySync(aliasFile);
reload.settingWrites.length = 0;
reloader._reloadRunningApps();
reloader._reloadRunningApps();
reload.runReloadTimer();
await colorDeadline(reload, 'begin the first of two reloads', reloader.whenIdle(), reloader);
reloader._reloadRunningApps();
expectReloadWrites(chromiumFlip.slice(0, 3), 'requests during either flip wait for the active reload');
reload.runReloadTimer();
expectReloadWrites([...chromiumFlip, motionFlip[0]], 'the queued reload starts after the icon theme restore');
reload.runReloadTimer();
await colorDeadline(reload, 'begin the coalesced second reload', reloader.whenIdle(), reloader);
reload.runReloadTimer();
expectReloadWrites([...chromiumFlip, ...chromiumFlip], 'two requests coalesce into one additional reload');
assert(!reload.reloadTimers.size && identitySync(aliasFile) === aliasIdentity, 'an unchanged alias file is reused');

reload.settingWrites.length = 0;
reloader._reloadRunningApps();
setReloadMode('unlock-dialog');
reload.runReloadTimer();
await colorDeadline(reload, 'defer the Chromium flip when locked between flips', reloader.whenIdle(), reloader);
expectReloadWrites(motionFlip, 'the lock between flips defers the Chromium reload');
assert(!reload.reloadTimers.size, 'no Chromium timer starts while locked');
setReloadMode('user');
await colorDeadline(reload, 'resume the Chromium flip after unlocking', reloader.whenIdle(), reloader);
expectReloadWrites(chromiumFlip.slice(0, 3), 'unlock resumes the Chromium flip without another GTK flip');
setReloadMode('unlock-dialog');
setReloadMode('user');
await colorDeadline(reload, 'preserve the alias across a second lock and unlock', reloader.whenIdle(), reloader);
expectReloadWrites(chromiumFlip.slice(0, 3), 'unlock leaves an alias owned by the active flip alone');
reload.runReloadTimer();
expectReloadWrites(chromiumFlip, 'the resumed Chromium flip restores the theme');

for (const duringIconFlip of [true, false]) {
    const phase = duringIconFlip ? 'icon theme flip' : 'reduced motion flip';
    reload.settingWrites.length = 0;
    reloader._reloadRunningApps();
    if (duringIconFlip) {
        reload.runReloadTimer();
        await colorDeadline(reload, 'select the alias before locking during the icon flip', reloader.whenIdle(), reloader);
    }
    reloader._reloadRunningApps(); // A second palette was written during the reload.
    setReloadMode('unlock-dialog');
    reload.runReloadTimer();
    await colorDeadline(reload, `settle the reload after locking during the ${phase}`, reloader.whenIdle(), reloader);
    const firstReload = duringIconFlip ? chromiumFlip : motionFlip;
    expectReloadWrites(firstReload, `lock during the ${phase} restores the setting and defers the queued reload`);
    assert(!reload.reloadTimers.size, `lock during the ${phase} leaves no active timer`);
    setReloadMode('user');
    await colorDeadline(reload, `resume the queued reload after the ${phase}`, reloader.whenIdle(), reloader);
    expectReloadWrites([...firstReload, motionFlip[0]], `unlock after the ${phase} starts with reduced motion`);
    reload.runReloadTimer();
    await colorDeadline(reload, `select the queued alias after the ${phase}`, reloader.whenIdle(), reloader);
    reload.runReloadTimer();
    await colorDeadline(reload, `finish the queued reload after the ${phase}`, reloader.whenIdle(), reloader);
    expectReloadWrites([...firstReload, ...chromiumFlip], `unlock after the ${phase} runs one full reload`);
    assert(!reload.reloadTimers.size, `unlock after the ${phase} leaves no extra timer`);
}

for (const end of ['timeout', 'disable']) {
    for (const nextTheme of ['Papirus', null]) {
        reload.settingWrites.length = 0;
        if (nextTheme)
            reload.values.set('icon-theme', 'MoreWaita');
        else
            reload.values.delete('icon-theme');
        reloader._reloadRunningApps();
        reload.runReloadTimer();
        await colorDeadline(reload, `${end}: select the alias before a user theme change`, reloader.whenIdle(), reloader);
        expectReloadWrites(chromiumFlip.slice(0, 3), `${end}: the alias is active before restore`);
        if (nextTheme)
            reload.settings.set_string('icon-theme', nextTheme);
        if (end === 'disable')
            reloader.disable();
        else
            reload.runReloadTimer();
        await colorDeadline(reload, `${end}: settle after a user theme change`, reloader.whenIdle(), reloader);
        expectReloadWrites([...chromiumFlip.slice(0, 3), ['icon-theme', nextTheme]],
            `${end}: ${nextTheme ? 'keeps the user’s new theme' : 'resets an originally unset theme'}`);
        assert(reload.values.get('icon-theme') === (nextTheme ?? undefined),
            `${end}: the original default stays unset or the user’s edit persists`);
        if (end === 'disable') {
            reloader = reload.newFeature();
            reloader.enable();
            await colorDeadline(reload, 'reenable after disabling with a changed icon theme', reloader.whenIdle(), reloader);
        }
    }
}

for (const duringIconFlip of [false, true]) {
    reload.settingWrites.length = 0;
    if (duringIconFlip)
        reload.values.set('icon-theme', '');
    reloader._reloadRunningApps();
    if (duringIconFlip) {
        reload.runReloadTimer();
        await colorDeadline(reload, 'select an alias that inherits the default theme', reloader.whenIdle(), reloader);
        assert(parseReloadIconTheme(fileText(aliasFile)) === 'Adwaita', 'an empty theme uses Adwaita for inheritance');
    }
    reloader._reloadRunningApps();
    reloader.disable();
    await colorDeadline(reload, 'disable with an active or queued reload', reloader.whenIdle(), reloader);
    expectReloadWrites(duringIconFlip ? [...chromiumFlip.slice(0, 3), ['icon-theme', '']] : motionFlip,
        'disable restores the saved setting and discards the pending reload');
    assert(!reload.reloadTimers.size && !aliasDir.query_exists(null), 'disable removes the pending timer and unused alias');
    if (!duringIconFlip) {
        reloader = reload.newFeature();
        reloader.enable();
        await colorDeadline(reload, 'reenable after disabling with a queued reload', reloader.whenIdle(), reloader);
    }
}

for (const [theme, restored] of [['MoreWaita', 'MoreWaita'], [RELOAD_ICON_THEME, null], [null, null]]) {
    if (theme !== null)
        await colorDeadline(reload, 'write the saved alias before startup repair', writeReloadIconTheme(theme));
    reload.settingWrites.length = 0;
    reload.values.set('icon-theme', RELOAD_ICON_THEME);
    reloader = reload.newFeature();
    reloader.enable();
    await colorDeadline(reload, 'repair a stale alias at enable', reloader.whenIdle(), reloader);
    expectReloadWrites([['icon-theme', restored]], 'enable repairs a stale alias without flipping');
    assert(fileText(aliasFile) === reloadIconThemeText(restored ?? 'Adwaita'),
        'enable prepares the alias with the repaired theme');
    assert(!reload.reloadTimers.size, 'repair does not schedule a flip');
    reloader.disable();
    await colorDeadline(reload, 'disable after repairing the stale alias', reloader.whenIdle(), reloader);
}

await colorDeadline(reload, 'write the saved alias before locked startup', writeReloadIconTheme('MoreWaita'));
reload.motionSettings.set_string(motionKey, 'reduce');
reload.values.set(journalKey, motionJournal(null, 'reduce'));
reload.settingWrites.length = 0;
reload.values.set('icon-theme', RELOAD_ICON_THEME);
setReloadMode('unlock-dialog');
reloader = reload.newFeature();
reloader.enable();
reloader._reloadRunningApps();
await colorDeadline(reload, 'enable while locked with a stale alias', reloader.whenIdle(), reloader);
expectSettingWrites([], 'the lock screen leaves the stale app reload settings alone');
reloader.disable();
await colorDeadline(reload, 'disable while locked with a stale alias', reloader.whenIdle(), reloader);
assert(!reload.reloadTimers.size && aliasFile.query_exists(null), 'disable retains the active alias for later recovery');
reloader.enable();
setReloadMode('user');
await colorDeadline(reload, 'repair the stale alias on unlock', reloader.whenIdle(), reloader);
expectSettingWrites([[motionKey, null], [journalKey, null], ['icon-theme', 'MoreWaita']],
    'unlock restores an originally unset motion preference, clears the journal and repairs the stale alias');
assert(!reload.reloadTimers.size, 'unlock repair schedules no flip');
reload.motionSettings.set_string(motionKey, 'no-preference');

for (const changeDuringRead of ['lock', 'theme']) {
    setReloadMode('unlock-dialog');
    reload.settings.set_string('icon-theme', RELOAD_ICON_THEME);
    reload.settingWrites.length = 0;
    reload.reloadIo.holdRead = true;
    setReloadMode('user');
    await until(() => reload.reloadIo.reads.length === 1);
    if (changeDuringRead === 'lock')
        setReloadMode('unlock-dialog');
    else
        reload.settings.set_string('icon-theme', 'Papirus');
    reload.reloadIo.holdRead = false;
    reload.reloadIo.reads.shift()();
    await colorDeadline(reload, `settle alias repair after the ${changeDuringRead} change`, reloader.whenIdle(), reloader);
    expectReloadWrites(changeDuringRead === 'lock' ? [] : [['icon-theme', 'Papirus']],
        `repair honors a change of ${changeDuringRead === 'lock' ? 'mode' : 'theme'} during the read`);
}

reload.settingWrites.length = 0;
reloader._reloadRunningApps();
reloader._reloadRunningApps();
setReloadMode('unlock-dialog');
reload.runReloadTimer();
reloader.disable();
await colorDeadline(reload, 'disable with a deferred app reload', reloader.whenIdle(), reloader);
reloader.enable();
setReloadMode('user');
await colorDeadline(reload, 'reenable after discarding the deferred app reload', reloader.whenIdle(), reloader);
expectReloadWrites(motionFlip, 'disable discards the deferred full and Chromium reloads');
assert(!reload.reloadTimers.size, 'reenable schedules no discarded reload');
reloader.disable();
await colorDeadline(reload, 'disable after app reload tests', reloader.whenIdle(), reloader);
print('Chromium app reload: PASS (alias at enable, guarded restore and repair, coalescing, lock and unlock)');

reload.values.set('icon-theme', 'MoreWaita');
reload.settingWrites.length = 0;
reloader = reload.newFeature();
reloader.enable();
await colorDeadline(reload, 'enable for the Chromium color-scheme tests', reloader.whenIdle(), reloader);
const changeReloadScheme = () => {
    reload.values.set('color-scheme', reload.values.get('color-scheme') === 'prefer-dark' ? 'default' : 'prefer-dark');
    reload.settings.emit('changed::color-scheme');
};
const expectSchemeTimers = (expected, message) => {
    const delays = [...reload.reloadTimers.values()].map(timer => timer.ms);
    assert(JSON.stringify(delays) === JSON.stringify(expected), `${message}. Timers: ${delays}`);
};
const restoreSchemeFlip = async (previousWrites, message, pending = []) => {
    await colorDeadline(reload, `${message}: select the alias`, reloader.whenIdle(), reloader);
    expectReloadWrites([...previousWrites, iconFlip[0]], `${message} selects the alias`);
    reload.runReloadTimer();
    await colorDeadline(reload, `${message}: restore the theme`, reloader.whenIdle(), reloader);
    expectReloadWrites([...previousWrites, ...iconFlip], `${message} restores the theme`);
    expectSchemeTimers(pending, `${message} leaves the expected timers`);
};

changeReloadScheme();
await colorDeadline(reload, 'queue the portal delays after a scheme change', reloader.whenIdle(), reloader);
expectReloadWrites([], 'a color-scheme change waits for the portal delay');
expectSchemeTimers([300, 2000], 'a color-scheme change schedules both delays');
reload.runReloadTimer(300);
await restoreSchemeFlip([], 'the 300 ms reload flips Chromium only', [2000]);
reload.runReloadTimer(2000);
await restoreSchemeFlip(iconFlip, 'the 2000 ms settle reload flips Chromium only');

reload.settingWrites.length = 0;
const browser = reload.windows.pop();
changeReloadScheme();
reload.runReloadTimer(300);
reload.runReloadTimer(2000);
await colorDeadline(reload, 'run the scheme timers without a Chromium window', reloader.whenIdle(), reloader);
expectReloadWrites([], 'a color-scheme change with no Chromium window leaves settings alone');
assert(!reload.reloadTimers.size, 'a color-scheme change with no Chromium window leaves no timer');
reload.windows.push(browser);

reload.values.set('dynamic-color-apps', false);
changeReloadScheme();
await colorDeadline(reload, 'change scheme with app theming off', reloader.whenIdle(), reloader);
expectReloadWrites([], 'a color-scheme change with app theming off leaves settings alone');
assert(!reload.reloadTimers.size, 'a color-scheme change with app theming off leaves no timer');
reload.values.set('dynamic-color-apps', true);

changeReloadScheme();
const firstSchemeTimers = [...reload.reloadTimers.keys()];
changeReloadScheme();
assert(firstSchemeTimers.every(id => !reload.reloadTimers.has(id)), 'a second color-scheme change restarts both delays');
expectSchemeTimers([300, 2000], 'two rapid changes leave one timer at each delay');
reload.runReloadTimer(300);
await restoreSchemeFlip([], 'two rapid changes coalesce into one early Chromium flip', [2000]);
reload.runReloadTimer(2000);
await restoreSchemeFlip(iconFlip, 'two rapid changes coalesce into one settle flip');

for (const aliasActive of [false, true]) {
    reload.settingWrites.length = 0;
    reloader._reloadRunningApps();
    changeReloadScheme();
    reload.runReloadTimer();
    if (aliasActive)
        await colorDeadline(reload, 'select the active alias before triggering the scheme timer', reloader.whenIdle(), reloader);
    // Expire the scheme delay during either alias preparation or the active alias.
    reload.runReloadTimer(300);
    await colorDeadline(reload, 'defer the scheme flip until the active reload finishes', reloader.whenIdle(), reloader);
    expectReloadWrites(chromiumFlip.slice(0, 3), 'a color-scheme change waits for the running reload');
    reload.runReloadTimer();
    await restoreSchemeFlip(chromiumFlip, 'the 300 ms delay adds one Chromium-only flip after a running reload', [2000]);
    reload.runReloadTimer(2000);
    await restoreSchemeFlip([...chromiumFlip, ...iconFlip], 'the settle flip follows the earlier reloads');
}

reload.settingWrites.length = 0;
changeReloadScheme();
reload.runReloadTimer(300);
await colorDeadline(reload, 'select the alias for the early scheme flip', reloader.whenIdle(), reloader);
reload.runReloadTimer(2000);
expectReloadWrites(iconFlip.slice(0, 1), 'the settle timer waits for the active 300 ms flip');
expectSchemeTimers([150], 'the first flip is still holding the alias after the settle timer fires');
reload.runReloadTimer();
await restoreSchemeFlip(iconFlip, 'the settle timer adds one Chromium-only flip after the first flip');

for (const switchAgain of [false, true]) {
    reload.settingWrites.length = 0;
    setReloadMode('unlock-dialog');
    changeReloadScheme();
    reload.runReloadTimer(300);
    await colorDeadline(reload, 'defer the early scheme flip while locked', reloader.whenIdle(), reloader);
    expectReloadWrites([], 'a color-scheme change while locked defers the Chromium flip');
    if (switchAgain)
        changeReloadScheme();
    setReloadMode('user');
    if (switchAgain) {
        await colorDeadline(reload, 'honor the latest scheme delay at unlock', reloader.whenIdle(), reloader);
        expectReloadWrites([], 'unlock honors the latest color-scheme delay');
        reload.runReloadTimer(300);
    }
    await restoreSchemeFlip([], 'unlock resumes the deferred Chromium-only flip', [2000]);
    reload.runReloadTimer(2000);
    await restoreSchemeFlip(iconFlip, 'the settle flip follows the resumed flip');
}

reload.settingWrites.length = 0;
setReloadMode('unlock-dialog');
changeReloadScheme();
reload.runReloadTimer(300);
reload.runReloadTimer(2000);
reloader._reloadRunningApps({gtk4Changed: true, iconsChanged: false});
expectReloadWrites([], 'a locked GTK update and Chromium timers leave settings alone');
setReloadMode('user');
reload.runReloadTimer();
await restoreSchemeFlip(motionFlip, 'unlock shares the deferred GTK and Chromium refresh');

for (const appsEnabled of [true, false]) {
    reload.settingWrites.length = 0;
    changeReloadScheme();
    reload.runReloadTimer(300);
    await restoreSchemeFlip([], 'the 300 ms flip runs before lock', [2000]);
    setReloadMode('unlock-dialog');
    reload.runReloadTimer(2000);
    await colorDeadline(reload, 'defer the settle timer while locked', reloader.whenIdle(), reloader);
    expectReloadWrites(iconFlip, 'a settle timer firing while locked defers the flip');
    expectSchemeTimers([], 'the settle timer has expired while locked');
    reload.values.set('dynamic-color-apps', appsEnabled);
    setReloadMode('user');
    if (appsEnabled) {
        await restoreSchemeFlip(iconFlip, 'unlock resumes the deferred settle flip');
    } else {
        await colorDeadline(reload, 'skip the deferred settle flip with app theming off', reloader.whenIdle(), reloader);
        expectReloadWrites(iconFlip, 'unlock skips the deferred settle flip if app theming was turned off');
        expectSchemeTimers([], 'unlock with app theming off leaves no timer');
    }
}
reload.values.set('dynamic-color-apps', true);

for (const afterFirstFlip of [false, true]) {
    reload.settingWrites.length = 0;
    changeReloadScheme();
    if (afterFirstFlip) {
        reload.runReloadTimer(300);
        await restoreSchemeFlip([], 'the 300 ms flip completes before disable', [2000]);
    } else {
        expectSchemeTimers([300, 2000], 'both delays are active before disable');
    }
    reloader.disable();
    await colorDeadline(reload, 'disable with pending scheme work', reloader.whenIdle(), reloader);
    assert(!reload.wmPreferences.hasSignalOwner(reloader), 'disable disconnects the WM layout signal');
    expectReloadWrites(afterFirstFlip ? iconFlip : [], 'disable discards the remaining scheme work');
    expectSchemeTimers([], 'disable removes all scheme timers');
    if (!afterFirstFlip) {
        reloader.enable();
        await colorDeadline(reload, 'reenable after discarding scheme work', reloader.whenIdle(), reloader);
    }
}
print('Chromium color-scheme reload: PASS (300 ms and 2000 ms flips, window and theming gates, coalescing, unlock, disable)');

// Exercise the real async app I/O in an isolated data/config tree. Hold a producer
// and then the Flatpak write to reproduce idle between invalidated generations.
const reachDirectory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-app-reach-XXXXXX'));
const iconSources = ['system', 'fallback'].map(name => reachDirectory.get_child(name));
const reachGLib = new Proxy(GLib, {get(target, name) {
    if (['get_user_data_dir', 'get_user_config_dir', 'get_user_runtime_dir'].includes(name))
        return () => reachDirectory.get_path();
    if (name === 'get_system_data_dirs')
        return () => iconSources.map(dir => dir.get_path());
    if (name === 'get_monotonic_time')
        return () => target.get_monotonic_time() + settingsBus.clock;
    // The wait for Ubuntu Settings' answer ends when a test ends it.
    if (name === 'timeout_add') {
        return (priority, ms, callback) => {
            if ([150, 300, 2000].includes(ms))
                return reload.timerGLib.timeout_add(priority, ms, callback);
            assert(ms > 0 && ms <= 1500, 'a wait for Ubuntu Settings is at most 1500 ms');
            const id = settingsBus.nextWait--;
            settingsBus.waits.push(Object.assign(() => {
                settingsBus.clock += ms * 1000;
                return callback();
            }, {id, ms}));
            return id;
        };
    }
    if (name === 'source_remove') {
        return id => {
            const wait = settingsBus.waits.findIndex(callback => callback.id === id);
            return wait < 0 ? reload.timerGLib.source_remove(id) : settingsBus.waits.splice(wait, 1).length === 1;
        };
    }
    return target[name];
}});
// Ubuntu Settings is on the bus only for the tests that open it.
const settingsBus = {open: false, fails: false, asked: 0, waits: [], nextWait: -1000000, onAsk: null, onAnswer: null, onJournal: null, clock: 0, held: false, markers: 0};
const reachGio = new Proxy(Gio, {get: (target, name) => name === 'DBus' ? {session: {
    call(...args) {
        assert(args[3] === 'NameHasOwner' && args[4].deep_unpack()[0] === 'org.gnome.Settings',
            'the restore asks the bus only whether Ubuntu Settings is running');
        settingsBus.asked++;
        settingsBus.onAsk?.();
        args.at(-1)(this, null);
    },
    call_finish() {
        if (settingsBus.fails)
            throw new Error('injected bus failure');
        const answer = new GLib.Variant('(b)', [settingsBus.open]);
        settingsBus.onAnswer?.();
        return answer;
    },
}} : name === 'Settings' ? {sync: () => {
    throw new Error('a blocking settings sync can keep Shell from signing out');
}} : target[name]});
const TestThemeContext = GObject.registerClass({Signals: {changed: {}}}, class TestThemeContext extends GObject.Object {
    get_theme() { return this._theme; }
    set_theme(theme) { this._theme = theme; this.emit('changed'); }
    disconnectObject() {}
});
const reachThemeContext = new TestThemeContext();
class ReachTheme {
    constructor(properties) { Object.assign(this, properties); }
    get_custom_stylesheets() { return []; }
}
const reachTheme = new ReachTheme({default_stylesheet: root.get_child('stylesheet.css')});
reachThemeContext.set_theme(reachTheme);
let shellRestyles = 0;
reachThemeContext.connect('changed', () => shellRestyles++);
const reachSettings = {apps: true, accent: 'red', get_boolean() { return this.apps; },
    get_string() { return this.accent; }, set_string(_key, value) {
        this.accent = value;
        reachThemeContext.emit('changed');
        return true;
    }, disconnectObject() {}};
let iconRescans = 0;
let iconRefreshes = 0;
const TestTextureCache = GObject.registerClass({Signals: {'icon-theme-changed': {}}},
    class TestTextureCache extends GObject.Object {
        rescan_icon_theme() {
            iconRescans++;
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this.emit('icon-theme-changed');
                return GLib.SOURCE_REMOVE;
            });
        }
    });
const reachCache = new TestTextureCache();
reachCache.connect('icon-theme-changed', () => reachThemeContext.emit('changed'));
reachCache.connect('icon-theme-changed', () => iconRefreshes++);
const reachSessionMode = {currentMode: 'user', stylesheetName: 'gnome-shell.css', disconnectObject() {}};
const TestIconSettings = GObject.registerClass({Properties: {
    'gtk-icon-theme': GObject.ParamSpec.string('gtk-icon-theme', null, null, GObject.ParamFlags.READABLE, ''),
}}, class TestIconSettings extends GObject.Object {});
const reachStSettings = new TestIconSettings();
// dconf stores every write at once, unless a test holds it (`held`).
const storeWatches = new Set();
const storeMarker = {};
const storeSignal = () => [...storeWatches].forEach(stored => stored());
const reachWatch = (settings, stored) => {
    assert([storeMarker, reachSettings].includes(settings), 'the mark goes to Andromeda’s settings');
    settingsBus.markers++;
    storeWatches.add(stored);
    if (!settingsBus.held)
        Promise.resolve().then(storeSignal);
    return () => storeWatches.delete(stored);
};
const storeHeld = () => {
    settingsBus.held = false;
    storeSignal();
};
const {ReachFeature, ReachIconThemeReload, syncReach: syncReachWith, endApplyWaits, expectSettingsAnswer, removeReachAlias} = new Function('isUserSession', 'Gio', 'GLib', 'GObject', 'St', 'Main', 'nearestAccent', 'gtk3Css', 'gtk4Css',
    'WINDOW_FILE', 'WINDOW_GLYPH_FILES', 'gtk3WindowCss', 'gtk4WindowCss', 'windowGlyphSvg', 'global', 'cancelImage',
    'buildScheme', 'tintAdwaitaSvg', 'ADWAITA_TINT_MARKER', 'syncAppColorIcons', 'dynamicColorStats', 'unwatchStockSlideshow',
    'holdReducedMotion', 'releaseReducedMotion', 'getAppMotionSettings', 'repairMotionJournal', 'whenStored',
    'parseShellManifest', 'SHELL_SNAPSHOT_VERSION', 'EVENT_DOT_NAME', 'Hct', 'AccentPortal', 'removeAccentPortalFiles',
    'browserTheme', 'publishBrowserTheme', 'syncFirefoxGlyphs', 'syncFirefoxButtons', 'AppFavorites', ...Object.keys(WallpaperPreview),
    shellStyleBindings + colorHelpers + colorQueues +
    appColorSource.replace(/^import[^;]+;\n/gmu, '').replaceAll('export ', '') + '\n' +
    shellIconThemeSource + '\n' +
    colorSource.slice(colorSource.indexOf('export class DynamicColorFeature'))
        .replace('export class', 'class') +
    '\nreturn {ReachFeature: DynamicColorFeature, ReachIconThemeReload: IconThemeReload, syncReach: syncAppReach, endApplyWaits, expectSettingsAnswer, removeReachAlias: removeReloadIconTheme};')(isUserSession, reachGio, reachGLib, GObject,
    {Theme: ReachTheme, IconTheme: {new: () => ({add_resource_path() {}, lookup_by_gicon: () => null})}, Settings: {get: () => reachStSettings}, ThemeContext: {get_for_stage: () => reachThemeContext},
        TextureCache: {get_default: () => reachCache}},
    {sessionMode: reachSessionMode, getStyleVariant: () => 'dark', layoutManager: {disconnectObject() {}},
        extensionManager: {lookup: () => null}},
    () => 'yellow', () => 'gtk3 colors', () => 'gtk4 colors',
    WINDOW_FILE, WINDOW_GLYPH_FILES, gtk3WindowCss, gtk4WindowCss, windowGlyphSvg, {stage: {}}, cancelImage,
    (seed, isDark, style, contrast) => {
        assert(!isDark && style === 'standard' && contrast === 'standard', 'icons use the light Standard palette');
        return {scheme: new SchemeTonalSpot(Hct.fromInt(seed), isDark, 0, '2025', 'phone')};
    }, tintAdwaitaSvg, ADWAITA_TINT_MARKER, syncAppColorIcons, {themeSwaps: 0}, unwatchStockSlideshow,
    () => {}, () => {}, getAppMotionSettings, repairMotionJournal, reachWatch, parseShellManifest, SHELL_SNAPSHOT_VERSION, EVENT_DOT_NAME,
    Hct, TestAccentPortal, async () => {}, browserTheme, publishBrowserTheme, async () => {}, async () => {}, testFavorites, ...Object.values(WallpaperPreview));
const syncReach = (settings, accent, ...args) => syncReachWith(settings, accent, storeMarker, ...args);
const deferred = () => {
    let resolve;
    const promise = new Promise(done => (resolve = done));
    return {promise, resolve};
};
const reachFixture = (owner = {_reloadRestoredAppIcons: async () => {}}) => {
    const feature = new ReachFeature(owner, reachSettings);
    Object.assign(feature, {_enabled: true, _seed: 1, _interface: reachSettings, _wmPreferences: reachSettings,
        _background: reachSettings, _themeContext: reachThemeContext, _stockSheet: reachTheme.default_stylesheet,
        _wallpaperUri: () => 'file:///fixture', _setLightOverview() {}, appsStyle: 'standard',
        reloads: [], _reloadRunningApps({gtk4Changed = true, iconsChanged = false} = {}) {
            if (this._enabled)
                this.reloads.push([gtk4Changed, iconsChanged]);
        }});
    feature._apply = async function () {
        const inputs = {generation: this._applyGeneration = {}, gtk3Dark: false, windowShape: true, leftButtons: false,
            seed: 0xff327f0e, appsStyle: this.appsStyle};
        if (this.gate) {
            const gate = this.gate;
            this.gate = null;
            gate.started = true;
            await gate.promise;
        }
        if (!this._current(inputs) || this._seed === null)
            return;
        if (reachSettings.apps) {
            if (!this._installedTheme)
                this._setTheme(reachTheme, null);
            await this._applyApps({primary: 1}, {}, inputs);
        } else {
            await this._removeApps();
        }
    };
    return feature;
};
const reachFile = reachDirectory.resolve_relative_path('flatpak/overrides/global');
const reachState = reachDirectory.resolve_relative_path('andromeda/flatpak-override.json');
const reachRead = file => new TextDecoder().decode(file.load_contents(null)[1]);
const replaceReach = Object.getOwnPropertyDescriptor(Gio.File.prototype, 'replace_contents_bytes_async');
const heldReach = [];
const reach = {requests: [], writeRequests: heldReach};
let holdReach = true;
Gio.File.prototype.replace_contents_bytes_async = function (...args) {
    if (settingsBus.onJournal && this.get_basename() === 'flatpak-override.json')
        settingsBus.onJournal();
    if (holdReach && this.equal(reachFile))
        heldReach.push({pending: true, resolve: () => replaceReach.value.apply(this, args)});
    else
        replaceReach.value.apply(this, args);
};
for (const directory of colorDirectories)
    removeTree(directory);
try {
    assert(GLib.get_user_data_dir() === fixture, 'App icon writes must stay inside the isolated data directory');
    const params = {schema_id: 'org.gnome.desktop.interface', backend: Gio.memory_settings_backend_new()};
    const writer = new Gio.Settings(params);
    const shellInterface = new Gio.Settings(params);
    const appInterface = new Gio.Settings(params);
    const defaultTheme = shellInterface.get_string('icon-theme');
    appInterface.get_string('icon-theme');
    const appThemes = [];
    let stNotifies = 0;
    reachStSettings.connect('notify::gtk-icon-theme', () => stNotifies++);
    shellInterface.connect('changed::icon-theme', () => reachStSettings.notify('gtk-icon-theme'));
    appInterface.connect('changed::icon-theme', (settings, key) => appThemes.push(settings.get_string(key)));
    for (const userTheme of [null, 'MoreWaita']) {
        if (userTheme)
            writer.set_string('icon-theme', userTheme);
        appThemes.length = 0;
        const before = stNotifies;
        const iconTheme = new ReachIconThemeReload(writer, reachStSettings);
        assert(await colorDeadline(reload, 'select the alias via the settings API', iconTheme.start(() => true)),
            'the alias can be selected through the regular settings API');
        assert(stNotifies === before, 'St’s icon-theme signal is blocked during the alias write');
        reachStSettings.notify('gtk-icon-theme');
        assert(stNotifies === before + 1, 'St’s icon-theme signal is unblocked during the hold');
        reload.runReloadTimer();
        assert(stNotifies === before + 1, 'St’s icon-theme signal is blocked during the restore');
        reachStSettings.notify('gtk-icon-theme');
        assert(stNotifies === before + 2, 'St’s icon-theme signal is unblocked after the restore');
        assert(appThemes.join(',') === [RELOAD_ICON_THEME, userTheme ?? defaultTheme].join(',') &&
            (writer.get_user_value('icon-theme')?.deep_unpack() ?? null) === userTheme,
        'GTK receives both writes and the original user or default setting is restored');
    }

    for (const failingTheme of [RELOAD_ICON_THEME, 'MoreWaita']) {
        const error = new Error('injected icon-theme write failure');
        const setString = writer.set_string;
        writer.set_string = function (key, value) {
            if (value === failingTheme) {
                reachStSettings.notify('gtk-icon-theme');
                throw error;
            }
            return setString.call(this, key, value);
        };
        const iconTheme = new ReachIconThemeReload(writer, reachStSettings);
        const before = stNotifies;
        let failure;
        try {
            if (await colorDeadline(reload, 'start the alias with a failing write', iconTheme.start(() => true)))
                reload.runReloadTimer();
        } catch (e) {
            failure = e;
        } finally {
            delete writer.set_string;
        }
        assert(failure === error && stNotifies === before, 'St’s icon-theme signal stays blocked when either write throws');
        reachStSettings.notify('gtk-icon-theme');
        assert(stNotifies === before + 1, 'St’s icon-theme signal is unblocked after either write throws');
        writer.set_string('icon-theme', 'MoreWaita');
    }
    print('icon alias shield: PASS (selection, restore, reset, notifications outside the writes, and exceptions)');

    setAppColorIconSessionCheck(() => true);
    const appIcons = [SETTINGS_ICON_PATH, ABOUT_ICON_PATH].map(path => {
        const file = Gio.File.new_for_path(fixture).resolve_relative_path(path);
        return {file, stock: read(`icons/${file.get_basename()}`)};
    });
    // Spec 19 Rev 17: the Settings, About and Tips icons stay stock whatever the palette style.
    const iconsMatch = () => appIcons.every(({file, stock}) => reachRead(file) === stock);
    const staleIcon = stock => `${stock}<!-- stale -->`;
    const probe = probeSource().split('async function appThemingReach(')[1];
    const readerFailures = [];
    const readers = new Function('Gio', 'GLib', 'global', 'state', 'check',
        probe.slice(probe.indexOf('    const read ='), probe.indexOf('    const settled =')) +
        '\nreturn {read, readState, filesystems, write};')(Gio, GLib, reachFile, reachState,
        (name, passed) => { if (!passed) readerFailures.push(name); });
    assert(readers.read(reachFile) === null && readers.filesystems().length === 0 && readers.readState() === null &&
        readerFailures.length === 2, 'missing probe files must record failed checks without aborting');
    readers.write(reachFile, 'invalid keyfile');
    readers.write(reachState, 'invalid json');
    assert(readers.filesystems().length === 0 && readers.readState() === null && readerFailures.length === 4,
        'malformed probe files must record failed checks without aborting');
    readers.write(reachFile, null);
    readers.write(reachState, null);

    {
        removeTree(reachDirectory.get_child('flatpak'));
        const schema = reachDirectory.get_child('org.andromeda.test.reach.gschema.xml');
        readers.write(schema, `<schemalist>
            <schema id="org.andromeda.test.reach" path="/org/andromeda/test/reach/">
                <key name="accent-color" type="s"><default>'red'</default></key>
                <key name="icon-theme" type="s"><default>'Yaru'</default></key>
                <key name="gtk-theme" type="s"><default>'Adwaita'</default></key>
                <key name="color-scheme" type="s"><default>'default'</default></key>
            </schema>
            <schema id="org.andromeda.test.accent" path="/org/andromeda/test/accent/">
                <key name="accent-color" type="s"><default>'red'</default></key>
                <key name="color-scheme" type="s"><default>'default'</default></key>
            </schema>
        </schemalist>`);
        Gio.Subprocess.new(['glib-compile-schemas', '--strict', reachDirectory.get_path()], Gio.SubprocessFlags.NONE).wait_check(null);
        const schemas = Gio.SettingsSchemaSource.new_from_directory(reachDirectory.get_path(), null, false);
        const settingsFor = name => new Gio.Settings({settings_schema: schemas.lookup(`org.andromeda.test.${name}`, false),
            backend: params.backend});
        const yaru = settingsFor('reach');
        const iconTheme = () => yaru.get_string('icon-theme');
        const iconJournal = () => JSON.parse(reachRead(reachState)).iconTheme;
        const legacyJournal = '{"added":[],"accent":"red"}\n';
        const themes = [
            ['blue', 'Yaru-blue'], ['teal', 'Yaru-prussiangreen'], ['green', 'Yaru-olive'],
            ['yellow', 'Yaru-yellow'], ['orange', 'Yaru'], ['red', 'Yaru-red'],
            ['pink', 'Yaru-magenta'], ['purple', 'Yaru-purple'], ['slate', 'Yaru-sage'],
        ];
        for (const name of [...themes.map(([, theme]) => theme), 'Yaru-blue-dark', 'Yaru-dark'])
            readers.write(iconSources[1].resolve_relative_path(`icons/${name}/index.theme`), `[Icon Theme]\nName=${name}\n`);
        for (const [accent, name] of themes) {
            await syncReach(yaru, accent);
            assert(iconTheme() === name && iconJournal().original === null,
                `${accent} selects ${name} and retains the original default across wallpaper changes`);
        }
        await syncReach(yaru, null);
        assert(iconTheme() === 'Yaru' && yaru.get_user_value('icon-theme') === null && !reachState.query_exists(null),
            'Yaru restore resets an originally unset theme');

        yaru.set_string('icon-theme', 'Yaru-dark');
        readers.write(reachDirectory.resolve_relative_path('icons/Yaru-red-dark/index.theme'), '[Icon Theme]\nName=User theme\n');
        await syncReach(yaru, 'red');
        assert(iconTheme() === 'Yaru-dark' && iconJournal().original === 'Yaru-dark',
            'a Yaru set outside the system data directories is skipped');
        await syncReach(yaru, 'blue');
        assert(iconTheme() === 'Yaru-blue-dark' && iconJournal().original === 'Yaru-dark', 'Yaru keeps the dark suffix');
        await syncReach(yaru, null);
        assert(yaru.get_user_value('icon-theme').deep_unpack() === 'Yaru-dark', 'Yaru restores an explicit dark selection');

        const asked = settingsBus.asked;
        assert(asked > 0 && !settingsBus.waits.length,
            'an accent write with a Yaru journal asks whether Ubuntu Settings is running and doesn’t wait when it isn’t');
        for (const name of ['Adwaita', 'MoreWaita', 'Yaru-custom']) {
            yaru.set_string('icon-theme', name);
            await syncReach(yaru, 'blue');
            assert(iconTheme() === name && reachRead(reachState) === legacyJournal, `${name} keeps the old journal format`);
            await syncReach(yaru, null);
            assert(iconTheme() === name && yaru.get_string('accent-color') === 'red' && !reachState.query_exists(null),
                'an old journal restores the accent and leaves the icon theme alone');
        }
        assert(settingsBus.asked === asked, 'an accent write without a Yaru journal doesn’t ask the bus');
        const accentOnly = settingsFor('accent');
        await syncReach(accentOnly, 'blue');
        assert(accentOnly.get_string('accent-color') === 'blue' && reachRead(reachState) === legacyJournal,
            'a settings schema without icon-theme can still journal and apply the accent');
        await syncReach(accentOnly, null);

        for (const reapply of [false, true]) {
            yaru.set_string('icon-theme', 'Yaru-wartybrown');
            await syncReach(yaru, 'teal');
            assert(iconTheme() === 'Yaru-prussiangreen' && iconJournal().original === 'Yaru-wartybrown',
                'Yaru recognizes the wartybrown variant');
            yaru.set_string('icon-theme', 'MoreWaita');
            if (reapply) {
                await syncReach(yaru, 'blue');
                assert(reachRead(reachState) === legacyJournal, 'applying with a different theme drops the old icon journal');
            }
            await syncReach(yaru, null);
            assert(iconTheme() === 'MoreWaita', 'Yaru restore keeps the user’s later icon theme');
        }

        // Ubuntu Settings writes the matching set itself when the accent or the style changes.
        yaru.set_string('icon-theme', 'Yaru');
        const ubuntuSettings = yaru.connect('changed::accent-color', () =>
            yaru.set_string('icon-theme', yaru.get_string('accent-color') === 'teal' ? 'Yaru-prussiangreen' : 'Yaru-blue'));
        await syncReach(yaru, 'blue');
        await syncReach(yaru, 'teal');
        yaru.set_string('icon-theme', 'Yaru-prussiangreen-dark');
        await syncReach(yaru, 'blue');
        assert(iconTheme() === 'Yaru-blue-dark' && iconJournal().original === 'Yaru',
            'Yaru keeps the original and the dark set when Ubuntu Settings changes the set with the accent');
        await syncReach(yaru, null);
        yaru.disconnect(ubuntuSettings);
        assert(iconTheme() === 'Yaru-dark',
            'Yaru restores the original after Ubuntu Settings changed the set, with the dark style picked meanwhile');

        const alias = reachDirectory.resolve_relative_path(`icons/${RELOAD_ICON_THEME}/index.theme`);
        readers.write(alias, reloadIconThemeText('Yaru-dark'));
        yaru.set_string('icon-theme', RELOAD_ICON_THEME);
        await syncReach(yaru, 'blue');
        assert(iconTheme() === 'Yaru-blue-dark' && iconJournal().original === 'Yaru-dark',
            'Yaru apply journals the theme inherited by the active reload alias');
        readers.write(alias, reloadIconThemeText('Yaru-blue-dark'));
        yaru.set_string('icon-theme', RELOAD_ICON_THEME);
        await syncReach(yaru, null);
        assert(iconTheme() === 'Yaru-dark', 'Yaru restore compares against the theme inherited by the alias');
        readers.write(alias, null);

        yaru.set_string('icon-theme', 'Yaru-wartybrown');
        await syncReach(yaru, 'blue');
        const setString = yaru.set_string;
        yaru.set_string = function (key, value) {
            if (key !== 'icon-theme')
                return setString.call(this, key, value);
            assert(value === 'Yaru-red' && iconJournal().original === 'Yaru-wartybrown',
                'Yaru writes only a changed theme and journals the original first');
            return false;
        };
        try {
            await syncReach(yaru, 'blue');
            await syncReach(yaru, 'red').then(() => {
                throw new Error('Yaru apply must report a rejected icon-theme write');
            }, error => assert(error.message === 'Cannot apply the icon theme', 'Yaru reports the setting write failure'));
        } finally {
            delete yaru.set_string;
        }
        assert(iconTheme() === 'Yaru-blue' && iconJournal().original === 'Yaru-wartybrown',
            'a failed or interrupted Yaru write leaves the previous applied theme restorable');
        await syncReach(yaru, null);
        assert(iconTheme() === 'Yaru-wartybrown' && !reachState.query_exists(null), 'Yaru can restore after a failed apply');

        GLib.mkdir_with_parents(reachDirectory.get_child('flatpak').get_path(), 0o700);
        holdReach = false;
        await syncReach(yaru, 'blue');
        readers.write(reachFile, 'invalid keyfile');
        await syncReach(yaru, null).then(() => {
            throw new Error('Yaru restore must report a malformed Flatpak override');
        }, () => {});
        assert(iconTheme() === 'Yaru-wartybrown' && reachState.query_exists(null),
            'a malformed Flatpak override still restores the icon theme and keeps the journal for a retry');
        readers.write(reachFile, null);
        await syncReach(yaru, null);
        assert(iconTheme() === 'Yaru-wartybrown' && !reachState.query_exists(null), 'the retry finishes the cleanup');

        // Ubuntu Settings is running: it may answer an accent write a moment later, and what was there still wins.
        settingsBus.open = true;
        const endWait = async () => {
            await until(() => settingsBus.waits.length === 1, 'the accent write must wait for Ubuntu Settings');
            settingsBus.waits.shift()();
        };
        // `answer` is what Ubuntu Settings writes during the wait.
        const write = async (accent, answer = () => {}) => {
            const written = syncReach(yaru, accent);
            await until(() => settingsBus.waits.length === 1, 'the accent write must wait for Ubuntu Settings');
            answer();
            settingsBus.waits.shift()();
            await written;
        };
        const journal = () => JSON.parse(reachRead(reachState));
        const restoresOriginal = () => iconTheme() === 'Yaru-wartybrown' && !reachState.query_exists(null) &&
            !settingsBus.waits.length;
        await write('blue');
        assert(readers.filesystems().length === 2 && iconTheme() === 'Yaru-blue' && !journal().answer,
            'an apply with Ubuntu Settings running ends its wait with nothing left to answer in the journal');
        let restored = 0;
        let finished = false;
        let restore = syncReach(yaru, null, () => restored++).then(() => (finished = true));
        await until(() => settingsBus.waits.length === 1, 'the restore must wait for Ubuntu Settings');
        assert(restored && yaru.get_string('accent-color') === 'red' && iconTheme() === 'Yaru-wartybrown' &&
            !reachFile.query_exists(null) && journal().answer.accents[0] === 'red',
        'everything is restored before the wait and the journal is kept, so a sign-out during it loses nothing');
        // An icon reload flip that comes back to the answer's set is not the answer: the wait goes on.
        yaru.set_string('icon-theme', RELOAD_ICON_THEME);
        yaru.set_string('icon-theme', 'Yaru-red');
        await wait(20);
        assert(!finished && reachState.query_exists(null) && settingsBus.waits.length === 1,
            'no icon set change ends the wait for Ubuntu Settings early');
        yaru.set_string('icon-theme', 'Yaru-red-dark');
        await endWait();
        await restore;
        assert(restoresOriginal(), 'Yaru restores the original after Ubuntu Settings answers the restored accent late');

        for (const [accent, picked] of [['red', 'MoreWaita'], ['red', 'Yaru-olive'], ['brown', 'Yaru-olive']]) {
            yaru.set_string('accent-color', accent);
            await write('blue');
            await write(null, () => yaru.set_string('icon-theme', picked));
            assert(iconTheme() === picked && !reachState.query_exists(null),
                `a set picked during the wait that isn’t Ubuntu Settings’ answer to ${accent} (${picked}) is kept`);
            yaru.set_string('icon-theme', 'Yaru-wartybrown');
        }
        yaru.reset('accent-color');

        // The answer can sit under an icon reload flip when the wait ends.
        await write('blue');
        await write(null, () => {
            readers.write(alias, reloadIconThemeText('Yaru-red'));
            yaru.set_string('icon-theme', RELOAD_ICON_THEME);
        });
        readers.write(alias, null);
        assert(restoresOriginal(), 'Ubuntu Settings’ answer is recognized under the reload alias');

        // The override changes under the cleanup: the conflict is retried after the wait, not instead of it.
        await write('blue');
        readers.write(reachFile, `${reachRead(reachFile)}\n[Environment]\nA=1\n`);
        holdReach = true;
        restore = syncReach(yaru, null);
        await until(() => heldReach.length === 1);
        readers.write(reachFile, `${reachRead(reachFile)}B=2\n`);
        holdReach = false;
        heldReach.shift().resolve();
        await until(() => settingsBus.waits.length === 1, 'a Flatpak conflict must not skip the wait for Ubuntu Settings');
        assert(reachState.query_exists(null), 'the journal outlives a Flatpak conflict until Ubuntu Settings has answered');
        yaru.set_string('icon-theme', 'Yaru-red');
        await endWait();
        await restore;
        assert(restoresOriginal() && !readers.filesystems().length && reachRead(reachFile).includes('B=2'),
            'a Flatpak conflict during the restore still ends with the original set and the user’s override');
        readers.write(reachFile, null);

        // The same conflict under an apply: the retry must not skip the wait either.
        readers.write(reachFile, '[Environment]\nA=1\n');
        holdReach = true;
        let apply = syncReach(yaru, 'blue');
        await until(() => heldReach.length === 1);
        readers.write(reachFile, `${reachRead(reachFile)}B=2\n`);
        holdReach = false;
        heldReach.shift().resolve();
        await until(() => settingsBus.waits.length === 1, 'a Flatpak conflict must not skip the wait for Ubuntu Settings');
        yaru.set_string('icon-theme', 'Yaru-blue-dark');
        await endWait();
        await apply;
        assert(iconTheme() === 'Yaru-blue' && readers.filesystems().length === 2 && reachRead(reachFile).includes('B=2') &&
            !journal().answer && !settingsBus.waits.length,
        'a Flatpak conflict during an apply still ends with the wallpaper’s set and both overrides');
        await write(null);
        assert(iconTheme() === 'Yaru-wartybrown' && reachRead(reachFile).includes('B=2'), 'the conflicting apply restores');
        readers.write(reachFile, null);

        await write('blue');
        readers.write(reachFile, 'invalid keyfile');
        restore = syncReach(yaru, null).then(() => {
            throw new Error('Yaru restore must report a malformed Flatpak override');
        }, () => {});
        await until(() => settingsBus.waits.length === 1, 'a failed Flatpak cleanup must not skip the wait for Ubuntu Settings');
        yaru.set_string('icon-theme', 'Yaru-red');
        await endWait();
        await restore;
        assert(iconTheme() === 'Yaru-wartybrown' && reachState.query_exists(null) && !journal().answer,
            'a failed Flatpak cleanup still puts the original back after Ubuntu Settings’ answer and keeps the journal');
        readers.write(reachFile, null);
        await syncReach(yaru, null);
        assert(restoresOriginal(), 'the retry after the wait finishes without a second wait');

        await write('blue');
        yaru.set_string = function (key, value) {
            return key !== 'icon-theme' && setString.call(this, key, value);
        };
        try {
            restore = syncReach(yaru, null).then(() => {
                throw new Error('Yaru restore must report a rejected icon-theme write');
            }, error => error.message);
            await endWait();
            assert(await restore === 'Cannot restore the icon theme' && yaru.get_string('accent-color') === 'red' &&
                !reachFile.query_exists(null) && reachState.query_exists(null),
            'a rejected icon-theme write is reported after the Flatpak cleanup and keeps the journal');
        } finally {
            delete yaru.set_string;
        }
        await syncReach(yaru, null);
        assert(restoresOriginal(), 'Yaru can restore after a rejected icon-theme write');

        // Ubuntu's own brown accent, and an unset original that Settings answers with an explicit default.
        for (const [accent, original, answer] of [['brown', 'Yaru-dark', 'Yaru-wartybrown-dark'], ['orange', null, 'Yaru']]) {
            yaru.set_string('accent-color', accent);
            if (original === null)
                yaru.reset('icon-theme');
            else
                yaru.set_string('icon-theme', original);
            await write('blue');
            await write(null, () => yaru.set_string('icon-theme', answer));
            assert((yaru.get_user_value('icon-theme')?.deep_unpack() ?? null) === original && !reachState.query_exists(null),
                `Ubuntu Settings’ answer to ${accent} (${answer}) is replaced by the original`);
        }
        yaru.reset('accent-color');

        // Ubuntu Settings writes its answer as the GTK theme too, and as the icon set even over one that isn't Yaru.
        for (const name of ['Yaru', 'Yaru-dark'])
            readers.write(iconSources[1].resolve_relative_path(`themes/${name}/index.theme`), `[Desktop Entry]\nName=${name}\n`);
        const gtkTheme = () => yaru.get_string('gtk-theme');
        const settingsAnswers = theme => () => {
            yaru.set_string('gtk-theme', theme);
            yaru.set_string('icon-theme', theme);
        };
        for (const icons of ['Adwaita', 'Yaru-custom']) {
            yaru.set_string('gtk-theme', 'Yaru-dark');
            yaru.set_string('icon-theme', icons);
            await write('blue', settingsAnswers('Yaru-blue'));
            assert(gtkTheme() === 'Yaru-dark' && iconTheme() === icons && journal().gtkTheme.original === 'Yaru-dark' &&
                !journal().iconTheme && !journal().answer,
            `an apply puts back the GTK theme and the ${icons} icon set that Ubuntu Settings’ answer replaced`);
            await write(null, settingsAnswers('Yaru-red'));
            assert(gtkTheme() === 'Yaru-dark' && iconTheme() === icons && !reachState.query_exists(null),
                `a restore puts back the GTK theme and the ${icons} icon set that Ubuntu Settings’ answer replaced`);
        }

        // The answer takes its dark ending from the color scheme; the apply keeps the one the set had.
        yaru.set_string('gtk-theme', 'Yaru');
        yaru.set_string('icon-theme', 'Yaru-dark');
        await write('blue', settingsAnswers('Yaru-blue'));
        assert(gtkTheme() === 'Yaru' && iconTheme() === 'Yaru-blue-dark',
            'an apply keeps the dark set and the GTK theme through Ubuntu Settings’ answer');
        // A style picked in Settings during the wait is the user's: Settings wrote their choice.
        await write('teal', () => {
            yaru.set_string('color-scheme', 'prefer-dark');
            settingsAnswers('Yaru-prussiangreen-dark')();
        });
        assert(gtkTheme() === 'Yaru-prussiangreen-dark' && iconTheme() === 'Yaru-prussiangreen-dark',
            'a style change during the wait keeps what Ubuntu Settings wrote for it');
        // The restore brings the accent's themes back and keeps that dark style, with or without Settings.
        for (const open of [true, false]) {
            settingsBus.open = open;
            if (open)
                await write(null, settingsAnswers('Yaru-red-dark'));
            else
                await syncReach(yaru, null);
            assert(gtkTheme() === 'Yaru-dark' && iconTheme() === 'Yaru-dark' && !reachState.query_exists(null),
                'a restore keeps the dark style picked while colors were on');
            yaru.set_string('gtk-theme', 'Yaru');
            yaru.set_string('icon-theme', 'Yaru');
            yaru.reset('color-scheme');
            settingsBus.open = false;
            await syncReach(yaru, 'blue');
            yaru.set_string('color-scheme', 'prefer-dark');
            settingsAnswers('Yaru-blue-dark')();
        }
        settingsBus.open = true;
        // A GTK theme the user picks later stays, whether it is another theme or just not Settings' answer.
        yaru.set_string('gtk-theme', 'Adwaita-dark');
        await write(null, () => yaru.set_string('icon-theme', 'Yaru-olive'));
        assert(gtkTheme() === 'Adwaita-dark' && iconTheme() === 'Yaru-olive' && !reachState.query_exists(null),
            'a restore keeps a GTK theme and an icon set the user picked');
        yaru.reset('color-scheme');

        // A sign-out during the wait: the next write first puts back what Ubuntu Settings answered meanwhile.
        yaru.set_string('gtk-theme', 'Yaru-dark');
        yaru.set_string('icon-theme', 'Adwaita');
        await write('blue');
        syncReach(yaru, null);
        await until(() => settingsBus.waits.length === 1, 'the restore must wait for Ubuntu Settings');
        settingsBus.waits.length = 0;
        settingsAnswers('Yaru-red')();
        settingsBus.open = false;
        await syncReach(yaru, 'blue');
        assert(gtkTheme() === 'Yaru-dark' && iconTheme() === 'Adwaita' && journal().accent === 'red' &&
            journal().gtkTheme.original === 'Yaru-dark' && !journal().iconTheme && !journal().answer,
        'the write after a sign-out during the wait undoes Ubuntu Settings’ answer before it journals anything');
        await syncReach(yaru, null);
        assert(gtkTheme() === 'Yaru-dark' && iconTheme() === 'Adwaita' && !reachState.query_exists(null),
            'the restore after an interrupted wait finishes');
        yaru.reset('gtk-theme');
        yaru.set_string('icon-theme', 'Yaru-wartybrown');

        // A dark variant that isn't installed can't be kept: the original comes back as it was.
        await syncReach(yaru, 'blue');
        yaru.set_string('icon-theme', 'Yaru-blue-dark');
        await syncReach(yaru, null);
        assert(restoresOriginal(), 'a restore doesn’t switch to a dark set that isn’t installed');

        // An explicit original that the unset key also resolves to still has to be stored.
        yaru.set_string('icon-theme', 'Yaru');
        await syncReach(yaru, 'blue');
        yaru.reset('icon-theme');
        await syncReach(yaru, null);
        assert(yaru.get_user_value('icon-theme')?.deep_unpack() === 'Yaru' && !reachState.query_exists(null),
            'a restore stores an explicit original that an unset key also resolves to');
        yaru.set_string('icon-theme', 'Yaru-wartybrown');

        // Themes the user picks while the restore asks the bus or writes its journal aren't written over.
        for (const during of ['onAsk', 'onJournal']) {
            settingsBus.open = during === 'onJournal';
            yaru.set_string('gtk-theme', 'Yaru');
            await (settingsBus.open ? write('blue') : syncReach(yaru, 'blue'));
            settingsBus[during] = () => {
                settingsBus[during] = null;
                yaru.set_string('gtk-theme', 'Adwaita-dark');
                yaru.set_string('icon-theme', 'MoreWaita');
            };
            await (settingsBus.open ? write(null) : syncReach(yaru, null));
            assert(gtkTheme() === 'Adwaita-dark' && iconTheme() === 'MoreWaita' && !reachState.query_exists(null),
                `themes picked while the restore waits (${during}) are kept`);
            yaru.reset('gtk-theme');
            yaru.set_string('icon-theme', 'Yaru-wartybrown');
        }
        // The same during an apply: the pick is what gets journaled.
        settingsBus.open = false;
        settingsBus.onAsk = () => {
            settingsBus.onAsk = null;
            yaru.set_string('icon-theme', 'Yaru-olive');
        };
        await syncReach(yaru, 'blue');
        assert(iconTheme() === 'Yaru-blue' && iconJournal().original === 'Yaru-olive',
            'an icon set picked while the apply asks the bus is the original it journals');
        await syncReach(yaru, null);
        assert(iconTheme() === 'Yaru-olive' && !reachState.query_exists(null), 'the restore brings the late pick back');
        yaru.set_string('icon-theme', 'Yaru-wartybrown');

        // A Flatpak override that can't be parsed, or that changes under every write, doesn't keep the accent
        // and the Yaru set from being applied. The failure is still reported.
        readers.write(reachFile, 'invalid keyfile');
        await syncReach(yaru, 'blue').then(() => {
            throw new Error('Yaru apply must report a malformed Flatpak override');
        }, () => {});
        assert(yaru.get_string('accent-color') === 'blue' && iconTheme() === 'Yaru-blue' &&
            iconJournal().original === 'Yaru-wartybrown' && reachRead(reachFile) === 'invalid keyfile',
        'an apply past a malformed Flatpak override still sets the accent and the Yaru set');
        readers.write(reachFile, null);
        await syncReach(yaru, null);
        assert(restoresOriginal(), 'the apply past a malformed override restores');
        readers.write(reachFile, '[Environment]\nA=1\n');
        holdReach = true;
        apply = syncReach(yaru, 'blue').then(() => {
            throw new Error('Yaru apply must report a Flatpak override that keeps changing');
        }, () => {});
        for (let attempt = 0; attempt < 3; attempt++) {
            await until(() => heldReach.length === 1);
            assert(attempt === 0 || iconTheme() === 'Yaru-blue', 'the Yaru set is applied before the Flatpak write is retried');
            readers.write(reachFile, `${reachRead(reachFile)}B=${attempt}\n`);
            heldReach.shift().resolve();
        }
        holdReach = false;
        await apply;
        assert(yaru.get_string('accent-color') === 'blue' && iconTheme() === 'Yaru-blue' && !readers.filesystems().length,
            'an apply whose Flatpak write keeps failing still sets the accent and the Yaru set');
        await syncReach(yaru, null);
        assert(restoresOriginal() && reachRead(reachFile).includes('B=2'), 'the apply past a failed Flatpak write restores');
        readers.write(reachFile, null);

        // Ubuntu Settings replaced both themes and the GTK theme can't be written back: the icon set still is,
        // and the GTK theme stays journaled until a later write can store it.
        settingsBus.open = true;
        yaru.set_string('gtk-theme', 'Yaru-dark');
        yaru.set_string('icon-theme', 'Adwaita');
        await write('blue');
        syncReach(yaru, null);
        await until(() => settingsBus.waits.length === 1, 'the restore must wait for Ubuntu Settings');
        settingsBus.waits.length = 0;
        settingsAnswers('Yaru-red')();
        settingsBus.open = false;
        yaru.set_string = function (key, value) {
            return key !== 'gtk-theme' && setString.call(this, key, value);
        };
        try {
            for (const attempt of ['first', 'second']) {
                const error = await syncReach(yaru, null).then(() => null, e => e.message);
                assert(error === 'Cannot restore the GTK theme' && iconTheme() === 'Adwaita' && gtkTheme() === 'Yaru-red' &&
                    journal().undo['gtk-theme'].to === 'Yaru-dark' && !journal().answer,
                `the ${attempt} write after a rejected GTK theme write puts the icon set back and keeps the GTK theme journaled`);
            }
        } finally {
            delete yaru.set_string;
        }
        await syncReach(yaru, null);
        assert(gtkTheme() === 'Yaru-dark' && iconTheme() === 'Adwaita' && !reachState.query_exists(null),
            'the journaled GTK theme is put back once it can be written');
        yaru.reset('gtk-theme');
        yaru.set_string('icon-theme', 'Yaru-wartybrown');

        // Without an answer from the bus the write waits as if Settings were open.
        settingsBus.fails = true;
        await write('blue');
        await write(null);
        settingsBus.fails = false;
        assert(restoresOriginal(), 'a bus failure waits for Ubuntu Settings');

        // The feature's queue: the caller goes on at the wait, idle and later writes stay behind it.
        settingsBus.open = true;
        const queue = reachFixture();
        queue._interface = yaru;
        await queue._queueAppReach('blue');
        await endWait();
        let queueIdle = false;
        let queueRestored = false;
        queue._queueAppReach(null).then(() => (queueRestored = true));
        queue.whenIdle().then(() => (queueIdle = true));
        const later = queue._queueAppReach('teal');
        await until(() => settingsBus.waits.length === 1, 'the restore must wait for Ubuntu Settings');
        await wait(20);
        assert(queueRestored && !queueIdle && iconTheme() === 'Yaru-wartybrown' &&
            yaru.get_string('accent-color') === 'red' && reachState.query_exists(null),
        'the feature’s restore resolves at the wait while idle and the next write stay queued behind it');
        await endWait();
        await later;
        assert(!queueIdle && iconTheme() === 'Yaru-prussiangreen' && iconJournal().original === 'Yaru-wartybrown',
            'the write queued behind the wait starts from a finished restore and resolves at its own wait');
        await endWait();
        await until(() => queueIdle);
        settingsBus.open = false;
        await syncReach(yaru, null);
        assert(restoresOriginal(), 'the queued apply restores normally');

        // A restore queued behind an apply doesn't sit out the apply's wait: a sign-out could come first.
        settingsBus.open = true;
        await queue._queueAppReach('blue');
        assert(settingsBus.waits.length === 1 && journal().answer.accents[0] === 'blue', 'the apply waits for Ubuntu Settings');
        queue._queueAppReach(null);
        await until(() => yaru.get_string('accent-color') === 'red' && settingsBus.waits.length === 1,
            'a restore must end the wait of the apply before it and then wait itself');
        assert(iconTheme() === 'Yaru-wartybrown' && journal().answer.accents[0] === 'red',
            'the restore that ended an apply’s wait has restored everything before its own wait');
        await endWait();
        await queue.whenIdle();
        assert(restoresOriginal(), 'the restore after an ended apply wait finishes');
        // An apply that hasn't started when the restore is queued is dropped.
        queueIdle = false;
        queue._queueAppReach('blue');
        queue._queueAppReach(null);
        queue.whenIdle().then(() => (queueIdle = true));
        await until(() => queueIdle || settingsBus.waits.length, 'the queue must settle');
        assert(queueIdle && yaru.get_string('accent-color') === 'red' && restoresOriginal(),
            'an apply with a restore queued behind it doesn’t start');

        // Disable while one apply waits and another is queued behind it: the color writes are held up by the second
        // one, so the waits end before the removal is queued, not inside it.
        await queue._queueAppReach('blue');
        assert(settingsBus.waits.length === 1, 'the first apply waits for Ubuntu Settings');
        const disabling = reachFixture();
        Object.assign(disabling, {_interface: yaru, _seed: null});
        disabling._removeApps = () => disabling._queueAppReach(null);
        disabling._apply = () => disabling._queueAppReach('teal');
        disabling._queueApply();
        await wait(50);
        assert(settingsBus.waits.length === 1 && yaru.get_string('accent-color') === 'blue',
            'the second apply is queued behind the first one’s wait');
        disabling.disable();
        await until(() => yaru.get_string('accent-color') === 'red' && settingsBus.waits.length === 1,
            'disable must end the waits of every apply and start the restore');
        assert(iconTheme() === 'Yaru-wartybrown' && journal().answer.accents[0] === 'red',
            'the disable restored everything before its own wait');
        await endWait();
        await disabling.whenIdle();
        await queue.whenIdle();
        assert(restoresOriginal(), 'the restore after a disable during a wait finishes');

        // An apply whose wait was ended isn't retried after a Flatpak conflict: the restore behind it comes first.
        readers.write(reachFile, '[Environment]\nA=1\n');
        holdReach = true;
        queue._queueAppReach('blue');
        await until(() => heldReach.length === 1);
        queue._queueAppReach(null);
        readers.write(reachFile, `${reachRead(reachFile)}B=2\n`);
        heldReach.shift().resolve();
        await until(() => heldReach.length || yaru.get_string('accent-color') === 'red', 'the queue must go on');
        assert(!heldReach.length && yaru.get_string('accent-color') === 'red',
            'an ended apply isn’t tried again ahead of the restore');
        holdReach = false;
        await endWait();
        await queue.whenIdle();
        assert(restoresOriginal() && reachRead(reachFile).includes('B=2'), 'the restore behind an ended apply finishes');
        readers.write(reachFile, null);

        // An undo that failed is still owed when the next apply runs: what it journals is the undo's theme.
        yaru.set_string('gtk-theme', 'Yaru-dark');
        yaru.set_string('icon-theme', 'Adwaita');
        yaru.set_string = function (key, value) {
            return key !== 'icon-theme' && setString.call(this, key, value);
        };
        const answersIcons = theme => () => setString.call(yaru, 'icon-theme', theme);
        const failed = async (accent, answer) => {
            const written = syncReach(yaru, accent).then(() => null, e => e.message);
            await until(() => settingsBus.waits.length === 1, 'a failed undo must not skip the wait');
            answer();
            settingsBus.waits.shift()();
            assert(await written === 'Cannot restore the icon theme', 'a failed undo is reported');
        };
        try {
            await failed('blue', answersIcons('Yaru-blue'));
            assert(journal().undo['icon-theme'].to === 'Adwaita', 'the failed undo is journaled');
            await failed('teal', answersIcons('Yaru-prussiangreen'));
            assert(!journal().iconTheme && journal().undo['icon-theme'].from === 'Yaru-prussiangreen' &&
                journal().undo['icon-theme'].to === 'Adwaita',
            'a later apply keeps the undo’s theme and doesn’t journal Ubuntu Settings’ answer as the original');
        } finally {
            delete yaru.set_string;
        }
        await write(null);
        assert(gtkTheme() === 'Yaru-dark' && iconTheme() === 'Adwaita' && !reachState.query_exists(null),
            'the icon set from before the failed undos comes back');
        yaru.reset('gtk-theme');
        yaru.set_string('icon-theme', 'Yaru-wartybrown');

        // A switch to Dark Style during the Flatpak write: the set chosen before it is out of date.
        holdReach = true;
        apply = syncReach(yaru, 'blue');
        await until(() => heldReach.length === 1);
        yaru.set_string('color-scheme', 'prefer-dark');
        yaru.set_string('icon-theme', 'Yaru-blue-dark');
        holdReach = false;
        heldReach.shift().resolve();
        await endWait();
        await apply;
        assert(iconTheme() === 'Yaru-blue-dark', 'a style change during the Flatpak write keeps the dark set');
        yaru.set_string('icon-theme', 'Yaru-blue');
        yaru.reset('color-scheme');
        await write(null);
        assert(restoresOriginal(), 'the apply with a style change restores');

        // Ubuntu Settings opens, and a theme is picked, right after the bus said it wasn't running: it is asked again.
        yaru.set_string('gtk-theme', 'Yaru');
        for (const [accent, during] of [['blue', 'onJournal'], [null, 'onAnswer']]) {
            settingsBus.open = false;
            settingsBus[during] = () => {
                settingsBus[during] = null;
                settingsBus.open = true;
                yaru.set_string('gtk-theme', 'Yaru-dark');
            };
            await write(accent, settingsAnswers(accent ? 'Yaru-blue' : 'Yaru-red'));
            assert(gtkTheme() === 'Yaru-dark', `Ubuntu Settings opening before the accent write (${during}) is noticed`);
            if (accent)
                yaru.set_string('gtk-theme', 'Yaru');
        }
        assert(restoresOriginal(), 'the restore that Ubuntu Settings opened under finishes');
        // The same with no theme picked: opening Settings is enough.
        for (const [accent, during] of [['blue', 'onJournal'], [null, 'onAnswer']]) {
            yaru.set_string('gtk-theme', 'Yaru-dark');
            settingsBus.open = false;
            settingsBus[during] = () => {
                settingsBus[during] = null;
                settingsBus.open = true;
            };
            await write(accent, settingsAnswers(accent ? 'Yaru-blue' : 'Yaru-red'));
            assert(gtkTheme() === 'Yaru-dark' && iconTheme() === (accent ? 'Yaru-blue' : 'Yaru-wartybrown'),
                `Ubuntu Settings opening on its own before the accent write (${during}) is noticed`);
        }

        // The wallpaper's accent becomes the original one, and the wait for Settings' answer to that is ended. The
        // next write changes no accent, but the answer is still due.
        for (const next of [null, 'red']) {
            await write('blue');
            await queue._queueAppReach('red');
            assert(settingsBus.waits.length === 1 && yaru.get_string('accent-color') === 'red', 'the apply waits');
            if (next === null) {
                queue._queueAppReach(null);
            } else {
                // Colors turned off and on again before the removal ran.
                endApplyWaits();
                await queue.whenIdle();
                queue._queueAppReach(next);
            }
            await until(() => settingsBus.waits.length === 1, 'the write after an ended wait must wait for the answer');
            assert(reachState.query_exists(null) && journal().answer.accents[0] === 'red', 'the answer stays journaled');
            settingsAnswers('Yaru-red')();
            await endWait();
            await queue.whenIdle();
            assert(gtkTheme() === 'Yaru-dark' && iconTheme() === (next ? 'Yaru-red' : 'Yaru-wartybrown'),
                'the answer to an ended apply is undone by the write after it');
        }
        await syncReach(yaru, null);
        assert(restoresOriginal() && gtkTheme() === 'Yaru-dark', 'no wait is left once the answer was waited for');

        // The answer to an ended apply arrives before the next write reads the themes: that write still works from
        // the themes the apply journaled. Closing Settings after its answer changes nothing.
        yaru.set_string('icon-theme', 'Adwaita');
        const ended = async accent => {
            await queue._queueAppReach(accent);
            assert(settingsBus.waits.length === 1, 'the apply waits for Ubuntu Settings');
            endApplyWaits();
            await queue.whenIdle();
        };
        for (const [accent, answer, open] of [['red', 'Yaru-red', true], ['blue', 'Yaru-blue', true], ['red', 'Yaru-red', false]]) {
            settingsBus.open = true;
            yaru.set_string('accent-color', 'red');
            await write(accent === 'red' ? 'blue' : 'teal');
            await ended(accent);
            settingsAnswers(answer)();
            settingsBus.open = open;
            if (!open)
                await syncReach(yaru, null);
            else await write(null, () => assert(gtkTheme() === 'Yaru-dark' && iconTheme() === 'Adwaita',
                'the restore puts both themes back before its wait, so a sign-out during it loses nothing'));
            assert(gtkTheme() === 'Yaru-dark' && iconTheme() === 'Adwaita' && !reachState.query_exists(null),
                `an answer (${answer}) between an ended apply and the restore is undone`);
        }
        // A restore that only inherits an answer undoes it. Another Yaru set is the user's pick, there and after an apply.
        settingsBus.open = true;
        for (const [answer, kept] of [['Yaru-red', 'Adwaita'], ['Yaru-purple', 'Yaru-purple']]) {
            await write('blue');
            await ended('red');
            await write(null, () => yaru.set_string('icon-theme', answer));
            assert(gtkTheme() === 'Yaru-dark' && iconTheme() === kept && !reachState.query_exists(null),
                `${answer} during a restore that inherits an answer ends as ${kept}`);
        }
        await write('blue', () => yaru.set_string('icon-theme', 'Yaru-purple'));
        assert(iconTheme() === 'Yaru-purple', 'a Yaru set picked during an apply’s wait is kept');
        await write(null);
        yaru.set_string('icon-theme', 'Adwaita');

        // The ended apply's answer arrives during the restore's own wait, and nothing answers the restore.
        await write('teal');
        await ended('blue');
        await write(null, settingsAnswers('Yaru-blue'));
        assert(gtkTheme() === 'Yaru-dark' && iconTheme() === 'Adwaita' && !reachState.query_exists(null),
            'a restore with its own accent write still undoes the answer to the ended apply');
        // The same with a sign-out during that wait: the journal names both accents.
        await write('teal');
        await ended('blue');
        syncReach(yaru, null);
        await until(() => settingsBus.waits.length === 1, 'the restore must wait for Ubuntu Settings');
        settingsBus.waits.length = 0;
        settingsAnswers('Yaru-blue')();
        settingsBus.open = false;
        settingsBus.clock += 2000000;
        await syncReach(yaru, null);
        assert(gtkTheme() === 'Yaru-dark' && iconTheme() === 'Adwaita' && !reachState.query_exists(null),
            'the write after the sign-out undoes the answer to the ended apply');
        // A set that can't be written back stays owed.
        settingsBus.open = true;
        await write('teal');
        await ended('blue');
        settingsAnswers('Yaru-blue')();
        yaru.set_string = function (key, value) {
            return key !== 'icon-theme' && setString.call(this, key, value);
        };
        try {
            await failed(null, () => {});
        } finally {
            delete yaru.set_string;
        }
        assert(iconTheme() === 'Yaru-blue' && journal().undo['icon-theme'].to === 'Adwaita', 'the failed write is journaled');
        settingsBus.clock += 2000000;
        await syncReach(yaru, null);
        assert(gtkTheme() === 'Yaru-dark' && iconTheme() === 'Adwaita' && !reachState.query_exists(null),
            'the retry puts the icon set back');
        // The portal sends the wallpaper's exact color. Settings answers it with its own nearest accent, so it is sent
        // once the themes are journaled, and both names count.
        let portalColor = null;
        const announcement = (accent, color, onSend = () => {}) => ({accent, active: () => true,
            changes: () => portalColor !== color, send() {
                if (portalColor !== color) {
                    portalColor = color;
                    onSend();
                }
            }});
        const announce = async (accent, portal, answer = () => {}) => {
            const written = syncReach(yaru, accent, null, null, portal);
            await until(() => settingsBus.waits.length === 1, 'the portal color must wait for Ubuntu Settings');
            answer();
            settingsBus.waits.shift()();
            await written;
        };
        yaru.set_string('icon-theme', 'Yaru-wartybrown');
        await announce('slate', announcement('blue', 1, () => {
            assert(yaru.get_string('accent-color') === 'red' && journal().accent === 'red' &&
                journal().gtkTheme.original === 'Yaru-dark' && journal().answer.accents.join() === 'slate,blue',
            'the portal color is sent after the themes are journaled');
            settingsAnswers('Yaru-blue')();
        }));
        assert(gtkTheme() === 'Yaru-dark' && iconTheme() === 'Yaru-sage', 'the answer to the portal color is undone');
        // Another hue of the same named accent: only the portal color changes.
        await announce('slate', announcement('teal', 2), settingsAnswers('Yaru-prussiangreen'));
        assert(gtkTheme() === 'Yaru-dark' && iconTheme() === 'Yaru-sage', 'a portal color alone is waited for too');
        await syncReach(yaru, 'slate', null, null, announcement('teal', 2));
        assert(!settingsBus.waits.length, 'an unchanged color and accent don’t wait');
        // A write that fails before the color still sends it, and undoes the answer. A dropped one doesn't send it.
        const savedJournal = reachRead(reachState);
        const beforeFailure = [gtkTheme(), iconTheme()].join();
        readers.write(reachState, 'not a journal');
        const unreadable = syncReach(yaru, 'slate', null, null, announcement('blue', 3)).then(() => false, () => true);
        await until(() => settingsBus.waits.length === 1, 'the color of a failed apply must be waited for');
        settingsAnswers('Yaru-blue')();
        await endWait();
        assert(await unreadable && portalColor === 3, 'apps get the color when the journal can’t be read');
        assert([gtkTheme(), iconTheme()].join() === beforeFailure, 'and the answer to it is undone');
        readers.write(reachState, savedJournal);
        await syncReach(yaru, 'slate', null, {skip: true}, announcement('blue', 4));
        assert(portalColor === 3, 'a dropped apply sends no color');
        settingsBus.clock += 2000000;
        // Stopping the portal announces the accent in use, here before the restore and without an accent write.
        settingsBus.open = false;
        await syncReach(yaru, null);
        yaru.set_string('icon-theme', 'Yaru-custom');
        await syncReach(yaru, 'red');
        settingsBus.open = true;
        expectSettingsAnswer(yaru, 'red');
        settingsAnswers('Yaru-red')();
        await write(null, () => {
            assert(iconTheme() === 'Yaru-custom' && gtkTheme() === 'Yaru-dark', 'the themes from before the stop are put back');
            settingsAnswers('Yaru-red')();
        });
        assert(iconTheme() === 'Yaru-custom' && gtkTheme() === 'Yaru-dark' && !reachState.query_exists(null),
            'the answer to a stopped portal is undone');
        await syncReach(yaru, 'red');
        await syncReach(yaru, null);
        assert(!settingsBus.waits.length && !reachState.query_exists(null), 'a stop is waited for once');

        // The stop after an ended apply: either one's answer can still come.
        for (const answer of ['Yaru-blue', 'Yaru-sage']) {
            await write('teal');
            await ended('blue');
            expectSettingsAnswer(yaru, 'slate');
            await write(null, settingsAnswers(answer));
            assert(iconTheme() === 'Yaru-custom' && gtkTheme() === 'Yaru-dark' && !reachState.query_exists(null),
                `${answer} after an ended apply and a stopped portal is undone`);
        }

        // A set picked during the apply's wait is newer than what that apply journaled.
        yaru.set_string('icon-theme', 'Yaru-wartybrown');
        await write('teal');
        await queue._queueAppReach('blue');
        yaru.set_string('icon-theme', 'Yaru-custom');
        endApplyWaits();
        await queue.whenIdle();
        expectSettingsAnswer(yaru, 'blue');
        settingsAnswers('Yaru-blue')();
        await write(null);
        assert(iconTheme() === 'Yaru-custom' && gtkTheme() === 'Yaru-dark' && !reachState.query_exists(null),
            'a set picked before the portal stopped survives the answer to the ended apply');
        // The portal stops during an icon reload flip: the set the flip puts back is the one to keep.
        await syncReach(yaru, 'red');
        const flip = async () => {
            const iconFlip = new ReachIconThemeReload(yaru, reachStSettings);
            assert(await iconFlip.start(() => true, () => {}) && iconTheme() === RELOAD_ICON_THEME, 'the icon reload flips');
            return iconFlip;
        };
        let flipped = await flip();
        expectSettingsAnswer(yaru, 'red');
        flipped.cancel();
        settingsAnswers('Yaru-red')();
        await write(null);
        assert(iconTheme() === 'Yaru-custom' && gtkTheme() === 'Yaru-dark' && !reachState.query_exists(null),
            'the set behind a reload flip survives the answer to a stopped portal');
        // The restore reads the themes during the flip of an unset key: it stays unset.
        yaru.reset('icon-theme');
        await syncReach(yaru, 'red');
        yaru.reset('icon-theme');
        flipped = await flip();
        expectSettingsAnswer(yaru, 'red');
        await write(null, () => {
            flipped.cancel();
            settingsAnswers('Yaru-red')();
        });
        assert(yaru.get_user_value('icon-theme') === null && !reachState.query_exists(null),
            'an unset icon theme stays unset through a reload flip and an answer');
        // The stop saw another style than the apply it ended: the record for the style in use still counts.
        yaru.set_string('icon-theme', 'Yaru-custom');
        await write('teal');
        yaru.set_string('color-scheme', 'prefer-dark');
        expectSettingsAnswer(yaru, 'teal');
        yaru.reset('color-scheme');
        await ended('red');
        await write(null, settingsAnswers('Yaru-red'));
        assert(iconTheme() === 'Yaru-custom' && gtkTheme() === 'Yaru-dark' && !reachState.query_exists(null),
            'a stop under another style doesn’t drop the answer to the ended apply');
        // A stop longer ago than Settings needs: an answer that is there is undone, without a wait.
        await syncReach(yaru, 'red');
        expectSettingsAnswer(yaru, 'red');
        settingsAnswers('Yaru-red')();
        settingsBus.clock += 2000000;
        let expired = false;
        syncReach(yaru, null).then(() => (expired = true));
        await until(() => expired || settingsBus.waits.length);
        assert(expired && iconTheme() === 'Yaru-custom' && gtkTheme() === 'Yaru-dark' && !reachState.query_exists(null),
            'an old stop is reconciled without a wait');
        // With an accent of its own to restore, that write doesn't expect the old answer any more.
        await syncReach(yaru, null);
        await write('blue');
        expectSettingsAnswer(yaru, 'blue');
        settingsBus.clock += 2000000;
        await write(null, () => {
            assert(journal().answer.accents.join() === 'red', 'an expired stop isn’t journaled as a pending answer');
            yaru.set_string('icon-theme', 'Yaru-blue');
        });
        assert(iconTheme() === 'Yaru-blue' && !reachState.query_exists(null), 'a theme picked after an expired stop is kept');
        yaru.set_string('icon-theme', 'Yaru-custom');
        // Only a stop is due: the wait is what is left of its time, and none when the bus answers too late.
        await syncReach(yaru, 'red');
        expectSettingsAnswer(yaru, 'red');
        settingsBus.clock += 1000000;
        const shortWait = syncReach(yaru, null);
        await until(() => settingsBus.waits.length === 1);
        assert(settingsBus.waits[0].ms <= 500, 'the wait for a stopped portal ends with its time');
        await endWait();
        await shortWait;
        await syncReach(yaru, 'red');
        expectSettingsAnswer(yaru, 'red');
        settingsBus.onAsk = () => {
            settingsBus.onAsk = null;
            settingsBus.clock += 2000000;
        };
        let late = false;
        syncReach(yaru, null).then(() => (late = true));
        await until(() => late || settingsBus.waits.length);
        assert(late && !reachState.query_exists(null), 'a stop that expires during the bus question isn’t waited for');
        // The same with an accent to restore: only that accent is expected.
        yaru.set_string('icon-theme', 'Yaru-custom');
        await write('blue');
        expectSettingsAnswer(yaru, 'blue');
        settingsBus.onAsk = () => {
            settingsBus.onAsk = null;
            settingsBus.clock += 2000000;
        };
        await write(null, () => {
            assert(journal().answer.accents.join() === 'red', 'a stop that expires during the bus question is dropped');
            yaru.set_string('icon-theme', 'Yaru-blue');
        });
        assert(iconTheme() === 'Yaru-blue' && !reachState.query_exists(null), 'and a theme picked after it is kept');
        // A Flatpak conflict in a restore that settled an expired stop: the retry doesn't settle it again.
        yaru.set_string('icon-theme', 'Yaru-custom');
        await write('blue');
        readers.write(reachFile, `${reachRead(reachFile)}\n[Environment]\nA=1\n`);
        expectSettingsAnswer(yaru, 'blue');
        settingsBus.clock += 2000000;
        holdReach = true;
        restore = syncReach(yaru, null);
        await until(() => heldReach.length === 1);
        readers.write(reachFile, `${reachRead(reachFile)}B=2\n`);
        holdReach = false;
        heldReach.shift().resolve();
        await until(() => settingsBus.waits.length === 1);
        yaru.set_string('icon-theme', 'Yaru-blue');
        await endWait();
        await restore;
        assert(iconTheme() === 'Yaru-blue' && !reachState.query_exists(null),
            'a theme picked after an expired stop survives the retry after a Flatpak conflict');
        readers.write(reachFile, null);
        // An apply ended late in its wait: its answer gets the full time from there, one it only waited for doesn't.
        yaru.set_string('icon-theme', 'Yaru-custom');
        await write('blue');
        for (const [accent, least, most] of [['red', 1400, 1500], ['red', 1, 600]]) {
            await queue._queueAppReach(accent);
            settingsBus.clock += least === 1 ? 1000000 : 1400000;
            endApplyWaits();
            await queue.whenIdle();
            const next = queue._queueAppReach('red');
            await until(() => settingsBus.waits.length === 1);
            const {ms} = settingsBus.waits[0];
            assert(ms >= least && ms <= most, `the wait after an ended apply is ${ms} ms`);
            if (least === 1)
                await endWait();
            else
                endApplyWaits();
            await next;
            await queue.whenIdle();
        }
        await syncReach(yaru, null);
        // Two ended applies: the second one's new time doesn't extend the first one's.
        yaru.set_string('icon-theme', 'Yaru-custom');
        await write('teal');
        await ended('blue');
        settingsBus.clock += 1000000;
        await ended('red');
        settingsBus.clock += 1000000;
        await write(null, () => {
            assert(journal().answer.accents.join() === 'red', 'the first ended apply isn’t expected any more');
            yaru.set_string('icon-theme', 'Yaru-blue');
        });
        assert(iconTheme() === 'Yaru-blue' && !reachState.query_exists(null), 'a theme of the first ended apply can be picked');
        // An expired stop is settled before the Flatpak files are read: a theme picked during that stays.
        yaru.set_string('icon-theme', 'Adwaita');
        await write('blue');
        expectSettingsAnswer(yaru, 'red');
        settingsBus.clock += 2000000;
        const loadReach = Object.getOwnPropertyDescriptor(Gio.File.prototype, 'load_contents_async');
        let picked = false;
        Gio.File.prototype.load_contents_async = function (...args) {
            if (this.equal(reachFile) && !picked) {
                picked = true;
                yaru.set_string('icon-theme', 'Yaru-red');
            }
            loadReach.value.apply(this, args);
        };
        try {
            await syncReach(yaru, 'blue');
        } finally {
            Object.defineProperty(Gio.File.prototype, 'load_contents_async', loadReach);
        }
        assert(picked && journal().iconTheme?.original === 'Yaru-red', 'a theme picked while the Flatpak files are read is the user’s');
        await write(null);
        // The same accent, over in the ended apply's record and still due in the stop's.
        yaru.set_string('icon-theme', 'Adwaita');
        await write('teal');
        await ended('red');
        settingsBus.clock += 1000000;
        expectSettingsAnswer(yaru, 'red');
        settingsBus.clock += 1000000;
        await write(null, settingsAnswers('Yaru-red'));
        assert(iconTheme() === 'Adwaita' && gtkTheme() === 'Yaru-dark' && !reachState.query_exists(null),
            'an accent that is over in one record is still due in the other');
        // Due in both: the wait is for the later one.
        yaru.set_string('accent-color', 'red');
        await write('teal');
        await ended('red');
        settingsBus.clock += 1000000;
        expectSettingsAnswer(yaru, 'red');
        const both = syncReach(yaru, null);
        await until(() => settingsBus.waits.length === 1);
        assert(settingsBus.waits[0].ms > 1400, 'an accent in both records is due until the later time');
        await endWait();
        await both;
        // Without a journal (it couldn't be written) the answer to a stopped portal is undone too, also after its time.
        for (const age of [0, 2000000]) {
            expectSettingsAnswer(yaru, 'red');
            settingsAnswers('Yaru-red')();
            settingsBus.clock += age;
            if (age)
                await syncReach(yaru, null);
            else
                await write(null);
            assert(iconTheme() === 'Adwaita' && gtkTheme() === 'Yaru-dark' && !reachState.query_exists(null),
                'a stopped portal without a journal is settled');
        }
        // An undo that fails there is journaled for the next write.
        expectSettingsAnswer(yaru, 'red');
        settingsAnswers('Yaru-red')();
        settingsBus.clock += 2000000;
        yaru.set_string = (key, value) => value === 'Adwaita' ? false : setString.call(yaru, key, value);
        let undone = true;
        try {
            await syncReach(yaru, null).catch(() => (undone = false));
        } finally {
            delete yaru.set_string;
        }
        assert(!undone && iconTheme() === 'Yaru-red' && journal().undo['icon-theme'].to === 'Adwaita', 'a failed undo is journaled');
        await syncReach(yaru, null);
        assert(iconTheme() === 'Adwaita' && !reachState.query_exists(null), 'and tried again');
        // The journal can't be written: the stop is settled in memory.
        expectSettingsAnswer(yaru, 'red');
        const replaceJournal = Gio.File.prototype.replace_contents_bytes_async;
        let refused = 0;
        Gio.File.prototype.replace_contents_bytes_async = function (...args) {
            if (this.get_basename() === 'flatpak-override.json' && ++refused)
                throw new GLib.Error(Gio.io_error_quark(), Gio.IOErrorEnum.NO_SPACE, 'injected full disk');
            replaceJournal.apply(this, args);
        };
        let full = null;
        try {
            await write(null, settingsAnswers('Yaru-red')).catch(e => (full = e));
        } finally {
            Gio.File.prototype.replace_contents_bytes_async = replaceJournal;
        }
        assert(refused && full && iconTheme() === 'Adwaita' && gtkTheme() === 'Yaru-dark',
            'a stopped portal is settled when the journal can’t be written');
        setString.call(yaru, 'icon-theme', 'Yaru-red');
        await syncReach(yaru, null);
        assert(iconTheme() === 'Yaru-red' && !settingsBus.waits.length, 'and forgotten: its theme can be picked');
        yaru.set_string('icon-theme', 'Adwaita');
        // A failed apply lets its caller go on before it waits, and one that is ended leaves the answer to the restore.
        readers.write(reachState, 'not a journal');
        await queue._queueAppReach('blue', announcement('teal', 11));
        assert(settingsBus.waits.length === 1, 'the caller of a failed apply doesn’t sit out its wait');
        readers.write(reachState, null);
        queue._queueAppReach(null);
        await until(() => settingsBus.waits.length === 1 && portalColor === 11);
        settingsAnswers('Yaru-prussiangreen')();
        await endWait();
        await queue.whenIdle();
        assert(iconTheme() === 'Adwaita' && gtkTheme() === 'Yaru-dark' && !reachState.query_exists(null),
            'the restore behind a failed apply undoes the answer to its color');
        // The same over an existing journal, which stays for the next restore. The stop can be long over too.
        for (const over of [false, true]) {
            await write('blue');
            const before = reachRead(reachState);
            expectSettingsAnswer(yaru, 'red');
            if (over) {
                settingsAnswers('Yaru-red')();
                settingsBus.clock += 2000000;
                readers.write(reachState, 'not a journal');
            }
            full = null;
            Gio.File.prototype.replace_contents_bytes_async = function (...args) {
                if (this.get_basename() === 'flatpak-override.json')
                    throw new GLib.Error(Gio.io_error_quark(), Gio.IOErrorEnum.NO_SPACE, 'injected full disk');
                replaceJournal.apply(this, args);
            };
            try {
                const failing = over ? syncReach(yaru, null) : write(null, settingsAnswers('Yaru-red'));
                if (over)
                    await Promise.race([failing.catch(() => {}), until(() => settingsBus.waits.length === 1)]);
                if (settingsBus.waits.length)
                    await endWait();
                await failing.catch(e => (full = e));
            } finally {
                Gio.File.prototype.replace_contents_bytes_async = replaceJournal;
            }
            assert(full && iconTheme() === 'Adwaita' && gtkTheme() === 'Yaru-dark',
                `a failed restore reports its error and settles the stop (${over ? 'over' : 'due'})`);
            readers.write(reachState, before);
            await write(null);
            assert(!reachState.query_exists(null) && iconTheme() === 'Adwaita' && gtkTheme() === 'Yaru-dark',
                'the next restore finishes from the journal');
        }
        // A failed restore: over accents are settled first, a theme picked during the journal read stays, and each
        // accent is waited for until its own time.
        readers.write(reachState, 'not a journal');
        expectSettingsAnswer(yaru, 'red');
        settingsBus.clock += 2000000;
        const loadBroken = Object.getOwnPropertyDescriptor(Gio.File.prototype, 'load_contents_async');
        Gio.File.prototype.load_contents_async = function (...args) {
            if (this.equal(reachState))
                yaru.set_string('icon-theme', 'Yaru-red');
            loadBroken.value.apply(this, args);
        };
        try {
            await syncReach(yaru, null).catch(() => {});
        } finally {
            Object.defineProperty(Gio.File.prototype, 'load_contents_async', loadBroken);
        }
        assert(iconTheme() === 'Yaru-red' && !settingsBus.waits.length, 'a failed restore keeps a theme picked during its read');
        yaru.set_string('icon-theme', 'Adwaita');
        expectSettingsAnswer(yaru, 'blue');
        settingsBus.clock += 1000000;
        expectSettingsAnswer(yaru, 'red');
        const failingRestore = syncReach(yaru, null).catch(() => {});
        await until(() => settingsBus.waits.length === 1);
        assert(settingsBus.waits[0].ms <= 500, 'a failed restore waits for each accent’s own time');
        await endWait();
        await until(() => settingsBus.waits.length === 1);
        yaru.set_string('icon-theme', 'Yaru-blue');
        await endWait();
        await failingRestore;
        assert(iconTheme() === 'Yaru-blue', 'and then lets its theme be picked');
        // An undo that fails there is kept in memory, then journaled or done by the next write.
        const refuseAdwaita = () => {
            yaru.set_string = (key, value) => value === 'Adwaita' ? false : setString.call(yaru, key, value);
        };
        for (const journalFirst of [false, true]) {
            yaru.set_string('icon-theme', 'Adwaita');
            readers.write(reachState, 'not a journal');
            expectSettingsAnswer(yaru, 'red');
            refuseAdwaita();
            await write(null, settingsAnswers('Yaru-red')).catch(() => {});
            readers.write(reachState, null);
            if (journalFirst) {
                await syncReach(yaru, null).catch(() => {});
                assert(journal().undo['icon-theme'].to === 'Adwaita', 'a failed undo is journaled once that works');
            }
            delete yaru.set_string;
            assert(iconTheme() === 'Yaru-red', 'the undo failed');
            await syncReach(yaru, null);
            assert(iconTheme() === 'Adwaita' && !reachState.query_exists(null), 'a failed undo is done by the next write');
            yaru.set_string('icon-theme', 'Yaru-red');
            await syncReach(yaru, null);
            assert(iconTheme() === 'Yaru-red', 'and only once');
        }
        // The accent is refused after the portal color was sent, and then the journal can't be written either.
        yaru.set_string('icon-theme', 'Adwaita');
        let refusing = false;
        yaru.set_string = (key, value) => key === 'accent-color' ? !(refusing = true) : setString.call(yaru, key, value);
        Gio.File.prototype.replace_contents_bytes_async = function (...args) {
            if (refusing && this.get_basename() === 'flatpak-override.json')
                throw new GLib.Error(Gio.io_error_quark(), Gio.IOErrorEnum.NO_SPACE, 'injected full disk');
            replaceJournal.apply(this, args);
        };
        try {
            const refusedApply = syncReach(yaru, 'blue', null, null, announcement('teal', 12)).catch(() => {});
            await until(() => settingsBus.waits.length === 1);
            settingsAnswers('Yaru-prussiangreen')();
            await endWait();
            await refusedApply;
        } finally {
            delete yaru.set_string;
            Gio.File.prototype.replace_contents_bytes_async = replaceJournal;
        }
        assert(refusing && iconTheme() === 'Adwaita' && gtkTheme() === 'Yaru-dark',
            'the answer to a sent color is undone when the journal can’t be written');
        await syncReach(yaru, null);
        await until(() => !settingsBus.waits.length);
        // The same with the undo refused as well: the next apply starts from the themes before both.
        yaru.set_string('icon-theme', 'Yaru-wartybrown');
        refusing = false;
        yaru.set_string = (key, value) => key === 'accent-color' ? !(refusing = true) :
            value === 'Yaru-wartybrown' ? false : setString.call(yaru, key, value);
        Gio.File.prototype.replace_contents_bytes_async = function (...args) {
            if (refusing && this.get_basename() === 'flatpak-override.json')
                throw new GLib.Error(Gio.io_error_quark(), Gio.IOErrorEnum.NO_SPACE, 'injected full disk');
            replaceJournal.apply(this, args);
        };
        try {
            const refusedApply = syncReach(yaru, 'blue', null, null, announcement('teal', 13)).catch(() => {});
            await until(() => settingsBus.waits.length === 1);
            settingsAnswers('Yaru-prussiangreen')();
            await endWait();
            await refusedApply;
        } finally {
            delete yaru.set_string;
            Gio.File.prototype.replace_contents_bytes_async = replaceJournal;
        }
        assert(iconTheme() === 'Yaru-prussiangreen', 'the undo was refused');
        yaru.set_string = (key, value) => key === 'accent-color' ? false : setString.call(yaru, key, value);
        try {
            await write('blue').catch(() => {});
        } finally {
            delete yaru.set_string;
        }
        assert(iconTheme() === 'Yaru-wartybrown', 'an apply that is refused again leaves the theme from before both');
        await syncReach(yaru, 'red');
        assert(iconTheme() === 'Yaru-red' && journal().iconTheme.original === 'Yaru-wartybrown' && !journal().undo,
            'the next apply does the undo and doesn’t use the refused accent’s theme');
        await syncReach(yaru, null);
        assert(iconTheme() === 'Yaru-wartybrown' && !reachState.query_exists(null), 'and the original comes back');
        // Two failures in a row: the second record starts from what the first undo was for, journaled or not.
        for (const journaledUndo of [false, true]) {
            yaru.set_string('icon-theme', 'Adwaita');
            const broken = () => readers.write(reachState, 'not a journal');
            const works = () => readers.write(reachState, null);
            broken();
            expectSettingsAnswer(yaru, 'red');
            // Only Settings can write the icon theme.
            let answering = false;
            yaru.set_string = (key, value) => key === 'icon-theme' && !answering ? false : setString.call(yaru, key, value);
            const answers = theme => () => {
                answering = true;
                settingsAnswers(theme)();
                answering = false;
            };
            await write(null, answers('Yaru-red')).catch(() => {});
            if (journaledUndo) {
                works();
                await syncReach(yaru, null).catch(() => {});
                assert(journal().undo, 'the first undo is journaled');
            }
            expectSettingsAnswer(yaru, 'blue');
            // Journaled: the answer is there before the write reads the journal.
            if (journaledUndo)
                answers('Yaru-blue')();
            await write(null, answers('Yaru-blue')).catch(() => {});
            assert(iconTheme() === 'Yaru-blue', 'both undos were refused');
            delete yaru.set_string;
            if (!journaledUndo)
                works();
            await syncReach(yaru, null);
            assert(iconTheme() === 'Adwaita' && !reachState.query_exists(null), 'two failed undos still lead to the first theme');
        }
        // An accent that was over before a failed apply doesn't make its theme an answer to the new color.
        readers.write(reachState, 'not a journal');
        expectSettingsAnswer(yaru, 'blue');
        settingsBus.clock += 2000000;
        Gio.File.prototype.load_contents_async = function (...args) {
            if (this.equal(reachState))
                yaru.set_string('icon-theme', 'Yaru-blue');
            loadBroken.value.apply(this, args);
        };
        try {
            const failingApply = syncReach(yaru, 'blue', null, null, announcement('teal', 14)).catch(() => {});
            await until(() => settingsBus.waits.length === 1);
            settingsAnswers('Yaru-prussiangreen')();
            await endWait();
            await failingApply;
        } finally {
            Object.defineProperty(Gio.File.prototype, 'load_contents_async', loadBroken);
        }
        assert(iconTheme() === 'Yaru-blue' && gtkTheme() === 'Yaru-dark', 'the pick comes back after the answer to the new color');
        readers.write(reachState, null);
        // The Flatpak entries leave the journal before the wait.
        yaru.set_string('icon-theme', 'Adwaita');
        await write('blue');
        await write(null, () => assert(!journal().added.length && !reachFile.query_exists(null) && journal().answer,
            'a sign-out during the wait leaves no Flatpak entries journaled'));
        // A sign-out during a restore's wait: the next restore has only Settings' answer left to undo.
        yaru.set_string('icon-theme', 'Yaru-wartybrown');
        await write('blue');
        let interrupted = null;
        await write(null, () => (interrupted = reachRead(reachState)));
        yaru.set_string('icon-theme', 'Yaru-purple');
        setString.call(yaru, 'accent-color', 'purple');
        readers.write(reachState, interrupted);
        await syncReach(yaru, null);
        assert(iconTheme() === 'Yaru-purple' && yaru.get_string('accent-color') === 'purple' && !reachState.query_exists(null),
            'a theme and an accent picked after an interrupted restore stay');
        setString.call(yaru, 'accent-color', 'red');
        yaru.set_string('icon-theme', 'Yaru-wartybrown');
        await syncReach(yaru, 'red');
        setString.call(yaru, 'accent-color', 'blue');
        await write(null, () => (interrupted = reachRead(reachState)));
        settingsAnswers('Yaru-red')();
        readers.write(reachState, interrupted);
        await syncReach(yaru, null);
        assert(iconTheme() === 'Yaru-wartybrown' && gtkTheme() === 'Yaru-dark' && !reachState.query_exists(null),
            'and the answer to an interrupted restore is undone');
        // The journal can't be deleted: what stays has nothing left to restore or to undo.
        await write('blue');
        const deleteJournal = Object.getOwnPropertyDescriptor(Gio.File.prototype, 'delete_async');
        Gio.File.prototype.delete_async = function (...args) {
            if (this.equal(reachState))
                throw new GLib.Error(Gio.io_error_quark(), Gio.IOErrorEnum.PERMISSION_DENIED, 'injected delete failure');
            deleteJournal.value.apply(this, args);
        };
        let undeleted = null;
        try {
            await write(null).catch(e => (undeleted = e));
        } finally {
            Object.defineProperty(Gio.File.prototype, 'delete_async', deleteJournal);
        }
        assert(undeleted && reachState.query_exists(null) && !journal().answer, 'a journal that can’t be deleted is reported');
        yaru.set_string('icon-theme', 'Yaru-red');
        await syncReach(yaru, null);
        assert(iconTheme() === 'Yaru-red' && !reachState.query_exists(null), 'and the next restore changes nothing');
        // A journaled undo, then one that fails while the journal can't be read: together they lead to the first theme.
        yaru.set_string('icon-theme', 'Adwaita');
        {
            let answering = false;
            yaru.set_string = (key, value) => key === 'icon-theme' && !answering ? false : setString.call(yaru, key, value);
            const answers = theme => () => {
                answering = true;
                settingsAnswers(theme)();
                answering = false;
            };
            expectSettingsAnswer(yaru, 'red');
            await write(null, answers('Yaru-red')).catch(() => {});
            const durable = reachRead(reachState);
            assert(journal().undo['icon-theme'].to === 'Adwaita', 'the first undo is journaled');
            readers.write(reachState, 'not a journal');
            expectSettingsAnswer(yaru, 'blue');
            await write(null, answers('Yaru-blue')).catch(() => {});
            readers.write(reachState, durable);
            delete yaru.set_string;
        }
        await syncReach(yaru, null);
        assert(iconTheme() === 'Adwaita' && !reachState.query_exists(null), 'a newer undo continues the journaled one');
        // A newer undo that doesn't end where the journaled one starts: the older one is out of date and isn't followed.
        yaru.set_string('icon-theme', 'Adwaita');
        {
            let answering = false;
            yaru.set_string = (key, value) => key === 'icon-theme' && !answering ? false : setString.call(yaru, key, value);
            const answers = theme => () => {
                answering = true;
                settingsAnswers(theme)();
                answering = false;
            };
            expectSettingsAnswer(yaru, 'red');
            await write(null, answers('Yaru-red')).catch(() => {});
            const durable = reachRead(reachState);
            setString.call(yaru, 'icon-theme', 'Yaru-olive');
            readers.write(reachState, 'not a journal');
            expectSettingsAnswer(yaru, 'blue');
            await write(null, answers('Yaru-blue')).catch(() => {});
            readers.write(reachState, durable);
            delete yaru.set_string;
            yaru.set_string('icon-theme', 'Yaru-red');
            expectSettingsAnswer(yaru, 'purple');
            settingsAnswers('Yaru-purple')();
            await write(null);
        }
        assert(iconTheme() === 'Yaru-red' && !reachState.query_exists(null), 'an unrelated older undo doesn’t replace a later pick');
        yaru.set_string('icon-theme', 'Adwaita');
        // A third answer, to a stop recorded between the two: its target goes through both undos.
        {
            let answering = false;
            yaru.set_string = (key, value) => key === 'icon-theme' && !answering ? false : setString.call(yaru, key, value);
            const answers = theme => () => {
                answering = true;
                settingsAnswers(theme)();
                answering = false;
            };
            expectSettingsAnswer(yaru, 'red');
            await write(null, answers('Yaru-red')).catch(() => {});
            const durable = reachRead(reachState);
            readers.write(reachState, 'not a journal');
            expectSettingsAnswer(yaru, 'blue');
            const second = write(null, () => {
                expectSettingsAnswer(yaru, 'purple');
                answers('Yaru-blue')();
            }).catch(() => {});
            await second;
            readers.write(reachState, durable);
            answers('Yaru-purple')();
            delete yaru.set_string;
        }
        if (settingsBus.waits.length)
            await endWait();
        const third = syncReach(yaru, null);
        await Promise.race([third, until(() => settingsBus.waits.length === 1)]);
        if (settingsBus.waits.length)
            await endWait();
        await third;
        assert(iconTheme() === 'Adwaita' && !reachState.query_exists(null), 'a record made between two undos leads to the first theme');
        // The disk fills up before a restore's wait: the journal from before the restore stays.
        yaru.set_string('icon-theme', 'Yaru-wartybrown');
        await write('blue');
        let restoring = false;
        let fullDisk = null;
        yaru.set_string = (key, value) => (restoring ||= key === 'accent-color') && false || setString.call(yaru, key, value);
        Gio.File.prototype.replace_contents_bytes_async = function (...args) {
            if (restoring && this.get_basename() === 'flatpak-override.json')
                throw new GLib.Error(Gio.io_error_quark(), Gio.IOErrorEnum.NO_SPACE, 'injected full disk');
            replaceJournal.apply(this, args);
        };
        try {
            await write(null, () => {
                fullDisk = reachRead(reachState);
                assert(restoring && JSON.parse(fullDisk).answer, 'a full disk leaves the journaled answer during the wait');
                settingsAnswers('Yaru-red')();
            });
        } finally {
            delete yaru.set_string;
            Gio.File.prototype.replace_contents_bytes_async = replaceJournal;
        }
        assert(iconTheme() === 'Yaru-wartybrown' && gtkTheme() === 'Yaru-dark' && !reachState.query_exists(null),
            'and the answer is still undone');
        // A sign-out during that wait: the next sign-in undoes the answer, or leaves what was picked after the restore.
        settingsAnswers('Yaru-red')();
        readers.write(reachState, fullDisk);
        await syncReach(yaru, null);
        assert(iconTheme() === 'Yaru-wartybrown' && gtkTheme() === 'Yaru-dark' && !reachState.query_exists(null),
            'the answer is undone from the journal a full disk left');
        yaru.set_string('icon-theme', 'Yaru-purple');
        setString.call(yaru, 'accent-color', 'purple');
        readers.write(reachState, fullDisk);
        await syncReach(yaru, null);
        assert(iconTheme() === 'Yaru-purple' && yaru.get_string('accent-color') === 'purple' && !reachState.query_exists(null),
            'and what was picked after that restore stays');
        yaru.set_string('icon-theme', 'Yaru-wartybrown');
        setString.call(yaru, 'accent-color', 'red');
        // A theme that couldn't be restored before the wait, but was by undoing the answer, is restored.
        await write('blue');
        let blocked = true;
        yaru.set_string = (key, value) => key === 'icon-theme' && blocked ? false : setString.call(yaru, key, value);
        try {
            await write(null, () => {
                blocked = false;
                settingsAnswers('Yaru-red')();
            }).catch(() => {});
        } finally {
            delete yaru.set_string;
        }
        assert(iconTheme() === 'Yaru-wartybrown' && !journal().iconTheme, 'a theme restored during the wait leaves the journal');
        yaru.set_string('icon-theme', 'Yaru-purple');
        await syncReach(yaru, null);
        assert(iconTheme() === 'Yaru-purple' && !reachState.query_exists(null), 'and a later pick stays');
        yaru.set_string('icon-theme', 'Adwaita');
        // The same with a second answer still due: what is picked during its wait stays after a sign-out there.
        setString.call(yaru, 'accent-color', 'red');
        yaru.set_string('icon-theme', 'Yaru-wartybrown');
        await write('blue');
        setString.call(yaru, 'accent-color', 'red');
        expectSettingsAnswer(yaru, 'red');
        settingsBus.clock += 900000;
        expectSettingsAnswer(yaru, 'purple');
        blocked = true;
        yaru.set_string = (key, value) => key === 'icon-theme' && blocked ? false : setString.call(yaru, key, value);
        const twice = syncReach(yaru, null).catch(() => {});
        await until(() => settingsBus.waits.length === 1);
        blocked = false;
        settingsAnswers('Yaru-red')();
        settingsBus.waits.shift()();
        await until(() => settingsBus.waits.length === 1);
        delete yaru.set_string;
        assert(iconTheme() === 'Yaru-wartybrown', 'the first answer’s undo restores the theme');
        yaru.set_string('icon-theme', 'Yaru-olive');
        const second = reachRead(reachState);
        settingsBus.waits.shift()();
        await twice;
        readers.write(reachState, second);
        await syncReach(yaru, null);
        assert(iconTheme() === 'Yaru-olive' && !reachState.query_exists(null), 'a pick during the second wait stays');
        yaru.set_string('icon-theme', 'Adwaita');
        // Shell exits before dconf has stored a restore: the journal is still there, and the next sign-in restores again.
        settingsBus.open = false;
        setString.call(yaru, 'accent-color', 'red');
        yaru.set_string('icon-theme', 'Yaru-wartybrown');
        await syncReach(yaru, 'blue');
        settingsBus.held = true;
        let went = false;
        const storing = syncReach(yaru, null, () => (went = true));
        await until(() => settingsBus.waits.length === 1);
        const unstored = reachRead(reachState);
        assert(went && iconTheme() === 'Yaru-wartybrown' && JSON.parse(unstored).iconTheme.original === 'Yaru-wartybrown' &&
            JSON.parse(unstored).accent === 'red', 'a restore keeps its journal until dconf has stored it, and the caller goes on');
        storeHeld();
        await storing;
        assert(!reachState.query_exists(null), 'the journal goes once the restore is stored');
        for (const next of [null, 'blue']) {
            setString.call(yaru, 'accent-color', 'red');
            yaru.set_string('icon-theme', 'Yaru-blue');
            readers.write(reachState, unstored);
            await syncReach(yaru, next);
            if (next)
                await syncReach(yaru, null);
            assert(iconTheme() === 'Yaru-wartybrown' && yaru.get_string('accent-color') === 'red' &&
                !reachState.query_exists(null), `a theme restore lost in a sign-out is made up for (${next})`);
        }
        // Only the accent is restored: that has to be stored too.
        yaru.set_string('icon-theme', 'Adwaita');
        yaru.set_string('gtk-theme', 'Adwaita');
        await syncReach(yaru, 'blue');
        settingsBus.markers = 0;
        await syncReach(yaru, null);
        assert(settingsBus.markers === 1 && !reachState.query_exists(null), 'a restored accent is waited for');
        yaru.set_string('gtk-theme', 'Yaru-dark');
        yaru.set_string('icon-theme', 'Yaru-wartybrown');
        // dconf doesn't answer at all: the wait ends, the journal stays for the next write.
        await syncReach(yaru, 'blue');
        settingsBus.held = true;
        let stuck = null;
        const dead = syncReach(yaru, null).catch(e => (stuck = e));
        await until(() => settingsBus.waits.length === 1);
        assert(settingsBus.waits[0].ms === 1000, 'dconf gets a second');
        settingsBus.waits.shift()();
        await dead;
        assert(stuck && journal().iconTheme && journal().accent === 'red', 'a restore that dconf doesn’t store stays journaled');
        // Nor does a second try lose it, and the journal still tells what is stored.
        const again = syncReach(yaru, null).catch(e => e.message);
        for (const what of ['for the first restore', 'for the second']) {
            await until(() => settingsBus.waits.length === 1, what);
            settingsBus.waits.shift()();
        }
        assert(await again && journal().iconTheme?.original === 'Yaru-wartybrown' && journal().accent === 'red' &&
            journal().from.accent === 'blue' && journal().from['icon-theme'] === 'Yaru-blue', 'also after a second restore');
        storeHeld();
        await syncReach(yaru, null);
        assert(iconTheme() === 'Yaru-wartybrown' && !reachState.query_exists(null), 'the next restore ends it');
        // dconf has stored it only after the write ended: a later pick stays.
        await syncReach(yaru, 'blue');
        settingsBus.held = true;
        const unseen = syncReach(yaru, null).catch(() => {});
        await until(() => settingsBus.waits.length === 1);
        settingsBus.waits.shift()();
        await unseen;
        storeHeld();
        yaru.set_string('icon-theme', 'Yaru-olive');
        await syncReach(yaru, null);
        assert(iconTheme() === 'Yaru-olive' && !reachState.query_exists(null), 'and what is picked after it stays');
        yaru.set_string('icon-theme', 'Yaru-wartybrown');
        settingsBus.open = true;
        // dconf rejects one of the writes and stores the next: that original stays journaled.
        settingsBus.open = false;
        for (const [key, rejected, original] of [['accent-color', 'blue', 'red'], ['icon-theme', 'Yaru-blue', 'Yaru-wartybrown']]) {
            await syncReach(yaru, 'blue');
            settingsBus.held = true;
            const restoring = syncReach(yaru, null).then(() => null, e => e);
            await until(() => settingsBus.waits.length === 1);
            setString.call(yaru, key, rejected);
            storeHeld();
            assert(await restoring && (key === 'accent-color' ? journal().accent : journal().iconTheme.original) === original &&
                (key === 'accent-color' ? !journal().iconTheme : journal().accent === undefined),
            `a rejected ${key} stays journaled, and only that`);
            await syncReach(yaru, null);
            assert(yaru.get_string(key) === original && !reachState.query_exists(null), `the next restore writes the ${key} again`);
        }
        // dconf rejects the undo of an answer: that stays journaled too.
        settingsBus.open = true;
        await write('blue');
        const notUndone = syncReach(yaru, null).then(() => null, e => e);
        await until(() => settingsBus.waits.length === 1);
        settingsAnswers('Yaru-red')();
        settingsBus.held = true;
        settingsBus.waits.shift()();
        await until(() => settingsBus.waits.length === 1);
        settingsAnswers('Yaru-red')();
        storeHeld();
        assert(await notUndone && journal().undo['icon-theme'].to === 'Yaru-wartybrown' && journal().undo['gtk-theme'].to === 'Yaru-dark',
            'a rejected undo stays journaled');
        await syncReach(yaru, null);
        assert(restoresOriginal() && gtkTheme() === 'Yaru-dark', 'the next restore writes it again');
        settingsBus.open = false;
        // The reload alias goes only when dconf has stored the theme behind it.
        const aliasFile = reachDirectory.resolve_relative_path(`icons/${RELOAD_ICON_THEME}/index.theme`);
        readers.write(aliasFile, 'an alias');
        settingsBus.held = true;
        const removingAlias = removeReachAlias(yaru, storeMarker);
        await until(() => settingsBus.waits.length === 1);
        settingsBus.waits.shift()();
        await removingAlias;
        assert(aliasFile.query_exists(null), 'the alias file stays while the alias can still be selected on disk');
        storeHeld();
        await removeReachAlias(yaru, storeMarker);
        assert(!aliasFile.query_exists(null) && !aliasFile.get_parent().query_exists(null), 'and goes after that');
        settingsBus.open = true;
        // An undo made while the journal can't be read is kept in memory until it is stored: dconf can still reject it.
        for (const rejected of [true, false]) {
            readers.write(reachState, 'not a journal');
            expectSettingsAnswer(yaru, 'red');
            settingsBus.held = rejected;
            const undone = write(null, settingsAnswers('Yaru-red')).catch(() => {});
            if (rejected) {
                await until(() => settingsBus.waits[0]?.ms === 1000);
                settingsBus.waits.shift()();
            }
            await undone;
            assert(gtkTheme() === 'Yaru-dark', 'the answer is undone from memory');
            settingsAnswers('Yaru-red')();
            settingsBus.held = false;
            readers.write(reachState, null);
            await syncReach(yaru, null);
            assert(gtkTheme() === (rejected ? 'Yaru-dark' : 'Yaru-red'),
                rejected ? 'a rejected undo is written again' : 'a theme picked after a stored undo stays');
            yaru.set_string('gtk-theme', 'Yaru-dark');
            yaru.set_string('icon-theme', 'Yaru-wartybrown');
        }
        // The accent can't be restored and the answer to a portal stop is undone: that undo isn't taken for a pick.
        await write('blue');
        expectSettingsAnswer(yaru, 'purple');
        settingsAnswers('Yaru-purple')();
        yaru.set_string = (key, value) => key === 'accent-color' ? false : setString.call(yaru, key, value);
        try {
            await write(null).catch(() => {});
        } finally {
            delete yaru.set_string;
        }
        assert(iconTheme() === 'Yaru-blue' && journal().iconTheme.original === 'Yaru-wartybrown', 'a rejected restore keeps the original');
        await write(null);
        assert(restoresOriginal(), 'and the next restore brings it back');
        // Storing the restore is part of the 1500 ms Ubuntu Settings has from the accent write on.
        await write('blue');
        settingsBus.held = true;
        const reading = syncReach(yaru, null);
        await until(() => settingsBus.waits.length === 1);
        assert(settingsBus.waits[0].ms === 1000, 'the restore is stored before the wait');
        settingsBus.clock += 300000;
        storeHeld();
        await until(() => settingsBus.waits.length === 1);
        assert(settingsBus.waits[0].ms > 1000 && settingsBus.waits[0].ms <= 1200, 'and that takes its time from the wait');
        settingsBus.waits.shift()();
        await reading;
        assert(restoresOriginal(), 'the restore ends');
        // An apply that first writes an older undo again: its caller goes on only after the accent write.
        settingsBus.open = false;
        yaru.set_string('gtk-theme', 'Yaru-red');
        readers.write(reachState, JSON.stringify({added: [], undo: {'gtk-theme': {from: 'Yaru-red', to: 'Yaru-dark'}}}));
        let released = null;
        await syncReach(yaru, 'blue', () => (released ??= yaru.get_string('accent-color')));
        assert(released === 'blue' && gtkTheme() === 'Yaru-dark' && !journal().undo,
            'an apply that undoes something first holds its caller until the new accent is written');
        await syncReach(yaru, null);
        settingsBus.open = true;
        // The same for an undo: until it is stored, the journal has it. An ended apply leaves it to the restore behind it.
        await write('blue');
        settingsBus.held = true;
        await queue._queueAppReach('purple');
        settingsAnswers('Yaru-purple')();
        await endWait();
        await until(() => gtkTheme() === 'Yaru-dark' && settingsBus.waits[0]?.ms === 1000);
        assert(journal().answer.accents.includes('purple'), 'an undo keeps the answer until dconf has stored it');
        endApplyWaits();
        await queue.whenIdle();
        assert(!settingsBus.waits.length && journal().undo['gtk-theme'].to === 'Yaru-dark',
            'an ended apply doesn’t wait for that and journals the undo');
        const lostUndo = reachRead(reachState);
        const drain = async promise => {
            let over = false;
            promise.catch(() => {}).finally(() => (over = true));
            while (!over) {
                await until(() => over || settingsBus.waits.length === 1);
                settingsBus.waits.shift()?.();
            }
        };
        await drain(syncReach(yaru, null));
        assert(journal().undo['gtk-theme'].to === 'Yaru-dark', 'an undo that still isn’t stored stays journaled');
        storeHeld();
        await drain(syncReach(yaru, null));
        assert(!reachState.query_exists(null), 'and goes once it is');
        yaru.set_string('gtk-theme', 'Yaru-purple');
        readers.write(reachState, lostUndo);
        await syncReach(yaru, null);
        assert(gtkTheme() === 'Yaru-dark' && !reachState.query_exists(null), 'the next sign-in writes a lost undo again');
        await write('blue');
        await write('purple', settingsAnswers('Yaru-purple'));
        assert(!journal().answer && !journal().undo, 'a stored undo leaves the journal');
        await write(null);
        yaru.set_string('icon-theme', 'Adwaita');
        // A theme restore fails after the Flatpak cleanup: an entry the user adds again is theirs.
        yaru.set_string('icon-theme', 'Yaru-wartybrown');
        await write('blue');
        yaru.set_string = (key, value) => value === 'Yaru-wartybrown' ? false : setString.call(yaru, key, value);
        try {
            await write(null).catch(() => {});
        } finally {
            delete yaru.set_string;
        }
        assert(reachState.query_exists(null) && !journal().added.length && !reachFile.query_exists(null),
            'the Flatpak entries leave the journal once they are removed');
        const readded = '[Context]\nfilesystems=xdg-config/gtk-4.0:ro;\n';
        readers.write(reachFile, readded);
        await syncReach(yaru, null);
        assert(iconTheme() === 'Yaru-wartybrown' && reachRead(reachFile) === readded && !reachState.query_exists(null),
            'a Flatpak entry the user adds again stays');
        readers.write(reachFile, null);
        // A Flatpak conflict in a restore: its retry leaves a theme and an accent picked during the wait alone.
        yaru.set_string('icon-theme', 'Yaru-wartybrown');
        await write('blue');
        readers.write(reachFile, `${reachRead(reachFile)}\n[Environment]\nA=1\n`);
        holdReach = true;
        restore = syncReach(yaru, null);
        await until(() => heldReach.length === 1);
        readers.write(reachFile, `${reachRead(reachFile)}B=2\n`);
        holdReach = false;
        heldReach.shift().resolve();
        await until(() => settingsBus.waits.length === 1);
        yaru.set_string('icon-theme', 'Yaru-purple');
        setString.call(yaru, 'accent-color', 'purple');
        await endWait();
        await restore;
        assert(iconTheme() === 'Yaru-purple' && yaru.get_string('accent-color') === 'purple' && !reachState.query_exists(null),
            'a retried restore doesn’t repeat what is restored already');
        yaru.set_string('accent-color', 'red');
        yaru.set_string('icon-theme', 'Adwaita');
        readers.write(reachFile, null);
        // Two earlier answers with different times: each accent is settled at its own.
        expectSettingsAnswer(yaru, 'blue');
        settingsBus.clock += 1000000;
        expectSettingsAnswer(yaru, 'red');
        const two = syncReach(yaru, null);
        await until(() => settingsBus.waits.length === 1);
        assert(settingsBus.waits[0].ms <= 500, 'the first accent’s time is over first');
        settingsAnswers('Yaru-blue')();
        await endWait();
        await until(() => settingsBus.waits.length === 1);
        assert(iconTheme() === 'Adwaita' && gtkTheme() === 'Yaru-dark', 'its answer is undone then');
        assert(journal().answer.accents.join() === 'red', 'and a sign-out from here on leaves only the second accent');
        yaru.set_string('icon-theme', 'Yaru-blue');
        yaru.set_string('gtk-theme', 'Yaru-red');
        await endWait();
        await two;
        assert(iconTheme() === 'Yaru-blue' && gtkTheme() === 'Yaru-dark' && !reachState.query_exists(null),
            'its theme can be picked during the rest of the wait, and the other answer is undone');
        yaru.set_string('icon-theme', 'Adwaita');
        // The same from memory, while the journal can't be read.
        readers.write(reachState, 'not a journal');
        expectSettingsAnswer(yaru, 'blue');
        settingsBus.clock += 1000000;
        expectSettingsAnswer(yaru, 'red');
        const twoUnread = syncReach(yaru, null).catch(() => {});
        await until(() => settingsBus.waits.length === 1);
        settingsAnswers('Yaru-blue')();
        await endWait();
        await until(() => settingsBus.waits.length === 1);
        assert(iconTheme() === 'Adwaita', 'the first answer is undone from memory');
        yaru.set_string('icon-theme', 'Yaru-blue');
        await endWait();
        await twoUnread;
        readers.write(reachState, null);
        await syncReach(yaru, null);
        assert(iconTheme() === 'Yaru-blue', 'and its theme can be picked after that');
        yaru.set_string('icon-theme', 'Adwaita');
        // dconf is slow to store the first undo: the second answer is still undone on time, so a pick after that stays.
        for (const unread of [false, true]) {
            if (unread)
                readers.write(reachState, 'not a journal');
            expectSettingsAnswer(yaru, 'blue');
            settingsBus.clock += 500000;
            expectSettingsAnswer(yaru, 'red');
            const slowDconf = syncReach(yaru, null).catch(() => {});
            await until(() => settingsBus.waits.length === 1);
            settingsAnswers('Yaru-blue')();
            settingsBus.held = true;
            await endWait();
            await until(() => settingsBus.waits.length === 1);
            assert(iconTheme() === 'Adwaita' && settingsBus.waits[0].ms <= 500, 'dconf is waited for until the second answer’s time is over');
            settingsAnswers('Yaru-red')();
            await endWait();
            await until(() => settingsBus.waits.length === 1);
            assert(iconTheme() === 'Adwaita', 'the second answer is undone right then');
            storeHeld();
            await slowDconf;
            yaru.set_string('icon-theme', 'Yaru-red');
            readers.write(reachState, null);
            await syncReach(yaru, null);
            assert(iconTheme() === 'Yaru-red', 'a theme picked after the second answer’s time stays');
            yaru.set_string('icon-theme', 'Adwaita');
        }
        // The same when the write before left something to store.
        yaru.set_string('icon-theme', 'Yaru-wartybrown');
        await write('blue');
        settingsBus.held = true;
        const notStored = syncReach(yaru, null).catch(() => {});
        for (let i = 0; i < 3; i++)
            await endWait();
        await notStored;
        expectSettingsAnswer(yaru, 'red');
        settingsBus.clock += 1000000;
        const storedLate = syncReach(yaru, null).catch(() => {});
        await until(() => settingsBus.waits.length === 1);
        assert(settingsBus.waits[0].ms <= 500, 'a write first waits for dconf only until an earlier answer’s time is over');
        storeHeld();
        while (!await Promise.race([storedLate.then(() => true), wait(5)]))
            settingsBus.waits.shift()?.();
        assert(iconTheme() === 'Yaru-wartybrown' && !reachState.query_exists(null), 'and then ends the restore');
        yaru.set_string('icon-theme', 'Adwaita');
        // A stop that is over before the write starts: a theme picked while the journal is read is the user's. One that
        // is over only during that read can still have been answered.
        const loadJournal = Object.getOwnPropertyDescriptor(Gio.File.prototype, 'load_contents_async');
        for (const over of [true, false]) {
            expectSettingsAnswer(yaru, 'red');
            settingsBus.clock += over ? 2000000 : 1000000;
            let read = false;
            Gio.File.prototype.load_contents_async = function (...args) {
                if (this.equal(reachState) && !read) {
                    read = true;
                    yaru.set_string('icon-theme', 'Yaru-red');
                    settingsBus.clock += 1000000;
                }
                loadJournal.value.apply(this, args);
            };
            try {
                await syncReach(yaru, null);
            } finally {
                Object.defineProperty(Gio.File.prototype, 'load_contents_async', loadJournal);
            }
            assert(read && iconTheme() === (over ? 'Yaru-red' : 'Adwaita') && !settingsBus.waits.length,
                over ? 'a theme picked during the journal read is kept' : 'an answer during the journal read is undone');
            yaru.set_string('icon-theme', 'Adwaita');
        }
        // A journal that can't be read is left alone, and the stop is settled without it, by a restore or an apply.
        for (const accent of [null, 'blue']) {
            readers.write(reachState, 'not a journal');
            expectSettingsAnswer(yaru, 'red');
            let readError = null;
            await write(accent, settingsAnswers('Yaru-red')).catch(e => (readError = e));
            assert(readError instanceof SyntaxError && iconTheme() === 'Adwaita' && gtkTheme() === 'Yaru-dark' &&
                yaru.get_string('accent-color') === 'red' && reachRead(reachState) === 'not a journal',
            'a stopped portal is settled when the journal can’t be read');
            readers.write(reachState, null);
        }
        // An accent that couldn't be written isn't answered: its theme is the user's. What the portal sent is.
        const refuseAccent = async (accent, portal, during = null) => {
            yaru.set_string = (key, value) => key === 'accent-color' ? false : setString.call(yaru, key, value);
            try {
                const refusedWrite = syncReach(yaru, accent, null, null, portal).then(() => false, () => true);
                if (during) {
                    await until(() => settingsBus.waits.length === 1, 'the portal color must be waited for');
                    during();
                    settingsBus.waits.shift()();
                }
                assert(await refusedWrite, 'a refused accent is reported');
            } finally {
                delete yaru.set_string;
            }
        };
        await refuseAccent('blue', null);
        assert(!journal().answer, 'a refused accent isn’t a pending answer');
        yaru.set_string('icon-theme', 'Yaru-blue');
        await syncReach(yaru, null);
        assert(iconTheme() === 'Yaru-blue' && !reachState.query_exists(null), 'its theme can be picked');
        yaru.set_string('icon-theme', 'Yaru-wartybrown');
        await refuseAccent('blue', announcement('teal', 10), () => {
            assert(journal().answer.accents.join() === 'teal', 'only the portal color can be answered');
            settingsAnswers('Yaru-prussiangreen')();
        });
        assert(iconTheme() === 'Yaru-wartybrown' && gtkTheme() === 'Yaru-dark' && !journal().answer,
            'the answer to the portal color is undone after a refused accent');
        await syncReach(yaru, null);
        await write('blue');
        await refuseAccent(null, null);
        assert(!journal().answer && iconTheme() === 'Yaru-blue' && journal().iconTheme.original === 'Yaru-wartybrown',
            'a refused original accent keeps the journal without a pending answer');
        await write(null);
        // An unset icon set that is the accent's already isn't written, so the answer is undone to unset.
        yaru.reset('icon-theme');
        await write('orange', settingsAnswers('Yaru'));
        assert(iconTheme() === 'Yaru' && yaru.get_user_value('icon-theme') === null,
            'an unset icon theme stays unset when it is the accent’s already');
        await write(null);
        assert(yaru.get_user_value('icon-theme') === null && !reachState.query_exists(null), 'and after the restore');
        yaru.set_string('icon-theme', 'Adwaita');
        // Two stops before a write: the second saw the answer to the first.
        expectSettingsAnswer(yaru, 'blue');
        settingsAnswers('Yaru-blue')();
        expectSettingsAnswer(yaru, 'red');
        await write(null, settingsAnswers('Yaru-red'));
        assert(iconTheme() === 'Adwaita' && gtkTheme() === 'Yaru-dark' && !reachState.query_exists(null),
            'the second of two stops doesn’t put the answer to the first back');
        // Settings doesn't answer while the GTK theme isn't a Yaru theme.
        yaru.set_string('gtk-theme', 'Adwaita');
        expectSettingsAnswer(yaru, 'red');
        yaru.set_string('gtk-theme', 'Yaru-dark');
        await syncReach(yaru, null);
        assert(!settingsBus.waits.length, 'a stop without a Yaru GTK theme isn’t waited for');

        // The ended apply's time is over first: the stop's record keeps the theme from before both answers, whether the
        // stop's answer comes before the write or during its wait.
        for (const early of [true, false]) {
            yaru.set_string('icon-theme', 'Adwaita');
            yaru.set_string('gtk-theme', 'Yaru-dark');
            await write('teal');
            await ended('blue');
            settingsAnswers('Yaru-blue')();
            settingsBus.clock += 1000000;
            expectSettingsAnswer(yaru, 'red');
            settingsBus.clock += 1000000;
            if (early)
                settingsAnswers('Yaru-red')();
            await write(null, early ? () => {} : settingsAnswers('Yaru-red'));
            assert(iconTheme() === 'Adwaita' && gtkTheme() === 'Yaru-dark' && !reachState.query_exists(null),
                'a stop that saw the answer to an ended apply doesn’t put that answer back');
        }
        yaru.set_string('icon-theme', 'Yaru-custom');
        // A Flatpak conflict in that restore: its retry doesn't wait for the same answer again.
        await syncReach(yaru, 'red');
        readers.write(reachFile, `${reachRead(reachFile)}\n[Environment]\nA=1\n`);
        expectSettingsAnswer(yaru, 'red');
        holdReach = true;
        restore = syncReach(yaru, null);
        await until(() => heldReach.length === 1);
        readers.write(reachFile, `${reachRead(reachFile)}B=2\n`);
        holdReach = false;
        heldReach.shift().resolve();
        await endWait();
        let retried = false;
        restore.then(() => (retried = true));
        await until(() => retried || settingsBus.waits.length);
        assert(retried && !reachState.query_exists(null) && !settingsBus.waits.length,
            'the retry after a Flatpak conflict finishes without a second wait');
        readers.write(reachFile, null);

        // The user returned to the original accent before the restore: its theme isn't an answer to anything.
        yaru.set_string('icon-theme', 'Adwaita');
        await write('teal');
        await ended('blue');
        yaru.set_string('accent-color', 'red');
        await write(null, () => yaru.set_string('icon-theme', 'Yaru-red'));
        assert(iconTheme() === 'Yaru-red' && !reachState.query_exists(null),
            'the theme of an accent that wasn’t written is the user’s pick');
        // A theme reset to a default that resolves to the answer isn't one: Settings stores its answer.
        yaru.set_string('icon-theme', 'Yaru-custom');
        yaru.set_string('gtk-theme', 'Yaru-dark');
        await write('orange', () => yaru.reset('icon-theme'));
        assert(yaru.get_user_value('icon-theme') === null, 'a theme reset during the wait stays reset');
        await write(null);
        yaru.set_string('icon-theme', 'Adwaita');
        // Dark Style picked after the apply was ended: what Settings writes for it is the user's, not a late answer.
        yaru.set_string('gtk-theme', 'Yaru');
        await write('blue');
        await ended('red');
        yaru.set_string('color-scheme', 'prefer-dark');
        settingsAnswers('Yaru-red-dark')();
        let darkRestored = false;
        syncReach(yaru, null).then(() => (darkRestored = true));
        await until(() => darkRestored || settingsBus.waits.length);
        assert(darkRestored && !settingsBus.waits.length, 'a style change drops the ended apply’s answer');
        assert(gtkTheme() === 'Yaru-dark' && iconTheme() === 'Yaru-red-dark' && !reachState.query_exists(null),
            'the dark themes written for the style stay, and only the GTK theme’s accent is restored');
        yaru.reset('color-scheme');
        yaru.set_string('gtk-theme', 'Yaru-dark');
        yaru.set_string('icon-theme', 'Adwaita');

        // The accent already matches, and the user changes it during the journal write: ours is a change after all.
        yaru.set_string('accent-color', 'blue');
        settingsBus.onJournal = () => {
            settingsBus.onJournal = null;
            yaru.set_string('accent-color', 'pink');
        };
        await write('blue', settingsAnswers('Yaru-blue'));
        assert(gtkTheme() === 'Yaru-dark' && iconTheme() === 'Adwaita' && journal().accent === 'pink',
            'an accent picked during the journal write is the original, and the answer to ours is undone');
        await write(null);
        assert(yaru.get_string('accent-color') === 'pink' && !reachState.query_exists(null), 'the picked accent comes back');
        yaru.reset('accent-color');
        yaru.set_string('icon-theme', 'Yaru-wartybrown');
        yaru.reset('gtk-theme');
        settingsBus.open = false;

        holdReach = true;
        removeTree(reachDirectory.get_child('flatpak'));
        print('Yaru app reach: PASS (accent variants, dark suffix, installed sets, legacy journals, reload alias, failed writes, and Ubuntu Settings answers)');
    }

    const adwaita = reachDirectory.resolve_relative_path('icons/Adwaita');
    const tintManifest = adwaita.get_child('.andromeda-tint');
    const folder = adwaita.resolve_relative_path('scalable/places/folder.svg');
    const documents = adwaita.resolve_relative_path('scalable/places/folder-documents.svg');
    const computer = adwaita.resolve_relative_path('scalable/devices/computer.svg');
    const iconFixture = '<svg fill="#438de6"></svg>';
    const tintedIcon = fill => `<svg fill="${fill}">${ADWAITA_TINT_MARKER}</svg>`;
    readers.write(folder, 'user folder');
    readers.write(computer, tintedIcon('#438de6'));
    const installSource = (dir, path, text) => readers.write(dir.resolve_relative_path(`icons/Adwaita/scalable/${path}.svg`), text);
    installSource(iconSources[0], 'places/folder', iconFixture);
    installSource(iconSources[0], 'devices/computer', iconFixture);
    installSource(iconSources[0], 'places/folder-documents', iconFixture);
    installSource(iconSources[1], 'places/folder-documents', '<svg fill="#1c71d8"/>');

    GLib.mkdir_with_parents(reachDirectory.get_child('flatpak').get_path(), 0o700);
    const feature = reachFixture();
    const gate = feature.gate = deferred();
    feature._queueApply();
    const firstApply = feature._applyWrite;
    assert(firstApply instanceof Promise, 'the apply must be tracked before its idle runs');
    let idle = false;
    const pending = feature.whenIdle().then(() => (idle = true));
    await until(() => gate.started);
    const extraction = deferred();
    feature._extractSeed = () => extraction.promise;
    feature._extract();
    gate.resolve();
    await colorDeadline(reach, 'finish the invalidated app theming apply', firstApply, feature);
    assert(!idle && feature._seed === null && !reachFile.query_exists(null),
        'an invalidated apply finishing must not settle while extraction can still queue its replacement');
    extraction.resolve(1);
    await until(() => heldReach.length === 1);
    assert(!idle, 'idle must include a reach write queued by the replacement generation');
    heldReach.shift().resolve();
    await colorDeadline(reach, 'finish the replacement app theming apply', pending, feature);
    const keyFile = new GLib.KeyFile();
    keyFile.load_from_file(reachFile.get_path(), GLib.KeyFileFlags.NONE);
    assert(keyFile.get_string_list('Context', 'filesystems').join(';') ===
        'xdg-config/gtk-3.0:ro;xdg-config/gtk-4.0:ro' && JSON.parse(reachRead(reachState)).added.length === 2 &&
        reachRead(reachDirectory.resolve_relative_path('gtk-4.0/gtk.css')).includes('@import'),
    'idle must cover the fresh Flatpak file, committed ownership and GTK imports');
    assert(reachRead(folder) === 'user folder' && !computer.query_exists(null) &&
        reachRead(documents) === tintedIcon('#739561') &&
        reachRead(tintManifest) === 'scalable/places/folder-documents.svg\n',
    'apply removes the retired marker-only Computer tint, tints folders and preserves the user override');
    assert(iconsMatch() && JSON.stringify(feature.reloads) === '[[true,true]]',
        'GTK CSS, folder icons and the About tint request one shared reload while Settings stays stock');
    await until(() => iconRefreshes >= 1);
    assert(shellRestyles === 3 && iconRescans === 1 && iconRefreshes === 1,
        'one user wallpaper apply publishes CSS and accent once each and refreshes the changed icons once');

    const manifestIdentity = identitySync(tintManifest);
    const appIconIdentities = appIcons.map(({file}) => identitySync(file));
    const applyAgain = async () => {
        feature._queueApply();
        await colorDeadline(reach, 'reapply app theming', feature.whenIdle(), feature);
    };
    const stagingFile = folder.get_parent().get_child('.andromeda-tint-stale-apply');
    readers.write(stagingFile, 'leftover icon write');
    await applyAgain();
    assert(!stagingFile.query_exists(null), 'an unchanged apply removes a leftover staging file');
    assert(feature.reloads.length === 1 && iconRescans === 1 && shellRestyles === 3 &&
        iconRefreshes === 1 && identitySync(tintManifest) === manifestIdentity &&
        !computer.query_exists(null) &&
        appIcons.every(({file}, index) => identitySync(file) === appIconIdentities[index]),
    'unchanged SVGs and manifest are reused without a reload');
    reachSessionMode.currentMode = 'unlock-dialog';
    feature.appsStyle = 'vivid';
    await applyAgain();
    assert(JSON.stringify(feature.reloads) === '[[true,true],[false,true]]' && !computer.query_exists(null) &&
        reachRead(documents) === tintedIcon('#5a9b3d'), 'a folder-only tint change triggers the shared reload');
    await until(() => iconRefreshes >= 2);
    assert(iconRescans === 2 && iconRefreshes === 2 && shellRestyles === 4,
        'an icon-only apply with the alias deferred refreshes and restyles the Shell once');
    assert(iconsMatch(), 'Settings and About stay stock with the apps palette style');
    const searchPathMtime = () => reachDirectory.get_child('icons')
        .query_info('time::modified', Gio.FileQueryInfoFlags.NONE, null).get_attribute_uint64('time::modified');
    for (const {file, stock} of appIcons) {
        const reloads = feature.reloads.length;
        const before = searchPathMtime();
        readers.write(file, staleIcon(stock));
        await applyAgain();
        assert(searchPathMtime() > before && iconsMatch() && JSON.stringify(feature.reloads.at(-1)) === '[false,true]' &&
            feature.reloads.length === reloads + 1 && iconRescans === reloads + 1,
        `a change to ${file.get_basename()} alone triggers one reload`);
    }
    const reloads = feature.reloads.length;
    readers.write(computer, 'user computer');
    await applyAgain();
    assert(reachRead(computer) === 'user computer' && feature.reloads.length === reloads && iconRescans === reloads,
        'an unowned Computer overlay survives an apply');
    readers.write(computer, tintedIcon('#438de6'));
    readers.write(tintManifest, 'scalable/devices/computer.svg\nscalable/places/folder-documents.svg\n');
    await applyAgain();
    assert(!computer.query_exists(null) && reachRead(tintManifest) === 'scalable/places/folder-documents.svg\n' &&
        feature.reloads.length === reloads + 1 && iconRescans === reloads + 1 && JSON.stringify(feature.reloads.at(-1)) === '[false,true]',
    'removing the retired Computer tint alone requests one icon reload');
    const restyles = shellRestyles;
    reachCache.emit('icon-theme-changed');
    assert(shellRestyles === restyles + 1, 'an independent icon theme change still restyles the Shell after the apply');

    // An old instance's undo and a newly enabled instance share the write queues.
    feature.disable();
    const next = reachFixture();
    const applyNext = next._apply.bind(next);
    let retried = false;
    next._apply = async () => {
        if (!retried) {
            retried = true;
            next._scheduleApply(true);
        } else {
            await applyNext();
        }
    };
    next._queueApply();
    idle = false;
    const reenabled = next.whenIdle().then(() => (idle = true));
    await until(() => heldReach.length === 1);
    assert(!idle && retried && !reachFile.query_exists(null),
        'idle must follow retry idles and wait for the old instance undo before the new write');
    heldReach.shift().resolve();
    await colorDeadline(reach, 'reapply app theming after reenable', reenabled, next);
    assert(reachFile.query_exists(null) && reachSettings.accent === 'yellow',
        'the re-enabled instance must finish applying after teardown');
    next._queueApply();
    next.disable();
    await colorDeadline(reach, 'undo app theming after disable', next.whenIdle(), next);
    assert(!next._applyId && !next._applyRetryId && !next._pendingWork.size &&
        !reachFile.query_exists(null) && !reachState.query_exists(null) && reachSettings.accent === 'red',
    'disable must release queued idle promises and settle only after complete undo');
    for (const toolkit of ['gtk-3.0', 'gtk-4.0']) {
        for (const name of [WINDOW_FILE, ...WINDOW_GLYPH_FILES])
            assert(!reachDirectory.resolve_relative_path(`${toolkit}/${name}`).query_exists(null), `disable removes ${toolkit}/${name}`);
    }
    assert(reachRead(folder) === 'user folder' && !computer.get_parent().query_exists(null) &&
        !documents.query_exists(null) && !tintManifest.query_exists(null),
    'disable removes manifested icons and empty directories while preserving the user override');
    assert(iconsMatch(), 'dynamic color disable restores the bundled bytes at both stable paths');

    readers.write(computer, tintedIcon('#438de6'));
    reachSettings.apps = false;
    const removing = reachFixture();
    removing._queueApply();
    await colorDeadline(reach, 'remove orphaned app theming files', removing.whenIdle(), removing);
    assert(!computer.get_parent().query_exists(null) && !tintManifest.query_exists(null) && reachRead(folder) === 'user folder',
        'teardown removes the marker-only orphan and its empty directory without a manifest');
    assert(!removing.reloads.length, 'icon-only teardown requests no settings round trip');
    for (const {file, stock} of appIcons)
        readers.write(file, staleIcon(stock));
    removing._queueApply();
    await colorDeadline(reach, 'restore and reload both stock icons', removing.whenIdle(), removing);
    assert(iconsMatch() && JSON.stringify(removing.reloads) === '[[false,true]]',
        'apps theming off restores and reloads both stock icons in one apply');

    const restoreAlias = reachDirectory.resolve_relative_path(`icons/${RELOAD_ICON_THEME}/index.theme`);
    for (const scenario of ['restore', 'extension disable', 'unchanged', 'absent', 'shutdown']) {
        const {extension} = loaderFixture('user', null, ReachIconThemeReload);
        Object.assign(extension, {_features: new Map(), _loadingFeatures: new Map(), _loadGeneration: {},
            _runtimeEnabled: true, _shuttingDown: scenario === 'shutdown'});
        const restoring = reachFixture(extension);
        restoring._interface = reload.settings;
        reload.values.set('icon-theme', 'MoreWaita');
        reload.settingWrites.length = 0;
        for (const {file, stock} of appIcons) {
            const contents = scenario === 'absent' ? null : scenario === 'unchanged' ? stock : staleIcon(stock);
            readers.write(file, contents);
        }
        const identities = scenario === 'unchanged' ? appIcons.map(({file}) => identitySync(file)) : null;
        const flips = scenario === 'restore' || scenario === 'extension disable';
        restoring.disable();
        const idle = restoring.whenIdle();
        if (flips) {
            // Either the alias starts, or teardown incorrectly settles without a flip.
            await Promise.race([until(() => reload.reloadTimers.size > 0), idle]);
            assert(iconsMatch() && fileText(restoreAlias) === moreWaitaAlias,
                'both stock SVGs must be written before selecting the alias that inherits the user theme');
            expectReloadWrites(iconFlip.slice(0, 1), `${scenario}: the alias is selected once`);
            assert(reload.reloadTimers.size === 1, `${scenario}: one icon theme hold is scheduled`);
            if (scenario === 'extension disable') {
                extension.disable();
                expectReloadWrites(iconFlip, 'extension disable restores the user theme synchronously');
                assert(!reload.reloadTimers.size, 'extension disable cancels the pending hold');
            } else {
                reload.runReloadTimer();
            }
        }
        await colorDeadline(reach, `${scenario}: restore stock app icons`, idle, restoring);
        expectReloadWrites(flips ? iconFlip : [], `${scenario}: expected icon theme writes`);
        assert(reload.settings.get_string('icon-theme') === 'MoreWaita' &&
            !reload.reloadTimers.size && !extension._restoredAppIconsReload && !restoreAlias.query_exists(null),
        `${scenario}: the user theme is restored and no timer or alias is left`);
        if (scenario === 'absent')
            assert(appIcons.every(({file}) => !file.query_exists(null)), 'restore leaves missing stock files absent');
        else
            assert(iconsMatch(), `${scenario}: both icons have their stock bytes`);
        if (identities)
            assert(appIcons.every(({file}, index) => identitySync(file) === identities[index]), 'unchanged files are reused');
    }
    print('stock app icon reload: PASS (one flip, extension disable, unchanged or missing SVGs, shutdown)');

    const setAttributes = Object.getOwnPropertyDescriptor(Gio.File.prototype, 'set_attributes_async');
    const searchPath = reachDirectory.get_child('icons');
    let advanceTimestamp;
    Gio.File.prototype.set_attributes_async = function (...args) {
        if (this.equal(searchPath))
            advanceTimestamp = () => setAttributes.value.apply(this, args);
        else
            setAttributes.value.apply(this, args);
    };
    try {
        reachSettings.apps = true;
        holdReach = false;
        const owner = {_shuttingDown: false};
        const interrupted = reachFixture(owner);
        // The icons stay stock, so a stale copy is what makes this apply an icon change.
        for (const {file, stock} of appIcons)
            readers.write(file, staleIcon(stock));
        interrupted._queueApply();
        await until(() => !!advanceTimestamp);
        const rescans = iconRescans;
        owner._shuttingDown = true;
        interrupted.disable();
        advanceTimestamp();
        await colorDeadline(reach, 'restore stock files after interrupting the timestamp write',
            interrupted.whenIdle(), interrupted);
        assert(iconRescans === rescans && !interrupted.reloads.length && iconsMatch(),
            'shutdown during the search path timestamp write skips the late St rescan and restores stock files');
    } finally {
        Object.defineProperty(Gio.File.prototype, 'set_attributes_async', setAttributes);
    }

    setAppColorIconSessionCheck(() => false);
    assert(!await colorDeadline(reach, 'skip app icon sync outside the user session', syncAppColorIcons(true), removing) && iconsMatch(),
        'lock and greeter paths leave both initialized icons alone');
} finally {
    setAppColorIconSessionCheck(() => false);
    holdReach = false;
    Object.defineProperty(Gio.File.prototype, 'replace_contents_bytes_async', replaceReach);
    removeTree(reachDirectory);
}
print('app theming idle: PASS (probe read failures, generation restart, delayed Flatpak I/O, GTK, retry, re-enable, disable/undo)');

// Run the standalone source probe with its isolated four-provider fixture. This
// also verifies that it awaits discovery and supplies its Gio.Cancellable.
const sourceProbe = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE});
const providerFixture = root.resolve_relative_path('tools/probe/fixtures/quick-insert').get_path();
sourceProbe.setenv('XDG_DATA_HOME', providerFixture, true);
sourceProbe.setenv('XDG_DATA_DIRS', providerFixture, true);
sourceProbe.setenv('GSETTINGS_BACKEND', 'memory', true);
const sourceCheck = sourceProbe.spawnv(['gjs', '-m', root.resolve_relative_path('tools/probe/quick-insert-sources-check.js').get_path()]);
const [, sourceOutput, sourceErrors] = sourceCheck.communicate_utf8(null, null);
assert(sourceCheck.get_successful(), `standalone Drop-in source probe failed: ${sourceErrors}`);
print(sourceOutput.trim());

// Exercise the real clipboard row/reuse methods with two pinned snippets whose
// visible labels are identical, including a refresh that reverses their order.
class ResultActor {
    constructor(params = {}) {
        Object.assign(this, params);
        this.handlers = new Map();
        this.clutter_text = {set_markup() {}};
    }

    add_child() {}
    connect(name, callback) { this.handlers.set(name, callback); }
    emit(name) { this.handlers.get(name)?.(); }
}
const fileRequests = [];
const quickInsertSource = read('addons/clipboard/quickInsert.js');
const QuickInsertFeature = new Function('Gio', 'GLib', 'fold', 'rank', 'searchFiles', 'St', 'box', 'Clutter', 'Pango', 'markup',
    quickInsertSource.slice(quickInsertSource.indexOf('export class QuickInsertFeature')).replace('export class', 'return class'))(
    Gio, GLib, fold, rank,
    (query, recents, cancellable) => new Promise(resolve => fileRequests.push({query, recents, cancellable, resolve})),
    {Button: ResultActor, Icon: ResultActor, Label: ResultActor}, params => new ResultActor(params),
    {Orientation: {VERTICAL: 1}, ActorAlign: {CENTER: 1}}, {EllipsizeMode: {END: 1}}, value => value);
const quickInsert = new QuickInsertFeature({}, {});
quickInsert._resultCache = new Map();
quickInsert._resultActors = [];
quickInsert._navigation = [];
quickInsert._sectionKey = 'Clipboard';
quickInsert._query = '';
const inserted = [];
quickInsert._insert = text => inserted.push(text);
const snippets = ['first', 'second'].map(hash => ({hash, text: `Same first line\n${hash}`, pinnedAt: 1}));
const snippetButtons = snippets.map(item => quickInsert._clipboardRow(item));
assert(new Set(snippetButtons).size === 2 && quickInsert._resultCache.size === 2,
    'pinned snippets with identical labels must own separate buttons');
for (const button of snippetButtons)
    button.emit('clicked');
quickInsert._resultActors = [];
quickInsert._navigation = [];
const refreshedButtons = [...snippets].reverse().map(item => quickInsert._clipboardRow(item));
assert(refreshedButtons[0] === snippetButtons[1] && refreshedButtons[1] === snippetButtons[0],
    'clipboard refresh must reuse buttons by entry hash');
for (const button of refreshedButtons)
    button.emit('clicked');
assert(inserted.join('|') === [...snippets, ...[...snippets].reverse()].map(item => item.text).join('|'),
    'each reused clipboard button must insert its complete snippet');

// Resolve the index before and after recent-file callbacks, then supersede a
// pending search. Refreshed recents must merge without reviving removed entries.
const fileResult = (id, n = `report ${id}`) => ({uri: `file:///fixture/${id}`, n});
const missingRecent = fileResult('missing');
const indexedFile = fileResult('indexed');
const sharedFile = fileResult('shared');
const refreshedRecent = fileResult('refreshed');
quickInsert.isOpen = true;
quickInsert._category = 'files';
quickInsert._query = 'report';
quickInsert._recents = [missingRecent];
quickInsert._indexedFiles = [];
quickInsert._providerResults = new Map();
quickInsert._pendingProviders = new Set();
quickInsert._providers = new Map();
quickInsert._updateResults = () => {};
let recentChecks = 0;
quickInsert._sourceCache = {recents: [refreshedRecent, sharedFile], checkRecents() { recentChecks++; }};
quickInsert._startSearch();
assert(!fileRequests[0].recents.length, 'the index reply must not capture an old recents snapshot');
fileRequests[0].resolve([indexedFile, sharedFile]);
await wait(0);
assert(quickInsert._files.includes(indexedFile), 'completed indexed search must display its results');
quickInsert._sourcesChanged('checked');
assert(quickInsert._files.includes(indexedFile) && quickInsert._files.includes(refreshedRecent) &&
    !quickInsert._files.includes(missingRecent) && quickInsert._files.filter(file => file.uri === sharedFile.uri).length === 1,
    'late existence checks must retain indexed files, remove missing recents and deduplicate URIs');
quickInsert._sourcesChanged('recents');
assert(recentChecks === 1 && quickInsert._files.includes(indexedFile) && fileRequests.length === 1,
    'XBEL refresh must retain indexed results without launching another search');
let entryText = 'notes';
quickInsert._entry = {get_text: () => entryText};
quickInsert._endButton = {};
quickInsert._closeTones = () => {};
quickInsert._refreshLocalSource = () => {};
quickInsert._queryChanged();
await until(() => fileRequests.length === 2);
assert(!quickInsert._indexedFiles.length && !quickInsert._files.length,
    'a new query must discard the previous query\'s indexed results');
const notesRecent = fileResult('recent-notes', 'notes recent');
const notesIndexed = fileResult('indexed-notes', 'notes indexed');
quickInsert._sourceCache.recents = [notesRecent];
quickInsert._sourcesChanged('recents');
fileRequests[1].resolve([notesIndexed]);
await wait(0);
assert(quickInsert._files.includes(notesRecent) && quickInsert._files.includes(notesIndexed),
    'an index reply must merge the recents refreshed while it was pending');
quickInsert._startSearch();
entryText = 'budget';
quickInsert._queryChanged();
fileRequests[2].resolve([fileResult('stale', 'notes stale')]);
await wait(0);
assert(fileRequests[2].cancellable.is_cancelled() && quickInsert._indexedFiles[0] === notesIndexed,
    'canceled searches must not overwrite the active indexed results');
await until(() => fileRequests.length === 4);
quickInsert.isOpen = false;
quickInsert._search.cancel();
fileRequests[3].resolve([fileResult('closed', 'budget closed')]);
await wait(0);
assert(!quickInsert._files.length && !quickInsert._debounce,
    'a reply after close must leave results and owned debounce sources untouched');
print('Drop-in results: PASS (clipboard hash/action reuse, recents/index races, query cancellation, close)');

// Real asynchronous Gio discovery, XBEL bounds, monitor invalidation and cleanup.
GLib.setenv('XDG_DATA_DIRS', `${fixture}/system`, true);
assert(GLib.get_user_data_dir() === fixture, 'the data-dir fixture must be in place before GLib caches it');
const write = (path, contents) => GLib.file_set_contents(`${fixture}/${path}`, contents);
const desktop = name => `[Desktop Entry]\nType=Application\nName=${name}\nExec=true\n`;
GLib.mkdir_with_parents(`${fixture}/gnome-shell/search-providers`, 0o700);
GLib.mkdir_with_parents(`${fixture}/applications`, 0o700);
write('applications/org.gnome.Calendar.desktop', desktop('Calendar fixture'));
write('gnome-shell/search-providers/calendar.ini', '[Shell Search Provider]\nDesktopId=org.gnome.Calendar.desktop\n' +
    'BusName=org.gnome.Calendar\nObjectPath=/org/gnome/Calendar/SearchProvider\nVersion=2\n');
const bookmarks = new GLib.BookmarkFile();
for (let i = 0; i < 260; i++) {
    const uri = Gio.File.new_for_path(`${fixture}/recent-${i}.txt`).get_uri();
    bookmarks.set_mime_type(uri, 'text/plain');
    bookmarks.add_application(uri, 'Performance fixture', 'true %u');
    bookmarks.set_modified_date_time(uri, GLib.DateTime.new_from_unix_utc(1700000000 + i));
    if (i >= 62)
        write(`recent-${i}.txt`, 'recent file');
}
write('recently-used.xbel', bookmarks.to_data());
const bounded = await recentFiles(new Gio.Cancellable());
assert(bounded.length === 200 && bounded[0].n === 'recent-259.txt' && bounded.at(-1).n === 'recent-60.txt',
    'recents must be bounded to the newest 200 before existence checks');
let updates = 0;
const cache = new QuickInsertSources(() => updates++);
const proto = Object.getPrototypeOf(Gio.File.new_for_path(fixture));
const originalQuery = proto.query_info_async;
let active = 0, peak = 0;
proto.query_info_async = async function (...args) {
    peak = Math.max(peak, ++active);
    try { return await originalQuery.apply(this, args); } finally { active--; }
};
try {
    cache.enable();
    await until(() => cache.providers.has('calendar') && cache.recents.length === 200);
    assert(cache.providers.get('calendar').appInfo.get_name() === 'Calendar fixture', 'async desktop metadata must load');
    const snapshot = cache.recents;
    const pending = cache.checkRecents();
    assert(cache.recents === snapshot, 'cached recents must be visible before existence replies');
    await pending;
    assert(cache.recents.length === 198 && peak <= 8, 'existence queries must prune missing files with bounded concurrency');
    const before = updates;
    write('applications/org.gnome.Calendar.desktop', desktop('Calendar changed'));
    await until(() => updates > before && cache.providers.get('calendar').appInfo.get_name() === 'Calendar changed');
    print('Drop-in sources: PASS (async discovery, newest 200, eight checks, monitor invalidation)');
    cache.destroy();
    const after = updates;
    write('applications/org.gnome.Calendar.desktop', desktop('After disable'));
    await wait(200);
    assert(updates === after && !cache._monitors.length && !cache._refreshId,
        'destroy must cancel monitors, callbacks and sources');
} finally {
    cache.destroy();
    proto.query_info_async = originalQuery;
    for (const [name, value] of saved) {
        if (value === null)
            GLib.unsetenv(name);
        else
            GLib.setenv(name, value, true);
    }
    // This fixture is under /tmp; delete only files created by this test.
    const remove = file => {
        if (file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) === Gio.FileType.DIRECTORY) {
            const enumerator = file.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            let info;
            while ((info = enumerator.next_file(null)))
                remove(file.get_child(info.get_name()));
            enumerator.close(null);
        }
        file.delete(null);
    };
    try {
        remove(Gio.File.new_for_path(fixture));
    } catch {
        // A late async cache write can land after enumeration; the fixture is ours.
        Gio.Subprocess.new(['rm', '-rf', '--', fixture], Gio.SubprocessFlags.NONE).wait(null);
    }
}
print('performance lifecycle: PASS');

// Completion signals must defer past unmap, cancel their fallback, and remain
// cancellable when disable wins the race.
const motionSource = read('lib/notificationMotion.js');
const completionStart = motionSource.indexOf('export class NotificationCompletion');
const completionSource = motionSource.slice(completionStart, motionSource.indexOf('\nexport ', completionStart));
const NotificationCompletion = new Function('GLib', 'adjustAnimationTime', completionSource.replace('export class', 'return class'))(GLib, ms => ms);
const CompletionActor = GObject.registerClass({Signals: {done: {}}}, class CompletionActor extends GObject.Object {});
const completionActor = new CompletionActor();
let ready = false, completed = 0;
const completion = new NotificationCompletion(() => ready, [[completionActor, ['done']]], () => completed++);
completion.wait();
const fallback = completion._fallbackId;
ready = true;
completionActor.emit('done');
assert(!completed, 'completion must leave the signal/unmap stack before restoring actors');
await until(() => completed === 1);
assert(!completion._idleId && !completion._fallbackId && !completion._actors.length &&
    !GLib.MainContext.default().find_source_by_id(fallback), 'completion must release all owned sources and signals');
const cancelledCompletion = new NotificationCompletion(() => false, [[completionActor, ['done']]], () => completed++);
cancelledCompletion.wait();
cancelledCompletion.destroy();
completionActor.emit('done');
await wait(0);
assert(completed === 1, 'canceled completion must not run');
let fallbackReady = false;
const fallbackCompletion = new NotificationCompletion(() => fallbackReady, [], () => completed++);
fallbackCompletion.wait();
await until(() => !fallbackCompletion._idleId);
fallbackReady = true; // Simulate a state change with no completion signal.
await until(() => completed === 2);
assert(!fallbackCompletion._fallbackId && !fallbackCompletion._idleId, 'one-shot fallback must release its sources');

const notificationSource = read('features/notifications.js');
const NotificationsFeature = new Function('MessageList', 'GLib', 'Main',
    notificationSource.slice(notificationSource.indexOf('export class NotificationsFeature'))
        .replace('export class', 'return class'))(
    {NotificationMessageGroup: class Group {}, NotificationMessage: class Message {}}, GLib, {messageTray: {}});
const notifications = new NotificationsFeature({}, {});
notifications._messages = new Map();
notifications._groups = new Map();
notifications._dirtyGroups = new Set();
notifications._dirtyInteractions = new Set();
notifications._dirtyMessages = new Set();
notifications._scheduleSync = () => {};
const groups = Array.from({length: 50}, () => ({}));
for (const group of groups)
    notifications._groups.set(group, {});
const interactions = [];
let structural = 0;
notifications._syncGroupInteraction = group => interactions.push(group);
notifications._syncNotifications = () => structural++;
notifications._queueInteraction(groups[17]);
notifications._flushSync();
assert(interactions.length === 1 && interactions[0] === groups[17] && structural === 0,
    'hover must dispatch just one group without structural work');
notifications._queueSync();
notifications._flushSync();
assert(structural === 1 && !notifications._dirtyInteractions.size, 'structural updates must still reconcile the list');
let timestamps = 0;
notifications._syncTimestamp = () => timestamps++;
notifications._messages = new Map([[{mapped: true}, {meta: {visible: true}}],
    [{mapped: false}, {meta: {visible: true}}], [{mapped: true}, {meta: {visible: false}}]]);
notifications._syncTimestampTimer(true);
assert(timestamps === 1 && notifications._timeId, 'opening must refresh only visible timestamps and start the timer');
const timeId = notifications._timeId;
notifications._syncTimestampTimer(false);
assert(!notifications._timeId && !GLib.MainContext.default().find_source_by_id(timeId), 'closed tray must own no timestamp timer');
print('notification updates: PASS (one of 50, visible timestamps, completion/cancel/fallback sources)');

// Simulate a large installation with measurable cell costs. Test the actual
// budget/reconciliation loop rather than a second implementation of it.
const idles = new Map();
let idleId = 0, clock = 0;
const idleGLib = {PRIORITY_DEFAULT_IDLE: 0, SOURCE_CONTINUE: true, SOURCE_REMOVE: false,
    get_monotonic_time: () => clock, utf8_normalize: GLib.utf8_normalize, NormalizeMode: GLib.NormalizeMode,
    idle_add(_priority, callback) { idles.set(++idleId, callback); return idleId; },
    source_remove(id) { idles.delete(id); }};
const drawerSource = read('features/appDrawer.js');
const compareApps = drawerSource.match(/^export (function compareApps[\s\S]*?^})/m)[1];
// The grid geometry constants are plain numbers at the top of the module.
const drawerSizes = drawerSource.match(/^const (?:CELL_SIZE|GUTTER|ROW_HEIGHT) = [^;]+;$/gmu).join('\n');
const AppDrawerFeature = new Function('isUserSession', 'GLib', 'global', 'SETTINGS_ID', 'canPersistReconciledLayout', 'compareNames', 'entryId', 'isSorted', 'parseLayout',
    'reconcile', 'renamedApps', 'resortAfterRename', 'serializeLayout', 'indexItem', 'matchIndex', 'Clutter', 'gridColumn', `${drawerSizes}\n${compareApps}\n${
    drawerSource.slice(drawerSource.indexOf('export class AppDrawerFeature')).replace('export class', 'return class')}`)(
    isUserSession, idleGLib, {stage: {key_focus: null}}, 'org.gnome.Settings.desktop', canPersistReconciledLayout, compareNames, entryId, isSorted, parseLayout,
    reconcile, renamedApps, resortAfterRename, serializeLayout, indexItem, matchIndex, {TextDirection: {RTL: 1}}, gridColumn);
let storedDrawerLayout = '';
const drawer = new AppDrawerFeature({}, {get_string: () => storedDrawerLayout,
    set_string(_key, value) { storedDrawerLayout = value; return true; }});
let appIds = Array.from({length: 250}, (_, i) => `app-${i.toString().padStart(3, '0')}`);
let keywordReads = 0;
const makeApp = id => ({get_id: () => id, get_name: () => id, get_app_info: () => ({
    get_keywords() { keywordReads++; return [`keyword ${id.slice(4)}`]; }, get_generic_name: () => '',
})});
const apps = new Map(appIds.map(id => [id, makeApp(id)]));
drawer._appSystem = {get_installed: () => appIds.map(id => ({should_show: () => true, get_id: () => id})),
    lookup_app: id => apps.get(id)};
drawer._parentalControls = {initialized: true, shouldShowApp: () => true};
drawer._themeContext = {scale_factor: 1};
drawer._columns = 6;
drawer._appButtons = new Map();
drawer._folderButtons = new Map();
drawer._providerResults = new Map();
drawer._panelKeywords = new Map();
drawer._apps = [];
drawer._grid = {get_text_direction: () => 0, layout_manager: {
    attach(button, column, row) {
        button.meta = {left_attach: column, top_attach: row,
            set_property(name, value) { this[name.replace('-', '_')] = value; }};
    },
    get_child_meta: (_grid, button) => button.meta,
}};
drawer._queueLayout = () => {};
drawer._syncRecentRow = () => {};
let styleQueues = 0;
drawer._styleWarmup = {queue() {
    assert(!drawer._gridBuildId, 'queue styles after the last grid slice');
    styleQueues++;
}};
let created = 0;
drawer._createAppButton = app => {
    created++;
    clock += 1200;
    return {app, child: {get_last_child: () => ({})}, set_size() {}, cancelDrag() {}, destroy() {}};
};
drawer._buildGrid();
assert(!created && drawer._gridBuildId, 'initial grid construction must be deferred to an idle');
let batches = 0, largest = 0;
function drain() {
    while (idles.size) {
        const [id, callback] = [...idles][0];
        const before = created;
        if (!callback())
            idles.delete(id);
        largest = Math.max(largest, created - before);
        batches++;
        assert(batches < 1000, 'drawer idle must finish');
    }
}
drain();
assert(created === 250 && batches > 1 && largest <= 4 && !drawer._gridBuildId && styleQueues === 1,
    'large installation must populate in budgeted idle chunks');
drawer._terms = ['app-00'];
assert(drawer._matchApps().map(app => app.get_id()).join(',') === appIds.slice(0, 5).join(','),
    'indexed app prefixes retain alphabetical order and the five-app cap');
drawer._terms = ['keyword', '042'];
assert(drawer._matchApps()[0] === apps.get('app-042') && keywordReads === 250,
    'typing matches indexed keywords without rereading app metadata');
const originalButtons = new Map(drawer._appButtons);
appIds = [...appIds.slice(1), 'app-new'];
apps.set('app-new', makeApp('app-new'));
drawer._buildGrid();
drain();
assert(created === 251 && drawer._gridButtons.length === 250 && drawer._gridButtons.every(button =>
    button.app.get_id() === 'app-new' || originalButtons.get(button.app.get_id()) === button),
    'installed-changed must create only the new app and retain all unchanged actors');
const reversed = [...appIds].reverse();
storedDrawerLayout = serializeLayout(reversed.map(app => ({app})));
drawer._buildGrid();
assert(!idles.size && styleQueues === 3 && drawer._gridButtons.every((button, i) => button.app.get_id() === reversed[i] &&
    button.meta.left_attach === i % drawer._columns && button.meta.top_attach === Math.floor(i / drawer._columns)),
'the full retained grid moves into its new order before any idle can run');
const laterId = 'app-later';
appIds.push(laterId);
apps.set(laterId, makeApp(laterId));
drawer._buildGrid();
const superseded = drawer._gridBuildId;
drawer._buildGrid();
assert(superseded && !idles.has(superseded) && idles.size === 1, 'a new refresh must cancel the pending build');
drain();
print('drawer population: PASS (250 apps, 4 ms chunks, keyed reuse, refresh cancellation)');

const emitter = () => {
    const handlers = new Map();
    return {connectObject(...args) {
        args.pop();
        for (let i = 0; i < args.length; i += 2)
            handlers.set(args[i], args[i + 1]);
    }, disconnectObject() { handlers.clear(); }, emit(name) { handlers.get(name)?.(); }};
};

// Wire the actual lock-row signals for 50 sources. A swipe only finishes that
// row's height animation; visibility/content/insertion/removal still reconcile.
const lockSource = read('features/lockScreen.js');
let mediaScans = 0, stackScans = 0;
const LockScreen = new Function('GLib', 'NotificationHeightMotion', 'updateNotificationStack', 'holdStable',
    'curtainDim', 'BOUNCER_DIM', 'addWallpaperBlur',
    lockSource.slice(lockSource.indexOf('class LockScreen {'), lockSource.indexOf('export class LockScreenFeature'))
        .replace('class LockScreen', 'return class LockScreen'))(GLib, class Motion {
    constructor() { this.running = true; this.finishes = 0; }
    finish() { this.running = false; this.finishes++; }
    destroy() { this.running = false; this.destroyed = true; }
}, () => stackScans++, () => () => {}, curtainDim, BOUNCER_DIM, () => ({}));
const lock = Object.create(LockScreen.prototype);
Object.assign(lock, {_alive: true, _palette: {light: false}, _progress: 0, _powerSaver: false});
const lockRow = () => ({...emitter(), visible: true, reactive: false, translation_x: 0, translation_y: 0,
    get_effect: () => null, add_style_class_name() {}});
const lockSources = new Map(Array.from({length: 50}, () => [emitter(), {sourceBox: lockRow(), detailed: false}]));
lock.dialog = {get_stage: () => ({}), _notificationsBox: {_sources: lockSources}};
lock._notificationList = {get_children: () => [...lockSources.values()].map(obj => obj.sourceBox)};
lock._rows = new Map();
lock._dirtySources = new Set();
lock._syncMediaCards = () => mediaScans++;
lock._syncGlass = () => {};
lock._glass = {update: null};
lock._syncRowSwipe = () => {};
const builtRows = [];
lock._buildRow = row => builtRows.push(row);
lock._watchRows();
assert(lock._rows.size === 50 && builtRows.length === 50 && mediaScans === 1 && stackScans === 1,
    'initial lock reconciliation must watch and build every source');
mediaScans = stackScans = 0;
builtRows.length = 0;
const swipedRow = [...lock._rows.keys()][17];
const swipedState = lock._rows.get(swipedRow);
for (let frame = 1; frame <= 100; frame++) {
    swipedRow.translation_x = frame;
    swipedRow.emit('notify::translation-x');
}
assert(swipedState.motion.finishes === 1 && [...lock._rows.values()].every(state =>
    state === swipedState || state.motion.finishes === 0), 'swiping must finish only the affected row\'s motion');
assert(!lock._rowsId && !mediaScans && !stackScans && !builtRows.length,
    '100 swipe translations must queue no source/media/corner scan or row rebuild');
swipedRow.translation_x = 0;
swipedState.motion.running = true;
swipedRow.emit('notify::translation-x');
assert(swipedState.motion.running, 'resting translation must preserve a new expansion motion');
swipedRow.emit('notify::visible');
await until(() => !lock._rowsId);
assert(mediaScans === 1 && stackScans === 1 && !builtRows.length,
    'visibility changes must still reconcile media and stack corners');
swipedState.source.emit('notify::count');
await until(() => !lock._rowsId);
assert(builtRows.length === 1 && builtRows[0] === swipedRow,
    'content changes must rebuild only the dirty source');
const addedSource = emitter();
const addedRow = lockRow();
lockSources.set(addedSource, {sourceBox: addedRow, detailed: false});
lock.queueRows();
await until(() => !lock._rowsId);
const addedState = lock._rows.get(addedRow);
assert(lock._rows.size === 51 && builtRows.at(-1) === addedRow,
    'structural updates must watch and build newly added rows');
lockSources.delete(addedSource);
addedRow.emit('destroy');
await until(() => !lock._rowsId);
assert(lock._rows.size === 50 && addedState.motion.destroyed && mediaScans === 4 && stackScans === 4,
    'row removal must release its motion and reconcile without leaving an owned source');
print('lock-screen row motion: PASS (one of 50, 100 translations, zero scans, structural updates)');

const indicators = {...emitter(),
    add_child(child) { child.parent = this; this.last = child; },
    get_last_child() { return this.last; },
    remove_child(child) { child.parent = this.last = null; }};
const quickSettings = {_indicators: indicators, _system: null};
const batterySource = read('features/battery.js');
const BatteryFeature = new Function('Main', 'GLib',
    batterySource.slice(batterySource.indexOf('export class BatteryFeature')).replace('export class', 'return class'))(
    {panel: {statusArea: {quickSettings}}}, idleGLib);
const battery = new BatteryFeature({}, {});
battery._enabled = true;
const icon = () => ({parent: null, get_parent() { return this.parent; }});
battery._updateDot = icon();
battery._icon = icon();
battery._toggleIcon = icon();
let attached = 0;
battery._attach = function () {
    attached++;
    this._icon.parent = this._system;
    this._toggleIcon.parent = this._system;
};
const system = () => ({...emitter(), _percentageLabel: {disconnectObject() {}},
    _indicator: {show() {}}, _systemItem: {powerToggle: {_icon: {show() {}}}},
    _sync() {}, remove_child(child) { child.parent = null; }});
battery._watchIndicators();
battery._queueAttach();
drain();
assert(!battery._attachId && !attached && !idles.size, 'absent stock battery must leave no repeating attach source');
quickSettings._system = system();
indicators.emit('child-added');
drain();
assert(attached === 1 && battery._system === quickSettings._system, 'child-added must attach a late stock battery');
battery._indicators = indicators;
indicators.translation_x = 12;
indicators.opacity = 0;
battery._destroyChip();
assert(battery._attachIndicators === indicators && indicators.translation_x === 0 && indicators.opacity === 255,
    'finishing the charging chip must preserve the attachment watcher');
quickSettings._system.emit('destroy');
assert(!battery._system && !battery._icon.parent && !battery._toggleIcon.parent,
    'stock destroy must detach owned icons before disposing the children');
quickSettings._system = system();
indicators.emit('child-added');
drain();
assert(attached === 2 && !battery._attachId, 'replacement stock battery must attach without polling');
battery._detachSystem();
assert(!battery._system && !battery._icon.parent && !battery._toggleIcon.parent, 'detach must restore stock and release owned icons');
print('battery attachment: PASS (late child, charging chip, destruction, replacement, zero polling)');

// Run the real Stash settings wiring and deferred save with memory-only settings.
const toteSource = read('addons/stash/tote.js');
class ToteMenu {
    constructor() {
        this.rows = [];
        this.actor = {hide() {}};
        this.box = {add_style_class_name: name => { this.styleClass = name; }};
    }
    connectObject() {}
    disconnectObject() {}
    addAction(label, callback) { this.rows.push({label, callback}); }
    addMenuItem(row) { this.rows.push(row); }
    open() { this.isOpen = true; }
    close(options) { this.isOpen = false; this.closedImmediately = options.animate === false; }
    destroy() { this.destroyed = true; }
}
class ToteMenuItem {
    constructor(label, icon) { Object.assign(this, {label, icon}); }
    connect(_event, callback) { this.callback = callback; }
}
function stashAnchor(width, height, parent = null) {
    return {get_parent: () => parent, get_transformed_extents: () => ({
        get_x: () => 0, get_y: () => 0, get_width: () => width, get_height: () => height,
    })};
}
const copiedToteImages = [];
const makeToteFeature = new Function('isUserSession', 'GLib', 'Gio', 'PopupMenu', 'St', 'Main', 'quickShareAvailable', 'shareWithQuickShare',
    'downloadStatus', 'isDownloadPlaceholder', 'PARTIAL_DOWNLOAD_SOURCE', 'partialDownloadSuffix', 'addSoftShadow', 'clearableItems', 'insertPin',
    'fileVersion', 'freshRecents', 'insertRecent', 'MAX_RECENT_AGE', 'MAX_RECENTS', 'rememberDismissedVersion',
    'THUMBNAIL_WIDTH', 'THUMBNAIL_HEIGHT', 'setToteDownloadSink', 'GdkPixbuf', 'cancelImage', 'withImageFallback',
    'decodeImage', 'pixbufFromImage', 'streamPixbufFallback',
    toteSource.slice(toteSource.indexOf('const MAX_METADATA_REQUESTS')).replace('export class', 'return class'))
    .bind(null, isUserSession, GLib, Gio, {PopupMenu: ToteMenu, PopupImageMenuItem: ToteMenuItem,
        PopupSeparatorMenuItem: class { constructor() { this.label = 'separator'; } }},
        {Side: {TOP: 0}, ClipboardType: {CLIPBOARD: 1},
            Clipboard: {get_default: () => ({set_content: (...args) => copiedToteImages.push(args)})}},
        {uiGroup: {add_child() {}}}, quickShareAvailable, shareWithQuickShare,
        downloadStatus, isDownloadPlaceholder, PARTIAL_DOWNLOAD_SOURCE, partialDownloadSuffix, () => {}, clearableItems, insertPin,
        fileVersion, freshRecents, insertRecent, MAX_RECENT_AGE, MAX_RECENTS, rememberDismissedVersion,
        THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT, setToteDownloadSink);
const ToteFeature = makeToteFeature(GdkPixbuf, cancelImage);
const toteValues = new Map([['tote-pinned', ['file:///old-pin']], ['tote-recent', []], ['tote-dismissed', []]]);
const toteSignals = new Map();
const toteSettings = {get_strv: key => [...toteValues.get(key)],
    set_strv(key, value) {
        toteValues.set(key, [...value]);
        toteSignals.get(`changed::${key}`)?.();
    },
    set_int64() {}, connect(name, callback) { toteSignals.set(name, callback); return name; }};
const tote = new ToteFeature({}, toteSettings);
let toteRefreshes = 0, toteValidations = 0;
Object.assign(tote, {_enabled: true, _records: new Map(), _stats: {saves: 0},
    _validate() { toteValidations++; }, _syncPinMonitors() {},
    _queueRefresh() { toteRefreshes++; }});
new Function(toteSource.slice(toteSource.indexOf('        this._signals ='),
    toteSource.indexOf('        this._dbus ='))).call(tote);
tote._load();
await until(() => tote._stats.saves === 1);
tote._pinned.unshift('file:///new-pin');
tote._recent.push({type: 'download', added: tote._now(), uri: 'file:///new-download'});
tote._save();
const pendingToteSave = tote._saveId;
const beforePreview = toteRefreshes;
for (let i = 0; i < 4; i++)
    toteSignals.get('changed::tote-previews')();
assert(tote._saveId === pendingToteSave && tote._pinned[0] === 'file:///new-pin' &&
    tote._recent[0]?.uri === 'file:///new-download' && toteValidations === 1 &&
    toteRefreshes === beforePreview + 4,
    'preview toggles during the save window must only refresh presentation, preserving pending pins/downloads');
await until(() => !tote._saveId);
assert(toteValues.get('tote-pinned').includes('file:///new-pin') &&
    toteValues.get('tote-recent')[0].endsWith(':file:///new-download') && tote._stats.saves === 2,
    'the single deferred save must persist new pins and downloads after preview toggles');
tote._pinned.unshift('file:///pending-before-load');
tote._save();
tote._load();
assert(tote._pinned[0] === 'file:///pending-before-load' &&
    toteValues.get('tote-pinned')[0] === 'file:///pending-before-load',
    'a persisted-state reload must flush pending mutations before reading');
await until(() => !tote._saveId);
{
    const queries = [];
    const now = tote._now();
    const info = new Gio.FileInfo();
    info.set_file_type(Gio.FileType.REGULAR);
    Object.assign(tote, {_serial: 0, _pending: new Map(), _metadataRequests: new Map(), _dismissedVersions: new Map(),
        _pinRequests: new Map(), _pinOrder: new Map(), _now: () => now,
        _query(_file, accept) { queries.push(accept); }, _glow() {}, _metadata() {}});
    const captures = ['file:///first.png', 'file:///second.png'];
    for (const uri of captures)
        tote._add(Gio.File.new_for_uri(uri), 'screenshot');
    queries.pop()(info);
    queries.pop()(info);
    tote._load();
    assert(tote._recent.slice(0, 2).map(({uri}) => uri).join() === captures.toReversed().join() &&
        toteValues.get('tote-recent')[0] === `screenshot:${now}:${captures[1]}`,
    'same-second captures keep arrival order across a save and reload with the original encoding');
    await until(() => !tote._saveId);
    delete tote._metadata;
    delete tote._query;
}
print('Stash saves: PASS (preview-only refresh, batching, flush before reload, same-second captures)');

{
    const values = new Map([['tote-dismissed', ['invalid', '42:0:5:https://example.test/file',
        ...Array.from({length: 101}, (_, i) => `42:0:5:file:///old-${i}`), '42:0:file:///missing-size']]]);
    const settings = {get_strv: key => values.get(key) ?? [], set_strv: (key, value) => values.set(key, value), set_int64() {}};
    const file = Gio.File.new_for_path('/tmp/Download: report.pdf');
    const uri = file.get_uri();
    const info = new Gio.FileInfo();
    info.set_file_type(Gio.FileType.REGULAR);
    info.set_size(48);
    info.set_attribute_uint64('time::modified', 42);
    info.set_attribute_uint32('time::modified-usec', 123);
    const completion = {id: 'original', name: file.get_basename(), path: file.get_path(), state: 'done', received: 48, total: 48};
    // Run the input setup from enable() with the Shell UI and D-Bus stubbed out.
    const startInputs = new Function('setToteDownloadSink', toteSource.match(
        /^        this\._load\(\);\n        this\._watchSources\(\);[\s\S]*?(?=^        this\._expiryId =)/mu)[0]);
    const start = () => {
        const stash = new ToteFeature({}, settings);
        const actor = {disconnectObject() {}, destroy() {}, remove_action() {}};
        Object.assign(stash, {
            _enabled: true, _serial: 0, _stats: {saves: 0}, _cancellable: new Gio.Cancellable(),
            _pending: new Map(), _metadataRequests: new Map(), _records: new Map(), _doneDownloads: new Set(),
            _completedDownloadUris: new Set(), _failedDownloads: new Map(), _closingContexts: new Map(),
            _monitors: new Map(), _pinMonitors: new Map(), _queryQueue: [], _thumbnailQueue: [], _shelfThumbnails: new Map(),
            _downloads: new DownloadStore(() => stash._syncDownloadTerminals(stash._downloads.items())),
            _query(_file, accept) { accept(info); },
            _metadata() { this._records.set(uri, {modified: '42:123', size: info.get_size()}); },
            _syncPinMonitors() {}, _queueRefresh() {}, _glow() {},
            _surface: {disable() {}}, _tooltip: {disable() {}}, _menuKeys: actor, _panel: {...actor, menu: {...actor, actor}}, _trayMenu: {...actor, actor},
            _contextAnchor: actor, _manager: {removeMenu() {}}, _unregisterPanelMenus() {},
            _signals: [], _dbus: {unexport() {}}, _closeDownloadBus() {}, _disconnectGeometry() {},
            _watchSources() {}, _syncPartialDownloads() {}, _openDownloadBus() {},
        });
        startInputs.call(stash, setToteDownloadSink);
        return stash;
    };
    const unregister = registerToteDownloadPublisher(() => publishToteDownloads('browser', [completion]));
    let stash;
    try {
        stash = start();
        assert(stash._dismissedVersions.size === 100 &&
            stash._dismissedVersions.keys().next().value === 'file:///old-1', 'loading keeps only the newest 100 valid dismissals');
        assert(stash._recent[0]?.uri === uri, 'the original completion appears before Clear');
        stash._clear();
        assert(stash._saveId && !stash._recent.length, 'Clear queues its save and removes the completion');
        stash.disable();
        assert(values.get('tote-dismissed').at(-1) === `42:123:48:${uri}` && !values.get('tote-recent')?.length,
            'disabling before the timer flushes Clear with the new dismissal');

        stash = start();
        stash._add(file, 'download', {metadata: info});
        assert(!stash._recent.length && !stash._visibleDownloads().length,
            'after re-enable the same browser completion and folder event stay cleared');
        info.set_size(96);
        publishToteDownloads('browser', [{...completion, id: 'replacement', received: 96, total: 96}]);
        assert(stash._recent[0]?.uri === uri, 'a different version of the file appears at the same URI');
    } finally {
        unregister();
        if (stash?._enabled)
            stash.disable();
    }
    print('Stash dismissed versions: PASS (Clear, disable, reload, replay and replacement)');
}

{
    const stash = new ToteFeature({}, {});
    const queries = [];
    const [first, second, third, renamed] = ['first', 'second', 'third', 'renamed'].map(name => `file:///${name}`);
    Object.assign(stash, {_pinned: [], _pinOrder: new Map(), _pinRequests: new Map(), _metadataRequests: new Map(), _serial: 0,
        _query(_file, accept) { queries.push(accept); }, _metadata() {}, _save() {}});
    for (const uri of [first, second, third, third])
        stash._pinUri(uri);
    queries[2]({});
    assert(!stash._pinned.length, 'a superseded pin query cannot validate a newer request');
    queries[3]({});
    queries[1]({});
    assert(stash._pinned.join() === [third, second].join(), 'newer validated pins go first when queries finish out of order');
    stash._pinUri(third);
    stash._pin(third);
    stash._renamePin(second, renamed);
    queries[4]({});
    queries[0]({});
    assert(stash._pinned.join() === [renamed, first].join(), 'a rename retains the pin order and unpinning cancels an in-flight re-pin');
    print('Stash pin order: PASS (out-of-order queries, re-pinning, renaming and unpinning)');
}

{
    const stash = new ToteFeature({}, {});
    const pinned = 'file:///pinned';
    const shot = 'file:///screenshot.png';
    const completed = 'file:///complete.txt';
    const rows = [
        {order: 1, state: 'active', uri: 'file:///active'},
        {order: 2, state: 'paused', uri: 'file:///paused'},
        {order: 3, state: 'failed', uri: 'file:///failed'},
        {order: 4, state: 'done', uri: completed},
    ];
    let saved = false;
    Object.assign(stash, {
        _pinned: [pinned], _recent: [pinned, shot].map(uri => ({uri})),
        _downloads: {items: () => rows}, _failedDownloads: new Map([[3, Infinity]]),
        _records: new Map(), _dismissedVersions: new Map(),
        _pending: new Map([[completed, {completion: true, completionOrders: new Set([4])}]]),
        _doneDownloads: new Set([4]), _save() { saved = true; }, _queueRefresh() {},
    });
    stash._clear();
    assert(saved && stash._recent.map(item => item.uri).join() === pinned && !stash._pending.has(completed) &&
        stash._visibleDownloads().map(item => item.order).join() === '2,1,3',
    'Clear preserves pinned, active, paused and failed rows and dismisses a pending completed download');
}

{
    const directory = Gio.File.new_for_path('/tmp/stash-downloads');
    const file = directory.get_child('overwritten.txt');
    const uri = file.get_uri();
    const now = 200000;
    const old = {uri, type: 'download', added: now - 20};
    const downloads = new ToteFeature({}, {});
    const queries = [];
    const previewDrops = [];
    let glows = 0, fullRefreshes = 0;
    let monitorChanged, rows, previews;
    const directoryInfo = new Gio.FileInfo();
    directoryInfo.set_file_type(Gio.FileType.DIRECTORY);
    Object.assign(downloads, {
        _enabled: true, _serial: 0, _lastSeen: 0, _pending: new Map(), _pinRequests: new Map(), _pinOrder: new Map(), _metadataRequests: new Map(),
        _doneDownloads: new Set(), _completedDownloadUris: new Set(), _failedDownloads: new Map(), _now: () => now,
        _recent: [{uri: 'file:///newer.txt', type: 'download', added: now}, old], _pinned: [],
        _downloads: new DownloadStore(rowsChanged => downloads._downloadsChanged(rowsChanged)),
        _downloadRates: new DownloadRates(),
        _partialDownloads: new PartialDownloadTracker(), _partialUpdate: Infinity, _downloadSenders: new Map(),
        _sources: [{file: directory, type: 'download'}], _monitors: new Map(),
        _closingContexts: new Map(), _contextAnchor: {set_position() {}, set_size() {}},
        _manager: {addMenu() {}, removeMenu() {}}, _records: new Map(), _surface: {disarm() {}, _queuePointer() {}},
        _dismissedVersions: new Map(),
        _panel: {menu: {isOpen: false, close() { this.isOpen = false; }}},
        _pinBlock: {}, _captureBlock: {}, _downloadBlock: {}, _shelfPanel: {sync() {}}, _syncShelfSections() {},
        _rows: new Map(), _previews: new Map(), _settings: {get_boolean: () => true},
        _query(target, accept, shouldStart) {
            if (target.equal(directory))
                accept(directoryInfo);
            else if (!shouldStart || shouldStart())
                queries.push(accept);
        },
        _watch(_target, changed) { monitorChanged = changed; return true; },
        _scan() {}, _glow() { glows++; }, _metadata() {}, _flushSave() {},
        _refresh() {
            fullRefreshes++;
            this._refreshPending = false;
            this._closeContext();
            this._syncDownloads();
        },
        _reconcile(_list, items) { rows = items; },
        _syncPreviews(uris, completed) {
            previews = uris;
            previewDrops.push(...uris.filter(value => completed.has(value)));
        },
    });
    const info = new Gio.FileInfo();
    info.set_file_type(Gio.FileType.REGULAR);
    info.set_size(48);
    info.set_attribute_uint64('time::modified', now - 1);
    downloads._watchSources();
    const monitorAdd = target => monitorChanged(target, null, Gio.FileMonitorEvent.CHANGES_DONE_HINT);
    downloads._add(file, 'download', {scan: true, metadata: info});
    monitorAdd(file);
    queries.shift()(info);
    assert(downloads._recent.at(-1) === old && !glows, 'scans and monitor events leave an existing recent in place');
    await until(() => !downloads._refreshId);

    downloads._context(uri, stashAnchor(32, 32));
    const context = downloads._contextMenu;
    const refreshesWithMenu = fullRefreshes;
    const transfer = {id: 'receive', name: 'Received file.txt', received: 24, total: 48, state: 'active'};
    downloads._downloads.setSource('swoop-share', [transfer]);
    await until(() => rows.some(row => row.id === transfer.id));
    downloads._downloads.removeSource('swoop-share');
    await until(() => !rows.some(row => row.id === transfer.id));
    const received = directory.get_child(transfer.name);
    const placeholder = info.dup();
    placeholder.set_size(0);
    monitorAdd(received);
    queries.shift()(placeholder);
    assert(!downloads._recent.some(row => row.uri === received.get_uri()) && !glows,
        'an empty Downloads placeholder does not create a recent or glow');
    monitorAdd(received);
    queries.shift()(info);
    await until(() => !downloads._refreshId);
    assert(rows.some(row => row.uri === received.get_uri()) && previews.includes(received.get_uri()) &&
        downloads._contextMenu === context && context.isOpen && fullRefreshes === refreshesWithMenu,
    'a monitor insertion updates the Downloads block and tray after the progress row goes, with the context menu open');

    const overwrite = {id: 'overwrite', name: file.get_basename(), path: file.get_path(),
        received: 24, total: 48, state: 'paused'};
    downloads._downloads.setSource('browser', [overwrite]);
    assert(context.isOpen && downloads._contextUri === uri, 'hiding a target defers closing its context menu');
    await until(() => context.destroyed);
    assert(context.closedImmediately && !downloads._contextMenu && !downloads._contextUri &&
        !rows.some(row => row === old) && !previews.includes(uri),
    'download sync closes the context menu for the hidden URI and removes its file row and preview');

    const done = {...overwrite, state: 'done'};
    downloads._downloads.setSource('browser', [done]);
    downloads._syncDownloadTerminals(downloads._downloads.items());
    assert(queries.length === 1, 'repeated terminal snapshots only queue one completion');
    await until(() => !downloads._refreshId);
    const pending = rows.find(row => row.id === done.id);
    assert(pending?.state === 'done' && !rows.includes(old) && !previews.includes(uri) && !previewDrops.length && glows === 1,
    'the overwrite keeps its done progress row and hides the old file while validation is pending');
    const row = {_tote: {label: {text: pending.name}, mime: pending.mime, status: {}, failed: false,
        bar: {}, toggleAction: null, toggle: {}, cancel: {}, actions: {}}};
    downloads._syncDownloadRow(row, pending);
    assert(row._tote.bar.fraction === 1, 'the overwrite progress bar stays full while validation is pending');
    downloads._add(file, 'download', {scan: true, metadata: info});
    assert(queries.length === 1 && downloads._visibleDownloads().some(row => row.id === done.id),
        'scan metadata cannot finish an overwrite in place of its query');
    monitorAdd(file);
    queries.shift()(info);
    assert(downloads._visibleDownloads().some(row => row.id === done.id), 'a superseded query cannot finish the overwrite');
    queries.shift()(info);
    await until(() => !downloads._refreshId);
    assert(downloads._recent[0].uri === uri && downloads._recent[0].added === now &&
        downloads._recent.filter(item => item.uri === uri).length === 1 && glows === 2 &&
        rows[0] === downloads._recent[0] && !rows.some(row => row.id === done.id) &&
        previews[0] === uri && previewDrops.join() === uri,
    'validation promotes the replacement at a tied timestamp, removes its progress row, and drops and glows once');

    const missing = {...done, id: 'missing'};
    downloads._downloads.setSource('browser', [missing]);
    await until(() => rows.some(row => row.id === missing.id));
    queries.shift()(null, true);
    await until(() => !downloads._refreshId && !downloads._saveId);
    assert(!rows.some(row => row.id === missing.id || row.uri === uri) &&
        !previews.includes(uri) && previewDrops.join() === uri && glows === 2,
    'a missing replacement drops the pending row without a preview drop or glow');
    downloads._downloads.removeSource('browser');

    const {CREATED, CHANGED, CHANGES_DONE_HINT, DELETED, MOVED_IN, MOVED_OUT, RENAMED} = Gio.FileMonitorEvent;
    const staging = directory.get_child('overwritten.txt.part');
    const partialRows = (items = rows) => items.filter(row => row.key === PARTIAL_DOWNLOAD_SOURCE);
    const menu = downloads._panel.menu;
    downloads._recent = [{uri: 'file:///newer.txt', type: 'download', added: now}, old];
    monitorChanged(staging, null, CREATED);
    queries.shift()(placeholder);
    await until(() => !downloads._refreshId);
    assert(partialRows().length === 1 && !rows.includes(old), 'a partial hides the old download during an overwrite');
    menu.isOpen = true;

    monitorChanged(staging, null, CHANGED);
    const trailingId = downloads._partialUpdateId;
    assert(!queries.length && trailingId, 'a throttled event has a trailing read scheduled');
    monitorChanged(staging, file, RENAMED);
    assert(!GLib.MainContext.default().find_source_by_id(trailingId), 'renaming cancels the trailing read');
    await until(() => !downloads._refreshId);
    assert(queries.length === 1 && partialRows().length === 1 && menu.isOpen && glows === 2,
        'the progress row remains visible while the rename completion awaits metadata');

    monitorAdd(file);
    queries.shift()(placeholder);
    assert(glows === 2, 'a superseded query cannot promote a rename completion');
    queries.shift()(placeholder);
    monitorAdd(file);
    queries.shift()(placeholder);
    await until(() => !downloads._refreshId);
    assert(menu.isOpen && rows[0]?.uri === uri && !partialRows().length &&
        downloads._recent[0].added === now && downloads._recent.filter(row => row.uri === uri).length === 1 &&
        glows === 3 && previewDrops.join() === [uri, uri].join(),
    'a confirmed empty overwrite replaces the progress row, promotes the new file, and glows once');

    const preexisting = directory.get_child('preexisting.txt.part');
    const finished = directory.get_child('preexisting.txt');
    const finishedUri = finished.get_uri();
    assert(!partialRows().length, 'a pre-existing partial with no activity has no progress row');
    monitorChanged(preexisting, finished, RENAMED);
    assert(queries.length === 1 && !downloads._recent.some(row => row.uri === finishedUri) && glows === 3,
        'renaming a pre-existing partial validates the destination before promotion');
    queries.shift()(placeholder);
    await until(() => !downloads._refreshId);
    assert(rows[0]?.uri === finishedUri && !partialRows().length && glows === 4 && previewDrops.at(-1) === finishedUri,
        'the source suffix confirms an empty completion even when the partial never had a row');

    // A real timer must update the row even when no other monitor event arrives.
    const retry = directory.get_child('retry.txt.part');
    monitorChanged(retry, null, CREATED);
    queries.shift()(info);
    monitorChanged(retry, null, CHANGED);
    monitorChanged(retry, null, CHANGES_DONE_HINT);
    assert(!queries.length, 'events inside the throttle window do not trigger immediate size reads');
    await until(() => queries.length > 0);
    assert(queries.length === 1, 'throttled events coalesce into one trailing size read');
    const grown = info.dup();
    grown.set_size(96);
    queries.shift()(grown);
    assert(downloads._downloads.items()[0]?.received === 96 &&
        downloads._partialUpdate === downloads._partialDownloads.nextExpiry(),
    'the trailing read publishes the last size and leaves only the expiry scheduled');

    const [deleted] = partialRows(downloads._downloads.items());
    monitorChanged(retry, null, DELETED);
    assert(!partialRows(downloads._downloads.items()).length && !downloads._partialUpdateId,
        'deleting a partial removes its row and expiry immediately');
    monitorChanged(retry, null, CREATED);
    queries.shift()(placeholder);
    await until(() => !downloads._refreshId);
    const [recreated] = partialRows();
    assert(partialRows().length === 1 && recreated.id !== deleted.id && recreated.received === 0,
        'recreating a partial at the same path shows exactly one fresh progress row');

    monitorChanged(retry, null, MOVED_OUT);
    assert(!partialRows(downloads._downloads.items()).length && !downloads._partialUpdateId && !queries.length,
        'moving a partial out removes its row and expiry immediately');
    await until(() => !downloads._refreshId);
    assert(!partialRows().length, 'the moved-out partial is gone from Stash');

    const outsidePartial = Gio.File.new_for_path('/tmp/elsewhere/moved-in.txt.part');
    for (const [label, name, other, event] of [
        ['CREATED', 'retry.txt', null, CREATED],
        ['CHANGES_DONE_HINT', 'closed.txt', null, CHANGES_DONE_HINT],
        ['MOVED_IN', 'moved-in.txt', outsidePartial, MOVED_IN],
    ]) {
        const target = directory.get_child(name);
        const targetUri = target.get_uri();
        const beforeGlows = glows;
        const beforeDrops = previewDrops.length;
        monitorChanged(target, other, event);
        assert(queries.length === 1, `${label} queries the final file`);
        queries.shift()(placeholder);
        assert(!downloads._recent.some(row => row.uri === targetUri) && glows === beforeGlows,
            `${label} keeps a zero-byte final file out of recents`);

        monitorChanged(target, other, event);
        queries.shift()(info);
        await until(() => !downloads._refreshId);
        assert(downloads._recent.filter(row => row.uri === targetUri).length === 1 && !partialRows().length &&
            glows === beforeGlows + 1 && previewDrops.length === beforeDrops,
        `${label} adds a non-empty file as an ordinary recent`);
    }
    downloads._pinned = ['file:///kept-pin.txt'];
    downloads._records.set(uri, {modified: `${now - 1}:0`, size: info.get_size()});
    downloads._clear();
    monitorAdd(file);
    queries.shift()(info);
    downloads._downloads.setSource('browser', [done]);
    await until(() => !downloads._refreshId);
    assert(!rows.some(row => row.uri === uri), 'a browser replay stays hidden while its dismissed path is checked');
    queries.shift()(info);
    await until(() => !downloads._refreshId);
    assert(!rows.some(row => row.uri === uri) && !previews.includes(uri) && !downloads._recent.length,
        'Clear survives monitor and browser replays of the same version');
    downloads._downloads.removeSource('browser');
    downloads._downloads.setSource('browser', [done]);
    const newer = info.dup();
    newer.set_attribute_uint32('time::modified-usec', 1);
    queries.shift()(newer);
    await until(() => !downloads._refreshId && !downloads._saveId);
    assert(rows[0]?.uri === uri && rows[0].order === undefined && previews.includes(uri),
        'a new file version at the dismissed path appears as a recent file row');
}
print('Stash downloads: PASS (D-Bus and rename completions, ordinary arrivals, partial removal, trailing reads)');

{
    const downloads = new ToteFeature({}, {});
    const item = {order: 1, received: 3000};
    const row = {};
    let summaryUpdates = 0;
    let updated = false;
    Object.assign(downloads, {_enabled: true, _downloads: {items: () => [item]}, _downloadRates: new DownloadRates(),
        _rows: new Map([['downloads:progress:1', row]]),
        _syncDownloadRow(actor, progress) { updated = actor === row && progress === item; },
        _syncDownloadSummary() { summaryUpdates++; },
        _queueRefresh() { throw new Error('number-only updates must not queue a Stash refresh'); }});
    downloads._downloadsChanged(false);
    assert(updated && summaryUpdates === 1, 'a number-only update syncs the existing row and ring in place');
}

{
    const uri = 'file:///full-size.jpg';
    const token = new Gio.Cancellable();
    const png = new GLib.Bytes(Uint8Array.of(137, 80, 78, 71));
    let finishDecode = null;
    let size = 20 * 1024 * 1024 + 1;
    const CopyTote = makeToteFeature(GdkPixbuf, cancelImage, withImageFallback,
        (file, _size, cancellable, options) => new Promise(resolve => {
            assert(file.get_uri() === uri && cancellable === token && options.mode === 'png',
                'Stash requests a full-resolution PNG from the helper');
            finishDecode = resolve;
        }));
    const copying = new CopyTote({}, {});
    Object.assign(copying, {_enabled: true, _cancellable: token, _query: (_file, done) => done({get_size: () => size})});
    copying._copyImage(uri);
    assert(!finishDecode, 'Stash preserves the 20 MiB limit for Copy Image');
    size--;
    copying._copyImage(uri);
    finishDecode(png);
    await until(() => copiedToteImages.length === 1);
    assert(copiedToteImages[0][1] === 'image/png' && copiedToteImages[0][2] === png,
        'Stash publishes the helper’s PNG bytes as-is');
    copying._copyImage(uri);
    token.cancel();
    finishDecode(png);
    await Promise.resolve();
    await Promise.resolve();
    assert(copiedToteImages.length === 1, 'Stash ignores a PNG that arrives after cancellation');
}

// Run the Stash thumbnail queue with a deterministic system thumbnailer.
{
    const recording = 'file:///recording.mp4';
    const broken = 'file:///broken.mp4';
    const cachedFailure = 'file:///cached-failure.mp4';
    const removed = 'file:///removed.mp4';
    const generated = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 256, 192);
    generated.fill(0x000000ff);
    const checks = [], generations = [], saves = [], failures = [], dimensions = [];
    let refreshes = 0;
    const cancellable = new Gio.Cancellable();
    // Keep real file reads while asserting the helper gets the legacy thumbnail box.
    const ThumbnailToteFeature = makeToteFeature(GdkPixbuf, cancelImage, withImageFallback,
        async (file, width, token, options) => {
            if (options.mode === 'info') {
                dimensions.push(file.get_uri());
                return {recognized: true, width: 208, height: 69};
            }
            assert(token === cancellable && width === 208 && options.height === 160 &&
                options.mode === 'box' && !options.orient, 'Stash sends original thumbnail dimensions and orientation to the helper');
            const [bytes] = await io(file, 'load_bytes_async', 'load_bytes_finish', token);
            if (bytes.get_data()[0] !== 1)
                throw new Error('Invalid image fixture');
            return GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, width, options.height);
        }, pixbuf => pixbuf, async () => { throw new Error('Failed stream fixture'); });
    const thumbnails = new ThumbnailToteFeature({}, {});
    Object.assign(thumbnails, {_enabled: true, _cancellable: cancellable, _records: new Map(),
        _pinned: [recording, broken, cachedFailure, removed], _recent: [],
        _thumbnailQueue: [], _thumbnailsActive: 0, _shelfThumbnails: new Map(), _stats: {thumbnailPeak: 0},
        _queueRefresh() { refreshes++; },
        _thumbnailFactory: {
            can_thumbnail(uri, mime, mtime) {
                checks.push(uri);
                return uri !== cachedFailure && mime === 'video/mp4' && mtime === 42;
            },
            async generate_thumbnail_async(uri, mime, token) {
                generations.push([uri, mime, token]);
                if (uri === broken)
                    throw new Error('Invalid video');
                return generated;
            },
            async save_thumbnail_async(pixbuf, uri, mtime, token) {
                saves.push([pixbuf, uri, mtime, token]);
                throw new Error('Thumbnail cache is read-only');
            },
            async create_failed_thumbnail_async(uri, mtime, token) {
                failures.push([uri, mtime, token]);
            },
        }});
    const info = new Gio.FileInfo();
    info.set_file_type(Gio.FileType.REGULAR);
    info.set_content_type('video/mp4');
    info.set_display_name('Recording');
    info.set_size(512);
    info.set_icon(new Gio.ThemedIcon({name: 'video-x-generic'}));
    info.set_attribute_uint64('time::modified', 42);
    info.set_attribute_uint32('time::modified-usec', 123);
    for (const uri of thumbnails._pinned)
        thumbnails._metadata(uri, info);
    const removedRecord = thumbnails._records.get(removed);
    thumbnails._records.delete(removed);
    await until(() => thumbnails._thumbnailsActive === 0);
    const preview = thumbnails._records.get(recording);
    const failed = thumbnails._records.get(broken);
    assert(!thumbnails._thumbnailQueue.length && !preview.loading && !failed.loading,
        'Stash releases every thumbnail request after generation, cache writes, or removal');
    assert(preview.pixbuf?.width === 208 && preview.pixbuf?.height === 156 && !preview.failed && refreshes === 5,
        'Stash refreshes with the aspect-preserving thumbnail even when saving it fails');
    assert(failed.failed && !failed.pixbuf && !removedRecord.pixbuf,
        'Stash keeps the fallback icon after generation fails and ignores removed records');
    thumbnails._metadata(broken, info);
    assert(checks.length === 4 && generations.length === 3 && generations.every(([uri, mime, token]) =>
        uri !== cachedFailure && mime === 'video/mp4' && token === cancellable),
        'Stash skips cached failures and does not retry failed records');
    assert(saves.length === 1 && saves[0][0] === generated && saves[0][1] === recording &&
        saves[0][2] === 42 && saves[0][3] === cancellable &&
        failures.length === 1 && failures[0][0] === broken && failures[0][1] === 42 && failures[0][2] === cancellable,
        'Stash caches the full thumbnail or failure with the file mtime in seconds');

    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-stash-thumbnails-XXXXXX'));
    const image = directory.get_child('image.png');
    const corrupt = directory.get_child('corrupt.png');
    try {
        image.replace_contents(Uint8Array.of(1), null, false, Gio.FileCreateFlags.NONE, null);
        corrupt.replace_contents(new Uint8Array(4), null, false, Gio.FileCreateFlags.NONE, null);
        const cachedInfo = (file, mime = 'video/mp4') => {
            const cached = info.dup();
            cached.set_content_type(mime);
            cached.set_attribute_byte_string('thumbnail::path', file.get_path());
            cached.set_attribute_boolean('thumbnail::is-valid', true);
            return cached;
        };
        const sized = cachedInfo(corrupt);
        sized.set_attribute_boolean('thumbnail::is-valid', false);
        sized.set_attribute_byte_string('thumbnail::path-xlarge', corrupt.get_path());
        sized.set_attribute_boolean('thumbnail::is-valid-xlarge', false);
        sized.set_attribute_byte_string('thumbnail::path-large', image.get_path());
        sized.set_attribute_boolean('thumbnail::is-valid-large', true);
        const sizedHit = 'file:///sized-cache.mp4';
        const genericHit = 'file:///generic-cache.mp4';
        const missingCache = 'file:///missing-cache.mp4';
        const cases = [
            [sizedHit, sized],
            [genericHit, cachedInfo(image)],
            [missingCache, cachedInfo(directory.get_child('missing.png'))],
            [image.get_uri(), cachedInfo(corrupt, 'image/png')],
            [cachedFailure, cachedInfo(corrupt)],
        ];
        const requests = [];
        const load = thumbnails._loadThumbnail.bind(thumbnails);
        thumbnails._loadThumbnail = request => {
            requests.push(request.uri);
            return load(request);
        };
        thumbnails._pinned = cases.map(([uri]) => uri);
        thumbnails._recent = [{uri: image.get_uri(), type: 'screenshot'}];
        for (const [uri, metadata] of cases)
            thumbnails._metadata(uri, metadata);
        await until(() => thumbnails._thumbnailsActive === 0);

        assert([sizedHit, genericHit].every(uri => thumbnails._records.get(uri).pixbuf),
            'Stash prefers a valid large cache entry over a stale generic entry and supports generic-only metadata');
        assert([missingCache, image.get_uri()].every(uri => {
            const record = thumbnails._records.get(uri);
            return record.pixbuf && !record.failed;
        }), 'Stash recovers from cache read and decode failures using the factory or the source image');
        assert(thumbnails._records.get(cachedFailure).failed &&
            checks.length === 6 && checks.slice(4).includes(missingCache) && checks.slice(4).includes(cachedFailure) &&
            generations.length === 4 && generations.at(-1)[0] === missingCache,
            'Stash checks the factory once per video cache miss and marks a failed record only if fallback cannot work');
        assert(!thumbnails._thumbnailQueue.length && requests.length === cases.length &&
            cases.every(([uri]) => requests.includes(uri) && !thumbnails._records.get(uri).loading),
            'Stash completes each cache fallback in its original queue slot');
        const {captureSource} = thumbnails._records.get(image.get_uri());
        assert(dimensions.length === 1 && dimensions[0] === image.get_uri() &&
            captureSource.width === 208 && captureSource.height === 69,
            'Stash reads native capture dimensions before publishing the small preview');
    } finally {
        for (const file of [image, corrupt, directory]) {
            if (file.query_exists(null))
                file.delete(null);
        }
    }

    thumbnails._panel = {menu: {isOpen: true}};
    preview.thumbnails.set('-large', directory.get_child('missing.png').get_path());
    const showRecording = () => thumbnails._syncShelfThumbnails([{uri: recording}], [{width: 348, height: 150, pixelScale: 1}]);
    const generate = () => thumbnails._generateThumbnail(recording, preview, cancellable, () => true);
    let attempts = 0;
    for (const generateFirst of [false, true]) {
        let complete;
        thumbnails._loadShelfThumbnail = () => {
            attempts++;
            return new Promise((resolve, reject) => {
                complete = generateFirst ? () => reject(new Error('Decode failed')) : () => resolve(null);
            });
        };
        showRecording();
        const shelf = thumbnails._shelfThumbnails.get(recording);
        assert(shelf.queued && !shelf.pixbuf, 'Stash queues the larger decode while showing the small preview');
        if (generateFirst)
            await generate();
        complete();
        await until(() => thumbnails._thumbnailsActive === 0);
        const beforeRefresh = attempts;
        showRecording();
        showRecording();
        assert(!shelf.queued && attempts === beforeRefresh, 'a failed sharp decode is released without retrying on refresh');
        if (!generateFirst)
            await generate();
        assert(shelf.pixbuf === generated && preview.pixbuf.width === 208,
            'a generated thumbnail reaches the shelf even if the sharp decode fails, with a small preview kept separately');
        thumbnails._clearShelfThumbnails();
    }
}
print('Stash video thumbnails: PASS (cache fallback, generation, removal, sharp decode failure and recovery)');

// Run the real context menu and metadata mapping against local and remote records.
const stashDirectory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-stash-menu-XXXXXX'));
const stashFile = stashDirectory.get_child('share.txt');
stashFile.replace_contents(new Uint8Array(4), null, false, Gio.FileCreateFlags.NONE, null);
const stashUri = stashFile.get_uri(), stashShares = [];
let stashPanelClosed = false;
Object.assign(tote, {_surface: {disarm() {}}, _closingContexts: new Map(), _manager: {addMenu() {}, removeMenu() {}},
    _contextAnchor: {set_position() {}, set_size() {}},
    _panel: {menu: {close(options) { stashPanelClosed = options.animate === false; }}}});
const stashRow = stashAnchor(80, 32);
const stashRowButton = stashAnchor(32, 32, stashRow);
stashRow._tote = {button: stashRowButton};
setQuickShareEntry({busy: () => false, share(selection) {
    assert(!tote._contextMenu && stashPanelClosed, 'Stash closes its context and panel before sharing');
    stashShares.push(selection); return true;
}});
try {
    for (const [uri, mime, type, available, present] of [
        [stashUri, 'text/plain', Gio.FileType.REGULAR, true, true],
        [stashUri, 'image/png', Gio.FileType.REGULAR, true, true],
        [stashUri, 'inode/directory', Gio.FileType.DIRECTORY, true, false],
        [stashUri, 'inode/fifo', Gio.FileType.SPECIAL, true, false],
        ['sftp://host/share.txt', 'text/plain', Gio.FileType.REGULAR, true, false],
        [stashUri, 'text/plain', Gio.FileType.REGULAR, false, false],
    ]) {
        if (!available) setQuickShareEntry(null);
        tote._pinned = [uri];
        tote._records.set(uri, {modified: '0:0', loading: true});
        const info = new Gio.FileInfo();
        info.set_file_type(type); info.set_content_type(mime); info.set_display_name('share.txt');
        info.set_size(4);
        info.set_icon(new Gio.ThemedIcon({name: 'text-x-generic'}));
        tote._metadata(uri, info);
        assert(tote._records.get(uri).type === type, 'Stash metadata retains the file type for menu eligibility');
        tote._context(uri, stashRowButton);
        const menu = tote._contextMenu;
        const copy = menu.rows.findIndex(row => row.label === (mime === 'image/png' ? 'Copy image' : 'Copy'));
        const share = menu.rows.findIndex(row => row.label === 'Send to nearby device…');
        assert((share >= 0) === present && copy >= 0, 'Stash sharing requires an available feature and a local regular file');
        assert(menu.styleClass === 'chromeos-tote-item-menu' && !menu.rows.some(row => row.label === 'separator') &&
            menu.rows.at(-1).label === 'Unpin', 'the pinned item menu has its own surface and no Remove group');
        if (present) {
            assert(share === copy + 1 && menu.rows[share + 1].label === 'Unpin' &&
                menu.rows[share].icon.get_file().get_basename() === 'andromeda-quick-share-symbolic.svg',
            'Stash sharing follows Copy or Copy image with its symbolic icon');
            stashPanelClosed = false;
            await menu.rows[share].callback();
            assert(menu.closedImmediately && stashShares.at(-1).paths[0] === stashFile.get_path(),
                'Stash passes the local path after closing its menu');
        }
    }
    assert(stashShares.length === 2, 'both file and image menus dispatch through the entry');
    setQuickShareEntry({busy: () => false, share() { throw new Error('unexpected share'); }});
    tote._records.delete(stashUri);
    tote._pinned = [];
    const anchorWidths = [];
    tote._contextAnchor.set_size = width => anchorWidths.push(width);
    tote._context(stashUri, stashRowButton);
    tote._context(stashUri, stashAnchor(24, 24, {}));
    assert(anchorWidths.join() === '80,24', 'the drag surface open button resolves to the whole row and More keeps its own anchor');
    assert(!tote._contextMenu.rows.some(row => row.label === 'Send to nearby device…'), 'Stash hides sharing until metadata is known');
    assert(tote._contextMenu.rows.map(row => row.label).join(', ') === 'Show in folder, Copy, Pin, separator, Remove',
        'Unpinned item menus have one separator before Remove');

    const previous = tote._contextMenu;
    tote._queueContextClose();
    assert(previous.isOpen && tote._contextCloseId, 'closing the panel defers the item menu close');
    tote._context(stashUri, stashRowButton);
    const replacement = tote._contextMenu;
    await until(() => !tote._contextCloseId);
    assert(replacement.isOpen, 'the deferred close leaves a replacement menu open');
    tote._queueContextClose();
    assert(replacement.isOpen, 'the current menu stays open until the idle');
    await until(() => replacement.destroyed);

    const info = stashFile.query_info('standard::type,standard::size,time::modified,time::modified-usec',
        Gio.FileQueryInfoFlags.NONE, null);
    tote._recent = [{uri: stashUri, type: 'download', added: tote._now()}];
    tote._context(stashUri, stashRowButton);
    tote._contextMenu.rows.at(-1).callback();
    tote._add(stashFile, 'download', {metadata: info});
    assert(!tote._recent.length && stashFile.query_exists(null), 'Remove leaves the file and blocks its late monitor event');
    await until(() => !tote._saveId);
} finally {
    setQuickShareEntry(null);
    tote._closeContext();
    await until(() => !tote._closingContexts.size);
    stashFile.delete(null);
    stashDirectory.delete(null);
}
print('Stash menus: PASS (file/image groups, sharing, deferred close, Remove replay)');

// Fake the D-Bus and HID++ transports. The real model owns the shared proxies and
// fans out changes, including initialization after subscribers come and go.
const batteryProxies = [];
const modelErrors = [];
// The model enumerates UPower devices on the connection; this fixture has none to report.
const proxyGio = {Cancellable: Gio.Cancellable, DBusCallFlags: Gio.DBusCallFlags,
    DBus: {system: {call() {}}}, DBusProxy: {
    makeProxyWrapper(xml) {
        return class Proxy {
            constructor(bus, name, path, ready, cancellable) {
                Object.assign(this, {xml, path, ready, cancellable, handlers: new Map(),
                    IsPresent: true, Percentage: 50, State: 2, OnBattery: true});
                batteryProxies.push(this);
            }
            connectObject(name, callback) { this.handlers.set(name, callback); }
            disconnectObject() { this.handlers.clear(); }
            connectSignal(name, callback) { this.handlers.set(name, callback); return name; }
            disconnectSignal(name) { this.handlers.delete(name); }
            EnumerateDevicesRemote(callback) { callback([[]], null); }
            emit() { this.handlers.get('g-properties-changed')?.(); }
            run_dispose() { this.disposed = true; }
        };
    },
}};
const modelSource = ['lib/asyncProxy.js', 'lib/batteryModel.js']
    .map(path => read(path).replace(/^import[^;]+;\n/gmu, '').replaceAll('export ', '')).join('\n');
const model = new Function('Gio', 'GLib', 'logError', 'HidppBattery', 'mergePeripherals', 'upowerPeripheral',
    `${modelSource}\nreturn batteryModel;`)(
    proxyGio, GLib, error => modelErrors.push(error), class { start() {} stop() {} }, mergePeripherals, upowerPeripheral);
const readState = new Function('GLib', batterySource.replace(/^import[^;]+;\n/gmu, '')
    .replaceAll('export ', '') + '\nreturn readBatteryState;')(GLib);
const readings = [];
const releaseBar = model.ref(() => readings.push(readState(model.device, model.profiles, model.upower)));
let qsChanges = 0;
const releaseQS = model.ref(() => qsChanges++);
assert(batteryProxies.length === 3 && batteryProxies.filter(proxy => proxy.path.endsWith('/DisplayDevice')).length === 1,
    'both consumers must share exactly one DisplayDevice proxy and one set of supporting proxies');
for (const proxy of batteryProxies)
    proxy.ready(proxy, null);
assert(readings.length === 3 && qsChanges === 3,
    'initialization must notify all consumers without waiting for a property change');
model.device.Percentage = 15;
model.device.emit();
assert(readings.at(-1).profile === 'error' && qsChanges === 4,
    'battery percentage changes must fan out to the icon and Quick Settings');
model.upower.OnBattery = false;
model.upower.emit();
assert(readings.at(-1).attribution === 'bolt', 'OnBattery must retain precedence over a lagging Device.State');
model.profiles.ActiveProfile = 'power-saver';
model.profiles.emit();
assert(readings.at(-1).attribution === 'bolt' && readings.at(-1).profile === 'powerSave',
    'Power Saver on AC must show the bolt with the Power Saver fill');
model.upower.OnBattery = true;
model.upower.emit();
assert(readings.at(-1).attribution === 'plus' && readings.at(-1).profile === 'powerSave',
    'Power Saver on battery must show the plus with the Power Saver fill');
model.upower.OnBattery = false;
model.device.State = 5;
model.device.ChargeThresholdEnabled = true;
model.device.emit();
assert(readings.at(-1).attribution === 'plus' && readings.at(-1).profile === 'powerSave',
    'Power Saver paused at the charge limit must show the plus with the Power Saver fill');
model.profiles.ActiveProfile = 'balanced';
model.profiles.emit();
assert(readings.at(-1).attribution === 'defend', 'charge protection must retain its battery attribution');
releaseQS();
releaseQS();
const previousQS = qsChanges;
assert(!batteryProxies.some(proxy => proxy.disposed), 'independent releases must leave remaining users connected');
model.device.State = 0;
model.device.emit();
assert(readings.at(-1).attribution === 'question' && qsChanges === previousQS,
    'unknown battery state retains its question glyph and released consumers receive no further callbacks');
model.device.IsPresent = false;
model.device.emit();
assert(readings.at(-1) === null, 'no battery must preserve the stock power icon');
const staleChange = model.device.handlers.get('g-properties-changed');
releaseBar();
assert(batteryProxies.every(proxy => proxy.disposed && proxy.cancellable.is_cancelled() && !proxy.handlers.size) &&
    !model.device && !model.profiles && !model.upower && !model._users.size,
    'last unref must cancel initialization, disconnect watches and dispose all proxies');
const releaseNew = model.ref(() => qsChanges++);
for (const proxy of batteryProxies.slice(0, 3))
    proxy.ready(proxy, null);
staleChange();
releaseBar();
assert(qsChanges === previousQS && batteryProxies.length === 6 && model._users.size === 1,
    'late callbacks and repeated old unrefs must not affect a re-enabled model');
model.disable();
releaseNew();
// AsyncProxy disposes a pending proxy only once its canceled init returns.
assert(batteryProxies.slice(3).every(proxy => !proxy.disposed && proxy.cancellable.is_cancelled()),
    'disable must cancel pending initialization without disposing a proxy still initializing');
for (const proxy of batteryProxies.slice(3))
    proxy.ready(proxy, new GLib.Error(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED, 'cancelled'));
assert(batteryProxies.every(proxy => proxy.disposed) && !model._users.size && !modelErrors.length,
    'extension disable must release all proxies even with outstanding references');
for (const source of [batterySource, read('features/quickSettings.js')])
    assert(source.includes('batteryModel.ref(') && source.includes('this._releaseBattery?.()') &&
        !source.includes('makeProxyWrapper'), 'each feature must acquire and release the shared model');
print('shared battery: PASS (one proxy, initialization, fan-out, behavior, independent releases, cancellation, disable)');

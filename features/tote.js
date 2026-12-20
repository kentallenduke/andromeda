import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from '../lib/st.js';


import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {registerPanelMenuManager} from '../lib/panelMenus.js';
import {addCompactButton} from '../lib/compactCircle.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {addMenuPanel} from '../lib/menuPanel.js';
import {bindCardScrollbar} from '../lib/cardScrollbar.js';
import {HoverTooltip} from '../lib/hoverTooltip.js';
import {placeInStatusArea} from '../lib/panelOrder.js';
import {addSoftShadow} from '../lib/softShadow.js';
import {refreshStash} from '../lib/toteScripts.js';
import {syncBrowserHosts, watchBrowserInstalls} from '../lib/browserHost.js';
import {ToteDragSurface} from '../lib/toteDragSurface.js';
import {ageText, captureDecodeSize, captureMaskSize, captureMosaic, captureThumbnailSizing, clearableItems, fileDetail,
    fileVersion, freshRecents, insertPin, insertRecent, MAX_RECENT_AGE, MAX_RECENTS, rememberDismissedVersion, shelfFocusIndex,
    THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT} from '../lib/toteShelf.js';
import {sameRect} from '../lib/rect.js';
import {motionTimeline, stopMotionTimeline} from '../lib/motionTimeline.js';
import {DownloadRates, DownloadStore, downloadStatus, isDownloadPlaceholder, PARTIAL_DOWNLOAD_SOURCE, PartialDownloadTracker,
    partialDownloadSuffix, setToteDownloadSink, STASH_BUS_NAME, STASH_INTERFACE, STASH_INTERFACE_XML, STASH_PATH,
    unpackDownloadSnapshot} from '../lib/toteDownloads.js';
import {currentBrowserTheme, setBrowserThemeSink} from '../lib/browserTheme.js';
import {quickShareAvailable, shareWithQuickShare} from '../lib/quickShareEntry.js';
import {io} from '../lib/desktopStore.js';
import {cancelImage, decodeImage} from '../lib/widgets/imageData.js';
import {imageInfoFallback, pixbufFromImage, streamPixbufFallback, withImageFallback} from '../lib/widgets/imagePixbuf.js';
import {coverCrop} from '../lib/widgets/imageSizing.js';

import {isUserSession} from '../lib/sessionMode.js';
const ShelfBox = GObject.registerClass(
class ShelfBox extends St.BoxLayout {
    vfunc_get_preferred_height(width) {
        // StViewport sizes its scrolling content from the minimum height.
        const [, height] = super.vfunc_get_preferred_height(width);
        return [height, height];
    }
});

const DownloadBar = GObject.registerClass(
class DownloadBar extends St.Widget {
    _init() {
        super._init({style_class: 'chromeos-tote-download-track', x_expand: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._fill = new St.Widget({style_class: 'chromeos-tote-download-fill'});
        this.add_child(this._fill);
        this._fraction = 0;
        this._offset = 0;
        const settings = St.Settings.get();
        const sync = () => this._syncAnimation();
        this.connect('notify::mapped', sync);
        settings.connectObject('notify::enable-animations', sync, 'notify::reduced-motion', sync, this);
        this.connect('destroy', () => {
            settings.disconnectObject(this);
            this._stop();
        });
    }

    get fraction() {
        return this._fraction;
    }

    set fraction(value) {
        if (value === this._fraction)
            return;
        this._fraction = value;
        this._syncAnimation();
    }

    _syncAnimation() {
        const settings = St.Settings.get();
        const animate = this._fraction === null && this.mapped && settings.enable_animations &&
            settings.reducedMotion !== St.ReducedMotion.REDUCE;
        if (!animate)
            this._stop();
        else if (!this._timeline) {
            this._timeline = new Clutter.Timeline({actor: this, duration: 2400, repeat_count: -1});
            this._timeline.connectObject('new-frame', timeline => {
                this._offset = 1 - Math.abs(1 - 2 * timeline.get_progress());
                this.queue_relayout();
            }, this);
            this._timeline.start();
        }
        const opacity = this._fraction === null && !animate ? Math.round(255 * 0.35) : 255;
        if (this._fill.opacity !== opacity)
            this._fill.opacity = opacity;
        this.queue_relayout();
    }

    _stop() {
        if (!this._timeline)
            return;
        this._timeline.disconnectObject(this);
        this._timeline.stop();
        this._timeline.set_actor(null);
        this._timeline = null;
        this._offset = 0;
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const width = box.x2 - box.x1;
        const fill = Math.round(width * (this._fraction ?? (this._timeline ? 0.3 : 1)));
        const offset = Math.round((width - fill) * this._offset);
        const x = this.get_text_direction() === Clutter.TextDirection.RTL ? width - fill - offset : offset;
        this._fill.allocate(new Clutter.ActorBox({x1: x, y1: 0, x2: x + fill, y2: box.y2 - box.y1}));
    }
});

const DownloadRing = GObject.registerClass(
class DownloadRing extends St.DrawingArea {
    _init(size, stroke) {
        super._init({style_class: 'chromeos-tote-download-ring', width: size, height: size,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._stroke = stroke;
        this._fraction = null;
        this.connect('repaint', () => {
            const cr = this.get_context();
            try {
                const [width, height] = this.get_surface_size();
                const radius = Math.round((Math.min(width, height) - this._stroke) / 2);
                if (radius <= 0)
                    return;
                const theme = this.get_theme_node();
                const start = -Math.PI / 2;
                const draw = (color, alpha, fraction) => {
                    cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, alpha);
                    cr.arc(Math.round(width / 2), Math.round(height / 2), radius, start, start + 2 * Math.PI * fraction);
                    cr.stroke();
                };
                cr.setLineWidth(this._stroke);
                draw(theme.get_foreground_color(), 0.2, 1);
                if (this._fraction !== 0)
                    draw(theme.get_color('-andromeda-download-accent'), this._fraction === null ? 0.35 : 1,
                        this._fraction ?? 1);
            } finally {
                cr.$dispose();
            }
        });
    }

    setFraction(fraction) {
        if (this._fraction === fraction)
            return;
        this._fraction = fraction;
        this.queue_repaint();
    }
});

// The existing cache and image decoder still work without the factory.
const {default: GnomeDesktop} = await import('gi://GnomeDesktop?version=4.0').catch(() => ({}));

const MAX_METADATA_REQUESTS = 8;
const MAX_THUMBNAIL_REQUESTS = 3;
// Tray preview animations, from Chromium's ash/system/holding_space/
// holding_space_tray_icon{,_preview}.cc.
const PREVIEW_SIZE = 22;
const PREVIEW_OFFSET = 13;
const DOWNLOAD_PREVIEW = Symbol('download-preview');
const FAILED_DISPLAY_MS = 5000;
const DOWNLOAD_STATE_PRIORITY = {active: 0, paused: 0, failed: 1, done: 2};
const BOUNCE_DELAY = 150;
const BOUNCE_SEGMENT = 250;
const SHIFT_DURATION = 250;
const DELAY_INCREMENT = 50;
const EASE_OUT_4 = [1, 0, 0.8, 1];
const FAST_OUT_SLOW_IN = [0.4, 0, 0.2, 1];
const FAST_OUT_SLOW_IN_3 = [0.2, 0, 0, 1];
const THUMBNAIL_SUFFIXES = ['-large', '-xlarge', '-xxlarge', '-normal', ''];
const VERSION_ATTRIBUTES = 'time::modified,time::modified-usec,standard::size';
const ATTRIBUTES = [
    'standard::type,standard::name,standard::display-name,standard::icon,standard::content-type',
    ...THUMBNAIL_SUFFIXES.flatMap(suffix => [`thumbnail::path${suffix}`, `${Gio.FILE_ATTRIBUTE_THUMBNAIL_IS_VALID}${suffix}`]),
    VERSION_ATTRIBUTES,
].join(',');
const TOTE_INTERFACE = 'org.gnome.Shell.Extensions.Andromeda.Tote';
const TOTE_PATH = '/org/gnome/Shell/Extensions/Andromeda/Tote';
const DOWNLOAD_RATE_LIMIT = 10;
const DOWNLOAD_RATE_WINDOW_US = GLib.USEC_PER_SEC;
const STASH_ACCESSIBLE_NAME = 'Stash: recent screen captures, downloads, and pinned files';
const INTERFACE = `<node><interface name="${TOTE_INTERFACE}">
    <method name="Pin"><arg type="as" direction="in" name="uris"/></method>
    <method name="Unpin"><arg type="as" direction="in" name="uris"/></method>
</interface></node>`;
const downloadRowKey = item => `downloads:progress:${item.order}`;
const downloadRateKey = item => item.key === PARTIAL_DOWNLOAD_SOURCE
    ? `${item.path}${item.partialSuffix}` : `${item.key}/${item.id}`;
const tracksDownloadRate = item => item.state === 'active' && !item.origin.startsWith('From ');
const modifiedTime = info => `${info.get_attribute_uint64('time::modified')}:${info.get_attribute_uint32('time::modified-usec')}`;

export class ToteFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._enabled = true;
        this._geometryDestroyed = false;
        this._cancellable = new Gio.Cancellable();
        this._queueBrowserHosts();
        this._monitors = new Map();
        this._pinMonitors = new Map();
        this._pending = new Map();
        this._pinRequests = new Map();
        this._pinOrder = new Map();
        this._metadataRequests = new Map();
        this._records = new Map();
        this._queryQueue = [];
        this._queriesActive = 0;
        this._thumbnailQueue = [];
        this._thumbnailsActive = 0;
        this._shelfThumbnails = new Map();
        try {
            this._thumbnailFactory = GnomeDesktop?.DesktopThumbnailFactory.new(
                GnomeDesktop.DesktopThumbnailSize.LARGE) ?? null;
            if (this._thumbnailFactory) {
                Gio._promisify(this._thumbnailFactory, 'generate_thumbnail_async');
                Gio._promisify(this._thumbnailFactory, 'save_thumbnail_async');
                Gio._promisify(this._thumbnailFactory, 'create_failed_thumbnail_async');
            }
        } catch {
            this._thumbnailFactory = null;
        }
        this._rows = new Map();
        this._downloadRates = new DownloadRates();
        this._downloads = new DownloadStore(rowsChanged => this._downloadsChanged(rowsChanged),
            (source, items, observedPath) => this._sampleDownloads(source, items, observedPath));
        this._partialDownloads = new PartialDownloadTracker();
        this._partialUpdate = Infinity;
        this._partialUpdateId = 0;
        this._downloadSenders = new Map();
        this._downloadCalls = new Map();
        this._doneDownloads = new Set();
        this._completedDownloadUris = new Set();
        this._failedDownloads = new Map();
        this._downloadRefreshPending = false;
        this._stats = {rowsCreated: 0, saves: 0, thumbnailPeak: 0, metadataPeak: 0};
        this._closingContexts = new Map();
        this._menuAreas = new Map();
        this._staleMenus = new Set();
        this._contextCloseId = 0;
        this._headerFocusId = 0;
        this._pinned = [];
        this._recent = [];
        this._serial = 0;
        // The startup scan only picks up files that arrived while Stash wasn't running,
        // so items the user removed stay removed.
        this._lastSeen = this._settings.get_int64('tote-last-seen');
        this._dragHelper = null;
        // Place the drag helper window under the pointer when it maps.
        global.display.connectObject('window-created', (_display, window) => {
            const helper = this._dragHelper;
            if (!helper || window.get_pid() !== helper.pid)
                return;
            helper.window = window;
            window.connectObject('shown', () => {
                window.disconnectObject(helper);
                if (!this._enabled || this._dragHelper !== helper)
                    return;
                const [x, y] = global.get_pointer();
                const rect = window.get_frame_rect();
                window.move_frame(true, x - Math.round(rect.width / 2), y - Math.round(rect.height / 2));
                window.make_above();
                Main.activateWindow(window);
                this._dismissOnClickOutside(helper, window);
            }, 'unmanaged', () => {
                window.disconnectObject(helper);
                helper.window = null;
            }, helper);
        }, this);
        this._panel = new PanelMenu.Button(0.5, 'Stash');
        this._panel._tooltipName = 'Stash';
        this._panel.accessible_name = STASH_ACCESSIBLE_NAME;
        this._panel.add_style_class_name('chromeos-tote-button');
        addCompactButton(this._panel, Main.panel, St.ThemeContext.get_for_stage(global.stage));
        // The panel button stretches its child to the full bar height; center the
        // fixed-size preview stack instead of pinning it to the top.
        this._tray = new St.Widget({layout_manager: new Clutter.BinLayout(),
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._tray.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._panel.add_child(this._tray);
        // Previews drop in from above the bar, hidden until they enter the button.
        this._panel.clip_to_allocation = true;
        this._previews = new Map();
        const {menu} = this._panel;
        this._tooltip = new HoverTooltip({allow: () => menu.isOpen, warm: false});
        this._tooltip.enable();
        // Install before the panel registers PopupMenuManager's capture controller.
        this._menuKeys = new Clutter.KeyController();
        this._menuKeys.connectObject('key-press', controller => this._shelfKey(controller.get_key()[1]), this);
        menu.actor.add_action_full('andromeda-stash-keys', Clutter.EventPhase.CAPTURE, this._menuKeys);
        Main.panel.addToStatusArea(`${this._extension.uuid}-tote`, this._panel);
        placeInStatusArea(this._panel, 'tote');
        this._manager = new PopupMenu.PopupMenuManager(this._panel);
        this._unregisterPanelMenus = registerPanelMenuManager(this._manager);
        this._surface = new ToteDragSurface(this);
        this._surface.enable();
        menu.connectObject('open-state-changed', (_menu, open) => {
            this._tooltip.hide();
            if (open) {
                this._menuOpened(menu);
                this._skipHeaderFocus();
                this._queueRefresh();
            } else {
                this._queueContextClose();
            }
        }, 'menu-closed', () => {
            // An instant close emits this before isOpen flips and while unmapping.
            this._queueRefresh();
        }, this);
        this._panel.connectObject('stage-views-changed', () => {
            if (this._panel.menu.isOpen)
                this._queueRefresh();
        }, this);
        this._trayMenu = new PopupMenu.PopupMenu(this._panel, 0.5, St.Side.TOP);
        Main.uiGroup.add_child(this._trayMenu.actor);
        this._trayMenu.actor.hide();
        this._trayMenu.connectObject('open-state-changed', (_menu, open) => {
            if (open)
                this._menuOpened(this._trayMenu);
        }, this);
        this._manager.addMenu(this._trayMenu);
        this._contextAnchor = new Clutter.Actor({opacity: 0});
        Main.uiGroup.add_child(this._contextAnchor);
        this._previewAction = this._trayMenu.addAction('Hide previews', () => this._settings.set_boolean(
            'tote-previews', !this._settings.get_boolean('tote-previews')));
        this._panel.connectObject('captured-event', (_actor, event) => {
            // PopupMenu's controller on the tray button handles Down in bubble phase.
            if (event.type() === Clutter.EventType.KEY_PRESS && event.get_key_symbol() === Clutter.KEY_Down) {
                // Like PopupMenu, let Caps Lock and Num Lock through.
                const [pressed, latched] = event.get_key_state();
                if (!pressed && !latched)
                    return this._shelfKey(Clutter.KEY_Down);
            }
            if (event.type() !== Clutter.EventType.BUTTON_PRESS || event.get_button() !== 3)
                return Clutter.EVENT_PROPAGATE;
            this._panel.menu.close();
            this._previewAction.label.text = this._settings.get_boolean('tote-previews')
                ? 'Hide previews' : 'Show previews';
            this._trayMenu.toggle();
            return Clutter.EVENT_STOP;
        }, this);
        this._signals = ['tote-pinned', 'tote-recent'].map(key =>
            this._settings.connect(`changed::${key}`, () => {
                if (!this._saving)
                    this._load();
            }));
        this._signals.push(this._settings.connect('changed::tote-previews', () => this._queueRefresh()));
        this._dbus = Gio.DBusExportedObject.wrapJSObject(INTERFACE, {
            Pin: uris => uris.forEach(uri => this._pinUri(uri)),
            Unpin: uris => {
                uris.forEach(uri => {
                    this._pinRequests.delete(uri);
                    this._pinOrder.delete(uri);
                    this._metadataRequests.delete(uri);
                });
                this._pinned = this._pinned.filter(uri => !uris.includes(uri));
                this._save();
            },
        });
        this._dbus.export(Gio.DBus.session, TOTE_PATH);
        this.refreshFiles();
        this._sources = this._sourceDirectories();
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._scaleFactor = this._themeContext.scale_factor;
        Main.layoutManager.connectObject('monitors-changed', () => this._queueGeometryChange(), this);
        global.display.connectObject('workareas-changed', () => this._workAreaChanged(), this);
        this._themeContext.connectObject('notify::scale-factor', () => this._queueGeometryChange(), this);
        for (const actor of [this._panel.menu.actor, this._trayMenu.actor]) {
            actor.connectObject('destroy', () => {
                this._enabled = false;
                cancelImage(this._cancellable);
                this._clearShelfThumbnails();
                this._disconnectGeometry();
                for (const field of ['_expiryId', '_glowId', '_refreshId', '_saveId', '_failedDownloadId', '_partialUpdateId', '_contextCloseId', '_headerFocusId']) {
                    if (this[field])
                        GLib.source_remove(this[field]);
                    this[field] = 0;
                }
            }, this);
        }
        this._load();
        this._watchSources();
        setToteDownloadSink((key, items, actions) => {
            if (this._enabled) {
                this._downloads.setSource(key, items, actions);
                this._syncPartialDownloads();
            }
        });
        this._openDownloadBus();
        this._expiryId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3600, () => {
            this._pruneRecents();
            this._validate();
            this._watchSources();
            this._save();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _queueBrowserHosts() {
        if (!isUserSession(Main.sessionMode))
            return;
        const cancellable = new Gio.Cancellable();
        this._browserHostsCancellable = cancellable;
        const sync = () => {
            void syncBrowserHosts(this._extension.path, cancellable).catch(error => {
                if (!cancellable.is_cancelled())
                    logError(error, 'Setting up Andromeda Stash browser downloads');
            });
        };
        this._stopBrowserInstalls = watchBrowserInstalls(sync);
        this._browserHostsIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._browserHostsIdle = 0;
            sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    async _openDownloadBus() {
        const cancellable = new Gio.Cancellable();
        this._downloadBusCancellable = cancellable;
        let connection;
        try {
            const address = Gio.dbus_address_get_for_bus_sync(Gio.BusType.SESSION, null);
            const flags = Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION;
            connection = await io(Gio.DBusConnection, 'new_for_address', 'new_for_address_finish',
                address, flags, null, cancellable);
            if (!this._enabled || this._downloadBusCancellable !== cancellable) {
                connection.close(null, null);
                return;
            }
            this._downloadBus = connection;
            this._downloadBusClosedId = connection.connect('closed', () => this._closeDownloadBus());
            const iface = Gio.DBusNodeInfo.new_for_xml(STASH_INTERFACE_XML).lookup_interface(STASH_INTERFACE);
            this._downloadRegistrationId = connection.register_object(STASH_PATH, iface,
                (_bus, _sender, _path, _iface, method, params, invocation) => {
                    if (method === 'GetTheme') {
                        invocation.return_value(new GLib.Variant('(s)', [currentBrowserTheme()]));
                        return;
                    }
                    if (method !== 'SetDownloads')
                        return;
                    try {
                        this._setDBusDownloads(params, invocation);
                    } catch (error) {
                        logError(error, 'Updating Stash downloads');
                    } finally {
                        invocation.return_value(null);
                    }
                }, null, null);
            setBrowserThemeSink(theme => {
                if (this._downloadBus === connection && !connection.is_closed()) {
                    try {
                        connection.emit_signal(null, STASH_PATH, STASH_INTERFACE, 'ThemeChanged',
                            new GLib.Variant('(s)', [theme]));
                    } catch (error) {
                        logError(error, 'Broadcasting Stash browser theme');
                    }
                }
            });
            this._downloadNameId = Gio.bus_own_name_on_connection(connection, STASH_BUS_NAME,
                Gio.BusNameOwnerFlags.NONE, null, null);
        } catch (error) {
            if (this._enabled && this._downloadBusCancellable === cancellable) {
                this._closeDownloadBus();
                logError(error, 'Opening the Stash download bus');
            }
        } finally {
            if (this._downloadBusCancellable === cancellable)
                this._downloadBusCancellable = null;
        }
    }

    _closeDownloadBus() {
        setBrowserThemeSink(null);
        this._downloadBusCancellable?.cancel();
        this._downloadBusCancellable = null;
        const connection = this._downloadBus;
        if (this._downloadRegistrationId)
            connection.unregister_object(this._downloadRegistrationId);
        this._downloadRegistrationId = 0;
        if (this._downloadNameId)
            Gio.bus_unown_name(this._downloadNameId);
        this._downloadNameId = 0;
        for (const sender of this._downloadSenders.keys())
            this._removeDownloadSender(sender);
        if (this._downloadRateId)
            GLib.source_remove(this._downloadRateId);
        this._downloadRateId = 0;
        this._downloadCalls.clear();
        if (connection) {
            if (this._downloadBusClosedId)
                connection.disconnect(this._downloadBusClosedId);
            if (!connection.is_closed())
                connection.close(null, null);
            this._downloadBus = null;
        }
        this._downloadBusClosedId = 0;
    }

    _takeDownloadCall(sender) {
        const now = GLib.get_monotonic_time();
        const calls = (this._downloadCalls.get(sender) ?? []).filter(time => now - time < DOWNLOAD_RATE_WINDOW_US);
        if (calls.length >= DOWNLOAD_RATE_LIMIT)
            return false;
        calls.push(now);
        this._downloadCalls.set(sender, calls);
        if (!this._downloadRateId) {
            this._downloadRateId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
                const cutoff = GLib.get_monotonic_time() - DOWNLOAD_RATE_WINDOW_US;
                for (const [name, times] of this._downloadCalls) {
                    if (times.at(-1) <= cutoff)
                        this._downloadCalls.delete(name);
                }
                if (this._downloadCalls.size)
                    return GLib.SOURCE_CONTINUE;
                this._downloadRateId = 0;
                return GLib.SOURCE_REMOVE;
            });
        }
        return true;
    }

    _setDBusDownloads(params, invocation) {
        if (!this._enabled || invocation.get_connection() !== this._downloadBus)
            return;
        const sender = invocation.get_sender();
        if (!this._takeDownloadCall(sender))
            return;
        const source = params.get_child_value(0).deep_unpack();
        if (source.length > 128 || [...source].length > 64)
            return;
        const connection = this._downloadBus;
        const key = `${sender}\n${source}`;
        const items = unpackDownloadSnapshot(params.get_child_value(1));
        const retained = this._downloads.setSource(key, items, (id, action) => {
            connection.emit_signal(sender, STASH_PATH, STASH_INTERFACE, 'DownloadAction',
                new GLib.Variant('(sss)', [source, id, action]));
        });
        let watch = this._downloadSenders.get(sender);
        if (retained) {
            if (!watch) {
                watch = {keys: new Set()};
                this._downloadSenders.set(sender, watch);
                watch.id = Gio.bus_watch_name_on_connection(connection, sender, Gio.BusNameWatcherFlags.NONE,
                    null, () => {
                        if (this._downloadSenders?.get(sender) === watch)
                            this._removeDownloadSender(sender);
                    });
            }
            watch.keys.add(key);
        } else if (watch?.keys.delete(key) && !watch.keys.size) {
            this._removeDownloadSender(sender);
            return;
        }
        this._syncPartialDownloads();
    }

    _removeDownloadSender(sender) {
        const {id, keys} = this._downloadSenders.get(sender);
        this._downloadSenders.delete(sender);
        Gio.bus_unwatch_name(id);
        for (const key of keys)
            this._downloads.removeSource(key);
        this._syncPartialDownloads();
    }

    _sampleDownloads(source, items, observedPath) {
        if (!source.includes('\n') && !observedPath)
            return false;
        const now = GLib.get_monotonic_time() / 1000;
        let sampled = false;
        for (const item of items) {
            const key = downloadRateKey(item);
            if (tracksDownloadRate(item) && (!observedPath || observedPath === key)) {
                this._downloadRates.sample(key, item.received, now);
                sampled = true;
            }
        }
        return sampled;
    }

    _downloadsChanged(rowsChanged) {
        if (!this._enabled)
            return;
        const items = this._downloads.items();
        this._downloadRates.retain(new Set(items.filter(tracksDownloadRate).map(downloadRateKey)));
        if (rowsChanged) {
            this._syncDownloadTerminals(items);
            this._queueRefresh({downloads: true});
            return;
        }
        for (const item of items) {
            const row = this._rows.get(downloadRowKey(item));
            if (row)
                this._syncDownloadRow(row, item);
        }
        this._syncDownloadSummary();
    }

    _syncDownloadTerminals(items) {
        const retained = new Set(items.map(item => item.order));
        for (const order of this._doneDownloads) {
            if (!retained.has(order))
                this._doneDownloads.delete(order);
        }
        const failed = new Map();
        const expiry = GLib.get_monotonic_time() + FAILED_DISPLAY_MS * 1000;
        for (const {order, state, path} of items) {
            if (state === 'done' && path && !this._doneDownloads.has(order)) {
                this._doneDownloads.add(order);
                this._add(Gio.File.new_for_path(path), 'download', {completionOrder: order});
            } else if (state === 'failed') {
                failed.set(order, this._failedDownloads.get(order) ?? expiry);
            }
        }
        this._failedDownloads = failed;
        this._scheduleFailedDownloads();
    }

    _scheduleFailedDownloads() {
        if (this._failedDownloadId)
            GLib.source_remove(this._failedDownloadId);
        this._failedDownloadId = 0;
        const now = GLib.get_monotonic_time();
        const next = Math.min(...[...this._failedDownloads.values()].filter(expiry => expiry > now));
        if (next === Infinity)
            return;
        this._failedDownloadId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.ceil((next - now) / 1000), () => {
            this._failedDownloadId = 0;
            this._queueRefresh({downloads: true});
            this._scheduleFailedDownloads();
            return GLib.SOURCE_REMOVE;
        });
    }

    _visibleDownloads() {
        const now = GLib.get_monotonic_time();
        return this._downloads.items().filter(({order, state, uri}) => {
            if (state === 'failed')
                return this._failedDownloads.get(order) > now;
            return state !== 'done' || !this._doneDownloads.has(order) ||
                (this._pending.get(uri)?.completionOrders.has(order) && !this._dismissedVersions.has(uri));
        }).sort((a, b) => DOWNLOAD_STATE_PRIORITY[a.state] - DOWNLOAD_STATE_PRIORITY[b.state] || b.order - a.order);
    }

    _syncDownloadSummary({count, fraction} = this._downloads.summary()) {
        const suffix = count ? `, ${count} download${count === 1 ? '' : 's'} in progress` : '';
        const name = STASH_ACCESSIBLE_NAME + suffix;
        if (this._panel.accessible_name !== name)
            this._panel.accessible_name = name;
        this._downloadRing?.setFraction(fraction);
    }

    _workArea() {
        const {primaryIndex} = Main.layoutManager;
        // No display is connected.
        if (primaryIndex < 0)
            return null;
        const {x, y, width, height} = Main.layoutManager.getWorkAreaForMonitor(primaryIndex);
        return {x, y, width, height};
    }

    _menuOpened(menu) {
        this._extension._features.get('panel-overflow')?.landArrivals(this._panel.container);
        this._menuAreas.set(menu, this._workArea());
        this._staleMenus.delete(menu);
    }

    // The signal can arrive after a menu has already opened in the new area.
    _workAreaChanged() {
        const open = [this._panel.menu, this._trayMenu].filter(menu => menu.isOpen);
        if (!open.length)
            return;
        const area = this._workArea();
        const stale = open.filter(menu => {
            const opened = this._menuAreas.get(menu);
            return !area || !opened || !sameRect(area, opened);
        });
        if (stale.length)
            this._queueGeometryChange(stale);
    }

    _queueGeometryChange(stale = [this._panel.menu, this._trayMenu]) {
        if (!this._enabled || this._geometryDestroyed)
            return;
        for (const menu of stale)
            this._staleMenus.add(menu);
        if (this._geometryLaterId)
            return;
        // Scale notifications can arrive during map/unmap; defer closing and rebuilding.
        // A menu opened in the meantime already has the new geometry.
        this._geometryLaterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._geometryLaterId = 0;
            const menus = [...this._staleMenus];
            this._staleMenus.clear();
            for (const menu of menus)
                menu.close({animate: false});
            if (menus.includes(this._panel.menu))
                this._closeContext();
            const scale = this._themeContext.scale_factor;
            if (scale !== this._scaleFactor) {
                this._scaleFactor = scale;
                this._queueRefresh();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _disconnectGeometry() {
        this._geometryDestroyed = true;
        Main.layoutManager.disconnectObject(this);
        global.display.disconnectObject(this);
        this._themeContext.disconnectObject(this);
        if (this._geometryLaterId)
            global.compositor.get_laters().remove(this._geometryLaterId);
        this._geometryLaterId = 0;
    }

    refreshFiles() {
        try {
            return this._enabled && refreshStash(this._extension.path);
        } catch {
            console.warn('Unable to update Stash in Files');
            return false;
        }
    }

    _now() {
        return Math.floor(GLib.get_real_time() / 1000000);
    }

    _query(file, callback, shouldStart = null) {
        this._queryQueue.push({file, callback, shouldStart});
        this._drainQueries();
    }

    _drainQueries() {
        while (this._enabled && this._queriesActive < MAX_METADATA_REQUESTS && this._queryQueue.length) {
            const {file, callback, shouldStart} = this._queryQueue.shift();
            if (shouldStart && !shouldStart())
                continue;
            const cancellable = this._cancellable;
            this._queriesActive++;
            this._stats.metadataPeak = Math.max(this._stats.metadataPeak, this._queriesActive);
            file.query_info_async(ATTRIBUTES, Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT, cancellable, (source, result) => {
                    let info = null;
                    let missing = false;
                    try {
                        info = source.query_info_finish(result);
                    } catch (error) {
                        missing = error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND);
                    }
                    this._queriesActive--;
                    if (this._enabled && !cancellable.is_cancelled()) {
                        callback(info, missing);
                        this._drainQueries();
                    }
                });
        }
    }

    _load() {
        if (this._saveId) {
            GLib.source_remove(this._saveId);
            this._saveId = 0;
            this._flushSave();
        }
        this._pinned = [...new Set(this._settings.get_strv('tote-pinned'))]
            .filter(uri => uri.startsWith('file://'));
        this._dismissedVersions = new Map();
        for (const value of this._settings.get_strv('tote-dismissed')) {
            const match = /^(\d+:\d+:\d+):(file:\/\/.+)$/su.exec(value);
            if (match)
                rememberDismissedVersion(this._dismissedVersions, match[2], match[1]);
        }
        const recent = this._settings.get_strv('tote-recent').flatMap(value => {
            const match = /^(screenshot|recording|download):(\d+):(file:\/\/.*)$/su.exec(value);
            return match ? [{type: match[1], added: Number(match[2]), uri: match[3]}] : [];
        });
        this._recent = freshRecents(recent, this._now()).slice(0, MAX_RECENTS);
        this._validate();
        this._save();
    }

    _pruneRecents() {
        const recent = freshRecents(this._recent, this._now());
        if (recent.length === this._recent.length)
            return false;
        this._recent = recent;
        return true;
    }

    _validate() {
        for (const uri of new Set([...this._pinned, ...this._recent.map(item => item.uri)]))
            this._queryMetadata(uri);
    }

    _queryMetadata(uri) {
        const token = ++this._serial;
        this._metadataRequests.set(uri, token);
        this._query(Gio.File.new_for_uri(uri), (info, missing) => {
            if (this._metadataRequests.get(uri) !== token)
                return;
            this._metadataRequests.delete(uri);
            if (missing)
                this._remove(uri);
            else if (info)
                this._metadata(uri, info);
        });
    }

    _save({downloads = false} = {}) {
        this._queueRefresh({downloads});
        if (this._saveId || !this._enabled)
            return;
        this._saveId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
            this._saveId = 0;
            this._flushSave();
            return GLib.SOURCE_REMOVE;
        });
    }

    _flushSave() {
        const retained = new Set([...this._pinned, ...this._recent.map(item => item.uri)]);
        for (const uri of this._records.keys()) {
            if (!retained.has(uri)) {
                this._records.delete(uri);
                this._metadataRequests.delete(uri);
            }
        }
        this._saving = true;
        this._stats.saves++;
        try {
            const dismissed = [...this._dismissedVersions].map(([uri, version]) => `${version}:${uri}`);
            const recent = this._recent.map(item => `${item.type}:${item.added}:${item.uri}`);
            if (JSON.stringify(this._settings.get_strv('tote-pinned')) !== JSON.stringify(this._pinned))
                this._settings.set_strv('tote-pinned', this._pinned);
            if (JSON.stringify(this._settings.get_strv('tote-dismissed')) !== JSON.stringify(dismissed))
                this._settings.set_strv('tote-dismissed', dismissed);
            if (JSON.stringify(this._settings.get_strv('tote-recent')) !== JSON.stringify(recent))
                this._settings.set_strv('tote-recent', recent);
            this._settings.set_int64('tote-last-seen', this._now());
        } finally {
            this._saving = false;
        }
        this._syncPinMonitors();
        this._queueRefresh();
    }

    _syncPinMonitors() {
        for (const [uri, {monitor, id}] of this._pinMonitors) {
            if (!this._pinned.includes(uri)) {
                monitor.disconnect(id);
                monitor.cancel();
                this._pinMonitors.delete(uri);
            }
        }
        for (const uri of this._pinned) {
            if (this._pinMonitors.has(uri))
                continue;
            try {
                const monitor = Gio.File.new_for_uri(uri).monitor_file(
                    Gio.FileMonitorFlags.WATCH_MOVES, this._cancellable);
                const id = monitor.connect('changed', (_monitor, _file, other, event) => {
                    if (!this._enabled)
                        return;
                    if (event === Gio.FileMonitorEvent.RENAMED && other) {
                        const next = other.get_uri();
                        this._renamePin(uri, next);
                        this._recent.forEach(item => {
                            if (item.uri === uri)
                                item.uri = next;
                        });
                        this._pinRequests.delete(uri);
                        this._metadataRequests.delete(uri);
                        this._records.delete(uri);
                        this._queryMetadata(next);
                        this._save();
                    } else if ([Gio.FileMonitorEvent.DELETED, Gio.FileMonitorEvent.MOVED_OUT].includes(event)) {
                        this._remove(uri);
                    }
                });
                this._pinMonitors.set(uri, {monitor, id});
            } catch (error) {
                // Validation removes missing pins; unsupported monitors are retried on save.
            }
        }
    }

    _renamePin(uri, next) {
        this._pinned = [...new Set(this._pinned.map(value => value === uri ? next : value))];
        const order = this._pinOrder.get(uri) ?? 0;
        this._pinOrder.delete(uri);
        if (order > (this._pinOrder.get(next) ?? 0))
            this._pinOrder.set(next, order);
    }

    _pinUri(uri) {
        if (!uri.startsWith('file://'))
            return;
        // Remember request order only for pins that can finish out of order.
        if (!this._pinRequests.size)
            this._pinOrder.clear();
        const token = ++this._serial;
        this._pinRequests.set(uri, token);
        this._metadataRequests.set(uri, token);
        this._query(Gio.File.new_for_uri(uri), info => {
            if (this._pinRequests.get(uri) !== token)
                return;
            this._pinRequests.delete(uri);
            const latest = this._metadataRequests.get(uri) === token;
            if (latest)
                this._metadataRequests.delete(uri);
            if (!info)
                return;
            this._pinned = insertPin(this._pinned, this._pinOrder, uri, token);
            this._pinOrder.set(uri, token);
            if (latest)
                this._metadata(uri, info);
            this._save();
        });
    }

    _pin(uri) {
        if (this._pinned.includes(uri)) {
            this._pinRequests.delete(uri);
            this._pinOrder.delete(uri);
            this._metadataRequests.delete(uri);
            this._pinned = this._pinned.filter(value => value !== uri);
            this._save();
        } else {
            this._pinUri(uri);
        }
    }

    _discardAdd(uri) {
        const request = this._pending.get(uri);
        this._pending.delete(uri);
        if (request?.partial)
            this._syncPartialDownloads();
        if (request?.completion)
            this._queueRefresh({downloads: true});
    }

    _remove(uri) {
        this._discardAdd(uri);
        this._pinRequests.delete(uri);
        this._pinOrder.delete(uri);
        this._metadataRequests.delete(uri);
        this._records.delete(uri);
        this._pinned = this._pinned.filter(value => value !== uri);
        this._recent = this._recent.filter(item => item.uri !== uri);
        this._save();
    }

    _rememberDismissal(uri) {
        const record = this._records.get(uri);
        let version = record && fileVersion(record.modified, record.size);
        // A completed transfer may still be waiting for its metadata, including an overwrite.
        if (!record || this._pending.get(uri)?.completion) {
            try {
                const info = Gio.File.new_for_uri(uri).query_info(VERSION_ATTRIBUTES, Gio.FileQueryInfoFlags.NONE, null);
                version = fileVersion(modifiedTime(info), info.get_size());
            } catch {
                // The file may have gone away since the row was built.
            }
        }
        if (version)
            rememberDismissedVersion(this._dismissedVersions, uri, version);
    }

    _clearableItems() {
        return clearableItems(this._recent, this._pinned, this._visibleDownloads());
    }

    _clear() {
        const {uris, orders} = this._clearableItems();
        if (!(uris.size || orders.length))
            return;
        this._recent = this._recent.filter(item => !uris.has(item.uri));
        for (const order of orders)
            this._doneDownloads.add(order);
        for (const uri of uris) {
            this._rememberDismissal(uri);
            this._discardAdd(uri);
        }
        this._save({downloads: true});
    }

    _acceptable(file) {
        const name = file.get_basename();
        return name && !name.startsWith('.') && !/\.(crdownload|part|download|tmp|partial)$/iu.test(name);
    }

    _add(file, type, {scan = false, metadata = null, completionOrder = null, completion = false, partial = null} = {}) {
        if (!this._acceptable(file))
            return;
        const uri = file.get_uri();
        // A folder event can replace a pending completion query for the same file.
        const previous = this._pending.get(uri);
        const completionOrders = previous?.completionOrders ?? new Set();
        // Scan metadata may predate the completion.
        if (scan && previous?.completion)
            return;
        if (completionOrder !== null)
            completionOrders.add(completionOrder);
        const token = ++this._serial;
        const arrival = this._now();
        const request = {
            completionOrders,
            completion: completion || completionOrder !== null || previous?.completion === true,
            partial: partial ?? previous?.partial,
        };
        this._pending.set(uri, request);
        this._metadataRequests.set(uri, token);
        const accept = (info, missing) => {
            if (this._pending.get(uri) !== request)
                return;
            this._pending.delete(uri);
            const latest = this._metadataRequests.get(uri) === token;
            if (latest)
                this._metadataRequests.delete(uri);
            const promote = request.completion;
            if (request.partial)
                this._syncPartialDownloads();
            if (info?.get_file_type() !== Gio.FileType.REGULAR) {
                if (promote) {
                    if (missing && latest)
                        this._remove(uri);
                    this._queueRefresh({downloads: true});
                }
                return;
            }
            if (type === 'download' && !promote && isDownloadPlaceholder(info.get_size()))
                return;
            const dismissed = this._dismissedVersions.get(uri);
            if (dismissed && dismissed === fileVersion(modifiedTime(info), info.get_size())) {
                if (promote)
                    this._queueRefresh({downloads: true});
                return;
            }
            const added = scan ? info.get_attribute_uint64('time::modified') : arrival;
            if (scan && (added <= this._now() - MAX_RECENT_AGE || added <= this._lastSeen))
                return;
            const index = this._recent.findIndex(item => item.uri === uri);
            if (promote)
                this._completedDownloadUris.add(uri);
            if (promote || index === -1) {
                this._recent = insertRecent(this._recent, {uri, type: promote ? 'download' : type, added, arrivalOrder: token});
                if (!scan)
                    this._glow();
            }
            if (latest)
                this._metadata(uri, info);
            this._save({downloads: promote || (index === -1 && type === 'download')});
        };
        if (metadata)
            accept(metadata);
        else
            this._query(file, accept);
    }

    _sourceDirectories() {
        const special = name => GLib.get_user_special_dir(GLib.UserDirectory[name]);
        const home = GLib.get_home_dir();
        const configured = special('DIRECTORY_DOWNLOAD');
        const downloads = configured && configured !== home ? configured : GLib.build_filenamev([home, 'Downloads']);
        return [
            [downloads, 'download'],
            [downloads, 'download', 'Swoop Share'],
            [special('DIRECTORY_PICTURES'), 'screenshot', 'Screenshots'],
            [special('DIRECTORY_VIDEOS'), 'recording', 'Screencasts'],
        ].filter(([path]) => path).map(([path, type, child]) => {
            const directory = Gio.File.new_for_path(path);
            return {file: child ? directory.get_child(child) : directory,
                parent: child ? directory : directory.get_parent(), type};
        });
    }

    _sourceChildrenChanged(parent, file, other, event) {
        const {CREATED, CHANGES_DONE_HINT, DELETED, MOVED_IN, MOVED_OUT, RENAMED} = Gio.FileMonitorEvent;
        for (const source of this._sources) {
            if (!source.parent?.equal(parent))
                continue;
            const same = source.file.equal(file);
            if (same && [DELETED, MOVED_OUT, RENAMED].includes(event)) {
                for (const {file: watched} of this._sources) {
                    if (!watched.equal(file) && !watched.has_prefix(file))
                        continue;
                    const uri = watched.get_uri();
                    const entry = this._monitors.get(uri);
                    if (entry) {
                        entry.monitor.disconnect(entry.id);
                        entry.monitor.cancel();
                        this._monitors.delete(uri);
                    }
                }
                this._validate();
            }
            const appeared = event === RENAMED ? other?.equal(source.file) :
                same && [CREATED, CHANGES_DONE_HINT, MOVED_IN].includes(event);
            if (appeared)
                this._watchSource(source);
        }
    }

    _watchSources() {
        for (const source of this._sources) {
            const {parent} = source;
            if (parent && this._sources.some(({file}) => file.equal(parent)))
                continue;
            if (parent)
                this._watch(parent, (file, other, event) => this._sourceChildrenChanged(parent, file, other, event));
            this._watchSource(source);
        }
    }

    _watchSource(source) {
        const watchChildren = () => {
            for (const child of this._sources) {
                if (child.parent?.equal(source.file))
                    this._watchSource(child);
            }
        };
        if (this._monitors.has(source.file.get_uri())) {
            watchChildren();
            return;
        }
        this._query(source.file, info => {
            if (!info || info.get_file_type() !== Gio.FileType.DIRECTORY)
                return;
            if (this._watch(source.file, (file, other, event) => this._sourceChanged(source, file, other, event))) {
                this._scan(source);
                watchChildren();
            }
        });
    }

    _sourceChanged(source, file, other, event) {
        const {CREATED, CHANGES_DONE_HINT, DELETED, MOVED_IN, MOVED_OUT, RENAMED} = Gio.FileMonitorEvent;
        this._sourceChildrenChanged(source.file, file, other, event);
        const downloads = source.type === 'download';
        const renamed = event === RENAMED && other;
        const acceptedRename = renamed && this._acceptable(other);
        // WATCH_MOVES reports both filenames for a rename within the watched directory.
        const completion = downloads && acceptedRename && !!partialDownloadSuffix(file.get_basename());
        const partial = downloads ? this._partialDownloadChanged(file, other, event, completion) : null;
        if (renamed) {
            const old = file.get_uri();
            const uri = other.get_uri();
            this._pinRequests.delete(old);
            this._metadataRequests.delete(old);
            if (acceptedRename) {
                this._discardAdd(old);
                this._renamePin(old, uri);
                this._recent.forEach(item => {
                    if (item.uri === old)
                        item.uri = uri;
                });
                this._records.delete(old);
                this._save();
                this._add(other, source.type, {completion, partial});
            } else {
                this._remove(old);
            }
        } else if ([DELETED, MOVED_OUT].includes(event)) {
            this._remove(file.get_uri());
        } else if ([CHANGES_DONE_HINT, MOVED_IN].includes(event) || (downloads && event === CREATED)) {
            this._add(file, source.type);
        }
    }

    _partialDownloadChanged(file, other, event, completion) {
        const {CREATED, CHANGED, CHANGES_DONE_HINT, DELETED, MOVED_IN, MOVED_OUT, RENAMED} = Gio.FileMonitorEvent;
        let partial = null;
        if ([DELETED, MOVED_OUT, RENAMED].includes(event)) {
            partial = this._partialDownloads.remove(file.get_path());
            if (partial && !completion)
                this._syncPartialDownloads();
            file = event === RENAMED ? other : null;
        } else if (![CREATED, CHANGED, CHANGES_DONE_HINT, MOVED_IN].includes(event)) {
            return null;
        }
        if (file) {
            const read = this._partialDownloads.changed(file.get_path());
            if (read)
                this._readPartial(file, read);
        }
        this._schedulePartialUpdate();
        return completion ? partial : null;
    }

    _readPartial(file, read) {
        this._query(file, info => {
            const received = info?.get_file_type() === Gio.FileType.REGULAR ? info.get_size() : null;
            if (read.complete(received))
                this._syncPartialDownloads(file.get_path());
            this._schedulePartialUpdate();
        }, read.start);
    }

    _schedulePartialUpdate() {
        const now = GLib.get_monotonic_time();
        let next = Math.min(this._partialDownloads.nextExpiry(), this._partialDownloads.nextRead());
        for (const item of this._downloads.items()) {
            if (item.key !== PARTIAL_DOWNLOAD_SOURCE)
                continue;
            const expiry = Math.ceil(this._downloadRates.rateExpiry(downloadRateKey(item)) * 1000);
            if (expiry > now || this._rows.get(downloadRowKey(item))?._tote.showsRate)
                next = Math.min(next, expiry);
        }
        if (this._partialUpdate === next)
            return;
        if (this._partialUpdateId)
            GLib.source_remove(this._partialUpdateId);
        this._partialUpdateId = 0;
        this._partialUpdate = next;
        if (next === Infinity)
            return;
        const delay = Math.max(0, Math.ceil((next - GLib.get_monotonic_time()) / 1000));
        this._partialUpdateId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._partialUpdateId = 0;
            this._partialUpdate = Infinity;
            if (this._partialDownloads.expire())
                this._syncPartialDownloads();
            const current = GLib.get_monotonic_time() / 1000;
            for (const item of this._downloads.items()) {
                if (item.key !== PARTIAL_DOWNLOAD_SOURCE)
                    continue;
                const row = this._rows.get(downloadRowKey(item));
                if (row?._tote.showsRate && this._downloadRates.rateExpiry(downloadRateKey(item)) <= current)
                    this._syncDownloadStatus(row, item);
            }
            for (const [path, read] of this._partialDownloads.dueReads())
                this._readPartial(Gio.File.new_for_path(path), read);
            this._schedulePartialUpdate();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncPartialDownloads(observedPath = null) {
        if (!this._enabled)
            return;
        const dbus = this._downloads.items().filter(({key}) =>
            this._downloadSenders.get(key.split('\n', 1)[0])?.keys.has(key));
        // Keep a renamed partial visible until the completed file can replace its row.
        const completing = [];
        for (const {partial} of this._pending.values()) {
            if (partial)
                completing.push(partial);
        }
        this._downloads.setSource(PARTIAL_DOWNLOAD_SOURCE, this._partialDownloads.items(dbus, completing), null, observedPath);
        this._schedulePartialUpdate();
    }

    _watch(file, changed) {
        const uri = file.get_uri();
        if (this._monitors.has(uri))
            return false;
        try {
            const monitor = file.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, this._cancellable);
            const id = monitor.connect('changed', (_monitor, child, other, event) => {
                if (this._enabled)
                    changed(child, other, event);
            });
            this._monitors.set(uri, {monitor, id});
            return true;
        } catch (error) {
            return false;
        }
    }

    _scan(source) {
        const cancellable = this._cancellable;
        source.file.enumerate_children_async(ATTRIBUTES, Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT, cancellable, (file, result) => {
                let enumerator;
                try {
                    enumerator = file.enumerate_children_finish(result);
                } catch (error) {
                    return;
                }
                const next = () => enumerator.next_files_async(50, GLib.PRIORITY_DEFAULT,
                    cancellable, (_source, res) => {
                        let infos = [];
                        try {
                            infos = enumerator.next_files_finish(res);
                        } catch (error) {
                            // Cancellation also closes the enumerator below.
                        }
                        if (this._enabled && !cancellable.is_cancelled() && infos.length) {
                            infos.forEach(info => this._add(file.get_child(info.get_name()), source.type, {scan: true, metadata: info}));
                            next();
                        } else {
                            enumerator.close_async(GLib.PRIORITY_DEFAULT, null, (obj, closeResult) => {
                                try {
                                    obj.close_finish(closeResult);
                                } catch (error) {
                                    // The directory may have disappeared during the scan.
                                }
                            });
                        }
                    });
                next();
            });
    }

    _metadata(uri, info) {
        if (!this._pinned.includes(uri) && !this._recent.some(item => item.uri === uri))
            return;
        const mtime = info.get_attribute_uint64('time::modified');
        const modified = modifiedTime(info);
        let record = this._records.get(uri);
        if (record?.modified !== modified)
            record = {modified, mtime};
        record.name = info.get_display_name();
        record.icon = info.get_icon();
        record.contentType = info.get_content_type();
        record.mime = Gio.content_type_get_mime_type(record.contentType ?? '') ?? '';
        record.type = info.get_file_type();
        record.size = info.get_size();
        // A larger stale thumbnail can hide a valid entry in the generic attributes.
        record.thumbnails = new Map();
        for (const suffix of THUMBNAIL_SUFFIXES) {
            if (!info.get_attribute_boolean(`${Gio.FILE_ATTRIBUTE_THUMBNAIL_IS_VALID}${suffix}`))
                continue;
            const path = info.get_attribute_byte_string(`thumbnail::path${suffix}`);
            if (path)
                record.thumbnails.set(suffix, path);
        }
        this._records.set(uri, record);
        this._queueRefresh();
        if (record.loading || record.pixbuf || record.failed)
            return;
        const thumbnail = record.thumbnails.values().next().value;
        const generate = !record.mime.startsWith('image/') || record.size > 20 * 1024 * 1024;
        if (!thumbnail && generate && !this._thumbnailFactory?.can_thumbnail(uri, record.mime, mtime))
            return;
        record.loading = true;
        this._thumbnailQueue.push({uri, record, thumbnail, generate});
        this._drainThumbnails();
    }

    _drainThumbnails() {
        while (this._enabled && this._thumbnailsActive < MAX_THUMBNAIL_REQUESTS && this._thumbnailQueue.length) {
            const request = this._thumbnailQueue.shift();
            if (this._records.get(request.uri) !== request.record || request.shelf?.cancellable.is_cancelled())
                continue;
            this._thumbnailsActive++;
            this._stats.thumbnailPeak = Math.max(this._stats.thumbnailPeak, this._thumbnailsActive);
            this._loadThumbnail(request);
        }
    }

    async _loadThumbnail({uri, record, thumbnail, generate, shelf}) {
        const session = this._cancellable;
        const cancellable = shelf ? shelf.cancellable : session;
        const valid = () => this._enabled && !session.is_cancelled() && !cancellable.is_cancelled() &&
            this._records.get(uri) === record && (!shelf || this._shelfThumbnails.get(uri) === shelf);
        try {
            if (shelf) {
                const decoded = await this._loadShelfThumbnail(uri, record, shelf);
                if (decoded && valid()) {
                    Object.assign(shelf, decoded);
                    record.captureSource = decoded.source;
                    this._queueRefresh();
                }
                return;
            }
            let pixbuf = thumbnail
                ? await this._decodeThumbnail(Gio.File.new_for_path(thumbnail), cancellable).catch(() => null)
                : null;
            if (!valid())
                return;
            if (!pixbuf && generate) {
                if (!thumbnail || this._thumbnailFactory?.can_thumbnail(uri, record.mime, record.mtime))
                    await this._generateThumbnail(uri, record, cancellable, valid);
                else
                    record.failed = true;
                return;
            }
            pixbuf ??= await this._decodeThumbnail(Gio.File.new_for_uri(uri), cancellable);
            if (valid() && !record.captureSource &&
                this._recent.some(item => item.uri === uri && item.type !== 'download')) {
                // A native image can be exactly as wide as the preview box. Get the
                // original dimensions before using the preview to frame a capture.
                for (const file of this._shelfThumbnailFiles(uri, record)) {
                    const source = await this._captureSource(file, record, cancellable).catch(() => null);
                    if (!valid())
                        return;
                    if (source) {
                        record.captureSource ??= source;
                        break;
                    }
                }
            }
            if (valid()) {
                record.pixbuf = pixbuf;
                this._queueRefresh();
            }
        } catch {
            if (!shelf && valid())
                record.failed = true;
        } finally {
            if (shelf) {
                shelf.queued = false;
                shelf.failed = !shelf.pixbuf;
            } else if (valid()) {
                record.loading = false;
            }
            if (this._cancellable === session) {
                this._thumbnailsActive--;
                this._drainThumbnails();
            }
        }
    }

    _decodeThumbnail(file, cancellable) {
        return withImageFallback('Stash thumbnail decode', cancellable, async () => {
            const image = await decodeImage(file, THUMBNAIL_WIDTH, cancellable,
                {mode: 'box', height: THUMBNAIL_HEIGHT, orient: false});
            return pixbufFromImage(image);
        }, () => streamPixbufFallback(file, THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT, cancellable));
    }

    async _generateThumbnail(uri, record, cancellable, valid) {
        const factory = this._thumbnailFactory;
        let pixbuf = null;
        try {
            pixbuf = await factory.generate_thumbnail_async(uri, record.mime, cancellable);
        } catch {
            // Record the failed generation in the thumbnail cache below.
        }
        if (!valid())
            return;
        try {
            if (pixbuf) {
                await factory.save_thumbnail_async(pixbuf, uri, record.mtime, cancellable);
                if (valid())
                    record.generatedThumbnail = GnomeDesktop.desktop_thumbnail_path_for_uri(
                        uri, GnomeDesktop.DesktopThumbnailSize.LARGE);
            } else {
                await factory.create_failed_thumbnail_async(uri, record.mtime, cancellable);
            }
        } catch {
            // The Stash preview still works when the thumbnail cache is unwritable.
        }
        if (!valid())
            return;
        if (!pixbuf) {
            record.failed = true;
            return;
        }
        const width = pixbuf.get_width();
        const height = pixbuf.get_height();
        const source = {width, height, uri: record.generatedThumbnail
            ? Gio.File.new_for_path(record.generatedThumbnail).get_uri() : null};
        record.captureSource = source;
        const shelf = this._shelfThumbnails.get(uri);
        if (shelf?.record === record && !shelf.pixbuf) {
            shelf.pixbuf = pixbuf;
            shelf.source = source;
        }
        const scale = Math.min(1, THUMBNAIL_WIDTH / width, THUMBNAIL_HEIGHT / height);
        record.pixbuf = scale === 1 ? pixbuf : pixbuf.scale_simple(
            Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)),
            GdkPixbuf.InterpType.BILINEAR);
        this._queueRefresh();
    }

    _clearShelfThumbnails() {
        for (const {cancellable} of this._shelfThumbnails.values())
            cancellable.cancel();
        this._shelfThumbnails.clear();
    }

    _syncShelfThumbnails(captures, tiles) {
        const {menu} = this._panel;
        if (!menu.isOpen) {
            if (!menu.actor.visible)
                this._clearShelfThumbnails();
            return;
        }
        const retained = new Set();
        captures.forEach(({uri}, index) => {
            const record = this._records.get(uri);
            if (!record)
                return;
            retained.add(uri);
            const tile = tiles[index];
            const width = Math.ceil(tile.width * tile.pixelScale);
            const height = Math.ceil(tile.height * tile.pixelScale);
            let shelf = this._shelfThumbnails.get(uri);
            if (shelf?.record !== record || this._needsShelfDecode(shelf, tile, width, height)) {
                shelf?.cancellable.cancel();
                shelf = {record, width, height, tile, cancellable: new Gio.Cancellable(), queued: false, failed: false};
                this._shelfThumbnails.set(uri, shelf);
            }
            if (!shelf.queued && !shelf.failed && !shelf.pixbuf && (record.mime.startsWith('image/') ||
                record.thumbnails.size || record.generatedThumbnail)) {
                shelf.queued = true;
                this._thumbnailQueue.push({uri, record, shelf});
            }
        });
        for (const [uri, shelf] of this._shelfThumbnails) {
            if (!retained.has(uri)) {
                shelf.cancellable.cancel();
                this._shelfThumbnails.delete(uri);
            }
        }
        this._drainThumbnails();
    }

    _needsShelfDecode(shelf, tile, width, height) {
        if (shelf.width === width && shelf.height === height)
            return false;
        if (!shelf.source || !shelf.pixbuf)
            return width > shelf.width || height > shelf.height;
        // A change in aspect ratio can switch from whole to cover. Even a
        // smaller tile may need more source pixels.
        const [w, h] = captureDecodeSize(tile, width, height, shelf.source);
        return w > shelf.pixbuf.width + 1 || h > shelf.pixbuf.height + 1;
    }

    _shelfThumbnailFiles(uri, record) {
        const files = [...new Set(['-xxlarge', '-xlarge', '-large', '-normal', '']
            .map(suffix => record.thumbnails.get(suffix) || (suffix === '-large' && record.generatedThumbnail))
            .filter(Boolean))].map(path => Gio.File.new_for_path(path));
        if (record.mime.startsWith('image/'))
            files.unshift(Gio.File.new_for_uri(uri));
        return files;
    }

    async _captureSource(file, record, cancellable) {
        const uri = file.get_uri();
        if (record.captureSource?.uri === uri)
            return record.captureSource;
        const info = await withImageFallback('Stash capture dimensions', cancellable,
            () => decodeImage(file, 1, cancellable, {mode: 'info'}),
            () => imageInfoFallback(file, cancellable));
        return info.recognized && info.width && info.height ? {uri, width: info.width, height: info.height} : null;
    }

    async _loadShelfThumbnail(uri, record, shelf) {
        const {tile, width, height, cancellable} = shelf;
        for (const file of this._shelfThumbnailFiles(uri, record)) {
            if (cancellable.is_cancelled())
                return null;
            try {
                const source = await this._captureSource(file, record, cancellable);
                if (!source)
                    continue;
                const [decodedWidth, decodedHeight] = captureDecodeSize(tile, width, height, source);
                const pixbuf = await withImageFallback('Stash capture decode', cancellable,
                    async () => pixbufFromImage(await decodeImage(file, decodedWidth, cancellable,
                        {mode: 'box', height: decodedHeight, orient: false})),
                    () => streamPixbufFallback(file, decodedWidth, decodedHeight, cancellable));
                if (pixbuf)
                    return {pixbuf, source};
            } catch {
                // Try the next cached size if the source or cache entry could not be read.
            }
        }
        return null;
    }

    _image(uri, width, height, radius = 8, shelfPixbuf = null, insets = null, pixelScale = 0) {
        const record = this._records.get(uri);
        const scale = this._themeContext.scale_factor;
        const pixbuf = shelfPixbuf ?? record?.pixbuf;
        if (!pixbuf)
            return new St.Icon({gicon: record?.icon ?? new Gio.ThemedIcon({name: 'text-x-generic'}),
                icon_size: Math.min(width, height), width: width * scale, height: height * scale});
        const w = pixbuf.get_width();
        const h = pixbuf.get_height();
        const rect = insets ? [0, 0, w, h] : coverCrop(w, h, width, height);
        const [, , cropWidth, cropHeight] = rect;
        const [cw, ch] = captureMaskSize(cropWidth, cropHeight, width, height, pixelScale);
        const cropped = pixbuf.new_subpixbuf(...rect);
        const resized = cw !== cropWidth || ch !== cropHeight
            ? cropped.scale_simple(cw, ch, GdkPixbuf.InterpType.BILINEAR) : null;
        const picture = resized ?? cropped;
        const crop = picture.has_alpha ? resized ?? cropped.copy() : picture.add_alpha(false, 0, 0, 0);
        const pixels = crop.get_pixels();
        const stride = crop.get_rowstride();
        const radii = Array.isArray(radius) ? radius : [radius, radius, radius, radius];
        const [left, top, right, bottom] = insets ?? [0, 0, 0, 0];
        const dx = width / cw;
        const dy = height / ch;
        const feather = Math.max(dx, dy);
        radii.forEach((r, index) => {
            const fromRight = index === 1 || index === 2;
            const fromBottom = index >= 2;
            const ox = fromRight ? right : left;
            const oy = fromBottom ? bottom : top;
            const columns = Math.min(Math.ceil((r - ox) / dx), cw);
            const rows = Math.min(Math.ceil((r - oy) / dy), ch);
            for (let y = 0; y < rows; y++) {
                for (let x = 0; x < columns; x++) {
                    const distance = Math.hypot(r - ox - (x + 0.5) * dx, r - oy - (y + 0.5) * dy);
                    const alpha = Math.max(0, Math.min(1, (r - distance) / feather + 0.5));
                    const px = fromRight ? cw - 1 - x : x;
                    const py = fromBottom ? ch - 1 - y : y;
                    pixels[py * stride + px * 4 + 3] *= alpha;
                }
            }
        });
        const content = St.ImageContent.new_with_preferred_size(cw, ch);
        content.set_data(global.stage.context.get_backend().get_cogl_context(), pixels,
            Cogl.PixelFormat.RGBA_8888, cw, ch, stride);
        return new St.Widget({width: width * scale, height: height * scale,
            content, content_gravity: Clutter.ContentGravity.RESIZE_FILL});
    }

    _open(uri) {
        Gio.AppInfo.launch_default_for_uri_async(uri, global.create_app_launch_context(0, -1),
            this._cancellable, (_source, result) => {
                try {
                    Gio.AppInfo.launch_default_for_uri_finish(result);
                } catch (error) {
                    if (this._enabled)
                        console.warn(`Unable to open Stash file: ${error.message}`);
                }
            });
        this._panel.menu.close();
    }

    _show(uri) {
        const cancellable = this._cancellable;
        Gio.DBus.session.call('org.freedesktop.FileManager1', '/org/freedesktop/FileManager1',
            'org.freedesktop.FileManager1', 'ShowItems', new GLib.Variant('(ass)', [[uri], '']),
            null, Gio.DBusCallFlags.NONE, -1, cancellable, (bus, result) => {
                try {
                    bus.call_finish(result);
                } catch (error) {
                    if (this._enabled && !cancellable.is_cancelled()) {
                        const parent = Gio.File.new_for_uri(uri).get_parent();
                        if (parent)
                            this._open(parent.get_uri());
                    }
                }
            });
    }

    _copyImage(uri) {
        const cancellable = this._cancellable;
        const valid = () => this._enabled && !cancellable.is_cancelled();
        const file = Gio.File.new_for_uri(uri);
        this._query(file, async info => {
            if (!info || info.get_size() > 20 * 1024 * 1024 || !valid())
                return;
            try {
                const png = await withImageFallback('Stash image copy decode', cancellable,
                    () => decodeImage(file, 1, cancellable, {mode: 'png'}), async () => {
                        const pixbuf = await streamPixbufFallback(file, -1, -1, cancellable);
                        const output = Gio.MemoryOutputStream.new_resizable();
                        try {
                            await new Promise((resolve, reject) => pixbuf.save_to_streamv_async(
                                output, 'png', [], [], cancellable, (_source, result) => {
                                    try {
                                        resolve(GdkPixbuf.Pixbuf.save_to_stream_finish(result));
                                    } catch (error) {
                                        reject(error);
                                    }
                                }));
                        } finally {
                            await io(output, 'close_async', 'close_finish', GLib.PRIORITY_DEFAULT, null);
                        }
                        return output.steal_as_bytes();
                    });
                if (valid())
                    St.Clipboard.get_default().set_content(St.ClipboardType.CLIPBOARD, 'image/png', png);
            } catch {
                // An unreadable image leaves the clipboard as it was.
            }
        });
    }

    // Shell cannot start a drag into Wayland clients, so hand the file to a small
    // GTK window under the pointer that the user drags into Files or a document.
    _dragOut(uri) {
        this._panel.menu.close();
        this._stopDragHelper();
        let process;
        try {
            process = Gio.Subprocess.new(['gjs', '-m', `${this._extension.path}/tote-drag.js`, uri],
                Gio.SubprocessFlags.NONE);
        } catch (error) {
            console.warn(`Unable to start Stash drag helper: ${error.message}`);
            return;
        }
        const helper = {process, pid: Number(process.get_identifier())};
        this._dragHelper = helper;
        process.wait_async(null, (obj, result) => {
            try {
                obj.wait_finish(result);
            } catch (error) {
                // The helper's exit status doesn't matter.
            }
            helper.stopDismiss?.();
            helper.stopDismiss = null;
            helper.window?.disconnectObject(helper);
            helper.window = null;
            if (this._dragHelper === helper)
                this._dragHelper = null;
        });
    }

    _stopDragHelper() {
        const helper = this._dragHelper;
        if (!helper)
            return;
        helper.stopDismiss?.();
        helper.stopDismiss = null;
        helper.window?.disconnectObject(helper);
        helper.window = null;
        helper.process.force_exit();
        this._dragHelper = null;
    }

    // The helper closes itself when it loses focus, but clicks on the top bar or the desktop
    // don't move the focus, so any press outside the window closes it too.
    _dismissOnClickOutside(helper, window) {
        const stage = global.stage;
        stage.connectObject('captured-event', (_stage, event) => {
            const type = event.type();
            if (type !== Clutter.EventType.BUTTON_PRESS && type !== Clutter.EventType.TOUCH_BEGIN)
                return Clutter.EVENT_PROPAGATE;
            const [x, y] = event.get_coords();
            const rect = window.get_frame_rect();
            if (x < rect.x || y < rect.y || x >= rect.x + rect.width || y >= rect.y + rect.height)
                helper.process.force_exit();
            return Clutter.EVENT_PROPAGATE;
        }, helper);
        const stop = () => {
            if (helper.stopDismiss !== stop)
                return;
            helper.stopDismiss = null;
            stage.disconnectObject(helper);
            window.disconnectObject(helper);
            helper.window = null;
        };
        helper.stopDismiss = stop;
        window.connectObject('unmanaged', stop, helper);
    }

    _context(uri, actor) {
        this._surface.disarm();
        this._closeContext();
        const parent = actor.get_parent();
        const anchor = parent?._tote?.button === actor ? parent : actor;
        // A live download can displace this file's row while its menu is open.
        const bounds = anchor.get_transformed_extents();
        this._contextAnchor.set_position(Math.round(bounds.get_x()), Math.round(bounds.get_y()));
        this._contextAnchor.set_size(Math.round(bounds.get_width()), Math.round(bounds.get_height()));
        const menu = new PopupMenu.PopupMenu(this._contextAnchor, 0, St.Side.TOP);
        this._contextMenu = menu;
        this._contextUri = uri;
        Main.uiGroup.add_child(menu.actor);
        menu.actor.hide();
        this._manager.addMenu(menu);
        menu.connectObject('open-state-changed', (_menu, open) => {
            if (this._enabled && !open && this._refreshPending)
                this._queueRefresh();
        }, this);
        menu.box.add_style_class_name('chromeos-tote-item-menu');
        addSoftShadow(menu.box, {radius: 22});
        const action = (title, icon, activate) => {
            const item = new PopupMenu.PopupImageMenuItem(title, this._actionIcon(icon),
                {style_class: 'chromeos-tote-item-action'});
            menu.addMenuItem(item);
            item.connect('activate', activate);
        };
        action('Show in folder', 'folder-shortcut', () => this._show(uri));
        action(this._copyName(uri), 'copy', () => this._copy(uri));
        const file = Gio.File.new_for_uri(uri);
        if (quickShareAvailable() && file.is_native() && this._records.get(uri)?.type === Gio.FileType.REGULAR) {
            action('Send to nearby device…', 'quick-share', () => {
                this._closeContext();
                this._panel.menu.close({animate: false});
                return shareWithQuickShare([file.get_path()]);
            });
        }
        const pinned = this._pinned.includes(uri);
        action(pinned ? 'Unpin' : 'Pin', pinned ? 'unpin' : 'pin', () => this._pin(uri));
        if (!pinned) {
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            action('Remove', 'remove', () => {
                this._rememberDismissal(uri);
                this._remove(uri);
            });
        }
        menu.open();
    }

    _queueContextClose() {
        const menu = this._contextMenu;
        if (!menu)
            return;
        if (this._contextCloseId)
            GLib.source_remove(this._contextCloseId);
        // The stock panel button can close its menu from inside an unmap.
        this._contextCloseId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._contextCloseId = 0;
            if (this._contextMenu === menu)
                this._closeContext();
            return GLib.SOURCE_REMOVE;
        });
    }

    _closeContext() {
        const menu = this._contextMenu;
        if (!menu)
            return;
        this._contextMenu = null;
        this._contextUri = null;
        menu.close({animate: false});
        this._manager.removeMenu(menu);
        // Opening queues BoxPointer layout; keep it alive until the close and
        // any layout on the current stack have finished, including on replacement.
        const id = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._closingContexts.delete(menu);
            menu.disconnectObject(this);
            menu.destroy();
            return GLib.SOURCE_REMOVE;
        });
        this._closingContexts.set(menu, id);
    }

    _copyName(uri) {
        return this._records.get(uri)?.mime.startsWith('image/') ? 'Copy image' : 'Copy';
    }

    _copy(uri) {
        // Images copy as pixels, which both documents and Files accept; other files copy
        // in the format Files pastes.
        if (this._copyName(uri) === 'Copy image')
            this._copyImage(uri);
        else
            St.Clipboard.get_default().set_content(St.ClipboardType.CLIPBOARD, 'x-special/gnome-copied-files',
                new GLib.Bytes(new TextEncoder().encode(`copy\n${uri}`)));
    }

    _itemEvents(uri, row) {
        const {button, actions} = row._tote;
        button.connect('clicked', () => this._open(uri));
        let pressAt = null;
        row.connect('captured-event', (_actor, event) => {
            if (event.type() === Clutter.EventType.BUTTON_PRESS) {
                const target = global.stage.get_event_actor(event);
                pressAt = null;
                if (event.get_button() === 3) {
                    this._context(uri, button);
                    return Clutter.EVENT_STOP;
                }
                if (event.get_button() === 1 && !actions.contains(target))
                    pressAt = event.get_coords();
                return Clutter.EVENT_PROPAGATE;
            }
            if (event.type() === Clutter.EventType.BUTTON_RELEASE) {
                const target = global.stage.get_event_actor(event);
                const open = pressAt && event.get_button() === 1 && !button.contains(target) &&
                    row.contains(target) && !actions.contains(target);
                pressAt = null;
                if (open) {
                    this._open(uri);
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            }
            if (event.type() !== Clutter.EventType.MOTION || !pressAt ||
                !(event.get_state() & Clutter.ModifierType.BUTTON1_MASK))
                return Clutter.EVENT_PROPAGATE;
            const [x, y] = event.get_coords();
            if (Math.hypot(x - pressAt[0], y - pressAt[1]) < St.Settings.get().drag_threshold)
                return Clutter.EVENT_PROPAGATE;
            pressAt = null;
            // Cancel the click so the release doesn't also open the file.
            button.fake_release();
            this._dragOut(uri);
            return Clutter.EVENT_STOP;
        });
        // St.Widget consumes Menu and Shift+F10 before they bubble.
        const controls = [button, ...actions.get_children()];
        this._scrollOnFocus(row, controls);
        for (const child of controls) {
            child.connect('key-press-event', (_actor, event) => {
                const key = event.get_key_symbol();
                if (key === Clutter.KEY_Menu || (key === Clutter.KEY_F10 &&
                    (event.get_state() & Clutter.ModifierType.SHIFT_MASK))) {
                    this._context(uri, button);
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            });
        }
        row.connect('key-press-event', (_actor, event) => {
            const key = event.get_key_symbol();
            if (key !== Clutter.KEY_Left && key !== Clutter.KEY_Right)
                return Clutter.EVENT_PROPAGATE;
            const direction = key === Clutter.KEY_Left ? St.DirectionType.LEFT : St.DirectionType.RIGHT;
            this._panel.menu.actor.navigate_focus(global.stage.get_key_focus(), direction, false);
            return Clutter.EVENT_STOP;
        });
    }

    _shelfKey(key) {
        const {menu} = this._panel;
        if (!menu.isOpen || (key !== Clutter.KEY_Up && key !== Clutter.KEY_Down))
            return Clutter.EVENT_PROPAGATE;

        const focus = global.stage.get_key_focus();
        const rows = [this._pinList, this._captureList, this._downloadList]
            .flatMap(list => list.get_children()).filter(row => row._tote.button.mapped);
        const index = rows.findIndex(row => focus && row.contains(focus));
        const next = shelfFocusIndex(rows.length, index, key === Clutter.KEY_Down ? 1 : -1);
        if (index < 0 && (next < 0 || ![this._panel, menu.actor, ...this._shelfPanel.buttons].includes(focus)))
            return Clutter.EVENT_PROPAGATE;

        if (next < 0)
            this._shelfPanel.header.navigate_focus(null, St.DirectionType.TAB_BACKWARD, false);
        else if (next !== index)
            rows[next]._tote.button.grab_key_focus();
        return Clutter.EVENT_STOP;
    }

    // A menu opened from the keyboard focuses its first control right after open-state-changed.
    // Leave the header out of that pick, so Enter twice never clears the shelf. Without an item to focus,
    // the pick goes to Open Files.
    _skipHeaderFocus() {
        const {buttons} = this._shelfPanel;
        const [clear, openFiles] = buttons;
        clear.can_focus = false;
        openFiles.can_focus = ![this._pinList, this._captureList, this._downloadList]
            .some(list => list.get_children().some(row => row._tote.button.visible));
        if (this._headerFocusId)
            return;
        this._headerFocusId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._headerFocusId = 0;
            for (const button of buttons)
                button.can_focus = true;
            return GLib.SOURCE_REMOVE;
        });
    }

    _scrollOnFocus(row, controls) {
        for (const actor of [row, ...controls])
            actor.connect('key-focus-in', () => ensureActorVisibleInScrollView(this._shelfScroll, row));
    }

    _actionIcon(action) {
        return new Gio.FileIcon({file: Gio.File.new_for_path(
            `${this._extension.path}/icons/andromeda-${action}-symbolic.svg`)});
    }

    _itemButton(icon, name, activate) {
        const button = new St.Button({style_class: 'chromeos-tote-action', can_focus: true,
            accessible_name: name, y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({gicon: this._actionIcon(icon), icon_size: 16})});
        button.connect('clicked', activate);
        return button;
    }

    _itemActions(uri, row, capture = false) {
        const actions = new St.BoxLayout({style_class: 'chromeos-tote-actions',
            y_align: Clutter.ActorAlign.CENTER});
        actions.add_accessible_state(Atk.StateType.HORIZONTAL);
        const copy = capture ? this._itemButton('copy', this._copyName(uri), () => this._copy(uri)) : null;
        const pin = this._itemButton('pin', 'Pin', () => this._pin(uri));
        const more = this._itemButton('more-horiz', 'More actions', actor => this._context(uri, actor));
        if (copy)
            actions.add_child(copy);
        actions.add_child(pin);
        actions.add_child(more);
        Object.assign(row._tote, {actions, copy, pin, more});
        row.add_child(actions);
        const {button} = row._tote;
        this._itemEvents(uri, row);
        // A focused action can lose focus while the item and its open button are being destroyed.
        let destroying = false;
        for (const actor of [row, button])
            actor.connect('destroy', () => (destroying = true));
        this._surface.addItem(uri, button, row, actions);
        const sync = () => {
            if (destroying)
                return;
            const focused = global.stage.get_key_focus();
            const hasFocus = focused && row.contains(focused);
            const show = hasFocus || row.hover || row.has_style_pseudo_class('drag-hover');
            more.opacity = show ? 255 : 0;
            pin.opacity = show || row._tote.pinned ? 255 : 0;
            if (copy)
                copy.opacity = more.opacity;
        };
        row.connect('notify::hover', sync);
        row.connect('notify::pseudo-class', sync);
        button.connect('notify::pressed', () => {
            if (!destroying)
                row[button.pressed ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('active');
        });
        global.stage.connectObject('notify::key-focus', () => {
            if (destroying)
                return;
            row[global.stage.get_key_focus() === button ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('focus');
            sync();
        }, row);
        row._tote.sync = sync;
    }

    _fileIcon() {
        const image = new St.Icon({icon_size: 20});
        const container = new St.Bin({style_class: 'chromeos-tote-file-icon', child: image,
            y_align: Clutter.ActorAlign.CENTER});
        container.add_accessible_state(Atk.StateType.HORIZONTAL);
        return {image, container};
    }

    _fileTypeIcon(contentType, name, mime = '') {
        let type = contentType;
        if (!type) {
            const [guessed] = Gio.content_type_guess(name, null);
            type = Gio.content_type_is_unknown(guessed) && mime
                ? Gio.content_type_from_mime_type(mime) || guessed : guessed;
        }
        const icon = Gio.content_type_get_symbolic_icon(type);
        if (icon instanceof Gio.ThemedIcon)
            icon.append_name('text-x-generic-symbolic');
        return icon;
    }

    _row(uri) {
        const row = new ShelfBox({style_class: 'chromeos-tote-row',
            reactive: true, track_hover: true, x_expand: true});
        const body = new St.BoxLayout({style_class: 'chromeos-tote-content', x_expand: true});
        body.add_accessible_state(Atk.StateType.HORIZONTAL);
        const {image, container} = this._fileIcon();
        body.add_child(container);
        const text = new St.BoxLayout({style_class: 'chromeos-tote-text', x_expand: true,
            orientation: Clutter.Orientation.VERTICAL, y_align: Clutter.ActorAlign.CENTER});
        text.add_accessible_state(Atk.StateType.VERTICAL);
        const label = new St.Label({style_class: 'chromeos-tote-name', x_align: Clutter.ActorAlign.START});
        label.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
        const status = new St.Label({style_class: 'chromeos-tote-detail', x_align: Clutter.ActorAlign.START});
        status.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        text.add_child(label);
        text.add_child(status);
        body.add_child(text);
        const button = new St.Button({child: body, can_focus: true, x_expand: true, style_class: 'chromeos-tote-open'});
        row.add_child(button);
        row._tote = {button, label, status, image};
        this._itemActions(uri, row);
        return row;
    }

    _captureImage(uri, tile, pixbuf, source) {
        if (!pixbuf) {
            const icon = this._image(uri, 40, 40);
            icon.set({x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
            return icon;
        }
        const {cover, width, height} = captureThumbnailSizing(tile, pixbuf, source);
        if (!cover) {
            // Match Clutter's centered allocation for the mask at the tile edge.
            const x = Math.floor((tile.width - width) * this._scaleFactor / 2) / this._scaleFactor;
            const y = Math.floor((tile.height - height) * this._scaleFactor / 2) / this._scaleFactor;
            const image = this._image(uri, width, height, tile.corners, pixbuf,
                [x, y, tile.width - width - x, tile.height - height - y], tile.pixelScale);
            image.set({x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
            return image;
        }
        const image = this._image(uri, tile.width, tile.height, tile.corners, pixbuf, null, tile.pixelScale);
        image.set({x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        return image;
    }

    _capture(uri) {
        const row = new St.Widget({style_class: 'chromeos-tote-capture', reactive: true, track_hover: true,
            clip_to_allocation: true, layout_manager: new Clutter.BinLayout()});
        const button = new St.Button({can_focus: true, x_expand: true, y_expand: true,
            style_class: 'chromeos-tote-open'});
        row.add_child(button);
        const outline = new St.Widget({style_class: 'chromeos-tote-outline', x_expand: true, y_expand: true});
        row.add_child(outline);
        const age = new St.Label();
        age.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        const play = new St.Icon({icon_name: 'media-playback-start-symbolic', icon_size: 10,
            y_align: Clutter.ActorAlign.CENTER});
        const pill = new ShelfBox({style_class: 'chromeos-tote-age', x_expand: true, y_expand: true,
            x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.END});
        pill.add_accessible_state(Atk.StateType.HORIZONTAL);
        age.y_align = Clutter.ActorAlign.CENTER;
        pill.add_child(play);
        pill.add_child(age);
        row.add_child(pill);
        row._tote = {button, outline, age, play, pill, image: null};
        this._itemActions(uri, row, true);
        row._tote.actions.set({x_expand: true, y_expand: true,
            x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START});
        return row;
    }

    _block(title, list) {
        const block = new St.BoxLayout({style_class: 'chromeos-tote-block',
            orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        block.add_accessible_state(Atk.StateType.HORIZONTAL);
        const label = new St.Label({text: title, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        const heading = new St.Bin({style_class: 'chromeos-tote-heading', child: label});
        heading.add_accessible_state(Atk.StateType.HORIZONTAL);
        block.add_child(heading);
        list.add_accessible_state(Atk.StateType.HORIZONTAL);
        block.add_child(list);
        return block;
    }

    _downloadRow({key, id}) {
        const row = new ShelfBox({style_class: 'chromeos-tote-row chromeos-tote-download-row', x_expand: true});
        row.add_accessible_state(Atk.StateType.HORIZONTAL);
        const {image, container} = this._fileIcon();
        const body = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        body.add_accessible_state(Atk.StateType.HORIZONTAL);
        const label = new St.Label({style_class: 'chromeos-tote-name', x_align: Clutter.ActorAlign.START});
        label.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
        const status = new St.Label({style_class: 'chromeos-tote-download-status', x_align: Clutter.ActorAlign.START});
        status.clutter_text.set({ellipsize: Pango.EllipsizeMode.END, line_wrap_mode: Pango.WrapMode.WORD_CHAR});
        const bar = new DownloadBar();
        for (const actor of [label, status, bar])
            body.add_child(actor);
        const actions = new St.BoxLayout({style_class: 'chromeos-tote-download-actions',
            y_align: Clutter.ActorAlign.CENTER});
        actions.add_accessible_state(Atk.StateType.HORIZONTAL);
        const button = () => new St.Button({style_class: 'chromeos-tote-download-action', can_focus: true,
            child: new St.Icon({icon_size: 16})});
        const toggle = button();
        toggle.connect('clicked', () => this._downloads.act(key, id, row._tote.toggleAction));
        const cancel = button();
        cancel.accessible_name = 'Cancel download';
        cancel.child.gicon = this._actionIcon('cancel');
        cancel.connect('clicked', () => this._downloads.act(key, id, 'cancel'));
        actions.add_child(toggle);
        actions.add_child(cancel);
        for (const actor of [container, body, actions])
            row.add_child(actor);
        row._tote = {image, label, status, bar, actions, toggle, cancel};
        this._scrollOnFocus(row, [toggle, cancel]);
        return row;
    }

    _syncDownloadStatus(row, item) {
        const data = row._tote;
        const rate = tracksDownloadRate(item) ? this._downloadRates.rateOf(downloadRateKey(item)) : null;
        const showsRate = rate > 0;
        if (Boolean(data.showsRate) !== showsRate) {
            data.showsRate = showsRate;
            data.status.clutter_text.set({line_wrap: showsRate,
                ellipsize: showsRate ? Pango.EllipsizeMode.NONE : Pango.EllipsizeMode.END});
        }
        const status = downloadStatus(item, rate);
        if (data.status.text !== status)
            data.status.text = status;
        const name = `${item.name}, ${status}`;
        if (row.accessible_name !== name)
            row.accessible_name = name;
    }

    _syncDownloadRow(row, item) {
        const data = row._tote;
        if (data.label.text !== item.name || data.mime !== item.mime) {
            data.label.text = item.name;
            data.mime = item.mime;
            data.image.gicon = this._fileTypeIcon(null, item.name, item.mime);
        }
        this._syncDownloadStatus(row, item);
        const failed = item.state === 'failed';
        const progress = !failed && item.state !== 'done';
        if (failed !== data.failed) {
            if (failed)
                data.status.add_style_class_name('chromeos-tote-download-error');
            else
                data.status.remove_style_class_name('chromeos-tote-download-error');
            data.bar.visible = !failed;
            data.failed = failed;
        }
        data.bar.fraction = item.state === 'done' ? 1 : item.total ? item.received / item.total : null;
        const toggleAction = progress && item.state === 'paused' && item.canResume ? 'resume'
            : progress && item.state === 'active' && item.canPause ? 'pause' : null;
        if (toggleAction !== data.toggleAction) {
            data.toggleAction = toggleAction;
            if (toggleAction) {
                data.toggle.child.gicon = this._actionIcon(toggleAction === 'resume' ? 'play' : 'pause');
                data.toggle.accessible_name = toggleAction === 'resume' ? 'Resume download' : 'Pause download';
            }
            data.toggle.visible = Boolean(toggleAction);
        }
        data.cancel.visible = progress && item.canCancel;
        data.actions.visible = data.toggle.visible || data.cancel.visible;
        data.button = toggleAction ? data.toggle : data.cancel;
    }

    _reconcile(parent, items, section, tiles = []) {
        const retained = new Set();
        const now = this._now();
        items.forEach((item, index) => {
            const uri = typeof item === 'string' ? item : item.uri;
            const capture = section === 'captures';
            const progress = section === 'downloads' && item.order !== undefined;
            const key = progress ? downloadRowKey(item) : `${section}:${uri}`;
            retained.add(key);
            let row = this._rows.get(key);
            if (!row) {
                row = progress ? this._downloadRow(item)
                    : capture ? this._capture(uri) : this._row(uri);
                this._rows.set(key, row);
                this._stats.rowsCreated++;
                parent.add_child(row);
            }
            if (progress)
                this._syncDownloadRow(row, item);
            else
                this._syncFileRow(row, uri, item.added, now, tiles[index]);
            if (!capture) {
                for (const [suffix, active] of [['first', index === 0], ['last', index === items.length - 1],
                    ['only', items.length === 1]]) {
                    const css = `chromeos-tote-${suffix}`;
                    if (active)
                        row.add_style_class_name(css);
                    else
                        row.remove_style_class_name(css);
                }
            }
            if (parent.get_child_at_index(index) !== row)
                parent.set_child_at_index(row, index);
        });
        for (const [key, row] of this._rows) {
            if (key.startsWith(`${section}:`) && !retained.has(key)) {
                row.destroy();
                this._rows.delete(key);
            }
        }
    }

    _parentName(file, record) {
        const parent = file.get_parent();
        if (!parent)
            return '';
        if (!record)
            return parent.get_basename();
        if (record.parentName === undefined) {
            const path = parent.get_path();
            record.parentName = path ? GLib.filename_display_basename(path) : parent.get_basename();
            const cancellable = this._cancellable;
            const uri = file.get_uri();
            void io(parent, 'query_info_async', 'query_info_finish', 'standard::display-name',
                Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable).then(info => {
                if (this._enabled && !cancellable.is_cancelled() && this._records.get(uri) === record &&
                    info.get_display_name() !== record.parentName) {
                    record.parentName = info.get_display_name();
                    this._queueRefresh();
                }
            }).catch(() => {});
        }
        return record.parentName;
    }

    _syncCapture(row, uri, record, tile, age) {
        const data = row._tote;
        const entry = this._shelfThumbnails.get(uri);
        const shelf = entry?.record === record ? entry : null;
        const pixbuf = shelf?.pixbuf ?? record?.pixbuf;
        const source = shelf?.source ?? record?.captureSource;
        const imageKey = [pixbuf, source, record?.icon?.to_string(), this._scaleFactor, tile.pixelScale,
            tile.width, tile.height, ...tile.corners];
        if (!data.imageKey || imageKey.some((value, index) => value !== data.imageKey[index])) {
            data.image?.destroy();
            data.image = this._captureImage(uri, tile, pixbuf, source);
            row.insert_child_at_index(data.image, 0);
            data.imageKey = imageKey;
        }
        const scale = this._scaleFactor;
        row.set_position(tile.x * scale, tile.y * scale);
        row.set_size(tile.width * scale, tile.height * scale);
        const style = `border-radius: ${tile.corners.map(radius => `${radius}px`).join(' ')};`;
        row.style = style;
        data.outline.style = style;
        const agePillMarginsAndPadding = 2 * (7 + 9);
        data.pill.style = `max-width: ${tile.width - agePillMarginsAndPadding}px;`;
        data.age.text = age;
        data.play.visible = Boolean(record?.mime.startsWith('video/'));
        data.copy.accessible_name = this._copyName(uri);
    }

    _syncFileRow(row, uri, added, now, tile) {
        const data = row._tote;
        const record = this._records.get(uri);
        const file = Gio.File.new_for_uri(uri);
        const name = record?.name ?? file.get_basename();
        const pinned = this._pinned.includes(uri);
        const age = added === undefined ? '' : ageText(added, now);
        let detail;
        if (tile) {
            this._syncCapture(row, uri, record, tile, age);
            detail = age;
        } else {
            const folder = record?.type === Gio.FileType.DIRECTORY;
            const size = record && !folder ? GLib.format_size(record.size) : '';
            detail = added === undefined
                ? fileDetail({parent: this._parentName(file, record), size})
                : fileDetail({size, age});
            data.label.text = name;
            data.status.text = detail;
            data.status.visible = Boolean(detail);
            if (data.iconType !== record?.contentType || data.iconName !== name) {
                data.image.gicon = this._fileTypeIcon(record?.contentType, name);
                data.iconType = record?.contentType;
                data.iconName = name;
            }
        }
        data.button.accessible_name = detail ? `${name}, ${detail}` : name;
        if (data.pinned !== pinned) {
            data.pin.accessible_name = pinned ? 'Unpin' : 'Pin';
            data.pin.child.gicon = this._actionIcon(pinned ? 'pin-filled' : 'pin');
            data.pin[pinned ? 'add_style_class_name' : 'remove_style_class_name'](
                tile ? 'chromeos-tote-active-pin' : 'andromeda-round-pin');
            const pinIndex = tile ? 1 : 0;
            data.actions.set_child_at_index(data.more, pinned ? pinIndex : pinIndex + 1);
            data.pinned = pinned;
        }
        data.sync();
    }

    _queueRefresh({downloads = false} = {}) {
        if (!this._enabled)
            return;
        this._downloadRefreshPending ||= downloads;
        if (this._refreshId)
            return;
        this._refreshId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._refreshId = 0;
            // Keep metadata and unrelated rows stable until the context menu closes.
            if (!this._contextMenu?.isOpen || this._pruneRecents()) {
                this._refresh();
            } else {
                this._refreshPending = true;
                if (this._downloadRefreshPending)
                    this._syncDownloads();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncDownloads() {
        this._downloadRefreshPending = false;
        const hidden = this._downloads.hiddenUris();
        if (hidden.has(this._contextUri))
            this._closeContext();
        const progress = this._visibleDownloads();
        for (const {state, uri} of progress) {
            if (state === 'done' && uri)
                hidden.add(uri);
        }
        const completed = this._completedDownloadUris;
        this._completedDownloadUris = new Set();
        const visibleRecents = this._recent.filter(item => item.type !== 'download' || !hidden.has(item.uri));
        const summary = this._downloads.summary();
        // An empty Stash keeps its button, with the plain icon. Its context menu has no item left to act on.
        if (!(this._pinned.length + visibleRecents.length + progress.length))
            this._closeContext();
        const newest = [...new Set([...this._recent.map(item => item.uri), ...this._pinned])]
            .filter(uri => !hidden.has(uri));
        if (summary.count)
            newest.unshift(DOWNLOAD_PREVIEW);
        this._downloadRing = null;
        if (this._settings.get_boolean('tote-previews') && newest.length) {
            this._syncPreviews(newest.slice(0, 3), completed);
            this._downloadRing = this._previews.get(DOWNLOAD_PREVIEW)?._downloadRing ?? null;
        } else {
            this._tray._toteTimelines?.get('width')?.stop();
            this._tray._toteTimelines?.delete('width');
            this._tray.destroy_all_children();
            this._previews.clear();
            this._tray.layout_manager = new Clutter.BinLayout();
            this._tray.set_size(-1, -1);
            this._tray.add_child(new St.Icon({gicon: new Gio.FileIcon({file:
                Gio.File.new_for_path(`${this._extension.path}/icons/tote-symbolic.svg`)}),
            style_class: 'system-status-icon'}));
            if (summary.count) {
                this._downloadRing = this._newDownloadRing();
                this._tray.add_child(this._downloadRing);
            }
        }
        this._syncDownloadSummary(summary);
        const downloads = [...progress, ...visibleRecents.filter(item => item.type === 'download')].slice(0, 4);
        this._downloadBlock.visible = downloads.length > 0;
        this._reconcile(this._downloadList, downloads, 'downloads');
        this._syncShelfSections();
        this._shelfPanel.sync();
        this._surface._geometryDirty = true;
        this._surface._queuePointer();
    }

    _buildShelf() {
        const {menu} = this._panel;
        this._shelfPanel = addMenuPanel(menu, {
            styleClass: 'chromeos-tote-menu',
            title: 'Stash',
            actions: [
                {icon: 'andromeda-clear-list-symbolic.svg', name: 'Clear unpinned items', activate: () => this._clear(),
                    visible: () => {
                        const {uris, orders} = this._clearableItems();
                        return uris.size > 0 || orders.length > 0;
                    }},
                {iconName: 'folder-symbolic', name: 'Open Files', activate: () => {
                    const source = this._sources.find(item => item.type === 'download');
                    const file = source?.file.query_exists(null) ? source.file : Gio.File.new_for_path(GLib.get_home_dir());
                    this._open(file.get_uri());
                }},
            ],
        });
        for (const button of this._shelfPanel.buttons)
            this._tooltip.add(button, button.accessible_name);
        const section = new PopupMenu.PopupMenuSection();
        section.box.add_accessible_state(Atk.StateType.VERTICAL);
        const scroll = new St.ScrollView({
            style_class: 'chromeos-tote-scroll andromeda-card-scroll andromeda-panel-card-scroll',
            overlay_scrollbars: true,
        });
        this._shelfScroll = scroll;
        scroll.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);
        bindCardScrollbar(scroll);
        const blocks = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            style_class: 'chromeos-tote-blocks'});
        blocks.add_accessible_state(Atk.StateType.VERTICAL);
        const list = () => new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            style_class: 'chromeos-tote-list', x_expand: true});
        this._pinList = list();
        this._pinBlock = this._block('Pinned', this._pinList);
        this._captureList = new St.Widget({layout_manager: new Clutter.FixedLayout()});
        this._captureBlock = this._block('Screen captures', this._captureList);
        this._downloadList = list();
        this._downloadBlock = this._block('Downloads', this._downloadList);
        this._pinHint = new St.BoxLayout({style_class: 'chromeos-tote-hint'});
        this._pinHint.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._pinHint.add_child(new St.Icon({gicon: this._actionIcon('pin'), icon_size: 14,
            y_align: Clutter.ActorAlign.START}));
        const hint = new St.Label({text: 'Pin a file to keep it here longer than 24 hours.',
            x_expand: true, x_align: Clutter.ActorAlign.START});
        hint.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR,
            ellipsize: Pango.EllipsizeMode.NONE});
        this._pinHint.add_child(hint);
        for (const actor of [this._pinBlock, this._captureBlock, this._downloadBlock, this._pinHint])
            blocks.add_child(actor);
        scroll.set_child(blocks);
        section.box.add_child(scroll);
        menu.addMenuItem(section);
    }

    _syncShelfSections() {
        let first = true;
        for (const block of [this._pinBlock, this._captureBlock, this._downloadBlock]) {
            block[first ? 'add_style_class_name' : 'remove_style_class_name']('chromeos-tote-first-block');
            if (block.visible)
                first = false;
        }
    }

    _refresh() {
        this._refreshPending = false;
        this._closeContext();
        this._pruneRecents();
        if (!this._shelfPanel)
            this._buildShelf();
        const captures = this._recent.filter(item => item.type !== 'download').slice(0, 3);
        const rtl = this._captureList.get_text_direction() === Clutter.TextDirection.RTL;
        const {width, height, tiles} = captureMosaic(captures.length, rtl);
        // Use the view's fractional scale. Clutter's resource scale rounds it up.
        const viewScale = this._panel.menu.actor.visible ? this._panel.peek_stage_views()[0]?.get_scale() ?? 1 : 0;
        for (const tile of tiles)
            tile.pixelScale = this._scaleFactor * viewScale;
        this._captureList.set_size(width * this._scaleFactor, height * this._scaleFactor);
        this._captureBlock.queue_relayout();
        this._pinBlock.visible = this._pinned.length > 0;
        this._pinHint.visible = !this._pinBlock.visible;
        this._captureBlock.visible = captures.length > 0;
        this._syncShelfThumbnails(captures, tiles);
        this._reconcile(this._pinList, this._pinned, 'pinned');
        this._reconcile(this._captureList, captures, 'captures', tiles);
        this._syncDownloads();
    }

    _newDownloadRing() {
        return new DownloadRing(Math.round(PREVIEW_SIZE * this._scaleFactor), Math.round(2 * this._scaleFactor));
    }

    // Previews persist across refreshes so that only items new to the tray drop in;
    // the rest slide to their new slots. The newest preview is drawn last, on top.
    _syncPreviews(newest, completed) {
        const scale = this._themeContext.scale_factor;
        const size = PREVIEW_SIZE * scale;
        const offset = PREVIEW_OFFSET * scale;
        const animate = this._previewScale === scale && this._previews.size > 0 &&
            this._tray.layout_manager instanceof Clutter.FixedLayout;
        this._previewScale = scale;
        if (!animate) {
            stopMotionTimeline(this._tray._toteTimelines?.get('width'), this._tray);
            this._tray._toteTimelines?.delete('width');
            this._tray.destroy_all_children();
            this._previews.clear();
            this._tray.layout_manager = new Clutter.FixedLayout();
            this._tray.height = size;
        }
        const width = size + (newest.length - 1) * offset;
        if (animate && this._tray.width !== width)
            this._animatePreview(this._tray, 'width', this._tray.width, width, SHIFT_DURATION, FAST_OUT_SLOW_IN);
        else
            this._tray.width = width;
        const previous = this._previews;
        this._previews = new Map();
        const order = [...newest].reverse();
        const added = order.filter(uri => !previous.has(uri));
        let addDelay = animate ? added.length * DELAY_INCREMENT : 0;
        let shiftDelay = 0;
        order.forEach((uri, index) => {
            const x = index * offset;
            let holder = previous.get(uri);
            previous.delete(uri);
            if (holder) {
                if (uri !== DOWNLOAD_PREVIEW)
                    holder.destroy_all_children();
                if (holder.x !== x) {
                    const from = holder.x + holder.translation_x - x;
                    holder.x = x;
                    this._animatePreview(holder, 'translation_x', from, 0, SHIFT_DURATION, FAST_OUT_SLOW_IN, shiftDelay);
                    shiftDelay += DELAY_INCREMENT;
                }
                if (completed.has(uri))
                    this._bounce(holder, 0);
            } else {
                holder = new St.Widget({layout_manager: new Clutter.BinLayout(),
                    width: size, height: size, x, y: 0});
                this._tray.add_child(holder);
                if (uri === DOWNLOAD_PREVIEW) {
                    holder.add_style_class_name('chromeos-tote-download-tile');
                    holder.add_accessible_state(Atk.StateType.HORIZONTAL);
                    holder.add_child(new St.Icon({icon_name: 'folder-download-symbolic', icon_size: 14,
                        x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
                    holder._downloadRing = this._newDownloadRing();
                    holder.add_child(holder._downloadRing);
                }
                if (animate || completed.has(uri)) {
                    addDelay = Math.max(0, addDelay - DELAY_INCREMENT);
                    this._bounce(holder, addDelay);
                }
            }
            if (uri !== DOWNLOAD_PREVIEW)
                holder.add_child(this._image(uri, PREVIEW_SIZE, PREVIEW_SIZE, PREVIEW_SIZE / 2));
            this._tray.set_child_above_sibling(holder, null);
            this._previews.set(uri, holder);
        });
        for (const holder of previous.values())
            holder.destroy();
    }

    // Drop from above the button to a quarter of the preview below its slot, then rebound.
    _bounce(holder, delay) {
        const size = holder.height;
        const top = -(this._panel.height + size) / 2;
        holder.translation_y = top;
        this._animatePreview(holder, 'translation_y', top, size * 0.25, BOUNCE_SEGMENT, EASE_OUT_4,
            BOUNCE_DELAY + delay, () => this._animatePreview(holder, 'translation_y', size * 0.25, 0,
                BOUNCE_SEGMENT, FAST_OUT_SLOW_IN_3));
    }

    _animatePreview(actor, property, from, to, duration, curve, delay = 0, onComplete = null) {
        if (!actor._toteTimelines) {
            actor._toteTimelines = new Map();
            actor.connect('destroy', () => actor._toteTimelines.forEach(running => stopMotionTimeline(running, actor)));
        }
        stopMotionTimeline(actor._toteTimelines.get(property), actor);
        // Animations off, as in power saver: jump to the end.
        if (!St.Settings.get().enable_animations) {
            actor._toteTimelines.delete(property);
            actor[property] = to;
            onComplete?.();
            return;
        }
        const timeline = motionTimeline(actor, {from, to, duration, delay, curve,
            update: value => { actor[property] = value; },
            complete: () => {
                actor._toteTimelines.delete(property);
                onComplete?.();
            }}, actor);
        actor._toteTimelines.set(property, timeline);
        actor[property] = from;
        timeline.start();
    }

    _glow() {
        this._panel.add_style_class_name('chromeos-tote-glow');
        if (this._glowId)
            GLib.source_remove(this._glowId);
        this._glowId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 900, () => {
            this._glowId = 0;
            this._panel.remove_style_class_name('chromeos-tote-glow');
            return GLib.SOURCE_REMOVE;
        });
    }

    disable() {
        if (this._saveId) {
            GLib.source_remove(this._saveId);
            this._saveId = 0;
            this._flushSave();
        }
        this._enabled = false;
        if (this._browserHostsIdle)
            GLib.source_remove(this._browserHostsIdle);
        this._browserHostsIdle = 0;
        this._stopBrowserInstalls?.();
        this._stopBrowserInstalls = null;
        this._browserHostsCancellable?.cancel();
        this._browserHostsCancellable = null;
        setToteDownloadSink(null);
        this._closeDownloadBus();
        this._queryQueue.length = 0;
        this._thumbnailQueue.length = 0;
        this._surface.disable();
        this._surface = null;
        this._disconnectGeometry();
        this._tooltip.disable();
        this._menuKeys.disconnectObject(this);
        this._panel.menu.actor.remove_action(this._menuKeys);
        this._panel.menu.actor.disconnectObject(this);
        this._trayMenu.actor.disconnectObject(this);
        this._stopDragHelper();
        this._dragHelper = null;
        cancelImage(this._cancellable);
        this._clearShelfThumbnails();
        for (const {monitor, id} of [...this._monitors.values(), ...this._pinMonitors.values()]) {
            monitor.disconnect(id);
            monitor.cancel();
        }
        this._monitors.clear();
        for (const field of ['_expiryId', '_glowId', '_refreshId', '_failedDownloadId', '_partialUpdateId', '_contextCloseId', '_headerFocusId']) {
            if (this[field])
                GLib.source_remove(this[field]);
            this[field] = 0;
        }
        this._signals.forEach(id => this._settings.disconnect(id));
        this._dbus.unexport();
        this._closeContext();
        for (const [menu, id] of this._closingContexts) {
            GLib.source_remove(id);
            menu.disconnectObject(this);
            menu.destroy();
        }
        this._closingContexts.clear();
        this._contextAnchor.destroy();
        this._manager.removeMenu(this._trayMenu);
        this._unregisterPanelMenus();
        this._unregisterPanelMenus = null;
        this._trayMenu.disconnectObject(this);
        this._trayMenu.destroy();
        this._panel.menu.disconnectObject(this);
        this._panel.disconnectObject(this);
        this._shelfPanel?.destroy();
        this._panel.destroy();
        for (const field of ['_cancellable', '_monitors', '_pinMonitors', '_signals', '_dbus', '_manager', '_trayMenu',
            '_panel', '_tray', '_previews', '_records', '_pending', '_pinRequests', '_pinOrder', '_metadataRequests',
            '_contextAnchor', '_closingContexts', '_menuAreas', '_staleMenus', '_dismissedVersions', '_shelfScroll',
            '_pinned', '_recent', '_sources', '_rows', '_shelfPanel', '_pinBlock', '_pinList', '_pinHint', '_shelfThumbnails',
            '_captureBlock', '_captureList', '_downloadBlock', '_downloadList', '_downloads', '_downloadSenders', '_downloadCalls',
            '_doneDownloads', '_completedDownloadUris', '_failedDownloads', '_downloadRing', '_partialDownloads', '_downloadRates',
            '_previewAction', '_tooltip', '_menuKeys', '_themeContext', '_thumbnailFactory', '_settings', '_extension'])
            this[field] = null;
    }
}

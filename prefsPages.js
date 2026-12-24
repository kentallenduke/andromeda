import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';

import * as Config from 'resource:///org/gnome/Shell/Extensions/js/misc/config.js';

import {ADDONS, loadAddon} from './lib/addons.js';
import {bootAnimationStatus, CHROMIUM_FLATPAK_ID, FIREWALL_FEATURES, firewallStatus, parsePretend,
    runChecks} from './lib/compatibility.js';
import {adminArgv, AdminHelperError, adminHelperUpdateNotice, changeWifiDirectAccess, checkPolkitAction,
    setupAdminStatus, watchWifiDirectAccess, wifiDirectAccessAvailable, wifiDirectAllowed, wifiDirectCleanupPending, wifiDirectGrantPresent,
    wifiDirectStatus, WIFI_DIRECT_MANUAL_INSTALL, WIFI_DIRECT_PACKAGE_REQUIRED, WIFI_DIRECT_TITLE} from './lib/adminHelper.js';
import {snapAnimationScale} from './lib/animationScale.js';
import {buttonSide, moveButtons} from './lib/buttonLayout.js';
import {ICON_SHAPES, iconShapeOutline} from './lib/iconShapeGeometry.js';
import {readDisplayEdids} from './lib/oledDetect.js';
import {installedGreeterDirectory} from './lib/greeterTheme.js';
import {carryAssistantIntoGlint, glintAssistant} from './lib/assistants.js';
import {loopbackModelReady, remoteModelHost} from './lib/localModel.js';
import {canRunLocalModel} from './lib/localModelHardware.js';
import {assistantIconFactory, localModelRows} from './lib/localModelPreferences.js';
import {visionCommand, visionRowSubtitle, visionStatusFile} from './lib/magicPointerVision.js';
import {packageRemovalCommand, requestRestart, restoredExtensionsNote, run as uninstall, uninstallFinishBody} from './lib/uninstall.js';
import {createUninstallProgress} from './lib/uninstallProgress.js';
import {readInstalledFlatpaks} from './lib/setupPackages.js';
import {CONNECT_BUS_NAME, CONNECT_OBJECT_PATH, CONNECT_INTERFACE, PhoneDevices} from './lib/phoneDevices.js';
import {quickShareWifiOnlyNotice} from './lib/quickShare.js';
import {GalaxyView} from './prefsGalaxy.js';
import {ShortcutPreferences} from './prefsShortcuts.js';
import {io} from './lib/appColors.js';
import {formatMinute, scheduleSubtitle, wallpaperSubtitle, changeSubtitle,
    wallpaperScheduleFile, loadWallpaperSchedule} from './lib/darkThemeSchedule.js';
import {ALLOWED_EXTENSIONS, DEVELOPER_MODE_ACTION} from './lib/extensionGuard.js';
import {PowerSaverWatch} from './lib/powerSaver.js';
import {browserHostStatus} from './lib/browserHost.js';
import {hasNautilusPython, installStash, stashInstalled, uninstallStash} from './lib/toteScripts.js';
import {DEVELOPER_MODE_KEY, UpdatesPreferences} from './lib/updatePreferences.js';
import {FirmwarePreferences} from './lib/firmwarePreferences.js';
import {PublishPreferences} from './lib/publishPreferences.js';
import {DICTATION_LANGUAGE_CHOICES, RAMBLER_OBJECT_PATH,
    dictationLanguageSubtitle} from './lib/ramblerHelper.js';
import {createSpeechStatusRow} from './lib/speechStatusRow.js';
import {hasVoicePacks, removeVoices, voiceDirectory, voiceDiskSize, VOICE_ERRORS, VOICES_TITLE} from './lib/translationVoice.js';
import {createClockPicker} from './lib/prefsClockPicker.js';
import {createSurfacePicker} from './lib/prefsSurfacePicker.js';
import {createTravelGroup} from './lib/prefsTravelGroup.js';
import {createScreenSaverPage} from './lib/prefsScreenSaver.js';
import {resetAndromedaSettings} from './lib/settingsReset.js';
import {collectSystemInfo, formatSystemInfo} from './lib/systemInfo.js';
import {Hct} from './lib/material-color-utilities/hct/hct.js';
import {hexFromArgb} from './lib/material-color-utilities/utils/string_utils.js';

const AUTHOR = 'Kent Duke';
const RELEASE_TAG = 'Beta';
const CORNER_ACTIONS = [
    ['none', 'None'], ['home', 'Home'], ['overview', 'Overview'],
    ['notifications', 'Notifications'], ['quick-settings', 'Quick settings'],
    ['lock', 'Lockscreen'], ['peek-desktop', 'Peek/unpeek desktop'],
];
// A small accent pill for release labels. Libadwaita has no tag widget; the class is
// ours, so one provider per prefs process is harmless to other extensions' windows.
let tagProvider = null;
let hueScaleProvider = null;
let galaxyCaptionProvider = null;
function ensureTagStyle() {
    if (tagProvider)
        return;
    tagProvider = new Gtk.CssProvider();
    tagProvider.load_from_string(`label.andromeda-tag {
        padding: 2px 8px; border-radius: 9999px; font-size: 0.75rem; font-weight: bold;
        background: var(--accent-bg-color); color: var(--accent-fg-color); }
        label.andromeda-tag.error {
        background: var(--error-bg-color); color: var(--error-fg-color); }
        label.andromeda-tag.experimental {
        background: color-mix(in srgb, currentColor 12%, transparent); color: inherit; }
        image.andromeda-feature-icon {
        min-width: 40px; min-height: 40px; border-radius: 50%;
        background: var(--accent-bg-color); color: var(--accent-fg-color); }
        button.andromeda-feature-button { min-height: 26px; padding: 5px 18px; border-radius: 9999px; }`);
    Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), tagProvider,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
}

function ensureHueScaleStyle() {
    if (hueScaleProvider)
        return;
    const stops = Array.from({length: 13}, (_, i) => hexFromArgb(Hct.from(i * 30, 48, 60).toInt()));
    hueScaleProvider = new Gtk.CssProvider();
    hueScaleProvider.load_from_string(`
        scale.andromeda-hue-scale trough {
            min-height: 8px; border-radius: 4px;
            background-image: linear-gradient(to right, ${stops.join(', ')});
        }
        scale.andromeda-hue-scale highlight { background: none; box-shadow: none; }
    `);
    Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), hueScaleProvider,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
}

const tag = (text, ...styles) => new Gtk.Label({label: text, valign: Gtk.Align.CENTER, css_classes: ['andromeda-tag', ...styles]});

// GTK-only builders for extension preferences; this module never imports Shell.
export class PreferencesPages {
    constructor({path, uuid, metadata, assistants}) {
        Object.assign(this, {path, uuid, metadata, assistants});
        this._aboutFirmware = null;
        this._addonPages = new Map();
    }

    createPreferencesPages(settings) {
        carryAssistantIntoGlint(settings);
        this._settings = settings;
        Gtk.IconTheme.get_for_display(Gdk.Display.get_default()).add_search_path(`${this.path}/icons`);
        // Preferences never read blocked.*: skip the GDM system-bus call.
        this._checks = runChecks({shellVersion: Config.PACKAGE_VERSION, checkGdm: () => true,
            pretend: parsePretend(GLib.getenv('ANDROMEDA_PRETEND') ?? '')});
        return [this._createTopBarPage(settings), this._createAppearancePage(settings), this._createHomePage(settings),
            this._createMagicPointerPage(settings),
            ...ADDONS.map(addon => this._createAddonPage(settings, addon)),
            this._createPhonePage(settings),
            this._createSoundsPage(settings), this._createKeyboardPage(settings), this._createLockPage(settings),
            this._createScreenSaverPage(settings), this._createHotCornersPage(settings)];
    }

    // A feature's on/off switch; bindings are removed when their target is finalized.
    _switch(settings, key, title, subtitle = '') {
        const row = new Adw.SwitchRow({title, subtitle});
        settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }

    // A feature whose options fold away under its switch while it's off.
    _expander(settings, key, title, subtitle, rows) {
        const expander = new Adw.ExpanderRow({title, subtitle, show_enable_switch: true});
        settings.bind(key, expander, 'enable-expansion', Gio.SettingsBindFlags.DEFAULT);
        for (const row of rows)
            expander.add_row(row);
        return expander;
    }

    _group(title, rows, description = null) {
        const group = new Adw.PreferencesGroup({title, description});
        for (const row of rows)
            group.add(row);
        return group;
    }

    _choice(settings, key, title, subtitle, choices, cancellable = null) {
        const row = new Adw.ComboRow({
            title,
            subtitle,
            model: Gtk.StringList.new(choices.map(([, label]) => label)),
        });
        let syncing = false;
        const sync = () => {
            const current = settings.get_string(key);
            const selected = choices.findIndex(([value]) => value === current);
            if (selected < 0)
                return;
            syncing = true;
            row.selected = selected;
            syncing = false;
        };
        sync();
        const id = settings.connect(`changed::${key}`, sync);
        const cleanup = () => settings.disconnect(id);
        if (cancellable)
            cancellable.connect(cleanup);
        else
            row.connect('destroy', cleanup);
        row.connect('notify::selected', () => {
            const value = choices[row.selected]?.[0];
            if (!syncing && !this._uninstalling && !cancellable?.is_cancelled() && value && value !== settings.get_string(key))
                settings.set_string(key, value);
        });
        return row;
    }

    _iconShapeRow(settings) {
        const key = 'app-icon-shape';
        const row = new Adw.ActionRow({title: 'Icon shape'});
        const tiles = new Gtk.Box({spacing: 6, valign: Gtk.Align.CENTER});
        const labels = ['Circle', 'Square', '4-sided cookie', '7-sided cookie', 'Arch'];
        const buttons = new Map();
        const sync = () => buttons.get(settings.get_string(key)).active = true;
        for (const [index, shape] of ICON_SHAPES.entries()) {
            const label = labels[index];
            const [[firstX, firstY], ...outline] = iconShapeOutline(shape);
            const area = new Gtk.DrawingArea({content_width: 20, content_height: 20});
            area.set_draw_func((_area, cr, width, height) => {
                const size = Math.min(width, height);
                const color = row.get_color();
                cr.translate(width / 2, height / 2);
                cr.moveTo(firstX * size, firstY * size);
                for (const [x, y] of outline)
                    cr.lineTo(x * size, y * size);
                cr.closePath();
                cr.setSourceRGBA(color.red, color.green, color.blue, color.alpha);
                cr.fill();
            });
            const button = new Gtk.ToggleButton({child: area, tooltip_text: label});
            button.update_property([Gtk.AccessibleProperty.LABEL], [label]);
            if (buttons.size)
                button.set_group(buttons.get('circle'));
            button.connect_after('clicked', () => {
                if (!this._uninstalling && settings.get_string(key) !== shape)
                    settings.set_string(key, shape);
                sync();
            });
            tiles.append(button);
            buttons.set(shape, button);
        }
        row.add_suffix(tiles);
        const id = settings.connect(`changed::${key}`, sync);
        row.connect('destroy', () => settings.disconnect(id));
        settings.bind('app-icon-circles', row, 'sensitive', Gio.SettingsBindFlags.GET);
        sync();
        return row;
    }

    _shortcut(settings, key, title, name) {
        this._shortcuts ??= new ShortcutPreferences(settings);
        return this._shortcuts.createRow(key, title, name);
    }

    _createKeyboardPage(settings) {
        this._shortcuts ??= new ShortcutPreferences(settings);
        return this._shortcuts.createPage();
    }

    _createTopBarPage(settings) {
        const page = new Adw.PreferencesPage({name: 'top-bar', title: 'Top Bar', icon_name: 'view-app-grid-symbolic'});
        const banner = new Adw.Banner({title: 'Andromeda turns on after setup. Use Set up Andromeda in the top bar.',
            revealed: true});
        const notice = this._group('', [banner]);
        const syncSetup = () => notice.visible = settings.get_string('setup-stage') !== 'finished';
        syncSetup();
        const setupId = settings.connect('changed::setup-stage', syncSetup);
        notice.connect('destroy', () => settings.disconnect(setupId));
        page.add(notice);
        page.add(this._group('Bar', [
            this._switch(settings, 'clock-left-weather', 'Weather in top bar'),
            this._switch(settings, 'glance-hide-details', 'Hide event details',
                'Show only the time in the top bar and on the lock screen'),
            this._switch(settings, 'status-icons-hide-volume', 'Hide volume icon',
                'The volume slider stays in Quick Settings. A headset icon shows while headphones are connected'),
            this._switch(settings, 'media-chip-enabled', 'Media chip',
                "Shows what's playing in the top bar, with play and pause"),
            this._switch(settings, 'system-tray-enabled', 'System tray',
                'Show icons from apps that use the legacy tray'),
        ]));
        page.add(this._group('Weather warnings', [
            this._switch(settings, 'glance-weather-alerts', 'Weather warnings', 'From the US National Weather Service'),
        ], [
            'Shows warnings for the place you chose in GNOME Weather.',
            'That place, rounded to about 1 km, is sent to weather.gov every few minutes, and the service sees your IP address.',
            'Nothing is sent while this is off, while the screen is locked, or for places outside the United States.',
            "Don't rely on it in an emergency: keep phone alerts on.",
        ].join(' ')));
        page.add(this._createTravelGroup(settings));
        page.add(this._createMenuGroup(settings));
        page.add(this._createDictationGroup(settings));
        page.add(this._group('Files', [
            this._switch(settings, 'files-computer-enabled', 'Computer in Files',
                'Show your drives and pinned folders in Files'),
            this._switch(settings, 'files-column-view-enabled', 'Column view',
                'Browse folders in columns with a preview pane'),
            this._switch(settings, 'files-open-folders-double-click', 'Open folders with a double-click',
                'A single click only selects folders in Column view and on the Computer page'),
            this._switch(settings, 'files-folder-sizes-enabled', 'Folder sizes',
                'Show folder sizes in list view'),
        ]));
        page.add(this._group('Notifications', [
            this._switch(settings, 'notification-copy-code', 'Copy button for codes',
                'Adds a button that copies sign-in codes from texts and emails'),
            this._switch(settings, 'ready-notifications-block-enabled', 'Block “is ready” notifications',
                'GNOME’s notice when an app in the background finishes opening or wants attention'),
            this._switch(settings, 'drive-health-notifications-enabled', 'Drive health',
                'Get alerts when a drive reports a health warning'),
            this._switch(settings, 'peripheral-battery-enabled', 'Low battery alerts for devices',
                'Mouse, keyboard, headphones and other wireless devices'),
        ]));
        return page;
    }

    _createTravelGroup(settings) {
        return createTravelGroup(settings, this, {Adw, Gtk});
    }

    _createSoundsPage(settings) {
        const page = new Adw.PreferencesPage({name: 'sounds', title: 'Sounds', icon_name: 'audio-volume-high-symbolic'});
        page.add(this._group('', [
            this._switch(settings, 'notification-sounds-enabled', 'Notification sounds',
                'Including sounds apps choose'),
            this._switch(settings, 'dialog-sounds-enabled', 'Alert sounds',
                'Prompts, permission requests and apps not responding'),
            this._switch(settings, 'volume-sound-enabled', 'Volume change sound',
                'Plays when you press a volume key or move a volume slider'),
            this._switch(settings, 'session-exit-sound', 'Sound when signing in and out',
                'Play a sound when you sign in, sign out, restart or power off'),
        ]));
        return page;
    }

    _createMenuGroup(settings) {
        const stashRows = [this._switch(settings, 'tote-previews', 'Show previews in top bar')];
        if (hasNautilusPython())
            stashRows.push(this._createStashFilesRow());
        stashRows.push(this._createBrowserDownloadsRow());
        const rows = [
            this._expander(settings, 'clipboard-enabled', 'Clipboard history',
                'Super+V opens recent copies at the pointer', [this._switch(settings, 'clipboard-show-icon', 'Show in top bar'),
                    this._shortcut(settings, 'clipboard-shortcut', 'Clipboard shortcut', 'clipboard-shortcut')]),
            this._expander(settings, 'quick-insert-enabled', 'Drop-in',
                'Super+Q inserts emoji, symbols, clipboard items, files and more',
                [this._shortcut(settings, 'quick-insert-shortcut', 'Drop-in shortcuts', 'drop-in-shortcuts')]),
            this._expander(settings, 'tote-enabled', 'Stash',
                'Recent screenshots, screen recordings and downloads, plus pinned files', stashRows),
        ];
        return this._group('Menus', rows);
    }

    _createDictationGroup(settings) {
        // An ActionRow, not a SwitchRow: a SwitchRow's own switch comes before any added suffix.
        const enabled = new Adw.ActionRow({title: 'Use Dictation',
            subtitle: 'Hold the shortcut to speak into the focused field'});
        const ready = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 6,
            valign: Gtk.Align.CENTER, visible: false});
        ready.append(new Gtk.Image({icon_name: 'object-select-symbolic', pixel_size: 16,
            css_classes: ['success']}));
        ready.append(new Gtk.Label({label: 'Ready', css_classes: ['caption', 'dim-label']}));
        const toggle = new Gtk.Switch({valign: Gtk.Align.CENTER});
        settings.bind('rambler-enabled', toggle, 'active', Gio.SettingsBindFlags.DEFAULT);
        enabled.add_suffix(ready);
        enabled.add_suffix(toggle);
        enabled.activatable_widget = toggle;
        const language = this._choice(settings, 'rambler-language', 'Language',
            dictationLanguageSubtitle(settings.get_string('rambler-language')), DICTATION_LANGUAGE_CHOICES);
        const languageSubtitleSignal = settings.connect('changed::rambler-language', () => {
            language.subtitle = dictationLanguageSubtitle(settings.get_string('rambler-language'));
        });
        settings.bind('rambler-enabled', language, 'sensitive', Gio.SettingsBindFlags.GET);
        const detect = this._switch(settings, 'rambler-detect-language', 'Recognize other languages in search',
            'The mic in the app drawer hears any Dictation language. Downloads a larger model (about 830 MB)');
        settings.bind('rambler-enabled', detect, 'sensitive', Gio.SettingsBindFlags.GET);
        const shortcut = this._shortcut(settings, 'rambler-shortcut', 'Dictation shortcut', 'dictation-shortcut');
        const status = createSpeechStatusRow(settings, {
            key: 'rambler-enabled',
            path: RAMBLER_OBJECT_PATH,
            ready: isReady => {
                ready.visible = isReady;
            },
        });
        const group = this._group('Dictation', [enabled, language, detect, shortcut, status.row],
            'Beta. Speech is turned into text on this device.');
        this._dictationCleanup = () => {
            settings.disconnect(languageSubtitleSignal);
            status.destroy();
        };
        return group;
    }

    _createAppearancePage(settings) {
        const page = new Adw.PreferencesPage({name: 'appearance', title: 'Appearance', icon_name: 'applications-graphics-symbolic'});
        this._surfacePicker?.destroy();
        this._surfacePicker = createSurfacePicker(settings, this.path);
        page.add(this._surfacePicker.group);
        page.add(this._createColorGroup(settings));
        page.add(this._createDarkThemeGroup(settings));
        page.add(this._group('Desktop layout', [
            this._switch(settings, 'window-tiling-layout-picker', 'Layout picker',
                'Drop a dragged window on a layout at the top of the screen'),
            this._switch(settings, 'window-tiling-snap-assist', 'Window suggestions',
                'After you snap a window to one side, pick another window for the other side'),
            this._switch(settings, 'picture-in-picture-enabled', 'Picture-in-Picture',
                'Keep floating videos on top and on every desk, and resize them with two fingers'),
            this._choice(settings, 'window-tiling-divider-placeholder', 'Resize placeholder',
                'Show app icons over side-by-side windows while you drag the divider between them',
                [['auto', 'Automatic'], ['always', 'Always'], ['never', 'Never']]),
            this._switch(settings, 'round-window-corners', 'Round window corners',
                'Round the corners of apps that leave them square'),
            this._switch(settings, 'tips-nudges', 'Show tips while I work',
                'Short hints when a shortcut could help'),
        ]));
        const searchEngine = this._choice(settings, 'drawer-search-engine', 'Web search engine',
            'Used for web searches and suggestions in the app drawer', [['duckduckgo', 'DuckDuckGo'], ['google', 'Google']]);
        const webSuggestions = this._switch(settings, 'drawer-web-suggestions', 'Web suggestions in search',
            'Sends what you type in the app drawer to your search engine');
        webSuggestions.connect('notify::active', () => {
            if (!this._uninstalling && settings.get_string('setup-stage') === 'finished')
                settings.set_boolean('drawer-web-suggestions-asked', true);
        });
        const wikipedia = this._switch(settings, 'drawer-wikipedia', 'Wikipedia in search',
            'Shows an article for people, places and things you search for, and beside definitions. Searches are sent to Wikipedia.');
        wikipedia.connect('notify::active', () => {
            if (!this._uninstalling)
                settings.set_boolean('drawer-wikipedia-asked', true);
        });
        const searchResults = new Adw.ExpanderRow({name: 'drawer-search-results', title: 'Search results',
            subtitle: 'Choose what shows when you search in the app drawer'});
        // In the order the drawer shows them.
        for (const row of [
            this._switch(settings, 'drawer-translate', 'Translate in search',
                'Translates "translate … to …" on this computer with a local model, or opens Google Translate'),
            this._createTranslateSetupRow(settings),
            this._createTranslationVoicesRow(page),
            this._switch(settings, 'drawer-calculator', 'Calculator in search',
                'Answers math and unit conversions. Nothing is sent online.'),
            this._switch(settings, 'drawer-time', 'Time zones in search',
                'Shows the time in a city and converts times. Nothing is sent online.'),
            this._switch(settings, 'drawer-weather', 'Weather in search',
                'Shows the forecast for your location or a city you name'),
            this._switch(settings, 'drawer-dictionary', 'Dictionary in search',
                'Shows definitions from a built-in dictionary. Nothing is sent online.'),
            wikipedia,
            this._switch(settings, 'drawer-search-windows', 'Open windows in search',
                'Shows open windows by title or app name'),
            this._switch(settings, 'drawer-commands', 'Commands in search',
                'Runs terminal commands you type, such as "htop". Start with > to always run.'),
            this._switch(settings, 'drawer-search-desks', 'Desks in search',
                'Shows desks by name or by the apps open on them'),
            this._switch(settings, 'drawer-search-shortcuts', 'Keyboard shortcuts in search',
                'Shows the keys for shortcuts that match'),
            webSuggestions,
            this._switch(settings, 'drawer-search-personal', 'Clipboard, notes and downloads in search',
                'Shows matches from your clipboard history, notes and recent downloads'),
        ])
            searchResults.add_row(row);
        page.add(this._group('App drawer', [
            searchEngine,
            searchResults,
            this._switch(settings, 'drawer-show-recent', 'Show recent apps'),
        ]));
        const restoreRow = this._choice(settings, 'session-restore-mode', 'Restore apps on sign-in',
            'Reopens apps on the same desks and puts their windows back',
            [['ask', 'Ask every time'], ['always', 'Always restore'], ['never', "Don't restore"]]);
        page.add(this._group('Desks', [restoreRow]));
        page.add(this._createAnimationGroup(settings));
        page.add(this._group('Shapes', [
            this._switch(settings, 'screen-corners-enabled', 'Rounded screen corners'),
        ]));
        page.add(this._group('Display', [this._createPixelShiftRow(settings)]));
        return page;
    }

    _createTranslateSetupRow(settings) {
        const row = new Adw.ActionRow({name: 'translate-setup', title: 'Local model for Translate'});
        const setup = new Gtk.Button({label: 'Set up', valign: Gtk.Align.CENTER});
        setup.connect('clicked', () => settings.set_string('prefs-initial-page', 'glint/glint-local-status'));
        row.add_suffix(setup);
        row.activatable_widget = setup;
        const canRun = canRunLocalModel();
        const sync = () => {
            row.visible = canRun && settings.get_boolean('drawer-translate') && !loopbackModelReady(settings);
            row.subtitle = remoteModelHost(settings.get_string('local-model-server'))
                ? 'Translate only uses a model on this computer'
                : 'Not set up. Translate opens Google Translate until then';
        };
        const ids = ['drawer-translate', 'local-model-ready', 'local-model-server']
            .map(key => settings.connect(`changed::${key}`, sync));
        row.connect('destroy', () => ids.forEach(id => settings.disconnect(id)));
        sync();
        return row;
    }

    _createTranslationVoicesRow(page) {
        const directory = voiceDirectory();
        const row = new Adw.ActionRow({name: 'translation-voices', title: VOICES_TITLE, visible: hasVoicePacks(directory)});
        const remove = new Gtk.Button({label: 'Remove', valign: Gtk.Align.CENTER});
        row.add_suffix(remove);
        row.activatable_widget = remove;

        let scan = null;
        let monitors = [];
        const refresh = async () => {
            scan?.cancel();
            const request = scan = new Gio.Cancellable();
            row.visible = hasVoicePacks(directory);
            if (!row.visible)
                return;
            const size = await voiceDiskSize(directory, request).catch(() => null);
            if (!request.is_cancelled() && size !== null)
                row.subtitle = `Downloaded voices use ${size} MB`;
        };
        page.connect('map', () => {
            for (const dir of [directory, directory.get_parent()]) {
                try {
                    const monitor = dir.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
                    monitors.push(monitor);
                    monitor.connect('changed', (_monitor, file, other) => {
                        if ([file, other].some(item => item && ['voices', 'engine', 'supertonic', 'kokoro']
                            .includes(item.get_basename())))
                            void refresh();
                    });
                } catch {
                    // The directory may not exist until the first download.
                }
            }
            void refresh();
        });
        page.connect('unmap', () => {
            scan?.cancel();
            for (const monitor of monitors)
                monitor.cancel();
            monitors = [];
        });
        remove.connect('clicked', async () => {
            remove.sensitive = false;
            let error;
            try {
                error = await removeVoices(this.path);
            } catch {
                error = 'remove-failed';
            }
            const window = row.get_root();
            if (error && window)
                window.add_toast(new Adw.Toast({title: error === 'busy' ? VOICE_ERRORS.busy : "Couldn't remove the voices."}));
            remove.sensitive = true;
            if (page.get_mapped())
                void refresh();
        });
        return row;
    }

    _createPixelShiftRow(settings) {
        const subtitle = 'Moves the top bar, taskbar and home screen by a few pixels over time on OLED displays to prevent burn-in';
        const row = this._switch(settings, 'burn-in-shift-enabled', 'Pixel shift', subtitle);
        row.use_markup = false;
        let pending = null;
        row.connect('map', async () => {
            const cancellable = pending = new Gio.Cancellable();
            const displays = await readDisplayEdids(cancellable);
            if (cancellable.is_cancelled())
                return;
            pending = null;
            const names = displays.filter(display => display.oled).map(display => display.name ?? display.connector);
            const detection = names.length ? `OLED display detected: ${names.join(', ')}` : 'No OLED display detected';
            row.subtitle = `${subtitle}\n${detection}`;
        });
        row.connect('unmap', () => {
            pending?.cancel();
            pending = null;
        });
        return row;
    }

    _createAnimationGroup(settings) {
        // GNOME's own switch: turning it off ends every Shell and app animation at once.
        const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        const animations = new Adw.SwitchRow({title: 'Animations'});
        desktop.bind('enable-animations', animations, 'active', Gio.SettingsBindFlags.DEFAULT);
        const syncSubtitle = () => {
            animations.subtitle = settings.get_boolean('power-saver-animations-restore')
                ? 'Off while Power Saver is on' : '';
        };
        const subtitleId = settings.connect('changed::power-saver-animations-restore', syncSubtitle);
        animations.connect('destroy', () => settings.disconnect(subtitleId));
        syncSubtitle();
        // Stores Android's animation scale (a duration multiplier, 0.25 fastest); shown
        // as Slower → Faster with no numbers. The scale isn't `inverted` (that fills the
        // trough from the right); its position is mirrored instead: position = 2.25 - scale.
        const mirror = value => 2.25 - value;
        const row = new Adw.ActionRow({title: 'Animation speed'});
        animations.bind_property('active', row, 'sensitive', GObject.BindingFlags.SYNC_CREATE);
        const scale = new Gtk.Scale({
            orientation: Gtk.Orientation.HORIZONTAL,
            adjustment: new Gtk.Adjustment({lower: 0.25, upper: 2, step_increment: 0.25, page_increment: 0.25}),
            digits: 0, round_digits: 2, draw_value: false, width_request: 240,
            valign: Gtk.Align.CENTER,
        });
        for (let i = 1; i <= 8; i++)
            scale.add_mark(i / 4, Gtk.PositionType.BOTTOM, i === 1 ? 'Slower' : i === 8 ? 'Faster' : null);
        let syncing = false;
        const sync = () => {
            syncing = true;
            const value = snapAnimationScale(settings.get_double('animation-scale'));
            scale.set_value(mirror(value));
            syncing = false;
        };
        sync();
        scale.connect('value-changed', () => {
            if (syncing || this._uninstalling)
                return;
            const value = snapAnimationScale(mirror(scale.get_value()));
            settings.set_double('animation-scale', value);
            sync();
        });
        const id = settings.connect('changed::animation-scale', sync);
        row.connect('destroy', () => settings.disconnect(id));
        row.add_suffix(scale);
        row.activatable_widget = scale;
        return this._group('Animations', [animations, row]);
    }

    _windowButtonsRow() {
        const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
        const key = 'button-layout';
        const row = new Adw.ComboRow({title: 'Window buttons',
            subtitle: 'Some apps that draw their own title bar keep their buttons on the right',
            model: Gtk.StringList.new(['Right', 'Left'])});
        const sides = ['right', 'left'];
        let syncing = false;
        const sync = () => {
            syncing = true;
            row.selected = sides.indexOf(buttonSide(settings.get_string(key)));
            syncing = false;
        };
        const syncWritable = () => row.sensitive = settings.is_writable(key);
        const changed = settings.connect(`changed::${key}`, sync);
        const writable = settings.connect(`writable-changed::${key}`, syncWritable);
        sync();
        syncWritable();
        const selected = row.connect('notify::selected', () => {
            const side = sides[row.selected];
            if (syncing || this._uninstalling || !side || !settings.is_writable(key))
                return;
            const layout = settings.get_string(key);
            if (side === buttonSide(layout))
                return;
            const moved = moveButtons(layout, side);
            if (side === 'right' && moved === settings.get_default_value(key).deep_unpack())
                settings.reset(key);
            else if (moved !== layout)
                settings.set_string(key, moved);
            sync();
        });
        row.connect('destroy', () => {
            row.disconnect(selected);
            settings.disconnect(changed);
            settings.disconnect(writable);
        });
        return row;
    }

    _createHomePage(settings) {
        const page = new Adw.PreferencesPage({name: 'home-screen', title: 'Home screen',
            icon_name: 'user-desktop-symbolic'});
        const path = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DESKTOP) ??
            `${GLib.get_home_dir()}/Desktop`;
        const location = new Adw.ActionRow({title: 'Desktop folder location', subtitle: path, use_markup: false});
        const open = new Gtk.Button({label: 'Open', valign: Gtk.Align.CENTER});
        open.connect('clicked', () => Gio.AppInfo.launch_default_for_uri_async(
            Gio.File.new_for_path(path).get_uri(), open.get_root().get_display().get_app_launch_context(),
            null, (_source, result) => {
                try {
                    Gio.AppInfo.launch_default_for_uri_finish(result);
                } catch (error) {
                    console.warn(`Unable to open desktop folder: ${error.message}`);
                }
            }));
        location.add_suffix(open);
        location.activatable_widget = open;
        const resetRow = new Adw.ActionRow({title: 'Reset to default layout',
            subtitle: 'Put back the default home screen: Up next, My Computer, Home, Documents and Settings'});
        const reset = new Gtk.Button({label: 'Reset', valign: Gtk.Align.CENTER,
            css_classes: ['destructive-action']});
        resetRow.add_suffix(reset);
        resetRow.activatable_widget = reset;
        reset.connect('clicked', () => {
            const dialog = new Adw.AlertDialog({heading: 'Reset to the default layout?',
                body: 'Apps, app folders and widgets you added are removed and the default home screen comes back. ' +
                    'App shortcuts you added go to the Trash; other files in your Desktop folder are not deleted.'});
            dialog.add_response('cancel', 'Cancel');
            dialog.add_response('reset', 'Reset');
            dialog.default_response = dialog.close_response = 'cancel';
            dialog.set_response_appearance('reset', Adw.ResponseAppearance.DESTRUCTIVE);
            dialog.connect('response', (_dialog, response) => {
                if (response === 'reset')
                    settings.set_int64('desktop-clear-request', Math.floor(GLib.get_real_time() / 1000));
            });
            dialog.present(reset.get_root());
        });
        page.add(this._group('Desktop', [
            this._switch(settings, 'desktop-icons-enabled', 'Desktop icons',
                'Show apps, files and folders on the desktop'),
            this._switch(settings, 'desktop-widgets-enabled', 'Widgets', 'Show widgets on the desktop'),
            this._switch(settings, 'desktop-drives-enabled', 'Mounted drives', 'Show mounted drives on the desktop'),
            this._switch(settings, 'desktop-add-new-apps', 'Add new apps to home screen',
                'Add shortcuts for newly installed apps to the desktop'),
            location,
            resetRow,
        ]));
        // An ActionRow, not a SwitchRow: a SwitchRow's own switch comes before any added suffix.
        const themedIcons = new Adw.ActionRow({title: 'Themed icons',
            subtitle: 'Desktop and taskbar icons take the wallpaper colors'});
        const themedSwitch = new Gtk.Switch({valign: Gtk.Align.CENTER});
        settings.bind('themed-icons', themedSwitch, 'active', Gio.SettingsBindFlags.DEFAULT);
        ensureTagStyle();
        themedIcons.add_suffix(tag('Alpha'));
        themedIcons.add_suffix(themedSwitch);
        themedIcons.activatable_widget = themedSwitch;
        settings.bind('app-icon-circles', themedIcons, 'sensitive', Gio.SettingsBindFlags.GET);
        page.add(this._group('Icons', [
            this._switch(settings, 'app-icon-circles', 'App icon backgrounds',
                'A white shape behind app icons on the desktop, taskbar and in the app drawer'),
            this._iconShapeRow(settings),
            themedIcons,
            this._switch(settings, 'desktop-icon-labels', 'Icon labels', 'Show names below desktop icons'),
        ]));
        page.add(this._group('Windows', [
            this._windowButtonsRow(),
            this._choice(settings, 'minimize-effect', 'Minimize effect', 'How windows move to the taskbar',
                [['shrink', 'Shrink'], ['magic-lamp', 'Magic Lamp'], ['gnome', 'GNOME']]),
        ]));
        page.add(this._group('Taskbar', [
            this._switch(settings, 'taskbar-always-show', 'Always show Taskbar',
                'Turn off to hide the taskbar when it overlaps a window'),
            this._choice(settings, 'taskbar-position', 'Taskbar position', null,
                [['left', 'Left'], ['bottom', 'Bottom'], ['right', 'Right']]),
            this._choice(settings, 'bar-size', 'Bar size',
                'Compact makes the top bar and taskbar shorter. Automatic uses it on screens 800 pixels tall or less.',
                [['auto', 'Automatic'], ['normal', 'Normal'], ['compact', 'Compact']]),
            this._switch(settings, 'taskbar-centered', 'Center taskbar items',
                'Turn off to line up apps from the left, or from the top of a side taskbar'),
            this._switch(settings, 'taskbar-window-titles', 'Show window titles',
                'One button per window, with its title. Bottom taskbar only'),
            this._switch(settings, 'taskbar-notification-dots', 'Notification dot on app icon',
                'Mark taskbar apps that have notifications'),
            this._switch(settings, 'taskbar-attention', 'Show apps that need attention',
                'Hop the icon and mark it red when an app asks for you'),
        ]));
        return page;
    }

    _createPhonePage(settings) {
        const page = new Adw.PreferencesPage({name: 'phone', title: 'Devices', icon_name: 'phone-symbolic'});
        const devices = new PhoneDevices();
        this._phoneDevices = devices;
        const name = new Adw.EntryRow({title: "This computer's name", text: '', show_apply_button: true});
        let computerName = '';
        name.connect('apply', () => {
            const value = name.text.trim();
            if (value && [...value].length <= 32 && !/[\x00-\x1f\x7f-\x9f]/.test(value)) {
                name.text = value;
                devices.computerName = value;
            } else {
                name.text = devices.computerName;
            }
        });
        page.add(this._group('', [name]));

        const bluetoothKey = 'quick-share-bluetooth-scan';
        const bluetoothSubtitle = "Tells you when a nearby phone is sharing while you're hidden";
        const bluetooth = new Adw.SwitchRow({title: 'Find nearby sharing devices with Bluetooth'});
        settings.bind(bluetoothKey, bluetooth, 'active', Gio.SettingsBindFlags.NO_SENSITIVITY);
        let bluetoothWatch = null;
        const syncBluetooth = () => {
            const proxy = bluetoothWatch?.proxy;
            const support = proxy?.get_name_owner() ? proxy.get_cached_property('BluetoothSupport')?.deep_unpack() : '';
            const notice = support === 'off' ? '' : quickShareWifiOnlyNotice(support);
            bluetooth.subtitle = notice || (support === 'ok'
                ? 'Lets nearby phones find this computer and tells you when one is sharing' : bluetoothSubtitle);
            bluetooth.sensitive = !notice && settings.is_writable(bluetoothKey);
        };
        syncBluetooth();
        const bluetoothWritableSignal = settings.connect(`writable-changed::${bluetoothKey}`, syncBluetooth);
        const bluetoothMapSignal = page.connect('map', () => {
            const watch = bluetoothWatch = {cancellable: new Gio.Cancellable()};
            Gio.DBusProxy.new_for_bus(Gio.BusType.SESSION, Gio.DBusProxyFlags.DO_NOT_AUTO_START, null,
                CONNECT_BUS_NAME, CONNECT_OBJECT_PATH, `${CONNECT_INTERFACE}.QuickShare`, watch.cancellable,
                (_source, result) => {
                    let proxy;
                    try {
                        proxy = Gio.DBusProxy.new_for_bus_finish(result);
                    } catch {
                        return;
                    }
                    if (bluetoothWatch !== watch)
                        return;
                    watch.proxy = proxy;
                    watch.signals = ['g-properties-changed', 'notify::g-name-owner']
                        .map(signal => proxy.connect(signal, syncBluetooth));
                    syncBluetooth();
                });
        });
        const stopBluetoothWatch = () => {
            if (!bluetoothWatch)
                return;
            const {cancellable, proxy, signals} = bluetoothWatch;
            bluetoothWatch = null;
            cancellable.cancel();
            for (const signal of signals ?? [])
                proxy.disconnect(signal);
            syncBluetooth();
        };
        const bluetoothUnmapSignal = page.connect('unmap', stopBluetoothWatch);
        const wifiDirect = this.wifiDirectAccess = this._wifiDirectAccessRow(page, settings);
        const firewall = this._firewallRow(page, settings);
        page.add(this._group('', [this._expander(settings, 'quick-share-enabled', 'Swoop Share',
            'Works with Quick Share on Android phones and Windows PCs, and with LocalSend on iPhone.',
            [bluetooth]), wifiDirect.row, firewall.row]));
        const expander = this._expander(settings, 'phone-enabled', 'Phone Link',
            'Battery and notifications from your Android phone', [
                this._switch(settings, 'phone-files-enabled', "Show my phone's files in Files",
                    "Your phone appears in Files while it's connected"),
            ]);
        if (!this._checks.phone.available)
            expander.subtitle = this._checks.phone.reason;
        page.add(this._group('', [expander]));
        const link = new Adw.ActionRow({title: 'KDE Connect', subtitle: 'Install the Android app on your phone'});
        link.add_suffix(new Gtk.LinkButton({label: 'Website', uri: 'https://kdeconnect.kde.org/'}));
        page.add(this._group('', [link]));
        let rows = [];
        const trustedRows = new Map();
        const clearTrustedRows = () => {
            const removed = [...trustedRows.values()];
            trustedRows.clear();
            for (const {cancellable} of removed)
                cancellable?.cancel();
        };
        const trustSubtitle = device => device.quickShareTrusted
            ? 'Files arrive without asking' : 'Ask before receiving Swoop Share files';
        let signature = null;
        const rebuild = () => {
            const nextName = devices.computerName;
            if (nextName !== computerName) {
                if (name.text === computerName)
                    name.text = nextName;
                computerName = nextName;
            }
            const paired = devices.list.filter(device => device.paired);
            const next = JSON.stringify(paired.map(({id, name: title}) => ({id, title})));
            if (next === signature) {
                for (const device of paired) {
                    const status = trustedRows.get(device.id);
                    status.subtitle = trustSubtitle(device);
                    if (!status.failed)
                        status.row.subtitle = status.subtitle;
                }
                return;
            }
            signature = next;
            clearTrustedRows();
            for (const row of rows)
                expander.remove(row);
            rows = [];
            for (const device of paired) {
                const phone = new Adw.ExpanderRow({title: device.name, use_markup: false});
                const unpair = new Gtk.Button({label: 'Unpair', valign: Gtk.Align.CENTER});
                unpair.connect('clicked', () => devices.unpair(device.id));
                phone.add_suffix(unpair);
                const trusted = new Adw.ActionRow({title: 'Trusted device',
                    subtitle: trustSubtitle(device),
                    visible: settings.get_boolean('quick-share-enabled')});
                const status = {row: trusted, subtitle: trusted.subtitle, failed: false, cancellable: null};
                const manage = new Gtk.Button({label: 'Swoop Share settings', valign: Gtk.Align.CENTER});
                manage.connect('clicked', () => {
                    if (status.cancellable)
                        return;
                    const cancellable = new Gio.Cancellable();
                    status.cancellable = cancellable;
                    manage.sensitive = false;
                    Gio.DBus.session.call('org.gnome.Shell', '/org/gnome/Shell/Extensions/Andromeda/QuickShare',
                        'org.gnome.Shell.Extensions.Andromeda.QuickShare', 'OpenSettings', null, null,
                        Gio.DBusCallFlags.NO_AUTO_START, -1, cancellable, (source, result) => {
                            status.cancellable = null;
                            try {
                                source.call_finish(result);
                                status.failed = false;
                            } catch {
                                status.failed = true;
                            }
                            if (trustedRows.get(device.id) !== status)
                                return;
                            trusted.subtitle = status.failed
                                ? 'Swoop Share settings are available when Andromeda is on.' : status.subtitle;
                            manage.sensitive = true;
                        });
                });
                trusted.add_suffix(manage);
                trusted.activatable_widget = manage;
                phone.add_row(trusted);
                trustedRows.set(device.id, status);
                expander.add_row(phone);
                rows.push(phone);
            }
        };
        this._phoneSignal = devices.connect('changed', rebuild);
        const quickShareSignal = settings.connect('changed::quick-share-enabled', () => {
            for (const {row} of trustedRows.values())
                row.visible = settings.get_boolean('quick-share-enabled');
        });
        this._phoneCleanup = () => {
            wifiDirect.destroy();
            firewall.destroy();
            page.disconnect(bluetoothMapSignal);
            page.disconnect(bluetoothUnmapSignal);
            settings.disconnect(bluetoothWritableSignal);
            stopBluetoothWatch();
            clearTrustedRows();
            settings.disconnect(quickShareSignal);
            devices.disconnect(this._phoneSignal);
            devices.disable();
        };
        devices.enable().catch(error => console.warn(`andromeda: Phone Link preferences: ${error.message}`));
        return page;
    }

    _firewallRow(page, settings) {
        const row = new Adw.ActionRow({title: 'Firewall', use_markup: false, visible: false});
        const button = new Gtk.Button({label: 'Allow…', valign: Gtk.Align.CENTER});
        row.add_suffix(button);
        row.activatable_widget = button;
        let pending = false;
        let destroyed = false;
        let error = '';
        const refresh = () => {
            if (destroyed || !page.get_mapped())
                return [];
            const {active, allowed} = firewallStatus();
            const features = active && !this._checks.atomic
                ? Object.entries({phone: 'phone-enabled', share: 'quick-share-enabled'})
                    .filter(([key, setting]) => settings.get_boolean(setting) && !allowed.has(key))
                    .map(([key]) => key) : [];
            row.visible = features.length > 0;
            row.sensitive = !pending;
            if (row.visible) {
                const names = features.map(key => FIREWALL_FEATURES[key]).join(' and ');
                row.subtitle = error || `May block ${names}. Allowing opens it on every network, including public Wi-Fi.`;
            }
            return features;
        };
        const mapSignal = page.connect('map', refresh);
        const signals = ['phone-enabled', 'quick-share-enabled'].map(key => settings.connect(`changed::${key}`, () => {
            error = '';
            refresh();
        }));
        const clickSignal = button.connect('clicked', async () => {
            if (pending)
                return;
            const features = refresh();
            if (!features.length)
                return;
            pending = true;
            row.sensitive = false;
            try {
                await command(adminArgv(this.path, 'firewall-allow', ...features));
                error = '';
            } catch (failure) {
                if (failure.exitStatus !== 126)
                    error = failure.message;
            } finally {
                pending = false;
                refresh();
            }
        });
        return {row, destroy: () => {
            destroyed = true;
            page.disconnect(mapSignal);
            for (const signal of signals)
                settings.disconnect(signal);
            button.disconnect(clickSignal);
        }};
    }

    _wifiDirectAccessRow(page, settings) {
        const row = new Adw.ActionRow({title: WIFI_DIRECT_TITLE, use_markup: false});
        const button = new Gtk.Button({label: 'Allow…', valign: Gtk.Align.CENTER, sensitive: false});
        row.add_suffix(button);
        row.activatable_widget = button;
        const enabled = () => settings.get_boolean('quick-share-enabled');
        let operation = null;
        let check = null;
        let stopWatching = null;
        let settingsSignal = 0;
        let destroyed = false;
        const mapped = () => !destroyed && settingsSignal && page.get_mapped();
        let allowed = false;
        let granted = false;
        let status;
        let statusError = '';
        let cleanupPending = false;
        let resultMessage = '';
        let permissionReady = false;
        let onPermissionReady = null;
        const canGrant = available => status && !status.manualInstall && (!status.packageReason ||
            (status.packageReason !== WIFI_DIRECT_PACKAGE_REQUIRED && available && status.installed && status.dropIn));
        const reflect = (error = '') => {
            if (!mapped())
                return;
            const available = wifiDirectAccessAvailable();
            const manualInstall = status?.manualInstall;
            row.visible = granted || cleanupPending || enabled() || Boolean(resultMessage);
            button.visible = granted || cleanupPending || (enabled() && !manualInstall);
            button.label = granted ? 'Revoke' : cleanupPending ? 'Retry cleanup' : 'Allow…';
            const notice = manualInstall && !cleanupPending
                ? `Update needed to finish faster\n${WIFI_DIRECT_MANUAL_INSTALL}` : '';
            row.subtitle_selectable = Boolean(notice);
            row.subtitle = notice ? [notice, resultMessage].filter(Boolean).join('\n')
                : statusError || resultMessage || (cleanupPending ? error || 'Wi-Fi Direct cleanup is pending.'
                : (status?.packageReason && (status.reason ?? status.packageReason)) || error || (allowed ? 'Allowed' : granted
                    ? 'Allowed for another account. Revoking requires administrator approval.'
                    : 'Requires administrator approval'));
            button.sensitive = Boolean(granted || cleanupPending ? available : canGrant(available)) && !operation && !check;
        };
        row.visible = enabled();
        const refresh = async () => {
            if (!mapped() || operation)
                return;
            check?.cancel();
            const request = check = new Gio.Cancellable();
            button.sensitive = false;
            let error = '';
            try {
                const [permission, nextStatus] = await Promise.allSettled([
                    Promise.all([wifiDirectGrantPresent(request), wifiDirectAllowed(request)]),
                    wifiDirectStatus(this.path, request),
                ]);
                if (!request.is_cancelled()) {
                    status = nextStatus.value ?? null;
                    statusError = nextStatus.status === 'rejected' ? nextStatus.reason.message : '';
                    if (permission.status === 'rejected')
                        throw permission.reason;
                    const [present, permitted] = permission.value;
                    allowed = permitted;
                    granted = present || permitted;
                    const pending = wifiDirectCleanupPending();
                    if (cleanupPending && !pending)
                        resultMessage = '';
                    cleanupPending = pending;
                }
            } catch (failure) {
                error = failure.message;
            } finally {
                if (!request.is_cancelled()) {
                    check = null;
                    reflect(error);
                    permissionReady = true;
                    const ready = onPermissionReady;
                    onPermissionReady = null;
                    ready?.();
                }
            }
        };
        const mapSignal = page.connect('map', () => {
            settingsSignal = settings.connect('changed::quick-share-enabled', () => reflect());
            try {
                stopWatching = watchWifiDirectAccess(refresh);
            } catch {
                // The authorization check below reports a missing system bus.
            }
            refresh();
        });
        const stop = () => {
            permissionReady = false;
            onPermissionReady = null;
            stopWatching?.();
            stopWatching = null;
            if (settingsSignal)
                settings.disconnect(settingsSignal);
            settingsSignal = 0;
            check?.cancel();
            check = null;
            if (operation?.cancellable) {
                operation.cancellable.cancel();
                operation = null;
            }
            if (!operation && !cleanupPending)
                resultMessage = '';
        };
        const unmapSignal = page.connect('unmap', stop);
        const change = async () => {
            if (!mapped() || check || operation)
                return;
            const grant = !granted && !cleanupPending;
            if (grant && !canGrant(wifiDirectAccessAvailable()))
                return;
            const request = operation = {cancellable: grant ? new Gio.Cancellable() : null};
            button.sensitive = false;
            resultMessage = '';
            try {
                const result = await changeWifiDirectAccess(grant, request.cancellable, this.path, status);
                if (!grant) {
                    // D-Bus starts a stopped connectd, which reconciles units at startup.
                    // A running daemon reconciles on the polkit change signal.
                    Gio.DBus.session.call(CONNECT_BUS_NAME, CONNECT_OBJECT_PATH, 'org.freedesktop.DBus.Peer',
                        'Ping', null, null, Gio.DBusCallFlags.NONE, 15000, null, (bus, reply) => {
                            try {
                                bus.call_finish(reply);
                            } catch (error) {
                                console.warn(`Andromeda: reconciling Quick Share user units: ${error.message}`);
                            }
                        });
                }
                if (operation === request) {
                    allowed = granted = grant;
                    cleanupPending = result?.cleanupPending ?? false;
                    resultMessage = result?.message ?? '';
                }
            } catch (error) {
                if (operation === request)
                    resultMessage = error.message;
            } finally {
                if (operation === request) {
                    operation = null;
                    reflect();
                    refresh();
                }
            }
        };
        const clickSignal = button.connect('clicked', change);
        const whenReady = callback => {
            if (permissionReady && !check) {
                callback();
                return null;
            }
            onPermissionReady = callback;
            return () => { onPermissionReady = null; };
        };
        return {row, whenReady, destroy: () => {
            destroyed = true;
            page.disconnect(mapSignal);
            page.disconnect(unmapSignal);
            button.disconnect(clickSignal);
            stop();
        }};
    }

    destroy() {
        this.closeAboutSubpage();
        this._screenSaver?.destroy();
        this._screenSaver = null;
        this.popAgentAccessPage();
        for (const state of this._addonPages.values())
            state.destroy();
        this._addonPages.clear();
        this._shortcuts?.destroy();
        this._shortcuts = null;
        this._dictationCleanup?.();
        this._dictationCleanup = null;
        this._darkThemeCleanup?.();
        this._clockPicker?.destroy();
        this._clockPicker = null;
        this._surfacePicker?.destroy();
        this._surfacePicker = null;
        this._gdmCleanup?.();
        this._gdmCleanup = null;
        this._phoneCleanup?.();
        this._phoneCleanup = null;
        this._visionCleanup?.();
        this._visionCleanup = null;
        this._localModelCleanup?.();
        this._localModelCleanup = null;
    }

    _createMagicPointerPage(settings) {
        const page = new Adw.PreferencesPage({name: 'glint', title: 'Glint', icon_name: 'magic-pointer-cursor-symbolic'});
        page.add(this._group('Cursor', [
            this._switch(settings, 'cursor-shake-enabled', 'Shake to find cursor',
                'Shake the pointer to make it bigger for a moment. Turns off Wiggle to start in Glint'),
        ]));
        const [assistant, ...local] = this._assistantRows(settings);
        page.add(this._createMagicPointerGroup(settings, assistant));
        page.add(this._group('Local model', local,
            'Used by Translate in search, desk names, Tidy desks and Rewrite in Drop-in, whichever assistant you choose'));
        return page;
    }

    _createAddonPage(settings, addon) {
        ensureTagStyle();
        const page = new Adw.PreferencesPage({name: addon.pageName, title: addon.title, icon_name: addon.icon});
        const group = new Adw.PreferencesGroup();
        const row = new Adw.ActionRow({use_markup: false, name: addon.id, focusable: true});
        row.title = addon.title;
        const icon = new Gtk.Image({icon_name: addon.icon, pixel_size: 20, valign: Gtk.Align.CENTER});
        icon.add_css_class('andromeda-feature-icon');
        row.add_prefix(icon);
        if (addon.experimental)
            row.add_suffix(tag('Experimental', 'experimental'));
        const button = new Gtk.Button({valign: Gtk.Align.CENTER});
        button.add_css_class('andromeda-feature-button');
        row.add_suffix(button);
        row.activatable_widget = button;
        group.add(row);
        page.add(group);

        const footer = new Adw.PreferencesGroup();
        const footnote = new Gtk.Label({xalign: 0, wrap: true,
            label: 'Experimental features can still change or break.'});
        footnote.add_css_class('dim-label');
        footer.add(footnote);
        page.add(footer);

        const state = {addon, page, row, groups: [], build: null, operation: null, removing: false, error: ''};
        this._addonPages.set(addon.pageName, state);
        const enabled = () => settings.get_boolean(addon.key);
        let detected = null;
        let detection = null;
        const reflect = state.reflect = () => {
            const on = enabled();
            button.label = on ? 'Turn off' : 'Turn on';
            button.sensitive = !state.operation;
            footer.visible = !on;
            row.subtitle = state.error || (!on && detected) || addon.subtitle;
        };
        const stopDetection = () => {
            detection?.cancel();
            detection = null;
        };
        const checkFound = async () => {
            stopDetection();
            detected = null;
            reflect();
            const request = detection = new Gio.Cancellable();
            try {
                const module = await loadAddon(addon);
                if (request.is_cancelled())
                    return;
                const subtitle = await module.found?.(this._addonContext(settings, page, request));
                if (!request.is_cancelled()) {
                    detected = subtitle;
                    reflect();
                }
            } catch {
                // The normal subtitle also works when detection is unavailable.
            }
        };
        const mapId = page.connect('map', () => {
            if (enabled()) {
                this.loadAddonGroups(addon.pageName);
            } else {
                state.error = '';
                void checkFound();
            }
        });
        const unmapId = page.connect('unmap', stopDetection);
        const keyId = settings.connect(`changed::${addon.key}`, () => {
            stopDetection();
            state.error = '';
            if (!enabled()) {
                if (addon.id === 'agents')
                    this.popAgentAccessPage();
                this.releaseAddonGroups(addon.pageName);
            }
            reflect();
            if (page.get_mapped()) {
                if (enabled())
                    this.loadAddonGroups(addon.pageName);
                else
                    void checkFound();
            }
        });
        const clickId = button.connect('clicked', async () => {
            if (state.operation || this._uninstalling)
                return;
            const on = enabled();
            const operation = state.operation = {cancellable: new Gio.Cancellable(), dialog: null};
            const {cancellable} = operation;
            const context = this._addonContext(settings, page, cancellable);
            state.error = '';
            reflect();
            try {
                const module = await loadAddon(addon);
                if (!context.canSave() || enabled() !== on || (on && !page.get_mapped()))
                    return;
                if (on) {
                    if (!await this._confirmAddonOff(addon, module, context, operation) ||
                        !context.canSave() || !enabled())
                        return;
                    state.removing = true;
                    for (const group of state.groups)
                        group.sensitive = false;
                    await module.remove(context);
                } else {
                    await module.add?.(context);
                }
                if (context.canSave() && enabled() === on)
                    settings.set_boolean(addon.key, !on);
            } catch (error) {
                if (context.canSave() && enabled() === on) {
                    state.error = error.message || (on ? `Couldn't turn off ${addon.title}` : `Couldn't turn on ${addon.title}`);
                    if (error.chatDeleteFailed === true)
                        page.get_root()?.add_toast(new Adw.Toast({title: state.error}));
                }
            } finally {
                if (!cancellable.is_cancelled()) {
                    state.operation = null;
                    if (state.removing) {
                        state.removing = false;
                        for (const group of state.groups)
                            group.sensitive = true;
                    }
                    reflect();
                }
            }
        });
        reflect();
        state.destroy = () => {
            page.disconnect(mapId);
            page.disconnect(unmapId);
            settings.disconnect(keyId);
            button.disconnect(clickId);
            stopDetection();
            state.operation?.cancellable.cancel();
            state.operation?.dialog?.force_close();
            this.releaseAddonGroups(addon.pageName);
        };
        return page;
    }

    _confirmAddonOff(addon, module, context, operation) {
        const body = module.removeBody?.(context) ?? `This turns off ${addon.title} and disconnects any plugins it added.`;
        const dialog = operation.dialog = new Adw.AlertDialog({
            heading: `Turn off ${addon.title}?`,
            body,
        });
        dialog.add_response('cancel', 'Cancel');
        dialog.add_response('turn-off', 'Turn off');
        dialog.default_response = dialog.close_response = 'cancel';
        dialog.set_response_appearance('turn-off', Adw.ResponseAppearance.DESTRUCTIVE);
        return new Promise(resolve => {
            dialog.connect('response', (_dialog, response) => {
                operation.dialog = null;
                resolve(response === 'turn-off');
            });
            dialog.present(context.page);
        });
    }

    _addonContext(settings, page, cancellable) {
        return {
            settings,
            path: this.path,
            switchRow: (key, title, subtitle = '') => this._switch(settings, key, title, subtitle),
            canSave: () => !this._uninstalling && !cancellable.is_cancelled(),
            page,
            cancellable,
        };
    }

    removingAddonPage() {
        for (const [name, state] of this._addonPages) {
            if (state.removing)
                return name;
        }
        return null;
    }

    popAgentAccessPage() {
        const page = this._addonPages.get('agents')?.page;
        const navigation = page?.get_ancestor(Adw.NavigationView.$gtype);
        if (navigation?.get_visible_page()?.name === 'agents-grant')
            navigation.pop();
    }

    addonHeaderRow(name) {
        return this._addonPages.get(name)?.row;
    }

    releaseAddonGroups(name) {
        const state = this._addonPages.get(name);
        if (!state)
            return;
        state.build?.cancellable.cancel();
        state.build = null;
        for (const group of state.groups)
            state.page.remove(group);
        state.groups = [];
    }

    loadAddonGroups(name) {
        const state = this._addonPages.get(name);
        if (!state || !this._settings.get_boolean(state.addon.key))
            return null;
        if (state.build)
            return state.build.promise;
        state.error = '';
        state.reflect();
        const cancellable = new Gio.Cancellable();
        const promise = loadAddon(state.addon).then(module => {
            if (cancellable.is_cancelled())
                return;
            state.groups = module.createGroups(this._addonContext(this._settings, state.page, cancellable));
            for (const group of state.groups) {
                if (state.removing)
                    group.sensitive = false;
                state.page.add(group);
            }
        }).catch(error => {
            if (!cancellable.is_cancelled()) {
                this.releaseAddonGroups(name);
                console.warn(`Andromeda: couldn't load ${state.addon.title} settings: ${error.message}`);
            }
        });
        state.build = {cancellable, promise};
        return promise;
    }

    _createScreenSaverPage(settings) {
        this._screenSaver = createScreenSaverPage(settings, this);
        return this._screenSaver.page;
    }

    _createHotCornersPage(settings) {
        const page = new Adw.PreferencesPage({name: 'hot-corners', title: 'Hot corners',
            icon_name: 'andromeda-hot-corners-symbolic'});
        const rows = ['bottom-left', 'bottom-right', 'top-left', 'top-right'].map(corner => {
            const key = `hot-corner-${corner}`;
            const title = `${corner[0].toUpperCase()}${corner.slice(1)} corner`;
            const row = new Adw.ActionRow({title, activatable: true});
            const sync = () => row.subtitle = CORNER_ACTIONS.find(([value]) => value === settings.get_string(key))[1];
            sync();
            const id = settings.connect(`changed::${key}`, sync);
            row.connect('destroy', () => settings.disconnect(id));
            row.connect('activated', () => this._chooseCornerShortcut(settings, key, `${corner} corner`, row.get_root()));
            return row;
        });
        page.add(this._group('', rows, 'Choose the following areas to customize corner shortcuts'));
        return page;
    }

    _chooseCornerShortcut(settings, key, corner, parent) {
        const list = new Gtk.ListBox({css_classes: ['boxed-list'], selection_mode: Gtk.SelectionMode.NONE});
        const dialog = new Adw.AlertDialog({heading: `Choose a shortcut for the ${corner}`, extra_child: list});
        dialog.add_response('cancel', 'Cancel');
        dialog.close_response = 'cancel';
        let group = null, chosen = false;
        for (const [value, title] of CORNER_ACTIONS) {
            const radio = new Gtk.CheckButton({valign: Gtk.Align.CENTER, group,
                active: settings.get_string(key) === value});
            group ??= radio;
            const row = new Adw.ActionRow({title, activatable_widget: radio});
            row.add_prefix(radio);
            const choose = () => {
                if (chosen)
                    return;
                chosen = true;
                if (!this._uninstalling)
                    settings.set_string(key, value);
                dialog.close();
            };
            radio.connect('toggled', () => {
                if (radio.active)
                    choose();
            });
            row.connect('activated', choose);
            list.append(row);
        }
        dialog.present(parent);
    }

    _createMagicPointerGroup(settings, assistant) {
        const available = () => this._checks.magicAvailable || glintAssistant(settings).id === 'local';
        const title = 'Use Glint';
        const subtitle = 'Select something on screen with Super+G or a cursor wiggle';
        const enabled = this._checks.magicAvailable ? this._switch(settings, 'magic-pointer-enabled', title, subtitle)
            : new Adw.SwitchRow({title});
        if (!this._checks.magicAvailable) {
            const sync = () => {
                enabled.sensitive = available();
                enabled.active = enabled.sensitive && settings.get_boolean('magic-pointer-enabled');
                enabled.subtitle = enabled.sensitive ? subtitle : this._checks.magicReason;
            };
            const ids = ['magic-pointer-enabled', 'magic-pointer-assistant']
                .map(key => settings.connect(`changed::${key}`, sync));
            enabled.connect('destroy', () => ids.forEach(id => settings.disconnect(id)));
            enabled.connect('notify::active', () => {
                if (available() && !this._uninstalling)
                    settings.set_boolean('magic-pointer-enabled', enabled.active);
            });
            sync();
        }
        const showIcon = this._switch(settings, 'magic-pointer-show-icon', 'Show in top bar');
        const wiggle = this._switch(settings, 'magic-pointer-wiggle', 'Wiggle to start');
        const sensitivity = new Adw.ActionRow({title: 'Cursor wiggling sensitivity'});
        for (const row of [wiggle, sensitivity]) {
            const sync = () => {
                const shake = settings.get_boolean('cursor-shake-enabled');
                row.sensitive = available() && settings.get_boolean('magic-pointer-enabled') && !shake;
                if (row === wiggle)
                    wiggle.subtitle = shake ? 'Off while Shake to find cursor is on' : '';
            };
            const ids = ['magic-pointer-enabled', 'cursor-shake-enabled', 'magic-pointer-assistant']
                .map(key => settings.connect(`changed::${key}`, sync));
            row.connect('destroy', () => ids.forEach(id => settings.disconnect(id)));
            sync();
        }
        const scale = new Gtk.Scale({
            orientation: Gtk.Orientation.HORIZONTAL,
            adjustment: new Gtk.Adjustment({lower: 0, upper: 3, step_increment: 1, page_increment: 1}),
            digits: 0, round_digits: 0, draw_value: false, width_request: 160, valign: Gtk.Align.CENTER,
        });
        for (let i = 0; i < 4; i++)
            scale.add_mark(i, Gtk.PositionType.BOTTOM, null);
        scale.set_value(settings.get_int('magic-pointer-sensitivity'));
        scale.connect('value-changed', () => {
            if (!this._uninstalling)
                settings.set_int('magic-pointer-sensitivity', Math.round(scale.get_value()));
        });
        const sensitivityId = settings.connect('changed::magic-pointer-sensitivity', () =>
            scale.set_value(settings.get_int('magic-pointer-sensitivity')));
        sensitivity.connect('destroy', () => settings.disconnect(sensitivityId));
        sensitivity.add_suffix(scale);
        const shortcut = this._shortcut(settings, 'magic-pointer-shortcut', 'Keyboard shortcut', 'glint-shortcut');
        const setup = new Adw.ActionRow({title: 'Run Glint setup again'});
        const runSetup = new Gtk.Button({label: 'Run again', valign: Gtk.Align.CENTER,
            sensitive: settings.get_string('setup-stage') === 'finished'});
        runSetup.connect('clicked', () => settings.set_boolean('magic-pointer-setup-done', false));
        setup.add_suffix(runSetup);
        setup.activatable_widget = runSetup;
        const tesseract = GLib.find_program_in_path('tesseract');
        const actions = this._switch(settings, 'glint-actions', 'Suggest actions', tesseract
            ? 'Add to calendar, save to a note or copy a table. Text is read on this computer'
            : 'Install Tesseract to use this');
        const vision = this._visionDeviceRow(settings);
        for (const row of [showIcon, shortcut, assistant, actions, setup, vision]) {
            if (row === actions && !tesseract) {
                row.sensitive = false;
                continue;
            }
            if (this._checks.magicAvailable) {
                settings.bind('magic-pointer-enabled', row, 'sensitive', Gio.SettingsBindFlags.GET);
                continue;
            }
            const sync = () => {
                row.sensitive = row === assistant || available() && settings.get_boolean('magic-pointer-enabled');
            };
            const ids = ['magic-pointer-enabled', 'magic-pointer-assistant']
                .map(key => settings.connect(`changed::${key}`, sync));
            row.connect('destroy', () => ids.forEach(id => settings.disconnect(id)));
            sync();
        }
        return this._group('', [enabled, showIcon, wiggle, sensitivity, shortcut, assistant, actions, setup, vision]);
    }

    _assistantRows(settings) {
        const choices = this.assistants.map(provider => [provider.id, provider.name]);
        const assistant = new Adw.ComboRow({
            title: 'Assistant',
            subtitle: '',
            model: Gtk.StringList.new(choices.map(([, label]) => label)),
        });
        assistant.factory = assistantIconFactory(this.path, this.assistants);
        let syncing = false;
        const sync = () => {
            const current = glintAssistant(settings).id;
            const selected = choices.findIndex(([value]) => value === current);
            syncing = true;
            if (selected >= 0)
                assistant.selected = selected;
            syncing = false;
        };
        sync();
        const id = settings.connect('changed::magic-pointer-assistant', sync);
        assistant.connect('destroy', () => settings.disconnect(id));
        assistant.connect('notify::selected', () => {
            const value = choices[assistant.selected]?.[0];
            if (syncing || this._uninstalling || !value)
                return;
            if (value !== settings.get_string('magic-pointer-assistant'))
                settings.set_string('magic-pointer-assistant', value);
        });
        this._localModelCleanup?.();
        const {rows, cleanup} = localModelRows(settings, () => !this._uninstalling, {
            path: this.path, assistantKey: 'magic-pointer-assistant', modelKey: 'local-model-name', rowPrefix: 'glint', mapRow: assistant,
            sentTo: host => `Your selections are sent to ${host}`,
            extraDescription: host => `Desk suggestions and Tidy desks send window titles to ${host}`,
        });
        this._localModelCleanup = cleanup;
        return [assistant, ...rows];
    }

    _visionDeviceRow(settings) {
        const subtitle = 'For debugging. Auto tries NPU, then GPU, then CPU';
        const choices = [['auto', 'Auto'], ['npu', 'NPU'], ['gpu', 'GPU'], ['cpu', 'CPU']];
        // Only a saved value can be off; without its own entry, choosing Auto would do nothing.
        if (settings.get_string('magic-pointer-vision-device') === 'off')
            choices.push(['off', 'Off']);
        const row = this._choice(settings, 'magic-pointer-vision-device', 'Vision processor', subtitle, choices);
        const file = visionStatusFile();
        let fresh = null;
        let firstCheck = true;
        let pending = null;
        let process = null;
        let timeout = 0;
        const stop = () => {
            const operation = pending;
            pending = null;
            operation?.cancel();
            process?.force_exit();
            process = null;
            if (timeout)
                GLib.source_remove(timeout);
            timeout = 0;
        };
        const sync = () => {
            const requested = settings.get_string('magic-pointer-vision-device');
            const python = settings.get_string('magic-pointer-vision-python');
            let saved = null;
            if (!firstCheck && requested !== 'off') {
                try {
                    const [, contents] = file.load_contents(null);
                    saved = JSON.parse(new TextDecoder().decode(contents));
                } catch (error) {
                    // The last helper status may not exist yet.
                }
            }
            row.subtitle = saved || fresh || requested === 'off'
                ? visionRowSubtitle(saved, fresh, requested, python)
                : subtitle;
        };
        const finish = () => {
            stop();
            firstCheck = false;
            sync();
        };
        const check = async () => {
            stop();
            fresh = null;
            sync();
            if (settings.get_string('magic-pointer-vision-device') === 'off')
                return;
            const operation = pending = new Gio.Cancellable();
            try {
                const child = process = Gio.Subprocess.new(visionCommand(this.path, settings, true),
                    Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
                timeout = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 15, () => {
                    timeout = 0;
                    finish();
                    return GLib.SOURCE_REMOVE;
                });
                const [, stdout] = await io(child, 'communicate_utf8_async', 'communicate_utf8_finish', null, operation);
                if (pending !== operation)
                    return;
                process = null;
                fresh = JSON.parse(stdout?.split('\n', 1)[0] ?? '');
            } catch (error) {
                // Without a hello, fall back to the saved status.
            } finally {
                if (pending === operation)
                    finish();
            }
        };
        const ids = ['device', 'python'].map(key => settings.connect(`changed::magic-pointer-vision-${key}`, check));
        let monitor = null;
        let monitorId = 0;
        try {
            monitor = file.monitor_file(Gio.FileMonitorFlags.NONE, null);
            monitorId = monitor.connect('changed', sync);
        } catch (error) {
            // Status monitoring must never prevent opening preferences.
        }
        const cleanup = this._visionCleanup = () => {
            if (this._visionCleanup !== cleanup)
                return;
            this._visionCleanup = null;
            stop();
            for (const id of ids)
                settings.disconnect(id);
            if (monitor) {
                if (monitorId)
                    monitor.disconnect(monitorId);
                monitor.cancel();
            }
        };
        row.connect('destroy', cleanup);
        check();
        return row;
    }

    _createLockPage(settings) {
        const page = new Adw.PreferencesPage({name: 'lock-login', title: 'Lock & Login', icon_name: 'system-lock-screen-symbolic'});
        const pinKeypad = this._switch(settings, 'lock-screen-pin-keypad', 'PIN keypad',
            'Show a number pad on the unlock card, for passwords made only of digits');
        page.add(this._group('Lock screen', [
            this._expander(settings, 'lock-screen-enabled', 'Android lock screen',
                'Large clock in wallpaper colors, centered or beside notifications, and blur only when swiping up to unlock',
                [pinKeypad]),
        ]));
        const style = new Adw.ActionRow({name: 'clock-style', title: 'Clock style', focusable: true});
        const color = new Adw.ActionRow({name: 'clock-color', title: 'Clock color',
            subtitle: 'Match the wallpaper theme or choose your own color', focusable: true});
        this._clockPicker?.destroy();
        const picker = this._clockPicker = createClockPicker(settings, this.path,
            () => !this._uninstalling && settings.get_boolean('lock-screen-enabled'));
        const colorControls = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
        colorControls.append(picker.chips);
        colorControls.append(picker.tone);
        // Keep the controls in row order and expose the titled rows to libadwaita search.
        const contentRow = child => new Gtk.ListBoxRow({child, activatable: false, selectable: false, focusable: false});
        const clock = this._group('Clock', [style, contentRow(picker.faces), color, contentRow(colorControls)]);
        settings.bind('lock-screen-enabled', clock, 'sensitive', Gio.SettingsBindFlags.GET);
        page.add(clock);
        page.add(this._createGdmGroup());
        page.add(this._createStartupGroup());
        return page;
    }

    createAboutPage() {
        ensureTagStyle();
        return this._createAboutPage();
    }

    createAboutSubpage() {
        const toolbar = new Adw.ToolbarView({content: this.createAboutPage()});
        toolbar.add_top_bar(new Adw.HeaderBar());
        return new Adw.NavigationPage({title: 'About', child: toolbar});
    }

    closeAboutSubpage() {
        this._aboutUpdates?.destroy();
        this._aboutUpdates = null;
        this._aboutFirmware?.destroy();
        this._aboutFirmware = null;
        this._aboutPublish?.destroy();
        this._aboutPublish = null;
    }

    whenAboutReady(section) {
        if (section === 'firmware')
            return this._aboutFirmware?.ready;
        return section === 'updates' ? this._aboutUpdates?.ready : this._aboutPublish?.ready;
    }

    openFirmwarePage() {
        return this._aboutFirmware?.open();
    }

    closeFirmwarePage() {
        this._aboutFirmware?.closePage();
    }

    refuseFirmwareClose() {
        return this._aboutFirmware?.refuseClose() ?? false;
    }

    _createAboutPage() {
        const page = new Adw.PreferencesPage({name: 'about', title: 'About',
            icon_name: 'help-about-symbolic'});
        const header = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 12,
            halign: Gtk.Align.CENTER});
        header.append(new GalaxyView({animated: false, width_request: 96, height_request: 96,
            halign: Gtk.Align.CENTER}));
        const titleRow = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 8,
            halign: Gtk.Align.CENTER});
        titleRow.append(new Gtk.Label({label: 'Andromeda', css_classes: ['title-1']}));
        titleRow.append(tag(RELEASE_TAG));
        header.append(titleRow);
        header.append(new Gtk.Label({
            label: 'An Android-style desktop for GNOME, with colors taken from your wallpaper.',
            css_classes: ['dim-label'], wrap: true, justify: Gtk.Justification.CENTER,
        }));
        header.append(new Gtk.Label({
            label: 'Andromeda restyles the top bar, Quick Settings, notifications, lock screen and overview, ' +
                'and adds a taskbar, an app drawer and a few new tools: Glint, Drop-in, Clipboard history and Stash.',
            wrap: true, justify: Gtk.Justification.CENTER, max_width_chars: 50,
        }));
        page.add(this._group('', [header]));
        this._aboutUpdates = new UpdatesPreferences(this.path, this._settings, this.metadata);
        page.add(this._aboutUpdates.group);
        this._aboutFirmware = new FirmwarePreferences(this._settings, tag);
        page.add(this._aboutFirmware.group);
        const version = new Adw.ActionRow({title: 'Version', activatable: true,
            subtitle: this.metadata['version-name'] ?? String(this.metadata.version)});
        let count = 0;
        let lastActivation = 0;
        let toast = null;
        const countActivation = () => {
            if (this._galaxyDialog)
                return;
            const now = GLib.get_monotonic_time();
            count = now - lastActivation > 1500000 ? 1 : count + 1;
            lastActivation = now;
            toast?.dismiss();
            toast = null;
            if (count === 5) {
                count = 0;
                this._presentGalaxy(version);
            } else if (count >= 3 && typeof version.get_root()?.add_toast === 'function') {
                toast = new Adw.Toast({title: count === 3 ? "Something's out there…" : 'One more…', timeout: 1});
                version.get_root().add_toast(toast);
            }
        };
        version.connect('activated', countActivation);
        // GtkListBox activates a row only on the first press of a multi-click, so fast
        // clicks (double, triple...) are counted here instead.
        const clicks = new Gtk.GestureClick();
        clicks.connect('pressed', (_gesture, nPress) => {
            if (nPress > 1)
                countActivation();
        });
        version.add_controller(clicks);
        const systemInfo = new Adw.ActionRow({title: 'System info', activatable: true,
            subtitle: 'Copy your device, system and displays for a bug report'});
        const copyInfo = new Gtk.Button({icon_name: 'edit-copy-symbolic', valign: Gtk.Align.CENTER,
            tooltip_text: 'Copy system info'});
        copyInfo.add_css_class('flat');
        copyInfo.connect('clicked', () => {
            const facts = collectSystemInfo({
                metadata: this.metadata, path: this.path, shellVersion: Config.PACKAGE_VERSION,
                display: Gdk.Display.get_default(),
                interfaceSettings: new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}),
            });
            systemInfo.get_clipboard().set(formatSystemInfo(facts));
            const root = systemInfo.get_root();
            if (typeof root?.add_toast === 'function')
                root.add_toast(new Adw.Toast({title: 'System info copied', timeout: 2}));
        });
        systemInfo.add_suffix(copyInfo);
        systemInfo.activatable_widget = copyInfo;
        const rows = [
            version,
            new Adw.ActionRow({title: 'Author', subtitle: AUTHOR}),
            new Adw.ActionRow({title: 'GNOME Shell', subtitle: Config.PACKAGE_VERSION}),
            new Adw.ActionRow({title: 'Extension ID', subtitle: this.uuid, subtitle_selectable: true}),
            systemInfo,
        ];
        if (this.metadata.url) {
            const source = new Adw.ActionRow({title: 'Source code', activatable: true});
            source.add_suffix(new Gtk.Image({icon_name: 'adw-external-link-symbolic'}));
            source.connect('activated', () => {
                const launcher = new Gtk.UriLauncher({uri: this.metadata.url});
                launcher.launch(source.get_root(), null, (_source, result) => {
                    try {
                        launcher.launch_finish(result);
                    } catch (error) {
                        console.warn(`Unable to open source code: ${error.message}`);
                    }
                });
            });
            rows.push(source);
        }
        page.add(this._group('Details', rows));
        page.add(this._createDeveloperGroup(this._settings));
        page.add(this._aboutPublish.group);
        page.add(this._createUninstallGroup(this._settings));
        return page;
    }

    _presentGalaxy(row) {
        if (!galaxyCaptionProvider) {
            galaxyCaptionProvider = new Gtk.CssProvider();
            galaxyCaptionProvider.load_from_string('label.andromeda-galaxy-caption { color: #eeeeee; }');
            Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), galaxyCaptionProvider,
                Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
        }
        const root = row.get_root();
        const view = new GalaxyView({animated: true, hexpand: true, vexpand: true});
        // Two labels crossfade, so each caption fades in over the last.
        const captions = new Gtk.Stack({
            transition_type: Gtk.StackTransitionType.CROSSFADE, transition_duration: 250,
            halign: Gtk.Align.CENTER, valign: Gtk.Align.END, can_target: false,
            margin_top: 16, margin_bottom: 16, margin_start: 16, margin_end: 16,
        });
        const labels = [0, 1].map(() => new Gtk.Label({
            css_classes: ['caption', 'dim-label', 'andromeda-galaxy-caption'],
            wrap: true, justify: Gtk.Justification.CENTER,
        }));
        labels.forEach(label => captions.add_child(label));
        let shown = 0;
        view.connect('notify::caption', () => {
            shown = 1 - shown;
            labels[shown].label = view.caption;
            captions.visible_child = labels[shown];
        });
        const overlay = new Gtk.Overlay({child: view});
        overlay.add_overlay(captions);

        let fullscreen = null, dialogOpen = true;
        const enterFullscreen = () => {
            if (fullscreen || !dialogOpen)
                return;
            dialogToolbar.content = null;
            const window = new Adw.Window({title: 'Andromeda', modal: true, destroy_with_parent: true,
                transient_for: root instanceof Gtk.Window ? root : null});
            const toolbar = this._galaxyToolbar(overlay, 'view-restore-symbolic', 'Leave Fullscreen', () => window.close());
            window.content = toolbar;
            window.add_controller(this._galaxyShortcut('Escape|F11|f', () => window.close()));
            // Every way out (button, keys, the window manager) ends here.
            window.connect('close-request', () => {
                toolbar.content = null;
                fullscreen = null;
                if (dialogOpen) {
                    dialogToolbar.content = overlay;
                    view.grab_focus();
                }
                return false;
            });
            fullscreen = window;
            window.fullscreen();
            window.present();
            view.grab_focus();
        };
        const dialogToolbar = this._galaxyToolbar(overlay, 'view-fullscreen-symbolic', 'Fullscreen', enterFullscreen);
        const dialog = new Adw.Dialog({
            title: 'Andromeda', child: dialogToolbar,
            content_width: Math.max(520, (root ? root.get_width() : 0) - 48),
            content_height: Math.max(520, (root ? root.get_height() : 0) - 48),
        });
        dialog.add_controller(this._galaxyShortcut('F11|f', enterFullscreen));
        // Settings can go away without the dialog's closed signal: take fullscreen with it.
        const rootId = root instanceof Gtk.Window ? root.connect('unrealize', () => {
            dialogOpen = false;
            fullscreen?.close();
        }) : 0;
        this._galaxyDialog = dialog;
        dialog.connect('closed', () => {
            dialogOpen = false;
            if (rootId)
                root.disconnect(rootId);
            fullscreen?.close();
            this._galaxyDialog = null;
        });
        dialog.present(row);
        view.grab_focus();
    }

    _galaxyToolbar(content, iconName, tooltip, callback) {
        const button = new Gtk.Button({icon_name: iconName, tooltip_text: tooltip});
        button.connect('clicked', callback);
        const header = new Adw.HeaderBar({css_classes: ['osd']});
        header.pack_end(button);
        const toolbar = new Adw.ToolbarView({extend_content_to_top_edge: true,
            top_bar_style: Adw.ToolbarStyle.FLAT, content});
        toolbar.add_top_bar(header);
        return toolbar;
    }

    _galaxyShortcut(trigger, callback) {
        const controller = new Gtk.ShortcutController();
        controller.add_shortcut(new Gtk.Shortcut({
            trigger: Gtk.ShortcutTrigger.parse_string(trigger),
            action: Gtk.CallbackAction.new(() => {
                callback();
                return true;
            }),
        }));
        return controller;
    }

    _createDeveloperGroup(settings) {
        const key = DEVELOPER_MODE_KEY;
        const row = new Adw.SwitchRow({title: 'Developer mode', subtitle: 'Allow extensions that Andromeda blocks'});
        // The row can request a change, but only a successful check can write true.
        settings.bind(key, row, 'active', Gio.SettingsBindFlags.GET);
        let pending = null;
        row.connect('notify::active', () => {
            if (pending || row.active === settings.get_boolean(key))
                return;
            if (!row.active) {
                if (!settings.set_boolean(key, false))
                    row.active = settings.get_boolean(key);
                else if (settings.get_strv(ALLOWED_EXTENSIONS).length)
                    settings.set_strv(ALLOWED_EXTENSIONS, []);
                return;
            }

            const window = row.get_root();
            const request = new Gio.Cancellable();
            const closeId = window.connect('close-request', () => {
                request.cancel();
                return false;
            });
            pending = request;
            row.sensitive = false;
            const dialog = new Adw.AlertDialog({heading: 'Turn on developer mode?',
                body: 'Andromeda will stop blocking extensions that duplicate or replace its features. ' +
                    "They aren't tested with Andromeda and can make your desktop unusable. " +
                    'If that happens, turn them off in Extensions.'});
            dialog.add_response('cancel', 'Cancel');
            dialog.add_response('turn-on', 'Turn On');
            dialog.default_response = dialog.close_response = 'cancel';
            dialog.set_response_appearance('turn-on', Adw.ResponseAppearance.DESTRUCTIVE);
            dialog.connect('response', async (_dialog, response) => {
                try {
                    if (response !== 'turn-on' || request.is_cancelled())
                        return;
                    const {allowed, registered} = await checkPolkitAction(DEVELOPER_MODE_ACTION, request,
                        {allowUserInteraction: true});
                    if (request.is_cancelled())
                        return;
                    if (allowed)
                        settings.set_boolean(key, true);
                    else if (!registered)
                        window.add_toast(new Adw.Toast({title: "Needs Andromeda's system package"}));
                } catch {
                    // A failed or canceled check leaves the saved setting as it was.
                } finally {
                    window.disconnect(closeId);
                    row.active = settings.get_boolean(key);
                    pending = null;
                    row.sensitive = settings.is_writable(key);
                }
            });
            dialog.present(window);
        });
        this._aboutPublish = new PublishPreferences(this.path, settings);
        return this._group('Developer', [row]);
    }

    _createUninstallGroup(settings) {
        const rerun = new Adw.ActionRow({title: 'Run setup again',
            subtitle: 'Choose Glint, Swoop Share, Phone Link, web suggestions and the look again'});
        const rerunButton = new Gtk.Button({label: 'Run setup…', valign: Gtk.Align.CENTER});
        rerun.add_suffix(rerunButton);
        rerun.activatable_widget = rerunButton;
        rerunButton.connect('clicked', () => settings.set_boolean('setup-rerun-requested', true));
        const reset = new Adw.ActionRow({title: 'Reset all settings',
            subtitle: 'Put every option in Andromeda Settings back to its default'});
        const resetButton = new Gtk.Button({label: 'Reset…', valign: Gtk.Align.CENTER,
            css_classes: ['destructive-action']});
        reset.add_suffix(resetButton);
        reset.activatable_widget = resetButton;
        resetButton.connect('clicked', () => {
            const dialog = new Adw.AlertDialog({heading: 'Reset all settings?',
                body: 'Every option in Andromeda Settings goes back to its default, including the choices you made in setup and your Andromeda shortcuts. Your home screen, app order, Stash pins, clipboard history and desk names stay.'});
            dialog.add_response('cancel', 'Cancel');
            dialog.add_response('reset', 'Reset');
            dialog.default_response = dialog.close_response = 'cancel';
            dialog.set_response_appearance('reset', Adw.ResponseAppearance.DESTRUCTIVE);
            dialog.connect('response', (_dialog, response) => {
                if (response !== 'reset')
                    return;
                resetButton.sensitive = false;
                let title = 'Settings reset';
                try {
                    resetAndromedaSettings(settings);
                } catch {
                    title = "Couldn't reset settings";
                } finally {
                    resetButton.sensitive = true;
                    const root = resetButton.get_root();
                    if (typeof root?.add_toast === 'function')
                        root.add_toast(new Adw.Toast({title, timeout: 3}));
                }
            });
            dialog.present(resetButton.get_root());
        });
        const subtitle = 'Restore stock GNOME and remove this extension';
        const row = new Adw.ActionRow({title: 'Uninstall Andromeda', subtitle});
        const button = new Gtk.Button({label: 'Uninstall…', valign: Gtk.Align.CENTER,
            css_classes: ['destructive-action']});
        row.add_suffix(button);
        row.activatable_widget = button;
        const group = this._group('Reset and uninstall', [rerun, reset, row]);
        let chromiumLookup = null;
        button.connect('unrealize', () => chromiumLookup?.cancel());
        button.connect('clicked', async () => {
            const window = button.get_root();
            const request = chromiumLookup = new Gio.Cancellable();
            const closeId = window.connect('close-request', () => {
                request.cancel();
                return false;
            });
            button.sensitive = false;
            let chromiumInstalled = false;
            try {
                const flatpaks = await readInstalledFlatpaks();
                if (!request.is_cancelled() && flatpaks.includes(CHROMIUM_FLATPAK_ID)) {
                    await command(['flatpak', 'info', '--user', CHROMIUM_FLATPAK_ID], true, request);
                    chromiumInstalled = true;
                }
            } catch {
                // The recorded app may have been removed already.
            } finally {
                window.disconnect(closeId);
                chromiumLookup = null;
            }
            if (request.is_cancelled() || window !== button.get_root())
                return;
            button.sensitive = true;
            const restore = bootAnimationStatus().available
                ? 'This restores stock GNOME, including the login screen and boot animation, and removes this extension.'
                : 'This restores the stock GNOME login screen and removes this extension.';
            const dialog = new Adw.AlertDialog({heading: 'Uninstall Andromeda?',
                body: `${restore} It also deletes your clipboard history, Stash pins, Glint sign-ins and downloaded models, and desk names. The files you pinned are not touched. This can't be undone.`});
            let removeChromium;
            if (chromiumInstalled) {
                const profile = `${GLib.get_home_dir()}/.var/app/${CHROMIUM_FLATPAK_ID}/config/chromium/Default`;
                removeChromium = new Gtk.CheckButton({label: 'Also remove Chromium, which setup installed for Glint',
                    active: !GLib.file_test(profile, GLib.FileTest.EXISTS)});
                dialog.set_extra_child(removeChromium);
            }
            dialog.add_response('cancel', 'Cancel');
            dialog.add_response('uninstall', 'Uninstall');
            dialog.default_response = dialog.close_response = 'cancel';
            dialog.set_response_appearance('uninstall', Adw.ResponseAppearance.DESTRUCTIVE);
            dialog.connect('response', async (_dialog, response) => {
                if (response !== 'uninstall')
                    return;
                // Updates share the About page: a running check or install could rewrite files Uninstall removes.
                const updates = this._aboutUpdates;
                if (updates && (updates.pending || updates.checking)) {
                    const wait = new Adw.AlertDialog({heading: 'Wait for the update to finish',
                        body: 'Uninstall can start once Andromeda has finished checking for or installing an update.'});
                    wait.add_response('close', 'Close');
                    wait.default_response = wait.close_response = 'close';
                    wait.present(window);
                    return;
                }
                row.subtitle = 'Uninstalling, this can take a minute…';
                group.sensitive = false;
                updates?.suspend();
                this._uninstalling = true;
                // Keep the preferences process alive until its cleanup has finished.
                const closeId = window.connect('close-request', () => true);
                const {dialog: progress, setProgress} = createUninstallProgress();
                let windowAlive = true;
                let doneTimeout = 0;
                let finishWait;
                const unrealizeId = window.connect('unrealize', () => {
                    windowAlive = false;
                    if (doneTimeout) {
                        GLib.Source.remove(doneTimeout);
                        doneTimeout = 0;
                        finishWait();
                    }
                });
                progress.present(window);
                const chooseAccounts = names => new Promise(resolve => {
                    if (!windowAlive) {
                        resolve('cancel');
                        return;
                    }
                    const accounts = new Adw.AlertDialog({heading: 'Other accounts use Andromeda',
                        body: `${names.join(', ')} still use Andromeda on this computer. You can keep it installed for them, or remove it for everyone.`});
                    accounts.add_response('cancel', 'Cancel');
                    accounts.add_response('account', 'Keep for Them');
                    accounts.add_response('machine', 'Remove for Everyone');
                    accounts.default_response = 'account';
                    accounts.close_response = 'cancel';
                    accounts.set_response_appearance('machine', Adw.ResponseAppearance.DESTRUCTIVE);
                    accounts.connect('response', (_dialog, answer) => resolve(answer));
                    accounts.present(window);
                });
                let result;
                try {
                    result = await uninstall({
                        settings, path: this.path, chooseAccounts, removeChromium: removeChromium?.active === true,
                        onProgress: (fraction, label) => {
                            if (windowAlive)
                                setProgress(fraction, label);
                        },
                    }).catch(error => ({failures: [error.message]}));
                    if (windowAlive && !result.canceled && !result.failures.length) {
                        setProgress(1, 'Done');
                        await new Promise(resolve => {
                            finishWait = resolve;
                            doneTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 600, () => {
                                doneTimeout = 0;
                                resolve();
                                return GLib.SOURCE_REMOVE;
                            });
                        });
                    }
                } finally {
                    window.disconnect(unrealizeId);
                    window.disconnect(closeId);
                    if (windowAlive)
                        progress.force_close();
                }
                if (!windowAlive)
                    return;
                if (result.canceled || result.failures.length || result.eraseError) {
                    this._uninstalling = false;
                    row.subtitle = subtitle;
                    group.sensitive = true;
                    updates?.resume();
                    if (result.canceled)
                        return;
                }
                if (result.failures.length) {
                    const failed = new Adw.AlertDialog({heading: 'Uninstall could not finish',
                        body: `These steps failed:\n${result.failures.join('\n')}\n\nYou can run Uninstall again.${restoredExtensionsNote(result.restoredExtensions)}`});
                    failed.add_response('close', 'Close');
                    failed.default_response = failed.close_response = 'close';
                    failed.present(window);
                    return;
                }
                const body = uninstallFinishBody(result);
                const heading = result.eraseError ? 'Uninstall could not finish'
                    : result.removeCommand === 'rpm-ostree' ? 'Finish uninstalling Andromeda' : 'Andromeda is uninstalled';
                const done = new Adw.AlertDialog({heading,
                    body: result.restart ? `${body}\n\nSave your work in open apps first.` : body});
                if (result.packages.length) {
                    const copy = new Gtk.Button({label: 'Copy package removal command', halign: Gtk.Align.CENTER});
                    copy.connect('clicked', () => {
                        copy.get_clipboard().set(packageRemovalCommand(result.packages));
                        copy.label = 'Command copied';
                    });
                    done.set_extra_child(copy);
                }
                done.add_response('later', 'Later');
                if (result.restart) {
                    done.add_response('restart', 'Restart');
                    done.set_response_appearance('restart', Adw.ResponseAppearance.SUGGESTED);
                } else if (result.removeCommand !== 'rpm-ostree') {
                    done.add_response('logout', 'Log Out');
                }
                done.default_response = done.close_response = 'later';
                done.connect('response', async (_done, answer) => {
                    if (answer === 'restart') {
                        if (await requestRestart() === false)
                            console.error('Unable to restart');
                        window.close();
                    } else if (answer === 'logout') {
                        Gio.DBus.session.call('org.gnome.SessionManager', '/org/gnome/SessionManager',
                            'org.gnome.SessionManager', 'Logout', new GLib.Variant('(u)', [0]), null,
                            Gio.DBusCallFlags.NONE, -1, null, (bus, reply) => {
                                try {
                                    bus.call_finish(reply);
                                } catch (error) {
                                    console.error(`Unable to log out: ${error.message}`);
                                } finally {
                                    window.close();
                                }
                            });
                    } else if (!result.eraseError) {
                        window.close();
                    }
                });
                done.present(window);
            });
            dialog.present(window);
        });
        return group;
    }

    _createDarkThemeGroup(settings) {
        const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        const shell = new Gio.Settings({schema_id: 'org.gnome.shell'});
        const background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
        const dark = new Adw.SwitchRow({title: 'Dark theme'});
        const schedule = this._choice(settings, 'dark-theme-schedule', 'Schedule', '',
            [['none', 'None'], ['sunset', 'Sunset to sunrise'], ['custom', 'Custom time']]);
        const start = new Adw.ComboRow({title: 'Start time'});
        const end = new Adw.ComboRow({title: 'End time'});
        const times = [[start, 'dark-theme-custom-start'], [end, 'dark-theme-custom-end']];
        const group = this._group('Dark theme', [dark, schedule, start, end]);
        const connections = [];
        let powerSaver = null;
        let wallpaper = null;
        let wallpaperLoad = null;
        let syncing = false;
        const sync = () => {
            syncing = true;
            const kind = settings.get_string('dark-theme-schedule');
            const format = desktop.get_string('clock-format') === '12h' ? '%-I:%M %p' : '%H:%M';
            const passive = shell.get_strv('enabled-extensions').includes('nightthemeswitcher@romainvigier.fr');
            const managed = 'Night Theme Switcher is managing dark theme';
            const followsWallpaper = wallpaper && kind !== 'none' && !passive;
            dark.active = desktop.get_string('color-scheme') === 'prefer-dark';
            // Shell follows the slideshow GNOME loaded at sign-in, which this process
            // can't see. Show the switch time Shell published; the file's own
            // schedule only stands in until there is one.
            const now = GLib.get_real_time() / 1000;
            const change = settings.get_int64('dark-theme-wallpaper-change');
            dark.subtitle = powerSaver?.active ? 'On while Power Saver is on'
                : followsWallpaper ? (change * 1000 > now ? changeSubtitle(change, dark.active, format, true)
                    : wallpaperSubtitle(wallpaper, now, dark.active, format, true)) ?? ''
                : scheduleSubtitle(kind, dark.active, settings.get_int('dark-theme-custom-start'),
                settings.get_int('dark-theme-custom-end'), format, true) ?? '';
            schedule.sensitive = !passive;
            schedule.subtitle = passive ? managed : followsWallpaper ? 'Following your time-of-day wallpaper'
                : kind === 'sunset' ? 'Uses your location in Weather, or your time zone' : '';
            for (const [row, key] of times) {
                row.visible = kind === 'custom';
                row.sensitive = !passive;
                row.subtitle = passive ? managed : '';
                row.model = Gtk.StringList.new(Array.from({length: 96}, (_, i) => formatMinute(i * 15, format)));
                row.selected = Math.floor(settings.get_int(key) / 15);
            }
            syncing = false;
        };
        const loadWallpaper = () => {
            wallpaperLoad?.cancel();
            const file = wallpaperScheduleFile(background);
            if (!file) {
                wallpaperLoad = wallpaper = null;
                sync();
                return;
            }
            const cancellable = wallpaperLoad = new Gio.Cancellable();
            loadWallpaperSchedule(file, cancellable).then(show => {
                if (cancellable.is_cancelled()) return;
                wallpaperLoad = null;
                wallpaper = show;
                sync();
            });
        };
        for (const [object, keys] of [[settings, ['dark-theme-schedule', 'dark-theme-custom-start', 'dark-theme-custom-end',
            'dark-theme-wallpaper-change']],
            [desktop, ['color-scheme', 'clock-format']], [shell, ['enabled-extensions']]]) {
            for (const key of keys) connections.push([object, object.connect(`changed::${key}`, sync)]);
        }
        for (const key of ['picture-uri', 'picture-uri-dark'])
            connections.push([background, background.connect(`changed::${key}`, loadWallpaper)]);
        dark.connect('notify::active', () => {
            if (!syncing && !this._uninstalling)
                desktop.set_string('color-scheme', dark.active ? 'prefer-dark' : 'default');
        });
        for (const [row, key] of times) {
            row.connect('notify::selected', () => {
                if (!syncing && !this._uninstalling && row.selected < 96)
                    settings.set_int(key, row.selected * 15);
            });
        }
        const cleanup = this._darkThemeCleanup = () => {
            if (this._darkThemeCleanup !== cleanup) return;
            this._darkThemeCleanup = null;
            wallpaperLoad?.cancel();
            powerSaver.destroy();
            for (const [object, id] of connections) object.disconnect(id);
        };
        group.connect('destroy', cleanup);
        // Preferences runs outside Shell, so it needs its own profile observer.
        powerSaver = new PowerSaverWatch(sync);
        sync();
        loadWallpaper();
        return group;
    }

    _createColorGroup(settings) {
        ensureHueScaleStyle();
        const styles = [['standard', 'Standard'], ['vivid', 'Vivid'], ['neutral', 'Neutral']];
        const toggle = new Gtk.Switch({valign: Gtk.Align.CENTER});
        settings.bind('dynamic-color-enabled', toggle, 'active', Gio.SettingsBindFlags.DEFAULT);
        const group = new Adw.PreferencesGroup({
            title: 'Theme colors',
            description: 'Theme the shell and apps with colors from the wallpaper or a color you choose',
            header_suffix: toggle,
        });
        const source = this._choice(settings, 'dynamic-color-source', 'Colors from', '',
            [['wallpaper', 'Wallpaper'], ['custom', 'Custom color']]);
        const color = new Adw.ActionRow({title: 'Select a color', name: 'custom-color'});
        const swatch = new Gtk.DrawingArea({content_width: 24, content_height: 24, valign: Gtk.Align.CENTER});
        const scale = new Gtk.Scale({
            orientation: Gtk.Orientation.HORIZONTAL,
            adjustment: new Gtk.Adjustment({lower: 0, upper: 359, step_increment: 1, page_increment: 10}),
            digits: 0, round_digits: 0, draw_value: false, width_request: 240, valign: Gtk.Align.CENTER,
        });
        scale.set_flippable(false);
        scale.add_css_class('andromeda-hue-scale');
        scale.update_property([Gtk.AccessibleProperty.LABEL], [color.title]);
        const hue = () => Math.round(scale.get_value());
        swatch.set_draw_func((_area, cr, width, height) => {
            // Same HCT seed as the Shell generator, for an immediate preview while dragging.
            const argb = Hct.from(hue(), 48, 50).toInt();
            cr.setSourceRGB(((argb >> 16) & 0xff) / 255, ((argb >> 8) & 0xff) / 255, (argb & 0xff) / 255);
            cr.arc(width / 2, height / 2, Math.min(width, height) / 2, 0, 2 * Math.PI);
            cr.fill();
        });
        color.add_suffix(swatch);
        color.add_suffix(scale);
        color.activatable_widget = scale;

        const hueKey = 'dynamic-color-custom-hue';
        let hueTimeout = 0;
        let syncingHue = false;
        const cancelHue = () => {
            if (hueTimeout)
                GLib.source_remove(hueTimeout);
            hueTimeout = 0;
        };
        const writeHue = () => {
            const value = hue();
            if (!this._uninstalling && value !== settings.get_int(hueKey))
                settings.set_int(hueKey, value);
        };
        const flushHue = () => {
            if (hueTimeout) {
                cancelHue();
                writeHue();
            }
        };
        const syncHue = () => {
            cancelHue();
            syncingHue = true;
            scale.set_value(settings.get_int(hueKey));
            syncingHue = false;
        };
        const syncSource = () => color.visible = settings.get_string('dynamic-color-source') === 'custom';
        syncSource();
        syncHue();
        scale.connect('value-changed', () => {
            swatch.queue_draw();
            if (syncingHue || this._uninstalling)
                return;
            cancelHue();
            hueTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
                hueTimeout = 0;
                writeHue();
                return GLib.SOURCE_REMOVE;
            });
        });
        const hueId = settings.connect(`changed::${hueKey}`, syncHue);
        const sourceId = settings.connect('changed::dynamic-color-source', syncSource);
        color.connect('unrealize', flushHue);
        color.connect('destroy', () => {
            settings.disconnect(hueId);
            settings.disconnect(sourceId);
            flushHue();
        });

        const style = this._choice(settings, 'dynamic-color-style', 'Style', '',
            [...styles, ['custom', 'Custom']]);
        const shell = this._choice(settings, 'dynamic-color-shell-style', 'Shell', '', styles);
        const apps = this._choice(settings, 'dynamic-color-apps-style', 'Apps', '', styles);
        const syncCustom = () => {
            const custom = settings.get_string('dynamic-color-style') === 'custom';
            shell.visible = custom;
            apps.visible = custom;
        };
        syncCustom();
        const id = settings.connect('changed::dynamic-color-style', syncCustom);
        group.connect('destroy', () => settings.disconnect(id));
        const boldText = this._switch(settings, 'bold-text-enabled', 'Bold text');
        const rows = [
            source,
            color,
            style,
            shell,
            apps,
            this._choice(settings, 'dynamic-color-contrast', 'Contrast', '', [
                ['standard', 'Standard'],
                ['medium', 'Medium'],
                ['high', 'High'],
            ]),
            boldText,
            this._switch(settings, 'dynamic-color-apps', 'Color apps', 'Reopen apps to see changes'),
        ];
        for (const row of rows) {
            if (row !== boldText)
                settings.bind('dynamic-color-enabled', row, 'sensitive', Gio.SettingsBindFlags.GET);
            group.add(row);
        }
        return group;
    }

    _createBrowserDownloadsRow() {
        const description = 'Shows downloads from Brave, Chrome and Firefox while they are in progress';
        const row = new Adw.ActionRow({title: 'Browser downloads', subtitle: description, use_markup: false});
        let cancellable;
        let refreshId = 0;
        const refresh = () => {
            const check = new Gio.Cancellable();
            cancellable = check;
            const onRestartUntil = until => {
                if (!check.is_cancelled()) {
                    refreshId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(1, until - Date.now()), () => {
                        refreshId = 0;
                        refresh();
                        return GLib.SOURCE_REMOVE;
                    });
                }
            };
            void browserHostStatus(this.path, check, {onRestartUntil}).then(status => {
                if (!check.is_cancelled())
                    row.subtitle = `${description}\n${status}`;
            }).catch(error => {
                if (!check.is_cancelled()) {
                    row.subtitle = `${description}\nBrowser setup status unavailable`;
                    console.warn(`Reading Stash browser status: ${error.message}`);
                }
            });
        };
        row.connect('map', refresh);
        row.connect('unmap', () => {
            cancellable?.cancel();
            if (refreshId)
                GLib.source_remove(refreshId);
            refreshId = 0;
        });
        return row;
    }

    _createStashFilesRow() {
        const row = new Adw.SwitchRow({
            title: 'Pin and unpin from Files',
            subtitle: 'Adds Pin to Stash and Unpin from Stash to the Files context menu',
        });
        try {
            row.active = stashInstalled();
        } catch {
            row.sensitive = false;
            console.error('Unable to read Stash integration for Files');
            return row;
        }
        let updating = false;
        row.connect('notify::active', () => {
            if (updating)
                return;
            updating = true;
            const enabled = row.active;
            try {
                if (enabled) {
                    if (!installStash(this.path))
                        console.warn('Unable to install Stash in Files: a file with the same name already exists');
                } else {
                    uninstallStash();
                }
            } catch {
                console.error('Unable to update Stash in Files');
            }
            try {
                row.active = stashInstalled();
            } catch {
                row.active = !enabled;
            }
            updating = false;
        });
        return row;
    }

    _createStartupGroup() {
        const subtitle = 'A progress bar and fade to black while the computer starts';
        const row = new Adw.SwitchRow({title: 'Boot animation', subtitle, sensitive: false});
        const group = this._group('Startup', [row]);
        if (!this._checks.bootAvailable) {
            row.subtitle = this._checks.bootReason;
            return group;
        }
        group.visible = false;
        let alive = true;
        let busy = true;
        let active = false;
        row.connect('destroy', () => alive = false);

        const reflect = async (message = '') => {
            let state;
            let damaged = false;
            try {
                const argv = adminArgv(this.path, 'status', '--json').slice(1);
                state = JSON.parse(await command(argv, true)).plymouth;
                if (typeof state?.available !== 'boolean' || typeof state?.active !== 'boolean')
                    throw new Error('The helper does not report boot animation status');
            } catch (error) {
                message ||= error.message;
                state = null;
                damaged = error instanceof AdminHelperError;
            }
            if (!alive)
                return;
            if (state) {
                group.visible = state.available === true;
                active = state.active === true;
            } else if (damaged) {
                group.visible = true;
            }
            // Keep notify::active quiet when reflecting a canceled or failed action.
            row.active = active;
            row.subtitle = message || subtitle;
            row.sensitive = true;
            busy = false;
        };
        row.connect('notify::active', async () => {
            if (!alive || busy || row.active === active)
                return;
            busy = true;
            row.sensitive = false;
            row.subtitle = 'Applying, this takes about a minute…';
            let message = '';
            try {
                await command(adminArgv(this.path, row.active ? 'plymouth-enable' : 'plymouth-disable'));
            } catch (error) {
                message = error.message;
            }
            if (alive)
                await reflect(message);
        });
        reflect();
        return group;
    }

    // The login screen runs GNOME Shell as the gdm user, which can't read these settings,
    // so these switches install a system-wide copy and write its settings into the gdm
    // dconf database through the administrator helper.
    _createGdmGroup() {
        const group = new Adw.PreferencesGroup({
            title: 'Login screen',
            description: this._checks.loginAvailable
                ? 'Changes ask for an administrator password and show up the next time the login screen starts'
                : '',
        });
        const helperWarning = new Adw.ActionRow({visible: false});
        let alive = true;
        let updateCheck = null;
        let helperCheck = null;
        const cleanup = () => {
            alive = false;
            helperCheck?.cancel();
            updateCheck?.cancel();
            updateCheck = null;
        };
        const showHelperError = error => {
            if (alive) {
                helperCheck.cancel();
                helperWarning.title = error.message;
                helperWarning.visible = true;
            }
        };
        const checkHelper = () => {
            const check = new Gio.Cancellable();
            helperCheck = check;
            adminHelperUpdateNotice(this.path, check).then(notice => {
                if (alive && !check.is_cancelled()) {
                    helperWarning.title = notice ?? '';
                    helperWarning.visible = notice !== null;
                }
            }, error => {
                if (!check.is_cancelled())
                    showHelperError(error);
            });
        };
        this._gdmCleanup = cleanup;
        group.connect('destroy', cleanup);
        checkHelper();
        if (!this._checks.loginAvailable) {
            for (const title of ['Show on login screen', 'Hide volume icon'])
                group.add(new Adw.SwitchRow({title, subtitle: this._checks.loginReason,
                    active: false, sensitive: false}));
            group.add(helperWarning);
            return group;
        }
        const keyFile = '/etc/dconf/db/gdm.d/90-andromeda';
        const section = 'org/gnome/shell/extensions/andromeda';
        const installedMetadata = Gio.File.new_for_path(
            `/usr/share/gnome-shell/extensions/${this.uuid}/metadata.json`);
        const assets = installedGreeterDirectory(this._checks.layered);
        const hasLoginFiles = () => GLib.file_test(keyFile, GLib.FileTest.IS_REGULAR) &&
            GLib.file_test(assets, GLib.FileTest.IS_DIR);
        const helperOwned = () => GLib.file_test(
            `/usr/share/gnome-shell/extensions/${this.uuid}/.andromeda-admin-copy`, GLib.FileTest.IS_REGULAR);
        // gdm-install.sh copies files with the current time, so any source file modified
        // after the copy's metadata.json means the login screen runs older code.
        const excluded = new Set(['docs', 'tools', 'helper', 'packaging', '__pycache__', 'gdm-helper-path']);
        const newest = async (directory, cancellable, relative = '') => {
            let time = 0;
            const children = await io(directory, 'enumerate_children_async', 'enumerate_children_finish',
                'standard::name,standard::type,time::modified', Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT, cancellable);
            try {
                while (true) {
                    const infos = await io(children, 'next_files_async', 'next_files_finish',
                        64, GLib.PRIORITY_DEFAULT, cancellable);
                    if (!infos.length)
                        break;
                    for (const info of infos) {
                        const name = info.get_name();
                        const path = relative ? `${relative}/${name}` : name;
                        // Match the installer's development-file exclusions (helper/treehash.py).
                        if (name.startsWith('.') || excluded.has(name) || name.endsWith('.zip') ||
                            path === 'schemas/gschemas.compiled')
                            continue;
                        time = Math.max(time, info.get_file_type() === Gio.FileType.DIRECTORY
                            ? await newest(directory.get_child(name), cancellable, path)
                            : info.get_modification_date_time().to_unix());
                    }
                }
            } finally {
                await io(children, 'close_async', 'close_finish', GLib.PRIORITY_DEFAULT, null);
            }
            return time;
        };
        const outdated = async cancellable => {
            try {
                if (!helperOwned())
                    return false;
                const info = await io(installedMetadata, 'query_info_async', 'query_info_finish',
                    'time::modified', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable);
                return await newest(Gio.File.new_for_path(this.path), cancellable) >
                    info.get_modification_date_time().to_unix();
            } catch {
                return false;
            }
        };
        // What the login screen currently uses; unset keys keep the schema default (on).
        const current = key => {
            try {
                const file = new GLib.KeyFile();
                file.load_from_file(keyFile, GLib.KeyFileFlags.NONE);
                return file.get_value(section, key) !== 'false';
            } catch {
                return true;
            }
        };

        const install = new Adw.SwitchRow({
            title: 'Show on login screen',
            subtitle: 'Configures the GDM login screen',
        });
        const update = new Gtk.Button({label: 'Update', valign: Gtk.Align.CENTER});
        const remove = new Gtk.Button({label: 'Remove', valign: Gtk.Align.CENTER});
        install.add_suffix(update);
        install.add_suffix(remove);
        const hideVolume = new Adw.SwitchRow({
            title: 'Hide volume icon',
            subtitle: 'On the login screen',
        });
        let busy = false;
        let configured = false;
        const reflect = async () => {
            if (!alive)
                return;
            busy = true;
            group.sensitive = false;
            update.visible = false;
            remove.visible = false;
            updateCheck?.cancel();
            const check = new Gio.Cancellable();
            updateCheck = check;
            let status = null;
            try {
                status = await setupAdminStatus(this.path, check);
            } catch (error) {
                if (!check.is_cancelled() && error instanceof AdminHelperError)
                    showHelperError(error);
            }
            if (!alive || updateCheck !== check)
                return;
            configured = status?.gdmConfigured === true;
            // Older helpers reported only whether the login screen was configured.
            const blocked = !configured && status !== null && (status.gdmFilesInstalled ?? hasLoginFiles());
            install.active = configured;
            install.subtitle = blocked
                ? 'The GDM profile cannot load the Andromeda login settings'
                : 'Configures the GDM login screen';
            remove.visible = blocked;
            hideVolume.active = current('status-icons-hide-volume');
            hideVolume.sensitive = configured;
            busy = false;
            group.sensitive = true;
            const needsUpdate = configured && await outdated(check);
            if (!alive || updateCheck !== check)
                return;
            updateCheck = null;
            update.visible = needsUpdate;
            if (needsUpdate)
                install.subtitle = 'The login screen copy is older than this version';
        };
        const run = async action => {
            if (busy)
                return;
            busy = true;
            group.sensitive = false;
            updateCheck?.cancel();
            updateCheck = null;
            try {
                await command(adminArgv(this.path, action, `hide-volume=${hideVolume.active}`));
                if (alive && helperCheck.is_cancelled())
                    checkHelper();
            } catch (error) {
                if (error instanceof AdminHelperError) {
                    showHelperError(error);
                } else {
                    console.error(`andromeda gdm-install: ${error.message}`);
                }
            } finally {
                reflect();
            }
        };

        reflect();
        update.connect('clicked', () => run('configure'));
        remove.connect('clicked', () => run('remove'));
        install.connect('notify::active', () => {
            if (install.active !== configured)
                run(install.active ? 'install' : 'remove');
        });
        hideVolume.connect('notify::active', () => {
            if (hideVolume.active !== current('status-icons-hide-volume'))
                run('configure');
        });
        group.add(install);
        group.add(hideVolume);
        group.add(helperWarning);
        return group;
    }
}

function command(argv, captureOutput = false, cancellable = null) {
    return new Promise((resolve, reject) => {
        let proc;
        try {
            proc = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDERR_PIPE |
                (captureOutput ? Gio.SubprocessFlags.STDOUT_PIPE : Gio.SubprocessFlags.NONE));
        } catch (error) {
            reject(error);
            return;
        }
        proc.communicate_utf8_async(null, cancellable, (_source, result) => {
            try {
                const [, stdout, stderr] = proc.communicate_utf8_finish(result);
                if (!proc.get_successful()) {
                    const error = new Error(stderr?.trim() || 'The command failed');
                    if (proc.get_if_exited())
                        error.exitStatus = proc.get_exit_status();
                    throw error;
                }
                resolve(stdout);
            } catch (error) {
                reject(error);
            }
        });
    });
}

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';

import {isUserSession, normalizeSessionMode} from './lib/sessionMode.js';
import {hardRequirementsMet, parsePretend, runChecks} from './lib/compatibility.js';
import {AnimationScale} from './lib/animationScale.js';
import {StockSessionFixes} from './lib/stockSessionFixes.js';
import {UiGroupStop} from './lib/uiGroupStop.js';
import {shouldDisableCursorShake} from './lib/cursorShake.js';
import {enableReducedMotionHold, disableReducedMotionHold, holdReducedMotion, releaseReducedMotion} from './lib/reducedMotionHold.js';
import {repairMotionJournal} from './lib/motionJournal.js';
import {releaseGreeterSoundTheme, soundThemeWrapper} from './lib/soundThemeWrapper.js';
import {moveRetiredWallpapers} from './lib/retiredWallpapers.js';

async function loadRuntime() {
    const modules = await Promise.all([
        import('./lib/greeterCover.js'),
        import('./lib/greeterTheme.js'),
        import('./lib/assistants.js'),
        import('./lib/desksSettings.js'),
        import('./lib/batteryModel.js'),
        import('./lib/buildLabel.js'),
        import('./lib/wallpaperBlur.js'),
        import('./lib/wallpaper.js'),
        import('./lib/stockSlideshow.js'),
        import('./lib/powerSaver.js'),
        import('./lib/lowBatterySaver.js'),
        import('./lib/systemBattery.js'),
        import('./lib/sessionExit.js'),
        import('./lib/desktopStartup.js'),
        import('./lib/startupChrome.js'),
        import('./lib/windowMenuAnchor.js'),
        import('./lib/unifiedMenus.js'),
        import('./lib/sessionCleanup.js'),
        import('./lib/toteScripts.js'),
        import('./lib/retiredGoogleDrive.js'),
        import('./lib/retiredMira.js'),
        import('./lib/hiddenWindows.js'),
        import('./lib/appColorIcons.js'),
        import('./lib/appColors.js'),
        import('./lib/shellIconTheme.js'),
        import('./lib/panelEdges.js'),
        import('./lib/topBarTooltips.js'),
    ]);
    return Object.assign({}, ...modules);
}

const MIGRATION_KEYS = ['magic-pointer-setup-done', 'desks-saved-count', 'desks-saved-dynamic',
    'tote-last-seen', 'drawer-web-suggestions-asked', 'charging-sound-theme-original', 'bold-text-original'];

function existingInstall(settings) {
    return settings.get_user_value('setup-stage') === null &&
        MIGRATION_KEYS.some(key => settings.get_user_value(key) !== null);
}

function pendingSetupChoices(saved) {
    try {
        const choices = JSON.parse(saved);
        return ['hidden', 'everyone'].includes(choices?.quickShareVisibilityPending) ? choices : null;
    } catch {
        return null;
    }
}

function checks(sessionMode = Main.sessionMode.currentMode) {
    return runChecks({shellVersion: Config.PACKAGE_VERSION, sessionMode,
        pretend: parsePretend(GLib.getenv('ANDROMEDA_PRETEND') ?? '')});
}

// User startup needs DesktopStartup's patches in enable()'s synchronous stack.
// GDM imports this graph only after its cover has reached the screen.
let runtime = null;
let greeterCoverModule = null;
let runtimeError = null;
let notifiedThisRun = false;
let retiredCleanupStarted = false;
let startupCompatibility = null;
try {
    const mode = Main.sessionMode.currentMode;
    startupCompatibility = {mode, result: checks(mode)};
    if (hardRequirementsMet(startupCompatibility.result)) {
        if (mode === 'gdm') {
            greeterCoverModule = await import('./lib/greeterCover.js');
        } else {
            const directory = Gio.File.new_for_uri(import.meta.url).get_parent();
            const source = Gio.SettingsSchemaSource.new_from_directory(directory.get_child('schemas').get_path(),
                Gio.SettingsSchemaSource.get_default(), false);
            const settings = new Gio.Settings({settings_schema: source.lookup('org.gnome.shell.extensions.andromeda', true)});
            if (settings.get_string('setup-stage') === 'finished' || existingInstall(settings))
                runtime = await loadRuntime();
        }
    }
} catch (error) {
    logError(error);
    runtimeError = error;
}

const FEATURES = [
    ['extension-guard', ['extensionGuard.js', 'ExtensionGuardFeature'], ['user', 'unlock-dialog']],
    ['gc-pacing', ['gcPacing.js', 'GcPacingFeature'], ['user', 'unlock-dialog', 'gdm']],
    ['panel-menu-reveal', ['panelMenuReveal.js', 'PanelMenuRevealFeature'], ['user', 'unlock-dialog', 'gdm']],
    ['wifi-dialog', ['wifiDialog.js', 'WifiDialogFeature'], ['user']],
    // Power and sign-out confirmations also open on the lock and login screens.
    ['end-session-dialog', ['endSessionDialog.js', 'EndSessionDialogFeature'], ['user', 'unlock-dialog', 'gdm']],
    ['clipboard', ['clipboard.js', 'ClipboardFeature'], ['user']],
    ['system-tray', ['systemTray.js', 'SystemTrayFeature'], ['user']],
    ['panel-overflow', ['panelOverflow.js', 'PanelOverflowFeature'], ['user']],
    ['quick-insert', ['quickInsert.js', 'QuickInsertFeature'], ['user']],
    ['rambler', ['rambler.js', 'RamblerFeature'], ['user']],
    ['magic-pointer', ['magicPointer.js', 'MagicPointerFeature'], ['user']],
    ['cursor-shake', ['cursorShake.js', 'CursorShakeFeature'], ['user', 'unlock-dialog']],
    ['hot-corners', ['hotCorners.js', 'HotCornersFeature'], ['user']],
    ['tote', ['tote.js', 'ToteFeature'], ['user']],
    ['agents', ['agents.js', 'AgentsFeature'], ['user', 'unlock-dialog']],
    ['agent-control', ['agentControl.js', 'AgentControlFeature'], ['user', 'unlock-dialog']],
    ['battery', ['battery.js', 'BatteryFeature'], ['user', 'unlock-dialog', 'gdm']],
    // Shell's fixed-file sounds follow event-sounds, without a switch.
    ['sound-theme', ['soundTheme.js', 'SoundThemeFeature'], ['user', 'unlock-dialog']],
    ['status-icons', ['statusIcons.js', 'StatusIconsFeature'], ['user', 'unlock-dialog', 'gdm']],
    ['keyboard-menu', ['keyboardMenu.js', 'KeyboardMenuFeature'], ['user', 'unlock-dialog', 'gdm']],
    ['accessibility-menu', ['accessibilityMenu.js', 'AccessibilityMenuFeature'], ['user', 'unlock-dialog']],
    ['notification-retention', ['notificationRetention.js', 'NotificationRetentionFeature'], ['user', 'unlock-dialog']],
    ['notifications', ['notifications.js', 'NotificationsFeature'], ['user']],
    ['banner-edge', ['bannerEdge.js', 'BannerEdgeFeature'], ['unlock-dialog', 'gdm']],
    ['notification-copy-code', ['copyCode.js', 'CopyCodeFeature'], ['user']],
    ['drive-health-notifications', ['driveHealth.js', 'DriveHealthFeature'], ['user']],
    ['battery-care', ['batteryCare.js', 'BatteryCareFeature'], ['user', 'unlock-dialog']],
    ['peripheral-battery', ['peripheralBattery.js', 'PeripheralBatteryFeature'], ['user', 'unlock-dialog']],
    ['firmware-updates', ['firmwareUpdates.js', 'FirmwareUpdatesFeature'], ['user', 'unlock-dialog']],
    ['low-space-action', ['lowSpaceAction.js', 'LowSpaceActionFeature'], ['user']],
    ['eject-help', ['ejectHelp.js', 'EjectHelpFeature'], ['user']],
    ['alert-sounds', ['alertSounds.js', 'AlertSoundsFeature'], ['user', 'unlock-dialog']],
    ['ready-notifications-block', ['readyNotificationsBlock.js', 'ReadyNotificationsBlockFeature'], ['user', 'unlock-dialog']],
    ['focus', ['focus.js', 'FocusFeature'], ['user', 'unlock-dialog']],
    ['dark-theme', ['darkTheme.js', 'DarkThemeFeature'], ['user', 'unlock-dialog']],
    ['keep-display-on', ['keepDisplayOn.js', 'KeepDisplayOnFeature'], ['user', 'unlock-dialog']],
    ['ddc-brightness', ['ddcBrightness.js', 'DdcBrightnessFeature'], ['user']],
    ['quick-share', ['quickShare.js', 'QuickShareFeature'], ['user']],
    ['updater', ['updater.js', 'UpdaterFeature'], ['user']],
    ['os-updates', ['osUpdates.js', 'OsUpdatesFeature'], ['user']],
    ['update-notice', ['updateNotice.js', 'UpdateNoticeFeature'], ['user', 'unlock-dialog']],
    ['phone', ['phone.js', 'PhoneFeature'], ['user', 'unlock-dialog']],
    ['calendar', ['calendar.js', 'CalendarFeature'], ['user']],
    ['desktop-menu', ['desktopMenu.js', 'DesktopMenuFeature'], ['user']],
    ['desktop', ['desktop.js', 'DesktopFeature'], ['user', 'unlock-dialog']],
    ['fullscreen-front', ['fullscreenFront.js', 'FullscreenFrontFeature'], ['user']],
    // Keep the shelf's struts allocated across lock/unlock.
    ['taskbar', ['taskbar.js', 'TaskbarFeature'], ['user', 'unlock-dialog']],
    ['fullscreen-bar-slide', ['fullscreenBars.js', 'FullscreenBarsFeature'], ['user']],
    ['quick-switch', ['quickSwitch.js', 'QuickSwitchFeature'], ['user']],
    ['stock-app-grid', ['stockAppGrid.js', 'StockAppGridFeature'], ['user', 'unlock-dialog']],
    ['app-drawer', ['appDrawer.js', 'AppDrawerFeature'], ['user']],
    ['settings-app', ['settingsApp.js', 'SettingsAppFeature'], ['user']],
    ['app-uninstall', ['appUninstall.js', 'AppUninstallFeature'], ['user']],
    ['redundant-apps', ['redundantApps.js', 'RedundantAppsFeature'], ['user']],
    ['window-tiling', ['windowTiling.js', 'WindowTilingFeature'], ['user']],
    ['window-corners', ['windowCorners.js', 'WindowCornersFeature'], ['user']],
    ['picture-in-picture', ['pictureInPicture.js', 'PictureInPictureFeature'], ['user', 'unlock-dialog']],
    ['window-menu', ['windowMenu.js', 'WindowMenuFeature'], ['user']],
    ['desks', ['desks.js', 'DesksFeature'], ['user']],
    ['desk-switcher', ['deskSwitcher.js', 'DeskSwitcherFeature'], ['user']],
    ['session-restore', ['sessionRestore.js', 'SessionRestoreFeature'], ['user', 'unlock-dialog']],
    ['osd', ['osd.js', 'OsdFeature'], ['user', 'unlock-dialog', 'gdm']],
    ['frosted-glass', ['frostedGlass.js', 'FrostedGlassFeature'], ['user', 'unlock-dialog']],
    ['osd-top-right', ['osdPosition.js', 'OsdPositionFeature'], ['user']],
    ['screen-keyboard', ['screenKeyboard.js', 'ScreenKeyboardFeature'], ['user', 'unlock-dialog', 'gdm']],
    ['screen-capture', ['screenCapture.js', 'ScreenCaptureFeature'], ['user']],
    ['quick-settings', ['quickSettings.js', 'QuickSettingsFeature'], ['user', 'unlock-dialog', 'gdm']],
    // Tiles also animate on the lock and login screens; top-bar icons still play only in the user session.
    ['qs-icon-motion', ['qsIconMotion.js', 'QSIconMotionFeature'], ['user', 'unlock-dialog', 'gdm']],
    ['clock-left', ['clockPosition.js', 'ClockPositionFeature'], ['user', 'unlock-dialog', 'gdm']],
    ['desk-label', ['deskLabel.js', 'DeskLabelFeature'], ['user']],
    ['status-bar', ['statusBarFeature.js', 'StatusBarFeature'], ['user']],
    ['secondary-top-bar', ['secondaryTopBar.js', 'SecondaryTopBarFeature'], ['user']],
    ['pressed-pill', ['pressedPill.js', 'PressedPillFeature'], ['user', 'unlock-dialog', 'gdm']],
    // Stays on while locked: its disable and enable restyle the whole uiGroup and rebind
    // the workspace shortcuts, 20-55 ms in the lock curtain's first frames. Its bindings and
    // swipes are NORMAL/OVERVIEW only, so nothing of it acts on the lock screen.
    ['workspace-wall', ['workspaceWall.js', 'WorkspaceWallFeature'], ['user', 'unlock-dialog']],
    ['wallpaper-parallax', ['wallpaperParallax.js', 'WallpaperParallaxFeature'], ['user']],
    ['workspace-corners', ['workspaceCorners.js', 'WorkspaceCornersFeature'], ['user']],
    // The display's own corners, so they stay round on the lock and login screens too.
    ['screen-corners', ['screenCorners.js', 'ScreenCornersFeature'], ['user', 'unlock-dialog', 'gdm']],
    // Also on in the user session, so the dialog made on locking is already patched.
    ['lock-screen', ['lockScreen.js', 'LockScreenFeature'], ['user', 'unlock-dialog']],
    ['screen-saver', ['screenSaver.js', 'ScreenSaverFeature'], ['user', 'unlock-dialog']],
    ['login-screen', ['loginScreen.js', 'LoginScreenFeature'], ['gdm']],
    // Stays on while locked so apps' gtk.css isn't rewritten on every unlock.
    ['dynamic-color', ['dynamicColor.js', 'DynamicColorFeature'], ['user', 'unlock-dialog', 'gdm']],
    // Also stays on while locked, so locking doesn't rewrite the interface fonts.
    ['bold-text', ['boldText.js', 'BoldTextFeature'], ['user', 'unlock-dialog']],
    ['notification-swipe', ['notificationSwipe.js', 'NotificationSwipeFeature'], ['user']],
    ['burn-in-shift', ['pixelShift.js', 'PixelShiftFeature'], ['user']],
    ['tips', ['tips.js', 'TipsFeature'], ['user']],
    ['nudges', ['nudges.js', 'NudgesFeature'], ['user']],
];
const featureModules = new Map();

export default class Andromeda extends Extension {
    enable() {
        // glibc read these at process startup. Keep them out of launched apps.
        // We unset them once at login. glibc 2.41+ makes getenv safe against setenv and unsetenv in other threads.
        for (const name of ['MALLOC_TRIM_THRESHOLD_', 'MALLOC_MMAP_THRESHOLD_']) {
            if (GLib.getenv(name) === '131072')
                GLib.unsetenv(name);
        }
        const startup = startupCompatibility;
        startupCompatibility = null;
        enableReducedMotionHold();
        this._settings = this.getSettings();
        this._soundSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.sound'});
        this._features = new Map();
        this._featureTimingBatch = null;
        this._lastFeatureTimings = null;
        this._settingsSignals = [];
        this._shuttingDown = false;
        // The extension also runs on the login and lock screens (see session-modes in
        // metadata.json); features that see user data stay limited to the user session.
        this._loadGeneration = {};
        this._loadedFeatureModules = new Set();
        this._loadingFeatures = new Map();
        this._featureErrors = new Set();
        this._soundThemeIdle = 0;
        this._soundThemeStartupId = 0;
        this._soundThemeModeId = 0;
        // A warm startup may enable Dynamic Color and repair the journal synchronously.
        const started = this._enableSession(startup);
        this._repairAppMotionFallback();
        return started;
    }

    _repairAppMotionFallback() {
        if (!isUserSession(Main.sessionMode) || this._features.has('dynamic-color'))
            return;
        holdReducedMotion();
        try {
            repairMotionJournal(this._settings);
        } finally {
            releaseReducedMotion();
        }
    }

    _enableSession(startup) {
        const mode = Main.sessionMode.currentMode;
        this._compatibility = startup && startup.mode === mode ? startup.result : checks(mode);
        if (!hardRequirementsMet(this._compatibility) || runtimeError) {
            this._showTurnedOff(runtimeError ? "Andromeda couldn't start. See the system log for details."
                : [this._compatibility.blocked.gnome ? 'Andromeda needs GNOME 51 or later.' : '',
                    this._compatibility.blocked.packages
                        ? `Andromeda needs these packages: ${this._compatibility.missing.join(', ')}.` : '',
                    this._compatibility.blocked.displayManager
                        ? "Andromeda needs GDM as the login manager, because GNOME's lock screen only works with GDM." : '']
                    .filter(Boolean).join(' '));
            return;
        }
        const generation = this._loadGeneration;
        if (isUserSession(Main.sessionMode)) {
            moveRetiredWallpapers(new Gio.Settings({schema_id: 'org.gnome.desktop.background'}),
                new Gio.Settings({schema_id: 'org.gnome.desktop.screensaver'}));
            this._syncSoundThemeAfterStartup();
            if (shouldDisableCursorShake(this._settings))
                this._settings.set_boolean('cursor-shake-enabled', false);
        }
        if (mode === 'gdm') {
            try {
                releaseGreeterSoundTheme(this._settings, this._soundSettings);
            } catch (error) {
                logError(error, 'Releasing greeter sound theme');
            }
        }
        // Global Shell preference in user, unlock-dialog and gdm, including setup.
        this._animationScale = new AnimationScale(this._settings, St.Settings.get());
        this._animationScale.enable();
        this._stockSessionFixes = new StockSessionFixes();
        this._stockSessionFixes.enable();
        this._uiGroupStop = new UiGroupStop();
        this._uiGroupStop.enable();
        if (mode !== 'gdm') {
            if (existingInstall(this._settings))
                this._settings.set_string('setup-stage', 'finished');
            if (this._settings.get_string('setup-stage') !== 'finished') {
                Main.sessionMode.connectObject('updated', () => this._syncSetupGate(), this);
                return this._syncSetupGate();
            }
        }
        if (runtime && mode !== 'gdm') {
            this._greeterCover = runtime.createGreeterCover(this);
            this._enableFeatures();
            return;
        }
        if (greeterCoverModule)
            this._greeterCover = greeterCoverModule.createGreeterCover(this);
        this._firstSync = (async () => {
            if (!greeterCoverModule) {
                const loaded = await import('./lib/greeterCover.js');
                if (this._loadGeneration !== generation)
                    return;
                greeterCoverModule = loaded;
                this._greeterCover = loaded.createGreeterCover(this);
            }
            await this._greeterCover?.ready;
            if (this._loadGeneration !== generation)
                return;
            const loaded = runtime ?? await loadRuntime();
            if (this._loadGeneration !== generation)
                return;
            runtime = loaded;
            this._firstSync = null;
            this._loadingFeatures.delete('greeter-cover');
            this._enableFeatures();
        })().catch(error => {
            if (this._loadGeneration === generation)
                this._runtimeFailure(error);
        });
        this._loadingFeatures.set('greeter-cover', this._firstSync);
        return this._firstSync;
    }

    _syncSetupGate() {
        if (this._setupGate) {
            this._setupGate.syncSessionMode();
            return;
        }
        if (!isUserSession(Main.sessionMode))
            return;
        if (this._firstSync)
            return this._firstSync;
        const generation = this._loadGeneration;
        if (this._settings.get_string('setup-stage') === 'finished') {
            // A lock can close Applying after the choices are saved but before startup.
            this._firstSync = (runtime ? Promise.resolve(runtime) : loadRuntime()).then(loaded => {
                if (this._loadGeneration !== generation)
                    return;
                this._firstSync = null;
                if (isUserSession(Main.sessionMode))
                    this._enableSetupRuntime(loaded);
            }).catch(error => {
                if (this._loadGeneration === generation)
                    this._runtimeFailure(error);
            });
            return this._firstSync;
        }
        this._firstSync = import('./setup/setupGate.js').then(({SetupGate}) => {
            if (this._loadGeneration !== generation)
                return;
            this._firstSync = null;
            if (!isUserSession(Main.sessionMode) || this._settings.get_string('setup-stage') === 'finished')
                return;
            this._setupGate = new SetupGate(this, this._settings,
                parsePretend(GLib.getenv('ANDROMEDA_PRETEND') ?? ''));
            this._setupGate.enable();
        }).catch(error => {
            if (this._loadGeneration === generation)
                this._runtimeFailure(error);
        });
        return this._firstSync;
    }

    async startSetupRuntime(gate, cancellable) {
        if (this._setupGate !== gate || this._runtimeEnabled)
            throw new Error('Setup cannot start the runtime');
        const generation = this._loadGeneration;
        const loaded = runtime ?? await loadRuntime();
        if (this._loadGeneration !== generation || cancellable.is_cancelled())
            return;
        this._enableSetupRuntime(loaded);
        await this.featureReady();
    }

    _enableSetupRuntime(loaded) {
        Main.sessionMode.disconnectObject(this);
        runtime = loaded;
        this._compatibility = checks();
        this._enableFeatures();
    }

    stopSetupRuntime(gate) {
        if (this._setupGate !== gate)
            return;
        this._loadGeneration = {};
        Main.sessionMode.disconnectObject(this);
        this._disableRuntime();
    }

    finishSetup(gate) {
        if (this._setupGate === gate)
            this._setupGate = null;
        else if (this._setupRerunGate === gate)
            this._setupRerunGate = null;
        else
            return;
        gate.destroy();
        if (this._runtimeEnabled) {
            if (isUserSession(Main.sessionMode)) {
                this._setupVisibilityCancellable?.cancel();
                this._setupVisibilityCancellable = null;
            }
            this._resumeSetupQuickShareVisibility();
            this._syncSetupRerun();
        }
    }

    get setupQuickShareVisibility() {
        const service = this._features.get('quick-share')?._service;
        return service?.attached ? service.state.visibility : null;
    }

    async setSetupQuickShareVisibility(visibility, cancellable) {
        const settings = this._settings;
        const saved = pendingSetupChoices(settings.get_string('setup-choices'));
        const feature = await this.featureReady('quick-share');
        if (cancellable.is_cancelled())
            return false;
        if (!await feature._service.setVisibility(visibility, cancellable) || cancellable.is_cancelled())
            return false;
        if (this._settings !== settings || saved?.quickShareVisibilityPending !== visibility)
            return true;
        const choices = pendingSetupChoices(settings.get_string('setup-choices'));
        if (choices?.quickShareVisibilityPending === visibility) {
            delete choices.quickShareVisibilityPending;
            if (!settings.set_string('setup-choices', JSON.stringify(choices)))
                throw new Error('Could not clear pending Quick Share visibility');
        }
        return true;
    }

    async _resumeSetupQuickShareVisibility() {
        if (!isUserSession(Main.sessionMode) || this._setupGate || this._setupRerunGate ||
            this._setupVisibilityCancellable || !this._settings.get_boolean('quick-share-enabled'))
            return;
        const choices = pendingSetupChoices(this._settings.get_string('setup-choices'));
        if (!choices)
            return;
        const cancellable = this._setupVisibilityCancellable = new Gio.Cancellable();
        try {
            await this.setSetupQuickShareVisibility(choices.quickShareVisibilityPending, cancellable);
        } catch (error) {
            if (!cancellable.is_cancelled())
                logError(error);
        } finally {
            if (this._setupVisibilityCancellable === cancellable)
                this._setupVisibilityCancellable = null;
        }
    }

    refreshSetupGlint() {
        if (!this._runtimeEnabled)
            return;
        this._compatibility = checks();
        this._syncFeatures();
    }

    _syncSetupRerun() {
        this._setupRerunGate?.syncSessionMode();
        if (!isUserSession(Main.sessionMode) || this._setupGate || this._setupRerunPending ||
            !this._settings.get_boolean('setup-rerun-requested'))
            return;
        const generation = this._loadGeneration;
        this._setupRerunPending = import('./setup/setupGate.js').then(({SetupGate}) => {
            if (this._loadGeneration !== generation)
                return;
            if (!isUserSession(Main.sessionMode) || !this._settings.get_boolean('setup-rerun-requested'))
                return;
            if (!this._settings.set_boolean('setup-rerun-requested', false))
                return;
            this._setupRerunGate ??= new SetupGate(this, this._settings,
                parsePretend(GLib.getenv('ANDROMEDA_PRETEND') ?? ''));
            this._setupRerunGate.openRerun();
        }).catch(logError).finally(() => {
            if (this._loadGeneration === generation)
                this._setupRerunPending = null;
        });
    }

    _runtimeFailure(error) {
        logError(error);
        this.disable();
        // Keep only the gate alive after tearing down any partially loaded runtime.
        this._loadGeneration = {};
        this._showTurnedOff("Andromeda couldn't start. See the system log for details.");
    }

    _syncSoundThemeAfterStartup() {
        const generation = this._loadGeneration;
        const reportError = error => logError(error, 'Syncing the Andromeda OS sound theme');
        const whenUser = callback => {
            if (isUserSession(Main.sessionMode)) {
                callback();
                return;
            }
            this._soundThemeModeId = Main.sessionMode.connect('updated', () => {
                if (!isUserSession(Main.sessionMode))
                    return;
                Main.sessionMode.disconnect(this._soundThemeModeId);
                this._soundThemeModeId = 0;
                callback();
            });
        };
        const queue = () => {
            this._soundThemeIdle = GLib.idle_add(GLib.PRIORITY_LOW, () => {
                this._soundThemeIdle = 0;
                whenUser(() => {
                    import('./setup/soundTheme.js').then(({syncBundledSoundTheme}) => {
                        if (this._loadGeneration === generation)
                            whenUser(() => syncBundledSoundTheme(this.path, {create: false}).catch(reportError));
                    }).catch(reportError);
                });
                return GLib.SOURCE_REMOVE;
            });
        };
        if (Main.layoutManager._startingUp) {
            this._soundThemeStartupId = Main.layoutManager.connect('startup-complete', () => {
                Main.layoutManager.disconnect(this._soundThemeStartupId);
                this._soundThemeStartupId = 0;
                queue();
            });
        } else {
            queue();
        }
    }

    _showTurnedOff(body) {
        this._turnedOffReason = body;
        if (notifiedThisRun)
            return;
        Main.sessionMode.connectObject('updated', () => this._queueTurnedOff(), this);
        if (Main.layoutManager._startingUp) {
            Main.layoutManager.connectObject('startup-complete', () => {
                Main.layoutManager.disconnectObject(this);
                this._queueTurnedOff();
            }, this);
        }
        this._queueTurnedOff();
    }

    _queueTurnedOff() {
        if (!this._loadGeneration || !isUserSession(Main.sessionMode) ||
            Main.layoutManager._startingUp || notifiedThisRun || this._compatibilityIdle)
            return;
        const generation = this._loadGeneration;
        this._compatibilityIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._compatibilityIdle = 0;
            import('resource:///org/gnome/shell/ui/messageTray.js').then(MessageTray => {
                if (this._loadGeneration !== generation || notifiedThisRun || !isUserSession(Main.sessionMode))
                    return;
                const source = new MessageTray.Source({title: 'Andromeda', iconName: 'computer-symbolic'});
                this._compatibilitySource = source;
                source.connectObject('destroy', () => {
                    if (this._compatibilitySource === source)
                        this._compatibilitySource = null;
                }, this);
                Main.messageTray.add(source);
                source.addNotification(new MessageTray.Notification({source,
                    title: 'Andromeda is turned off', body: this._turnedOffReason, urgency: MessageTray.Urgency.HIGH}));
                notifiedThisRun = true;
            }).catch(logError);
            return GLib.SOURCE_REMOVE;
        });
    }

    _enableFeatures() {
        // Every startup path comes here before Glint's eligibility check reads magic-pointer-assistant (spec 151 Rev 2 R5).
        if (isUserSession(Main.sessionMode))
            runtime.carryAssistantIntoGlint(this._settings);
        Main.layoutManager.uiGroup.add_style_class_name('andromeda-runtime');
        this._runtimeStyle = true;
        if (Main.layoutManager._startingUp && isUserSession(Main.sessionMode)) {
            this._startupChrome = new runtime.StartupChrome(this);
            this._startupChrome.enable();
        }
        try {
            this._enableRuntimeFeatures();
        } catch (error) {
            this._startupChrome?.disable();
            throw error;
        }
    }

    _enableRuntimeFeatures() {
        const {DesktopStartup, wallpaperBlur, SessionCleanup, sessionExit,
            PowerSaverWatch, PowerSaverAnimations, LowBatterySaver, hasBattery, batteryModel, WindowMenuAnchor} = runtime;
        this._runtimeEnabled = true;
        this._startFeatureTimings('startup');
        runtime.setAppColorIconSessionCheck(() => isUserSession(Main.sessionMode));
        const settings = this._settings;
        // Dynamic color can be off at login or turned off while the session is locked.
        const restoreStockAppColorIcons = () => {
            const generation = this._loadGeneration;
            const shouldRestore = () => this._runtimeEnabled && this._loadGeneration === generation &&
                isUserSession(Main.sessionMode) && !settings.get_boolean('dynamic-color-enabled');
            if (shouldRestore()) {
                runtime.queueStockAppColorIcons(shouldRestore, async changed => {
                    if (changed)
                        await runtime.rescanAppIconTheme(true, () => !this._shuttingDown);
                    if (changed || this._restoredAppIconsPending) {
                        const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
                        await this._reloadRestoredAppIcons(iface, generation);
                        await runtime.removeReloadIconTheme(iface, settings);
                    }
                }).catch(logError);
            } else if (isUserSession(Main.sessionMode)) {
                this._restoredAppIconsPending = false;
            }
        };
        // St has evicted its icon textures by now; themed icons reload on their own.
        St.TextureCache.get_default().connectObject('icon-theme-changed',
            () => runtime.reloadAppColorIcons(global.stage, St.Icon), this);
        let previousMode = Main.sessionMode.currentMode;
        let wasUserSession = isUserSession(Main.sessionMode);
        restoreStockAppColorIcons();
        // Features that only query window visibility share the runtime's ownership.
        runtime.trackHiddenPlayerWindows(this);
        soundThemeWrapper.enable(this._settings, this._soundSettings,
            {followDefault: Main.sessionMode.currentMode === 'gdm'});
        // Connect before the top bars so their geometry changes after releasing grabs.
        this._settingsSignals.push(settings.connect('changed::bar-size', () => {
            const drawer = this._features.get('app-drawer');
            if (drawer && (drawer.isOpen || drawer._actor.visible))
                drawer.close(false);
            const taskbar = this._features.get('taskbar');
            taskbar?.closeMenus();
            taskbar?.hideTooltip();
            taskbar?.queuePanelInset();
        }));
        this._panelEdges = new runtime.PanelEdges(settings);
        this._panelEdges.enable();
        this._topBarTooltips = new runtime.TopBarTooltips(this);
        this._topBarTooltips.enable();
        this._desktopStartup = new DesktopStartup();
        this._desktopStartup.enable();
        this._unifiedMenus = new runtime.UnifiedMenus(this);
        this._unifiedMenus.enable();
        this._wallpaperBlur = wallpaperBlur;
        this._stopStockSlideshow = runtime.trackStockSlideshow(Main.layoutManager);
        wallpaperBlur.enable();
        this._sessionCleanup = new SessionCleanup(this);
        this._sessionCleanup.enable();
        sessionExit.enable(this._settings);
        for (const [name] of FEATURES) {
            const key = this._featureKey(name);
            if (key)
                this._settingsSignals.push(this._settings.connect(`changed::${key}`, () => this._syncFeatures(true)));
        }
        this._settingsSignals.push(this._settings.connect('changed::window-tiling-snap-assist', () => this._syncFeatures(true)));
        this._settingsSignals.push(this._settings.connect('changed::magic-pointer-assistant', () => {
            if (this._compatibility.magicAvailable)
                return;
            // A provider carried over by Glint can change its eligibility during enable().
            const generation = this._loadGeneration;
            Promise.resolve().then(() => {
                if (this._loadGeneration === generation)
                    this._syncFeatures(true);
            });
        }));
        if (Main.sessionMode.currentMode !== 'gdm') {
            this._settingsSignals.push(this._settings.connect('changed::popup-blur-enabled',
                () => this._exportGreeterBlur()));
            this._syncFilesComputer(true);
        }
        // Power saver turns animations off across the shell, as GNOME's own "reduce animations"
        // would; GTK apps follow enable-animations with a persistent restore value.
        this._animationsInhibited = false;
        this._powerSaver = new PowerSaverWatch(active => this._syncAnimations(active));
        if (Main.sessionMode.currentMode !== 'gdm') {
            this._powerSaverAnimations = new PowerSaverAnimations(this, this._settings, this._powerSaver);
            this._powerSaverAnimations.enable();
            if (hasBattery()) {
                this._lowBatterySaver = new LowBatterySaver(this._settings, batteryModel);
                this._lowBatterySaver.enable();
            }
        }
        this._syncFeatures();
        if (isUserSession(Main.sessionMode))
            runtime.removeGoogleDrive(this._settings).catch(error => logError(error, 'Removing Google Drive'));
        this._queueRetiredCleanup();
        Main.sessionMode.connectObject('updated', () => {
            const mode = Main.sessionMode.currentMode;
            const userSession = isUserSession(Main.sessionMode);
            const enteredUserSession = !wasUserSession && userSession;
            if (enteredUserSession)
                this._queueRetiredCleanup();
            if (previousMode !== mode) {
                // Lock can defer registry work past the next mode change.
                const pending = this._featureTimingBatch;
                if (pending && !pending.depth)
                    this._finishFeatureTimings(pending);
                const reason = wasUserSession && mode === 'unlock-dialog' ? 'lock'
                    : previousMode === 'unlock-dialog' && userSession ? 'unlock'
                    : `mode ${previousMode} to ${mode}`;
                previousMode = mode;
                if (reason === 'lock')
                    this._features.get('session-restore')?.flush();
                this._startFeatureTimings(reason);
                restoreStockAppColorIcons();
            }
            wasUserSession = userSession;
            this._syncFeatures();
            if (enteredUserSession)
                this._repairAppMotionFallback();
            this._setupGate?.syncSessionMode();
            this._resumeSetupQuickShareVisibility();
            if (Main.sessionMode.currentMode !== 'gdm')
                this._syncSetupRerun();
        }, this);
        this._resumeSetupQuickShareVisibility();
        if (Main.sessionMode.currentMode !== 'gdm') {
            this._settingsSignals.push(this._settings.connect('changed::setup-rerun-requested',
                () => this._syncSetupRerun()));
            this._syncSetupRerun();
        }
        this._windowMenuAnchor = new WindowMenuAnchor();
        this._windowMenuAnchor.enable();
    }

    async _reloadRestoredAppIcons(settings, generation) {
        const canFlip = () => {
            if (!generation || this._loadGeneration !== generation || !this._runtimeEnabled || this._shuttingDown)
                return false;
            if (isUserSession(Main.sessionMode))
                return true;
            this._restoredAppIconsPending = true;
            return false;
        };
        if (!canFlip())
            return;
        this._restoredAppIconsPending = false;
        // This runs on the color write queue so a re-enable waits for the stock icon refresh.
        const reload = this._restoredAppIconsReload = new runtime.IconThemeReload(settings, St.Settings.get());
        try {
            await new Promise((resolve, reject) => {
                reload.start(canFlip, resolve).then(started => {
                    if (!started)
                        resolve();
                }, reject);
            });
        } catch (e) {
            console.warn(`andromeda: can't reload the restored app icons: ${e.message}`);
        } finally {
            if (this._restoredAppIconsReload === reload)
                this._restoredAppIconsReload = null;
        }
    }

    _featureKey(name) {
        return ['login-screen', 'desktop', 'window-menu', 'focus', 'alert-sounds', 'sound-theme', 'dark-theme',
            'keep-display-on', 'session-restore', 'eject-help', 'app-uninstall', 'redundant-apps', 'updater', 'os-updates', 'update-notice',
            'screen-keyboard', 'hot-corners', 'desk-label', 'settings-app', 'tips', 'nudges', 'keyboard-menu',
            'accessibility-menu', 'banner-edge', 'notification-retention', 'battery-care', 'stock-app-grid',
            'app-drawer', 'taskbar', 'quick-switch'].includes(name) ? null
            : name === 'agents' ? 'addon-agents'
            : name === 'screen-capture' ? 'screen-capture-redesign'
            : name === 'window-tiling' ? 'window-tiling-quarters'
            : name === 'window-corners' ? 'round-window-corners'
            : name === 'wallpaper-parallax' ? 'wallpaper-parallax'
            : name === 'notification-copy-code' ? 'notification-copy-code'
            : name === 'low-space-action' ? 'files-computer-enabled'
            : name === 'fullscreen-front' ? 'fullscreen-front-window-enabled'
            : name === 'qs-icon-motion' ? 'quick-settings-enabled' : `${name}-enabled`;
    }

    _wantsFeature(name, modes, mode = normalizeSessionMode(Main.sessionMode)) {
        if (!this._runtimeEnabled)
            return false;
        const key = this._featureKey(name);
        const snapAssist = name === 'window-tiling' && this._settings.get_boolean('window-tiling-snap-assist');
        return (name !== 'magic-pointer' || this._compatibility.magicAvailable ||
            runtime.glintAssistant(this._settings).id === 'local') &&
            (!key || this._settings.get_boolean(key) || snapAssist) && (modes.includes(mode) ||
                // Keep Quick Share watchers across a lock. Its UI hides.
                // Stock's unlock-dialog has no parentMode, so keep the instance the user session made.
                name === 'quick-share' && mode === 'unlock-dialog' && this._features.has(name)) &&
            (name !== 'desk-label' || this._settings.get_boolean('desks-enabled'));
    }

    _unlockFeatureNames() {
        return FEATURES.filter(([name, , modes]) =>
            this._wantsFeature(name, modes, 'user') && !this._wantsFeature(name, modes, 'unlock-dialog'))
            .map(([name]) => name);
    }

    _exportGreeterBlur() {
        if (!isUserSession(Main.sessionMode))
            return;
        const generation = this._loadGeneration;
        const blur = this._settings.get_boolean('popup-blur-enabled');
        return import('./lib/greeterExport.js').then(({exportGreeterBlur}) => {
            if (this._loadGeneration === generation)
                return exportGreeterBlur(blur);
        }).catch(error => console.warn(`andromeda: can't export greeter blur: ${error.message}`));
    }

    // enable() is synchronous once a module is loaded. Yield past its stack,
    // then follow imports (including earlier registry entries) until it finishes.
    // With no name, wait for every feature wanted by the current mode/settings.
    async featureReady(name = null) {
        const generation = this._loadGeneration;
        const entry = name === null ? null : FEATURES.find(([id]) => id === name);
        if (name !== null && !entry)
            throw new Error(`Unknown feature: ${name}`);
        for (;;) {
            await Promise.resolve();
            if (!generation || this._loadGeneration !== generation || this._shuttingDown)
                throw new Error('Extension disabled while waiting for features');
            if (entry && !this._wantsFeature(name, entry[2]))
                throw new Error(`Feature is not enabled in this session: ${name}`);
            const feature = this._features.get(name);
            if (feature)
                return feature;
            const pending = [...this._loadingFeatures.values()];
            if (!pending.length) {
                const missing = FEATURES.filter(([id, , modes]) =>
                    this._wantsFeature(id, modes) && !this._features.has(id));
                if (missing.length) {
                    const features = missing.map(([id]) => id);
                    throw Object.assign(new Error(`Features failed to enable: ${features.join(', ')}`), {features});
                }
                return this._features;
            }
            await Promise.race(pending);
        }
    }

    _syncFeatures(fromSettings = false) {
        if (this._shuttingDown || !this._features || this._firstSync)
            return;
        const batch = this._featureTimingBatch;
        // Cold imports resume the same batch. A reentrant mode change can
        // start a new batch while a feature in the previous one is still running.
        if (batch)
            batch.depth++;
        try {
            this._syncFeatureRegistry(fromSettings ? null : batch);
        } finally {
            if (batch) {
                batch.depth--;
                if (!batch.depth && (batch !== this._featureTimingBatch || !this._loadingFeatures.size ||
                    !FEATURES.some(([name, [path], modes]) =>
                        this._loadingFeatures.has(path) && this._wantsFeature(name, modes))))
                    this._finishFeatureTimings(batch);
            }
        }
    }

    _startFeatureTimings(reason) {
        const trace = this._settings.get_boolean('debug-motion-trace');
        return this._featureTimingBatch = {reason, trace, depth: 0, total: 0, items: [], settingsImports: new Set()};
    }

    _timeFeatureCall(batch, name, feature, action) {
        if (!batch) {
            feature[action]();
            return;
        }
        const start = GLib.get_monotonic_time();
        try {
            feature[action]();
        } finally {
            const ms = (GLib.get_monotonic_time() - start) / 1000;
            batch.total += ms;
            batch.items.push({name, action, ms});
        }
    }

    _finishFeatureTimings(batch) {
        const {reason, total, items} = batch;
        if (batch === this._featureTimingBatch) {
            this._featureTimingBatch = null;
            this._lastFeatureTimings = {reason, total, items};
        }
        if (!batch.trace)
            return;
        const action = items[0]?.action ?? (reason === 'lock' || reason === 'shutdown' ? 'disable' : 'enable');
        const mixed = items.some(item => item.action !== action);
        const slow = items.filter(item => item.ms > 2).sort((a, b) => b.ms - a.ms);
        const details = slow.map(item => mixed ? `${item.name} ${item.action} ${Math.round(item.ms)}`
            : `${item.name} ${Math.round(item.ms)}`).join(', ');
        console.log(`andromeda: ${reason} ${mixed ? 'enable/disable' : action} ${Math.round(total)} ms${details ? `: ${details}` : ''}`);
    }

    _syncFeatureRegistry(batch) {
        const generation = this._loadGeneration;
        // Disable immediately; a pending import never owns an actor or a hook.
        for (const [name, , modes] of FEATURES) {
            if (this._wantsFeature(name, modes))
                continue;
            // Untrack first: a disable can re-enter here (lock screen's unlock run
            // completes and pops the session mode), which must not disable it twice.
            const feature = this._features.get(name);
            this._features.delete(name);
            if (feature)
                this._timeFeatureCall(batch, name, feature, 'disable');
        }
        // Clear stale wrappers, including GDM's explicit theme, when no client is active.
        soundThemeWrapper.sync({unusedOnly: true});
        if (!this._settings.get_boolean('desks-enabled'))
            this._restoreDesksSettings();
        for (const [name, [path], modes] of FEATURES) {
            if (!this._wantsFeature(name, modes) || featureModules.has(path) ||
                this._loadingFeatures.has(path) || this._featureErrors.has(path))
                continue;
            if (!batch && this._featureTimingBatch)
                this._featureTimingBatch.settingsImports.add(name);
            this._loadedFeatureModules.add(path);
            const pending = import(`./features/${path}`).then(module => {
                featureModules.set(path, module);
            }, error => {
                if (this._loadGeneration !== generation)
                    return;
                this._featureErrors.add(path);
                logError(error, `Andromeda feature ${name} didn't start`);
            }).then(() => {
                if (this._loadGeneration !== generation)
                    return;
                this._loadingFeatures.delete(path);
                this._syncFeatures();
            }).catch(error => {
                if (this._loadGeneration !== generation)
                    return;
                this._loadingFeatures.delete(path);
                if (this._setupGate) {
                    this._featureErrors.add(path);
                    logError(error, `Andromeda feature ${name} didn't start`);
                } else {
                    this._runtimeFailure(error);
                }
            });
            this._loadingFeatures.set(path, pending);
        }
        // Imports may finish in any order; stock patches and feature lookup still
        // follow the registry order (in particular, taskbar before app-drawer).
        for (const [name, [path, className], modes] of FEATURES) {
            if (!this._wantsFeature(name, modes) || this._featureErrors.has(path))
                continue;
            const module = featureModules.get(path);
            if (!module)
                break;
            this._loadedFeatureModules.add(path);
            if (this._features.has(name))
                continue;
            // A settings import can resolve while this mode batch is still open.
            const timing = batch?.settingsImports.has(name) ? null : batch;
            let feature;
            try {
                feature = new module[className](this, this._settings);
                this._features.set(name, feature);
                this._timeFeatureCall(timing, name, feature, 'enable');
            } catch (error) {
                this._features.delete(name);
                this._featureErrors.add(path);
                try {
                    if (feature)
                        this._timeFeatureCall(timing, name, feature, 'disable');
                } catch (disableError) {
                    logError(disableError);
                }
                logError(error, `Andromeda feature ${name} didn't start`);
            }
        }
    }

    _restoreDesksSettings() {
        // Restoring a saved workspace preference must not import the user-only
        // overview graph in GDM, or when desks was disabled before this enable.
        runtime?.restoreDesksSettings(this._settings);
    }

    _syncAnimations(inhibit) {
        if (inhibit === Boolean(this._animationsInhibited))
            return;
        this._animationsInhibited = inhibit;
        if (inhibit)
            St.Settings.get().inhibit_animations();
        else
            St.Settings.get().uninhibit_animations();
    }

    get powerSaver() {
        return this._powerSaver;
    }

    _syncFilesComputer(enabled) {
        try {
            if (!runtime.syncFilesComputer(this.path, enabled))
                console.warn('Unable to install the Computer provider in Files: a file with the same name already exists');
        } catch (error) {
            logError(error, 'Updating the Computer provider in Files');
        }
    }

    _queueRetiredCleanup() {
        if (retiredCleanupStarted || this._retiredCleanupIdle || !isUserSession(Main.sessionMode))
            return;
        this._retiredCleanupIdle = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            this._retiredCleanupIdle = 0;
            if (isUserSession(Main.sessionMode)) {
                retiredCleanupStarted = true;
                const cancellable = this._retiredCleanupCancellable = new Gio.Cancellable();
                runtime.removeMira(this._settings, {cancellable}).catch(error => {
                    if (!cancellable.is_cancelled())
                        logError(error, 'Removing retired assistant data');
                }).finally(() => {
                    if (this._retiredCleanupCancellable === cancellable)
                        this._retiredCleanupCancellable = null;
                });
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    disable() {
        this._loadGeneration = null;
        if (this._retiredCleanupIdle)
            GLib.source_remove(this._retiredCleanupIdle);
        this._retiredCleanupIdle = 0;
        this._retiredCleanupCancellable?.cancel();
        this._retiredCleanupCancellable = null;
        Main.layoutManager.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        if (this._soundThemeStartupId)
            Main.layoutManager.disconnect(this._soundThemeStartupId);
        this._soundThemeStartupId = 0;
        if (this._soundThemeModeId)
            Main.sessionMode.disconnect(this._soundThemeModeId);
        this._soundThemeModeId = 0;
        if (this._soundThemeIdle)
            GLib.source_remove(this._soundThemeIdle);
        this._soundThemeIdle = 0;
        if (this._compatibilityIdle)
            GLib.source_remove(this._compatibilityIdle);
        this._compatibilityIdle = 0;
        this._compatibilitySource?.destroy();
        this._compatibilitySource = null;
        this._turnedOffReason = null;
        this._setupGate?.destroy();
        this._setupGate = null;
        this._setupRerunGate?.destroy();
        this._setupRerunGate = null;
        this._setupRerunPending = null;
        this._greeterCover?.disable();
        this._greeterCover = null;
        this._firstSync = null;
        // A rebase of another extension leaves Andromeda ACTIVE.
        const extension = Main.extensionManager.lookup(this.uuid);
        const disablingExtension = extension?.state === ExtensionState.DEACTIVATING;
        if (disablingExtension)
            featureModules.get('screenSaver.js')?.stopScreenSaverBridge();
        if (!this._features) {
            disableReducedMotionHold();
            return;
        }
        this.disablingExtension = disablingExtension;
        // The uninstall feature may already have been disabled by a lock.
        const stopAppUninstall = featureModules.get('appUninstall.js')?.stopAppUninstall;
        if (this.disablingExtension && stopAppUninstall) {
            if (extension.enabled === false) {
                stopAppUninstall();
            } else {
                // Shell also deactivates still-enabled extensions for reloads.
                // When uninstalling, it deletes the directory after calling disable().
                Promise.resolve().then(() => {
                    if (!extension.dir.query_exists(null))
                        stopAppUninstall();
                });
            }
        }
        this._disableRuntime();
        this._animationScale?.disable();
        this._animationScale = null;
        this._uiGroupStop?.disable();
        this._uiGroupStop = null;
        this._stockSessionFixes?.disable();
        this._stockSessionFixes = null;
        this.disablingExtension = false;
        this._features = null;
        this._settingsSignals = null;
        this._soundSettings = null;
        this._settings = null;
        disableReducedMotionHold();
    }

    _disableRuntime() {
        // After unlock, tiling can have been enabled after the recorder.
        try {
            this._features.get('session-restore')?.flush();
        } catch (error) {
            logError(error);
        }
        this._restoredAppIconsReload?.cancel();
        this._restoredAppIconsReload = null;
        this._restoredAppIconsPending = false;
        St.TextureCache.get_default().disconnectObject(this);
        this._setupVisibilityCancellable?.cancel();
        this._setupVisibilityCancellable = null;
        if (this._runtimeStyle)
            Main.layoutManager.uiGroup.remove_style_class_name('andromeda-runtime');
        this._runtimeStyle = false;
        const pending = this._featureTimingBatch;
        if (pending && !pending.depth)
            this._finishFeatureTimings(pending);
        this._featureTimingBatch = null;
        this._loadingFeatures.clear();
        this._startupChrome?.disable();
        this._startupChrome = null;
        this._sessionCleanup?.disable();
        this._sessionCleanup = null;
        this._desktopStartup?.disable();
        this._desktopStartup = null;
        this._windowMenuAnchor?.disable();
        this._windowMenuAnchor = null;
        for (const id of this._settingsSignals ?? [])
            this._settings.disconnect(id);
        this._settingsSignals = [];
        // Unwind stacked stock patches in reverse enable order.
        if (this._features.size) {
            const batch = this._startFeatureTimings('shutdown');
            for (const [name, feature] of [...this._features].reverse()) {
                try {
                    this._timeFeatureCall(batch, name, feature, 'disable');
                } catch (error) {
                    logError(error);
                }
            }
            this._finishFeatureTimings(batch);
        }
        this._powerSaverAnimations?.disable();
        this._powerSaverAnimations = null;
        this._lowBatterySaver?.disable(this.disablingExtension);
        this._lowBatterySaver = null;
        this._powerSaver?.destroy();
        this._powerSaver = null;
        this._syncAnimations(false);
        soundThemeWrapper.disable();
        this._unifiedMenus?.disable();
        this._unifiedMenus = null;
        this._topBarTooltips?.disable();
        this._topBarTooltips = null;
        this._panelEdges?.disable();
        this._panelEdges = null;
        if (this._runtimeEnabled) {
            runtime.batteryModel.disable();
            runtime.sessionExit.disable(this.disablingExtension);
            runtime.wallpaperBlur.disable();
            this._stopStockSlideshow?.();
            this._stopStockSlideshow = null;
            runtime.clearWallpaperCache();
        }
        if (this.disablingExtension && this._runtimeEnabled) {
            if (Main.sessionMode.currentMode !== 'gdm')
                this._syncFilesComputer(false);
            this._restoreDesksSettings();
        }
        this._runtimeEnabled = false;
        runtime?.untrackHiddenPlayerWindows(this);
        this._wallpaperBlur = null;
        this._features.clear();
        this._driveHealthStates = null;
    }
}

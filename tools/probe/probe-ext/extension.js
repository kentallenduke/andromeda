// Test driver for runprobe.sh. print() output is lost in the headless shell, so results go
// to $PROBE_OUT/log.txt; the run ends when "DONE" is written. Add checks for a feature as
// another step in run(), keyed on $PROBE_MODE if they shouldn't always run.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import System from 'system';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import {QuickMenuToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {screenCaptureProbe} from './screenCapture.js';
import {captureMarkup} from './captureMarkup.js';
import {soundToggles} from './soundToggles.js';
import {appMenuProbe} from './appMenu.js';
import {appOverride} from './appOverride.js';
import {appWindowShape} from './appWindowShape.js';
import {fullscreenSlideEnds} from './fullscreenSlideEnds.js';
import {ddcBrightness} from './ddcBrightness.js';
import {axb35PowerLook} from './axb35PowerLook.js';
import {osdMotion} from './osdMotion.js';
import {sessionRestore} from './sessionRestore.js';
import {drawerSearchReuse} from './drawerSearchReuse.js';
import {qsStyleChain} from './interactionPerf.js';
import {greeterQueuedDestroy, greeterUserScenes} from './greeterScenesProbe.js';
import {
    Cancelled,
    GreeterProbeUser,
    a11yCriticalsSince,
    allocatedBounds,
    bouncerKeyboardDevice,
    checkDeskSheetSpacing,
    checkKeyboardMenuFocus,
    checkSoftShadow,
    contrastRatio,
    deskCountFixture,
    disableAndromeda,
    disableFeatures,
    disconnectStockBluetoothIndicator,
    driver,
    errorDetails,
    fakeKeyboardBacklight,
    featureReady,
    greeterNear,
    greeterRect,
    lastShaderProbe,
    lateEnable,
    log,
    mode,
    motionPreferenceSettled,
    motionTime,
    only,
    out,
    paintFrame,
    paintsActor,
    pixelAt,
    poll,
    prepareTimedWindow,
    probeDesktop,
    probeRenderer,
    probeScale,
    recentFeaturesProbe,
    retainedVirtualDevices,
    sampleGreeterBackdrop,
    scanShellLog,
    setDriver,
    setExpectedTopBarHeights,
    setLastShaderProbe,
    setShaderLogOffset,
    shaderLogOffset,
    shaderWarnings,
    shellErrorsMatching,
    shellErrorsSince,
    shellLogOffset,
    shot,
    skip,
    softwareRenderer,
    spawnTaskbarWindow,
    stageViewWarningsSince,
    tapBouncerKey,
    taskbarInputReady,
    taskbarMove,
    toggle,
    traceUnredirect,
    unblurredSurface,
    wait,
    waitForCheck,
    waitForState,
    windowMotionDone,
    withoutFeature,
} from './common.js';
import {a11yMenu, a11yMenuLogin} from './steps/accessibility-menu.js';
import {appThemingReach} from './steps/app-icons.js';
import {bannerReplay} from './steps/banner-replay.js';
import {fullscreenGuard} from './steps/bars.js';
import {calendarResize} from './steps/calendar.js';
import {clipboardEmptyPaste} from './steps/clipboard-empty-paste.js';
import {clipboard, clipboardClosedRows, clipboardPasswords, clipboardPins, clipboardShare, clipboardSuperV} from './steps/clipboard.js';
import {contrastStyles, dynamicColorPerformance, shadowPerformance} from './steps/color.js';
import {cursorShake} from './steps/cursor-shake.js';
import {deskAi} from './steps/desk-ai.js';
import {deskLabel} from './steps/desk-label.js';
import {deskSwitcher} from './steps/desk-switcher.js';
import {deskThumb} from './steps/desk-thumb.js';
import {desksLeftWall} from './steps/desks-clear.js';
import {desksRev3} from './steps/desks-revisions.js';
import {
    desks,
    desksCardScale,
    desksNewDeskPill,
    desksPreviewFade,
    desksPreviewHover,
    desksWindowDrag,
    overviewDeskExit,
} from './steps/desks.js';
import {desktopDragOut} from './steps/desktop-drag.js';
import {desktopMenu} from './steps/desktop-menu.js';
import {
    desktopAppDrop,
    desktopGroupDrag,
    desktopIcons,
    desktopLaunchMotion,
    desktopPreviews,
    untrustedLauncher,
} from './steps/desktop.js';
import {keepDisplayOn} from './steps/display-awake.js';
import {drawerAnswerCarousel, drawerAnswers, drawerCalculator, drawerClipboardNotes, drawerCommands, drawerCurrency, drawerDownloadsDesks,
    drawerSearchSwitches, drawerShortcuts}
    from './steps/drawer-scopes.js';
import {dictationIntro, drawerMic, drawerMicDetect, drawerTranslate, drawerTranslateVoice} from './steps/drawer-voice.js';
import {
    appDrawer,
    drawerAlwaysOn,
    drawerBlocksAppGrid,
    drawerDeskSwitch,
    drawerDictionary,
    drawerDragReorder,
    drawerFilletsUndimmed,
    drawerFolder,
    drawerMemory,
    drawerOpenTrace,
    drawerRecentRow,
    drawerSortByName,
    drawerWheelScroll,
    drawerWindows,
    stockAppGrid,
    styleWarmup,
} from './steps/drawer.js';
import {driveHealth} from './steps/drive-health.js';
import {extensionSelfGuard} from './steps/extension-guard.js';
import {setupProbe} from './steps/first-run-setup.js';
import {frostedGlass} from './steps/frosted-glass.js';
import {checkSessionBannerEdge} from './steps/gdm-banner-edge.js';
import {spec121Events, spec121Glance, spec121Greeter, spec121Leave, spec121MoreSources, spec121Revisions, spec163Alerts} from './steps/glance.js';
import {magicPointerAssistants} from './steps/glint-assistants.js';
import {magicPointerDiag} from './steps/glint-diagnostics.js';
import {glintLocal} from './steps/glint-local.js';
import {magicPointerSetupFlow} from './steps/glint-setup.js';
import {magicPointerVision} from './steps/glint-vision.js';
import {magicPointerActivation, magicPointerEnergy, magicPointerSelection} from './steps/glint.js';
import {liveGreeterProbe} from './steps/greeter-assets.js';
import {gdm} from './steps/greeter.js';
import {hotCorners} from './steps/hot-corners.js';
import {iconHoverGrow} from './steps/icon-hover.js';
import {iconShapes} from './steps/icon-shapes.js';
import {interactionPerfStep} from './steps/interaction-performance.js';
import {keyboardMenu} from './steps/keyboard-menu.js';
import {windowTilingKeyboard} from './steps/keyboard-quarters.js';
import {lockFingerprint, unlockAnimation} from './steps/lock-auth.js';
import {lockBannerEdge} from './steps/lock-banner-edge.js';
import {lockBlank} from './steps/lock-idle.js';
import {lockTiming, wallLocked} from './steps/lock-timing.js';
import {exitLocked, lockBouncerSheet, lockNotifications, lockPassword, lockTopBar} from './steps/lock.js';
import {
    greeterCoverProbe,
    greeterLoginBlurProbe,
    loginBouncerSheet,
    loginFooterRev23,
    loginGridRev34,
} from './steps/login.js';
import {lowBatterySaver} from './steps/low-battery-saver.js';
import {media} from './steps/media.js';
import {motion} from './steps/motion-traces.js';
import {swipeStuck} from './steps/motion.js';
import {notificationBanners, notificationCards} from './steps/notification-banners.js';
import {notificationCopyCode} from './steps/notification-copy-code.js';
import {notificationHistory} from './steps/notification-history.js';
import {readyNotifications} from './steps/notification-delivery.js';
import {notificationPerformance, notificationRetention} from './steps/notification-retention.js';
import {emptyNotifications, notificationSwipeMotion} from './steps/notification-swipe.js';
import {notificationUrgentOrder} from './steps/notification-urgent.js';
import {notifications} from './steps/notifications.js';
import {nudges} from './steps/nudges.js';
import {osds} from './steps/osd.js';
import {overviewExitShift} from './steps/overview-exit.js';
import {overviewPerf} from './steps/overview-performance.js';
import {overviewPrebuild} from './steps/overview-prebuild.js';
import {desksDrag, drawerDuringOverview, overviewStateRace} from './steps/overview.js';
import {perfRound6Small} from './steps/perf-round-6-small.js';
import {perfRound7Small} from './steps/perf-round-7-small.js';
import {perfRound9, watchPerf9Notifications} from './steps/perf-round-9.js';
import {peripheralBattery} from './steps/peripheral-battery.js';
import {phoneNotifSection} from './steps/phone-notifications.js';
import {phoneSilent} from './steps/phone-silent.js';
import {phoneLink} from './steps/phone.js';
import {phoneClickOff} from './steps/phone-click-off.js';
import {phoneClipboard, phoneCopiedMessage} from './steps/phone-clipboard.js';
import {pixelShift} from './steps/pixel-shift.js';
import {powerExtras} from './steps/power-extras.js';
import {qsDetailsWalk} from './steps/qs-details-walk.js';
import {endSession, qsDetailsTeardown, quickSettingsNightLight, wifiDialog} from './steps/qs-details.js';
import {qsIconMotion, qsIconMotionLockLogin} from './steps/qs-icon-motion.js';
import {menuDrag} from './steps/menu-drag.js';
import {panelMenuClicks, panelMenuReopen, qsContrast, qsQuickNote, qsSliderDrags} from './steps/qs-note.js';
import {quickSettingsTeardown} from './steps/qs-teardown.js';
import {qsDetailsMemory, qsEdit, qsLabelMarquee, qsPowerMenuWidth, shadeReveals} from './steps/qs.js';
import {quarterWorkArea} from './steps/quarter-work-area.js';
import {quickInsert, quickInsertSnippets} from './steps/quick-insert.js';
import {redundantApps} from './steps/redundant-apps.js';
import {rewriteText} from './steps/rewrite-text.js';
import {schemeSwitchTiming} from './steps/scheme-switch-performance.js';
import {screenKeyboardTheme} from './steps/screen-keyboard.js';
import {setupShots, shots} from './steps/screenshots.js';
import {secondaryDesks} from './steps/secondary-desks.js';
import {secondaryTopBar} from './steps/secondary-top-bar.js';
import {sessionExit, sessionExitLocked} from './steps/session.js';
import {settingsAppHandoff} from './steps/settings-app.js';
import {settingsDrawer, settingsIconTint} from './steps/settings-drawer.js';
import {sliderIconMotion} from './steps/slider-icon-motion.js';
import {soundThemeProbe} from './steps/sound.js';
import {overviewSnap, overviewSnapSlow, snapAssist, snapLanding, splitDivider} from './steps/split.js';
import {animationScale, startupModules} from './steps/startup.js';
import {staticPopupColors} from './steps/static-popup-colors.js';
import {batteryColor} from './steps/status-battery.js';
import {statusIconArrival} from './steps/status-icon-arrival.js';
import {statusIconGaps} from './steps/status-icon-gaps.js';
import {panelOverflow, topBarGaps} from './steps/status.js';
import {swipeInput} from './steps/swipe-input.js';
import {quickSwitch} from './steps/switcher.js';
import {systemTray} from './steps/system-tray.js';
import {deskSwipeFollow} from './steps/taskbar-desk-pill.js';
import {deskSwitchFinish} from './steps/desk-switch-finish.js';
import {firstDeskCount} from './steps/first-desk-count.js';
import {overviewFirstSwipe} from './steps/overview-first-swipe.js';
import {taskbarDots} from './steps/taskbar-notification-dots.js';
import {taskbarAlignment, taskbarPosition} from './steps/taskbar-position.js';
import {taskbarShortcutNumbers} from './steps/taskbar-shortcut-numbers.js';
import {taskbarSwipe} from './steps/taskbar-swipe.js';
import {taskbarWindowTitles} from './steps/taskbar-titles.js';
import {tooltipProbe} from './steps/taskbar-tooltip.js';
import {taskbar, taskbarDrag, taskbarEdgeTargets, taskbarPressSquish} from './steps/taskbar.js';
import {themedIcons} from './steps/themed-icons.js';
import {windowPress} from './steps/window-press.js';
import {windowTiling} from './steps/tiling.js';
import {tips} from './steps/tips.js';
import {topBarLargeText} from './steps/top-bar-large-text.js';
import {topbarEdges} from './steps/topbar-edges.js';
import {topBarIconMotion} from './steps/topbar-icon-motion.js';
import {topbarTooltips} from './steps/topbar-tooltips.js';
import {toteDragOut} from './steps/tote-drag.js';
import {tote, toteDownloads, totePartial, toteShelf} from './steps/tote.js';
import {timeOfDayWallpaperProbe} from './steps/wallpaper-schedule.js';
import {wallpaperBlurProbe} from './steps/wallpaper.js';
import {widgets} from './steps/widgets.js';
import {windowMenu} from './steps/window-menu.js';

async function finishMutterProfile() {
    if (GLib.getenv('PROBE_MUTTER_PROFILE') !== '1')
        return;
    const runtime = GLib.get_user_runtime_dir();
    GLib.file_set_contents(`${runtime}/mutter-profile-stop`, '');
    await poll(() => GLib.file_test(`${runtime}/mutter-profile-status`, GLib.FileTest.EXISTS), 12000, 50);
}

async function nonLockBlurStates(ext, check, pass) {
    const settings = ext.stateObj._settings;
    const saved = settings.get_value('popup-blur-enabled');
    try {
        for (const enabled of [true, false]) {
            settings.set_boolean('popup-blur-enabled', enabled);
            await wait(800);
            await pass(ext, (label, ...args) => check(`${label}; blur key=${enabled}`, ...args));
        }
    } finally {
        settings.set_value('popup-blur-enabled', saved);
    }
}

function shaderCacheWarnings() {
    setShaderLogOffset(scanShellLog(shaderLogOffset, line => {
        const mark = line.indexOf('probe: ');
        if (mark >= 0)
            setLastShaderProbe(line.slice(mark + 7, mark + 207));
        if (/^\*\* .*Over 50 separate (?:programs|fragment shaders|vertex shaders) have been generated/.test(line))
            shaderWarnings.push({warning: line.trim(), after: lastShaderProbe});
    }));
    return shaderWarnings;
}

function unallocatedActorPaths(actor = global.stage, path = '') {
    const here = `${path}/${actor.name || actor.constructor.name}`;
    const missing = actor.mapped && !actor.has_allocation() ? [here] : [];
    return missing.concat(actor.get_children().flatMap(child => unallocatedActorPaths(child, here)));
}

// Keep recent native proxy operations for a disposed-proxy warning. Never filter it.
function watchProxyCalls(probe) {
    const proxies = new WeakMap(), results = new WeakMap(), recent = [], restores = [];
    const pending = probe._pendingProxyCalls = new WeakMap();
    const remember = row => {
        recent.push({us: GLib.get_monotonic_time(), ...row});
        if (recent.length > 40) recent.shift();
    };
    const info = proxy => {
        // A finish callback can be our first sight of an already disposed proxy
        // (native disposal need not call our run_dispose override). Never query
        // its GObject metadata just to diagnose the original operation.
        if (!proxies.has(proxy))
            proxies.set(proxy, {identity: String(proxy), disposed: false});
        return proxies.get(proxy);
    };
    const patch = (method, factory) => {
        const proto = Gio.DBusProxy.prototype;
        const descriptor = Object.getOwnPropertyDescriptor(proto, method), original = proto[method];
        if (!original) return;
        const wrapped = factory(original);
        proto[method] = function (...args) {
            return probe._enabled ? wrapped.apply(this, args) : original.apply(this, args);
        };
        restores.push(() => {
            if (descriptor) Object.defineProperty(proto, method, descriptor);
            else delete proto[method];
        });
    };
    for (const method of ['call', 'call_with_unix_fd_list']) {
        patch(method, original => function (...args) {
            const request = {proxy: {...info(this)}, method: args[0], api: method, stack: new Error().stack};
            remember({phase: 'request', ...request});
            const callback = args.at(-1);
            let outstanding = false;
            const finish = () => {
                if (outstanding) {
                    outstanding = false;
                    pending.set(this, pending.get(this) - 1);
                }
            };
            if (typeof callback === 'function') {
                pending.set(this, (pending.get(this) ?? 0) + 1);
                outstanding = true;
                args[args.length - 1] = (proxy, result) => {
                    results.set(result, request);
                    try {
                        return callback(proxy, result);
                    } finally {
                        finish();
                    }
                };
            }
            try {
                return original.apply(this, args);
            } catch (error) {
                finish();
                throw error;
            }
        });
        patch(`${method}_finish`, original => function (result) {
            const request = results.get(result);
            remember({phase: 'finish', ...request, proxy: {...info(this)}});
            try {
                return original.call(this, result);
            } catch (error) {
                if (mode !== 'interaction-perf' || !error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    log(`proxy finish diagnostic: ${JSON.stringify({request, proxy: info(this), recent, error: errorDetails(error)})}`);
                throw error;
            }
        });
    }
    patch('run_dispose', original => function (...args) {
        const proxy = info(this);
        proxy.disposed = true;
        remember({phase: 'dispose', proxy: {...proxy}, stack: new Error().stack});
        return original.apply(this, args);
    });
    // Gjs wrapper-disposal CRITICALs run with the JS context on the main thread.
    const id = GLib.log_set_handler('Gjs', GLib.LogLevelFlags.LEVEL_CRITICAL, (domain, level, message) => {
        if (message.includes('disposed'))
            log(`proxy lifetime diagnostic: ${JSON.stringify({message, recent, stack: new Error().stack})}`);
        GLib.log_default_handler(domain, level, message, null);
    });
    return () => {
        GLib.log_remove_handler('Gjs', id);
        for (const restore of restores.reverse()) restore();
        delete probe._pendingProxyCalls;
    };
}

// PROBE_MODE=apps: launch each argv in $PROBE_APPS (JSON list of argv lists), log the new
// window's geometry and save a screenshot of it, unmaximized and maximized. Used to measure
// title-bar layouts of apps that expose no AT-SPI buttons (Chromium, Qt).
async function appsProbe() {
    const commands = JSON.parse(GLib.getenv('PROBE_APPS') || '[]');
    for (const argv of commands) {
        const name = GLib.path_get_basename(argv[0]);
        const before = new Set(global.display.list_all_windows());
        let child;
        try {
            child = Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
        } catch (e) {
            log(`apps: ${name} failed to start: ${e.message}`);
            continue;
        }
        let window = null;
        for (let i = 0; i < 300 && !window; i++) {
            await wait(100);
            window = global.display.list_all_windows().find(w => !before.has(w) &&
                w.get_window_type() === Meta.WindowType.NORMAL);
        }
        if (!window) {
            log(`apps: ${name} no window`);
            child.force_exit();
            continue;
        }
        await wait(5000);
        const describe = label => {
            const f = window.get_frame_rect(), b = window.get_buffer_rect();
            log(`apps: ${name} ${label} class=${window.get_wm_class()} client=${window.get_client_type()} ` +
                `decorated=${window.decorated} frame=${f.x},${f.y},${f.width}x${f.height} ` +
                `buffer=${b.x},${b.y},${b.width}x${b.height}`);
        };
        describe('normal');
        await shot(`app-${name}-normal`, window.get_compositor_private(), 0);
        window.maximize();
        await wait(1500);
        describe('maximized');
        await shot(`app-${name}-maximized`, window.get_compositor_private(), 0);
        window.delete(global.get_current_time());
        await wait(1000);
        child.force_exit();
    }
}

function sessionStartup(_ext, check) {
    const frames = driver._startupFrames;
    check('session-startup: no wallpaper cover ever created',
        frames.length > 0 && frames.every(frame => frame.covers === 0) && driver._startupCoversCreated === 0, frames);
    check('session-startup: every Andromeda frame is the finished desktop',
        frames.filter(frame => frame.enabled).every(frame => !frame.overview && frame.opacity === 255 &&
            frame.scale.every(value => value === 1)), frames);
    const layout = Main.layoutManager;
    check('session-startup: stock completed and removed temporary actors',
        !layout._startingUp && !layout._coverPane && !layout._systemBackground,
        {startingUp: layout._startingUp, cover: !!layout._coverPane, background: !!layout._systemBackground});
    check('session-startup: finished desktop at full opacity and scale',
        !Main.overview.visible && layout.uiGroup.scale_x === 1 && layout.uiGroup.scale_y === 1 &&
        layout.uiGroup.opacity === 255);
    check('session-startup: stock emits completion exactly once',
        driver._startupCompletions === (driver._observedStartup ? 1 : 0),
        {observed: driver._observedStartup, completions: driver._startupCompletions});
    check('session-startup: app grid deferred work ran by the first paint after startup-complete',
        (driver._startupOverviewHiddenId ?? 0) !== 0,
        {overviewHiddenId: driver._startupOverviewHiddenId, observed: driver._observedStartup});
    check('session-startup: secondary backgrounds have no fade', layout._bgManagers.every(manager =>
        manager.backgroundActor.visible && manager.backgroundActor.opacity === 255 &&
        !manager.backgroundActor.get_transition('opacity')));
}

// PROBE_MODE=blur-motion: sharp surfaces throughout reveals with either lock/login blur setting.
async function blurMotionProbe(ext, check) {
    await nonLockBlurStates(ext, check, blurMotionPass);
}

async function blurMotionPass(ext, check) {
    Main.overview.hide();
    await wait(1200);
    const features = ext.stateObj._features;
    const stripes = new St.Widget({width: global.stage.width, height: global.stage.height,
        style: 'background-gradient-direction: horizontal; background-gradient-start: #d23a2a; ' +
            'background-gradient-end: #2a6ad2;'});
    for (let i = 0; i < 24; i++) {
        stripes.add_child(new St.Widget({x: i * global.stage.width / 24, y: 0,
            width: global.stage.width / 48, height: global.stage.height,
            style: `background-color: ${i % 3 ? '#f4f0e0' : '#151515'};`}));
    }
    global.window_group.add_child(stripes);
    const film = async (name, open, frame, close) => {
        try {
            await open();
            const start = GLib.get_monotonic_time();
            for (let i = 0; i < 5; i++) {
                check(`blur-motion: ${name} frame ${i} stays unblurred`, unblurredSurface(frame()));
                await shot(`${name}-${i}-${Math.round((GLib.get_monotonic_time() - start) / 1000)}ms`,
                    global.stage, 0);
            }
            await wait(800);
            await shot(`${name}-final`, global.stage, 0);
        } catch (e) {
            log(`blur-motion: ${name}: ERROR ${e}`);
        } finally {
            await close?.();
            await wait(800);
        }
    };
    const qs = Main.panel.statusArea.quickSettings.menu;
    await film('qs', () => qs.open(), () => qs._boxPointer, () => qs.close());
    const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
    const power = features.get('quick-settings')?._powerMenu;
    if (power) {
        qs.open({animate: false});
        await wait(800);
        const button = walk(qs.box).find(a => a.has_style_class_name?.('andromeda-qs-power'));
        await film('power', () => button.emit('clicked', 1), () => qs._boxPointer, () => power.close());
        qs.close({animate: false});
        await wait(500);
    }
    const date = Main.panel.statusArea.dateMenu.menu;
    await film('calendar', () => date.open(), () => date._boxPointer, () => date.close());
    const tray = features.get('notifications')?._panel?.menu;
    if (tray)
        await film('notifications', () => tray.open(), () => tray._boxPointer, () => tray.close());
    const clip = features.get('clipboard');
    if (clip) {
        await film('clipboard', () => {
            clip._items = ['Remember the design review notes', 'https://example.org/notes']
                .map(text => clip._text(text));
            clip._refresh();
            clip._togglePopup();
        }, () => clip._popup._boxPointer, () => clip._popup.close());
    }
    const tote = features.get('tote')?._panel?.menu;
    if (tote)
        await film('tote', () => tote.open(), () => tote._boxPointer, () => tote.close());
    const bar = features.get('taskbar')?._bars?.[0];
    if (bar) {
        await film('taskbar-menu', () => bar.popupMenu(bar.width / 2), () => bar._menu._boxPointer,
            () => bar._menu.close());
    }
    const quickInsert = features.get('quick-insert');
    if (quickInsert) {
        await film('quick-insert', () => quickInsert._toggle(), () => quickInsert._sheet, async () => {
            if (quickInsert.isOpen)
                quickInsert._toggle();
            await poll(() => !quickInsert.isOpen && !quickInsert._root, 2000);
        });
    }
    await film('osd', () => Main.osdWindowManager.showAll(new Gio.ThemedIcon({name: 'audio-volume-high-symbolic'}),
        null, 0.5, 1), () => features.get('osd')?._windows?.[Main.layoutManager.primaryIndex]?.actor,
    () => Main.osdWindowManager.hideAll());
    const source = new MessageTray.Source({title: 'Probe', iconName: 'dialog-information-symbolic'});
    Main.messageTray.add(source);
    await film('banner', () => source.addNotification(new MessageTray.Notification({source,
        title: 'Design review', body: 'Notes from the meeting are ready to read.'})), () => Main.messageTray._banner, null);
    const banner = Main.messageTray._banner;
    check('blur-motion: notification banner stays unblurred', unblurredSurface(banner), {style: banner?.get_style_class_name()});
    Main.messageTray._hideNotification?.(true);
    await wait(1200);
    const trayMenu = features.get('notifications')?._panel?.menu;
    if (trayMenu) {
        trayMenu.open({animate: false});
        await wait(900);
        const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
        const cards = walk(trayMenu.box).filter(actor => actor.has_style_class_name?.('message'));
        check('blur-motion: tray notification cards not blurred', cards.length > 0 && unblurredSurface(trayMenu.box),
            {cards: cards.length});
        await shot('banner-tray', trayMenu._boxPointer, 48);
        trayMenu.close({animate: false});
        await wait(500);
    }
    source.destroy();
    const bg = Main.layoutManager._backgroundGroup.get_children()
        .find(actor => actor._backgroundMenu && actor.visible);
    const desktop = bg?._backgroundMenu;
    const m = Main.layoutManager.primaryMonitor;
    for (const [i, [fx, fy]] of [[0.33, 0.33], [0.7, 0.6], [0.2, 0.7], [0.6, 0.2]].entries()) {
        const x = Math.round(m.x + m.width * fx), y = Math.round(m.y + m.height * fy);
        await film(`desktop${i}`, () => {
            Main.layoutManager.setDummyCursorGeometry(x, y, 0, 0);
            desktop.open(true);
        }, () => desktop._boxPointer, () => desktop.close(true));
        const bp = desktop._boxPointer;
        check(`blur-motion: desktop menu ${i} opened at the click`, bp.allocation.x1 === x || bp.allocation.x2 === x,
            {x, y, bp: [bp.allocation.x1, bp.allocation.y1, bp.allocation.x2, bp.allocation.y2]});
    }
    stripes.destroy();
}

// PROBE_MODE=popup-ink: text, symbolic icons and dividers inside every popup must be neutral
// gray (R = G = B), except on accent fills (checked or selected controls). Saves a PNG of each.
async function popupInkProbe(ext, check) {
    await nonLockBlurStates(ext, check, popupInkPass);
}

async function popupInkPass(ext, check) {
    Main.overview.hide();
    await wait(1200);
    const features = ext.stateObj._features;
    const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
    const name = actor => `${actor.constructor.name}.${actor.get_style_class_name?.() ?? ''}` +
        `${actor.get_style_pseudo_class?.() ? `:${actor.get_style_pseudo_class()}` : ''}`;
    const onAccent = (actor, root) => {
        for (let a = actor; a && a !== root; a = a.get_parent()) {
            const pseudo = a.get_style_pseudo_class?.() ?? '';
            const classes = a.get_style_class_name?.() ?? '';
            if (/\b(checked|selected)\b/.test(pseudo) ||
                /\b(selected|today|accent|primary|filled|-fill|slider|andromeda-round-pin|chromeos-osd-generic-icon|andromeda-notification-app-icon|andromeda-desktop-wallpaper-check)\b/.test(classes))
                return true;
        }
        return false;
    };
    const grey = color => Math.max(color.red, color.green, color.blue) - Math.min(color.red, color.green, color.blue) <= 1;
    const inspect = (label, root) => {
        const bad = [];
        let texts = 0, dividers = 0;
        for (const actor of walk(root)) {
            if (!(actor instanceof St.Widget) || !actor.mapped || actor.opacity === 0)
                continue;
            const classes = actor.get_style_class_name() ?? '';
            const node = actor.get_theme_node();
            if ((actor instanceof St.Label || actor instanceof St.Icon) && !onAccent(actor, root)) {
                if (actor instanceof St.Icon && !(actor.gicon?.to_string?.() ?? actor.icon_name ?? '').includes('symbolic'))
                    continue;
                // 36 Rev 2: the bar menu's current-edge check is drawn in primary by design.
                if (actor.has_style_class_name('andromeda-app-menu-check'))
                    continue;
                texts++;
                const color = node.get_foreground_color();
                if (!grey(color))
                    bad.push(`${name(actor)} fg=${color.to_string()}${actor.text ? ` "${actor.text.slice(0, 24)}"` : ''}`);
            }
            if (/separator|divider|hairline/.test(classes) && !onAccent(actor, root)) {
                dividers++;
                const color = node.get_background_color();
                const border = node.get_border_color(St.Side.TOP);
                for (const [kind, c] of [['bg', color], ['border', border]]) {
                    if (c.alpha > 0 && !grey(c))
                        bad.push(`${name(actor)} ${kind}=${c.to_string()}`);
                }
            }
        }
        check(`popup-ink: ${label} text and dividers neutral`, bad.length === 0,
            {texts, dividers, bad: bad.slice(0, 12), more: Math.max(0, bad.length - 12)});
    };
    const surface = async (label, open, root, frame, close) => {
        try {
            await open();
            await wait(900);
            check(`popup-ink: ${label} stays unblurred`, unblurredSurface(root()));
            inspect(label, root());
            await shot(`ink-${label}`, frame?.() ?? root(), 48);
        } catch (e) {
            log(`popup-ink: ${label}: ERROR ${e}`);
        } finally {
            await close?.();
            await wait(500);
        }
    };
    const bg = Main.layoutManager._backgroundGroup.get_children()
        .find(actor => actor._backgroundMenu && actor.visible);
    const desktop = bg?._backgroundMenu;
    if (desktop) {
        await surface('desktop-menu', () => {
            const m = Main.layoutManager.primaryMonitor;
            Main.layoutManager.setDummyCursorGeometry(m.x + m.width / 3, m.y + m.height / 3, 0, 0);
            desktop.open({animate: false});
        }, () => desktop.box, () => desktop._boxPointer, () => desktop.close({animate: false}));
    }
    const bar = features.get('taskbar')?._bars?.[0];
    if (bar) {
        await surface('taskbar-menu', () => bar.popupMenu(bar.width / 2), () => bar._menu.box,
            () => bar._menu._boxPointer, () => bar._menu.close({animate: false}));
    }
    const qs = Main.panel.statusArea.quickSettings.menu;
    await surface('quick-settings', () => qs.open({animate: false}), () => qs.box, () => qs._boxPointer, null);
    const power = features.get('quick-settings')?._powerMenu;
    const powerButton = walk(qs.box).find(a => a.has_style_class_name?.('andromeda-qs-power'));
    if (power && powerButton) {
        await surface('power-menu', () => powerButton.emit('clicked', 1), () => power.box,
            () => qs._boxPointer, () => power.close({animate: false}));
    }
    qs.close({animate: false});
    await wait(500);
    const date = Main.panel.statusArea.dateMenu.menu;
    await surface('calendar', () => date.open({animate: false}), () => date.box, () => date._boxPointer,
        () => date.close({animate: false}));
    const tray = features.get('notifications')?._panel?.menu;
    if (tray) {
        await surface('notifications', () => {
            const source = new MessageTray.Source({title: 'Probe', iconName: 'dialog-information-symbolic'});
            Main.messageTray.add(source);
            source.addNotification(new MessageTray.Notification({source, title: 'Design review',
                body: 'Notes from the meeting are ready to read.'}));
            tray.open({animate: false});
        }, () => tray.box, () => tray._boxPointer, () => tray.close({animate: false}));
    }
    const clip = features.get('clipboard');
    if (clip) {
        await surface('clipboard', () => {
            clip._items = ['Remember the design review notes', 'https://example.org/notes']
                .map(text => clip._text(text));
            clip._refresh();
            clip._togglePopup();
        }, () => clip._popup.box, () => clip._popup._boxPointer, () => clip._popup.close({animate: false}));
    }
    const tote = features.get('tote')?._panel?.menu;
    if (tote) {
        await surface('tote', () => tote.open({animate: false}), () => tote.box, () => tote._boxPointer,
            () => tote.close({animate: false}));
    }
    const quickInsert = features.get('quick-insert');
    if (quickInsert) {
        await surface('quick-insert', () => {
            if (!quickInsert.isOpen)
                quickInsert._toggle();
        }, () => quickInsert._root ?? quickInsert._sheet, () => quickInsert._sheet, async () => {
            if (quickInsert.isOpen)
                quickInsert._toggle();
            await poll(() => !quickInsert.isOpen && !quickInsert._root, 2000);
        });
    }
    const osd = features.get('osd');
    for (const [kind, icon, level, text] of [['volume', 'audio-volume-high-symbolic', 0.5, null],
        ['generic', 'microphone-sensitivity-muted-symbolic', null, 'Microphones']]) {
        await surface(`osd-${kind}`, () => Main.osdWindowManager.showAll(new Gio.ThemedIcon({name: icon}), text, level, 1),
            () => osd._windows[Main.layoutManager.primaryIndex].actor, null, () => Main.osdWindowManager.hideAll());
    }
}

// PROBE_MODE=slowmo: animations at 1/10 speed; films the taskbar label and the desktop menu,
// logging the label's geometry on every frame.
async function slowmoProbe(ext, check) {
    Main.overview.hide();
    await wait(1200);
    const settings = St.Settings.get();
    const saved = settings.slow_down_factor;
    const feature = ext.stateObj._features.get('taskbar');
    const bar = feature._bars[0];
    const tooltip = feature._tooltip;
    const label = feature._tooltipLabel;
    let frame = 0;
    const paintId = global.stage.connect('after-paint', () => {
        if (!tooltip.visible)
            return;
        const [lx, ly] = label.get_transformed_position();
        log(`slowmo: frame ${frame++} t=${(GLib.get_monotonic_time() / 1000).toFixed(0)} x=${tooltip.x} y=${tooltip.y} ` +
            `w=${tooltip.width} tx=${tooltip.translation_x.toFixed(1)} ty=${tooltip.translation_y.toFixed(1)} ` +
            `s=${tooltip.scale_x.toFixed(3)} o=${tooltip.opacity} label=${lx.toFixed(1)},${ly.toFixed(1)} ${label.width}x${label.height} ` +
            `text=${label.text} alloc=${label.allocation.x1},${label.allocation.y1}-${label.allocation.x2},${label.allocation.y2}`);
    });
    const film = async (name, count, gap) => {
        for (let i = 0; i < count; i++) {
            await shot(`slowmo-${name}-${String(i).padStart(2, '0')}`, bar, 140);
            await wait(gap);
        }
    };
    try {
        settings.slow_down_factor = 10;
        const buttons = [...bar.buttons.values()].filter(button => button.mapped && !button.app.get_windows().length);
        const [a, b] = buttons;
        a.hover = true;
        feature.queueTooltip(a);
        await wait(290);
        await film('open', 10, 150);
        a.hover = false;
        feature.queueTooltipHide(a);
        b.hover = true;
        feature.queueTooltip(b);
        await film('slide', 10, 150);
        b.hover = false;
        feature.queueTooltipHide(b);
        await film('hide', 6, 150);
        await wait(1500);
        const bg = Main.layoutManager._backgroundGroup.get_children()
            .find(actor => actor._backgroundMenu && actor.visible);
        const desktop = bg?._backgroundMenu;
        const m = Main.layoutManager.primaryMonitor;
        Main.layoutManager.setDummyCursorGeometry(Math.round(m.x + m.width / 3), Math.round(m.y + m.height / 3), 0, 0);
        desktop.open(true);
        for (let i = 0; i < 12; i++) {
            await shot(`slowmo-menu-${String(i).padStart(2, '0')}`, global.stage, 0);
            await wait(150);
        }
        await wait(2500);
        await shot('slowmo-menu-final', global.stage, 0);
        const bp = desktop._boxPointer, sep = [...(function* walk(a) { yield a; for (const c of a.get_children()) yield* walk(c); })(desktop.box)]
            .find(a => a.has_style_class_name?.('popup-separator-menu-item-separator') && a.mapped);
        log(`slowmo: menu bp=${bp.get_transformed_position()} scale=${bp.scale_x} sep=${sep?.get_transformed_position()} ` +
            `size=${sep?.get_transformed_size()} effect=${!!sep?.get_effect('andromeda-device-hairline')} res=${sep?.get_resource_scale()}`);
        desktop.close(false);
        await wait(800);
        desktop.open(false);
        await wait(800);
        await shot('slowmo-menu-still', global.stage, 0);
        log(`slowmo: still bp=${bp.get_transformed_position()} sep=${sep?.get_transformed_position()}`);
        desktop.close(false);
    } finally {
        settings.slow_down_factor = saved;
        global.stage.disconnect(paintId);
    }
}

// PROBE_MODE=blur-perf: measure sharp popup motion/idle work with either lock/login blur setting.
async function blurPerfProbe(ext, check) {
    Main.overview.hide();
    await wait(1500);
    const features = ext.stateObj._features;
    const settings = ext.stateObj._settings;
    const savedBlur = settings.get_value('popup-blur-enabled');
    let frames = [];
    let last = 0;
    const paintId = global.stage.connect('after-paint', () => {
        const now = GLib.get_monotonic_time();
        frames.push(last ? (now - last) / 1000 : 0);
        last = now;
    });
    const measure = async (name, open, close, actor) => {
        frames = [];
        last = 0;
        await open();
        await wait(700);
        check(`blur-perf: ${name} has no non-lock blur`, unblurredSurface(actor()));
        const opening = frames.slice(1);
        frames = [];
        last = 0;
        await wait(2000);
        const idle = frames.length;
        await close();
        await wait(700);
        const max = Math.max(0, ...opening);
        const avg = opening.length ? opening.reduce((a, b) => a + b, 0) / opening.length : 0;
        log(`blur-perf: ${name} blur=${settings.get_boolean('popup-blur-enabled')} open frames=${opening.length} ` +
            `avg=${avg.toFixed(1)}ms max=${max.toFixed(1)}ms idle2s=${idle} each=${opening.map(f => f.toFixed(0)).join(',')}`);
        return {idle, max};
    };
    const qs = Main.panel.statusArea.quickSettings.menu;
    const date = Main.panel.statusArea.dateMenu.menu;
    const tray = features.get('notifications')?._panel?.menu;
    const clip = features.get('clipboard');
    const bg = Main.layoutManager._backgroundGroup.get_children().find(a => a._backgroundMenu && a.visible);
    const desktop = bg?._backgroundMenu;
    const m = Main.layoutManager.primaryMonitor;
    const surfaces = [
        ['quick-settings', () => qs.open(), () => qs.close(), () => qs.box],
        ['calendar', () => date.open(), () => date.close(), () => date.box],
        ['notifications', () => tray?.open(), () => tray?.close(), () => tray?.box],
        ['clipboard', () => clip?._togglePopup(), () => clip?._popup.close(), () => clip._popup.box],
        ['desktop-menu', () => {
            Main.layoutManager.setDummyCursorGeometry(Math.round(m.x + m.width / 3), Math.round(m.y + m.height / 3), 0, 0);
            desktop.open(true);
        // 16 Rev 2: the box is transparent; its two section containers carry the fill.
        }, () => desktop.close(true), () => desktop.box.get_children().find(child =>
            child.has_style_class_name?.('andromeda-desktop-menu-section')) ?? desktop.box],
        ['osd', () => Main.osdWindowManager.showAll(new Gio.ThemedIcon({name: 'audio-volume-high-symbolic'}), null, 0.5, 1),
            () => Main.osdWindowManager.hideAll(), () => features.get('osd')._windows[Main.layoutManager.primaryIndex].actor],
        ['nothing', () => {}, () => {}, () => Main.panel],
    ].filter(([name]) => (name !== 'notifications' || tray) && (name !== 'clipboard' || clip));
    try {
        for (const blur of [true, false]) {
            settings.set_boolean('popup-blur-enabled', blur);
            await wait(800);
            for (const [name, open, close, actor] of surfaces) {
                await measure(`${name}-first`, open, close, actor);
                const {idle} = await measure(name, open, close, actor);
                if (name !== 'osd')
                    check(`blur-perf: ${name} idle draws no frames; blur key=${blur}`, idle <= 2, {idle});
            }
        }
    } finally {
        settings.set_value('popup-blur-enabled', savedBlur);
        global.stage.disconnect(paintId);
    }
}

// PROBE_MODE=qi-more: traces an outside click while Drop-in's More menu is open.
async function qiMoreProbe(ext, check) {
    Main.overview.hide();
    await wait(1200);
    const feature = ext.stateObj._features.get('quick-insert');
    const pointer = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const m = Main.layoutManager.primaryMonitor;
    pointer.notify_absolute_motion(GLib.get_monotonic_time(), m.x + m.width / 2, m.y + m.height / 3);
    await wait(100);
    log(`qi-more: before open modal=${Main.modalCount} overview=${Main.overview.visible} actionMode=${Main.actionMode} enabled=${feature._enabled}`);
    await poll(() => Main.modalCount === 0 && !Main.overview.visible, 5000);
    log(`qi-more: before open 2 modal=${Main.modalCount} grabs=${global.stage.get_grab_actor?.()}`);
    feature.open();
    log(`qi-more: right after open open=${feature.isOpen} revoked=${feature._grab?.is_revoked?.()}`);
    await wait(800);
    const state = tag => log(`qi-more: ${tag} open=${feature.isOpen} more=${feature._moreMenu?.isOpen} modal=${Main.modalCount} ` +
        `active=${!!feature._moreManager?.activeMenu} mgrGrab=${!!feature._moreManager?._grab} sheet=${feature._surfaces?.get_transformed_position()} ` +
        `${feature._surfaces?.get_transformed_size()} focus=${global.stage.get_key_focus()?.constructor.name}`);
    state('opened');
    feature._moreButton.emit('clicked', 1);
    await wait(600);
    state('more clicked');
    const menu = feature._moreMenu;
    const trace = [];
    const ids = [[menu.actor, 'menu'], [feature._root, 'root'], [global.stage, 'stage']].map(([actor, name]) =>
        [actor, actor.connect('captured-event', (_a, event) => {
            const t = event.type();
            if (t === Clutter.EventType.BUTTON_PRESS || t === Clutter.EventType.BUTTON_RELEASE)
                trace.push(`${name}:${t === Clutter.EventType.BUTTON_PRESS ? 'press' : 'release'}->${global.stage.get_event_actor(event)?.constructor.name}`);
            return Clutter.EVENT_PROPAGATE;
        })]);
    const x = m.x + 40, y = m.y + m.height - 140;
    pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
    await wait(50);
    pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
    await wait(100);
    log(`qi-more: pointer ${global.get_pointer().slice(0, 2)} actorAt=${global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y)}`);
    pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
    await wait(30);
    state('after press');
    pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    await wait(600);
    state('after release');
    log(`qi-more: trace ${trace.join(' ')}`);
    for (const [actor, id] of ids) {
        try { actor.disconnect(id); } catch {}
    }
    pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
    pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    await wait(600);
    state('second click');
    feature.close?.();
}

// PROBE_MODE=blur (spec 30 Rev 8): all non-lock surfaces stay sharp and opaque with either key value.
async function blurProbe(ext, check) {
    const features = ext.stateObj._features;
    const settings = ext.stateObj._settings;
    const savedBlur = settings.get_value('popup-blur-enabled');
    let drawer = null;
    const drawerSurface = async name => {
        check(`blur: ${name} unblurred and opaque`, drawer.isOpen && unblurredSurface(drawer._panel) &&
            unblurredSurface(drawer._actor) && drawer._panel.get_theme_node().get_background_color().alpha === 255);
        await shot(`blur-${name}`, drawer._panel, 48);
    };
    // Busy stripes reveal any accidental translucency in the screenshots.
    const stripes = new St.Widget({width: global.stage.width, height: global.stage.height,
        style: 'background-gradient-direction: horizontal; background-gradient-start: #d23a2a; ' +
            'background-gradient-end: #2a6ad2;'});
    for (let i = 0; i < 24; i++) {
        stripes.add_child(new St.Widget({x: i * global.stage.width / 24, y: 0,
            width: global.stage.width / 48, height: global.stage.height,
            style: `background-color: ${i % 3 ? '#f4f0e0' : '#151515'};`}));
    }
    global.window_group.add_child(stripes);
    const seen = [];
    const surface = async (name, open, actor, frame, close) => {
        try {
            await open();
            await wait(700);
            const target = actor();
            // Settings changes below can rebuild a surface; a destroyed one keeps its classes.
            const entry = [name, target];
            seen.push(entry);
            target?.connect('destroy', () => {
                entry[1] = null;
            });
            check(`blur: ${name} unblurred and opaque`, unblurredSurface(target) &&
                target.get_theme_node().get_background_color().alpha === 255,
                {style: target?.get_style_class_name?.(), alpha: target?.get_theme_node().get_background_color().alpha});
            await shot(`blur-${name}`, frame?.() ?? target, 48);
        } catch (e) {
            log(`blur: ${name}: ERROR ${e}`);
        } finally {
            await close?.();
            await wait(400);
        }
    };
    const pass = async suffix => {
        const qs = Main.panel.statusArea.quickSettings.menu;
        const bg = Main.layoutManager._backgroundGroup.get_children()
            .find(actor => actor._backgroundMenu && actor.visible);
        const desktop = bg?._backgroundMenu;
        if (desktop) {
            await surface(`desktop-menu${suffix}`, () => {
                const m = Main.layoutManager.primaryMonitor;
                Main.layoutManager.setDummyCursorGeometry(m.x + m.width / 3, m.y + m.height / 3, 0, 0);
                desktop.open({animate: false});
            // 16 Rev 2: the box is transparent; the menu surface's main section carries the fill.
            }, () => desktop._boxPointer.bin.get_child()?.main ?? desktop.box,
            () => desktop._boxPointer, () => desktop.close({animate: false}));
        }
        const bar = features.get('taskbar')?._bars?.[0];
        if (bar) {
            // Spec 36 Rev 3: the bar menu's box is clear; its group cards carry the surface.
            await surface(`taskbar-menu${suffix}`, () => bar.popupMenu(bar.width / 2),
                () => bar._menu._boxPointer.bin.get_child()?._backings
                    ?.find(backing => backing.get_parent().visible) ?? bar._menu.box,
                () => bar._menu._boxPointer, () => bar._menu.close({animate: false}));
        }
        await surface(`quick-settings${suffix}`, () => qs.open({animate: false}),
            () => qs.box, () => qs._boxPointer, null);
        const power = features.get('quick-settings')?._powerMenu;
        const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
        const powerButton = walk(qs.box).find(a => a.has_style_class_name?.('andromeda-qs-power'));
        if (power && powerButton) {
            await surface(`power-menu${suffix}`, () => powerButton.emit('clicked', 1),
                () => power.box, () => qs._boxPointer, () => power.close({animate: false}));
        }
        qs.close({animate: false});
        await wait(400);
        const date = Main.panel.statusArea.dateMenu.menu;
        await surface(`calendar${suffix}`, () => date.open({animate: false}), () => date.box,
            () => date._boxPointer, () => date.close({animate: false}));
        const tray = features.get('notifications')?._panel?.menu;
        if (tray) {
            await surface(`notifications${suffix}`, () => tray.open({animate: false}), () => tray.box,
                () => tray._boxPointer, () => tray.close({animate: false}));
        }
        const clip = features.get('clipboard');
        if (clip) {
            await surface(`clipboard${suffix}`, () => {
                clip._items = ['Remember the design review notes', 'https://example.org/notes']
                    .map(text => clip._text(text));
                clip._refresh();
                clip._togglePopup();
            }, () => clip._popup.box, () => clip._popup._boxPointer, () => clip._popup.close({animate: false}));
        }
        const tote = features.get('tote')?._panel?.menu;
        if (tote) {
            await surface(`tote${suffix}`, () => tote.open({animate: false}), () => tote.box,
                () => tote._boxPointer, () => tote.close({animate: false}));
        }
        const quickInsert = features.get('quick-insert');
        if (quickInsert) {
            await surface(`quick-insert-sheet${suffix}`, () => {
                if (!quickInsert.isOpen)
                    quickInsert._toggle();
            }, () => quickInsert._sheet, () => quickInsert._surfaces, async () => {
                if (quickInsert.isOpen)
                    quickInsert._toggle();
                await poll(() => !quickInsert.isOpen && !quickInsert._root, 2000);
            });
        }
        if (quickInsert) {
            await surface(`quick-insert-tones${suffix}`, async () => {
                quickInsert.open();
                await poll(() => quickInsert._characters && quickInsert._surfaces.opacity === 255);
                quickInsert._showTones(quickInsert._entry, {e: '👍', n: 'Thumbs up', t: ['👍🏻', '👍🏿']});
            }, () => quickInsert._tones, null, async () => {
                quickInsert.close(false);
                await poll(() => !quickInsert._root);
            });
        }
        const taskbar = features.get('taskbar');
        if (taskbar) {
            check(`blur: previews and tooltip${suffix} stay unblurred`,
                unblurredSurface(taskbar._previews) && unblurredSurface(taskbar._tooltipLabel));
        }
        const overlay = features.get('magic-pointer')?._overlay;
        if (overlay) {
            try {
                check(`blur: Magic Pointer${suffix} opens`, await overlay.open());
                overlay._buildPrompt();
                check(`blur: Magic Pointer hint and card${suffix} stay unblurred and opaque`,
                    [overlay._hintSurface, overlay._card].every(actor => unblurredSurface(actor) &&
                        actor.get_theme_node().get_background_color().alpha === 255));
            } finally {
                overlay.close(false);
            }
        }
        const surfaceBar = features.get('taskbar')?._bars?.[0]?._surface;
        if (surfaceBar) {
            await surface(`taskbar${suffix}`, () => {}, () => surfaceBar,
                () => features.get('taskbar')._bars[0], null);
        }
        const osd = features.get('osd');
        for (const [kind, icon, level, label] of [
            ['volume', 'audio-volume-high-symbolic', 0.5, null],
            ['brightness', 'display-brightness-symbolic', 0.5, null],
            ['keyboard', 'keyboard-brightness-symbolic', 0.66, null],
            ['generic', 'microphone-sensitivity-muted-symbolic', null, 'Microphones'],
        ]) {
            const primary = () => osd._windows[Main.layoutManager.primaryIndex];
            await surface(`osd-${kind}${suffix}`,
                () => Main.osdWindowManager.showAll(new Gio.ThemedIcon({name: icon}), label, level, 1),
                () => primary().actor, null, () => Main.osdWindowManager.hideAll());
            if (kind === 'generic' && suffix === '-on') {
                const m = Main.layoutManager.primaryMonitor;
                const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                Main.osdWindowManager.showAll(new Gio.ThemedIcon({name: icon}), label, null, 1);
                await wait(500);
                const a = primary().actor;
                const bottom = a.y + a.height;
                const barTop = m.y + m.height - 56 * scale;
                check('blur: generic OSD sits 12 px above the taskbar', Math.abs(barTop - 12 * scale - bottom) <= 1,
                    {bottom, barTop, alwaysShow: settings.get_boolean('taskbar-always-show')});
                Main.osdWindowManager.hideAll();
                await wait(300);
            }
        }
    };
    try {
        settings.set_boolean('popup-blur-enabled', true);
        await wait(800);
        await pass('-on');
        // Auto-hide must place bottom OSDs exactly where always-show does.
        const always = settings.get_boolean('taskbar-always-show');
        settings.set_boolean('taskbar-always-show', !always);
        await wait(800);
        const osd = features.get('osd');
        const m = Main.layoutManager.primaryMonitor;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        Main.osdWindowManager.showAll(new Gio.ThemedIcon({name: 'airplane-mode-symbolic'}), 'Airplane mode', null, 1);
        await wait(500);
        const a = osd._windows[Main.layoutManager.primaryIndex].actor;
        check('blur: OSD placement ignores taskbar auto-hide',
            Math.abs(m.y + m.height - 56 * scale - 12 * scale - (a.y + a.height)) <= 1,
            {bottom: a.y + a.height, alwaysShow: !always});
        Main.osdWindowManager.hideAll();
        settings.set_boolean('taskbar-always-show', always);
        await wait(500);
        await featureReady(ext, 'app-drawer');
        drawer = features.get('app-drawer');
        drawer.open();
        await wait(700);
        await drawerSurface('app-drawer');
        settings.set_boolean('popup-blur-enabled', false);
        await wait(1500);
        await drawerSurface('app-drawer-off-live');
        drawer.close(false);
        for (const [name, actor] of seen) {
            if (!actor)
                continue;
            try {
                check(`blur: ${name} unblurred when the key is off`,
                    unblurredSurface(actor) && actor.get_theme_node().get_background_color().alpha === 255);
            } catch (e) {
                if (!(e instanceof Error) || !/disposed|finalized/.test(`${e}`))
                    throw e;
            }
        }
        seen.length = 0;
        await pass('-off').catch(e => log(`blur: off pass ERROR ${e}`));
        drawer.open();
        await wait(700);
        await drawerSurface('app-drawer-open-off');
        settings.set_boolean('popup-blur-enabled', true);
        await wait(1000);
        await drawerSurface('app-drawer-restored-live');
    } finally {
        drawer?.close(false);
        settings.set_value('popup-blur-enabled', savedBlur);
        stripes.destroy();
    }
}

// PROBE_MODE=keyboard: OSD and QS tile against a fake gsd-power Keyboard service.
async function keyboardOsd(ext, check) {
    const logOffset = shellLogOffset();
    await probeScale(check);
    const osdFeature = () => ext.stateObj._features.get('osd');
    const keyboard = fakeKeyboardBacklight(3);
    const {writes} = keyboard;
    try {
        const setSteps = async steps => {
            keyboard.setSteps(steps);
            return poll(() => osdFeature().keyboard?.Steps === steps, 3000);
        };
        let live = await poll(() => osdFeature().keyboard?.Steps === 3, 3000);
        log(`kbd: proxy picked up the late service without re-enable: ${live}`);
        if (!live) {
            disableAndromeda();
            await waitForState(ext, 2);
            Main.extensionManager.enableExtension('andromeda@kent');
            await waitForState(ext, 1);
            await featureReady(ext);
            live = await poll(() => osdFeature().keyboard?.Steps === 3, 3000);
        }
        check('kbd: proxy sees fake service', live);
        const icon = new Gio.ThemedIcon({name: 'keyboard-brightness-symbolic'});
        const primary = () => osdFeature()._windows[Main.layoutManager.primaryIndex];
        const pointer = global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        const move = async (x, y) => {
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
            await wait(30);
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
            await poll(() => {
                const [px, py] = global.get_pointer();
                return Math.abs(px - x) <= 1 && Math.abs(py - y) <= 1;
            }, 1000);
        };
        const click = async actor => {
            const [x, y] = actor.get_transformed_position();
            const [w, h] = actor.get_transformed_size();
            await move(Math.round(x + w / 2), Math.round(y + h / 2));
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            await wait(40);
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
            await wait(150);
        };
        const away = () => move(5, Math.round(global.stage.height / 2));
        const geometry = (osd, name) => {
            const m = Main.layoutManager.monitors[osd.monitor];
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const [x, y] = osd.actor.get_transformed_position();
            const [w, h] = osd.actor.get_transformed_size();
            log(`kbd: ${name} box x=${x} y=${y} w=${w} h=${h} monitor=${m.width}x${m.height} scale=${scale}`);
            check(`${name}: centered`, Math.abs(x + w / 2 - m.x - m.width / 2) <= 2, {x, w});
            const area = Main.sessionMode.currentMode === 'user'
                ? Main.layoutManager.getWorkAreaForMonitor(osd.monitor) : m;
            const bars = ext.stateObj._features.get('taskbar')?._bars ?? [];
            const hasTaskbar = Main.sessionMode.currentMode === 'user' &&
                bars.some(b => b.visible && b.monitorIndex === osd.monitor);
            const bottomOffset = (hasTaskbar ? 12 : 48) * scale;
            check(`${name}: spaced above the taskbar or bottom edge`,
                Math.abs(area.y + area.height - y - h - bottomOffset) <= 2, {y, h});
            if (Main.sessionMode.currentMode === 'user') {
                for (const bar of bars.filter(b => b.visible && b.monitorIndex === osd.monitor)) {
                    const [, barY] = bar.get_transformed_position();
                    const [, barHeight] = bar.get_transformed_size();
                    check(`${name}: above taskbar`, barHeight > 0 && y + h <= barY + 2,
                        {bottom: y + h, barY, barHeight});
                }
            }
            check(`${name}: inside the monitor`, x >= m.x && x + w <= m.x + m.width, {x, w});
        };
        await away();

        for (const steps of [2, 3, 4, 5, 10]) {
            check(`kbd steps=${steps}: proxy updated`, await setSteps(steps));
            const count = steps - 1;
            for (let k = 0; k <= count; k++) {
                Main.osdWindowManager.showAll(icon, null, k / count, 1);
                await wait(150);
                const osd = primary();
                const name = `kbd steps=${steps} level=${k}/${count}`;
                check(`${name}: segmented keyboard OSD`, osd.actor.visible && osd.kind === 'keyboard' &&
                    osd.segments?.length === count && !osd.slider, {kind: osd.kind, segments: osd.segments?.length});
                const lit = osd.segments.filter(b => b.checked).length;
                check(`${name}: ${k} lit`, lit === k, {lit});
                check(`${name}: lit segments come first`, osd.segments.every((b, i) => b.checked === (i < k)));
                if (k === 0) {
                    const classes = osd.segments.map(b => b.style_class).join(' | ');
                    log(`kbd: steps=${steps} classes: ${classes}`);
                    check(`${name}: first/last rounding`, count === 1
                        ? osd.segments[0].has_style_class_name('chromeos-osd-segment-only')
                        : osd.segments[0].has_style_class_name('chromeos-osd-segment-first') &&
                          osd.segments[count - 1].has_style_class_name('chromeos-osd-segment-last'));
                    geometry(osd, `kbd steps=${steps}`);
                }
                if (k === Math.ceil(count / 2) || k === count)
                    await shot(`kbd-steps${steps}-level${k}`, osd.actor, 24);
            }
            // Real pointer clicks on each segment write the level through D-Bus.
            const osd = primary();
            for (let n = count; n >= 1; n--) {
                writes.length = 0;
                await click(osd.segments[n - 1]);
                await poll(() => writes.length > 0, 1000);
                const expect = Math.trunc(100 * n / count);
                check(`kbd steps=${steps}: click segment ${n} writes ~${expect}`,
                    writes.length === 1 && Math.abs(writes[0] - 100 * n / count) < 1, {writes: [...writes]});
                check(`kbd steps=${steps}: click segment ${n} lights ${n}`,
                    osd.segments.filter(b => b.checked).length === n && osd.actor.visible);
            }
            check(`kbd steps=${steps}: hover holds after clicks`, osd.actor.visible && osd.held && !osd._hideTimeoutId);
            await move(osd.segments[0].get_transformed_position()[0] + 10, osd.segments[0].get_transformed_position()[1] + 10);
            await shot(`kbd-steps${steps}-hover-first`, osd.actor, 24);
            await away();
            await wait(1700);
            check(`kbd steps=${steps}: hides 1.5 s after the pointer leaves`, !osd.actor.visible);
        }

        // Three-segment fallback: Steps outside 2..10.
        for (const steps of [0, 20]) {
            const name = `kbd fallback steps=${steps}`;
            const count = 3;
            check(`${name}: proxy updated`, await setSteps(steps));
            Main.osdWindowManager.showAll(icon, null, 0.4, 1);
            await wait(200);
            const osd = primary();
            check(`${name}: segmented keyboard OSD`, osd.kind === 'keyboard' && !osd.slider &&
                osd.segments?.length === count && osd.actor.visible, {kind: osd.kind, segments: osd.segments?.length});
            const expectedLit = Math.round(0.4 * count);
            const lit = osd.segments.filter(b => b.checked).length;
            check(`${name}: ${expectedLit} lit`, lit === expectedLit, {lit});
            geometry(osd, name);
            await shot(`kbd-fallback-steps${steps}`, osd.actor, 24);
            writes.length = 0;
            await click(osd.segments[1]);
            await poll(() => writes.length > 0, 1000);
            const expect = Math.trunc(100 * 2 / count);
            check(`${name}: click segment 2 writes ~${expect}`,
                writes.length === 1 && Math.abs(writes[0] - 100 * 2 / count) < 1, {writes: [...writes]});
            check(`${name}: click segment 2 lights 2`,
                osd.segments.filter(b => b.checked).length === 2 && osd.actor.visible);
            await shot(`kbd-fallback-steps${steps}-after-click`, osd.actor, 24);
            await away();
            await wait(1700);
            check(`${name}: hides after leave`, !osd.actor.visible);
        }

        // Switching Steps while the OSD is up rebuilds in place.
        await setSteps(3);
        Main.osdWindowManager.showAll(icon, null, 0.5, 1);
        await wait(150);
        await setSteps(5);
        Main.osdWindowManager.showAll(icon, null, 0.5, 1);
        await wait(150);
        check('kbd: steps change while visible rebuilds', primary().segments?.length === 4 &&
            primary().segments.filter(b => b.checked).length === 2);
        Main.osdWindowManager.hideAll();
        await wait(300);

        // gsd-media-keys path: ShowOSD over D-Bus from an allowed sender.
        await setSteps(3);
        const script = `import Gio from 'gi://Gio';
            import GLib from 'gi://GLib';
            const loop = new GLib.MainLoop(null, false);
            Gio.bus_own_name(Gio.BusType.SESSION, 'org.gnome.SettingsDaemon.MediaKeys', 0, null, () => {
                GLib.timeout_add(0, 800, () => {
                    Gio.DBus.session.call('org.gnome.Shell', '/org/gnome/Shell', 'org.gnome.Shell', 'ShowOSD',
                        new GLib.Variant('(a{sv})', [{icon: new GLib.Variant('s', 'keyboard-brightness-symbolic'),
                            level: new GLib.Variant('d', 0.5)}]), null, 0, 3000, null, (c, r) => {
                            try { c.call_finish(r); print('ok'); } catch (e) { print('err ' + e.message); }
                            loop.quit();
                        });
                    return false;
                });
            }, null);
            GLib.timeout_add(0, 5000, () => { loop.quit(); return false; });
            loop.run();`;
        const scriptPath = `${out}/kbd-show-osd.js`;
        GLib.file_set_contents(scriptPath, script);
        const proc = Gio.Subprocess.new(['gjs', '-m', scriptPath],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE);
        const [, stdout] = await new Promise(resolve => proc.communicate_utf8_async(null, null,
            (p, r) => resolve(p.communicate_utf8_finish(r))));
        check('kbd: D-Bus ShowOSD call succeeds', proc.get_successful() && stdout.trim() === 'ok', {stdout});
        await wait(150);
        check('kbd: D-Bus ShowOSD from MediaKeys shows the segmented OSD', primary().actor.visible &&
            primary().kind === 'keyboard' && primary().segments?.length === 2 &&
            primary().segments.filter(b => b.checked).length === 1);
        check('kbd: no stock OSD window', Main.osdWindowManager._osdWindows.every(w => !w.visible));
        Main.osdWindowManager.hideAll();
        await wait(300);

        // Quick Settings keyboard tile (stock KeyboardBrightnessToggle, restyled by Andromeda).
        const qs = Main.panel.statusArea.quickSettings;
        const tile = qs._backlight?.quickSettingsItems[0];
        for (const steps of [3, 5]) {
            await setSteps(steps);
            await wait(100);
            check(`kbd QS steps=${steps}: tile visible`, !!tile?.visible, {tile: !!tile});
            check(`kbd QS steps=${steps}: expected brightness control`, steps === 3
                ? tile._discreteItem.visible && !tile._sliderItem.visible && tile._discreteItem.nLevels === 3
                : tile._sliderItem.visible && !tile._discreteItem.visible);
            qs.menu.open();
            await wait(700);
            await shot(`kbd-qs-steps${steps}`, qs.menu._boxPointer, 8);
            tile.menu.open();
            await wait(700);
            await shot(`kbd-qs-steps${steps}-menu`, qs.menu._boxPointer, 8);
            if (steps === 3) {
                const buttons = [...tile._discreteItem._levelButtons.values()].map(b => b.button);
                writes.length = 0;
                await click(buttons[1]);
                await poll(() => writes.length > 0, 1000);
                check('kbd QS: Low writes 50', writes.length === 1 && writes[0] === 50, {writes: [...writes]});
                check('kbd QS: Low is checked', buttons[1].checked);
                await shot(`kbd-qs-steps3-menu-low`, qs.menu._boxPointer, 8);
            }
            tile.menu.close();
            await wait(600);
            qs.menu.close();
            await wait(700);
        }
        // While QS is open, a key press must not show the level OSD over it.
        qs.menu.open();
        await wait(500);
        Main.osdWindowManager.showAll(icon, null, 1, 1);
        check('kbd: QS open suppresses keyboard OSD', osdFeature()._windows.every(o => !o.actor.visible));
        qs.menu.close();
        await wait(600);
    } finally {
        keyboard.destroy();
    }

    const errors = shellErrorsSince(logOffset, /CRITICAL|JS ERROR/);
    const warnings = stageViewWarningsSince(logOffset);
    check('kbd: no shell errors or stage view warnings', errors.length === 0 && warnings.length === 0,
        {errors, warnings});
}

function checkShutdownApps(check) {
    const system = Shell.AppSystem.get_default();
    // get_running() omits STARTING apps. Include Shell's installed app cache too.
    const apps = new Set(system.get_running());
    for (const info of system.get_installed()) {
        const app = system.lookup_app(info.get_id());
        if (app && app.state !== Shell.AppState.STOPPED)
            apps.add(app);
    }
    const offenders = [...apps].filter(app => !app.get_n_windows()).map(app => ({
        id: app.get_id(), state: app.state === Shell.AppState.STARTING ? 'STARTING' : 'RUNNING',
    }));
    check('shutdown: no app left starting or running without windows', !offenders.length, {offenders});
}

async function shutdownProbe(ext, check) {
    check('shutdown: isolated settings backend', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    Main.overview.hide();
    check('shutdown: desktop ready', await poll(() => !Main.overview.visible && Main.modalCount === 0, 2000));
    const extension = ext.stateObj;
    extension._settings.set_boolean('quick-insert-enabled', true);
    await featureReady(ext, 'quick-insert');
    const insert = extension._features.get('quick-insert');
    await insert.open();
    check('shutdown: starts with a popup modal', !!insert._grab && Main.modalCount > 0);
    Main.panel.connect('destroy', () => {
        check('shutdown: all features stopped before stock panel destroy',
            extension._shuttingDown && !extension._features);
    });
    // LayoutManager's earlier shutdown listener destroys uiGroup. Inspect only
    // surviving stage/JS state from this later listener, after that traversal.
    global.connect('shutdown', () => {
        checkShutdownApps(check);
        check('shutdown: no modal or stage grab after UI destruction',
            Main.modalCount === 0 && !global.stage.get_grab_actor(),
            {modalCount: Main.modalCount, grab: global.stage.get_grab_actor()?.toString()});
        log('DONE');
    });
    await finishMutterProfile();
    driver._removeLogHandlers();
    global.context.terminate();
}

function retainVirtualDevices() {
    const seat = global.stage.context.get_backend().get_default_seat();
    const create = seat.create_virtual_device.bind(seat);
    seat.create_virtual_device = (...args) => {
        const device = create(...args);
        retainedVirtualDevices.push(device);
        return device;
    };
}

async function taskbarAttention(ext, check) {
    if (!['keyfile', 'memory'].includes(GLib.getenv('GSETTINGS_BACKEND')))
        throw new Error('taskbarAttention requires isolated settings');
    const {ATTENTION_GLOW_HOLD, HOP_SEQUENCE, attentionGlowOpacity} =
        await import(`file://${ext.path}/lib/attentionMotion.js`);
    const holdOpacity = Math.round(255 * ATTENTION_GLOW_HOLD);
    const settings = ext.stateObj._settings;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    const keys = ['taskbar-attention', 'taskbar-always-show', 'taskbar-window-titles', 'taskbar-position', 'bar-size'];
    const saved = [...keys.map(key => [settings, key]), [global.settings, 'favorite-apps'],
        [desktop, 'enable-animations'], [desktop, 'color-scheme'],
        [notifications, 'show-banners'], [settings, 'focus-end-time']]
        .map(([object, key]) => [object, key, object.get_user_value(key)]);
    const appId = 'org.probe.TaskbarAttention';
    const directory = `${GLib.get_user_data_dir()}/applications`;
    const file = Gio.File.new_for_path(`${directory}/${appId}.desktop`);
    const children = [];
    const hasAttention = button => button?.has_style_class_name('andromeda-taskbar-needs-attention') === true;
    try {
        await probeDesktop(ext, check, 'taskbarAttention');
        const taskbar = await featureReady(ext, 'taskbar');
        const bar = () => taskbar._bars.find(actor => actor.monitorIndex === Main.layoutManager.primaryIndex);
        const button = () => bar()?.buttons.get(`${appId}.desktop`);
        settings.set_boolean('taskbar-attention', true);
        settings.set_boolean('taskbar-window-titles', false);
        settings.set_boolean('taskbar-always-show', true);
        settings.set_string('taskbar-position', 'bottom');
        settings.set_string('bar-size', 'normal');
        desktop.set_boolean('enable-animations', true);
        GLib.mkdir_with_parents(directory, 0o755);
        GLib.file_set_contents(file.get_path(),
            '[Desktop Entry]\nType=Application\nName=Taskbar attention probe\nExec=/usr/bin/true\nIcon=utilities-terminal\n');
        if (!await poll(() => taskbar._appSystem.lookup_app(`${appId}.desktop`), 10000))
            throw new Error('The taskbar attention app was not registered');
        global.settings.set_strv('favorite-apps', [`${appId}.desktop`]);
        const open = async (id, count) => {
            const child = spawnTaskbarWindow(ext, id, `--windows=${count}`);
            children.push(child);
            const pid = Number(child.get_identifier());
            const windows = () => global.display.list_all_windows()
                .filter(window => window.get_pid() === pid && window.get_compositor_private()?.mapped);
            if (!await poll(() => windows().length === count, 5000))
                throw new Error(`Expected ${count} taskbar attention test windows`);
            return windows();
        };
        const [waiting, sibling] = await open(appId, 2);
        const [cover] = await open('org.probe.TaskbarAttentionCover', 1);
        Main.activateWindow(cover);
        await paintFrame();
        cover.maximize();
        const {x, y, width, height} = bar()._monitor;
        globalThis._probePointer.notify_absolute_motion(GLib.get_monotonic_time(), x + width / 2, y + height / 2);
        await motionPreferenceSettled(ext);
        if (!await poll(() => button()?.mapped && !button()._bounceTimeline && !taskbar._rebuildLater &&
            cover.is_maximized() && global.display.focus_window === cover && windowMotionDone(cover), 5000))
            throw new Error('The taskbar attention windows and bar did not settle');
        waiting.set_demands_attention();
        check('taskbarAttention: visible button hops and describes the request', await poll(() =>
            hasAttention(button()) && button().get_accessible().get_description() === 'Needs attention' &&
            button()._attentionTimeline));
        check('taskbarAttention: the running line paints in fixed red', await poll(() => {
            const line = button()._indicator;
            if (!line.mapped)
                return false;
            const {red, green, blue, alpha} = line.get_theme_node().get_background_color();
            return red === 0xdc && green === 0x3a && blue === 0x30 && alpha === 255;
        }));
        const glowCentered = () => {
            const target = button();
            if (!target)
                return false;
            const {_attentionFill: glow, _iconPlate: plate} = target;
            if (!glow.mapped || !glow.has_allocation() || !plate.has_allocation())
                return false;
            const a = allocatedBounds(glow);
            const b = allocatedBounds(plate);
            return a.width > b.width && a.height > b.height &&
                Math.abs(a.x + a.width / 2 - b.x - b.width / 2) <= 1 &&
                Math.abs(a.y + a.height / 2 - b.y - b.height / 2) <= 1;
        };
        check('taskbarAttention: the glow is centered on the normal plate', await poll(glowCentered));
        const repeatArmed = () => !button()._attentionTimeline && button()._attentionGlowTimeline?.is_playing();
        const fireRepeat = () => {
            if (!repeatArmed())
                return false;
            const target = button();
            target._bar._repeatAttention(target);
            return true;
        };
        check('taskbarAttention: the first run ends with a repeat pause', await poll(repeatArmed, 6000));
        check('taskbarAttention: the resting glow is clipped at the monitor bottom and extends inward', await poll(() => {
            const content = bar()._content;
            const glow = button()._attentionFill;
            if (!repeatArmed() || !content.has_clip || !content.has_allocation() || !glow.has_allocation())
                return false;
            const [, clipY, , clipHeight] = content.get_clip();
            const clipTop = allocatedBounds(content).y + clipY;
            const halo = allocatedBounds(glow);
            const bottom = y + height;
            return Math.abs(clipTop + clipHeight - bottom) < 0.5 && halo.bottom > bottom &&
                halo.y >= clipTop && halo.y < bar()._restingRect.y;
        }));
        const pauseGlow = button()._attentionGlowTimeline;
        const pauseOpacity = button()._attentionFill.opacity;
        check('taskbarAttention: the glow pulses during the pause', await poll(() =>
            repeatArmed() && pauseGlow?.is_playing() && Math.abs(button()._attentionFill.opacity - pauseOpacity) >= 2));
        const repeatOpacity = button()._attentionFill.opacity;
        check('taskbarAttention: the pause leads to another run without an opacity jump',
            fireRepeat() && button()._attentionTimeline && !button()._attentionGlowTimeline && !pauseGlow?.is_playing() &&
            button()._attentionFill.opacity === repeatOpacity && repeatOpacity >= Math.round(255 * 0.40));
        const run = button()._attentionTimeline;
        const pulsing = opacity => button()._attentionTimeline === run &&
            Math.abs(button()._attentionFill.opacity - opacity) >= 2;
        button().popupMenu();
        const menu = button()._menu;
        const pulsedWithMenu = run && menu.isOpen && button()._attentionFill.opacity === repeatOpacity &&
            await poll(() => menu.isOpen && pulsing(repeatOpacity), 750);
        const closeOpacity = button()._attentionFill.opacity;
        menu.close({animate: false});
        check('taskbarAttention: opening and closing the menu leaves the run and its pulse going',
            pulsedWithMenu && button()._attentionFill.opacity === closeOpacity &&
            await poll(() => !menu.isOpen && pulsing(closeOpacity), 750));
        const glowHeld = () => !button()._attentionTimeline && !button()._attentionGlowTimeline &&
            !button()._attentionRepeatId && button()._attentionFill.opacity === holdOpacity;
        button().popupMenu();
        check('taskbarAttention: a run ending with the menu open leaves the glow held with no pause',
            menu.isOpen && button()._attentionTimeline === run && await poll(glowHeld, 6000));
        menu.close({animate: false});
        check('taskbarAttention: closing the menu after a run arms a fresh pause', await poll(repeatArmed));
        const pausedGlow = button()._attentionGlowTimeline;
        button().popupMenu();
        const pausedByMenu = menu.isOpen && pausedGlow && !pausedGlow.is_playing() && glowHeld();
        const target = button(), fill = target._attentionFill;
        let writes = 0, lastWrite = -1, finalOpacity = -1;
        // notify::opacity misses writes that round to the previous value.
        Object.defineProperty(fill, 'opacity', {
            configurable: true,
            get() { return this.get_opacity(); },
            set(value) {
                if (target._attentionGlowTimeline) {
                    writes++;
                    lastWrite = target._attentionGlowTimeline.get_elapsed_time();
                    finalOpacity = value;
                }
                this.set_opacity(value);
            },
        });
        try {
            menu.close({animate: false});
            check('taskbarAttention: the menu cancels a pause and closing it arms a fresh one',
                pausedByMenu && await poll(() => repeatArmed() && button()._attentionGlowTimeline !== pausedGlow));
            const elapsed = () => (target._attentionTimeline?.get_progress() ?? 0) * HOP_SEQUENCE;
            await poll(() => elapsed() >= 150, 6000);
            check('taskbarAttention: the four second pause writes at most 135 times including its final frame',
                writes > 0 && writes <= 135 && lastWrite === 4000, {writes, lastWrite});
            const sample = elapsed();
            check('taskbarAttention: the next hop continues the pulse without a blend',
                finalOpacity === Math.round(255 * attentionGlowOpacity(0)) && sample >= 150 && sample < 400 &&
                fill.opacity === Math.round(255 * attentionGlowOpacity(sample)), {finalOpacity, sample, opacity: fill.opacity});
        } finally {
            delete fill.opacity;
        }
        button().emit('clicked', Clutter.BUTTON_PRIMARY);
        check('taskbarAttention: click focuses the waiting window and clears the state', await poll(() =>
            global.display.focus_window === waiting && !hasAttention(button()) &&
            !button().get_accessible().get_description() && !button()._attentionTimeline && !button()._attentionRepeatId &&
            !button()._attentionGlowTimeline));

        Main.activateWindow(cover);
        if (!await poll(() => global.display.focus_window === cover && windowMotionDone(cover), 5000))
            throw new Error('The taskbar attention cover did not regain focus');
        const previews = taskbar._previews;
        previews.showFor(button(), [waiting, sibling], () => [waiting, sibling]);
        const card = window => previews._cards.find(actor => actor._previewWindow === window);
        waiting.set_demands_attention();
        check('taskbarAttention: the open preview updates while the hop stays idle',
            card(waiting)?._attentionRing.visible && !card(sibling)?._attentionRing.visible && !button()._attentionTimeline);
        waiting.unset_demands_attention();
        check('taskbarAttention: the preview ring clears live', !card(waiting)?._attentionRing.visible);
        previews.dismiss();
        settings.set_string('bar-size', 'compact');
        waiting.set_demands_attention();
        check('taskbarAttention: the glow is centered on the offset compact plate', await poll(() =>
            bar()?._plateOffset.y < 0 && glowCentered(), 2000));
        waiting.unset_demands_attention();
        const jumpRunning = () => bar()._attentionJump?.window === waiting && bar()._attentionJumpTimeline;
        const jumpIdle = () => !bar()._attentionJump && !bar()._attentionJumpTimeline && !bar()._attentionJumpUnredirect;
        const jumpPaused = () => jumpIdle() && bar()._attentionJumpRepeatId > 0;
        const fireJumpRepeat = () => {
            const target = bar();
            if (!target._attentionJumpRepeatId)
                return false;
            GLib.source_remove(target._attentionJumpRepeatId);
            target._repeatAttentionJump();
            return true;
        };
        const jumpPlateVisible = edge => {
            const clip = bar()._attentionJump?.actor;
            const visual = clip?.get_first_child();
            const glow = visual?.get_first_child();
            const icon = visual?.get_last_child();
            if (!icon?.mapped || !icon.has_allocation() || !glow.has_allocation())
                return false;
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const monitor = bar()._monitor;
            const plate = allocatedBounds(icon);
            const gap = edge === 'bottom' ? monitor.y + monitor.height - plate.bottom
                : edge === 'left' ? plate.x - monitor.x : monitor.x + monitor.width - plate.right;
            if (Math.abs(gap - 20 * scale) > 2 * scale)
                return false;
            const cx = Math.round(plate.x + plate.width / 2);
            const cy = Math.round(plate.y + plate.height / 2);
            const pick = (px, py) => global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, px, py);
            const offPlate = edge === 'bottom' ? pick(cx + plate.width / 2 + 2 * scale, cy)
                : pick(cx, cy + plate.height / 2 + 2 * scale);
            const diameter = bar()._sizes.iconPlate * scale;
            const halo = allocatedBounds(glow);
            const clipBounds = allocatedBounds(clip);
            const haloFits = edge === 'bottom' ? halo.x >= clipBounds.x && halo.right <= clipBounds.right && halo.y >= clipBounds.y
                : halo.y >= clipBounds.y && halo.bottom <= clipBounds.bottom &&
                    (edge === 'left' ? halo.right <= clipBounds.right : halo.x >= clipBounds.x);
            return plate.width === diameter && plate.height === diameter &&
                glow.opacity === Math.round(255 * 0.95) && halo.width > diameter && halo.height > diameter && haloFits &&
                pick(cx, cy) === icon && (!offPlate || !clip.contains(offPlate));
        };
        const stashed = () => bar()._hidden && !bar().visible && !taskbar._rebuildLater &&
            global.display.focus_window === cover;
        settings.set_boolean('taskbar-always-show', false);
        for (const [edge, size, color] of [
            ['bottom', 'normal', 'prefer-dark'],
            ['left', 'compact', 'prefer-light'],
            ['right', 'compact', 'prefer-dark'],
        ]) {
            settings.set_string('taskbar-position', edge);
            settings.set_string('bar-size', size);
            desktop.set_string('color-scheme', color);
            await ext.stateObj._features.get('dynamic-color')?.whenIdle();
            await motionPreferenceSettled(ext);
            if (!await poll(() => bar()._edgeName === edge && !bar()._alwaysShow && stashed(), 5000))
                throw new Error(`The ${edge} taskbar did not stash`);
            waiting.set_demands_attention();
            check(`taskbarAttention: ${edge} jump leaves the bar stashed, with only the plate clickable`, await poll(() =>
                stashed() && jumpRunning() && !bar()._attentionMark && jumpPlateVisible(edge), 2500));
            if (edge === 'bottom') {
                check('taskbarAttention: the stashed run ends with a pause and no mark',
                    await poll(() => stashed() && jumpPaused() && !bar()._attentionMark, 4000));
                check('taskbarAttention: the stashed pause leads to another jump', fireJumpRepeat() && jumpRunning());
                const paused = await poll(jumpPaused, 4000);
                waiting.unset_demands_attention();
                check('taskbarAttention: clearing the stashed request cancels its pending repeat',
                    paused && jumpIdle() && !bar()._attentionJumpRepeatId);
                waiting.set_demands_attention();
                const running = jumpRunning();
                globalThis._probePointer.notify_absolute_motion(GLib.get_monotonic_time(), x + 16, y + height - 1);
                check('taskbarAttention: reveal cancels the lone icon and starts a pulsing button pause', running &&
                    await poll(() => button().mapped && !bar()._hidden && jumpIdle() &&
                        !bar()._attentionJumpRepeatId && repeatArmed()));
                check('taskbarAttention: a revealed auto-hide button repeats', fireRepeat() && button()._attentionTimeline);
                globalThis._probePointer.notify_absolute_motion(GLib.get_monotonic_time(), x + width / 2, y + height / 2);
            }
            waiting.unset_demands_attention();
        }

        settings.set_boolean('taskbar-always-show', true);
        settings.set_string('taskbar-position', 'bottom');
        if (!await poll(() => bar()._alwaysShow && bar()._edgeName === 'bottom' &&
            button()?.mapped && button()._iconPlate.has_allocation() && !taskbar._rebuildLater, 5000))
            throw new Error('The taskbar attention always-shown bar did not settle');
        const restingPlate = allocatedBounds(button()._iconPlate);
        const restingCenter = restingPlate.x + restingPlate.width / 2;
        cover.make_fullscreen();
        const slides = ext.stateObj._features.get('fullscreen-bar-slide');
        if (!await poll(() => bar()._monitor.inFullscreen && !slides?.isSliding(bar().monitorIndex), 5000))
            throw new Error('The taskbar attention cover did not settle in fullscreen');
        waiting.set_demands_attention();
        check('taskbarAttention: the lone icon jumps over fullscreen from its resting slot with unredirect held',
            await poll(() => {
                if (!jumpRunning() || !bar()._attentionJumpUnredirect || !jumpPlateVisible('bottom'))
                    return false;
                const {actor} = bar()._attentionJump;
                const siblings = Main.uiGroup.get_children();
                const plate = allocatedBounds(actor.get_first_child().get_last_child());
                return siblings.indexOf(actor) > siblings.indexOf(global.window_group) &&
                    Math.abs(plate.x + plate.width / 2 - restingCenter) <= 1 &&
                    hasAttention(button()) && !bar().visible && !bar()._attentionMark;
            }, 2500));
        check('taskbarAttention: fullscreen releases unredirect between runs', await poll(jumpPaused, 4000));
        check('taskbarAttention: fullscreen repeats with a new unredirect hold',
            fireJumpRepeat() && jumpRunning() && bar()._attentionJumpUnredirect);
        waiting.unset_demands_attention();
        check('taskbarAttention: clearing mid-run releases fullscreen unredirect and removes the repeat',
            jumpIdle() && !bar()._attentionJumpRepeatId);

        waiting.set_demands_attention();
        desktop.set_boolean('enable-animations', false);
        check('taskbarAttention: disabling animations ends the fullscreen jump without an edge mark',
            await poll(() => !St.Settings.get().enable_animations && jumpIdle() &&
                !bar()._attentionJumpRepeatId && !bar()._attentionMark, 5000));
        desktop.set_boolean('enable-animations', true);
        check('taskbarAttention: turning animations back on starts with a fullscreen pause',
            await poll(jumpPaused, 5000));
        fireJumpRepeat();
        cover.unmake_fullscreen();
        check('taskbarAttention: leaving fullscreen cancels the jump and starts a fresh button pause after the slide',
            await poll(() => !bar()._monitor.inFullscreen && !slides?.isTaskbarSlidingIn(bar()) &&
                jumpIdle() && !bar()._attentionJumpRepeatId && repeatArmed(), 5000));
        check('taskbarAttention: the button hops after the fullscreen exit pause', fireRepeat() && button()._attentionTimeline);
        waiting.unset_demands_attention();

        desktop.set_boolean('enable-animations', false);
        if (!await poll(() => !St.Settings.get().enable_animations, 5000))
            throw new Error('The taskbar attention animation setting did not settle');
        waiting.set_demands_attention();
        check('taskbarAttention: animations off leaves the shown bar held without an edge mark',
            hasAttention(button()) && jumpIdle() && !bar()._attentionMark && !button()._attentionTimeline);
        settings.set_boolean('taskbar-always-show', false);
        check('taskbarAttention: animations off shows the passive compact mark on the stashed bar', await poll(() => {
            const mark = bar()._attentionMark;
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            return stashed() && jumpIdle() && !bar()._attentionJumpRepeatId && mark?.mapped && mark.opacity === 255 &&
                !mark.reactive && mark.width === 24 * scale && mark.height === 3 * scale &&
                Main.layoutManager._trackedActors.some(data => data.actor === mark && data.trackFullscreen);
        }, 5000));
        waiting.unset_demands_attention();
        check('taskbarAttention: clearing the reduced-motion request removes the mark', !bar()._attentionMark);
        desktop.set_boolean('enable-animations', true);

        const quietEdge = () => stashed() && hasAttention(button()) && jumpIdle() &&
            !bar()._attentionJumpRepeatId && !bar()._attentionMark;
        const setFocus = on => settings.set_int64('focus-end-time', on ? GLib.get_real_time() + 3600 * 1000000 : 0);
        if (!await poll(() => St.Settings.get().enable_animations && stashed(), 5000))
            throw new Error('The taskbar attention bar did not settle before the quiet checks');
        waiting.set_demands_attention();
        const jumped = await poll(jumpRunning, 2500);
        notifications.set_boolean('show-banners', false);
        check('taskbarAttention: Do Not Disturb ends a stashed jump with no repeat or mark', jumped && await poll(quietEdge));
        notifications.set_boolean('show-banners', true);
        check('taskbarAttention: turning Do Not Disturb off starts with a stashed pause', await poll(jumpPaused));
        setFocus(true);
        check('taskbarAttention: Focus cancels the stashed repeat', await poll(quietEdge));
        waiting.unset_demands_attention();
        waiting.set_demands_attention();
        check('taskbarAttention: a new request during Focus does not jump', quietEdge());
        waiting.unset_demands_attention();
        setFocus(false);
        settings.set_boolean('taskbar-always-show', true);
        if (!await poll(() => bar()._alwaysShow && button()?.mapped && !taskbar._rebuildLater, 5000))
            throw new Error('The taskbar attention bar did not show for the quiet checks');
        for (const [name, setQuiet] of [
            ['Do Not Disturb', on => notifications.set_boolean('show-banners', !on)],
            ['Focus', setFocus],
        ]) {
            waiting.set_demands_attention();
            const hopped = await poll(() => button()._attentionTimeline);
            setQuiet(true);
            check(`taskbarAttention: ${name} stops a hop and holds the red state`, hopped &&
                await poll(() => hasAttention(button()) && glowHeld() && button()._launchVisual.translation_y === 0));
            waiting.unset_demands_attention();
            waiting.set_demands_attention();
            check(`taskbarAttention: a new request during ${name} turns red without a hop`,
                hasAttention(button()) && button()._attentionFill.visible && glowHeld());
            setQuiet(false);
            check(`taskbarAttention: ending ${name} resumes with a fresh pause`, await poll(repeatArmed));
            waiting.unset_demands_attention();
        }
        settings.set_boolean('taskbar-always-show', false);

        settings.set_boolean('taskbar-window-titles', true);
        const titleButton = window => bar()._windowButtons.get(window.get_stable_sequence());
        if (!await poll(() => St.Settings.get().enable_animations && stashed() &&
            titleButton(waiting)?._slot.visible && titleButton(sibling)?._slot.visible && !bar()._titleLayoutDirty, 5000))
            throw new Error('The stashed taskbar attention title slots did not settle');
        waiting.set_demands_attention();
        sibling.set_demands_attention();
        const canClickJump = taskbar.attentionWindow(button().app) === sibling &&
            await poll(() => stashed() && jumpRunning() && jumpPlateVisible('bottom'), 2500);
        if (canClickJump)
            bar()._attentionJump.actor.get_first_child().get_last_child().emit('clicked', Clutter.BUTTON_PRIMARY);
        check('taskbarAttention: the stashed title jump focuses its own waiting window', canClickJump &&
            await poll(() => global.display.focus_window === waiting && taskbar.attentionWindow(button().app) === sibling));
        waiting.unset_demands_attention();
        sibling.unset_demands_attention();
        Main.activateWindow(cover);
        settings.set_boolean('taskbar-always-show', true);
        if (!await poll(() => global.display.focus_window === cover && titleButton(waiting)?.mapped &&
            titleButton(sibling)?.mapped && !taskbar._rebuildLater && !bar()._titleLayoutDirty, 5000))
            throw new Error('The taskbar attention title buttons did not settle');
        waiting.set_demands_attention();
        check('taskbarAttention: only the waiting window gets the title treatment',
            hasAttention(titleButton(waiting)) && !hasAttention(titleButton(sibling)));

        const titleBar = bar();
        let lateWindow;
        let requestedBeforeButton;
        cover.make_above();
        // Wayland can announce a window before its first buffer. Hold the title
        // sync so the request lands between the map and the button rebuild.
        titleBar._syncWindowButtons = () => {};
        try {
            [lateWindow] = await open(appId, 1);
            lateWindow.unset_demands_attention();
            lateWindow.set_demands_attention();
            requestedBeforeButton = !titleButton(lateWindow) && taskbar.attentionWindow(button().app) === lateWindow;
        } finally {
            delete titleBar._syncWindowButtons;
            cover.unmake_above();
            taskbar.queueApps();
        }
        check('taskbarAttention: a request before the title button exists hops on its own button',
            requestedBeforeButton && await poll(() => titleButton(lateWindow)?._attentionTimeline));

        settings.set_boolean('taskbar-attention', false);
        sibling.set_demands_attention();
        check('taskbarAttention: the switch clears existing requests and ignores new ones',
            await poll(() => !hasAttention(titleButton(waiting)) && !titleButton(waiting)._attentionTimeline) &&
            !hasAttention(titleButton(sibling)));
    } finally {
        for (const child of children)
            child.force_exit();
        if (file.query_exists(null))
            file.delete(null);
        for (const [object, key, value] of saved) {
            if (value)
                object.set_value(key, value);
            else
                object.reset(key);
        }
    }
}

// Manual measurements stay outside run()'s select/sweep step list.
async function runPerf9(step, ext, check) {
    await step('perfRound9', () => perfRound9(ext, check, driver._perf9Notifications));
    log('DONE');
}

async function run() {
    retainVirtualDevices();
    await wait(4000);
    // PROBE_MODE=gc-idle (with or without PROBE_NO_ANDROMEDA=1): an idle shell for
    // PERF_IDLE_SECS, so GJS GC pauses can be compared with and without Andromeda.
    if (mode === 'gc-idle') {
        const memory = () => {
            const status = new TextDecoder().decode(GLib.file_get_contents('/proc/self/status')[1]);
            const mb = field => (Number(new RegExp(`^${field}:\\s+(\\d+) kB$`, 'm').exec(status)[1]) / 1024).toFixed(1);
            return {peak: mb('VmHWM'), rss: mb('VmRSS'), anon: mb('RssAnon')};
        };
        const secs = Number(GLib.getenv('PERF_IDLE_SECS') || 60);
        const state = Main.extensionManager.lookup('andromeda@kent')?.state ?? 'absent';
        // runprobe.sh and probe_logs.py look for this line in every run.
        if (GLib.getenv('PROBE_NO_ANDROMEDA') === '1' && state !== 1)
            log('extension: stock GNOME (Andromeda disabled)');
        else
            log(`extension: state=${state} error= mode=${Main.sessionMode.currentMode}`);
        log(`gc-idle: START ${secs}s andromeda=${state}`);
        await wait(secs * 1000);
        const rest = memory();
        System.gc();
        await wait(1000);
        const gc = memory();
        log(`gc-idle: memory peak=${rest.peak} rest rss=${rest.rss} anon=${rest.anon} | gc rss=${gc.rss} anon=${gc.anon}`);
        const wallList = GLib.getenv('MEM39_WALLS');
        if (wallList !== null) {
            const environ = new TextDecoder().decode(GLib.file_get_contents('/proc/self/environ')[1]);
            log(`mem39: env ${environ.split('\0').filter(value => value.startsWith('MALLOC_')).join(' ') || 'none'}`);
            const walls = wallList.split(',').filter(Boolean);
            if (walls.length) {
                const bg = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
                for (let i = 0; i < 20; i++) {
                    const uri = Gio.File.new_for_path(walls[i % walls.length]).get_uri();
                    bg.set_string('picture-uri', uri);
                    bg.set_string('picture-uri-dark', uri);
                    await wait(2500);
                }
                await wait(20000);
                const shifted = memory();
                log(`mem39: walls peak=${shifted.peak} rss=${shifted.rss} anon=${shifted.anon}`);
            }
        }
        System.dumpHeap(`${out}/heap.dump`);
        log('gc-idle: END');
        await finishMutterProfile();
        log('DONE');
        return;
    }
    const andromeda = Main.extensionManager.lookup('andromeda@kent');
    const stockPerf = ['interaction-perf', 'scheme-switch'].includes(mode) && GLib.getenv('PROBE_NO_ANDROMEDA') === '1';
    const ext = stockPerf ? null : andromeda;
    // State 1 is ENABLED.
    if (stockPerf) {
        if (andromeda?.state === 1)
            throw new Error(`Stock ${mode} started with Andromeda enabled`);
        log('extension: stock GNOME (Andromeda disabled)');
    } else {
        await waitForState(ext, 1);
        const {expectedTopBarHeights: heights} = await import(`${ext.dir.get_uri()}/tools/probe/topBarHeights.js`);
        setExpectedTopBarHeights(monitor =>
            heights(ext.stateObj._runtimeEnabled ? ext.stateObj._settings : null, monitor));
        log(`extension: state=${ext?.state} error=${ext?.error ?? ''} mode=${mode}`);
    }
    softwareRenderer();
    log(`probe: renderer ${JSON.stringify(probeRenderer)}`);
    const check = (name, passed, detail, showDetail = false, {fatal = true} = {}) => {
        const text = detail === undefined || detail === '' ? '' : typeof detail === 'string' ? detail : JSON.stringify(detail);
        log(`${name}: ${passed ? 'PASS' : 'ERROR'}${(!passed || showDetail) && text ? ` ${text}` : ''}`);
        // PROBE_CONTINUE=1 collects every failure of a run (for fix batches); default stops.
        if (!passed && fatal && GLib.getenv('PROBE_CONTINUE') !== '1')
            throw new Error(name);
    };
    // PROBE_CONTINUE=1 also survives a step that throws, so one stale step doesn't hide the rest.
    const laneInterface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const laneMotion = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    await motionPreferenceSettled(ext);
    const lanePreferences = [[laneMotion, 'reduced-motion'], ...['enable-animations', 'text-scaling-factor', 'color-scheme']
        .map(key => [laneInterface, key])].map(([settings, key]) =>
        [settings, key, settings.get_value(key), settings.get_user_value(key)]);
    const step = async (name, fn) => {
        if (only.length && !only.includes(name)) {
            log(`${name}: SKIP not in PROBE_STEPS`);
            return undefined;
        }
        if (skip.includes(name)) {
            log(`${name}: SKIP in PROBE_SKIP`);
            return undefined;
        }
        log(`${name}: START`);
        try {
            try {
                return await fn();
            } finally {
                await motionPreferenceSettled(ext);
                const leaks = lanePreferences.filter(([settings, key, value]) => !settings.get_value(key).equal(value));
                for (const [settings, key] of leaks)
                    log(`LEAK ${name} ${key} ${settings.get_value(key).deep_unpack()}`);
                // Restore motion before a scheme change queues a GTK reload.
                for (const [settings, key, , userValue] of leaks) {
                    if (userValue)
                        settings.set_value(key, userValue);
                    else
                        settings.reset(key);
                }
                if (leaks.length) {
                    await ext?.stateObj?._features?.get('dynamic-color')?.whenIdle();
                    await motionPreferenceSettled(ext);
                    check(`${name}: restores motion and text settings`, false, leaks.map(([, key]) => key));
                }
            }
        } catch (error) {
            if (error instanceof Cancelled || GLib.getenv('PROBE_CONTINUE') !== '1')
                throw error;
            log(`${name}: ERROR step threw ${error}\n${error.stack}`);
            Main.overview.hide();
        } finally {
            log(`${name}: END`);
        }
    };
    if (only.includes('perfRound9'))
        return runPerf9(step, ext, check);
    if (mode === 'scheme-switch') {
        try {
            await step('schemeSwitchTiming', () => schemeSwitchTiming(ext, check));
        } finally {
            await finishMutterProfile();
        }
        log('DONE');
        return;
    }
    if (mode === 'interaction-perf') {
        try {
            await step('interactionPerf', () => interactionPerfStep(ext, check));
        } finally {
            await finishMutterProfile();
        }
        log('DONE');
        return;
    }
    const checkedTaskbarStep = (name, runStep) => async () => {
        const offset = shellLogOffset();
        try {
            await runStep(ext, check);
        } finally {
            await paintFrame();
            await paintFrame();
            const warnings = shellErrorsSince(offset, /Can't update stage views/);
            check(`${name}: no stage-view allocation warnings`, warnings.length === 0,
                {count: warnings.length, first: warnings[0]});
        }
    };
    const checkLaunchFeedback = async () => {
        const {launchFeedbackProbe} = await import(`file://${ext.path}/tools/probe/launchFeedback.js`);
        await launchFeedbackProbe(ext, check, {featureReady, paintFrame, poll, shot, shots: mode === 'shots',
            motionPreferenceSettled, shellLogOffset, shellErrorsSince});
    };
    const checkLaunchCard = async () => {
        const {launchCardProbe} = await import(`file://${ext.path}/tools/probe/launchCard.js`);
        await launchCardProbe(ext, check, {featureReady, paintFrame, poll, shot, shots: mode === 'shots', wait, taskbarInputReady,
            spawnTaskbarWindow, taskbarMove, windowMotionDone, motionPreferenceSettled, shellLogOffset, shellErrorsSince, bouncerKeyboardDevice});
    };
    const checkLaunchUnpinned = async () => {
        const {launchUnpinnedProbe} = await import(`file://${ext.path}/tools/probe/launchUnpinned.js`);
        await launchUnpinnedProbe(ext, check, {featureReady, paintFrame, poll, shot, shots: mode === 'shots',
            motionPreferenceSettled, shellLogOffset, shellErrorsSince});
    };
    const checkRestoreTiming = async () => {
        const {restoreTimingProbe} = await import(`file://${ext.path}/tools/probe/restoreTiming.js`);
        await restoreTimingProbe(ext, check, {featureReady, poll, wait, motionPreferenceSettled});
    };
    const checkTaskbarRowWalks = async () => {
        const {taskbarRowWalksProbe} = await import(`file://${ext.path}/tools/probe/taskbarRowWalks.js`);
        await taskbarRowWalksProbe(ext, check, {featureReady, taskbarInputReady, paintFrame, poll, log, spawnTaskbarWindow});
    };
    const withTaskbarProbeScale = async (names, runSteps) => {
        const selected = name => (!only.length || only.includes(name)) && !skip.includes(name);
        const positionScale = Number(GLib.getenv('PROBE_SCALE') || 1);
        const restore = positionScale !== 1 && names.some(selected)
            ? await probeScale(check, positionScale, false, Number.isInteger(positionScale) ? 2 : null) : null;
        // DisplayConfig can invalidate the struts and replace St.Icon textures.
        // Let that settle before checking allocations at this scale.
        const settle = async () => {
            await wait(350);
            await paintFrame();
        };
        try {
            if (restore)
                await settle();
            if (restore && names.includes('taskbarPosition') && selected('taskbarPosition')) {
                // The first QS map at a new scale refreshes the grid and its icon
                // textures. Paint that setup before checking stacking on the rails.
                const qs = Main.panel.statusArea.quickSettings.menu;
                log('taskbarPosition setup: warming Quick Settings at the configured scale');
                qs.open({animate: false});
                await paintFrame();
                await paintFrame();
                qs.close({animate: false});
                await paintFrame();
            }
            await runSteps();
        } finally {
            if (restore) {
                log('taskbar scale: restoring display configuration');
                await restore();
                await settle();
            }
        }
    };
    if (mode === 'taskbar-titles') {
        await withTaskbarProbeScale(['taskbarWindowTitles'], async () => {
            await step('taskbarWindowTitles', checkedTaskbarStep('taskbarWindowTitles',
                (extension, verify) => taskbarWindowTitles(extension, verify)));
        });
        log('DONE');
        return;
    }
    if (mode === 'redundant-apps') {
        await step('redundantApps', () => redundantApps(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'keep-display-on') {
        await featureReady(ext);
        const restore = await probeScale(check);
        try {
            await step('keepDisplayOn', () => keepDisplayOn(ext, check));
        } finally {
            await restore?.();
        }
        log('DONE');
        return;
    }
    if (mode === 'sound-toggles') {
        await featureReady(ext);
        await step('soundToggles', () => soundToggles(ext, check, {featureReady, log}));
        log('DONE');
        return;
    }
    if (mode === 'sound-theme') {
        await featureReady(ext);
        await step('soundTheme', () => soundThemeProbe(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'capture-markup') {
        await featureReady(ext);
        await step('captureMarkup', () => captureMarkup(ext, check, {wait, poll, paintFrame, shot, featureReady, probeScale, out}));
        log('DONE');
        return;
    }
    if (mode === 'screen-capture') {
        await featureReady(ext);
        await step('screenCapture', () => screenCaptureProbe(ext, check,
            {wait, poll, paintFrame, shot, log, featureReady, probeScale}));
        log('DONE');
        return;
    }
    if (mode === 'app-menu' || mode === 'app-override') {
        await featureReady(ext);
        const restoreScale = Number(GLib.getenv('PROBE_SCALE') || 1) !== 1 ? await probeScale(check) : null;
        try {
            await featureReady(ext, 'taskbar');
            await featureReady(ext, 'app-drawer');
            if (mode === 'app-menu')
                await step('app-menu', () => appMenuProbe(ext, check, {poll}));
            else
                await step('app-override', () => appOverride(ext, check, {poll, shot, paintFrame, taskbarMove}));
        } finally {
            await restoreScale?.();
        }
        log('DONE');
        return;
    }
    if (mode === 'themed-icons') {
        await featureReady(ext);
        await featureReady(ext, 'taskbar');
        await featureReady(ext, 'app-drawer');
        await step('themedIcons', () => themedIcons(ext, check));
        log('DONE');
        return;
    }
    if (GLib.getenv('PROBE_SETUP_SWEEP') === '1' && Main.sessionMode.currentMode !== 'gdm') {
        await featureReady(ext);
        log('mp-setup: setup sweep only; SKIP unrelated probe flows');
        await magicPointerSetupFlow(ext, check);
        log('DONE');
        return;
    }
    if (mode === 'setup' && Main.sessionMode.currentMode !== 'gdm') {
        // Integer scales need the physical layout mode, or St keeps scale 1 (as topBarLargeText does).
        const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
        const restoreScale = requested !== 1 ? await probeScale(check, requested, false, requested === 2 ? 2 : null) : null;
        try {
            if (requested === 2)
                check('setup: St scale factor follows the requested integer scale',
                    St.ThemeContext.get_for_stage(global.stage).scale_factor === 2);
            await step('setupFirstRun', () => setupProbe(ext, check));
        } finally {
            await restoreScale?.();
        }
        log('DONE');
        return;
    }
    if (mode === 'apps') {
        await appsProbe();
        log('DONE');
        return;
    }
    if (mode === 'shutdown') {
        await shutdownProbe(ext, check);
        return;
    }
    await featureReady(ext);
    if (only.length === 1 && only[0] === 'screen-keyboard-theme') {
        await step('screen-keyboard-theme', () => screenKeyboardTheme(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'swipe-input') {
        await step('swipeInput', async () => {
            const restoreScale = Number(GLib.getenv('PROBE_SCALE') || 1) !== 1 ? await probeScale(check) : null;
            try {
                await swipeInput(ext, check);
            } finally {
                await restoreScale?.();
            }
        });
        log('DONE');
        return;
    }
    if (mode === 'window-menu') {
        await step('window-menu', () => windowMenu(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'desk-switcher') {
        await step('desk-switcher', () => deskSwitcher(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'animation-scale') {
        await step('animationScale', () => animationScale(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'menu-drag') {
        const restore = await probeScale(check);
        try {
            await step('menuDrag', () => menuDrag(ext, check));
        } finally {
            await restore?.();
        }
        log('DONE');
        return;
    }
    if (mode === 'qs-note') {
        const restore = await probeScale(check);
        try {
            await step('qsQuickNote', () => qsQuickNote(ext, check));
            await step('qsContrast', () => qsContrast(ext, check));
            await step('panelMenuClicks', () => panelMenuClicks(ext, check));
            await step('panelMenuReopen', () => panelMenuReopen(ext, check));
            await step('keyboardMenu', () => keyboardMenu(ext, check));
            await step('a11yMenu', () => a11yMenu(ext, check));
            await step('qsSliderDrags', () => qsSliderDrags(ext, check));
        } finally {
            await restore?.();
        }
        log('DONE');
        return;
    }
    if (mode === 'qs-label-marquee') {
        await step('qsLabelMarquee', () => qsLabelMarquee(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'blur-perf') {
        await blurPerfProbe(ext, check);
        log('DONE');
        return;
    }
    if (mode === 'slowmo') {
        await slowmoProbe(ext, check);
        log('DONE');
        return;
    }
    if (mode === 'tooltip') {
        await withTaskbarProbeScale(['taskbarTooltip'], async () => {
            await step('taskbarTooltip', () => tooltipProbe(ext, check));
        });
        log('DONE');
        return;
    }
    if (mode === 'popup-ink') {
        await popupInkProbe(ext, check);
        log('DONE');
        return;
    }
    if (mode === 'blur-motion') {
        await blurMotionProbe(ext, check);
        log('DONE');
        return;
    }
    if (mode === 'qi-more') {
        await qiMoreProbe(ext, check);
        log('DONE');
        return;
    }
    if (mode === 'blur') {
        await blurProbe(ext, check);
        log('DONE');
        return;
    }
    if (mode === 'keyboard') {
        await keyboardOsd(ext, check);
        log('DONE');
        return;
    }
    // Keep one pointer for the whole run. A headless shell has no mouse, so each step's virtual pointer is the seat's
    // only one, and Mutter 51 can abort when the last pointer goes away and comes back (docs/st-gjs-gotchas.md).
    globalThis._probePointer = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    await step('startupModules', () => startupModules(ext, check));
    if (mode === 'lock-blank') {
        await step('lockBlank', () => lockBlank(ext, check));
        log('DONE');
        return;
    }
    if ((!mode && Main.sessionMode.currentMode === 'user') || only.includes('extensionSelfGuard'))
        await step('extensionSelfGuard', () => extensionSelfGuard(ext, check));
    if ((!mode && Main.sessionMode.currentMode !== 'gdm') || only.includes('statusIconGaps'))
        await step('statusIconGaps', () => statusIconGaps(ext, check));
    if ((!mode && ['user', 'gdm'].includes(Main.sessionMode.currentMode)) || only.includes('batteryColor'))
        await step('batteryColor', () => batteryColor(ext, check));
    if ((!mode && Main.sessionMode.currentMode === 'user') || only.includes('topBarGaps'))
        await step('topBarGaps', () => topBarGaps(ext, check));
    if ((!mode && Main.sessionMode.currentMode === 'user') || only.includes('barScrimOpaque')) {
        await step('barScrimOpaque', async () => {
            const {barScrimOpaqueProbe} = await import(`file://${ext.path}/tools/probe/barScrimOpaque.js`);
            await barScrimOpaqueProbe(ext, check, {featureReady, paintFrame, poll, probeScale, spawnTaskbarWindow,
                windowMotionDone, motionPreferenceSettled});
        });
    }
    if ((!mode && Main.sessionMode.currentMode === 'user') || only.includes('topBarLargeText'))
        await step('topBarLargeText', () => topBarLargeText(ext, check));
    if ((!mode && Main.sessionMode.currentMode === 'user') || only.includes('statusIconArrival'))
        await step('statusIconArrival', () => statusIconArrival(ext, check));
    const showTopBarIconMotion = (!mode || mode === 'shots') && Main.sessionMode.currentMode === 'user';
    if (showTopBarIconMotion || only.includes('topBarIconMotion'))
        await step('topBarIconMotion', () => topBarIconMotion(ext, check));
    if (mode === 'gdm-card') {
        await step('greeterUserScenesCard', () => greeterUserScenes(ext, check,
            {User: GreeterProbeUser, poll, paintFrame, probeScale, contrastRatio, sampleGreeterBackdrop, log, shot, expectCard: true}));
        log('DONE');
        return;
    }
    if (Main.sessionMode.currentMode === 'gdm') {
        await step('gdmBannerEdge', async () => {
            await featureReady(ext, 'banner-edge');
            await checkSessionBannerEdge(check);
        });
        await step('spec121Greeter', () => spec121Greeter(ext, check));
        await step('spec163Greeter', () => spec163Alerts(ext, check));
        await step('greeterCoverProbe', () => greeterCoverProbe(ext, check));
        await step('wallpaperBlurProbe', () => wallpaperBlurProbe(ext, check));
        await step('greeterLoginBlurProbe', () => greeterLoginBlurProbe(ext, check));
        await step('loginBouncerSheet', () => loginBouncerSheet(ext, check));
        await step('gdm', () => gdm(ext, check));
        await step('loginFooterRev23', () => loginFooterRev23(ext, check));
        await step('loginGridRev34', () => loginGridRev34(ext, check));
        await step('greeterUserScenes', () => greeterUserScenes(ext, check,
            {User: GreeterProbeUser, poll, paintFrame, probeScale, contrastRatio, sampleGreeterBackdrop, log, shot}));
        await step('greeterQueuedDestroy', () => greeterQueuedDestroy(ext, check, {poll, paintFrame}));
        await step('topbarEdgesGdm', () => topbarEdges(ext, check));
        await step('notchGdm', async () => {
            const {notchProbe} = await import(`file://${ext.path}/tools/probe/notch.js`);
            await notchProbe(ext, check, {paintFrame, poll, shot, wait, probeScale, log});
        });
        await step('topbarTooltipsGdm', () => topbarTooltips(ext, check));
        await step('keyboardMenu', () => keyboardMenu(ext, check));
        await step('a11yMenuLogin', () => a11yMenuLogin(ext, check));
        await step('qsIconMotionGdm', () => qsIconMotionLockLogin(ext, check));
        await step('osds', () => osds(ext));
        await step('animationScale', () => animationScale(ext, check));
        log('DONE');
        return;
    }
    check('gdm: login feature absent from user mode', !ext.stateObj._features.has('login-screen'),
        {login: ext.stateObj._features.has('login-screen'), mode: Main.sessionMode.currentMode});
    for (let i = 0; i < 100 && (Main.layoutManager._startingUp || driver._startupOverviewHiddenId === null); i++)
        await wait(50);
    sessionStartup(ext, check);
    check('taskbar: startup complete', !Main.layoutManager._startingUp);
    check('taskbar: startup lands on desktop', !Main.overview.visible);
    check('taskbar: startup restores hasOverview', Main.sessionMode.hasOverview === true);
    check('taskbar: startup restores panel style', Main.panel.style === null);
    if (!mode && !lateEnable)
        await step('overviewFirstSwipe', () => overviewFirstSwipe(ext, check));
    if (!mode)
        await step('animationScale', () => animationScale(ext, check));
    if (lateEnable) {
        check('taskbar: late enable requested from startup showing', driver._lateEnableRequested === true);
        check('taskbar: startup showing handler disconnected',
            ext.stateObj._features.get('taskbar')._startupShowingId === 0);
        // Overview.show() returns early while sessionMode.hasOverview is false.
        Main.overview.show();
        await wait(600);
        check('taskbar: overview still opens after startup', Main.overview.visible && Main.overview.visibleTarget);
        Main.overview.hide();
        await wait(600);
        log('DONE');
        return;
    }
    if (!mode || mode === 'shots' || only.some(name => name.startsWith('dictation'))) {
        const dictation = async kind => {
            const {dictationProbe} = await import(`file://${ext.path}/tools/probe/dictation.js`);
            await dictationProbe(ext, check, kind, {featureReady, log, motionPreferenceSettled, out,
                paintFrame, poll, prepareTimedWindow, probeDesktop, probeScale, shot, wait});
        };
        await step('dictationHold', () => dictation('hold'));
        await step('dictationEscape', () => dictation('escape'));
        await step('dictationTap', () => dictation('tap'));
        await step('dictationNoIm', () => dictation('no-im'));
        await step('dictationDropIn', () => dictation('drop-in'));
        await step('dictationDropInClick', () => dictation('drop-in-click'));
        await step('dictationDropInOutside', () => dictation('drop-in-outside'));
    }
    if (!mode || mode === 'shots' || mode === 'app-drawer' || only.includes('drawerMic') ||
        only.includes('drawerTranslate') || only.includes('drawerTranslateVoice') ||
        only.includes('drawerMicDetect') || only.includes('dictationIntro')) {
        await step('drawerMic', () => drawerMic(ext, check));
        await step('drawerTranslate', () => drawerTranslate(ext, check));
        await step('drawerTranslateVoice', () => drawerTranslateVoice(ext, check));
        await step('drawerMicDetect', () => drawerMicDetect(ext, check));
        await step('dictationIntro', () => dictationIntro(ext, check));
    }
    if (['', 'shots', 'app-drawer', 'drawer-search'].includes(mode) ||
        only.some(name => ['drawerAnswerCarousel', 'drawerAnswers', 'drawerCalculator', 'drawerCurrency', 'drawerClipboardNotes',
            'drawerShortcuts', 'drawerDownloadsDesks', 'drawerCommands', 'drawerSearchSwitches'].includes(name))) {
        await step('drawerCalculator', () => drawerCalculator(ext, check));
        await step('drawerCurrency', () => drawerCurrency(ext, check));
        await step('drawerAnswers', () => drawerAnswers(ext, check));
        await step('drawerAnswerCarousel', () => drawerAnswerCarousel(ext, check));
        await step('drawerClipboardNotes', () => drawerClipboardNotes(ext, check));
        await step('drawerShortcuts', () => drawerShortcuts(ext, check));
        await step('drawerDownloadsDesks', () => drawerDownloadsDesks(ext, check));
        await step('drawerCommands', () => drawerCommands(ext, check));
        await step('drawerSearchSwitches', () => drawerSearchSwitches(ext, check));
    }
    if (!mode || mode === 'shots' || mode === 'magic-pointer' || only.includes('glintDictation')) {
        await step('glintDictation', async () => {
            const {glintDictationProbe} = await import(`file://${ext.path}/tools/probe/glintDictation.js`);
            await glintDictationProbe(ext, check, {featureReady, paintFrame, poll, probeDesktop, probeScale, shot, wait});
        });
    }
    if (!mode || mode === 'shots' || mode === 'magic-pointer' || only.includes('glintActions')) {
        await step('glintActions', async () => {
            const {glintActionsProbe} = await import(`file://${ext.path}/tools/probe/glintActions.js`);
            await glintActionsProbe(ext, check, {featureReady, paintFrame, poll, probeDesktop, probeScale, shot, wait});
        });
    }
    if (!mode || only.includes('windowPicker')) {
        await step('windowPicker', async () => {
            const {windowPickerProbe} = await import(`file://${ext.path}/tools/probe/windowPicker.js`);
            await windowPickerProbe(ext, check, {featureReady, log, poll, probeDesktop, probeScale, shot, wait});
        });
    }
    if (!mode || only.includes('liquidGlass')) {
        await step('liquidGlass', async () => {
            const {liquidGlassProbe} = await import(`file://${ext.path}/tools/probe/liquidGlass.js`);
            await liquidGlassProbe(ext, check, {poll, probeDesktop, probeScale, shot, wait});
        });
    }
    if (!mode || only.includes('desktopLens')) {
        await step('desktopLens', async () => {
            const {desktopLensProbe} = await import(`file://${ext.path}/tools/probe/desktopLens.js`);
            await desktopLensProbe(ext, check, {featureReady, pixelAt, poll, probeDesktop, probeScale, shot, wait});
        });
    }
    if (!mode || only.includes('darkGlass')) {
        await step('darkGlass', async () => {
            const {darkGlassProbe} = await import(`file://${ext.path}/tools/probe/darkGlass.js`);
            await darkGlassProbe(ext, check, {featureReady, log, poll, probeDesktop, probeScale, shot, wait});
        });
    }
    if (!mode || only.includes('widgetGlass')) {
        await step('widgetGlass', async () => {
            const {widgetGlassProbe} = await import(`file://${ext.path}/tools/probe/widgetGlass.js`);
            await widgetGlassProbe(ext, check, {featureReady, log, poll, probeDesktop, probeScale, shot, wait});
        });
    }
    if (!mode || only.includes('iconLens')) {
        await step('iconLens', async () => {
            const {iconLensProbe} = await import(`file://${ext.path}/tools/probe/iconLens.js`);
            await iconLensProbe(ext, check, {log, poll, probeDesktop, probeScale, shot, wait});
        });
    }
    if (!mode || only.includes('holdDrag')) {
        await step('holdDrag', async () => {
            const {holdDragProbe} = await import(`file://${ext.path}/tools/probe/holdDrag.js`);
            await holdDragProbe(ext, check, {bouncerKeyboardDevice, featureReady, log, paintFrame, pixelAt, poll, probeDesktop, probeScale,
                shellErrorsMatching, shellLogOffset, shot, wait, windowMotionDone});
        });
    }
    if (!mode || only.includes('touchDesks')) {
        await step('touchDesks', async () => {
            const {touchDesksProbe} = await import(`file://${ext.path}/tools/probe/touchDesks.js`);
            await touchDesksProbe(ext, check, {deskCountFixture, featureReady, paintFrame, poll, probeDesktop, probeScale,
                shellErrorsMatching, shellLogOffset, spawnTaskbarWindow, wait, windowMotionDone});
        });
    }
    if (!mode || only.includes('liquidOverview')) {
        await step('liquidOverview', async () => {
            const {liquidOverviewProbe} = await import(`file://${ext.path}/tools/probe/liquidOverview.js`);
            await liquidOverviewProbe(ext, check, {featureReady, pixelAt, poll, probeDesktop, probeScale, shot, wait});
        });
    }
    if (only.includes('glassCost')) {
        await step('glassCost', async () => {
            const {glassCostProbe} = await import(`file://${ext.path}/tools/probe/glassCost.js`);
            await glassCostProbe(ext, check, {log, poll, probeDesktop, probeScale, wait});
        });
    }
    if (!mode || only.includes('panelGlass')) {
        await step('panelGlass', async () => {
            const {panelGlassProbe} = await import(`file://${ext.path}/tools/probe/panelGlass.js`);
            await panelGlassProbe(ext, check, {featureReady, poll, probeDesktop, probeScale, wait});
        });
    }
    if (!mode || only.includes('glassSlide')) {
        await step('glassSlide', async () => {
            const {glassSlideProbe} = await import(`file://${ext.path}/tools/probe/glassSlide.js`);
            await glassSlideProbe(ext, check, {featureReady, log, paintFrame, pixelAt, poll, probeDesktop, probeScale,
                shot, shots: mode === 'shots', spawnTaskbarWindow, windowMotionDone});
        });
    }
    if (!mode || only.includes('osdFullscreen')) {
        await step('osdFullscreen', async () => {
            const {osdFullscreenProbe} = await import(`file://${ext.path}/tools/probe/osdFullscreen.js`);
            await osdFullscreenProbe(ext, check, {featureReady, pixelAt, poll, probeDesktop, probeScale,
                shot, shots: mode === 'shots', spawnTaskbarWindow, traceUnredirect, wait, windowMotionDone});
        });
    }
    if (!mode || only.includes('phoneCardImages')) {
        await step('phoneCardImages', async () => {
            const {phoneCardImagesProbe} = await import(`file://${ext.path}/tools/probe/phoneCardImages.js`);
            await phoneCardImagesProbe(ext, check, {featureReady, paintFrame, poll, probeDesktop, probeScale, shot, wait});
        });
    }
    if (!mode || only.includes('bannerGlass')) {
        await step('bannerGlass', async () => {
            const {bannerGlassProbe} = await import(`file://${ext.path}/tools/probe/bannerGlass.js`);
            await bannerGlassProbe(ext, check, {featureReady, poll, probeDesktop, probeScale, shot, shots: mode === 'shots', wait});
        });
    }
    if (!mode || only.includes('glassScheme')) {
        await step('glassScheme', async () => {
            const {glassSchemeProbe} = await import(`file://${ext.path}/tools/probe/glassScheme.js`);
            await glassSchemeProbe(ext, check, {featureReady, poll, probeDesktop, probeScale, wait});
        });
    }
    if (!mode || only.includes('layoutPickerGlass')) {
        await step('layoutPickerGlass', async () => {
            const {layoutPickerGlassProbe} = await import(`file://${ext.path}/tools/probe/layoutPickerGlass.js`);
            await layoutPickerGlassProbe(ext, check, {poll, probeDesktop, probeScale, shot, wait});
        });
    }
    if (!mode || only.includes('glintGlass')) {
        await step('glintGlass', async () => {
            const {glintGlassProbe} = await import(`file://${ext.path}/tools/probe/glintGlass.js`);
            await glintGlassProbe(ext, check, {featureReady, paintFrame, poll, probeDesktop, probeScale, shot,
                shots: mode === 'shots', wait});
        });
    }
    if (!mode || only.includes('axb35PowerLook'))
        await step('axb35PowerLook', () => axb35PowerLook(ext, check,
            {featureReady, motionPreferenceSettled, paintFrame, probeDesktop, probeScale, waitForCheck}));
    if (!mode) {
        await step('qsStyleChain', async () => {
            const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
            const restoreScale = scale !== 1 ? await probeScale(check, scale, false, Number.isInteger(scale) ? 2 : null) : null;
            try {
                await qsStyleChain(ext, check, {wait, poll, log, featureReady, checkKeyboardMenuFocus});
            } finally {
                await restoreScale?.();
            }
        });
    }
    if (!mode || mode === 'fullscreen-guard')
        await step('fullscreenGuard', () => fullscreenGuard(ext, check));
    if (mode === 'fullscreen-guard') {
        log('DONE');
        return;
    }
    if (!mode || mode === 'secondary-top-bar' || mode === 'shots')
        await step('secondaryTopBar', () => secondaryTopBar(ext, check));
    if (mode === 'secondary-top-bar' || only.includes('secondaryDesks'))
        await step('secondaryDesks', () => secondaryDesks(ext, check));
    if (mode === 'secondary-top-bar') {
        log('DONE');
        return;
    }
    if (mode === 'quarter-work-area') {
        await step('quarterWorkArea', () => quarterWorkArea(ext, check));
        log('DONE');
        return;
    }
    await step('liveGreeterProbe', () => liveGreeterProbe(ext, check));
    const overviewSteps = {overviewPrebuild, overviewStateRace, drawerDuringOverview, desksRev3, desksDrag, desksWindowDrag, desksPreviewHover,
        overviewSnap, overviewSnapSlow, quarterWorkArea, desksNewDeskPill, desksCardScale, desksPreviewFade, desksLeftWall, overviewDeskExit, overviewExitShift,
        deskLabel, deskSwipeFollow, deskSwitchFinish, firstDeskCount, snapAssist, snapLanding};
    // desksDragShots is an option of desksDrag (screenshots), not a step of its own.
    const options = new Set(['desksDragShots']);
    if (only.length && only.every(name => Object.hasOwn(overviewSteps, name) || options.has(name))) {
        // Honor the requested order: the long exit matrix must not consume
        // PROBE_LIMIT before an earlier-listed lifecycle regression gets a turn.
        for (const name of only.filter(name => !options.has(name)))
            await step(name, () => overviewSteps[name](ext, check));
        log('DONE');
        return;
    }
    if (only.includes('overviewPrebuild'))
        await step('overviewPrebuild', () => overviewPrebuild(ext, check));
    if (only.includes('overviewDeskExit'))
        await step('overviewDeskExit', () => overviewDeskExit(ext, check));
    if (mode === 'wallpaper-blur') {
        await step('wallpaperBlurProbe', () => wallpaperBlurProbe(ext, check));
        await step('lockNotifications', () => lockNotifications(ext));
        await step('desksRev3', () => desksRev3(ext, check));
        const cache = ext.stateObj._wallpaperBlur;
        ext.stateObj.disable();
        check('wallpaper-blur: disable releases entries, textures, signals and sources',
            cache.stats.entries === 0 && cache.stats.references === 0 && cache.stats.bytes === 0 &&
            cache.stats.consumers === 0 && cache.stats.sources === 0 && cache.stats.watches === 0 &&
            cache.stats.pending === 0, cache.stats);
        ext.stateObj.enable();
        await featureReady(ext);
        log('DONE');
        return;
    }
    // A focused run for iterating on the real Wayland drop without the other
    // feature fixtures: PROBE_MODE=tote-drag-out tools/probe/runprobe.sh <out>.
    if (mode === 'performance') {
        await step('quickInsert', () => quickInsert(ext, check));
        await step('appDrawer', () => appDrawer(ext, check));
        await step('drawerWheelScroll', () => drawerWheelScroll(ext, check));
        await step('notificationPerformance', () => notificationPerformance(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'perf-misc') {
        await step('notifications', () => notifications(ext));
        await step('shadowPerformance', () => shadowPerformance(ext, check));
        await step('dynamicColorPerformance', () => dynamicColorPerformance(ext, check));
        await step('contrastStyles', () => contrastStyles(ext, check));
        await step('tote', () => tote(ext, check));
        await step('toteShelf', () => toteShelf(ext, check));
        await step('toteDownloads', () => toteDownloads(ext, check));
        await step('totePartial', () => totePartial(ext, check));
        await step('toteDragOut', () => toteDragOut(ext));
        await step('media', () => media(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'desk-thumb') {
        await step('deskThumb', () => deskThumb(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'overview-perf') {
        await step('overviewPerf', () => overviewPerf(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'overview-state') {
        await step('overviewStateRace', () => overviewStateRace(ext, check));
        await step('desksRev3', () => desksRev3(ext, check));
        await step('overviewExitShift', () => overviewExitShift(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'quick-insert') {
        await step('quickInsert', () => quickInsert(ext, check));
        await step('quickInsertSnippets', () => quickInsertSnippets(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'rewrite-text') {
        await step('rewriteText', () => rewriteText(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'clipboard-pins') {
        await step('clipboardPins', () => clipboardPins(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'system-tray') {
        await step('systemTray', () => systemTray(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'panel-overflow') {
        await step('panelOverflow', () => panelOverflow(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'tote-drag-out') {
        await step('toteDragOut', () => toteDragOut(ext));
        log('DONE');
        return;
    }
    if (mode === 'desktop-drag-out') {
        try {
            await step('desktopDragOut', () => desktopDragOut(ext));
        } finally {
            log('DONE');
        }
        return;
    }
    if (mode === 'desktop-group-drag') {
        await step('desktopGroupDrag', () => desktopGroupDrag(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'desktop-app-drop') {
        await step('desktopAppDrop', () => desktopAppDrop(ext, check));
        log('DONE');
        return;
    }
    // PROBE_MODE=app-theming-reach tools/probe/runprobe.sh <out>.
    if (mode === 'app-theming-reach') {
        await step('appThemingReach', () => appThemingReach(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'mp-diag') {
        await step('magicPointerDiag', () => magicPointerDiag(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'cursor-shake') {
        await step('cursorShake', () => cursorShake(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'magic-pointer-energy' || (mode === 'shots' && only.length === 1 && only[0] === 'magicPointerEnergy')) {
        await step('magicPointerEnergy', () => magicPointerEnergy(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'magic-pointer-activation') {
        await step('magicPointerActivation', () => magicPointerActivation(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'magic-pointer') {
        await step('magicPointerActivation', () => magicPointerActivation(ext, check));
        await step('magicPointerSelection', () => magicPointerSelection(ext, check));
        await step('magicPointerEnergy', () => magicPointerEnergy(ext, check));
        await step('magicPointerVision', () => magicPointerVision(ext, check));
        await step('magicPointerSetupFlow', () => magicPointerSetupFlow(ext, check));
        await step('magicPointerAssistants', () => magicPointerAssistants(ext, check));
        await step('glintLocal', () => glintLocal(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'glint-local') {
        await step('glintLocal', () => glintLocal(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'magic-pointer-vision') {
        await step('magicPointerVision', () => magicPointerVision(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'magic-pointer-setup') {
        await step('magicPointerSetupFlow', () => magicPointerSetupFlow(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'magic-pointer-assistants') {
        await step('magicPointerSetupFlow', () => magicPointerSetupFlow(ext, check));
        await step('magicPointerAssistants', () => magicPointerAssistants(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'qs-teardown') {
        await step('quickSettingsTeardown', () => quickSettingsTeardown(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'notification-swipe') {
        await step('emptyNotifications', () => emptyNotifications(ext, check));
        await step('notificationSwipeMotion', () => notificationSwipeMotion(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'drawer-motion') {
        await step('drawerOpenTrace', () => drawerOpenTrace(ext, check));
        log('DONE');
        return;
    }
    await step('swipeStuck', () => swipeStuck(ext));
    if (mode !== 'motion')
        await toggle('quick-settings', Main.panel.statusArea.quickSettings.menu);
    const qs = Main.panel.statusArea.quickSettings.menu;
    const find = (actor, type) => {
        if (actor.constructor.name === type)
            return actor;
        for (const child of actor.get_children()) {
            const match = find(child, type);
            if (match)
                return match;
        }
        return null;
    };
    if (['', 'motion', 'shots'].includes(mode))
        await step('shadeReveals', () => shadeReveals(ext, check));
    if (['frosted-glass', 'frosted-glass-shots'].includes(mode) || only.includes('frostedGlass'))
        await step('frostedGlass', () => frostedGlass(ext, check));
    if (!mode)
        await step('qsDetailsMemory', () => qsDetailsMemory(ext, check));
    if (['', 'shots', 'taskbar'].includes(mode))
        await step('topbarEdges', () => topbarEdges(ext, check));
    if (!mode || only.includes('topbarTooltips'))
        await step('topbarTooltips', () => topbarTooltips(ext, check));
    if (mode === 'motion') {
        await step('drawerOpenTrace', () => drawerOpenTrace(ext, check));
        await step('taskbar', () => taskbar(ext, check));
        if (only.includes('taskbarWindowTitlesMotion')) {
            await withTaskbarProbeScale(['taskbarWindowTitlesMotion'], async () => {
                await step('taskbarWindowTitlesMotion', checkedTaskbarStep('taskbarWindowTitlesMotion',
                    (extension, verify) => taskbarWindowTitles(extension, verify, 'motion')));
            });
        }
        await step('desksRev3', () => desksRev3(ext, check, true));
        await step('motion', () => motion(qs, find, ext));
        log('DONE');
        return;
    }
    if (mode === 'drawer-search') {
        await step('drawerSearchReuse', () => drawerSearchReuse(ext, check, {featureReady, poll, spawnTaskbarWindow, withoutFeature}));
        for (const scale of [1, 1.6666667]) {
            await step('drawerDictionary', () => drawerDictionary(ext, check, scale));
            await step('drawerWindows', () => drawerWindows(ext, check, scale));
            await step('appDrawer', () => appDrawer(ext, check, scale));
        }
        log('DONE');
        return;
    }
    if (mode === 'app-drawer') {
        await step('drawerDictionary', () => drawerDictionary(ext, check));
        await step('drawerWindows', () => drawerWindows(ext, check));
        await step('drawerSearchReuse', () => drawerSearchReuse(ext, check, {featureReady, poll, spawnTaskbarWindow, withoutFeature}));
        await step('appDrawer', () => appDrawer(ext, check));
        await step('drawerMemory', () => drawerMemory(ext, check));
        await step('styleWarmup', () => styleWarmup(ext, check));
        await step('drawerSortByName', () => drawerSortByName(ext, check));
        await step('drawerRecentRow', () => drawerRecentRow(ext, check));
        await step('drawerDeskSwitch', () => drawerDeskSwitch(ext, check));
        await step('drawerBlocksAppGrid', () => drawerBlocksAppGrid(ext, check));
        await step('stockAppGrid', () => stockAppGrid(ext, check));
        await step('drawerAlwaysOn', () => drawerAlwaysOn(ext, check));
        await step('drawerDragReorder', () => drawerDragReorder(ext, check));
        await step('drawerFolder', () => drawerFolder(ext, check));
        await step('drawerWheelScroll', () => drawerWheelScroll(ext, check));
        await step('drawerFilletsUndimmed', () => drawerFilletsUndimmed(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'lock-timing') {
        await step('lockTiming', () => lockTiming(ext));
        await step('wallLocked', () => wallLocked(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'lock-fingerprint') {
        await step('lockFingerprint', () => lockFingerprint(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'unlock-animation') {
        await step('unlockAnimation', () => unlockAnimation(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'phone-panel-motion') {
        await step('phonePanelMotion', async () => {
            const {phonePanelMotionProbe} = await import(`file://${ext.path}/tools/probe/phonePanelMotion.js`);
            await phonePanelMotionProbe(ext, check, {paintFrame, poll, probeScale, log, wait});
        });
        log('DONE');
        return;
    }
    if (mode === 'phone-link') {
        await step('phoneLink', () => phoneLink(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'quick-share') {
        await step('quickShare', async () => {
            const {quickShareProbe} = await import(`file://${ext.path}/tools/probe/quickShare.js`);
            await quickShareProbe(ext, check, {paintFrame, poll, shot, probeScale, windowMotionDone, motionPreferenceSettled,
                shellLogOffset, shellErrorsSince});
        });
        log('DONE');
        return;
    }
    if (mode === 'phone-notif-section') {
        await step('phone-notif-section', () => phoneNotifSection(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'notification-banners') {
        await step('notificationBanners', () => notificationBanners(ext, check));
        await step('bannerReplay', () => bannerReplay(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'taskbar') {
        await step('taskbar', () => taskbar(ext, check));
        await step('taskbarDragStill', () => taskbarDrag(ext, check, false));
        await step('taskbarDragSlide', () => taskbarDrag(ext, check, true));
        await step('taskbarPressSquish', () => taskbarPressSquish(ext, check));
        await step('taskbarEdgeTargets', () => taskbarEdgeTargets(ext, check));
        await withTaskbarProbeScale(['taskbarRowWalks'], () => step('taskbarRowWalks', checkTaskbarRowWalks));
        await withTaskbarProbeScale(['taskbar-swipe'], async () => {
            await step('taskbar-swipe', () => taskbarSwipe(ext, check));
        });
        await step('taskbarDots', () => taskbarDots(ext, check));
        await withTaskbarProbeScale(['taskbarAttention'], () =>
            step('taskbarAttention', checkedTaskbarStep('taskbarAttention', taskbarAttention)));
        await step('taskbarShortcutNumbers', () => taskbarShortcutNumbers(ext, check));
        await withTaskbarProbeScale(['launchFeedback'], () => step('launchFeedback', checkLaunchFeedback));
        await withTaskbarProbeScale(['launchCard'], () => step('launchCard', checkLaunchCard));
        await withTaskbarProbeScale(['launchUnpinned'], () => step('launchUnpinned', checkLaunchUnpinned));
        await withTaskbarProbeScale(['restoreTiming'], () => step('restoreTiming', checkRestoreTiming));
        await step('quickSwitch', () => quickSwitch(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'quick-switch') {
        await step('quickSwitch', () => quickSwitch(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'session-exit') {
        await step('sessionExit', () => sessionExit(ext, check));
        await step('sessionExitLocked', () => sessionExitLocked(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'session-restore') {
        await step('sessionRestore', () => sessionRestore(ext, check, {featureReady, wait, paintFrame}));
        log('DONE');
        return;
    }
    if (mode === 'window-tiling') {
        await step('windowTiling', () => windowTiling(ext, check));
        await step('windowTilingKeyboard', () => windowTilingKeyboard(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'split-divider') {
        await step('splitDivider', () => splitDivider(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'desks') {
        await step('desks', () => desks(ext, check));
        await step('desksDrag', () => desksDrag(ext, check));
        await step('desksWindowDrag', () => desksWindowDrag(ext, check));
        await step('desksPreviewHover', () => desksPreviewHover(ext, check));
        await step('desksNewDeskPill', () => desksNewDeskPill(ext, check));
        await step('desksCardScale', () => desksCardScale(ext, check));
        await step('desksPreviewFade', () => desksPreviewFade(ext, check));
        await step('desksLeftWall', () => desksLeftWall(ext, check));
        await step('deskAi', () => deskAi(ext, check));
        log('DONE');
        return;
    }
    if (mode === 'os-updates') {
        await step('osUpdates', async () => {
            const {osUpdates} = await import(`file://${ext.path}/tools/probe/osUpdates.js`);
            await osUpdates(ext, check, {paintFrame, poll, shot, pixelAt, probeScale});
        });
        log('DONE');
        return;
    }
    if (mode === 'firmware-updates') {
        await step('firmwareUpdates', async () => {
            // The Shell keeps its usual system bus. Only the feature and the Settings window use the private one.
            const address = GLib.getenv('PROBE_FIRMWARE_BUS') || '';
            const runtime = GLib.get_user_runtime_dir();
            const stub = `${runtime}/firmware-bin/fwupdmgr`;
            const busPrefix = `unix:path=${runtime}/firmware-bus,guid=`;
            if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile' ||
                !address.startsWith(busPrefix) || !/^[0-9a-f]{32}$/.test(address.slice(busPrefix.length)) ||
                GLib.find_program_in_path('fwupdmgr') !== stub)
                throw new Error('The firmware probe requires its private system bus and fwupdmgr stub');
            const {io} = await import(`file://${ext.path}/lib/appColors.js`);
            const {FirmwareUpdatesFeature} = await import(`file://${ext.path}/addons/system-care/firmwareUpdates.js`);
            const {State, Urgency, PrivacyScope} = await import('resource:///org/gnome/shell/ui/messageTray.js');
            const bus = Gio.DBusConnection.new_for_address_sync(address, Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT |
                Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, null, null);
            const call = (connection, name, path, iface, method, params = null) => io(connection, 'call', 'call_finish',
                name, path, iface, method, params, null, Gio.DBusCallFlags.NO_AUTO_START, 4000, null);
            const dbus = 'org.freedesktop.DBus';
            const [activatable] = (await call(bus, dbus, '/org/freedesktop/DBus', dbus, 'ListActivatableNames')).deepUnpack();
            if (!address.endsWith(`guid=${bus.get_guid()}`) || activatable.some(name => name !== dbus))
                throw new Error('The firmware probe requires a bus without activatable services');
            const fake = (method, params) => call(bus, 'org.freedesktop.fwupd', '/', 'org.andromeda.FakeFwupd', method, params);
            const gtk = (method, params) => call(Gio.DBus.session, 'org.gtk.Notifications', '/org/gtk/Notifications',
                'org.gtk.Notifications', method, params);
            const software = 'org.gnome.Software', noticeId = 'updates-available';
            const postSoftware = title => gtk('AddNotification', new GLib.Variant('(ssa{sv})',
                [software, noticeId, {title: new GLib.Variant('s', title)}]));
            const removeSoftware = () => gtk('RemoveNotification', new GLib.Variant('(ss)', [software, noticeId]));
            const settings = ext.stateObj._settings;
            const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
            const notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
            const saved = [[settings, 'firmware-last-check'], [settings, 'firmware-update-notified'],
                [settings, 'prefs-initial-page'], [desktop, 'color-scheme'], [notifications, 'show-banners']]
                .map(([store, key]) => [store, key, store.get_user_value(key)]);
            const tray = Main.messageTray;
            const ids = {mouse: 'a'.repeat(40), dock: 'b'.repeat(40)};
            const mouse = {DeviceId: ids.mouse, Name: 'Mouse', Version: '1.0', Flags: 34, Icon: ['input-mouse-symbolic']};
            const dock = {DeviceId: ids.dock, Name: 'Dock', Version: '1.0', Flags: 34, Icon: ['video-display-symbolic']};
            const offer = (Version, Urgency = 4) => [{Version, Urgency}];
            const scenario = (devices, releases, stale = false, install = {stepMs: 20}) => {
                const fresh = stale ? '[{"RemoteId":"stale","Type":1,"Flags":1,"ModificationTime":1},' +
                    '{"RemoteId":"disabled","Type":1,"Flags":0,"ModificationTime":18446744073709551615}]' : '[]';
                const byId = Object.fromEntries(Object.entries(releases).map(([name, value]) => [ids[name], value]));
                const json = JSON.stringify({devices, releases: byId, install, remotes: []})
                    .replace('"remotes":[]', `"remotes":${fresh}`)
                    .replace('"Flags":"large flags"', '"Flags":197032573957375297');
                return fake('SetScenario', new GLib.Variant('(s)', [json]));
            };
            const calls = async () => (await fake('GetCalls')).deepUnpack()[0];
            const feature = new FirmwareUpdatesFeature(ext.stateObj, settings, {startup: 1, settle: 0.07, deviceLimit: 0.45});
            feature._systemBus = () => Promise.resolve(bus);
            feature._networkState = () => ({online: true, metered: false});
            const waitCheck = async (after, label) => waitForCheck(`firmwareUpdates: ${label}`,
                async () => (await calls()).GetDevices > after && !feature._check, check, undefined, 10000);
            const change = async (devices, releases) => {
                const before = (await calls()).GetDevices;
                await scenario(devices, releases);
                await waitCheck(before, 'checks the changed devices or catalog');
            };
            const refreshLog = Gio.File.new_for_path(`${out}/firmware-refresh.log`);
            const offset = shellLogOffset();
            let enabled = false, preferences, softwarePosted = false, settingsInstalls = 0;
            const restoreScale = await probeScale(check);
            const colors = await featureReady(ext, 'dynamic-color');
            try {
                check('firmwareUpdates: the regular startup feature is disabled in the probe',
                    !ext.stateObj._features.has('firmware-updates'));
                await probeDesktop(ext, check, 'firmwareUpdates');
                settings.set_strv('firmware-update-notified', []);
                notifications.set_boolean('show-banners', true);
                await scenario([mouse, {...dock, Flags: 'large flags'}], {mouse: offer('1.1', 3), dock: offer('1.1')}, true);
                feature.enable();
                enabled = true;
                await waitCheck(0, 'checks at startup');
                check('firmwareUpdates: no notification for high urgency or internal devices',
                    !feature._notification && !settings.get_strv('firmware-update-notified').length);
                await wait(600);
                check('firmwareUpdates: refresh only invokes the stub and ignores its own Changed signal',
                    (await calls()).GetDevices === 1 && refreshLog.query_exists(null) &&
                    new TextDecoder().decode(refreshLog.load_contents(null)[1]) === 'refresh --no-remote-check --json\n');

                for (const [scheme, version] of [['light', '1.2'], ['dark', '1.3']]) {
                    desktop.set_string('color-scheme', `prefer-${scheme}`);
                    check(`firmwareUpdates: ${scheme} scheme is active`,
                        await poll(() => colors._isLight() === (scheme === 'light'), 4000));
                    await colors.whenIdle();
                    await change([mouse], {mouse: offer(version)});
                    const notification = feature._notification;
                    const source = notification?.source;
                    check('firmwareUpdates: one critical update has the device text, icon and notification policy',
                        notification?.title === 'Critical firmware update' &&
                        notification.body === `Version ${version} is available for your Mouse.` &&
                        notification.gicon.get_names()[0] === 'input-mouse-symbolic' && notification.source.title === 'Devices' &&
                        notification.urgency === Urgency.NORMAL && notification.privacyScope === PrivacyScope.SYSTEM &&
                        !notification.isTransient && notification.actions.some(action => action.label === 'View update'));
                    const bannerReady = await poll(() => tray._notificationState === State.SHOWN &&
                        tray._banner?.notification === notification && tray._banner.mapped, 5000);
                    check('firmwareUpdates: N1 banner is painted', bannerReady);
                    if (bannerReady) {
                        await paintFrame();
                        await shot(`firmware-N1-${scheme}`, tray._banner);
                    }
                    const history = settings.get_strv('firmware-update-notified');
                    await change([mouse], {mouse: offer(version)});
                    check('firmwareUpdates: repeating the offer posts nothing twice', notification === feature._notification &&
                        settings.get_strv('firmware-update-notified').join() === history.join());
                    const before = (await calls()).GetDevices;
                    await fake('StartInstall', new GLib.Variant('(s)', [mouse.DeviceId]));
                    await waitCheck(before, 'checks after a simulated install');
                    check('firmwareUpdates: the installed update is withdrawn', !feature._notification &&
                        !tray.getSources().includes(source));
                }

                await postSoftware(GLib.dgettext('gnome-software', 'Critical Updates Ready to Install'));
                softwarePosted = true;
                const softwareSource = tray.getSources().find(source => source._appId === software);
                const history = settings.get_strv('firmware-update-notified').join();
                const plural = {mouse: offer('2.0'), dock: offer('2.0')};
                await change([mouse, dock], plural);
                check('firmwareUpdates: Software critical notice stays and the firmware offers remain unannounced',
                    softwareSource?.notifications.some(item => item.id === noticeId) && !feature._notification &&
                    settings.get_strv('firmware-update-notified').join() === history);
                await postSoftware('Updates Available');
                await change([mouse, dock], plural);
                const notification = feature._notification;
                check('firmwareUpdates: two critical updates share one notice beside ordinary Software updates',
                    notification?.title === 'Critical firmware updates' && notification.body === 'Updates are available for 2 of your devices.' &&
                    notification.source.notifications.length === 1);

                const previousWindows = new Set(global.display.list_all_windows());
                const environment = ['DBUS_SYSTEM_BUS_ADDRESS', 'FWUPD_DBUS_SOCKET'].map(name => [name, GLib.getenv(name)]);
                GLib.setenv('DBUS_SYSTEM_BUS_ADDRESS', address, true);
                GLib.unsetenv('FWUPD_DBUS_SOCKET');
                try {
                    notification.actions.find(action => action.label === 'View update').activate();
                } finally {
                    for (const [name, value] of environment) {
                        if (value === null)
                            GLib.unsetenv(name);
                        else
                            GLib.setenv(name, value, true);
                    }
                }
                check('firmwareUpdates: View update requests the firmware page',
                    settings.get_string('prefs-initial-page') === 'about/firmware-updates');
                const findPreferences = () => global.display.list_all_windows().find(window => !previousWindows.has(window) &&
                    window.get_gtk_application_id() === 'org.gnome.Andromeda.Settings');
                await waitForCheck('firmwareUpdates: View update opens Andromeda Settings', () => {
                    preferences = findPreferences();
                    return preferences && !settings.get_string('prefs-initial-page');
                }, check, () => ({}), 25000);
                const settingsPage = async (action, text) => {
                    const process = Gio.Subprocess.new(['timeout', '18', `${ext.path}/tools/probe/firmware-page.py`,
                        String(preferences.get_pid()), action, text], Gio.SubprocessFlags.NONE);
                    await io(process, 'wait_async', 'wait_finish', null);
                    if (!process.get_successful())
                        await shot('firmware-page-error', preferences.get_compositor_private(), 16);
                    check(`firmwareUpdates: Settings ${action} ${text}`, process.get_successful(), await calls());
                };
                await settingsPage('wait', 'Updates come from the makers of your devices.');
                if ((GLib.getenv('PROBE_SCALE') || '').startsWith('1.6')) {
                    // The pictures that are compared with the approved mockups.
                    await removeSoftware();
                    softwarePosted = false;
                    check('firmwareUpdates: no banner covers the window',
                        await poll(() => tray._notificationState === State.HIDDEN, 8000));
                    const receiver = {...mouse, Name: 'Nova 3P USB Receiver', Vendor: 'SteelSeries', Version: '1.1',
                        Icon: ['media-removable-symbolic']};
                    const release = [{Version: '2.0', Urgency: 4, Description: '<p>Improves wireless stability and fixes ' +
                        'intermittent audio dropouts.</p><ul><li>Improved reconnect behavior.</li></ul>'}];
                    for (const scheme of ['light', 'dark']) {
                        const picture = async name => {
                            await wait(900);
                            await paintFrame();
                            await shot(`firmware-page-${name}-${scheme}`, preferences.get_compositor_private(), 16);
                        };
                        desktop.set_string('color-scheme', `prefer-${scheme}`);
                        await scenario([], {});
                        await settingsPage('wait', 'No supported devices');
                        await picture('empty');
                        await scenario([receiver], {mouse: release}, false, {stepMs: 3000});
                        await settingsPage('wait', 'Updates available');
                        await picture('update');
                        await settingsPage('click', 'Update');
                        await settingsPage('wait', 'Update Nova 3P USB Receiver?');
                        await picture('confirm');
                        await settingsPage('click', 'Update');
                        await settingsPage('wait', '62%');
                        await picture('installing');
                        await settingsPage('wait', 'Update installed');
                        await picture('installed');
                        await settingsPage('click', 'Done');
                        await scenario([receiver], {mouse: release}, false, {error: 'Write', message: 'Fixture write error'});
                        await settingsPage('wait', 'Updates available');
                        await settingsPage('click', 'Update');
                        await settingsPage('wait', 'Update Nova 3P USB Receiver?');
                        await settingsPage('click', 'Update');
                        await settingsPage('wait', "The update didn't finish");
                        await picture('failed');
                        await settingsPage('click', 'Close');
                        settingsInstalls += 2;
                        await wait(700); // A window with a closing dialog ignores its own close button.
                    }
                }
                preferences.delete(global.get_current_time());
                check('firmwareUpdates: Settings window closes', await poll(() => !findPreferences(), 4000));
                preferences = null;

                await change([mouse, dock], {...plural, mouse: offer('2.1')});
                const source = feature._source;
                const beforeDisable = (await calls()).GetDevices;
                check('firmwareUpdates: a notice is present before disable', !!source && !!feature._notification);
                feature.disable();
                enabled = false;
                await fake('EmitChanged');
                await wait(600);
                check('firmwareUpdates: disable removes the source, notice, timer and subscriptions',
                    !feature._source && !feature._notification && !feature._timer && !feature._subscriptions.length &&
                    !tray.getSources().includes(source) && (await calls()).GetDevices === beforeDisable);
                check('firmwareUpdates: Shell never warns while reading uint64 values',
                    !shellErrorsSince(offset, /cannot be safely stored in a JS Number/).length);
                check('firmwareUpdates: only Settings calls Install', ((await calls()).Install ?? 0) === settingsInstalls);
            } finally {
                if (enabled)
                    feature.disable();
                preferences?.delete(global.get_current_time());
                if (softwarePosted)
                    await removeSoftware();
                for (const [store, key, value] of saved) {
                    if (value)
                        store.set_value(key, value);
                    else
                        store.reset(key);
                }
                await colors.whenIdle();
                await restoreScale?.();
            }
        });
        log('DONE');
        return;
    }
    if (mode === 'desk-ai') {
        await step('deskAi', () => deskAi(ext, check));
        log('DONE');
        return;
    }
    // Header lifecycle and picker allocation regressions, including Combine.
    // PROBE_MODE=desks-windows tools/probe/runprobe.sh <out>.
    // PROBE_MODE=desks-input also covers Rev 4 typing, rename and navigation.
    if (mode === 'desks-windows' || mode === 'desks-input') {
        await step('overviewExitShift', () => overviewExitShift(ext, check));
        await step('desksRev3', () => desksRev3(ext, check));
        log('DONE');
        return;
    }
    if (mode !== 'shots') {
        await step('qsIconMotion', () => qsIconMotion(ext, check));
        await step('qsIconMotionLocked', () => qsIconMotionLockLogin(ext, check));
        await step('quickSettingsNightLight', () => quickSettingsNightLight(ext, check));
        await step('qsDetailsTeardown', () => qsDetailsTeardown(ext, check));
        await step('ddcBrightness', () => ddcBrightness(ext, check,
            {featureReady, paintFrame, poll, probeScale, shellLogOffset, shellErrorsSince}));
    }
    await step('sliderIconMotion', () => sliderIconMotion(ext, check));
    await step('osdMotion', () => osdMotion(ext, check,
        {featureReady, paintFrame, poll, probeScale, shellLogOffset, shellErrorsSince, shot, wait}));
    await step('hotCorners', () => hotCorners(ext, check));
    await step('largeText', () => recentFeaturesProbe('largeText', ext, check));
    await step('previewHoverStable', () => recentFeaturesProbe('previewHoverStable', ext, check));
    await step('qsPowerMenuWidth', () => qsPowerMenuWidth(ext, check));
    await step('powerExtras', () => powerExtras(ext, check));
    await step('lowBatterySaver', () => lowBatterySaver(ext, check));
    await step('qsLabelMarquee', () => qsLabelMarquee(ext, check));
    await step('largeTextSurfaces', async () => {
        const {largeTextSurfaces} = await import(`file://${ext.path}/tools/probe/largeTextSurfaces.js`);
        const report = (name, passed, detail, showDetail) => {
            try {
                check(name, passed, detail, showDetail);
            } catch (error) {
                // check() logs before throwing. Finish the surface sweep and let
                // the runner fail from the recorded errors.
                if (passed || error.message !== name)
                    throw error;
            }
        };
        await largeTextSurfaces(ext, report, {log, poll, wait, paintFrame, probeDesktop, probeScale,
            featureReady, deskCountFixture, bouncerKeyboardDevice, media: inspect => media(ext, report, false, inspect)});
    });
    await step('widgetLargeText', async () => {
        const restoreScale = Number(GLib.getenv('PROBE_SCALE') || 1) !== 1 ? await probeScale(check) : null;
        try {
            await recentFeaturesProbe('widgetLargeText', ext, check);
        } finally { await restoreScale?.(); }
    });
    await step('mediaScroll', () => media(ext, check, true));
    await step('widgetHandles', async () => {
        const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
        const layoutMode = Number.isInteger(requested) && requested > 1 ? 2 : null;
        const restoreScale = requested !== 1 ? await probeScale(check, requested, false, layoutMode) : null;
        try {
            if (requested !== 1)
                check('widgetHandles: requested display scale is active', Math.abs(restoreScale?.scale - requested) < 0.01);
            await recentFeaturesProbe('widgetHandles', ext, check);
        } finally { await restoreScale?.(); }
    });
    await step('widgetRemoval', () => recentFeaturesProbe('widgetRemoval', ext, check));
    await step('widgetLimit', () => recentFeaturesProbe('widgetLimit', ext, check));
    await step('desktopClearFade', () => recentFeaturesProbe('desktopClearFade', ext, check));
    await step('desktopBackup', () => recentFeaturesProbe('desktopBackup', ext, check));
    await step('qsNightLightLayout', () => recentFeaturesProbe('qsNightLightLayout', ext, check));
    await step('qsEdit', async () => {
        const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
        const layoutMode = Number.isInteger(requestedScale) && requestedScale > 1 ? 2 : null;
        const scaled = requestedScale !== 1 && Main.sessionMode.currentMode === 'user';
        const restoreScale = scaled ? await probeScale(check, requestedScale, false, layoutMode) : null;
        try {
            if (scaled) {
                await paintFrame();
                const uiScale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                check('qs-edit drag: requested display scale is active', Math.abs(restoreScale?.scale - requestedScale) < 0.01 &&
                    uiScale === (layoutMode ? requestedScale : 1));
            }
            await qsEdit(ext, check);
        } finally {
            await restoreScale?.();
        }
    });
    const restoreQSScale = mode === 'shots' ? await probeScale(check) : null;
    try {
        if (mode === 'shots' && Math.abs(Number(GLib.getenv('PROBE_SCALE')) - 1.667) < 0.01) {
            await step('quickShareNearbyShots', async () => {
                const {quickShareNearbyShots} = await import(`file://${ext.path}/tools/probe/quickShare.js`);
                await quickShareNearbyShots(ext, check, {paintFrame, poll, shot});
            });
        }
        await step('keepDisplayOn', () => keepDisplayOn(ext, check));
        await step('qsQuickNote', () => qsQuickNote(ext, check));
        await step('qsContrast', () => qsContrast(ext, check));
        await step('panelMenuClicks', () => panelMenuClicks(ext, check));
        await step('panelMenuReopen', () => panelMenuReopen(ext, check));
        await step('menuDrag', () => menuDrag(ext, check));
        await step('keyboardMenu', () => keyboardMenu(ext, check));
        await step('a11yMenu', () => a11yMenu(ext, check));
        await step('qsSliderDrags', () => qsSliderDrags(ext, check));
    } finally {
        await restoreQSScale?.();
    }
    await step('updateChip', async () => {
        const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
        const layoutMode = Number.isInteger(requested) && requested > 1 ? 2 : null;
        const restore = requested === 1 ? null : await probeScale(check, requested, false, layoutMode);
        try {
            if (requested !== 1)
                check('updater: requested display scale is active', Math.abs(restore?.scale - requested) < 0.01 &&
                    St.ThemeContext.get_for_stage(global.stage).scale_factor === (layoutMode ? requested : 1));
            const {updateChip} = await import(`file://${ext.path}/tools/probe/updater.js`);
            await updateChip(ext, check, {paintFrame, poll, shot});
        } finally {
            await restore?.();
        }
    });
    await step('updateNotice', async () => {
        const {updateNotice} = await import(`file://${ext.path}/tools/probe/updateNotice.js`);
        await updateNotice(ext, check, {featureReady, poll}, false);
    });
    await step('updateNoticeCommit', async () => {
        const {updateNotice} = await import(`file://${ext.path}/tools/probe/updateNotice.js`);
        await updateNotice(ext, check, {featureReady, poll}, true);
    });
    await step('updatePreferences', async () => {
        const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
        const layoutMode = Number.isInteger(requested) && requested > 1 ? 2 : null;
        const restore = requested === 1 ? null : await probeScale(check, requested, false, layoutMode);
        try {
            const {updatePreferences} = await import(`file://${ext.path}/tools/probe/updater.js`);
            await updatePreferences(ext, check);
        } finally {
            await restore?.();
        }
    });
    await step('uninstallProgress', async () => {
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (!display)
            throw new Error('Uninstall progress needs the probe Wayland display');
        const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
        const layoutMode = Number.isInteger(requested) && requested > 1 ? 2 : null;
        const restore = requested === 1 ? null : await probeScale(check, requested, false, layoutMode);
        try {
            const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE});
            launcher.setenv('WAYLAND_DISPLAY', display, true);
            launcher.unsetenv('WAYLAND_SOCKET');
            launcher.unsetenv('DISPLAY');
            launcher.setenv('GDK_BACKEND', 'wayland', true);
            const args = mode === 'shots' ? ['--out', out] : [];
            const child = launcher.spawnv(['timeout', '15', 'gjs', '-m', `${ext.path}/tools/uninstall-progress-shot.js`, ...args]);
            const [, stdout, stderr] = await new Promise((resolve, reject) => {
                child.communicate_utf8_async(null, null, (_child, result) => {
                    try {
                        resolve(child.communicate_utf8_finish(result));
                    } catch (error) {
                        reject(error);
                    }
                });
            });
            check('uninstall progress: all stages render in light and dark', child.get_successful() &&
                stdout.includes('PASS Uninstall progress in light and dark') && !/CRITICAL|JS ERROR/.test(stderr), stdout + stderr);
        } finally {
            await restore?.();
        }
    });
    await step('wifiDialog', () => wifiDialog(ext, check));
    await step('endSession', () => endSession(ext, check));
    await step('sessionExit', () => sessionExit(ext, check));
    await step('sessionExitLocked', () => sessionExitLocked(ext, check));
    await step('sessionRestore', () => sessionRestore(ext, check, {featureReady, wait, paintFrame}));
    await step('soundToggles', () => soundToggles(ext, check, {featureReady, log}));
    await step('soundTheme', () => soundThemeProbe(ext, check));
    await step('readyNotifications', () => readyNotifications(ext, check));
    await step('driveHealth', () => driveHealth(ext, check));
    await step('peripheralBattery', () => peripheralBattery(ext, check));
    await step('notifications', () => notifications(ext));
    await step('notificationUrgentOrder', () => notificationUrgentOrder(ext, check));
    await step('emptyNotifications', () => emptyNotifications(ext, check));
    await step('notificationHistory', () => notificationHistory(ext, check));
    await step('notificationCopyCode', async () => {
        const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
        const restoreScale = requested === 1 ? null
            : await probeScale(check, requested, false, Number.isInteger(requested) ? 2 : null);
        try {
            await notificationCopyCode(ext, check);
        } finally {
            await restoreScale?.();
        }
    });
    await step('notificationCards', () => notificationCards(ext, check));
    await step('notificationBanners', () => notificationBanners(ext, check));
    await step('notificationRetention', () => notificationRetention(ext, check));
    await step('bannerReplay', () => bannerReplay(ext, check));
    await step('wallpaperBlurProbe', () => wallpaperBlurProbe(ext, check));
    await step('notificationPerformance', () => notificationPerformance(ext, check));
    await step('sourceRegistryExit', async () => {
        // The runner fails this run if the Shell then crashes on exit with the registry loaded.
        const {sourceRegistry} = await import(`file://${ext.path}/lib/widgets/contactsData.js`);
        const {default: EDataServer} = await import('gi://EDataServer?version=1.2');
        const registry = await sourceRegistry(EDataServer);
        check('source registry: loaded for the session', registry.list_sources(null).length > 0);
    });
    await step('spec163Alerts', async () => {
        const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
        const restoreScale = requested === 1 ? null
            : await probeScale(check, requested, false, Number.isInteger(requested) ? 2 : null);
        try {
            await spec163Alerts(ext, check);
        } finally {
            await restoreScale?.();
        }
    });
    await step('spec121Glance', async () => {
        const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
        const restoreScale = requested === 1 ? null
            : await probeScale(check, requested, false, Number.isInteger(requested) ? 2 : null);
        try {
            await spec121Glance(ext, check);
        } finally {
            await restoreScale?.();
        }
    });
    await step('spec121Revisions', async () => {
        const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
        const restoreScale = requested === 1 ? null
            : await probeScale(check, requested, false, Number.isInteger(requested) ? 2 : null);
        try {
            await spec121Revisions(ext, check);
        } finally {
            await restoreScale?.();
        }
    });
    await step('spec121MoreSources', async () => {
        const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
        const restoreScale = requested === 1 ? null
            : await probeScale(check, requested, false, Number.isInteger(requested) ? 2 : null);
        try {
            await spec121MoreSources(ext, check);
        } finally {
            await restoreScale?.();
        }
    });
    await step('spec121Leave', async () => {
        const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
        const restoreScale = requested === 1 ? null
            : await probeScale(check, requested, false, Number.isInteger(requested) ? 2 : null);
        try {
            await spec121Leave(ext, check);
        } finally {
            await restoreScale?.();
        }
    });
    await step('lockNotifications', () => lockNotifications(ext));
    await step('lockBannerEdge', () => lockBannerEdge(ext, check));
    await step('lockTopBar', () => lockTopBar(ext, check));
    await step('lockClockFaces', async () => {
        await motionPreferenceSettled(ext);
        const {lockClockFacesProbe} = await import(`file://${ext.path}/tools/probe/lockClockFaces.js`);
        await lockClockFacesProbe(ext, check, {featureReady, poll, probeScale, paintFrame, allocatedBounds,
            shot, shellLogOffset, shellErrorsMatching});
    });
    await step('lockPassword', () => lockPassword(check));
    await step('lockBouncerSheet', () => lockBouncerSheet(ext, check));
    await step('lockFingerprint', () => lockFingerprint(ext, check));
    await step('unlockAnimation', () => unlockAnimation(ext, check));
    await step('clipboardSuperV', () => clipboardSuperV(ext, check));
    await step('clipboardPasswords', () => clipboardPasswords(ext, check));
    await step('clipboardShare', () => clipboardShare(ext, check));
    await step('clipboardClosedRows', () => clipboardClosedRows(ext, check));
    await step('clipboard', () => clipboard(ext, check));
    await step('tips', () => tips(ext, check));
    await step('clipboardEmptyPaste', () => clipboardEmptyPaste(ext, check));
    await step('nudges', () => nudges(ext, check));
    await step('systemTray', () => systemTray(ext, check));
    await step('panelOverflow', () => panelOverflow(ext, check));
    await step('agents', async () => {
        await probeDesktop(ext, check, 'agents');
        const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
        const restoreScale = requested === 1 ? null
            : await probeScale(check, requested, false, Number.isInteger(requested) ? 2 : null);
        try {
            await paintFrame();
            const scale = global.display.get_monitor_scale(Main.layoutManager.primaryIndex);
            check('agents: requested display scale is active', Math.abs(scale - requested) < 0.01);
            const {agentsProbe} = await import(`file://${ext.path}/tools/probe/agents.js`);
            await agentsProbe(ext, check, {paintFrame, poll, shot, spawnTaskbarWindow, shots: mode === 'shots'});
        } finally {
            await restoreScale?.();
        }
    });
    const probeAgentDesktopAccess = async (name, runProbe, module = 'agentAccess') => {
        await probeDesktop(ext, check, name);
        const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
        const restoreScale = requested === 1 ? null
            : await probeScale(check, requested, false, Number.isInteger(requested) ? 2 : null);
        try {
            await paintFrame();
            const scale = global.display.get_monitor_scale(Main.layoutManager.primaryIndex);
            check(`${name}: requested display scale is active`, Math.abs(scale - requested) < 0.01);
            const probes = await import(`file://${ext.path}/tools/probe/${module}.js`);
            await probes[runProbe](ext, check, {paintFrame, poll, shot, spawnTaskbarWindow, shots: mode === 'shots'});
        } finally {
            await restoreScale?.();
        }
    };
    await step('shellActions', () => probeAgentDesktopAccess('shellActions', 'shellActionsProbe'));
    await step('agentAccess', () => probeAgentDesktopAccess('agentAccess', 'agentAccessProbe'));
    await step('agentControl', () => probeAgentDesktopAccess('agentControl', 'agentControlProbe', 'agentControl'));
    await step('panelArrival', async () => {
        await featureReady(ext);
        const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
        const layoutMode = Number.isInteger(requested) && requested > 1 ? 2 : null;
        const restoreScale = requested !== 1 ? await probeScale(check, requested, false, layoutMode) : null;
        try {
            if (requested !== 1) {
                await paintFrame();
                const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                check('panel arrivals: requested display scale is active',
                    Math.abs(restoreScale?.scale - requested) < 0.01 && scale === (layoutMode ? requested : 1));
                // As in shadeReveals: after the scale change each ClutterText relayouts on its first
                // frame at the new resource scale, inside the stage-view update (Clutter itself, no JS
                // frame), and the stock QS placeholder and overlay bound to the grid warn once
                // ("Can't update stage views"). The step opens QS, so paint it once before counting.
                const warmQs = Main.panel.statusArea.quickSettings.menu;
                warmQs.open({animate: false});
                await paintFrame();
                await paintFrame();
                warmQs.close({animate: false});
                await wait(80);
            }
            await motionPreferenceSettled(ext);
            const offset = shellLogOffset();
            const {panelArrivalProbe} = await import(`file://${ext.path}/tools/probe/panelArrival.js`);
            await panelArrivalProbe(ext, check, {paintFrame, poll, shot, mode, log});
            const errors = shellErrorsSince(offset, /JS ERROR|CRITICAL|Can't update stage views/);
            check('panel arrivals: clean Shell log', errors.length === 0, errors);
        } finally {
            await restoreScale?.();
        }
    });
    await step('clipboardPins', () => clipboardPins(ext, check));
    await step('quickInsert', () => quickInsert(ext, check));
    await step('quickInsertSnippets', () => quickInsertSnippets(ext, check));
    await step('rewriteText', () => rewriteText(ext, check));
    await step('shadowPerformance', () => shadowPerformance(ext, check));
    await step('dynamicColorPerformance', () => dynamicColorPerformance(ext, check));
    await step('staticPopupColors', async () => {
        const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
        const restoreScale = scale === 1 ? null : await probeScale(check, scale, false,
            Number.isInteger(scale) ? 2 : null);
        try {
            await staticPopupColors(ext, check);
        } finally {
            await restoreScale?.();
        }
    });
    await step('contrastStyles', () => contrastStyles(ext, check));
    await step('screen-keyboard-theme', () => screenKeyboardTheme(ext, check));
    await step('appWindowShape', () => appWindowShape(ext, check, {featureReady, motionPreferenceSettled, poll}));
    await step('fullscreenSlideEnds', () => fullscreenSlideEnds(ext, check, {featureReady, motionPreferenceSettled,
        poll, wait, paintFrame, spawnTaskbarWindow, probeDesktop, probeScale, windowMotionDone, paintsActor, traceUnredirect}));
    await step('tote', () => tote(ext, check));
    await step('toteShelf', () => toteShelf(ext, check));
    await step('toteDownloads', () => toteDownloads(ext, check));
    await step('totePartial', () => totePartial(ext, check));
    await step('toteDragOut', () => toteDragOut(ext));
    await step('desktopMenu', () => desktopMenu(ext, check));
    await step('desktopIcons', () => desktopIcons(ext, check));
    await step('desktopLaunchMotion', () => desktopLaunchMotion(ext, check));
    await step('untrustedLauncher', () => untrustedLauncher(ext, check));
    await step('desktopPreviews', () => desktopPreviews(ext, check));
    await step('desktopGroupDrag', () => desktopGroupDrag(ext, check));
    await step('desktopAppDrop', () => desktopAppDrop(ext, check));
    await step('widgets', () => widgets(ext, check));
    await step('notch', async () => {
        const {notchProbe} = await import(`file://${ext.path}/tools/probe/notch.js`);
        await notchProbe(ext, check, {paintFrame, poll, shot, wait, probeScale, log});
    });
    await step('focus', async () => {
        const {focusProbe} = await import(`file://${ext.path}/tools/probe/focus.js`);
        await focusProbe(ext, check, {paintFrame, poll, shot, mode, wait});
    });
    await step('darkTheme', async () => {
        const {darkThemeProbe} = await import(`file://${ext.path}/tools/probe/darkTheme.js`);
        const restoreScale = Number(GLib.getenv('PROBE_SCALE') || 1) !== 1 ? await probeScale(check) : null;
        try {
            await darkThemeProbe(ext, check, {poll, wait, shot, mode});
        } finally {
            await restoreScale?.();
        }
    });
    await step('timeOfDayWallpaper', () => timeOfDayWallpaperProbe(ext, check));
    await step('powerSaver', async () => {
        const {powerSaverProbe} = await import(`file://${ext.path}/tools/probe/darkTheme.js`);
        const restoreScale = Number(GLib.getenv('PROBE_SCALE') || 1) !== 1 ? await probeScale(check) : null;
        try {
            await powerSaverProbe(ext, check, {poll, wait, shot, mode});
        } finally {
            await restoreScale?.();
        }
    });
    await step('daily-widgets', async () => {
        const {dailyWidgets} = await import(`file://${ext.path}/tools/probe/dailyWidgets.js`);
        const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
        const layoutMode = Number.isInteger(requestedScale) && requestedScale > 1 ? 2 : null;
        const restore = requestedScale === 1 ? null : await probeScale(check, requestedScale, false, layoutMode);
        try {
            if (requestedScale !== 1)
                check('daily widgets: requested display scale is active', Math.abs(restore?.scale - requestedScale) < 0.01 &&
                    St.ThemeContext.get_for_stage(global.stage).scale_factor === (layoutMode ? requestedScale : 1));
            await dailyWidgets(ext, check, {mode, paintFrame, poll, probeDesktop, shot});
        } finally {
            await restore?.();
        }
    });
    await step('systemWidgets', async () => {
        const {systemWidgets} = await import(`file://${ext.path}/tools/probe/systemWidgets.js`);
        const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
        // Physical layout mode exercises St's integer HiDPI scale too.
        const layoutMode = Number.isInteger(requestedScale) && requestedScale > 1 ? 2 : null;
        const restoreScale = requestedScale !== 1 ? await probeScale(check, requestedScale, false, layoutMode) : null;
        try {
            if (restoreScale) await paintFrame();
            await systemWidgets(ext, check, {paintFrame, poll, shot, wait, mode});
        } finally {
            if (restoreScale) {
                // A DisplayConfig reply can precede the work-area update from the
                // restored struts. Either change closes an open widget picker.
                const theme = St.ThemeContext.get_for_stage(global.stage);
                const layout = Main.layoutManager;
                const desktop = ext.stateObj._features.get('desktop');
                const owner = {};
                let changedAt;
                const changed = () => { changedAt = GLib.get_monotonic_time(); };
                layout.connectObject('monitors-changed', changed, owner);
                global.display.connectObject('workareas-changed', changed, owner);
                theme.connectObject('notify::scale-factor', changed, owner);
                try {
                    await restoreScale();
                    changed();
                    await paintFrame();
                    check('system widgets: desktop settled after scale restore', await poll(() =>
                        !layout._updateRegionIdle && !desktop?._later &&
                        GLib.get_monotonic_time() - changedAt >= 200_000, 5000, 30));
                } finally {
                    for (const emitter of [layout, global.display, theme])
                        emitter.disconnectObject(owner);
                }
            }
        }
    });
    await step('widgetSdk', async () => {
        const {widgetSdk} = await import(`file://${ext.path}/tools/probe/widgetSdk.js`);
        await widgetSdk(ext, check, {out, poll, paintFrame});
    });
    await step('overviewStateRace', () => overviewStateRace(ext, check));
    await step('drawerDuringOverview', () => drawerDuringOverview(ext, check));
    await step('perfRound6Small', () => perfRound6Small(ext, check));
    await step('perfRound7Small', () => perfRound7Small(ext, check));
    if (only.includes('desksRev3'))
        await step('desksRev3', () => desksRev3(ext, check));
    if (only.includes('overviewExitShift'))
        await step('overviewExitShift', () => overviewExitShift(ext, check));
    await step('taskbar', () => taskbar(ext, check));
    await step('taskbarDragStill', () => taskbarDrag(ext, check, false));
    await step('taskbarDragSlide', () => taskbarDrag(ext, check, true));
    await step('taskbarPressSquish', () => taskbarPressSquish(ext, check));
    await step('taskbarEdgeTargets', () => taskbarEdgeTargets(ext, check));
    await withTaskbarProbeScale(['taskbarRowWalks'], () => step('taskbarRowWalks', checkTaskbarRowWalks));
    await withTaskbarProbeScale(['taskbar-swipe', 'taskbarPosition', 'taskbarAlignment'], async () => {
        await step('taskbar-swipe', () => taskbarSwipe(ext, check));
        await step('taskbarPosition', checkedTaskbarStep('taskbarPosition', (e, c) => taskbarPosition(e, c)));
        await step('taskbarAlignment', checkedTaskbarStep('taskbarAlignment', (e, c) => taskbarAlignment(e, c)));
    });
    await withTaskbarProbeScale(['taskbarMinimizeFlush'], async () => {
        await step('taskbarMinimizeFlush', checkedTaskbarStep('taskbarMinimizeFlush', async (extension, verify) => {
            const {taskbarMinimizeFlushProbe} = await import(`file://${ext.path}/tools/probe/taskbarMinimizeFlush.js`);
            await taskbarMinimizeFlushProbe(extension, verify, {featureReady, taskbarInputReady, paintFrame, poll,
                motionPreferenceSettled, shellLogOffset, shellErrorsMatching, allocatedBounds, spawnTaskbarWindow});
        }));
    });
    await withTaskbarProbeScale(['magicLamp'], async () => {
        await step('magicLamp', checkedTaskbarStep('magicLamp', async (extension, verify) => {
            const {magicLampProbe} = await import(`file://${ext.path}/tools/probe/magicLamp.js`);
            await magicLampProbe(extension, verify, {featureReady, taskbarInputReady, paintFrame, poll,
                motionPreferenceSettled, shellLogOffset, shellErrorsMatching, spawnTaskbarWindow,
                outDir: out});
        }));
    });
    await step('windowCorners', async () => {
        const {windowCornersProbe} = await import(`file://${ext.path}/tools/probe/windowCorners.js`);
        // As windowCornersLook below: run alone, no earlier step has applied PROBE_SCALE.
        const restoreScale = Number(GLib.getenv('PROBE_SCALE') || 1) !== 1 ? await probeScale(check) : null;
        try {
            await windowCornersProbe(ext, check, {featureReady, paintFrame, poll, wait, log});
        } finally {
            await restoreScale?.();
        }
    });
    await step('windowCornersLook', async () => {
        const {windowCornersLookProbe} = await import(`file://${ext.path}/tools/probe/windowCornersLook.js`);
        // Apply PROBE_SCALE here: run alone, no earlier step has, and the Shell stays at 1 ("mixed scales" [1,1]).
        const restoreScale = Number(GLib.getenv('PROBE_SCALE') || 1) !== 1 ? await probeScale(check) : null;
        try {
            await windowCornersLookProbe(ext, check, {featureReady, paintFrame, poll, wait, log,
                shellLogOffset, shellErrorsSince, motionPreferenceSettled,
                pointer: globalThis._probePointer, keyboard: bouncerKeyboardDevice()});
        } finally {
            await restoreScale?.();
        }
    });
    await step('previewCorners', async () => {
        const {previewCornersProbe} = await import(`file://${ext.path}/tools/probe/previewCorners.js`);
        const restoreScale = Number(GLib.getenv('PROBE_SCALE') || 1) !== 1 ? await probeScale(check) : null;
        try {
            await previewCornersProbe(ext, check, {featureReady, paintFrame, poll, wait, shellLogOffset, shellErrorsSince});
        } finally {
            await restoreScale?.();
        }
    });
    await step('pictureInPicture', async () => {
        const {pictureInPictureProbe} = await import(`file://${ext.path}/tools/probe/pictureInPicture.js`);
        const restoreScale = Number(GLib.getenv('PROBE_SCALE') || 1) !== 1 ? await probeScale(check) : null;
        try {
            await pictureInPictureProbe(ext, check, {featureReady, paintFrame, poll, wait, motionPreferenceSettled,
                shellLogOffset, shellErrorsSince});
        } finally {
            await restoreScale?.();
        }
    });
    await step('screenSaver', async () => {
        const {screenSaverProbe} = await import(`file://${ext.path}/tools/probe/screenSaver.js`);
        const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
        const restoreScale = requested !== 1 ? await probeScale(check, requested, false, 1) : null;
        try {
            await screenSaverProbe(ext, check, {featureReady, paintFrame, poll, wait, probeScale, motionPreferenceSettled, spec121Events,
                pointer: globalThis._probePointer, keyboard: bouncerKeyboardDevice()});
        } finally {
            await restoreScale?.();
        }
    });
    await step('taskbarDots', () => taskbarDots(ext, check));
    await withTaskbarProbeScale(['taskbarAttention'], () =>
        step('taskbarAttention', checkedTaskbarStep('taskbarAttention', taskbarAttention)));
    await step('taskbarShortcutNumbers', () => taskbarShortcutNumbers(ext, check));
    await withTaskbarProbeScale(['launchFeedback'], () => step('launchFeedback', checkLaunchFeedback));
    await withTaskbarProbeScale(['launchCard'], () => step('launchCard', checkLaunchCard));
    await withTaskbarProbeScale(['launchUnpinned'], () => step('launchUnpinned', checkLaunchUnpinned));
    await withTaskbarProbeScale(['restoreTiming'], () => step('restoreTiming', checkRestoreTiming));
    await step('taskbarIconMotion', async () => {
        const {taskbarIconMotionProbe} = await import(`file://${ext.path}/tools/probe/taskbarIconMotion.js`);
        await taskbarIconMotionProbe(ext, check, {featureReady, taskbarInputReady, paintFrame,
            poll, probeScale, motionPreferenceSettled, shellLogOffset, shellErrorsSince});
    });
    await step('compactMode', async () => {
        const {compactModeProbe} = await import(`file://${ext.path}/tools/probe/compactMode.js`);
        await compactModeProbe(ext, check, {featureReady, taskbarInputReady, paintFrame, poll, probeScale,
            shellLogOffset, shellErrorsSince, allocatedBounds, shot, spawnTaskbarWindow, motionPreferenceSettled,
            shots: mode === 'shots'});
    });
    // Apply and settle the lane's scale before the warning window: after a step that restored scale 1, the
    // switch relayouts desktop labels (ClutterText resource scale) and would count against the desk pill.
    await withTaskbarProbeScale(['taskbarDeskPill'], async () => {
        await step('taskbarDeskPill', checkedTaskbarStep('taskbarDeskPill', async (extension, verify) => {
            const {taskbarDeskPillProbe} = await import(`file://${ext.path}/tools/probe/taskbarDeskPill.js`);
            await taskbarDeskPillProbe(extension, verify, {featureReady, taskbarInputReady, paintFrame, poll, wait,
                probeScale, motionPreferenceSettled, shellLogOffset, shellErrorsMatching, allocatedBounds, shot, pixelAt,
                checkDeskSheetSpacing, tapKey: tapBouncerKey, disableFeatures, bouncerKeyboardDevice, shots: mode === 'shots'});
        }));
    });
    if (only.includes('pixelShift'))
        await step('pixelShift', () => pixelShift(ext, check));
    await step('phoneLink', () => phoneLink(ext, check));
    await step('phoneClickOff', () => phoneClickOff(ext, check));
    await step('windowPress', () => windowPress(ext, check));
    await step('phoneSilent', () => phoneSilent(ext, check));
    await step('phoneClipboard', () => phoneClipboard(ext, check));
    await step('phoneCopiedMessage', () => phoneCopiedMessage(ext, check));
    await step('phone-notif-section', () => phoneNotifSection(ext, check));
    await step('quickSwitch', () => quickSwitch(ext, check));
    await step('drawerDictionary', () => drawerDictionary(ext, check));
    await step('drawerWindows', () => drawerWindows(ext, check));
    await step('drawerSearchReuse', () => drawerSearchReuse(ext, check, {featureReady, poll, spawnTaskbarWindow, withoutFeature}));
    await step('appDrawer', () => appDrawer(ext, check));
    await step('drawerMemory', () => drawerMemory(ext, check));
    await step('styleWarmup', () => styleWarmup(ext, check));
    await step('drawerSortByName', () => drawerSortByName(ext, check));
    await step('drawerRecentRow', () => drawerRecentRow(ext, check));
    await step('drawerDeskSwitch', () => drawerDeskSwitch(ext, check));
    await step('drawerBlocksAppGrid', () => drawerBlocksAppGrid(ext, check));
    await step('stockAppGrid', () => stockAppGrid(ext, check));
    await step('drawerAlwaysOn', () => drawerAlwaysOn(ext, check));
    await step('drawerDragReorder', () => drawerDragReorder(ext, check));
    await step('drawerFolder', () => drawerFolder(ext, check));
    await step('iconHoverGrow', () => iconHoverGrow(ext, check));
    await step('drawerWheelScroll', () => drawerWheelScroll(ext, check));
    await step('drawerFilletsUndimmed', () => drawerFilletsUndimmed(ext, check));
    await step('themedIcons', () => themedIcons(ext, check));
    await step('iconShapes', () => iconShapes(ext, check));
    await step('drawerOpenTrace', () => drawerOpenTrace(ext, check));
    await step('settingsDrawer', () => settingsDrawer(ext, check));
    await step('settingsAppHandoff', () => settingsAppHandoff(ext, check));
    await step('settingsIconTint', () => settingsIconTint(ext, check));
    await step('windowTiling', () => windowTiling(ext, check));
    await step('windowTilingKeyboard', () => windowTilingKeyboard(ext, check));
    await step('splitDivider', () => splitDivider(ext, check));
    await step('window-menu', () => windowMenu(ext, check));
    await step('desks', () => desks(ext, check));
    await step('desksDrag', () => desksDrag(ext, check));
    await step('desksWindowDrag', () => desksWindowDrag(ext, check));
    await step('desksPreviewHover', () => desksPreviewHover(ext, check));
    await step('overviewSnap', () => overviewSnap(ext, check));
    await step('overviewSnapSlow', () => overviewSnapSlow(ext, check));
    if (only.includes('quarterWorkArea'))
        await step('quarterWorkArea', () => quarterWorkArea(ext, check));
    await step('snapAssist', () => snapAssist(ext, check));
    await step('snapLanding', () => snapLanding(ext, check));
    await step('desksNewDeskPill', () => desksNewDeskPill(ext, check));
    await step('desksCardScale', () => desksCardScale(ext, check));
    await step('desksPreviewFade', () => desksPreviewFade(ext, check));
    if (mode === 'shots')
        await step('desksLeftWall', () => desksLeftWall(ext, check));
    if (mode !== 'shots')
        await step('deskAi', () => deskAi(ext, check));
    await step('desk-switcher', () => deskSwitcher(ext, check));
    await step('deskLabel', () => deskLabel(ext, check));
    await step('deskSwipeFollow', () => deskSwipeFollow(ext, check));
    await step('deskSwitchFinish', () => deskSwitchFinish(ext, check));
    await step('firstDeskCount', () => firstDeskCount(ext, check));
    if (mode !== 'shots')
        await step('appThemingReach', () => appThemingReach(ext, check));
    await step('cursorShake', () => cursorShake(ext, check));
    await step('cursorMatch', async () => {
        const {cursorMatchProbe} = await import(`file://${ext.path}/tools/probe/cursorMatch.js`);
        await cursorMatchProbe(ext, check, {log, paintFrame, poll, probeScale, wait, outDir: out});
    });
    await step('magicPointerActivation', () => magicPointerActivation(ext, check));
    await step('magicPointerSelection', () => magicPointerSelection(ext, check));
    await step('magicPointerEnergy', () => magicPointerEnergy(ext, check));
    if (mode !== 'shots')
        await step('magicPointerVision', () => magicPointerVision(ext, check));
    await step('magicPointerSetupFlow', () => magicPointerSetupFlow(ext, check));
    if (mode === 'shots') {
        await step('setupShots', () => setupShots(ext, check));
        await step('shots', () => shots(qs, find, check));
        await step('osds', () => osds(ext));
        await step('media', () => media(ext, check));
        log('DONE');
        return;
    }
    await step('magicPointerAssistants', () => magicPointerAssistants(ext, check));
    await step('glintLocal', () => glintLocal(ext, check));
    qs.open();
    await wait(500);
    await checkSoftShadow('qs', qs.box, check);
    const bounds = actor => {
        const [x, y] = actor.get_transformed_position();
        const [width, height] = actor.get_transformed_size();
        return {x, y, width, right: x + width, bottom: y + height};
    };
    check('spec01: panel-width', Math.abs(bounds(qs._boxPointer.bin).width - 376) <= 2);
    const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
    const actors = walk(qs._grid);
    const screenshot = actors.find(a => a.has_style_class_name?.('andromeda-qs-screenshot'));
    check('spec01: screenshot-tile', !!screenshot);
    const apps = find(qs._grid, 'ActiveAppsToggle');
    if (apps && screenshot) {
        const editor = ext.stateObj._features.get('quick-settings')._edit;
        const entry = editor._layout.order.find(e => e.id === 'background-apps');
        const stock = find(qs._grid, 'BackgroundAppsToggle');
        const rows = stock._appsSection._getMenuItems();
        const subtitle = rows.length === 0 ? 'None' : rows.length === 1
            ? rows[0].app?.get_name() || rows[0].title || '1 app' : `${rows.length} apps`;
        check('spec01: active-apps-action-tile', apps.title === 'Active apps' &&
            apps.iconName === 'view-app-grid-symbolic' && !apps.checked && !apps.toggleMode);
        check('spec01: active-apps-one-source', !stock.visible &&
            [...editor._records.values()].filter(r => r.id === 'background-apps').length === 1);
        check('spec01: apps-span', qs._grid.layout_manager.get_child_meta(qs._grid, apps).columnSpan ===
            (entry?.size === 'small' ? 1 : 2));
        check('spec01: active-apps-subtitle', apps.subtitle === subtitle &&
            apps.accessible_name === `Active apps, ${subtitle}` && apps.opacity === (rows.length ? 255 : 153));
        const chevron = walk(apps).find(a => a.has_style_class_name?.('andromeda-qs-apps-chevron'));
        const badge = walk(apps).find(a => a.has_style_class_name?.('andromeda-qs-apps-badge'));
        // A short run can get here before the first dynamic colors are on.
        await poll(() => entry?.size === 'small' || apps._icon.get_theme_node().get_background_color().alpha > 0);
        const iconBackground = apps._icon.get_theme_node().get_background_color();
        check('spec01: active-apps-circle-and-badge', !chevron &&
            (entry?.size === 'small' ? iconBackground.alpha === 0 : iconBackground.alpha > 0) &&
            badge.visible === (entry?.size === 'small' && rows.length > 0) && badge.text === `${rows.length}`,
            {chevron: !!chevron, size: entry?.size, icon: iconBackground.to_string(), badge: [badge.visible, badge.text], rows: rows.length,
                classes: [apps.style_class, apps._icon.style_class, Main.uiGroup.style_class]});
        const page = ext.stateObj._features.get('quick-settings')._details._pages.get(stock);
        check('spec01: active-apps-empty-page', page.appsEmpty.visible === (rows.length === 0) &&
            page.appsEmpty.text === 'No apps are running in the background');
        if (!editor.customized) {
            const order = editor._layout.order.map(e => e.id);
            check('spec01: active-apps-before-quick-note', order.indexOf('background-apps') === order.indexOf('quick-note') - 1);
        }

        const settings = ext.stateObj.getSettings();
        const savedTiles = settings.get_string('qs-tiles');
        const known = [...editor._layout.known, 'background-apps'];
        const order = [{id: 'screenshot', size: 'small'}];
        // Shell's background-app monitor may clear the section mid-step: track only live fakes.
        const fakeApps = new Set();
        const isSmall = tile => tile.has_style_class_name('andromeda-qs-small');
        try {
            settings.set_string('qs-tiles', JSON.stringify({order, known}));
            const referenceReady = await poll(() => screenshot.mapped && isSmall(screenshot));
            await paintFrame();
            // Capture the reference before a bad Active apps allocation could inflate its row.
            const referenceHeight = screenshot.allocation.get_height();
            order.push({id: 'background-apps', size: 'small'});
            settings.set_string('qs-tiles', JSON.stringify({order, known}));
            for (let i = 0; i < 4; i++) {
                const fake = new PopupMenu.PopupMenuItem(`Probe background app ${i + 1}`, {reactive: false});
                fakeApps.add(fake);
                fake.connect('destroy', () => fakeApps.delete(fake));
                stock._appsSection.addMenuItem(fake);
            }
            await poll(() => apps.mapped && isSmall(apps) && badge.mapped);
            await paintFrame();
            const height = apps.allocation.get_height();
            const screenshotHeight = screenshot.allocation.get_height();
            const tileBox = allocatedBounds(apps);
            const iconBox = allocatedBounds(apps._icon);
            const badgeBox = allocatedBounds(badge);
            const centerDelta = {x: iconBox.x + iconBox.width / 2 - (tileBox.x + tileBox.width / 2),
                y: iconBox.y + iconBox.height / 2 - (tileBox.y + tileBox.height / 2)};
            const count = stock._appsSection._getMenuItems().length;
            check('spec01: small-active-apps-with-running-apps', qs.isOpen && apps.mapped && screenshot.mapped &&
                isSmall(apps) && isSmall(screenshot) && referenceReady && referenceHeight > 0 &&
                Math.abs(height - referenceHeight) <= 1 &&
                Math.abs(height - screenshotHeight) <= 1 && iconBox.width > 0 && iconBox.height > 0 &&
                Math.abs(centerDelta.x) <= 1 && Math.abs(centerDelta.y) <= 1 &&
                badge.mapped && count >= 4 && badge.text === `${count}`,
            {open: qs.isOpen, mapped: apps.mapped, small: isSmall(apps), height, referenceReady, referenceHeight, screenshotHeight,
                screenshotMapped: screenshot.mapped, screenshotSmall: isSmall(screenshot),
                tileBox, iconBox, centerDelta, badgeMapped: badge.mapped, text: badge.text, count}, true);
            const corner = apps.get_text_direction() === Clutter.TextDirection.RTL ? iconBox.x : iconBox.right;
            check('spec01: small-active-apps-badge-overlaps-icon', badgeBox.x < corner && badgeBox.right > corner &&
                badgeBox.y < iconBox.y && badgeBox.bottom > iconBox.y &&
                badgeBox.x >= tileBox.x && badgeBox.right <= tileBox.right &&
                badgeBox.y >= tileBox.y && badgeBox.bottom <= tileBox.bottom, {iconBox, badgeBox, tileBox});
        } finally {
            for (const fake of [...fakeApps])
                fake.destroy();
            settings.set_string('qs-tiles', savedTiles);
            await wait(250);
        }
    }
    const power = actors.find(a => a.has_style_class_name?.('andromeda-qs-power'));
    check('spec01: power-button', !!power);
    const powerMenuItems = ext.stateObj._features.get('quick-settings')._powerMenu._getMenuItems();
    power.emit('clicked', 1);
    await wait(300);
    await checkSoftShadow('power-menu', ext.stateObj._features.get('quick-settings')._powerMenu.box, check, 40);
    power.emit('clicked', 1);
    await wait(100);
    check('spec01: power-items', powerMenuItems.filter(i => !i.label.text.startsWith('Update and')).map(i => i.label.text).join(',') ===
        'Lock,Sleep,Sign out,Restart,Power off');
    check('spec01: power-off-last', powerMenuItems.at(-1)._icon.icon_name === 'system-shutdown-symbolic');
    const lockdown = new Gio.Settings({schema_id: 'org.gnome.desktop.lockdown'});
    const signOut = powerMenuItems.find(i => i.label.text === 'Sign out');
    check('spec01: power-sign-out', signOut.visible === !lockdown.get_boolean('disable-log-out'));
    const battery = actors.find(a => a.has_style_class_name?.('andromeda-qs-battery'));
    check('spec01: battery-button', !!battery);
    const tune = actors.find(a => a instanceof St.Button && a.accessible_name === 'Audio' &&
        a.has_style_class_name('chromeos-qs-slider-side'));
    check('spec01: tune-button', !!tune);
    // A headless session may have no UPower battery. Exercise the same layout
    // with its replacement button visible, then restore the bound stock state.
    const batteryVisible = battery.visible;
    try {
        battery.show();
        await wait(100);
        // 01 Edit tiles: the edit button sits just before Settings; the first item meets the grid's start.
        const items = ext.stateObj._features.get('quick-settings')._toolbar?.get_children().filter(a => a.visible) ?? [];
        const edit = items.find(a => a.accessible_name === 'Edit tiles');
        check('spec01: toolbar-left', !!items[0] && Math.abs(bounds(items[0]).x - bounds(qs._grid).x) <= 2);
        check('spec01: edit-before-settings', !!edit && items[items.indexOf(edit) + 1]?.accessible_name === 'Settings');
        check('spec01: toolbar-right', Math.abs(bounds(power).right - bounds(qs._grid).right) <= 2);
    } finally {
        battery.visible = batteryVisible;
    }
    await wait(100);
    power.emit('clicked', 1);
    // The menu reveals with motion: read it once its bounds stop changing.
    let powerMenu = null, lastBounds = null;
    await poll(() => {
        powerMenu = walk(Main.uiGroup).find(a => a.has_style_class_name?.('andromeda-qs-power-menu'));
        const now = powerMenu?.visible && powerMenu.opacity === 255 ? JSON.stringify(bounds(powerMenu)) : null;
        const settled = !!now && now === lastBounds;
        lastBounds = now;
        return settled;
    }, 2000, 50);
    check('spec01: power-open', !!powerMenu?.visible);
    const powerBounds = {menu: powerMenu && bounds(powerMenu), button: bounds(power)};
    check('spec01: power-menu-right', !!powerMenu &&
        Math.abs(powerBounds.menu.right - powerBounds.button.right) <= 2, powerBounds);
    check('spec01: power-menu-gap', !!powerMenu &&
        Math.abs(powerBounds.menu.y - powerBounds.button.bottom - 4) <= 2, powerBounds);
    power.emit('clicked', 1);
    check('spec01: power-closed', !powerMenu || await poll(() => !powerMenu.visible, 2000, 50));
    qs.close();
    await wait(300);
    const actions = SystemActions.getDefault();
    const savedPower = new Map(['_canHavePowerOff', '_powerOffNeedsAuth',
        '_canHaveReboot', '_rebootNeedsAuth'].map(key => [key, actions[key]]));
    const lockPowerLogStart = shellLogOffset();
    Main.sessionMode.pushMode('unlock-dialog');
    try {
        await wait(300);
        check('spec01: locked-battery-disabled', !battery.reactive && !battery.can_focus &&
            battery.child.opacity === 97);
        check('spec01: locked-tune-disabled', !tune.visible && !tune.reactive && !tune.can_focus && tune.child.opacity === 255,
            {visible: tune.visible, reactive: tune.reactive, focusable: tune.can_focus, childOpacity: tune.child.opacity});
        check('spec01: locked-sign-out', signOut.visible === !lockdown.get_boolean('disable-log-out'));
        // GNOME's unseen-notifications dot beside the clock takes no room while locked.
        const dateDot = Main.panel.statusArea.dateMenu._indicator;
        const dotWasVisible = dateDot.visible;
        dateDot.visible = true;
        await wait(100);
        check('lock: date dot hidden', dateDot.get_parent() && dateDot.get_preferred_width(-1)[1] === 0 &&
            dateDot.get_preferred_height(-1)[1] === 0);
        dateDot.visible = dotWasVisible;
        check('spec01: locked-end-session-style',
            Main.endSessionDialog.dialogLayout._dialog.has_style_class_name('andromeda-end-session'));
        qs.open({animate: false});
        // Only fake capability replies; never activate any end-session action.
        actions._canHavePowerOff = true;
        actions._powerOffNeedsAuth = true;
        actions._canHaveReboot = true;
        actions._rebootNeedsAuth = true;
        actions._updatePowerOff();
        actions._updateReboot();
        const powerOff = powerMenuItems.find(i => i.label.text === 'Power off');
        const restart = powerMenuItems.find(i => i.label.text === 'Restart');
        check('spec01: locked-power-auth-hidden', !powerOff.visible && !restart.visible);
        actions._powerOffNeedsAuth = false;
        actions._rebootNeedsAuth = false;
        actions._updatePowerOff();
        actions._updateReboot();
        check('spec01: locked-power-visible', powerOff.visible && restart.visible);
        const shown = powerMenuItems.filter(i => i.visible);
        check('spec01: locked-power-ends', shown[0].has_style_class_name('andromeda-qs-power-first') &&
            shown.at(-1).has_style_class_name('andromeda-qs-power-last'));
        power.emit('clicked', 1);
        check('spec01: locked-power-open',
            ext.stateObj._features.get('quick-settings')._powerMenu.isOpen);
    } finally {
        qs.close({animate: false});
        for (const [key, value] of savedPower)
            actions[key] = value;
        actions._updatePowerOff();
        actions._updateReboot();
        Main.sessionMode.popMode('unlock-dialog');
        await featureReady(ext);
    }
    await wait(300);
    check('spec01: lock and power menu teardown has no Atk/GObject CRITICAL',
        a11yCriticalsSince(lockPowerLogStart).length === 0, a11yCriticalsSince(lockPowerLogStart));
    check('spec01: unlocked-battery-enabled', battery.reactive && battery.can_focus && battery.child.opacity === 255);
    check('spec01: unlocked-tune-enabled', tune.visible && tune.reactive && tune.can_focus && tune.child.opacity === 255,
        {visible: tune.visible, reactive: tune.reactive, focusable: tune.can_focus, childOpacity: tune.child.opacity});
    // Add and open on the same stack: no styling idle has run yet.
    qs.open({animate: false});
    await wait(300);
    const details = ext.stateObj._features.get('quick-settings')._details;
    const box = new St.BoxLayout();
    box.connect('destroy', () => box.destroy_all_children());
    for (let i = 0; i < 3; i++)
        box.add_child(new St.Widget());
    Main.uiGroup.add_child(box);
    details._styleTree(box, null);
    await wait(300);
    const groupRows = details._groupRows;
    const grouped = [];
    try {
        details._groupRows = parent => {
            grouped.push(parent);
            groupRows.call(details, parent);
        };
        box.destroy();
        await wait(300);
    } finally {
        details._groupRows = groupRows;
    }
    check('qs-details: no deferred work on a destroyed container', !grouped.includes(box));
    await step('fading', async () => {
        const fake = new QuickMenuToggle({title: 'Probe timer', iconName: 'alarm-symbolic'});
        const entry = new PopupMenu.PopupMenuItem('Ten minutes');
        entry.setOrnament(PopupMenu.Ornament.CHECK);
        fake.menu.addMenuItem(entry);
        fake.menu.addMenuItem(new PopupMenu.PopupMenuItem('Twenty minutes'));
        fake.menu.addSettingsAction('Timer settings', 'org.gnome.Settings.desktop');
        fake.connect('clicked', () => fake.menu.open());
        const originalOpen = fake.menu.open;
        const originalClose = fake.menu.close;
        qs.addItem(fake);
        const thirdPartyLogStart = shellLogOffset();
        try {
            check('third-party: synchronous-hooks',
                fake.menu.open !== originalOpen && fake.menu.close !== originalClose);
            const constraints = fake.menu.actor.get_constraints().map(c => [c, c.enabled]);
            const placeholder = qs._grid.layout_manager._overlay;
            const placeholderConstraints = placeholder.get_constraints().map(c => [c, c.enabled]);
            const overlayConstraints = qs._overlay.get_constraints().map(c => [c, c.enabled]);
            const matchesConstraints = (actor, saved) => {
                const attached = actor.get_constraints();
                return attached.length === saved.length &&
                    saved.every(([c, enabled]) => attached.includes(c) && c.enabled === enabled);
            };
            const pendingBind = () => !!(details._placeholderPaintId || details._placeholderBindId);
            const layoutRestored = () => !details._layoutState?.overlayHeightConstraint && !pendingBind() &&
                matchesConstraints(placeholder, placeholderConstraints) && matchesConstraints(qs._overlay, overlayConstraints);
            const gridHeight = qs._grid.get_preferred_height(qs._grid.width)[1];
            const gridReactive = qs._grid.reactive;
            const restored = label => {
                check(label, qs._grid.opacity === 255 && qs._grid.reactive === gridReactive &&
                    !details._active && !details._collapsed &&
                    Math.abs(qs._grid.height - gridHeight) <= 2 &&
                    matchesConstraints(fake.menu.actor, constraints) && layoutRestored());
            };
            const naturalLayout = async (label, page) => {
                // The placeholder reattaches before redraw after the transition's final layout has painted.
                const settled = await poll(() => !details._transitionTimelines.some(t => t.is_playing()) &&
                    !pendingBind(), 2000, 20);
                const natural = actor => !actor.min_height_set && !actor.natural_height_set;
                const passed = settled && natural(page.menu.actor) && natural(qs._grid) &&
                    !page.menu.actor.has_clip && !qs._grid.has_clip && !qs._overlay.has_clip &&
                    details._layoutState?.placeholderBound === true && layoutRestored();
                check(label, passed, passed ? '' : {menuNatural: natural(page.menu.actor), gridNatural: natural(qs._grid),
                    clips: [page.menu.actor.has_clip, qs._grid.has_clip, qs._overlay.has_clip],
                    overlayHeightConstraint: !!details._layoutState?.overlayHeightConstraint,
                    overlayRestored: matchesConstraints(qs._overlay, overlayConstraints),
                    placeholderBound: details._layoutState?.placeholderBound,
                    placeholderRestored: matchesConstraints(placeholder, placeholderConstraints),
                    playing: details._transitionTimelines.filter(t => t.is_playing()).length, pendingBind: pendingBind()});
            };
            const fading = async label => {
                for (let i = 0; i < 25; i++) {
                    await wait(motionTime(20));
                    if (fake.menu.box.opacity > 0 && fake.menu.box.opacity < 255) {
                        check(label, details._transitionTimelines.some(t => t.is_playing()) &&
                            qs._grid.opacity > 0 && qs._grid.opacity < 255 &&
                            !details._collapsed);
                        return;
                    }
                }
                check(label, false);
            };
            fake.emit('clicked', 1);
            check('third-party: first-frame', fake.menu.box.opacity === 0 &&
                fake.menu.actor.y === 0 && constraints.every(([c]) => !c.enabled));
            await fading('third-party: tile-transition');
            await wait(700);
            const page = details._pages.get(fake);
            await naturalLayout('third-party: open-natural-layout', page);
            const header = fake.menu.box.get_first_child();
            check('third-party: generic-layout', page.gear.reactive &&
                fake.menu.box.has_style_class_name('chromeos-details-generic') &&
                entry.has_style_class_name('chromeos-details-entry') &&
                entry.has_style_class_name('chromeos-details-connected') &&
                bounds(entry).y - bounds(header).bottom >= 15 &&
                Math.abs(bounds(fake.menu.actor).y - bounds(qs._grid).y) <= 2);
            fake.menu.close();
            await wait(800);
            restored('third-party: tile-close-restores');
            fake.menu.open();
            await fading('third-party: direct-open-transition');
            await wait(700);
            fake.menu.close();
            await wait(800);
            restored('third-party: direct-close-restores');
            fake.menu.open();
            await fading('third-party: interrupted-transition');
            const opacity = fake.menu.box.opacity;
            fake.menu.close();
            check('third-party: reverse-keeps-opacity', fake.menu.box.opacity === opacity);
            await wait(800);
            restored('third-party: interrupted-close-restores');
            fake.menu.open();
            await fading('third-party: reopen-transition');
            fake.menu.close();
            await wait(80);
            const reversing = fake.menu.box.opacity;
            const closing = details._pages.get(fake)?.closing;
            fake.menu.open();
            check('third-party: reopen-keeps-opacity', fake.menu.box.opacity === reversing,
                {reversing, reopened: fake.menu.box.opacity, closing, revealing: details._isRevealing()});
            await wait(800);
            await naturalLayout('third-party: reversed-open-natural-layout', page);
            fake.menu.close();
            await wait(800);
            restored('third-party: reopen-close-restores');
            fake.menu.open();
            await wait(80);
            qs.close({animate: false});
            await wait(300);
            restored('third-party: panel-close-restores');
            // Releasing the page layout rebinds the grid placeholder to the overlay a frame later.
            check('third-party: no stage-view allocation warnings',
                stageViewWarningsSince(thirdPartyLogStart).length === 0, stageViewWarningsSince(thirdPartyLogStart));
        } finally {
            fake.destroy();
            qs.close({animate: false});
            await wait(100);
        }
    });
    const closeDetailsItem = ['PowerProfilesToggle', 'NMWirelessToggle']
        .map(type => find(qs._grid, type))
        .find(item => item instanceof QuickMenuToggle && item.visible && !item.menu.isEmpty());
    if (closeDetailsItem) {
        for (const [label, close] of [
            ['qs: closing with details open has no stage-view warnings', () => {
                closeDetailsItem.menu.close();
                qs.close();
            }],
            ['qs: closing panel alone with details open has no stage-view warnings', () => qs.close()],
            ['qs: top-bar close with details open has no stage-view warnings', () => Main.panel.toggleQuickSettings()],
        ]) {
            qs.open();
            await poll(() => qs.isOpen && qs.actor.mapped && !details._isRevealing(), 2000);
            closeDetailsItem.menu.open();
            check(`${label}: details open`, await poll(() =>
                qs.isOpen && closeDetailsItem.menu.isOpen && details._collapsed && !details.transitioning, 2000));
            const offset = shellLogOffset();
            close();
            // The spec 70 layout fix (4d65e301) restores the grid from an
            // idle after the popup unmaps. Let the real teardown settle.
            const state = () => ({panelOpen: qs.isOpen, mapped: qs.actor.mapped,
                pageOpen: closeDetailsItem.menu.isOpen, active: !!details._active,
                collapsed: !!details._collapsed, heightSet: qs._grid.natural_height_set});
            const restored = await poll(() => Object.values(state()).every(value => !value), 2000);
            const warnings = stageViewWarningsSince(offset);
            check(label, warnings.length === 0, warnings);
            check(`${label}: layout restored`, restored, state());
        }
    } else {
        check('qs: closing with details open has a visible menu toggle', false);
    }
    qs.close({animate: false});
    await wait(100);
    if (closeDetailsItem) {
        qs.open();
        await wait(120);
        if (!details._isRevealing())
            log('qs: opening details mid-reveal: reveal already settled');
        const offset = shellLogOffset();
        closeDetailsItem.menu.open();
        await wait(800);
        const warnings = stageViewWarningsSince(offset);
        check('qs: opening details mid-reveal has no stage-view warnings', warnings.length === 0, warnings);
        check('qs: opening details mid-reveal shows the page',
            !details._isRevealing() && details._active === details._pages.get(closeDetailsItem) &&
            details._collapsed && qs._grid.opacity === 0 && !qs._grid.reactive &&
            closeDetailsItem.menu.isOpen && closeDetailsItem.menu.actor.visible && closeDetailsItem.menu.box.visible &&
            closeDetailsItem.menu.box.opacity === 255);
        closeDetailsItem.menu.close();
        await wait(800);
        qs.close({animate: false});
        await wait(100);
    }
    await step('qsDetailsWalk', () => qsDetailsWalk(ext, qs, find, walk, check));
    // A "rebase" (another extension loaded earlier gets disabled) runs Andromeda's
    // disable()/enable() while it stays ACTIVE: nothing the user set may be undone.
    {
        const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
        const layoutBefore = wm.get_string('button-layout');
        ext.stateObj.disable();
        ext.stateObj.enable();
        await featureReady(ext);
        await wait(200);
        check('rebase keeps title bar buttons', wm.get_string('button-layout') === layoutBefore);
    }
    await toggle('date-menu', Main.panel.statusArea.dateMenu.menu);
    await step('calendarResize', () => calendarResize(ext, check));
    // Finish the lifecycle steps before publishing the fake media player.
    if (mode !== 'motion')
        await step('osds', () => osds(ext));
    await step('media', () => media(ext, check));
    check('spec07: subsequent lock steps have no Atk/GObject CRITICAL',
        a11yCriticalsSince(lockPowerLogStart).length === 0, a11yCriticalsSince(lockPowerLogStart));
    const shaderWarnings = shaderCacheWarnings();
    // Cogl warns at a fixed 50 programs. Every Andromeda snippet is a singleton or static, so a full
    // unfiltered run (all features, ~23 min) can legitimately reach it; targeted runs can't.
    if (GLib.getenv('PROBE_STEPS'))
        check('full run: no shader cache warnings since startup', shaderWarnings.length === 0, shaderWarnings);
    else
        log(`full run: shader cache warnings (info, bounded snippet set): ${JSON.stringify(shaderWarnings)}`);
    // Leaves the session locked for the shutdown, so only a targeted run ends this way.
    if (GLib.getenv('PROBE_STEPS'))
        await step('exitLocked', () => exitLocked(ext, check));
    await terminateAfterRun(ext, check);
}

// Containers whose accessible state set is empty log Atk CRITICALs when they lose a child
// or are destroyed with one (AGENTS.md). Name them so a shutdown CRITICAL has an owner.
function statelessContainers(actor = global.stage, path = '', found = []) {
    const here = `${path}/${actor.name || actor.constructor.name}` +
        `${actor.style_class ? `.${actor.style_class.split(' ').join('.')}` : ''}`;
    if (actor.get_n_children() > 0) {
        const set = actor.get_accessible()?.ref_state_set();
        if (set?.is_empty())
            found.push([here, actor]);
    }
    actor.get_children().forEach(child => statelessContainers(child, here, found));
    return found;
}

// Leave the way a real logout does: terminate, so LayoutManager destroys uiGroup after
// Andromeda's shutdown disable, and the home directory outlives the shell's teardown.
async function terminateAfterRun(ext, check) {
    const offset = shellLogOffset();
    const found = statelessContainers(Main.layoutManager.uiGroup);
    const stateless = found.map(([path]) => path);
    if (stateless.length)
        log(`shutdown: stateless containers before UI destruction ${JSON.stringify(stateless)}`);
    // Atk's CRITICAL names no actor: log each candidate's destruction so the CRITICAL that
    // follows it in shell.log has a name.
    for (const [path, actor] of found)
        actor.connect('destroy', () => log(`shutdown: destroying stateless ${path}`));
    Main.panel.connect('destroy', () => {
        check('shutdown: all features stopped before stock panel destroy',
            ext.stateObj._shuttingDown && !ext.stateObj._features);
    });
    global.connect('shutdown', () => {
        checkShutdownApps(check);
        check('shutdown: UI destruction has no Atk/GObject CRITICAL',
            a11yCriticalsSince(offset).length === 0, {criticals: a11yCriticalsSince(offset), stateless});
        log('DONE');
    });
    await finishMutterProfile();
    driver._removeLogHandlers();
    global.context.terminate();
}

export default class Probe extends Extension {
    enable() {
        if (this._enabled)
            return;
        this._enabled = true;
        this._shutdownPanel = Main.panel;
        this._shutdownPanel.connectObject('destroy', panel => {
            this._shutdownPanel = null;
            disconnectStockBluetoothIndicator(panel.statusArea.quickSettings);
        }, this);
        // A headless pointer at the screen edge can open the overview and grab the stage.
        // Both probe launchers use a temporary keyfile.
        if (GLib.getenv('GSETTINGS_BACKEND') === 'keyfile') {
            this._hotCornerSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
            this._savedHotCorners = this._hotCornerSettings.get_user_value('enable-hot-corners');
            this._hotCornerSettings.set_boolean('enable-hot-corners', false);
            // The probe can enable before Andromeda's JS has loaded.
            const schemaDir = Main.extensionManager.lookup('andromeda@kent')?.dir.get_child('schemas');
            if (schemaDir?.get_child('gschemas.compiled').query_exists(null)) {
                const source = Gio.SettingsSchemaSource.new_from_directory(schemaDir.get_path(),
                    Gio.SettingsSchemaSource.get_default(), false);
                const schema = source.lookup('org.gnome.shell.extensions.andromeda', false);
                if (schema?.has_key('hot-corner-top-left')) {
                    this._cornerShortcutSettings = new Gio.Settings({settings_schema: schema});
                    this._savedCornerAction = this._cornerShortcutSettings.get_user_value('hot-corner-top-left');
                    this._cornerShortcutSettings.set_string('hot-corner-top-left', 'none');
                }
            }
        }
        this._proxyCleanup = watchProxyCalls(this);
        // The native warning only says "unnamed [ClutterActor]". Record its live
        // ancestry without get_allocation_box(), which would hide the failure by
        // forcing a relayout. Keep the original warning and runner failure intact.
        // Clutter's actor allocation/stage-view WARNINGs run on the main thread.
        this._allocationLogId = GLib.log_set_handler('Clutter', GLib.LogLevelFlags.LEVEL_WARNING,
            (domain, level, message) => {
                if (message.includes("Can't update stage views"))
                    log(`allocation diagnostic: ${JSON.stringify(unallocatedActorPaths())}`);
                if (message.includes('allocate') || message.includes('allocation'))
                    log(`allocation caller: ${JSON.stringify({fixture: this._fingerprintFixture,
                        stack: new Error().stack})}`);
                GLib.log_default_handler(domain, level, message, null);
            });
        // Atk's CRITICAL names no actor; the JS stack shows which call removed or
        // destroyed the stateless child (empty when it came from C, e.g. a dispose).
        // Actor accessibility/state-set CRITICALs run on the Shell's main thread.
        this._a11yLogId = GLib.log_set_handler('Atk', GLib.LogLevelFlags.LEVEL_CRITICAL,
            (domain, level, message) => {
                log(`a11y diagnostic: ${new Error().stack.split('\n').slice(1, 12).join(' <- ')}`);
                GLib.log_default_handler(domain, level, message, null);
            });
        // St names the widget but not the caller (get_theme_node off stage, etc.).
        // Actor/theme CRITICALs run on the main thread. Icon/texture WARNINGs can
        // come from workers, where entering a JS log handler crashes the Shell.
        this._stLogId = GLib.log_set_handler('St', GLib.LogLevelFlags.LEVEL_CRITICAL,
            (domain, level, message) => {
                log(`St diagnostic: ${JSON.stringify({message, fixture: this._fingerprintFixture, stack: new Error().stack})}`);
                GLib.log_default_handler(domain, level, message, null);
            });
        // Who took a stage-wide grab (Main.pushModal(global.stage) ends here): name it in failures.
        this._stageGrabs = [];
        const probe = this;
        global.stage.grab = function (actor) {
            const grab = Clutter.Stage.prototype.grab.call(this, actor);
            if (actor === global.stage)
                probe._stageGrabs.push(`t=${Math.round((GLib.get_monotonic_time() - probe._startupAt) / 1000)}ms ` +
                    `pointer=${global.get_pointer().slice(0, 2)} ${new Error().stack.split('\n').slice(1, 8).join(' <- ')}`);
            return grab;
        };
        this._waits = new Map();
        setDriver(this);
        // Never launch a second sequence on a session update or manager rebase.
        if (this._started)
            return;
        this._started = true;
        // Even the first extension can miss startup-prepared during async imports.
        // Record from enable(), including frames before Andromeda itself enables.
        this._startupAt = GLib.get_monotonic_time();
        this._startupFrames = [];
        this._startupCoversCreated = 0;
        this._greeterCovers = [];
        this._greeterCoverOwner = {};
        this._greeterCoverActors = new Map();
        this._greeterViolations = [];
        this._greeterFrame = 0;
        if (Main.sessionMode.currentMode === 'gdm') {
            global.stage.connectObject('child-added', (_stage, actor) => this._watchGreeterCover(actor),
                'after-paint', () => this._watchGreeterFrame(), this._greeterCoverOwner);
            global.stage.get_children().forEach(actor => this._watchGreeterCover(actor));
        }
        this._startupWatchedActors = new Set();
        this._startupActorOwner = {};
        const watch = actor => {
            if (this._startupWatchedActors.has(actor))
                return;
            this._startupWatchedActors.add(actor);
            if (actor.name === 'andromeda-wallpaper-cover')
                this._startupCoversCreated++;
            actor.connectObject('child-added', (_parent, child) => watch(child),
                'destroy', () => this._startupWatchedActors.delete(actor), this._startupActorOwner);
            actor.get_children().forEach(watch);
        };
        watch(global.stage);
        this._observedStartup = Main.layoutManager._startingUp;
        this._startupCompletions = 0;
        const appDisplay = Main.overview._overview?.controls?._appDisplay;
        this._startupOverviewHiddenId = null;
        Main.layoutManager.connectObject('startup-complete', () => {
            this._startupCompletions++;
        }, this);
        const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
        global.stage.connectObject('after-paint', () => {
            // Sample once, after the redraw batch has had its first chance to run.
            if (this._startupOverviewHiddenId === null && (!this._observedStartup || this._startupCompletions > 0))
                this._startupOverviewHiddenId = appDisplay?._overviewHiddenId ?? 0;
            const ms = (GLib.get_monotonic_time() - this._startupAt) / 1000;
            const ui = Main.layoutManager.uiGroup;
            this._startupFrames.push({ms,
                enabled: !!Main.extensionManager.lookup('andromeda@kent')?.stateObj?._features,
                startingUp: Main.layoutManager._startingUp, overview: Main.overview.visible,
                scale: [ui.scale_x, ui.scale_y], opacity: ui.opacity,
                covers: walk(global.stage).filter(actor => actor.name === 'andromeda-wallpaper-cover').length});
            if (!Main.layoutManager._startingUp && ms >= 600) {
                global.stage.disconnectObject(this);
                this._stopStartupWatch();
            } else
                global.stage.queue_redraw();
        }, this);
        // Nothing animates at startup any more, so request the first frame ourselves.
        global.stage.queue_redraw();
        if (lateEnable) {
            const enableLate = how => {
                if (this._lateEnableShowingId)
                    Main.overview.disconnect(this._lateEnableShowingId);
                this._lateEnableShowingId = 0;
                log(`probe: late enable from ${how}`);
                this._lateEnableRequested = Main.extensionManager.enableExtension('andromeda@kent');
            };
            // The startup overview can already be showing when the probe itself enables.
            if (Main.layoutManager._startingUp && Main.overview.visibleTarget) {
                enableLate('running startup overview');
            } else {
                this._lateEnableShowingId = Main.overview.connect('showing', () => {
                    if (Main.layoutManager._startingUp)
                        enableLate('startup showing');
                });
            }
        }
        log('probe: starting once');
        if (only.includes('perfRound9'))
            this._perf9Notifications = watchPerf9Notifications();
        run().finally(() => this._perf9Notifications?.stop()).catch(e => {
            this._removeLogHandlers();
            if (!(e instanceof Cancelled))
                log(`ERROR ${e}\n${e.stack}`);
        });
        if (Main.sessionMode.currentMode === 'gdm' && Number(GLib.getenv('PROBE_SCALE') || 1) !== 1) {
            // The manager awaits this enable() before importing Andromeda. Watch
            // its actual first allocation at the requested scale, not just a replay.
            return probeScale((name, passed, detail) => {
                log(`${name}: ${passed ? 'PASS' : 'ERROR'} ${JSON.stringify(detail ?? '')}`);
                if (!passed)
                    throw new Error(name);
            }).then(restore => {
                if (!restore || Math.abs(restore.scale - Number(GLib.getenv('PROBE_SCALE'))) >= 0.01)
                    throw new Error('Requested GDM startup scale is unavailable');
            });
        }
    }

    _stopStartupWatch() {
        for (const actor of this._startupWatchedActors ?? [])
            actor.disconnectObject(this._startupActorOwner);
        this._startupWatchedActors?.clear();
    }

    _watchGreeterCover(actor) {
        if (actor.name !== 'andromeda-greeter-cover' || this._greeterCoverActors.has(actor))
            return;
        const extension = Main.extensionManager.lookup('andromeda@kent')?.stateObj;
        const children = global.stage.get_children();
        const record = {top: global.stage.get_last_child() === actor,
            aboveSystem: children.indexOf(actor) > children.indexOf(Main.layoutManager._systemBackground),
            beforeFeatures: !extension?._loadGeneration || !extension?._loadedFeatureModules?.size,
            image: actor.get_first_child().get_first_child().style.includes('background-image:'),
            destroyed: false, frames: []};
        this._greeterCovers.push(record);
        this._greeterCoverActors.set(actor, record);
        actor.connectObject('destroy', () => {
            record.destroyed = true;
            this._greeterCoverActors.delete(actor);
        }, this._greeterCoverOwner);
    }

    _watchGreeterFrame() {
        const extension = Main.extensionManager.lookup('andromeda@kent')?.stateObj;
        const dialog = Main.screenShield?._dialog;
        const feature = extension?._features?.get('login-screen');
        const login = feature?._dialogs.get(dialog);
        const state = {frame: ++this._greeterFrame,
            ms: Math.round((GLib.get_monotonic_time() - this._startupAt) / 1000),
            phase: this._greeterPhase ?? 'startup', page: login?.page ?? 'stock',
            enabled: !!feature?._enabled, dressed: !!login?._dressed,
            scale: St.ThemeContext.get_for_stage(global.stage).scale_factor};
        for (const [actor, record] of this._greeterCoverActors) {
            const cover = extension?._greeterCover;
            const frame = {frame: state.frame, top: global.stage.get_last_child() === actor,
                opacity: actor.opacity, fading: !!cover?._fading, ready: cover?._dialogReady() ?? false,
                waitDone: !extension?._firstSync || !!cover?._presented,
                runtime: !!extension?._runtimeEnabled, features: !!extension?._loadedFeatureModules?.size};
            record.frames.push(frame);
            if (!frame.top)
                log(`gdm: cover stacking violation: ERROR ${JSON.stringify({...state, ...frame})}`);
        }
        const grid = login?._grid;
        const report = details => {
            const failure = {...state, ...details};
            this._greeterViolations.push(failure);
            log(`gdm: avatar frame violation: ERROR ${JSON.stringify(failure)}`);
        };
        if (grid?.mapped && grid.get_paint_opacity() > 0) {
            const [x, y] = grid.get_transformed_position();
            const [left, , width] = greeterRect(login._gridViewport);
            for (const item of grid.get_children().filter(actor => actor.mapped && actor.get_paint_opacity() > 0)) {
                const slot = login._gridSlots?.get(item);
                const actual = greeterRect(item);
                if (!slot && (actual[0] >= left + width || actual[0] + actual[2] <= left))
                    continue; // A resize can clip an outgoing item before the page sync hides it.
                const expected = slot ? [x + slot.x, y + slot.y, slot.width, slot.height] : null;
                if (!item.has_allocation() || !expected || !greeterNear(actual, expected)) {
                    report({item: item.user.get_user_name(), actual, expected});
                    continue;
                }
                for (const part of [item._userWidget._avatar, item._userWidget._label]) {
                    if (!part.mapped || !part.get_paint_opacity())
                        continue;
                    const [px, py, width, height] = greeterRect(part);
                    const [sx, sy, sw, sh] = expected;
                    if (px < sx - 1 || py < sy - 1 || px + width > sx + sw + 1 || py + height > sy + sh + 1)
                        report({item: item.user.get_user_name(), part: [px, py, width, height], expected});
                }
            }
        }
        const {clone, from, to} = login?._userTransition ?? {};
        if (clone?.mapped && clone.has_allocation()) {
            const [x, y] = dialog.get_transformed_position();
            const rect = greeterRect(clone);
            const actual = [rect[0] - x, rect[1] - y, rect[2], rect[3]];
            const start = [from.x, from.y, from.width, from.height];
            const end = [to.x, to.y, to.width, to.height];
            const delta = end.map((value, i) => value - start[i]);
            const longest = delta.findIndex(value => Math.abs(value) === Math.max(...delta.map(Math.abs)));
            const progress = delta[longest] ? Math.clamp((actual[longest] - start[longest]) / delta[longest], 0, 1) : 0;
            if (!greeterNear(actual, start.map((value, i) => value + progress * delta[i])))
                report({clone: actual, from, to});
        }
    }

    _removeLogHandlers() {
        this._proxyCleanup?.();
        this._proxyCleanup = null;
        if (this._allocationLogId)
            GLib.log_remove_handler('Clutter', this._allocationLogId);
        this._allocationLogId = 0;
        if (this._a11yLogId)
            GLib.log_remove_handler('Atk', this._a11yLogId);
        this._a11yLogId = 0;
        if (this._stLogId)
            GLib.log_remove_handler('St', this._stLogId);
        this._stLogId = 0;
    }

    disable() {
        this._enabled = false;
        this._shutdownPanel?.disconnectObject(this);
        this._shutdownPanel = null;
        if (this._hotCornerSettings) {
            if (this._savedHotCorners)
                this._hotCornerSettings.set_value('enable-hot-corners', this._savedHotCorners);
            else
                this._hotCornerSettings.reset('enable-hot-corners');
            this._hotCornerSettings = null;
            this._savedHotCorners = null;
        }
        if (this._cornerShortcutSettings) {
            if (this._savedCornerAction)
                this._cornerShortcutSettings.set_value('hot-corner-top-left', this._savedCornerAction);
            else
                this._cornerShortcutSettings.reset('hot-corner-top-left');
            this._cornerShortcutSettings = null;
            this._savedCornerAction = null;
        }
        this._removeLogHandlers();
        delete global.stage.grab;
        Main.layoutManager.disconnectObject(this);
        global.stage.disconnectObject(this);
        global.stage.disconnectObject(this._greeterCoverOwner);
        this._stopStartupWatch();
        for (const actor of global.stage.get_children()) {
            if (actor.name === 'andromeda-greeter-cover')
                actor.disconnectObject(this._greeterCoverOwner);
        }
        if (this._lateEnableShowingId)
            Main.overview.disconnect(this._lateEnableShowingId);
        this._lateEnableShowingId = 0;
        this._mediaCleanup?.();
        for (const [id, reject] of this._waits) {
            GLib.source_remove(id);
            reject(new Cancelled('probe disabled'));
        }
        this._waits.clear();
    }
}

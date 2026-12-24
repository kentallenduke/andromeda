// Check the probe module layout without loading GNOME Shell or starting a display.
/* global require, __dirname */
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, 'probe/probe-ext');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// Direct calls at run()'s outer indentation, captured at 7ef204771.
const stepNames = `
startupModules liveGreeterProbe swipeStuck sliderIconMotion osdMotion hotCorners largeText
previewHoverStable qsPowerMenuWidth powerExtras lowBatterySaver qsLabelMarquee largeTextSurfaces widgetLargeText mediaScroll
widgetHandles widgetRemoval widgetLimit desktopClearFade qsNightLightLayout qsEdit updateChip updateNotice updateNoticeCommit
updatePreferences uninstallProgress wifiDialog endSession sessionExit sessionExitLocked sessionRestore
soundToggles soundTheme readyNotifications driveHealth peripheralBattery notifications emptyNotifications
notificationCopyCode notificationCards notificationBanners notificationRetention bannerReplay
wallpaperBlurProbe notificationPerformance sourceRegistryExit spec163Alerts spec121Glance spec121Revisions spec121MoreSources spec121Leave lockNotifications lockBannerEdge
lockTopBar lockClockFaces lockBouncerSheet lockFingerprint unlockAnimation clipboardSuperV
clipboardPasswords clipboardShare
clipboardClosedRows clipboard tips clipboardEmptyPaste nudges systemTray panelOverflow agents shellActions
agentAccess agentControl panelArrival clipboardPins quickInsert quickInsertSnippets rewriteText
shadowPerformance dynamicColorPerformance staticPopupColors contrastStyles screen-keyboard-theme
appWindowShape fullscreenSlideEnds tote toteShelf toteDownloads totePartial toteDragOut desktopMenu
desktopIcons desktopLaunchMotion untrustedLauncher desktopGroupDrag desktopAppDrop widgets focus darkTheme
timeOfDayWallpaper powerSaver daily-widgets systemWidgets widgetSdk overviewStateRace perfRound6Small perfRound7Small
taskbar taskbarDragStill taskbarDragSlide taskbarPressSquish taskbarEdgeTargets windowCorners
windowCornersLook previewCorners pictureInPicture screenSaver taskbarDots taskbarShortcutNumbers taskbarIconMotion compactMode phoneLink phoneSilent
phone-notif-section quickSwitch drawerDictionary drawerWindows drawerSearchReuse appDrawer drawerMemory
styleWarmup drawerSortByName drawerRecentRow drawerDeskSwitch drawerBlocksAppGrid stockAppGrid
drawerAlwaysOn drawerDragReorder drawerFolder iconHoverGrow drawerWheelScroll drawerFilletsUndimmed
themedIcons iconShapes drawerOpenTrace settingsDrawer settingsAppHandoff settingsIconTint windowTiling
windowTilingKeyboard splitDivider window-menu desks desksDrag desksWindowDrag desksPreviewHover overviewSnap
overviewSnapSlow snapAssist snapLanding desksNewDeskPill desksCardScale desksPreviewFade desk-switcher
deskLabel deskSwipeFollow deskSwitchFinish cursorShake cursorMatch magicPointerActivation magicPointerSelection
magicPointerEnergy magicPointerSetupFlow magicPointerAssistants glintLocal fading qsDetailsWalk
calendarResize media
`.trim().split(/\s+/);

// Module-scope functions called by the original step callbacks. Local callbacks
// and functions loaded from outside probe-ext/ are scoped by the dispatcher.
const stepFunctions = `
a11yMenu a11yMenuLogin animationScale appDrawer appMenuProbe appOverride appThemingReach appWindowShape
axb35PowerLook bannerReplay batteryColor bouncerKeyboardDevice calendarResize captureMarkup
checkSessionBannerEdge clipboard clipboardClosedRows clipboardEmptyPaste clipboardPins clipboardSuperV
contrastStyles cursorShake ddcBrightness deskAi deskLabel deskSwipeFollow deskSwitcher deskSwitchFinish deskThumb desks
desksCardScale desksDrag desksLeftWall desksNewDeskPill desksPreviewFade desksPreviewHover desksRev3
desksWindowDrag desktopAppDrop desktopDragOut desktopGroupDrag desktopIcons desktopLaunchMotion desktopMenu
drawerAlwaysOn drawerBlocksAppGrid drawerDeskSwitch drawerDictionary drawerDragReorder drawerFilletsUndimmed
drawerFolder drawerMemory drawerOpenTrace drawerRecentRow drawerSearchReuse drawerSortByName
drawerWheelScroll drawerWindows driveHealth dynamicColorPerformance emptyNotifications endSession exitLocked
extensionSelfGuard featureReady frostedGlass fullscreenGuard fullscreenSlideEnds gdm glintLocal
greeterCoverProbe greeterLoginBlurProbe greeterQueuedDestroy greeterUserScenes hotCorners iconHoverGrow
iconShapes interactionPerfStep keepDisplayOn keyboardMenu liveGreeterProbe lockBannerEdge lockBlank
lockBouncerSheet lockFingerprint lockNotifications lockTiming lockTopBar loginBouncerSheet loginFooterRev23
loginGridRev34 magicPointerActivation magicPointerAssistants magicPointerDiag magicPointerEnergy
magicPointerSelection magicPointerSetupFlow magicPointerVision media motion motionPreferenceSettled
notificationBanners notificationCards notificationCopyCode notificationPerformance
notificationRetention notificationSwipeMotion notifications nudges osdMotion osds overviewDeskExit
overviewExitShift overviewPerf overviewPrebuild overviewSnap overviewSnapSlow overviewStateRace paintFrame
panelMenuClicks panelOverflow perfRound6Small perfRound7Small peripheralBattery phoneLink phoneNotifSection
phoneSilent pixelShift poll powerExtras probeDesktop probeScale qsContrast qsDetailsMemory qsDetailsTeardown
qsDetailsWalk qsEdit qsIconMotion qsIconMotionLockLogin qsLabelMarquee qsPowerMenuWidth qsQuickNote
qsSliderDrags qsStyleChain quarterWorkArea quickInsert quickInsertSnippets quickSettingsNightLight
quickSettingsTeardown quickSwitch readyNotifications recentFeaturesProbe redundantApps rewriteText
schemeSwitchTiming screenCaptureProbe screenKeyboardTheme secondaryDesks secondaryTopBar sessionExit
sessionExitLocked sessionRestore settingsAppHandoff settingsDrawer settingsIconTint setupProbe setupShots
shadeReveals shadowPerformance shellErrorsSince shellLogOffset shot shots sliderIconMotion snapAssist
snapLanding soundThemeProbe soundToggles spec121Glance spec121Greeter spec121Leave spec121MoreSources spec121Revisions spec163Alerts splitDivider stageViewWarningsSince
startupModules staticPopupColors statusIconArrival statusIconGaps stockAppGrid styleWarmup swipeInput
swipeStuck systemTray taskbar taskbarAlignment taskbarDots taskbarDrag taskbarEdgeTargets taskbarPosition
taskbarPressSquish taskbarShortcutNumbers taskbarSwipe taskbarWindowTitles themedIcons
timeOfDayWallpaperProbe tips tooltipProbe topBarGaps topBarIconMotion topBarLargeText topbarEdges
topbarTooltips tote toteDownloads toteDragOut totePartial toteShelf unlockAnimation untrustedLauncher wait
waitForCheck wallLocked wallpaperBlurProbe widgets wifiDialog windowMenu windowTiling windowTilingKeyboard
`.trim().split(/\s+/);

const run = read('extension.js').match(/^async function run\(\) \{[\s\S]*?^}/m)[0];
const calls = [...run.matchAll(/^    await step\(['"]([^'"\n]+)['"]/gm)];
assert.deepEqual(calls.map(match => match[1]), stepNames);

const definitions = new Map();
for (const file of fs.readdirSync(root, {recursive: true}).filter(file => file.endsWith('.js'))) {
    for (const [, name] of read(file).matchAll(/^(?:export )?(?:async )?function (\w+)\(/gm)) {
        assert(!definitions.has(name), `${name} is declared in ${definitions.get(name)} and ${file}`);
        definitions.set(name, file);
    }
}
for (const name of stepFunctions)
    assert(definitions.has(name), `${name} is missing from the probe modules`);

console.log(`Probe split preserves ${stepNames.length} step names and their dispatch order`);

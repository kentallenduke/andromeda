import {ClockWidget} from './widgets/clock.js';
import {BatteryWidget} from './widgets/battery.js';
import {CalendarWidget} from './widgets/calendar.js';
import {CalendarView} from './widgets/calendarViews.js';
import {WeatherWidget, weatherAvailable} from './widgets/weather.js';
import {NotesWidget} from './widgets/noteViews.js';
import {ChronographWidget} from './widgets/chronograph.js';
import {AlarmWidget} from './widgets/alarm.js';
import {FilesWidget, FileActionsWidget} from './widgets/files.js';
import {ContactsWidget} from './widgets/contacts.js';
import {contactsAvailable} from './widgets/contactsData.js';
import {PhotosWidget} from './widgets/photos.js';
import {UpNextWidget, GlanceWidget} from './widgets/dashboard.js';
import {FocusWidget} from './widgets/focus.js';
import {BreaksWidget, ScreenTimeWidget, WELLBEING_PANEL} from './widgets/screenTime.js';
import {RemindersWidget} from './widgets/reminders.js';
import {NewsWidget} from './widgets/news.js';
import {StocksWidget} from './widgets/stocks.js';
import {focusFeature} from './focusAvailability.js';
import {BallWidget, EyesWidget} from './widgets/toys.js';
import {DiskSpaceWidget} from './widgets/diskSpace.js';
import {SystemMonitorWidget} from './widgets/systemMonitor.js';
import {NetworkMonitorWidget} from './widgets/networkMonitor.js';
import {NowPlayingWidget} from './widgets/nowPlaying.js';
import {VolumeMixerWidget} from './widgets/volumeMixer.js';
import {QuickTogglesWidget} from './widgets/quickToggles.js';
import {SunWidget} from './widgets/sun.js';
import {MoonWidget} from './widgets/moon.js';
import {ScreenshotsWidget} from './widgets/screenshots.js';
import {ClipboardWidget} from './widgets/clipboard.js';
import {thirdPartyWidgets} from './widgets/thirdParty.js';
import {mergeWidgets} from './widgets/declarativeModel.js';
import {MissingWidget} from './widgets/declarative.js';
import {NOTE_WIDGETS, registerWidgetDefinitions, widgetDefinition} from './widgetDefinitions.js';

export {widgetDefinition};

export const CLOCK_FACES = ['scallop', 'numbers', 'minimal', 'clover'];

export function allWidgets() {
    return mergeWidgets(WIDGETS, thirdPartyWidgets.definitions);
}

// Grid geometry and pointer deltas are already in stage pixels, including fractional
// pitches. Only the landing candidate is rounded; the selection frame never is.
export function widgetResize(original, definition, g, edge, delta) {
    const horizontal = edge === 'left' || edge === 'right';
    const left = edge === 'left', top = edge === 'top';
    const width = w => g.cell + (w - 1) * g.dx;
    const height = h => g.cell + (h - 1) * g.dy;
    const maxW = Math.min(definition.maxSpans[0], left ? original.col + original.w : g.columns - original.col);
    const maxH = Math.min(definition.maxSpans[1], top ? original.row + original.h : g.rows - original.row);
    const [minW, minH] = definition.minSpans;
    const from = {x: g.paddingX + original.col * g.dx, y: g.paddingY + original.row * g.dy,
        width: width(original.w), height: height(original.h)};
    const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
    const change = delta * (left || top ? -1 : 1);
    let frameW = from.width, frameH = from.height;
    if (definition.keepAspect) {
        const ratio = from.width / from.height;
        if (horizontal) {
            frameW = clamp(from.width + change, Math.max(width(minW), height(minH) * ratio),
                Math.min(width(maxW), height(maxH) * ratio));
            frameH = frameW / ratio;
        } else {
            frameH = clamp(from.height + change, Math.max(height(minH), width(minW) / ratio),
                Math.min(height(maxH), width(maxW) / ratio));
            frameW = frameH * ratio;
        }
    } else if (horizontal) {
        frameW = clamp(from.width + change, width(minW), width(maxW));
    } else {
        frameH = clamp(from.height + change, height(minH), height(maxH));
    }
    // Keep candidate validity independent of the frame's grid clamp: an out-of-grid
    // or overlapping snapped proposal still hides the outline and cannot be dropped.
    let w = clamp(original.w + (horizontal ? Math.round(delta / g.dx) * (left ? -1 : 1) : 0),
        minW, definition.maxSpans[0]);
    let h = clamp(original.h + (!horizontal ? Math.round(delta / g.dy) * (top ? -1 : 1) : 0),
        minH, definition.maxSpans[1]);
    if (definition.keepAspect) {
        const ratio = definition.spans[0] / definition.spans[1];
        if (horizontal)
            h = Math.round(w / ratio);
        else
            w = Math.round(h * ratio);
    }
    return {bounds: {x: from.x + (left ? from.width - frameW : 0),
        y: from.y + (top ? from.height - frameH : 0), width: frameW, height: frameH},
    cell: {...original, w, h, col: original.col + (left ? original.w - w : 0),
        row: original.row + (top ? original.h - h : 0)}};
}

// Invalid or newer saved faces fall back to the first face.
export function clockFace(config = {}) {
    if (typeof config?.face !== 'string')
        return CLOCK_FACES[0];
    const face = {numeral: 'numbers', numerical: 'numbers', day: 'minimal'}[config?.face] ?? config?.face;
    return CLOCK_FACES.includes(face) ? face : CLOCK_FACES[0];
}

const clock = (kind, title, spans, minSpans, maxSpans, description, keepAspect = false) => ({
    kind, app: 'Clock', opens: ['org.gnome.clocks.desktop'], icon: 'org.gnome.clocks', fallbackIcon: 'alarm-symbolic', title, description,
    spans, minSpans, maxSpans, keepAspect,
    create: context => new (kind === 'clock-alarm' ? AlarmWidget
        : ['clock-stopwatch', 'clock-timer'].includes(kind) ? ChronographWidget : ClockWidget)(
        {...context, kind, face: clockFace(context.config)}),
});

// `opens`: desktop ids, first installed wins, launched by a single click on the widget
// (not on its own buttons). Notes, Up next, Photos and At a Glance hold their own items.
export const WIDGETS = [
    {kind: 'screenshots', app: 'Screenshots', icon: 'applets-screenshooter-symbolic', fallbackIcon: 'image-x-generic-symbolic',
        title: 'Screenshots', description: 'Your latest screenshots and recordings', spans: [4, 2], minSpans: [2, 2], maxSpans: [8, 4],
        keepAspect: false, create: context => new ScreenshotsWidget(context)},
    {kind: 'clipboard', app: 'Clipboard', icon: 'edit-paste-symbolic', fallbackIcon: 'edit-paste-symbolic',
        title: 'Clipboard', description: 'Pinned and recent copies', spans: [4, 2], minSpans: [2, 2], maxSpans: [4, 4],
        keepAspect: false, create: context => new ClipboardWidget(context)},
    {kind: 'now-playing', app: 'Media', icon: 'audio-x-generic-symbolic', fallbackIcon: 'audio-x-generic-symbolic',
        title: 'Now Playing', description: "Control the music or video that's playing", spans: [4, 2], minSpans: [2, 2], maxSpans: [6, 3],
        keepAspect: false, create: context => new NowPlayingWidget(context)},
    {kind: 'volume-mixer', app: 'Media', icon: 'audio-x-generic-symbolic', fallbackIcon: 'audio-x-generic-symbolic',
        title: 'Volume mixer', description: "Output volume and each app's volume", spans: [4, 2], minSpans: [2, 2], maxSpans: [4, 4],
        keepAspect: false, create: context => new VolumeMixerWidget(context)},
    {kind: 'quick-toggles', app: 'Quick settings', icon: 'preferences-system-symbolic', fallbackIcon: 'preferences-system-symbolic',
        title: 'Quick toggles', description: 'Wi-Fi, Bluetooth, Do Not Disturb and more', spans: [4, 1], minSpans: [2, 1], maxSpans: [8, 2],
        keepAspect: false, create: context => new QuickTogglesWidget(context)},
    {kind: 'bouncy-ball', app: 'Toys', icon: 'applications-games-symbolic', fallbackIcon: 'applications-games-symbolic',
        title: 'Bouncy ball', description: 'A ball that bounces around your desktop', spans: [1, 1], minSpans: [1, 1], maxSpans: [1, 1],
        keepAspect: true, create: context => new BallWidget(context)},
    {kind: 'eyes', app: 'Toys', icon: 'applications-games-symbolic', fallbackIcon: 'applications-games-symbolic',
        title: 'Eyes', description: 'Eyes that follow your pointer', spans: [1, 1], minSpans: [1, 1], maxSpans: [2, 2],
        keepAspect: true, create: context => new EyesWidget(context)},
    {kind: 'disk-space', app: 'System', icon: 'computer-symbolic', fallbackIcon: 'computer-symbolic',
        title: 'Disk space', description: 'How full your drives are', spans: [2, 2], minSpans: [2, 1], maxSpans: [4, 2],
        opens: ['org.gnome.baobab.desktop', 'org.gnome.DiskUtility.desktop', 'org.gnome.Nautilus.desktop'],
        keepAspect: false, create: context => new DiskSpaceWidget(context)},
    {kind: 'system-monitor', app: 'System', icon: 'computer-symbolic', fallbackIcon: 'computer-symbolic',
        title: 'System monitor', description: 'CPU, GPU, memory (RAM) and temperatures', spans: [2, 2], minSpans: [2, 2], maxSpans: [4, 4],
        opens: ['io.missioncenter.MissionCenter.desktop', 'net.nokyan.Resources.desktop',
            'org.gnome.SystemMonitor.desktop', 'gnome-system-monitor.desktop'],
        keepAspect: false, create: context => new SystemMonitorWidget(context)},
    {kind: 'network-monitor', app: 'System', icon: 'computer-symbolic', fallbackIcon: 'computer-symbolic',
        title: 'Network', description: 'Your connection and how fast data is moving', spans: [2, 2], minSpans: [2, 1], maxSpans: [4, 2],
        opens: ['gnome-wifi-panel.desktop', 'gnome-network-panel.desktop'],
        keepAspect: false, create: context => new NetworkMonitorWidget(context)},
    {kind: 'sun', app: 'Sky', icon: 'weather-clear-symbolic', fallbackIcon: 'weather-clear-symbolic',
        title: 'Sunrise and sunset', description: 'Daylight times where you are', spans: [2, 2], minSpans: [2, 1], maxSpans: [4, 2],
        keepAspect: false, create: context => new SunWidget(context)},
    {kind: 'moon', app: 'Sky', icon: 'weather-clear-night-symbolic', fallbackIcon: 'weather-clear-symbolic',
        title: 'Moon phase', description: 'Tonight’s moon and the next full moon', spans: [2, 2], minSpans: [1, 1], maxSpans: [2, 2],
        keepAspect: false, create: context => new MoonWidget(context)},
    clock('clock-analog', 'Analog', [2, 2], [1, 1], [4, 4], 'Choose from four clock faces', true),
    clock('clock-digital', 'Digital', [2, 2], [1, 1], [6, 6], 'The time and date'),
    clock('clock-stacked', 'Digital stacked', [2, 2], [1, 1], [6, 6], 'Hours over minutes'),
    clock('clock-cities', 'Digital cities', [5, 2], [1, 1], [6, 6], 'Your cities from Clocks'),
    clock('clock-stopwatch', 'Stopwatch', [2, 2], [2, 2], [3, 3], 'Start, pause, lap and reset', true),
    clock('clock-timer', 'Timer', [2, 2], [2, 2], [4, 4], 'Presets and your last duration'),
    clock('clock-alarm', 'Alarm', [2, 2], [2, 2], [4, 4], 'Set an alarm that rings on this computer'),
    clock('digital-clock', 'Simple', [2, 1], [2, 1], [4, 2], 'The time and date'),
    {kind: 'battery', app: 'Battery', opens: ['gnome-power-panel.desktop'], icon: 'battery-symbolic', fallbackIcon: 'battery-symbolic', title: 'Battery',
        description: 'Your laptop and connected devices', spans: [4, 2], minSpans: [2, 1],
        maxSpans: [8, 8], keepAspect: false, create: context => new BatteryWidget(context)},
    {kind: 'calendar', app: 'Calendar', opens: ['org.gnome.Calendar.desktop'], icon: 'org.gnome.Calendar', fallbackIcon: 'x-office-calendar-symbolic', title: 'Today',
        description: 'Today’s events', spans: [2, 2], minSpans: [2, 2], maxSpans: [4, 4],
        keepAspect: false, create: context => new CalendarWidget(context)},
    ...[
        ['calendar-schedule', 'Calendar schedule', 'Today and upcoming events', [2, 2], [2, 2]],
        ['calendar-month', 'Calendar month view', 'A month of events', [4, 4], [3, 3]],
    ].map(([kind, title, description, spans, minSpans]) => ({kind, app: 'Calendar', opens: ['org.gnome.Calendar.desktop'], icon: 'org.gnome.Calendar',
        fallbackIcon: 'x-office-calendar-symbolic', title, description, spans, minSpans, maxSpans: [8, 8],
        keepAspect: false, create: context => new CalendarView({...context, kind})})),
    {kind: 'weather', app: 'Weather', opens: ['org.gnome.Weather.desktop'], icon: 'org.gnome.Weather', fallbackIcon: 'weather-few-clouds-symbolic', title: 'Forecast',
        description: 'Current weather, hourly and daily forecasts', spans: [4, 2], minSpans: [2, 1], maxSpans: [8, 4],
        previewSize: [364, 180], keepAspect: false, available: weatherAvailable, create: context => new WeatherWidget({...context, kind: 'weather'})},
    {kind: 'weather-freeform', app: 'Weather', opens: ['org.gnome.Weather.desktop'], icon: 'org.gnome.Weather', fallbackIcon: 'weather-few-clouds-symbolic',
        title: 'Weather', description: 'Temperature and conditions', spans: [2, 2], minSpans: [2, 1], maxSpans: [8, 8],
        previewSize: [150, 150], keepAspect: false, available: weatherAvailable, create: context => new WeatherWidget({...context, kind: 'weather-freeform'})},
    ...NOTE_WIDGETS.map(definition => ({...definition,
        create: context => new NotesWidget({...context, kind: definition.kind})})),
    {kind: 'up-next', app: 'Up next', icon: 'andromeda-upcoming-symbolic', fallbackIcon: 'andromeda-upcoming-symbolic',
        previewSize: [392, 496], title: 'Up next', description: 'Upcoming events, your next task and recent local files', spans: [4, 5], minSpans: [3, 4], maxSpans: [4, 6],
        keepAspect: false, create: context => new UpNextWidget(context)},
    {kind: 'focus', app: 'Focus', icon: 'andromeda-focus-symbolic', fallbackIcon: 'andromeda-focus-symbolic',
        title: 'Focus', description: 'Start a focus session and see the time left', spans: [2, 2], minSpans: [2, 2],
        maxSpans: [4, 2], previewSize: [192, 192], keepAspect: false, available: () => !!focusFeature(),
        create: context => new FocusWidget(context)},
    ...[
        ['screen-time', 'Screen time', 'Your day, week and daily limit', [4, 4], ScreenTimeWidget],
        ['breaks', 'Breaks', 'Time until your next eye and movement breaks', [4, 2], BreaksWidget],
    ].map(([kind, title, description, maxSpans, Widget]) => ({
        kind, app: 'Wellbeing', opens: [WELLBEING_PANEL], icon: 'org.gnome.Settings-wellbeing-symbolic',
        fallbackIcon: 'org.gnome.Settings-wellbeing-symbolic', title, description, spans: [2, 2], minSpans: [2, 2],
        maxSpans, previewSize: [176, 176], keepAspect: false, create: context => new Widget(context),
    })),
    {kind: 'reminders', app: 'Reminders', icon: 'andromeda-reminders-symbolic', fallbackIcon: 'andromeda-reminders-symbolic',
        title: 'Reminders', description: 'Today and upcoming reminders', spans: [2, 2], minSpans: [2, 2],
        maxSpans: [6, 6], previewSize: [176, 176], keepAspect: false, create: context => new RemindersWidget(context)},
    {kind: 'news', app: 'News', icon: 'andromeda-news-symbolic', fallbackIcon: 'andromeda-news-symbolic',
        title: 'News', description: 'Headlines from Google News or your own feed', spans: [4, 2], minSpans: [2, 2],
        maxSpans: [6, 6], previewSize: [368, 176], keepAspect: false, create: context => new NewsWidget(context)},
    {kind: 'stocks', app: 'Stocks', icon: 'andromeda-stocks-symbolic', fallbackIcon: 'andromeda-stocks-symbolic',
        title: 'Stocks', description: 'Prices and daily changes for your watchlist', spans: [4, 2], minSpans: [2, 2],
        maxSpans: [4, 6], previewSize: [368, 176], keepAspect: false, create: context => new StocksWidget(context)},
    ...[
        ['recent-files', 'Recent files', 'Local files you opened recently', [2, 2], [2, 2], FilesWidget],
        ['file-actions', 'File actions', 'New folder, Files, Downloads and search', [4, 1], [4, 1], FileActionsWidget],
        ['file-collections', 'File collections', 'Folders and local groups by type and recency', [3, 3], [3, 3], FilesWidget],
    ].map(([kind, title, description, spans, minSpans, Widget]) => ({kind, app: 'Files', opens: ['org.gnome.Nautilus.desktop'], icon: 'org.gnome.Nautilus',
        fallbackIcon: 'folder-symbolic', title, description, spans, minSpans, maxSpans: [8, 8],
        keepAspect: false, create: context => new Widget({...context, kind})})),
    {kind: 'contact', app: 'Contacts', opens: ['org.gnome.Contacts.desktop'], icon: 'org.gnome.Contacts',
        fallbackIcon: 'avatar-default-symbolic', title: 'Individual contact',
        description: 'View details and reach out to a specific contact', spans: [2, 2], minSpans: [2, 2], maxSpans: [2, 2],
        available: contactsAvailable, keepAspect: true, create: context => new ContactsWidget({...context, kind: 'contact'})},
    ...[
        ['contacts-favorites', 'Favorite contacts', 'Your favorites or up to four chosen contacts', [4, 1], [4, 1]],
    ].map(([kind, title, description, spans, minSpans]) => ({kind, app: 'Contacts', opens: ['org.gnome.Contacts.desktop'], icon: 'org.gnome.Contacts',
        fallbackIcon: 'avatar-default-symbolic', title, description, spans, minSpans, maxSpans: [8, 8],
        available: contactsAvailable, keepAspect: false, create: context => new ContactsWidget({...context, kind})})),
    ...[
        ['photos', 'Local photos', 'A slow slideshow from a local picture folder'],
        ['photos-on-this-day', 'On this day', 'Photos from this date in earlier years, using file dates'],
    ].map(([kind, title, description]) => ({kind, app: 'Photos', icon: 'org.gnome.Loupe', fallbackIcon: 'image-x-generic-symbolic',
        title, description, spans: [2, 2], minSpans: [2, 2], maxSpans: [8, 8],
        keepAspect: false, create: context => new PhotosWidget({...context, kind})})),
    {kind: 'at-a-glance', app: 'At a Glance', icon: 'weather-few-clouds-symbolic', fallbackIcon: 'weather-few-clouds-symbolic',
        title: 'At a Glance', description: 'Date, weather and your next event', spans: [4, 1], minSpans: [4, 1], maxSpans: [8, 2],
        keepAspect: false, create: context => new GlanceWidget(context)},
];

registerWidgetDefinitions(allWidgets, (context, missing) => new MissingWidget(context, missing));

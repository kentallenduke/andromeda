export const DELAY_CHOICES = [[15, '15 min'], [30, '30 min'], [45, '45 min'], [60, '1 hour']];
export const LOCK_DELAY_CHOICES = [[5, 'After 5 seconds'], [15, 'After 15 seconds'], [30, 'After 30 seconds'],
    [60, 'After 1 minute'], [0, 'Same as above']];
export const PLUGGED_IN_CHOICES = [[30, 'After 30 minutes'], [60, 'After 1 hour'], [120, 'After 2 hours'],
    [240, 'After 4 hours'], [0, 'Never']];
export const BATTERY_CHOICES = [[0, 'No screen saver'], [5, 'After 5 minutes'], [15, 'After 15 minutes']];

const PHOTO_TILES = [['photos', 'Photos'], ['drift', 'Drift'], ['clothesline', 'Clothesline']];
export const SCENE_GROUPS = [
    ['Nature', [['dunes', 'Dunes'], ['hills', 'Hills'], ['forest', 'Forest'], ['mountains', 'Mountains'],
        ['seashore', 'Seashore'], ['sky', 'Sky']]],
    ['Space', [['galaxy', 'Andromeda'], ['earth', 'Earth'], ['jupiter', 'Jupiter']]],
    ['Andromeda', [['prism', 'Prism & Ember'], ['overlap', 'Overlap']]],
    ['Your photos', PHOTO_TILES],
];

export function choiceIndex(choices, value) {
    return choices.findIndex(([candidate]) => candidate === value);
}

export function isPhotoScene(scene) {
    return PHOTO_TILES.some(([id]) => id === scene);
}

function duration(minutes) {
    if (minutes === 60)
        return '1 hour';
    if (minutes > 0 && minutes % 60 === 0)
        return `${minutes / 60} hours`;
    if (minutes === 1)
        return '1 minute';
    return `${minutes} minutes`;
}

export function customTimeLabel(value, seconds = false) {
    if (seconds)
        return value === 1 ? 'After 1 second' : `After ${value} seconds`;
    return `After ${duration(value)}`;
}

export function screenOffSummary(delay, pluggedIn, battery) {
    const pluggedInText = pluggedIn
        ? `Plugged in, the screen saver starts after ${duration(delay)} and the screen turns off ${duration(pluggedIn)} later.`
        : `Plugged in, the screen saver starts after ${duration(delay)} and keeps running until you come back.`;
    const batteryText = battery
        ? `On battery, the screen turns off ${duration(battery)} after it starts.`
        : 'On battery, it doesn’t start, which saves power.';
    return `${pluggedInText} ${batteryText}`;
}

export const batterySubtitle = minutes => minutes ? 'How long the screen saver runs first' : 'The screen turns off as usual';

export function folderLabel(path, home, missing = false) {
    const relative = path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
    const parts = relative.split('/');
    const label = parts.length > 4 ? `…/${parts.slice(-2).join('/')}` : relative;
    return missing ? `${label} (folder not found)` : label;
}

export function downloadStatus(value) {
    if (value === 'error')
        return {text: 'Couldn’t download the pictures. Try again', retry: true};
    const progress = /^downloading (0|[1-9]\d?|100)$/.exec(value);
    if (progress && progress[0] === value)
        return {text: `Downloading pictures… ${progress[1]}%`, retry: false};
    return null;
}

export function parseWeatherNow(value) {
    const [icon, text, extra] = value.split('|');
    if (extra !== undefined || !icon || /[^a-zA-Z0-9_-]/.test(icon) || !text?.trim() || /[\p{Cc}\u2028\u2029]/u.test(text))
        return null;
    return {icon, text: Array.from(text).slice(0, 40).join('')};
}

export function secondsUntilNextMinute(seconds) {
    return 60 - seconds;
}

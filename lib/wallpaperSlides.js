import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {identity, io} from './appColors.js';

export const STOCK_WALLPAPER_URI = 'file:///usr/share/backgrounds/andromeda/andromeda-outline.xml';
const PRISM_EMBER_WALLPAPER_URI = 'file:///usr/share/backgrounds/andromeda/andromeda-prism-ember.xml';
const fileVersions = new Map();
const inFlight = new Map();
const stockSchedules = new WeakMap();
const stockWatchers = new Map();
let stockAnimationSource = null;

export function isStockWallpaperUri(uri) {
    return uri === STOCK_WALLPAPER_URI || uri === PRISM_EMBER_WALLPAPER_URI;
}

export function setStockAnimationSource(source) {
    stockAnimationSource = source;
}

export function watchStockSlideshow(owner, callback) {
    stockWatchers.set(owner, callback);
}

export function unwatchStockSlideshow(owner) {
    stockWatchers.delete(owner);
}

export function stockSlideshowChanged() {
    for (const callback of stockWatchers.values())
        callback();
}

// GMarkup's parser callbacks aren't available to GJS. Read the slideshow's
// elements and text directly, skipping comments and processing instructions.
function parseElements(xml) {
    const root = {children: [], text: ''};
    const stack = [root];
    const tokens = /<!--[^]*?-->|<\?[^]*?\?>|<!\[CDATA\[([^]*?)\]\]>|<(\/?)([\w:.-]+)(?:[^<>"']|"[^"]*"|'[^']*')*>|[^<]+|</g;
    for (const [token, cdata, closing, name] of xml.matchAll(tokens)) {
        const parent = stack.at(-1);
        if (name && closing) {
            if (parent.name !== name)
                return null;
            stack.pop();
        } else if (name) {
            const element = {name, children: [], text: ''};
            parent.children.push(element);
            if (!token.endsWith('/>'))
                stack.push(element);
        } else if (cdata !== undefined) {
            parent.text += cdata;
        } else if (!token.startsWith('<')) {
            parent.text += token.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);/g, (_, entity) => {
                const named = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'"};
                if (!entity.startsWith('#'))
                    return named[entity];
                const code = Number(entity.replace(/^#x/, '0x').replace(/^#/, ''));
                return code <= 0x10ffff ? String.fromCodePoint(code) : '';
            });
        } else if (token === '<') {
            return null;
        }
    }
    return stack.length === 1 && !root.text.trim() && root.children.length === 1 && root.children[0].name === 'background'
        ? root.children[0] : null;
}

const child = (element, name) => element?.children.find(item => item.name === name);
const value = (element, name) => child(element, name)?.text.trim();

function imagePath(element, name) {
    const block = child(element, name);
    return (child(block, 'size') ?? block)?.text.trim() || null;
}

export function parseSlideshow(contents) {
    const xml = new TextDecoder().decode(contents);
    const background = parseElements(xml);
    if (!background)
        return null;

    const starttime = child(background, 'starttime');
    const fields = ['year', 'month', 'day', 'hour', 'minute', 'second'].map(name => value(starttime, name));
    const slides = [];
    let totalDuration = 0;
    for (const element of background.children) {
        const transition = element.name === 'transition';
        if (!transition && element.name !== 'static')
            continue;
        const duration = Number(value(element, 'duration'));
        const image = imagePath(element, transition ? 'to' : 'file');
        const from = transition ? imagePath(element, 'from') : null;
        if (!Number.isFinite(duration) || duration < 0 || !image || (transition && !from))
            return null;
        if (duration > 0) {
            slides.push({duration, image, from});
            totalDuration += duration;
        }
    }
    if (!slides.length || !Number.isFinite(totalDuration))
        return null;
    // wallpaper-calendar.py stamps the instant its first slide begins, which
    // the local start fields give only in the zone the calendar was made for.
    const epoch = /<!-- andromeda-calendar start=(\d+) -->/.exec(xml)?.[1];
    return {fields, slides, totalDuration, epoch: epoch ? Number(epoch) : null};
}

function localStart(show) {
    const epoch = GLib.DateTime.new_from_unix_local(0);
    const defaults = [epoch.get_year(), epoch.get_month(), epoch.get_day_of_month(),
        epoch.get_hour(), epoch.get_minute(), epoch.get_second()];
    const fields = show.fields.map((value, index) => Number(value ?? defaults[index]));
    const [year, month, day, hour, minute, second] = fields;
    if (!fields.every(Number.isInteger) || year < 1 || year > 9999 || day < 1 || day > 31 ||
        month < 1 || month > 12 || !GLib.Date.valid_dmy(day, month, year) || hour < 0 || hour > 23 ||
        minute < 0 || minute > 59 || second < 0 || second > 59)
        return null;
    return GLib.DateTime.new_local(...fields)?.to_unix();
}

async function readSlideshow(file, cancellable) {
    const uri = file.get_uri();
    const version = await identity(file, cancellable, GLib.PRIORITY_DEFAULT);
    if (fileVersions.get(uri)?.version === version)
        return fileVersions.get(uri).show;
    if (!inFlight.has(version)) {
        // Read and parse once even if one of the consumers cancels its refresh.
        const pending = io(file, 'load_contents_async', 'load_contents_finish', null)
            .then(([, contents]) => {
                const show = parseSlideshow(contents);
                fileVersions.delete(uri);
                fileVersions.set(uri, {version, show});
                if (fileVersions.size > 4)
                    fileVersions.delete(fileVersions.keys().next().value);
                return show;
            }).finally(() => inFlight.delete(version));
        inFlight.set(version, pending);
    }
    return inFlight.get(version);
}

// GNOME Shell parses a slideshow once and keeps drawing from that copy, whatever
// later happens to the file or the time zone. The stock calendar gets the same
// life here: it is paired once with each animation GNOME loads, and every
// consumer shares that schedule until GNOME loads another.
function pairStockSchedule(show, animation) {
    const local = localStart(show);
    // After a time-zone change GNOME reads this calendar's start fields in the
    // new zone, and that shifted schedule is the one on screen.
    const rezoned = animation.get_start_time() === local &&
        show.totalDuration === animation.get_total_duration() && show.slides.length === animation.get_num_slides();
    // Otherwise the stamp is right whichever edition GNOME holds: editions made
    // for one zone agree at every instant. GNOME's start date belongs to its own
    // slides, which can't be read back, and is never combined with these.
    const start = rezoned ? local : show.epoch ?? local;
    return start == null ? null : {...show, start};
}

export async function loadSlideshow(file, cancellable = null) {
    const checkCancelled = () => {
        if (cancellable?.is_cancelled())
            throw new GLib.Error(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED, 'Operation was canceled');
    };
    checkCancelled();
    const uri = file.get_uri();
    const animation = isStockWallpaperUri(uri) ? stockAnimationSource?.(uri) : null;
    if (animation) {
        if (!stockSchedules.has(animation)) {
            const pending = readSlideshow(file, null).then(show => show && pairStockSchedule(show, animation));
            stockSchedules.set(animation, pending);
            // Only a calendar that parsed is kept; a failed read is tried again.
            const forget = () => stockSchedules.get(animation) === pending && stockSchedules.delete(animation);
            pending.then(show => show || forget(), forget);
        }
        const show = await stockSchedules.get(animation);
        checkCancelled();
        return show;
    }
    const show = await readSlideshow(file, cancellable);
    checkCancelled();
    const start = show && localStart(show);
    return start == null ? null : {...show, start};
}

export function isDarkImage(path) {
    const name = path.split('/').at(-1).replace(/\.[^.]*$/, '');
    return /-(dark|d|night)$/.test(name);
}

export function isTimeOfDay(show) {
    return !!show && show.slides.some(({image}) => isDarkImage(image)) &&
        show.slides.some(({image}) => !isDarkImage(image));
}

function positionAt(show, unixSeconds) {
    let position = (unixSeconds - show.start) % show.totalDuration;
    if (position < 0)
        position += show.totalDuration;
    let end = 0;
    for (const [index, slide] of show.slides.entries()) {
        end += slide.duration;
        if (position < end)
            return {index, remaining: end - position};
    }
    // A negative remainder extremely close to zero can round up to the total.
    return {index: 0, remaining: show.slides[0].duration};
}

export function slideAt(show, unixSeconds) {
    const {index, remaining} = positionAt(show, unixSeconds);
    const {image, from, duration} = show.slides[index];
    return {image, from, duration, progress: 1 - remaining / duration,
        endsAt: unixSeconds + remaining, dark: isDarkImage(image)};
}

export function nextChange(show, unixSeconds, key, includeTransitions = false) {
    const {index, remaining} = positionAt(show, unixSeconds);
    const valueAt = i => key === 'dark' ? isDarkImage(show.slides[i].image) : show.slides[i].image;
    const current = valueAt(index);
    let boundary = unixSeconds + remaining;
    for (let offset = 1; offset < show.slides.length; offset++) {
        const next = (index + offset) % show.slides.length;
        const {from, image, duration} = show.slides[next];
        if (valueAt(next) !== current || (includeTransitions && from && from !== image))
            return boundary;
        boundary += duration;
    }
    return null;
}

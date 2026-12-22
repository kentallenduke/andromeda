import {TRANSLATED_TITLES} from './pictureInPictureTitles.js';
import {clampToArea} from './rect.js';
import {CORNERS, isPictureInPicture} from './windowCornerGeometry.js';

const MARGIN = 16;
const MIN_LONG_SIDE = 240;
const BROWSERS = new Set(['firefox', 'firefoxdeveloperedition', 'librewolf', 'waterfox', 'zen', 'floorp',
    'chrome', 'chromium', 'ungoogledchromium', 'brave', 'vivaldi', 'edge', 'msedge', 'opera', 'thorium', 'helium']);

function normalizeTitle(title) {
    return title.normalize('NFC').toLowerCase().trim().replace(/[\s\u058a\u2010-\u2015\u200b-]+/gu, ' ');
}

const translated = new Set(TRANSLATED_TITLES.map(normalizeTitle));

function browserId(id) {
    // Channels can be a separate part (firefox-nightly) or part of the name (ChromeDev).
    return id && id.toLowerCase().split(/[._\s-]+/).some(part => BROWSERS.has(part.replace(/(beta|dev|nightly)$/, '')));
}

function appIds(window) {
    return [window.get_wm_class(), window.get_sandboxed_app_id(), window.get_gtk_application_id()];
}

export function isPictureInPictureWindow(window, listWindows) {
    const title = window.get_title();
    if (!title)
        return false;
    const normalized = normalizeTitle(title);
    if (isPictureInPicture(normalized))
        return true;
    if (!translated.has(normalized))
        return false;

    const ids = appIds(window);
    if (ids.some(Boolean))
        return ids.some(browserId);
    // Chrome 159 leaves all three IDs unset on the video, even after mapping.
    const pid = window.get_pid();
    return pid > 0 && listWindows().some(other =>
        other !== window && other.get_pid() === pid && appIds(other).some(browserId));
}

export function tilt(rawDegrees) {
    const fraction = Math.min(Math.abs(rawDegrees) / 45, 1);
    return Math.sign(rawDegrees) * Math.max(0, 0.4 * 45 * ((fraction - 1) ** 3 + 1) - 5);
}

function largestSize(workArea, factor) {
    const margins = 2 * MARGIN * factor;
    return {width: Math.max(1, workArea.width - margins), height: Math.max(1, workArea.height - margins)};
}

export function pinchLimits(workArea, minimum, factor = 1) {
    return {minimum, minLongSide: MIN_LONG_SIDE * factor, maximum: largestSize(workArea, factor)};
}

function clampScale(scale, {width, height}, {minimum, minLongSide, maximum}) {
    const min = Math.max(minLongSide / Math.max(width, height), minimum.width / width, minimum.height / height);
    const max = Math.min(maximum.width / width, maximum.height / height);
    return Math.min(max, Math.max(min, scale));
}

export function pinchTransform(scale, dx, dy, degrees, frame, limits) {
    const bounded = clampScale(scale, frame, limits);
    return {scale: bounded + 0.25 * (scale - bounded), dx, dy, angle: tilt(degrees)};
}

export function pinch([[ax, ay], [bx, by]], [[cx, cy], [dx, dy]], frame, limits) {
    const ux = bx - ax, uy = by - ay, vx = dx - cx, vy = dy - cy;
    const distance = Math.hypot(ux, uy);
    const span = Math.hypot(vx, vy);
    const scale = distance ? span / distance : 1;
    const degrees = distance && span ? Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy) * 180 / Math.PI : 0;
    return pinchTransform(scale, (cx + dx - ax - bx) / 2, (cy + dy - ay - by) / 2, degrees, frame, limits);
}

export function settledRect(frame, scale, dx, dy, limits, workArea) {
    scale = clampScale(scale, frame, limits);
    const width = Math.max(1, Math.round(frame.width * scale));
    const height = Math.max(1, Math.round(frame.height * scale));
    const x = Math.round(frame.x + dx + (frame.width - width) / 2);
    const y = Math.round(frame.y + dy + (frame.height - height) / 2);
    return clampToArea({x, y, width, height}, workArea);
}

// Keep the old picture's center and apparent size across the client's commit.
export function resizeTransform(frame, {scale, dx, dy}, next) {
    return {
        scaleX: frame.width * scale / next.width,
        scaleY: frame.height * scale / next.height,
        x: frame.x - next.x + dx + (frame.width - next.width) / 2,
        y: frame.y - next.y + dy + (frame.height - next.height) / 2,
    };
}

export function savePlacement(frame, workArea, factor = 1) {
    const left = frame.x - workArea.x, top = frame.y - workArea.y;
    const right = workArea.width - frame.width - left;
    const bottom = workArea.height - frame.height - top;
    const corner = (right < left ? 1 : 0) + (bottom < top ? 2 : 0);
    return [corner, Math.max(0, Math.round(Math.min(left, right) / factor)),
        Math.max(0, Math.round(Math.min(top, bottom) / factor)), Math.round(Math.hypot(frame.width, frame.height) / factor)];
}

function validPlacement(saved) {
    // Allow a move from a much larger monitor, but reject implausible logical pixel counts.
    return Array.isArray(saved) && saved.length === 4 &&
        [...saved].every(n => Number.isInteger(n) && n >= 0 && n <= 32768) &&
        saved[0] < CORNERS.length && saved[3] >= MARGIN;
}

function offset(space, distance, fromEnd) {
    // A smaller monitor can put the old offset nearer the opposite corner.
    const inset = Math.min(distance, Math.floor(space / 2));
    return fromEnd ? space - inset : inset;
}

export function placeWindow(size, workArea, saved, factor = 1) {
    const natural = Math.hypot(size.width, size.height);
    const [corner, dx, dy, diagonal] = validPlacement(saved) ? saved : [3, MARGIN, MARGIN, natural / factor];
    const maximum = largestSize(workArea, factor);
    const scale = Math.min(diagonal * factor / natural, maximum.width / size.width, maximum.height / size.height);
    const width = Math.max(1, Math.round(size.width * scale));
    const height = Math.max(1, Math.round(size.height * scale));
    const [right, bottom] = CORNERS[corner];
    const x = workArea.x + offset(workArea.width - width, dx * factor, right);
    const y = workArea.y + offset(workArea.height - height, dy * factor, bottom);
    return {x, y, width, height};
}

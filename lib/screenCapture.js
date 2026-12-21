import {cubicBezier, rubberBand} from './easing.js';

// Stage-coordinate helpers. Stock selection endpoints are inclusive and may cross;
// these helpers deliberately impose no Android minimum or new input hit zones.
const clamp = (value, low, high) => Math.max(low, Math.min(value, Math.max(low, high)));

// Monitor topology can change between capture/save and a deferred placement.
export function captureWorkArea(layoutManager, index = layoutManager.primaryIndex) {
    const valid = i => Number.isInteger(i) && i >= 0 && i < layoutManager.monitors.length;
    if (!valid(index))
        index = layoutManager.primaryIndex;
    return valid(index) ? layoutManager.getWorkAreaForMonitor(index) : null;
}

// Four disjoint rectangles: the interior never participates in scrim painting.
export function recordingAreaRects(rect, width, height) {
    const left = clamp(rect.x, 0, width);
    const top = clamp(rect.y, 0, height);
    const right = clamp(rect.x + rect.width, left, width);
    const bottom = clamp(rect.y + rect.height, top, height);
    return [
        {x: 0, y: 0, width, height: top},
        {x: 0, y: bottom, width, height: height - bottom},
        {x: 0, y: top, width: left, height: bottom - top},
        {x: right, y: top, width: width - right, height: bottom - top},
        {x: left, y: top, width: right - left, height: bottom - top},
    ];
}

export function clampPosition(position, size, area, inset = 0) {
    return {x: clamp(position.x, area.x + inset, area.x + area.width - size.width - inset),
        y: clamp(position.y, area.y + inset, area.y + area.height - size.height - inset)};
}

export const intersects = (a, b) => a && b && a.x < b.x + b.width && a.x + a.width > b.x &&
    a.y < b.y + b.height && a.y + a.height > b.y;

export function shutterPlacement(region, button, pill, area, scale = 1, toolbar = null) {
    const gap = 16 * scale;
    const safe = {x: area.x + gap, y: area.y + gap,
        width: area.width - 2 * gap, height: area.height - 2 * gap};
    const bar = toolbar && {x: toolbar.x - gap, y: toolbar.y - gap,
        width: toolbar.width + 2 * gap, height: toolbar.height + 2 * gap};
    const pillSlot = {...pill, ...pillPlacement(region, pill, area, scale)};
    const centre = {x: region.x + (region.width - button.width) / 2,
        y: region.y + (region.height - button.height) / 2};
    const fits = position => {
        const box = {...button, ...position};
        return box.x >= safe.x && box.y >= safe.y &&
            box.x + box.width <= safe.x + safe.width && box.y + box.height <= safe.y + safe.height &&
            !intersects(box, bar) && !intersects(box, pillSlot);
    };
    if (region.width >= button.width + 2 * gap && region.height >= button.height + 2 * gap && fits(centre))
        return centre;

    const aligned = clampPosition(centre, button, safe);
    const exteriorSlots = [
        {x: aligned.x, y: region.y - button.height - gap},
        {x: aligned.x, y: pillSlot.y + pillSlot.height + gap},
        {x: region.x + region.width + gap, y: aligned.y},
        {x: region.x - button.width - gap, y: aligned.y},
    ];
    const distance = ({x, y}) => Math.hypot(x - centre.x, y - centre.y);
    const nearest = positions => positions.filter(fits).sort((a, b) => distance(a) - distance(b))[0] ?? null;
    const exterior = nearest(exteriorSlots);
    if (exterior)
        return exterior;

    const fallbacks = [centre, ...exteriorSlots];
    if (bar) {
        fallbacks.push({x: centre.x, y: bar.y - button.height},
            {x: centre.x, y: bar.y + bar.height},
            {x: bar.x + bar.width, y: centre.y},
            {x: bar.x - button.width, y: centre.y});
    }
    return nearest(fallbacks.map(position => clampPosition(position, button, safe)));
}

export function pillPlacement(region, pill, area, scale = 1) {
    return clampPosition({x: region.x + (region.width - pill.width) / 2,
        y: region.y + region.height + 16 * scale}, pill, area, 16 * scale);
}

export function windowShutterPlacement(window, button, area, scale = 1) {
    // A newly shown stock window preview has no allocation yet. Its projected
    // coordinates can be NaN; easing from that origin poisons later screen mode.
    if (![window.x, window.y, window.width, window.height].every(Number.isFinite) ||
        window.width <= 0 || window.height <= 0)
        return null;
    return clampPosition({x: window.x + (window.width - button.width) / 2,
        y: window.y + (window.height - button.height) / 2}, button, area, 16 * scale);
}

// composite_to_stream has integer x/y/width/height arguments: GJS truncates the
// already-rescaled _getSelectedGeometry(true) values. Its scale is cursor metadata,
// not a second monitor multiplier. GNOME 51 shell-screenshot.c:composite_to_stream.
export function outputDimensions(geometry) {
    return geometry.slice(2).map(value => Math.trunc(value));
}

export const pillText = geometry => outputDimensions(geometry).join(' x ');
export const pillVisible = drag => drag === 'drawing' || drag === 'resizing';

export function collisionOpacity(region, toolbar, dragging) {
    if (dragging)
        return 0;
    return 1;
}

// Text mode (36 Rev 14): hide the toolbar while a text drag's pointer is within
// `margin` of it, so words under or next to it can be selected.
export function textToolbarOpacity(point, toolbar, margin) {
    if (!point || !toolbar)
        return 1;
    const near = point.x >= toolbar.x - margin && point.x <= toolbar.x + toolbar.width + margin &&
        point.y >= toolbar.y - margin && point.y <= toolbar.y + toolbar.height + margin;
    return near ? 0 : 1;
}

export const shelfDismissDirection = (centre, workAreaCentre) => centre < workAreaCentre ? -1 : 1;
export const shelfSwipeTranslation = (dx, dir, padding = 48) => dx * dir < 0 ? rubberBand(dx, padding) : dx;
// ScreenshotShelfViewBinder's thresholds stay strict.
export const shelfDismisses = (distance, velocity, dir) => distance * dir > 80 || velocity * dir > 0.8;
export const shelfScrollTravel = (delta, unit, inverted) => delta * (unit === 'clutter' ? 10 : 1) * (inverted ? -1 : 1);

// Choose the initial gesture at the pan threshold.
export function shelfGesture(dx, dy, heldMs, threshold) {
    if (Math.hypot(dx, dy) < threshold)
        return null;
    return heldMs >= 300 || Math.abs(dy) > Math.abs(dx) ? 'file' : 'swipe';
}

export function shelfOutsideMonitor(x, y, bounds) {
    return !!bounds && (x < bounds.x || x >= bounds.x + bounds.width ||
        y < bounds.y || y >= bounds.y + bounds.height);
}

export const SHELF_TIMEOUT = 6000;
export const SHELF_MOTION = Object.freeze({x: 234, y: 500, flashIn: 133, flashOut: 217, actions: 500, fade: 300});
const fastOutSlowIn = cubicBezier(0.4, 0, 0.2, 1);
const lerp = (from, to, progress) => from + (to - from) * progress;

// Ages are source milliseconds, before motion/slowdown scaling. X/scale and Y
// deliberately have independent clocks: X finishes while Y is still falling.
export function shelfPreviewFrame(capture, preview, xAge, yAge) {
    const x = fastOutSlowIn(xAge / SHELF_MOTION.x);
    const y = fastOutSlowIn(yAge / SHELF_MOTION.y);
    return {x: lerp(capture.x + capture.width / 2, preview.x + preview.width / 2, x) - preview.width / 2,
        y: lerp(capture.y + capture.height / 2, preview.y + preview.height / 2, y) - preview.height / 2,
        scaleX: lerp(capture.width / preview.width, 1, x),
        scaleY: lerp(capture.height / preview.height, 1, x)};
}

export const shelfActionTranslation = (offset, age) => offset * (1 - fastOutSlowIn(age / SHELF_MOTION.actions));

// Adapted from AOSP ScreenshotAnimationController.kt @67946e08 (Apache-2.0).
export function shelfAdjustedVelocity(velocity, centre, displayCentre) {
    const dir = shelfDismissDirection(centre, displayCentre);
    return dir * Math.max(1.5, (velocity ?? 0) * dir);
}

// AOSP getSwipeDismissAnimation's endX moves the trailing edge fully off screen.
export function shelfDismissalDistance(box, offset, monitor, dir) {
    return (dir < 0 ? monitor.x - box.x2 : monitor.x + monitor.width - box.x1) - offset;
}

export function shelfDismissalFrame(start, end, velocity, elapsedMs) {
    const duration = Math.abs((end - start) / velocity);
    if (elapsedMs >= duration)
        return {translation: end, alpha: 0};
    if (elapsedMs <= 0)
        return {translation: start, alpha: 1};
    const fraction = Math.cos((elapsedMs / duration + 1) * Math.PI) / 2 + 0.5;
    return {translation: lerp(start, end, fraction), alpha: 1 - fraction};
}
const EDITOR_IDS = Object.freeze(['be.alexandervanhee.gradia', 'com.github.PintaProject.Pinta', 'pinta',
    'org.mypaint.MyPaint', 'mypaint', 'org.gnome.Drawing', 'com.github.maoschanz.drawing', 'org.kde.kolourpaint', 'org.gimp.GIMP']);
function isWebBrowser(app) {
    return app?.get_supported_types?.()?.some(type => ['x-scheme-handler/http', 'x-scheme-handler/https'].includes(type)) ||
        (app?.get_categories?.() ?? '').split(';').includes('WebBrowser');
}

export function preferredEditor(lookup, defaultHandler, handlers = () => []) {
    for (const id of EDITOR_IDS) {
        const app = lookup(`${id}.desktop`);
        if (app)
            return app;
    }
    const app = defaultHandler();
    return app && !isWebBrowser(app) ? app : handlers().find(handler => !isWebBrowser(handler)) ?? null;
}

// Edit has nothing to draw with: no app at all, or only an image viewer.
export function viewerOnly(app) {
    return !app || (app.get_categories?.() ?? '').split(';').includes('Viewer');
}

export const OCR_PIXEL_LIMIT = 12_000_000;
// Enlarging blocks the Shell for about 8 ms per megapixel of the result.
const OCR_ENLARGED_LIMIT = 6_000_000;

export function ocrScaleMultiplier(width, height, logicalWidth) {
    if (width * height > OCR_PIXEL_LIMIT)
        return 0;
    return width / logicalWidth < 1.5 && 4 * width * height <= OCR_ENLARGED_LIMIT ? 2 : 1;
}

export function cleanOcrText(text) {
    return text.replace(/[\f\r]/g, '').split('\n').map(line => line.trimEnd())
        // Keep paragraph breaks, but discard punctuation-only OCR artifacts.
        .filter(line => !line || /[\p{L}\p{N}]/u.test(line)).join('\n')
        .replace(/\n{3,}/g, '\n\n').trim();
}

export function parseOcrTsv(tsv, scale, originX, originY) {
    if (!Number.isFinite(scale) || scale <= 0)
        return [];
    const words = [];
    for (const row of tsv.split('\n')) {
        const fields = row.split('\t');
        const text = fields.slice(11).join('\t').trim();
        const [level, , block, par, line, , left, top, width, height, conf] = fields.map(Number);
        if (level !== 5 || !text || !Number.isFinite(conf) || conf < 0 ||
            ![block, par, line, left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0)
            continue;
        words.push({text, x: left / scale + originX, y: top / scale + originY,
            width: width / scale, height: height / scale, block, par, line: `${block}.${par}.${line}`, conf});
    }
    return words;
}

const sameParagraph = (a, b) => a.monitor === b.monitor && a.block === b.block && a.par === b.par;
const sameLine = (a, b) => a.monitor === b.monitor && a.line === b.line;

export function selectWords(words, anchor, focus) {
    if (![anchor, focus].every(index => Number.isInteger(index) && index >= 0 && index < words.length))
        return [];
    return words.slice(Math.min(anchor, focus), Math.max(anchor, focus) + 1);
}

export function wordSelectionRange(words, index, clicks = 1) {
    if (index < 0 || index >= words.length)
        return {anchor: -1, focus: -1};
    const matches = clicks >= 3 ? sameParagraph : sameLine;
    let anchor = index, focus = index;
    if (clicks >= 2) {
        while (anchor > 0 && matches(words[anchor - 1], words[index]))
            anchor--;
        while (focus + 1 < words.length && matches(words[focus + 1], words[index]))
            focus++;
    }
    return {anchor, focus};
}

export function nearestWord(words, x, y, {padding = 4, maxDistance = Infinity, linePreference = false} = {}) {
    const bands = new Map();
    const key = word => `${word.monitor ?? 0}:${word.line}`;
    if (linePreference) {
        for (const word of words) {
            const band = bands.get(key(word)) ?? {top: Infinity, bottom: -Infinity};
            band.top = Math.min(band.top, word.y);
            band.bottom = Math.max(band.bottom, word.y + word.height);
            bands.set(key(word), band);
        }
    }
    const lines = new Set([...bands].filter(([, band]) => y >= band.top && y <= band.bottom).map(([line]) => line));
    let nearest = -1, distance = maxDistance ** 2;
    words.forEach((word, index) => {
        if (lines.size && !lines.has(key(word)))
            return;
        const dx = Math.max(word.x - padding - x, 0, x - word.x - word.width - padding);
        const dy = Math.max(word.y - padding - y, 0, y - word.y - word.height - padding);
        const squared = dx * dx + dy * dy;
        if (squared < distance || nearest < 0 && squared <= distance) {
            nearest = index;
            distance = squared;
        }
    });
    return nearest;
}

export function textSelectionRects(words, padding = 2) {
    const rects = [];
    for (const word of words) {
        let rect = rects.at(-1);
        if (!rect || !sameLine(rect, word)) {
            rect = {...word, y: word.y - padding, height: word.height + padding * 2};
            rects.push(rect);
        } else {
            const right = Math.max(rect.x + rect.width, word.x + word.width);
            const bottom = Math.max(rect.y + rect.height, word.y + word.height + padding);
            rect.x = Math.min(rect.x, word.x);
            rect.y = Math.min(rect.y, word.y - padding);
            rect.width = right - rect.x;
            rect.height = bottom - rect.y;
        }
    }
    return rects;
}

export function assembleOcrText(words) {
    let output = '', previous = null;
    for (const word of words) {
        if (previous)
            output += !sameParagraph(previous, word) ? '\n\n' : sameLine(previous, word) ? ' ' : '\n';
        output += word.text;
        previous = word;
    }
    return cleanOcrText(output);
}

export function textShutterModel({busy = false, error = false, words = 0, selection = false} = {}) {
    return {name: busy ? 'Finding text…' : error ? "Couldn't read text" : !words ? 'No text found'
        : selection ? 'Copy text' : 'Copy all text', enabled: !busy && !error && words > 0,
    icon: busy ? 'view-refresh-symbolic' : 'edit-copy-symbolic'};
}

export function toolbarModel({recording = false, supported = true, canRecord = true,
    canWindow = true, region = 'partial', text = false, textAvailable = false, screenshotOnly = false,
    textBusy = false, textError = false, textWords = 0, textSelection = false} = {}) {
    textAvailable &&= !screenshotOnly;
    text &&= textAvailable && !recording;
    const names = recording ? ['Record window', 'Record selected area', 'Record entire screen']
        : ['Take screenshot of window', 'Take screenshot of selected area', 'Take screenshot of entire screen'];
    return [
        {id: 'settings', name: 'Screen capture settings', enabled: true},
        ...['window', 'partial', 'fullscreen'].map((id, i) => ({id, name: names[i],
            checked: region === id, visible: !text, enabled: id !== 'window' || canWindow && !recording})),
        ...supported ? [{id: 'record', name: 'Record', checked: recording, enabled: canRecord && !screenshotOnly}] : [],
        ...supported || textAvailable ? [{id: 'screenshot', name: 'Screenshot', checked: !recording && !text, enabled: true}] : [],
        ...textAvailable ? [{id: 'text', name: 'Copy text', checked: text, enabled: true,
            shutter: textShutterModel({busy: textBusy, error: textError, words: textWords, selection: textSelection})}] : [],
        {id: 'close', name: 'Close', enabled: true},
    ];
}

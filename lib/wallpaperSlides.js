import GLib from 'gi://GLib';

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

export async function loadSlideshow(file, cancellable = null) {
    const [, contents] = await new Promise((resolve, reject) => file.load_contents_async(
        cancellable, (_file, result) => {
            try {
                resolve(file.load_contents_finish(result));
            } catch (error) {
                reject(error);
            }
        }));
    const background = parseElements(new TextDecoder().decode(contents));
    if (!background)
        return null;

    const starttime = child(background, 'starttime');
    const epoch = GLib.DateTime.new_from_unix_local(0);
    const fields = [
        ['year', epoch.get_year()], ['month', epoch.get_month()], ['day', epoch.get_day_of_month()],
        ['hour', epoch.get_hour()], ['minute', epoch.get_minute()], ['second', epoch.get_second()],
    ].map(([name, fallback]) => Number(value(starttime, name) ?? fallback));
    const [year, month, day, hour, minute, second] = fields;
    if (!fields.every(Number.isInteger) || year < 1 || year > 9999 || day < 1 || day > 31 ||
        month < 1 || month > 12 || !GLib.Date.valid_dmy(day, month, year) || hour < 0 || hour > 23 ||
        minute < 0 || minute > 59 || second < 0 || second > 59)
        return null;
    const start = GLib.DateTime.new_local(...fields)?.to_unix();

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
    return start !== undefined && slides.length && Number.isFinite(totalDuration)
        ? {start, slides, totalDuration} : null;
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
    return {image, from, progress: 1 - remaining / duration,
        endsAt: unixSeconds + remaining, dark: isDarkImage(image)};
}

export function nextChange(show, unixSeconds, key) {
    const {index, remaining} = positionAt(show, unixSeconds);
    const valueAt = i => key === 'dark' ? isDarkImage(show.slides[i].image) : show.slides[i].image;
    const current = valueAt(index);
    let boundary = unixSeconds + remaining;
    for (let offset = 1; offset < show.slides.length; offset++) {
        const next = (index + offset) % show.slides.length;
        if (valueAt(next) !== current)
            return boundary;
        boundary += show.slides[next].duration;
    }
    return null;
}

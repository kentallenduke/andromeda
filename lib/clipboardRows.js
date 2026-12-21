import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const MAX_LINK_DETAIL = 4096;
const HTTP_AUTHORITY = /^(https?:\/\/)([^/?#]+)/iu;
const MAX_NUMBERED_ITEMS = 6;
const IMAGE_TYPES = {'image/svg+xml': 'SVG', 'image/x-icon': 'ICO', 'image/vnd.microsoft.icon': 'ICO'};

// Clutter keysyms and modifier bits, kept here so the helpers can run without Shell typelibs.
const KEY_1 = 0x0031, KEY_9 = 0x0039, KEY_KP_1 = 0xffb1, KEY_KP_9 = 0xffb9;
const CONTROL_MASK = 1 << 2, MOD1_MASK = 1 << 3, MOD4_MASK = 1 << 6, SUPER_MASK = 1 << 26;
// Mutter's native backend stores the evdev code plus 8 as Clutter's hardware keycode.
export const NUMBER_ROW_FIRST_KEYCODE = 10;

export function clipboardLink(text) {
    if (typeof text !== 'string')
        return null;
    const address = text.trim();
    // GLib normalizes paths and percent escapes, so keep the original suffix for display.
    const match = HTTP_AUTHORITY.exec(address);
    if (!match || /[\s\p{Cc}]/u.test(address))
        return null;
    const [origin, , authority] = match;
    if (authority.includes('\\'))
        return null;
    const path = address.slice(origin.length);
    const long = path.length > MAX_LINK_DETAIL;
    try {
        const uri = GLib.Uri.parse(origin, GLib.UriFlags.ENCODED);
        const hostname = uri.get_host();
        const [ipv6] = /^\[[^\]]+\]/u.exec(authority.slice(authority.lastIndexOf('@') + 1)) ?? [];
        if (!hostname || (!ipv6 && /[\s%:/?#@[\]\\<>"^`{|}\p{Cc}]/u.test(hostname)))
            return null;
        const port = uri.get_port();
        const defaultPort = uri.get_scheme() === 'https' ? 443 : 80;
        const host = ipv6 ?? hostname;
        return {host: port === -1 || port === defaultPort ? host : `${host}:${port}`,
            path: long ? `${path.slice(0, MAX_LINK_DETAIL - 1).replace(/[\uD800-\uDBFF]$/u, '')}…` : path === '/' ? '' : path};
    } catch {
        return null;
    }
}

function withoutUserInfo(text) {
    const address = text.trim();
    const match = HTTP_AUTHORITY.exec(address);
    if (!match || /\s/u.test(address))
        return text;
    const [origin, scheme, authority] = match;
    const at = authority.lastIndexOf('@');
    return at < 0 ? text : `${scheme}${authority.slice(at + 1)}${address.slice(origin.length)}`;
}

function fileName(file) {
    try {
        return file.get_basename();
    } catch {
        // GJS cannot convert a non-UTF-8 native filename, but Gio can display its escaped URI.
        return file.get_parse_name().split('/').at(-1);
    }
}

export function clipboardRowText(item, {size = null, missing = false, textPreview = null, revealed = false} = {}) {
    if (item.sensitive) {
        if (!revealed)
            return {kind: 'secret', title: '●●●●●●●●', detail: 'Password'};
        const title = textPreview ? textPreview(item.text) : item.preview ?? item.text;
        return {kind: 'secret', title, detail: 'Password'};
    }
    if (item.type === 'text') {
        const link = clipboardLink(item.text);
        if (link)
            return {kind: 'link', title: link.host, detail: link.path};
        const text = withoutUserInfo(item.text);
        const title = textPreview ? textPreview(text) : text === item.text ? item.preview ?? text : text;
        return {kind: 'text', title, detail: ''};
    }
    if (item.type === 'image') {
        let detail = '';
        if (size === false) {
            const mime = item.mime.split(';', 1)[0].trim().toLowerCase();
            detail = IMAGE_TYPES[mime] ?? mime.split('/')[1].toUpperCase();
        } else if (size !== null) {
            detail = `${size.width} × ${size.height}`;
        }
        return {kind: 'image', title: 'Image', detail};
    }

    const [first, ...others] = item.uris;
    const count = item.uris.length;
    const file = Gio.File.new_for_uri(first);
    const name = fileName(file);
    const kind = count === 1 ? 'file' : 'files';
    const title = count === 1 ? name : `${name} and ${count - 1} more`;
    if (missing)
        return {kind, title, detail: 'Missing'};

    const parent = file.get_parent();
    let folder = '';
    if (parent && others.every(uri => Gio.File.new_for_uri(uri).get_parent()?.equal(parent)))
        folder = parent.equal(Gio.File.new_for_path(GLib.get_home_dir())) ? 'Home' : fileName(parent);
    const detail = count === 1
        ? (folder ? `File · ${folder}` : 'File')
        : (folder ? `${count} files · ${folder}` : `${count} files`);
    return {kind, title, detail};
}

function newestItem(pins, recent, newestHash) {
    return pins.find(item => item.hash === newestHash) ?? recent.find(item => item.hash === newestHash);
}

export function clipboardNumbers(pins, recent, newestHash) {
    const newest = newestItem(pins, recent, newestHash);
    const order = newest ? [newest] : [];
    const labels = new Map();
    for (const item of recent) {
        if (order.length === MAX_NUMBERED_ITEMS)
            break;
        if (item.hash === newestHash)
            continue;
        order.push(item);
        labels.set(item, String(order.length));
    }
    return {order, labels};
}

export function clipboardNumberKey(symbol, keycode, state) {
    if (state & (CONTROL_MASK | MOD1_MASK | MOD4_MASK | SUPER_MASK))
        return 0;
    if (symbol >= KEY_1 && symbol <= KEY_9)
        return symbol - KEY_1 + 1;
    if (symbol >= KEY_KP_1 && symbol <= KEY_KP_9)
        return symbol - KEY_KP_1 + 1;
    const number = keycode - NUMBER_ROW_FIRST_KEYCODE + 1;
    return number >= 1 && number <= 9 ? number : 0;
}

export function clipboardInitialItem(pins, recent, newestHash) {
    return newestItem(pins, recent, newestHash) ?? recent[0] ?? pins[0] ?? null;
}

export function clipboardSelectionAfter(before, after, hash) {
    if (after.includes(hash))
        return hash;
    return after[Math.min(before.indexOf(hash), after.length - 1)] ?? null;
}

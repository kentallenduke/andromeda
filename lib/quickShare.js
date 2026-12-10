import GLib from 'gi://GLib';

// [Visibility value, accessible title, segment label]
export const SHARE_VISIBILITIES = [
    ['everyone', 'Everyone', 'Everyone'],
    ['everyone-temporary', 'Everyone for 10 minutes', '10 min'],
    ['hidden', 'Hidden', 'Hidden'],
];
const PAGE_TEXT = {
    'everyone': ['Visible to everyone nearby', 'Anyone nearby can send you files'],
    'everyone-temporary': ['Visible to everyone for 10 minutes', 'Then this computer goes back to hidden'],
    'hidden': ['Hidden from nearby devices', 'You can still send files to nearby devices'],
};
const WIFI_ONLY_NOTICES = {
    'no-le': "This computer's Bluetooth doesn't support Bluetooth Low Energy. Swoop Share works over Wi-Fi only.",
    'no-extended': "This computer's Bluetooth is too old for Swoop Share. Swoop Share works over Wi-Fi only.",
    none: 'This computer has no Bluetooth. Swoop Share works over Wi-Fi only.',
    off: 'Bluetooth is off. Swoop Share works over Wi-Fi only.',
};

export function quickShareWifiOnlyNotice(bluetoothSupport) {
    return Object.hasOwn(WIFI_ONLY_NOTICES, bluetoothSupport) ? WIFI_ONLY_NOTICES[bluetoothSupport] : '';
}

export function quickShareTile({visibility = 'hidden', error = false} = {}) {
    const checked = ['everyone', 'everyone-temporary'].includes(visibility);
    return {title: 'Swoop Share', checked, subtitle: error ? 'Unavailable'
        : visibility === 'everyone-temporary' ? 'Everyone · 10 min' : checked ? 'Everyone' : 'Off'};
}

// hostnamed's Chassis picks the device card's icon file; other kinds keep the Quick Share icon.
export function quickShareDeviceIcon(chassis) {
    if (['laptop', 'convertible'].includes(chassis))
        return 'andromeda-laptop-symbolic';
    if (chassis === 'tablet')
        return 'andromeda-tablet-symbolic';
    return chassis === 'desktop' ? 'andromeda-desktop-symbolic' : null;
}

// Detail page: device card, one segment per visibility, and its explanation.
export function quickSharePage({visibility = 'hidden', deviceName = '', error = false, bluetoothSupport} = {}) {
    const current = Object.hasOwn(PAGE_TEXT, visibility) ? visibility : 'hidden';
    const [status, helper] = PAGE_TEXT[current];
    return {name: deviceName || 'This computer', status: error ? 'Swoop Share is unavailable' : status, helper,
        notice: quickShareWifiOnlyNotice(bluetoothSupport),
        segments: SHARE_VISIBILITIES.map(([id, title, label]) => ({id, title, label, checked: id === current}))};
}

export function quickShareSelection(output) {
    try {
        const value = JSON.parse(output);
        if (!value || !Array.isArray(value.paths) || !value.paths.length || value.paths.length > 1000 ||
            !value.paths.every(path => typeof path === 'string' && GLib.path_is_absolute(path) && !path.includes('\0')) ||
            !Number.isSafeInteger(value.size) || value.size < 0)
            return null;
        if (value.files !== undefined && (!Array.isArray(value.files) || !value.files.length ||
            value.files.length > 1000 || !value.files.every(path =>
                typeof path === 'string' && GLib.path_is_absolute(path) && !path.includes('\0'))))
            return null;
        return value.files ? {paths: value.paths, size: value.size, files: value.files} :
            {paths: value.paths, size: value.size};
    } catch {
        return null;
    }
}

export function quickShareTextSelection(text) {
    const trimmed = text?.trim();
    if (!trimmed)
        return null;
    const isUrl = /^https?:\/\//i.test(trimmed) && !/\s/.test(trimmed) && Boolean(httpUri(trimmed)?.get_host());
    return {text, isUrl, size: new TextEncoder().encode(text).length};
}

export function quickShareSummary({text: copiedText, isUrl, paths, size, files}) {
    if (copiedText !== undefined)
        return {text: isUrl ? 'Copied link' : 'Copied text', suffix: ` · ${sizeText(size)}`};
    const text = files ? `Sending ${files.length} ${files.length === 1 ? 'file' : 'files'}` :
        paths.length === 1 ? GLib.path_get_basename(paths[0]).replace(/[\r\n]/g, ' ') : `${paths.length} files`;
    return {text, suffix: ` · ${sizeText(size)}`};
}

const types = {
    phone: ['phone-symbolic', 'Phone', 0],
    tablet: ['tablet-symbolic', 'Tablet', 1],
    laptop: ['computer-symbolic', 'Computer', 2],
};

export function updateQuickShareDevices(devices, path, device = null) {
    if (!/^\/org\/gnome\/Andromeda\/Connect\/nearby\/[^/]+$/.test(path))
        return devices;
    if (!device)
        return devices.filter(item => item.path !== path);
    if (typeof device.id !== 'string' || !device.id || typeof device.name !== 'string')
        return devices;
    // Old connectd versions used a separate desktop type.
    const type = device.type === 'desktop' ? 'laptop' : device.type;
    const [icon, typeLabel, rank] = Object.hasOwn(types, type) ? types[type] : ['computer-symbolic', 'Device', 3];
    const protocol = device.protocol === 'localsend' ? 'localsend' : 'quick-share';
    const next = {path, id: device.id, name: device.name, icon, typeLabel, rank, protocol, endpointKey: device.endpointKey};
    const previous = devices.findIndex(item => item.path === path);
    if (previous < 0 && devices.length >= 32)
        return devices;
    const updated = [...devices];
    updated[previous < 0 ? updated.length : previous] = next;
    return updated.sort((a, b) => a.rank - b.rank ||
        Number(a.protocol === 'localsend') - Number(b.protocol === 'localsend') || a.name.localeCompare(b.name));
}

export const QUICK_SHARE_HINT = 'Make sure the other device is on the same Wi-Fi or network and has Quick Share open and visible to everyone.';
export const QUICK_SHARE_COMPUTER_HINT = 'Computers need Quick Share open, for example Packet or Quick Share for Windows.';

export function quickShareTimeLeft(elapsed, done, total) {
    if (elapsed < 3 || !(done > 0 && done < total))
        return '';
    const seconds = Math.ceil(elapsed * (total - done) / done);
    const [amount, unit] = seconds >= 3600 ? [Math.ceil(seconds / 3600), 'hour'] :
        seconds >= 60 ? [Math.ceil(seconds / 60), 'minute'] : [seconds, 'second'];
    return `About ${amount} ${unit}${amount === 1 ? '' : 's'} left`;
}

export function quickSharePercent(done = 0, total = 0) {
    return Math.max(0, Math.min(100, Math.floor(100 * done / (total || 1))));
}

export function quickShareDialogState(state = 'discovering', device = '', info = {}) {
    const terminal = !['discovering', 'connecting', 'waiting', 'transferring'].includes(state);
    const percent = quickSharePercent(info.done ?? 0, info.total);
    const searching = info.discovering !== false;
    const localSend = info.protocol === 'localsend';
    const detail = state === 'waiting' ? `Waiting for ${device} to accept…` : '';
    const failure = "Couldn't send. Try again.";
    const errors = {'pin-required': `Turn off the PIN in LocalSend on ${device}`,
        busy: `${device} is busy with another transfer`, 'text-too-long': 'This text is too long to send'};
    const messages = {discovering: searching ? 'Looking for nearby devices…' : 'No nearby devices found',
        connecting: info.linked ? `Sending to ${device}…` : `Connecting to ${device}…`,
        waiting: localSend ? detail : `Confirm the code appears on ${device}`, transferring: `Sending… ${percent}%`,
        done: `Sent to ${device}`, declined: `${device} declined`, 'timed-out': `${device} didn't answer`,
        'no-space': `${device} doesn't have enough space`, failed: Object.hasOwn(errors, info.error) ? errors[info.error] : failure};
    const message = Object.hasOwn(messages, state) ? messages[state] : failure;
    const notification = ['done', 'declined', 'timed-out', 'failed'].includes(state) ? message : failure;
    return {message, notification: terminal ? notification : null,
        detail,
        pin: state === 'waiting' && !localSend ? info.pin ?? '' : '',
        percent,
        progress: state === 'transferring' ? percent / 100 : null,
        spinner: state === 'discovering' ? searching : ['connecting', 'waiting'].includes(state),
        devices: state === 'discovering', terminal, success: state === 'done', button: terminal ? 'Done' : 'End Swoop Share'};
}

function sizeText(bytes = 0) {
    const unit = bytes >= 1e9 ? 'GB' : bytes >= 1e6 ? 'MB' : bytes >= 1e3 ? 'KB' : 'B';
    const size = bytes / ({GB: 1e9, MB: 1e6, KB: 1e3, B: 1}[unit]);
    return `${Number(size.toFixed(size < 10 && unit !== 'B' ? 1 : 0))} ${unit}`;
}

function httpUri(text) {
    try {
        const uri = GLib.Uri.parse(text, GLib.UriFlags.NONE);
        const scheme = uri.get_scheme()?.toLowerCase();
        return scheme === 'http' || scheme === 'https' ? uri : null;
    } catch {
        return null;
    }
}

export function canOpenQuickShareLink(text) {
    return Boolean(httpUri(text));
}

export function canOpenQuickShareFile(contentType = '') {
    return ['image/', 'video/', 'audio/'].some(prefix => contentType.startsWith(prefix)) ||
        contentType === 'application/pdf' || contentType === 'text/plain';
}

const RECEIVE_KINDS = {
    photo: ['Photo received', 'the photo', 'image-x-generic-symbolic'],
    video: ['Video received', 'the video', 'video-x-generic-symbolic'],
    audio: ['File received', 'the file', 'audio-x-generic-symbolic'],
    pdf: ['File received', 'the file', 'application-pdf-symbolic'],
    document: ['File received', 'the file', 'x-office-document-symbolic'],
    file: ['File received', 'the file', 'text-x-generic-symbolic'],
    url: ['Link received', 'the link', 'insert-link-symbolic'],
    text: ['Text received', 'the text', 'insert-text-symbolic'],
};

function receiveKind(kind, contentType) {
    if (kind === 'url' || kind === 'text')
        return kind;
    if (contentType.startsWith('image/'))
        return 'photo';
    if (contentType.startsWith('video/'))
        return 'video';
    if (contentType.startsWith('audio/'))
        return 'audio';
    if (contentType === 'application/pdf')
        return 'pdf';
    if (/^(text\/|application\/(msword|rtf|vnd\.(oasis\.opendocument|openxmlformats|ms-)))/.test(contentType))
        return 'document';
    return 'file';
}

export function quickShareFileGlyph(count, contentType) {
    return RECEIVE_KINDS[receiveKind('files', count > 1 ? '' : contentType)][2];
}

export function quickShareTextGlyph(isUrl) {
    return RECEIVE_KINDS[isUrl ? 'url' : 'text'][2];
}

export function quickShareReceiveSummary({kind, files = [], totalSize = 0}, contentType) {
    const count = kind === 'text' || kind === 'url' ? 0 : files.length;
    const glyph = RECEIVE_KINDS[receiveKind(kind, count > 1 ? '' : contentType)][2];
    const text = count === 1 ? (files[0].name || 'File').replace(/[\r\n]/g, ' ') : count > 1 ? `${count} files`
        : kind === 'text' ? 'Text' : kind === 'url' ? 'Link' : 'File';
    return {text, suffix: ` · ${sizeText(totalSize)}`, glyph, count};
}

export function quickShareReceiveProgress({done = 0, total, totalSize = 0}) {
    total = total ?? totalSize;
    return {done: Math.max(0, Math.min(total, done)), total};
}

export function quickShareReceiveLink(elapsed, done, total, medium) {
    const link = medium === 'localsend' ? 'LocalSend' : medium === 'bluetooth' ? 'Bluetooth'
        : ['wifi-lan', 'wifi-hotspot', 'wifi-direct'].includes(medium) ? 'Wi-Fi' : '';
    return [quickShareTimeLeft(elapsed, done, total), link].filter(Boolean).join(' · ');
}

export function quickShareHasThumbnail(contentType) {
    return contentType.startsWith('image/') || contentType.startsWith('video/');
}

export function quickShareNotification(transfer, state, contentType = '', {accepted = false, userCanceled = false} = {}) {
    const {deviceName = 'Unknown device', kind = 'files', files = [], pin = '', trusted = false, linked = false} = transfer;
    if (state === 'declined' || userCanceled)
        return null;
    if (state === 'offer' && trusted)
        state = 'transferring';
    const count = kind === 'files' ? (state === 'done' ? transfer.paths?.length || files.length : files.length) : 0;
    const [received, failed, gicon] = RECEIVE_KINDS[receiveKind(kind, count > 1 ? '' : contentType)];
    const content = {chip: null, progress: null, tile: {gicon, thumbnail: false, count}, badge: null};
    if (state === 'offer' || state === 'transferring') {
        const {text, suffix} = quickShareReceiveSummary(transfer, contentType);
        const body = text + suffix;
        content.bodyParts = {text, suffix};
        if (state === 'offer') {
            content.chip = {label: 'Code', value: pin, hint: count === 1 ? 'Matches your phone?' : ''};
            const actions = [['decline', 'Decline']];
            if (linked)
                actions.push(['always-accept', 'Always accept', false, `Always accept files from ${deviceName}`]);
            actions.push(['accept', 'Accept', true]);
            return {title: `${deviceName} wants to share`, body, content, actions};
        }
        const {done, total} = quickShareReceiveProgress(transfer);
        content.progress = done / (total || 1);
        return {title: `Receiving from ${deviceName}`, body, content, actions: [['cancel', 'Cancel']]};
    }
    if (state === 'done') {
        let actions;
        if (kind === 'files') {
            actions = count > 1 ? [['show', 'Show in Files', true]] : [['show', 'Show in Files']];
            if (transfer.paths?.length === 1 && canOpenQuickShareFile(contentType))
                actions.push(['open', 'Open', true]);
        } else {
            actions = kind === 'url' && canOpenQuickShareLink(transfer.text)
                ? [['copy', 'Copy'], ['link', 'Open link', true]] : [['copy', 'Copy', true]];
        }
        return {title: count > 1 ? `${count} files received` : received,
            body: `From ${deviceName}${kind === 'files' ? ' · in Swoop Share' : ''}`, content, actions};
    }
    const causes = {
        failed: transfer.error === 'unsupported' ? `${deviceName} sent something that can't be received on a computer.`
            : `The connection to ${deviceName} was lost.`,
        'timed-out': accepted || trusted ? `The transfer from ${deviceName} stalled.` : 'No answer within a minute.',
        'no-space': 'Not enough space for Swoop Share files.',
        canceled: `${deviceName} canceled.`,
    };
    return {title: `Couldn't receive ${count > 1 ? 'the files' : failed}`,
        body: causes[state] ?? causes.failed, content: {...content, tile: null, badge: 'error'}, actions: []};
}

export function nearbySharingChip() {
    return {label: 'Device nearby', confirm: 'Visible for 10 min',
        accessibleName: 'Swoop Share: a nearby device is sharing. Activate to become visible for 10 minutes',
        confirmName: 'Swoop Share: visible for 10 minutes. Activate to open Swoop Share settings'};
}

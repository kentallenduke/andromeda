export const FIRMWARE_DBUS = 'org.freedesktop.fwupd';
export const FIRMWARE_PATH = '/';
export const FIRMWARE_FEATURE_FLAGS = 16 | 128 | 512; // REQUESTS | REQUESTS_NON_GENERIC | SHOW_PROBLEMS
export const FIRMWARE_CATALOG_INTERVAL = 24 * 60 * 60;

export function firmwareDailyDue(now, lastCheck) {
    return !lastCheck || lastCheck > now ? now : lastCheck + FIRMWARE_CATALOG_INTERVAL;
}

// Unpacking a dictionary can round uint64 fields and log a GJS warning.
export function firmwareReplyRows(reply, fields) {
    const rows = reply.get_child_value(0);
    return Array.from({length: rows.n_children()}, (_, index) => {
        const row = rows.get_child_value(index);
        const result = {};
        for (const field of fields) {
            const value = row.lookup_value(field, null);
            switch (value?.get_type_string()) {
            case 't':
                result[field] = value.print(false);
                break;
            case 'as':
                result[field] = value.get_strv();
                break;
            case 's':
            case 'u':
            case 'b':
                result[field] = value.unpack();
                break;
            }
        }
        return result;
    });
}

export const FIRMWARE_TEXT = {
    title: 'Firmware updates',
    introduction: 'Updates come from the makers of your devices.',
    checkNow: 'Check Now',
    checking: 'Checking…',
    checkFailed: "Couldn't check for updates",
    updatesAvailable: 'Updates available',
    critical: 'Critical',
    update: 'Update',
    upToDate: 'Up to date',
    thisComputer: 'This computer',
    systemFirmware: 'System firmware',
    systemFirmwareDescription: 'BIOS, storage and Secure Boot updates are in Software',
    openSoftware: 'Open Software',
    noSupportedDevices: 'No supported devices',
    connectDevice: 'Connect a device to check it. Not every maker offers firmware updates for Linux.',
    cancel: 'Cancel',
    updating: "Don't unplug it or turn off your computer.",
    waitingForDevice: 'Waiting for your device…',
    installed: 'Update installed',
    done: 'Done',
    installFailed: "The update didn't finish",
    copyDetails: 'Copy details',
    close: 'Close',
    tryAgain: 'Try again',
    waitForUpdate: 'Wait for the update to finish',
    updatingFirmware: 'Updating firmware',
    deviceUnavailable: 'Device is unavailable',
    updateUnavailable: 'No upgrade is available for this device',
    notificationSource: 'Devices',
    viewUpdate: 'View update',
};

const INTERNAL = 1n;
const UPDATABLE = 2n;
const SUPPORTED = 32n;
const NEEDS_REBOOT = 256n;
const NEEDS_SHUTDOWN = 131072n;
const USABLE_DURING_UPDATE = 536870912n;
const SYSTEM_POWER_TOO_LOW = 1n;
const POWER_TOO_LOW = 4n;
const REQUIRE_AC_POWER = 16n;
const UPDATE_IN_PROGRESS = 512n;
const CRITICAL = 4;
const REMOTE_DOWNLOAD = 1;
const REMOTE_ENABLED = 1n;
const REQUEST_POST = 1;
const REPLUG_REQUESTS = new Set([
    'org.freedesktop.fwupd.request.remove-replug',
    'org.freedesktop.fwupd.replug-install',
    'org.freedesktop.fwupd.replug-power',
]);

const GNOME_SOFTWARE_CRITICAL_TITLES = [
    'Critical Updates Ready to Install',
    'Critical Updates Available to Download',
];

// libfwupd's 64-bit flags lose their low bits as a JS Number, so ask for each flag a rule uses.
export function firmwareExactFlags(hasDeviceFlag) {
    return [INTERNAL, UPDATABLE, SUPPORTED, NEEDS_REBOOT, NEEDS_SHUTDOWN, USABLE_DURING_UPDATE]
        .reduce((flags, flag) => hasDeviceFlag(Number(flag)) ? flags | flag : flags, 0n);
}

// Accept an exact bigint or decimal string as well as safe D-Bus numbers.
function hasFlag(value, flag) {
    return BigInt(value ?? 0) / flag % 2n === 1n;
}

export function firmwareDeviceSupported({DeviceId, Name, Flags, Problems}) {
    return Boolean(DeviceId?.trim() && Name?.trim()) &&
        !hasFlag(Flags, INTERNAL) && !hasFlag(Flags, NEEDS_REBOOT) && !hasFlag(Flags, NEEDS_SHUTDOWN) &&
        hasFlag(Flags, SUPPORTED) && (hasFlag(Flags, UPDATABLE) || BigInt(Problems ?? 0) !== 0n);
}

export function isNoFirmwareUpgradesError(name) {
    return name === `${FIRMWARE_DBUS}.NothingToDo` || name === `${FIRMWARE_DBUS}.NotSupported`;
}

export function firstFirmwareUpgrade(releases) {
    return releases[0] ?? null;
}

export function isCriticalFirmwareUpdate({release}) {
    return release?.Urgency === CRITICAL;
}

// An update pairs the plain fwupd device and release dictionaries.
export function sortFirmwareUpdates(updates) {
    return [...updates].sort((a, b) => Number(isCriticalFirmwareUpdate(b)) - Number(isCriticalFirmwareUpdate(a)) ||
        a.device.Name.localeCompare(b.device.Name));
}

export function firmwareAboutSubtitle(deviceCount, updates, state = 'ready') {
    if (state === 'checking')
        return FIRMWARE_TEXT.checking;
    if (state === 'failed')
        return FIRMWARE_TEXT.checkFailed;
    if (!deviceCount)
        return FIRMWARE_TEXT.noSupportedDevices;
    const critical = updates.filter(isCriticalFirmwareUpdate);
    if (critical.length === 1)
        return `1 critical update for ${critical[0].device.Name}`;
    if (critical.length > 1)
        return `${critical.length} critical updates`;
    if (updates.length === 1)
        return '1 update available';
    if (updates.length > 1)
        return `${updates.length} updates available`;
    return FIRMWARE_TEXT.upToDate;
}

export function firmwareCheckedText(time) {
    return time ? `Checked ${time}` : '';
}

export function firmwareCheckTime(date, today, clockFormat) {
    const clock = date.format(clockFormat);
    const day = date.format('%F');
    if (day === today.format('%F'))
        return `today at ${clock}`;
    if (day === today.add_days(-1).format('%F'))
        return `yesterday at ${clock}`;
    return `${date.format('%x')} at ${clock}`;
}

export function firmwareDeviceIcon({Icon}, hasIcon = () => true) {
    return Icon?.find(name => name && hasIcon(name)) || 'media-removable-symbolic';
}

function versionText(current, next) {
    return current && next ? `${current} → ${next}` : current || next || '';
}

export function firmwareDeviceSubtitle({Vendor, Version}, release = null, isolate = false) {
    const versions = versionText(Version, release?.Version);
    return [Vendor, isolate && versions ? `\u2066${versions}\u2069` : versions].filter(Boolean).join(' · ');
}

export function firmwareReleaseTitle({Version}) {
    return Version ? `What's new in ${Version}` : '';
}

const NOTE_ENTITIES = {amp: '&', apos: "'", gt: '>', lt: '<', nbsp: '\u00a0', quot: '"'};

function decodeNoteEntities(text) {
    return text.replace(/&(#(?:[0-9]+|x[0-9a-f]+)|amp|apos|gt|lt|nbsp|quot);/gi, (entity, value) => {
        if (value[0] !== '#')
            return NOTE_ENTITIES[value] ?? entity;
        const code = value[1].toLowerCase() === 'x' ? parseInt(value.slice(2), 16) : Number(value.slice(1));
        return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : entity;
    });
}

export function firmwareReleaseNotes({Description = ''}) {
    const lines = [];
    const lists = [];
    let text = '';
    let bullet = '';
    const flush = () => {
        const line = decodeNoteEntities(text).replace(/[\t\r\n ]+/g, ' ').trim();
        if (line) {
            lines.push(`${bullet || '  '.repeat(lists.length)}${line}`);
            bullet = '';
        }
        text = '';
    };
    const paragraph = () => {
        flush();
        if (!lists.length && lines.length && lines.at(-1) !== '')
            lines.push('');
    };
    // Tokenize before decoding so escaped angle brackets stay literal text.
    const tokens = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\/?[a-z][\w:-]*(?:[^<>"']|"[^"]*"|'[^']*')*>|[^<]+|</gi;
    for (const [token] of Description.matchAll(tokens)) {
        if (token.startsWith('<![CDATA[')) {
            text += token.slice(9, -3).replaceAll('&', '&amp;');
            continue;
        }
        if (token.startsWith('<!--'))
            continue;
        const tag = /^<(\/?[a-z]+)(?=[\s/>])/i.exec(token)?.[1].toLowerCase();
        switch (tag) {
        case 'p':
        case '/p':
            paragraph();
            break;
        case 'ul':
        case 'ol':
            flush();
            lists.push({tag, next: 1});
            break;
        case '/ul':
        case '/ol':
            flush();
            lists.pop();
            bullet = '';
            paragraph();
            break;
        case 'li': {
            flush();
            const list = lists.at(-1);
            const marker = list?.tag === 'ol' ? `${list.next++}.` : '•';
            bullet = `${'  '.repeat(Math.max(0, lists.length - 1))}${marker} `;
            break;
        }
        case '/li':
            flush();
            bullet = '';
            break;
        default:
            if (!token.startsWith('<') || token === '<')
                text += token;
        }
    }
    flush();
    return lines.join('\n').trimEnd();
}

export function firmwareSystemPowerTooLow(devices) {
    return devices.some(({Problems}) => hasFlag(Problems, SYSTEM_POWER_TOO_LOW));
}

export function firmwareDeviceUpdateInProgress({Problems}) {
    return hasFlag(Problems, UPDATE_IN_PROGRESS);
}

export function firmwareSystemBatteryText(threshold) {
    return `Plug in your computer to install updates. The battery needs to be above ${threshold}%.`;
}

const REQUIRE_AC_TEXT = 'Plug in your computer to install this update.';
const BLOCKED_TEXT = "Can't be updated right now.";

export function firmwareDeviceProblemReason({Problems}) {
    if (BigInt(Problems ?? 0) <= SYSTEM_POWER_TOO_LOW)
        return '';
    if (hasFlag(Problems, POWER_TOO_LOW))
        return 'power-too-low';
    if (hasFlag(Problems, REQUIRE_AC_POWER))
        return 'require-ac-power';
    return 'blocked';
}

export function firmwareDeviceProblemText(device) {
    const reason = firmwareDeviceProblemReason(device);
    const {BatteryThreshold} = device;
    if (!reason)
        return '';
    if (reason === 'power-too-low' && Number.isInteger(BatteryThreshold) && BatteryThreshold >= 0 && BatteryThreshold <= 100)
        return `Charge this device to ${BatteryThreshold}% or more first.`;
    if (reason === 'require-ac-power')
        return REQUIRE_AC_TEXT;
    return BLOCKED_TEXT;
}

export function firmwareOfflineText(time) {
    return time ? `You're offline. This list is from ${time}.` : "You're offline.";
}

export function firmwareDownloadRemoteEnabled({Type, Flags, Enabled}) {
    return Type === REMOTE_DOWNLOAD && (Flags === undefined ? Enabled : hasFlag(Flags, REMOTE_ENABLED));
}

export function firmwareCatalogNeedsRefresh(remotes, now, {online, metered}) {
    return online && !metered && remotes.some(remote => {
        if (!firmwareDownloadRemoteEnabled(remote))
            return false;
        const age = now - Number(remote.ModificationTime ?? 0);
        return age < 0 || age > FIRMWARE_CATALOG_INTERVAL;
    });
}

export function firmwareConfirmText({Name, Flags}) {
    return {
        title: `Update ${Name}?`,
        body: hasFlag(Flags, USABLE_DURING_UPDATE)
            ? 'You can keep using it during the update. Keep it plugged in and your computer on.'
            : 'It stops working until the update finishes. Keep it plugged in and your computer on.',
    };
}

export function firmwareUpdatingTitle({Name}) {
    return `Updating ${Name}`;
}

const STATUS_LABELS = {
    4: 'Restarting the device',
    5: 'Installing',
    6: 'Checking',
    8: 'Downloading',
    10: 'Installing',
    11: 'Waiting for permission',
    14: FIRMWARE_TEXT.waitingForDevice,
};

export function firmwareProgress(status, percentage, previous = null) {
    const label = STATUS_LABELS[status] ?? STATUS_LABELS[5];
    const last = previous?.label === label ? previous.maximum : 0;
    const known = percentage > 0 && percentage <= 100;
    const maximum = known ? Math.max(percentage, last) : last;
    return {label, percentage: known ? maximum : null, maximum};
}

export function firmwareProgressText(percentage) {
    return percentage === null ? '' : `${percentage}%`;
}

export function firmwareReconnectRequest({AppstreamId}) {
    return REPLUG_REQUESTS.has(AppstreamId);
}

export function firmwareReconnectText({DeviceId, Name}, request) {
    if (request.DeviceId !== DeviceId || request.RequestKind === REQUEST_POST)
        return null;
    if (firmwareReconnectRequest(request)) {
        return {title: 'Reconnect your device',
            body: `Unplug ${Name}, then plug it back in to finish the update.`};
    }
    return {title: 'Your device needs you', body: request.UpdateMessage ?? ''};
}

export function firmwareInstalledText({DeviceId, Name}, {Version}, request = null) {
    const post = request && request.DeviceId === DeviceId && request.RequestKind === REQUEST_POST;
    return {title: FIRMWARE_TEXT.installed,
        body: (post && request.UpdateMessage) || (Version ? `${Name} now has version ${Version}.` : '')};
}

export function firmwareFailureText(reason, device, systemThreshold) {
    switch (reason) {
    case 'offline':
        return 'Check your connection and try again.';
    case 'system-power-too-low':
        return firmwareSystemBatteryText(systemThreshold);
    case 'power-too-low':
        return firmwareDeviceProblemText({...device, Problems: POWER_TOO_LOW});
    case 'require-ac-power':
        return REQUIRE_AC_TEXT;
    case 'blocked':
        return BLOCKED_TEXT;
    default:
        return 'Unplug the device, plug it back in and try again.';
    }
}

export function firmwareFailureDetails({Name, Version}, release, error) {
    return [Name, versionText(Version, release.Version), error].filter(Boolean).join('\n');
}

function notificationKey({device, release}) {
    return `${release.AppstreamId || device.DeviceId}:${release.Version}`;
}

export function gnomeSoftwareHasCriticalFirmwareNotice(notifications, translate = (_domain, text) => text) {
    const titles = GNOME_SOFTWARE_CRITICAL_TITLES.map(title => translate('gnome-software', title));
    return notifications.some(({appId, id, title}) => appId === 'org.gnome.Software' &&
        id === 'updates-available' && titles.includes(title));
}

export function firmwareNotificationDecision(updates, notified, softwareNotice) {
    const critical = updates.filter(isCriticalFirmwareUpdate);
    const seen = new Set(notified);
    const pending = softwareNotice ? [] : critical.filter(update => !seen.has(notificationKey(update)));
    return {pending, withdraw: !critical.length};
}

export function rememberFirmwareUpdates(notified, announced) {
    return [...new Set([...notified, ...announced.map(notificationKey)])].slice(-50);
}

export function firmwareNotificationText(updates) {
    if (updates.length === 1) {
        const [{device, release}] = updates;
        return {title: 'Critical firmware update', body: `Version ${release.Version} is available for your ${device.Name}.`};
    }
    return {title: 'Critical firmware updates', body: `Updates are available for ${updates.length} of your devices.`};
}

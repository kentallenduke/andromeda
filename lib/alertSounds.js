import Gettext from 'gettext';

import {gsdPeripheralKind} from './peripheralBattery.js';

export const PHONE_APP_ID = 'org.gnome.Andromeda.Phone';

const PERIPHERAL_POWER_TITLES = new Map([
    'Mouse battery low', 'Keyboard battery low', 'PDA battery low', 'Cell phone battery low',
    'Media player battery low', 'Tablet battery low', 'Attached computer battery low',
    'Game controller battery low', 'Pen battery low', 'Touchpad battery low', 'Headset battery low',
    'Speaker battery low', 'Headphones battery low', 'Audio device battery low', 'Remote battery low',
    'Printer battery low', 'Scanner battery low', 'Camera battery low', 'Bluetooth device battery low',
    'Connected device battery is low', 'Headset is low on power', 'A connected device is low on power',
].flatMap(title => {
    const kind = gsdPeripheralKind(title.split(' ')[0].toLowerCase());
    return [[title, kind], [Gettext.dgettext('gnome-settings-daemon', title), kind]];
}));

export function notificationSoundsAllowed(notificationSounds, eventSounds, showBanners = true, inFullscreen = false) {
    return notificationSounds && eventSounds && showBanners && !inFullscreen;
}

function sourceAppId(source, fallback = '') {
    return (source.app?.get_id() ?? source._appId ?? source._app?.get_id() ?? fallback).replace(/\.desktop$/, '');
}

export function callNotificationDeviceId(notification) {
    const suffix = '|call';
    if (typeof notification.id !== 'string' || !notification.id.endsWith(suffix) ||
        sourceAppId(notification.source) !== PHONE_APP_ID)
        return null;
    return notification.id.slice(0, -suffix.length);
}

export function powerBatteryNotification(notification, appName) {
    const id = sourceAppId(notification.source, appName);
    // Power's other warnings (e.g. suspend due to inactivity) still sound.
    return ['gnome-power-panel', 'org.gnome.SettingsDaemon.Power', 'gsd-power'].includes(id) &&
        (notification.gicon?.get_names?.() ?? []).some(name => /^battery-(?:low|caution|action)(?:-symbolic)?$/.test(name));
}

export function peripheralPowerBatteryKind(notification, appName) {
    if (!powerBatteryNotification(notification, appName))
        return null;
    const title = notification.title?.trim() ?? '';
    const kind = PERIPHERAL_POWER_TITLES.get(title);
    if (kind)
        return kind;
    // gsd-power uses a device prefix for peripherals, including its generic
    // connected-device warning. System battery and UPS titles have no such prefix.
    const device = /^(mouse|keyboard|pda|cell phone|media player|tablet|attached computer|game controller|pen|touchpad|headset|speaker|headphones|audio device|remote|printer|scanner|camera|bluetooth device|(?:a )?connected device) /i;
    const warning = /^(?:battery (?:is )?(?:critically )?low|(?:is|are) (?:very )?low on power)$/i;
    const match = title.match(device);
    return match && warning.test(title.slice(match[0].length)) ? gsdPeripheralKind(match[1].toLowerCase()) : null;
}

export function peripheralPowerBatteryNotification(notification, appName) {
    return peripheralPowerBatteryKind(notification, appName) !== null;
}

// MessageTray.Urgency in Shell 51: LOW=0, NORMAL=1, HIGH=2, CRITICAL=3.
export function notificationSound(notification, {notificationSounds, eventSounds, showBanners, alreadySeen, now, lastSound, systemSource, stack}) {
    const ownSound = notification.sound?._soundFile || notification.sound?._soundName;
    // Shell 51's WindowAttentionHandler posts a feedback notification from
    // its private WindowAttentionSource. If the class is renamed, a post from
    // the handler can still use the ordinary notification sound.
    const windowAttention = notification.source.constructor?.name === 'WindowAttentionSource';
    const attentionFeedback = windowAttention ||
        stack?.includes('\n_onWindowDemandsAttention@resource:///org/gnome/shell/ui/windowAttentionHandler.js:');
    if (!notificationSoundsAllowed(notificationSounds, eventSounds, showBanners || notification.urgency === 3) ||
        alreadySeen || notification.acknowledged || ownSound || notification._andromedaSilent || !notification.source.policy.enableSound ||
        (notification.forFeedback && !attentionFeedback) || notification._andromedaClockRing || notification._andromedaFocusPopup ||
        callNotificationDeviceId(notification) !== null || powerBatteryNotification(notification) ||
        notification.urgency === 0 || now - lastSound < 1500)
        return null;
    if (notification.urgency === 3)
        return 'warning';
    if (![1, 2].includes(notification.urgency))
        return null;
    if (windowAttention)
        return 'window-attention';
    return systemSource ? systemNotificationSound(stack) : 'message';
}

export function systemNotificationSound(stack) {
    const main = 'resource:///org/gnome/shell/ui/main.js:';
    const frames = stack?.split('\n') ?? [];
    const notify = frames.findIndex(frame => frame.startsWith(`notify@${main}`));
    if (notify < 0 || !frames[notify + 1]?.startsWith(`notifyError@${main}`))
        return 'system-information';
    // A source callback can add another notification before the outer one
    // requests a banner. The inner arrival must not inherit the error.
    const arrivals = frames.slice(0, notify)
        .filter(frame => frame.startsWith('addNotification@resource:///org/gnome/shell/ui/messageTray.js:'));
    return arrivals.length > 1 ? 'system-information' : 'system-error';
}

export function dialogSound(hasClass) {
    if (['prompt-dialog', 'andromeda-wifi-dialog'].some(hasClass))
        return 'authentication';
    if (['access-dialog', 'extension-dialog'].some(hasClass))
        return 'permission';
    return null;
}

export function alertSoundName(kind, resolve) {
    switch (kind) {
    case 'message':
        return resolve('message-new-instant', 'message-new-instant');
    case 'window-attention':
        return resolve('window-attention', 'message-new-instant');
    case 'system-error':
        return resolve('dialog-error', 'dialog-warning');
    case 'system-information':
        return resolve('dialog-information', 'message-new-instant');
    case 'authentication':
        return resolve('dialog-warning-auth', null) ?? resolve('dialog-warning', 'bell');
    case 'warning':
        return resolve('dialog-error-critical', null) ?? resolve('dialog-warning', 'bell');
    case 'not-responding':
        return resolve('dialog-error-serious', null) ?? resolve('dialog-warning', 'bell');
    case 'permission':
        return resolve('window-question', null) ?? resolve('dialog-question', 'dialog-information');
    case 'ring':
        return resolve('phone-incoming-call', 'message-new-instant');
    case 'hangup':
        return resolve('phone-hangup', null);
    case 'screencast':
        return resolve('camera-shutter', 'screen-capture');
    default:
        return null;
    }
}

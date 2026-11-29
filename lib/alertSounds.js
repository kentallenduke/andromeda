export const PHONE_APP_ID = 'org.gnome.Andromeda.Phone';

export function notificationSoundsAllowed(notificationSounds, eventSounds, showBanners = true, inFullscreen = false) {
    return notificationSounds && eventSounds && showBanners && !inFullscreen;
}

function sourceAppId(source) {
    return (source.app?.get_id() ?? source._appId ?? source._app?.get_id() ?? '').replace(/\.desktop$/, '');
}

export function callNotificationDeviceId(notification) {
    const suffix = '|call';
    if (typeof notification.id !== 'string' || !notification.id.endsWith(suffix) ||
        sourceAppId(notification.source) !== PHONE_APP_ID)
        return null;
    return notification.id.slice(0, -suffix.length);
}

export function powerBatteryNotification(notification) {
    const id = sourceAppId(notification.source);
    // Power's other warnings (e.g. suspend due to inactivity) still sound.
    return ['gnome-power-panel', 'org.gnome.SettingsDaemon.Power', 'gsd-power'].includes(id) &&
        (notification.gicon?.get_names?.() ?? []).some(name => /^battery-(?:low|caution|action)(?:-symbolic)?$/.test(name));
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
        alreadySeen || notification.acknowledged || ownSound || !notification.source.policy.enableSound ||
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

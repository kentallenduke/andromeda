import {iconShapeDiagonal} from './iconShapeGeometry.js';

const NOTIFICATION_REPLACEMENT_WINDOW_US = 1000 * 1000;

export function countsForTaskbarDot(notification) {
    return !notification.isTransient && Boolean(notification.title || notification.body);
}

export function notificationSourceAppId(source, lookupApp, resolveApp = app => app) {
    if (source.metaWindow)
        return null;
    let app = source.app ?? source._app;
    if (!app && source._appId) {
        const id = source._appId;
        app = lookupApp(id.endsWith('.desktop') ? id : `${id}.desktop`);
    }
    return app ? resolveApp(app).get_id() : null;
}

export function taskbarNotificationCounts(sources, lookupApp, resolveApp) {
    const counts = new Map();
    for (const source of sources) {
        const id = notificationSourceAppId(source, lookupApp, resolveApp);
        if (!id)
            continue;
        const count = source.notifications.filter(countsForTaskbarDot).length;
        if (count > 0)
            counts.set(id, (counts.get(id) ?? 0) + count);
    }
    return counts;
}

export function taskbarDotShown(count, enabled, showBanners, focusEndTime) {
    return count > 0 && enabled && showBanners && focusEndTime === 0;
}

export function rememberTaskbarNotificationRemoval(removed, id, now) {
    if (id == null)
        return;
    for (const [oldId, removedAt] of removed) {
        if (now - removedAt <= NOTIFICATION_REPLACEMENT_WINDOW_US)
            break;
        removed.delete(oldId);
    }
    // Keep the map ordered by removal time, even for IDs that are reused.
    removed.delete(id);
    removed.set(id, now);
}

export function taskbarNotificationArrived(notification, {added, seen, notifications, removed, now}) {
    if (!added || seen || !notifications.includes(notification) || !countsForTaskbarDot(notification))
        return false;
    const {id} = notification;
    if (id == null)
        return true;
    const removedAt = removed.get(id);
    return (removedAt === undefined || now - removedAt > NOTIFICATION_REPLACEMENT_WINDOW_US) &&
        !notifications.some(other => other !== notification && other.id === id);
}

export function taskbarNotificationGlowAllowed({dotShown, suppressed, focused, mapped, barShown, highContrast,
    animations, reducedMotion, overflowOpen}) {
    return dotShown && !suppressed && !focused && mapped && barShown && !highContrast &&
        animations && !reducedMotion && overflowOpen;
}

export function taskbarPhoneGlowAllowed({mapped, barShown, menuOpen, highContrast, animations, reducedMotion}) {
    return mapped && barShown && !menuOpen && !highContrast && animations && !reducedMotion;
}

export function taskbarDotGeometry(iconSize, buttonWidth, buttonHeight, scale, shape = 'circle') {
    const logicalDiameter = Math.round(0.30 * iconSize);
    const diameter = Math.round(logicalDiameter * scale);
    const ring = Math.round(Math.max(1, Math.round(0.15 * logicalDiameter / 2)) * scale);
    const offset = shape === 'circle' ? Math.round(Math.round(0.325 * iconSize) * scale)
        : Math.round(0.325 * iconSize * iconShapeDiagonal(shape) / (Math.SQRT1_2 / 2) * scale);
    const place = (length, delta) => {
        const available = Math.round(length * scale) - diameter;
        return Math.max(0, Math.min(Math.round(available / 2 + delta), available));
    };
    return {diameter, ring, x: place(buttonWidth, offset), y: place(buttonHeight, -offset)};
}

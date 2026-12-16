const TTL_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_NOTIFICATIONS_PER_SOURCE = 50;
const PHONE_APP_ID = 'org.gnome.Andromeda.Phone';

export function oldestEvictable(source, critical) {
    if (source._appId === PHONE_APP_ID || source.notifications.length < MAX_NOTIFICATIONS_PER_SOURCE)
        return null;
    return source.notifications.find(notification => !notification.resident && notification.urgency !== critical);
}

export function notificationExpiry(notification, firstSeen) {
    const datetime = notification.datetime;
    return (datetime ? datetime.to_unix_usec() / 1000 : firstSeen) + TTL_MS;
}

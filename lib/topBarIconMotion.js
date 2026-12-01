import {STATUS_ARRIVAL_DURATION, statusArrivalFrame, statusLeaveFrame} from './statusIconArrival.js';

const checked = tile => tile.checked ? 'on' : 'off';

export function bluetoothTileState(client) {
    if (!client?.active)
        return 0;
    return [...client._client.get_devices()].some(device => device.connected) ? 2 : 1;
}

// Only the Wi-Fi source has a matching off icon in Andromeda's primary
// network slot. No primary connection can also mean Ethernet or a modem.
export function wifiOwnsPrimary(network, name) {
    const source = network._primaryIndicatorBinding.source;
    return source === network._wirelessToggle || !source &&
        ['network-wireless-disabled-symbolic', 'network-wireless-offline-symbolic'].includes(name);
}

export function topBarIconBindings(panel, features) {
    const notifications = features.get('notifications');
    const focus = features.get('focus');
    const keep = features.get('keep-display-on');
    const network = panel._network;
    const bluetooth = panel._bluetooth;
    const bluetoothTile = bluetooth?.quickSettingsItems[0];
    return [
        {id: 'dnd', kind: 'stay', icon: notifications?._icon, button: notifications?._panel,
            source: notifications?._notificationSettings, signal: 'changed::show-banners',
            read: () => notifications.dnd ? 'on' : 'off', readUnseenDot: () => notifications.unseenDot},
        {id: 'focus', kind: 'chip', icon: focus?._icon, button: focus?._panel, source: focus?._tile,
            read: () => focus.model.state === 'inactive' ? 'off' : 'on'},
        {id: 'night-light', kind: 'status', icon: panel._nightLight?._indicator,
            source: panel._nightLight?.quickSettingsItems[0], read: checked},
        {id: 'keep-display-on', kind: 'status', icon: keep?._icon, source: keep?._tile, read: checked},
        {id: 'airplane', kind: 'status', icon: panel._rfkill?._indicator,
            source: panel._rfkill?._rfkillToggle, read: checked},
        {id: 'vpn', kind: 'status', icon: network?._vpnIndicator, source: network?._vpnToggle, read: checked},
        {id: 'bluetooth', kind: 'status', icon: bluetooth?._indicator, source: bluetoothTile?._client,
            signal: 'notify::active', extraSignal: 'devices-changed', read: bluetoothTileState},
        {id: 'wifi', kind: 'stay', icon: network?._primaryIndicator, source: network?._wirelessToggle,
            binding: network?._primaryIndicatorBinding,
            read: (tile, name) => wifiOwnsPrimary(network, name) ? checked(tile) : null},
    ].filter(({icon, source}) => icon && source);
}

export function bellIconName(dnd, unseen) {
    return dnd ? 'bell-off' : unseen ? 'bell-dot' : 'bell';
}

export function arrivalIconOpacity(elapsed, opacity = 255) {
    return statusArrivalFrame(Math.min(elapsed, STATUS_ARRIVAL_DURATION), 0, opacity).opacity;
}

export function heldIconLeaveFrame(elapsed, size, opacity, holding) {
    return statusLeaveFrame(holding ? 0 : elapsed, size, opacity);
}

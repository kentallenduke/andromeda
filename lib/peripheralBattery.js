const KIND_DETAILS = {
    mouse: ['Mouse', 'input-mouse-symbolic'],
    keyboard: ['Keyboard', 'input-keyboard-symbolic'],
    headset: ['Headset', 'audio-headset-symbolic'],
    headphones: ['Headphones', 'audio-headphones-symbolic'],
    speaker: ['Speaker', 'audio-speakers-symbolic'],
    gamepad: ['Controller', 'input-gaming-symbolic'],
    pen: ['Pen', 'input-tablet-symbolic'],
    touchpad: ['Touchpad', 'input-touchpad-symbolic'],
    tablet: ['Tablet', 'input-tablet-symbolic'],
    phone: ['Phone', 'phone-symbolic'],
    other: ['Device', 'bluetooth-symbolic'],
};

const UPOWER_KINDS = {
    5: 'mouse', 6: 'keyboard', 8: 'phone', 10: 'tablet', 12: 'gamepad', 13: 'pen',
    14: 'touchpad', 17: 'headset', 18: 'speaker', 19: 'headphones', 21: 'speaker',
};

const COARSE_PERCENTAGES = {3: 15, 4: 5, 6: 55, 7: 80, 8: 100};
const COARSE_LABELS = {3: 'Low', 4: 'Critical', 6: 'OK', 7: 'OK', 8: 'Full'};

export function peripheralChipScrollValue({x1, x2}, {value, lower, upper, page_size: pageSize}, fade, rtl) {
    if (!Number.isFinite(x1) || !Number.isFinite(x2) || upper - lower <= pageSize)
        return value;

    const start = rtl ? upper - x2 : x1;
    const end = rtl ? upper - x1 : x2;
    // Leave room for the fades where possible. A wide chip takes priority over that padding.
    const spare = pageSize - (end - start);
    const padding = Math.min(fade, Math.max(0, spare / 2));
    let target = value;
    if (spare < 0 || start - padding < value)
        target = Math.floor(start - padding);
    else if (end + padding > value + pageSize)
        target = Math.ceil(end + padding - pageSize);
    return Math.max(lower, Math.min(target, upper - pageSize));
}

export function peripheralKindLabel(kind) {
    return (KIND_DETAILS[kind] ?? KIND_DETAILS.other)[0];
}

export function peripheralIcon(kind, hasIcon) {
    const name = (KIND_DETAILS[kind] ?? KIND_DETAILS.other)[1];
    return hasIcon(name) ? name : 'battery-symbolic';
}

export function upowerPeripheral(id, device) {
    if (!device?.IsPresent || device.PowerSupply !== false || [1, 2, 3].includes(device.Type))
        return null;

    const batteryLevel = device.BatteryLevel;
    const level = COARSE_PERCENTAGES[batteryLevel];
    const percentage = device.Percentage === 0 ? level ?? 0 : device.Percentage;
    if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100)
        return null;

    const kind = UPOWER_KINDS[device.Type] ?? 'other';
    const model = device.Model?.trim() ?? '';
    return {id, kind, name: model || peripheralKindLabel(kind), model, serial: device.Serial,
        percentage, batteryLevel, coarse: level !== undefined, charging: [1, 5].includes(device.State), source: 'upower',
        warning: device.WarningLevel};
}

export function peripheralAlertKey({id, kind, serial, model}, devices = []) {
    if (serial)
        return `${kind}:${serial}`;
    if (model && !devices.some(other => other.id !== id && other.kind === kind && other.model === model))
        return `${kind}:${model}`;
    return id;
}

export function mergePeripherals(upower, hidpp) {
    const normalize = value => value?.trim().toLowerCase();
    const names = new Set(upower.map(device => normalize(device.model ?? device.name)).filter(Boolean));
    const serials = new Set(upower.map(device => normalize(device.serial)).filter(Boolean));
    return [...upower, ...hidpp.filter(device => !names.has(normalize(device.model ?? device.name)) &&
        !serials.has(normalize(device.serial)))];
}

export function peripheralBatteryText({percentage, coarse, batteryLevel}) {
    if (!coarse)
        return `${Math.round(percentage)}%`;
    return COARSE_LABELS[batteryLevel] ?? COARSE_LABELS[approximateLevel(percentage)];
}

export function quickSettingsPeripherals(devices) {
    return [...devices].sort((a, b) => b.connected - a.connected).slice(0, 4);
}

export function peripheralTooltipLines(devices) {
    return quickSettingsPeripherals(devices).map(device => {
        const {name, kind, charging, stale} = device;
        const cleanName = name?.replace(/\s+/g, ' ').trim() || peripheralKindLabel(kind);
        const characters = [...cleanName];
        const label = characters.length > 20 ? `${characters.slice(0, 19).join('')}…` : cleanName;
        return `${label} · ${peripheralBatteryText(device)}${charging && !stale ? ' · Charging' : ''}`;
    });
}

function approximateLevel(percentage) {
    if (percentage <= 5)
        return 4;
    if (percentage <= 15)
        return 3;
    return percentage === 100 ? 8 : 6;
}

export function peripheralAlertLevel({percentage, coarse, batteryLevel}) {
    const level = coarse ? batteryLevel ?? approximateLevel(percentage) : approximateLevel(percentage);
    return level === 4 ? 'critical' : level === 3 ? 'low' : null;
}

export function peripheralAlert(previous, device) {
    const {percentage, charging, stale, coarse, batteryLevel} = device;
    let {low = false, critical = false} = previous ?? {};
    let alert = null;
    if (!stale) {
        const hasLevel = coarse && batteryLevel !== undefined;
        low &&= !charging && (hasLevel ? batteryLevel < 6 : percentage <= 20);
        critical &&= hasLevel ? batteryLevel < 6 : percentage <= 10;
        const level = peripheralAlertLevel(device);
        if (!charging && level === 'critical' && !critical) {
            low = critical = true;
            alert = 'critical';
        } else if (!charging && level === 'low' && !low) {
            low = true;
            alert = 'low';
        }
    }
    return {low, critical, alert};
}

export function gsdPeripheralKind(kind) {
    return ['mouse', 'keyboard', 'touchpad'].includes(kind) ? kind : 'other';
}

export function gsdPowerWarning(notified, {serial, warning = 0}) {
    const key = serial || '';
    const debounced = notified.has(key) && notified.get(key) >= warning;
    if (warning > 1)
        notified.set(key, warning);
    return debounced ? null : warning === 3 ? 'low' : warning === 4 ? 'critical' : null;
}

export function peripheralAlertDecision(previous, device, gsdLevel) {
    const state = peripheralAlert(previous, device);
    if (!gsdLevel || device.charging || device.stale)
        return {...state, sound: !!state.alert};

    const critical = gsdLevel === 'critical' || state.critical;
    return {low: true, critical, alert: critical ? 'critical' : 'low', sound: false};
}

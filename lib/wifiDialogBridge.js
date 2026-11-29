import NM from 'gi://NM';

let activeFeature = null;
export function setWifiDialogFeature(feature) {
    activeFeature = feature;
}

const TYPES = NM.UtilsSecurityType;
const supported = [TYPES.WPA_PSK, TYPES.WPA2_PSK, TYPES.SAE, TYPES.STATIC_WEP];

export function wifiDialogEnabled() {
    return !!activeFeature;
}

export function trackWifiFeedback(clear) {
    const feature = activeFeature;
    feature?._feedback.add(clear);
    return () => feature?._feedback.delete(clear);
}

export function needsWifiPassword(network) {
    return !!activeFeature && !!network?.secure && network._connections.length === 0 &&
        supported.includes(network._securityType);
}

export function openWifiDialog(network) {
    return activeFeature?.openNetwork(network) ?? false;
}


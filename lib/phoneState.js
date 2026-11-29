// Plain facts shared by the pill, panel and display-free tests.
export function phoneView({status, devices = [], pairing = null, selectedId = null}) {
    const paired = devices.filter(device => device.paired);
    const device = paired.find(item => item.id === selectedId) ??
        paired.find(item => item.connected) ?? paired[0] ?? null;
    let state;
    if (status.state === 'off')
        state = 'off';
    else if (status.conflict)
        state = 'conflict';
    else if (status.state === 'checking')
        state = 'starting';
    else if (status.state === 'missing' || (status.checks && !status.checks.available))
        state = 'missing';
    else if (status.state === 'failed')
        state = 'failed';
    else if (status.state === 'starting')
        state = 'starting';
    else if (pairing)
        state = 'pairing';
    else if (device)
        state = device.connected ? 'connected' : 'disconnected';
    else
        state = 'discover';
    const glyph = state === 'conflict' || (device && !device.connected) ? 'mobile-off'
        : device?.connected ? 'phone' : 'add-to-home-screen';
    return {state, device, paired, discovered: devices.filter(item => !item.paired && (item.reachable ?? item.connected)),
        glyph, name: device?.name || 'Phone Link'};
}

export function pairingNotification(result, panelOpen) {
    if (panelOpen || !result || result === 'cancelled')
        return null;
    return result === 'accepted'
        ? {title: 'Phone Link is ready', action: 'Open'}
        : {title: "Pairing didn't finish", body: 'Accept the request on your phone, or try again.', action: 'Try again'};
}

// Owned by PhoneFeature, independently of the popup and its actors. The daemon
// owns the 30-second deadline; PairState clears when the request resolves.
export class PhonePairing {
    constructor() { this.pending = null; }

    start(device) {
        this.pending = {id: device.id, name: device.name, key: '', observed: false};
    }

    cancel() { this.pending = null; }

    sync(devices) {
        if (!this.pending)
            return null;
        const device = devices.find(item => item.id === this.pending.id);
        const state = device?.pairing?.state;
        if (state === 'outgoing') {
            this.pending.observed = true;
            this.pending.key = device.pairing.key;
        }
        const result = device?.paired ? 'accepted'
            : !device || !(device.reachable ?? device.connected) || (this.pending.observed && !['incoming', 'outgoing'].includes(state)) ? 'failed' : null;
        if (!result)
            return null;
        const completed = {...this.pending, result};
        this.pending = null;
        return completed;
    }
}

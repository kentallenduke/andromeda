// Searchable on/off tiles; their own clicked handlers perform every state change.
export const SYSTEM_TOGGLES = [
    {id: 'wifi', keywords: ['wireless', 'network', 'internet', 'wlan'], panel: 'wifi'},
    {id: 'wired', keywords: ['ethernet', 'network', 'cable', 'lan'], panel: 'network'},
    {id: 'bluetooth', keywords: ['wireless', 'headphones', 'devices'], panel: 'bluetooth'},
    {id: 'nm-bluetooth', keywords: ['tethering', 'network', 'phone'], panel: 'network'},
    {id: 'vpn', keywords: ['network', 'private', 'proxy'], panel: 'network'},
    {id: 'mobile', keywords: ['cellular', 'modem', 'broadband', 'data'], panel: 'wwan'},
    {id: 'airplane', keywords: ['flight mode', 'offline', 'radio'], panel: 'wifi'},
    {id: 'night-light', keywords: ['blue light', 'warm', 'screen color', 'evening'], panel: 'display'},
    {id: 'dnd', keywords: ['do not disturb', 'notifications', 'quiet', 'silence'], panel: 'notifications'},
    {id: 'rotation', keywords: ['auto rotate', 'orientation', 'screen'], panel: 'display'},
    {id: 'keep-display-on', keywords: ['keep awake', 'caffeine', 'screen', 'sleep'], panel: null},
];

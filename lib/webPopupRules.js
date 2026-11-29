import GLib from 'gi://GLib';

const SIGN_IN_HOSTS = [
    'accounts.google.com', 'accounts.youtube.com', 'appleid.apple.com',
    'login.live.com', 'login.microsoftonline.com', 'auth.openai.com', 'auth0.openai.com',
];

function webHost(uri) {
    if (typeof uri !== 'string' || !uri)
        return null;
    try {
        const parsed = GLib.Uri.parse(uri, GLib.UriFlags.NONE);
        const scheme = parsed.get_scheme();
        return scheme === 'http' || scheme === 'https' ? parsed.get_host()?.toLowerCase() : null;
    } catch {
        return null;
    }
}

export function canOpenPopupExternally(uri) {
    return !!webHost(uri);
}

export function isBlankPopup(uri) {
    return !uri || /^about:blank(?:[?#]|$)/.test(uri);
}

export function popupStaysInApp(uri, providerHost) {
    if (isBlankPopup(uri))
        return true;
    const host = webHost(uri);
    return !!host && [providerHost, ...SIGN_IN_HOSTS].some(allowed => {
        allowed = allowed?.toLowerCase();
        return allowed && (host === allowed || host.endsWith(`.${allowed}`));
    });
}

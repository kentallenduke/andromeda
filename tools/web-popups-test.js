#!/usr/bin/gjs -m
// No GTK initialization or display is needed to import the popup helpers.
import Gio from 'gi://Gio';
import WebKit from 'gi://WebKit?version=6.0';

import {popupLifecycle, popupStaysInApp} from '../lib/webPopups.js';
import {canOpenPopupExternally, isBlankPopup} from '../lib/webPopupRules.js';

const blankUris = ['about:blank', 'about:blank#x', 'about:blank?x'];
const otherAboutUris = ['about:blankx', 'about:srcdoc'];

let checked = 0;
function check(uri, providerHost, expected) {
    if (popupStaysInApp(uri, providerHost) !== expected)
        throw new Error(`Unexpected popup routing: ${uri} (${providerHost})`);
    checked++;
}

for (const providerHost of ['gemini.google.com', 'chatgpt.com', 'claude.ai']) {
    for (const uri of ['', null, ...blankUris, `https://${providerHost}/`,
        `https://login.${providerHost}/`, `https://${providerHost.toUpperCase()}/`])
        check(uri, providerHost, true);
    for (const host of ['accounts.google.com', 'accounts.youtube.com', 'appleid.apple.com',
        'login.live.com', 'login.microsoftonline.com', 'auth.openai.com', 'auth0.openai.com']) {
        check(`https://${host}/signin`, providerHost, true);
        check(`https://sub.${host}/signin`, providerHost, true);
        check(`https://${host}.example.org/`, providerHost, false);
        check(`https://fake${host}/`, providerHost, false);
    }
    for (const uri of [...otherAboutUris, 'https://example.org/', 'https://accounts.google.com@example.org/',
        'https://example.org/?next=https://accounts.google.com/', `https://${providerHost}.example.org/`,
        `https://fake${providerHost}/`, 'not a URI', 'https://[invalid', 'javascript:window.close()',
        'mailto:accounts.google.com', 'data:text/html,accounts.google.com', `smb://${providerHost}/share`])
        check(uri, providerHost, false);
}

for (const uri of ['http://example.org/', 'HTTPS://example.org/', 'https://example.org/path?x=1']) {
    if (!canOpenPopupExternally(uri))
        throw new Error(`Web URL denied external launch: ${uri}`);
    checked++;
}
for (const uri of [null, '', ...blankUris, ...otherAboutUris, 'https:example.org', 'https://', 'https://[invalid',
    'file:///tmp/page', 'smb://accounts.google.com/share', 'mailto:user@example.org', 'custom://example.org/',
    'javascript:window.close()', 'data:text/html,example.org']) {
    if (canOpenPopupExternally(uri))
        throw new Error(`Unexpected external launch: ${uri}`);
    checked++;
}

const helper = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('magic-pointer-web.js');
const source = new TextDecoder().decode(helper.load_contents(null)[1]);
const signals = new Map();
const parentView = {connect: (name, handler) => signals.set(name, handler)};
const parentWindow = {};
const record = {popups: new Set()};
const popup = {view: {connect() {}}, window: {}};
const launches = [];
const handlePopups = new Function('WebKit', 'popupStaysInApp', 'canOpenPopupExternally', 'isBlankPopup', 'createPopup', 'openExternal',
    source.slice(source.indexOf('    function handlePopups('), source.indexOf('    function windowFor(')) +
    'return handlePopups;')(WebKit, popupStaysInApp, canOpenPopupExternally, isBlankPopup, (view, window) => {
    if (view !== parentView || window !== parentWindow)
        throw new Error('Popup must be related to the opening view and window');
    return popup;
}, (_window, uri) => launches.push(uri));
handlePopups(parentView, parentWindow, record, 'gemini.google.com');

function decideNewWindow(uri) {
    let ignored = false;
    const action = {get_request: () => ({get_uri: () => uri})};
    const decision = {get_navigation_action: () => action, ignore: () => ignored = true};
    const handled = signals.get('decide-policy')(parentView, decision, WebKit.PolicyDecisionType.NEW_WINDOW_ACTION);
    return {action, handled, ignored};
}

for (const uri of blankUris) {
    const {action, handled, ignored} = decideNewWindow(uri);
    if (handled !== false || ignored || launches.length)
        throw new Error(`WebKit must handle the ${uri} new-window policy`);
    if (signals.get('create')(parentView, action) !== popup.view || !record.popups.delete(popup))
        throw new Error(`The ${uri} new window must open as a related Glint popup`);
}
for (const uri of ['http://example.org/', 'https://example.org/']) {
    const {handled, ignored} = decideNewWindow(uri);
    if (!handled || !ignored || launches.pop() !== uri)
        throw new Error(`Expected an external launch for ${uri}`);
}
for (const uri of [...otherAboutUris, 'mailto:user@example.org']) {
    const {handled, ignored} = decideNewWindow(uri);
    if (!handled || !ignored || launches.length)
        throw new Error(`The new-window policy must ignore ${uri}`);
}
print('web popups: about:blank reaches the create handler and HTTP(S) new windows go external');

let lifecycleChecked = 0;
function checkLifecycle(actions, expected) {
    const counts = {present: 0, destroy: 0, hide: 0, onClosed: 0};
    const lifecycle = popupLifecycle({
        present: () => counts.present++,
        destroy: () => counts.destroy++,
        hide: () => counts.hide++,
        onClosed: () => counts.onClosed++,
    });
    for (const action of actions)
        lifecycle[action]();
    if (Object.keys(counts).some(name => counts[name] !== expected[name]))
        throw new Error(`Unexpected popup lifecycle: ${actions} (${JSON.stringify(counts)})`);
    lifecycleChecked++;
}

checkLifecycle(['show'], {present: 1, destroy: 0, hide: 0, onClosed: 0});
checkLifecycle(['close', 'show'], {present: 0, destroy: 1, hide: 0, onClosed: 1});
checkLifecycle(['close', 'close'], {present: 0, destroy: 1, hide: 0, onClosed: 1});
checkLifecycle(['closeRequested'], {present: 0, destroy: 1, hide: 0, onClosed: 1});
checkLifecycle(['close', 'closeRequested'], {present: 0, destroy: 1, hide: 1, onClosed: 1});

print(`web popups: ${checked} routing checks and ${lifecycleChecked} lifecycle checks passed`);

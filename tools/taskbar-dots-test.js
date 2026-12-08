// No display, Shell or D-Bus: gjs -m tools/taskbar-dots-test.js
import Gio from 'gi://Gio';

import {countsForTaskbarDot, notificationSourceAppId, rememberTaskbarNotificationRemoval, taskbarDotGeometry,
    taskbarDotShown, taskbarNotificationArrived, taskbarNotificationCounts,
    taskbarNotificationGlowAllowed, taskbarNumberGeometry, taskbarPhoneGlowAllowed,
    taskbarShortcutNumbers} from '../lib/taskbarDots.js';

function assert(value, message) {
    if (!value)
        throw new Error(message);
}

const titled = {title: 'New mail'};
const bodyOnly = {title: '', body: 'Hello'};
const empty = {title: '', body: ''};
const transient = {...titled, isTransient: true};
assert(countsForTaskbarDot(titled), 'Title alone counts');
assert(countsForTaskbarDot(bodyOnly), 'Body alone counts');
assert(countsForTaskbarDot({...titled, acknowledged: true}), 'Acknowledged notifications still count');
assert(!countsForTaskbarDot(transient), 'Transient notifications do not count');
assert(!countsForTaskbarDot(empty) && !countsForTaskbarDot({}), 'Empty notifications do not count');

const app = id => ({get_id: () => id});
const mail = app('mail.desktop');
const aliasedMail = app('old-mail.desktop');
const chat = app('chat.desktop');
const lookup = id => new Map([[mail.get_id(), mail], [chat.get_id(), chat]]).get(id);
assert(notificationSourceAppId({app: mail, _app: chat, _appId: 'chat'}, lookup) === 'mail.desktop', 'Public app wins');
assert(notificationSourceAppId({_app: mail, _appId: 'chat'}, lookup) === 'mail.desktop', 'GTK app wins over the ID');
for (const _appId of ['chat', 'chat.desktop'])
    assert(notificationSourceAppId({_appId}, lookup) === 'chat.desktop', 'Fallback resolves the desktop ID');
assert(notificationSourceAppId({_appId: 'missing'}, lookup) === null, 'An unresolved desktop ID has no app');
assert(notificationSourceAppId({}, lookup) === null, 'A system source has no app');
assert(notificationSourceAppId({app: mail, metaWindow: {}}, lookup) === null, 'Window attention never counts');

const sources = [
    {app: mail, notifications: [titled, empty, transient]},
    {_app: aliasedMail, notifications: [bodyOnly]},
    {_appId: 'chat', notifications: [titled]},
    {app: mail, metaWindow: {}, notifications: [titled]},
    {notifications: [titled]},
];
const counts = taskbarNotificationCounts(sources, lookup, value => value === aliasedMail ? mail : value);
assert(counts.size === 2 && counts.get('mail.desktop') === 2 && counts.get('chat.desktop') === 1,
    'Aggregate listed notifications by the current taskbar app identity');
const cleared = taskbarNotificationCounts([{app: mail, notifications: [transient]}], lookup);
assert(!cleared.has('mail.desktop'), 'Removing the last qualifying notification clears the count');

assert(taskbarDotShown(1, true, true, 0), 'Eligible counts are shown');
assert(!taskbarDotShown(0, true, true, 0), 'Zero counts are hidden');
assert(!taskbarDotShown(2, false, true, 0), 'The taskbar preference hides the dot');
assert(!taskbarDotShown(2, true, false, 0), 'Do Not Disturb hides the dot');
assert(!taskbarDotShown(2, true, true, 123456789), 'Focus hides the dot even when banners are on');

const arrival = {added: true, seen: false, notifications: [titled, transient, empty], removed: new Map(), now: 0};
assert(taskbarNotificationArrived(titled, arrival), 'A new counted notification is an arrival');
assert(!taskbarNotificationArrived(titled, {...arrival, added: false}), 'Initial sync and updates are not arrivals');
assert(!taskbarNotificationArrived(titled, {...arrival, seen: true}), 'Replacing the same object is not an arrival');
assert(!taskbarNotificationArrived(titled, {...arrival, notifications: []}), 'An unlisted notification cannot raise the count');
assert(!taskbarNotificationArrived(transient, arrival), 'A transient notification is not a counted arrival');
assert(!taskbarNotificationArrived(empty, arrival), 'An empty notification is not a counted arrival');

const original = {...titled, id: 'progress'};
const replacement = {...original, body: '50% complete'};
const removed = new Map();
const added = {...arrival, notifications: [replacement], removed};
assert(taskbarNotificationArrived(replacement, added), 'An ID in use for the first time is an arrival');
assert(!taskbarNotificationArrived(replacement, {...added, notifications: [original, replacement]}),
    'A different object with the same ID still listed in the source is an update');
rememberTaskbarNotificationRemoval(removed, original.id, 0);
assert(!taskbarNotificationArrived(replacement, {...added, now: 1000000}),
    'Replacing a removed ID within 1000 ms is an update');
assert(taskbarNotificationArrived(replacement, {...added, now: 1000001}), 'An ID reused after 1000 ms is an arrival');
assert(taskbarNotificationArrived(replacement, {...added, removed: new Map()}), 'Removals from another source do not apply');
rememberTaskbarNotificationRemoval(removed, undefined, 1);
assert(!removed.has(undefined) && taskbarNotificationArrived(titled, {...arrival, removed}),
    'A notification without an ID only checks object identity');

const glow = {dotShown: true, suppressed: false, focused: false, mapped: true, barShown: true,
    animations: true, reducedMotion: false, overflowOpen: true, highContrast: false};
assert(taskbarNotificationGlowAllowed(glow), 'A visible background app can glow');
for (const [conditions, reason] of [
    [{dotShown: false}, 'the dot is disabled or suppressed by Do Not Disturb or Focus'],
    [{suppressed: true}, 'the app menu is open or the icon is being dragged'],
    [{focused: true}, 'the app is focused'],
    [{mapped: false}, 'the button is unmapped'],
    [{barShown: false}, 'the taskbar is hidden'],
    [{animations: false}, 'animations are disabled'],
    [{reducedMotion: true}, 'reduced motion is on'],
    [{highContrast: true}, 'High Contrast is on'],
    [{overflowOpen: false}, 'the overflow popup is closed'],
])
    assert(!taskbarNotificationGlowAllowed({...glow, ...conditions}), `Skip the glow when ${reason}`);

const phoneGlow = {mapped: true, barShown: true, menuOpen: false, animations: true, reducedMotion: false, highContrast: false};
assert(taskbarPhoneGlowAllowed(phoneGlow), 'A mapped phone pill on a visible bar can glow');
assert(taskbarPhoneGlowAllowed({...phoneGlow, panelOpen: true, dotShown: false}),
    'The phone panel and app notification dots do not affect the phone glow');
for (const [conditions, reason] of [
    [{mapped: false}, 'the phone pill is unmapped'],
    [{barShown: false}, 'the taskbar is hidden'],
    [{menuOpen: true}, "the pill's menu is open"],
    [{animations: false}, 'animations are disabled'],
    [{reducedMotion: true}, 'reduced motion is on'],
    [{highContrast: true}, 'High Contrast is on'],
])
    assert(!taskbarPhoneGlowAllowed({...phoneGlow, ...conditions}), `Skip the phone glow when ${reason}`);

for (const [scale, diameter, ring, x, y] of [[1, 12, 1, 31, 5], [2, 24, 2, 62, 10]]) {
    const geometry = taskbarDotGeometry(40, 48, 48, scale);
    assert(geometry.diameter === diameter && geometry.ring === ring && geometry.x === x && geometry.y === y,
        `Scale ${scale}: size, ring, and upper-right position`);
    const narrow = taskbarDotGeometry(40, 24, 28, scale);
    assert(narrow.x + narrow.diameter === 24 * scale && narrow.y === 0,
        `Scale ${scale}: clamp both edges to a smaller button`);
}
assert(taskbarDotGeometry(36, 48, 48, 1).diameter === 11, 'A 36 px icon has an 11 px dot');
assert(taskbarDotGeometry(16, 32, 32, 1).ring === 1, 'The outline is at least one logical pixel');
console.log('Taskbar notification dots: filtering, identity, counts, visibility, geometry and app/phone glow PASS');

{
    const button = (id, inOverflow = false, visible = true) => ({id, inOverflow, visible});
    const [a, b, d, unpinned] = ['a', 'b', 'd', 'unpinned'].map(id => button(id));
    const hidden = button('b', false, false);
    const duplicate = button('b');
    const overflow = button('a', true);
    const buttons = [overflow, a, hidden, b, duplicate, d, unpinned];
    const bindings = Array.from({length: 9}, (_, i) => [`<Super>${i + 1}`]);
    const numbers = taskbarShortcutNumbers(['a', 'b', 'c', 'd'], buttons, bindings);
    assert(numbers.get(a) === 1 && numbers.get(b) === 2 && numbers.get(d) === 4 && numbers.size === 3,
        'Preserve stock favorite indices through gaps and badge only the first visible non-overflow button per app');
    const c = button('c');
    const overflowC = button('c', true);
    assert(!taskbarShortcutNumbers(['a', 'b', 'c'], [a, b, overflowC], bindings).has(overflowC),
        'A favorite with only an overflow button gets no badge');
    assert(taskbarShortcutNumbers(['a', 'b', 'c'], [a, b, c], bindings).get(c) === 3,
        'The default binding gives favorite three its badge');
    for (const rebound of [['<Control>3'], [], ['<Super>3', '<Control>3'], ['<Super><Shift>3']]) {
        const changed = taskbarShortcutNumbers(['a', 'b', 'c'], [a, b, c],
            [bindings[0], ['<mOd4>2'], rebound, ...bindings.slice(3)]);
        assert(changed.get(b) === 2 && !changed.has(c) && changed.size === 2,
            `Match Mod4 case-insensitively and skip the changed binding ${JSON.stringify(rebound)}`);
    }
    const all = Array.from({length: 11}, (_, i) => button(String(i)));
    const firstNine = taskbarShortcutNumbers(all.map(item => item.id), all, bindings);
    assert(firstNine.size === 9 && all.slice(0, 9).every((item, i) => firstNine.get(item) === i + 1),
        'Only the first nine favorites have shortcut numbers');
}

for (const [shape, scale, x, y] of [['circle', 1, 28, 29], ['circle', 2, 56, 57],
    ['square', 1, 30, 31], ['square', 2, 60, 62]]) {
    const width = 18 * scale, height = 17 * scale;
    const badge = taskbarNumberGeometry(40, 48, 48, scale, shape, width, height);
    assert(badge.x === x && badge.y === y, `Scale ${scale}, ${shape}: place the badge at the lower right`);
    const dot = taskbarDotGeometry(40, 48, 48, scale, shape);
    assert(dot.y + dot.diameter <= badge.y, `Scale ${scale}, ${shape}: leave room for the notification dot`);
    const clamped = taskbarNumberGeometry(40, 24, 28, scale, shape, width + 0.5, height + 0.5);
    assert(clamped.x === 24 * scale - width - 1 && clamped.y === 28 * scale - height - 1,
        `Scale ${scale}, ${shape}: clamp both axes to whole pixels inside the button`);
}

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.resolve_relative_path('features/taskbar.js').load_contents(null)[1]);
const method = name => source.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0];

{
    const signals = (properties = {}) => {
        const handlers = new Map();
        return {...properties, connectObject(...args) {
            for (let i = 0; i < args.length - 1; i += 2)
                handlers.set(args[i], args[i + 1]);
        }, disconnectObject() {
            handlers.clear();
        }, emit(name) {
            handlers.get(name)?.();
        }};
    };
    let preference = false, starts = 0;
    const st = signals({high_contrast: false, enable_animations: true, reducedMotion: 0});
    const a11y = signals({get_boolean: () => preference});
    const notificationSettings = signals({get_boolean: () => true});
    const St = {Settings: {get: () => st}, ReducedMotion: {REDUCE: 1}};
    const settings = {Settings: function ({schema_id: name}) {
        return name === 'org.gnome.desktop.a11y.interface' ? a11y : notificationSettings;
    }};
    const tray = signals({getSources: () => []});
    const methods = ['_enableNotificationDots', '_disableNotificationDots', '_notificationHighContrast',
        '_notificationGlowSettings', '_syncNotificationDots'].map(method).join(',\n');
    const feature = new Function('Gio', 'St', 'Main', 'taskbarDotShown', 'taskbarNotificationCounts',
        `return {${methods}};`)(settings, St, {messageTray: tray}, taskbarDotShown, () => new Map());
    const button = new Function('taskbarNotificationGlowAllowed', 'startNotificationGlow', 'stopNotificationGlow',
        `return {${['queueNotificationGlow', 'playNotificationGlow', '_stopNotificationGlow'].map(method).join(',\n')}};`)(
        taskbarNotificationGlowAllowed, () => starts++, () => {});
    Object.assign(button, {_notificationDotCount: 1, mapped: true, _removing: false, _inOverflow: false,
        _bar: {visible: true, mapped: true, _hidden: false}, syncNotificationDot() {}});
    Object.assign(feature, {_settings: signals({get_boolean: () => true, get_int64: () => 0}),
        _bars: [{_allButtons: () => [button], _removingButtons: new Map(),
            _stopNotificationGlows: () => button._stopNotificationGlow()}]});
    const queue = () => button.queueNotificationGlow({...feature._notificationGlowSettings(), focused: false});
    feature._enableNotificationDots();
    queue();
    preference = true;
    feature._syncNotificationDots();
    assert(starts === 0 && !button._notificationGlowPending, 'Recheck High Contrast before playing queued arrivals');
    queue();
    assert(!button._notificationGlowPending, 'A notification arriving before St catches up stays quiet');
    a11y.emit('changed::high-contrast');
    st.high_contrast = true;
    st.emit('notify::high-contrast');
    preference = false;
    a11y.emit('changed::high-contrast');
    queue();
    assert(!button._notificationGlowPending, 'Keep suppressing arrivals while the High Contrast theme is active');
    st.high_contrast = false;
    button._notificationGlowPending = true;
    st.emit('notify::high-contrast');
    feature._syncNotificationDots();
    assert(starts === 0 && !button._notificationGlowPending, 'The theme completion clears any pending arrival');
    queue();
    feature._syncNotificationDots();
    assert(starts === 1, 'New arrivals can glow after High Contrast is off');
    feature._disableNotificationDots();
}

{
    // Exercise the feature's signal handlers without loading Shell or waiting on a real timer.
    const methods = ['_superModifierDown', '_shortcutSuperChanged', '_shortcutNumbersAllowed', '_shortcutGrabBegan',
        '_hideShortcutNumbers', '_setShortcutNumbersShown'].map(method).join(',\n');
    const hold = source.match(/^const SHORTCUT_NUMBER_HOLD = \d+;/m)[0];
    const ModifierType = {MOD4_MASK: 1 << 6, SUPER_MASK: 1 << 26, SHIFT_MASK: 1};
    const {MOD4_MASK, SUPER_MASK, SHIFT_MASK} = ModifierType;
    let modifiers = 0, time = 0, timer = null, nextId = 0;
    const clock = {
        PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false,
        timeout_add(_priority, delay, callback) {
            assert(!timer, 'A Super press starts at most one timeout');
            timer = {at: time + delay, callback, id: ++nextId};
            return timer.id;
        },
        source_remove(id) {
            assert(timer?.id === id, 'Remove the pending Super timeout');
            timer = null;
        },
    };
    const ActionMode = {NORMAL: 1 << 1, OVERVIEW: 1 << 2, POPUP: 1 << 8};
    const main = {sessionMode: {hasOverview: true}, actionMode: ActionMode.NORMAL};
    const feature = new Function('GLib', 'Clutter', 'Shell', 'global', 'Main', `${hold} return {${methods}};`)(
        clock, {ModifierType}, {ActionMode}, {get_pointer: () => [0, 0, modifiers]}, main);
    let syncs = 0;
    Object.assign(feature, {_shortcutSuperDown: false, _shortcutNumbersCancelled: false, _shortcutNumberTimeout: 0,
        _shortcutNumbersShown: false, _settings: {get_boolean: () => true}, interactive: true,
        syncVisibility() {}, _syncShortcutNumbers() { syncs++; }});
    const change = mask => {
        modifiers = mask;
        feature._shortcutSuperChanged();
    };
    const advance = ms => {
        time += ms;
        if (timer && time >= timer.at) {
            const {callback} = timer;
            timer = null;
            assert(callback() === clock.SOURCE_REMOVE, 'The Super timeout runs once');
        }
    };

    change(MOD4_MASK);
    advance(200);
    change(MOD4_MASK | SHIFT_MASK);
    advance(299);
    assert(!feature._shortcutNumbersShown && syncs === 0, 'Shift leaves the original 500 ms delay intact');
    advance(1);
    assert(feature._shortcutNumbersShown && syncs === 1, 'Holding Super for 500 ms shows and syncs the badges');
    change(MOD4_MASK);
    assert(feature._shortcutNumbersShown && syncs === 1, 'Releasing Shift while Super stays down does not resync');
    feature._shortcutGrabBegan();
    advance(500);
    assert(!feature._shortcutNumbersShown && syncs === 2, 'A window grab hides shown badges for the rest of the press');
    change(0);

    change(SUPER_MASK);
    advance(499);
    change(0);
    advance(500);
    assert(!feature._shortcutNumbersShown && !feature._shortcutNumberTimeout && syncs === 2,
        'Releasing Super before 500 ms prevents the badges from appearing');

    change(SUPER_MASK);
    feature._shortcutGrabBegan();
    change(SUPER_MASK | SHIFT_MASK);
    advance(500);
    assert(!feature._shortcutNumbersShown && syncs === 2, 'A window grab also cancels a pending reveal');
    change(0);
    change(SUPER_MASK);
    advance(500);
    assert(feature._shortcutNumbersShown && syncs === 3, 'A fresh Super press clears the grab cancellation');
    change(0);
    assert(!feature._shortcutNumbersShown && syncs === 4, 'Releasing Super starts hiding the badges immediately');

    main.actionMode = ActionMode.POPUP;
    change(SUPER_MASK);
    advance(500);
    assert(!feature._shortcutNumbersShown && syncs === 4, 'An open menu (POPUP action mode) shows no badges');
    change(0);
    main.actionMode = ActionMode.OVERVIEW;
    change(SUPER_MASK);
    advance(500);
    assert(feature._shortcutNumbersShown && syncs === 5, 'The overview shows the badges like the desktop');
    change(0);
}

{
    const settings = {enable_animations: true, reducedMotion: 0};
    const REDUCE = 1, EASE_OUT_QUAD = 2;
    const fade = source.match(/^const SHORTCUT_NUMBER_FADE = \d+;/m)[0];
    const button = new Function('St', 'Clutter', `${fade} return {${method('syncShortcutNumber')}};`)(
        {Settings: {get: () => settings}, ReducedMotion: {REDUCE}}, {AnimationMode: {EASE_OUT_QUAD}});
    let opacity = 255, duration = 0, mode, transition = null;
    const badge = {
        visible: true, mapped: true, text: '1',
        get opacity() { return opacity; },
        set opacity(value) {
            if (duration)
                this.ease({opacity: value, duration, mode});
            else
                opacity = value;
        },
        ease(params) { transition = {...params, from: opacity}; },
        remove_transition(name) {
            assert(name === 'opacity', 'Only the opacity transition is replaced');
            transition = null;
        },
        hide() { this.visible = false; },
        show() { this.visible = true; },
        ensure_style() {},
        save_easing_state() {},
        restore_easing_state() { duration = 0; },
        set_easing_duration(value) { duration = value; },
        set_easing_mode(value) { mode = value; },
    };
    Object.assign(button, {_shortcutNumber: badge, _shortcutNumberHiding: false, _positionShortcutNumber() {}});
    const finish = () => {
        const {opacity: target, onComplete} = transition;
        transition = null;
        badge.opacity = target;
        onComplete?.();
    };

    button.syncShortcutNumber();
    const fadeOut = transition;
    assert(badge.visible && fadeOut?.opacity === 0 && fadeOut.duration === 150 && fadeOut.mode === EASE_OUT_QUAD,
        'Hiding a shown badge starts a 150 ms fade to zero');
    badge.opacity = 96;
    button.syncShortcutNumber();
    assert(badge.visible && badge.text === '1' && transition === fadeOut,
        'Repeated hides keep the transition and text');
    finish();
    assert(!badge.visible && badge.opacity === 0 && !button._shortcutNumberHiding,
        'Completing the fade hides the badge and clears the fade state');

    button.syncShortcutNumber(1);
    finish();
    button.syncShortcutNumber();
    badge.opacity = 96;
    button.syncShortcutNumber(2);
    assert(badge.visible && badge.text === '2' && transition?.from === 96 && transition.opacity === 255 &&
        !button._shortcutNumberHiding, 'Showing a new number reverses the fade from its current opacity');
    finish();
    assert(badge.visible && badge.opacity === 255, 'The reversed fade finishes with the badge fully shown');

    button.syncShortcutNumber();
    settings.reducedMotion = REDUCE;
    button.syncShortcutNumber();
    assert(!badge.visible && badge.opacity === 0 && !transition && !button._shortcutNumberHiding,
        'Reduced motion cancels the fade and hides immediately');

    settings.reducedMotion = 0;
    for (const [mapped, instantHide] of [[false, false], [true, true]]) {
        badge.mapped = true;
        button.syncShortcutNumber(2);
        finish();
        button.syncShortcutNumber();
        badge.mapped = mapped;
        button.syncShortcutNumber(undefined, instantHide);
        assert(!badge.visible && badge.opacity === 0 && !transition && !button._shortcutNumberHiding,
            'An unmapped badge or an instant hide request cuts an in-flight fade short');
    }
}
console.log('Taskbar shortcut numbers: numbering, geometry, Super edges and badge fades PASS');

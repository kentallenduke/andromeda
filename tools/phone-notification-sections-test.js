// No display, settings or D-Bus: gjs -m tools/phone-notification-sections-test.js
import {findPhoneNotificationLink, splitPhoneNotifications, phoneNotificationApp, foldPhoneNotificationBody, formatPhoneNotificationBody,
    phoneNotificationStack} from '../lib/phoneNotificationSections.js';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {notificationEdge} from '../lib/notificationEdge.js';
import {spring} from '../lib/spring.js';

const assert = (value, message) => { if (!value) throw new Error(message); };
const pixel = {id: 'pixel', name: 'Pixel', paired: true, connected: true, battery: {level: 72}};
const tablet = {id: 'tablet', name: 'Tablet', paired: true, connected: false};
const stranger = {id: 'stranger', paired: false};
const description = (id, timestamp, deviceId = null, remoteId = 'remote', isPhoneSource = true) =>
    ({id, timestamp, deviceId, remoteId, isPhoneSource});
const descriptions = [
    description('desktop', 8, 'pixel', 'remote', false),
    description('old-pixel', 1, 'pixel'),
    description('new-tablet', 10, 'tablet'),
    description('pair', 20, 'pixel', 'pair-request'),
    description('unpaired', 30, 'stranger'),
    description('own', 40),
    description('unknown', 50, 'gone'),
    description('new-pixel', 9, 'pixel', 'app|remote|id'),
    description('malformed', 60, 'pixel', ''),
];
const devices = [pixel, stranger, tablet];
const result = splitPhoneNotifications(descriptions, devices);
assert(result.computer.map(item => item.id).join() === 'desktop,pair,unpaired,own,unknown,malformed',
    'only mirrored notifications from our source and a paired device leave the computer, keeping its order');
assert(result.phones.map(section => section.device.id).join() === 'tablet,pixel', 'sections ordered by newest notification, including offline phones');
assert(result.phones[1].notifications.map(item => item.id).join() === 'new-pixel,old-pixel', 'cards newest first, remote ids are not reparsed');
assert(result.phones[1].device === pixel, 'device facts retained');
assert(descriptions[1].id === 'old-pixel' && devices[0] === pixel, 'inputs are not sorted or mutated');
const changed = splitPhoneNotifications(descriptions, [{...pixel, name: 'Renamed', battery: {level: 0}}, {...tablet, paired: false}]);
assert(changed.phones.length === 1 && changed.phones[0].device.name === 'Renamed' &&
    changed.phones[0].device.battery.level === 0 && changed.computer.some(item => item.id === 'new-tablet'),
    'rename, battery and unpair are derived from current facts');
assert(splitPhoneNotifications(descriptions, []).computer.length === descriptions.length, 'disabled or missing device list restores computer notifications');
assert(splitPhoneNotifications([], devices).phones.length === 0, 'no empty phone sections');
const phoneOnly = splitPhoneNotifications([descriptions[1]], devices);
assert(phoneOnly.computer.length === 0 && phoneOnly.phones.length === 1, 'phone-only tray has no empty computer part');
const ties = splitPhoneNotifications([description('one', 1, 'pixel'), description('two', 1, 'tablet'),
    description('three', 1, 'pixel')], devices);
assert(ties.phones.map(section => section.device.id).join() === 'pixel,tablet' &&
    ties.phones[0].notifications.map(item => item.id).join() === 'one,three', 'equal timestamps keep a stable order');
print('Phone notification sections: provenance, pairing, exclusions, order, empty parts and live facts PASS');

for (const [count, plates] of [[0, 0], [1, 0], [2, 1], [3, 2], [9, 2]]) {
    const cards = Array.from({length: count}, (_, i) => ({id: `card-${i}`}));
    const collapsed = phoneNotificationStack(cards);
    const expanded = phoneNotificationStack(cards, true);
    assert(collapsed.plates === plates && collapsed.visible.length === Math.min(1, count) &&
        (!count || collapsed.visible[0] === cards[0]), `${count} cards: collapsed shows only newest and caps plates at two`);
    assert(expanded.plates === 0 && expanded.visible.length === count && expanded.visible.every((card, i) => card === cards[i]),
        `${count} cards: expanded keeps the full order without plates`);
    assert(cards.length === count && expanded.visible !== cards, 'stack helpers never mutate or share the input array');
}
const stackCards = result.phones[1].notifications;
assert(phoneNotificationStack(stackCards).visible[0].id === 'new-pixel' &&
    phoneNotificationStack(stackCards.slice(1)).visible[0].id === 'old-pixel', 'removing newest promotes the next card');
assert(phoneNotificationStack([descriptions[2], ...stackCards]).visible[0] === descriptions[2], 'arrival becomes newest without expanding');
print('Collapsed phone stack: empty/1/2/3/9 cards, plate cap, newest-only visibility, promotion and arrivals PASS');

for (const [category, app] of [
    ['x-andromeda-phone-app:Messages', 'Messages'],
    ['x-andromeda-phone-app:  Chat: Work · 家族  ', 'Chat: Work · 家族'],
    ['x-andromeda-phone-app:', ''], ['x-andromeda-phone-app:  ', ''],
    ['email.arrived', ''], ['other:x-andromeda-phone-app:Messages', ''],
    [null, ''], [undefined, ''], [42, ''], [['Messages'], ''],
])
    assert(phoneNotificationApp(category) === app, `category parsing: ${category}`);
for (const [body, folded] of [
    ['Googlebook:\n\n 482913\t is your code\r\n', 'Googlebook: 482913 is your code'],
    [' one\u00a0\u2003two\u2028three ', 'one two three'], ['Already one line', 'Already one line'],
    [`New message${' \u034f\u200c\u00a0'.repeat(150)}${'\u2007\u200b'.repeat(20)}`, 'New message'],
    ['\u200c\u200done\u200d\u2029\u200ctwo\u200d\u200c', 'one two'],
    ['👨\u200d👩\u200d👧', '👨\u200d👩\u200d👧'],
    ['می\u200cخواهم', 'می\u200cخواهم'],
    ['', ''], [null, ''], [undefined, ''],
])
    assert(foldPhoneNotificationBody(body) === folded, `phone body folds to ${JSON.stringify(folded)}`);
print('Phone card fields: category parsing, whitespace and filler folding PASS');

const maxLink = `https://example.com/${'a'.repeat(2028)}`;
const exampleLink = 'https://example.com/a';
for (const [title, body, uri, host] of [
    ['New message', 'Look at https://www.reddit.com/r/gnome/comments/abc/', 'https://www.reddit.com/r/gnome/comments/abc/', 'reddit.com'],
    ['www.example.com/a', '', 'https://www.example.com/a', 'example.com'],
    ['', `${exampleLink}.`, exampleLink, 'example.com'],
    ['', `(See ${exampleLink}),`, exampleLink, 'example.com'],
    ['', `“${exampleLink}”`, exampleLink, 'example.com'],
    ['', `<${exampleLink}>`, exampleLink, 'example.com'],
    ['', '(see https://en.wikipedia.org/wiki/Mars_(planet))', 'https://en.wikipedia.org/wiki/Mars_(planet)', 'en.wikipedia.org'],
    ['HTTPS://Example.COM', '', 'HTTPS://Example.COM', 'example.com'],
    ['https://ex\u200bample.com/a', '', exampleLink, 'example.com'],
    [exampleLink, `See ${exampleLink}.`, exampleLink, 'example.com'],
    ['https://bücher.example/', '', 'https://bücher.example/', 'xn--bcher-kva.example'],
    [maxLink, '', maxLink, 'example.com'],
]) {
    const link = findPhoneNotificationLink(title, body);
    assert(link?.uri === uri && link.host === host, 'a single valid web link preserves the URI and gives a safe host label');
}
for (const [title, body] of [
    ['', 'https://x.example/abc…'], ['', '(https://x.example/abc...),'],
    ['', `“${exampleLink}”,“https://example.org/b”`],
    [exampleLink, 'www.example.com/b'], ['', 'ftp://www.example.com/'], ['', 'javascript:https://example.com/'],
    ['', 'file:///home/example.txt'], ['', 'https://localhost/'], ['', 'https://user@bank.example'], ['', 'https://@bank.example'],
    [`${maxLink}a`, ''], ['A regular notification', 'No link here'], ['reddit.com/r/gnome', 'bit.ly/example'],
]) {
    assert(findPhoneNotificationLink(title, body) === null, 'ambiguous, unsupported or truncated links are ignored');
}
print('Phone card links: candidates, trimming, deduplication, IDNA and rejection PASS');

// Exercise the actual tray's stock-group filters without loading Shell or St.
// In particular, a single computer row must remain clickable/dismissible even
// when its source also owns hidden mirrored notifications.
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.get_child('features/notifications.js').load_contents(null)[1]);
const motionSource = new TextDecoder().decode(root.get_child('lib/notificationMotion.js').load_contents(null)[1]);
const syncPill = new Function(motionSource.slice(motionSource.indexOf('export function syncNotificationPill'),
    motionSource.indexOf('// Measure outside allocation')).replace('export function', 'return function'))();
class Group {
    get expanded() { return this._expanded || this._notificationToMessage.size === 1; }
    close() { this.stockCloses++; }
    get_parent() { return this.wrapper; }
}
class Banner {
    constructor(notification) { this.notification = notification; this.classes = new Set(); this.style = null; }
    get_offscreen_redirect() { return 0; }
    set_offscreen_redirect() {}
}
const messageList = {NotificationMessageGroup: Group, NotificationMessage: Banner};
const main = {messageTray: {}};
const animation = {enabled: true, reduced: false};
const theme = {scale_factor: 1};
const Feature = new Function('MessageList', 'Clutter', 'notificationDuration', 'Gio', 'GLib', 'Pango', 'popupHeightDuration',
    'formatPhoneNotificationBody', 'syncNotificationPill', 'reserveNotificationPill', 'Main', 'updateNotificationStack',
    'MessageTray', 'BANNER_SHADOW', 'addSoftShadow', 'St', 'global', 'notificationEdge', source.slice(source.indexOf('export class NotificationsFeature'))
        .replace('export class NotificationsFeature', 'return class NotificationsFeature'))(messageList,
    {AnimationMode: {EASE_OUT_QUAD: 1}, OffscreenRedirect: {AUTOMATIC_FOR_OPACITY: 1},
        TextDirection: {LTR: 0, RTL: 1}, ActorAlign: {START: 0, CENTER: 1, END: 2}},
    () => 0, Gio, GLib, {EllipsizeMode: {END: 1, NONE: 0}, WrapMode: {WORD_CHAR: 2}},
    (actor, open) => actor?.mapped && open && animation.enabled && !animation.reduced ? 400 : 0,
    formatPhoneNotificationBody, syncPill, (content, _expand, thumbnail) => { content.thumbnail = thumbnail; },
    main, () => {}, {Urgency: {CRITICAL: 3}}, [], () => {}, {ThemeContext: {get_for_stage: () => theme}}, {}, notificationEdge);
const feature = new Feature({}, {});
feature._messages = new Map();
feature._clearingItems = new WeakSet();
let separated = new Set(['mirror']);
feature._phoneSections = {device: item => separated.has(item)};
const patched = [];
feature._injections = {overrideMethod(object, name, factory) {
    const original = object[name];
    object[name] = factory(original);
    patched.push({object, name, original});
}};
const group = new Group();
group.source = {notifications: ['mirror', 'computer']};
group.wrapper = {};
group.stockCloses = 0;
const closed = [];
group._notificationToMessage = new Map(group.source.notifications.map(item => [item,
    {disconnectObject(owner) { assert(owner === group, 'detach stock close interception'); }, close() { closed.push(item); }}]));
const state = {};
feature._filterPhoneGroup(group, state);
assert(group.expanded, 'mixed source with one computer row uses stock single-card click/close behavior');
assert(feature._computerNotifications(group).join() === 'computer', 'hidden mirrors excluded from computer group counts');
group.close();
assert(closed.join() === 'computer' && group.stockCloses === 0, 'computer-group dismissal never closes its phone cards');
feature._clearingItems.add(group.wrapper);
group.close();
assert(group.stockCloses === 1, 'footer Clear all retains stock dismissal of the entire source');
feature._clearingItems = new WeakSet();
separated = new Set();
assert(!group.expanded && feature._computerNotifications(group).length === 2, 'unpair or Phone Link off restores stock group count');
group.close();
assert(group.stockCloses === 2, 'no sections uses original close');
separated.add('mirror');
feature._disabling = true;
assert(!group.expanded, 'retained getter delegates to stock during disable');
const retainedClose = group.close;
for (const patch of patched)
    patch.object[patch.name] = patch.original;
delete group.expanded;
retainedClose();
assert(group.stockCloses === 3 && !group.expanded && !state.expandedProperty, 'retained method and restored property use stock behavior after disable');
print('Phone tray groups: mixed-source clicks, scoped dismissal, Clear all and disable fallback PASS');

// Run the actual signal hookup and banner sync with Shell's actor rendering stubbed.
const bannerFeature = new Feature({}, {});
const banner = new Banner({deviceId: pixel.id, source: {policy: {forceExpanded: false}}});
banner.expand = animate => {
    assert(!animate, 'new banner expands before GNOME starts the show motion');
    banner.expanded = true;
};
main.messageTray._banner = banner;
let childAdded, panelVisibilityChanged;
let queued = 0;
let scheduled = 0;
const groupUpdates = [];
let classified = false;
const work = {x: 100, width: 1200};
const panelBox = {
    visible: true,
    connectObject(_signal, callback) { panelVisibilityChanged = callback; },
};
main.layoutManager = {primaryIndex: 0, primaryMonitor: {x: 0, width: 1400}, panelBox,
    getWorkAreaForMonitor: () => work};
const pointer = {text_direction: 0};
Object.assign(bannerFeature, {
    _panel: {menu: {_boxPointer: pointer}},
    _bannerBin: {x_align: 1, connectObject(_signal, callback) { childAdded = callback; }},
    _messages: new Map(),
    _groups: new Map([[group, {}]]),
    _dirtyGroups: new Set(),
    _dirtyInteractions: new Set(),
    _dirtyMessages: new Set(),
    _phoneSections: {refresh() { classified = true; }, syncBanner() {}},
    _corners: {setBase() {}},
    _styleMessage(message) {
        assert(classified && queued === 1, 'classify and style the new banner before queuing its deferred sync');
        message.classes.add('andromeda-notification');
        this._messages.set(message, {});
    },
    _syncMessage() {},
    _positionBanner() {},
    _queueSync() { queued++; },
    _scheduleSync() { scheduled++; },
    _syncGroupInteraction(target) { groupUpdates.push(target); },
    _syncNotifications() { throw new Error('banner placement and hover reflowed the tray'); },
});
const bannerConnect = source.indexOf("        this._bannerBin.connectObject('child-added'");
new Function('Main', 'MessageList', source.slice(bannerConnect,
    source.indexOf('        this._bannerBehavior =', bannerConnect))).call(bannerFeature, main, messageList);
childAdded(bannerFeature._bannerBin, new Banner({}));
assert(!classified && !banner.classes.size && queued === 1, 'unrelated children only queue the deferred sync');
childAdded(bannerFeature._bannerBin, banner);
assert(banner.classes.has('andromeda-notification') && banner.expanded && queued === 2,
    'child-added styles and expands the current banner synchronously and still queues the deferred sync');
banner.get_preferred_width = () => [0, 400 * theme.scale_factor];
Feature.prototype._positionBanner.call(bannerFeature, banner);
assert(bannerFeature._bannerBin.translation_x === 376, 'a banner aligns to the work area without a bell allocation');
panelBox.visible = false;
panelVisibilityChanged();
bannerFeature._queueInteraction(group);
assert(queued === 2 && scheduled === 2 && bannerFeature._bannerPositionDirty,
    'hiding the panel queues only banner repositioning');
delete bannerFeature._positionBanner;
bannerFeature._flushSync();
assert(bannerFeature._bannerBin.translation_x === 476, 'the banner aligns to the monitor edge while the bar is hidden');
assert(groupUpdates.length === 1 && groupUpdates[0] === group && !bannerFeature._bannerPositionDirty,
    'a banner reposition in the same batch as hover updates only the hovered group');
panelBox.visible = true;
work.width = 416;
bannerFeature._positionBanner(banner);
assert(bannerFeature._bannerBin.translation_x === -8,
    'a 16 px inset keeps the banner flush with the far edge of a narrow work area');
work.width = 1200;
pointer.text_direction = 1;
theme.scale_factor = 2;
bannerFeature._positionBanner(banner);
assert(bannerFeature._bannerBin.translation_x === -152, 'RTL banners use the work area’s left edge and scaled inset');
delete main.messageTray._banner;
print('Banner insertion: synchronous styling, fresh phone classification and deferred alignment PASS');

// Emptying the last computer notification must retain its closing slot. Hiding
// the group here made the next card jump to y=0 while the popup still eased.
const closing = new Group();
closing.source = {notifications: []};
closing.wrapper = {};
closing._notificationToMessage = new Map();
closing.add_style_class_name = closing.remove_style_class_name = () => {};
let shrinking = true;
const tray = Object.assign(new Feature({}, {}), {_messages: new Map(),
    _view: {messages: [closing], _notificationSourceToGroup: new Map([[closing.source, closing]])},
    _panel: {menu: {isOpen: true}},
    _groups: new Map([[closing, {visible: true}]]), _watchGroup() {}, _updateGroup() {},
    _computerNotifications: () => [], _restoreCleared() {},
    _removalMotion: {has: item => shrinking && item === closing.wrapper, sync() {}}});
Feature.prototype._syncNotifications.call(tray);
assert(closing.visible, 'empty group remains in the list while its slot shrinks');
shrinking = false;
Feature.prototype._syncNotifications.call(tray);
assert(!closing.visible, 'an empty group has no slot after removal finishes');

// Use the real removal controller and list/group layouts: stock starts an inner
// row removal before removing its source's outer group wrapper.
let scale = 1;
const {ListLayout, GroupLayout} = new Function('GObject', 'Clutter', 'cardScale',
    source.slice(source.indexOf('const NotificationListLayout'), source.indexOf('export class NotificationsFeature')) +
    '\nreturn {ListLayout: NotificationListLayout, GroupLayout: NotificationGroupLayout};')(
    {registerClass: klass => klass}, {LayoutManager: class {}, TextDirection: {LTR: 0, RTL: 1},
        ActorBox: class { constructor(params) { Object.assign(this, params); } }}, () => scale);
let clock, time = 0, slowDown = 1;
const RemovalMotion = new Function('global', 'Clutter', 'GLib', 'adjustAnimationTime', 'animationElapsed', 'spring',
    motionSource.slice(motionSource.indexOf('export class NotificationRemovalMotion'), motionSource.indexOf('export function notificationDuration'))
        .replace('export class NotificationRemovalMotion', 'return class NotificationRemovalMotion'))(
    {stage: {peek_stage_views: () => [{get_refresh_rate: () => 60}]}},
    {Timeline: class {
        constructor({duration}) { this.duration = duration; clock = this; }
        connectObject(signal, callback) {
            assert(signal === 'new-frame', 'removal has one clock for all slots and the popup');
            this.callback = callback;
        }
        disconnectObject() { this.callback = null; }
        start() { this.running = true; }
        stop() { this.running = false; }
        step(ms = 1000 / 60) { time += ms * 1000; this.callback(); }
    }}, {get_monotonic_time: () => time}, ms => ms * slowDown, ms => ms / slowDown, spring);
function removalSlot(child, natural = () => 96) {
    return {child, visible: true, height: -1, width: 368, opacity: 255, scale_x: 1, scale_y: 1,
        get natural_height() { return this.height; },
        translation_y: 0, clip_to_allocation: false, layout_manager: {scalingEnabled: true},
        owners: new Map(), transitions: new Map(), box: {x1: 0, x2: 368, y1: 0, y2: 96},
        connectObject(signal, callback, owner) {
            assert(signal === 'destroy', 'removal watches real actor destruction');
            this.owners.set(owner, callback);
        },
        disconnectObject(owner) { this.owners.delete(owner); },
        get allocation() { return {...this.box, get_width: () => this.box.x2 - this.box.x1}; },
        get_preferred_height() { const height = this.height < 0 ? natural() : this.height; return [height, height]; },
        allocate(box) { this.box = box; },
        set_scale(x, y) { this.scale_x = x; this.scale_y = y; },
        ease(params) {
            if (!animation.enabled || animation.reduced || !this.child?.visible)
                params.onComplete();
            else
                this.stockEase = params;
        },
        add_transition(name, transition) { this.transitions.set(name, transition); },
        remove_transition(name) { this.transitions.delete(name); },
        destroy() {
            this.child?.destroy?.();
            for (const callback of [...this.owners.values()])
                callback();
            this.owners.clear();
            this.transitions.clear();
            this.destroyed = true;
        }};
}

{
    const ordinary = removalSlot({});
    const wide = removalSlot({has_style_class_name: name => name === 'andromeda-notification-content-group'});
    const view = {messages: [ordinary, wide].map(row => ({visible: true, get_parent: () => row})),
        get_children: () => [ordinary, wide]};
    const layout = new ListLayout(16);
    for (scale of [1, 2]) {
        for (const rtl of [false, true]) {
            view.get_text_direction = () => Number(rtl);
            const clip = {x1: 0, x2: 384 * scale, y1: 0, y2: 192};
            layout.vfunc_allocate(view, clip);
            assert(ordinary.box.x2 - ordinary.box.x1 === 368 * scale && wide.box.x2 - wide.box.x1 === 376 * scale &&
                wide.box.x1 >= clip.x1 && wide.box.x2 <= clip.x2, 'regular and wide rows both fit the viewport clip');
        }
    }
    scale = 1;
}

function removalFixture({twoFollowing = false} = {}) {
    const feature = new Feature({}, {});
    const group = Object.assign(new Group(), removalSlot(null));
    const notification = {};
    const message = {notification, visible: true};
    const inner = removalSlot(message);
    group.child = inner;
    message.get_parent = () => inner;
    group.source = {notifications: [notification]};
    group.visible = true;
    group._notificationToMessage = new Map([[notification, message]]);
    group._headerBox = {visible: false};
    group.add_style_class_name = group.remove_style_class_name = () => {};
    const outer = removalSlot(group, () => group.layout_manager.vfunc_get_preferred_height(group, 368)[1]);
    group.wrapper = outer;
    group.get_preferred_height = () => outer.get_preferred_height();
    group.get_text_direction = () => 0;
    group.layout_manager = new GroupLayout(feature._removalMotion = new RemovalMotion(() => feature._queueSync()));
    const following = {visible: true, get_parent: () => followingSlot};
    const followingSlot = removalSlot(following);
    const view = {messages: [group, following], _notificationSourceToGroup: new Map([[group.source, group]]),
        get_text_direction: () => 0,
        get_children: () => [outer, followingSlot]};
    if (twoFollowing) {
        const nextSlot = removalSlot({visible: true, get_parent: () => nextSlot});
        view.messages.push(nextSlot.child);
        view.get_children = () => [outer, followingSlot, nextSlot];
    }
    let syncPending = false;
    Object.assign(feature, {_view: view, _messages: new Map(), _groups: new Map([[group, {visible: true}]]),
        _panel: {menu: {isOpen: true, box: {mapped: true}}},
        _list: {mapped: true}, _clearingItems: new WeakSet(), _leavingItems: new WeakSet(),
        _popupMotion: {run: change => change()},
        _watchGroup() {}, _updateGroup() {}, _restoreCleared() {},
        _queueSync() { if (!this._disabling) syncPending = true; }});
    const listLayout = new ListLayout();
    const allocate = () => {
        listLayout.vfunc_allocate(view, {x1: 0, x2: 368, y1: 0, y2: 300});
        return view.messages.at(-1).get_parent().box.y1;
    };
    const dismissInner = () => {
        group.source.notifications = [];
        message.notification = null;
        feature._removeItem(inner, () => inner.ease({onComplete() {
            inner.destroy();
            group.child = null;
            group._notificationToMessage.delete(notification);
        }}), group);
    };
    const dismissOuter = () => feature._removeItem(outer, () => outer.ease({onComplete() {
        outer.destroy();
        view.messages.splice(view.messages.indexOf(group), 1);
        view._notificationSourceToGroup.delete(group.source);
    }}));
    const motion = feature._removalMotion;
    const popup = {height: 0};
    const flush = () => {
        if (motion.pending)
            motion.start(400, popup, 0, 0, () => {});
        if (syncPending) {
            syncPending = false;
            feature._syncNotifications();
        }
    };
    const complete = slot => {
        assert(motion.has(slot), 'custom motion owns the removal slot');
        motion.finish(slot);
        if (!motion.running)
            motion.destroy();
        flush();
    };
    assert(allocate() === (twoFollowing ? 192 : 96), 'following card starts below the notification');
    return {feature, group, inner, outer, followingSlot, allocate, dismissInner, dismissOuter, flush, complete};
}
{
    const {feature, group, inner, outer, allocate, dismissInner, dismissOuter, flush, complete} = removalFixture();
    dismissInner();
    assert(feature._removalMotion.has(inner) && !feature._removalMotion.has(outer) && group.visible && allocate() === 96,
        'last notification: inner removal keeps its empty group visible and allocated without jumping following cards');
    dismissOuter();
    assert(feature._removalMotion.has(outer), 'visible empty group enters custom outer removal motion');
    flush();
    assert(outer.height === 96 && clock.running,
        'outer removal starts at the retained slot height before the first spring frame');
    outer.height = 48;
    assert(allocate() === 48, 'following cards slide through the outer slot halfway through removal');
    complete(inner);
    assert(group.visible && allocate() === 48, 'inner completion retains the remaining outer removal slot');
    complete(outer);
    assert(allocate() === 0 && !feature._removalMotion._items.size && !clock.running,
        'following cards reach the collapsed position only when removal completes');
}
{
    const {feature, group, inner, allocate, dismissInner, flush, complete} = removalFixture();
    dismissInner();
    flush();
    inner.height = 48;
    assert(allocate() === 48, 'inner slot alone slides following cards while the source group remains');
    complete(inner);
    assert(!group.visible && allocate() === 0, 'last inner completion queues visibility sync even without an outer removal');
    feature._removalMotion.destroy();
    assert(!clock.running && !inner.owners.size, 'completed removal leaves no signal or clock');
}
for (const phase of ['queued', 'running']) {
    for (const ending of ['close', 'disable']) {
        const {feature, group, inner, outer, dismissInner, dismissOuter, flush} = removalFixture();
        dismissInner();
        dismissOuter();
        if (phase === 'running')
            flush();
        if (ending === 'close') {
            feature._panel.menu.isOpen = false;
            feature._syncNotifications();
        } else {
            feature._disabling = true;
            feature._removalMotion.destroy();
        }
        assert(inner.destroyed && outer.destroyed && !group._notificationToMessage.size &&
            !feature._removalMotion._items.size && !feature._removalMotion._groups.size &&
            !feature._removalMotion._positions.size && !clock.running && !inner.owners.size && !outer.owners.size,
        `${ending} while ${phase}: stock removals finish without retained slots, signals or clocks`);
    }
}
print('Notification removal: inner/outer slots, following-card slide, final visibility, close and disable cleanup PASS');

for (slowDown of [1, 2]) {
    const removal = new RemovalMotion();
    const slot = removalSlot({});
    const popup = {height: 200};
    let completed = 0;
    removal.resize(slot, 96, 0, 1);
    removal.start(1, popup, 200, 104, () => completed++);
    const lastFrame = 10 * slowDown;
    for (let frame = 1; frame < lastFrame; frame++) {
        clock.step(50);
        const [progress] = spring(380, 0.68, frame / (60 * slowDown));
        assert(clock.running && completed === 0 && slot.height === Math.round(96 * (1 - progress)) &&
            popup.height === Math.round(200 - 96 * progress),
        'each late frame advances at most one display interval on the shared spring');
    }
    clock.step(50);
    assert(!clock.running && completed === 1 && popup.height === 104 && !removal.has(slot),
        'the first spring crossing clamps at the exact target and finishes');
}
slowDown = 1;

{
    const {feature, inner, followingSlot, allocate, dismissInner, flush, complete} = removalFixture({twoFollowing: true});
    dismissInner();
    flush();
    inner.height = 60;
    assert(allocate() === 156, 'the first slot has already moved the surviving cards');
    feature._removeItem(followingSlot, () => followingSlot.ease({onComplete() {
        feature._view.messages.splice(feature._view.messages.indexOf(followingSlot.child), 1);
        followingSlot.destroy();
    }}));
    flush();
    assert(inner.height === 60 && followingSlot.height === 96 && allocate() === 156,
        'the second removal retains both painted slot heights');
    for (let i = 0; i < 4; i++)
        clock.step();
    const [progress] = spring(380, 0.68, 4 / 60);
    assert(inner.height === Math.round(60 * (1 - progress)) &&
        followingSlot.height === Math.round(96 * (1 - progress)), 'the shared clock uses both retained heights');
    assert(allocate() === inner.height + followingSlot.height, 'both slots shrink over the same interval');
    complete(inner);
    complete(followingSlot);
    assert(allocate() === 0, 'both slots reach zero');
}

animation.reduced = true;
{
    const {feature, inner, outer, allocate, dismissInner, dismissOuter} = removalFixture();
    dismissInner();
    dismissOuter();
    assert(inner.destroyed && outer.destroyed && allocate() === 0 &&
        !feature._removalMotion.running && !clock.running, 'reduced motion removes the slots during close');
}
animation.reduced = false;
{
    const motion = new RemovalMotion();
    const popup = {height: 100};
    const previousClock = clock;
    let completed = false;
    motion.start(0, popup, 100, 50, () => { completed = true; });
    assert(popup.height === 50 && completed && clock === previousClock,
        'a zero-duration removal finishes synchronously without a timeline');
}
print('Notification removal: ordinary slots retarget together and reduced motion jumps PASS');

{
    const motion = new RemovalMotion();
    const slot = removalSlot(null);
    const plates = removalSlot(null);
    const popup = {height: 326};
    motion.resize(slot, 74, 0, 400, () => slot.destroy());
    motion.start(400, popup, 326, 252, () => {});
    clock.step();
    assert(slot.height < 74 && 326 - popup.height === 74 - slot.height,
        'the first frame moves the slot and popup together');
    slot.height = 41;
    motion.resize(plates, 12, 6, 400);
    motion.measure(() => assert(slot.height === 0 && plates.height === 6,
        'popup measurement uses the endpoints of both phone slots and plates'));
    assert(slot.height === 41 && plates.height === 12, 'measurement preserves the displayed phone heights');
    motion.start(400, popup, 299, 252, () => {});
    clock.step();
    const first = slot.height;
    clock.step(120);
    const shrink = 41 - slot.height + 12 - plates.height;
    const [progress] = spring(380, 0.68, 2 / 60);
    assert(first < 41 && slot.height === Math.round(41 * (1 - progress)) && Math.abs(299 - popup.height - shrink) <= 1,
        'retargeting starts from current heights and a late frame does not skip geometry');
    motion.destroy();
    assert(slot.destroyed && plates.height === -1 && !motion.running && !clock.running,
        'phone removal teardown destroys the slot and unpins the plates');
}
print('Phone removal: endpoint measurement, mid-motion retarget and teardown PASS');

const sectionsSource = new TextDecoder().decode(root.get_child('features/phone/notificationSections.js').load_contents(null)[1]);
const themeContext = {scale_factor: 1};
const PlatesLayout = new Function('GObject', 'Clutter', 'St', 'global',
    sectionsSource.slice(sectionsSource.indexOf('const PhoneNotificationPlatesLayout'),
        sectionsSource.indexOf('const PhoneNotificationStackLayout')) + '\nreturn PhoneNotificationPlatesLayout;')(
    {registerClass: klass => klass},
    {LayoutManager: class {}, ActorBox: class { constructor(params) { Object.assign(this, params); } }},
    {ThemeContext: {get_for_stage: () => themeContext}}, {stage: {}});
const near = (actual, expected) => Math.abs(actual - expected) < 0.000001;
for (const scale of [1, 1.667]) {
    themeContext.scale_factor = scale;
    for (const direction of ['LTR', 'RTL']) {
        for (const count of [0, 1, 2]) {
            const plate = (height, visible) => ({visible, box: null,
                get_preferred_height(width) { this.forWidth = width; return [height * scale, height * scale]; },
                allocate(box) { this.box = box; }});
            const plateOne = plate(32, count > 0), plateTwo = plate(24, count > 1);
            // The farther plate is painted first, even when it is hidden.
            const container = {get_children: () => [plateTwo, plateOne], get_first_child: () => plateTwo,
                get_text_direction: () => direction};
            const box = {x1: 9, x2: 9 + 344 * scale, y1: 17, y2: 17 + 12 * scale,
                get_width() { return this.x2 - this.x1; }, get_height() { return this.y2 - this.y1; }};
            const platesLayout = new PlatesLayout();
            assert(platesLayout.vfunc_get_preferred_height(container).every(height => near(height, count * 6 * scale)),
                `${scale} ${direction} ${count} plates: reserve only the visible peeks`);
            platesLayout.vfunc_allocate(container, box);
            for (const [item, inset, peek, height] of [[plateOne, 12, 6, 32], [plateTwo, 24, 12, 24]]) {
                if (!item.visible) {
                    assert(item.box === null, `${scale} ${direction}: hidden plate is not allocated`);
                    continue;
                }
                assert(near(item.box.x1, box.x1 + inset * scale) && near(item.box.x2, box.x2 - inset * scale),
                    `${scale} ${direction}: plate inset ${inset} on both sides`);
                assert(near(item.box.y2, box.y1 + Math.round(peek * scale)) && near(item.box.y2 - item.box.y1, height * scale),
                    `${scale} ${direction}: plate keeps height ${height} and bottom peek ${peek}`);
                assert(near(item.forWidth, (344 - 2 * inset) * scale),
                    `${scale} ${direction}: plate height measured at its inset width`);
            }
        }
    }
}
print('Phone stack plates: scaled insets and peeks, LTR/RTL and hidden plates PASS');

// easeActor stands in for lib/motion.js: its curve argument becomes the stub's mode.
const HeightMotion = new Function('notificationDuration', 'rotateNotificationChevron', 'easeActor',
    'STANDARD_DECELERATE', 'STANDARD_ACCELERATE',
    motionSource.slice(motionSource.indexOf('export class NotificationHeightMotion'))
        .replace('export class NotificationHeightMotion', 'return class NotificationHeightMotion'))(
    (_actor, animate) => animate ? 200 : 0,
    (chevron, expanded, duration) => chevron.ease({rotation_angle_z: expanded ? 180 : 0, duration, mode: 'decelerate'}),
    (actor, params, curve = 'decelerate') => actor.ease({...params, mode: curve}), 'decelerate', 'accelerate');
const animatedActor = () => ({opacity: 255, visible: true, clip_to_allocation: false, rotation_angle_z: 180,
    height: 240, width: 344, pending: null, owners: new Map(),
    connectObject(signal, callback, owner) {
        assert(signal === 'destroy', `height motion tracks only real actor signals: ${signal}`);
        this.owners.set(owner, callback);
    },
    disconnectObject(owner) { this.owners.delete(owner); },
    remove_transition() { this.pending = null; }, show() { this.visible = true; },
    ease(params) {
        if (params.duration) {
            this.pending = params;
        } else {
            for (const key of ['height', 'opacity', 'rotation_angle_z']) {
                if (key in params)
                    this[key] = params[key];
            }
            params.onComplete?.();
        }
    },
});
const stackActor = animatedActor(), oldCard = animatedActor(), plateButton = animatedActor(), arrow = animatedActor();
const heightMotion = new HeightMotion(stackActor);
const layout = expanded => { oldCard.visible = expanded; plateButton.visible = !expanded; };
stackActor.get_preferred_height = () => [0, oldCard.visible ? 240 : 84];
const runMotion = (expanded, animate = true) => heightMotion.run(expanded, layout, () => [oldCard], () => [arrow], animate, () => [plateButton]);
runMotion(false);
assert(stackActor.pending.height === 84 && stackActor.pending.duration === 200 && stackActor.pending.mode === 'decelerate' &&
    stackActor.clip_to_allocation && oldCard.visible && plateButton.visible &&
    oldCard.pending.opacity === 0 && oldCard.pending.mode === 'accelerate' && plateButton.pending.opacity === 255 &&
    plateButton.pending.mode === 'decelerate' && plateButton.opacity === 0,
    'collapse clips and eases height at 200ms with M3 curves and opposite card/plate fades');
stackActor.height = 150;
oldCard.opacity = 100;
plateButton.opacity = 155;
arrow.rotation_angle_z = 60;
runMotion(true);
assert(stackActor.height === 150 && stackActor.pending.height === 240 && oldCard.opacity === 100 &&
    plateButton.opacity === 155 && arrow.rotation_angle_z === 60 &&
    oldCard.pending.opacity === 255 && plateButton.pending.opacity === 0,
    'mid-ease reversal retains current height, opacities and angle');
heightMotion.finish();
assert(!heightMotion.running && stackActor.height === -1 && !stackActor.clip_to_allocation &&
    oldCard.visible && !plateButton.visible && oldCard.opacity === 255 && plateButton.opacity === 255 && arrow.rotation_angle_z === 180,
    'finishing restores natural height, clip and opacities and hides plates');
runMotion(false, false);
assert(!heightMotion.running && !oldCard.visible && plateButton.visible && stackActor.height === -1,
    'animations off jumps to collapsed visibility with natural sizing');
runMotion(true);
heightMotion.destroy();
heightMotion.destroy(true);
assert(stackActor.height === -1 && !stackActor.clip_to_allocation && oldCard.opacity === 255 &&
    plateButton.opacity === 255 && arrow.rotation_angle_z === 0 && !oldCard.owners.size && !plateButton.owners.size && !arrow.owners.size,
    'teardown during motion restores heights, clip, fades, chevron and signal ownership');
print('Phone stack motion: 200ms M3 curves, inverse fades, reversal, completion, animations off and teardown PASS');

const dismissed = 2;
const Sections = new Function('MessageTray', sectionsSource.slice(sectionsSource.indexOf('export class PhoneNotificationSections'))
    .replace('export class PhoneNotificationSections', 'return class PhoneNotificationSections'))({NotificationDestroyedReason: {DISMISSED: dismissed}});
let trayClosed = false;
const sections = new Sections({_panel: {menu: {close({animate}) { assert(!animate, 'close tray before panel open'); trayClosed = true; }}}});
sections.phone = {_enabled: true, open(button) {
    assert(trayClosed && button === undefined && this.selectedId === pixel.id, 'select phone and open from taskbar pill');
}};
const destroys = [];
const notificationSource = {notifications: []};
const notice = id => {
    const notification = {source: notificationSource, destroy(reason) {
        destroys.push([id, reason]);
        notificationSource.notifications.splice(notificationSource.notifications.indexOf(notification), 1);
    }};
    notificationSource.notifications.push(notification);
    return notification;
};
const one = notice('one'), two = notice('two'), other = notice('other');
sections._devices = new Map([[one, pixel], [two, pixel], [other, tablet]]);
const stackTray = new Feature({}, {});
assert(stackTray.expandPhoneStack(one) === false, 'phone stack expansion requires tray sections');
stackTray._phoneSections = sections;
const top = {mapped: false}, lower = {mapped: true};
sections.messages.set(one, top);
sections.messages.set(two, lower);
sections.collapsed.add(pixel.id);
sections.sections.set(pixel.id, {deviceId: pixel.id, getCards: () => [top, lower], setExpanded(expanded) {
    assert(expanded, 'open the collapsed phone stack');
    sections.collapsed.delete(pixel.id);
}});
assert(stackTray.expandPhoneStack(other) === false && stackTray.expandPhoneStack(one) === false &&
    stackTray.expandPhoneStack(two) === false && sections.collapsed.has(pixel.id),
'only the mapped top card can expand the phone stack');
top.mapped = true;
assert(stackTray.expandPhoneStack(one) === true && !sections.collapsed.has(pixel.id) && stackTray.expandPhoneStack(one) === false,
    'a mapped top card expands its collapsed section once');
sections.clear(pixel.id);
assert(destroys.length === 2 && destroys.every(([, reason]) => reason === dismissed) &&
    notificationSource.notifications[0] === other, 'per-phone Clear uses DISMISSED and leaves other phones');
sections.clear(pixel.id);
assert(destroys.length === 2, 'stale Clear callbacks cannot dismiss a notification twice');
sections.open(pixel.id);
trayClosed = false;
sections.phone._enabled = false;
sections.clear(tablet.id);
sections.open(tablet.id);
assert(destroys.length === 2 && !trayClosed && sections.device(other) === null, 'retained callbacks and classification stop when Phone Link is off');
print('Phone section controls: scoped DISMISSED, stale callbacks, header opening and disabled guards PASS');

// Clear all slides rows out before closing them; a row that outlives its close
// (a phone source group keeping the phone's cards, ongoing phone notifications)
// must come back, or the tray stays blank and hides its placeholder.
const restoring = new Feature({}, {});
restoring._clearingItems = new WeakSet();
restoring._leavingItems = new WeakSet();
const row = (opacity, x, transitions = []) => ({opacity, translation_x: x, eased: null,
    get_transition(name) { return transitions.includes(name) ? {} : null; },
    ease(params) { this.eased = params; }});
const faded = row(0, 368);
restoring._clearingItems.add(faded);
restoring._restoreCleared(faded);
assert(!restoring._clearingItems.has(faded) && faded.eased?.opacity === 255 && faded.eased.translation_x === 0,
    'a row that survives Clear all slides back in and leaves the clearing set');
const sliding = row(120, 200, ['translation-x']);
restoring._clearingItems.add(sliding);
restoring._restoreCleared(sliding);
assert(restoring._clearingItems.has(sliding) && !sliding.eased, 'a row still sliding out is left to Clear all');
const leaving = row(0, 368);
restoring._clearingItems.add(leaving);
restoring._leavingItems.add(leaving);
restoring._restoreCleared(leaving);
assert(!leaving.eased, 'a row being removed does not flash back');
const untouched = row(0, 368);
restoring._restoreCleared(untouched);
restoring._restoreCleared(null);
assert(!untouched.eased, 'rows Clear all never touched are left alone');
const shown = row(255, 0);
restoring._clearingItems.add(shown);
restoring._restoreCleared(shown);
assert(!restoring._clearingItems.has(shown) && !shown.eased, 'a row closed without a slide only leaves the clearing set');
print('Tray rows after Clear all: surviving rows restored, leaving rows untouched PASS');

const remoteIcon = new Gio.ThemedIcon({name: 'test-app'});
const initialBody = 'Googlebook:\n\n\u034f\u200c\u00a0482913 is your code';

// Actual tray sync is shared by section cards and banners. A separate icon view
// leaves stock source/thumbnail actors available for Phone Link off and disable.
const cards = new Feature({}, {});
cards._messages = new Map();
cards._syncDismissButton = () => {};
cards._syncMessageText = () => {};
let phone = true;
cards._phoneSections = {device: () => phone ? pixel : null};
const actor = () => ({visible: true, classes: new Set(),
    add_style_class_name(name) { this.classes.add(name); }, remove_style_class_name(name) { this.classes.delete(name); }});
const fallbackIcon = new Gio.FileIcon({file: root.resolve_relative_path('icons/phone-symbolic.svg')});
const card = Object.assign(new Banner({gicon: remoteIcon, title: 'Reddit', phoneApp: 'Messages', body: initialBody,
    source: {title: 'Phone Link'}}), actor(), {
    icon: remoteIcon, _icon: {is_symbolic: false}, expanded: false, translation_x: 0, datetime: GLib.DateTime.new_now_local(),
    titleLabel: {clutter_text: {set(properties) { Object.assign(this, properties); }}},
    _bodyBin: {layout_manager: {expansion: 0}},
    body: initialBody, useBodyMarkup: false, _bodyLabel: {clutter_text: {}, setMarkup(text, markup) { this.text = text; this.markup = markup; }}});
const cardState = {row: false, targetExpanded: false, sourceIcon: actor(), sourceIconVisible: true, phoneIcon: actor(),
    phoneFallbackIcon: fallbackIcon, phoneIconEffect: {}, circle: actor(), meta: {}, titleRtl: false,
    expand: actor(), thumbnail: actor(), content: {}, pill: {count: {}}, line: {}, titleWrapMode: 0};
cards._messages.set(card, cardState);
cards._syncMessage(card, cardState);
assert(cardState.phoneIcon.gicon === remoteIcon && cardState.phoneIcon.visible && !cardState.sourceIcon.visible &&
    cardState.phoneIcon.classes.has('andromeda-notification-phone-icon') && cardState.phoneIconEffect.enabled &&
    !cardState.thumbnail.visible && !card._icon.visible && !card.classes.has('andromeda-notification-with-image') &&
    cardState.content.thumbnail === null, 'phone card fills its circle with the notification icon and reserves no thumbnail space');
assert(cardState.meta.text === '\u200e · Messages · now' && card._bodyLabel.text === 'Googlebook: 482913 is your code' &&
    card.body === initialBody, 'phone card meta names the app and the collapsed display shows folded text');
cardState.titleRtl = true;
cards._syncTimestamp(card, cardState);
assert(cardState.meta.text === '\u200f· Messages · now', 'inline RTL metadata starts with a directional separator');
cardState.titleRtl = false;
const maskIcon = new Gio.FileIcon({file: Gio.File.new_for_path('/cache/white.andromeda-icon-v1.symbolic.png')});
card.notification.gicon = Gio.Icon.deserialize(maskIcon.serialize());
cards._syncMessage(card, cardState);
assert(cardState.phoneIcon.gicon.equal(maskIcon) && cardState.phoneIconEffect.enabled &&
    cardState.phoneIcon.classes.has('andromeda-notification-phone-icon'),
    'serialized symbolic PNG hint reaches St unchanged, preserving existing geometry without decoding');
for (const icon of [remoteIcon, new Gio.FileIcon({file: Gio.File.new_for_path('/cache/photo.symbolic.png.andromeda-icon-v1.png')})]) {
    card.notification.gicon = icon;
    cards._syncMessage(card, cardState);
    assert(cardState.phoneIcon.gicon === icon && cardState.phoneIconEffect.enabled &&
        cardState.phoneIcon.classes.has('andromeda-notification-phone-icon'),
        'full-color icon updates keep original pixels and restore the round full-size view');
}
for (const app of ['', undefined, 'Reddit']) {
    card.notification.phoneApp = app;
    cards._syncTimestamp(card, cardState);
    assert(cardState.meta.text === '\u200e · now', 'unknown or duplicate app omitted');
}
cards._wrapMessage(card, true);
assert(card._bodyLabel.text === 'Googlebook: 482913 is your code' && card._bodyLabel.clutter_text.line_wrap &&
    card._bodyLabel.clutter_text.ellipsize === 0, 'expanded phone body uses folded text and stock wrapping');
assert(card.titleLabel.clutter_text.line_wrap && card.titleLabel.clutter_text.line_wrap_mode === 2 &&
    card.titleLabel.clutter_text.ellipsize === 0 && cardState.line.clip_to_allocation,
    'expansion wraps and clips the normal title while the stock expansion is below one');
card.body = card.notification.body = ' New\r\n\tmessage  with   spaces ';
cards._wrapMessage(card, false);
assert(card._bodyLabel.text === 'New message with spaces' && !card._bodyLabel.clutter_text.line_wrap &&
    card._bodyLabel.clutter_text.ellipsize === 1, 'live body changes fold again when collapsed');
assert(!card.titleLabel.clutter_text.line_wrap && card.titleLabel.clutter_text.line_wrap_mode === 0 &&
    card.titleLabel.clutter_text.ellipsize === 1 && !cardState.line.clip_to_allocation,
    'the completed collapse restores the one-line title');
cardState.card = {};
Object.assign(card.titleLabel.clutter_text, {line_wrap: true, line_wrap_mode: 2, ellipsize: 0});
cards._wrapMessage(card, false);
assert(card.titleLabel.clutter_text.line_wrap && card.titleLabel.clutter_text.ellipsize === 0,
    'collapsing the body leaves a content card title wrapped');
delete cardState.card;
for (const icon of [fallbackIcon, null]) {
    card.notification.gicon = icon;
    cards._syncMessage(card, cardState);
    assert(cardState.phoneIcon.gicon === fallbackIcon && !cardState.phoneIconEffect.enabled &&
        !cardState.phoneIcon.classes.has('andromeda-notification-phone-icon'), 'device fallback or missing icon uses the small phone glyph');
}
Object.assign(cards, {_groups: new Map(), _dirtyGroups: new Set(), _dirtyInteractions: new Set(), _dirtyMessages: new Set(), _scheduleSync() {}});
card.notification.gicon = new Gio.BytesIcon({bytes: new GLib.Bytes([1, 2, 3])});
cards._syncMessage(card, cardState, false, 3);
const hasStackCount = () => cardState.pill.count.visible && cardState.pill.count.text === '3' &&
    cardState.expand.visible && cardState.expand.accessible_name === 'Expand 3 notifications';
assert(hasStackCount(), 'the newest card shows the collapsed stack count');
card.notification.gicon = fallbackIcon;
cards._queueSync(card);
cards._flushSync();
assert(cardState.phoneIcon.gicon === fallbackIcon && hasStackCount(),
    'the queued icon fallback refresh preserves the count and accessible name');
const messageSignals = new Map();
card.connectObject = (...connections) => {
    for (let i = 0; i < connections.length - 1; i += 2)
        messageSignals.set(connections[i], connections[i + 1]);
};
const messageConnect = source.indexOf("        message.connectObject('expanded'");
new Function('message', 'group', 'state', source.slice(messageConnect,
    source.indexOf('        message._icon.connectObject', messageConnect))).call(cards, card, null, cardState);
const updateBody = body => {
    card.notification.body = body;
    card.body = Array.from(new Intl.Segmenter().segment(body), ({segment}) => segment).slice(0, 850).join('');
    card._bodyLabel.setMarkup(card.body.replace(/\n/g, ' '), card.useBodyMarkup);
    messageSignals.get('notify::body')(card);
};
const filler = ' \u034f\u200c\u00a0';
updateBody(`Offer available${filler.repeat(450)}Details follow`);
cards._flushSync();
assert(!card.body.includes('Details follow') && card._bodyLabel.text === 'Offer available Details follow',
    'the card keeps text beyond the stock body limit by folding before truncating');
card.useBodyMarkup = true;
const budgetedBody = `<b>Offer</b>${'a'.repeat(837)}👨\u200d👩\u200d👧`;
updateBody(`${budgetedBody}Extra`);
cards._flushSync();
assert(card._bodyLabel.text === budgetedBody && card._bodyLabel.markup,
    'the folded body keeps the first 850 graphemes and uses the stock markup flag');
card.useBodyMarkup = false;
updateBody('Updated phone notification');
cards._flushSync();
assert(card._bodyLabel.text === card.body && hasStackCount(), 'a queued body refresh also preserves the count and accessible name');
updateBody(`Updated${filler.repeat(150)}phone notification`);
assert(card._bodyLabel.text === card.body, 'stock rewrites the label before the queued sync');
cards._flushSync();
assert(card._bodyLabel.text === 'Updated phone notification' && hasStackCount(),
    'notify::body restores folded text after a filler-only update');
print('Phone card refresh: icon fallback and body updates preserve the collapsed stack count PASS');
card.notification.gicon = remoteIcon;
phone = false;
cards._syncMessage(card, cardState);
assert(cardState.sourceIcon.visible && !cardState.phoneIcon.visible && cardState.thumbnail.visible && card._icon.visible &&
    cardState.content.thumbnail === cardState.thumbnail && card.classes.has('andromeda-notification-with-image') &&
    card._bodyLabel.text === card.body.replace(/\n/g, ' ') && cardState.meta.text === '\u200e · Phone Link · now',
    'Phone Link off restores source icon, thumbnail, stock body and computer meta');
const bitmapIcon = new Gio.FileIcon({file: Gio.File.new_for_path('/cache/photo.png')});
for (const [icon, symbolic, image, label] of [
    [new Gio.ThemedIcon({name: 'dialog-information-symbolic'}), false, false, 'unresolved symbolic themed icon'],
    [new Gio.ThemedIcon({name: 'go-next-symbolic-rtl'}), false, false, 'unresolved directional symbolic icon'],
    [maskIcon, false, false, 'unresolved symbolic PNG'],
    [bitmapIcon, false, true, 'plain bitmap FileIcon'],
    [remoteIcon, true, false, 'theme fallback resolved by St'],
]) {
    card.icon = icon;
    card._icon.is_symbolic = symbolic;
    cards._syncMessage(card, cardState);
    assert(card._icon.visible === image && cardState.thumbnail.visible === image &&
        card.classes.has('andromeda-notification-with-image') === image &&
        cardState.content.thumbnail === (image ? cardState.thumbnail : null), `${label}: correct computer notification layout`);
}
card.icon = remoteIcon;
card._icon.is_symbolic = false;
print('Computer notification layout: unresolved symbolic icons, bitmap thumbnail and St fallback PASS');
card._bodyLabel.text = 'Stock computer body';
cards._syncMessage(card, cardState);
assert(card._bodyLabel.text === 'Stock computer body', 'computer cards never rewrite stock body text');
// A deferred sync can see a consent banner Shell already expanded.
// Later action/body syncs must preserve that expansion and its visible actions.
card.expanded = true;
cardState.targetExpanded = true;
card._actionBin = {visible: true};
card.unexpand = () => { throw new Error('styling collapsed an expanded consent banner'); };
for (let i = 0; i < 2; i++) {
    cards._syncMessage(card, cardState);
    assert(card.expanded && cardState.targetExpanded && card._actionBin.visible,
        'Andromeda preserves stock auto-expansion and visible consent actions on every banner sync');
}
phone = true;
cards._syncMessage(card, cardState);
cards._disabling = true;
cards._syncPhoneBody(card);
assert(!cardState.phoneBody && card._bodyLabel.text === card.body.replace(/\n/g, ' '), 'teardown restores stock body even before device classification is removed');
print('Phone card rendering: own round icon, glyph fallback, no thumbnail, app meta, folding, expansion and restoration PASS');

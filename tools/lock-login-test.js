// Auth reset, pending clock styles and hidden-parent ownership without D-Bus.
// Run with: gjs -m tools/lock-login-test.js
import './motion-test-utils.js';
import Cairo from 'cairo';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {readGreeterTheme, NEUTRAL_GREETER_PALETTE, GREETER_ROLES, greeterTint, greeterImageFits, snapshotGreeterImage,
    MAX_IMAGE_BYTES} from '../lib/greeterTheme.js';
import {LiveGreeterExport} from '../lib/greeterExport.js';
import {BOUNCER_DIM, curtainDim} from '../lib/lockCurtainDim.js';
import {resolveWallpaper, wallpaperIdentity} from '../lib/wallpaper.js';
import {decodeImage} from '../lib/widgets/imageData.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
const assert = (value, message) => {
    if (!value)
        throw new Error(message);
};

const loginSource = read('features/loginScreen.js');
let units = 1;
const placements = new Map();
const idles = new Map(), paints = new Map();
let sourceId = 0;
const motionSettings = {enable_animations: true, reducedMotion: 0};
const paintStage = {connect(_signal, callback) { paints.set(++sourceId, callback); return sourceId; },
    disconnect(id) { paints.delete(id); }, queue_redraw() {}};
const idleApi = {PRIORITY_DEFAULT_IDLE: 0, SOURCE_REMOVE: false,
    idle_add(_priority, callback) { idles.set(++sourceId, callback); return sourceId; },
    source_remove(id) { idles.delete(id); }};
const loginMain = {layoutManager: {panelBox: {visible: false}}};
const LoginScreen = new Function('scale', 'allocate', 'allocateCurtain', 'allocateBouncer', 'Main',
    'Clutter', 'GLib', 'global', 'St', 'AuthPromptStatus', 'easeCurtain', 'FROM_BOUNCER_TIME',
    `${loginSource.slice(loginSource.indexOf('class LoginScreen {'),
        loginSource.indexOf('export class LoginScreenFeature'))}\nreturn LoginScreen;`)(
    () => units, (actor, x, y, width, height) => placements.set(actor, {x, y, width, height}),
    () => {}, () => {}, loginMain, {AnimationMode: {EASE_OUT_QUAD: 1}, TextDirection: {RTL: 1}, ActorAlign: {FILL: 0}},
    idleApi, {stage: paintStage}, {Settings: {get: () => motionSettings}, ReducedMotion: {REDUCE: 1}, Side: {TOP: 0}},
    {VERIFICATION_SUCCEEDED: 4}, (progress, value, duration, onComplete) => progress.ease(value, {duration, onComplete}), 500);
const warming = new LoginScreen({}, {});
let syncs = 0, starts = 0;
warming.sync = () => syncs++;
const runIdle = () => {
    const [id, callback] = [...idles][0];
    idles.delete(id);
    callback();
};
warming._afterPagePaint(() => starts++);
assert(idles.size === 1 && !paints.size && !starts, 'warm-up must wait for queued user dressing');
runIdle();
assert(syncs === 1 && paints.size === 1 && !starts, 'layout/styles must settle before the paint gate');
[...paints.values()][0]();
assert(starts === 1 && !paints.size && !warming._pagePaint, 'the timer must start after exactly one painted frame');
warming._afterPagePaint(() => starts++);
warming._cancelPagePaint();
assert(!idles.size && !paints.size, 'disable before the idle must cancel all warm-up work');
warming._afterPagePaint(() => starts++);
runIdle();
warming._cancelPagePaint();
assert(!idles.size && !paints.size && starts === 1, 'disable after the idle must disconnect the pending paint');
print('Login transitions: deferred setup, paint-before-timer and cancellation at both warm-up stages PASS');
const user = {name: 'Alex'};
let resets = 0, begins = 0, shown = 0, paint, fade;
const textEntry = {clutter_text: {editable: true, has_key_focus: () => false}};
const passwordEntry = {clutter_text: {editable: true, has_key_focus: () => false}};
const dialog = {_user: user, _disableUserList: false,
    _authMenuButton: {_menu: {close() {}}}, _notListedButton: {show() {}},
    _userSelectionBox: {remove_transition() {}, get_transition() { return null; }, ease() {}},
    _ensureUserListLoaded() {}, _setUserListExpanded() {}, _userList: {grab_key_focus() {}}};
const login = new LoginScreen(dialog, {});
login._enabled = true;
login.page = 'bouncer';
login.queueSync = () => {};
login._syncProgress = () => {};
login._afterPagePaint = callback => { paint = callback; };
let transition = true;
login._progress = {remove_transition() { transition = false; },
    set value(value) { assert(value === 1 && !transition, 'switching must cancel the pending curtain ease'); }};
dialog._authPrompt = {_textEntry: textEntry, _passwordEntry: passwordEntry,
    remove_transition() {}, get_transition() { return null; }, ease(params) { fade = params.onComplete; }, hide() {}, reset() {
        resets++;
        assert(!textEntry.clutter_text.editable && !passwordEntry.clutter_text.editable,
            'clearing entries away from IM focus must temporarily disable editing');
        if (dialog._user) {
            begins++;
            login.page = 'bouncer';
        } else {
            assert(login._returning, 'reset callbacks must stay suppressed until cancellation finishes');
        }
    }};
dialog._showUserList = () => {
    assert(!login._returning, 'the explicit switcher request must run after the reset guard');
    shown++;
};
login.showUsers();
assert(login.page === 'users' && !shown && !resets && !transition,
    'switching must prepare the list without resetting PAM or rebuilding the outgoing user');
paint();
assert(!resets && !shown, 'the first painted frame must only start the fades');
fade();
assert(shown === 1 && resets === 1 && begins === 0 && dialog._user === null &&
    textEntry.clutter_text.editable && passwordEntry.clutter_text.editable,
    'fade completion must reset once, restore editing and show users without restarting authentication');
dialog._disableUserList = true;
login.showUsers();
assert(shown === 1 && resets === 1, 'disable-user-list must reject switching');
dialog._disableUserList = false;
login.showUsers();
paint();
login.page = 'bouncer';
fade();
assert(shown === 1 && resets === 1, 'selecting another page must invalidate the old fade completion');
dialog._authPrompt.reset = () => { throw new Error('cancel failed'); };
try {
    login._resetPrompt();
} catch (error) {
    assert(error.message === 'cancel failed', 'unexpected reset failure');
}
assert(!login._returning && textEntry.clutter_text.editable && passwordEntry.clutter_text.editable,
    'an auth reset failure must release the callback guard and restore editing');
print('Login switcher: paint/fade ordering, interruption, disabled list and reset failure cleanup PASS');

{
    const eases = [];
    let removed = 0, queued = 0, synced = 0, dressed = 0, banners = 0;
    const actor = (visible = true, opacity = 255) => ({visible, opacity, transitions: new Map(),
        show() { this.shownOpacity = this.opacity; this.visible = true; },
        hide() { this.visible = false; },
        remove_transition(name) { this.transitions.delete(name); removed++; },
        get_transition() { return null; },
        ease(params) {
            assert(params.duration === 150 && params.mode === 3, 'users fade must use 150 ms M3 deceleration');
            eases.push({actor: this, ...params});
            this.transitions.set('opacity', params);
        }});
    const prompt = actor(false, 0), back = actor(), signIn = actor();
    const selection = actor(true, 173), bottom = actor();
    const dialog = {_authPrompt: prompt, _userSelectionBox: selection, _bottomButtonGroup: bottom,
        _notListedButton: {reactive: true}, _fadeInBannerView() { banners++; }};
    const login = new LoginScreen(dialog, {});
    login.backButton = back;
    login.signInButton = signIn;
    login.page = 'users';
    login._switchingUsers = true;
    login.queueSync = () => queued++;
    login.sync = () => dressed++;
    login._syncProgress = () => { prompt.opacity = back.opacity = signIn.opacity = 255; synced++; };
    let progress = 0, transition = true;
    login._progress = {remove_transition(name) {
        assert(name === 'value', 'the curtain progress transition must be canceled');
        transition = false;
    }, get value() { return progress; }, set value(value) {
        assert(!transition && value === 1, 'curtain progress must settle before preparing the users fade');
        if (value !== progress) {
            progress = value;
            login._syncProgress();
        }
    }};
    login._showBouncerFromUsers();
    assert(login.page === 'bouncer' && login._toBouncer && !login._switchingUsers &&
        !dialog._notListedButton.reactive && banners === 1, 'choosing a user must prepare and guard the bouncer');
    assert(synced === 1 && prompt.visible && prompt.opacity === 1 && prompt.shownOpacity === 1 &&
        back.opacity === 1 && selection.opacity === 173,
    'the prompt must show at opacity 1 after progress notification without changing the list opacity');
    assert(!eases.length && idles.size === 1 && !paints.size, 'the users fade must wait for dressing and paint');
    runIdle();
    assert(dressed === 1 && !eases.length && paints.size === 1, 'dressing must finish before the users fade starts');
    [...paints.values()][0]();
    assert(eases.length === 5 && eases[0].actor === prompt && eases[0].opacity === 255 &&
        eases[1].actor === back && eases[1].opacity === 255 && eases[2].actor === signIn &&
        eases[2].opacity === 255 && eases[3].actor === selection && eases[3].opacity === 0 &&
        eases[4].actor === bottom && eases[4].opacity === 255 &&
        eases.filter(ease => ease.onComplete).length === 1 && eases[3].onComplete,
    'one painted frame must start both page fades with completion owned by the list');
    const finished = () => !login._toBouncer && !selection.visible && bottom.visible && prompt.visible &&
        [prompt, back, signIn, selection, bottom].every(actor => actor.opacity === 255 && !actor.transitions.size) &&
        dialog._notListedButton.reactive;
    selection.opacity = 0;
    selection.transitions.get('opacity').onComplete();
    assert(finished(), 'fade completion must hide the list, restore footer opacities and enable the pill');

    login.page = 'users';
    login._switchingUsers = true;
    prompt.opacity = 96;
    selection.visible = true;
    selection.opacity = 143;
    login._showBouncerFromUsers();
    assert(prompt.opacity === 96 && back.opacity === 1 && selection.opacity === 143 && eases.length === 5,
        'an interrupted chevron fade must retain the visible prompt and list opacities until paint');
    runIdle();
    [...paints.values()][0]();
    prompt.opacity = 120;
    selection.opacity = 70;
    bottom.opacity = 90;
    login._finishUsersFade();
    assert(finished(), 'interrupting before completion must reach the same final state');
    const calls = [removed, queued, synced];
    login._finishUsersFade();
    assert(finished() && [removed, queued, synced].every((value, i) => value === calls[i]),
        'finishing the users fade twice must be a no-op');
    login.page = 'users';
    selection.visible = true;
    const easesBefore = eases.length;
    login._showBouncerFromUsers();
    login._finishUsersFade();
    assert(!idles.size && !paints.size && eases.length === easesBefore && finished(),
        'finishing during the warm-up must cancel the pending fade');
    login._showBouncerFromUsers();
    runIdle();
    login._finishUsersFade();
    assert(!idles.size && !paints.size && eases.length === easesBefore && finished(),
        'finishing after the idle must disconnect the pending paint');
    const activated = loginSource.slice(loginSource.indexOf("this._patch(dialog, '_onUserListActivated'"),
        loginSource.indexOf("this._patch(dialog, '_showPrompt'"));
    assert(!loginSource.includes('cloneAndFadeOutActor') &&
        activated.includes('if (login._toBouncer || login._returning)'),
    'avatar activation must skip stock cloning and reject re-entry during either outgoing fade');
}
print('Login users fade: paint ordering, warm prompt, completion, interruption and re-entry guard PASS');

const footer = {visible: true};
const allocating = new LoginScreen({set_allocation() {}, _userSelectionBox: {visible: false},
    get_text_direction: () => 0,
    _bottomButtonGroup: footer, _notListedButton: {get_preferred_width: () => [0, 100]}, _bannerView: {visible: false}, _logoBin: {visible: false}}, {});
allocating._curtain = {area: {}};
allocating.page = 'bouncer';
allocating._background = {};
allocating._scrim = {};
allocating._veil = {};
allocating.queueSync = () => {};
for (units of [1, 2]) {
    const height = 768 * units;
    allocating.allocate({get_size: () => [1366 * units, height]});
    assert(Object.values(placements.get(footer)).every(value => value === 0),
        'the empty footer must have a zero allocation instead of the old accessibility box');
    assert([allocating._scrim, allocating._veil].every(actor => {
        const rect = placements.get(actor);
        return rect.x === 0 && rect.y === 0 && rect.width === 1366 * units && rect.height === height;
    }), 'both wallpaper surfaces must use the same full-dialog allocation at every UI scale');
}
print('Login layout: zero-sized empty footer and full-dialog wallpaper at both UI scales PASS');

{
    const clips = [];
    allocating._background.content = {get_preferred_width: () => 1536, get_preferred_height: () => 1536};
    allocating._background.set_clip = (...args) => clips.push(args);
    allocating.allocate({get_size: () => [1536, 960]});
    const placement = placements.get(allocating._background);
    assert(placement.x === 0 && placement.y === -288 && placement.width === 1536 && placement.height === 1536 &&
        clips[0].join() === '0,288,1536,960', 'Wallpaper keeps its preferred size and clips evenly into the dialog');
}

{
    const parent = () => ({children: [], disposed: false,
        get_children() {
            assert(!this.disposed, 'never read a disposed stock parent');
            return [...this.children];
        },
        remove_child(actor) {
            assert(!this.disposed, 'never remove from a disposed stock parent');
            this.children.splice(this.children.indexOf(actor), 1);
            actor.parent = null;
        },
        insert_child_at_index(actor, index) {
            assert(!this.disposed, 'never restore to a disposed stock parent');
            this.children.splice(index, 0, actor);
            actor.parent = this;
        },
        insert_child_below(actor, sibling) {
            this.insert_child_at_index(actor, this.children.indexOf(sibling));
        }});
    const manager = () => ({_menus: [], addMenu(menu, index = this._menus.length) {
        this._menus.splice(index, 0, menu);
    }, removeMenu(menu) {
        assert(!menu.isOpen, 'close the popup before transferring its modal manager');
        this._menus.splice(this._menus.indexOf(menu), 1);
    }});
    for (const rtl of [false, true]) {
        for (const dying of [false, true]) {
            const bottom = parent(), right = parent();
            const panelManager = manager(), stockManager = manager();
            const qs = {};
            right.insert_child_at_index(qs, 0);
            const pointer = {_arrowSide: 3, _userArrowSide: 2, _sourceAlignment: 0.5,
                updateArrowSide(side) { this._arrowSide = this._userArrowSide = side; },
                setPosition(actor, alignment) { this.source = actor; this.alignment = alignment; }};
            const menu = {_boxPointer: pointer, _arrowSide: 2, _arrowAlignment: 0.25, isOpen: true,
                close() { this.isOpen = false; },
                setSourceAlignment(alignment) { pointer._sourceAlignment = alignment; },
                actor: {style_class: 'stock-menu', add_style_class_name(name) { this.style_class += ` ${name}`; }}};
            const button = {_menu: menu, _manager: stockManager, style: 'stock-style',
                style_class: 'login-dialog-button a11y-button', y_align: 2, y_expand: false,
                child: {style_class: 'stock-icon', add_style_class_name(name) { this.style_class += ` ${name}`; }},
                get_parent() { return this.parent; }, get_text_direction: () => rtl ? 1 : 0,
                set(properties) { Object.assign(this, properties); },
                connectObject(_signal, callback) { this.onDestroy = callback; },
                disconnectObject() { this.onDestroy = null; },
                destroy() {
                    this.destroyed = true;
                    this.parent.remove_child(this);
                    this.onDestroy?.();
                }};
            const session = {};
            bottom.insert_child_at_index(session, 0);
            bottom.insert_child_at_index(button, 1);
            stockManager.addMenu(menu);
            loginMain.panel = {_rightBox: right, statusArea: {quickSettings: {container: qs}}, menuManager: panelManager};
            const dialog = {_a11yMenuButton: button};
            const login = new LoginScreen(dialog, {});
            for (let cycle = 0; cycle < 2; cycle++) {
                login._moveA11y();
                assert(right.children[0] === button && right.children[1] === qs &&
                    bottom.children.length === 1 && !stockManager._menus.length && panelManager._menus[0] === menu,
                'the existing button and menu must move immediately before QS, with one manager, in either direction');
                assert(button.style === null && button.style_class === 'panel-button andromeda-login-a11y' &&
                    button.child.style_class.includes('system-status-icon') && button.y_align === 0 && button.y_expand &&
                    menu._arrowSide === 0 && pointer._arrowSide === 0 && pointer._userArrowSide === 0 &&
                    menu._arrowAlignment === 1 && pointer._sourceAlignment === (rtl ? 0 : 1),
                'panel styling and downward end alignment must replace the stock footer appearance');
                if (dying) {
                    bottom.disposed = true;
                    Object.defineProperty(dialog, '_a11yMenuButton', {get() {
                        throw new Error('never read actors from the dying dialog');
                    }});
                }
                login._restoreA11y(dying);
                assert(!panelManager._menus.length && !login._a11y && right.children.length === 1,
                    'teardown must release the panel button and menu registration');
                if (dying) {
                    assert(button.destroyed && !stockManager._menus.length,
                        'the surviving panel button must be destroyed without restoring to the dying dialog');
                    login._restoreA11y(true);
                    break;
                }
                assert(bottom.children[0] === session && bottom.children[1] === button &&
                    button.style === 'stock-style' && button.style_class === 'login-dialog-button a11y-button' &&
                    button.child.style_class === 'stock-icon' && button.y_align === 2 && !button.y_expand &&
                    menu.actor.style_class === 'stock-menu' && stockManager._menus[0] === menu &&
                    menu._arrowSide === 2 && pointer._arrowSide === 3 && pointer._userArrowSide === 2 &&
                    menu._arrowAlignment === 0.25 && pointer._sourceAlignment === 0.5,
                'disable must restore the stock parent, index, styles, alignment and original menu manager');
            }
        }
    }
}
print('Login accessibility: panel ownership, LTR/RTL alignment, repeated restore and dying-dialog cleanup PASS');

const curtainSource = read('lib/lockCurtain.js');
const measureSource = curtainSource.slice(curtainSource.indexOf('function inkExtents('),
    curtainSource.indexOf('export function createCurtain'));
const ClockRowsLayout = new Function('Clutter', 'GObject', 'ROW_GAP',
    `${measureSource}\nreturn ClockRowsLayout;`)(
    {LayoutManager: class {}}, {registerClass() {}}, 0.14);
const label = ink => {
    // A color update invalidates the St label style. Until ensure_style(), its
    // internal ClutterText still exposes the previous Pango layout's metrics.
    let pending = true;
    const logical = {x: 0, y: 0, width: 164, height: 155};
    return {ensure_style() { pending = false; }, clutter_text: {
        get_resource_scale: () => 1,
        get_layout: () => ({get_pixel_extents: () => [pending ? {...ink, height: 96} : ink, logical]}),
    }};
};
const clock = {get_children: () => [label({x: 11, y: 32, width: 140, height: 92}),
    label({x: 9, y: 31, width: 138, height: 95})]};
const rows = new ClockRowsLayout();
assert(rows.vfunc_get_preferred_height(clock)[1] === 203,
    'pending label styles must be applied before clock ink determines its height (not 205)');
assert(rows.vfunc_get_preferred_width(clock)[1] === 164, 'clock width must retain tabular advances');
print('Curtain clock: pending St styles applied before Pango ink measurement PASS');

const {sizeCurtain, allocateCurtain} = new Function(
    `${curtainSource.match(/const LARGE_CLOCK_SIZE =[^;]+;/)[0]}\n` +
    curtainSource.slice(curtainSource.indexOf('export function sizeCurtain('),
        curtainSource.indexOf('// The same clock lift')).replaceAll('export ', '') +
    '\nreturn {sizeCurtain, allocateCurtain};')();
for (const [physicalWidth, physicalHeight, physicalScale, fontSize] of [
    [1366, 768, 1, 127], [2560, 1600, 1.667, 158], [3840, 2160, 1.5, 158], [5120, 2880, 2, 158],
]) {
    for (const uiScale of [1, 2]) {
        const width = Math.round(physicalWidth / physicalScale) * uiScale;
        const height = Math.round(physicalHeight / physicalScale) * uiScale;
        const curtain = {large: {style: 'original'}};
        sizeCurtain(curtain, null, uiScale);
        assert(curtain.large.style === 'original', 'a missing monitor must retain the clock style');
        sizeCurtain(curtain, {height}, uiScale);
        assert(curtain.large.style === `font-size: ${fontSize}px;`,
            'the shared lock/login font must retain laptop sizing and cap at 158 px above 960 dp');
        // Feed measured-size fixtures into the layout. The date/weather row
        // starts at 16px at text scale 1, independent of the large clock cap.
        const digitsHeight = Math.round(203 * fontSize / 158) * uiScale;
        const blockWidth = 320 * uiScale, blockHeight = digitsHeight + 44 * uiScale;
        Object.assign(curtain.large, {get_preferred_size: () => [0, 0, blockWidth, blockHeight]});
        curtain.digits = {get_preferred_height: () => [digitsHeight, digitsHeight]};
        curtain.lockIcon = {get_preferred_size: () => [0, 0, 20 * uiScale, 20 * uiScale]};
        curtain.charging = {visible: true,
            get_preferred_width: () => [0, 160 * uiScale],
            get_preferred_height: () => [0, 30 * uiScale]};
        for (const shift of [0, 1]) {
            const boxes = new Map();
            const iconY = allocateCurtain(curtain, width, height, 32 * uiScale, uiScale,
                (actor, x, y, width, height) => boxes.set(actor, {x, y, width, height}), shift);
            const block = boxes.get(curtain.large), icon = boxes.get(curtain.lockIcon);
            const charging = boxes.get(curtain.charging);
            assert(Math.abs(block.x + block.width / 2 - (width / 2 - shift * width / 4)) <= 1 &&
                Math.abs(block.y + digitsHeight / 2 - height / 2) <= 1,
            'digits must stay centered on the screen or the notification half, using their capped measured height');
            assert(block.y >= 60 * uiScale && block.y + block.height < iconY,
                'the entire clock/date block must stay below the panel and above the bottom icon');
            assert(icon.x + icon.width / 2 === width / 2 &&
                icon.y + icon.height / 2 === height - 96 * uiScale,
            'the lock icon must retain its bottom anchor at both screen sizes');
            assert(charging.x + charging.width / 2 === width / 2 &&
                charging.y === icon.y + icon.height + 8 * uiScale &&
                charging.y + charging.height <= height && charging.height === 30 * uiScale,
            'charging text must grow and remain centered below the bottom icon');
        }
    }
}
print('Curtain clock: capped lock/login sizing, date space, notification shift and bottom anchors PASS');

const {syncCurtainClock, freezeCurtainClockForProbe} = new Function('GLib',
    curtainSource.slice(curtainSource.indexOf('export function syncCurtainClock('),
        curtainSource.indexOf('export function sizeCurtain(')).replaceAll('export ', '') +
    '\nreturn {syncCurtainClock, freezeCurtainClockForProbe};')(GLib);
const clockLabels = [{text: '23'}, {text: '59'}];
const probeClock = {digits: {queue_relayout() {}, get_children: () => clockLabels, get_child_at_index: i => clockLabels[i]},
    date: {text: 'Original date'}, large: {accessible_name: 'Original name'}};
const restoreClock = freezeCurtainClockForProbe(probeClock);
const fixedClock = () => [...clockLabels, probeClock.date].map(item => item.text).join('|');
assert(fixedClock() === '07|30|Wed, Nov 4', 'probe measurements must use fixed digits and date');
for (const format of ['12h', '24h']) {
    syncCurtainClock(probeClock, {get_string: () => format});
    assert(fixedClock() === '07|30|Wed, Nov 4', 'a wall-clock/format notification must preserve probe ink');
}
restoreClock();
assert(fixedClock() === '23|59|Original date' && probeClock.large.accessible_name === 'Original name' &&
    !probeClock._probeTime, 'probe cleanup must restore text, accessibility and live time');
const liveTime = syncCurtainClock(probeClock, {get_string: () => '24h'});
assert(Math.abs(liveTime.to_unix() - GLib.DateTime.new_now_local().to_unix()) <= 1,
    'normal clock updates must resume after probe cleanup');
print('Curtain clock: fixed probe time survives notifications and restores live clock PASS');

class Widget {
    constructor() { this.states = new Set(); }
    add_accessible_state(state) { this.states.add(state); }
    remove_accessible_state(state) { this.states.delete(state); }
    get_accessible() {
        return {ref_state_set: () => this.states.size ? {contains_state: state => this.states.has(state)} : null};
    }
}
const a11ySource = read('lib/a11y.js').replace(/^import .*;\n/gm, '').replaceAll('export function ', 'function ');
const {stable, holdStable, destroyFromStockParent} = new Function('Atk', 'St',
    `${a11ySource}\nreturn {stable, holdStable, destroyFromStockParent};`)(
    {StateType: {HORIZONTAL: 1}}, {Widget});
const parent = new Widget();
const release = holdStable(parent);
destroyFromStockParent({get_parent: () => parent, destroy() {
    assert(parent.states.has(1), 'a hidden parent must keep a state while losing its child');
}});
assert(parent.states.has(1), 'a temporary destruction guard must preserve the longer-lived hold');
release();
assert(parent.states.size === 0, 'feature teardown must restore an originally empty stock state');
const first = holdStable(parent);
const second = holdStable(parent);
first();
first();
assert(parent.states.has(1), 'overlapping holds must survive out-of-order and repeated release');
second();
assert(parent.states.size === 0, 'the last overlapping hold must restore the original state');
stable(parent);
holdStable(parent)();
assert(parent.states.has(1), 'teardown must preserve a state supplied by another owner');
print('Accessibility: hidden removal, nested guards and stock-state restoration PASS');

// Exercise real focus policy with event streams, including combinations Shell can
// consume before a captured-event handler would ever see their key releases.
const bouncerSource = read('lib/bouncer.js');
{
    class AvatarChild extends Widget {
        constructor(params) { super(); Object.assign(this, params); }
    }
    class Initial extends AvatarChild {
        constructor(params) { super(params); this.clutter_text = {}; }
    }
    const fallback = new Function('St', 'Clutter', 'stable', 'holdStable',
        bouncerSource.slice(bouncerSource.indexOf('export function bouncerAvatarFallback('))
            .replace('export function ', 'function ') + '\nreturn bouncerAvatarFallback;')(
        {Bin: AvatarChild, Icon: AvatarChild, Label: Initial}, {ActorAlign: {CENTER: 1}}, stable, holdStable);
    const palette = {dropdown: '#3c3c3c', onPill: '#ffffff', surfaceContainerHigh: '#2b2b2b', onSurface: '#eeeeee'};
    const avatar = new Widget();
    avatar._user = null;
    avatar.child = {};
    Object.defineProperty(avatar, 'style', {set() { throw new Error('Avatar.style would re-enter stock update'); }});
    fallback(avatar, palette);
    assert(avatar.child.style_class === 'andromeda-avatar-initial' && avatar.child.style.includes(palette.dropdown) &&
        avatar.child.style.includes(palette.onPill) && avatar.child.child.icon_size === 96 &&
        avatar.child.child.x_align === 1 && avatar.child.child.y_align === 1 && !avatar.states.size,
    'a generic avatar must style its round child Bin, center the 96px icon, and release its accessibility hold');
    avatar._user = {get_real_name: () => ' Alex', get_user_name: () => 'alex'};
    fallback(avatar, palette);
    assert(avatar.child.text === 'A' && avatar.child.style.includes(palette.surfaceContainerHigh) && !avatar.states.size,
        'the shared lock/login fallback must still produce the user initial without changing Avatar.style');
    avatar.child = null; // Stock represents a real photo with a background image and no child.
    fallback(avatar, palette);
    assert(avatar.child === null && !avatar.states.size, 'a real user photo must retain stock rendering');
}
print('Avatar fallback: no recursive style writes, generic Bin/icon, lock/login initials and photo preservation PASS');

{
    let asked = 0;
    const dialog = {_showUserList() {}, _hideUserListAndBeginVerification() {},
        _askForUsernameAndBeginVerification() { asked++; },
        _hideUserListAskForUsernameAndBeginVerification() { this._askForUsernameAndBeginVerification(); }};
    // The stock button captures this method before the feature patches the instance.
    const clicked = dialog._hideUserListAskForUsernameAndBeginVerification.bind(dialog);
    const login = {_enabled: true, page: 'users',
        _patch(target, name, factory) { target[name] = factory(target[name]); }};
    const start = loginSource.indexOf("for (const name of ['_showUserList'");
    const end = loginSource.indexOf("        this._patch(dialog, '_hideUserList',", start);
    new Function('login', 'dialog', loginSource.slice(start, end)).call(login, login, dialog);
    clicked();
    assert(asked === 1 && login._otherUser && login._otherUsername === '',
        'the retained stock Other user handler must mark the username flow through its inner method call');
    login._enabled = false;
    login._otherUser = false;
    clicked();
    assert(asked === 2 && !login._otherUser, 'the inner username wrapper must fall through after disable');

    const entry = {};
    const label = {};
    const button = {reactive: false, can_focus: false, set(props) { Object.assign(this, props); }};
    const widget = {_label: label};
    const prompt = {_textEntry: entry, _entry: entry, _userWell: {child: widget}};
    const other = new LoginScreen({_authPrompt: prompt}, {});
    other._otherUser = true;
    other._promptUsers = new Map([[widget, {button}]]);
    other._syncOtherUser();
    assert(button.visible && button.opacity === 0 && !button.reactive && !button.can_focus,
        'step one must hide the name control while reserving its layout space');
    other._otherUsername = 'typed-user';
    prompt._entry = {};
    other._syncOtherUser();
    assert(button.visible && button.opacity === 255 && label.text === 'typed-user',
        'step two must reveal the same reserved pill with the submitted username');
}
print('Other user: retained stock button, disable fallback, hidden reserved name and typed password-step name PASS');

const eventTypes = {KEY_PRESS: 1, KEY_RELEASE: 2, BUTTON_PRESS: 3, BUTTON_RELEASE: 4, TOUCH_BEGIN: 5};
const keys = {KEY_Alt_L: 10, KEY_Alt_R: 11, KEY_Tab: 12, KEY_ISO_Left_Tab: 13};
const modifierNames = ['SHIFT', 'CONTROL', 'SUPER', 'META', 'HYPER', 'MOD5',
    'BUTTON1', 'BUTTON2', 'BUTTON3', 'BUTTON4', 'BUTTON5'];
const modifiers = Object.fromEntries(modifierNames.map((name, i) => [`${name}_MASK`, 1 << i]));
let filter, removed = 0;
const eventFlags = {NONE: 0, FLAG_SYNTHETIC: 1, FLAG_INPUT_METHOD: 2};
const focusClutter = {...keys, EventType: eventTypes, ModifierType: {...modifiers, MOD1_MASK: 1 << 15}, EventFlags: eventFlags,
    EVENT_PROPAGATE: false, EVENT_STOP: true, Event: {
        add_filter(stage, callback) { assert(stage === null, 'the input filter must not query event actors for a stage');
            filter = callback; return 1; },
        remove_filter(id) { assert(id === 1, 'remove exactly the installed input filter'); removed++; },
    }};
const stage = {key_focus: null};
const focusGlobal = {stage};
const BouncerFocus = new Function('Clutter', 'global',
    bouncerSource.slice(bouncerSource.indexOf('function focusable('),
        bouncerSource.indexOf('export function bouncerAvatarFallback('))
        .replace('export class BouncerFocus', 'class BouncerFocus') + '\nreturn BouncerFocus;')(focusClutter, focusGlobal);
const rootActor = {mapped: true, visible: true, opacity: 255, get_parent: () => null,
    contains: actor => controls.includes(actor) || actor === rootActor};
const control = () => ({reactive: true, can_focus: true, mapped: true, visible: true, opacity: 255,
    get_parent: () => rootActor, contains: () => false, grab_key_focus() { stage.key_focus = this; }});
const controls = Array.from({length: 6}, control);
let curtain = false;
const focus = new BouncerFocus(rootActor, () => curtain ? [] : controls);
focus.enable();
const event = (type, symbol = 0, state = 0, flags = eventFlags.NONE) => filter({type: () => type,
    get_key_symbol: () => symbol, get_state: () => state, get_flags: () => flags});
const down = (symbol, state = 0, flags) => event(eventTypes.KEY_PRESS, symbol, state, flags);
const up = (symbol, flags) => event(eventTypes.KEY_RELEASE, symbol, 0, flags);
const tapAlt = (symbol = keys.KEY_Alt_L) => { down(symbol); return up(symbol); };
controls[0].grab_key_focus();
for (let i = 1; i <= controls.length; i++) {
    // The release always propagates: an input method that saw the press must see it.
    assert(!tapAlt(i % 2 ? keys.KEY_Alt_L : keys.KEY_Alt_R) && stage.key_focus === controls[i % controls.length],
        'both Alt keys must advance once on release and wrap at the end');
}
// An input method re-injects each key; its copies must neither cycle nor cancel the tap.
down(keys.KEY_Alt_L);
down(keys.KEY_Alt_L, 0, eventFlags.FLAG_INPUT_METHOD);
up(keys.KEY_Alt_L);
up(keys.KEY_Alt_L, eventFlags.FLAG_INPUT_METHOD);
assert(stage.key_focus === controls[1], 'input-method copies of an Alt tap must advance exactly once');
controls[0].grab_key_focus();
controls[2].reactive = false;
controls[1].grab_key_focus();
tapAlt();
assert(stage.key_focus === controls[3], 'insensitive submit must be skipped');
controls[2].reactive = true;
for (const middle of [eventTypes.BUTTON_PRESS, eventTypes.BUTTON_RELEASE, eventTypes.TOUCH_BEGIN]) {
    down(keys.KEY_Alt_L);
    event(middle);
    assert(!up(keys.KEY_Alt_L) && stage.key_focus === controls[3], 'pointer/touch input cancels a lone Alt candidate');
}
for (const otherKey of [20, keys.KEY_Alt_R]) {
    down(keys.KEY_Alt_L);
    down(otherKey);
    up(otherKey);
    assert(!up(keys.KEY_Alt_L) && stage.key_focus === controls[3], 'Alt combinations must propagate without cycling');
}
for (const mask of Object.values(modifiers)) {
    down(keys.KEY_Alt_L, mask);
    assert(!up(keys.KEY_Alt_L) && stage.key_focus === controls[3], 'pre-held modifiers/buttons disqualify a tap');
}
down(20);
down(keys.KEY_Alt_L);
up(20);
assert(!up(keys.KEY_Alt_L), 'typing a key before Alt is also a combination');
curtain = true;
down(keys.KEY_Alt_L);
curtain = false;
assert(!up(keys.KEY_Alt_L) && stage.key_focus === controls[3], 'curtain-raising Alt must not also cycle focus');
const outside = {};
stage.key_focus = outside;
tapAlt();
assert(stage.key_focus === outside, 'an open popup outside the dialog keeps focus');
controls[0].grab_key_focus();
assert(down(keys.KEY_Tab) && stage.key_focus === controls[1], 'Tab must follow the footer control order');
up(keys.KEY_Tab);
assert(down(keys.KEY_ISO_Left_Tab, modifiers.SHIFT_MASK) && stage.key_focus === controls[0],
    'Shift+Tab must reverse the same focus order');
up(keys.KEY_ISO_Left_Tab);
assert(!down(keys.KEY_Tab, modifiers.CONTROL_MASK) && stage.key_focus === controls[0], 'Ctrl+Tab must keep stock behavior');
up(keys.KEY_Tab);
focus.destroy();
assert(removed === 1 && !focus._filter && focus._held.size === 0, 'teardown removes input and held-key state');
print('Alt focus: order, wrap, both keys, sensitivity, combinations, pointer, curtain and teardown PASS');

const {syncCurtainBackdrop} = new Function('clamp', 'addWallpaperBlur', 'BOUNCER_DIM', 'curtainDim',
    curtainSource.slice(curtainSource.indexOf('export function syncCurtainBackdrop(')).replace('export ', '') +
    '\nreturn {syncCurtainBackdrop};')(value => Math.max(0, Math.min(1, value)), actor => actor.blur, BOUNCER_DIM, curtainDim);
assert(curtainDim(true) === 0.24 && curtainDim(false) === 0.32, 'desktop curtain dim must follow the palette');
const scrim = {opacity: 255, blur: {opacity: 0}, get_effect() { return this.blur; }};
const veil = {visible: false, opacity: 0};
for (const actor of [scrim, veil]) {
    Object.defineProperty(actor, 'style', {set() { throw new Error('animation must never invalidate St styles'); }});
}
for (const card of [false, true]) {
    for (const light of [false, true]) {
        for (const powerSaving of [false, true]) {
            for (const progress of [-1, 0, 0.004, 0.25, 0.5, 0.75, 1, 2, 0.5, 0]) {
                const p = Math.max(0, Math.min(1, progress));
                scrim.blur.opacity = 1;
                syncCurtainBackdrop(scrim, veil, progress, powerSaving, card, light);
                const black = !light ? 0.32 : card ? 0.24 * (1 - p) : 0.24 + 0.08 * p;
                const white = card && light ? 0.24 * p : 0;
                assert(Math.abs(scrim.opacity / 255 * 0.32 - black) < 0.001 &&
                    Math.abs(veil.opacity / 255 * 0.24 - white) < 0.001,
                `wrong wallpaper opacities: card=${card} light=${light} powerSaving=${powerSaving} p=${p}`);
                assert(veil.visible === (card && light && p > 0), 'white veil must hide outside the light card and at p=0');
                assert(card || powerSaving ? scrim.blur.opacity === 0 :
                    Math.abs(scrim.opacity / 255 * scrim.blur.opacity - p) < 0.00001,
                'only full-screen bouncers blur wallpaper, compensated for the scrim opacity');
            }
        }
    }
}
print('Curtain backdrop: light/dark, card/full-screen veil at p=0/0.5/1, return, clamping and power saving PASS');

{
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-footer-test-XXXXXX'));
    const file = directory.get_child('palette.json');
    const lightButtons = {lightBackFill: '#bec69b', lightOnBackFill: '#151e02',
        lightPrimary: '#4c662b', lightOnPrimary: '#ffffff'};
    const data = {version: 1, ...NEUTRAL_GREETER_PALETTE,
        secondaryContainer: '#3f4a2a', onSecondaryContainer: '#dae2b5', primary: '#b1d18a', onPrimary: '#1f3701',
        theme: {seed: 0xff4285f4, style: 'tonal-spot', contrast: 'standard', light: true},
        lightSurfaceContainer: '#eff2e2', lightSurfaceContainerHigh: '#e9ecdc', lightSurfaceContainerHighest: '#e3e6d7',
        lightOnSurface: '#191d14', lightOnSurfaceVariant: '#44483d', lightError: '#ba1a1a'};
    const readExport = values => {
        GLib.file_set_contents(file.get_path(), JSON.stringify(values));
        return readGreeterTheme(directory.get_path());
    };
    const palette = values => readExport(values).palette;
    const retainsLightCard = value => value.light && value.card === data.lightSurfaceContainerHigh &&
        value.onCard === data.lightOnSurface && value.pill === data.lightSurfaceContainer;
    const retainsDarkButtons = value => value.secondaryContainer === data.secondaryContainer &&
        value.onSecondaryContainer === data.onSecondaryContainer && value.signIn === data.primary && value.onSignIn === data.onPrimary;
    try {
        const minimal = readExport({version: 1, primary: '#b1d18a', onPrimary: '#1f3701',
            onSurface: '#eeeeee', onSurfaceVariant: '#e0e0e0', surfaceContainerHigh: '#303030', error: '#ffb4ab'});
        assert(minimal.exported && !minimal.palette.light && minimal.palette.pill === '#2b2b2b' &&
            minimal.palette.signIn === '#b1d18a', 'V1 with only the required roles must keep the dark pill');
        const dark = readExport(Object.fromEntries(Object.entries({...data, surfaceContainer: '#282a24'})
            .filter(([role]) => !role.startsWith('light'))));
        assert(dark.exported && dark.shellTheme.light && !dark.palette.light && dark.palette.pill === '#282a24',
            'V1 without light roles must use the exported dark pill even in light mode');
        for (const blur of [true, false, undefined, null, 0, 1, 'false', {}, []]) {
            palette({...data, blur});
            const theme = readGreeterTheme(directory.get_path());
            assert(theme.exported && theme.blur === (typeof blur === 'boolean' ? blur : true),
                `greeter blur must default on unless explicitly boolean: ${JSON.stringify(blur)}`);
        }
        palette({version: 1, blur: false});
        assert(readGreeterTheme(directory.get_path()).blur,
            'invalid palette exports must retain neutral fallback blur');
        file.delete(null);
        assert(readGreeterTheme(directory.get_path()).blur, 'missing exports must retain neutral fallback blur');
        const installed = directory.get_child('installed');
        installed.make_directory(null);
        try {
            for (const blur of [true, false]) {
                palette({...data, blur});
                const process = Gio.Subprocess.new(['gjs', '-m', root.resolve_relative_path('tools/install-greeter-assets.js').get_path(),
                    file.get_path(), installed.get_path(), root.get_path()],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
                const [, stdout, stderr] = process.communicate_utf8(null, null);
                assert(process.get_successful(), `greeter installer failed: ${stdout} ${stderr}`);
                assert(readGreeterTheme(installed.get_path()).blur === blur,
                    'the install-time asset copier must preserve the exported blur field');
            }
        } finally {
            installed.get_child('palette.json').delete(null);
            installed.delete(null);
        }
        assert(retainsLightCard(palette(data)) && retainsDarkButtons(palette(data)),
            'old light exports must keep their light card/pill and the earlier footer colors');
        const updated = palette({...data, ...lightButtons});
        assert(retainsLightCard(updated) && updated.secondaryContainer === lightButtons.lightBackFill &&
            updated.onSecondaryContainer === lightButtons.lightOnBackFill && updated.signIn === lightButtons.lightPrimary &&
            updated.onSignIn === lightButtons.lightOnPrimary, 'light footer must use Back fill and primary pairs');
        for (const role of Object.keys(lightButtons)) {
            for (const invalid of [undefined, 'red; color: black']) {
                const partial = palette({...data, ...lightButtons, [role]: invalid});
                assert(retainsLightCard(partial) && retainsDarkButtons(partial),
                    `missing/invalid ${role} must keep earlier buttons without disabling the light palette`);
            }
        }
        assert(retainsDarkButtons(palette({...data, ...lightButtons, theme: {...data.theme, light: false}})),
            'dark mode must retain its button roles even when light roles are exported');
    } finally {
        file.delete(null);
        directory.delete(null);
    }
}
print('Greeter palette: V1 golden exports, light footer roles, incomplete/invalid roles and dark mode PASS');
print('Greeter blur: true/false, absent/non-boolean, missing/invalid export and install-time preservation PASS');

{
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-greeter-images-XXXXXX'));
    const jpeg = directory.get_child('test.jpg');
    const info = GdkPixbuf.Pixbuf.get_file_info;
    let decoderCalls = 0;
    GdkPixbuf.Pixbuf.get_file_info = () => {
        decoderCalls++;
        return [true, 2, 2];
    };
    try {
        const writeJpeg = (width, height, prefix = []) => GLib.file_set_contents(jpeg.get_path(), Uint8Array.from([
            0xff, 0xd8, ...prefix,
            0xff, 0xe1, 0, 6, 0xff, 0xc0, 0, 0, // A fake SOF inside APP1 must be skipped.
            0xff, 0xff, 0xc2, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0,
        ]));
        for (const [width, height, fits] of [[2560, 1600, true], [8192, 4096, true],
            [8192, 4097, false], [8193, 2, false], [0, 32, false]]) {
            writeJpeg(width, height);
            assert(greeterImageFits(jpeg, {headerOnly: true}) === fits, `JPEG SOF bounds for ${width}x${height}`);
        }
        writeJpeg(16, 16, Array.from({length: 512}, (_, i) => i % 2 ? 0x01 : 0xff));
        assert(!greeterImageFits(jpeg), 'SOF beyond the JPEG segment limit is rejected');
        for (const bytes of [[0xff, 0xd8, 0xff, 0xda], [0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 16, 0, 16, 1]]) {
            GLib.file_set_contents(jpeg.get_path(), Uint8Array.from(bytes));
            assert(!greeterImageFits(jpeg), 'JPEG with a missing or truncated SOF is rejected');
        }
        GLib.file_set_contents(jpeg.get_path(), 'P3\n1 1\n255\n0 0 0\n');
        assert(!greeterImageFits(jpeg, {headerOnly: true}) && !snapshotGreeterImage(jpeg) && decoderCalls === 0,
            'Shell-side validation rejects other formats without calling get_file_info');
        assert(greeterImageFits(jpeg) && decoderCalls === 1, 'Installer validation still probes other formats');
    } finally {
        GdkPixbuf.Pixbuf.get_file_info = info;
        jpeg.delete(null);
    }
    const png = GLib.base64_decode('iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAEElEQVR4nGOwCdCAIwZkDgBJ2gWhSEwHyAAAAABJRU5ErkJggg==');
    const header = new DataView(png.buffer, png.byteOffset, png.byteLength);
    for (const name of ['wallpaper', 'cover.jpg']) {
        const file = directory.get_child(name);
        GLib.file_set_contents(file.get_path(), png);
        const snapshot = snapshotGreeterImage(file);
        try {
            assert(snapshot && !snapshot.file.equal(file), `${name} must use a private snapshot`);
            for (const [width, height] of [[0, 2], [8193, 2], [8192, 8192]]) {
                header.setUint32(16, width);
                header.setUint32(20, height);
                GLib.file_set_contents(file.get_path(), png);
                assert(!snapshotGreeterImage(file), `${name} must reject ${width}x${height} before decoding`);
            }
            const [, contents] = snapshot.file.load_contents(null);
            assert(contents[19] === 4 && contents[23] === 2, `${name} snapshot must survive a replacement`);
            file.delete(null);
            file.make_symbolic_link(snapshot.file.get_path(), null);
            assert(!snapshotGreeterImage(file), `${name} must reject a symlink`);
        } finally {
            snapshot?.dispose();
            file.delete(null);
            header.setUint32(16, 4);
            header.setUint32(20, 2);
        }
        assert(!snapshot.file.get_parent().query_exists(null), 'Disposal must remove the private directory');
        snapshot.dispose();
    }
    const source = directory.get_child('source.png');
    GLib.file_set_contents(source.get_path(), png);
    const cleaned = snapshotGreeterImage(source);
    const cleanedDirectory = cleaned.file.get_parent();
    cleaned.file.delete(null);
    cleanedDirectory.delete(null);
    cleaned.dispose();
    cleaned.dispose();

    const blocked = snapshotGreeterImage(source);
    const blockedDirectory = blocked.file.get_parent();
    const extra = blockedDirectory.get_child('extra');
    extra.create(Gio.FileCreateFlags.PRIVATE, null).close(null);
    try {
        blocked.dispose();
        blocked.dispose();
        assert(!blocked.file.query_exists(null) && extra.query_exists(null),
            'A nonempty snapshot directory must not interrupt teardown');
    } finally {
        extra.delete(null);
        blockedDirectory.delete(null);
        source.delete(null);
    }
    directory.delete(null);
}
print('Greeter snapshots: safe disposal after external cleanup or a deletion error PASS');

{
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-greeter-export-XXXXXX'));
    const wallpaper = directory.get_child('wallpaper');
    const cover = directory.get_child('cover.jpg');
    const paletteFile = directory.get_child('palette.json');
    const stateFile = directory.get_child('state');
    const portrait = directory.get_child('portrait.png');
    const wide = directory.get_child('wide.png');
    const oversize = directory.get_child('oversize.png');
    const palette = {version: 1, ...NEUTRAL_GREETER_PALETTE,
        theme: {seed: 1, style: 'tonal-spot', contrast: 'standard', light: false}};
    const updated = {...palette, primary: '#123456', theme: {...palette.theme, seed: 2}};
    const monitor = {width: 2560, height: 1600};
    const warnings = [];
    const writer = new LiveGreeterExport(message => warnings.push(message));
    const overrides = {PROBE_OUT: directory.get_path(), PROBE_SESSION: 'gdm',
        ANDROMEDA_PROBE_GREETER_LIVE_DIR: directory.get_path()};
    const previous = Object.keys(overrides).map(name => [name, GLib.getenv(name)]);
    for (const [name, value] of Object.entries(overrides))
        GLib.setenv(name, value, true);
    const spawn = Gio.SubprocessLauncher.prototype.spawnv;
    try {
        const bytes = GLib.base64_decode('iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAEElEQVR4nGOwCdCAIwZkDgBJ2gWhSEwHyAAAAABJRU5ErkJggg==');
        for (const file of [wallpaper, cover])
            GLib.file_set_contents(file.get_path(), bytes);
        new Cairo.ImageSurface(Cairo.Format.RGB24, 1024, 4096).writeToPNG(portrait.get_path());
        GLib.file_set_contents(paletteFile.get_path(), JSON.stringify(palette));
        const identity = await wallpaperIdentity(wallpaper);
        const state = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256,
            JSON.stringify([wallpaper.get_uri(), identity, monitor.width, monitor.height]), -1);
        GLib.file_set_contents(stateFile.get_path(), state);

        const cancellable = new Gio.Cancellable();
        const metadata = await decodeImage(portrait, 1, cancellable, {mode: 'info'});
        let loaderBlocked = false;
        if (!metadata.recognized && metadata.width === -1 && metadata.height === -1) {
            // Info mode drops the loader error. A decode can confirm the sandbox denial.
            try {
                await decodeImage(portrait, 1, cancellable, {mode: 'box'});
            } catch (error) {
                if (!/D-Bus error:.*Operation not permitted/su.test(error.message))
                    throw error;
                loaderBlocked = true;
            }
        }

        const coverInputs = [];
        Gio.SubprocessLauncher.prototype.spawnv = function (argv) {
            coverInputs.push(argv[3]);
            return spawn.call(this, argv);
        };
        let lastSource = wallpaper;
        if (loaderBlocked) {
            print('Live greeter export: real helper cover checks SKIP (sandbox blocks Glycin)');
        } else {
            assert(metadata.recognized && metadata.width === 1024 && metadata.height === 4096,
                `The helper must recognize the 1024×4096 portrait, got ${JSON.stringify(metadata)}`);
            await writer.queue(updated, portrait, monitor);
            const exported = readGreeterTheme();
            assert(exported.exported && !exported.artworkRejected && exported.palette.signIn === updated.primary &&
                exported.shellTheme.seed === updated.theme.seed, 'A cropped portrait must publish the current palette');
            assert(coverInputs.length === 1 && coverInputs[0] === portrait.get_uri() && !warnings.length &&
                writer.imageWrites === 1 && exported.wallpaper?.equal(wallpaper) && exported.cover?.equal(cover),
            'The portrait must export both greeter images successfully');
            const [format, width, height] = GdkPixbuf.Pixbuf.get_file_info(cover.get_path());
            assert(format?.get_name() === 'jpeg' && width === monitor.width && height === monitor.height,
                `The portrait must export a ${monitor.width}×${monitor.height} cover.jpg, got ${width}×${height}`);
            lastSource = portrait;
            print('Live greeter export: real helper crops the portrait to monitor size PASS');

            new Cairo.ImageSurface(Cairo.Format.RGB24, 8193, 4).writeToPNG(wide.get_path());
            const [wideFormat, wideWidth, wideHeight] = GdkPixbuf.Pixbuf.get_file_info(wide.get_path());
            assert(wideFormat && wideWidth === 8193 && wideHeight === 4,
                'The loader must recognize the 8193×4 PNG before the helper applies its size limit');
            await writer.queue(palette, wide, monitor);
            const rejected = readGreeterTheme();
            assert(rejected.artworkRejected && rejected.palette.signIn === palette.primary &&
                rejected.shellTheme.seed === palette.theme.seed, 'A rejected cover still publishes the current palette');
            assert(coverInputs.length === 2 && coverInputs[1] === wide.get_uri() &&
                warnings.length === 1 && warnings[0].includes('dimensions are too large') &&
                writer.imageWrites === 1 && wallpaper.query_exists(null) && cover.query_exists(null) &&
                !rejected.wallpaper && !rejected.cover,
            'A cover rejected for native dimensions must hide both stale images from the greeter');
            print('Live greeter export: real helper rejects a cover over the native size limit PASS');
        }

        GLib.file_set_contents(oversize.get_path(), bytes);
        const stream = oversize.open_readwrite(null);
        try {
            stream.truncate(MAX_IMAGE_BYTES + 1, null);
        } finally {
            stream.close(null);
        }
        const coversBeforeOversize = coverInputs.length;
        const writesBeforeOversize = writer.imageWrites;
        const identityBeforeOversize = await wallpaperIdentity(wallpaper);
        const stateBeforeOversize = new TextDecoder().decode(stateFile.load_contents(null)[1]);
        await writer.queue(updated, oversize, monitor);
        const oversizeTheme = readGreeterTheme();
        assert(oversizeTheme.artworkRejected && oversizeTheme.palette.signIn === updated.primary &&
            oversizeTheme.shellTheme.seed === updated.theme.seed, 'An oversize wallpaper still publishes the current palette');
        assert(coverInputs.length === coversBeforeOversize && writer.imageWrites === writesBeforeOversize &&
            JSON.stringify(await wallpaperIdentity(wallpaper)) === JSON.stringify(identityBeforeOversize) &&
            new TextDecoder().decode(stateFile.load_contents(null)[1]) === stateBeforeOversize,
        'Reject an oversize wallpaper before decoding or writing artwork or state');
        await writer.queue(palette, lastSource, monitor);
        const restored = readGreeterTheme();
        assert(!restored.artworkRejected && restored.wallpaper.equal(wallpaper) && restored.cover.equal(cover) &&
            writer.imageWrites === writesBeforeOversize, 'Reverting to the last complete artwork makes it visible again');
    } finally {
        writer.disable();
        Gio.SubprocessLauncher.prototype.spawnv = spawn;
        for (const [name, value] of previous) {
            if (value === null)
                GLib.unsetenv(name);
            else
                GLib.setenv(name, value, true);
        }
        for (const file of [oversize, wide, portrait, stateFile, paletteFile, cover, wallpaper, directory]) {
            if (file.query_exists(null))
                file.delete(null);
        }
    }
}
print('Live greeter export: oversize wallpaper publishes its palette without writing artwork PASS');

{
    const source = read('features/dynamicColor.js');
    const writes = [], live = [];
    let blur = false, cached, livePalette, liveWallpaper, cacheWrite;
    let greeterWrites = Promise.resolve();
    const exportGreeterBlur = value => greeterWrites = greeterWrites.then(() => {
        cached = {...cached, blur: value};
        livePalette = {...livePalette, blur: value};
    });
    const main = {sessionMode: {currentMode: 'user'},
        layoutManager: {primaryMonitor: {width: 1366, height: 768}, primaryIndex: 0}};
    const Feature = new Function('Gio', 'GLib', 'Main', 'global', 'hexFromArgb', 'GREETER_ROLES', 'writeText', 'exportGreeterBlur',
        source.slice(source.indexOf('let appReachWrites'), source.indexOf('const seedCache')) +
        `return class {${source.slice(source.indexOf('    _trackWork('), source.indexOf('    async _apply()'))}
        ${source.slice(source.indexOf('    async _exportGreeterPalette('), source.indexOf('    // Custom gives'))}};`)(
        Gio, {get_user_cache_dir: () => '/fixture', build_filenamev: parts => parts.join('/')}, main,
        {display: {get_monitor_scale: () => 1}}, () => '#123456', GREETER_ROLES,
        async (_file, json) => {
            if (cacheWrite)
                await cacheWrite;
            cached = JSON.parse(json);
            writes.push(cached);
        }, exportGreeterBlur);
    const feature = new Feature();
    const inputs = {generation: {}, wallpaperUri: 'file:///wallpaper.png', seed: 1,
        shellStyle: 'tonal-spot', contrast: 'standard', isLight: false};
    Object.assign(feature, {_enabled: true, _applyGeneration: inputs.generation,
        _settings: {get_boolean: () => blur},
        _liveGreeter: {queue: (palette, file) => greeterWrites = greeterWrites.then(() => {
            live.push(palette);
            livePalette = palette;
            liveWallpaper = file;
        })}});
    const scheme = {primaryPalette: {tone: () => 0}, secondaryPalette: {tone: () => 0}};
    const palette = {scheme, roles: {}};
    await feature._exportGreeterPalette(palette, palette, inputs);
    await feature.whenIdle();
    assert(cached.blur === false && live.at(-1).blur === false,
        'the first theme apply must export the current switch to cache and live assets');
    for (const value of [true, false, true]) {
        const before = writes.length;
        const dedupe = feature._greeterExport;
        blur = value;
        // A blur-only patch changes the file without changing dynamicColor's cache.
        cached = {...cached, blur};
        await feature._exportGreeterPalette(palette, palette, inputs);
        await feature.whenIdle();
        assert(writes.length === before + 1 && cached.blur === value && live.at(-1).blur === value &&
            feature._greeterExport !== dedupe,
        'the next full export must include blur in its dedupe key and keep both palettes current');
        await feature._exportGreeterPalette(palette, palette, inputs);
        await feature.whenIdle();
        assert(writes.length === before + 1, 'an identical full export must still skip the cache write');
    }
    assert(!Object.hasOwn(live.at(-1), 'wallpaperUri'), 'the live palette must omit the private source URI');
    let finishCacheWrite;
    cacheWrite = new Promise(resolve => { finishCacheWrite = resolve; });
    blur = false;
    const exporting = feature._exportGreeterPalette(palette, palette, inputs);
    blur = true;
    await exportGreeterBlur(blur);
    finishCacheWrite();
    await exporting;
    await feature.whenIdle();
    assert(cached.blur === true && livePalette.blur === true,
        'a toggle after capture must patch both palettes after the stale full export');
    cacheWrite = null;

    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-slideshow-test-XXXXXX'));
    const slide = directory.get_child('first slide.png');
    const slideshow = directory.get_child('slideshow.xml');
    const cache = directory.get_child('greeter-palette.json');
    const installed = directory.get_child('installed');
    const image = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAEElEQVR4nGOwCdCAIwZkDgBJ2gWhSEwHyAAAAABJRU5ErkJggg==';
    try {
        GLib.file_set_contents(slide.get_path(), GLib.base64_decode(image));
        GLib.file_set_contents(slideshow.get_path(), `<background><static><duration>60</duration><file>${slide.get_path()}</file></static></background>`);
        const resolved = await resolveWallpaper(slideshow, null);
        await feature._exportGreeterPalette(palette, palette, {...inputs, wallpaperUri: slideshow.get_uri(),
            wallpaper: [[slideshow.get_uri(), 'slideshow identity'], [resolved.get_uri(), 'image identity']]});
        await feature.whenIdle();
        assert(cached.wallpaperUri === slide.get_uri() && liveWallpaper.equal(slideshow),
            'a slideshow export must cache the resolved image URI and retain the original URI for live export');
        GLib.file_set_contents(cache.get_path(), JSON.stringify(cached));
        installed.make_directory(null);
        const installer = root.resolve_relative_path('tools/install-greeter-assets.js').get_path();
        const helper = Gio.Subprocess.new(['gjs', '-m', installer, cache.get_path(), installed.get_path()],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
        const [, , stderr] = helper.communicate_utf8(null, null);
        assert(helper.get_successful() && GLib.base64_encode(installed.get_child('wallpaper').load_contents(null)[1]) === image,
            `the helper must copy the slideshow image bytes: ${stderr}`);
    } finally {
        for (const file of [installed.get_child('wallpaper'), installed.get_child('palette.json'), installed,
            cache, slideshow, slide, directory]) {
            if (file.query_exists(null))
                file.delete(null);
        }
    }
    print('Greeter slideshow export: resolved image URI and installed image bytes PASS');

    const before = writes.length;
    for (const mode of ['unlock-dialog', 'gdm']) {
        main.sessionMode.currentMode = mode;
        blur = false;
        await feature._exportGreeterPalette(palette, palette, inputs);
        await feature.whenIdle();
        assert(writes.length === before, 'full exports must only write in the user session');
    }
}
print('Greeter full export: current blur, unchanged dedupe, subsequent full exports, toggle during write and session modes PASS');

{
    const source = read('extension.js');
    const main = {sessionMode: {currentMode: 'user'}};
    let blur = false;
    const exports = [], warnings = [];
    let failImport = false, failExport = false;
    const Extension = new Function('Main', 'loadExport', 'console',
        `return class {${source.slice(source.indexOf('    _featureKey('),
            source.indexOf('    // enable() is synchronous once a module is loaded.'))}
        };`.replace("import('./lib/greeterExport.js')", 'loadExport()'))(main,
        async () => {
            if (failImport)
                throw new Error('import failed');
            return {exportGreeterBlur: async value => {
                if (failExport)
                    throw new Error('export failed');
                exports.push(value);
            }};
        }, {warn: message => warnings.push(message)});
    const callbacks = [];
    const extension = new Extension();
    Object.assign(extension, {_runtimeEnabled: true, _compatibility: {magicAvailable: true},
        _loadGeneration: {}, _features: new Map(), _settingsSignals: [],
        _syncFilesComputer() {},
        _settings: {get_boolean(key) { return key === 'popup-blur-enabled' ? blur : true; }, connect(signal, callback) {
            assert(signal === 'changed::popup-blur-enabled', 'the owner must watch the master switch');
            callbacks.push(callback);
            return callbacks.length;
        }}});
    const start = source.indexOf("        if (Main.sessionMode.currentMode !== 'gdm') {");
    new Function('Main', 'PowerSaverWatch', 'PowerSaverAnimations',
        source.slice(start, source.indexOf('        this._syncFeatures();', start))).call(extension, main,
        class { active = false; destroy() {} }, class { enable() {} disable() {} });
    assert(callbacks.length === 1 && extension._settingsSignals[0] === 1,
        'the toggle listener must belong to the extension and be tracked for disable');
    for (const value of [false, true, false]) {
        blur = value;
        await callbacks[0]();
        assert(exports.at(-1) === value && !extension._features.has('dynamic-color'),
            'the extension must export toggles with Dynamic Color absent');
    }
    const before = exports.length;
    for (const mode of ['unlock-dialog', 'gdm']) {
        main.sessionMode.currentMode = mode;
        await callbacks[0]();
        assert(exports.length === before, 'blur-only exports must only start in user mode');
    }
    main.sessionMode.currentMode = 'user';
    const pending = callbacks[0]();
    extension._loadGeneration = null;
    await pending;
    assert(exports.length === before, 'disable during the dynamic import must cancel the export');
    extension._loadGeneration = {};
    failImport = true;
    await callbacks[0]();
    failImport = false;
    failExport = true;
    await callbacks[0]();
    assert(warnings.length === 2, 'import/export failures must warn without an unhandled rejection');

    const registry = source.slice(source.indexOf('const FEATURES = ['), source.indexOf('const featureModules ='));
    assert(!registry.includes("['popup-blur',"), 'popup blur must never be registered in any session mode');
    const modes = ['user', 'unlock-dialog', 'gdm'];
    for (const mode of modes) {
        main.sessionMode.currentMode = mode;
        for (const value of [false, true]) {
            blur = value;
            assert(extension._wantsFeature('osd', modes), 'the blur key must not gate non-lock features');
        }
    }
    extension._runtimeEnabled = false;
    assert(!extension._wantsFeature('osd', modes), 'a disabled runtime must not enable features');
}
print('Greeter blur owner: tracked listener, Dynamic Color off, modes, disable and error handling PASS');
print('Blur feature gate: no popup feature, non-lock features independent of the key in every session mode PASS');

{
    const source = read('features/lockScreen.js');
    const Lock = new Function('NotificationHeightMotion', 'updateNotificationStack', 'holdStable',
        `return class {${source.slice(source.indexOf('    _watchRows()'), source.indexOf('    _syncMediaCards()'))}
        ${source.slice(source.indexOf('    get _noBlur()'),
            source.indexOf("    // Stock's full-resolution"))}};`)(class {}, () => {}, () => () => {});
    const lock = new Lock();
    const sources = new Map();
    let progressSyncs = 0;
    Object.assign(lock, {_powerSaver: false, _blurEnabled: true, _rows: new Map(), _dirtySources: new Set(),
        dialog: {_notificationsBox: {_sources: sources}},
        _notificationList: {get_children: () => [...sources.values()].map(obj => obj.sourceBox)},
        _syncMediaCards() {}, _syncRowSwipe() {}, _buildRow() {},
        _progress: 1, syncProgress(progress) {
            assert(progress === this._progress, 'blur changes must resync the current bouncer progress');
            progressSyncs++;
        }});
    for (const blur of [false, true]) {
        lock._blurEnabled = blur;
        for (const powerSaving of [false, true, false]) {
            lock.setPowerSaver(powerSaving);
            lock.syncProgress(lock._progress);
            const classes = new Set();
            const row = {visible: true, get_effect: () => null, connectObject() {},
                add_style_class_name: name => classes.add(name)};
            sources.set({connectObject() {}}, {sourceBox: row, detailed: false});
            lock._watchRows();
            assert(lock._noBlur === (!blur || powerSaving) &&
                [...lock._rows.keys()].every(actor => !actor.get_effect('chromeos-blur')),
            'new and existing lock rows must have no blur effect with either blur or power saver setting');
            assert(classes.size === 2 && classes.has('andromeda-notification') &&
                classes.has('andromeda-lock-notification'), 'lock rows must only receive their notification classes');
        }
    }
    assert(progressSyncs === 10, 'master and power saver switches must still resync the bouncer backdrop');
}
print('Lock blur: master switch/power saver combinations, new/existing rows stay unblurred and backdrop resyncs PASS');

{
    const source = read('features/lockScreen.js');
    const Layout = new Function('Clutter', 'GObject',
        `${source.slice(source.indexOf('class LockScreenLayout'), source.indexOf('// One unlock dialog'))}\nreturn LockScreenLayout;`)(
        {LayoutManager: class {}}, {registerClass() {}});
    let attached = false, alive = true;
    const lock = {get _alive() { return alive; }, dialog: {get_stage: () => attached ? {} : null,
        _stack: {get_preferred_width: () => [100, 200], get_preferred_height: () => [50, 150]}}};
    const layout = new Layout(lock);
    assert(layout.vfunc_get_preferred_width(null, -1)[1] === 0 && layout.vfunc_get_preferred_height(null, -1)[1] === 0,
        'off-stage lock layout never measures children through a detached UnlockDialog theme');
    layout.vfunc_allocate(null, {get_size() { throw new Error('off-stage allocation'); }});
    attached = true;
    assert(layout.vfunc_get_preferred_width(null, -1)[1] === 200 && layout.vfunc_get_preferred_height(null, -1)[1] === 150,
        'attached lock layout retains the stock prompt preferred sizes');
    alive = false;
    layout.vfunc_allocate(null, {get_size() { throw new Error('destroyed layout allocation'); }});
    assert(layout.vfunc_get_preferred_width(null, -1)[1] === 0, 'destroyed lock layout cannot reenter stock measurement');

    const notificationSource = read('features/notifications.js');
    const Corners = new Function(`${notificationSource.slice(notificationSource.indexOf('export class NotificationCorners'),
        notificationSource.indexOf('export function updateNotificationStack')).replace('export ', '')}\nreturn NotificationCorners;`)();
    let onStage = true, style = 'original', disconnected = 0;
    const card = {connectObject() {}, disconnectObject() { disconnected++; },
        get style() { return style; }, set style(value) {
            assert(onStage, 'lock teardown must not restyle a detached notification'); style = value;
        }};
    const corners = new Corners();
    corners.setBase(card, [28, 28, 28, 28]);
    onStage = false;
    corners.destroy(false);
    assert(disconnected === 1 && !corners._cards.size, 'destroy drops corner watches without writing detached styles');
    onStage = true;
    style = 'original';
    corners.setBase(card, [4, 4, 4, 4]);
    corners.destroy();
    assert(style === 'original' && disconnected === 2, 'feature disable still restores surviving notification styles');
}
print('Lock teardown: detached layout/measurement guards and notification styles PASS');

{
    const actions = new Function('St', 'stable',
        bouncerSource.slice(bouncerSource.indexOf('export function bouncerActions('),
            bouncerSource.indexOf('export function bindBouncerActions(')).replace('export ', '') +
        '\nreturn bouncerActions;')({Button: class {
        constructor(properties) { Object.assign(this, properties); }
        connect() {}
    }}, actor => actor);
    for (const light of [false, true]) {
        const buttons = actions(() => {}, {...NEUTRAL_GREETER_PALETTE, light});
        assert(Object.values(buttons).every(button =>
            button.style_class.split(' ').includes('andromeda-bouncer-action-light') === light),
        'both footer buttons must select the light focus ring independently of their parent/card');
    }
}
print('Footer focus: Back and Sign in select light/dark rings independently of card mode PASS');

{
    const timelines = [];
    class Timeline {
        constructor(properties) {
            Object.assign(this, properties);
            this.callbacks = new Map();
            timelines.push(this);
        }

        connectObject(...signals) {
            for (let i = 0; i < signals.length - 1; i += 2)
                this.callbacks.set(signals[i], signals[i + 1]);
        }

        disconnectObject() { this.callbacks.clear(); }
        start() { this.running = true; }
        stop() { this.running = false; }
        get_progress() { return this.progress; }
        frame(progress) { this.progress = progress; this.callbacks.get('new-frame')(); }
        complete() { this.callbacks.get('completed')(); }
    }
    const panel = {opacity: 197, remove_transition() {}};
    const settings = {enable_animations: true, reducedMotion: 0};
    const watchdogs = new Map();
    let watchdogId = 0;
    const FakeGLib = {PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false,
        timeout_add(_priority, ms, callback) { watchdogs.set(++watchdogId, {ms, callback}); return watchdogId; },
        source_remove(id) { watchdogs.delete(id); }};
    const SessionLogin = new Function('Main', 'Clutter', 'St', 'global', 'setTimelineBezier', 'logError', 'GLib',
        'adjustAnimationTime', 'motionTime',
        `class SessionLogin {${loginSource.slice(loginSource.indexOf('    startSession('),
            loginSource.indexOf('    _teardownCurtain('))}}\nreturn SessionLogin;`)(
        {panel}, {Timeline}, {Settings: {get: () => settings}, ReducedMotion: {REDUCE: 1}},
        {stage: paintStage}, () => {}, error => { throw error; }, FakeGLib, ms => ms, Math.round);
    Object.defineProperty(SessionLogin.prototype, '_noBlur', Object.getOwnPropertyDescriptor(LoginScreen.prototype, '_noBlur'));
    const actor = (opacity = 255) => ({opacity, remove_transition() {}});
    let calls = 0;
    const fixture = (light, card, blur = true) => {
        const login = new SessionLogin();
        login.theme = {blur};
        login._enabled = true;
        login.dialog = {_authPrompt: actor(), _bottomButtonGroup: actor(), _userSelectionBox: actor(),
            _bannerView: actor(), _greeter: {call_start_session_when_ready() { calls++; }},
            remove_transition() {}};
        login.backButton = actor();
        login.signInButton = actor();
        login._card = actor();
        login._curtain = {large: actor(), lockIcon: actor()};
        login._progress = {value: 1, remove_transition() {}};
        login._swipe = {enabled: true};
        login._scrim = {opacity: 255, blur: {opacity: 0}, get_effect() { return this.blur; }};
        login._veil = actor(0);
        login._finishUsersFade = login._cancelPagePaint = () => {};
        login.showCurtain = animate => {
            assert(!animate && login._restoring, 'restoring a session must return directly to the curtain');
            login._progress.value = 0;
            syncCurtainBackdrop(login._scrim, login._veil, 0, login._noBlur, card, light);
        };
        syncCurtainBackdrop(login._scrim, login._veil, 1, login._noBlur, card, light);
        return login;
    };
    for (const light of [false, true]) {
        for (const card of [false, true]) {
            const login = fixture(light, card);
            const initial = [login._scrim.opacity, login._veil.opacity];
            const backdropRestored = () => initial.every((opacity, i) =>
                [login._scrim, login._veil][i].opacity === opacity);
            login.startSession('password');
            timelines.at(-1).frame(0.5);
            assert(backdropRestored(), 'the content fade must leave both wallpaper surfaces at their bouncer opacity');
            timelines.at(-1).complete();
            const unblur = timelines.at(-1);
            assert(unblur.duration === 400, 'the wallpaper fade must use its 400 ms source duration');
            unblur.frame(0.5);
            assert(initial.every((opacity, i) => [login._scrim, login._veil][i].opacity === Math.round(opacity / 2)),
                'black and white wallpaper surfaces must fade together');
            login._stopSignIn();
            assert(backdropRestored() && panel.opacity === 197 && !unblur.running && !login._signingIn,
                'interrupting sign-in must stop the timeline and restore both surfaces');
            login.startSession('password');
            timelines.at(-1).complete();
            timelines.at(-1).complete();
            assert(login._scrim.opacity === 0 && login._veil.opacity === 0 && paints.size === 1 && calls === 0,
                'session switching must wait for a painted plain wallpaper with neither veil');
            login.restoreSession();
            assert(!paints.size && !login._veil.visible && login._veil.opacity === 0 && login._swipe.enabled &&
                Math.abs(login._scrim.opacity / 255 * 0.32 - (light ? 0.24 : 0.32)) < 0.001,
            'restoring before the paint must cancel session switching and return to the correct curtain');
        }
    }
    for (const blur of [false, true]) {
        for (const powerSaving of [false, true]) {
            const login = fixture(false, false, blur);
            login._powerSaving = powerSaving;
            // Even a stale saved blur opacity must not bypass either suppression path.
            login._scrim.blur.opacity = 1;
            login.startSession('password');
            timelines.at(-1).complete();
            timelines.at(-1).frame(0.5);
            assert(login._scrim.blur.opacity === (blur && !powerSaving ? 1 : 0),
                'the sign-in wallpaper fade must respect exported blur and power saver');
            login._stopSignIn();
        }
    }
    for (const noAnimations of [false, true]) {
        settings.enable_animations = !noAnimations;
        settings.reducedMotion = noAnimations ? 0 : 1;
        const login = fixture(true, true);
        const before = timelines.length;
        login.startSession('password');
        assert(timelines.length === before && login._scrim.opacity === 0 && login._veil.opacity === 0 && paints.size === 1,
            'reduced/no motion must remove both veils immediately but retain the paint gate');
        [...paints.values()][0]();
        assert(!paints.size && login._sessionCalled && calls > 0, 'GDM must be called only after the plain wallpaper paints');
        login.restoreSession();
        assert(!login._veil.visible && login._veil.opacity === 0 && panel.opacity === 197,
            'a restored session must recover the panel and hide its light card veil');
    }
    // A stage that never paints (DPMS blank) must not hold the session back.
    for (const animated of [true, false]) {
        settings.enable_animations = animated;
        settings.reducedMotion = 0;
        const login = fixture(false, false);
        const before = calls;
        login.startSession('password');
        const pending = [...watchdogs.values()];
        assert(pending.length === 1 && pending[0].ms === (animated ? 550 : 0) + 1500,
            'sign-in must arm one bounded session watchdog');
        pending[0].callback();
        watchdogs.clear();
        assert(calls === before + 1 && login._sessionCalled && !paints.size,
            'the watchdog must start the session once and drop the paint gate');
        for (const callback of [...paints.values()])
            callback();
        assert(calls === before + 1, 'a late paint must not start the session twice');
        login._stopSignIn();
        login.startSession('password');
        login._stopSignIn();
        assert(!watchdogs.size, 'canceling sign-in must remove its watchdog');
    }
    settings.enable_animations = true;
}
print('Login session fade: both veils, interruption, restore-to-curtain, paint gate and reduced/no motion PASS');

const actor = props => {
    const handlers = new Map();
    const object = {can_focus: false, visible: true, style: null,
        set(values) { Object.assign(this, values); }, show() { this.visible = true; },
        emit(name) { for (const callback of handlers.get(name) ?? []) callback(); },
        add_style_class_name() {}, remove_style_class_name() {}, add_style_pseudo_class() {},
        remove_style_pseudo_class() {}, add_action() {}, remove_transition() {},
        connectObject(...args) {
            args.pop();
            for (let i = 0; i < args.length; i += 2) {
                const callbacks = handlers.get(args[i]) ?? [];
                callbacks.push(args[i + 1]);
                handlers.set(args[i], callbacks);
            }
        }};
    for (const property of ['reactive', 'text']) {
        let value = property === 'reactive' ? true : '';
        Object.defineProperty(object, property, {get: () => value, set(next) {
            if (value === next)
                return;
            value = next;
            for (const callback of handlers.get(`notify::${property}`) ?? [])
                callback();
        }});
    }
    return Object.assign(object, props);
};
const eye = actor({get_actions: () => []});
const next = actor({icon_name: 'go-next-symbolic'});
const password = actor({get_secondary_icon: () => eye, password_visible: false});
const plain = actor({});
let builds = 0, calls = 0;
const submitPrompt = actor({_passwordEntry: password, _textEntry: plain, _entry: password,
    _nextButton: next, _defaultButtonWell: actor({x_expand: true, x_align: 1}),
    _spinner: {}, _defaultButtonWellActor: next, _userWell: {child: {_user: user}}, get_text_direction: () => 0,
    updateSensitivity({sensitive}) {
        calls++;
        if (this._entry.reactive === sensitive)
            return;
        if (sensitive && this._preemptiveAnswer)
            return;
        this._nextButton.reactive = sensitive;
        this._entry.reactive = sensitive;
    },
    updateEntry(secret) { this._entry = secret ? password : plain; },
    setQuestion(question) { this._entry.hint_text = question; },
    _chromeosHints: new Map(),
    setActorInDefaultButtonWell(button) { this._defaultButtonWellActor = button; return 'stock-well'; },
    setUser(value) { builds++; this._userWell.child = {_user: value}; },
});
const submitClutter = {ActorAlign: {END: 2}, TextDirection: {RTL: 1}, KeyController: class {
    connectObject() {}
}};
const dressSubmit = new Function('Clutter', 'greeterTint', bouncerSource.slice(bouncerSource.indexOf('function dressSubmit('),
    bouncerSource.indexOf('export function undressBouncerPrompt(')) + '\nreturn dressSubmit;')(submitClutter, (hex, alpha) => `${hex}:${alpha}`);
dressSubmit(submitPrompt, {signIn: '#445566', onSignIn: '#ddeeff', onSurface: '#ffffff'});
const bindBouncerActions = new Function(bouncerSource.slice(bouncerSource.indexOf('export function bindBouncerActions('),
    bouncerSource.indexOf('// Monitor geometry')).replace('export ', '') + '\nreturn bindBouncerActions;')();
let signInDisposed = false;
const signIn = new Proxy(actor({}), {set(target, property, value) {
    assert(!signInDisposed, 'submit must never write to a disposed footer actor');
    return Reflect.set(target, property, value);
}});
bindBouncerActions(submitPrompt, signIn);
assert(!next.reactive && !next.can_focus, 'the empty entry must not enable or focus submit');
password.text = 'a';
assert(next.reactive && !next.can_focus && signIn.reactive && signIn.can_focus && next.opacity === 0, 'typing must enable the footer and keep stock next invisible and unfocusable');
submitPrompt.updateSensitivity({sensitive: false});
password.text = 'ab';
assert(!next.reactive && !next.can_focus, 'typing must not override stock verification sensitivity');
submitPrompt.updateSensitivity({sensitive: true});
assert(next.reactive && !next.can_focus && signIn.reactive && signIn.can_focus && next.opacity === 0, 'stock sensitivity can enable a nonempty entry again');
submitPrompt.setActorInDefaultButtonWell(submitPrompt._spinner);
assert(eye.opacity === 0 && !eye.reactive, 'the stock spinner must replace the eye');
assert(!next.reactive && !next.can_focus, 'the spinner must remove submit from focus navigation');
submitPrompt.setActorInDefaultButtonWell(next);
assert(eye.opacity === 255, 'the eye must return when the spinner stops');
assert(next.reactive && !next.can_focus && signIn.reactive && signIn.can_focus && next.opacity === 0, 'returning from the spinner must restore nonempty submit');
submitPrompt.updateSensitivity({sensitive: false});
submitPrompt.updateEntry(false);
assert(!next.reactive, 'switching to an empty username entry must disable submit');
submitPrompt.updateSensitivity({sensitive: true});
plain.text = 'alex';
assert(!submitPrompt._chromeosSubmitSensitive && next.reactive && signIn.reactive && signIn.can_focus && signIn.label === 'Next',
    'an already-reactive username entry must enable Next despite stale stock sensitivity');
submitPrompt.updateEntry(true);
password.text = '';
submitPrompt.updateSensitivity({sensitive: true});
assert(!next.reactive && submitPrompt._chromeosSubmitSensitive, 'empty policy must not overwrite stock sensitivity');
password.text = 'c';
submitPrompt.setUser(user);
assert(!builds, 'setting the same user must retain its already-painted avatar/name');
submitPrompt.setUser({name: 'Sam'});
assert(builds === 1, 'a different user must still use stock user-widget construction');
const retainedSubmit = submitPrompt.setActorInDefaultButtonWell.bind(submitPrompt);
signIn.emit('destroy');
signInDisposed = true;
assert(submitPrompt._chromeosSignIn === null, 'footer destruction must clear the prompt reference');
assert(retainedSubmit(next) === 'stock-well' && submitPrompt._defaultButtonWellActor === next,
    'stopSpinning must fall back to stock when its shared footer is gone');
submitPrompt._chromeosSyncSubmit();
const lateSensitivity = submitPrompt.updateSensitivity.bind(submitPrompt);
delete submitPrompt._chromeosSubmit;
lateSensitivity({sensitive: false});
assert(calls === 6 && !next.reactive, 'a retained wrapper must fall back after the feature is removed');
print('Stock submit: empty policy, verifier sensitivity, spinner, username, user identity and late fallback PASS');

class ActorBox {
    constructor(values) { Object.assign(this, values); }
    set_origin(x, y) { this.x1 = x; this.y1 = y; }
    set_size(width, height) { this.x2 = this.x1 + width; this.y2 = this.y1 + height; }
}
let nameScale = 1;
const NameLayout = new Function('Clutter', 'GObject', 'St', 'global',
    bouncerSource.slice(bouncerSource.indexOf('class NameLayout '),
        bouncerSource.indexOf('export function dressBouncerUser(')) + '\nreturn NameLayout;')(
    {LayoutManager: class {}, ActorBox, TextDirection: {RTL: 1}}, {registerClass() {}},
    {ThemeContext: {get_for_stage: () => ({scale_factor: nameScale})}}, {stage: {}});
const nameLayout = new NameLayout();
let labelBox, chevronBox;
// Include stale _currentLabel choices after resizing or editing a real user's name.
const naturalSize = (width, height) => ({get_preferred_width: () => [0, width * nameScale],
    get_preferred_height: () => [0, height * nameScale]});
const nameLabels = [
    {clutter_text: {}, ...naturalSize(84, 24), expected: [84, 24]},
    {_currentLabel: naturalSize(50, 40), _realNameLabel: naturalSize(84, 20),
        _userNameLabel: naturalSize(50, 40), expected: [84, 20]},
    {_currentLabel: naturalSize(300, 40), _realNameLabel: naturalSize(300, 40),
        _userNameLabel: naturalSize(50, 20), expected: [50, 20]},
    {clutter_text: {}, ...naturalSize(400, 24), expected: [168, 24]},
    {_realNameLabel: naturalSize(300, 40), _userNameLabel: naturalSize(280, 20), expected: [168, 20]},
].map(label => ({...label, allocate(box) { labelBox = {...box}; }}));
const nameChevron = {allocate(box) { chevronBox = {...box}; }};
for (const nameLabel of nameLabels) {
    for (nameScale of [1, 2]) {
        for (const direction of [0, 1]) {
            nameLayout.vfunc_allocate({get_children: () => [nameLabel, nameChevron], get_text_direction: () => direction},
                {get_size: () => [248 * nameScale, 60 * nameScale]});
            assert(labelBox.x2 - labelBox.x1 === nameLabel.expected[0] * nameScale &&
                labelBox.y2 - labelBox.y1 === nameLabel.expected[1] * nameScale,
            'the shown label must use its natural width/height, clamped before the chevron');
            assert((labelBox.x1 + labelBox.x2) / 2 === 124 * nameScale &&
                (labelBox.y1 + labelBox.y2) / 2 === 30 * nameScale,
            'label allocation must stay centered independently of the chevron at both scales/directions');
            assert((chevronBox.y1 + chevronBox.y2) / 2 === 30 * nameScale &&
                (direction ? chevronBox.x1 : 248 * nameScale - chevronBox.x2) === 16 * nameScale &&
                (direction ? chevronBox.x2 <= labelBox.x1 : labelBox.x2 <= chevronBox.x1),
            'the chevron must remain at the trailing inset without overlapping an ellipsized label');
        }
    }
}
print('Name pill: natural label sizes, real-name/username selection, ellipsis and centering at both scales/directions PASS');

// Geometry comes from the layout manager's logical monitor, including at UI scale 2.
const geometrySource = bouncerSource.slice(bouncerSource.indexOf('export function bouncerCardGeometry('),
    bouncerSource.indexOf('class NameLayout ')).replaceAll('export function ', 'function ');
const cardEffects = new Map(), cardShadows = new Set();
const {bouncerCardGeometry, bouncerCardStyle, allocateBouncer, syncBouncerCard} = new Function('Clutter',
    'addSoftShadow', 'removeSoftShadow', 'addWallpaperBlur', 'removeWallpaperBlur', 'greeterTint',
    `${geometrySource}\nreturn {bouncerCardGeometry, bouncerCardStyle, allocateBouncer, syncBouncerCard};`)(
    {TextDirection: {RTL: 1}}, card => cardShadows.add(card), card => cardShadows.delete(card),
    card => {
        if (!cardEffects.has(card))
            cardEffects.set(card, {});
        return cardEffects.get(card);
    }, card => cardEffects.delete(card), greeterTint);
for (const light of [false, true]) {
    const palette = {...NEUTRAL_GREETER_PALETTE, light};
    for (const blur of [false, true]) {
        assert(bouncerCardStyle(palette, blur) ===
            `background-color: ${greeterTint(palette.card, blur ? light ? 0.86 : 0.72 : 1)};`,
        'only the master switch makes the card fill opaque in either palette');
    }
}
const hiddenCard = {visible: false};
syncBouncerCard(hiddenCard, {width: 1600, height: 900});
const hiddenBlur = cardEffects.get(hiddenCard);
assert(hiddenBlur?.opacity === 1 && !hiddenCard.visible && cardShadows.has(hiddenCard),
    'card mode must attach the wallpaper client while the card is still hidden, before first reveal');
syncBouncerCard(hiddenCard, {width: 1600, height: 900}, true);
assert(cardEffects.get(hiddenCard) === hiddenBlur && hiddenBlur.opacity === 0,
    'power saving must retain the hidden card client while suppressing its paint');
syncBouncerCard(hiddenCard, {width: 1599, height: 900});
assert(!cardEffects.has(hiddenCard) && !cardShadows.has(hiddenCard),
    'full-screen mode must remove the card blur and shadow');
assert(!bouncerCardGeometry({width: 1599, height: 1000}) && !bouncerCardGeometry({width: 2000, height: 899}),
    'both logical monitor thresholds must be met');
for (const [width, height, cw, ch] of [[1600, 900, 1280, 720], [1800, 1000, 1296, 720], [2560, 1440, 1440, 810]]) {
    const geometry = bouncerCardGeometry({width, height});
    assert(geometry.width === cw && geometry.height === ch, 'card percentage and clamps must be exact');
    for (const direction of [0, 1]) {
        const prompt = {visible: true, get_text_direction: () => direction};
        const back = {visible: true, get_preferred_width: () => [0, 90]};
        const signIn = {visible: true, get_preferred_width: () => [0, 110]};
        const card = {visible: true, _geometry: geometry};
        const boxes = new Map();
        allocateBouncer(prompt, back, width, height, 1, (actor, x, y, w, h) => boxes.set(actor, {x, y, w, h}), signIn, card);
        const cb = boxes.get(card), bb = boxes.get(direction ? signIn : back), sb = boxes.get(direction ? back : signIn);
        assert(cb.x === (width - cw) / 2 && cb.y === (height - ch) / 2 && bb.x === cb.x + 24 &&
            sb.x + sb.w === cb.x + cw - 24 && bb.y + bb.h === cb.y + ch - 24 && bb.h === 52,
        'card buttons must sit at its bottom corners with exact insets in either direction');
    }
}
print('Bouncer card: hidden blur warm-up, card-only attachment, power saving, logical thresholds, clamps, footer and RTL PASS');

const visual = () => ({get_transition(name) { return this.transitions.get(name); }, opacity: 255, translation_x: 0, translation_y: 0, removed: [], transitions: new Map(),
    set(values) { Object.assign(this, values); },
    remove_transition(name) { this.removed.push(name); this.transitions.delete(name); },
    remove_all_transitions() {
        for (const name of this.transitions.keys())
            this.remove_transition(name);
    },
    ease(values) {
        this.lastEase = values;
        Object.assign(this, values);
        for (const property of ['opacity', 'translation_x', 'translation_y']) {
            if (property in values)
                this.transitions.set(property.replaceAll('_', '-'), values);
        }
    },
    show() { this.visible = true; }, hide() { this.visible = false; },
    destroy() { this.destroyed = true; }});
const patchQuestion = (login, prompt) => {
    login._patch = (target, name, factory) => { target[name] = factory(target[name]); };
    const start = loginSource.indexOf("this._patch(prompt, 'setQuestion'");
    const end = loginSource.indexOf("        this._patch(prompt, 'setUser'", start);
    new Function('login', 'prompt', 'shellText', 'ENTER_PASSWORD', loginSource.slice(start, end))
        .call(login, login, prompt, text => text, 'Enter password');
};

for (const afterIdle of [false, true]) {
    let resets = 0, returns = 0;
    const prompt = {...visual(), _textEntry: textEntry, _passwordEntry: passwordEntry, _entry: passwordEntry,
        _chromeosTitle: {}, _userWell: visual(), _inputWell: visual(),
        setQuestion() {}, reset() { resets++; }};
    const dialog = {_authPrompt: prompt, _userSelectionBox: visual(),
        _authMenuButton: {_menu: {close() {}}}, grab_key_focus() {}};
    const login = new LoginScreen(dialog, {});
    login._enabled = login._otherUser = true;
    login.page = 'bouncer';
    login._curtain = {large: {}, lockIcon: {}};
    login._progress = {value: 1, remove_transition() {}, ease(value, params) {
        assert(value === 0 && params.duration === 500, 'Escape must start the curtain return animation');
        returns++;
        this.value = value;
        params.onComplete();
    }};
    login.sync = login.queueSync = login._syncProgress = () => {};
    patchQuestion(login, prompt);
    const outgoing = visual();
    login._personaOverlay = {actor: outgoing};
    login.showCurtain();
    if (afterIdle)
        runIdle();
    const idle = login._pageIdle, paint = login._pagePaint;
    prompt.setQuestion('Password');
    assert(outgoing.destroyed && !login._personaOverlay && login._pageIdle === idle && login._pagePaint === paint,
        'a late password question must clear its overlay and preserve the pending curtain return');
    if (!afterIdle)
        runIdle();
    [...paints.values()][0]();
    assert(returns === 1 && resets === 1 && !login._returning && !idles.size && !paints.size,
        'Escape must still finish the return animation and reset the prompt after a late question');
}
print('Other user cancellation: late password preserves return paint/idle, clears overlay and resets prompt PASS');

{
    const prompt = {_textEntry: {}, _passwordEntry: {}, _chromeosTitle: {},
        _userWell: visual(), _inputWell: visual(), setQuestion() {}};
    prompt._entry = prompt._passwordEntry;
    const login = new LoginScreen({_authPrompt: prompt}, {});
    login._enabled = login._otherUser = true;
    login.page = 'bouncer';
    login.sync = () => {};
    patchQuestion(login, prompt);
    const outgoing = visual(), returning = {translation_x: 0};
    login._personaOverlay = {actor: outgoing};
    prompt._userWell.transitions.set('translation-x', returning);
    prompt.setQuestion('Password');
    assert(prompt._userWell.transitions.get('translation-x') === returning,
        'the username-to-password cross-fade must preserve the persona horizontal return transition');
    assert(idles.size === 1 && !paints.size && outgoing.visible && prompt._inputWell.opacity === 1,
        'a pending username overlay on the bouncer must prepare exactly one cross-fade');
    runIdle();
    [...paints.values()][0]();
    outgoing.lastEase.onComplete();
    assert(outgoing.destroyed && !login._personaOverlay, 'the completed cross-fade must clear its overlay');
    const inputFade = prompt._inputWell.lastEase;
    prompt.setQuestion('New password');
    assert(prompt._userWell.transitions.get('translation-x') === returning &&
        prompt._inputWell.lastEase === inputFade && !idles.size && !paints.size &&
        prompt._chromeosTitle.text === 'New password',
    'a later secret question without an overlay must preserve the return transition without another cross-fade');
    for (const [page, returning] of [['users', false], ['bouncer', true]]) {
        const suppressed = visual();
        login._personaOverlay = {actor: suppressed};
        login.page = page;
        login._returning = returning;
        prompt.setQuestion('Password');
        assert(suppressed.destroyed && !login._personaOverlay && !idles.size && !paints.size,
            'a pending overlay must be cleared off the bouncer or while returning');
    }
}
print('Other user persona: single cross-fade, horizontal transition preserved and suppressed overlays cleared PASS');

{
    let submitted = 0, prepared = 0;
    const entry = {reactive: true, text: ''};
    const prompt = {_entry: entry, _passwordEntry: entry,
        _activateNext() {
            if (!this._entry.reactive)
                return;
            this._entry.reactive = false;
            this.verificationStatus = 5;
            return ++submitted;
        }};
    const login = {_enabled: true, _otherUser: true,
        _patch(target, name, factory) { target[name] = factory(target[name]); },
        _prepareOtherTransition() {
            assert(this._otherUsername === prompt._entry.text && prompt._entry.reactive,
                'the username and outgoing persona must be captured before stock disables the entry');
            prepared++;
        }};
    const start = loginSource.indexOf("this._patch(prompt, '_activateNext'");
    const end = loginSource.indexOf('        this._dressPromptUser();', start);
    new Function('login', 'prompt', loginSource.slice(start, end)).call(login, login, prompt);
    prompt.verificationStatus = 1; // begin() sets VERIFYING before any question.
    assert(!prepared, 'begin/VERIFYING alone must not start a persona transition');
    assert(prompt._activateNext() === 1 && !prepared,
        'an empty password activation must retain stock behavior without a persona transition');
    entry.reactive = true;
    entry.text = 'secret';
    assert(prompt._activateNext() === 2 && !entry.reactive && prompt.verificationStatus === 5 &&
        !prepared && !login._otherUsername,
    'a password activation must retain stock sensitivity, status and return value without a persona transition');
    prompt._entry = {reactive: true, text: 'alex'};
    assert(prompt._activateNext() === 3 && prepared === 1 && login._otherUsername === 'alex',
        'a username submission must retain its persona name and prepare its cross-fade');
    prompt._entry.reactive = true;
    prompt._entry.text = '';
    prompt._activateNext();
    prompt._entry.text = 'sam';
    prompt._activateNext();
    prompt._entry.reactive = true;
    login._otherUser = false;
    prompt._activateNext();
    assert(prepared === 1 && login._otherUsername === 'alex',
        'empty, insensitive and listed-user activations must not prepare an Other-user transition');
    login._enabled = false;
    login._otherUser = prompt._entry.reactive = true;
    assert(prompt._activateNext() === 6 && prepared === 1 && login._otherUsername === 'alex',
        'a retained activation wrapper must fall through to stock after disable');
}
print('Login activation: stock password submit, Other-user transition guards and disable fallback PASS');

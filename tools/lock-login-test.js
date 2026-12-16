// Auth reset, pending clock styles and hidden-parent ownership without D-Bus.
// Run with: gjs -m tools/lock-login-test.js
import './motion-test-utils.js';
import Cairo from 'cairo';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import {readGreeterTheme, NEUTRAL_GREETER_PALETTE, greeterTint, greeterImageFits, snapshotGreeterImage,
    MAX_IMAGE_BYTES} from '../lib/greeterTheme.js';
import {LiveGreeterExport} from '../lib/greeterExport.js';
import {buildScheme, greeterPaletteData} from '../lib/greeterScheme.js';
import {BOUNCER_DIM, curtainDim} from '../lib/lockCurtainDim.js';
import {clockRowsGeometry} from '../lib/lockClockGeometry.js';
import {linearized} from '../lib/material-color-utilities/utils/color_utils.js';
import {resolveWallpaper, wallpaperIdentity} from '../lib/wallpaper.js';
import {decodeImage} from '../lib/widgets/imageData.js';
import {loginBackTarget, loginGridColumns, loginGridSlideOffset, loginRepack} from '../lib/loginGrid.js';
import {isUserSession, normalizeSessionMode} from '../lib/sessionMode.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
const assert = (value, message) => {
    if (!value)
        throw new Error(message);
};

function loginDialogStub(getter, user, selected = false) {
    if (!getter)
        return {_user: selected ? user : null};
    const dialog = Object.create({
        get _user() {
            return this._userName ? this._userManager.get_user(this._userName) : null;
        },
    });
    dialog._userManager = {get_user: name => name === user.get_user_name() ? user : null};
    if (selected)
        dialog._userName = user.get_user_name();
    return dialog;
}

const loginSource = read('features/loginScreen.js');
const setLoginDialogUser = new Function(
    `${loginSource.slice(loginSource.indexOf('function setLoginDialogUser('),
        loginSource.indexOf('function setStyle('))}return setLoginDialogUser;`)();
const gridFocusOutStyle = new Function(
    `${loginSource.slice(loginSource.indexOf('function gridFocusOutStyle('),
        loginSource.indexOf('function* promptStyleWidgets('))}return gridFocusOutStyle;`)();
const coverSource = read('lib/greeterCover.js');
const allocateGreeterWallpaper = new Function(
    `${coverSource.slice(coverSource.indexOf('function allocateGreeterWallpaper('),
        coverSource.indexOf('class GreeterCoverLayout'))}
    return allocateGreeterWallpaper;`)();
{
    const texture = (width, height) => ({get_preferred_width: () => width, get_preferred_height: () => height});
    const place = (content, width, height, fill) => {
        const actor = {content, set_clip(...clip) { this.clip = clip; }};
        let box;
        allocateGreeterWallpaper(actor, width, height, (_actor, ...rect) => (box = rect), fill);
        return [box, actor.clip];
    };
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    assert(same(place(texture(1280, 800), 2560, 1600, false), [[640, 400, 1280, 800], [-640, -400, 2560, 1600]]) &&
        same(place(texture(2560, 1600), 2560, 1600, true), [[0, 0, 2560, 1600], [0, 0, 2560, 1600]]),
    'a wallpaper texture keeps its preferred size unless it is asked to fill');
    assert(same(place(texture(1280, 800), 2560, 1600, true), [[0, 0, 2560, 1600], [0, 0, 2560, 1600]]) &&
        same(place(texture(2560, 1600), 1366, 768, true), [[0, -43, 1366, 854], [0, 43, 1366, 768]]) &&
        same(place(texture(1366, 768), 1536, 960, true), [[-86, 0, 1708, 960], [86, 0, 1536, 960]]),
    'a texture sized for another monitor covers the new one with no uncovered edge');
    print('Startup cover: a kept texture is zoomed to cover a resized monitor PASS');
}
let units = 1;
const placements = new Map();
const idles = new Map(), paints = new Map();
let sourceId = 0;
const motionSettings = {enable_animations: true, reducedMotion: 0};
class FadeActor {
    constructor(props) {
        Object.assign(this, {opacity: 255, children: [], destroys: 0}, props);
    }

    add_child(actor) { this.children.push(actor); }
    insert_child_below(actor) { this.add_child(actor); }
    ease(params) { this.transition = params; }
    remove_transition() { this.transition = null; }
    destroy() { this.destroys++; }
}
class FadeText extends FadeActor {
    get_font_name() { return 'Sans 12'; }
    get_color() { return this.color; }
    set_color(color) { this.color = color; }
}
class QrCode extends FadeActor {}
class Avatar extends FadeActor {}
class GlideTimeline {
    constructor({duration}) { this.duration = duration; }
    connectObject(_frame, move, _completed, complete) { this.move = move; this.complete = complete; }
    get_progress() { return this.progress; }
    frame(progress) { this.progress = progress; this.move(); }
    disconnectObject() {}
    start() {}
    stop() {}
}
const gestureSettings = {disconnectObject() {}};
const paintStage = {connect(_signal, callback) { paints.set(++sourceId, callback); return sourceId; },
    disconnect(id) { paints.delete(id); }, queue_redraw() {},
    get_context: () => ({get_settings: () => gestureSettings})};
const idleApi = {PRIORITY_DEFAULT_IDLE: 0, PRIORITY_HIGH_IDLE: 0, PRIORITY_DEFAULT: 0,
    PRIORITY_LOW: GLib.PRIORITY_LOW, SOURCE_REMOVE: false, SOURCE_CONTINUE: true,
    get_monotonic_time: () => 0,
    timeout_add(_priority, ms, callback) { callback.delay = ms; idles.set(++sourceId, callback); return sourceId; },
    idle_add(_priority, callback) { idles.set(++sourceId, callback); return sourceId; },
    source_remove(id) { idles.delete(id); }};
const loginMain = {layoutManager: {panelBox: {visible: false}, disconnectObject() {}}, panel: {
    statusArea: {quickSettings: {
        light: false, has_style_class_name() { return this.light; },
        add_style_class_name() { this.light = true; }, remove_style_class_name() { this.light = false; },
    }},
}};
const handoffErrors = [];
const loginA11yPanels = [];
const LoginScreen = new Function('scale', 'allocate', 'allocateCurtain', 'allocateBouncer', 'Main',
    'Clutter', 'GLib', 'global', 'St', 'QrCode', 'Avatar', 'AuthPromptStatus', 'easeCurtain', 'FROM_BOUNCER_TIME', 'motionEnabled',
    'easeActor', 'isDisposed', 'loginGridColumns', 'loginGridSlideOffset', 'loginRepack',
    'loginRect', 'destroyFromStockParent', 'removeWallpaperBlur', 'undressBouncerPrompt',
    'TO_BOUNCER_TIME', 'syncCurtainBackdrop', 'loginBackTarget', 'setTimelineBezier', 'SCENE_FADE_TIME', 'syncCurtainVeil',
    'PANEL_LIGHT', 'SCENE_COVER_GRACE', 'SCENE_NAVIGATION_GRACE', 'logError', 'rememberGreeterUid', 'releaseGreeterImage',
    'allocateGreeterWallpaper', 'bouncerInk', 'syncBouncerFieldInk', 'syncBouncerMessageInk', 'addLoginA11yPanel', 'setLoginDialogUser',
    `${loginSource.slice(loginSource.indexOf('function setStyle('), loginSource.indexOf('// All login children'))}
    ${loginSource.slice(loginSource.indexOf('class LoginScreen {'),
        loginSource.indexOf('export class LoginScreenFeature'))}\nreturn LoginScreen;`)(
    () => units, (actor, x, y, width, height) => placements.set(actor, {x, y, width, height}),
    () => {}, () => {}, loginMain, {AnimationMode: {EASE_OUT_QUAD: 1}, TextDirection: {RTL: 1}, ActorAlign: {FILL: 0},
        Actor: FadeActor, Text: FadeText, Clone: FadeActor, Timeline: GlideTimeline},
    idleApi, {stage: paintStage}, {Widget: FadeActor, Settings: {get: () => motionSettings},
        ReducedMotion: {REDUCE: 1}, Side: {TOP: 0}}, QrCode, Avatar,
    {VERIFICATION_SUCCEEDED: 4}, (progress, value, duration, onComplete) => progress.ease(value, {duration, onComplete}), 500,
    () => motionSettings.enable_animations, (actor, params) => actor.ease(params), actor => !actor,
    loginGridColumns, loginGridSlideOffset, loginRepack,
    () => ({x: 0, y: 0, width: 18, height: 12}), actor => actor.destroy(), () => {}, () => {},
    250, (...args) => syncCurtainBackdrop(...args), loginBackTarget, () => {}, 300, () => {}, 'chromeos-status-bar-light',
    1500, 300, error => handoffErrors.push(error), () => {}, () => {}, allocateGreeterWallpaper,
    (...args) => bouncerInk(...args), (...args) => syncBouncerFieldInk(...args), (...args) => syncBouncerMessageInk(...args),
    menu => {
        loginA11yPanels.push(menu);
        return () => loginA11yPanels.splice(loginA11yPanels.indexOf(menu), 1);
    }, setLoginDialogUser);
const warming = new LoginScreen({}, {});
{
    const selection = {visible: false};
    const login = new LoginScreen({_userSelectionBox: selection}, {});
    let styles = 0;
    const item = new FadeActor({ensure_style() { styles++; }, get_children: () => []});
    Object.assign(login, {_grid: {get_children: () => [item]}, _pages: [[item]], _gridWidth: 1536,
        _gridColumns: loginGridColumns(1536, 1, false), page: 'bouncer'});
    login._syncGrid();
    assert(styles === 0, 'bouncer sync leaves the hidden user grid styles alone');
    login._syncGrid(true);
    assert(styles === 1, 'Back resolves hidden page styles before exposing the grid');
    selection.visible = true;
    login._syncGrid();
    assert(styles === 2, 'a visible grid resolves every page for shared row measurements');
    item.mapped = true;
    const hidden = new FadeActor({mapped: false, ensure_style() { styles++; }, get_children: () => []});
    login._grid.get_children = () => [item, hidden];
    let layouts = 0;
    login._grid.queue_relayout = () => layouts++;
    login._queueGridStyleWarm();
    login._queueGridStyleWarm();
    assert(styles === 2 && idles.size === 1, 'a theme install leaves hidden measurements to one idle');
    const [id, refresh] = [...idles][0];
    assert(refresh() === idleApi.SOURCE_REMOVE && styles === 3 && layouts === 1 && !login._gridStyleWarmId,
        'the idle refreshes only unmapped grid items before layout');
    idles.delete(id);
}
{
    const login = new LoginScreen({}, {});
    const visiblePages = [];
    let focused;
    const items = Array.from({length: 15}, () => ({get_children: () => [], grab_key_focus() { focused = this; }}));
    const added = items.at(-1);
    const [first, second, third] = [items.slice(0, 6), items.slice(6, 12), items.slice(12, 14)];
    Object.assign(login, {page: 'users', _gridWidth: 570, _gridPage: 0, _gridColumns: 3, _gridDirty: true,
        _pages: [first, second, third], _grid: {translation_x: 0, get_children: () => items, get_text_direction: () => 0},
        _progress: {remove_transition() {}, value: 1}, _syncGridPage() { visiblePages.push(this._gridPage); }});
    login._syncGrid(true, added);
    assert(String(visiblePages) === '2' && login._pages[2].includes(added) && focused === added &&
        !login._pageSlide && login._grid.translation_x === 0,
    'repacking for a newly added distant account exposes and focuses only the destination page');
}
let syncs = 0, starts = 0;
warming.sync = () => syncs++;
const runIdle = () => {
    const [id, callback] = [...idles][0];
    if (callback() !== idleApi.SOURCE_CONTINUE)
        idles.delete(id);
};
{
    const login = new LoginScreen({}, {});
    const sizes = [];
    login._enabled = true;
    login._resizeCurtain = () => sizes.push(units);
    login._queueCurtainResize();
    login._queueCurtainResize();
    assert(!sizes.length && idles.size === 1, 'monitor and scale changes queue one resize outside the signal handlers');
    units = 2;
    runIdle();
    assert(String(sizes) === '2' && !login._curtainResizeId, 'the idle reads the latest UI scale');
    units = 1;
}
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
const user = {name: 'Alex', get_user_name: () => 'alex'};
const textEntry = {clutter_text: {editable: true, has_key_focus: () => false}};
const passwordEntry = {clutter_text: {editable: true, has_key_focus: () => false}};
for (const getter of [false, true]) {
    const dialog = Object.assign(loginDialogStub(getter, user, true), {_disableUserList: false,
        _authMenuButton: {_menu: {close() {}}}, _userList: {numItems: () => 2},
        _bannerLabel: {}, _hideBannerView() {}});
    const login = new LoginScreen(dialog, {});
    login._enabled = true;
    login.page = 'bouncer';
    login.queueSync = () => {};
    login._syncProgress = () => {};
    login._openGrid = () => { login.page = 'users'; };
    login._progress = {remove_transition() {}, value: 1};
    let resets = 0;
    dialog._authPrompt = {_textEntry: textEntry, _passwordEntry: passwordEntry, _userWell: {child: null}, hide() {}, _clearPreemptiveState() {}, reset() {
        resets++;
        assert(login._returning && dialog._user === null &&
            !textEntry.clutter_text.editable && !passwordEntry.clutter_text.editable,
        'the verifier reset must suppress callbacks and turn editing off for nonfocused entries');
    }};
    assert(dialog._user === user, 'the dialog has a selected account before reset');
    login.showUsers();
    assert(login.page === 'users' && resets === 1 && !login._returning &&
        textEntry.clutter_text.editable && passwordEntry.clutter_text.editable,
    'showing the grid after stock reset must restore editing and leave authentication idle');
    dialog._disableUserList = true;
    login.showUsers();
    assert(resets === 1, 'a disabled user list must reject showing the grid');
    dialog._authPrompt.reset = () => { throw new Error('cancel failed'); };
    try {
        login._resetPrompt();
    } catch (error) {
        assert(error.message === 'cancel failed', 'unexpected reset failure');
    }
    assert(!login._returning && textEntry.clutter_text.editable && passwordEntry.clutter_text.editable,
        'a reset failure must release the callback guard and restore editing');
}
print('Login grid reset: callback guard, disabled list and IM-safe cleanup PASS');

{
    const typedName = {text: 'sam', opacity: 255};
    const prompt = {_textEntry: textEntry, _passwordEntry: passwordEntry, hide() {}, _userWell: {child: {_user: null, _label: typedName}},
        verificationStatus: 'VERIFYING', _preemptiveInput: true, _preemptiveAnswer: 'alex-password',
        reset() {
            if (this.verificationStatus !== 'VERIFYING')
                this._preemptiveAnswer = null;
            this.verificationStatus = 'NOT_VERIFYING';
        },
        _clearPreemptiveState() {
            this._preemptiveInput = false;
            this._preemptiveAnswer = null;
        },
        askPassword(submit) {
            const answer = this._preemptiveAnswer;
            this._clearPreemptiveState();
            if (answer)
                submit(answer);
        }};
    const dialog = {_user: user, _authPrompt: prompt};
    const login = new LoginScreen(dialog, {});
    login._resetPrompt();
    assert(typedName.text === '' && typedName.opacity === 0, 'Back must drop the name typed for Other user');
    const preemptiveInput = prompt._preemptiveInput;
    setLoginDialogUser(dialog, {get_user_name: () => 'sam'});
    let submitted = false;
    prompt.askPassword(() => { submitted = true; });
    assert(!preemptiveInput && !submitted, 'Back must clear preemptive input and the queued answer before the next account asks');
    print('Login account change: Back clears the queued password before the next question PASS');
}

{
    const eases = [], backdrops = [];
    let dressed = 0, resets = 0, banners = 0;
    const actor = () => ({visible: true, mapped: true, opacity: 255,
        show() { this.shownOpacity = this.opacity; this.visible = true; }, hide() { this.visible = false; },
        remove_transition() {}, ease(params) { eases.push({actor: this, ...params}); }});
    const name = actor(), stockName = actor();
    const prompt = {...actor(), visible: false, _inputWell: actor(),
        _userWell: {child: {_avatar: actor(), _label: stockName}}, _entry: {}};
    const selection = actor();
    const item = {_userWidget: {_avatar: actor()}, user: {get_user_name: () => 'alex'}};
    const dialog = new FadeActor({_authPrompt: prompt, _userSelectionBox: selection, _bottomButtonGroup: actor(),
        _userList: {numItems: () => 2, getItemFromUserName: () => item},
        _authMenuButton: {_menu: {close() {}}}, _notListedButton: {reactive: true},
        _bannerLabel: {}, _hideBannerView() {}, _fadeInBannerView() { banners++; }});
    const login = new LoginScreen(dialog, {});
    Object.assign(login, {_enabled: true, backButton: actor(), signInButton: actor(), _card: actor(),
        _promptUsers: new Map([[prompt._userWell.child, {labelActor: name}]]),
        _items: new Map([[item, {}]]), _pages: [[item]], _otherReactive: true, _preselectedItem: () => item,
        _syncGrid: () => {}, _syncGridPage: () => {}, queueSync: () => {}, sync: () => dressed++,
        _queuePromptStyleWarm() {}, _dressPromptUser() {},
        _syncBackdrop: () => {}, _syncProgress: () => { prompt.opacity = 255; },
        _resetPrompt() { resets++; prompt.hide(); },
        _openGrid(focus) {
            assert(focus === item, 'reverse must restore focus to the picked item');
            this.page = 'users';
            this._easeSheetBackdrop(false);
        },
        _easeSheetBackdrop(sheet, duration = 0) { backdrops.push([sheet, duration]); }});
    let progress = 0, curtainEase = true;
    login._progress = {remove_transition() { curtainEase = false; }, get value() { return progress; },
        set value(value) {
            assert(!curtainEase && value === 1, 'cancel the curtain ease before setting its endpoint');
            if (value !== progress) {
                progress = value;
                login._syncProgress();
            }
        }};

    const paint = () => {
        runIdle();
        assert(paints.size === 1, 'finish dressing before starting the ease');
        [...paints.values()][0]();
    };
    const finishPanelPaint = () => {
        if (login._panelInkPaint) {
            paints.get(login._panelInkPaint)();
            while (login._panelInkIdle)
                runIdle();
        }
    };
    const panelLight = () => loginMain.panel.statusArea.quickSettings.light;
    const finished = () => !selection.visible && selection.opacity === 255 && prompt.opacity === 255 &&
        dialog._notListedButton.reactive && !login._userTransition && String(backdrops.at(-1)) === 'true,0';
    for (const [animated, picked, duration] of [[false, item, 100], [true, null, 150], [true, item, 300]]) {
        login.page = 'users';
        login._sheetBannerReady = false;
        motionSettings.enable_animations = animated;
        const before = eases.length;
        const warmId = login._promptStyleWarmId = idleApi.idle_add(idleApi.PRIORITY_LOW, () => idleApi.SOURCE_REMOVE);
        login._showBouncerFromUsers(picked);
        assert(login.page === 'bouncer' && login._userTransition && prompt.visible && prompt.shownOpacity === 0 &&
            !dialog._notListedButton.reactive && eases.length === before && !login._sheetBannerReady &&
            String(backdrops.at(-1)) === 'false,0', 'hold the prompt, banner and backdrop until paint');
        assert(!idles.has(warmId), 'opening the bouncer must cancel a queued prompt style warm');
        paint();
        assert(String(backdrops.at(-1)) === `true,${duration}` && login._sheetBannerReady,
            'the painted frame must start a sheet fade of the same duration as the page transition');
        if (duration === 300) {
            const {timeline, clone} = login._userTransition;
            assert(timeline.duration === duration && clone.source === item._userWidget._avatar &&
                eases.at(-1).duration === 120 && eases.at(-2).duration === 150 && eases.at(-2).delay === 120,
            'glide forward with the 120 ms grid fade and the delayed 150 ms controls fade');
            assert(eases.slice(before).some(ease => ease.actor === name) &&
                !eases.slice(before).some(ease => ease.actor === stockName),
            'the glide fades the dressed password name');
            timeline.complete();
        } else {
            assert(eases.slice(before).length === 5 && eases.slice(before).every(
                ease => ease.duration === duration && ease.animationRequired) && eases.at(-1).actor === selection,
            'cross-fade the grid and the four bouncer actors together');
            eases.at(-1).onComplete();
        }
        finishPanelPaint();
        assert(finished(), 'completion settles the bouncer and both backdrop layers');
    }
    assert(dressed === 3 && banners === 3, 'each visit dresses and requests the banner once');

    for (const afterPaint of [false, true]) {
        login._selectedGridUser = 'alex';
        login.goBack();
        assert(login.page === 'users' && login._userTransition?.reverse && prompt.visible && !resets &&
            String(backdrops.at(-1)) === 'true,0', 'Back prepares the reverse without resetting the outgoing prompt');
        let complete;
        if (afterPaint) {
            paint();
            complete = login._userTransition.timeline.complete;
            assert(String(backdrops.at(-1)) === 'false,300' &&
                login._userTransition.clone.source === prompt._userWell.child._avatar &&
                eases.at(-1).delay === 180 && eases.at(-2).delay === 30,
            'the reverse glide starts the backdrop and reverses the controls and grid timing');
        }
        login._finishUsersFade();
        const settled = backdrops.length;
        finishPanelPaint();
        complete?.();
        login._finishUsersFade();
        assert(resets === 1 && !prompt.visible && !login._userTransition && !idles.size && !paints.size &&
            !login._sheetBannerReady && String(backdrops.at(-1)) === 'false,0' && backdrops.length === settled,
        'interruption must settle the reverse, clear pending work and reset once');
        resets = 0;
        login._showBouncerFromUsers();
        login._finishUsersFade();
        finishPanelPaint();
        assert(finished() && !idles.size && !paints.size,
            'forward interruption before paint cancels the pending fade and settles the sheet');
    }

    const device = {light: false};
    const userPalette = {light: true};
    const personal = {palette: userPalette, source: {content: {}}};
    const sharedContent = {};
    const events = [];
    const effects = [{sourceReady: () => true, setSources() {}}];
    let incoming, warm, finishRead;
    const prepare = (scene, prepared) => {
        const ready = new Promise(done => { finishRead = done; });
        warm = {scene, prepared, ready};
    };
    prompt.hide();
    Object.assign(login, {page: 'users', _scenes: {select: uid => ({uid}), lookup() {}},
        theme: {palette: device, blur: true}, _devicePalette: device, _warmGreeterScene: () => warm,
        _prepareSceneChange(...args) {
            incoming = LoginScreen.prototype._prepareSceneChange.apply(this, args);
            incoming.resolve = () => {
                warm.prepared = true;
                finishRead();
            };
            return incoming;
        },
        _greeterUid: () => 1200, _userThemesAllowed: () => true, _sceneBlurEffects: () => effects,
        _sharedBackdrop: {content: sharedContent}, _background: {content: personal.source.content},
        _prefetchGreeterScenes() {}, _veil: {opacity: 0}, _incomingVeil: {opacity: 0}, _panelContrast: [{}, {}],
        _applyBouncerPalette(palette) {
            events.push(['dress', palette, prompt.opacity, this._card.opacity, prompt.visible]);
            this.theme.palette = palette;
            prompt._chromeosInk = {sheet: palette.light, text: palette.light ? '#000000' : '#ffffff'};
            this._syncSceneInk();
        },
        _startSceneFade(change, duration) { events.push(['fade', duration, change.scene]); },
        _finishSceneChange(commit) {
            if (!this._sceneChange)
                return;
            if (commit)
                this._background.content = this._sceneChange.scene?.source?.content ?? sharedContent;
            events.push(['settle', commit]);
            this._sceneChange = null;
        },
        _beginSession(service) { events.push(['session', service]); this._signingIn = true; },
    });
    prepare(personal, false);
    login._showBouncerFromUsers(item);
    assert(prompt.visible && prompt.shownOpacity === 0 && idles.size === 1,
        'A cold pick schedules the paint without waiting for the user scene');
    paint();
    assert(login._userTransition.clone && login._pickedShared && events.at(-1)[0] === 'fade' &&
        events.at(-1)[2] === null && login.theme.palette === device, 'The first frame starts a glide to shared');
    incoming.resolve();
    await incoming.ready;
    assert(incoming.scene === null && login.theme.palette === device,
        'A late preparation remains unavailable to the current visit');
    login._userTransition.timeline.complete();
    finishPanelPaint();
    assert(login._background.content === sharedContent, 'The cold visit ends on shared');

    login.page = 'users';
    login._resetPrompt();
    prepare(personal, false);
    login._showBouncerFromUsers(item);
    runIdle();
    incoming.resolve(); // Ready between the setup idle and the first painted frame.
    await incoming.ready;
    [...paints.values()][0]();
    const [dressedEvent, dressedPalette, promptOpacity, cardOpacity] = events.at(-2);
    assert(dressedEvent === 'dress' && dressedPalette === userPalette && promptOpacity === 0 && cardOpacity === 0 &&
        events.at(-1)[2] === personal && login._userTransition.clone &&
        !panelLight(), 'A warm pick stages hidden controls and starts a wallpaper fade with the glide');
    login._incomingVeil.opacity = 127;
    login._syncPanelContrast();
    assert(!panelLight() && login._panelContrast[0].opacity > 0,
        'White panel ink keeps its contrast strip during a partial light tint');
    login._userTransition.timeline.complete();
    assert(!panelLight(), 'The panel keeps its ink through the final frame of the fade');
    const a11y = login._a11y = {...loginMain.panel.statusArea.quickSettings};
    paints.get(login._panelInkPaint)();
    assert(!a11y.light && !panelLight() && login._panelContrast[0].opacity > 0,
        'The paint callback only schedules the ink work');
    runIdle();
    assert(a11y.light && !panelLight() && login._panelContrast[0].opacity > 0 && login._panelInkPaint,
        'Other buttons resolve first while Quick Settings and the strip are held for the second dispatch');
    runIdle();
    assert(panelLight() && login._panelContrast[0].opacity === 0,
        'The panel switches to dark ink after paint and clears the contrast strip');

    login._selectedGridUser = 'alex';
    prepare(null, false);
    login.goBack();
    assert(login._userTransition.reverse && idles.size === 1 && idles.get(incoming.timeout)?.delay === 300 &&
        login.theme.palette === userPalette && prompt.visible,
    'Back gives the return scene 300 ms with the old controls in place');
    incoming.resolve();
    await incoming.ready;
    paint();
    assert(login._userTransition.clone && events.at(-1).join() === ['fade', 300, null].join() &&
        incoming.fade && login.theme.palette === userPalette && panelLight(),
        'Back fades to shared in the same frame as the reverse glide');
    login._incomingVeil.opacity = login._veil.opacity = 0;
    login._syncPanelContrast();
    assert(login._panelContrast[1].opacity > 0 && panelLight(),
        'Dark panel ink has a light contrast strip as the outgoing tint disappears');
    login._userTransition.timeline.complete();
    assert(login.theme.palette === device && !prompt.visible && panelLight(),
        'Back restores device ink after the prompt hides, keeping panel ink through that frame');
    finishPanelPaint();
    assert(!panelLight() && login._panelContrast[1].opacity === 0, 'The grid panel has white ink');
    login._a11y = null;

    login.page = 'bouncer';
    login._selectedGridUser = 'alex';
    login._background.content = personal.source.content;
    login.theme.palette = userPalette;
    prepare(personal, false);
    login.goBack();
    runIdle(); // The reader is stalled until after the navigation deadline.
    await incoming.ready;
    paint();
    assert(login._userTransition.running && incoming.scene === null && !incoming.timeout,
        'A stalled return scene starts the reverse glide on the shared scene at the deadline');
    incoming.resolve();
    await warm.ready;
    assert(incoming.scene === null, 'A late return scene stays cached');
    login._userTransition.timeline.complete();
    finishPanelPaint();
    assert(login._background.content === sharedContent && login.theme.palette === device,
        'Back finishes on the shared texture and device palette');

    delete login._warmGreeterScene;
    for (const palette of [userPalette, {light: false}]) {
        const uid = 1200 + Number(!palette.light);
        login._greeterUid = () => uid;
        const prepared = login._warmGreeterScene(uid, {sameAsShared: true, palette});
        await prepared.ready;
        login._showBouncerFromUsers(item);
        assert(login.theme.palette === palette && !incoming.fade && prompt.opacity === 0 &&
            incoming.scene.uid === uid && incoming.scene.source === null && !paints.size,
        'Each matching wallpaper keeps its own palette, staged while credentials are still hidden');
        paint();
        login._userTransition.timeline.complete();
        finishPanelPaint();
        assert(login._background.content === sharedContent && login.theme.palette === palette,
            'Both accounts reuse the shared texture and blur source');
        login.page = 'users';
        login._resetPrompt();
    }
    login._warmGreeterScene = () => warm;

    for (const interrupted of [false, true]) {
        login.page = 'users';
        prepare(personal, false);
        login._showBouncerFromUsers(item);
        login.startSession('gdm-password');
        login.startSession('duplicate');
        assert(login._pendingSession.serviceName === 'gdm-password' && login._pendingSessionWatchdog,
            'The first service request survives preparation independently of the transition');
        if (interrupted)
            login._finishUsersFade(); // The monitors-changed handler settles the animation.
        else {
            idles.delete(login._pendingSessionWatchdog); // The paint wins over the watchdog.
            paint();
        }
        finishPanelPaint();
        incoming.resolve();
        await incoming.ready;
        assert(events.filter(([event]) => event === 'session').length === Number(interrupted) + 1 &&
            events.at(-1).join() === 'session,gdm-password' && !login._pendingSession && !login._pendingSessionWatchdog,
        'Preparation completed or interrupted hands off the pending service exactly once');
        login._signingIn = false;
    }

}
print('Login page transitions: paint gate, cross-fade, glide, reverse and backdrop settling PASS');

{
    const shared = {content: {}, pixbuf: {}};
    const source = {content: {}};
    const device = {};
    const login = new LoginScreen({queue_relayout() {}}, {});
    const effects = [];
    let sharedBlurReady = false;
    const effect = {sourceReady: candidate => candidate === null && sharedBlurReady,
        setSources(...args) { effects.push(args); }};
    Object.assign(login, {_enabled: true, theme: {blur: true, palette: {}}, _devicePalette: device,
        _card: {}, _background: {content: source.content},
        _incomingBackground: {opacity: 0}, _incomingVeil: {}, _sharedBackdrop: shared, _scene: {source},
        _scenes: {select: uid => ({uid}), lookup() {}}, _greeterUid: () => null,
        _sceneBlurEffects: () => [effect], _userThemesAllowed: () => true,
        _applyBouncerPalette(palette) { this.theme.palette = palette; },
        _syncBackdrop() {}, _prefetchGreeterScenes() {}, queueSync() {}});
    const load = login._wallpaperLoad = {image: {promise: Promise.resolve(shared)}};
    login._uploadWallpaper = ({content, pixbuf}) => login._setSharedWallpaper(content, pixbuf);
    await login._finishWallpaperLoad(load, 1);
    assert(load.done && login._sharedBackdrop.content === shared.content && login._background.content === source.content,
        'The shared wallpaper uploads independently of its blur while the personal scene is still active');
    login._userBackdropChanged(null, 300, true);
    assert(login._background.content === shared.content && login._wallpaper === shared.pixbuf && !login._sceneChange &&
        !login._scene && effects.at(-1)[0] === null && login.theme.palette === device,
    'The username prompt takes the shared wallpaper, blur source and device palette without waiting for blur');
    login._scene = {source};
    login._background.content = source.content;
    sharedBlurReady = true;
    const change = login._sceneChange = {scene: null};
    assert(login._sceneReadyAtPaint(change, true) && change.fade,
        'A prepared shared texture is a fade destination');
    login._startSceneFade(change, 300);
    assert(effects.at(-1)[0] === source && effects.at(-1)[1] === null &&
        login._incomingBackground.content === shared.content && login._incomingBackground.opacity === 0,
    'The incoming actor uses the existing shared content and the effect receives a null incoming source');
    change.timeline.frame(0.4);
    assert(effect.mix === 0.4 && login._incomingBackground.opacity === 102 && login._background.content === source.content,
        'The shared texture and its blur fade together above the outgoing texture');
    change.timeline.complete();
    assert(login._background.content === shared.content && login._wallpaper === shared.pixbuf &&
        !login._scene && !login._incomingBackground.content && effects.at(-1)[0] === null,
    'The shared layer is promoted once its fade completes');
}
print('Greeter shared scene: blur readiness, matching wallpaper mix and promotion PASS');

{
    const device = {}, personal = {palette: {}, source: {content: {}}}, shared = {content: {}};
    let complete, reveals = 0, selectedPalette;
    const warm = {ready: new Promise(resolve => { complete = resolve; })};
    const request = {uid: 1200};
    const first = {user: {}};
    const login = new LoginScreen({_userListLoaded: true, _userList: {numItems: () => 1},
        _userSelectionBox: {hide() {}}, _onUserListActivated() {}, queue_relayout() {}}, {});
    Object.assign(login, {_enabled: true, page: 'curtain', theme: {palette: device, blur: true},
        _devicePalette: device, _background: {content: personal.source.content}, _scene: personal,
        _sharedBackdrop: shared, _incomingBackground: {}, _incomingVeil: {}, _veil: {}, _card: {},
        _scenes: {select: () => request, lookup() {}}, _userThemesAllowed: () => true, _greeterUid: () => request.uid,
        _warmGreeterScene: () => warm, _preselectedItem: () => first, _sceneBlurEffects: () => [{sourceReady: () => false,
            setSources() {}}],
        _easeSheetBackdrop() {}, _prefetchGreeterScenes() {}, queueSync() {},
        _raiseAfterPaint() { reveals++; }, _applyBouncerPalette(palette) { selectedPalette = palette; }});
    const startup = login._prepareSceneChange(request.uid);
    assert(startup.revealAt === 1500000 && !idles.size, 'The startup cover can time out independently of prefetch');
    login.raiseCurtain();
    const navigation = login._sceneChange;
    assert(!startup.timeout && idles.size === 1 && idles.get(navigation.timeout)?.delay === 300 && !reveals,
        'Raising the one-user curtain replaces the startup wait with the shorter navigation deadline');
    runIdle();
    await navigation.ready;
    await Promise.resolve();
    assert(reveals === 1 && login._background.content === shared.content && selectedPalette === device &&
        login._pickedShared && !login._sceneChange, 'The stalled single-user visit reveals on shared at the deadline');
    warm.prepared = true;
    warm.scene = personal;
    complete();
    await warm.ready;
    assert(login._background.content === shared.content && selectedPalette === device && reveals === 1 && !idles.size,
        'The late scene never changes the revealed one-user visit');
}
print('One-user curtain: bounded navigation and late scene caching PASS');

const footer = {visible: true};
const allocating = new LoginScreen({set_allocation() {}, _userSelectionBox: {visible: false},
    get_text_direction: () => 0,
    _bottomButtonGroup: footer, _notListedButton: {get_preferred_width: () => [0, 100]}, _bannerView: {visible: false}, _logoBin: {visible: false}}, {});
allocating._curtain = {area: {}};
allocating.page = 'bouncer';
allocating._blackBackdrop = {};
allocating._background = {};
allocating._scrim = {};
allocating._veil = {};
allocating.queueSync = () => {};
for (units of [1, 2]) {
    const height = 768 * units;
    const x = 1920 * units;
    paintStage.width = x + 1366 * units;
    paintStage.height = 1080 * units;
    allocating.allocate({x1: x, y1: 0, get_size: () => [1366 * units, height]});
    assert(Object.values(placements.get(footer)).every(value => value === 0),
        'the empty footer must have a zero allocation instead of the old accessibility box');
    assert([allocating._background, allocating._scrim, allocating._veil].every(actor => {
        const rect = placements.get(actor);
        return rect.x === 0 && rect.y === 0 && rect.width === 1366 * units && rect.height === height;
    }), 'the empty wallpaper, scrim and veil must fill the primary monitor at every UI scale');
    const fallback = placements.get(allocating._blackBackdrop);
    assert(fallback.x === -x && fallback.y === 0 &&
        fallback.width === paintStage.width && fallback.height === paintStage.height,
    'the black fallback must cover both outputs when the primary is on the right');
}
print('Login layout: zero-sized empty footer, primary wallpaper and stage-sized fallback at both UI scales PASS');

{
    const clips = [];
    allocating._background.content = {get_preferred_width: () => 1536, get_preferred_height: () => 1536};
    allocating._background.set_clip = (...args) => clips.push(args);
    allocating.allocate({x1: 0, y1: 0, get_size: () => [1536, 960]});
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
    const originalPanel = loginMain.panel;
    for (const rtl of [false, true]) {
        for (const dying of [false, true]) {
            const bottom = parent(), right = parent();
            const panelManager = manager(), stockManager = manager();
            const qs = {};
            right.insert_child_at_index(qs, 0);
            const pointer = {_arrowSide: 3, _userArrowSide: 2, _sourceAlignment: 0.5,
                updateArrowSide(side) { this._arrowSide = this._userArrowSide = side; },
                setPosition(actor, alignment) { this.source = actor; this.alignment = alignment; }};
            const overlay = {visible: true, hide() { this.visible = false; }};
            const placeholder = {...overlay, visible: false};
            const menu = {_boxPointer: pointer, _arrowSide: 2, _arrowAlignment: 0.25, isOpen: true,
                _overlay: overlay, _grid: {layout_manager: {_overlay: placeholder}},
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
                assert(!overlay.visible && !placeholder.visible, 'the unused submenu actors stay unmapped');
                assert(loginA11yPanels.length === 1 && loginA11yPanels[0] === menu,
                    'the moved menu must get the accessibility panel');
                if (dying) {
                    bottom.disposed = true;
                    Object.defineProperty(dialog, '_a11yMenuButton', {get() {
                        throw new Error('never read actors from the dying dialog');
                    }});
                }
                login._restoreA11y(dying);
                assert(!loginA11yPanels.length, 'teardown must undo the accessibility panel first');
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
                assert(overlay.visible && !placeholder.visible, 'disable restores the original submenu actor visibility');
            }
        }
    }
    loginMain.panel = originalPanel;
}
print('Login accessibility: panel ownership, LTR/RTL alignment, repeated restore and dying-dialog cleanup PASS');

const curtainSource = read('lib/lockCurtain.js');
const faceSource = read('lib/lockClockFaces.js');
const measureSource = faceSource.slice(faceSource.indexOf('function inkExtents('), faceSource.indexOf('function clockLabel('));
const ClockRowsLayout = new Function('Clutter', 'GObject', 'clockRowsGeometry',
    `${measureSource}\nreturn ClockRowsLayout;`)(
    {LayoutManager: class {}}, {registerClass() {}}, clockRowsGeometry);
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

class ClockActorBox {
    set_origin(x, y) { this.x1 = x; this.y1 = y; }
    set_size(width, height) { this.width = width; this.height = height; }
    get_width() { return this.width; }
}
const {sizeCurtain, allocateCurtain, CurtainClockLayout} = new Function('Clutter', 'GObject',
    `${curtainSource.match(/const LARGE_CLOCK_SIZE =[^;]+;/)[0]}\n` +
    `${curtainSource.match(/const CLOCK_PADDING =[^;]+;/)[0]}\n` +
    `${faceSource.match(/function smallClockX\([\s\S]*?\n\}/)[0]}\n` +
    curtainSource.slice(curtainSource.indexOf('export function sizeCurtain('),
        curtainSource.indexOf('// The same clock lift')).replaceAll('export ', '') +
    '\nreturn {sizeCurtain, allocateCurtain, CurtainClockLayout};')(
    {LayoutManager: class {}, ActorBox: ClockActorBox, TextDirection: {RTL: 1}}, {registerClass() {}});
for (const [physicalWidth, physicalHeight, physicalScale, fontSize] of [
    [1366, 768, 1, 127], [2560, 1600, 1.667, 158], [3840, 2160, 1.5, 158], [5120, 2880, 2, 158],
]) {
    for (const uiScale of [1, 2]) {
        const width = Math.round(physicalWidth / physicalScale) * uiScale;
        const height = Math.round(physicalHeight / physicalScale) * uiScale;
        const curtain = {large: {style: 'original'}, face: {resize() {}}};
        sizeCurtain(curtain, null, uiScale);
        assert(curtain.large.style === 'original', 'a missing monitor must retain the clock style');
        sizeCurtain(curtain, {height}, uiScale);
        assert(curtain.large.style === `font-size: ${fontSize}px;`,
            'the shared lock/login font must retain laptop sizing and cap at 158 px above 960 dp');
        // Feed measured-size fixtures into the layout. The date/weather row
        // starts at 16px at text scale 1, independent of the large clock cap.
        const digitsHeight = Math.round(203 * fontSize / 158) * uiScale;
        const blockWidth = 320 * uiScale, blockHeight = digitsHeight + 44 * uiScale;
        Object.assign(curtain.large, {get_preferred_width: () => [0, blockWidth],
            get_preferred_height: () => [0, blockHeight]});
        curtain.digits = {get_preferred_size: () => [0, 0, blockWidth, digitsHeight]};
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

function fittedClock(width, height, scale, notificationStart, size, rtl, faceWidth, faceHeight) {
    const actor = (width, height) => ({
        get_preferred_size: () => [0, 0, width, height],
        get_preferred_width: () => [0, width],
        get_preferred_height: () => [0, height],
        set_scale(x, y) { this.scale = [x, y]; },
        allocate(box) { this.box = {...box}; },
    });
    const clock = {size, digits: actor(faceWidth, faceHeight), dateRow: actor(165 * scale, 20 * scale),
        lockIcon: actor(20 * scale, 20 * scale)};
    const layout = new CurtainClockLayout(clock);
    clock.large = {
        get_preferred_width: () => layout.vfunc_get_preferred_width(),
        get_preferred_height: width => layout.vfunc_get_preferred_height(clock.large, width),
        get_theme_node: () => ({get_length: () => 20 * scale}),
        get_text_direction: () => Number(rtl),
    };
    const shift = Number(notificationStart !== null);
    allocateCurtain(clock, width, height, 32 * scale, scale, () => {}, shift, rtl, notificationStart);
    const box = new ClockActorBox();
    box.set_origin(0, 0);
    box.set_size(clock.area.width, clock.area.height);
    layout.vfunc_allocate(clock.large, box);
    return clock;
}

// The portrait notification column starts at 448 stage px (half the output plus 24dp).
for (const [face, largeWidth, largeHeight, smallWidth, smallHeight] of [
    ['analog', 538, 538, 194, 194], ['line', 366, 148, 132, 54], ['weather', 366, 246, 132, 90],
]) {
    for (const [width, height, scale, column] of [
        [800, 1920, 2, 448],
        [Math.round(2560 / 1.6666667), Math.round(1600 / 1.6666667), 1, 912],
    ]) {
        for (const size of ['large', 'small']) {
            const small = size === 'small';
            const faceWidth = (small ? smallWidth : largeWidth) * scale / 2;
            const faceHeight = (small ? smallHeight : largeHeight) * scale / 2;
            for (const notificationStart of [column, null]) {
                for (const rtl of [false, true]) {
                    const {area, digits, dateRow} =
                        fittedClock(width, height, scale, notificationStart, size, rtl, faceWidth, faceHeight);
                    const inset = (small ? 48 : 28) * scale;
                    const end = notificationStart === null ? width - inset : notificationStart - 28 * scale;
                    const start = rtl ? width - end : inset;
                    const limit = rtl ? width - inset : end;
                    const fittedWidth = Math.min(faceWidth, end - inset);
                    const factor = fittedWidth / faceWidth;
                    const message = `${width}×${height} @${scale} ${face}/${size} ${rtl ? 'RTL' : 'LTR'} column=${notificationStart}`;
                    assert(digits.scale.every(value => value === factor) &&
                        digits.box.width === faceWidth && digits.box.height === faceHeight,
                    `${message}: only shrink the natural face, uniformly`);
                    const faceX = area.x + digits.box.x1;
                    assert(faceX >= start && faceX + fittedWidth <= limit &&
                        [area.x, area.y, area.width, area.height, digits.box.x1, dateRow.box.y1].every(Number.isInteger),
                    `${message}: clamp the face inside the padded interval and use whole-pixel boxes`);
                    assert(dateRow.box.y1 === Math.ceil(faceHeight * factor) + 20 * scale &&
                        dateRow.box.height === 20 * scale,
                    `${message}: keep the date at its natural height below the fitted face`);
                    if (!small && factor === 1) {
                        const center = width / 2 + (rtl ? 1 : -1) * Number(notificationStart !== null) * width / 4;
                        assert(Math.abs(faceX + faceWidth / 2 - center) <= 1,
                            `${message}: keep the existing large clock anchor when it fits`);
                    } else if (small) {
                        assert(rtl ? faceX + fittedWidth === width - inset : faceX === inset,
                            `${message}: keep the small clock at its start inset`);
                    }
                }
            }
        }
    }
}
const wideSmall = fittedClock(800, 1920, 2, 448, 'small', false, 400, 100);
assert(wideSmall.area.x === 96 && wideSmall.area.width === 296 && wideSmall.digits.scale[0] === 296 / 400,
    'An oversized small face must shrink from its 48dp inset to the padded notification column');
const wideLarge = fittedClock(800, 1920, 2, null, 'large', false, 1000, 100);
assert(wideLarge.area.x === 56 && wideLarge.area.width === 688 && wideLarge.digits.scale[0] === 688 / 1000,
    'An oversized large face without notifications must fit between the two 28dp insets');
print('Curtain clock: portrait face fit and unchanged fractional landscape geometry PASS');

const {syncCurtainClock, freezeCurtainClockForProbe} = new Function('GLib',
    curtainSource.slice(curtainSource.indexOf('export function syncCurtainClock('),
        curtainSource.indexOf('export function sizeCurtain(')).replaceAll('export ', '') +
    '\nreturn {syncCurtainClock, freezeCurtainClockForProbe};')(GLib);
const clockLabels = [{text: '23'}, {text: '59'}];
const probeClock = {digits: {queue_relayout() {}, get_children: () => clockLabels},
    face: {sync(now, twelveHour) {
        clockLabels[0].text = now.format(twelveHour ? '%I' : '%H');
        clockLabels[1].text = now.format('%M');
    }},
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
const {stable, holdStable, destroyFromStockParent} = new Function('Atk', 'St', 'GObject',
    `${a11ySource}\nreturn {stable, holdStable, destroyFromStockParent};`)(
    {StateType: {HORIZONTAL: 1}}, {Widget}, GObject);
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
    const start = loginSource.indexOf("this._patch(dialog, '_onUserListActivated'");
    const end = loginSource.indexOf("this._patch(dialog, '_showPrompt'", start);
    const patchPick = new Function('login', 'dialog', 'Batch', 'ENTER_PASSWORD', 'setLoginDialogUser',
        `'use strict';\n${loginSource.slice(start, end)}`);
    class Hold {}
    const user = {get_user_name: () => 'alex'};
    const item = {user};
    for (const [getter, page, mapped, takesFocus, warmedUser] of [
        [false, 'users', false, true], [true, 'users', false, true], [false, 'users', false, false, user],
        [false, 'users', true, true], [false, 'bouncer', false, false, user],
    ]) {
        const calls = [];
        const prompt = {_chromeosTitle: {}, mapped, focusStyle: false,
            _userWell: {child: {_user: warmedUser}},
            setUser(selected) { assert(selected === user, 'set up the selected user'); calls.push('setUser'); },
            add_style_pseudo_class(name) {
                assert(name === 'focus' && !this.mapped, 'stage focus before mapping');
                this.focusStyle = true;
            },
            remove_style_pseudo_class(name) { assert(name === 'focus', 'clear staged focus'); this.focusStyle = false; },
            has_key_focus: () => takesFocus,
            begin({userName, hold}) {
                assert(userName === 'alex' && hold instanceof Hold, 'begin stock verification with the user and a hold');
                calls.push('begin');
            },
        };
        const dialog = Object.assign(loginDialogStub(getter, user), {_authPrompt: prompt, _updateSessions() { calls.push('sessions'); },
            _updateCancelButton() { calls.push('cancel'); },
            _conflictingSessionNotification: {destroy() { calls.push('dismiss'); }},
            _onUserListActivated() { calls.push('stock'); }});
        const login = {_enabled: true, page, _pageItems: () => [item],
            _patch(target, name, factory) { target[name] = factory(target[name]); },
            _showPickField() { calls.push('field'); },
            _showBouncerFromUsers(selected) {
                assert(selected === item && prompt.focusStyle === !mapped, 'map the selected prompt with its initial focus style');
                prompt.mapped = true;
                this.page = 'bouncer';
                calls.push('show');
            },
        };
        patchPick.call(login, login, dialog, {Hold}, 'Enter password', setLoginDialogUser);
        dialog._onUserListActivated(item);
        const expected = ['sessions', 'cancel', 'dismiss'];
        if (page !== 'users' || warmedUser !== user)
            expected.push('setUser');
        expected.push('field');
        if (page === 'users')
            expected.push('show');
        expected.push('begin');
        assert(calls.join() === expected.join() && dialog._user === user && login._selectedGridUser === 'alex' &&
            prompt._chromeosTitle.text === 'Enter password' && login.page === 'bouncer',
        'a listed account must prepare the prompt once and start verification after staging');
        assert(prompt.focusStyle === (page === 'users' && !mapped && takesFocus),
            'only a prompt that received focus may retain the staged pseudo class');
        login._enabled = false;
        dialog._onUserListActivated(item);
        assert(calls.join() === [...expected, 'stock'].join(), 'the pick wrapper must fall through after disable');
    }
}
print('Login pick: single prompt setup, stock verification hold, focus staging and disable fallback PASS');

{
    const marker = "}, 'key-focus-out', () => {";
    const start = loginSource.indexOf(marker) + marker.length;
    const onFocusOut = new Function('item', 'syncRing', 'gridFocusOutStyle',
        loginSource.slice(start, loginSource.indexOf('}, this);', start)));
    for (const [before, after] of [['focus selected', null], ['hover focus logged-in selected', 'hover logged-in']]) {
        let writes = 0, rings = 0;
        const item = {hover: before.startsWith('hover'), pseudoClass: before,
            get_style_pseudo_class() { return this.pseudoClass; },
            set_style_pseudo_class(value) { writes++; this.pseudoClass = value; }};
        const login = {_sceneFocusItem: item, queueSync() {}};
        onFocusOut.call(login, item, () => {
            assert(item.pseudoClass === after, 'the ring must sync after both stock pseudo classes are cleared');
            rings++;
        }, gridFocusOutStyle);
        assert(writes === 1 && rings === 1 && login._sceneFocusItem === (item.hover ? item : null),
            'focus out must leave hover and logged-in styling in place and clear focus and selected in a single write');
    }
}
print('Login grid focus out: one restyle, hover and logged-in state preserved PASS');

{
    let asked = 0, cleared = 0;
    const dialog = {_showUserList() {}, _hideUserListAndBeginVerification() {},
        _askForUsernameAndBeginVerification() { asked++; },
        _hideUserListAskForUsernameAndBeginVerification() { this._askForUsernameAndBeginVerification(); }};
    // The stock button captures this method before the feature patches the instance.
    const clicked = dialog._hideUserListAskForUsernameAndBeginVerification.bind(dialog);
    const login = {_enabled: true, page: 'users', _userBackdropChanged() {},
        _clearPickField() { cleared++; },
        _patch(target, name, factory) { target[name] = factory(target[name]); }};
    const start = loginSource.indexOf("for (const name of ['_showUserList'");
    const end = loginSource.indexOf("        this._patch(dialog, '_hideUserList',", start);
    new Function('login', 'dialog', loginSource.slice(start, end)).call(login, login, dialog);
    clicked();
    assert(asked === 1 && cleared === 1 && login._otherUser && login._otherUsername === '',
        'the retained stock Other user handler must mark the username flow through its inner method call');
    login._enabled = false;
    login._otherUser = false;
    clicked();
    assert(asked === 2 && cleared === 1 && !login._otherUser, 'the inner username wrapper must fall through after disable');

    const entry = {};
    const label = {};
    const widget = {_label: label};
    const prompt = {_textEntry: entry, _entry: entry, _userWell: {child: widget}};
    const other = new LoginScreen({_authPrompt: prompt}, {});
    other._otherUser = true;
    other._syncOtherUser();
    assert(label.opacity === 0,
        'step one must hide the name control while reserving its layout space');
    other._otherUsername = 'typed-user';
    prompt._entry = {};
    other._syncOtherUser();
    assert(label.opacity === 255 && label.text === 'typed-user',
        'step two must reveal the same reserved label with the submitted username');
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

const sheetAlphaSource = curtainSource.match(/^export const LIGHT_SHEET_ALPHA = .+;$/m)[0].replace('export ', '');
const fillAlign = 0;
class BackdropActor {
    constructor(props) {
        this.opacity = 255;
        Object.assign(this, props);
    }
}
const {createCurtainScrim, syncCurtainBackdrop, syncCurtainVeil, LIGHT_SHEET_ALPHA} = new Function(
    'clamp', 'addWallpaperBlur', 'BOUNCER_DIM', 'curtainDim', 'greeterTint', 'St', 'Clutter', 'stable',
    `${sheetAlphaSource}\n` +
    curtainSource.slice(curtainSource.indexOf('export function createCurtainScrim(')).replaceAll('export ', '') +
    '\nreturn {createCurtainScrim, syncCurtainBackdrop, syncCurtainVeil, LIGHT_SHEET_ALPHA};')(
    value => Math.max(0, Math.min(1, value)), actor => actor.blur, BOUNCER_DIM, curtainDim, greeterTint,
    {Bin: BackdropActor, Widget: BackdropActor}, {ActorAlign: {FILL: fillAlign}}, actor => actor);
assert(curtainDim(true) === 0.24 && curtainDim(false) === 0.32, 'desktop curtain dim must follow the palette');
const backdropScrim = () => Object.assign(createCurtainScrim(), {blur: {opacity: 0}, get_effect() { return this.blur; }});
const scrim = backdropScrim();
assert(scrim.child.x_expand && scrim.child.y_expand && scrim.child.x_align === fillAlign && scrim.child.y_align === fillAlign,
    'the black fill must expand to the scrim allocation on both axes');
const veil = {visible: false, opacity: 0};
for (const actor of [scrim, scrim.child, veil]) {
    Object.defineProperty(actor, 'style', {set() { throw new Error('animation must never invalidate St styles'); }});
}
for (const card of [false, true]) {
    const styledVeil = {};
    syncCurtainVeil(styledVeil, {card: '#e9ecdc'}, card);
    assert(styledVeil.style === (card ? 'background-color: rgba(255, 255, 255, 0.24);' :
        'background-color: rgba(233, 236, 220, 0.58);'), 'the fixed veil uses white for the card and the palette tint for the sheet');
    for (const light of [false, true]) {
        for (const powerSaving of [false, true]) {
            for (const progress of [-1, 0, 0.004, 0.25, 0.5, 0.75, 1, 2, 0.5, 0]) {
                const p = Math.max(0, Math.min(1, progress));
                scrim.blur.opacity = 1;
                syncCurtainBackdrop(scrim, veil, progress, powerSaving, card, light);
                const black = light ? 0.24 * (1 - p) : 0.32;
                const tint = card ? 0.24 : 0.58;
                assert(Math.abs(scrim.child.opacity / 255 * 0.32 - black) < 0.001 &&
                    Math.abs(veil.opacity / 255 * tint - (light ? tint * p : 0)) < tint / 510 + 1e-6,
                `wrong wallpaper opacities: card=${card} light=${light} powerSaving=${powerSaving} p=${p}`);
                assert(veil.visible === (light && p > 0), 'the veil must be visible only on light bouncers at p>0');
                assert(scrim.opacity === 255 && scrim.blur.opacity === (card || powerSaving ? 0 : p),
                    'full-screen blur must track progress independently of the black fill');
            }
        }
    }
}
syncCurtainBackdrop(scrim, veil, 1, false, false, true, {tint: 0, dim: 1});
assert(scrim.child.opacity === 255 && !veil.visible && veil.opacity === 0 && scrim.blur.opacity === 1,
    'the light login users page must keep its existing full-screen blur and dim');
print('Curtain backdrop: light/dark, card/sheet tint at p=0/0.5/1, return, clamping and power saving PASS');

{
    const login = new LoginScreen({}, {});
    login.theme = {palette: {light: true}, blur: true};
    login._scrim = scrim;
    login._veil = veil;
    login._card = {};
    login._progress = {value: 1};
    const adjustment = start => ({
        current: start,
        get value() { return this.current; },
        set value(value) { this.current = value; login._syncBackdrop(); },
        remove_transition() { this.transition = null; },
        get_transition() { return this.transition; },
        ease(target, params) { this.transition = {target, ...params}; },
    });
    login._sheetTint = adjustment(0);
    login._sheetDim = adjustment(1);
    for (const sheet of [true, false]) {
        login._userTransition = {reverse: !sheet};
        login._syncBackdrop();
        const [startTint, startDim] = [veil.opacity, scrim.child.opacity];
        assert(startTint === (sheet ? 0 : 255) && startDim === (sheet ? 255 : 0) && veil.visible,
            'the warm-up must hold the starting opacities with the tint ready to paint');
        login._easeSheetBackdrop(sheet, 150);
        for (const [actor, showing] of [[login._sheetTint, sheet], [login._sheetDim, !sheet]]) {
            const {target, duration, bezier, animationRequired} = actor.get_transition('value');
            const pageCurve = showing ? [0, 0, 0, 1] : [0.3, 0, 1, 1];
            assert(actor.value === +!showing && target === +showing && duration === 150 &&
                animationRequired && String(bezier) === String(pageCurve),
            'the tint and black fill must follow the incoming and outgoing page curves');
            actor.value = showing ? 0.7 : 0.4;
        }
        assert(veil.opacity === Math.round(255 * (sheet ? 0.7 : 0.4)) &&
            scrim.child.opacity === Math.round(255 * (sheet ? 0.4 : 0.7)) && scrim.blur.opacity === 1,
        'both fills must paint their intermediate opacities over steady blur');
        login._userTransition = null;
        login._easeSheetBackdrop(sheet);
        assert(veil.visible === sheet && veil.opacity === (sheet ? 255 : 0) &&
            scrim.child.opacity === (sheet ? 0 : 255) && scrim.blur.opacity === 1 &&
            !login._sheetTint.get_transition('value') && !login._sheetDim.get_transition('value'),
        'interruption must stop both eases and apply the target opacities immediately');
    }
}
print('Users backdrop: paint warm-up, page curves, intermediate opacities and interruption endpoints PASS');

{
    const stockStyle = 'font-weight: bold;';
    const stockFade = {opacity: 255, duration: 250, mode: 1}; // EASE_OUT_QUAD in the Clutter stub.
    const label = {style: stockStyle};
    const view = {
        opacity: 0,
        remove_transition() { this.transition = null; },
        ease(params) { this.transition = {...params, from: this.opacity, style: label.style}; },
        advance(fraction) {
            const {from, opacity} = this.transition;
            this.opacity = Math.round(from + (opacity - from) * (1 - (1 - fraction) ** 2));
            if (fraction === 1)
                this.remove_transition('opacity');
        },
    };
    const prompt = {_chromeosInk: {sheet: true, text: '#191d14'}, show() {}, remove_transition() {}};
    const dialog = {_authPrompt: prompt, _bannerLabel: label, _bannerView: view,
        _fadeInBannerView() { view.ease(stockFade); },
        _hideBannerView() { view.remove_transition('opacity'); view.opacity = 0; },
        _userSelectionBox: {remove_transition() {}}, _authMenuButton: {_menu: {close() {}}}, grab_key_focus() {}};
    const login = new LoginScreen(dialog, {});
    login._enabled = true;
    login._patch = (target, name, factory) => { target[name] = factory(target[name]); };
    const patchStart = loginSource.indexOf("this._patch(dialog, '_fadeInBannerView'");
    const patchEnd = loginSource.indexOf("this._patch(dialog, 'cancel'", patchStart);
    new Function('login', 'dialog', loginSource.slice(patchStart, patchEnd)).call(login, login, dialog);
    login._bannerStyle = stockStyle;
    login._gridSwipe = {};
    login._preselectedItem = () => null;
    login.theme = {palette: {light: true}, blur: true};
    login._card = {};
    login._scrim = backdropScrim();
    login._veil = {};
    login._sheetTint = {value: 1, remove_transition() {}};
    login._sheetDim = {value: 0, remove_transition() {}};
    login._progress = {current: 0, remove_transition() {}, ease(value) { this.target = value; },
        get value() { return this.current; }, set value(value) { this.current = value; login._syncBackdrop(); }};
    login.queueSync = login._resetPrompt = () => {};
    login._syncProgress = login.sync = () => login._syncBackdrop();
    for (let visit = 0; visit < 2; visit++) {
        login.page = 'bouncer';
        dialog._fadeInBannerView();
        login._raiseAfterPaint();
        runIdle();
        assert(label.style === stockStyle && view.opacity === 0 && login._veil.opacity === 1,
            'the sheet banner must keep stock ink and zero opacity through warm-up');
        [...paints.values()][0]();
        assert(label.style === 'color: #191d14;' && login._progress.target === 1 && view.opacity === login._veil.opacity,
            'the first painted frame must start the banner and tint together');
        for (const value of [0.4, 1]) {
            login._progress.value = value;
            assert(view.opacity === Math.round(value * 255), 'banner opacity must follow the tint');
        }
        login.showCurtain(false);
        assert(label.style === stockStyle && view.opacity === 0 && !login._sheetBannerReady,
            'leaving resets the banner so another visit can fade in');
    }
    for (const afterPaint of [false, true]) {
        prompt._chromeosInk.sheet = true;
        login._card._geometry = null;
        login.page = 'bouncer';
        dialog._fadeInBannerView();
        login._raiseAfterPaint();
        runIdle();
        if (afterPaint) {
            [...paints.values()][0]();
            login._progress.value = 0.4;
        }
        const from = afterPaint ? 102 : 0;
        assert(label.style === (afterPaint ? 'color: #191d14;' : stockStyle) &&
            view.opacity === from && !view.transition, 'the sheet must own banner opacity during warm-up and fade');
        login._card._geometry = {width: 1280};
        prompt._chromeosInk.sheet = false;
        login.sync();
        assert(label.style === stockStyle && view.opacity === from,
            `growing into card mode ${afterPaint ? 'during the fade' : 'before the first paint'} must restore ink without an opacity jump`);
        if (!afterPaint) {
            assert(!view.transition && paints.size === 1, 'the card banner must wait for the existing paint gate');
            dialog._fadeInBannerView();
            assert(!view.transition && view.opacity === 0, 'another fade request must also wait for the first paint');
            [...paints.values()][0]();
        }
        const fade = view.transition;
        assert(view.opacity === from && fade?.from === from && fade.style === stockStyle &&
            Object.entries(stockFade).every(([key, value]) => fade[key] === value),
        'hand-back must ease from the current opacity with the stock ink, duration and curve');
        view.advance(0.5);
        const midway = view.opacity;
        login.sync();
        assert(midway > from && midway < 255 && view.opacity === midway && view.transition === fade,
            'the banner must keep its intermediate opacity and running fade through backdrop syncs');
        view.advance(1);
        login.sync();
        assert(view.opacity === 255 && !view.transition, 'the hand-back fade must finish at full opacity');
        login.showCurtain(false);
    }
    dialog._fadeInBannerView();
    view.advance(1);
    assert(view.opacity === 255 && label.style === stockStyle, 'the other bouncers use the stock banner fade');
}
print('Sheet banner: painted-frame start, shared opacity, reset, revisit and stock hand-back PASS');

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
        ANDROMEDA_PROBE_GREETER_LIVE_DIR: directory.get_path(),
        ANDROMEDA_PROBE_GREETER_USERS_DIR: directory.get_child('missing-users').get_path()};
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
    const Feature = new Function('isUserSession', 'Gio', 'GLib', 'Main', 'global', 'greeterPaletteData', 'writeText', 'exportGreeterBlur',
        'const colorWrites = {pending: Promise.resolve()};\n' +
        source.slice(source.indexOf('let appReachWrites'), source.indexOf('const seedCache')) +
        `return class {${source.slice(source.indexOf('    _trackWork('), source.indexOf('    async _apply()'))}
        ${source.slice(source.indexOf('    async _exportGreeterPalette('), source.indexOf('    // Custom gives'))}};`)(
        isUserSession, Gio, {get_user_cache_dir: () => '/fixture', build_filenamev: parts => parts.join('/')}, main,
        {display: {get_monitor_scale: () => 1}}, greeterPaletteData,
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
    const palette = buildScheme(1, true, 'standard', 'standard');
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
    const Extension = new Function('isUserSession', 'normalizeSessionMode', 'Main', 'loadExport', 'console',
        `return class {${source.slice(source.indexOf('    _featureKey('),
            source.indexOf('    // enable() is synchronous once a module is loaded.'))}
        };`.replace("import('./lib/greeterExport.js')", 'loadExport()'))(isUserSession, normalizeSessionMode, main,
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
            bouncerSource.indexOf('export function syncBouncerActions(')).replace('export ', '') +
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
    const recordedUids = [];
    const SessionLogin = new Function('Main', 'Clutter', 'St', 'global', 'setTimelineBezier', 'logError', 'GLib',
        'rememberGreeterUid',
        'adjustAnimationTime', 'motionTime',
        `class SessionLogin {${loginSource.slice(loginSource.indexOf('    startSession('),
            loginSource.indexOf('    _teardownCurtain('))}}\nreturn SessionLogin;`)(
        {panel}, {Timeline}, {Settings: {get: () => settings}, ReducedMotion: {REDUCE: 1}},
        {stage: paintStage}, () => {}, error => { throw error; }, FakeGLib, uid => recordedUids.push(uid), ms => ms, Math.round);
    Object.defineProperty(SessionLogin.prototype, '_noBlur', Object.getOwnPropertyDescriptor(LoginScreen.prototype, '_noBlur'));
    SessionLogin.prototype._finishSceneChange = LoginScreen.prototype._finishSceneChange;
    const actor = (opacity = 255) => ({opacity, remove_transition() {}});
    let calls = 0;
    const fixture = (light, card, blur = true) => {
        const login = new SessionLogin();
        login.theme = {blur};
        login._enabled = true;
        login.dialog = {_authPrompt: actor(), _bottomButtonGroup: actor(), _userSelectionBox: actor(),
            _bannerView: actor(), _user: {get_uid: () => 1234}, _greeter: {call_start_session_when_ready() { calls++; }},
            remove_transition() {}};
        login.backButton = actor();
        login.signInButton = actor();
        login._card = actor();
        login._curtain = {large: actor(), lockIcon: actor()};
        login._progress = {value: 1, remove_transition() {}};
        login._swipe = {enabled: true};
        login._scrim = backdropScrim();
        login._veil = actor(0);
        login._finishUsersFade = login._finishPageSlide = login._clearUsernameFade = login._cancelPagePaint =
            login._clearPreparedScene = login._finishPanelInk = () => {};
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
                'black fill, blur and veil must fade together');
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
                Math.abs(login._scrim.child.opacity / 255 * 0.32 - (light ? 0.24 : 0.32)) < 0.001,
            'restoring before the paint must cancel session switching and return to the correct curtain');
        }
    }
    assert(!recordedUids.length, 'A canceled sign-in must leave the previous UID record alone');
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
    assert(recordedUids.length === calls && recordedUids.every(uid => uid === 1234),
        'A completed sign-in remembers the UID once through the paint or the watchdog');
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
let focusedEntry = null;
const submitPrompt = actor({_passwordEntry: password, _textEntry: plain, _entry: password, _queryingService: null,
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
        focusedEntry = sensitive ? this._entry : null;
    },
    updateEntry(secret) {
        const entry = secret ? password : plain;
        if (this._entry !== entry)
            focusedEntry = null;
        this._entry = entry;
    },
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
submitPrompt.setUser(null);
submitPrompt.setUser(null);
assert(builds === 2, 'a reset with no user must retain the widget on Shell 51');

for (const [label, service, reactive, entry, focus] of [
    ['51.2 question', 'gdm-password', true, password, password],
    ['51.1 question', 'gdm-password', false, password, null],
    ['reset', null, true, password, null],
    ['same entry', 'gdm-password', true, plain, plain],
]) {
    submitPrompt._entry = plain;
    submitPrompt._queryingService = service;
    plain.reactive = reactive;
    password.reactive = false;
    focusedEntry = reactive ? plain : null;
    const before = calls;
    submitPrompt.updateEntry(entry === password);
    assert(submitPrompt._entry === entry && entry.reactive === Boolean(focus) && focusedEntry === focus &&
        calls === before + Number(focus === password), `${label} must preserve sensitivity and focus across updateEntry`);
}
print('Stock entry swap: sensitivity and focus for both question orders, reset and unchanged entry PASS');

const retainedSubmit = submitPrompt.setActorInDefaultButtonWell.bind(submitPrompt);
signIn.emit('destroy');
signInDisposed = true;
assert(submitPrompt._chromeosSignIn === null, 'footer destruction must clear the prompt reference');
assert(retainedSubmit(next) === 'stock-well' && submitPrompt._defaultButtonWellActor === next,
    'stopSpinning must fall back to stock when its shared footer is gone');
submitPrompt._chromeosSyncSubmit();
const lateSensitivity = submitPrompt.updateSensitivity.bind(submitPrompt);
delete submitPrompt._chromeosSubmit;
const beforeLateSensitivity = calls;
lateSensitivity({sensitive: false});
assert(calls === beforeLateSensitivity + 1 && !next.reactive, 'a retained wrapper must fall back after the feature is removed');
print('Stock submit: empty policy, verifier sensitivity, spinner, username, user identity and late fallback PASS');

class ActorBox {
    constructor(values) { Object.assign(this, values); }
    set_origin(x, y) { this.x1 = x; this.y1 = y; }
    set_size(width, height) { this.x2 = this.x1 + width; this.y2 = this.y1 + height; }
}
let nameScale = 1;
const NameLayout = new Function('Clutter', 'GObject', 'St', 'global',
    bouncerSource.slice(bouncerSource.indexOf('class NameLayout '),
        bouncerSource.indexOf('function nameTexts(')) + '\nreturn NameLayout;')(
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
const {bouncerCardGeometry, bouncerCardStyle, bouncerInk, syncBouncerFieldInk,
    syncBouncerMessageInk, allocateBouncer, syncBouncerCard} = new Function('Clutter',
    'addSoftShadow', 'removeSoftShadow', 'addWallpaperBlur', 'removeWallpaperBlur', 'greeterTint',
    'linearized', 'LIGHT_SHEET_ALPHA',
    `${geometrySource}
    return {bouncerCardGeometry, bouncerCardStyle, bouncerInk, syncBouncerFieldInk, syncBouncerMessageInk, allocateBouncer, syncBouncerCard};`)(
    {TextDirection: {RTL: 1}}, card => cardShadows.add(card), card => cardShadows.delete(card),
    card => {
        if (!cardEffects.has(card))
            cardEffects.set(card, {});
        return cardEffects.get(card);
    }, card => cardEffects.delete(card), greeterTint, linearized, LIGHT_SHEET_ALPHA);
for (const light of [false, true]) {
    const palette = {...NEUTRAL_GREETER_PALETTE, light};
    for (const blur of [false, true]) {
        assert(bouncerCardStyle(palette, blur) ===
            `background-color: ${greeterTint(palette.card, blur ? light ? 0.86 : 0.72 : 1)};`,
        'only the master switch makes the card fill opaque in either palette');
    }
}
const lightInk = {...NEUTRAL_GREETER_PALETTE, light: true, card: '#e9ecdc',
    onCard: '#191d14', onCardVariant: '#44483d', cardError: '#ba1a1a'};
const lowContrast = {...lightInk, onCard: '#42453d'};
const rgb = hex => [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16));
const luminance = color => {
    const [r, g, b] = color.map(linearized);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const composite = (front, back, alpha) => {
    const coverage = Math.floor(alpha * 255) / 255;
    return front.map((channel, i) => Math.floor(channel * coverage + back[i] * (1 - coverage)));
};
const contrast = (ink, background) => (luminance(background) + 5) / (luminance(rgb(ink)) + 5);
const overBlack = composite(rgb(lightInk.card), rgb('#000000'), LIGHT_SHEET_ALPHA);
assert(bouncerInk({_geometry: null}, lightInk).text === lightInk.onCard &&
    [lowContrast.onCard, lightInk.onCardVariant, lightInk.cardError].every(color => contrast(color, overBlack) < 4.5),
'the light fixtures must exercise both the retained and adjusted ink roles');
for (const palette of [lightInk, lowContrast]) {
    const ink = bouncerInk({_geometry: null}, palette);
    const [, r, g, b, alpha, border] = ink.fieldStyle.match(
        /background-color: rgba\((\d+), (\d+), (\d+), ([\d.]+)\); border: 1px solid (#[\da-f]{6});$/);
    assert(border === ink.text, 'the one logical pixel outline must use the sheet ink');
    for (const wallpaper of ['#000000', '#ffffff']) {
        const sheet = composite(rgb(palette.card), rgb(wallpaper), LIGHT_SHEET_ALPHA);
        const field = composite([+r, +g, +b], sheet, +alpha);
        for (const [role, color, background, minimum] of [
            ['title', ink.text, sheet, 4.5],
            ['field text', ink.text, field, 4.5],
            ['eye', ink.text, field, 3],
            ['field outline', border, sheet, 3],
            ['hint', ink.variant, sheet, 4.5],
            ['error', ink.error, sheet, 4.5],
        ]) {
            assert(contrast(color, background) >= minimum, `${role} must reach ${minimum}:1 over ${wallpaper}`);
        }
    }
    const cardInk = bouncerInk({_geometry: {width: 1280}}, palette);
    assert(!cardInk.sheet && cardInk.text === palette.onCard && cardInk.variant === palette.onCardVariant &&
        cardInk.error === palette.cardError &&
        cardInk.fieldStyle === `color: ${palette.onCard}; background-color: ${greeterTint(palette.onCard)};`,
    'the light card must retain its original inks and field fill');
}
const darkInk = {...lightInk, light: false};
const dark = bouncerInk({_geometry: null}, darkInk);
assert(!dark.sheet && dark.text === darkInk.onSurface && dark.variant === darkInk.onSurfaceVariant &&
    dark.error === darkInk.error &&
    dark.fieldStyle === `color: ${darkInk.onSurface}; background-color: ${greeterTint(darkInk.onSurface)};`,
'the dark full-screen bouncer must retain the wallpaper ink roles');
print('Light sheet contrast: title, field text and outline, eye, hint and error over black and white wallpaper PASS');

{
    let checked = 0, submits = 0, moving = false, theme = {};
    let candidate = darkInk;
    const widget = (props = {}, Widget = FadeActor) => new Widget({style: null, style_class: '', visible: true, stage: paintStage,
        get_stage() { return this.stage; },
        get_children() { return this.children; },
        has_style_class_name(name) { return this.style_class.split(' ').includes(name); },
        add_style_class_name(name) { this.style_class = [this.style_class, name].filter(Boolean).join(' '); },
        remove_style_class_name(name) { this.style_class = this.style_class.split(' ').filter(value => value !== name).join(' '); },
        ensure_style() {
            const ink = bouncerInk(login._card, candidate);
            assert(this !== prompt && this.visible && this.get_stage() &&
                prompt.pseudoClass === 'first-child focus' && prompt.style === `color: ${ink.text};` &&
                prompt.has_style_class_name('andromeda-bouncer-on-light') === candidate.light &&
                prompt._textEntry.style === originalInk.fieldStyle && prompt._passwordEntry.style === ink.fieldStyle &&
                field.style === ink.fieldStyle &&
                field.style_class === prompt._passwordEntry.style_class && prompt._message.style === `color: ${ink.error};` &&
                prompt._chromeosInk === originalInk && !submits, 'a slice must resolve focused candidate styles without syncing submit');
            checked++;
        }, ...props});
    const originalInk = bouncerInk({}, lightInk);
    const prompt = widget({visible: false, style: `color: ${originalInk.text};`, pseudoClass: 'first-child',
        style_class: 'andromeda-bouncer-on-light andromeda-login-prompt', _chromeosInk: originalInk,
        get_style_pseudo_class() { return this.pseudoClass; },
        set_style_pseudo_class(value) { this.pseudoClass = value; },
        add_style_pseudo_class(name) { this.pseudoClass += ` ${name}`; },
        _chromeosSyncSubmit() { submits++; }});
    const untouched = () => { throw new Error('prompt warm must leave the excluded branch alone'); };
    const excluded = {get_children: untouched, ensure_style: untouched};
    prompt._textEntry = widget({...excluded, stage: null, style: originalInk.fieldStyle});
    prompt._passwordEntry = widget({style: originalInk.fieldStyle, style_class: 'andromeda-bouncer-sheet-field password'});
    prompt._message = widget({style: `color: ${originalInk.error};`, style_class: 'login-dialog-message-warning'});
    const entryArea = widget({children: [prompt._passwordEntry], vfunc_style_changed: {}});
    const field = widget({style: originalInk.fieldStyle, style_class: prompt._passwordEntry.style_class});
    const qr = widget(excluded, QrCode);
    let replacements = 0;
    const avatar = widget({children: [widget(excluded)], ensure_style() {
        checked++;
        this.children[0].stage = null;
        this.children = [widget({ensure_style() { checked++; replacements++; }})];
    }}, Avatar);
    prompt.children = [field, entryArea, prompt._textEntry, prompt._message, qr, avatar,
        widget({...excluded, visible: false}), ...Array.from({length: 13}, () => widget())];
    const login = new LoginScreen({_authPrompt: prompt}, {});
    Object.assign(login, {_enabled: true, page: 'users', _devicePalette: lightInk, _card: {},
        _themeContext: {get_theme: () => theme}, _preparedScene: {scene: {palette: darkInk}}, _pickField: field});
    Object.defineProperty(login, 'greeterThemeMotion', {get: () => moving});
    const styleState = () => JSON.stringify([prompt, prompt._textEntry, prompt._passwordEntry, prompt._message, field]
        .map(actor => [actor.style, actor.style_class, actor.pseudoClass]));
    const originalStyles = styleState();
    login._queueGreeterTheme();
    login._queueGreeterTheme();
    const source = login._promptStyleWarmId;
    runIdle();
    assert(checked === 12 && idles.size === 1 && login._promptStyleWarmId === source && styleState() === originalStyles,
        'the warm must use one source and restore exact styles after its first 12 widgets');
    runIdle();
    assert(checked === 19 && replacements === 1 && !idles.size && !login._promptStyleWarmId && styleState() === originalStyles,
        'the next slice must finish the hidden subtree without repeating the first slice');
    login._queueGreeterTheme();
    runIdle();
    assert(checked === 19, 'the same palette and theme must skip the warm');

    theme = {};
    moving = true;
    login._invalidatePromptStyles();
    runIdle();
    assert(checked === 19 && !idles.size && !login._warmedPromptStyles, 'theme motion must defer a warm of the new theme');
    moving = false;
    login._queueGreeterTheme();
    runIdle();
    assert(checked === 31, 'the next settled idle must warm the new theme');
    login._cancelPromptStyleWarm();
    assert(!idles.size && styleState() === originalStyles, 'canceling a sliced warm must leave the prompt ready to show');

    login._preparedScene = null;
    candidate = lightInk;
    login._queueGreeterTheme();
    runIdle();
    runIdle();
    assert(checked === 50 && replacements === 3 && login._warmedPromptStyles.palette === lightInk &&
        styleState() === originalStyles,
        'without a prepared scene, warm the device palette and keep the current prompt state');
    theme = {};
    prompt.stage = null;
    login._queueGreeterTheme();
    runIdle();
    assert(checked === 50 && !idles.size && styleState() === originalStyles && login._warmedPromptStyles.theme !== theme,
        'a detached prompt must skip the whole warm');
    prompt.stage = paintStage;
    prompt.visible = true;
    login._queueGreeterTheme();
    assert(!idles.size && prompt._chromeosInk === originalInk && !submits,
        'a visible prompt must not queue warming or touch its active ink or submit state');

    prompt.visible = false;
    const failure = new Error('style warm failed');
    prompt.children.at(-1).ensure_style = () => { throw failure; };
    const errors = handoffErrors.length;
    login._queueGreeterTheme();
    runIdle();
    runIdle();
    assert(!idles.size && !login._promptStyleWarmId && login._warmedPromptStyles.theme !== theme &&
        styleState() === originalStyles && handoffErrors.length === errors + 1 && handoffErrors.at(-1) === failure,
    'a later slice that throws must restore styles, remove the idle and log the error once');

    prompt.children.pop();
    const user = {};
    const pseudoWrites = [];
    const tile = {user, mapped: true, get_style_pseudo_class: () => 'focus selected',
        set_style_pseudo_class(value) { pseudoWrites.push(value); }};
    prompt._userWell = {child: {}};
    let userSetups = 0;
    prompt.setUser = selected => {
        userSetups++;
        prompt._userWell.child = {_user: selected};
    };
    Object.assign(login, {_sceneFocusItem: tile, _greeterUid: () => 1000,
        _preparedScene: {scene: {uid: 1000, palette: lightInk}},
        _dressPromptUser(palette, ink) {
            assert(palette === lightInk && ink === originalInk.text, 'dress the focused account with its candidate ink');
        },
        _showPickField() {}});
    login._queuePromptStyleWarm();
    runIdle();
    const beforeSwap = login._promptStyleWarmId;
    assert(!pseudoWrites.length, 'warming must leave an arriving tile alone until its page is laid out');
    login._gridSlots = new Map([[tile, {}]]);
    theme = {};
    login._invalidatePromptStyles();
    assert(!idles.has(beforeSwap) && idles.size === 1, 'a hidden theme swap replaces the unfinished warm source');
    while (idles.size)
        runIdle();
    const warm = login._warmedPromptStyles;
    assert(userSetups === 1 && warm.user === user && warm.widget === prompt._userWell.child && warm.theme === theme &&
        String(pseudoWrites) === ',focus selected' && styleState() === originalStyles,
    'warm the focused account and tile focus-out style on the new theme, keeping the same hidden account widget');
}
print('Hidden prompt styles: safe branches, sliced warming, motion guards, restoration and error cleanup PASS');

{
    const login = new LoginScreen({}, {});
    const live = loginMain.panel.statusArea.quickSettings;
    const changes = [];
    const button = loginMain.panel.statusArea.quickSettings = {...live, mapped: true, pseudo_class: 'focus',
        style_class: 'panel-button', add_style_class_name() { this.light = true; changes.push(true); },
        remove_style_class_name() { this.light = false; changes.push(false); }};
    const theme = {};
    login._warmQuickSettingsInk(theme);
    login._warmQuickSettingsInk(theme);
    assert(String(changes) === 'true,false' && !button.light,
        'warming uses the live button once and restores its ink before returning');
    button.pseudo_class = 'hover';
    login._warmQuickSettingsInk(theme);
    login._warmQuickSettingsInk({});
    assert(String(changes) === 'true,false,true,false,true,false' && !button.light,
        'the warmed style follows button state and theme changes');
    loginMain.panel.statusArea.quickSettings = live;
}

{
    const login = new LoginScreen({}, {});
    const monitor = loginMain.layoutManager.primaryMonitor = {width: 1728, height: 1080};
    const area = {x: 10, y: 20, width: 300, height: 240};
    const dark = {}, light = {};
    let samples = 0;
    login._wallpaperSupportsDarkText = pixbuf => {
        samples++;
        return pixbuf === light;
    };
    const ink = pixbuf => login._wallpaperClockInk(pixbuf, area, login._clockSampleKey(area));
    assert(!ink(dark) && ink(light) && !ink(dark) && ink(light) && samples === 2,
        'each wallpaper must retain its own sample, including a false result');
    monitor.width++;
    assert(!ink(dark) && samples === 3, 'a monitor resize invalidates the crop even if the clock box is unchanged');
    area.height++;
    assert(!ink(dark) && samples === 4, 'a Large Text clock layout must resample the changed crop');
    delete loginMain.layoutManager.primaryMonitor;
    assert(login._clockSampleKey(area) === null, 'a temporarily missing output must skip the crop');
}
print('Greeter clock ink: per-wallpaper cache, output and Large Text invalidation PASS');

{
    const fieldRules = [...read('stylesheet.css').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)];
    const makeEntry = () => ({classes: new Set(),
        has_style_class_name(name) { return this.classes.has(name); },
        add_style_class_name(name) { this.classes.add(name); }, remove_style_class_name(name) { this.classes.delete(name); }});
    const prompt = {_textEntry: makeEntry(), _passwordEntry: makeEntry()};
    for (const geometry of [null, {width: 1280}]) {
        const ink = bouncerInk({_geometry: geometry}, lightInk);
        syncBouncerFieldInk(prompt, ink);
        for (const entry of [prompt._textEntry, prompt._passwordEntry]) {
            const sheet = entry.classes.has('andromeda-bouncer-sheet-field');
            assert(sheet === !geometry, 'the sheet field sizing class must follow mode changes');
            for (const rtl of [false, true]) {
                const base = '.chromeos-bouncer.andromeda-bouncer .login-dialog-prompt-entry';
                const selectors = [base, ...(sheet ? [`${base}.andromeda-bouncer-sheet-field`] : [])].flatMap(selector =>
                    [selector, ...(rtl ? [`${selector}.andromeda-bouncer-rtl`] : [])]);
                const rules = fieldRules.filter(([, group]) => group.split(',').some(selector => selectors.includes(selector.trim())));
                const css = rules.map(([, , declarations]) => declarations).join(' ');
                const style = Object.fromEntries([...`${css} ${entry.style}`.matchAll(/([\w-]+):\s*([^;]+);/g)]
                    .map(([, property, value]) => [property, value.trim()]));
                for (const scale of [1, 2]) {
                    const pixels = value => parseFloat(value) * scale;
                    const border = pixels(style.border);
                    const [top, right, bottom, left] = style.padding.split(/\s+/).map(pixels);
                    assert(border === (sheet ? scale : 0) && pixels(style.width) + left + right + 2 * border === 300 * scale &&
                        [style.height, style['max-height']].every(value => pixels(value) + top + bottom + 2 * border === 56 * scale),
                    `field outline and outer size at scale ${scale} must be ${sheet ? scale : 0}px and ${300 * scale}x${56 * scale}`);
                    assert(left + border === (rtl ? 8 : 16) * scale && right + border === (rtl ? 16 : 8) * scale,
                        'the outline must preserve the text and eye insets in both directions');
                }
            }
        }
    }
}
print('Bouncer fields: outline and 300x56 outer size at scales 1 and 2 in LTR and RTL PASS');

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
assert(!bouncerCardGeometry({width: 1536, height: 960}) && bouncerCardGeometry({width: 1728, height: 1080}),
    'fractional 2560x1600 uses a sheet, and fractional 2880x1800 fits the card');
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

const visual = () => ({opacity: 255, translation_x: 0, translation_y: 0,
    remove_transition() {}, show() { this.visible = true; }, hide() { this.visible = false; }});
const patchQuestion = (login, prompt) => {
    login._patch = (target, name, factory) => { target[name] = factory(target[name]); };
    const start = loginSource.indexOf("this._patch(prompt, 'setQuestion'");
    const end = loginSource.indexOf("        this._patch(prompt, 'setUser'", start);
    new Function('login', 'prompt', 'shellText', 'ENTER_PASSWORD', loginSource.slice(start, end))
        .call(login, login, prompt, text => text, 'Enter password');
};
const alternatePrompts = ['_authButton', '_authList', '_webLoginDialog'];
const patchPromptActivation = (login, prompt) => {
    for (const name of alternatePrompts) {
        prompt[name] = {visible: false, connectObject(signal, callback) {
            assert(signal === 'notify::visible', 'watch alternate prompt visibility');
            this.onVisible = callback;
        }, show() { this.visible = true; this.onVisible(); }};
    }
    const start = loginSource.indexOf("this._patch(prompt, '_activateNext'");
    const end = loginSource.indexOf('        this._dressPromptUser();', start);
    new Function('login', 'prompt', loginSource.slice(start, end)).call(login, login, prompt);
};

{
    const area = new FadeActor({visible: false});
    const prompt = {_entryArea: area, _fadeInElement(actor) {
        actor.visible = true;
        actor.opacity = 0;
        actor.ease({opacity: 255, duration: 500});
        return actor;
    }};
    const login = new LoginScreen({_authPrompt: prompt}, {});
    login._patch = (target, method, factory) => { target[method] = factory(target[method]); };
    login._enabled = true;
    const field = login._pickField = new FadeActor({opacity: 143, destroy() {
        assert(area.visible && area.opacity === this.opacity && !area.transition,
            'the real entry must inherit the stand-in opacity before the stand-in is destroyed');
        this.destroys++;
    }});
    patchPromptActivation(login, prompt);
    assert(prompt._fadeInElement(area) === area && !login._pickField && field.destroys === 1,
        'stock must show the real entry and release the stand-in in the same call');
    area.visible = false;
    prompt._fadeInElement(area);
    assert(area.visible && area.opacity === 0 && area.transition.duration === 500,
        'without a stand-in, the real entry must keep its stock fade');
}
print('Login field swap: stock visibility and same-frame opacity handoff PASS');

{
    const label = {text: 'sam', opacity: 255};
    const entry = {reactive: true, text: '123456'};
    const prompt = {visible: true, _entry: entry, _userWell: {child: {_user: null, _label: label}}, setUser() {}, _activateNext() {}};
    // 'sam' answered LoginDialog's username question, so its 'next' handler is gone.
    const dialog = {_authPrompt: prompt, _nextSignalId: 0};
    const login = new LoginScreen(dialog, {});
    Object.assign(login, {_enabled: true, page: 'bouncer', _otherUser: true, _otherUsername: 'sam', queueSync() {},
        _captureUsernameQuestion() {}, _mountUsernameFade() {}});
    login._patch = (target, method, factory) => { target[method] = factory(target[method]); };
    const start = loginSource.indexOf("this._patch(prompt, 'setUser'");
    new Function('login', 'prompt', loginSource.slice(start, loginSource.indexOf("        this._patch(prompt, '_onVerificationComplete'", start)))
        .call(login, login, prompt);
    patchPromptActivation(login, prompt);
    prompt.setUser({name: 'sam'});
    prompt._activateNext();
    assert(label.text === 'sam' && login._otherUsername === 'sam',
        'a retry for the same person, and a text answer in it, keep the typed name');
    prompt.setUser(null);
    assert(label.text === '' && label.opacity === 0 && login._otherUsername === '',
        'a sign-in that starts without a user must not show the name typed before it');
    prompt._activateNext();
    assert(login._otherUser && label.text === '' && login._otherUsername === '',
        'a text answer to a smartcard or remote sign-in must never show as the account name');
    dialog._nextSignalId = 1;
    entry.text = 'alex';
    prompt._activateNext();
    assert(login._otherUsername === 'alex', "LoginDialog's own username question must still keep the typed name");
    print('Login typed name: only the username question sets it, a prompt without a user forgets it PASS');
}

for (const afterIdle of [false, true]) {
    let resets = 0, returns = 0;
    const prompt = {...visual(), _textEntry: textEntry, _passwordEntry: passwordEntry, _entry: passwordEntry,
        _chromeosTitle: {}, _userWell: visual(), _inputWell: visual(),
        setQuestion() {}, _clearPreemptiveState() {}, reset() { resets++; }};
    const dialog = {_authPrompt: prompt, _userSelectionBox: visual(),
        _authMenuButton: {_menu: {close() {}}}, _bannerLabel: {}, _hideBannerView() {}, grab_key_focus() {}};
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
    login._easeSheetBackdrop = () => {};
    patchQuestion(login, prompt);
    login._usernameFade = {outgoing: []};
    login._gridSwipe = {};
    login._preselectedItem = () => null;
    login.showCurtain();
    if (afterIdle)
        runIdle();
    const idle = login._pageIdle, paint = login._pagePaint;
    prompt.setQuestion('Password');
    assert(!login._usernameFade && login._pageIdle === idle && login._pagePaint === paint,
        'a late password question must preserve the pending curtain return');
    if (!afterIdle)
        runIdle();
    [...paints.values()][0]();
    assert(returns === 1 && resets === 1 && !login._returning && !idles.size && !paints.size,
        'Escape must still finish the return animation and reset the prompt after a late question');
}
print('Other user cancellation: late password preserves the return paint/idle and resets prompt PASS');

{
    let submitted = 0, prepared = 0;
    const entry = {reactive: true, text: ''};
    const area = {...visual(), visible: true, remove_transition(name) { this.removed = name; }};
    const next = {set_color(color) { this.color = color; }};
    const disabledInk = {};
    const prompt = {_entry: entry, _passwordEntry: entry, _entryArea: area,
        _activateNext() {
            if (!this._entry.reactive)
                return;
            this._entry.reactive = false;
            this.verificationStatus = 5;
            if (this._entry !== this._passwordEntry) {
                area.hide();
                area.opacity = 0;
            }
            return ++submitted;
        }};
    const login = {_enabled: true, _otherUser: true, dialog: {_nextSignalId: 1},
        signInButton: {get_theme_node: () => ({get_foreground_color: () => disabledInk})},
        _patch(target, name, factory) { target[name] = factory(target[name]); },
        _captureUsernameQuestion() {
            assert(this._otherUsername === prompt._entry.text && prompt._entry.reactive,
                'the username and outgoing text must be captured before stock disables the entry');
            prepared++;
        },
        _mountUsernameFade() {
            assert(prompt._entry.reactive, 'the snapshot must mount before stock disables the entry');
            this._usernameFade = {pieces: [[next]]};
        },
        _clearUsernameFade() { this._usernameFade = null; }};
    patchPromptActivation(login, prompt);
    prompt.verificationStatus = 1; // begin() sets VERIFYING before any question.
    assert(!prepared, 'begin/VERIFYING alone must not start a text transition');
    assert(prompt._activateNext() === 1 && !prepared,
        'an empty password activation must retain stock behavior without a text transition');
    entry.reactive = true;
    entry.text = 'secret';
    assert(prompt._activateNext() === 2 && !entry.reactive && prompt.verificationStatus === 5 &&
        !prepared && !login._otherUsername,
    'a password activation must retain stock sensitivity, status and return value without a text transition');
    prompt._entry = {reactive: true, text: 'alex'};
    assert(prompt._activateNext() === 3 && prepared === 1 && login._otherUsername === 'alex',
        'a username submission must retain the typed name and prepare its cross-fade');
    assert(area.visible && area.opacity === 255 && area.removed === 'opacity' && next.color === disabledInk,
        'after stock clears the entry, the field must be restored immediately with the disabled Next text');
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
    login._enabled = prompt._entry.reactive = true;
    login._otherUsername = '';
    login._captureUsernameQuestion = () => { throw new Error('No painted text to capture'); };
    assert(prompt._activateNext() === 7 && !prompt._entry.reactive && login._otherUsername === 'sam',
        'a failed capture must leave stock submission and the typed name intact');
    // Stock asks for a username only through LoginDialog's 'next' handler; a verifier's own text question never is one.
    login.dialog._nextSignalId = 0;
    login._otherUsername = '';
    prompt._entry = {reactive: true, text: '123456'};
    assert(prompt._activateNext() === 8 && !prompt._entry.reactive && login._otherUsername === '',
        'a text answer to PAM must reach stock without becoming the typed name');
}
print('Login activation: stock password submit, Other-user transition guards and disable fallback PASS');

for (const questionFirst of [false, true]) {
    const sheetInk = {red: 25, green: 29, blue: 20, alpha: 255};
    const title = new FadeText({text: 'Enter username', color: sheetInk});
    const button = new FadeText({text: 'Next'});
    const name = new FadeActor({text: 'Other user', opacity: 0});
    const textEntry = {clutter_text: new FadeText({text: 'typed-user', color: sheetInk})};
    const passwordEntry = {clutter_text: new FadeText()};
    const area = {...visual(), visible: true};
    const prompt = {_chromeosTitle: {clutter_text: title}, _textEntry: textEntry, _passwordEntry: passwordEntry,
        _entry: textEntry, _entryArea: area, _userWell: {child: {_label: name}},
        updateEntry(secret) { this._entry = secret ? this._passwordEntry : this._textEntry; },
        setQuestion() { area.show(); }};
    const dialog = new FadeActor({_authPrompt: prompt, _notListedButton: {}, _userSelectionBox: new FadeActor()});
    const login = new LoginScreen(dialog, {});
    Object.assign(login, {_enabled: true, page: 'bouncer', _otherUser: true, _otherUsername: 'typed-user', signInButton: {child: button}});
    login.sync = () => login._syncOtherUser();
    patchQuestion(login, prompt);
    login._captureUsernameQuestion();
    const fade = login._usernameFade;
    assert(fade.outgoing.map(({text}) => text).join('|') === 'Enter username|typed-user|Next' &&
        fade.outgoing.every(({font_name}) => font_name === 'Sans 12'),
    'capture must read the button’s direct text actor and snapshot only font strings');

    login._mountUsernameFade();
    login.sync();
    assert(fade.pieces.slice(0, 2).every(([piece]) => piece.color === sheetInk),
        'the title and username snapshots must carry the painted sheet ink');
    assert(fade.actor.children.length === 3 && name.text === 'Other user' && !idles.size && !paints.size &&
        [title, textEntry.clutter_text, button, name].every(actor => actor.opacity === 0),
    'the submitted username must stay mounted with the real text hidden while waiting for the question');

    fade.forcedEntryVisible = true;
    if (!questionFirst)
        prompt.updateEntry(true);
    prompt.setQuestion('Password');
    if (questionFirst)
        prompt.updateEntry(true);
    const incoming = [title, passwordEntry.clutter_text, button, name];
    runIdle();
    assert(name.text === 'typed-user' && incoming.every(actor => actor.opacity === 0),
        `stock sync must keep the incoming text hidden for the ${questionFirst ? '51.2' : '51.1'} question order`);
    [...paints.values()][0]();
    assert(incoming.every(actor => actor.transition.duration === 100 && actor.transition.opacity === 255),
        'all incoming text must fade together for 100 ms');
    const complete = fade.actor.transition.onComplete;
    login._clearUsernameFade();
    complete();
    login._clearUsernameFade();
    assert(area.visible && fade.actor.destroys === 1 &&
        [...incoming, textEntry.clutter_text].every(actor => actor.opacity === 255 && !actor.transition),
        'interruption and a late completion must destroy once and restore incoming text');

    const clone = new FadeActor({source: new FadeActor()});
    login._userTransition = {clone, faded: [], bouncerActors: [], timeline: {
        disconnectObject() {}, stop() { login._finishUsersFade(false); },
    }};
    login._finishUsersFade(false);
    login._finishUsersFade(false);
    assert(!clone.source && clone.destroys === 1, 'clone teardown must release the source and destroy once');
}
print('Login fades: both question orders, direct button text, safe font capture, typed-name motion and idempotent teardown PASS');

for (const alternate of alternatePrompts) {
    const title = new FadeText({text: 'Enter username'});
    const button = new FadeText({text: 'Next'});
    const name = new FadeActor({text: 'Other user', opacity: 0});
    const entry = {reactive: true, text: 'typed-user', clutter_text: new FadeText({text: 'typed-user'})};
    const area = {...visual(), visible: true};
    const prompt = {_chromeosTitle: {clutter_text: title}, _textEntry: entry, _passwordEntry: {},
        _entry: entry, _entryArea: area, _userWell: {child: {_label: name}},
        _activateNext() { entry.reactive = false; area.hide(); }};
    const dialog = new FadeActor({_authPrompt: prompt, _nextSignalId: 1, _authMenuButton: {_menu: {isOpen: false, actor: {mapped: true}}}});
    const login = new LoginScreen(dialog, {});
    Object.assign(login, {_enabled: true, page: 'bouncer', _otherUser: true, _card: {get_effect: () => null},
        theme: {palette: {}}, signInButton: {child: button, get_theme_node: () => ({get_foreground_color() {}})},
        _patch(target, method, factory) { target[method] = factory(target[method]); }});
    patchPromptActivation(login, prompt);
    prompt._activateNext();
    const fade = login._usernameFade;
    assert(area.visible && fade.actor.children.length === 3, 'submission must force the waiting field visible and mount a snapshot');
    area.hide();
    login.sync();
    assert(login._usernameFade === fade, 'the waiting snapshot must survive hidden entry sync');
    if (alternate === '_authButton')
        area.show(); // Stock can show the button without changing the entry area.
    prompt[alternate].show();
    assert(prompt[alternate].visible && !area.visible && !login._usernameFade && fade.actor.destroys === 1 &&
        !fade.actor.transition && [title, entry.clutter_text, button, name].every(actor => actor.opacity === 255),
    `${alternate} must clear the snapshot and unwind the forced entry visibility immediately`);
}
print('Other user: hidden-entry wait and immediate cleanup for button, choice list and web auth PASS');

{
    const actor = () => ({...visual(), disconnectObject() {}, destroy() {}, set() {}, remove_style_class_name() {}});
    const prompt = {...actor(), _textEntry: {}, _passwordEntry: {}, _message: actor()};
    const sessionParent = {remove_child() {}, insert_child_at_index() {}};
    const session = {...actor(), child: actor(), _menu: {close() {}},
        get_parent: () => sessionParent, updateVisibility() {}};
    const dialog = {...actor(), _authPrompt: prompt, _authMenuButton: session,
        _bannerLabel: {}, _bannerView: new FadeActor({set(props) { Object.assign(this, props); }}),
        _bottomButtonGroup: actor(), _userSelectionBox: actor(), _notListedButton: {child: {}}, _logoBin: {},
        queue_relayout() {}, disconnect() {}, remove_action() {}};
    const oldDisconnect = motionSettings.disconnectObject;
    motionSettings.disconnectObject = () => {};
    const failures = [
        ['destroy with stock greeter already cleared', true, null],
        ['destroy with greeter still present', true, () => { throw new Error('Unexpected handoff'); }],
        ['disable with a synchronous handoff failure', false, () => { throw new Error('Closed greeter'); }],
        ['disable with a rejected handoff', false, () => Promise.reject(new Error('Closed greeter'))],
    ];
    for (const [label, dying, handoff] of failures) {
        let attempts = 0, restored = false, stopped = 0, backdropDestroys = 0;
        const stock = () => 'stock';
        session.child = actor();
        dialog._startSession = () => 'patched';
        dialog._greeter = handoff && {call_start_session_when_ready() { attempts++; return handoff(); }};
        const themeRequests = [];
        const dynamicColor = {queueGreeterTheme: usersChanged => themeRequests.push(usersChanged)};
        const login = new LoginScreen(dialog, {_extension: {_features: new Map([['dynamic-color', dynamicColor]])}});
        let bannerDisconnected = false;
        dialog._bannerView.disconnectObject = owner => { bannerDisconnected = owner === login; };
        const gestureDisconnects = [];
        dialog.disconnect = id => gestureDisconnects.push(id);
        const swipe = id => ({...actor(), _panGesture: {
            disconnectObject(owner) { if (owner === login) gestureDisconnects.push(id); },
        }});
        const timeline = {disconnectObject() {}, stop() { stopped++; }};
        const scaleReleases = [];
        Object.assign(login, {_enabled: true, _powerSaver: actor(), _themeContext: actor(),
            _injections: {clear() { restored = true; }},
            _releaseScaleWatches: [replay => scaleReleases.push(replay)], _logoVisible: true,
            _savedMethods: [[dialog, '_startSession', {value: stock, configurable: true, writable: true}]],
            _avatars: new Set(), _items: new Map(), _promptUsers: new Map(), _avatarSizes: new Map(),
            _sessionParent: sessionParent, _restoreA11y() {}, _entryStyles: [], _restoreAccessible: [],
            _restoreUserGrid() {}, backButton: actor(), signInButton: actor(), _tail: actor(),
            _card: actor(), _scrim: actor(), _veil: actor(), _incomingVeil: actor(),
            _blackBackdrop: {...actor(), destroy() { backdropDestroys++; }},
            _background: actor(), _incomingBackground: actor(), _panelContrast: [actor(), actor()],
            _bannerStyle: 'font-weight: bold;', _bannerMotion: {opacity: 109, visible: true},
            theme: {palette: {}}, _sceneBlurEffects: () => [], _prefetchGreeterScenes() {},
            _scenes: {clear() {}}, _loginSettings: actor(), _focus: actor(), _clock: {...actor(), run_dispose() {}},
            _interface: actor(), _swipe: swipe('curtain pan'), _gridSwipe: swipe('grid pan'),
            _swipeScrollId: 1, _gridSwipeScrollId: 2, _grid: {...actor(), remove_transition() {}},
            _progress: actor(), _sheetTint: actor(),
            _sheetDim: actor(), _curtain: {large: actor(), lockIcon: actor()},
            _userTransition: {timeline, faded: [], bouncerActors: []}, _signInTimeline: timeline,
            _sceneChange: {timeline}, _preparedScene: {}, sync() {}});
        login._afterPagePaint(() => {});
        runIdle();
        login._panelInkPaint = paintStage.connect('after-paint', () => {});
        login._panelInkIdle = idleApi.idle_add(idleApi.PRIORITY_HIGH_IDLE, () => idleApi.SOURCE_REMOVE);
        login._gridStyleWarmId = idleApi.idle_add(idleApi.PRIORITY_HIGH_IDLE, () => idleApi.SOURCE_REMOVE);
        const warmPaint = login._waitForScenePaint(login._preparedScene);
        login.startSession('gdm-password');
        login._promptStyleWarmId = idleApi.idle_add(idleApi.PRIORITY_LOW, () => idleApi.SOURCE_REMOVE);
        login._queueCurtainResize();
        assert(login._pendingSession && idles.size === 5 && paints.size === 3, 'A sign-in is queued behind the first paint');
        const errors = handoffErrors.length;
        login.destroy(dying);
        assert(themeRequests[0] === true, `${label} must cancel pending stylesheet preparation`);
        assert(restored && dialog._startSession === stock && stopped === 3 && !paints.size && !idles.size &&
            !login._pendingSession && !login._pendingSessionWatchdog && !await warmPaint,
        `${label} must restore methods, stop timelines and disconnect all stage work`);
        assert(['curtain pan', 'grid pan', 1, 2].every(id => gestureDisconnects.includes(id)),
            `${label} must disconnect both pan guards and scroll handlers`);
        assert(bannerDisconnected, `${label} must disconnect the banner signals`);
        assert(!login._curtainResizeId && scaleReleases.length === 1 && scaleReleases[0] === !dying,
            `${label} must cancel resize work and only replay pending scale changes for a surviving dialog`);
        assert(attempts === Number(!dying) && handoffErrors.length === errors + Number(!dying),
            `${label} must skip or contain the handoff`);
        assert(backdropDestroys === Number(!dying), `${label} must leave the fallback layer to a dying dialog`);
        if (!dying)
            assert(dialog._bannerLabel.style === login._bannerStyle && dialog._bannerView.opacity === 109 &&
                dialog._bannerView.visible && !dialog._bannerView.transition && dialog._logoBin.visible,
            'disable must restore the stock banner and logo');
    }
    motionSettings.disconnectObject = oldDisconnect;
}
print('Login teardown: queued sign-in, handoff failures and stock banner restoration PASS');

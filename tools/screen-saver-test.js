import {introTiming} from '../lib/screenSaver/intro.js';
import {ScreenSaverPolicy, startsAlone} from '../lib/screenSaver/policy.js';

function equal(actual, expected, label) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const desktop = introTiming('desktop');
equal([desktop.coverDuration, desktop.scene.delay - desktop.coverDuration, desktop.wallpaperDuration,
    desktop.scene.settle, desktop.scene.overlayDelay], [1300, 500, 2600, 3600, 2000], 'empty desktop intro');
equal(introTiming('windows'), {coverDuration: 2800, scene: {delay: 0, settle: 3400, overlayDelay: 2100}},
    'windows-open intro');
equal(introTiming('lock'), {coverDuration: 150, wallpaperDuration: 2600,
    scene: {delay: 350, settle: 3600, overlayDelay: 1500}}, 'lock-screen intro');
for (const kind of ['desktop', 'windows', 'lock']) {
    equal(introTiming(kind, 0), {coverDuration: 0, scene: null}, `${kind} without motion`);
    equal(introTiming(kind, 240), {coverDuration: 240, scene: null}, `${kind} with a short test intro`);
}

const SETTINGS = {enabled: true, startsAlone: true, lock: true, lockAllowed: true, lockGrace: 0,
    pluggedInTime: 1000, batteryTime: 0, delay: 900, lockDelay: 50, idleDelay: 300,
    batterySuspendType: 'nothing', batterySuspendTimeout: 0};

function fixture(settings = {}) {
    let time = 100;
    const p = new ScreenSaverPolicy(() => time);
    const send = (type, fields = {}) => p.dispatch({type, ...fields});
    const set = update => send('settings', {settings: {...p.settings, ...update}});
    send('settings', {settings: {...SETTINGS, ...settings}});
    send('mode', {mode: 'user'});
    send('power', {onBattery: false});
    const locked = (active = false, black = active) => send('shield', {locked: true, active, black});
    const start = (type = 'desktop-idle', scene = 'prism') => send(type, {scene});
    const modal = (acquired = true, idleTime = 0) => send('modal', {acquired, idleTime});
    const intro = scene => {
        equal(start('desktop-idle', scene), ['modal'], 'idle requests modal');
        equal(modal(), ['intro'], 'modal starts intro');
    };
    return {p, send, set, start, modal, intro, locked, advance: ms => { time += ms; }};
}

{
    const {p, send, start, set, locked, modal} = fixture({delay: 0});
    send('suspend-idle');
    equal([p.pending, p.suspend, start()], [false, false, []], 'Forever leaves desktop idle to GNOME');
    equal(start('preview'), ['modal'], 'Forever allows a preview');
    modal();
    equal(p.showing, true, 'Forever allows a running preview');
    send('user-active');
    send('exit-finished');
    locked();
    equal(p.pending, true, 'A separate lock delay still applies');
    set({lockDelay: 0});
    equal([p.pending, start('lock-idle')], [false, []], 'Same as above follows Forever');
    set({delay: 900});
    equal(p.lockDelay, 900, 'Same as above uses the chosen delay');
    start('lock-idle');
    modal();
    equal(set({delay: 0}), [], 'Forever does not interrupt the saver');
    equal(p.showing, true, 'The locked saver continues');
}

{
    const {p, send, set, locked} = fixture({batteryTime: 600});
    send('suspend-idle');
    equal([p.desktopDelay, p.suspend], [900, true], 'AC overrides Screen Blank and holds suspend');
    send('power', {onBattery: true});
    equal([p.pending, p.desktopDelay, p.suspend], [true, 300, false], 'Unplugging shortens the wait and releases suspend');
    send('suspend-idle');
    equal(p.suspend, false, 'No suspend hold on battery');
    set({idleDelay: 1200});
    equal(p.desktopDelay, 900, 'The shorter chosen time wins');
    set({idleDelay: 0});
    equal(p.desktopDelay, 900, 'Screen Blank disabled with explicit opt-in');
    locked();
    send('suspend-idle');
    equal(p.suspend, false, 'No suspend hold on the lock screen on battery');
}

{
    const {p, send, set, start, modal, advance} = fixture({batteryTime: 600, batterySuspendTimeout: 500});
    start();
    modal(true, 300);
    advance(50);
    send('power', {onBattery: true});
    equal(p.deadline, 700, 'Nothing ignores the suspend timeout');
    set({batterySuspendType: 'suspend'});
    equal(p.remaining, 150, 'Suspend counts from the last input before startup');
    set({batterySuspendTimeout: 0});
    equal(p.deadline, 700, 'Zero disables the cap');
    set({batterySuspendTimeout: 500});
    advance(150);
    equal(send('limit'), ['blank-desktop'], 'Suspend uses the normal blank handoff');
}

for (const delay of [0, 300]) {
    equal(startsAlone(delay, null), delay !== 0, 'Screen Blank controls the untouched default');
    equal(startsAlone(delay, true), true, 'An explicit choice overrides Screen Blank');
}

{
    const {p, send, start, set, modal, locked} = fixture();
    send('suspend-idle');
    set({startsAlone: false});
    equal([p.pending, p.suspend, start()], [false, false, []], 'Never stops idle starts and releases suspend');
    locked();
    equal(start('lock-idle'), [], 'Never also stops lock-screen starts');
    equal(start('preview'), ['modal'], 'Preview works with Screen Blank set to Never');
    modal();
    send('cover-opaque');
    set({startsAlone: true});
    equal(p.phase, 'running', 'Changing the rule keeps the preview running');
}

{
    const {p, send, set, intro} = fixture({lockAllowed: false});
    intro();
    equal(send('cover-opaque'), [], 'GNOME lock-enabled off prevents locking with the saver defaults');
    equal(set({startsAlone: false}), [], 'Never keeps the running saver unlocked');
    equal([p.phase, p.locked, p.scene], ['running', false, 'prism'], 'The running saver continues');
}

{
    const {p, send, start, modal} = fixture({batteryTime: 600, batterySuspendType: 'suspend', batterySuspendTimeout: 500});
    send('power', {onBattery: true});
    start();
    equal(modal(true, 500), ['intro', 'blank-desktop'], 'An expired suspend timeout ends the saver immediately');
    equal(p.phase, 'blanking', 'No idle inhibition after the suspend deadline');
}

{
    const {p, send, start, modal} = fixture();
    equal(p.pending, true, 'desktop is pending on AC');
    send('mode', {mode: 'gdm'});
    equal(start(), [], 'no saver at the greeter');
    equal(start('preview'), [], 'no preview at the greeter');
    send('mode', {mode: 'user'});
    send('power', {onBattery: true});
    equal(start(), [], 'no ordinary saver on battery with zero time');
    send('power', {onBattery: false});
    send('foreign-idle', {inhibited: true});
    send('suspend-idle');
    equal(p.suspend, false, 'foreign idle inhibition does not hold suspend');
    send('foreign-idle', {inhibited: false});
    send('suspend-idle');
    equal(p.suspend, true, 'pre-start only takes suspend');
    send('idle-reset');
    equal(p.suspend, false, 'activity releases suspend');
    send('suspend-idle');
    send('foreign-idle', {inhibited: true});
    equal(p.suspend, false, 'new foreign inhibition releases a pending suspend hold');
    send('foreign-idle', {inhibited: false});
    send('suspend-idle');
    start();
    equal(modal(false), ['modal-failed'], 'failed grab returns to waiting');
    equal([p.pending, p.suspend], [true, false], 'failed grab releases suspend and may retry');
    start();
    modal();
    equal(p.phase, 'intro', 'next idle starts again');
}

{
    const {p, send, start, modal} = fixture();
    send('suspend-idle');
    start();
    modal();
    equal(p.suspend, true, 'retain suspend while the idle cookie is in flight');
    send('idle-held');
    equal(p.suspend, false, 'idle cookie releases suspend');
    equal(send('user-active'), ['exit'], 'an input during intro exits');
    equal(send('cover-opaque'), [], 'a late intro completion cannot lock');
    equal(send('user-active'), [], 'input during exit cannot restart the fade');
    equal(send('exit-finished'), ['desktop'], 'cancel returns unlocked to the desktop');
}

{
    const {p, send, start, modal, locked} = fixture();
    locked();
    send('suspend-idle');
    equal(p.suspend, true, 'a long lock-screen delay can also hold suspend');
    equal(start(), [], 'a desktop watch cannot start on the lock screen');
    equal(start('lock-idle'), ['modal'], 'lock watch starts while locked and inactive');
    modal();
    equal(send('cover-opaque'), [], 'session already locked');
    equal(start('preview'), [], 'second start while running is ignored');
    equal(send('user-active'), ['exit'], 'locked activity exits');
    equal(send('exit-finished'), ['prompt'], 'locked exit shows the prompt');
    locked(true);
    locked(false);
    equal(p.pending, false, 'stock rules apply for the rest of this lock session');
    send('shield', {locked: false, active: false});
    equal(p.pending, true, 'unlock restores eligibility');
}

{
    const {p, send, set, intro} = fixture({lock: false});
    intro();
    equal(send('cover-opaque'), [], 'lock setting off at opacity leaves unlocked');
    equal(set({lock: true, lockAllowed: false}), [], 'GNOME lock policy takes precedence');
    equal(set({lockAllowed: true}), ['lock'], 'enabling lock while opaque applies immediately');
    equal(send('lock-result', {locked: false}), [], 'a refused lock can continue unlocked');
    equal([p.phase, p.locked], ['running', false], 'no lock result leaves no lock transition');
    equal(set({pluggedInTime: 500}), [], 'changing run time does not retry refused lock');
    equal(p.deadline, 600, 'updated run time still uses original start');
    set({lock: false});
    equal(set({lock: true}), ['lock'], 'a new lock request can be attempted');
    send('lock-result', {locked: true});
    equal(set({lock: false}), [], 'disabling auto lock does not unlock');
    equal(p.locked, true, 'existing lock remains');
}

{
    const {p, send, intro} = fixture({lockGrace: 5000, pluggedInTime: 10000});
    intro();
    equal(send('cover-opaque'), [], 'the settled saver stays unlocked during the grace period');
    equal(p.lockWaiting, true, 'the grace period starts at full opacity');
    equal(send('user-active'), ['exit'], 'activity during the grace period starts the exit fade');
    equal(p.lockWaiting, false, 'the exit cancels the pending lock');
    equal(send('exit-finished'), ['desktop'], 'the fade returns to the unlocked desktop');
    equal(send('lock-due'), [], 'a late timer cannot lock the desktop');

    intro();
    equal(send('cover-opaque'), [], 'the second start also stays unlocked');
    equal(p.lockWaiting, true, 'the second start gets a fresh grace period');
    equal(send('lock-due'), ['lock'], 'the timer locks the session');
    equal(p.lockWaiting, false, 'the lock request ends the wait');
}

for (const [type, settings] of [['preview', {}], ['desktop-idle', {lock: false}], ['desktop-idle', {lockAllowed: false}]]) {
    const {p, send, start, modal} = fixture({lockGrace: 5000, ...settings});
    start(type);
    modal();
    equal(send('cover-opaque'), [], 'the saver runs without a lock request');
    equal(p.lockWaiting, false, 'no timer for a preview or when locking is off');
    equal(send('lock-due'), [], 'a timer cannot override the lock settings or preview');
}

for (const [type, fields, action] of [
    ['sleep', {preparing: true}, 'desktop'],
    ['limit', {}, 'blank-desktop'],
    ['power', {onBattery: true}, 'blank-desktop'],
    ['shield', {locked: true, active: false}, null],
]) {
    const {p, send, intro, advance} = fixture({lockGrace: 5000, batteryTime: 0});
    intro();
    send('cover-opaque');
    equal(p.lockWaiting, true, `waiting for the lock before ${type}`);
    if (type === 'limit')
        advance(1000);
    equal(send(type, fields), action ? [action] : [], `${type} during the grace period`);
    equal(p.lockWaiting, false, `${type} cancels the pending lock`);
    equal(send('lock-due'), [], `a late timer cannot lock after ${type}`);
}

for (const lock of [false, true]) {
    const {p, send, intro, advance, set, locked} = fixture({lock});
    intro();
    equal(send('cover-opaque'), lock ? ['lock'] : [], 'auto lock happens only at full opacity');
    if (lock) {
        equal(locked(), [], 'locked-changed can precede lock result');
        send('lock-result', {locked: true});
    }
    advance(500);
    equal(send('limit'), [], 'early deadline notification leaves saver running');
    equal(set({pluggedInTime: 400}), [lock ? 'blank-locked' : 'blank-desktop'],
        'a shorter run time takes effect immediately');
    equal(send('blank-timeout'), ['force-blank'], 'a stalled stock fade requests a fallback');
    equal(send('blank-timeout'), [lock ? 'prompt' : 'desktop'], 'failed fallback clears the cover');
    equal(p.phase, 'waiting', 'blank fallback returns control to stock');
}

{
    const {send, intro, locked} = fixture();
    intro();
    equal(send('power', {onBattery: true}), ['blank-desktop'], 'unplug during intro hands off to stock idle');
    equal(send('cover-opaque'), [], 'late opacity cannot lock during handoff');
    equal(locked(true, false), [], 'cover waits for a black lightbox');
    equal(locked(true), ['stock'], 'stock lightbox completes the handoff');
}

{
    const {p, send, intro, locked, set, advance} = fixture({batteryTime: 600});
    intro();
    send('cover-opaque');
    send('lock-result', {locked: true});
    advance(400);
    equal(send('power', {onBattery: true}), [], 'with battery time saver may keep running');
    equal(p.deadline, 700, 'battery time is measured from start');
    equal(set({batteryTime: 0}), ['blank-locked'], 'removing battery time blanks a locked saver');
    equal(locked(true), ['stock'], 'locked blanking transfers to stock');
}

{
    const old = fixture();
    old.intro('galaxy');
    old.send('cover-opaque');
    old.locked();
    old.send('scene-failed');
    const snapshot = old.p.resumeState;
    const {p, send, locked, advance} = fixture();
    send('mode', {mode: 'unlock-dialog'});
    equal(send('resume', snapshot), [], 'an unlocked session cannot take the cover');
    locked();
    advance(300);
    equal(send('resume', snapshot), ['scene'], 'a locked saver resumes without another intro or lock');
    equal([p.phase, p.startedAt, p.deadline, p.remaining, p.scene],
        ['running', 100, 1100, 700, 'prism'], 'resume keeps the original deadline and fallback position');
    equal(send('scene-failed'), ['scene'], 'the resumed scene can still fall back');
    equal(p.scene, 'overlap', 'resume kept the rest of the scene list');

    const expired = fixture();
    expired.locked();
    expired.advance(1000);
    equal(expired.send('resume', snapshot), ['blank-locked'], 'an expired resume goes straight to screen off');

    const unplugged = fixture();
    unplugged.locked();
    unplugged.send('power', {onBattery: true});
    equal(unplugged.send('resume', snapshot), ['blank-locked'], 'unplugging during the gap goes straight to screen off');

    const capped = fixture({batteryTime: 500, batterySuspendType: 'suspend', batterySuspendTimeout: 450});
    capped.locked();
    capped.advance(300);
    capped.send('power', {onBattery: true});
    equal(capped.send('resume', {...snapshot, lastInput: 0}), ['scene'], 'The battery saver resumes after rebase');
    equal(capped.p.remaining, 50, 'The suspend cap survives rebase and includes idle time before the saver');

    const battery = fixture({batteryTime: 500, delay: 0, lockDelay: 0});
    battery.locked();
    battery.advance(300);
    battery.send('power', {onBattery: true});
    equal(battery.send('resume', snapshot), ['scene'], 'a configured battery limit can keep the scene running');
    equal(battery.p.remaining, 200, 'the battery limit also uses the original start time');

    const preview = fixture();
    preview.locked();
    equal(preview.send('resume', {...snapshot, preview: true}), ['scene'], 'a locked preview can resume');
    equal(preview.p.preview, true, 'resume keeps the preview flag');
}

for (const lock of [false, true]) {
    for (const exiting of [false, true]) {
        const {p, send, locked, start, modal} = fixture();
        if (lock)
            locked();
        start(lock ? 'lock-idle' : 'desktop-idle');
        modal();
        if (exiting)
            send('user-active');
        equal(send('sleep', {preparing: true}), [lock ? 'sleep-blank' : 'desktop'],
            'sleep clears the cover and uses the locked sleep path when locked');
        equal(send('exit-finished'), [], 'late exit completion is harmless after sleep');
        equal(p.pending, false, 'sleep disarms the pending timers');
        send('sleep', {preparing: false});
        equal(p.pending, true, 'resume reevaluates eligibility');
    }
}

{
    const {p, send, start, modal, advance} = fixture();
    send('power', {onBattery: true});
    equal(start('preview'), ['modal'], 'preview starts immediately on battery');
    modal();
    equal(send('cover-opaque'), [], 'preview never auto locks');
    advance(1001);
    equal(send('limit'), ['exit'], 'preview timeout returns without locking');
    equal(send('exit-finished'), ['desktop'], 'preview ends on the desktop');
    equal(p.pending, false, 'preview does not enable the automatic battery saver');
}

{
    const {p, intro, send} = fixture({lock: false});
    intro('galaxy');
    for (const scene of ['galaxy', 'prism', 'overlap']) {
        equal(p.scene, scene, 'fallback order');
        equal(send('scene-failed'), ['scene'], 'failed load asks for fallback');
    }
    equal(p.scene, null, 'ends with black');
    equal(send('scene-failed'), [], 'black is the end of the chain');
    equal(send('monitors'), ['scene'], 'monitor change rebuilds the current scene');
    equal(send('cover-opaque'), [], 'drawing is independent of the intro and lock');
    equal(send('idle-failed'), ['blank-desktop'], 'failed idle inhibitor hands back to stock');
    equal(send('stock-wake'), ['stock'], 'stock wake can interrupt handoff');
}

for (const lock of [false, true]) {
    for (const phase of ['waiting', 'starting', 'intro', 'locking', 'running', 'exiting', 'blanking']) {
        const {p, start, modal, send, locked} = fixture({lock: phase === 'locking'});
        if (lock && phase !== 'locking')
            locked();
        const startEvent = lock && phase !== 'locking' ? 'lock-idle' : 'desktop-idle';
        if (phase !== 'waiting')
            start(startEvent);
        if (!['waiting', 'starting'].includes(phase))
            modal();
        if (['locking', 'running', 'exiting', 'blanking'].includes(phase))
            send('cover-opaque');
        if (phase === 'locking' && lock)
            locked();
        if (phase === 'exiting')
            send('user-active');
        if (phase === 'blanking')
            send('idle-failed');
        equal(p.phase, phase, 'disable fixture reached its phase');
        equal(send('disable'), ['waiting', 'starting'].includes(phase) ? [] : [lock ? 'locked' : 'desktop'],
            `disable cleans up ${phase} with locked=${lock}`);
        equal([p.pending, p.suspend, p.phase], [false, false, 'waiting'], 'disabled ignores new starts');
        equal(start(startEvent), [], 'disabled consumes late watch');
    }
}

{
    const {send, intro, advance} = fixture({lock: false});
    intro();
    send('cover-opaque');
    advance(1001);
    equal(send('sleep', {preparing: false}), ['blank-desktop'], 'resume checks the wall clock');
}

{
    const {send, intro} = fixture();
    intro();
    equal(send('intro-failed'), ['stock-idle'], 'failed cover creation hands lock and blank back to stock');
}

{
    const {send, intro} = fixture();
    intro();
    equal(send('mode', {mode: 'gdm'}), ['desktop'], 'leaving supported modes tears down');
}

print('Screen saver policy PASS');

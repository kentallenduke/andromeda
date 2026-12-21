import {SpeechService} from '../lib/speechService.js';

function check(ok, message) {
    if (!ok)
        throw new Error(message);
}

function fixture(dictationLanguage = 'en') {
    const helpers = [];
    class Helper {
        constructor(path, onEvent, onFailure, language) {
            Object.assign(this, {path, onEvent, onFailure, language});
            this.requests = [];
            this.kills = 0;
            this.restarts = 0;
            helpers.push(this);
        }

        send(cmd, id, fields) {
            this.requests.push({cmd, id, ...fields});
            return !this.rejectSend;
        }

        kill() { this.kills++; }
        restart() { this.restarts++; return true; }
        emit(event, fields = {}) { this.onEvent({event, ...fields}); }
        get id() { return this.requests.findLast(({cmd}) => cmd === 'start').id; }
    }

    const timers = new Map();
    let nextTimer = 0;
    const timer = {
        add: (seconds, callback) => {
            timers.set(++nextTimer, {seconds, callback});
            return nextTimer;
        },
        remove: id => timers.delete(id),
    };
    const fire = () => {
        check(timers.size === 1, `one idle stop is armed (${timers.size})`);
        const [[id, {callback}]] = timers;
        timers.delete(id);
        callback();
    };
    const armed = () => [...timers.values()].map(({seconds}) => seconds);
    const service = new SpeechService(Helper, timer);
    const open = language => {
        const events = [];
        const failures = [];
        const port = service.openPort({path: '/test', language,
            onEvent: event => events.push(event), onFailure: () => failures.push(true)});
        return {port, events, failures};
    };
    return {helpers, timers, fire, armed, dict: open(dictationLanguage), other: open('en')};
}

{
    const {dict, other, helpers, timers, fire, armed} = fixture();
    other.port.kill();
    dict.port.send('prepare');
    const [helper] = helpers;
    check(!timers.size, 'no idle stop while the model is prepared');
    helper.emit('ready');
    check(armed().join() === '10', 'a helper that only prepared stops after 10 s');
    fire();
    check(helper.kills === 1 && !timers.size, 'the idle stop kills the helper process once');
    check(dict.port.send('start', 1) && helpers.length === 1 && helper.requests.at(-1).cmd === 'start',
        'the next command reuses the same helper, which starts its process again');
    check(!timers.size, 'no idle stop during a capture');
    helper.emit('listening', {id: helper.id});
    helper.emit('result', {id: helper.id, text: 'hi'});
    check(armed().join() === '330', 'after an English capture the stop waits for the model drop (330 s)');
    dict.port.send('status');
    check(armed().join() === '330', 'a status check keeps the warm wait and re-arms it');
    fire();
    check(helper.kills === 2, 'the warm helper stops after its wait');
    dict.port.send('status');
    helper.emit('ready');
    check(armed().join() === '10', 'a restarted helper without a capture is cold again');
    dict.port.send('start', 2);
    helper.emit('error', {id: helper.id, code: 'no-model'});
    helper.emit('ready');
    check(armed().join() === '10', 'a capture the helper rejected before listening leaves it cold');
    dict.port.send('start', 4);
    helper.emit('result', {id: helper.id, text: ''});
    check(armed().join() === '330', 'a short tap with an empty result before any audio keeps the warm wait');
    dict.port.send('status');
    helper.emit('ready');
    fire();
    dict.port.send('start', 3);
    helper.emit('listening', {id: helper.id});
    check(dict.port.restart() && helper.restarts === 1, 'a result timeout restarts the helper');
    check(armed().join() === '10', 'a restarted process is cold again');
    dict.port.kill();
    check(!timers.size && helper.kills === 4, 'the last detach cancels the idle stop');
}

{
    const {dict, other, helpers, timers, armed} = fixture('de');
    other.port.kill();
    dict.port.send('start', 4);
    const [german] = helpers;
    german.emit('listening', {id: german.id});
    german.emit('result', {id: german.id, text: 'hallo'});
    check(!timers.size, 'no idle stop while the status that follows a language switch is open');
    german.emit('ready');
    check(armed().join() === '90', 'another language stops 90 s after its capture');
    const stale = [...timers.values()];
    dict.port.kill();
    check(!timers.size && german.kills === 1, 'no idle stop outlives the last port');
    for (const {callback} of stale)
        callback();
    check(german.kills === 1, 'a stale idle stop never kills again');
}

{
    const {dict, other, helpers} = fixture();
    check(!helpers.length && !dict.port.busy && !other.port.busy, 'opening ports is lazy');
    other.port.kill();
    check(dict.port.send('prepare') && helpers.length === 1 && helpers[0].path === '/test', 'first send attaches');
    const [helper] = helpers;
    helper.emit('ready');
    check(dict.events.length === 1 && !other.events.length, 'only attached ports get status');
    check(other.port.send('prepare') && helpers.length === 1, 'same-language prepare shares the helper');
    helper.emit('progress', {stage: 'model'});
    check(dict.events.length === 2 && other.events.length === 1, 'same-language attached ports get model status');

    check(dict.port.send('start', 9), 'Dictation starts');
    const first = helper.id;
    check(dict.port.send('stop', 9) && helper.requests.at(-1).id === first, 'stop translates the local id');
    check(other.port.busy && !dict.port.busy && !other.port.send('start', 9) &&
        other.port.send('cancel', 9) && helper.requests.at(-1).cmd === 'stop',
    'waiting for a result keeps the other port busy, and it cannot cancel the capture');
    helper.emit('listening', {id: first});
    helper.emit('level', {id: first, value: 0.5});
    helper.emit('result', {id: first, text: 'first'});
    helper.emit('result', {id: first, text: 'duplicate'});
    check(dict.events.length === 5 && dict.events.slice(2).every(event => event.id === 9) &&
        dict.events.at(-1).text === 'first' && other.events.length === 1 && !other.port.busy,
    'capture events map back to the sending port; a duplicate result is dropped');

    check(other.port.send('start', 9) && helper.id > first && dict.port.busy, 'same local id gets a unique wire id');
    const second = helper.id;
    helper.emit('result', {id: first});
    check(other.events.length === 1, 'a late result does not reach the new owner');
    other.port.kill();
    other.port.kill();
    check(helper.kills === 0 && !dict.port.busy && helper.requests.filter(({cmd}) => cmd === 'cancel').length === 1 &&
        helper.requests.at(-1).id === second, 'detach cancels its capture once and preserves the other port');
    helper.emit('result', {id: second});
    helper.onFailure();
    check(other.events.length === 1 && other.failures.length === 0 && dict.failures.length === 1,
        'detached port gets neither old results nor failure');
    dict.port.kill();
    check(helper.kills === 1, 'last detach kills the shared helper once');
    helper.emit('ready');
    check(dict.events.length === 5, 'a killed helper cannot emit status to a detached port');
}

{
    const {dict, other, helpers} = fixture();
    dict.port.send('start', 1);
    const [helper] = helpers;
    const first = helper.id;
    check(Object.keys(helper.requests[0]).join() === 'cmd,id', 'Dictation start has only its command and id');
    dict.port.send('cancel', 1);
    other.port.send('start', 1, {words: true, finish: false});
    const second = helper.id;
    const request = helper.requests.at(-1);
    check(request.cmd === 'start' && request.words && request.finish === false, 'forward both the other port start flags');
    helper.emit('words', {id: first, text: 'stale'});
    helper.emit('done', {id: first});
    helper.emit('words', {id: second, text: 'turn on'});
    helper.emit('done', {id: second});
    check(!dict.events.length && other.events.length === 2 && other.events[0].text === 'turn on' &&
        other.events[1].event === 'done' && other.events.every(event => event.id === 1) && dict.port.busy,
    'route words and done only to the current owner, which still holds the capture');
    other.port.send('stop', 1);
    helper.emit('result', {id: second});
    helper.emit('words', {id: second, text: 'late'});
    helper.emit('done', {id: second});
    check(other.events.length === 3 && other.events.at(-1).event === 'result', 'drop words and done after the result');
}

{
    const {dict, other, helpers} = fixture('de');
    dict.port.send('prepare');
    const [german] = helpers;
    other.port.send('prepare');
    check(helpers.length === 1 && german.requests.length === 1, 'prepare skips another language with a port attached');
    german.emit('ready');
    check(dict.events.length === 1 && !other.events.length, 'status only goes to the helper language');
    other.port.send('start', 1);
    const english = helpers[1], englishId = english.id;
    check(german.kills === 1 && english.language === 'en' && english.requests.at(-1).cmd === 'status',
        'start switches language and checks its model without installing');
    german.emit('ready');
    german.emit('result', {id: englishId});
    german.onFailure();
    check(dict.events.length === 1 && !other.events.length && !dict.failures.length,
        'callbacks from the replaced helper are ignored, including an id in use');
    english.emit('ready');
    check(other.events.length === 1 && dict.events.length === 1, 'only English gets the new ready status');
    english.onFailure();
    check(dict.failures.length === 1 && other.failures.length === 1 && !dict.port.busy, 'failure reaches both ports');
    english.emit('result', {id: englishId});
    check(other.events.length === 1, 'a result after failure is dropped');

    dict.port.send('start', 1);
    const newGerman = helpers[2], timedOut = newGerman.id;
    dict.port.send('stop', 1);
    other.port.kill();
    check(dict.port.restart() && newGerman.restarts === 1, 'only the remaining port can restart a timed-out helper');
    dict.port.send('start', 2);
    newGerman.emit('result', {id: timedOut});
    newGerman.emit('error', {id: newGerman.id, code: 'no-mic'});
    check(newGerman.id > timedOut && dict.events.length === 2 && dict.events.at(-1).id === 2 && !other.port.busy,
        'an error ends the new capture and a pre-restart result cannot reach either port');
    dict.port.kill();
}

for (const changeWhile of ['holding', 'writing']) {
    const {dict, other, helpers} = fixture();
    dict.port.send('prepare');
    other.port.send('prepare');
    const [english] = helpers;
    other.port.send('start', 1);
    if (changeWhile === 'writing')
        other.port.send('stop', 1);
    dict.port.kill();
    dict.port.language = 'de';
    check(dict.port.restart({prepare: true}) && dict.port.busy && helpers.length === 1 && english.kills === 0,
        `Dictation language change leaves the other port ${changeWhile}`);
    english.emit('result', {id: english.id, text: 'the other port only'});
    const german = helpers[1];
    check(other.events.length === 1 && other.events[0].text === 'the other port only' && !dict.events.length &&
        english.kills === 1 && german.language === 'de' && german.requests[0].cmd === 'prepare',
    'the other port gets its result before the deferred Dictation language switch');
    german.emit('ready');
    check(dict.events.length === 1 && dict.events[0].event === 'ready' && other.events.length === 1,
        'Dictation gets fresh model status for its new language');
    dict.port.kill();
    other.port.send('start', 2);
    check(helpers[2].language === 'en', 'the other port works after disabling Dictation');
    other.port.kill();
}

{
    const {dict, other, helpers} = fixture('de');
    other.port.send('prepare');
    dict.port.send('prepare');
    other.port.kill();
    check(helpers[0].kills === 1 && helpers[1].language === 'de' && helpers[1].requests[0].cmd === 'prepare',
        'a skipped prepare can run once its port is alone');
    dict.port.kill();
}

{
    const {dict, other, helpers} = fixture('de');
    other.port.send('prepare');
    dict.port.send('prepare');
    dict.port.send('start', 1);
    const german = helpers[1];
    german.emit('error', {id: german.id, code: 'no-model'});
    german.emit('error', {code: 'no-model'});
    check(german.requests.at(-1).cmd === 'prepare' && dict.events.length === 1 && !other.events.length,
        'when a start selects a skipped language, status can trigger its missing model install');
    german.emit('ready');
    german.rejectSend = true;
    check(!dict.port.send('start', 2) && !other.port.busy, 'a failed start does not claim the microphone');
    dict.port.kill();
    other.port.kill();
}

{
    const {dict, other, helpers} = fixture('de');
    dict.port.send('prepare');
    helpers[0].emit('ready');
    other.port.send('start', 1);
    const [german, english] = helpers;
    english.emit('error', {id: english.id, code: 'no-model'});
    english.emit('error', {code: 'no-model'});
    check(german.kills === 1 && english.requests.at(-1).cmd === 'prepare',
        'a switch to a language with an interrupted download starts it again');
    other.port.kill();
    check(english.kills === 1 && helpers.length === 2, 'a download ends with the last port of its language');
    check(dict.port.send('start', 1) && helpers[2].language === 'de', 'the other port starts its own helper again');
    dict.port.kill();
}

{
    const {dict, other, helpers} = fixture('de');
    dict.port.send('prepare');
    other.port.autoPrepare = false;
    other.port.send('start', 1);
    const english = helpers[1];
    english.emit('error', {id: english.id, code: 'no-model'});
    english.emit('error', {code: 'no-model'});
    check(english.requests.map(({cmd}) => cmd).join() === 'start,status',
        'a missing the other port model cannot trigger an install while download consent is needed');
    other.port.autoPrepare = true;
    check(other.port.restart({prepare: true}) && english.requests.at(-1).cmd === 'prepare',
        'the other port may prepare after the user chooses Download');
    other.port.kill();
    dict.port.kill();
}

{
    const {dict, other, helpers} = fixture('de');
    other.port.waitForPrepare = true;
    dict.port.send('prepare');
    const [german] = helpers;
    other.port.restart({prepare: true});
    check(helpers.length === 1 && !german.kills, 'the other port Download waits for Dictation’s in-progress download');
    german.emit('ready');
    const english = helpers[1];
    check(dict.events.at(-1).event === 'ready' && english.requests[0].cmd === 'prepare',
        'Dictation becomes ready before the other port starts its download');
    dict.port.send('start', 1);
    const switched = helpers[2];
    switched.emit('result', {id: switched.id, text: 'dictation'});
    check(dict.events.at(-1).text === 'dictation' && helpers[3].requests[0].cmd === 'prepare',
        'the other port resumes the opted-in download after Dictation finishes a capture');
    other.port.kill();
    dict.port.kill();
}

print('Speech service tests passed');

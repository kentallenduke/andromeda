import {AudioDuck, readOwedVolumes} from '../lib/audioDuck.js';

function check(ok, message) {
    if (!ok)
        throw new Error(message);
}

const app = (id, name, volume, fields = {}) => ({
    volume, is_muted: false, is_event_stream: false, is_virtual: false, pushes: 0,
    get_id: () => id, get_name: () => name, get_application_id: () => null,
    push_volume() { this.pushes++; }, ...fields,
});

async function fixture(streams, {saved = '{}', headphones = false, captures = [], sink = {}} = {}) {
    const timers = new Map();
    let next = 0;
    let handlers = {};
    const f = {streams, saves: [], timers};
    const control = {
        get_default_sink: () => sink,
        get_sink_inputs: () => f.streams,
        get_source_outputs: () => captures,
        lookup_stream_id: id => f.streams.find(stream => stream.get_id() === id) ?? null,
        connectObject(added, onAdded, removed, onRemoved) { handlers = {[added]: onAdded, [removed]: onRemoved}; },
        disconnectObject() { handlers = {}; },
    };
    f.duck = new AudioDuck({control, isHeadphones: () => headphones,
        after: (ms, callback) => {
            timers.set(++next, {ms, callback});
            const id = next;
            return () => timers.delete(id);
        },
        store: {load: async () => readOwedVolumes(saved), save: owed => f.saves.push(Object.fromEntries(owed))}});
    f.fire = ms => {
        const [id, timer] = [...timers].find(([, entry]) => entry.ms === ms);
        timers.delete(id);
        timer.callback();
    };
    f.fade = () => {
        for (let i = 0; i < 3; i++)
            f.fire(50);
    };
    f.add = stream => {
        f.streams.push(stream);
        handlers['stream-added'](control, stream.get_id());
    };
    f.remove = stream => {
        f.streams.splice(f.streams.indexOf(stream), 1);
        handlers['stream-removed'](control, stream.get_id());
    };
    f.owed = () => f.saves.at(-1);
    await f.duck.enable();
    return f;
}

{
    const music = app(1, 'Music', 60000);
    const muted = app(2, 'Muted', 50000, {is_muted: true});
    const event = app(3, 'Alert', 50000, {is_event_stream: true});
    const f = await fixture([music, muted, event]);
    f.duck.duck();
    check(music.volume === 24000 && music.pushes === 1, 'an app drops to 0.4 of its volume');
    check(!muted.pushes && !event.pushes, 'muted and event streams stay');
    check(f.owed().Music.original === 60000, 'the original volume is saved while ducked');
    f.duck.release();
    check(music.volume === 33000, 'the first restore step runs at once');
    f.fade();
    check(music.volume === 60000 && !f.timers.size && !Object.keys(f.owed()).length, 'the restore ends at the original');
}
for (const [name, options] of [['headphones', {headphones: true}], ['no output', {sink: null}],
    ['a call', {captures: [app(9, 'Meet', 1)]}]]) {
    const music = app(1, 'Music', 60000);
    const f = await fixture([music], options);
    f.duck.duck();
    f.duck.release();
    check(!music.pushes && !f.saves.length, `${name}: nothing is ducked`);
}
{
    const music = app(1, 'Music', 60000);
    const f = await fixture([music], {captures: [app(9, 'Dictation', 1)]});
    f.duck.duck();
    check(music.pushes === 1, "Dictation's own capture is not a call");
    music.volume = 40000;
    f.duck.release();
    check(music.volume === 40000 && !Object.keys(f.owed()).length, "the user's change wins");
}
{
    const music = app(1, 'Music', 60000);
    const f = await fixture([music]);
    f.duck.duck();
    f.duck.release();
    f.duck.duck();
    check(music.volume === 24000, 'a second hold during the restore ducks from the original');
    f.duck.disable();
    check(music.volume === 60000 && !f.timers.size, 'disable restores at once');
}
{
    const first = app(1, 'Music', 60000);
    const f = await fixture([first]);
    f.duck.duck();
    f.remove(first);
    const second = app(2, 'Music', 24000);
    f.add(second);
    f.fire(500);
    check(second.volume === 24000 && !second.pushes, 'the next track is not ducked twice');
    const other = app(3, 'Video', 50000);
    f.add(other);
    f.fire(500);
    check(other.volume === 20000, 'a new app is ducked while listening');
    f.remove(other);
    f.duck.release();
    f.fade();
    check(second.volume === 60000 && f.owed().Video.original === 50000, 'an ended stream stays owed');
    const again = app(4, 'Video', 65536);
    f.add(again);
    // WirePlumber applies the saved volume after the stream is announced.
    again.volume = 20000;
    f.fire(500);
    check(again.volume === 50000 && !Object.keys(f.owed()).length, 'the next stream gets the owed volume');
}
{
    const saved = '{"Music":{"original":60000,"ducked":24000},"Video":{"original":50000,"ducked":20000},"Bad":{}}';
    const music = app(1, 'Music', 24000);
    const video = app(2, 'Video', 45000);
    const f = await fixture([music, video], {saved});
    f.fire(500);
    f.fire(500);
    check(music.volume === 60000 && video.volume === 45000 && !Object.keys(f.owed()).length,
        'a saved volume is restored after a crash unless the user changed it');
    const gone = app(3, 'Gone', 1);
    f.duck._owed.set('Gone', {original: 9, ducked: 1});
    f.add(gone);
    f.remove(gone);
    check(!f.timers.size && f.duck._owed.has('Gone'), 'a stream that ends before it settles stays owed');
}
{
    const first = app(1, 'Music', 60000);
    const f = await fixture([first]);
    f.duck.duck();
    const second = app(2, 'Music', 24000);
    f.add(second);
    f.duck.release();
    f.fade();
    f.fire(500);
    check(first.volume === 60000 && second.volume === 60000, 'a stream that starts just before the release is restored');
}
{
    const loud = app(1, 'Music', 60000);
    const low = app(2, 'Music', 24000);
    const f = await fixture([loud, low]);
    f.duck.duck();
    check(low.volume === 9600, 'streams of one app are ducked from their own volumes');
    low.volume = 9400;
    f.duck.release();
    f.fade();
    check(loud.volume === 60000 && low.volume === 9400, 'a small change of a quiet stream is kept');
}
{
    const first = app(1, 'Music', 60000);
    const f = await fixture([first]);
    f.duck.duck();
    const second = app(2, 'Music', 24000);
    f.add(second);
    f.duck.release();
    f.fade();
    f.duck.duck();
    check(!second.pushes, 'a second hold leaves a settling stream to its timer');
    f.fire(500);
    check(second.volume === 24000, 'the settled stream is not ducked twice');
    f.duck.release();
    f.fade();
    check(first.volume === 60000 && second.volume === 60000, 'a quick second hold restores the original');
}
{
    const f = await fixture([], {saved: '{"Music":{"original":60000,"ducked":24000}}'});
    const event = app(1, 'Music', 24000, {is_event_stream: true});
    f.add(event);
    check(!f.timers.size, 'an event stream never settles');
    const late = app(2, 'Music', 24000);
    f.add(late);
    late.is_event_stream = true;
    f.fire(500);
    check(!event.pushes && !late.pushes && f.duck._owed.has('Music'), 'an event stream does not take the owed volume');
}
print('audio duck tests passed');

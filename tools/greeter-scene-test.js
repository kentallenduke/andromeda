// Exercise the greeter's scene requests and decoded-byte cache without a display.
import GLib from 'gi://GLib';

import {GreeterScenes, greeterSceneUid} from '../lib/greeterScene.js';

function assert(value, message) {
    if (!value)
        throw new Error(message);
}

const user = {get_uid: () => 1200};
assert(greeterSceneUid(user, true) === 1200, 'A listed account is identified by its numeric UID');
assert(greeterSceneUid({get_uid() { throw new Error('unexpected account lookup'); }}, false) === null,
    'A disabled list or high contrast must bypass account lookup');
assert(greeterSceneUid(null, true) === null && greeterSceneUid('typed-user', true) === null &&
    greeterSceneUid({get_uid: () => 0xFFFFFFFF}, true) === null,
'Other user, typed names and unloaded AccountsService users must use shared');

const tick = () => new Promise(resolve => GLib.idle_add(GLib.PRIORITY_LOW, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));
const reads = [], disposed = [];
const scenes = new GreeterScenes((uid, cancellable, size) =>
    new Promise(resolve => reads.push({uid, cancellable, size, resolve})));
const image = uid => ({uid, dispose() { disposed.push(uid); }});
assert(scenes.resize(2560, 1600), 'Set decode size before startup');
const curtain = scenes.select(1200);
assert(scenes.select(1200) === curtain && reads.length === 1,
    'The curtain and single-user activation reuse the preselected decode');
reads[0].resolve(image(1200));
assert((await curtain.ready).uid === 1200, 'The startup scene is available under the cover');

scenes.prefetch(1200, [null, 1200, 1201, 1201, 1202, 1203, 1204], 1200);
assert(reads.length === 1, 'Prefetch waits until idle');
await tick();
assert(reads.length === 2 && reads[1].uid === 1201, 'Start one new prefetch at idle');
const pick = scenes.select(1201);
assert(reads.length === 2, 'Picking a prefetched user reuses the in-flight decode');
await tick();
assert(reads.length === 2, 'Prefetch stays serial while the decoder is busy');
reads[1].resolve(image(1201));
assert((await pick.ready).uid === 1201 && scenes.lookup(1201)?.uid === 1201,
    'The selected decode is cached even if the pick used the shared scene');
await tick();
assert(reads.length === 3 && reads[2].uid === 1202, 'The second prefetch starts after the first');
reads[2].resolve(null);
await tick();
await tick();
assert(reads.length === 4 && reads[3].uid === 1203, 'Invalid artwork does not stall the queue');
reads[3].resolve(image(1203));
await tick();
assert(reads.length === 4, 'Prefetch stops after three additional users');
assert(await scenes.select(1202).ready === null && reads.length === 4,
    'An invalid prefetched theme falls back without reloading');

const shared = scenes.select(null);
assert(shared.ready === null && scenes.select(null) === shared && reads.length === 4,
    'Other user switches to shared without reading files');
assert(scenes.select(1200) === scenes.selection && reads.length === 4,
    'Back can reuse the preselected decode');
scenes.prefetch(1200, [1205, 1206], 1200);
assert(disposed.join(',') === '1201,1203', 'Changing pages releases the unused decoded snapshots');
await tick();
assert(reads.at(-1).uid === 1205, 'Only the current page is prefetched');
scenes.prefetch(1200, [1206], 1200);
const late = reads.at(-1);
assert(late.cancellable.is_cancelled(), 'Leaving a user’s page cancels its in-flight prefetch');
late.resolve(image(1205));
await tick();
await tick();
assert(reads.at(-1).uid === 1206 && disposed.includes(1205), 'A late completion releases its own snapshot');
const oldSize = scenes.select(1206);
assert(scenes.resize(1536, 960) && !scenes.resize(1536, 960) && reads.at(-1).cancellable.is_cancelled(),
    'Resize releases incompatible decoded images and cancels their pending requests');
const newSize = scenes.select(1206);
assert(oldSize !== newSize && reads.at(-1).size.width === 1536, 'Requests after resize use the new physical bounds');
reads.at(-2).resolve(image(1206));
assert(await oldSize.ready === null && scenes.selection === newSize, 'A stale size cannot replace the active choice');
const finalRead = reads.at(-1);
scenes.clear();
finalRead.resolve(image(1206));
assert(finalRead.cancellable.is_cancelled() && await newSize.ready === null && !scenes.selection,
    'Disable clears the active choice and disposes pending results');

scenes.prefetch(null, [1300, 1301, 1302, 1303], null);
await tick();
const oldPrefetch = reads.at(-1);
assert(oldPrefetch.uid === 1300, 'Start prefetching the first account on the page');
scenes.prefetch(null, [1300, 1301, 1302, 1303], null, 1303);
assert(oldPrefetch.cancellable.is_cancelled() && reads.at(-1) === oldPrefetch,
    'Keyboard focus or hover cancels the obsolete read before occupying the idle slot');
oldPrefetch.resolve(null);
await tick();
await tick();
const focused = reads.at(-1);
assert(focused.uid === 1303 && scenes.lookup(1303) === undefined,
    'The focused or hovered account takes priority over the page order');
focused.resolve(image(1303));
await tick();
assert(scenes.lookup(1303)?.uid === 1303, 'The completed focus prefetch is available synchronously');
scenes.clear();
print('Greeter scenes: listed UID, shared fallback, startup, bounded serial prefetch, resize and cancellation PASS');

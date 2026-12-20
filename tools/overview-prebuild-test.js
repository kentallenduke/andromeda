import {canKeepOverview, canPrebuildOverview, canReuseOverview, overviewSignature} from '../lib/overviewPrebuild.js';

function assert(value, message) {
    if (!value)
        throw new Error(message);
}

const idle = {user: true, monitors: 2};
assert(canPrebuildOverview(idle), 'an idle user session can build');
for (const blocked of [{user: false}, {monitors: 0}, {locked: true}, {gesture: true}, {dragging: true},
    {half: true}, {snap: true}, {hiding: true}])
    assert(!canPrebuildOverview({...idle, ...blocked}), JSON.stringify(blocked));

assert(canKeepOverview({shown: true, settled: true}), 'keep when all gates pass');
assert(!canKeepOverview({shown: true, settled: false}), 'one failed gate prevents reuse');

const monitor = {index: 0, x: 0, y: 0, width: 1536, height: 960, geometry_scale: 5 / 3};
const inputs = {count: 3, active: 0, names: ['One', 'Two'], primary: 0, primaryOnly: false,
    monitors: [monitor], workAreas: [{x: 0, y: 32, width: 1536, height: 928}],
    width: 1536, height: 960, scale: 1, textScale: 1};
const views = [{}];
const ready = {views, signature: overviewSignature(inputs)};
assert(canReuseOverview(ready, views, overviewSignature({...inputs})), 'matching view identity and inputs');
assert(!canReuseOverview(ready, [...views], ready.signature), 'stock replaced the view list');
for (const change of [{count: 2}, {count: 4}, {active: 1}, {names: ['Two', 'One']}, {names: ['One,Two']},
    {primary: 1}, {primaryOnly: true}, {monitors: [monitor, monitor]}, {monitors: [{...monitor, x: -1536}]},
    {monitors: [{...monitor, geometry_scale: 1}]}, {workAreas: [{...inputs.workAreas[0], width: 1500}]},
    {width: 1920}, {height: 1080}, {scale: 2}, {textScale: 1.25}])
    assert(!canReuseOverview(ready, views, overviewSignature({...inputs, ...change})), JSON.stringify(change));

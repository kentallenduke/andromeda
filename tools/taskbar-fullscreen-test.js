// No display, Shell or D-Bus: node tools/taskbar-fullscreen-test.js
/* global require, __dirname */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const source = fs.readFileSync(path.join(__dirname, 'probe/probe-ext/extension.js'), 'utf8');
const start = source.lastIndexOf('        runningWindow.make_fullscreen();',
    source.indexOf("await until('autohide fullscreen hides bar and edge'"));
const end = source.indexOf("        await until('Always show restores opaque maximized monitor'", start);
assert(start >= 0 && end > start);
const scenario = new Function('feature', 'runningWindow', 'until', 'expectedSurface', 'surfaceDetails',
    'settings', 'sameAreas', 'originalAreas', 'Main', 'check', 'autoBars', 'autoBar',
    `return (async () => {${source.slice(start, end)}})();`);
const bar = edgeVisible => ({visible: false, _edge: {visible: edgeVisible}, _alwaysShow: false,
    _windows: new Set(), _overlapId: 0, _hideId: 0});
(async () => {
    for (const rebuild of [false, true]) {
        const initial = bar(true);
        const feature = {_bars: [initial]};
        const observed = [];
        const retired = [];
        const replace = edgeVisible => {
            if (rebuild) {
                const previous = feature._bars[0];
                previous._destroying = true;
                previous._edge = null;
                retired.push(previous);
                feature._bars = [bar(edgeVisible)];
            } else {
                feature._bars[0]._edge.visible = edgeVisible;
            }
        };
        const runningWindow = {fullscreen: false, get_monitor: () => 0, is_maximized: () => true,
            make_fullscreen() { this.fullscreen = true; replace(false); },
            unmake_fullscreen() { this.fullscreen = false; replace(true); }};
        const Main = {layoutManager: {_trackedActors: []}};
        await scenario(feature, runningWindow, async (label, predicate) => {
            assert(predicate(), label);
            observed.push(label);
        }, current => {
            assert(feature._bars.includes(current), 'opacity check must inspect a live bar');
            return true;
        }, () => {}, {set_boolean(key, value) {
            assert.equal(key, 'taskbar-always-show');
            assert.equal(value, true);
            const previous = feature._bars[0];
            previous._destroying = true;
            previous._edge = null;
            retired.push(previous);
            feature._bars = [{_alwaysShow: true, visible: true, _edge: null}];
        }}, () => true, [], Main, (label, result) => assert(result, label), [initial], initial);
        assert.equal(observed.length, 4);
        assert(retired.every(current => current._destroying && !current._edge));
    }
    console.log('Taskbar fullscreen probe: stable and rebuilt bar/edge lifetimes PASS');
})().catch(error => { throw error; });

// gjs -m tools/media-widgets-test.js — real media state, without Shell.
import {appVolumeStream} from '../lib/audioDevice.js';
import {keepMutedLevel, unmuteOnRelease} from '../lib/mutedLevel.js';

let checks = 0;
function assert(value, message) {
    if (!value) throw new Error(message);
    checks++;
}
const near = (actual, expected, message) => assert(Math.abs(actual - expected) < 1e-6, `${message}: ${actual}`);

{
    // Stock's StreamSlider: a muted stream sends 0 to _changeSlider.
    class StreamSlider {
        constructor(stream) { this.stream = stream; this.slider = {value: 0}; }
        _changeSlider(value) { this.slider.value = value; }
        getLevel() { return this.stream.volume / 100; }
        update() { this._changeSlider(this.stream.is_muted ? 0 : this.getLevel()); }
    }
    const stream = {volume: 45, is_muted: true, change_is_muted(muted) { this.is_muted = muted; }};
    const item = new StreamSlider(stream);
    item.update();
    const restore = keepMutedLevel(item);
    near(item.slider.value, 0.45, 'a slider restyled while muted returns to its level');
    stream.volume = 60; item.update();
    near(item.slider.value, 0.6, 'a volume change while muted moves the level');
    stream.is_muted = false; item.update();
    near(item.slider.value, 0.6, 'unmuting keeps the level');
    stream.is_muted = true; item.update();
    restore();
    assert(item.slider.value === 0 && !Object.hasOwn(item, '_changeSlider'), 'teardown restores stock muted sliders');
    unmuteOnRelease(stream, {value: 0});
    assert(stream.is_muted, 'a release at zero stays muted');
    unmuteOnRelease(stream, {value: 1});
    assert(!stream.is_muted, 'a release above zero unmutes');
}

{
    const app = id => ({get_application_id: () => id});
    assert(appVolumeStream(app('org.gnome.Music')), 'ordinary app streams are included');
    assert(!appVolumeStream({...app('music'), is_event_stream: true}), 'event sounds are excluded');
    assert(!appVolumeStream({...app('music'), is_virtual: true}), 'virtual streams are excluded');
    for (const id of ['org.gnome.Shell', 'org.gnome.Shell.Extensions', 'gnome-shell'])
        assert(!appVolumeStream(app(id)), `${id} streams are excluded`);
    assert(appVolumeStream(app(null)), 'anonymous app streams are retained');
}

print(`media-widgets: ${checks} checks passed`);

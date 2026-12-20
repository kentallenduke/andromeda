import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    ProbeVolumeSlider,
    fakeKeyboardBacklight,
    featureReady,
    mode,
    motionPreferenceSettled,
    paintFrame,
    poll,
    probeScale,
    shellErrorsMatching,
    shellLogOffset,
    shot,
    wait,
} from '../common.js';

async function sliderIconMotion(ext, check) {
    const start = shellLogOffset();
    const {acquireOutputIcons} = await import(`file://${ext.path}/lib/audioIcons.js`);
    const feature = await featureReady(ext, 'quick-settings');
    const osds = await featureReady(ext, 'osd');
    const panel = Main.panel.statusArea.quickSettings;
    const qs = panel.menu;
    const brightness = panel._brightness.quickSettingsItems[0];
    const output = panel._volumeOutput;
    const volume = output.quickSettingsItems[0];
    const input = [...feature._sliders.keys()].find(item => item.constructor.name === 'InputStreamSlider');
    const keyboardTile = panel._backlight?.quickSettingsItems[0];
    const monitor = Main.layoutManager.primaryIndex;
    const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
    const layoutMode = Number.isInteger(requestedScale) && requestedScale > 1 ? 2 : null;
    const theme = St.ThemeContext.get_for_stage(global.stage);
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const savedScheme = desktop.get_user_value('color-scheme');
    const speakers = ['muted', 'low', 'medium', 'high'].map(state => `audio-volume-${state}-symbolic`);
    const microphones = ['muted', 'high'].map(state => `microphone-sensitivity-${state}-symbolic`);
    const levels = [0, 0.25, 0.5, 0.9];
    const setBrightness = value => {
        const slider = brightness.slider;
        const blocked = slider._blockBrightnessAdjust;
        slider._blockBrightnessAdjust = true;
        try {
            slider.value = value;
        } finally {
            slider._blockBrightnessAdjust = blocked;
        }
    };
    const setVolume = value => {
        volume.slider.value = value;
        volume.emit('stream-updated');
    };
    const checkInk = (tag, glyph, size, direction) => {
        const area = glyph._area;
        const ink = glyph.get_theme_node().get_foreground_color();
        const painted = area.get_theme_node().get_foreground_color();
        const {x1, x2, y1, y2} = area.allocation;
        const [width, height] = glyph.allocation.get_size();
        // Spec 101 Rev 4: the area overflows the icon on every side so the loudest thump isn't clipped.
        const padded = (size + 2 * Math.ceil(size / 4)) * theme.scale_factor;
        check(`${tag}: drawing area is centered and overflows the scaled glyph size`,
            area.mapped && x2 - x1 === padded && y2 - y1 === padded &&
            Math.abs(x1 + x2 - width) <= 1 && Math.abs(y1 + y2 - height) <= 1 &&
            area.get_text_direction() === direction, {x1, x2, y1, y2, scale: theme.scale_factor});
        const [ax, ay] = area.get_transformed_position();
        const [aw, ah] = area.get_transformed_size();
        const clippers = [];
        for (let actor = glyph.get_parent(); actor && actor !== global.stage; actor = actor.get_parent()) {
            if (!actor.clip_to_allocation && !actor.has_clip)
                continue;
            const [px, py] = actor.get_transformed_position();
            const [pw, ph] = actor.get_transformed_size();
            if (ax < px - 0.5 || ay < py - 0.5 || ax + aw > px + pw + 0.5 || ay + ah > py + ph + 0.5)
                clippers.push(actor.style_class || actor.constructor.name);
        }
        check(`${tag}: no ancestor clips the thump overflow`, !clippers.length, {clippers});
        check(`${tag}: drawing inherits the slider glyph ink`, ['red', 'green', 'blue', 'alpha']
            .every(channel => ink[channel] === painted[channel]));
    };
    const checkHeadphones = async (scheme, direction, animations) => {
        const tag = `slider motion ${scheme} OSD headphones`;
        const headphones = 'audio-headphones-symbolic';
        const item = new ProbeVolumeSlider({iconName: speakers[2]});
        const stubSignals = {connectObject() {}, disconnectObject() {}};
        const stream = {...stubSignals, is_muted: false, get_ports: () => [], get_card_index: () => 0};
        let deviceName = headphones;
        const device = {...stubSignals, get_icon_name: () => deviceName, get_port: () => ''};
        item.stream = stream;
        item.getLevel = () => 0.4;
        item._control = {...stubSignals, lookup_device_from_stream: () => device, lookup_card_id: () => null};
        item._updateIcon = () => {};
        item.showOSD = () => {};
        const release = acquireOutputIcons(item);
        const previous = panel._volumeOutput;
        panel._volumeOutput = {quickSettingsItems: [item]};
        const osd = osds._windows[monitor];
        const show = (level, name = speakers[2]) => Main.osdWindowManager.show(new Gio.ThemedIcon({name}), null,
            {[monitor]: {level, maxLevel: 1}});
        try {
            show(0.4, speakers[0]);
            const glyph = osd.glyph;
            glyph.get_parent().set_text_direction(direction);
            check(`${tag}: muted request holds the unmuted headphone glyph at a positive level`,
                glyph.icon_name === headphones && glyph._target?.level === 0.4 &&
                glyph._motion._slash?.v === Number(!animations) && !!osd._leadId === animations && !glyph._timeline);
            item.emit('stream-updated');
            check(`${tag}: stream unmute replaces the pending target without starting early`,
                glyph._target?.muted === false && !glyph._timeline && !!osd._leadId === animations);
            check(`${tag}: unmute settles`, await poll(() => !osd._leadId && !glyph._timeline &&
                glyph._motion._slash?.v === 0, 1200));
            show(0.46);
            check(`${tag}: a volume-up request starts the thump`,
                glyph._target?.level === 0.46 && !!glyph._timeline === animations);
            await paintFrame();
            checkInk(tag, glyph, 24, direction);
            // Rev 4: catch the loudest hit mid-flex for the shot (checkInk covers clipping).
            if (animations) {
                show(0.94);
                await poll(() => !glyph._timeline, 1500);
                show(1);
                // The OSD slider eases to the new level, so catch the hit near its peak rather than at a fixed time.
                check(`${tag}: a step to 100% flexes the icon past 12%`,
                    await poll(() => glyph._motion._flex?.x > 0.12, 400));
                await paintFrame();
                await shot(`slider-thump-osd-${scheme}-${direction === Clutter.TextDirection.RTL ? 'rtl' : 'ltr'}`,
                    glyph._area, 16);
            }
            stream.is_muted = true;
            item.emit('stream-updated');
            check(`${tag}: stream mute keeps the headphone glyph and targets the slash`,
                glyph.icon_name === headphones && glyph._target?.muted === true);
            deviceName = 'audio-speakers-symbolic';
            item.emit('stream-updated');
            check(`${tag}: a speaker switch cuts to its rest frame`,
                glyph.icon_name === speakers[3] && glyph._target === 3 && !glyph._timeline);
        } finally {
            osd.hide(true);
            panel._volumeOutput = previous;
            release();
            item.destroy();
        }
    };

    const showOsd = (name, level) => Main.osdWindowManager.show(new Gio.ThemedIcon({name}), null,
        {[monitor]: {level, maxLevel: 1}});
    const checkMicOsd = async (scheme, direction, animations) => {
        const tag = `slider motion ${scheme} OSD microphone`;
        const osd = osds._windows[monitor];
        showOsd(microphones[0], 0);
        const glyph = osd.glyph;
        glyph.get_parent().set_text_direction(direction);
        check(`${tag}: muted request holds the unmuted microphone during the opening`, osd.kind === 'generic' &&
            osd.label.text === '0%' && glyph._target === 0 && !glyph._timeline &&
            glyph._motion._cross?.v === Number(!animations) && !!osd._leadId === animations);
        check(`${tag}: mute settles`, await poll(() => !osd._leadId && !glyph._timeline &&
            glyph._motion._cross?.v === 1, 1400));
        await paintFrame();
        showOsd(microphones[1], 0.9);
        check(`${tag}: unmute reuses the mapped glyph`, osd.glyph === glyph &&
            osd.label.text === '90%' && glyph._target === 3 && !!glyph._timeline === animations);
        if (animations) {
            check(`${tag}: unmute nods upward`, await poll(() => glyph._motion._nod?.x < -0.4, 800));
            if (mode === 'shots') {
                await paintFrame();
                await shot(`slider-mic-osd-nod-${scheme}`, osd.actor, 16);
            }
        }
        showOsd('audio-input-microphone-symbolic', 0.9);
        check(`${tag}: other generic requests animate a themed texture`, osd.glyph !== glyph &&
            osd.glyph.gicon.get_names()[0] === 'audio-input-microphone-symbolic' && osd.glyph._icon instanceof St.Icon);
        osd.hide(true);
    };
    const checkKeyboardOsd = async (scheme, direction, animations) => {
        const tag = `slider motion ${scheme} OSD keyboard`;
        const osd = osds._windows[monitor];
        const levels = [0, 1 / 3, 2 / 3, 1, 0];
        // The segment order is chosen when the OSD is built, so set the direction first.
        const savedDirection = osd.actor.get_text_direction();
        osd.actor.set_text_direction(direction);
        let glyph;
        for (const [index, level] of levels.entries()) {
            showOsd('keyboard-brightness-symbolic', level);
            if (index === 0)
                glyph = osd.glyph;
            check(`${tag}: step ${index} targets its level`, osd.kind === 'keyboard' &&
                osd.glyph === glyph && glyph._target === level &&
                !!glyph._timeline === (index > 0 && animations) &&
                !!osd._leadId === (index === 0 && animations) &&
                osd.segments.filter(button => button.checked).length === Math.round(level * osd.segments.length));
            check(`${tag}: step ${index} settles`, await poll(() => !osd._leadId && !glyph._timeline, 1400));
            await paintFrame();
            if (index === 1) {
                // The first level fills the segment at the start side, under the glyph.
                const [first, last] = [osd.segments[0], osd.segments.at(-1)].map(b => b.get_transformed_position()[0]);
                const [segmentX] = osd.segments[0].get_transformed_position();
                const [segmentWidth] = osd.segments[0].get_transformed_size();
                const [glyphX] = glyph.get_transformed_position();
                const [glyphWidth] = glyph.get_transformed_size();
                const center = glyphX + glyphWidth / 2;
                check(`${tag}: first segment is at the start side and holds the glyph`,
                    (direction === Clutter.TextDirection.RTL ? first > last : first < last) &&
                    osd.segments[0].checked && center > segmentX && center < segmentX + segmentWidth,
                    {first, last, segmentX, segmentWidth, center});
            }
            if (mode === 'shots')
                await shot(`slider-keyboard-osd-${scheme}-${index}`, osd.actor, 16);
        }
        checkInk(tag, glyph, 24, direction);
        osd.hide(true);
        osd.actor.set_text_direction(savedDirection);
    };
    const checkKeyboardTile = async (scheme, animations, keyboard) => {
        const tag = `slider motion ${scheme} QS keyboard`;
        const replacement = feature._tiles.get(keyboardTile)?.keyboard;
        check(`${tag}: tile shows its replacement`, !!replacement &&
            await poll(() => replacement.glyph.mapped, 1500));
        if (!replacement?.glyph.mapped)
            return;
        const {glyph, stock} = replacement;
        const contents = keyboardTile._box.get_first_child();
        const slider = keyboardTile._sliderItem;
        const oldValue = slider.value;
        const steps = scheme === 'prefer-dark' ? 3 : 5;
        const level = steps === 3 ? 50 : 75;
        const editor = feature._edit;
        const record = editor?._records.get(keyboardTile);
        const wasSmall = !!record?.small;
        const sameColor = (a, b) => ['red', 'green', 'blue', 'alpha'].every(key => a[key] === b[key]);
        const setLevel = value => {
            if (keyboard)
                keyboard.setBrightness(value);
            else
                slider.value = value;
            return poll(() => slider.value === value && glyph._target === value / 100);
        };
        const style = (small, checked) => {
            const node = glyph.get_theme_node();
            const stockNode = stock.get_theme_node();
            const color = node.get_foreground_color();
            const ink = glyph._area.get_theme_node().get_foreground_color();
            const {scale_factor: scale} = theme;
            check(`${tag}: ${small ? 'small' : 'wide'} tile keeps its icon style`,
                !stock.visible && stock === contents._icon && glyph.get_parent() === stock.get_parent() &&
                glyph.has_style_class_name('quick-toggle-icon') &&
                node.get_padding(St.Side.LEFT) === (small ? 0 : 12 * scale) &&
                node.get_border_radius(St.Corner.TOPLEFT) === (small ? 0 : (checked ? 12 : 22) * scale) &&
                sameColor(node.get_background_color(), stockNode.get_background_color()) &&
                sameColor(color, stockNode.get_foreground_color()) && sameColor(color, ink) &&
                glyph.x_align === stock.x_align && glyph.y_align === stock.y_align);
        };
        try {
            if (keyboard) {
                keyboard.setSteps(steps);
                check(`${tag}: stock has the ${steps === 3 ? 'discrete' : 'slider'} control`,
                    await poll(() => keyboardTile._sliderItem.visible === (steps === 5) &&
                        keyboardTile._discreteItem.visible === (steps === 3)));
            }
            if (record)
                editor._small(record, false);
            check(`${tag}: off level follows stock`, await setLevel(0));
            await paintFrame();
            style(false, false);
            check(`${tag}: level ${level} follows stock`, await setLevel(level));
            check(`${tag}: mapped level change animates`, !!glyph._timeline === animations);
            await paintFrame();
            style(false, keyboard ? true : keyboardTile.checked);
            if (record) {
                editor._small(record, true);
                await paintFrame();
                style(true, keyboardTile.checked);
            }
            check(`${tag}: spring settles`, await poll(() => !glyph._timeline, 1400));
        } finally {
            if (record)
                editor._small(record, wasSmall);
            await setLevel(oldValue);
            keyboard?.setSteps(4);
        }
    };

    // Drives the stock _updateVolume() with a fake sink, since the headless shell may have none.
    const checkMutedLevel = async scheme => {
        const tag = `slider motion ${scheme} muted level`;
        const {_stream: savedStream} = volume;
        const value = volume.slider.value;
        const max = volume._control.get_vol_max_norm();
        const {overlay} = feature._sliders.get(volume);
        const [fill, thumb] = ['chromeos-qs-slider-fill', 'chromeos-qs-slider-thumb'].map(name =>
            overlay.get_children().find(child => child.has_style_class_name(name)));
        const color = () => fill.get_theme_node().get_background_color().to_string();
        // RUNNING skips the feedback sound on release.
        const stream = {volume: max * 0.6, is_muted: false, state: 1, connectObject() {}, disconnectObject() {},
            get_description: () => 'Probe sink', get_name: () => 'probe', get_ports: () => [], get_card_index: () => 0,
            change_is_muted(next) { this.is_muted = muted = next; volume._updateVolume(); },
            set_volume(next) { this.volume = next; volume._updateVolume(); return true; }, push_volume() {}};
        // Gvc rejects a plain object as a stream.
        const lookups = ['lookup_device_from_stream', 'lookup_card_id'];
        const at = level => Math.abs(volume.slider.value - level) < 0.001;
        try {
            for (const name of lookups)
                volume._control[name] = () => null;
            volume._stream = stream;
            volume._updateVolume();
            await poll(() => !fill.get_transition('progress'), 1000);
            const [accent, width] = [color(), fill.width];
            stream.change_is_muted(true);
            await paintFrame();
            check(`${tag}: mute keeps the fill where it was`, at(0.6) && fill.width === width &&
                !fill.get_transition('progress'), `${volume.slider.value}, ${fill.width} / ${width}`);
            check(`${tag}: mute turns the fill and thumb gray`, color() !== accent &&
                [fill, thumb, volume._iconButton].every(actor => actor.has_style_pseudo_class('muted')),
            `${accent} -> ${color()}`);
            await poll(() => !volume._iconButton.child._timeline, 1400);
            if (mode === 'shots')
                await shot(`slider-volume-qs-muted-${scheme}`, volume, 16);
            volume.slider.emit('drag-end');
            await paintFrame();
            check(`${tag}: a press that leaves the value alone unmutes`, !stream.is_muted && at(0.6) && color() === accent);

            const page = [...feature._details._pages.values()].find(p => p.item === volume);
            const find = actor => actor.has_style_class_name?.('slider') ? actor
                : actor.get_children().map(find).find(Boolean);
            const row = find(page.menu.box);
            stream.change_is_muted(true);
            feature._details.openPage('Audio');
            check(`${tag}: the Sound page opens`, await poll(() => page.menu.isOpen && row.mapped, 2000));
            await wait(500);
            check(`${tag}: the Sound page keeps the muted level in gray`, Math.abs(row.value - 0.6) < 0.001 &&
                row.get_parent().get_children().some(child => child.has_style_class_name('chromeos-qs-slider-fill') &&
                    child.has_style_pseudo_class('muted')), row.value);
            if (mode === 'shots')
                await shot(`slider-volume-page-muted-${scheme}`, row, 24);
            // The fixture keeps the real writer off; it only reaches the fake sink here.
            volume.slider.unblock_signal_handler(volume._sliderChangedId);
            try {
                row.emit('drag-begin');
                row._moveHandle(row.width * 0.3, row.height / 2);
                check(`${tag}: a Sound page drag writes the volume and unmutes`, !stream.is_muted &&
                    stream.volume > 0 && stream.volume < max * 0.5, stream.volume / max);
                row._moveHandle(-10, row.height / 2);
                row.emit('drag-end');
            } finally {
                volume.slider.block_signal_handler(volume._sliderChangedId);
            }
            check(`${tag}: a Sound page drag to zero mutes`, stream.is_muted && stream.volume === 0 && at(0) && row.value === 0,
                [stream.volume, row.value]);
            page.menu.close();
            await poll(() => !page.menu.isOpen && volume.mapped, 2000);
            await wait(500);
        } finally {
            for (const name of lookups)
                delete volume._control[name];
            volume._stream = savedStream;
            muted = false;
            if (savedStream)
                volume._updateVolume();
            else
                volume.emit('stream-updated');
            setVolume(value);
        }
    };

    const savedSliders = [brightness, volume, input].map(item => ({item, visible: item.visible,
        value: item.slider.value, overlay: feature._sliders.get(item).overlay}));
    const directions = savedSliders.map(({overlay}) => overlay.get_text_direction());
    const savedGetIcon = Object.getOwnPropertyDescriptor(volume, 'getIcon');
    const savedMicIcon = Object.getOwnPropertyDescriptor(input, 'getIcon');
    const muteId = GObject.signal_handler_find(volume, {signalId: 'icon-clicked'});
    const micMuteId = GObject.signal_handler_find(input, {signalId: 'icon-clicked'});
    check('slider motion: stock volume controls are available', !!muteId && !!volume._sliderChangedId);
    let muted = false;
    let micMuted = false;
    let restoreScale;
    let muteProbeId;
    let micMuteProbeId;
    let keyboard;
    try {
        if (requestedScale !== 1) {
            restoreScale = await probeScale(check, requestedScale, false, layoutMode);
            await paintFrame();
            check('slider motion: requested display scale is active', Math.abs(restoreScale?.scale - requestedScale) < 0.01 &&
                theme.scale_factor === (layoutMode ? requestedScale : 1));
        }
        // Drive the native sliders and mute button even when the headless shell has no
        // backlight or sink. Keep the real volume writer and mute handler out of the fixture.
        volume.slider.block_signal_handler(volume._sliderChangedId);
        volume.block_signal_handler(muteId);
        volume.getIcon = () => speakers[muted ? 0 : Math.ceil(3 * volume.slider.value)];
        muteProbeId = volume.connect('icon-clicked', () => {
            muted = !muted;
            volume.emit('stream-updated');
        });
        if (micMuteId)
            input.block_signal_handler(micMuteId);
        input.getIcon = () => microphones[Number(!micMuted)];
        micMuteProbeId = input.connect('icon-clicked', () => {
            micMuted = !micMuted;
            input.notify('icon-name');
        });
        if (keyboardTile && !osds.keyboard?.g_name_owner) {
            keyboard = fakeKeyboardBacklight(4);
            check('slider motion: fake backlight makes the keyboard tile available',
                await poll(() => keyboardTile.visible, 3000));
        }
        for (const [scheme, direction] of [['prefer-dark', Clutter.TextDirection.LTR],
            ['default', Clutter.TextDirection.RTL]]) {
            qs.close({animate: false});
            await poll(() => !qs.actor.visible, 2000);
            desktop.set_string('color-scheme', scheme);
            await ext.stateObj._features.get('dynamic-color')?.whenIdle();
            await motionPreferenceSettled(ext);
            await paintFrame();
            const animations = St.Settings.get().enable_animations && St.Settings.get().slow_down_factor > 0 &&
                St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE;
            // OSD readiness and icon names must be independent of the host's output port.
            panel._volumeOutput = null;
            for (const kind of ['volume', 'brightness']) {
                const tag = `slider motion ${scheme} OSD ${kind}`;
                const show = index => {
                    const name = kind === 'volume' ? speakers[index] : 'display-brightness-symbolic';
                    Main.osdWindowManager.show(new Gio.ThemedIcon({name}), null,
                        {[monitor]: {level: levels[index], maxLevel: 1}});
                };
                show(0);
                const osd = osds._windows[monitor];
                const glyph = osd.glyph;
                glyph.get_parent().set_text_direction(direction);
                check(`${tag}: first request holds its starting frame`, osd.kind === kind &&
                    glyph._target === 0 && !glyph._timeline && !!osd._leadId === animations);
                check(`${tag}: opening glyph settles`, await poll(() => !osd._leadId && !glyph._timeline, 1400));
                check(`${tag}: rest track ink is applied`, await poll(() => glyph.opacity === 255 &&
                    glyph.has_style_class_name('chromeos-qs-slider-icon-rest'), 1000));
                checkInk(`${tag} at zero`, glyph, 24, direction);
                for (let index = 1; index < levels.length; index++) {
                    show(index);
                    check(`${tag}: step ${index} updates the mapped glyph`, !!glyph._timeline === animations &&
                        glyph._target === (kind === 'volume' ? index : levels[index]));
                    await paintFrame();
                }
                check(`${tag}: fill track ink is applied`, await poll(() => glyph.opacity === 255 &&
                    !glyph.has_style_class_name('chromeos-qs-slider-icon-rest') && !glyph._timeline, 1400));
                checkInk(`${tag} at high level`, glyph, 24, direction);
                osd.hide(true);
            }
            await checkHeadphones(scheme, direction, animations);
            panel._volumeOutput = output;
            await checkMicOsd(scheme, direction, animations);
            await checkKeyboardOsd(scheme, direction, animations);

            muted = false;
            for (const {item, overlay} of savedSliders) {
                item.show();
                overlay.set_text_direction(direction);
            }
            const [sun, speaker, mic] = [brightness, volume, input].map(item => item._iconButton.child);
            setBrightness(0);
            setVolume(0);
            micMuted = false;
            input.emit('stream-updated');
            check('slider motion: closed Quick Settings snaps both glyphs',
                [sun, speaker].every(glyph => glyph._target === 0 && !glyph._timeline));
            check('slider motion: closed Quick Settings snaps the microphone to high',
                mic._target === 3 && !mic._timeline);
            qs.open({animate: false});
            check('slider motion: Quick Settings glyphs are mapped', await poll(() => sun.mapped && speaker.mapped, 1500));
            check('slider motion: Quick Settings microphone is mapped', await poll(() => mic.mapped, 1500));
            for (const value of levels.slice(1)) {
                setBrightness(value);
                setVolume(value);
                await paintFrame();
            }
            volume._iconButton.emit('clicked', 1);
            check('slider motion: Quick Settings mute draws the cross', speaker._target === 0 &&
                speaker.icon_name === speakers[0] && !!speaker._timeline === animations);
            volume._iconButton.emit('clicked', 1);
            check('slider motion: Quick Settings unmute restores the waves', speaker._target === 3);
            await checkMutedLevel(scheme);
            check('slider motion: Quick Settings glyphs settle', await poll(() => !sun._timeline && !speaker._timeline, 1400));
            checkInk(`slider motion ${scheme} QS brightness`, sun, 20, direction);
            checkInk(`slider motion ${scheme} QS volume`, speaker, 20, direction);
            input._iconButton.emit('clicked', 1);
            check('slider motion: Quick Settings mic mute draws the cross', mic._target === 0 &&
                mic.icon_name === microphones[0] && !!mic._timeline === animations);
            check('slider motion: Quick Settings mic mute settles', await poll(() => !mic._timeline, 1400));
            if (mode === 'shots') {
                await paintFrame();
                await shot(`slider-mic-qs-muted-${scheme}`, input, 16);
            }
            if (keyboardTile?.visible)
                await checkKeyboardTile(scheme, animations, keyboard);
        }
    } finally {
        qs.close({animate: false});
        osds._windows.forEach(osd => osd.hide(true));
        panel._volumeOutput = output;
        if (muteProbeId) {
            volume.disconnect(muteProbeId);
            setBrightness(savedSliders[0].value);
            volume.slider.value = savedSliders[1].value;
            volume.slider.unblock_signal_handler(volume._sliderChangedId);
            volume.unblock_signal_handler(muteId);
        }
        if (savedGetIcon)
            Object.defineProperty(volume, 'getIcon', savedGetIcon);
        else
            delete volume.getIcon;
        volume.emit('stream-updated');
        if (micMuteProbeId) {
            input.disconnect(micMuteProbeId);
            if (micMuteId)
                input.unblock_signal_handler(micMuteId);
            if (savedMicIcon)
                Object.defineProperty(input, 'getIcon', savedMicIcon);
            else
                delete input.getIcon;
            input.emit('stream-updated');
        }
        keyboard?.destroy();
        savedSliders.forEach(({item, visible, overlay}, i) => {
            item.visible = visible;
            overlay.set_text_direction(directions[i]);
        });
        if (savedScheme)
            desktop.set_value('color-scheme', savedScheme);
        else
            desktop.reset('color-scheme');
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
        await motionPreferenceSettled(ext);
        await restoreScale?.();
        await paintFrame();
    }
    const errors = shellErrorsMatching(start, /JS ERROR|CRITICAL|Can't update stage views/);
    check('slider motion: no Shell errors, CRITICALs or unexpected allocation warnings', errors.length === 0, errors);
}

export {sliderIconMotion};

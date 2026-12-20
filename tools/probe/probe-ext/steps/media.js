import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {MediaMessage} from 'resource:///org/gnome/shell/ui/messageList.js';
import {UnlockDialog} from 'resource:///org/gnome/shell/ui/unlockDialog.js';
import {measureMainLoopGap} from '../wallpaperDecodeGap.js';
import {writeMediaArtFixtures} from '../mediaArtFixture.js';
import {
    driver,
    expectedTopBarHeights,
    log,
    mode,
    paintFrame,
    poll,
    prepareTimedWindow,
    recentFeaturesProbe,
    shot,
    wait,
} from '../common.js';

// A real bus export exercises the shell's MPRIS discovery in a session with no players.
async function media(ext, check, scrollOnly = false, inspect = null) {
    const feature = ext.stateObj._features.get('quick-settings');
    const pill = feature._pill;
    const busName = 'org.mpris.MediaPlayer2.andromedaprobe';
    const path = '/org/mpris/MediaPlayer2';
    const playerInterface = 'org.mpris.MediaPlayer2.Player';
    const temp = GLib.dir_make_tmp('andromeda-media-probe-XXXXXX');
    const artPath = `${temp}/cover.png`;
    const nextArtPath = `${temp}/next-cover.jpg`;
    const wideArtPath = `${temp}/wide-cover.png`;
    const squareArtPath = `${temp}/square-cover.png`;
    const exports = [];
    let ownerId = 0;
    let scrollOwner = 0;
    let raises = 0;
    const cleanup = () => {
        if (scrollOwner)
            Gio.bus_unown_name(scrollOwner);
        scrollOwner = 0;
        if (ownerId)
            Gio.bus_unown_name(ownerId);
        ownerId = 0;
        for (const exported of exports.splice(0))
            exported.unexport();
        GLib.unlink(artPath);
        GLib.unlink(nextArtPath);
        GLib.unlink(wideArtPath);
        GLib.unlink(squareArtPath);
        GLib.rmdir(temp);
        driver._mediaCleanup = null;
    };
    driver._mediaCleanup = cleanup;
    const until = async predicate => {
        for (let i = 0; i < 100 && !predicate(); i++)
            await wait(50);
    };
    try {
        const art = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 800, 400);
        art.fill(0x355b71ff);
        art.new_subpixbuf(400, 0, 400, 400).fill(0xc2835aff);
        art.savev(artPath, 'png', [], []);
        const base = Gio.DBusExportedObject.wrapJSObject(`<node>
            <interface name="org.mpris.MediaPlayer2">
                <method name="Raise"/><method name="Quit"/>
                <property name="CanQuit" type="b" access="read"/>
                <property name="CanRaise" type="b" access="read"/>
                <property name="HasTrackList" type="b" access="read"/>
                <property name="Identity" type="s" access="read"/>
                <property name="DesktopEntry" type="s" access="read"/>
                <property name="SupportedUriSchemes" type="as" access="read"/>
                <property name="SupportedMimeTypes" type="as" access="read"/>
            </interface></node>`, {
            CanQuit: false, CanRaise: true, HasTrackList: false,
            Identity: 'Andromeda Probe', DesktopEntry: '',
            SupportedUriSchemes: [], SupportedMimeTypes: [],
            Raise() { raises++; }, Quit() {},
        });
        exports.push(base);
        base.export(Gio.DBus.session, path);
        const player = {
            PlaybackStatus: 'Playing', LoopStatus: 'None', Rate: 1, Shuffle: false, Volume: 1,
            Position: 40e6, MinimumRate: 1, MaximumRate: 1,
            CanGoNext: true, CanGoPrevious: true, CanPlay: true, CanPause: true,
            CanSeek: true, CanControl: true,
            Metadata: {
                'mpris:trackid': new GLib.Variant('o', '/org/mpris/MediaPlayer2/track/probe'),
                'mpris:length': new GLib.Variant('x', 220e6),
                'mpris:artUrl': new GLib.Variant('s', GLib.filename_to_uri(artPath, null)),
                'xesam:title': new GLib.Variant('s',
                    'A very long probe song title that should fade at rest and pan while open'),
                'xesam:artist': new GLib.Variant('as', ['Andromeda Probe Artist']),
            },
            Next() {}, Previous() {}, OpenUri() {},
            Play() { this.setStatus('Playing'); },
            Pause() { this.setStatus('Paused'); },
            Stop() { this.setStatus('Stopped'); },
            PlayPause() {
                this.setStatus(this.PlaybackStatus === 'Playing' ? 'Paused' : 'Playing');
            },
            setStatus(status) {
                this.PlaybackStatus = status;
                exported.emit_property_changed('PlaybackStatus', new GLib.Variant('s', status));
            },
            Seek(offset) { this.SetPosition(null, this.Position + offset); },
            SetPosition(_track, position) {
                this.Position = Math.clamp(position, 0, 220e6);
                exported.emit_signal('Seeked', new GLib.Variant('(x)', [this.Position]));
            },
        };
        const exported = Gio.DBusExportedObject.wrapJSObject(`<node>
            <interface name="${playerInterface}">
                <method name="Next"/><method name="Previous"/>
                <method name="Pause"/><method name="PlayPause"/>
                <method name="Stop"/><method name="Play"/>
                <method name="Seek"><arg type="x" direction="in"/></method>
                <method name="SetPosition"><arg type="o" direction="in"/>
                    <arg type="x" direction="in"/></method>
                <method name="OpenUri"><arg type="s" direction="in"/></method>
                <signal name="Seeked"><arg type="x"/></signal>
                <property name="PlaybackStatus" type="s" access="read"/>
                <property name="LoopStatus" type="s" access="readwrite"/>
                <property name="Rate" type="d" access="readwrite"/>
                <property name="Shuffle" type="b" access="readwrite"/>
                <property name="Metadata" type="a{sv}" access="read"/>
                <property name="Volume" type="d" access="readwrite"/>
                <property name="Position" type="x" access="read"/>
                <property name="MinimumRate" type="d" access="read"/>
                <property name="MaximumRate" type="d" access="read"/>
                <property name="CanGoNext" type="b" access="read"/>
                <property name="CanGoPrevious" type="b" access="read"/>
                <property name="CanPlay" type="b" access="read"/>
                <property name="CanPause" type="b" access="read"/>
                <property name="CanSeek" type="b" access="read"/>
                <property name="CanControl" type="b" access="read"/>
            </interface></node>`, player);
        exports.push(exported);
        exported.export(Gio.DBus.session, path);
        ownerId = Gio.bus_own_name_on_connection(Gio.DBus.session, busName,
            Gio.BusNameOwnerFlags.NONE, null, null);
        await until(() => feature._media.player?._busName === busName && pill.button.mapped &&
            pill.button.opacity === 255);
        if (inspect)
            return await inspect(pill);
        if (scrollOnly) {
            // As in media's many-player checks: two names, the same exported MPRIS fixture.
            scrollOwner = Gio.bus_own_name_on_connection(Gio.DBus.session, `${busName}2`,
                Gio.BusNameOwnerFlags.NONE, null, null);
            await until(() => pill._cards.size >= 2);
            await recentFeaturesProbe('mediaScroll', ext, check);
            return;
        }
        check('spec06: media-chip-shown', feature._media.player?._busName === busName &&
            pill.button.mapped && pill.button.opacity === 255);
        // A never-parented label reads as hidden; the chip's title must still show (2026-11-18).
        check('spec06: media-chip-title-visible', pill._clip.label?.visible && pill._clip.label.mapped,
            {visible: pill._clip.label?.visible, mapped: pill._clip.label?.mapped});
        const {scale, highlight, compact} = expectedTopBarHeights();
        const chip = pill.button.get_first_child();
        check('spec06: media-chip-size', Math.abs(chip.height - highlight) <= scale &&
            chip.width / scale >= (compact ? 40 : 46) && chip.width / scale <= 140,
            {size: [chip.width / scale, chip.height / scale], expectedHeight: highlight / scale});
        if (mode === 'shots')
            await shot('media-chip', chip);
        const appIcon = pill._icon.gicon;
        pill._hoverPlayPause.emit('clicked', 1);
        await until(() => feature._media.player?.status === 'Paused');
        check('spec06: chip-playback-button', feature._media.player.status === 'Paused' &&
            !pill.button.menu.isOpen && pill._icon.gicon.equal(appIcon));
        pill._hoverPlayPause.emit('clicked', 1);
        await until(() => feature._media.player?.status === 'Playing');
        pill.button.menu.open({animate: false});
        await wait(500);
        const cards = [...pill._cards.values()].map(card => card.actor);
        check('spec06: media-card-size', pill.button.menu.isOpen && cards.length === 1 &&
            Math.abs(cards[0].width / scale - 400) <= 1 &&
            Math.abs(cards[0].height / scale - 200) <= 1);
        const card = [...pill._cards.values()][0];
        const corners = [St.Corner.TOPLEFT, St.Corner.TOPRIGHT, St.Corner.BOTTOMRIGHT, St.Corner.BOTTOMLEFT];
        const imageWithRadius = (actor, radius) => {
            if (!actor?.imageContent)
                return false;
            const node = actor.get_theme_node();
            const clip = actor.get_effect('media-image-clip');
            const expected = radius * scale;
            return corners.every(corner => node.get_border_radius(corner) === expected) &&
                (radius ? clip?.cornerRadii?.every(value => value === expected) : !clip);
        };
        await until(() => imageWithRadius(card._activeArtLayer?.actor, 0) && imageWithRadius(card._thumb, 12));
        check('spec06: media-card-art-and-corners', cards[0].has_style_class_name('has-art') &&
            cards[0].has_style_class_name('chromeos-media-first') &&
            cards[0].has_style_class_name('chromeos-media-last') &&
            imageWithRadius(card._activeArtLayer?.actor, 0) && imageWithRadius(card._thumb, 12) &&
            !!pill._carousel.get_first_child().clipEffect);
        if (mode === 'shots') {
            await until(() => !card._artTimeline);
            await shot('media-card', pill.button.menu._boxPointer);
        }
        await until(() => card._displayedArt?.roles && !card._schemeTimeline);
        {
            const slider = card._slider;
            const wavePaints = slider._wavePaints ?? 0;
            const surfacePaints = slider._surfacePaints ?? 0;
            let valueChanges = 0;
            const valueId = slider.connect('notify::value', () => { valueChanges++; });
            try {
                // Count actual wave frames even if the compositor is late under load.
                await poll(() => (slider._wavePaints ?? 0) - wavePaints >= 8, 2000, 10);
            } finally {
                slider.disconnect(valueId);
            }
            const waveDelta = (slider._wavePaints ?? 0) - wavePaints;
            const surfaceDelta = (slider._surfacePaints ?? 0) - surfacePaints;
            const {mapped, _playing: playing} = slider;
            // Stock Slider repaints on position changes; phase updates only redraw the effect.
            check('perf: playing media paints GPU wave without per-frame DrawingArea repaint',
                playing && mapped && waveDelta >= 8 && surfaceDelta < waveDelta &&
                surfaceDelta <= Math.max(2, valueChanges + 1),
                {waveDelta, surfaceDelta, playing, mapped, valueChanges});
        }
        check('spec06: times-hidden-at-rest', !card._elapsed.visible && !card._total.visible &&
            card._previous.visible && card._next.visible);
        card._slider.emit('drag-begin');
        check('spec06: times-replace-navigation-while-scrubbing', card._elapsed.visible && card._total.visible &&
            !card._previous.visible && !card._next.visible);
        card._slider.emit('drag-end');
        const artRoles = card._displayedArt?.roles;
        const channel = color => [16, 8, 0].map(shift => (color >>> shift) & 255);
        check('spec06: card-colors-from-art', !!artRoles &&
            Object.entries(artRoles).every(([role, value]) => channel(value)
                .every((c, i) => Math.abs(c - card._colors[role][i]) < 1)) &&
            card._displayedArt === card._artEntry?.art);
        const play = card._playPause;
        const ripple = card._ripple;
        {
            const wasPlaying = card._control.playing;
            const radiusSettled = playing => !card._schemeTimeline && card._control.playing === playing &&
                play.style?.endsWith(`border-radius: ${playing ? 16 : 24}px;`);
            const radiusState = () => ({playing: card._control.playing, radius: card._playRadius,
                target: card._targetRadius, animating: !!card._schemeTimeline});
            const initialPaints = ripple._texturePaints ?? 0;
            let peakScale = 1, drawing = false;
            const paintId = global.stage.connect('after-paint', () => {
                peakScale = Math.max(peakScale, Math.min(play.scale_x, play.scale_y));
                drawing ||= (ripple._texturePaints ?? 0) > initialPaints && card._ripples.length > 0 &&
                    card._rippleTimeline?.is_playing();
            });
            try {
                play.emit('clicked', 1);
                if (mode === 'shots') {
                    await wait(350);
                    await shot('media-ripple', card.actor);
                    await wait(150);
                    await shot('media-ripple-late', card.actor);
                }
                const bumpSettled = await poll(() => !card._bumpTimeline &&
                    Math.abs(play.scale_x - 1) < 0.001 && Math.abs(play.scale_y - 1) < 0.001, 4000, 20);
                check('spec06: play-bump', bumpSettled && peakScale > 1.05,
                    {peakScale, scale: [play.scale_x, play.scale_y], animating: !!card._bumpTimeline});
                const clickedRadius = await poll(() => radiusSettled(!wasPlaying), 4000, 20);
                const afterClick = radiusState();
                // Drive the fake player's real PropertiesChanged path for the reverse spring.
                player.setStatus(wasPlaying ? 'Playing' : 'Paused');
                const restoredRadius = await poll(() => radiusSettled(wasPlaying), 4000, 20);
                check('spec06: play-radius', clickedRadius && restoredRadius,
                    {afterClick, afterRestore: radiusState()});
                const idle = await poll(() => card._ripples.length === 0 && !card._rippleTimeline, 4000, 20);
                const idlePaints = ripple._texturePaints;
                await wait(100);
                check('spec06: play-ripple', drawing && idle && ripple._texturePaints === idlePaints);
            } finally {
                global.stage.disconnect(paintId);
            }
        }
        const nextArt = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 5120, 2560);
        nextArt.fill(0x8d442dff);
        nextArt.new_subpixbuf(2560, 0, 2560, 2560).fill(0x527c4eff);
        nextArt.savev(nextArtPath, 'jpeg', [], []);
        const {Hct, SchemeTonalSpot} = await import(`file://${ext.path}/lib/material-color-utilities/index.js`);
        const {quantizePixbuf, seedColors} = await import(`file://${ext.path}/lib/widgets/imagePalette.js`);
        const {sampleDimensions} = await import(`file://${ext.path}/lib/widgets/imageSizing.js`);
        const [w, h] = sampleDimensions(nextArt.width, nextArt.height, 112);
        const sample = GdkPixbuf.Pixbuf.new_from_file_at_scale(nextArtPath, w * 4, h * 4, true)
            .scale_simple(w, h, GdkPixbuf.InterpType.NEAREST);
        const [seed] = seedColors(quantizePixbuf(sample));
        const scheme = new SchemeTonalSpot(Hct.fromInt(seed), false, 0);
        const expectedRoles = {primary: scheme.primaryFixed, onPrimary: scheme.onPrimaryFixed, background: scheme.onSurface};
        await prepareTimedWindow();
        const previousMetadata = player.Metadata;
        const previousArt = card._activeArtLayer?.actor.imageContent;
        const previousThumb = card._thumb.imageContent;
        const nextTrackId = '/org/mpris/MediaPlayer2/track/next';
        const nextArtUri = GLib.filename_to_uri(nextArtPath, null);
        const paletteRoles = Object.keys(expectedRoles);
        const changed = () => {
            const layer = card._activeArtLayer;
            const cover = layer?.actor.imageContent;
            const thumb = card._thumb.imageContent;
            const entry = card._artEntry;
            const roles = card._displayedArt?.roles;
            return card._control._trackId === nextTrackId && entry?.url === nextArtUri && layer?.entry === entry &&
                card._displayedArt === entry.art && !!cover && cover !== previousArt && !!thumb && thumb !== previousThumb &&
                !!roles && paletteRoles.some(role => roles[role] !== artRoles?.[role]) &&
                paletteRoles.every(role => roles[role] === expectedRoles[role]);
        };
        const changeStarted = GLib.get_monotonic_time();
        let artObservedMs, worstGapStartMs;
        const worstGapMs = await measureMainLoopGap(async () => {
            player.Metadata = {...player.Metadata,
                'mpris:trackid': new GLib.Variant('o', nextTrackId),
                'mpris:artUrl': new GLib.Variant('s', nextArtUri)};
            exported.emit_property_changed('Metadata', new GLib.Variant('a{sv}', player.Metadata));
            await until(changed);
            artObservedMs = changed() ? (GLib.get_monotonic_time() - changeStarted) / 1000 : null;
            await paintFrame();
        }, start => {
            worstGapStartMs = (start - changeStarted) / 1000;
        });
        check('perf: media track change paints new art and thumb with no main-loop gap over 50 ms',
            changed() && worstGapMs <= 50, {changed: changed(), roles: card._displayedArt?.roles, expectedRoles,
                worstGapMs, worstGapStartMs, artObservedMs}, true);
        writeMediaArtFixtures(wideArtPath, squareArtPath);
        const setMetadata = metadata => {
            player.Metadata = metadata;
            exported.emit_property_changed('Metadata', new GLib.Variant('a{sv}', metadata));
        };
        const checkArtCrops = async (card, cardWidth) => {
            for (const [kind, path] of [['wide', wideArtPath], ['square', squareArtPath]]) {
                const uri = GLib.filename_to_uri(path, null);
                const previous = card._activeArtLayer?.actor.imageContent;
                setMetadata({...previousMetadata,
                    'mpris:trackid': new GLib.Variant('o', `/org/mpris/MediaPlayer2/track/${kind}`),
                    'mpris:artUrl': new GLib.Variant('s', uri)});
                const ready = () => {
                    const content = card._activeArtLayer?.actor.imageContent;
                    return card._artUrl === uri && card._displayedArt === card._artEntry?.art &&
                        content && content !== previous;
                };
                await until(ready);
                const label = `spec06: ${kind} art center crop at ${cardWidth} dp`;
                if (!ready()) {
                    check(label, false, {artReady: false});
                    continue;
                }
                await paintFrame();
                const layer = card._activeArtLayer.actor;
                const img = layer._image.allocation;
                const W = layer.allocation.get_width(), H = layer.allocation.get_height();
                const w = img.get_width(), h = img.get_height();
                const {preferred_width: width, preferred_height: height} = layer.imageContent;
                const rasterScale = Math.max(scale, ...card.actor.peek_stage_views().map(view => view.get_scale()));
                const rasterHeight = Math.ceil(200 * rasterScale);
                const rasterWidth = 2 * rasterHeight;
                const wide = kind === 'wide';
                const expectedHeight = wide ? rasterHeight
                    : Math.round(rasterWidth * rasterHeight / Math.floor(rasterHeight * 304 / 200));
                const s = w / width, rowScale = h / height;
                const columns = [-img.x1 / s, (W - img.x1) / s];
                const rows = [-img.y1 / rowScale, (H - img.y1) / rowScale];
                const inset = wide ? (1 - cardWidth / 400) / 2
                    : cardWidth === 400 ? 0.12 : (1 - 304 / cardWidth) / 2;
                const [start, end] = wide ? columns : rows;
                const dimension = wide ? width : height;
                const axisScale = wide ? s : rowScale;
                check(label, width === rasterWidth && height === expectedHeight &&
                    Math.abs(W - cardWidth * scale) <= 1 && Math.abs(H - 200 * scale) <= 1 &&
                    img.x1 <= 0 && img.y1 <= 0 && img.x2 >= W && img.y2 >= H &&
                    Math.min(Math.abs(w - W), Math.abs(h - H)) <= 1 &&
                    Math.abs(img.x1 + w / 2 - W / 2) <= 1 && Math.abs(img.y1 + h / 2 - H / 2) <= 1 &&
                    Math.abs(start - inset * dimension) * axisScale <= 1 &&
                    Math.abs(end - (1 - inset) * dimension) * axisScale <= 1,
                {content: [width, height], layer: [W, H], image: [img.x1, img.y1, w, h], columns, rows});
            }
            setMetadata(previousMetadata);
        };
        await checkArtCrops(card, 400);
        pill.button.menu.close({animate: false});
        await paintFrame();
        check('perf: hidden media stops wave and ripple timelines',
            !card._slider._timeline && !card._rippleTimeline && card._ripples.length === 0);
        const hiddenPaints = card._slider._wavePaints;
        await wait(150);
        check('perf: hidden media does not paint', card._slider._wavePaints === hiddenPaints);
        pill.button.menu.open({animate: false});
        await paintFrame();
        const audio = [...feature._details._pages.values()].find(page =>
            page.item.constructor.name === 'OutputStreamSlider');
        if (audio) {
            card._device.emit('clicked', 1);
            const outputShowing = () => feature._menu.isOpen && feature._details._active === audio &&
                audio.audioView?.source === audio.item && audio.audioView.view.mapped &&
                audio.audioView.view.opacity === 255 && !audio.menu.box.visible;
            // Spec 25: the pill's menu rolls up over 300 ms; it stays open until that ends.
            await until(() => outputShowing() && !pill.button.menu.isOpen);
            check('spec06: media-output-opens-audio', !pill.button.menu.isOpen && outputShowing());
        } else {
            log('spec06: media-output-opens-audio SKIP unavailable in headless session');
        }
        feature._menu.close({animate: false});
        await wait(300);
        // Slivers select a hero without raising a window or changing the chip player.
        const extraOwners = [];
        try {
            extraOwners.push(Gio.bus_own_name_on_connection(Gio.DBus.session, `${busName}2`,
                Gio.BusNameOwnerFlags.NONE, null, null));
            await until(() => feature._media.players.length === 2 && pill._cards.size === 2);
            pill.button.menu.open({animate: false});
            await paintFrame();
            const [hero, sliver] = pill._carousel.get_children();
            {
                // With a pending relayout, width can report the 40dp preferred size.
                const heroBox = hero.allocation, sliverBox = sliver.allocation;
                const contentBox = sliver.get_first_child().allocation;
                const heroWidth = heroBox.get_width() / scale, sliverWidth = sliverBox.get_width() / scale;
                const gap = (sliverBox.x1 - heroBox.x2) / scale;
                const contentWidth = contentBox.get_width() / scale, contentX = contentBox.x1 / scale;
                check('spec06: two-player-carousel-geometry', Math.abs(heroWidth - 352) <= 1 &&
                    Math.abs(sliverWidth - 40) <= 1 && Math.abs(gap - 8) <= 1 &&
                    Math.abs(contentWidth - 352) <= 1 && Math.abs(contentX + 156) <= 1,
                {heroWidth, sliverWidth, gap, contentWidth, contentX, selected: pill._carousel.selectedIndex,
                    mapped: pill._carousel.mapped});
            }
            await checkArtCrops(card, 352);
            check('spec06: chip-player-first', [...pill._cards.keys()][0].player === feature._media.player);
            check('spec06: sliver-controls-inert', [...pill._cards.values()][1]._preview &&
                ![...pill._cards.values()][1]._playPause.reactive &&
                sliver._open.accessible_name === `Show ${[...pill._cards.keys()][1].player.trackTitle}` &&
                !pill._carousel.get_children().some(child => child instanceof St.ScrollView));
            const chipPlayer = feature._media.player;
            const selectedControl = [...pill._cards.keys()][1];
            const selectedCard = pill._cards.get(selectedControl);
            const raisesBefore = raises;
            sliver._open.emit('clicked', 1);
            await until(() => pill._carousel.selectedIndex === 1 && !pill._carousel._timeline);
            await paintFrame();
            // A queued relayout can make both width getters return the 40dp preferred width.
            const heroWidth = hero.allocation.get_width() / scale;
            const {allocation: sliverBox} = sliver;
            const sliverWidth = sliverBox.get_width() / scale;
            const x1 = sliverBox.x1 / scale;
            check('spec06: sliver-selects-player', pill.button.menu.isOpen && raises === raisesBefore &&
                feature._media.player === chipPlayer && !selectedCard._preview &&
                [...pill._cards.values()][0]._preview &&
                Math.abs(heroWidth - 40) <= 1 && Math.abs(sliverWidth - 352) <= 1 && Math.abs(x1 - 48) <= 1,
            {hero: heroWidth, sliver: sliverWidth, x1});
            pill.button.menu.close({animate: false});
            await wait(200);
            pill.button.menu.open({animate: false});
            await wait(500);
            check('spec06: reopening-selects-chip-player', pill._carousel.selectedIndex === 0 &&
                pill._cards.get(selectedControl) === selectedCard && selectedCard._preview);
            sliver._open.emit('clicked', 1);
            await until(() => !pill._carousel._timeline);
            for (let i = 3; i <= 14; i++) {
                extraOwners.push(Gio.bus_own_name_on_connection(Gio.DBus.session, `${busName}${i}`,
                    Gio.BusNameOwnerFlags.NONE, null, null));
            }
            await until(() => feature._media.players.length >= 14 &&
                pill._cards.size === feature._media.players.length);
            await paintFrame();
            check('spec06: many-players-stay-in-carousel', feature._media.players.length >= 14 &&
                pill._cards.size === feature._media.players.length &&
                pill._carousel.get_n_children() === pill._cards.size &&
                pill._carousel.get_children().filter(child => child.visible).length === 3 &&
                [...pill._cards.keys()][pill._carousel.selectedIndex] === selectedControl &&
                pill._cards.get(selectedControl) === selectedCard &&
                Math.abs(sliver.width / scale - 304) <= 1 &&
                Math.abs(sliver.allocation.x1 / scale - 48) <= 1 &&
                Math.abs(hero.get_first_child().width / scale - 304) <= 1 &&
                Math.abs(hero.get_first_child().allocation.x1 / scale + 132) <= 1 &&
                Math.abs(pill._carousel.height / scale - 200) <= 1,
            {players: feature._media.players.length, cards: pill._cards.size, children: pill._carousel.get_n_children(),
                visible: pill._carousel.get_children().filter(child => child.visible).length,
                selected: pill._carousel.selectedIndex, sliver: [sliver.width / scale, sliver.allocation.x1 / scale],
                heroContent: [hero.get_first_child().width / scale, hero.get_first_child().allocation.x1 / scale],
                height: pill._carousel.height / scale});
            await checkArtCrops(selectedCard, 304);
            if (mode === 'shots')
                await shot('media-many', pill.button.menu._boxPointer);
            pill.button.menu.close({animate: false});
            await wait(200);
        } finally {
            for (const id of extraOwners)
                Gio.bus_unown_name(id);
        }
        await until(() => pill._cards.size <= 1);
        pill.button.menu.open({animate: false});
        await wait(500);
        check('spec06: one-player-full-width', pill._cards.size === 1 && pill._carousel.selectedIndex === 0 &&
            Math.abs(pill._carousel.get_first_child().width / scale - 400) <= 1);
        pill.button.menu.close({animate: false});
        await wait(200);
        const lockFeature = ext.stateObj._features.get('lock-screen');
        if (lockFeature) {
            const dialog = new UnlockDialog(Main.uiGroup);
            try {
                dialog.add_constraint(new Clutter.BindConstraint({source: Main.uiGroup,
                    coordinate: Clutter.BindCoordinate.ALL}));
                dialog.open();
                const box = dialog._notificationsBox;
                await until(() => box._mediaSource.players.some(p => p._busName === busName));
                const lock = lockFeature._locks.get(dialog);
                const children = box._notificationBox.get_children();
                check('spec06: lock-media-replaces-stock', lockFeature._media === feature._media &&
                    children[0]?.has_style_class_name('chromeos-media-card') &&
                    !children.some(child => child instanceof MediaMessage) && box._players.size === 0);
                const lockedCard = [...lock._mediaCards.values()][0];
                await until(() => imageWithRadius(lockedCard?._activeArtLayer?.actor, 28) &&
                    imageWithRadius(lockedCard._thumb, 12));
                check('spec06: lock-media-art-and-corners', imageWithRadius(lockedCard?._activeArtLayer?.actor, 28) &&
                    imageWithRadius(lockedCard._thumb, 12));
                if (mode === 'shots') {
                    await until(() => !lockedCard?._artTimeline);
                    await shot('lock-media', dialog);
                }
                // The locked card follows its column, so a ripple must not widen the column or move other cards.
                const lockedPlay = lockedCard._playPause;
                const lockedRipple = lockedCard._ripple;
                // Read allocations on painted frames, so a pending relayout can't stand in for one on screen.
                const lockedBox = () => {
                    const [x] = lockedPlay.get_transformed_position();
                    const [width] = lockedPlay.get_transformed_size();
                    return [lockedCard.actor.allocation.get_width(), x + width / 2,
                        lockedCard._slider.allocation.get_width(), box._notificationBox.allocation.get_width()];
                };
                let restBox = null, framesWithRipple = 0;
                const clickedBoxes = [];
                const ripplePaints = lockedRipple._texturePaints ?? 0;
                const layoutId = global.stage.connect('after-paint', () => {
                    if (!restBox)
                        restBox = lockedBox();
                    else if (lockedCard._ripples.length) {
                        framesWithRipple++;
                        clickedBoxes.push(lockedBox());
                    }
                });
                try {
                    await poll(() => !!restBox, 2000, 10);
                    for (let i = 0; i < 4; i++) {
                        lockedPlay.emit('clicked', 1);
                        await wait(120);
                        if (mode === 'shots')
                            await shot(`lock-media-click-${i + 1}`, lockedCard.actor);
                    }
                } finally {
                    global.stage.disconnect(layoutId);
                }
                const moved = clickedBoxes.filter(frame =>
                    frame.some((value, i) => Math.abs(value - restBox[i]) > 1));
                check('spec06: lock-media-ripple-keeps-layout', !!restBox && framesWithRipple > 0 &&
                    (lockedRipple._texturePaints ?? 0) > ripplePaints && moved.length === 0,
                {restBox, framesWithRipple, ripplePaints: (lockedRipple._texturePaints ?? 0) - ripplePaints,
                    moved: moved.slice(0, 4)});
                const ripplesDone = await poll(() => lockedCard._ripples.length === 0 && !lockedCard._rippleTimeline, 4000, 20);
                check('spec06: lock-media-ripples-end', ripplesDone);
                check('spec06: lock-media-restrictions', !lockedCard._pip.visible &&
                    !lockedCard._close.visible && lockedCard._device.visible && !lockedCard._device.reactive &&
                    !lockedCard.actor.get_children().find(a =>
                        a.has_style_class_name('chromeos-media-open')).reactive);
            } finally {
                dialog.destroy();
            }
        }
    } finally {
        pill.button.menu.close({animate: false});
        feature._menu.close({animate: false});
        cleanup();
        if (scrollOnly || inspect) {
            const removed = await poll(() => !feature._media.players.some(p => p._busName.startsWith(busName)), 5000, 20);
            check(`${inspect ? 'largeTextSurfaces' : 'media-scroll'}: cleanup removes MPRIS fixtures and closes menus`, removed &&
                !pill.button.menu.isOpen && !feature._menu.isOpen);
        }
    }
    await until(() => !pill.button.visible && !feature._media.players.some(p => p._busName === busName));
    check('spec06: media-chip-hidden-after-player-exits', !pill.button.visible &&
        !feature._media.players.some(p => p._busName === busName) && pill._cards.size === 0);
}

export {media};
